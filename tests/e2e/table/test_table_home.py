#!/usr/bin/env python3
"""Browser checks for the table's front page and its two pages (SPEC H1-AC6, S1, T1, T2 as moved by Workstream U).

Usage: python3 tests/e2e/table/test_table_home.py [dist/site]
Writes reports/test_table_home.json ({"suite","passed","failed"}) and screenshots in reports/table-shots/.
Every check id starts with the AC id it covers. Exit code 1 if any check failed.

Pages (test writer's reading of U2-AC3, stated for the lead): the Worker serves the front page at /, /run/ and /play/. In
this static test server (dist/site from 127.0.0.1 by tests/support/serve.py, E1 CSP and Trusted Types as on every site)
they are the files dist/site/table/index.html at /table/ (the front page, U2), dist/site/table/run/index.html at
/table/run/ (U3, the DM section) and dist/site/table/play/index.html at /table/play/ (U5, the player section and the
characters). The hrefs inside the pages are the real ones (/run/, /play/, /builder/, /library/, /p/<id>...). GET /api/me and
GET /api/characters are answered by Playwright from fixtures, so no Worker, D1 or Access is needed; any other /api/ request
is answered 404 unless the check supplies an answer; any request not to the server is aborted and recorded as a failure.

Where the old checks went (none dropped; the old page was /table/ holding both sections):
  H1-AC6 / S1 DM half (parties you run, New party, the DM section, its empty line)  -> /run/ (U3-AC1, AC2)
  H1-AC6 / S1 / T1 player half (parties you play in, join form, Join, table-empty)  -> /play/ (U5-AC4)
  H1-AC6 R5: /library/ is linked from /run/ (table-library); /builder/?new=1 from /play/ (table-builder, U7-AC1)
  S1-AC1 "both sections stacked, DM first" cannot hold on two pages: it becomes "each page holds only its own section",
  and the front page (U2-AC1) holds neither. The rest of S1-AC1 (labelled sections) is kept on the page of each.
  S1-AC6 loading: "Loading your games..." is read on /play/, and "Loading" on the front page (U2-AC2).
  H1-AC6 / S1-AC6 error: /play/ shows the error line (S1-AC6); /run/ must show no rows and no page error.
  O1-AC1 (logout on /run/ and /play/) is in test_logout.py.

Readings (the spec leaves them open):
  R1 H1-AC6 R1 to R6 and S1a to S1d stand as before (S1a "absent": no visible section[data-testid=table-dm]).
  U-R1 table-who shows the caller's email as text. front-run during loading and after a failed /api/me is absent.
  U-R2 "Exactly three actions": the only links in the front page body other than logout (and a link to /) are front-tour,
       front-run, front-play; there is no button and no form.
  U-R3 /api/characters gives `placing` as the party id (string) of an unplaced row being placed; its game's name is read
       from /api/me or from `open`. A placing row has "Finish joining" (an <a>) and no char-use.
  U-R4 (amended by Z2-AC2) char-delete asks in the approve pop-up: Cancel sends no request, Approve sends DELETE
       /api/characters/<id>.
  U-R5 char-use-party is a <select> (value = partyId) or a group of choices carrying the party's name.
  U-R6 char-use-code formats as the join form does (J2-AC2): 8 characters, dash after four, "abcd efgh" -> ABCD-EFGH.
  U-R7 A level is shown as text containing the number; the unplaced row's level is not asserted.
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
FRONT = '/table/'
RUN = '/table/run/'
PLAY = '/table/play/'
NEW_PARTY = re.compile(r'new game', re.I)  # ZA2-AC1: the button reads New game (was New party)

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
GM_EMPTY_ME = {'email': 'gm@example.test', 'gm': True, 'parties': []}
# S1-AC3: not on the GM list, but runs a party (role "gm"), so the DM section is shown
NO_CHARS = {'unplaced': [], 'placed': [], 'open': []}
RUNNER_ME = {'email': 'runner@example.test', 'gm': False, 'parties': [
    {'id': ID2, 'name': 'Second Floor Gang', 'role': 'gm', 'updated': '2031-01-02 12:00:00'},
    {'id': ID1, 'name': 'Thursday Crawl', 'role': 'player', 'updated': '2031-01-01 12:00:00'},
]}

passed, failed, ERRORS = [], [], []
REQS = []  # requests to /api/* seen by the last open_page: {key, body, ctype}
HELD = []  # routes answered 'hold' by the last open_page, not yet fulfilled (S1-AC6 loading state)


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


def open_page(browser, base, me, vp=(1200, 900), scheme='light', tag='table', bypass_csp=False, answers=None, idle=True,
              path=None, chars=None):
    """`answers` (lead, 11 Dec): {'METHOD /path': (status, body text) or 'abort'}, served before the fixtures.
    'hold' (S1-AC6) leaves the request pending; its route is put in HELD for the test to fulfill later."""
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme, bypass_csp=bypass_csp)
    v8cov.track(ctx)
    ctx.set_default_timeout(4000)  # a missing page or testid fails fast
    outside, api = [], []
    REQS.clear()
    HELD.clear()

    def route(r):
        url = r.request.url
        if url.startswith(base + '/api/'):
            key = f'{r.request.method} {url[len(base):]}'
            api.append(key)
            REQS.append({'key': key, 'body': r.request.post_data, 'ctype': r.request.headers.get('content-type', '')})
            got = (answers or {}).get(key)
            if got == 'abort':
                r.abort()
            elif got == 'hold':
                HELD.append(r)
            elif got is not None:
                r.fulfill(status=got[0], content_type='application/json', body=got[1],
                          headers={'cache-control': 'no-store, no-transform'})
            elif url == base + '/api/characters' and r.request.method == 'GET':
                r.fulfill(status=200, content_type='application/json', body=json.dumps(chars or NO_CHARS),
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
    resp = p.goto(base + (path or PLAY))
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


def errs_of(n0, drop404=False):
    out = [e for e in ERRORS[n0:] if 'Failed to load resource' not in e]
    if drop404:
        out = [e for e in out if '404' not in e]
    del ERRORS[n0:]
    return out


def sideways(p):
    return p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')


def axe_run(p):
    p.evaluate('async () => { await document.fonts.ready; }')
    p.add_script_tag(path=AXE)
    return p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def wait_ready(p, rows, empty_tid):
    """Wait until /api/me has been drawn: the last expected row, or the empty line."""
    try:
        if rows:
            p.locator('li[data-testid=table-party]').nth(rows - 1).wait_for(timeout=5000)
        else:
            p.locator(f'[data-testid={empty_tid}]').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass


def roles(me, role):
    return [x for x in me['parties'] if x['role'] == role]


LAYOUT = """() => {
    const dm = document.querySelector('section[data-testid=table-dm]');
    const play = document.querySelector('section[data-testid=table-play]');
    const shown = (e) => !!e && !e.closest('[hidden]') && e.getClientRects().length > 0
        && getComputedStyle(e).visibility !== 'hidden';
    const label = (e) => { if (!e) return null; const id = e.getAttribute('aria-labelledby');
        const h = id && document.getElementById(id);
        return h ? { text: h.textContent.trim(), tag: h.tagName, role: h.getAttribute('role') || '' } : { text: null }; };
    const ids = (sel, root) => root ? [...root.querySelectorAll(sel)].map(li => li.getAttribute('data-party')) : [];
    const inside = (root, sel) => !!root && !!root.querySelector(sel);
    const txt = (e) => e ? e.innerText.trim() : null;
    const after = (root, a, b) => { const x = root && root.querySelector(a), y = root && root.querySelector(b);
        return !!x && !!y && !!(x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING) && !x.contains(y); };
    return {
        dm: !!dm, dmShown: shown(dm), play: !!play, playShown: shown(play),
        dmLabel: label(dm), playLabel: label(play),
        dmRows: ids('[data-testid=table-dm-parties] li[data-testid=table-party]', dm),
        playRows: ids('[data-testid=table-play-parties] li[data-testid=table-party]', play),
        dmAll: ids('li[data-testid=table-party]', dm), playAll: ids('li[data-testid=table-party]', play),
        allRows: ids('li[data-testid=table-party]', document),
        dmText: dm ? dm.innerText : '', playText: play ? play.innerText : '',
        dmEmpty: txt(dm && dm.querySelector('[data-testid=table-dm-empty]')),
        dmEmptyShown: shown(dm && dm.querySelector('[data-testid=table-dm-empty]')),
        playEmpty: txt(play && play.querySelector('[data-testid=table-empty]')),
        playEmptyShown: shown(play && play.querySelector('[data-testid=table-empty]')),
        emptyAnywhere: document.querySelectorAll('[data-testid=table-empty]').length,
        dmEmptyAnywhere: [...document.querySelectorAll('[data-testid=table-dm-empty]')].filter(shown).length,
        newPartyInDm: inside(dm, '[data-testid=table-new-party]'),
        newPartyAll: document.querySelectorAll('[data-testid=table-new-party]').length,
        newPartyShown: [...document.querySelectorAll('[data-testid=table-new-party]')].filter(shown).length,
        msgInDm: inside(dm, '[data-testid=table-msg]'),
        newAfterList: after(dm, '[data-testid=table-dm-parties]', '[data-testid=table-new-party]'),
        joinAfterList: after(play, '[data-testid=table-play-parties]', '[data-testid=table-join-form]'),
        joinInPlay: ['table-join-form', 'table-join-code', 'table-join-go', 'table-join-msg', 'table-join']
            .filter(t => inside(play, `[data-testid=${t}]`)),
        joinShown: shown(document.querySelector('[data-testid=table-join-form]')),
        sw: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
    };
}"""


def hlabel(lab, text):
    return bool(lab and lab['text'] == text and (re.fullmatch(r'H[1-6]', lab.get('tag') or '') or lab.get('role') == 'heading'))


def edge_checks(p, tag, cid):
    edges = p.evaluate("""() => [...document.querySelectorAll('li[data-testid=table-party]')].map(li =>
        [li.getAttribute('data-role'), getComputedStyle(li).borderLeftColor, parseFloat(getComputedStyle(li).borderLeftWidth)])""")
    for role, col, width in edges:
        m = re.findall(r'[\d.]+', col)
        r, g = (float(m[0]), float(m[1])) if len(m) >= 3 else (0, 0)
        if role == 'gm':
            check(f'S1-AC7 {tag}: the DM row has a red left edge (reading S1c)', width > 0 and r > 100 and g < r * 0.5, [col, width])
        else:
            check(f'S1-AC7 {tag}: the player row has a gold left edge (reading S1c)', width > 0 and r > 100 and g > r * 0.6, [col, width])


def row_checks(p, me, role, tag, vp):
    """T1-AC1 to AC4 on the rows of one role, on the page that now holds them (gm: /run/, player: /play/)."""
    want = roles(me, role)
    rows = p.locator('li[data-testid=table-party]')
    check(f'T1-AC1 {tag}: one li[data-testid=table-party] per {role} party', rows.count() == len(want), rows.count())
    for party in want:
        pid = party['id']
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
            check(f'T1-AC3 ZA2-AC1 {tag}: gm row has a "Character sheets" link to /p/<id>',
                  play.count() == 1 and play.get_attribute('href') == f'/p/{pid}' and play.inner_text().strip() == 'Character sheets',
                  play.count())
        else:
            check(f'T1-AC3 {tag}: player row has no "Character sheets" link', play.count() == 0, play.count())


def common_end(p, tag, outside, n0, vp, shot=None):
    if vp[0] == 390:
        sw = sideways(p)
        check(f'S1-AC7 {tag}: no sideways scroll at 390 px', sw[0] <= sw[1] + 1, sw)
    csp = p.evaluate('window.__csp')
    check(f'S1-AC7 {tag}: zero securitypolicyviolation events', not csp, csp)
    check(f'S1-AC7 {tag}: no request to another origin', not outside, outside)
    check(f'S1-AC7 {tag}: zero console errors', len(ERRORS) == n0, ERRORS[n0:])
    if shot:
        p.screenshot(path=f'{SHOTS}/{shot}.png', full_page=True)


# ------------------------------------------------------------------ U2: the front page
# Lead: the fan-notice footer's buy links (N2-AC1, test_notice.py) are not front-page actions and are not counted.
FRONT_ALLOWED = {'/tour/', '/run/', '/play/', '/cdn-cgi/access/logout', '/'}


def front_state(p):
    return p.evaluate("""() => {
        const shown = (e) => !!e && !e.closest('[hidden]') && e.getClientRects().length > 0;
        const t = (id) => [...document.querySelectorAll(`[data-testid=${id}]`)];
        const a = (id) => { const e = t(id).filter(shown)[0]; return e ? { tag: e.tagName.toLowerCase(), href: e.getAttribute('href'),
            text: e.textContent.trim(), h: e.getBoundingClientRect().height } : null; };
        const body = document.querySelector('[data-testid=table-home]') || document.body;
        return { home: !!document.querySelector('body[data-testid=table-home]'), who: a('table-who'), logout: a('logout'),
            tour: a('front-tour'), run: a('front-run'), play: a('front-play'),
            hrefs: [...document.querySelectorAll('a[href]')].filter(shown).filter(x => !x.closest('[data-testid=fan-notice]')).map(x => x.getAttribute('href')),
            buttons: [...document.querySelectorAll('button')].filter(shown).length,
            forms: document.querySelectorAll('form').length,
            banned: ['table-party', 'table-join-form', 'table-new-party', 'table-dm', 'table-play', 'table-library', 'table-builder',
                     'char-list'].filter(id => t(id).length),
            text: body.innerText, sw: [document.documentElement.scrollWidth, document.documentElement.clientWidth] };
    }""")


def t_front(browser, base, vp, scheme, me, who):
    tag = f'{who}@{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, me, vp, scheme, f'u2-{tag}', path=FRONT)
    try:
        p.locator('[data-testid=table-who]').first.wait_for(timeout=5000)
        p.wait_for_function('() => !/loading/i.test(document.body.innerText)', timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    st = front_state(p)
    check(f'U2-AC1 {tag}: {FRONT} answers 200 and body carries data-testid=table-home', resp is not None and resp.status == 200 and st['home'],
          [resp.status if resp else None, st['home']])
    check(f'U2-AC1 {tag}: the page asks GET /api/me', 'GET /api/me' in api, api)
    check(f'U2-AC1 {tag}: table-who shows the caller (U-R1)', bool(st['who']) and me['email'] in st['who']['text'], st['who'])
    lo = st['logout']
    check(f'U2-AC1 {tag}: logout is an <a> to /cdn-cgi/access/logout', bool(lo) and lo['tag'] == 'a' and lo['href'] == '/cdn-cgi/access/logout', lo)
    t = st['tour']
    check(f'U2-AC1 ZA3-AC2 {tag}: front-tour is a link to /tour/ saying "Take the tour"',
          bool(t) and t['tag'] == 'a' and t['href'] == '/tour/' and t['text'] == 'Take the tour', t)
    pl = st['play']
    check(f'U2-AC1 {tag}: front-play is a link to /play/ saying "Play a character"',
          bool(pl) and pl['tag'] == 'a' and pl['href'] == '/play/' and pl['text'] == 'Play a character', pl)
    runs = me['gm'] or bool(roles(me, 'gm'))
    ru = st['run']
    if runs:
        check(f'U2-AC2 {tag}: front-run is a link to /run/ saying "Run a game"',
              bool(ru) and ru['tag'] == 'a' and ru['href'] == '/run/' and ru['text'] == 'Run a game', ru)
    else:
        check(f'U2-AC2 {tag}: front-run is absent for someone who is not a GM and runs nothing', ru is None, ru)
    acts = [x for x in (t, pl, ru) if x]
    check(f'U2-AC1 {tag}: the three actions are at least 44 px tall', all(x['h'] >= 44 for x in acts), [x['h'] for x in acts])
    extra = [h for h in st['hrefs'] if h not in FRONT_ALLOWED]
    check(f'U2-AC1 {tag}: no other link, no button, no form (U-R2: exactly three actions)',
          not extra and st['buttons'] == 0 and st['forms'] == 0, [extra, st['buttons'], st['forms']])
    check(f'U2-AC1 {tag}: no party list, join form, New party, library or builder on the front page', not st['banned'], st['banned'])
    check(f'U2-AC1 {tag}: no party name is on the page', not [x['name'] for x in me['parties'] if x['name'] in st['text']], st['text'][:200])
    if vp[0] == 390:
        check(f'U2-AC4 {tag}: no sideways scroll at 390 px', st['sw'][0] <= st['sw'][1] + 1, st['sw'])
    csp = p.evaluate('window.__csp')
    check(f'U2-AC4 {tag}: zero securitypolicyviolation events', not csp, csp)
    check(f'U2-AC4 {tag}: no request to another origin', not outside, outside)
    check(f'U2-AC4 {tag}: zero console errors', len(ERRORS) == n0, ERRORS[n0:])
    p.screenshot(path=f'{SHOTS}/front-{tag}.png', full_page=True)
    ctx.close()


def t_front_states(browser, base):
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='u2-loading', answers={'GET /api/me': 'hold'}, idle=False, path=FRONT)
    for _ in range(50):
        if HELD:
            break
        p.wait_for_timeout(100)
    st = front_state(p)
    check('U2-AC2 loading: GET /api/me is pending and the page says it is loading', len(HELD) == 1 and 'loading' in st['text'].lower(),
          [len(HELD), st['text'][:200]])
    check('U2-AC2 loading: front-run is not shown yet, front-play and front-tour are', st['run'] is None and bool(st['play']) and bool(st['tour']),
          [st['run'], st['play'], st['tour']])
    if HELD:
        HELD.pop().fulfill(status=200, content_type='application/json', body=json.dumps(GM_ME),
                           headers={'cache-control': 'no-store, no-transform'})
        try:
            p.locator('[data-testid=front-run]').first.wait_for(timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        st = front_state(p)
        check('U2-AC2 loading: once /api/me answers, front-run appears and the loading line is gone',
              bool(st['run']) and 'loading' not in st['text'].lower(), [st['run'], st['text'][:200]])
    ctx.close()
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='u2-error', idle=False, path=FRONT,
                                           answers={'GET /api/me': (500, '{"error":"config"}')})
    try:
        p.get_by_text('could not be loaded', exact=False).first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    st = front_state(p)
    check('U2-AC2 error: a failed /api/me shows the error line ("could not be loaded")', 'could not be loaded' in st['text'], st['text'][:200])
    check('U2-AC2 error: front-play still works (a link to /play/), and front-run is absent',
          bool(st['play']) and st['play']['href'] == '/play/' and st['run'] is None, [st['play'], st['run']])
    errs = errs_of(n0)
    check('U2-AC2 error: no page error (the 500 itself aside)', not errs, errs)
    ctx.close()


def t_front_axe(browser, base, vp, scheme, me, who):
    tag = f'{who}@{vp[0]}-{scheme}'
    ctx, p, resp, outside, api = open_page(browser, base, me, vp, scheme, f'axe-u2-{tag}', bypass_csp=True, path=FRONT)
    try:
        p.locator('[data-testid=table-who]').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    v = axe_run(p)
    check(f'U2-AC4 {tag}: axe-core reports no violations', not v, '; '.join(v)[:700])
    ctx.close()


# ------------------------------------------------------------------ U3: /run/ (the DM section)
def t_run(browser, base, vp, scheme, me, who):
    tag = f'{who}@{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, me, vp, scheme, f'u3-{tag}', path=RUN)
    mine = roles(me, 'gm')
    wait_ready(p, len(mine), 'table-dm-empty')
    lay = p.evaluate(LAYOUT)
    check(f'U3-AC1 {tag}: {RUN} answers 200', resp is not None and resp.status == 200, resp.status if resp else None)
    check(f'H1-AC6 {tag}: the page asks GET /api/me (R1)', 'GET /api/me' in api, api)
    check(f'S1-AC1 {tag}: section[data-testid=table-dm] is shown, labelled by a heading "Games you run"',
          lay['dmShown'] and hlabel(lay['dmLabel'], 'Games you run'), [lay['dm'], lay['dmShown'], lay['dmLabel']])
    check(f'S1-AC1 {tag}: the player section is not on /run/', not lay['play'] or not lay['playShown'], [lay['play'], lay['playShown']])
    check(f'S1-AC2 {tag}: the games you run are rows in table-dm-parties, and they are the only rows',
          lay['dmRows'] == [x['id'] for x in mine] and lay['allRows'] == lay['dmAll'], [lay['dmRows'], lay['allRows']])
    row_checks(p, me, 'gm', tag, vp)
    for party in mine:
        links = party_links(p)
        check(f'H1-AC6 {tag}: "{party["name"]}" links to /b/<id> (R2)', link_for(links, party['id'], party['name']) is not None, links)
    if mine:
        check(f'S1-AC3 {tag}: a DM section with rows shows no table-dm-empty line', lay['dmEmptyAnywhere'] == 0, lay['dmEmptyAnywhere'])
    else:
        de = lay['dmEmpty'] or ''
        check(f'U3-AC2 {tag}: with no games the DM section shows table-dm-empty "You don\'t run any games yet." (straight or curly quote)',
              lay['dmEmptyShown'] and de.replace('’', "'").startswith("You don't run any games yet."), de)
        check(f'S1-AC3 ZA2-AC1 {tag}: for a GM, table-dm-empty adds "Start one with New game."',
              ('Start one with New game.' in de) == bool(me['gm']), [me['gm'], de])
    if me['gm']:
        check(f'S1-AC4 {tag}: "New game" (table-new-party) is inside the DM section, once, after the list',
              lay['newPartyInDm'] and lay['newPartyAll'] == 1 and lay['newPartyShown'] == 1 and (lay['newAfterList']),
              [lay['newPartyInDm'], lay['newPartyAll'], lay['newPartyShown'], lay['newAfterList']])
        shown = new_party_visible(p)
        check(f'H1-AC6 {tag}: "New game" is shown to a GM (R3)', len(shown) >= 1, len(shown))
        if shown:
            h = shown[0].bounding_box()['height']
            check(f'S1-AC7 {tag}: "New game" is at least 44 px tall', h >= 44, h)
    else:
        check(f'U3-AC2 {tag}: no "New game" for someone not on the GM list', lay['newPartyAll'] == 0 and not new_party_visible(p),
              [lay['newPartyAll'], lay['newPartyShown']])
    check(f'S1-AC4 {tag}: the status line (table-msg) is in the DM section', lay['msgInDm'], lay['msgInDm'])
    lib = p.locator('a[data-testid=table-library]')
    check(f'U3-AC1 H1-AC6 {tag}: table-library is a link to /library/ (R5)', lib.count() == 1 and lib.get_attribute('href') == '/library/',
          lib.count())
    back = p.locator('a[data-testid=front-back]')
    check(f'U3-AC1 {tag}: front-back is a link to /', back.count() == 1 and back.get_attribute('href') == '/', back.count())
    for tid in ('table-library', 'front-back'):
        loc = p.locator(f'[data-testid={tid}]')
        h = loc.first.bounding_box()['height'] if loc.count() and loc.first.is_visible() else 0
        check(f'S1-AC7 {tag}: {tid} is at least 44 px tall', h >= 44, h)
    check(f'U3-AC1 {tag}: no join form on /run/ and no builder link', lay['joinShown'] is False and not p.locator('a[href="/builder/"]').count(),
          [lay['joinShown']])
    edge_checks(p, tag, 'S1-AC7')
    common_end(p, tag, outside, n0, vp, f'run-{tag}')
    ctx.close()


def t_run_axe(browser, base, vp, scheme):
    tag = f'gm-empty@{vp[0]}-{scheme}'
    ctx, p, resp, outside, api = open_page(browser, base, GM_EMPTY_ME, vp, scheme, f'axe-u3-{tag}', bypass_csp=True, path=RUN)
    wait_ready(p, 0, 'table-dm-empty')
    v = axe_run(p)
    check(f'S1-AC7 U3 {tag}: axe-core reports no violations (GM with no parties)', not v, '; '.join(v)[:700])
    ctx.close()
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, vp, scheme, f'axe-u3-rows-{tag}', bypass_csp=True, path=RUN)
    wait_ready(p, 1, 'table-dm-empty')
    v = axe_run(p)
    check(f'H1-AC6 {tag}: axe-core reports no violations with a party row (R6)', not v, '; '.join(v)[:700])
    ctx.close()


def t_run_gm_click(browser, base):
    for label, sel, path in (('primary link', 'a[data-testid=table-party-open]', f'/b/{ID1}'),
                             ('"Character sheets"', 'a[data-testid=table-party-play]', f'/p/{ID1}')):
        n0 = len(ERRORS)
        ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='t1-click-gm', path=RUN)
        wait_ready(p, 1, 'table-dm-empty')
        p.locator(f'li[data-party="{ID1}"] {sel}').click()
        p.wait_for_url(base + path, timeout=5000)
        check(f'T1-AC2 T1-AC3 click: the gm {label} goes to {path}', p.url == base + path, p.url)
        ctx.close()
        ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]


def t_run_load_error(browser, base):
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='u3-load-error', idle=False, path=RUN,
                                           answers={'GET /api/me': (500, '{"error":"config"}')})
    try:
        p.get_by_text('could not be loaded', exact=False).first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    text = p.evaluate('() => document.body.innerText')
    check('H1-AC6 load error: /run/ says the games could not be loaded and lists none',
          'could not be loaded' in text and 'Thursday Crawl' not in text and not p.locator('li[data-testid=table-party]').count(), text[:300])
    errs = errs_of(n0)
    check('H1-AC6 load error: no page error (the 500 itself aside)', not errs, errs)
    ctx.close()


def t_new_party(browser, base):
    """Lead (11 Dec, SPEC H coverage): "New party" posts {} to /api/parties; 201 opens /b/<id>; anything else
    shows a message and gives the button back. (Now on /run/.)"""
    cases = [
        ('501 not_ready', (501, '{"error":"not_ready"}'), 'next release'),
        ('403 forbidden', (403, '{"error":"forbidden"}'), 'Only a GM'),
        ('409 limit', (409, '{"error":"limit"}'), '20 games'),  # ZA2-AC1 words
        ('a body that is not JSON', (500, 'oops'), 'could not be started'),
        ('a failed request', 'abort', 'could not be started'),
    ]
    for label, answer, words in cases:
        ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag=f'new-{label}', path=RUN,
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
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='new-201', path=RUN,
                                           answers={'POST /api/parties': (201, json.dumps({'partyId': pid, 'inviteSecret': 'x'}))})
    with p.expect_navigation(timeout=5000):
        p.get_by_role('button', name=NEW_PARTY).click()
    check('H1-AC6 new party, 201: the GM lands on the new party\'s board (/b/<id>)', p.url == base + f'/b/{pid}', p.url)
    ctx.close()
    # serve.py has no /b/<id> route (the Worker serves it): its 404 for the page itself is expected here.
    ERRORS[n0:] = [e for e in ERRORS[n0:] if 'status of 404 (File not found)' not in e]


def t_u9_name_input(browser, base):
    """U9-AC1: /run/ has table-new-party-name (a labelled text input, maxlength 40, placeholder "New party") before
    table-new-party; New party sends {name} trimmed, or {} when empty; Enter in the input starts the party too."""
    pid = 'b' * 64
    ok = (201, json.dumps({'partyId': pid, 'inviteSecret': 'x'}))
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='u9-ac1', path=RUN, answers={'POST /api/parties': ok})
    wait_ready(p, 1, 'table-dm-empty')
    info = p.evaluate("""() => { const i = document.querySelector('[data-testid=table-new-party-name]');
        const b = document.querySelector('[data-testid=table-new-party]'); if (!i) return null;
        const lab = (i.labels && i.labels[0] && i.labels[0].textContent.trim()) || i.getAttribute('aria-label') || '';
        return { type: i.type, max: i.getAttribute('maxlength'), ph: i.getAttribute('placeholder'), lab,
          before: !!b && !!(i.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
          inDm: !!i.closest('[data-testid=table-dm]'), shown: i.getClientRects().length > 0 }; }""")
    check('U9-AC1 table-new-party-name is a visible text input in the DM section, before table-new-party',
          bool(info) and info['type'] == 'text' and info['inDm'] and info['shown'] and info['before'], info)
    check('U9-AC1 the name input is labelled "Party name", maxlength 40, placeholder "New party"',
          bool(info) and info['lab'] == 'Party name' and info['max'] == '40' and info['ph'] == 'New party', info)
    p.close()
    ctx.close()
    cases = [('a trimmed name', '  Dungeon Dogs  ', 'click', {'name': 'Dungeon Dogs'}),
             ('only spaces', '   ', 'click', {}), ('nothing typed', '', 'click', {}),
             ('Enter in the input', ' Floor Two ', 'enter', {'name': 'Floor Two'})]
    for label, typed, how, want in cases:
        ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='u9-ac1-post', path=RUN, answers={'POST /api/parties': ok})
        wait_ready(p, 1, 'table-dm-empty')
        p.locator('[data-testid=table-new-party-name]').fill(typed)
        with p.expect_navigation(timeout=5000):
            if how == 'enter':
                p.locator('[data-testid=table-new-party-name]').press('Enter')
            else:
                p.get_by_role('button', name=NEW_PARTY).click()
        posts_ = [r for r in REQS if r['key'] == 'POST /api/parties']
        body = None
        try:
            body = json.loads(posts_[0]['body']) if posts_ and posts_[0]['body'] else None
        except ValueError:
            pass
        check(f'U9-AC1 New party with {label} posts {json.dumps(want)} and opens the board',
              len(posts_) == 1 and body == want and p.url == base + f'/b/{pid}', [posts_, p.url])
        ctx.close()
    ERRORS[n0:] = [e for e in ERRORS[n0:] if 'Failed to load resource' not in e and '404' not in e]


def t_u9_name_axe_shots(browser, base, vp, scheme):
    tag = f'u9@{vp[0]}-{scheme}'
    ctx, p, resp, outside, api = open_page(browser, base, GM_EMPTY_ME, vp, scheme, f'axe-{tag}', bypass_csp=True, path=RUN)
    wait_ready(p, 0, 'table-dm-empty')
    p.locator('[data-testid=table-new-party-name]').fill('A rather long party name to check wrapping')
    p.screenshot(path=f'{SHOTS}/u9-run-{vp[0]}-{scheme}.png')
    v = axe_run(p)
    check(f'U9-AC6 {tag}: /run/ with the name input has no axe violations', not v, '; '.join(v)[:700])
    check(f'U9-AC6 {tag}: /run/ has no sideways scroll', sideways(p)[0] <= sideways(p)[1], sideways(p))
    ctx.close()


def t_hostile_run(browser, base):
    me = {'email': 'gm@example.test', 'gm': True, 'parties': [{'id': ID3, 'name': HOSTILE, 'role': 'gm', 'updated': '2031-01-03 12:00:00'}]}
    ctx, p, resp, outside, api = open_page(browser, base, me, tag='hostile-run', path=RUN)
    wait_ready(p, 1, 'table-dm-empty')
    text = p.evaluate('() => document.body.innerText')
    check('H1-AC6 hostile: a party name with markup shows as text on /run/ (R4)', HOSTILE in text, text[:400])
    made = p.evaluate("""() => ({ img: [...document.querySelectorAll('img')].filter(i => i.getAttribute('src') === 'x').length,
        b: [...document.querySelectorAll('b')].filter(b => b.textContent === 'Bold').length, pwned: !!window.__pwned })""")
    check('H1-AC6 hostile: no element is made from the name and nothing in it runs (R4)',
          made == {'img': 0, 'b': 0, 'pwned': False}, made)
    csp = p.evaluate('window.__csp')
    check('H1-AC6 hostile: zero securitypolicyviolation events (Trusted Types never tripped)', not csp, csp)
    ctx.close()


# ------------------------------------------------------------------ S1/T1 player half on /play/ (U5-AC4)
JOIN_ID = 'b' * 64


def join_parts(p):
    return (p.locator('form[data-testid=table-join-form]'), p.locator('input[data-testid=table-join-code]'),
            p.locator('button[data-testid=table-join-go]'), p.locator('p[data-testid=table-join-msg]'))


def t_play_games(browser, base, vp, scheme, me, who):
    tag = f'{who}@{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, me, vp, scheme, f's1-{tag}', path=PLAY)
    mine = roles(me, 'player')
    wait_ready(p, len(mine), 'table-empty')
    lay = p.evaluate(LAYOUT)
    check(f'U5-AC4 {tag}: {PLAY} answers 200', resp is not None and resp.status == 200, resp.status if resp else None)
    check(f'H1-AC6 {tag}: the page asks GET /api/me (R1)', 'GET /api/me' in api, api)
    check(f'S1-AC1 S1-AC5 {tag}: the player section is shown, labelled by a heading "Games you play in"',
          lay['playShown'] and hlabel(lay['playLabel'], 'Games you play in'), [lay['play'], lay['playShown'], lay['playLabel']])
    check(f'S1-AC1 {tag}: the DM section is not on /play/, and no New party', (not lay['dm'] or not lay['dmShown'])
          and lay['newPartyShown'] == 0 and not new_party_visible(p), [lay['dm'], lay['dmShown'], lay['newPartyShown']])
    check(f'S1-AC2 {tag}: the games you play in are rows in table-play-parties, and the only rows',
          lay['playRows'] == [x['id'] for x in mine] and lay['allRows'] == lay['playAll'], [lay['playRows'], lay['allRows']])
    row_checks(p, me, 'player', tag, vp)
    for party in mine:
        links = party_links(p)
        check(f'H1-AC6 {tag}: "{party["name"]}" links to /p/<id> (R2)', link_for(links, party['id'], party['name']) is not None, links)
    if mine:
        check(f'S1-AC5 {tag}: with player rows there is no table-empty line', lay['emptyAnywhere'] == 0, lay['emptyAnywhere'])
    else:
        check(f'S1-AC5 {tag}: with no rows the player section shows table-empty with the spec text',
              # Z (words, "game code" was "party code"): either wording of the code is taken in this sentence
              lay['playEmptyShown'] and lay['playEmpty'] in ('No games yet. Type a party code below to join one, or ask your DM to add you.',
                  'No games yet. Type a game code below to join one, or ask your DM to add you.'), lay['playEmpty'])
    form, code, go, msg = join_parts(p)
    check(f'T1-AC5 S1-AC5 {tag}: the join form, code input, Join button, message and the table-join link are in the player section',
          len(lay['joinInPlay']) == 5 and lay['joinShown'], lay['joinInPlay'])
    check(f'S1-AC5 {tag}: the join form comes after the player list', lay['joinAfterList'], lay['joinAfterList'])
    if code.count() == 1:
        label = p.evaluate("""() => { const i = document.querySelector('[data-testid=table-join-code]');
            const l = i.labels && i.labels[0] ? i.labels[0].textContent : '';
            return [i.getAttribute('aria-label') || '', l, i.getAttribute('aria-labelledby') || ''].join(' | '); }""")
        lab2 = p.evaluate("""() => { const i = document.querySelector('[data-testid=table-join-code]');
            const id = i.getAttribute('aria-labelledby'); const e = id && document.getElementById(id);
            return e ? e.textContent : ''; }""")
        check(f'T1-AC5 ZA2-AC2 {tag}: the code input has an accessible label containing "Game code"', 'game code' in (label + lab2).lower(), label)
        check(f'T1-AC5 {tag}: the Join button says "Join"', go.inner_text().strip() == 'Join', go.inner_text())
        h = go.bounding_box()['height'] if go.is_visible() else 0
        check(f'S1-AC7 {tag}: the Join button is at least 44 px tall', h >= 44, h)
    for tid, href in (('table-builder', '/builder/?new=1'), ('front-back', '/')):
        loc = p.locator(f'a[data-testid={tid}]')
        check(f'U5-AC1 {tag}: {tid} is a link to {href}', loc.count() == 1 and loc.get_attribute('href') == href, loc.count())
        h = loc.first.bounding_box()['height'] if loc.count() and loc.first.is_visible() else 0
        check(f'S1-AC7 {tag}: {tid} is at least 44 px tall', h >= 44, h)
    if mine:
        edge_checks(p, tag, 'S1-AC7')
    common_end(p, tag, outside, n0, vp, f'play-{tag}')
    ctx.close()


def t_play_empty_join(browser, base):
    ctx, p, resp, outside, api = open_page(browser, base, EMPTY_ME, tag='t1-empty', path=PLAY)
    wait_ready(p, 0, 'table-empty')
    empty = p.locator('[data-testid=table-empty]')
    check('T1-AC6 empty: the table-empty message is shown', empty.count() >= 1 and empty.first.is_visible(), empty.count())
    form, code, go, msg = join_parts(p)
    check('T1-AC6 empty: the join form is visible', form.count() == 1 and form.is_visible(), form.count())
    check('T1-AC6 empty: no party rows', p.locator('li[data-testid=table-party]').count() == 0)
    ctx.close()
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, EMPTY_ME, tag='empty', path=PLAY)
    p.wait_for_timeout(300)
    check('H1-AC6 empty: a player with no parties gets /play/ with no error and no "New game"',
          not new_party_visible(p) and len(ERRORS) == n0, ERRORS[n0:])
    ctx.close()
    ctx, p, resp, outside, api = open_page(browser, base, PLAYER_ME, tag='player-no-newparty', path=PLAY)
    wait_ready(p, 1, 'table-empty')
    check('H1-AC6 player: "New game" is not shown to a player (R3)', not new_party_visible(p), p.inner_text('body')[:200])
    ctx.close()


def t_hostile_play(browser, base):
    ctx, p, resp, outside, api = open_page(browser, base, HOSTILE_ME, tag='hostile', path=PLAY)
    wait_ready(p, 1, 'table-empty')
    text = p.evaluate('() => document.body.innerText')
    check('H1-AC6 hostile: a party name with markup shows as text on /play/ (R4)', HOSTILE in text, text[:400])
    made = p.evaluate("""() => ({ img: [...document.querySelectorAll('img')].filter(i => i.getAttribute('src') === 'x').length,
        b: [...document.querySelectorAll('b')].filter(b => b.textContent === 'Bold').length, pwned: !!window.__pwned })""")
    check('H1-AC6 hostile: no element is made from the name and nothing in it runs (R4)',
          made == {'img': 0, 'b': 0, 'pwned': False}, made)
    csp = p.evaluate('window.__csp')
    check('H1-AC6 hostile: zero securitypolicyviolation events (Trusted Types never tripped)', not csp, csp)
    ctx.close()


def t_play_load_error(browser, base):
    """S1-AC6 / H1-AC6: a failed /api/me shows the error line in the player section, and lists no rows."""
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='s1-load-error', idle=False, path=PLAY,
                                           answers={'GET /api/me': (500, '{"error":"config"}')})
    try:
        p.locator(PLAY_SEC).get_by_text('could not be loaded', exact=False).first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    lay = p.evaluate(LAYOUT)
    check('S1-AC6 load error: the player section shows the error line ("could not be loaded")',
          lay['playShown'] and 'could not be loaded' in lay['playText'], lay['playText'][:300])
    check('S1-AC6 load error: the DM section is absent (reading S1a)', not lay['dm'] or not lay['dmShown'], [lay['dm'], lay['dmShown']])
    check('S1-AC6 load error: no rows, no loading line left', not lay['allRows'] and 'Loading your games' not in lay['playText'],
          [lay['allRows'], lay['playText'][:200]])
    errs = errs_of(n0)
    check('S1-AC6 load error: no page error (the 500 itself aside)', not errs, errs)
    ctx.close()


def t_play_loading(browser, base):
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='s1-loading', answers={'GET /api/me': 'hold'}, idle=False, path=PLAY)
    try:
        p.wait_for_function('() => !!document.querySelector("section[data-testid=table-play]")', timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    for _ in range(50):
        if HELD:
            break
        p.wait_for_timeout(100)
    lay = p.evaluate(LAYOUT)
    check('S1-AC6 loading: GET /api/me was asked and is still pending', len(HELD) == 1, len(HELD))
    check('S1-AC6 loading: the player section says "Loading your games…"', 'Loading your games' in lay['playText'], lay['playText'][:300])
    check('S1-AC6 loading: no party row yet', not lay['allRows'], lay['allRows'])
    if HELD:
        HELD.pop().fulfill(status=200, content_type='application/json', body=json.dumps(GM_ME),
                           headers={'cache-control': 'no-store, no-transform'})
        try:
            p.locator(f'{PLAY_SEC} li[data-testid=table-party]').first.wait_for(timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        lay = p.evaluate(LAYOUT)
        check('S1-AC6 loading: once /api/me answers, the loading line is gone and the player row is in its section',
              'Loading your games' not in lay['playText'] and lay['playRows'] == [ID2], [lay['playText'][:200], lay['playRows']])
    ctx.close()


def t_play_click(browser, base):
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, PLAYER_ME, tag='t1-click-player', path=PLAY)
    wait_ready(p, 1, 'table-empty')
    p.locator(f'li[data-party="{ID1}"] a[data-testid=table-party-open]').click()
    p.wait_for_url(base + f'/p/{ID1}?crawler=mine', timeout=5000)
    check('T1-AC2 T2-AC1 click: the player primary link goes to /p/<id>?crawler=mine', p.url == base + f'/p/{ID1}?crawler=mine', p.url)
    ctx.close()
    ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]


def t_play_join(browser, base):
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='t1-join', path=PLAY)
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
        ('404', (404, '{"error":"not_found"}'), 'No game has that code'),
        ('429', (429, '{"error":"rate_limited"}'), 'Too many tries'),
    ]
    for label, answer, words in cases:
        n0 = len(ERRORS)
        ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag=f't1-join-{label}', answers={'POST /api/join': answer}, path=PLAY)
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
        errs = errs_of(n0)
        check(f'T1-AC5 join {label}: no page error', not errs, errs)
        ctx.close()
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, GM_ME, tag='t1-join-200', path=PLAY,
                                           answers={'POST /api/join': (200, json.dumps({'partyId': JOIN_ID}))})
    form, code, go, msg = join_parts(p)
    code.fill('abcdefgh')
    go.click()
    p.wait_for_url(base + f'/p/{JOIN_ID}', timeout=5000)
    check('T1-AC5 join 200: the page goes to /p/<partyId>', p.url == base + f'/p/{JOIN_ID}', p.url)
    ctx.close()
    ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]


# ------------------------------------------------------------------ U5: characters on /play/
U1, U2, U3 = 'u1' + 'a' * 30, 'u2' + 'b' * 30, 'u3' + 'c' * 30
CHAR_ME = {'email': 'player@example.test', 'gm': False, 'parties': [
    {'id': ID1, 'name': 'Thursday Crawl', 'role': 'player', 'updated': '2031-01-01 12:00:00'},
    {'id': ID2, 'name': 'Second Floor Gang', 'role': 'player', 'updated': '2031-01-02 12:00:00'},
    {'id': ID3, 'name': 'Open Floor', 'role': 'player', 'updated': '2031-01-03 12:00:00'},
]}
CHARS = {
    'unplaced': [
        {'id': U1, 'name': 'Rook Test', 'updated': '2031-01-01 12:00:00'},
        {'id': U2, 'name': 'Busy Bee', 'updated': '2031-01-02 12:00:00', 'placing': ID3},
    ],
    'placed': [
        {'partyId': ID1, 'party': 'Thursday Crawl', 'crawlerId': 'c1', 'name': 'Placed Pat', 'level': 3, 'unspent': 2},
        {'partyId': ID2, 'party': 'Second Floor Gang', 'crawlerId': 'c2', 'name': 'Placed Quinn', 'level': 1, 'unspent': 0},
    ],
    'open': [{'partyId': ID3, 'party': 'Open Floor'}],
}
CHAR_ROW = 'li[data-testid=char-row]'
PLAY_SEC = 'section[data-testid=table-play]'


def chars_open(browser, base, vp=(1200, 900), scheme='light', tag='u5', chars=None, me=None, **kw):
    ctx, p, resp, outside, api = open_page(browser, base, me or CHAR_ME, vp, scheme, tag, path=PLAY, chars=chars or CHARS, **kw)
    try:
        p.locator('[data-testid=char-list]').first.wait_for(timeout=5000)
        p.locator(CHAR_ROW).first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    return ctx, p, resp, outside, api


def row(p, cid):
    return p.locator(f'{CHAR_ROW}[data-id="{cid}"]')


def t_chars(browser, base, vp, scheme):
    tag = f'chars@{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = chars_open(browser, base, vp, scheme, f'u5-{tag}')
    check(f'U5-AC1 {tag}: the page asks GET /api/characters', 'GET /api/characters' in api, api)
    check(f'U5-AC1 {tag}: char-list is shown with one char-row per character (4)',
          p.locator('[data-testid=char-list]').count() == 1 and p.locator(CHAR_ROW).count() == 4, p.locator(CHAR_ROW).count())
    kinds = p.evaluate(f"() => [...document.querySelectorAll('{CHAR_ROW}')].map(r => [r.getAttribute('data-id'), r.getAttribute('data-kind')])")
    check(f'U5-AC1 {tag}: each char-row has data-id and data-kind placed or unplaced',
          sorted(kinds) == sorted([[U1, 'unplaced'], [U2, 'unplaced'], ['c1', 'placed'], ['c2', 'placed']]) or
          sorted(kinds) == sorted([[U1, 'unplaced'], [U2, 'unplaced'], [ID1, 'placed'], [ID2, 'placed']]), kinds)
    check(f'U5-AC1 {tag}: with characters char-empty is absent', p.locator('[data-testid=char-empty]').count() == 0)
    placed = p.locator(f'{CHAR_ROW}[data-kind=placed]')
    for i, (name, game, lvl) in enumerate((('Placed Pat', 'Thursday Crawl', '3'), ('Placed Quinn', 'Second Floor Gang', '1'))):
        r = placed.nth(i)
        t = r.inner_text() if placed.count() > i else ''
        check(f'U5-AC1 {tag}: the placed row shows the name "{name}", the level {lvl} and the game "{game}"',
              name in t and game in t and lvl in t, t)
    for cid, name in ((U1, 'Rook Test'), (U2, 'Busy Bee')):
        t = row(p, cid).inner_text() if row(p, cid).count() else ''
        check(f'U5-AC1 {tag}: the unplaced row {name} shows its name', name in t, t)
    t1 = row(p, U1).inner_text() if row(p, U1).count() else ''
    check(f'U5-AC1 {tag}: an unplaced row not being placed says "Not in a game yet"', 'Not in a game yet' in t1, t1)
    # placed rows: find by name since the data-id of a placed row is not fixed by the spec
    for cid_name, pid, unspent in (('Placed Pat', ID1, 2), ('Placed Quinn', ID2, 0)):
        r = p.locator(CHAR_ROW).filter(has_text=cid_name)
        play = r.locator('a[data-testid=char-play]')
        edit = r.locator('a[data-testid=char-edit], a[data-testid=char-sheet]')  # ZA2-AC6 names the placed row's link char-sheet
        lvl = r.locator('a[data-testid=char-levelup]')
        check(f'U5-AC2 {tag}: {cid_name}: char-play goes to /p/<partyId>?crawler=mine',
              play.count() == 1 and play.get_attribute('href') == f'/p/{pid}?crawler=mine', play.count())
        check(f'U5-AC2 {tag}: {cid_name}: char-edit goes to /p/<partyId>?crawler=mine&tab=sheet',
              edit.count() == 1 and edit.get_attribute('href') == f'/p/{pid}?crawler=mine&tab=sheet', edit.count())
        if unspent:
            check(f'U5-AC2 {tag}: {cid_name}: char-levelup says "Level up" and has the edit href when unspent > 0',
                  lvl.count() == 1 and 'Level up' in lvl.inner_text() and lvl.get_attribute('href') == f'/p/{pid}?crawler=mine&tab=sheet',
                  lvl.count())
        else:
            check(f'U5-AC2 {tag}: {cid_name}: no char-levelup when unspent is 0', lvl.count() == 0, lvl.count())
        hs = [loc.first.bounding_box()['height'] for loc in (play, edit) if loc.count() and loc.first.is_visible()]
        check(f'U5-AC7 {tag}: {cid_name}: the row links are at least 44 px tall', len(hs) == 2 and min(hs) >= 44, hs)
    u = row(p, U1)
    ed = u.locator('a[data-testid=char-edit]')
    check(f'U5-AC3 {tag}: unplaced char-edit goes to /builder/?character=<id>',
          ed.count() == 1 and ed.get_attribute('href') == f'/builder/?character={U1}', ed.count())
    check(f'U5-AC3 {tag}: an unplaced row has char-delete and char-use, and no char-play',
          u.locator('[data-testid=char-delete]').count() == 1 and u.locator('[data-testid=char-use]').count() == 1
          and u.locator('[data-testid=char-play]').count() == 0, u.inner_html()[:200])
    b = row(p, U2)
    fin = b.get_by_role('link', name=re.compile(r'finish joining', re.I))
    check(f'U4-AC3 {tag}: a row being placed offers "Finish joining" (the same link) and names its game',
          fin.count() == 1 and fin.get_attribute('href') == f'/p/{ID3}?crawler=mine&character={U2}' and 'Open Floor' in b.inner_text(),
          [fin.count(), b.inner_text()])
    check(f'U4-AC3 {tag}: a row being placed has no char-use (it cannot go to a second game)', b.locator('[data-testid=char-use]').count() == 0,
          b.locator('[data-testid=char-use]').count())
    for tid, href in (('table-builder', '/builder/?new=1'), ('front-back', '/')):
        loc = p.locator(f'a[data-testid={tid}]')
        check(f'U5-AC1 {tag}: {tid} is a link to {href}', loc.count() == 1 and loc.get_attribute('href') == href, loc.count())
    tb = p.locator('[data-testid=table-builder]')
    check(f'U5-AC1 {tag}: table-builder says "Make a new character"', (tb.first.inner_text().strip() if tb.count() else '') == 'Make a new character', tb.count())
    hs = []
    for loc in (u.locator('[data-testid=char-edit]'), u.locator('[data-testid=char-delete]'), u.locator('[data-testid=char-use]')):
        if loc.count() and loc.first.is_visible():
            hs.append(loc.first.bounding_box()['height'])
    check(f'U5-AC7 {tag}: char-edit, char-delete and char-use are at least 44 px tall', len(hs) == 3 and min(hs) >= 44, hs)
    check(f'U5-AC4 {tag}: the S1 player section and join form are still on the page',
          p.locator(PLAY_SEC).count() == 1 and p.locator('[data-testid=table-join-form]').count() == 1)
    common_end(p, tag, outside, n0, vp, f'chars-{tag}')
    ctx.close()


def t_chars_empty(browser, base):
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = open_page(browser, base, CHAR_ME, tag='u5-empty', path=PLAY, chars=NO_CHARS)
    try:
        p.locator('[data-testid=char-empty]').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    e = p.locator('[data-testid=char-empty]')
    check('U5-AC1 empty: char-empty says "No characters yet. Make one in the builder."',
          e.count() == 1 and e.inner_text().strip() == 'No characters yet. Make one in the builder.', e.count())
    check('U5-AC1 empty: no char-row, and table-builder and front-back are still there',
          p.locator(CHAR_ROW).count() == 0 and p.locator('a[data-testid=table-builder]').count() == 1
          and p.locator('a[data-testid=front-back]').count() == 1)
    errs = errs_of(n0)
    check('U5-AC7 empty: no page error', not errs, errs)
    ctx.close()


def t_chars_hostile(browser, base):
    ch = {'unplaced': [{'id': U1, 'name': HOSTILE, 'updated': '2031-01-01 12:00:00'}],
          'placed': [{'partyId': ID1, 'party': HOSTILE, 'crawlerId': 'c1', 'name': HOSTILE, 'level': 1, 'unspent': 0}], 'open': []}
    ctx, p, resp, outside, api = chars_open(browser, base, tag='u5-hostile', chars=ch)
    text = p.evaluate('() => document.body.innerText')
    check('U5-AC7 hostile: a character name and a game name with markup show as text', text.count(HOSTILE) >= 2, text[:400])
    made = p.evaluate("""() => ({ img: [...document.querySelectorAll('img')].filter(i => i.getAttribute('src') === 'x').length,
        b: [...document.querySelectorAll('b')].filter(b => b.textContent === 'Bold').length, pwned: !!window.__pwned })""")
    check('U5-AC7 hostile: no element is made from the names and nothing in them runs', made == {'img': 0, 'b': 0, 'pwned': False}, made)
    csp = p.evaluate('window.__csp')
    check('U5-AC7 hostile: zero securitypolicyviolation events', not csp, csp)
    ctx.close()


def t_chars_axe(browser, base, vp, scheme):
    tag = f'chars@{vp[0]}-{scheme}'
    ctx, p, resp, outside, api = chars_open(browser, base, vp, scheme, f'axe-u5-{tag}', bypass_csp=True)
    v = axe_run(p)
    check(f'U5-AC7 {tag}: axe-core reports no violations with placed, unplaced and placing rows', not v, '; '.join(v)[:700])
    row(p, U1).locator('[data-testid=char-use]').click()
    try:
        p.locator('[data-testid=char-use-form]').first.wait_for(timeout=3000)
    except Exception:  # noqa: BLE001
        pass
    v = axe_run(p)
    check(f'U5-AC7 {tag}: axe-core reports no violations with the use form open', not v, '; '.join(v)[:700])
    ctx.close()
    ctx, p, resp, outside, api = open_page(browser, base, CHAR_ME, vp, scheme, f'axe-u5-empty-{tag}', bypass_csp=True, path=PLAY, chars=NO_CHARS)
    try:
        p.locator('[data-testid=char-empty]').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    v = axe_run(p)
    check(f'U5-AC7 {tag}: axe-core reports no violations with no characters', not v, '; '.join(v)[:700])
    ctx.close()


def t_char_delete(browser, base):
    # Z2-AC2 amends U-R4: char-delete asks in the approve pop-up (confirm-dialog, Z1), never window.confirm; the pop-up
    # itself is checked in tests/e2e/table/test_z_delete.py.
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = chars_open(browser, base, tag='u5-delete', answers={f'DELETE /api/characters/{U1}': (204, '')})
    asked = []
    p.on('dialog', lambda d: (asked.append(d.type), d.dismiss()))
    n = len(REQS)
    row(p, U1).locator('[data-testid=char-delete]').click()
    dlg = p.locator('dialog[data-testid=confirm-dialog][open]')
    try:
        dlg.wait_for(timeout=3000)
    except Exception:  # noqa: BLE001
        pass
    check('U5-AC3 delete: char-delete asks first (the approve pop-up, Z2-AC2; no window.confirm)',
          dlg.count() == 1 and not asked, [dlg.count(), asked])
    if p.get_by_test_id('confirm-cancel').count():
        p.get_by_test_id('confirm-cancel').first.click()
    p.wait_for_timeout(300)
    check('U5-AC3 delete: Cancel sends no DELETE and keeps the row',
          not [r for r in REQS[n:] if r['key'].startswith('DELETE ')] and row(p, U1).count() == 1, REQS[n:])
    row(p, U1).locator('[data-testid=char-delete]').click()
    if p.get_by_test_id('confirm-approve').count():
        p.get_by_test_id('confirm-approve').first.click()
    for _ in range(30):
        if row(p, U1).count() == 0:
            break
        p.wait_for_timeout(100)
    sent = [r for r in REQS if r['key'] == f'DELETE /api/characters/{U1}']
    check('U5-AC3 delete: Approve sends DELETE /api/characters/<id> and the row goes', len(sent) == 1 and row(p, U1).count() == 0,
          [r['key'] for r in REQS])
    errs = errs_of(n0)
    check('U5-AC3 delete: no page error', not errs, errs)
    ctx.close()


def use_form(p, cid=U1):
    r = row(p, cid)
    r.locator('[data-testid=char-use]').click()
    try:
        p.locator('[data-testid=char-use-form]').first.wait_for(timeout=3000)
    except Exception:  # noqa: BLE001
        pass
    return (p.locator('[data-testid=char-use-form]'), p.locator('input[data-testid=char-use-code]'),
            p.locator('[data-testid=char-use-party]'), p.locator('[data-testid=char-use-go]'), p.locator('[data-testid=char-use-msg]'))


def posts(key):
    return [r for r in REQS if r['key'] == key]


def t_char_use(browser, base):
    ctx, p, resp, outside, api = chars_open(browser, base, tag='u5-use-open')
    check('U5-AC3 use: the form is not shown before char-use is pressed', not p.locator('[data-testid=char-use-form]').count()
          or not p.locator('[data-testid=char-use-form]').first.is_visible())
    form, code, party, go, msg = use_form(p)
    check('U5-AC3 use: char-use opens char-use-form with char-use-code, char-use-party, char-use-go and char-use-msg',
          form.count() == 1 and form.first.is_visible() and code.count() == 1 and party.count() == 1 and go.count() == 1 and msg.count() == 1,
          [form.count(), code.count(), party.count(), go.count(), msg.count()])
    if code.count() == 1:
        code.fill('abcd efgh')
        check('U5-AC3 use: char-use-code formats as the join form does, ABCD-EFGH (U-R6)', code.input_value() == 'ABCD-EFGH', code.input_value())
        code.fill('abc')
        n = len(REQS)
        go.click()
        p.wait_for_timeout(300)
        check('U5-AC3 use: fewer than 8 characters shows a message containing "8" and sends no request',
              '8' in msg.inner_text() and not [r for r in REQS[n:] if r['key'].startswith('POST ')], [msg.inner_text(), REQS[n:]])
    ctx.close()
    for label, answer, words in (('404', (404, '{"error":"not_found"}'), 'No game has that code'),
                                 ('429', (429, '{"error":"rate_limited"}'), 'Too many tries')):
        n0 = len(ERRORS)
        ctx, p, resp, outside, api = chars_open(browser, base, tag=f'u5-use-{label}', answers={'POST /api/join': answer})
        form, code, party, go, msg = use_form(p)
        code.fill('abcdefgh')
        go.click()
        try:
            p.get_by_text(words, exact=False).first.wait_for(timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        check(f'U5-AC3 use {label}: char-use-msg contains "{words}"', words in msg.inner_text(), msg.inner_text())
        check(f'U5-AC3 use {label}: nothing is placed after a failed join and the page stays',
              not posts(f'POST /api/characters/{U1}/placing') and '/play/' in p.url, p.url)
        errs = errs_of(n0)
        check(f'U5-AC3 use {label}: no page error', not errs, errs)
        ctx.close()
    # success with a typed code: join, then placing, then navigate (in that order)
    n0 = len(ERRORS)
    dest = f'/p/{JOIN_ID}?crawler=mine&character={U1}'
    ctx, p, resp, outside, api = chars_open(browser, base, tag='u5-use-code', answers={
        'POST /api/join': (200, json.dumps({'partyId': JOIN_ID})), f'POST /api/characters/{U1}/placing': (200, '{}')})
    form, code, party, go, msg = use_form(p)
    code.fill('abcdefgh')
    go.click()
    try:
        p.wait_for_url(base + dest, timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    keys = [r['key'] for r in REQS if r['key'].startswith('POST ')]
    check('U5-AC3 U4-AC3 use with a code: POST /api/join, then POST /api/characters/<id>/placing, then the page opens /p/<partyId>?crawler=mine&character=<id>',
          keys == ['POST /api/join', f'POST /api/characters/{U1}/placing'] and p.url == base + dest, [keys, p.url])
    j, pl = posts('POST /api/join'), posts(f'POST /api/characters/{U1}/placing')
    try:
        jb, pb = json.loads(j[0]['body']), json.loads(pl[0]['body'])
    except (ValueError, IndexError, TypeError):
        jb = pb = None
    check('U5-AC3 U4-AC3 use with a code: bodies are {"code":"ABCD-EFGH"} and {"partyId":<id>}, both JSON',
          jb == {'code': 'ABCD-EFGH'} and pb == {'partyId': JOIN_ID} and all('application/json' in x['ctype'] for x in j + pl), [j, pl])
    ctx.close()
    ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]
    # success choosing an open party: no join, only placing
    n0 = len(ERRORS)
    dest = f'/p/{ID3}?crawler=mine&character={U1}'
    ctx, p, resp, outside, api = chars_open(browser, base, tag='u5-use-party', answers={f'POST /api/characters/{U1}/placing': (200, '{}')})
    form, code, party, go, msg = use_form(p)
    tag = party.first.evaluate('e => e.tagName.toLowerCase()') if party.count() else ''
    if tag == 'select':
        party.first.select_option(value=ID3)
    elif party.count():
        party.first.get_by_text('Open Floor').first.click()
    check('U5-AC3 use: char-use-party offers the open game by name (U-R5)', 'Open Floor' in (party.first.inner_text() if party.count() else ''),
          party.count())
    go.click()
    try:
        p.wait_for_url(base + dest, timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    keys = [r['key'] for r in REQS if r['key'].startswith('POST ')]
    check('U5-AC3 U4-AC3 use with a chosen game: no POST /api/join, one placing, then /p/<partyId>?crawler=mine&character=<id>',
          keys == [f'POST /api/characters/{U1}/placing'] and p.url == base + dest, [keys, p.url])
    ctx.close()
    ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]


def t_char_placing(browser, base):
    """S1 (cancel a join, has_crawler), S5 (no double listing), N3 (nameless crawler)."""
    n0 = len(ERRORS)
    # S1: a placing row has char-finish (a link) and char-cancel; cancel sends DELETE .../placing and the row is unplaced
    ctx, p, resp, outside, api = chars_open(browser, base, tag='s1-cancel',
                                            answers={f'DELETE /api/characters/{U2}/placing': (204, '')})
    b = row(p, U2)
    fin, can = b.locator('[data-testid=char-finish]'), b.locator('[data-testid=char-cancel]')
    check('S1 U4-AC3 a placing row has char-finish (link to the same place) and char-cancel',
          fin.count() == 1 and can.count() == 1 and fin.get_attribute('href') == f'/p/{ID3}?crawler=mine&character={U2}',
          [fin.count(), can.count()])
    check('S1 an unplaced row has neither char-finish nor char-cancel',
          row(p, U1).locator('[data-testid=char-finish]').count() == 0 and row(p, U1).locator('[data-testid=char-cancel]').count() == 0)
    hs = [x.first.bounding_box()['height'] for x in (fin, can) if x.count() and x.first.is_visible()]
    check('S1 char-finish and char-cancel are at least 44 px tall', len(hs) == 2 and min(hs) >= 44, hs)
    after = json.loads(json.dumps(CHARS))
    after['unplaced'][1].pop('placing')
    p.route(base + '/api/characters', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(after)))
    can.click()
    for _ in range(30):
        if row(p, U2).locator('[data-testid=char-cancel]').count() == 0:
            break
        p.wait_for_timeout(100)
    sent = [r for r in REQS if r['key'] == f'DELETE /api/characters/{U2}/placing']
    check('S1 cancel joining sends DELETE /api/characters/<id>/placing once', len(sent) == 1, [r['key'] for r in REQS])
    b = row(p, U2)
    t = b.inner_text() if b.count() else ''
    check('S1 ... and the row becomes unplaced: "Not in a game yet", char-use, no char-finish',
          b.count() == 1 and b.get_attribute('data-kind') == 'unplaced' and 'Not in a game yet' in t
          and b.locator('[data-testid=char-use]').count() == 1 and b.locator('[data-testid=char-finish]').count() == 0, t)
    errs = errs_of(n0, drop404=True)
    check('S1 cancel: no page error', not errs, errs)
    ctx.close()


def t_char_has_crawler(browser, base):
    n0 = len(ERRORS)
    # S1: placing answers 409 has_crawler
    ctx, p, resp, outside, api = chars_open(browser, base, tag='s1-has',
                                            answers={f'POST /api/characters/{U1}/placing': (409, '{"error":"has_crawler"}')})
    form, code, party, go, msg = use_form(p)
    if party.count() and party.first.evaluate('e => e.tagName.toLowerCase()') == 'select':
        party.first.select_option(value=ID3)
    go.click()
    try:
        p.get_by_text('You already have a character in that game.', exact=False).first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    check('S1 a 409 has_crawler shows "You already have a character in that game." and stays on /play/',
          'You already have a character in that game.' in msg.inner_text() and '/play/' in p.url, [msg.inner_text(), p.url])
    ctx.close()
    ERRORS[n0:] = [e for e in ERRORS[n0:] if '409' not in e and '404' not in e]


def t_char_listing(browser, base):
    # S5: a game holding my placed character is not also a table-play row; one with no character stays
    ctx, p, resp, outside, api = chars_open(browser, base, tag='s5')
    p.wait_for_timeout(300)
    ids = p.evaluate("() => [...document.querySelectorAll('[data-testid=table-play-parties] li[data-testid=table-party]')].map(r => r.getAttribute('data-party'))")
    check('S5 games holding my placed characters are not also listed as table-play rows', ID1 not in ids and ID2 not in ids, ids)
    check('S5 a joined game with no character stays a table-play row', ID3 in ids, ids)
    ctx.close()
    # N3: a placed crawler with no name lists as "Crawler"
    nameless = json.loads(json.dumps(CHARS))
    nameless['placed'][0]['name'] = ''
    ctx, p, resp, outside, api = chars_open(browser, base, tag='n3', chars=nameless)
    t = p.locator(f'{CHAR_ROW}[data-kind=placed]').first.inner_text()
    check('N3 a placed crawler with no name lists as "Crawler"', 'Crawler' in t and 'null' not in t, t)
    ctx.close()


# ------------------------------------------------------------------ U8: a DM's own character in a game they run
GM_CHAR_ME = {'email': 'gm@example.test', 'gm': True, 'parties': [
    {'id': ID1, 'name': 'Thursday Crawl', 'role': 'gm', 'updated': '2031-01-01 12:00:00'},
    {'id': ID2, 'name': 'Second Floor Gang', 'role': 'gm', 'updated': '2031-01-02 12:00:00'},
    {'id': ID3, 'name': 'Open Floor', 'role': 'player', 'updated': '2031-01-03 12:00:00'},
]}
GM_CHARS = {
    'unplaced': [{'id': U1, 'name': 'Rook Test', 'updated': '2031-01-01 12:00:00'}],
    'placed': [{'partyId': ID1, 'party': 'Thursday Crawl', 'crawlerId': 'g1', 'name': 'Dee Em', 'level': 4, 'unspent': 0,
                'role': 'gm'}],
    'open': [{'partyId': ID2, 'party': 'Second Floor Gang', 'role': 'gm'},
             {'partyId': ID3, 'party': 'Open Floor', 'role': 'player'}],
}


def t_u8_placed_and_choice(browser, base):
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = chars_open(browser, base, tag='u8-gm', chars=GM_CHARS, me=GM_CHAR_ME)
    placed = p.locator(f'{CHAR_ROW}[data-kind=placed]')
    check('U8-AC6 a DM\'s own character is one placed char-row', placed.count() == 1, placed.count())
    t = placed.first.inner_text() if placed.count() else ''
    check('U8-AC6 the GM placed row shows the name, "Level 4" and the game it runs', 'Dee Em' in t and 'Thursday Crawl' in t
          and re.search(r'Level\s*4', t) is not None, t)
    play = placed.first.locator('a[data-testid=char-play]')
    edit = placed.first.locator('a[data-testid=char-edit], a[data-testid=char-sheet]')  # ZA2-AC6 names the placed row's link char-sheet
    check('U8-AC6 the GM placed row has char-play to /p/<partyId>?crawler=mine',
          play.count() == 1 and play.get_attribute('href') == f'/p/{ID1}?crawler=mine', play.count())
    check('U8-AC6 the GM placed row has char-edit to /p/<partyId>?crawler=mine&tab=sheet',
          edit.count() == 1 and edit.get_attribute('href') == f'/p/{ID1}?crawler=mine&tab=sheet', edit.count())
    form, code, party, go, msg = use_form(p)
    texts = party.first.inner_text() if party.count() else ''
    check('U8-AC6 char-use-party lists a game the caller runs that holds no crawler of theirs', 'Second Floor Gang' in texts, texts)
    check('U8-AC6 char-use-party still lists games the caller plays in', 'Open Floor' in texts, texts)
    check('U8-AC6 char-use-party does not list the game where the DM already has a character', 'Thursday Crawl' not in texts, texts)
    errs = errs_of(n0)
    check('U8-AC6 no page error', not errs, errs)
    ctx.close()


def t_u8_place_gm_game(browser, base):
    n0 = len(ERRORS)
    dest = f'/p/{ID2}?crawler=mine&character={U1}'
    ctx, p, resp, outside, api = chars_open(browser, base, tag='u8-go', chars=GM_CHARS, me=GM_CHAR_ME,
                                            answers={f'POST /api/characters/{U1}/placing': (200, '{}')})
    form, code, party, go, msg = use_form(p)
    if party.count() and party.first.evaluate('e => e.tagName.toLowerCase()') == 'select':
        party.first.select_option(value=ID2)
    elif party.count():
        party.first.get_by_text('Second Floor Gang').first.click()
    go.click()
    try:
        p.wait_for_url(base + dest, timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    keys = [r['key'] for r in REQS if r['key'].startswith('POST ')]
    check('U8-AC6 placing in a game the DM runs: no join, one placing, then /p/<partyId>?crawler=mine&character=<id>',
          keys == [f'POST /api/characters/{U1}/placing'] and p.url == base + dest, [keys, p.url])
    ctx.close()
    ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]


REFUSALS = (
    ('has_crawler', (409, '{"error":"has_crawler"}'), 'You already have a character in that game.'),
    ('placing', (409, '{"error":"placing"}'), 'This character is already joining another game. Cancel that first.'),
    ('404', (404, '{"error":"not_found"}'), "That game wasn't found, or you're not in it."),
    ('409 gm', (409, '{"error":"gm"}'), "The character couldn't be placed. Try again."),
    ('409 other', (409, '{"error":"limit"}'), "The character couldn't be placed. Try again."),
    ('403', (403, '{"error":"forbidden"}'), "The character couldn't be placed. Try again."),
    ('500', (500, '{"error":"server"}'), "The character couldn't be placed. Try again."),
)


def t_u8_refusals(browser, base):
    for label, answer, words in REFUSALS:
        n0 = len(ERRORS)
        ctx, p, resp, outside, api = chars_open(browser, base, tag=f'u8-ref-{label}', chars=GM_CHARS, me=GM_CHAR_ME,
                                                answers={f'POST /api/characters/{U1}/placing': answer})
        form, code, party, go, msg = use_form(p)
        if party.count() and party.first.evaluate('e => e.tagName.toLowerCase()') == 'select':
            party.first.select_option(value=ID2)
        go.click()
        try:
            p.get_by_text(words, exact=False).first.wait_for(timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        t = msg.first.inner_text() if msg.count() else ''
        check(f'U8-AC6 refusal {label}: char-use-msg reads exactly "{words}"', t.strip() == words, t)
        check(f'U8-AC6 refusal {label}: the page stays on /play/', '/p/' not in p.url and '/play/' in p.url, p.url)
        ctx.close()
        ERRORS[n0:] = [e for e in ERRORS[n0:] if str(answer[0]) not in e and '404' not in e]


def main():
    print(f'# test_table_home.py site {SITE}', flush=True)
    v8cov.reset()
    pages = {'': 'table/index.html', 'run': 'table/run/index.html', 'play': 'table/play/index.html'}
    for rel in pages.values():  # every page is checked; the browser checks run either way (they fail on a missing page)
        check(f'U2-AC3 {rel} is in {os.path.relpath(SITE, ROOT)}', os.path.isfile(os.path.join(SITE, rel)), rel)
    if True:
        srv, base = serve.start(SITE, 0)
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                for vp in VIEWPORTS:
                    for scheme in ('light', 'dark'):
                        section(f'U2 gm@{vp[0]}-{scheme}', t_front, browser, base, vp, scheme, GM_ME, 'gm')
                        section(f'U2 axe@{vp[0]}-{scheme}', t_front_axe, browser, base, vp, scheme, GM_ME, 'gm')
                        section(f'U2 player axe@{vp[0]}-{scheme}', t_front_axe, browser, base, vp, scheme, PLAYER_ME, 'player')
                        section(f'U3 gm@{vp[0]}-{scheme}', t_run, browser, base, vp, scheme, GM_ME, 'gm')
                        section(f'U3 gm-empty@{vp[0]}-{scheme}', t_run, browser, base, vp, scheme, GM_EMPTY_ME, 'gm-empty')
                        section(f'U3 axe@{vp[0]}-{scheme}', t_run_axe, browser, base, vp, scheme)
                        section(f'U9 axe@{vp[0]}-{scheme}', t_u9_name_axe_shots, browser, base, vp, scheme)
                        section(f'S1 play gm@{vp[0]}-{scheme}', t_play_games, browser, base, vp, scheme, GM_ME, 'gm')
                        section(f'S1 play empty@{vp[0]}-{scheme}', t_play_games, browser, base, vp, scheme, EMPTY_ME, 'empty')
                        section(f'U5 chars@{vp[0]}-{scheme}', t_chars, browser, base, vp, scheme)
                        section(f'U5 axe@{vp[0]}-{scheme}', t_chars_axe, browser, base, vp, scheme)
                    section(f'U2 player@{vp[0]}', t_front, browser, base, vp, 'light', PLAYER_ME, 'player')
                    section(f'U2 runner@{vp[0]}', t_front, browser, base, vp, 'light', RUNNER_ME, 'runner')
                    section(f'U3 runner@{vp[0]}', t_run, browser, base, vp, 'light', RUNNER_ME, 'runner')
                    section(f'U3 player@{vp[0]}', t_run, browser, base, vp, 'light', PLAYER_ME, 'player')
                    section(f'U3 empty@{vp[0]}', t_run, browser, base, vp, 'light', EMPTY_ME, 'empty')
                    section(f'S1 play player@{vp[0]}', t_play_games, browser, base, vp, 'light', PLAYER_ME, 'player')
                    section(f'S1 play runner@{vp[0]}', t_play_games, browser, base, vp, 'light', RUNNER_ME, 'runner')
                section('U2 states', t_front_states, browser, base)
                section('U5 empty', t_chars_empty, browser, base)
                section('U5 hostile', t_chars_hostile, browser, base)
                section('U5 delete', t_char_delete, browser, base)
                section('U5 use', t_char_use, browser, base)
                section('S1 cancel', t_char_placing, browser, base)
                section('S1 has_crawler', t_char_has_crawler, browser, base)
                section('S5 N3 listing', t_char_listing, browser, base)
                section('U8 placed row and game choice', t_u8_placed_and_choice, browser, base)
                section('U8 placing in a game the DM runs', t_u8_place_gm_game, browser, base)
                section('U8 each refusal line', t_u8_refusals, browser, base)
                section('T1 play empty and join form', t_play_empty_join, browser, base)
                section('T1 play click', t_play_click, browser, base)
                section('T1 play join', t_play_join, browser, base)
                section('T1 run click', t_run_gm_click, browser, base)
                section('H1-AC6 run load error', t_run_load_error, browser, base)
                section('H1-AC6 new party', t_new_party, browser, base)
                section('U9 name input', t_u9_name_input, browser, base)
                section('H1-AC6 hostile run', t_hostile_run, browser, base)
                section('H1-AC6 hostile play', t_hostile_play, browser, base)
                section('S1 loading', t_play_loading, browser, base)
                section('S1 load error', t_play_load_error, browser, base)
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
