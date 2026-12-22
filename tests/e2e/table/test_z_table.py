#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZA on the live table app (wrangler dev, board-table test config with Access tokens)
and the demo half of the same rules: the way home (ZA1-AC1 to AC4), the game code words on the DM board and the party
page (ZA2-AC4), the board header and GM tabs on the table (ZA2-AC5, ZA2-AC6), the table join screen (ZA2-AC7),
dccParty.last and the front page's Continue (ZA3-AC3), the table tracker notice (ZA3-AC6), the level panel and the
library's Start fight on the table (ZA4-AC1, ZA4-AC2). Static fixtures for the front pages are in test_z_front.py.
Written from docs/SPEC.md "Workstream ZA" and the code as it was before it (commit 0317882); nothing here reads the
Z build.

Usage: node build.mjs && python3 tests/e2e/table/test_z_table.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_z_table.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh globs tests/e2e/table/test_*.py with a dist/<page>.html argument; this suite ignores it (it starts
its own servers).

Readings (where the spec leaves a detail open):
ZT1 ZA1-AC1 home-link: one <a data-testid="home-link" href="/"> reading "Home", in the page's header, before the
    logout link with the same parent, at least 44 px tall. "Calling place twice": the suite calls
    DCCLogout.place(<the header holding logout>) once more and still counts one of each.
ZT2 ZA1-AC3 the notices are made by asking for a party this device is not in (signed-out on the table) and by
    answering GET /api/parties/<id>/me through page.route: 404 on the demo (party-missing; a demo device with no
    seat gets 401, signed-out), 503 (party-busy), 500 (party-error). party-home is an <a> reading "Back to the front
    page" with href "/".
ZT3 ZA1-AC4 "No page on the table says free demo or No sign-in": the visible text (body innerText) of every table
    page the suite opens, any case. The busy notices read "has used up today's share" and "after midnight UTC".
ZT4 ZA2-AC4 as changed by ZE (the strip is gone, ZE3-AC3): the header's game code button (board-party-code-copy)
    reads "Game code <code> Copy" and "Copied" after a tap (ZE2-AC2; a working copy no longer needs a
    board-party-code-msg line, which is for failures). The Members and links panel holds the label "Game code" and the
    line "Players type it on Play a character or at <host>/join/." (ZE4-AC4; host = the server's host:port); after
    New code (in the panel) and its confirm, board-party-code-msg-panel reads "New game code made. The old code no
    longer works." (ZA2-AC4's words, kept). The party page header (header-code) reads "Game code <code> Copy" (ZE2-AC2,
    was "Copy game code"); its label "Game code" is in the header.
ZT5 ZA2-AC7 the join screen's heading is its h2; the line "To bring a character you made, use Play a character." is
    in the join screen; join-play-link's href is /play/. "This is me" picks stay: join-claim buttons are there.
ZT6 ZA3-AC3 dccParty.last is read with localStorage.getItem and parsed as JSON; {id, as} must match exactly.
    The Continue card (front-continue) is the first card of the page's main content; its link is the <a> inside.
ZT7 ZA4-AC2 table: with dcc.combat.tracker removed, the library's Start fight (enc-start on a saved encounter) goes
    to /run/; with /b/<id> recorded it goes there. ZB4-AC7 (13 Dec): the GM here runs one game, so with nothing
    recorded it goes straight to /b/<id>.
