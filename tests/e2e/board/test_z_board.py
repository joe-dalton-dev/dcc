#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZA on the DM board /b/<id> (demo app): the header (ZA2-AC5), the board as the
GM's home (ZA4-AC1 level panel, ZA4-AC2 the recorded path and the library's Start fight, ZA4-AC3 the pending encounter,
ZA4-AC4 End combat asks first), against `wrangler dev` with the demo config (tests/support/vcommon.py starts it).
The table half (the same board on the table app) is in tests/e2e/table/test_z_table.py. Written from docs/SPEC.md
"Workstream ZA" and the board as it was before it (commit 0317882); nothing here reads the Z build.

Usage: node build.mjs && python3 tests/e2e/board/test_z_board.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_z_board.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh runs the board suites by name: it needs a line for this file in its "DM board" step.

Readings (where the spec leaves a detail open):
ZB1 ZA2-AC5 the header is #hdr (or the page's header). "<h1> is the game's name": the one h1 in it reads the party's
    name as the party page's header shows it (party-name on /p/<id>), and is or holds data-testid party-name. "A small
    label reads DM board": an element in the header, not the h1, whose text is "DM board".
ZB2 ZA4-AC1 the panel is section[data-testid=board-panel][data-panel=level] with heading "Level up"; it comes after the
    kit panel in DOM order. lvlb-pick (many) are checkboxes, one per crawler, each with the crawler's name in its label
    (or data-name / data-id matching the crawler). lvlb-reason has the party page's reasons and labels (DCCKit
    LEVEL_REASONS with the party page's texts, below). lvlb-n is an input for quest and other, a select of 1-6 for boss;
    lvlb-adjust shows for kill; lvlb-d2 for grind. lvlb-go reads "Level up N crawlers" (N = ticked; "1 crawler" for
    one is also taken). The op sent is read from the page's WebSocket frames.
ZB3 ZA4-AC1 "a refusal shows the server's reason": the suite answers the levelUp op itself with a `rejected` frame
    (code not_found) through Playwright's WebSocket routing, so no real refusal is needed; lvlb-msg then shows a
    message that is not the success list. The other frames pass through unchanged.
ZB4 ZA4-AC2 the library's Start fight is pressed on /library/ (this device's store on the demo) for a saved encounter
    made through DCCBoard.library() on the board; it lands on the path recorded, or /tracker/ when none is recorded
    or the recorded value is not /tracker/, /p/<64 hex> or /b/<64 hex>.
ZB5 ZA4-AC3 a fresh entry (under 10 minutes) selects that encounter in combat-encounter, starts nothing (no
    combat-round) and is removed; an 11-minute-old entry selects nothing. combat-encounter's default is "" (none).
ZB6 ZA4-AC4 the End button is `fight-end` (the spec's name) or `combat-end` (today's testid). The first press sends
    no fightEnd, raises no browser dialog, hides it and shows fight-end-confirm "End the fight" and fight-end-cancel
    "Keep fighting"; cancel brings the End button back with the fight still on; confirm sends fightEnd.
