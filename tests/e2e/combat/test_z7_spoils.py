#!/usr/bin/env python3
"""Browser tests for SPEC ZA7-AC1 (spoils after a fight): when the GM's End combat confirm succeeds, the Combat panel
(party page /p/<id> and DM board /b/<id>) shows a card `fight-spoils` ("Spoils") listing each defeated mob from the
`fightEnd` result (`spoil-row`, "A Cog Hound"), with its loot text when it has any, else "No loot". A row with loot has
`spoil-who` (the game's crawlers, first one chosen) and `spoil-give` ("Give"); Give sends `itemAdd` with
{ cid, item: { name: <loot text, trimmed, at most the item name limit> } } and the row then reads "Given to <name>" with
no button. A refusal shows its reason in `spoil-msg`. `spoils-done` ("Done") closes the card. GM-only, kept only in the
page (a reload drops it), and a new fight replaces it.

Runs against `wrangler dev` with the demo config (tests/support/vcommon.py starts it), like tests/e2e/board/test_z_board.py.
The library is seeded into this device's store (localStorage `dcc.lib.*`), as tests/e2e/combat/test_combat.py does.
Invented monsters only (content rule): "Cog Hound", "Brass Drone", "Tin Beetle", "Test Mob".

Usage: node build.mjs && python3 tests/e2e/combat/test_z7_spoils.py
Writes reports/test_z7_spoils.json. Every check id starts with the AC id. Exit 1 on any failure.
scripts/test.sh and .github/workflows/ci.yml need a line for this file next to test_z_board.py (both use wrangler dev).

Readings (where the spec leaves a detail open):
S1  A mob is defeated through its hit panel (hit-source '' = no crawler, amount 99, mode normal), as test_combat.py does.
S2  The End button is `combat-end`, then `fight-end-confirm` (ZA4-AC4). The ops sent are read from the page's
    WebSocket frames; a refusal is made by answering the page's itemAdd op with a `rejected` frame (code not_found)
    through Playwright's WebSocket routing, as test_z_board.py does for levelUp (ZB3). spoil-msg then has text.
S3  A row's text holds the mob's letter and name ("A Cog Hound", whitespace collapsed) and its loot text or "No loot".
S4  spoil-who's option values are crawler ids, in the game's crawler order; its text names the crawler. "Given to
    <name>" is checked with the crawler's name as the tracker shows it (a sample's " (sample)" suffix may follow).
S5  The item's name: the loot text trimmed and cut to the item name limit (60, DCCLibrary LIMITS.name). The check takes
    any name that is a prefix of the trimmed loot, at most 60 long and at least 55 long (a cut may drop a trailing space).
S6  "A new fight replaces it": when the next fight ends, the card lists only that fight's defeated mobs. Whether the old
    card stays up while the next fight runs is not pinned.
"""
import sys, os, re, json, atexit, subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_z7_spoils')
check, section, T, S = R.check, R.section, V.T, R.S
B32 = 'abcdefghijklmnopqrstuvwxyz234567'
NAME_MAX = 60
TIMEOUT = 10000


def rid(prefix, n):
    return prefix + ''.join(B32[(n * 7 + i * 3) % 32] for i in range(20))


