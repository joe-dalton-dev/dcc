#!/usr/bin/env python3
"""Browser checks for the table home page (SPEC H1-AC6, its page half).

Usage: python3 tests/e2e/table/test_table_home.py [dist/site]
Writes reports/test_table_home.json ({"suite","passed","failed"}) and screenshots in reports/table-shots/.
Every check id starts with the AC id it covers. Exit code 1 if any check failed.

dist/site is served from 127.0.0.1 by tests/support/serve.py (E1 CSP and Trusted Types as on every site). The page
is dist/site/table/index.html, opened at /table/ (the Worker serves it at / on the table; serve.py's / is the demo
home). GET /api/me is answered by Playwright from a fixture, so no Worker, D1 or Access is needed; any other request
that is not to the server is aborted and recorded as a failure.

H1-AC6: "The table home lists the caller's parties from /api/me, shows "New party" only to a GM, and uses only
DCCDom.html with escaped text." Test writer's readings (listed in the H1 test report; the spec names no testids for
this page):
  R1 The page asks GET /api/me once on load and renders from its answer.
  R2 Each party is shown by its name, inside or beside a link to /p/<id> or /b/<id> (the tracker or the board).
  R3 "New party" is a button or link whose accessible text contains "New party" (any case); for a player it is not
     in the page or not visible.
  R4 A party name holding markup shows as text: no element is created from it and no script in it runs.
  R5 The page links to the builder (/builder/) and the library (/library/) (SPEC H "Interfaces").
  T2 Joseph's change: T2-AC1 replaced the T1-AC2 player href: a player row's primary link is /p/<id>?crawler=mine
     (the GM row's /b/<id> and "Player screen" /p/<id> are unchanged).
  T1 (table home, one click into your games) is the block of checks whose ids start with "T1-AC"; see t_t1 below.
  R6 With the rest of the site: zero CSP violations, zero console errors, nothing from another origin, axe-core
     clean at 390 and 1200 px in light and dark, no sideways scroll at 390 px, "New party" at least 44 px tall.
"""
import sys, os, re, json, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import serve  # noqa: E402
import v8cov  # noqa: E402  (SPEC H coverage: the table home script, 80% of lines; lead, 11 Dec)
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
SITE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/site'
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/table-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
PAGE = '/table/'
NEW_PARTY = re.compile(r'new party', re.I)

ID1 = '1' * 64
ID2 = '2' * 64
ID3 = '3' * 64
HOSTILE = '<img src=x onerror="window.__pwned=1"><b>Bold</b> & Co'
GM_ME = {'email': 'gm@example.test', 'gm': True, 'parties': [
    {'id': ID1, 'name': 'Thursday Crawl', 'role': 'gm', 'updated': '2031-01-01 12:00:00'},
    {'id': ID2, 'name': 'Second Floor Gang', 'role': 'player', 'updated': '2031-01-02 12:00:00'},
]}
PLAYER_ME = {'email': 'player@example.test', 'gm': False, 'parties': [
    {'id': ID1, 'name': 'Thursday Crawl', 'role': 'player', 'updated': '2031-01-01 12:00:00'},
]}
HOSTILE_ME = {'email': 'player@example.test', 'gm': False, 'parties': [
    {'id': ID3, 'name': HOSTILE, 'role': 'player', 'updated': '2031-01-03 12:00:00'},
]}
EMPTY_ME = {'email': 'new@example.test', 'gm': False, 'parties': []}

passed, failed, ERRORS = [], [], []
REQS = []  # requests to /api/* seen by the last open_page: {key, body, ctype}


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
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


INIT = """window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));"""

AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
try:
    import axe_playwright_python as _axe_pkg
    AXE_PATHS.append(os.path.join(os.path.dirname(_axe_pkg.__file__), 'axe.min.js'))
except ImportError:
    pass
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)