"""
import sys, os, re, json, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_z_board')
check, section, T, S = R.check, R.section, V.T, R.S
REASONS = ['hours', 'quest', 'boss', 'kill', 'grind', 'other']
REASON_TEXT = ['Two hours of play (+1)', 'Quest (+N)', 'Boss (+tier)', 'Kill (1d6 + adjustment)', 'Grind (+1)', 'Other (+N)']
MON = {'v': 1, 'name': 'Brass Drone', 'where': 'Test Hall', 'kind': 'mob', 'size': 3, 'type': 'Construct',
       'level': 2, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
       'evade': {'n': 9, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
       'stats': {'STR': 2, 'INT': 1, 'CON': 2, 'DEX': 3, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
       'attacks': [{'name': 'Zap', 'hit': {'n': 4, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Shock',
                    'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
       'special': [], 'loot': 'Brass bits'}
HEX64 = 'ab12' * 16


def enc(name, mid):
    return {'v': 1, 'name': name, 'floor': 1, 'threat': 'weak', 'status': 'ready', 'entries': [{'monsterId': mid, 'count': 1}], 'notes': ''}


def watch(p, reject=None):
    """Frames of the page's WebSocket: p.frames_out (client), p.frames_in (server). reject: an op type the suite answers
    itself with a rejected frame (ZB3); everything else passes through."""
    p.frames_in, p.frames_out = [], []

    def parse(x):
        try:
            return json.loads(x)
        except Exception:  # noqa: BLE001
            return None
    if reject:
        def handler(ws):
            server = ws.connect_to_server()

            def from_page(m):
                f = parse(m)
                p.frames_out.append(f)
                if isinstance(f, dict) and f.get('type') == 'op' and (f.get('op') or {}).get('type') == reject:
                    ws.send(json.dumps({'type': 'rejected', 'opId': f['op'].get('opId'), 'code': 'not_found'}))
                    return
                server.send(m)

            def from_server(m):
                p.frames_in.append(parse(m))
                ws.send(m)
            ws.on_message(from_page)
            server.on_message(from_server)
        p.route_web_socket(re.compile(r'.*/api/parties/.*/ws$'), handler)
    else:
        def on_ws(ws):
            ws.on('framereceived', lambda m: p.frames_in.append(parse(m)))
            ws.on('framesent', lambda m: p.frames_out.append(parse(m)))
        p.on('websocket', on_ws)
    return p


def ops(p, n=0, typ=None):
    out = [f['op'] for f in p.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op' and isinstance(f.get('op'), dict)]
    return [o for o in out if typ is None or o.get('type') == typ]


def box(p, pid):
    return p.locator(f'[data-testid="board-panel"][data-panel="{pid}"]')


def open_board(ctx, pid, reject=None, ready=True):
    p = ctx.new_page()
    watch(p, reject)
    p.goto(f'{S["base"]}/b/{pid}')
    if ready:
        T(p, 'board').first.wait_for(timeout=15000)
        V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
        p.wait_for_timeout(300)
    return p


def levels(p):
    """name -> level from the board's server frames (snapshot and events carry crawler records)."""
    out = {}

    def walk(x):
        if isinstance(x, dict):
            idt, st = x.get('identity'), x.get('state')
            if isinstance(idt, dict) and isinstance(st, dict) and 'level' in st and idt.get('name'):
                out[idt['name']] = st['level']
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    for f in p.frames_in:
        walk(f)
    return out