"""
import sys, os, re, json, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
from zf_phone import open_menu  # noqa: E402  (SPEC ZF)
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_z_table')
check, section, T, S = R.check, R.section, V.T, R.S
GM = 'gm@example.test'
ANN = 'ann@example.test'
OUT = 'out@example.test'   # signed in to the table, in no game
EMAILS = [GM, ANN, OUT]
LOGOUT = '/cdn-cgi/access/logout'
OTHER = 'cd34' * 16        # a party id nobody is in
DEMO_WORDS = re.compile(r'free demo|no sign-in', re.I)
SHARE = "has used up today's share"
MIDNIGHT = 'after midnight UTC'
JOIN_LINE = 'To bring a character you made, use Play a character.'
MON = {'v': 1, 'name': 'Brass Drone', 'where': 'Test Hall', 'kind': 'mob', 'size': 3, 'type': 'Construct',
       'level': 2, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
       'evade': {'n': 9, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
       'stats': {'STR': 2, 'INT': 1, 'CON': 2, 'DEX': 3, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
       'attacks': [{'name': 'Zap', 'hit': {'n': 4, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Shock',
                    'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
       'special': [], 'loot': 'Brass bits'}
ENC = {'v': 1, 'name': 'ZT Fight', 'floor': 1, 'threat': 'weak', 'status': 'ready', 'entries': [{'monsterId': '', 'count': 1}], 'notes': ''}

HOME = """() => { const shown = (e) => !!e && e.getClientRects().length > 0;
    const h = [...document.querySelectorAll('[data-testid="home-link"]')], l = [...document.querySelectorAll('[data-testid="logout"]')];
    const a = h[0], b = l[0];
    return { home: h.length, logout: l.length, shown: shown(a), header: !!a && !!a.closest('header'), tag: a ? a.tagName : null,
             href: a ? a.getAttribute('href') : null, text: a ? a.textContent.trim() : null,
             same: !!a && !!b && a.parentElement === b.parentElement,
             before: !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
             hh: a ? a.getBoundingClientRect().height : 0 }; }"""
PLACE_AGAIN = """() => { const l = document.querySelector('[data-testid="logout"]');
    const host = (l && l.closest('header')) || document.getElementById('hdr') || document.querySelector('header.top') || document.querySelector('header');
    if (window.DCCLogout && host) DCCLogout.place(host); }"""


def urlpath(u):
    return re.sub(r'^https?://[^/]+', '', u).split('#')[0]


def api(p, method, path, body=None):
    """A same-origin fetch from the page (it carries the context's Access header)."""
    return p.evaluate("""async ([m, path, body]) => { const init = { method: m, headers: {} };
        if (m !== 'GET') { init.headers['Content-Type'] = 'application/json'; if (body !== null) init.body = body; }
        const r = await fetch(path, init); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; }""",
                      [method, path, body])


def last_of(p):
    raw = p.evaluate("() => localStorage.getItem('dccParty.last')")
    try:
        return json.loads(raw) if raw else None
    except Exception:  # noqa: BLE001
        return raw


def settle(p, url, ms=600):
    p.goto(url)
    p.wait_for_load_state('load')
    try:
        p.wait_for_load_state('networkidle', timeout=8000)
    except Exception:  # noqa: BLE001
        pass
    p.wait_for_timeout(ms)


def ctx_for(b, email, tag, vp=(1200, 900)):
    return V.new_ctx(R, b, S['tbase'], tag, vp=vp, token=S['tokens'][email])


def board_ready(p):
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)


# ------------------------------------------------------------------ table setup
def t_setup(b):
    base = S['tbase']
    G = ctx_for(b, GM, 'gm')
    S['G'] = G
    h = G.new_page()
    h.goto(base + '/run/')
    btn = T(h, 'table-new-party')
    btn.first.wait_for(timeout=15000)
    with h.expect_navigation(timeout=15000):
        btn.first.click()
    m = re.search(r'/b/(' + V.ID_RE + r')$', h.url)
    if not check('Z setup: the GM starts a game on /run/ and lands on /b/<id>', m, h.url):
        raise RuntimeError('no party')
    pid = S['pid'] = m.group(1)
    me = api(h, 'GET', '/api/me')
    S['name'] = next((x.get('name') for x in (me[1] or {}).get('parties', []) if x.get('id') == pid), None)
    check('Z setup: /api/me lists the game with its name', bool(S['name']), me)
    r = api(h, 'POST', f'/api/parties/{pid}/members', json.dumps({'email': ANN}))
    check('Z setup: the GM adds Ann by email', r[0] in (200, 201), r)
    h.close()