def monster(name, loot, level=1):
    return {'v': 1, 'name': name, 'where': 'Test Hall', 'kind': 'mob', 'size': 2, 'type': 'Construct', 'level': level,
            'hb': {'slots': 1, 'each': 1}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 0, 'f': False},
            'evade': {'n': 8, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
            'stats': {'STR': 1, 'INT': 1, 'CON': 1, 'DEX': 1, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
            'attacks': [{'name': 'Nip', 'hit': {'n': 3, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Piercing',
                         'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
            'special': [], 'loot': loot}


LONG_LOOT = 'A tin beetle shell with ' + 'many small brass gears, ' * 5 + 'and a key'
HOUND = monster('Cog Hound', '  A brass collar  ')
DRONE = monster('Brass Drone', '')
BEETLE = monster('Tin Beetle', LONG_LOOT)
MOB = monster('Test Mob', 'Brass bits')
ID = {'hound': rid('m_', 11), 'drone': rid('m_', 12), 'beetle': rid('m_', 13), 'mob': rid('m_', 14), 'enc': rid('e_', 15)}
ENC = {'v': 1, 'name': 'Spoils Test', 'floor': 1, 'threat': 'weak', 'status': 'ready', 'notes': '',
       'entries': [{'monsterId': ID[k], 'count': 1} for k in ('hound', 'drone', 'beetle', 'mob')]}


def validated(kind, value):
    fn = {'monsters': 'validateMonster', 'encounters': 'validateEncounter'}[kind]
    js = ("const L=require(process.argv[1]);const v=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          f"const r=L.{fn}(v);if(!r.ok){{console.error(JSON.stringify(r.errors));process.exit(1)}}"
          "process.stdout.write(JSON.stringify(r.value));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/library/library.js'], input=json.dumps(value),
                         capture_output=True, text=True)
    if out.returncode:
        raise RuntimeError(f'test record {value.get("name")!r} does not validate: {out.stderr[:300]}')
    return json.loads(out.stdout)


def rows_of(pairs, n0=0):
    return [{'id': i, 'version': 1, 'value': v, 'updated': f'2026-12-13 10:00:{n0 + k:02d}.000'} for k, (i, v) in enumerate(pairs)]


def seed():
    mons = [(ID[k], validated('monsters', m)) for k, m in (('hound', HOUND), ('drone', DRONE), ('beetle', BEETLE), ('mob', MOB))]
    encs = [(ID['enc'], validated('encounters', ENC))]
    return {'dcc.lib.monsters': json.dumps(rows_of(mons)), 'dcc.lib.encounters': json.dumps(rows_of(encs, 10))}


def norm(s):
    return re.sub(r'\s+', ' ', (s or '').replace(' ', ' ')).strip()


def ntxt(loc):
    return norm(V.txt(loc))


# ------------------------------------------------------------------ frames (S2)
def watch(p):
    """p.frames_out (client ops), p.frames_in; p.reject = an op type answered with a rejected frame while set."""
    p.frames_in, p.frames_out, p.reject = [], [], None

    def parse(x):
        try:
            return json.loads(x)
        except Exception:  # noqa: BLE001
            return None

    def handler(ws):
        server = ws.connect_to_server()

        def from_page(m):
            f = parse(m)
            p.frames_out.append(f)
            if p.reject and isinstance(f, dict) and f.get('type') == 'op' and (f.get('op') or {}).get('type') == p.reject:
                ws.send(json.dumps({'type': 'rejected', 'opId': f['op'].get('opId'), 'code': 'not_found'}))
                return
            server.send(m)

        def from_server(m):
            p.frames_in.append(parse(m))
            ws.send(m)
        ws.on_message(from_page)
        server.on_message(from_server)
    p.route_web_socket(re.compile(r'.*/api/parties/.*/ws$'), handler)
    return p


def ops(p, n=0, typ=None):
    out = [f['op'] for f in p.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op' and isinstance(f.get('op'), dict)]
    return [o for o in out if typ is None or o.get('type') == typ]


# ------------------------------------------------------------------ the combat panel
def recs(p):
    return p.evaluate('() => window.__dccTracker ? window.__dccTracker.records() : null') or []


def crawler_ids(p):
    """Crawler ids and names in the game's order, from the page's own state (party page) or its frames (board)."""
    rs = recs(p)
    if rs:
        return [(r['id'], r['identity']['name']) for r in rs]
    for f in reversed(p.frames_in):
        if isinstance(f, dict) and f.get('type') == 'snapshot' and isinstance(f.get('crawlers'), list):
            return [(c['rec']['id'], c['rec']['identity']['name']) for c in f['crawlers']]
    return []


def kit_names(p, cid):
    """Item names in a crawler's kit: the page's own record (party page), else the latest record the server sent."""
    latest = next((r for r in recs(p) if r.get('id') == cid), None)
    if latest is None:
        for f in p.frames_in:
            crawlers = f.get('crawlers') if isinstance(f, dict) else None
            for c in crawlers if isinstance(crawlers, list) else []:
                if isinstance(c, dict) and isinstance(c.get('rec'), dict) and c['rec'].get('id') == cid:
                    latest = c['rec']
    items = ((latest or {}).get('kit') or {}).get('items') or []
    return [((e or {}).get('item') or {}).get('name') for e in items]


def mob_row(p, letter):
    return p.locator(f'[data-testid="mob-row"][data-letter="{letter}"]')


def open_combat(p):
    if T(p, 'combat-open').count() and V.shown(T(p, 'combat-open')) and not V.shown(T(p, 'combat-board')):
        T(p, 'combat-open').first.click()
    T(p, 'combat-start-btn').first.wait_for(state='visible', timeout=TIMEOUT)


def start_fight(p):
    open_combat(p)
    sel = T(p, 'combat-encounter')
    V.wait_for(lambda: sel.count() and ID['enc'] in sel.first.evaluate('(s) => [...s.options].map((o) => o.value)'), 10, page=p)
    sel.first.select_option(ID['enc'])
    sel.first.evaluate('e => e.dispatchEvent(new Event("change", {bubbles: true}))')
    T(p, 'combat-start-btn').first.click()
    return V.wait_for(lambda: mob_row(p, 'D').count() == 1, 10, page=p)


def defeat(p, letter):
    """S1."""
    mob_row(p, letter).locator('[data-testid="mob-select"]').first.click()
    T(p, 'hit-amount').first.wait_for(state='visible', timeout=TIMEOUT)
    src = T(p, 'hit-source')
    if src.count():
        src.first.select_option(value='')
    T(p, 'hit-amount').first.fill('99')
    T(p, 'hit-amount').first.evaluate('e => e.blur()')
    if T(p, 'hit-mode').count():
        T(p, 'hit-mode').first.select_option(value='normal')
    before = ntxt(mob_row(p, letter).locator('[data-testid="mob-health"]'))
    T(p, 'hit-apply').first.click()
    return V.wait_for(lambda: ntxt(mob_row(p, letter).locator('[data-testid="mob-health"]')) != before, 10, page=p)


def end_fight(p):
    """S2: End, then confirm; returns the fightEnd ops sent."""
    n0 = len(p.frames_out)
    T(p, 'combat-end').first.click()
    T(p, 'fight-end-confirm').first.wait_for(state='visible', timeout=TIMEOUT)
    T(p, 'fight-end-confirm').first.click()
    V.wait_for(lambda: ops(p, n0, 'fightEnd') and mob_row(p, 'A').count() == 0, 10, page=p)
    return ops(p, n0, 'fightEnd')


def defeated_of(p, op):
    """The letters in the fightEnd ack's result.defeated (the server's answer to op)."""
    oid = (op or {}).get('opId')
    a = V.wait_for(lambda: next((f for f in p.frames_in if isinstance(f, dict) and f.get('type') == 'ack'
                                 and f.get('opId') == oid), None), 10, page=p)
    return [d.get('letter') for d in ((a or {}).get('result') or {}).get('defeated') or []]


def card(p):
    return T(p, 'fight-spoils')


def rows(p):
    return p.locator('[data-testid="fight-spoils"] [data-testid="spoil-row"]')


def row(p, letter, name):
    return rows(p).filter(has_text=re.compile(rf'\b{letter}\b\s*{re.escape(name)}'))


def check_card(p, where, fight_rows):
    """The card's heading and rows for a fight that defeated fight_rows [(letter, name, loot text or None)]."""
    ok = V.wait_for(lambda: V.shown(card(p)), 10, page=p)
    if not check(f'ZA7-AC1 {where}: after End combat is confirmed the Combat panel shows fight-spoils', ok):
        return False
    check(f'ZA7-AC1 {where}: the card reads "Spoils"', 'Spoils' in ntxt(card(p)), ntxt(card(p))[:200])
    if T(p, 'combat-board').count():
        inside = p.evaluate("() => { const c = document.querySelector('[data-testid=fight-spoils]');"
                            " const b = c && c.closest('[data-testid=combat-board], [data-panel=combat]'); return !!b; }")
        check(f'ZA7-AC1 {where}: the card is inside the Combat panel', inside)
    texts = [ntxt(rows(p).nth(i)) for i in range(rows(p).count())]
    check(f'ZA7-AC1 {where}: one spoil-row per defeated mob ({len(fight_rows)})', len(texts) == len(fight_rows), texts)
    for letter, name, loot in fight_rows:
        r = row(p, letter, name)
        t = ntxt(r)
        check(f'ZA7-AC1 {where} S3: a row reads "{letter} {name}"', r.count() == 1, texts)
        if loot is None:
            check(f'ZA7-AC1 {where}: {letter} {name} has no loot: the row reads "No loot"', 'No loot' in t, t)
            check(f'ZA7-AC1 {where}: a row without loot has no spoil-who and no spoil-give',
                  r.locator('[data-testid="spoil-who"], [data-testid="spoil-give"]').count() == 0, t)
        else:
            check(f'ZA7-AC1 {where}: {letter} {name} shows its loot text', norm(loot)[:40] in t, (t, loot))
            g = r.locator('[data-testid="spoil-give"]')
            check(f'ZA7-AC1 {where}: a row with loot has a spoil-give button reading "Give"',
                  g.count() == 1 and ntxt(g) == 'Give' and g.first.evaluate('(e) => e.tagName') == 'BUTTON', ntxt(g))
            check(f'ZA7-AC1 {where}: a row with loot has a spoil-who select', r.locator('select[data-testid="spoil-who"]').count() == 1)
    return True


def who_info(r):
    sel = r.locator('[data-testid="spoil-who"]')
    if not sel.count():
        return None
    return sel.first.evaluate('(s) => ({ value: s.value, opts: [...s.options].map((o) => [o.value, o.textContent.trim()]) })')


def give(p, r, cid=None):
    n0 = len(p.frames_out)
    if cid is not None:
        r.locator('[data-testid="spoil-who"]').first.select_option(value=cid)
    r.locator('[data-testid="spoil-give"]').first.click()
    V.wait_for(lambda: ops(p, n0, 'itemAdd'), 10, page=p)
    return ops(p, n0, 'itemAdd')


def name_ok(name, loot):
    """S5."""
    want = loot.strip()
    return isinstance(name, str) and len(name) <= NAME_MAX and want.startswith(name) and len(name) >= min(len(want), NAME_MAX - 5)


# ------------------------------------------------------------------ setup
def t_setup(b):
    base = S['base']
    G = V.new_ctx(R, b, base, 'gm')
    S['G'] = G
    g = watch(G.new_page())
    g.goto(base + '/tracker/')
    T(g, 'party-start').first.wait_for(timeout=15000)
    T(g, 'party-start').first.click()
    g.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    T(g, 'party-links').first.wait_for(timeout=15000)
    inv = V.wait_for(lambda: V.link_in(g, 'link-invite'), 10, page=g)
    if not check('ZA7-AC1 setup: a demo party with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['inv'] = inv['id'], inv
    g.evaluate("""(seed) => { for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }""", seed())
    g.reload()
    g.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    S['g'] = g
    P = V.new_ctx(R, b, base, 'player', vp=(390, 800))
    q = P.new_page()
    q.goto(inv['url'])
    V.wait_for(lambda: q.locator('[data-testid="party-row"]').count() > 0, 15, page=q)
    S['q'] = q


# ------------------------------------------------------------------ ZA7-AC1 on the party page
def t_party(b):
    g, q = S['g'], S['q']
    who = V.wait_for(lambda: crawler_ids(g), 10, page=g)
    if not check('ZA7-AC1 setup: the party has crawlers', len(who) >= 2, who):
        return
    if not check('ZA7-AC1 setup: the GM starts a fight (Cog Hound A, Brass Drone B, Tin Beetle C, Test Mob D)', start_fight(g),
                 ntxt(T(g, 'combat-error'))):
        return
    check('ZA7-AC1 no fight-spoils while the fight runs', not V.shown(card(g)))
    for letter in ('A', 'B', 'C'):
        check(f'ZA7-AC1 setup: mob {letter} is defeated', defeat(g, letter))
    sent = end_fight(g)
    check('ZA7-AC1 setup: End combat sends one fightEnd', len(sent) == 1, sent)
    got = defeated_of(g, sent[0] if sent else None)
    check('ZA7-AC1 setup: the server\'s fightEnd result lists A, B and C as defeated', got == ['A', 'B', 'C'], got)
    if not check_card(g, 'party page', [('A', 'Cog Hound', 'A brass collar'), ('B', 'Brass Drone', None),
                                        ('C', 'Tin Beetle', LONG_LOOT)]):
        return
    t = ntxt(card(g))
    check('ZA7-AC1 a mob still standing at the end (D Test Mob) is not listed', 'Test Mob' not in t and 'Brass bits' not in t, t)
    # spoil-who: the game's crawlers, the first chosen
    ra = row(g, 'A', 'Cog Hound')
    info = who_info(ra)
    check('ZA7-AC1 S4 spoil-who offers the game\'s crawlers in order', info and [v for v, _ in info['opts']] == [c for c, _ in who],
          (info, who))
    check('ZA7-AC1 S4 spoil-who names each crawler', info and all(n.split(' (')[0] in o for (_, n), (_, o) in zip(who, info['opts'])),
          info)
    check('ZA7-AC1 spoil-who has the first crawler chosen', info and info['value'] == who[0][0], (info, who[0]))
    # a refusal (S2)
    rc = row(g, 'C', 'Tin Beetle')
    g.reject = 'itemAdd'
    sent = give(g, rc)
    msg = V.wait_for(lambda: ntxt(T(g, 'spoil-msg')), 10, page=g)
    g.reject = None
    check('ZA7-AC1 a refused Give shows the reason in spoil-msg', bool(msg) and 'Given to' not in msg, msg)
    check('ZA7-AC1 after a refusal the row still has its Give button (nothing was given)',
          rc.locator('[data-testid="spoil-give"]').count() == 1 and 'Given to' not in ntxt(rc), ntxt(rc))
    # Give A to the second crawler
    second, second_name = who[1]
    sent = give(g, ra, second)
    check('ZA7-AC1 Give sends one itemAdd op', len(sent) == 1, sent)
    op = sent[0] if sent else {}
    item = op.get('item') or {}
    check('ZA7-AC1 the itemAdd names the chosen crawler (cid)', op.get('cid') == second, (op, second))
    check('ZA7-AC1 the itemAdd item is { name: <loot, trimmed> } ("A brass collar")', item.get('name') == 'A brass collar', op)
    check('ZA7-AC1 a plain gear item: no effects, no code', not item.get('effects') and 'code' not in op, op)
    short = second_name.split(' (')[0]
    ok = V.wait_for(lambda: f'Given to {short}' in ntxt(ra), 10, page=g)
    check(f'ZA7-AC1 the row then reads "Given to {short}"', ok, ntxt(ra))
    check('ZA7-AC1 ... with no button', ra.locator('[data-testid="spoil-give"]').count() == 0, ntxt(ra))
    check('ZA7-AC1 the item reaches the crawler\'s kit on the server',
          V.wait_for(lambda: 'A brass collar' in kit_names(g, second), 10, page=g), kit_names(g, second))
    # Give C (long loot) to the first crawler, the default
    sent = give(g, rc)
    op = sent[0] if sent else {}
    name = (op.get('item') or {}).get('name')
    check('ZA7-AC1 the default (first) crawler gets the item when spoil-who is left alone', op.get('cid') == who[0][0], op)
    check(f'ZA7-AC1 S5 a long loot text is cut to the item name limit ({NAME_MAX})', name_ok(name, LONG_LOOT), (name, len(name or '')))
    check('ZA7-AC1 the second Give also leaves the row reading "Given to ..."',
          V.wait_for(lambda: 'Given to' in ntxt(rc) and rc.locator('[data-testid="spoil-give"]').count() == 0, 10, page=g), ntxt(rc))
    # GM-only
    check('ZA7-AC1 the card is GM-only: the player\'s page has no fight-spoils', T(q, 'fight-spoils').count() == 0)
    # Done closes
    done = T(g, 'spoils-done')
    check('ZA7-AC1 spoils-done reads "Done"', ntxt(done) == 'Done', ntxt(done))
    if done.count():
        done.first.click()
    check('ZA7-AC1 Done closes the card', V.wait_for(lambda: not V.shown(card(g)), 5, page=g))
    # S6: a new fight replaces it
    if not check('ZA7-AC1 setup: a second fight starts', start_fight(g)):
        return
    defeat(g, 'B')
    end_fight(g)
    check_card(g, 'party page, second fight', [('B', 'Brass Drone', None)])
    if not check('ZA7-AC1 setup: a third fight starts with the second card unclosed', start_fight(g)):
        return
    defeat(g, 'A')
    end_fight(g)
    if check_card(g, 'party page, third fight (S6 replaces the card)', [('A', 'Cog Hound', 'A brass collar')]):
        check('ZA7-AC1 S6 the new card has none of the earlier fight\'s rows', row(g, 'B', 'Brass Drone').count() == 0,
              ntxt(card(g)))
    # a reload drops it
    g.reload()
    g.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    open_combat(g)
    g.wait_for_timeout(500)
    check('ZA7-AC1 the card is kept only in the page: a reload drops it', T(g, 'fight-spoils').count() == 0)
    check('ZA7-AC1 ... and the player never saw a card', T(q, 'fight-spoils').count() == 0)


# ------------------------------------------------------------------ ZA7-AC1 on the DM board
def t_board(b):
    pid, G = S['pid'], S['G']
    p = watch(G.new_page())
    p.goto(f'{S["base"]}/b/{pid}')
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 2, 15, page=p)
    p.wait_for_timeout(300)
    who = V.wait_for(lambda: crawler_ids(p), 10, page=p)
    if not check('ZA7-AC1 board setup: the GM starts a fight on the DM board', start_fight(p), ntxt(T(p, 'combat-error'))):
        return
    defeat(p, 'A')
    defeat(p, 'B')
    end_fight(p)
    if not check_card(p, 'DM board', [('A', 'Cog Hound', 'A brass collar'), ('B', 'Brass Drone', None)]):
        return
    inside = p.evaluate("() => { const c = document.querySelector('[data-testid=fight-spoils]');"
                        " return !!(c && c.closest('[data-testid=board-panel][data-panel=combat]')); }")
    check('ZA7-AC1 DM board: the card is in the board\'s Combat panel', inside)
    ra = row(p, 'A', 'Cog Hound')
    info = who_info(ra)
    check('ZA7-AC1 DM board: spoil-who offers the game\'s crawlers, the first chosen',
          info and [v for v, _ in info['opts']] == [c for c, _ in who] and info['value'] == (who[0][0] if who else None), (info, who))
    last, last_name = who[-1]
    sent = give(p, ra, last)
    op = sent[0] if sent else {}
    check('ZA7-AC1 DM board: Give sends itemAdd { cid, item: { name } }',
          op.get('cid') == last and (op.get('item') or {}).get('name') == 'A brass collar', op)
    short = last_name.split(' (')[0]
    check(f'ZA7-AC1 DM board: the row then reads "Given to {short}" with no button',
          V.wait_for(lambda: f'Given to {short}' in ntxt(ra) and ra.locator('[data-testid="spoil-give"]').count() == 0, 10, page=p),
          ntxt(ra))
    if T(p, 'spoils-done').count():
        T(p, 'spoils-done').first.click()
    check('ZA7-AC1 DM board: Done closes the card', V.wait_for(lambda: not V.shown(card(p)), 5, page=p))
    p.close()


def main():
    print('# test_z7_spoils.py (SPEC ZA7-AC1) against wrangler dev, demo config', flush=True)
    v8cov.reset()
    if not check('ZA7 dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('demo', tag='z7-spoils')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('ZA7 wrangler dev starts (demo config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'] = srv.base
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('ZA7-AC1 setup', t_setup, b)
            if 'g' in S:
                section('ZA7-AC1 party page', t_party, b)
                section('ZA7-AC1 DM board', t_board, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZA7')
    R.finish()


if __name__ == '__main__':
    main()