# ------------------------------------------------------------------ setup
def t_setup(b):
    base = S['base']
    G = V.new_ctx(R, b, base, 'gm')
    S['G'] = G
    g = G.new_page()
    g.goto(base + '/tracker/')
    T(g, 'party-start').first.wait_for(timeout=15000)
    T(g, 'party-start').first.click()
    g.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    T(g, 'party-links').first.wait_for(timeout=15000)
    inv = V.wait_for(lambda: V.link_in(g, 'link-invite'), 10, page=g)
    if not check('Z setup: a demo party with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['inv'] = inv['id'], inv
    S['name'] = V.wait_for(lambda: V.txt(T(g, 'party-name')), 10, page=g)
    g.close()
    P = V.new_ctx(R, b, base, 'player', vp=(390, 800))
    S['P'] = P
    q = P.new_page()
    q.goto(inv['url'])
    V.wait_for(lambda: q.locator('[data-testid="join-claim"], [data-testid="claim"], [data-testid="party-row"]').count() > 0, 15, page=q)
    q.close()


# ------------------------------------------------------------------ ZA2-AC5 the header, ZA4-AC2 the recorded path
HEAD = """() => { const h = document.getElementById('hdr') || document.querySelector('header'); if (!h) return null;
  const h1 = [...h.querySelectorAll('h1')];
  const vis = (e) => e.getClientRects().length > 0;
  const lbl = [...h.querySelectorAll('*')].filter((e) => e.tagName !== 'H1' && !e.closest('h1') && vis(e) && e.textContent.trim() === 'DM board');
  const bt = document.querySelector('[data-testid="board-tracker"]');
  return { h1: h1.map((e) => e.textContent.trim()), h1tid: h1.length === 1 && (h1[0].getAttribute('data-testid') === 'party-name'
             || !!h1[0].querySelector('[data-testid="party-name"]')), label: lbl.length,
           bt: bt ? { text: bt.textContent.trim(), href: bt.getAttribute('href') } : null }; }"""


def t_header(b):
    pid, G = S['pid'], S['G']
    p = open_board(G, pid)
    S['b'] = p
    st = p.evaluate(HEAD)
    check('ZA2-AC5 ZB1 the board\'s <h1> is the game\'s name (party-name)', st and st['h1'] == [S['name']] and st['h1tid'], (st, S['name']))
    check('ZA2-AC5 ZB1 a small label reads "DM board" (not the h1)', st and st['label'] >= 1, st)
    check('ZA2-AC5 board-tracker reads "Character sheets" and links to /p/<id>',
          st and st['bt'] == {'text': 'Character sheets', 'href': f'/p/{pid}'}, st and st['bt'])
    key = p.evaluate("() => localStorage.getItem('dcc.combat.tracker')")
    check('ZA4-AC2 the board records its own path /b/<id> under dcc.combat.tracker on load', key == f'/b/{pid}', key)
    q = open_board(S['P'], pid, ready=False)
    V.wait_for(lambda: V.shown(T(q, 'board-gm-only')), 15, page=q)
    lk = T(q, 'board-player-link')
    check('ZA2-AC5 the player notice\'s board-player-link reads "Open your crawler" (ZF AC-S3) (to /p/<id>)',
          V.shown(lk) and V.txt(lk) == 'Open your crawler' and (lk.first.get_attribute('href') or '').endswith(f'/p/{pid}'),
          V.txt(lk))
    q.close()


# ------------------------------------------------------------------ ZA4-AC1 the level panel
def go_text(p):
    return V.txt(T(p, 'lvlb-go'))


def level_send(p):
    """ZB4-AC4: lvlb-go swaps for an inline confirm; only lvlb-confirm sends levelUp."""
    if T(p, 'lvlb-go').count():
        T(p, 'lvlb-go').first.click()
    V.wait_for(lambda: V.shown(T(p, 'lvlb-confirm')), 5, page=p)
    if T(p, 'lvlb-confirm').count():
        T(p, 'lvlb-confirm').first.click()


def t_level(b):
    pid, G = S['pid'], S['G']
    p = S['b']
    lv = box(p, 'level')
    if not check('ZA4-AC1 ZB2 the GM board has the level panel (data-panel=level)', lv.count() == 1, lv.count()):
        return
    head = lv.first.locator('h2, h3, h4, [role=heading]').first.inner_text().strip() if lv.first.locator('h2, h3, h4, [role=heading]').count() else ''
    check('ZA4-AC1 ZB2 its heading reads "Level up"', 'Level up' in head, head)
    order = p.evaluate("() => [...document.querySelectorAll('[data-testid=board-panel]')].map((e) => e.getAttribute('data-panel'))")
    check('ZA4-AC1 ZB2 the level panel comes after kit', 'kit' in order and 'level' in order and order.index('level') > order.index('kit'), order)
    picks = lv.locator('[data-testid="lvlb-pick"]')
    names = ['Dana', 'Marcus', 'Sam']
    info = picks.evaluate_all("""(els) => els.map((e) => ({ checked: e.checked, type: e.type,
        label: ((e.labels && e.labels[0]) ? e.labels[0].textContent : '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.dataset.name || '') }))""")
    # ZB4-AC3: Dana, Marcus and Sam are the sample crawlers, so the panel leaves them unticked; tick them for the checks below
    check('ZA4-AC1 ZB2 ZB4-AC3 one lvlb-pick checkbox per crawler, samples unticked', len(info) == 3 and all(i['type'] == 'checkbox' and not i['checked'] for i in info), info)
    for i in range(picks.count()):
        picks.nth(i).check()
    p.wait_for_timeout(150)
    check('ZA4-AC1 ZB2 each pick names its crawler', all(any(n in i['label'] for i in info) for n in names), info)
    sel = lv.locator('[data-testid="lvlb-reason"]')
    opts = sel.first.evaluate("(s) => [...s.options].map((o) => [o.value, o.textContent.trim()])") if sel.count() else []
    check('ZA4-AC1 lvlb-reason has the party page\'s reasons and labels', opts == [list(x) for x in zip(REASONS, REASON_TEXT)], opts)
    check('ZA4-AC1 lvlb-go reads "Level up 3 crawlers"', go_text(p) == 'Level up 3 crawlers', go_text(p))
    if sel.count():
        for r, want in (('quest', 'input'), ('other', 'input'), ('boss', 'select')):
            sel.first.select_option(r)
            p.wait_for_timeout(150)
            n = lv.locator('[data-testid="lvlb-n"]')
            tag = n.first.evaluate('(e) => e.tagName.toLowerCase()') if n.count() else None
            check(f'ZA4-AC1 ZB2 reason {r}: the count field lvlb-n is shown ({want})', V.shown(n) and tag == want, tag)
            if r == 'boss' and n.count():
                vals = n.first.evaluate("(s) => [...s.options].map((o) => o.value)")
                check('ZA4-AC1 ZB2 boss: lvlb-n offers tiers 1 to 6', vals == [str(i) for i in range(1, 7)], vals)
            if r == 'quest' and n.count():
                n.first.fill('16')
                n.first.evaluate('(e) => e.blur()')
        sel.first.select_option('kill')
        p.wait_for_timeout(150)
        check('ZA4-AC1 reason kill: lvlb-adjust is shown', V.shown(lv.locator('[data-testid="lvlb-adjust"]')))
        sel.first.select_option('grind')
        p.wait_for_timeout(150)
        check('ZA4-AC1 reason grind: the 1d2 box lvlb-d2 is shown', V.shown(lv.locator('[data-testid="lvlb-d2"]')))
        sel.first.select_option('hours')
        p.wait_for_timeout(150)
        check('ZA4-AC1 reason hours: no count, adjustment or 1d2 field', not any(V.shown(lv.locator(f'[data-testid="{t}"]'))
              for t in ('lvlb-n', 'lvlb-adjust', 'lvlb-d2')))
    # untick Sam, then all
    if picks.count() == 3:
        picks.nth(2).uncheck()
        p.wait_for_timeout(150)
        check('ZA4-AC1 lvlb-go follows the ticks: "Level up 2 crawlers"', go_text(p) == 'Level up 2 crawlers', go_text(p))
        picks.nth(0).uncheck()
        picks.nth(1).uncheck()
        p.wait_for_timeout(150)
        check('ZA4-AC1 no crawler ticked: lvlb-go is disabled', T(p, 'lvlb-go').count() and T(p, 'lvlb-go').first.is_disabled())
        picks.nth(0).check()
        picks.nth(1).check()
        p.wait_for_timeout(150)
    before = levels(p)
    ids = p.evaluate("() => [...document.querySelectorAll('[data-testid=lvlb-pick]')].map((e) => e.checked)")
    n0 = len(p.frames_out)
    level_send(p)  # ZB4-AC4
    ok = V.wait_for(lambda: V.txt(T(p, 'lvlb-msg')), 10, page=p)
    sent = ops(p, n0, 'levelUp')
    check('ZA4-AC1 lvlb-go sends one levelUp op with the ticked crawlers (2) and the reason', len(sent) == 1
          and len(sent[0].get('cids') or []) == 2 and sent[0].get('reason') == 'hours', (sent, ids))
    msg = V.txt(T(p, 'lvlb-msg'))
    picked = [n for n, on in zip(names, ids) if on]
    want = [f'{n} Level {before[n] + 1}' for n in picked if isinstance(before.get(n), int)]
    check('ZA4-AC1 lvlb-msg lists "Name Level N" per crawler leveled', ok and all(re.search(rf'\b{n}\b.*?Level \d+', msg) for n in picked)
          and all(w in msg for w in want), (msg, want))
    # ZB3: a refusal
    q = open_board(G, pid, reject='levelUp')
    lv2 = box(q, 'level')
    if lv2.count() and T(q, 'lvlb-go').count():
        qp = lv2.locator('[data-testid="lvlb-pick"]')
        for i in range(qp.count()):
            qp.nth(i).check()  # ZB4-AC3: samples start unticked
        level_send(q)  # ZB4-AC4
        got = V.wait_for(lambda: V.txt(T(q, 'lvlb-msg')), 10, page=q)
        check('ZA4-AC1 ZB3 a refusal shows the server\'s reason in lvlb-msg (not the success list)', got and not re.search(r'Level \d+', got), got)
    else:
        check('ZA4-AC1 ZB3 the level panel is there to refuse', False, lv2.count())
    q.close()


# ------------------------------------------------------------------ library records, ZA4-AC3, ZA4-AC2 library half
def t_records(b):
    p = S['b']
    made = p.evaluate("""async ([mon, e1, e2]) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); if (!a.ok) return { err: a };
        e1.entries[0].monsterId = a.value.id; e2.entries[0].monsterId = a.value.id;
        const x = await L.encounters.create(e1); const y = await L.encounters.create(e2);
        return { mon: a.value.id, first: x.ok && x.value.id, second: y.ok && y.value.id }; }""", [MON, enc('Z First', ''), enc('Z Second', '')])
    if not check('ZA4-AC3 setup: a monster and two encounters saved in the board\'s library', made and made.get('second'), made):
        raise RuntimeError('no records')
    S['enc'] = made


def combat_box(p):
    return box(p, 'combat')


def pending_left(p):
    return p.evaluate("() => localStorage.getItem('dcc.combat.pending')")


def t_pending(b):
    e = S['enc']
    p = S['b']
    p.evaluate("(id) => localStorage.setItem('dcc.combat.pending', JSON.stringify({ encounterId: id, at: Date.now() }))", e['second'])
    p.reload()
    T(p, 'board').first.wait_for(timeout=15000)
    sel = combat_box(p).locator('[data-testid="combat-encounter"]')
    ok = V.wait_for(lambda: sel.count() and sel.first.input_value() == e['second'], 10, page=p)
    check('ZA4-AC3 ZB5 a fresh pending entry preselects that encounter in the board\'s Combat panel', ok,
          sel.first.input_value() if sel.count() else None)
    p.wait_for_timeout(300)
    check('ZA4-AC3 ZB5 ... nothing starts by itself', not V.shown(T(p, 'combat-round')) and not ops(p, 0, 'fightStart'))
    check('ZA4-AC3 ZB5 ... and the entry is removed', pending_left(p) is None, pending_left(p))
    p.evaluate("(id) => localStorage.setItem('dcc.combat.pending', JSON.stringify({ encounterId: id, at: Date.now() - 11 * 60 * 1000 }))", e['second'])
    p.reload()
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: sel.count() > 0, 10, page=p)
    p.wait_for_timeout(400)
    check('ZA4-AC3 ZB5 an entry over 10 minutes old selects nothing', sel.count() and sel.first.input_value() != e['second'],
          sel.first.input_value() if sel.count() else None)
    p.evaluate("() => localStorage.removeItem('dcc.combat.pending')")