# ------------------------------------------------------------------ ZA1-AC1 / AC2 home-link
def t_home(b):
    base, pid = S['tbase'], S['pid']
    pages = [('/run/', '/run/'), ('/play/', '/play/'), ('/join/', '/join/'), ('/library/', '/library/'),
             ('/p/<id>', f'/p/{pid}'), ('/b/<id>', f'/b/{pid}'), ('/tracker/', '/tracker/'), ('/builder/', '/builder/')]
    for vp in ((1200, 900), (390, 800)):
        G = ctx_for(b, GM, f'home {vp[0]}', vp=vp)
        for name, path in pages:
            p = G.new_page()
            settle(p, base + path)
            V.wait_for(lambda: V.shown(T(p, 'logout')) or V.shown(T(p, 'header-menu')), 8, page=p)
            open_menu(p)  # AC-S2, ZF3-AC1, ZF4: under 600 px Home and Log out are behind header-menu
            h = p.evaluate(HOME)
            ac = 'ZA1-AC2' if path == '/builder/' else 'ZA1-AC1'
            tag = f'{name} {vp[0]}px'
            check(f'{ac} ZT1 {tag}: one home-link in the header, <a href="/">Home</a>',
                  h['home'] == 1 and h['shown'] and h['header'] and h['tag'] == 'A' and h['href'] == '/' and h['text'] == 'Home', h)
            check(f'{ac} ZT1 {tag}: home-link is before logout in the same row, 44 px tall',
                  h['logout'] == 1 and h['same'] and h['before'] and h['hh'] >= 43.5, h)
            if vp[0] == 1200:
                p.evaluate(PLACE_AGAIN)
                h2 = p.evaluate(HOME)
                check(f'{ac} ZT1 {tag}: calling DCCLogout.place again still leaves one home-link and one logout',
                      h2['home'] == 1 and h2['logout'] == 1, h2)
            p.close()
        p = G.new_page()
        settle(p, base + '/')
        V.wait_for(lambda: V.shown(T(p, 'logout')), 8, page=p)
        h = p.evaluate(HOME)
        check(f'ZA1-AC1 the front page / has no home-link ({vp[0]}px; logout stays)', h['home'] == 0 and h['logout'] == 1, h)
        p.close()
        G.close()


# ------------------------------------------------------------------ ZA1-AC3 / AC4 notices and words
def notice_checks(p, tid, label, busy=False):
    ok = V.wait_for(lambda: V.shown(T(p, tid)), 15, page=p)
    check(f'ZA1-AC3 {label}: the {tid} notice shows (testid kept)', ok, T(p, tid).count())
    home = p.locator(f'[data-testid="{tid}"] [data-testid="party-home"]')
    if home.count() == 0:
        home = T(p, 'party-home')
    st = home.first.evaluate("(e) => ({ tag: e.tagName, text: e.textContent.trim(), href: e.getAttribute('href') })") if home.count() else None
    check(f'ZA1-AC3 ZT2 {label}: party-home reads "Back to the front page" and links to /',
          st and st['tag'] == 'A' and st['text'] == 'Back to the front page' and st['href'] == '/', st)
    if busy:
        t = V.txt(T(p, tid))
        check(f'ZA1-AC4 ZT3 {label}: the busy notice says the site "{SHARE}" and to come back {MIDNIGHT}',
              SHARE in t and MIDNIGHT in t, t)
        check(f'ZA1-AC4 ZT3 {label}: the busy notice does not say "free demo"', not re.search('free demo', t, re.I), t)


def answer_me(p, status):
    p.route(re.compile(r'.*/api/parties/[0-9a-f]{64}/me$'),
            lambda r: r.fulfill(status=status, content_type='application/json', body=json.dumps({'error': 'x'})))


def t_notices(b):
    base, pid = S['tbase'], S['pid']
    O = ctx_for(b, OUT, 'outsider')
    for path, label in ((f'/p/{OTHER}', 'table party page'), (f'/b/{OTHER}', 'table DM board'),
                        (f'/p/{pid}', 'table party page, not a member'), (f'/b/{pid}', 'table DM board, not a member')):
        p = O.new_page()
        settle(p, base + path)
        notice_checks(p, 'signed-out', label)
        p.close()
    O.close()
    G = S['G']
    for status, tid in ((503, 'party-busy'), (500, 'party-error')):
        for path, label in ((f'/p/{pid}', 'table party page'), (f'/b/{pid}', 'table DM board')):
            p = G.new_page()
            answer_me(p, status)
            settle(p, base + path)
            notice_checks(p, tid, f'{label} ({status})', busy=status == 503)
            p.close()


