#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZA on the tracker page without a party: the header's character code button
(ZA2-AC4), the folded Add an item form on the Gear tab (ZA5-AC3), the old device tracker on the table (ZA3-AC6) and its
way home (ZA1-AC1). Written from docs/SPEC.md "Workstream ZA" and the tracker as it was before it (commit 0317882);
nothing here reads the Z build.

Usage: node build.mjs && python3 tests/e2e/tracker/test_z_tracker.py [dist/site]
       (scripts/test.sh passes dist/tracker.html, or --base-url in served mode: both are ignored; this suite always
       serves dist/site itself, since it needs the table's tracker file, dist/site/tracker/table.html, next to the demo's)
Writes reports/test_z_tracker.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

Readings (where the spec leaves a detail open):
ZT1 ZA2-AC4 "reads Copy character code": the button's text (crawler-code-head) holds "Copy character code" until it is
    pressed (then "Copied", V2-AC5), and nothing in it says "crawler code".
ZT2 ZA5-AC3 "folded": before kit-add-open is pressed, kit-add-name, kit-add-go, kit-add-code and kit-add-code-go are not
    visible; kit-add-open is a button reading "Add an item" (44 px). Once open they are visible. An add (a typed
    item) and an error (kit-add-go with an empty name, which puts a message in kit-msg) both leave kit-add-name visible.
ZT3 ZA3-AC6 the table's /tracker/ is dist/site/tracker/table.html (<meta name="dcc-library" content="api">), served here at
    /tracker/table.html; GET /api/me is answered 200 with a test caller, as on the table. tracker-old is the first
    notice in the page body under the header, reads "This is the old device tracker. Your games and characters are
    on the front page." and holds a link to "/". party-start is absent or not visible. The demo /tracker/ shows
    party-start and no tracker-old.