def t_library(b):
    pid, G, e = S['pid'], S['G'], S['enc']
    lib = G.new_page()

    def start(tracker):
        lib.goto(S['base'] + '/library/')
        T(lib, 'tab-encounters').first.wait_for(timeout=15000)
        lib.evaluate("""(t) => { localStorage.removeItem('dcc.combat.pending');
            if (t === null) localStorage.removeItem('dcc.combat.tracker'); else localStorage.setItem('dcc.combat.tracker', t); }""", tracker)
        T(lib, 'tab-encounters').first.click()
        row = lib.locator('[data-testid="enc-row"]').filter(has_text='Z Second')
        row.first.wait_for(timeout=10000)
        row.first.click()
        V.wait_for(lambda: T(lib, 'enc-start').count() and T(lib, 'enc-start').first.is_enabled(), 5, page=lib)
        with lib.expect_navigation(timeout=10000):
            T(lib, 'enc-start').first.click()
        return re.sub(r'^https?://[^/]+', '', lib.url).split('?')[0]

    path = start(f'/b/{pid}')
    check('ZA4-AC2 ZB4 the library\'s Start fight accepts a recorded /b/<64 hex> and goes there', path == f'/b/{pid}', path)
    if path == f'/b/{pid}':
        T(lib, 'board').first.wait_for(timeout=15000)
        sel = combat_box(lib).locator('[data-testid="combat-encounter"]')
        check('ZA4-AC3 end to end: the board opened by Start fight has the encounter preselected',
              V.wait_for(lambda: sel.count() and sel.first.input_value() == e['second'], 10, page=lib),
              sel.first.input_value() if sel.count() else None)
    for bad in ('/b/xyz', '/b/' + HEX64.upper(), '/b/' + HEX64 + '/x', '//evil.example/b/' + HEX64):
        path = start(bad)
        check(f'ZA4-AC2 ZB4 a recorded {bad!r} is refused: Start fight goes to /tracker/ on the demo', path == '/tracker/', path)
    path = start(None)
    check('ZA4-AC2 ZB4 with nothing recorded, Start fight goes to /tracker/ on the demo', path == '/tracker/', path)
    path = start('/p/' + pid)
    check('ZA4-AC2 a recorded /p/<64 hex> still works', path == '/p/' + pid, path)
    lib.close()