def t_words(b):
    base, pid, G = S['tbase'], S['pid'], S['G']
    for path in ('/', '/run/', '/play/', '/join/', '/library/', f'/p/{pid}', f'/b/{pid}', '/tracker/', '/builder/', '/tour/'):
        p = G.new_page()
        settle(p, base + path)
        body = p.inner_text('body')
        name = path.replace(pid, '<id>')
        check(f'ZA1-AC4 ZT3 table {name}: no "free demo" and no "No sign-in" on the page', not DEMO_WORDS.search(body),
              (DEMO_WORDS.search(body).group(0) if DEMO_WORDS.search(body) else None))
        p.close()


# ------------------------------------------------------------------ ZA2-AC4 board strip and party header
def board_strip(p, host, label):
    """ZT4 on one DM board, already open as the GM (ZE: header button, Game code block in the members panel)."""
    V.wait_for(lambda: re.search(r'[A-Z0-9]{4}-[A-Z0-9]{4}', V.txt(T(p, 'board-party-code'))), 15, page=p)
    code = (re.search(r'[A-Z0-9]{4}-[A-Z0-9]{4}', V.txt(T(p, 'board-party-code'))) or [None])[0]
    check(f'ZE3-AC3 ZT4 {label}: the gold invite strip (board-invite) is gone', T(p, 'board-invite').count() == 0, T(p, 'board-invite').count())
    bt = ' '.join(V.txt(T(p, 'board-party-code-copy')).split())
    check(f'ZE2-AC2 ZA2-AC4 ZT4 {label}: the header button reads "Game code <code> Copy" (not "Party code")',
          code and re.fullmatch(r'Game code\s*' + re.escape(code) + r'\s*Copy', bt) is not None, bt)
    m = p.locator('[data-testid="board-panel"][data-panel="members"]')
    t = ' '.join(m.first.inner_text().split()) if m.count() else ''
    check(f'ZE4-AC4 ZA2-AC4 ZT4 {label}: the members panel\'s block is labelled "Game code" (not "Party code")',
          'Game code' in t and 'Party code' not in t, t[:300])
    line = f'Players type it on Play a character or at {host}/join/.'
    check(f'ZE4-AC4 ZT4 {label}: the members panel says "{line}"', line in t, t[:300])
    if V.shown(T(p, 'board-party-code-copy')):
        T(p, 'board-party-code-copy').first.click()
        ok = V.wait_for(lambda: 'Copied' in V.txt(T(p, 'board-party-code-copy')), 3, page=p)
        check(f'ZE2-AC2 ZT4 {label}: after a tap the button reads "Copied"', ok, V.txt(T(p, 'board-party-code-copy')))
    else:
        check(f'ZE2-AC2 ZT4 {label}: board-party-code-copy is there to press', False, None)
    rs = m.locator('[data-testid="board-party-code-reset"]')
    if V.shown(rs):
        rs.first.click()
        cf = T(p, 'board-party-code-reset-confirm')
        if V.wait_for(lambda: V.shown(cf), 3, page=p):
            cf.first.click()
        want = 'New game code made. The old code no longer works.'
        mp = T(p, 'board-party-code-msg-panel')
        msg = V.wait_for(lambda: (lambda x: x if x and 'made' in x.lower() or 'couldn' in (x or '').lower() else None)(V.txt(mp)), 10, page=p) or ''
        check(f'ZE4-AC4 ZA2-AC4 ZT4 {label}: after a new code the panel\'s message (board-party-code-msg-panel) reads "{want}"', msg == want, msg)
    else:
        check(f'ZE4-AC4 ZT4 {label}: board-party-code-reset is there to press in the members panel', False, None)


def party_header(p, label):
    V.wait_for(lambda: V.shown(T(p, 'header-code')) and re.search(r'[A-Z0-9]{4}-[A-Z0-9]{4}', V.txt(T(p, 'header-code-value'))), 15, page=p)
    hc = ' '.join(T(p, 'header-code').first.text_content().split()) if T(p, 'header-code').count() else ''
    code = (re.search(r'[A-Z0-9]{4}-[A-Z0-9]{4}', V.txt(T(p, 'header-code-value'))) or [None])[0]
    check(f'ZE2-AC2 ZA2-AC4 ZT4 {label}: the header code button reads "Game code <code> Copy" (was "Copy game code")',
          code and re.fullmatch(r'Game code\s*' + re.escape(code) + r'\s*Copy', hc) is not None, hc)
    hdr = p.evaluate("() => { const h = document.getElementById('hdr') || document.querySelector('header'); return h ? h.innerText : ''; }")
    check(f'ZA2-AC4 ZT4 {label}: the header\'s code label reads "Game code" (no "Party code")',
          re.search(r'game code', hdr, re.I) is not None and re.search(r'party code', hdr, re.I) is None, hdr[:300])
    if V.shown(T(p, 'header-code')):
        T(p, 'header-code').first.click()
        check(f'ZA2-AC4 {label}: the tap shows "Game code copied."', V.wait_for(lambda: 'Game code copied.' in p.inner_text('body'), 4, page=p), None)


