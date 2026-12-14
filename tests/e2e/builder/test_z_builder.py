#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZA in the builder: the way home on the table's builder (ZA1-AC2), one name per
thing (ZA2-AC3) and the demo leftovers (ZA3-AC5). Written from docs/SPEC.md "Workstream ZA" and the builder as it was
before it (commit 0317882); nothing here reads the Z build.

Usage: node build.mjs && python3 tests/e2e/builder/test_z_builder.py [dist/site]
       (scripts/test.sh passes dist/builder.html, or --base-url in served mode: both are ignored, and this suite
       always serves dist/site itself, since it needs the table's builder file next to the demo's)
Writes reports/test_z_builder.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

The table's builder is dist/site/builder/table.html (<meta name="dcc-characters" content="api">): the Worker serves it at
/builder/ on the table, tests/support/serve.py at /builder/table.html. The demo builder is /builder/ (no meta). Any
/api/ request is answered 404 by Playwright; nothing leaves the server.

Readings (where the spec leaves a detail open):
ZB1 ZA1-AC2 home-link and logout: each is shown once in the page header (`header`), home-link is an <a href="/"> reading
    "Home", it comes before logout in the same parent element (the same row), and both are at least 44 px tall.
ZB2 ZA2-AC3 the last step ("Your sheet") is reached as the other builder suites do: seed localStorage dccgen-draft5 with a
    golden crawler, reload, press the last step pip. "Labelled": the sheet-code field's <label> (or aria-label) text.
