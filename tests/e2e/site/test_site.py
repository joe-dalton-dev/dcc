#!/usr/bin/env python3
"""Browser and static checks for the holding and maintenance pages (SPEC workstream E5, with the E1 policy).

Usage: python3 tests/e2e/site/test_site.py [dist/site]   (a directory; a file path means its directory)
Writes reports/test_site.json ({"suite","passed","failed"}) and screenshots in reports/site-shots/.
Every check id starts with the AC id it covers. Exit code 1 if any check failed.

dist/site is served from 127.0.0.1 by a local HTTP server that sends the E1 headers for the demo (the CSP above all),
so the pages run under the real policy. The run is offline: any request that is not to that server is aborted and
recorded as a failure. axe-core comes from vendor/node_modules/axe-core/axe.min.js (or pip axe-playwright-python).
"""
import sys, os, re, json, functools, mimetypes, subprocess, threading, traceback
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
_arg = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/site'
SITE = _arg if os.path.isdir(_arg) or not os.path.splitext(_arg)[1] else os.path.dirname(_arg)
FONTS_SRC = ROOT + '/src/site/fonts'
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/site-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
PAGES = {'index': 'index.html', 'maintenance': 'maintenance.html'}

# E1-AC1, word for word from docs/SPEC.md (the demo set)
CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; "
       "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; require-trusted-types-for 'script'; "
       "upgrade-insecure-requests")
E1 = {
    'Content-Security-Policy': CSP,
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'accelerometer=(), browsing-topics=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), '
                          'microphone=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
}

passed, failed, ERRORS = [], [], []


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        d = str(detail)
        failed.append({'id': cid, 'detail': d[:800]})
        print('FAIL', cid, '::', d[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    """Run a block of checks; if it crashes, record that as a failure and keep going."""
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


# ------------------------------------------------------------------ local server with the E1 headers
class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.woff2': 'font/woff2', '.woff': 'font/woff',
                      '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml'}

    def end_headers(self):
        for k, v in E1.items():
            self.send_header(k, v)
        super().end_headers()

    def log_message(self, *a):
        pass


def start_server():
    mimetypes.add_type('font/woff2', '.woff2')
    srv = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=SITE))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_port}'


# ------------------------------------------------------------------ static checks (E5-AC2)
URL_ATTRS = {'href', 'src', 'srcset', 'action', 'formaction', 'poster', 'data', 'background', 'cite', 'manifest', 'ping',
             'xlink:href', 'imagesrcset', 'longdesc', 'codebase', 'archive', 'profile', 'icon'}
ABS = re.compile(r'(^|[\s,])(?:[a-z][a-z0-9+.-]*:)?//', re.I)