def t_codes(b):
    base, pid, G = S['tbase'], S['pid'], S['G']
    host = re.sub(r'^https?://', '', base)
    p = G.new_page()
    p.goto(f'{base}/b/{pid}')
    board_ready(p)
    board_strip(p, host, 'table board')
    p.close()
    p = G.new_page()
    settle(p, f'{base}/p/{pid}')
    party_header(p, 'table party page (GM)')
    p.close()


# ------------------------------------------------------------------ ZA2-AC5 / AC6 board header and GM tabs, ZA4 on the table
def t_board(b):
    base, pid, G = S['tbase'], S['pid'], S['G']
    p = G.new_page()
    p.goto(f'{base}/b/{pid}')
    board_ready(p)
    st = p.evaluate("""() => { const h = document.getElementById('hdr') || document.querySelector('header'); if (!h) return null;
        const h1 = [...h.querySelectorAll('h1')]; const vis = (e) => e.getClientRects().length > 0;
        const bt = document.querySelector('[data-testid="board-tracker"]');
        return { h1: h1.map((e) => e.textContent.trim()), label: [...h.querySelectorAll('*')].filter((e) => !e.closest('h1') && vis(e)
                 && e.textContent.trim() === 'DM board').length, bt: bt ? { text: bt.textContent.trim(), href: bt.getAttribute('href') } : null }; }""")
    check('ZA2-AC5 table board: the <h1> is the game\'s name', st and st['h1'] == [S['name']], (st, S['name']))
    check('ZA2-AC5 table board: a small label reads "DM board"', st and st['label'] >= 1, st)
    check('ZA2-AC5 table board: board-tracker reads "Character sheets" to /p/<id>',
          st and st['bt'] == {'text': 'Character sheets', 'href': f'/p/{pid}'}, st and st['bt'])
    check('ZA4-AC1 table board: the GM board has the level panel (both apps)',
          p.locator('[data-testid="board-panel"][data-panel="level"]').count() == 1, None)
    key = p.evaluate("() => localStorage.getItem('dcc.combat.tracker')")
    check('ZA4-AC2 table board: the board records /b/<id> under dcc.combat.tracker', key == f'/b/{pid}', key)
    check('ZA3-AC3 ZT6 table board: loading the board as the GM writes dccParty.last {id, as:"gm"}',
          last_of(p) == {'id': pid, 'as': 'gm'}, last_of(p))
    made = p.evaluate("""async ([mon, e]) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); if (!a.ok) return { err: a }; e.entries[0].monsterId = a.value.id;
        const x = await L.encounters.create(e); return { mon: a.value.id, enc: x.ok && x.value.id }; }""", [MON, ENC])
    S['enc'] = made and made.get('enc')
    check('ZA4-AC2 setup: an encounter saved in the GM\'s table library', S['enc'], made)
    p.close()
    p = G.new_page()
    p.evaluate("() => 0")
    settle(p, f'{base}/p/{pid}')
    V.wait_for(lambda: p.locator('[data-testid^="tab-"]').count() >= 6, 15, page=p)
    labels = p.evaluate("""() => [...document.querySelectorAll('#tabs [data-testid^="tab-"], nav [data-testid^="tab-"]')]
        .filter((e) => e.getClientRects().length > 0).map((e) => [e.getAttribute('data-testid').slice(4), e.textContent.trim()])""")
    seen = {}
    for k, v in labels:
        seen.setdefault(k, re.sub(r'^[^A-Za-z]+', '', v))  # the tab's icon glyph is not part of its label
    check('ZA2-AC6 table party page: the GM\'s tabs read Party, Status, Roll, Gear, Log, Sheet',
          [seen.get(k) for k in ('party', 'status', 'roll', 'kit', 'log', 'edit')] == ['Party', 'Status', 'Roll', 'Gear', 'Log', 'Sheet'], seen)
    check('ZA3-AC3 ZT6 table party page: loading it as the GM writes dccParty.last {id, as:"gm"}',
          last_of(p) == {'id': pid, 'as': 'gm'}, last_of(p))
    p.close()


