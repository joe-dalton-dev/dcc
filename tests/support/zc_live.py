"""Shared set-up for the live (wrangler dev, table config) Workstream ZC suites: tests/e2e/table/test_zc_table.py,
tests/e2e/party/test_zc_party.py and tests/e2e/board/test_zc_board.py. Written from docs/SPEC.md "Workstream ZC" and the
helpers of tests/e2e/table/test_zb_table.py; nothing here reads the ZC build.

The scenario (`build_main`), one game "ZC Main" run by the DM:
  - the game's own three seeded crawlers (Dana, Marcus, Sam, the samples),
  - Ann, a player with two saved characters: Juno (brought into ZC Main, so Juno is hers) and Kestrel (left unplaced),
  - Bea, a player with no character (she sees the join screen),
  - OUT, signed in, in no game and not on the DM list.
Names are invented (tests/golden drafts renamed). Dice are never rolled by these suites.
"""
import copy
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT + '/tests/support')
import vcommon as V  # noqa: E402

T = V.T
GM = 'gm@example.test'
GM2 = 'gm2@example.test'
ANN = 'ann@example.test'
BEA = 'bea@example.test'
OUT = 'out@example.test'
EMAILS = [GM, GM2, ANN, BEA, OUT]
SAMPLE_NUMBERS = ['2041187', '1650302', '8887123']