# ------------------------------------------------------------------ ZA4-AC4 End combat asks first
def end_btn(p):
    loc = combat_box(p).locator('[data-testid="fight-end"], [data-testid="combat-end"]')
    return loc


def t_end(b):
    pid, G, e = S['pid'], S['G'], S['enc']
    p = open_board(G, pid)
    dialogs = []
    p.on('dialog', lambda d: dialogs.append(d.type))
    cb = combat_box(p)
    sel = cb.locator('[data-testid="combat-encounter"]')
    V.wait_for(lambda: sel.count() > 0, 10, page=p)
    sel.first.select_option(e['second'])
    p.wait_for_timeout(200)
    T(p, 'combat-start-btn').first.click()
    if not check('ZA4-AC4 setup: a fight runs on the board', V.wait_for(lambda: V.shown(T(p, 'combat-round')), 10, page=p)):
        return
    n0 = len(p.frames_out)
    end_btn(p).first.click()
    p.wait_for_timeout(500)
    conf, canc = T(p, 'fight-end-confirm'), T(p, 'fight-end-cancel')
    check('ZA4-AC4 ZB6 the first press of End sends no fightEnd', not ops(p, n0, 'fightEnd'), ops(p, n0))
    check('ZA4-AC4 ZB6 ... and raises no browser dialog', not dialogs, dialogs)
    check('ZA4-AC4 ZB6 ... the fight is still on', V.shown(T(p, 'combat-round')))
    check('ZA4-AC4 ZB6 ... End is swapped for fight-end-confirm "End the fight" and fight-end-cancel "Keep fighting"',
          V.shown(conf) and V.txt(conf) == 'End the fight' and V.shown(canc) and V.txt(canc) == 'Keep fighting' and not V.shown(end_btn(p)),
          (V.txt(conf), V.txt(canc), V.shown(end_btn(p))))
    if V.shown(canc):
        canc.first.click()
        p.wait_for_timeout(300)
        check('ZA4-AC4 Keep fighting brings End back, sends nothing, the fight goes on',
              V.shown(end_btn(p)) and not V.shown(T(p, 'fight-end-confirm')) and not ops(p, n0, 'fightEnd') and V.shown(T(p, 'combat-round')))
        end_btn(p).first.click()
        p.wait_for_timeout(300)
    if V.shown(T(p, 'fight-end-confirm')):
        T(p, 'fight-end-confirm').first.click()
        check('ZA4-AC4 only the confirm sends fightEnd, and the fight ends',
              V.wait_for(lambda: ops(p, n0, 'fightEnd') and not V.shown(T(p, 'combat-round')), 10, page=p), ops(p, n0))
    else:
        check('ZA4-AC4 fight-end-confirm is there to press', False)
    check('ZA4-AC4 no browser dialog at any point', not dialogs, dialogs)
    p.close()


def main():
    print('# test_z_board.py (SPEC Workstream ZA, DM board) against wrangler dev, demo config', flush=True)
    v8cov.reset()
    if not check('Z dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('demo', tag='z-board')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('Z wrangler dev starts (demo config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'] = srv.base
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('Z setup', t_setup, b)
            if 'pid' in S:
                section('ZA2-AC5 ZA4-AC2 header', t_header, b)
                if 'b' in S:
                    section('ZA4-AC1 level panel', t_level, b)
                    section('ZA4-AC3 records', t_records, b)
                    if 'enc' in S:
                        section('ZA4-AC3 pending', t_pending, b)
                        section('ZA4-AC2 library', t_library, b)
                        section('ZA4-AC4 end', t_end, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('Z board')
    R.finish()


if __name__ == '__main__':
    main()