def t_library(b):
    base, pid, G = S['tbase'], S['pid'], S['G']
    lib = G.new_page()

    def start(tracker):
        settle(lib, base + '/library/', 300)
        lib.evaluate("""(t) => { localStorage.removeItem('dcc.combat.pending');
            if (t === null) localStorage.removeItem('dcc.combat.tracker'); else localStorage.setItem('dcc.combat.tracker', t); }""", tracker)
        T(lib, 'tab-encounters').first.click()
        row = lib.locator('[data-testid="enc-row"]').filter(has_text='ZT Fight')
        row.first.wait_for(timeout=10000)
        row.first.click()
        V.wait_for(lambda: T(lib, 'enc-start').count() and T(lib, 'enc-start').first.is_enabled(), 5, page=lib)
        with lib.expect_navigation(timeout=10000):
            T(lib, 'enc-start').first.click()
        return urlpath(lib.url).split('?')[0]

    path = start(None)
    # ZB4-AC7: the GM here runs one game, so with nothing recorded Start fight goes straight to that game's board
    check('ZA4-AC2 ZT7 ZB4-AC7 table library: with nothing recorded and one game run, Start fight goes to /b/<id>', path == f'/b/{pid}', path)
    path = start(f'/b/{pid}')
    check('ZA4-AC2 ZT7 table library: a recorded /b/<id> is where Start fight goes', path == f'/b/{pid}', path)
    if path == f'/b/{pid}':
        board_ready(lib)
        sel = lib.locator('[data-testid="board-panel"][data-panel="combat"] [data-testid="combat-encounter"]')
        check('ZA4-AC3 table: the board opened by Start fight has the encounter preselected',
              V.wait_for(lambda: sel.count() and sel.first.input_value() == S['enc'], 10, page=lib),
              sel.first.input_value() if sel.count() else None)
    lib.close()


# ------------------------------------------------------------------ ZA2-AC7 the table join screen, ZA3-AC3 as a player
def t_join(b):
    base, pid = S['tbase'], S['pid']
    A = ctx_for(b, ANN, 'ann', vp=(390, 800))
    S['A'] = A
    p = A.new_page()
    settle(p, f'{base}/p/{pid}')
    js = T(p, 'join-screen')
    if not check('ZA2-AC7 setup: Ann (added by email, no crawler) sees the join screen', V.wait_for(lambda: V.shown(js), 15, page=p)):
        p.close()
        return
    h2 = js.first.locator('h2')
    check('ZA2-AC7 ZT5 the table join screen\'s heading reads "Join this game"', V.txt(h2) == 'Join this game', V.txt(h2))
    check('ZA2-AC7 the table join screen has no paste box (join-import) and no join-import-go',
          js.first.locator('[data-testid="join-import"], [data-testid="join-import-go"]').count() == 0)
    t = re.sub(r'\s+', ' ', V.txt(js))
    check(f'ZA2-AC7 ZT5 the join screen says "{JOIN_LINE}"', JOIN_LINE in t, t[:400])
    jl = js.first.locator('[data-testid="join-play-link"]')
    check('ZA2-AC7 ZT5 join-play-link is there and goes to /play/', jl.count() == 1 and jl.first.is_visible()
          and urlpath(jl.first.get_attribute('href') or '') in ('/play/', base + '/play/'), jl.count())
    claims = js.first.locator('[data-testid="join-claim"]')
    check('ZA2-AC7 "This is me" picks stay (join-claim)', claims.count() >= 1, claims.count())
    if claims.count():
        claims.first.click()
        V.wait_for(lambda: not V.shown(T(p, 'join-screen')), 10, page=p)
        p.wait_for_timeout(500)
        settle(p, f'{base}/p/{pid}')
        check('ZA3-AC3 ZT6 loading the party page as a player writes dccParty.last {id, as:"play"}',
              V.wait_for(lambda: last_of(p) == {'id': pid, 'as': 'play'}, 8, page=p), last_of(p))
        S['ann_claimed'] = True
    p.close()