ZB3 ZA2-AC3 the copy message is read in #imsg (or anywhere in the page) after #cpCode is pressed.
ZB4 ZA2-AC3 "the save hint": the builder's message when the browser keeps nothing (today "... Copy your party code to
    keep your crawler."). It is brought out by making localStorage.setItem throw for the party key (dccgen-party5)
    and pressing Save crawler (#toParty) on the demo builder.
ZB5 ZA3-AC5 "not shown": #t-party and #t-rules are absent or not visible, and #v-party and #v-rules are not visible,
    also when the page is opened at #party or #rules (the intake shows instead). The demo builder shows both tabs.
"""
import sys, os, re, json, traceback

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
TABLE = '/builder/table.html'
DEMO = '/builder/'
COPY_MSG = 'Character code copied. Send it to your DM.'  # ZB3-AC1
passed, failed, ERRORS = [], [], []
INIT = """window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));"""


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


def open_page(browser, base, path, tag, vp=(1200, 900)):
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, permissions=['clipboard-read', 'clipboard-write'])
    ctx.set_default_timeout(5000)
    outside = []

    def route(r):
        url = r.request.url
        if url.startswith(base + '/api/'):
            r.fulfill(status=404, content_type='application/json', body='{"error":"not_found"}')
        elif url.startswith(base + '/') or url.startswith(('data:', 'blob:', 'about:')):
            r.continue_()
        else:
            outside.append(url)
            r.abort()
    ctx.route('**/*', route)
    ctx.add_init_script(INIT)
    p = ctx.new_page()
    p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    p.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and ERRORS.append(f'{tag} console: {m.text}'))
    p.goto(base + path)
    p.wait_for_selector('#card', state='attached', timeout=8000)
    ctx.outside = outside
    return ctx, p


def to_finish(p, gid=5):
    """ZB2."""
    p.evaluate('(d) => localStorage.setItem("dccgen-draft5", JSON.stringify(d))', GOLD[gid]['draft'])
    p.reload()
    p.wait_for_selector('#card', state='attached')
    if p.locator('#t-intake').count() and p.locator('#t-intake').first.is_visible():
        p.click('#t-intake')
    p.locator('#pips [data-go]').last.dispatch_event('click')
    p.wait_for_selector('#cpCode', timeout=10000)


HEADER = """() => { const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const all = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)];
    const h = all('home-link'), l = all('logout');
    const a = h[0], b = l[0];
    return { home: h.length, logout: l.length, homeShown: shown(a), logoutShown: shown(b),
             inHeader: !!a && !!a.closest('header'), tag: a ? a.tagName : null, href: a ? a.getAttribute('href') : null,
             text: a ? a.textContent.trim() : null, sameRow: !!a && !!b && a.parentElement === b.parentElement,
             before: !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
             hh: a ? a.getBoundingClientRect().height : 0, lh: b ? b.getBoundingClientRect().height : 0 }; }"""


def t_home(browser, base):
    for vp in ((1200, 900), (390, 800)):
        tag = f'table builder {vp[0]}px'
        ctx, p = open_page(browser, base, TABLE, f'z1-{tag}', vp)
        try:
            p.locator('[data-testid="logout"]').first.wait_for(timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        h = p.evaluate(HEADER)
        check(f'ZA1-AC2 {tag}: the header shows logout once', h['logout'] == 1 and h['logoutShown'], h)
        check(f'ZA1-AC2 ZA1-AC1 {tag}: the header shows one home-link, an <a href="/"> reading "Home" (ZB1)',
              h['home'] == 1 and h['homeShown'] and h['inHeader'] and h['tag'] == 'A' and h['href'] == '/' and h['text'] == 'Home', h)
        check(f'ZA1-AC1 {tag}: home-link comes before logout, in the same row', h['sameRow'] and h['before'], h)
        check(f'ZA1-AC1 {tag}: home-link and logout are at least 44 px tall', h['hh'] >= 43.5 and h['lh'] >= 43.5, (h['hh'], h['lh']))
        sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
        check(f'ZA1-AC2 {tag}: no sideways scroll with the header links', sw[0] <= sw[1] + 1, sw)
        ctx.close()
    ctx, p = open_page(browser, base, DEMO, 'z1-demo')
    p.wait_for_timeout(500)
    h = p.evaluate(HEADER)
    check('ZA1-AC2 the demo builder shows neither home-link nor logout', h['home'] == 0 and h['logout'] == 0, h)
    ctx.close()


def t_names(browser, base, path, label):
    ctx, p = open_page(browser, base, path, f'z2-{label}')
    h1 = p.evaluate("() => [...document.querySelectorAll('h1')].map((h) => h.textContent.replace(/\\s+/g, ' ').trim())")
    check(f'ZA2-AC3 {label}: the <h1> reads "Make a character"', h1[:1] == ['Make a character'], h1)
    to_finish(p)
    lab = p.evaluate("""() => { const e = document.querySelector('[data-testid="sheet-code"]'); if (!e) return null;
        const l = e.labels && e.labels[0] ? e.labels[0].textContent : ''; return (l + ' ' + (e.getAttribute('aria-label') || '')).trim(); }""")
    check(f'ZA2-AC3 ZB2 {label}: the sheet-code field is labelled "Character code"', bool(lab) and re.match(r'^Character code\b', lab) is not None, lab)
    cp = p.locator('#cpCode')
    t = cp.first.inner_text().strip() if cp.count() else ''
    check(f'ZA2-AC3 {label}: #cpCode reads "Copy character code"', t == 'Copy character code', t)
    if cp.count():
        cp.first.click()
        ok = False
        for _ in range(30):
            if COPY_MSG in p.inner_text('body'):
                ok = True
                break
            p.wait_for_timeout(100)
        check(f'ZA2-AC3 ZB3 {label}: the copy message reads "{COPY_MSG}"', ok, p.inner_text('#imsg') if p.locator('#imsg').count() else '')
        check(f'ZA2-AC3 {label}: the page no longer says "Party code copied"', 'Party code copied' not in p.inner_text('body'))
    check(f'ZA2-AC3 {label}: the last step says "party code" nowhere', 'party code' not in p.locator('#card').inner_text().lower(),
          re.findall(r'[^.]*party code[^.]*', p.locator('#card').inner_text(), re.I)[:3])
    ctx.close()


def t_save_hint(browser, base):
    ctx, p = open_page(browser, base, DEMO, 'z2-hint')
    to_finish(p)
    p.evaluate("""() => { const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) { if (k === 'dccgen-party5') throw new Error('quota'); return set.call(this, k, v); }; }""")
    if not check('ZA2-AC3 ZB4 setup: the demo builder has Save crawler (#toParty)', p.locator('#toParty').count() == 1):
        ctx.close()
        return
    p.click('#toParty')
    p.wait_for_timeout(400)
    msg = p.inner_text('#imsg') if p.locator('#imsg').count() else p.inner_text('body')
    check('ZA2-AC3 ZB4 the save hint says "Copy your character code"', 'Copy your character code' in msg, msg)
    check('ZA2-AC3 ZB4 ... and not "Copy your party code"', 'Copy your party code' not in msg, msg)
    ctx.close()


TABS = """() => { const vis = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0
        && getComputedStyle(e).visibility !== 'hidden'; };
    return { tParty: vis('#t-party'), tRules: vis('#t-rules'), vParty: vis('#v-party'), vRules: vis('#v-rules'), vIntake: vis('#v-intake') }; }"""


def t_tabs(browser, base):
    for hash_ in ('', '#party', '#rules'):
        ctx, p = open_page(browser, base, TABLE + hash_, f'z3-table{hash_}')
        p.wait_for_timeout(300)
        st = p.evaluate(TABS)
        check(f'ZA3-AC5 ZB5 table builder{hash_ or ""}: no Party or GM rules tab (t-party, t-rules not shown)',
              not st['tParty'] and not st['tRules'], st)
        check(f'ZA3-AC5 ZB5 table builder{hash_ or ""}: their views are not shown and the intake is', not st['vParty'] and not st['vRules']
              and st['vIntake'], st)
        ctx.close()
    ctx, p = open_page(browser, base, DEMO, 'z3-demo')
    st = p.evaluate(TABS)
    check('ZA3-AC5 the demo builder keeps the Party and GM rules tabs', st['tParty'] and st['tRules'], st)
    p.click('#t-party')
    p.wait_for_timeout(200)
    check('ZA3-AC5 ... and the Party view opens there', p.evaluate(TABS)['vParty'])
    ctx.close()


def main():
    print(f'# test_z_builder.py site {SITE}', flush=True)
    if not check('Z builder/table.html and builder/index.html are built', os.path.isfile(SITE + '/builder/table.html')
                 and os.path.isfile(SITE + '/builder/index.html'), SITE):
        return finish()
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZA1-AC2 home and logout', t_home, browser, base)
            section('ZA2-AC3 table builder words', t_names, browser, base, TABLE, 'table builder')
            section('ZA2-AC3 demo builder words', t_names, browser, base, DEMO, 'demo builder')
            section('ZA2-AC3 save hint', t_save_hint, browser, base)
            section('ZA3-AC5 tabs', t_tabs, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('Z zero uncaught page or console errors', not ERRORS, '\n'.join(ERRORS[:20]))
    finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_z_builder.json', 'w') as f:
        json.dump({'suite': 'test_z_builder', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