def open_page(browser, base, me, vp=(1200, 900), scheme='light', tag='table', bypass_csp=False, answers=None, idle=True):
    """`answers` (lead, 11 Dec): {'METHOD /path': (status, body text) or 'abort'}, served before the fixtures."""
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme, bypass_csp=bypass_csp)
    v8cov.track(ctx)
    outside, api = [], []
    REQS.clear()

    def route(r):
        url = r.request.url
        if url.startswith(base + '/api/'):
            key = f'{r.request.method} {url[len(base):]}'
            api.append(key)
            REQS.append({'key': key, 'body': r.request.post_data, 'ctype': r.request.headers.get('content-type', '')})
            got = (answers or {}).get(key)
            if got == 'abort':
                r.abort()
            elif got is not None:
                r.fulfill(status=got[0], content_type='application/json', body=got[1],
                          headers={'cache-control': 'no-store, no-transform'})
            elif url == base + '/api/me' and r.request.method == 'GET':
                r.fulfill(status=200, content_type='application/json', body=json.dumps(me),
                          headers={'cache-control': 'no-store, no-transform'})
            else:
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
    p.on('console', lambda m: m.type == 'error' and ERRORS.append(f'{tag} console: {m.text}'))
    resp = p.goto(base + PAGE)
    if idle:
        p.wait_for_load_state('networkidle')
    return ctx, p, resp, outside, api


def party_links(p):
    return p.evaluate("""() => [...document.querySelectorAll('a[href]')].map(a => ({ href: a.getAttribute('href'),
        text: a.textContent.trim(), around: (a.closest('li, article, section, tr, div') || a).textContent.trim() }))""")


def link_for(links, pid, name):
    for a in links:
        # lead (T2): the player's Play link carries ?crawler=mine, so the query is set aside here
        if a['href'].split('?')[0] in (f'/p/{pid}', f'/b/{pid}') and name in a['around']:
            return a
    return None


def new_party_visible(p):
    loc = p.get_by_role('button', name=NEW_PARTY).or_(p.get_by_role('link', name=NEW_PARTY))
    return [loc.nth(i) for i in range(loc.count()) if loc.nth(i).is_visible()]


def t_gm(browser, base, vp, scheme):
    tag = f'gm@{vp[0]}-{scheme}'
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, vp, scheme, tag)
    n0 = len(ERRORS)
    check(f'H1-AC6 {tag}: {PAGE} answers 200', resp is not None and resp.status == 200, resp.status if resp else None)
    check(f'H1-AC6 {tag}: the page asks GET /api/me (R1)', 'GET /api/me' in api, api)
    try:
        p.get_by_text('Second Floor Gang').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    text = p.evaluate('() => document.body.innerText')
    for party in GM_ME['parties']:
        check(f'H1-AC6 {tag}: the party "{party["name"]}" is listed', party['name'] in text, text[:300])
    links = party_links(p)
    for party in GM_ME['parties']:
        check(f'H1-AC6 {tag}: "{party["name"]}" links to /p/<id> or /b/<id> (R2)',
              link_for(links, party['id'], party['name']) is not None, links)
    shown = new_party_visible(p)
    check(f'H1-AC6 {tag}: "New party" is shown to a GM (R3)', len(shown) >= 1, len(shown))
    if shown:
        h = shown[0].bounding_box()['height']
        check(f'H1-AC6 {tag}: "New party" is at least 44 px tall (R6)', h >= 44, h)
    hrefs = {a['href'] for a in links}
    check(f'H1-AC6 {tag}: links to the builder (/builder/) and the library (/library/) (R5)',
          {'/builder/', '/library/'} <= hrefs, sorted(hrefs))
    if vp[0] == 390:
        sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
        check(f'H1-AC6 {tag}: no sideways scroll at 390 px (R6)', sw[0] <= sw[1] + 1, sw)
    csp = p.evaluate('window.__csp')
    check(f'H1-AC6 {tag}: zero securitypolicyviolation events (R6)', not csp, csp)
    check(f'H1-AC6 {tag}: no request to another origin (R6)', not outside, outside)
    check(f'H1-AC6 {tag}: zero console errors (R6)', len(ERRORS) == n0, ERRORS[n0:])
    p.screenshot(path=f'{SHOTS}/table-gm-{vp[0]}-{scheme}.png', full_page=True)
    ctx.close()