def front_continue(p):
    # ZF8-AC1: up to two cards; `links` lists them all, with the text of the card each is in
    return p.evaluate("""() => { const c = document.querySelector('[data-testid="front-continue"]');
        if (!c || c.getClientRects().length === 0) return null;
        const links = [...c.querySelectorAll('a[href]')].map((a) => { const card = a.closest('[data-testid^="front-resume-"]') || c;
          return { href: a.getAttribute('href'), name: a.textContent.trim(), card: card.innerText.trim() }; });
        const main = document.querySelector('main') || document.body;
        const first = [...main.querySelectorAll('section, .card, [data-testid]')].find((e) => e.getClientRects().length > 0 && !e.closest('header'));
        return { text: c.innerText.trim(), links,
                 top: !!first && (first === c || c.contains(first) || first.contains(c)) }; }""")


def t_continue(b):
    base, pid, G = S['tbase'], S['pid'], S['G']
    p = G.new_page()
    p.goto(f'{base}/b/{pid}')
    board_ready(p)
    settle(p, base + '/')
    c = V.wait_for(lambda: front_continue(p), 8, page=p)
    # ZF8-AC1: "Continue" is now "Pick up where you left off"; the game is named on the card, the link reads "Open the DM board"
    check('ZA3-AC3 ZF8-AC1 end to end: after the board, the GM\'s front page shows "Pick up where you left off" at the top',
          c and 'pick up where you left off' in c['text'].lower() and c['top'], c)
    hit = [x for x in (c or {}).get('links', []) if urlpath(x['href'] or '') == f'/b/{pid}']
    check('ZA3-AC3 ZF8-AC1 ... a card named after the game links to /b/<id>', hit and S['name'] and S['name'] in hit[0]['card']
          and hit[0]['name'] == 'Open the DM board', c)
    p.close()
    if S.get('ann_claimed'):
        q = S['A'].new_page()
        settle(q, base + '/')
        c = V.wait_for(lambda: front_continue(q), 8, page=q)
        hit = [x for x in (c or {}).get('links', []) if (x['href'] or '').endswith(f'/p/{pid}?crawler=mine')]
        check('ZA3-AC3 ZF8-AC1 end to end: Ann\'s front page shows her crawler\'s card, naming the game, to /p/<id>?crawler=mine',
              hit and S['name'] in hit[0]['card'] and hit[0]['name'].startswith('Play '), c)
        q.close()
    # Log out clears it (it starts dccParty.)
    p = G.new_page()
    p.route('**' + LOGOUT + '*', lambda r: r.fulfill(status=200, content_type='text/html', body='<!doctype html><title>out</title><p>out</p>'))
    settle(p, base + '/run/')
    p.evaluate("(id) => localStorage.setItem('dccParty.last', JSON.stringify({ id, as: 'gm' }))", pid)
    if V.wait_for(lambda: V.shown(T(p, 'logout')), 8, page=p):
        with p.expect_navigation(timeout=10000):
            T(p, 'logout').first.click()
        check('ZA3-AC3 log out clears dccParty.last', p.evaluate("() => localStorage.getItem('dccParty.last')") is None,
              p.evaluate("() => localStorage.getItem('dccParty.last')"))
    else:
        check('ZA3-AC3 logout is there to click on /run/', False, None)
    p.close()


# ------------------------------------------------------------------ ZA3-AC6 the table tracker
def t_tracker(b):
    base, G = S['tbase'], S['G']
    p = G.new_page()
    settle(p, base + '/tracker/')
    n = T(p, 'tracker-old')
    check('ZA3-AC6 table /tracker/: the tracker-old notice is shown', V.wait_for(lambda: V.shown(n), 8, page=p))
    t = re.sub(r'\s+', ' ', V.txt(n))
    check('ZA3-AC6 ... it reads "This is the old device tracker. Your games and characters are on the front page."',
          'This is the old device tracker. Your games and characters are on the front page.' in t, t)
    check('ZA3-AC6 ... with a link to /', n.count() and n.first.locator('a[href="/"]').count() >= 1, None)
    check('ZA3-AC6 table /tracker/: no "Start a live party" card (party-start)', not V.shown(T(p, 'party-start')), T(p, 'party-start').count())
    p.close()


