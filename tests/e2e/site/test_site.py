#!/usr/bin/env python3
"""Browser and static checks for the demo site in dist/site: the holding and maintenance pages (SPEC workstream E5,
with the E1 policy) and the pages on the demo app (SPEC F1: home, builder, tracker).

Usage: python3 tests/e2e/site/test_site.py [dist/site]   (a directory; a file path means its directory)
Writes reports/test_site.json ({"suite","passed","failed"}) and screenshots in reports/site-shots/.
Every check id starts with the AC id it covers. Exit code 1 if any check failed.

dist/site is served from 127.0.0.1 by tests/support/serve.py, which sends the demo's E1 headers (from
src/worker/headers.js), so the pages run under the real policy; the expected CSP below is still the spec's own text.
The run is offline: any request that is not to that server is aborted and recorded as a failure. axe-core comes from
vendor/node_modules/axe-core/axe.min.js (or pip axe-playwright-python).
"""
import sys, os, re, json, subprocess, traceback
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import serve  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
_arg = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/site'
SITE = _arg if os.path.isdir(_arg) or not os.path.splitext(_arg)[1] else os.path.dirname(_arg)
FONTS_SRC = ROOT + '/src/site/fonts'
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/site-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
# E5 pages (F1-AC8: the holding page moved from index.html to holding.html)
PAGES = {'holding': 'holding.html', 'maintenance': 'maintenance.html'}
# F1 pages on the demo app: name -> (URL path, file in dist/site, selector that shows the page is ready)
APP_PAGES = {'home': ('/', 'index.html', 'a[href]'),
             'builder': ('/builder/', 'builder/index.html', '#card [data-mode]'),
             'tracker': ('/tracker/', 'tracker/index.html', '[data-testid="app-title"]')}

# E1-AC1, word for word from docs/SPEC.md (the demo set)
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'sha256-UP0QZg7irvSMvOBz9mH2PIIE28+57UiavRfeVea0l3g='; img-src 'self' data:; font-src 'self'; connect-src 'self'; "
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
def start_server():
    """tests/support/serve.py on a free port: a static host (folder index.html) with the demo's E1 headers."""
    return serve.start(SITE, 0)


# ------------------------------------------------------------------ static checks (E5-AC2)
# lead decision 11 Dec, Workstream N: accept exactly the two official links, on <a href> only.
# N2-AC1: the fan-project notice and the rules gate link to the official rules (plain navigation, never loaded by the
# page; N2-AC2 keeps the no-request checks). These two URLs, on <a href> only, are the one exception to "no URL to
# another origin".
OFFICIAL_LINKS = (rules_gate.CORE_URL, rules_gate.STARTER_URL)
URL_ATTRS = {'href', 'src', 'srcset', 'action', 'formaction', 'poster', 'data', 'background', 'cite', 'manifest', 'ping',
             'xlink:href', 'imagesrcset', 'longdesc', 'codebase', 'archive', 'profile', 'icon'}
ABS = re.compile(r'(^|[\s,])(?:[a-z][a-z0-9+.-]*:)?//', re.I)