def t_player(browser, base, vp):
    tag = f'player@{vp[0]}'
    ctx, p, resp, outside, api = open_page(browser, base, PLAYER_ME, vp, 'light', tag)
    try:
        p.get_by_text('Thursday Crawl').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    text = p.evaluate('() => document.body.innerText')
    check(f'H1-AC6 {tag}: the player\'s party is listed', 'Thursday Crawl' in text, text[:300])
    check(f'H1-AC6 {tag}: the party links to /p/<id> or /b/<id> (R2)',
          link_for(party_links(p), ID1, 'Thursday Crawl') is not None, party_links(p))
    check(f'H1-AC6 {tag}: "New party" is not shown to a player (R3)', not new_party_visible(p), text[:300])
    ctx.close()


def t_empty(browser, base):
    ctx, p, resp, outside, api = open_page(browser, base, EMPTY_ME, tag='empty')
    n0 = len(ERRORS)
    p.wait_for_timeout(300)
    check('H1-AC6 empty: a player with no parties gets the page with no error and no "New party"',
          not new_party_visible(p) and len(ERRORS) == n0, ERRORS[n0:])
    ctx.close()


def t_hostile(browser, base):
    ctx, p, resp, outside, api = open_page(browser, base, HOSTILE_ME, tag='hostile')
    try:
        p.get_by_text('Bold', exact=False).first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    text = p.evaluate('() => document.body.innerText')
    check('H1-AC6 hostile: a party name with markup shows as text (R4)', HOSTILE in text, text[:400])
    made = p.evaluate("""() => ({ img: [...document.querySelectorAll('img')].filter(i => i.getAttribute('src') === 'x').length,
        b: [...document.querySelectorAll('b')].filter(b => b.textContent === 'Bold').length, pwned: !!window.__pwned })""")
    check('H1-AC6 hostile: no element is made from the name and nothing in it runs (R4)',
          made == {'img': 0, 'b': 0, 'pwned': False}, made)
    csp = p.evaluate('window.__csp')
    check('H1-AC6 hostile: zero securitypolicyviolation events (Trusted Types never tripped)', not csp, csp)
    ctx.close()


def t_load_error(browser, base):
    """Lead (11 Dec, SPEC H coverage: the table home script at 80%): /api/me failing shows a message, no list."""
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='load-error',
                                           answers={'GET /api/me': (500, '{"error":"config"}')}, idle=False)
    try:
        p.get_by_text('could not be loaded', exact=False).first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    text = p.evaluate('() => document.body.innerText')
    errs = [e for e in ERRORS[n0:] if 'Failed to load resource' not in e]
    check('H1-AC6 load error: no page error (the 500 itself aside)', not errs, errs)
    del ERRORS[n0:]
    check('H1-AC6 load error: a failed GET /api/me says the parties could not be loaded, and lists none',
          'could not be loaded' in text and not new_party_visible(p) and 'Thursday Crawl' not in text, text[:300])
    ctx.close()


def t_new_party(browser, base):
    """Lead (11 Dec, SPEC H coverage): "New party" posts {} to /api/parties; 201 opens /b/<id>; anything else
    shows a message and gives the button back."""
    cases = [
        ('501 not_ready', (501, '{"error":"not_ready"}'), 'next release'),
        ('403 forbidden', (403, '{"error":"forbidden"}'), 'Only a GM'),
        ('409 limit', (409, '{"error":"limit"}'), '20 parties'),
        ('a body that is not JSON', (500, 'oops'), 'could not be started'),
        ('a failed request', 'abort', 'could not be started'),
    ]
    for label, answer, words in cases:
        ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag=f'new-{label}',
                                               answers={'POST /api/parties': answer})
        n0 = len(ERRORS)
        p.get_by_role('button', name=NEW_PARTY).click()
        try:
            p.get_by_text(words, exact=False).first.wait_for(timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        text = p.evaluate('() => document.body.innerText')
        enabled = p.get_by_role('button', name=NEW_PARTY).is_enabled()
        check(f'H1-AC6 new party, {label}: a message ("{words}") and the button is usable again',
              words in text and enabled and 'POST /api/parties' in api, text[:300])
        errs = [e for e in ERRORS[n0:] if 'Failed to load resource' not in e and 'ERR_FAILED' not in e]
        check(f'H1-AC6 new party, {label}: no page error', not errs, errs)
        del ERRORS[n0:]
        ctx.close()
    pid = 'a' * 64
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='new-201',
                                           answers={'POST /api/parties': (201, json.dumps({'partyId': pid, 'inviteSecret': 'x'}))})
    with p.expect_navigation(timeout=5000):
        p.get_by_role('button', name=NEW_PARTY).click()
    check('H1-AC6 new party, 201: the GM lands on the new party\'s board (/b/<id>)', p.url == base + f'/b/{pid}', p.url)
    ctx.close()
    # serve.py has no /b/<id> route (the Worker serves it): its 404 for the page itself is expected here.
    ERRORS[n0:] = [e for e in ERRORS[n0:] if 'status of 404 (File not found)' not in e]