# ------------------------------------------------------------------ the demo half
def t_demo(b):
    base = S['dbase']
    host = re.sub(r'^https?://', '', base)
    G = V.new_ctx(R, b, base, 'demo-gm')
    g = G.new_page()
    g.goto(base + '/tracker/')
    T(g, 'party-start').first.wait_for(timeout=15000)
    T(g, 'party-start').first.click()
    g.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    T(g, 'party-links').first.wait_for(timeout=15000)
    inv = V.wait_for(lambda: V.link_in(g, 'link-invite'), 10, page=g)
    if not check('Z demo setup: a demo party with an invite link', inv, inv):
        return
    pid = inv['id']
    check('ZA3-AC3 ZT6 demo party page: the GM\'s load writes dccParty.last {id, as:"gm"}',
          V.wait_for(lambda: last_of(g) == {'id': pid, 'as': 'gm'}, 5, page=g), last_of(g))
    party_header(g, 'demo party page (GM)')
    g.close()
    p = G.new_page()
    p.goto(f'{base}/b/{pid}')
    board_ready(p)
    board_strip(p, host, 'demo board')
    p.close()
    for path, label in ((f'/p/{OTHER}', 'demo party page'), (f'/b/{OTHER}', 'demo DM board')):
        p = G.new_page()
        answer_me(p, 404)  # ZT2: a demo device with no seat is answered 401 (signed-out); 404 is the missing party
        settle(p, base + path)
        notice_checks(p, 'party-missing', label)
        p.close()
    for path, label in ((f'/p/{pid}', 'demo party page'), (f'/b/{pid}', 'demo DM board')):
        p = G.new_page()
        answer_me(p, 503)
        settle(p, base + path)
        notice_checks(p, 'party-busy', f'{label} (503)', busy=True)
        p.close()
    P = V.new_ctx(R, b, base, 'demo-player', vp=(390, 800))
    q = P.new_page()
    q.goto(inv['url'])
    js = T(q, 'join-screen')
    if check('ZA2-AC7 demo setup: a new player by the invite link sees the join screen', V.wait_for(lambda: V.shown(js), 15, page=q)):
        check('ZA2-AC7 the demo keeps the paste box (join-import and join-import-go)',
              js.first.locator('[data-testid="join-import"]').count() == 1 and js.first.locator('[data-testid="join-import-go"]').count() == 1)
    q.close()
    P.close()
    G.close()


def run_table(pw):
    srv = V.Server('table', emails=EMAILS, gm=GM, tag='z-table')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('Z wrangler dev starts (table config)', False, e)
        srv.cleanup()
        return
    S['tbase'], S['tokens'] = srv.base, srv.tokens
    b = pw.chromium.launch()
    try:
        section('Z table setup', t_setup, b)
        if 'pid' in S:
            section('ZA1-AC1 ZA1-AC2 home-link', t_home, b)
            section('ZA1-AC3 ZA1-AC4 notices', t_notices, b)
            section('ZA1-AC4 words', t_words, b)
            section('ZA2-AC4 game code words', t_codes, b)
            section('ZA2-AC5 ZA2-AC6 ZA4 board and tabs', t_board, b)
            if S.get('enc'):
                section('ZA4-AC2 table library', t_library, b)
            section('ZA2-AC7 ZA3-AC3 join screen', t_join, b)
            section('ZA3-AC3 continue', t_continue, b)
            section('ZA3-AC6 table tracker', t_tracker, b)
    finally:
        b.close()
        srv.cleanup()


def run_demo(pw):
    srv = V.Server('demo', tag='z-table-demo')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('Z wrangler dev starts (demo config)', False, e)
        srv.cleanup()
        return
    S['dbase'] = srv.base
    b = pw.chromium.launch()
    try:
        section('Z demo half', t_demo, b)
    finally:
        b.close()
        srv.cleanup()


def main():
    print('# test_z_table.py (SPEC Workstream ZA, table app) against wrangler dev', flush=True)
    v8cov.reset()
    if not check('Z dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    with sync_playwright() as pw:
        run_table(pw)
        run_demo(pw)
    R.final_checks('Z table')
    R.finish()


if __name__ == '__main__':
    main()
