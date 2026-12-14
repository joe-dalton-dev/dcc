#!/usr/bin/env python3
"""Browser checks for the guided tour (SPEC G1-AC5, with G1-AC1 and G1-AC4 in the browser).

Usage: python3 tests/e2e/site/test_tour.py [dist/site]   (a directory; a file path means its directory)
Writes reports/test_tour.json ({"suite","passed","failed"}) and screenshots in reports/tour-shots/.
Every check id starts with the AC id it covers. Exit code 1 if any check failed.

dist/site is served from 127.0.0.1 by tests/support/serve.py with the demo's E1 headers (from src/worker/headers.js).
The run is offline: any request that is not to that server is aborted and recorded as a failure.
axe-core comes from vendor/node_modules/axe-core/axe.min.js (or pip axe-playwright-python), loaded as in test_site.py.

G1-AC5: /tour/ answers 200; every image loads (naturalWidth > 0; lazy images are scrolled into view first); every
same-origin link on the page answers 200 (the direct answer, redirects not followed); no axe-core violations at 390 and
1200 px, light and dark; no sideways scroll at 390 px; zero console errors; zero securitypolicyviolation events; no
request to another origin; link-buttons at least 44 px tall. Test writer's reading (R6): the link-buttons are the
`a.go` links and the `a[data-testid="tour-try"]` links on the tour page.
Also G1-AC1 (the rendered page loads exactly one script, /js/notice.js, and no inline script: lead decision
11 Dec, Workstream N) and G1-AC4 (the home page's tour link opens /tour/).
"""
import sys, os, json, traceback
from urllib.parse import urlsplit, urldefrag

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import serve  # noqa: E402
import rules_gate  # noqa: E402  (the official link URLs, N2-AC1)
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
_arg = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/site'
SITE = _arg if os.path.isdir(_arg) or not os.path.splitext(_arg)[1] else os.path.dirname(_arg)
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/tour-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
TOUR = '/tour/'
READY = 'ol[data-testid="tour-steps"]'
BUTTONS = 'a.go, a[data-testid="tour-try"]'  # R6
TABLE_FILES = {'/run/': '/table/run/', '/play/': '/table/play/'}  # ZA3-AC4: table routes and their files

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


# lead decision 11 Dec, Workstream N: accept exactly the two official links, on <a href> only.
# N2-AC1: the fan-project notice and the rules gate link to the official rules (plain navigation, never loaded by the
# page; N2-AC2 keeps the no-request checks). These two URLs, on <a href> only, are the one exception to "no URL to
# another origin".
OFFICIAL_LINKS = (rules_gate.CORE_URL, rules_gate.STARTER_URL)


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


def load_all_images(p):
    """Scroll each image into view (lazy ones load only then) and wait until it has finished loading."""
    imgs = p.locator('img')
    for i in range(imgs.count()):
        imgs.nth(i).scroll_into_view_if_needed(timeout=5000)
    try:
        p.wait_for_function('() => [...document.images].every(i => i.complete)', timeout=10000)
    except Exception:  # noqa: BLE001
        pass
    p.evaluate('() => window.scrollTo(0, 0)')
    return p.evaluate("""() => [...document.images].map(i => ({ src: i.getAttribute('src'), complete: i.complete,
        w: i.naturalWidth, h: i.naturalHeight }))""")


def t_page(browser, base, vp, scheme):
    tag = f'tour@{vp[0]}-{scheme}'
    ctx, p, outside, bad = new_page(browser, base, vp, scheme, tag)
    n0 = len(ERRORS)
    resp = p.goto(base + TOUR)
    check(f'G1-AC5 {tag}: /tour/ answers 200', resp is not None and resp.status == 200, resp.status if resp else None)
    p.wait_for_selector(READY, timeout=10000)
    p.wait_for_load_state('networkidle')
    csp_hdr = resp.headers.get('content-security-policy') if resp else None
    check(f'G1-AC5 {tag}: served under the demo E1 Content-Security-Policy',
          csp_hdr == serve.demo_headers().get('Content-Security-Policy'), csp_hdr)
    # lead decision 11 Dec, Workstream N: exactly one script, /js/notice.js, and no inline script.
    scripts = p.evaluate("() => [...document.scripts].map(s => [s.getAttribute('src'), s.textContent.trim()])")
    check(f'G1-AC1 {tag}: the rendered page loads exactly one script, /js/notice.js, and no inline script',
          scripts == [['/js/notice.js', '']], scripts)
    imgs = load_all_images(p)
    p.wait_for_load_state('networkidle')
    check(f'G1-AC5 {tag}: the page has images', len(imgs) > 0, imgs)
    broken = [i for i in imgs if not (i['complete'] and i['w'] > 0)]
    check(f'G1-AC5 {tag}: every image loads (naturalWidth > 0)', imgs and not broken, broken)
    small = p.evaluate("""(sel) => [...document.querySelectorAll(sel)].map(a => {
        const r = a.getBoundingClientRect(); return { href: a.getAttribute('href'), text: a.textContent.trim(), h: r.height,
        shown: r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== 'hidden' }; })""", BUTTONS)
    check(f'G1-AC5 {tag}: the page has link-buttons (a.go or a[data-testid="tour-try"])', small, small)
    short = [b for b in small if not b['shown'] or b['h'] < 44]
    check(f'G1-AC5 {tag}: every link-button is shown and at least 44 px tall', small and not short, short)
    if vp[0] == 390:
        sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
        check(f'G1-AC5 {tag}: no sideways scroll at 390 px', sw[0] <= sw[1] + 1, sw)
    csp = p.evaluate('window.__csp')
    check(f'G1-AC5 {tag}: zero securitypolicyviolation events', not csp, csp)
    check(f'G1-AC5 {tag}: no request to another origin', not outside, outside)
    check(f'G1-AC5 {tag}: no failed same-origin requests (4xx/5xx)', not bad, bad)
    check(f'G1-AC5 {tag}: zero console errors', len(ERRORS) == n0, ERRORS[n0:])
    p.screenshot(path=f'{SHOTS}/tour-{vp[0]}-{scheme}.png', full_page=True)
    ctx.close()