def t_axe(browser, base, vp, scheme):
    tag = f'gm@{vp[0]}-{scheme}'
    if not check(f'H1-AC6 {tag}: axe-core available', AXE, AXE_PATHS):
        return
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, vp, scheme, f'axe-{tag}', bypass_csp=True)
    p.evaluate('async () => { await document.fonts.ready; }')
    p.add_script_tag(path=AXE)
    v = p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
    check(f'H1-AC6 {tag}: axe-core reports no violations (R6)', not v, '; '.join(v)[:700])
    ctx.close()


JOIN_ID = 'b' * 64
CODE_RE = re.compile(r'^[A-Z0-9]{4}-[A-Z0-9]{4}$')


def join_parts(p):
    return (p.locator('form[data-testid=table-join-form]'), p.locator('input[data-testid=table-join-code]'),
            p.locator('button[data-testid=table-join-go]'), p.locator('p[data-testid=table-join-msg]'))


def t_t1_rows(browser, base, vp, me, who):
    tag = f'{who}@{vp[0]}'
    ctx, p, resp, outside, api = open_page(browser, base, me, vp, 'light', f't1-{tag}')
    try:
        p.locator('li[data-testid=table-party]').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    rows = p.locator('li[data-testid=table-party]')
    check(f'T1-AC1 {tag}: one li[data-testid=table-party] per party', rows.count() == len(me['parties']), rows.count())
    for party in me['parties']:
        pid, role = party['id'], party['role']
        row = p.locator(f'li[data-testid=table-party][data-party="{pid}"]')
        check(f'T1-AC1 {tag}: row for {role} party has data-party and data-role="{role}"',
              row.count() == 1 and row.get_attribute('data-role') == role, row.count())
        if row.count() != 1:
            continue
        check(f'T1-AC4 {tag}: the row shows the party name as text ({role})', party['name'] in row.inner_text(), row.inner_text())
        op = row.locator('a[data-testid=table-party-open]')
        want_href, want_text = (f'/b/{pid}', 'Open the DM board') if role == 'gm' else (f'/p/{pid}?crawler=mine', 'Play')
        check(f'T1-AC2 {tag}: exactly one primary link in the {role} row', op.count() == 1, op.count())
        if op.count() == 1:
            check(f'T1-AC2 T2-AC1 {tag}: {role} primary link href is {want_href}', op.get_attribute('href') == want_href, op.get_attribute('href'))
            txt = op.inner_text().strip()
            check(f'T1-AC2 {tag}: {role} primary link text is "{want_text}"', txt == want_text, txt)
            h = op.bounding_box()['height'] if op.is_visible() else 0
            check(f'T1-AC2 {tag}: {role} primary link is at least 44 px tall', h >= 44, h)
        play = row.locator('a[data-testid=table-party-play]')
        if role == 'gm':
            check(f'T1-AC3 {tag}: gm row has a "Player screen" link to /p/<id>',
                  play.count() == 1 and play.get_attribute('href') == f'/p/{pid}' and play.inner_text().strip() == 'Player screen',
                  play.count())
        else:
            check(f'T1-AC3 {tag}: player row has no "Player screen" link', play.count() == 0, play.count())
    form, code, go, msg = join_parts(p)
    check(f'T1-AC5 {tag}: the join form, code input, Join button and message are present',
          form.count() == 1 and code.count() == 1 and go.count() == 1 and msg.count() == 1,
          [form.count(), code.count(), go.count(), msg.count()])
    if code.count() == 1:
        label = p.evaluate("""() => { const i = document.querySelector('[data-testid=table-join-code]');
            const l = i.labels && i.labels[0] ? i.labels[0].textContent : '';
            return [i.getAttribute('aria-label') || '', l, i.getAttribute('aria-labelledby') || ''].join(' | '); }""")
        lab2 = p.evaluate("""() => { const i = document.querySelector('[data-testid=table-join-code]');
            const id = i.getAttribute('aria-labelledby'); const e = id && document.getElementById(id);
            return e ? e.textContent : ''; }""")
        check(f'T1-AC5 {tag}: the code input has an accessible label containing "Party code"',
              'party code' in (label + lab2).lower(), label)
        check(f'T1-AC5 {tag}: the Join button says "Join"', go.inner_text().strip() == 'Join', go.inner_text())
        if vp[0] == 390:
            sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
            check(f'T1 {tag}: no sideways scroll at 390 px with rows and join form', sw[0] <= sw[1] + 1, sw)
    csp = p.evaluate('window.__csp')
    check(f'T1 {tag}: zero securitypolicyviolation events', not csp, csp)
    check(f'T1 {tag}: no request to another origin', not outside, outside)
    ctx.close()