class Scan(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.issues, self.stack, self.links, self.scripts = [], [], [], []

    def handle_starttag(self, tag, attrs):
        self._tag(tag, attrs)
        self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        self._tag(tag, attrs)

    def _tag(self, tag, attrs):
        a = dict(attrs)
        if tag == 'style':
            self.issues.append('inline <style> element')
        if tag == 'script':
            self.scripts.append(a)
            if not a.get('src'):
                self.issues.append('inline <script> (no src)')
        if tag == 'link':
            self.links.append(a)
        for k, v in attrs:
            lk = k.lower()
            if lk == 'style':
                self.issues.append(f'style= attribute on <{tag}>')
            if lk.startswith('on'):
                self.issues.append(f'event-handler attribute {k}= on <{tag}>')
            v = v or ''
            if lk in URL_ATTRS and ABS.search(v.strip()):
                self.issues.append(f'absolute URL {k}="{v}" on <{tag}>')
            if lk in URL_ATTRS and re.match(r'\s*(javascript|data|blob|vbscript):', v, re.I) and not (tag == 'img' and v.strip().lower().startswith('data:')):
                self.issues.append(f'{k}="{v[:40]}" on <{tag}>')
            if tag == 'meta' and (a.get('http-equiv') or '').lower() == 'refresh' and lk == 'content' and 'url=' in v.lower():
                self.issues.append(f'meta refresh to {v}')

    def handle_endtag(self, tag):
        if self.stack and self.stack[-1] == tag:
            self.stack.pop()

    def handle_data(self, data):
        if self.stack and self.stack[-1] == 'script' and data.strip():
            self.issues.append('inline <script> content')
        if self.stack and self.stack[-1] == 'style' and data.strip():
            self.issues.append('inline <style> content')


def css_urls(css):
    out = re.findall(r'url\(\s*([\'"]?)(.*?)\1\s*\)', css)
    out = [u for _, u in out] + re.findall(r'@import\s+[\'"]([^\'"]+)[\'"]', css)
    return out


def t_static():
    for name, fn in PAGES.items():
        p = os.path.join(SITE, fn)
        if not check(f'E5-AC1 {fn} exists in {os.path.relpath(SITE, ROOT)}', os.path.isfile(p), p):
            continue
        html = open(p, encoding='utf-8').read()
        s = Scan()
        s.feed(html)
        inline = [i for i in s.issues if 'inline' in i]
        attrs = [i for i in s.issues if i.startswith('style=')]
        handlers = [i for i in s.issues if i.startswith('event-handler')]
        urls = [i for i in s.issues if i not in inline + attrs + handlers]
        check(f'E5-AC2 {fn}: no inline <script> or <style>', not inline, inline)
        check(f'E5-AC2 {fn}: no style= attributes', not attrs, attrs)
        check(f'E5-AC2 {fn}: no event-handler (on*=) attributes', not handlers, handlers)
        check(f'E5-AC2 {fn}: no URL to another origin (no absolute or protocol-relative URL)', not urls, urls)
        sheets = [a.get('href') for a in s.links if 'stylesheet' in (a.get('rel') or '').lower()]
        check(f'E5-AC2 {fn}: loads a same-origin stylesheet', sheets and all(h and not ABS.search(h) for h in sheets), sheets)
    # every CSS file in the site: no external url() or @import, no expression()
    for dirpath, _, files in os.walk(SITE):
        for f in files:
            if f.endswith('.css'):
                css = open(os.path.join(dirpath, f), encoding='utf-8').read()
                ext = [u for u in css_urls(css) if ABS.search(u) or re.match(r'\s*(javascript|blob):', u, re.I)]
                check(f'E5-AC2 {f}: no url() or @import to another origin', not ext, ext)


def t_fonts_licence():
    if not check('E5-AC5 src/site/fonts/ exists', os.path.isdir(FONTS_SRC), FONTS_SRC):
        return
    names = os.listdir(FONTS_SRC)
    fonts = [n for n in names if n.lower().endswith(('.woff2', '.woff', '.ttf', '.otf'))]
    lic = [n for n in names if re.search(r'(^|[^a-z])(ofl|licen[cs]e)', n, re.I)]
    check('E5-AC5 src/site/fonts/ holds font files', fonts, names)
    check('E5-AC5 src/site/fonts/ holds a licence file (OFL / LICENSE) beside the fonts', lic, names)


def t_content_check():
    r = subprocess.run(['node', 'scripts/check-content.mjs', os.path.relpath(SITE, ROOT)], cwd=ROOT, capture_output=True,
                       text=True, timeout=120)
    check('E5-AC3 the content check passes on dist/site', r.returncode == 0, (r.stdout + r.stderr)[-600:])


# ------------------------------------------------------------------ browser checks
INIT = """window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));"""

AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
try:
    import axe_playwright_python as _axe_pkg
    AXE_PATHS.append(os.path.join(os.path.dirname(_axe_pkg.__file__), 'axe.min.js'))
except ImportError:
    pass
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)


def new_page(browser, base, vp, scheme, tag, bypass_csp=False):
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme, bypass_csp=bypass_csp)
    outside, bad = [], []

    def route(r):
        if r.request.url.startswith(base + '/') or r.request.url.startswith(('data:', 'blob:', 'about:')):
            r.continue_()
        else:
            outside.append(r.request.url)
            r.abort()
    ctx.route('**/*', route)
    ctx.add_init_script(INIT)
    p = ctx.new_page()
    p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    p.on('console', lambda m: m.type == 'error' and ERRORS.append(f'{tag} console: {m.text}'))
    p.on('response', lambda r: r.status >= 400 and bad.append(f'{r.status} {r.url}'))
    return ctx, p, outside, bad


def bg(p):
    return p.evaluate("""() => { for (const el of [document.body, document.documentElement]) {
        const c = getComputedStyle(el).backgroundColor; if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c; }
        return 'none'; }""")


def fonts(p):
    return p.evaluate("""async () => { await document.fonts.ready;
        const all = [...document.fonts].map(f => ({ family: f.family.replace(/["']/g, ''), status: f.status, weight: f.weight }));
        const used = new Set([...document.querySelectorAll('body, body *')].map(e => getComputedStyle(e).fontFamily.split(',')[0].replace(/["']/g, '').trim()));
        return { all, used: [...used] }; }""")