class Scan(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.issues, self.stack, self.links, self.scripts, self.anchors = [], [], [], [], []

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
        if tag == 'a':
            self.anchors.append(a)
        for k, v in attrs:
            lk = k.lower()
            if lk == 'style':
                self.issues.append(f'style= attribute on <{tag}>')
            if lk.startswith('on'):
                self.issues.append(f'event-handler attribute {k}= on <{tag}>')
            v = v or ''
            if lk in URL_ATTRS and ABS.search(v.strip()) and not (tag == 'a' and lk == 'href' and v.strip() in OFFICIAL_LINKS):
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


def scan_html(ac, rel):
    """No inline <script> or <style>, no style= or on*= attributes, no URL to another origin, a same-origin stylesheet."""
    html = open(os.path.join(SITE, rel), encoding='utf-8').read()
    s = Scan()
    s.feed(html)
    inline = [i for i in s.issues if 'inline' in i]
    attrs = [i for i in s.issues if i.startswith('style=')]
    handlers = [i for i in s.issues if i.startswith('event-handler')]
    urls = [i for i in s.issues if i not in inline + attrs + handlers]
    check(f'{ac} {rel}: no inline <script> or <style>', not inline, inline)
    check(f'{ac} {rel}: no style= attributes', not attrs, attrs)
    check(f'{ac} {rel}: no event-handler (on*=) attributes', not handlers, handlers)
    check(f'{ac} {rel}: no URL to another origin (no absolute or protocol-relative URL)', not urls, urls)
    sheets = [a.get('href') for a in s.links if 'stylesheet' in (a.get('rel') or '').lower()]
    check(f'{ac} {rel}: loads a same-origin stylesheet', sheets and all(h and not ABS.search(h) for h in sheets), sheets)
    return s


def site_files(ext=None):
    out = []
    for dirpath, _, files in os.walk(SITE):
        for f in files:
            if ext is None or f.lower().endswith(ext):
                out.append(os.path.relpath(os.path.join(dirpath, f), SITE).replace(os.sep, '/'))
    return sorted(out)


def t_static():
    for name, fn in PAGES.items():
        p = os.path.join(SITE, fn)
        if not check(f'E5-AC1 {fn} exists in {os.path.relpath(SITE, ROOT)}', os.path.isfile(p), p):
            continue
        scan_html('E5-AC2', fn)
    # every CSS file in the site: no external url() or @import, no expression()
    for rel in site_files('.css'):
        css = open(os.path.join(SITE, rel), encoding='utf-8').read()
        ext = [u for u in css_urls(css) if ABS.search(u) or re.match(r'\s*(javascript|blob):', u, re.I)]
        check(f'E5-AC2 F1-AC2 {rel}: no url() or @import to another origin', not ext, ext)


def t_f1_static():
    """F1-AC2 on every served .html; F1-AC9 no claude:search meta; F1-AC1 the home page's links.
    The game's name is caught by the content check (t_content_check): its title's last word is on content/denylist.json."""
    htmls = site_files(('.html', '.htm'))
    for name, (_, fn, _) in APP_PAGES.items():
        check(f'F1-AC1 {fn} exists in {os.path.relpath(SITE, ROOT)}', os.path.isfile(os.path.join(SITE, fn)), fn)
    for rel in htmls:
        if rel in PAGES.values():
            continue  # already scanned under E5-AC2 (same rules)
        sc = scan_html('F1-AC2', rel)
        if rel == 'index.html':
            hrefs = [a.get('href') or '' for a in sc.anchors]
            for target in ('/builder/', '/tracker/'):
                check(f'F1-AC1 index.html: the home page links to {target}', any(h in (target, target + 'index.html') for h in hrefs), hrefs)
    for rel in htmls:
        text = open(os.path.join(SITE, rel), encoding='utf-8', errors='replace').read()
        metas = re.findall(r'<meta\b[^>]*claude:search[^>]*>', text, re.I)
        check(f'F1-AC9 {rel}: no claude:search meta tag', not metas, metas[:2])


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
    dist = os.path.dirname(SITE)
    if os.path.basename(SITE) == 'site' and os.path.basename(dist) == 'dist':
        r = subprocess.run(['node', 'scripts/check-content.mjs', os.path.relpath(dist, ROOT)], cwd=ROOT, capture_output=True,
                           text=True, timeout=120)
        check('F1-AC9 the content check passes on dist/', r.returncode == 0, (r.stdout + r.stderr)[-600:])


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


# AC ids per kind of page: E5 (holding, maintenance) or F1 (home, builder, tracker on the demo app)
IDS = {'E5': {'load': 'E5-AC1', 'csp': 'E5-AC2', 'style': 'E5-AC1', 'csp0': 'E5-AC2', 'origin': 'E5-AC2', 'bad': 'E5-AC2',
              'scroll': 'E5-AC4', 'console': 'E5-AC4', 'axe': 'E5-AC4', 'dom': 'E5-AC2'},
       'F1': {'load': 'F1-AC1', 'csp': 'F1-AC2', 'style': 'F1-AC1', 'csp0': 'F1-AC2 F1-AC3', 'origin': 'F1-AC4', 'bad': 'F1-AC1',
              'scroll': 'F1-AC10', 'console': 'F1-AC10', 'axe': 'F1-AC10', 'dom': 'F1-AC2'}}

# The rendered DOM after load (F1-AC2): no inline <script> or <style>, no on*= attribute, no URL to another origin.
# (style= is not checked here: el.style.setProperty, which F1-AC2 asks for, also shows as a style attribute; a style=
# in markup is caught by the CSP instead, as a style-src violation.)
DOM_SCAN = r"""(official) => {
  const out = [];
  for (const el of document.querySelectorAll('*')) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' && !el.getAttribute('src')) out.push('inline <script> in the DOM');
    if (tag === 'style') out.push('<style> element in the DOM');
    for (const a of el.attributes) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on')) out.push(`${n}= on <${tag}>`);
      if (['href', 'src', 'action', 'formaction', 'poster', 'data', 'srcset', 'xlink:href'].includes(n)) {
        const v = a.value.trim();
        if (/^(javascript|vbscript):/i.test(v)) out.push(`${n}="${v.slice(0, 40)}" on <${tag}>`);
        if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(v) && !(tag === 'a' && n === 'href' && official.includes(v))) {
          try { if (new URL(v, location.href).origin !== location.origin) out.push(`${n}="${v}" on <${tag}>`); }
          catch (e) { out.push(`${n}="${v}" on <${tag}> (bad URL)`); }
        }
      }
    }
  }
  return out;
}"""


def t_page(browser, base, name, fn, vp, scheme, results, kind='E5', ready=None):
    ids = IDS[kind]
    tag = f'{name}@{vp[0]}-{scheme}'
    ctx, p, outside, bad = new_page(browser, base, vp, scheme, tag)
    n0 = len(ERRORS)
    resp = p.goto(f'{base}/{fn.lstrip("/")}')
    if ready:
        p.wait_for_selector(ready, timeout=10000)
    p.wait_for_load_state('networkidle')
    check(f'{ids["load"]} {tag}: page loads (HTTP {resp.status if resp else None})', resp is not None and resp.status == 200)
    csp_hdr = resp.headers.get('content-security-policy') if resp else None
    check(f'{ids["csp"]} {tag}: served under the E1 Content-Security-Policy', csp_hdr == CSP, csp_hdr)
    text = p.inner_text('body')
    if name == 'holding':
        check(f'E5-AC1 {tag}: says the tools are coming soon', re.search(r'coming\s+soon', text, re.I), text[:300])
    elif name == 'maintenance':
        check(f'E5-AC1 {tag}: says the site is resting', re.search(r'\bresting\b', text, re.I), text[:300])
        check(f'E5-AC1 {tag}: says to come back later', re.search(r'come\s+back', text, re.I) and re.search(r'later', text, re.I), text[:300])
    elif name == 'home':
        paths = p.evaluate("() => [...document.querySelectorAll('a[href]')].map(a => new URL(a.href).pathname)")
        for target in ('/builder/', '/tracker/'):
            check(f'F1-AC1 {tag}: the home page links to {target}', any(x in (target, target + 'index.html') for x in paths), paths)
    f = fonts(p)
    loaded = {x['family'] for x in f['all'] if x['status'] == 'loaded'}
    check(f'{ids["style"]} {tag}: Bungee loads (document.fonts)', 'Bungee' in loaded, f)
    check(f'{ids["style"]} {tag}: Barlow loads (document.fonts)', 'Barlow' in loaded, f)
    check(f'{ids["style"]} {tag}: Bungee and Barlow are used on the page', 'Bungee' in f['used'] and 'Barlow' in f['used'], f['used'])
    if kind == 'F1':
        dom = p.evaluate(DOM_SCAN, list(OFFICIAL_LINKS))
        check(f'{ids["dom"]} {tag}: the rendered DOM has no inline script or style, no on*= attribute, no URL to another origin',
              not dom, dom[:10])
    csp = p.evaluate('window.__csp')
    check(f'{ids["csp0"]} {tag}: zero CSP violations', not csp, csp)
    check(f'{ids["origin"]} {tag}: nothing requested from another origin', not outside, outside)
    check(f'{ids["bad"]} {tag}: no failed same-origin requests (4xx/5xx)', not bad, bad)
    if vp[0] == 390:
        sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
        check(f'{ids["scroll"]} {tag}: no sideways scroll at 390 px', sw[0] <= sw[1] + 1, sw)
    check(f'{ids["console"]} {tag}: zero console errors', len(ERRORS) == n0, ERRORS[n0:])
    results[(name, vp[0], scheme)] = bg(p)
    p.screenshot(path=f'{SHOTS}/{name}-{vp[0]}-{scheme}.png', full_page=True)
    ctx.close()


def t_home_links(browser, base):
    """F1-AC1: following the home page's links opens the builder and the tracker."""
    for target, ready in (('/builder/', APP_PAGES['builder'][2]), ('/tracker/', APP_PAGES['tracker'][2])):
        ctx, p, outside, bad = new_page(browser, base, (1200, 900), 'light', f'home-link{target}')
        p.goto(f'{base}/')
        link = p.locator(f'a[href="{target}"], a[href="{target}index.html"]').first
        if not check(f'F1-AC1 home: a link to {target} is on the page', link.count() == 1):
            ctx.close()
            continue
        link.click()
        try:
            p.wait_for_selector(ready, timeout=10000)
            ok = True
        except Exception:  # noqa: BLE001
            ok = False
        check(f'F1-AC1 home: following the {target} link opens that page', ok and p.url.startswith(f'{base}{target}'), p.url)
        ctx.close()


def t_builder_samples(browser, base):
    """F1-AC9: the served builder's samples come from DCCSamples: still exactly three, shown on the party tab."""
    ctx, p, outside, bad = new_page(browser, base, (1200, 900), 'light', 'builder-samples')
    p.goto(f'{base}/builder/')
    p.wait_for_selector(APP_PAGES['builder'][2], timeout=10000)
    names = p.evaluate("""() => (window.DCCSamples && Array.isArray(DCCSamples.DRAFTS)) ? DCCSamples.DRAFTS.map(d => d.n) : null""")
    check('F1-AC9 builder: window.DCCSamples.DRAFTS holds exactly three drafts (Dana, Marcus, Sam)',
          names is not None and [re.sub(r' \(sample\)$', '', n) for n in names] == ['Dana', 'Marcus', 'Sam'], names)
    p.click('#t-party')
    p.wait_for_selector('#pbody table', timeout=10000)
    text = p.inner_text('#pbody')
    check('F1-AC9 builder: the party tab shows the three samples', all(n in text for n in ('Dana', 'Marcus', 'Sam')), text[:300])
    check('F1-AC9 builder: the party tab shows no fourth crawler', p.locator('#pbody table.stack').first.locator('tbody tr').count() == 3,
          p.locator('#pbody table.stack').first.locator('tbody tr').count())
    ctx.close()


def t_axe(browser, base, name, fn, vp, scheme, kind='E5', ready=None):
    ac = IDS[kind]['axe']
    tag = f'{name}@{vp[0]}-{scheme}'
    if not check(f'{ac} {tag}: axe-core available (vendor/node_modules/axe-core or pip axe-playwright-python)', AXE, AXE_PATHS):
        return
    # axe is injected into a context that bypasses the CSP; the CSP itself is checked in t_page
    ctx, p, outside, bad = new_page(browser, base, vp, scheme, f'axe-{tag}', bypass_csp=True)
    p.goto(f'{base}/{fn.lstrip("/")}')
    if ready:
        p.wait_for_selector(ready, timeout=10000)
    p.wait_for_load_state('networkidle')
    p.evaluate('async () => { await document.fonts.ready; }')
    p.add_script_tag(path=AXE)
    v = p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
    check(f'{ac} {tag}: axe-core reports no violations', not v, '; '.join(v)[:700])
    ctx.close()


def main():
    print(f'# test_site.py site {SITE}', flush=True)
    section('E5-AC2 static', t_static)
    section('F1-AC2 static', t_f1_static)
    section('E5-AC5', t_fonts_licence)
    section('E5-AC3', t_content_check)
    srv, base = start_server()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            groups = [('E5', name, fn, None) for name, fn in PAGES.items()] + \
                     [('F1', name, path, ready) for name, (path, _, ready) in APP_PAGES.items()]
            for kind, name, fn, ready in groups:
                file = fn if kind == 'E5' else APP_PAGES[name][1]
                if not os.path.isfile(os.path.join(SITE, file)):
                    check(f'{IDS[kind]["load"]} {name}: {file} is in {os.path.relpath(SITE, ROOT)} (browser checks skipped)', False, SITE)
                    continue
                results = {}
                for vp in VIEWPORTS:
                    for scheme in ('light', 'dark'):
                        section(f'{kind} {name}@{vp[0]}-{scheme}', t_page, browser, base, name, fn, vp, scheme, results, kind, ready)
                        section(f'{IDS[kind]["axe"]} axe {name}@{vp[0]}-{scheme}', t_axe, browser, base, name, fn, vp, scheme, kind, ready)
                if name in ('holding', 'maintenance', 'home'):
                    for w in (1200, 390):
                        lt, dk = results.get((name, w, 'light')), results.get((name, w, 'dark'))
                        check(f'{IDS[kind]["style"]} {name}@{w}: light and dark modes differ (page background)', lt and dk and lt != dk, [lt, dk])
            if os.path.isfile(os.path.join(SITE, 'index.html')):
                section('F1-AC1 home links', t_home_links, browser, base)
            if os.path.isfile(os.path.join(SITE, 'builder', 'index.html')):
                section('F1-AC9 builder samples', t_builder_samples, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('E5-AC4 F1-AC10 zero uncaught console errors overall', not ERRORS, '\n'.join(ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_site.json', 'w') as f:
        json.dump({'suite': 'test_site', 'site': SITE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