def t_t1_click(browser, base):
    for role, me, pid, path in (('gm', GM_ME, ID1, f'/b/{ID1}'), ('player', PLAYER_ME, ID1, f'/p/{ID1}?crawler=mine')):
        n0 = len(ERRORS)
        ctx, p, resp, outside, api = open_page(browser, base, me, tag=f't1-click-{role}')
        link = p.locator(f'li[data-party="{pid}"] a[data-testid=table-party-open]')
        with p.expect_navigation(timeout=5000):
            link.click()
        check(f'T1-AC2 T2-AC1 click: the {role} primary link goes to {path}', p.url == base + path, p.url)
        ctx.close()
        ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='t1-click-gm-play')
    p.locator(f'li[data-party="{ID1}"] a[data-testid=table-party-play]').click()
    p.wait_for_url(base + f'/p/{ID1}', timeout=5000)
    check('T1-AC3 click: "Player screen" goes to /p/<id>', p.url == base + f'/p/{ID1}', p.url)
    ctx.close()
    ERRORS[:] = [e for e in ERRORS if '404' not in e]


def t_t1_empty(browser, base):
    ctx, p, resp, outside, api = open_page(browser, base, EMPTY_ME, tag='t1-empty')
    try:
        p.locator('[data-testid=table-empty]').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    empty = p.locator('[data-testid=table-empty]')
    check('T1-AC6 empty: the table-empty message is shown', empty.count() >= 1 and empty.first.is_visible(), empty.count())
    form, code, go, msg = join_parts(p)
    check('T1-AC6 empty: the join form is visible', form.count() == 1 and form.is_visible(), form.count())
    check('T1-AC6 empty: no party rows', p.locator('li[data-testid=table-party]').count() == 0)
    ctx.close()