MON = {'v': 1, 'name': 'Brass Drone', 'where': 'Test Hall', 'kind': 'mob', 'size': 3, 'type': 'Construct',
       'level': 2, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
       'evade': {'n': 9, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
       'stats': {'STR': 2, 'INT': 1, 'CON': 2, 'DEX': 3, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
       'attacks': [{'name': 'Zap', 'hit': {'n': 4, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Shock',
                    'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
       'special': [], 'loot': 'Brass bits'}
ENC = {'v': 1, 'name': 'ZC Fight', 'floor': 1, 'threat': 'weak', 'status': 'ready',
       'entries': [{'monsterId': '', 'count': 1}], 'notes': ''}


def norm(s):
    """Whitespace folded, curly apostrophes made straight (the spec's words are written with a straight one)."""
    return re.sub(r'\s+', ' ', (s or '').replace('’', "'").replace(' ', ' ')).strip()


# ------------------------------------------------------------------ codes
def make_code(kind, name, no, gid=1):
    """A 'DCC5.' (builder) or 'DCT1.' (tracker export) code for an invented crawler: the golden draft `gid` renamed."""
    golden = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
    d = copy.deepcopy(next(c['draft'] for c in golden if c['id'] == gid))
    d['n'], d['no'] = name, str(no)
    js = ("const R=require(process.argv[1]),P=require(process.argv[2]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const c=R.encode(d);process.stdout.write(process.argv[3]==='DCT1'?P.exportCode(P.fromCode(c)):c);")
    return subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js', ROOT + '/src/rules/play.js', kind],
                          input=json.dumps(d), capture_output=True, text=True, check=True, timeout=60).stdout


# ------------------------------------------------------------------ page helpers
def urlpath(u):
    return re.sub(r'^https?://[^/]+', '', u).split('#')[0]


def api(p, method, path, body=None):
    return p.evaluate("""async ([m, path, body]) => { const init = { method: m, headers: {} };
        if (m !== 'GET') { init.headers['Content-Type'] = 'application/json'; if (body !== null) init.body = body; }
        const r = await fetch(path, init); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; }""",
                      [method, path, body])


def settle(p, url, ms=600):
    resp = p.goto(url)
    p.wait_for_load_state('load')
    try:
        p.wait_for_load_state('networkidle', timeout=8000)
    except Exception:  # noqa: BLE001
        pass
    p.wait_for_timeout(ms)
    return resp


def ctx_for(R, b, S, email, tag, vp=(1200, 900), scheme='light'):
    return V.new_ctx(R, b, S['base'], tag, vp=vp, scheme=scheme, token=S['tokens'][email])


def board_ready(p, n=3):
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= n, 15, page=p)
    p.wait_for_timeout(300)


def party_ready(p):
    V.wait_for(lambda: p.locator('[data-testid^="tab-"]').count() >= 1 or V.shown(T(p, 'join-screen')), 15, page=p)
    p.wait_for_timeout(400)


def tab(p, name):
    t = T(p, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        try:
            t.first.click(timeout=5000)
        except Exception:  # noqa: BLE001
            return
        p.wait_for_timeout(250)


def tabs_of(p):
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid^="tab-"]')].filter((e) => e.getClientRects().length > 0)
        .map((e) => e.getAttribute('data-testid').slice(4))""")


def watch(p):
    """p.frames_out / p.frames_in: the page's WebSocket frames, parsed."""
    p.frames_out, p.frames_in = [], []

    def parse(x):
        try:
            return json.loads(x)
        except Exception:  # noqa: BLE001
            return None

    def on_ws(ws):
        ws.on('framereceived', lambda m: p.frames_in.append(parse(m)))
        ws.on('framesent', lambda m: p.frames_out.append(parse(m)))
    p.on('websocket', on_ws)
    return p


def ops(p, n=0, typ=None):
    out = [f['op'] for f in p.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op' and isinstance(f.get('op'), dict)]
    return [o for o in out if typ is None or o.get('type') == typ]


def new_game(R, b, S, ctx, name):
    """The DM starts a game from /run/; returns its id."""
    h = ctx.new_page()
    h.goto(S['base'] + '/run/')
    T(h, 'table-new-party-name').first.wait_for(timeout=15000)
    T(h, 'table-new-party-name').first.fill(name)
    with h.expect_navigation(timeout=15000):
        T(h, 'table-new-party').first.click()
    m = re.search(r'/b/(' + V.ID_RE + r')$', h.url)
    h.close()
    if not m:
        raise RuntimeError(f'no game {name}')
    return m.group(1)


def game_code(ctx, S, pid):
    """The game code shown on the DM board (ABCD-EFGH)."""
    p = ctx.new_page()
    p.goto(f'{S["base"]}/b/{pid}')
    board_ready(p)
    V.wait_for(lambda: re.search(r'[A-Z0-9]{4}-[A-Z0-9]{4}', V.txt(T(p, 'board-party-code'))), 10, page=p)
    code = V.txt(T(p, 'board-party-code'))
    p.close()
    m = re.search(r'[A-Z0-9]{4}-[A-Z0-9]{4}', code)
    return m.group(0) if m else None


def seed_library(p):
    """One monster (loot "Brass bits") and an encounter of it in the DM's table library; returns the encounter id."""
    made = p.evaluate("""async ([mon, e]) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); if (!a.ok) return { err: a }; e.entries[0].monsterId = a.value.id;
        const x = await L.encounters.create(e); return { enc: x.ok && x.value.id }; }""", [MON, ENC])
    return made and made.get('enc')


def start_fight(p, enc_id):
    """On the DM board: choose the encounter and start the fight; returns when mob A is there."""
    sel = p.locator('[data-testid="board-panel"][data-panel="combat"] [data-testid="combat-encounter"]')
    V.wait_for(lambda: sel.count() and enc_id in sel.first.evaluate('(s) => [...s.options].map((o) => o.value)'), 10, page=p)
    sel.first.select_option(enc_id)
    sel.first.evaluate('e => e.dispatchEvent(new Event("change", {bubbles: true}))')
    T(p, 'combat-start-btn').first.click()
    return V.wait_for(lambda: p.locator('[data-testid="mob-row"][data-letter="A"]').count() == 1, 10, page=p)


def defeat_a(p):
    """On the DM board: hit mob A for 99 (no crawler as the source), so it is down."""
    p.locator('[data-testid="mob-row"][data-letter="A"] [data-testid="mob-select"]').first.click()
    T(p, 'hit-amount').first.wait_for(state='visible', timeout=10000)
    if T(p, 'hit-source').count():
        T(p, 'hit-source').first.select_option(value='')
    T(p, 'hit-amount').first.fill('99')
    T(p, 'hit-amount').first.evaluate('e => e.blur()')
    if T(p, 'hit-mode').count():
        T(p, 'hit-mode').first.select_option(value='normal')
    before = V.txt(p.locator('[data-testid="mob-row"][data-letter="A"] [data-testid="mob-health"]'))
    T(p, 'hit-apply').first.click()
    return V.wait_for(lambda: V.txt(p.locator('[data-testid="mob-row"][data-letter="A"] [data-testid="mob-health"]')) != before, 10, page=p)


def end_fight(p):
    n0 = len(p.frames_out)
    T(p, 'combat-end').first.click()
    T(p, 'fight-end-confirm').first.wait_for(state='visible', timeout=10000)
    T(p, 'fight-end-confirm').first.click()
    return V.wait_for(lambda: ops(p, n0, 'fightEnd'), 10, page=p)


def build_main(R, b, S):
    """Servers, users, the game "ZC Main" and Ann's two characters; fills S (base, tokens set by the caller)."""
    G = ctx_for(R, b, S, GM, 'gm')
    S['G'] = G
    S['pid'] = new_game(R, b, S, G, 'ZC Main')
    S['name'] = 'ZC Main'
    h = G.new_page()
    h.goto(S['base'] + '/run/')
    for email in (ANN, BEA):
        r = api(h, 'POST', f'/api/parties/{S["pid"]}/members', json.dumps({'email': email}))
        R.check(f'ZC setup: the DM adds {email} to ZC Main', r[0] in (200, 201), r)
    h.close()
    S['A'] = ctx_for(R, b, S, ANN, 'ann', vp=(390, 800))
    a = S['A'].new_page()
    settle(a, S['base'] + '/play/', 200)
    for name, no in (('Juno', '7310042'), ('Kestrel', '7310047')):
        r = api(a, 'POST', '/api/characters', json.dumps({'code': make_code('DCC5', name, no)}))
        R.check(f'ZC setup: Ann saves {name} (POST /api/characters)', r[0] == 201, r)
    a.close()
    S['B'] = ctx_for(R, b, S, BEA, 'bea', vp=(390, 800))
    S['O'] = ctx_for(R, b, S, OUT, 'out', vp=(390, 800))
    # Ann brings Juno (the join screen's Bring button, as a person would)
    a = S['A'].new_page()
    settle(a, f'{S["base"]}/p/{S["pid"]}')
    V.wait_for(lambda: V.shown(T(a, 'join-screen')), 15, page=a)
    pick = a.locator('[data-testid="join-bring-pick"]').filter(has_text='Juno')
    ok = False
    if V.wait_for(lambda: pick.count() > 0, 10, page=a):
        pick.first.click()
        ok = V.wait_for(lambda: not V.shown(T(a, 'join-screen')) and 'Juno' in V.txt(T(a, 'app-title')), 20, page=a)
    R.check('ZC setup: Ann brings Juno into ZC Main (Juno is hers)', ok, V.txt(T(a, 'app-title')))
    a.close()
    return ok