def t_links(browser, base):
    """Every same-origin link on the tour page answers 200 (the direct answer, no redirect followed)."""
    ctx, p, outside, bad = new_page(browser, base, (1200, 900), 'light', 'tour-links')
    p.goto(base + TOUR)
    p.wait_for_selector(READY, timeout=10000)
    hrefs = p.evaluate("() => [...document.querySelectorAll('a[href]')].map(a => a.href)")
    origin = '{0.scheme}://{0.netloc}'.format(urlsplit(base))
    same = sorted({urldefrag(h)[0] for h in hrefs if h.startswith(origin + '/') or h == origin})
    check('G1-AC5 tour: the page has same-origin links', same, hrefs)
    for url in same:
        # ZA3-AC4: the tour's play and run steps link to /play/ and /run/, which the table's Worker serves from
        # /table/play/ and /table/run/ (src/worker/table.js); this static server has only the files, so those two
        # are asked for at their file paths.
        path = urlsplit(url).path
        served = TABLE_FILES.get(path)
        r = ctx.request.get(origin + served if served else url, max_redirects=0)
        check(f'G1-AC5 tour: link {path} answers 200', r.status == 200, r.status)
    other = [h for h in hrefs if not (h.startswith(origin + '/') or h == origin) and h not in OFFICIAL_LINKS]
    check('G1-AC5 tour: no link to another origin (N2-AC1: except the official rules links)', not other, other)
    ctx.close()


def t_axe(browser, base, vp, scheme):
    tag = f'tour@{vp[0]}-{scheme}'
    if not check(f'G1-AC5 {tag}: axe-core available (vendor/node_modules/axe-core or pip axe-playwright-python)', AXE, AXE_PATHS):
        return
    # axe is injected into a context that bypasses the CSP; the CSP itself is checked in t_page
    ctx, p, outside, bad = new_page(browser, base, vp, scheme, f'axe-{tag}', bypass_csp=True)
    p.goto(base + TOUR)
    p.wait_for_selector(READY, timeout=10000)
    load_all_images(p)
    p.wait_for_load_state('networkidle')
    p.evaluate('async () => { await document.fonts.ready; }')
    p.add_script_tag(path=AXE)
    v = p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
    check(f'G1-AC5 {tag}: axe-core reports no violations', not v, '; '.join(v)[:700])
    ctx.close()


def t_home_link(browser, base):
    """G1-AC4 in the browser: the home page's tour link opens /tour/."""
    for vp in VIEWPORTS:
        tag = f'home@{vp[0]}'
        ctx, p, outside, bad = new_page(browser, base, vp, 'light', f'home-tour-{tag}')
        p.goto(base + '/')
        link = p.locator('a[data-testid="home-tour"][href="/tour/"]')
        if not check(f'G1-AC4 {tag}: a[data-testid="home-tour"][href="/tour/"] is on the home page', link.count() >= 1, link.count()):
            ctx.close()
            continue
        with p.expect_navigation(timeout=10000) as nav:
            link.first.click()
        resp = nav.value
        try:
            p.wait_for_selector(READY, timeout=10000)
            ok = True
        except Exception:  # noqa: BLE001
            ok = False
        check(f'G1-AC4 {tag}: following the home page tour link opens /tour/ (200)',
              ok and urlsplit(p.url).path == TOUR and resp is not None and resp.status == 200,
              [p.url, resp.status if resp else None])
        check(f'G1-AC4 {tag}: no request to another origin on the way', not outside, outside)
        ctx.close()


def main():
    print(f'# test_tour.py site {SITE}', flush=True)
    page = os.path.join(SITE, 'tour', 'index.html')
    have_tour = check(f'G1-AC1 tour/index.html is in {os.path.relpath(SITE, ROOT)}', os.path.isfile(page), page)
    if not have_tour:
        check('G1-AC5 tour: browser checks on /tour/ skipped (no tour page)', False, SITE)
    if os.path.isdir(SITE):
        srv, base = serve.start(SITE, 0)
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                if have_tour:
                    for vp in VIEWPORTS:
                        for scheme in ('light', 'dark'):
                            section(f'G1-AC5 tour@{vp[0]}-{scheme}', t_page, browser, base, vp, scheme)
                            section(f'G1-AC5 axe tour@{vp[0]}-{scheme}', t_axe, browser, base, vp, scheme)
                    section('G1-AC5 links', t_links, browser, base)
                section('G1-AC4 home link', t_home_link, browser, base)
                browser.close()
        finally:
            srv.shutdown()
    check('G1-AC5 zero uncaught console errors overall', not ERRORS, '\n'.join(ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_tour.json', 'w') as f:
        json.dump({'suite': 'test_tour', 'site': SITE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