ZT4 ZA1-AC1 on the table's /tracker/: one home-link (<a href="/">Home</a>) before the one logout, in the same parent.
"""
import sys, os, re, json, subprocess, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import serve  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--') and not a.startswith('http')]
SITE = os.path.abspath(ARGS[0]) if ARGS and os.path.isdir(ARGS[0]) else ROOT + '/dist/site'
REPORTS = ROOT + '/reports'
GOLD = {c['id']: c for c in json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']}
ME = {'email': 'gm@example.test', 'gm': True, 'parties': []}
OLD = 'This is the old device tracker. Your games and characters are on the front page.'
passed, failed, ERRORS = [], [], []


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        failed.append({'id': cid, 'detail': str(detail)[:800]})
        print('FAIL', cid, '::', str(detail)[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')


def code5():
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "process.stdout.write(R.encode(d));")
    return subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(GOLD[5]['draft']),
                          capture_output=True, text=True, check=True).stdout


def T(p, tid):
    return p.get_by_test_id(tid)


def vis(loc):
    return loc.count() > 0 and loc.first.is_visible()


def open_page(browser, base, path, tag, table=False, vp=(1200, 900)):
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, permissions=['clipboard-read', 'clipboard-write'])
    ctx.set_default_timeout(5000)
    outside = []

    def route(r):
        url = r.request.url
        if url.startswith(base + '/api/'):
            if table and url == base + '/api/me':
                r.fulfill(status=200, content_type='application/json', body=json.dumps(ME), headers={'cache-control': 'no-store'})
            else:
                r.fulfill(status=404, content_type='application/json', body='{"error":"not_found"}')
        elif url.startswith(base + '/') or url.startswith(('data:', 'blob:', 'about:')):
            r.continue_()
        else:
            outside.append(url)
            r.abort()
    ctx.route('**/*', route)
    p = ctx.new_page()
    p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    p.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and ERRORS.append(f'{tag} console: {m.text}'))
    p.goto(base + path)
    p.wait_for_selector('[data-testid="app-title"]', timeout=10000)
    ctx.outside = outside
    return ctx, p


def tab(p, name):
    t = T(p, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        t.first.click()


def import_one(p, code):
    tab(p, 'party')
    T(p, 'import-code').first.fill(code)
    T(p, 'import-add').first.click()
    for _ in range(30):
        if vis(T(p, 'dup-prompt')):
            T(p, 'dup-replace').first.click()
        elif vis(T(p, 'cw-prompt')):
            T(p, 'cw-die-1d6').first.click()
            T(p, 'cw-stat-STR').first.click()
            T(p, 'cw-confirm').first.click()
        else:
            break
        p.wait_for_timeout(100)
    p.locator('[data-testid="party-row"]').first.locator('[data-testid="party-row-name"]').first.click()
    tab(p, 'status')


# ------------------------------------------------------------------ ZA2-AC4 the header's character code button
def t_code_head(browser, base):
    ctx, p = open_page(browser, base, '/tracker/', 'z2-head')
    import_one(p, code5())
    hd = T(p, 'crawler-code-head')
    t = hd.first.inner_text() if hd.count() else ''
    check('ZA2-AC4 ZT1 crawler-code-head reads "Copy character code"', 'Copy character code' in t, t)
    check('ZA2-AC4 ZT1 ... and says "crawler code" nowhere', 'crawler code' not in t.lower(), t)
    ctx.close()


# ------------------------------------------------------------------ ZA5-AC3 the folded Add an item form
FORM = ['kit-add-name', 'kit-add-go', 'kit-add-code', 'kit-add-code-go']


def t_fold(browser, base):
    for vp in ((1200, 900), (390, 800)):
        tag = f'{vp[0]}px'
        ctx, p = open_page(browser, base, '/tracker/', f'z5-fold-{tag}', vp=vp)
        import_one(p, code5())
        tab(p, 'kit')
        T(p, 'kit-gold').first.wait_for(timeout=5000) if T(p, 'kit-gold').count() else p.wait_for_timeout(300)
        btn = T(p, 'kit-add-open')
        check(f'ZA5-AC3 ZT2 {tag}: the Gear tab has kit-add-open, a button reading "Add an item"',
              vis(btn) and btn.first.evaluate('(e) => e.tagName') == 'BUTTON' and btn.first.inner_text().strip() == 'Add an item',
              btn.count() and btn.first.inner_text())
        if btn.count():
            h = btn.first.bounding_box()['height'] if vis(btn) else 0
            check(f'ZA5-AC3 {tag}: kit-add-open is at least 44 px tall', h >= 43.5, h)
        shown = [t for t in FORM if vis(T(p, t))]
        check(f'ZA5-AC3 ZT2 {tag}: folded, the add form and the share-code box are not shown', not shown, shown)
        if not vis(btn):
            ctx.close()
            continue
        btn.first.click()
        p.wait_for_timeout(200)
        missing = [t for t in FORM if not vis(T(p, t))]
        check(f'ZA5-AC3 {tag}: opening shows the form with its K testids (kit-add-name, -go, -code, -code-go)', not missing, missing)
        T(p, 'kit-add-name').first.fill('Brass Spoon')
        T(p, 'kit-add-name').first.evaluate('e => e.blur()')
        T(p, 'kit-add-go').first.click()
        ok = False
        for _ in range(30):
            if p.locator('[data-testid="kit-item"]').filter(has_text='Brass Spoon').count():
                ok = True
                break
            p.wait_for_timeout(100)
        check(f'ZA5-AC3 {tag}: the opened form adds an item', ok, T(p, 'kit-msg').first.inner_text() if T(p, 'kit-msg').count() else '')
        check(f'ZA5-AC3 {tag}: after an add the form stays open', vis(T(p, 'kit-add-name')))
        T(p, 'kit-add-name').first.fill('')
        T(p, 'kit-add-go').first.click()
        p.wait_for_timeout(300)
        msg = T(p, 'kit-msg').first.inner_text().strip() if T(p, 'kit-msg').count() else ''
        check(f'ZA5-AC3 ZT2 {tag}: an add with no name gives an error in kit-msg', bool(msg), msg)
        check(f'ZA5-AC3 {tag}: after an error the form stays open', vis(T(p, 'kit-add-name')))
        ctx.close()


# ------------------------------------------------------------------ ZA3-AC6 and ZA1-AC1 the table's /tracker/
HOME = """() => { const h = [...document.querySelectorAll('[data-testid="home-link"]')], l = [...document.querySelectorAll('[data-testid="logout"]')];
    const a = h[0], b = l[0];
    return { home: h.length, logout: l.length, href: a ? a.getAttribute('href') : null, text: a ? a.textContent.trim() : null,
             tag: a ? a.tagName : null, same: !!a && !!b && a.parentElement === b.parentElement,
             before: !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
             hh: a ? a.getBoundingClientRect().height : 0 }; }"""


def t_old(browser, base):
    ctx, p = open_page(browser, base, '/tracker/table.html', 'z3-old', table=True)
    try:
        T(p, 'tracker-old').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    old = T(p, 'tracker-old')
    t = re.sub(r'\s+', ' ', old.first.inner_text()).strip() if old.count() else ''
    check('ZA3-AC6 ZT3 the table\'s /tracker/ shows tracker-old', vis(old), old.count())
    check('ZA3-AC6 ZT3 tracker-old reads the spec text', OLD in t.replace('’', "'"), t)
    links = old.first.evaluate("(e) => [e, ...e.querySelectorAll('a')].filter((a) => a.tagName === 'A').map((a) => a.getAttribute('href'))") if old.count() else []
    check('ZA3-AC6 ZT3 tracker-old links to the front page (/)', '/' in links, links)
    top = p.evaluate("""() => { const o = document.querySelector('[data-testid="tracker-old"]'); if (!o) return null;
        const r = o.getBoundingClientRect().top;
        const others = [...document.querySelectorAll('main [data-testid], #view [data-testid]')].filter((x) => !o.contains(x) && !x.contains(o)
            && x.getClientRects().length && !x.closest('header') && x.getBoundingClientRect().top < r - 1).map((x) => x.getAttribute('data-testid'));
        return others; }""")
    check('ZA3-AC6 ZT3 tracker-old is at the top (no content testid above it, the header aside)', top == [], top)
    check('ZA3-AC6 the "Start a live party" card (party-start) is not shown on the table', not vis(T(p, 'party-start')), T(p, 'party-start').count())
    try:
        T(p, 'logout').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    h = p.evaluate(HOME)
    check('ZA1-AC1 ZT4 the table\'s /tracker/ has one home-link, <a href="/">Home</a>', h['home'] == 1 and h['tag'] == 'A' and h['href'] == '/'
          and h['text'] == 'Home', h)
    check('ZA1-AC1 ZT4 ... before the one logout, in the same row, 44 px tall', h['logout'] == 1 and h['same'] and h['before'] and h['hh'] >= 43.5, h)
    ctx.close()
    ctx, p = open_page(browser, base, '/tracker/', 'z3-demo')
    p.wait_for_timeout(400)
    check('ZA3-AC6 the demo /tracker/ keeps party-start and shows no tracker-old', vis(T(p, 'party-start')) and T(p, 'tracker-old').count() == 0,
          [T(p, 'party-start').count(), T(p, 'tracker-old').count()])
    check('ZA1-AC1 the demo /tracker/ has no home-link and no logout', T(p, 'home-link').count() == 0 and T(p, 'logout').count() == 0)
    ctx.close()


def main():
    print(f'# test_z_tracker.py site {SITE}', flush=True)
    if not check('Z tracker/table.html and tracker/index.html are built', os.path.isfile(SITE + '/tracker/table.html'), SITE):
        return finish()
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZA2-AC4 header code', t_code_head, browser, base)
            section('ZA5-AC3 fold', t_fold, browser, base)
            section('ZA3-AC6 old tracker', t_old, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('Z zero uncaught page or console errors', not ERRORS, '\n'.join(ERRORS[:20]))
    finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_z_tracker.json', 'w') as f:
        json.dump({'suite': 'test_z_tracker', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