def t_t1_join(browser, base):
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='t1-join')
    form, code, go, msg = join_parts(p)
    code.fill('abcd efgh')
    check('T1-AC5 join: "abcd efgh" is shown as ABCD-EFGH', code.input_value() == 'ABCD-EFGH', code.input_value())
    code.fill('')
    code.press_sequentially('ilo1-u?2345678')  # U is not in the code alphabet (X is)
    check('T1-AC5 join: I/L become 1, O becomes 0, other chars dropped, max 8, dash after 4',
          code.input_value() == '1101-2345', code.input_value())
    code.fill('abc')
    n = len(REQS)
    go.click()
    p.wait_for_timeout(300)
    check('T1-AC5 join: fewer than 8 chars shows a message containing "8"', '8' in msg.inner_text(), msg.inner_text())
    check('T1-AC5 join: fewer than 8 chars sends no request', not [r for r in REQS[n:] if r['key'] == 'POST /api/join'], REQS[n:])
    ctx.close()
    cases = [
        ('404', (404, '{"error":"not_found"}'), 'No party has that code'),
        ('429', (429, '{"error":"rate_limited"}'), 'Too many tries'),
    ]
    for label, answer, words in cases:
        n0 = len(ERRORS)
        ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag=f't1-join-{label}', answers={'POST /api/join': answer})
        form, code, go, msg = join_parts(p)
        code.fill('abcd efgh')
        go.click()
        try:
            p.get_by_text(words, exact=False).first.wait_for(timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        posts = [r for r in REQS if r['key'] == 'POST /api/join']
        check(f'T1-AC5 join {label}: the message contains "{words}"', words in msg.inner_text(), msg.inner_text())
        ok = len(posts) == 1 and 'application/json' in posts[0]['ctype']
        try:
            body = json.loads(posts[0]['body']) if posts else None
        except ValueError:
            body = None
        check(f'T1-AC5 join {label}: POST /api/join with JSON {{"code":"ABCD-EFGH"}} and Content-Type application/json',
              ok and body == {'code': 'ABCD-EFGH'}, posts)
        errs = [e for e in ERRORS[n0:] if 'Failed to load resource' not in e]
        check(f'T1-AC5 join {label}: no page error', not errs, errs)
        del ERRORS[n0:]
        ctx.close()
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='t1-join-200',
                                           answers={'POST /api/join': (200, json.dumps({'partyId': JOIN_ID}))})
    form, code, go, msg = join_parts(p)
    code.fill('abcdefgh')
    go.click()
    p.wait_for_url(base + f'/p/{JOIN_ID}', timeout=5000)
    check('T1-AC5 join 200: the page goes to /p/<partyId>', p.url == base + f'/p/{JOIN_ID}', p.url)
    ctx.close()
    ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]


def t_t1_axe(browser, base, vp, scheme):
    tag = f'empty@{vp[0]}-{scheme}'
    if not AXE:
        return
    ctx, p, resp, outside, api = open_page(browser, base, EMPTY_ME, vp, scheme, f'axe-t1-{tag}', bypass_csp=True)
    p.evaluate('async () => { await document.fonts.ready; }')
    p.add_script_tag(path=AXE)
    v = p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
    check(f'T1 {tag}: axe-core reports no violations with the empty message and join form', not v, '; '.join(v)[:700])
    ctx.close()


def main():
    print(f'# test_table_home.py site {SITE}', flush=True)
    v8cov.reset()
    page = os.path.join(SITE, 'table', 'index.html')
    if check(f'H1-AC6 table/index.html is in {os.path.relpath(SITE, ROOT)}', os.path.isfile(page), page):
        srv, base = serve.start(SITE, 0)
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                for vp in VIEWPORTS:
                    for scheme in ('light', 'dark'):
                        section(f'H1-AC6 gm@{vp[0]}-{scheme}', t_gm, browser, base, vp, scheme)
                        section(f'H1-AC6 axe gm@{vp[0]}-{scheme}', t_axe, browser, base, vp, scheme)
                    section(f'H1-AC6 player@{vp[0]}', t_player, browser, base, vp)
                    section(f'T1 gm rows@{vp[0]}', t_t1_rows, browser, base, vp, GM_ME, 'gm')
                    section(f'T1 player rows@{vp[0]}', t_t1_rows, browser, base, vp, PLAYER_ME, 'player')
                    for scheme in ('light', 'dark'):
                        section(f'T1 axe@{vp[0]}-{scheme}', t_t1_axe, browser, base, vp, scheme)
                section('H1-AC6 empty', t_empty, browser, base)
                section('T1 empty', t_t1_empty, browser, base)
                section('T1 click', t_t1_click, browser, base)
                section('T1 join', t_t1_join, browser, base)
                section('H1-AC6 load error', t_load_error, browser, base)
                section('H1-AC6 new party', t_new_party, browser, base)
                section('H1-AC6 hostile', t_hostile, browser, base)
                browser.close()
        finally:
            srv.shutdown()
    check('H1-AC6 zero uncaught console errors overall', not ERRORS, '\n'.join(ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_table_home.json', 'w') as f:
        json.dump({'suite': 'test_table_home', 'site': SITE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