def t_page(browser, base, name, fn, vp, scheme, results):
    tag = f'{name}@{vp[0]}-{scheme}'
    ctx, p, outside, bad = new_page(browser, base, vp, scheme, tag)
    n0 = len(ERRORS)
    resp = p.goto(f'{base}/{fn}')
    p.wait_for_load_state('networkidle')
    check(f'E5-AC1 {tag}: page loads (HTTP {resp.status if resp else None})', resp is not None and resp.status == 200)
    csp_hdr = resp.headers.get('content-security-policy') if resp else None
    check(f'E5-AC2 {tag}: served under the E1 Content-Security-Policy', csp_hdr == CSP, csp_hdr)
    text = p.inner_text('body')
    if name == 'index':
        check(f'E5-AC1 {tag}: says the tools are coming soon', re.search(r'coming\s+soon', text, re.I), text[:300])
    else:
        check(f'E5-AC1 {tag}: says the site is resting', re.search(r'\bresting\b', text, re.I), text[:300])
        check(f'E5-AC1 {tag}: says to come back later', re.search(r'come\s+back', text, re.I) and re.search(r'later', text, re.I), text[:300])
    f = fonts(p)
    loaded = {x['family'] for x in f['all'] if x['status'] == 'loaded'}
    check(f'E5-AC1 {tag}: Bungee loads (document.fonts)', 'Bungee' in loaded, f)
    check(f'E5-AC1 {tag}: Barlow loads (document.fonts)', 'Barlow' in loaded, f)
    check(f'E5-AC1 {tag}: Bungee and Barlow are used on the page', 'Bungee' in f['used'] and 'Barlow' in f['used'], f['used'])
    csp = p.evaluate('window.__csp')
    check(f'E5-AC2 {tag}: zero CSP violations', not csp, csp)
    check(f'E5-AC2 {tag}: nothing requested from another origin', not outside, outside)
    check(f'E5-AC2 {tag}: no failed same-origin requests (4xx/5xx)', not bad, bad)
    if vp[0] == 390:
        sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
        check(f'E5-AC4 {tag}: no sideways scroll at 390 px', sw[0] <= sw[1] + 1, sw)
    check(f'E5-AC4 {tag}: zero console errors', len(ERRORS) == n0, ERRORS[n0:])
    results[(name, vp[0], scheme)] = bg(p)
    p.screenshot(path=f'{SHOTS}/{name}-{vp[0]}-{scheme}.png', full_page=True)
    ctx.close()


def t_axe(browser, base, name, fn, vp, scheme):
    tag = f'{name}@{vp[0]}-{scheme}'
    if not check(f'E5-AC4 {tag}: axe-core available (vendor/node_modules/axe-core or pip axe-playwright-python)', AXE, AXE_PATHS):
        return
    # axe is injected into a context that bypasses the CSP; the CSP itself is checked in t_page
    ctx, p, outside, bad = new_page(browser, base, vp, scheme, f'axe-{tag}', bypass_csp=True)
    p.goto(f'{base}/{fn}')
    p.wait_for_load_state('networkidle')
    p.evaluate('async () => { await document.fonts.ready; }')
    p.add_script_tag(path=AXE)
    v = p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
    check(f'E5-AC4 {tag}: axe-core reports no violations', not v, '; '.join(v)[:700])
    ctx.close()


def main():
    print(f'# test_site.py site {SITE}', flush=True)
    section('E5-AC2 static', t_static)
    section('E5-AC5', t_fonts_licence)
    if not all(os.path.isfile(os.path.join(SITE, fn)) for fn in PAGES.values()):
        check('E5 build: dist/site has index.html and maintenance.html (browser checks skipped)', False, SITE)
    else:
        section('E5-AC3', t_content_check)
        srv, base = start_server()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                for name, fn in PAGES.items():
                    results = {}
                    for vp in VIEWPORTS:
                        for scheme in ('light', 'dark'):
                            section(f'E5 {name}@{vp[0]}-{scheme}', t_page, browser, base, name, fn, vp, scheme, results)
                            section(f'E5-AC4 axe {name}@{vp[0]}-{scheme}', t_axe, browser, base, name, fn, vp, scheme)
                    for w in (1200, 390):
                        lt, dk = results.get((name, w, 'light')), results.get((name, w, 'dark'))
                        check(f'E5-AC1 {name}@{w}: light and dark modes differ (page background)', lt and dk and lt != dk, [lt, dk])
                browser.close()
        finally:
            srv.shutdown()
        check('E5-AC4 zero uncaught console errors overall', not ERRORS, '\n'.join(ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_site.json', 'w') as f:
        json.dump({'suite': 'test_site', 'site': SITE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
