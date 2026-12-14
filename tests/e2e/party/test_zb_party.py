#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZB on the party page /p/<id> (demo app, `wrangler dev` with the demo config that
tests/support/vcommon.py starts): ZB1-AC1 and ZB4-AC1 (the demo is unchanged), ZB3-AC1 (the DM's role label),
ZB3-AC3 (Invite links, the invite fold's marker and sentence), ZB3-AC4 (the header), ZB4-AC3 (the Sample chip on the
Party tab), ZB4-AC4 (the party page's Level up asks first), ZB4-AC5 (level-ups are not in a player's Recent rolls),
ZB5-AC1 (Fight tab: targets scroll into view, downed mobs are not offered) and ZB5-AC2 (the Whole party tick row).
The table half is tests/e2e/table/test_zb_table.py. Written from docs/SPEC.md "Workstream ZB" and the page as it was
before it (commit ccc5501); nothing here reads the ZB build.

Usage: node build.mjs && python3 tests/e2e/party/test_zb_party.py
Writes reports/test_zb_party.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh runs the party suites by name: it needs a line for this file in its "live party" step.

Setup: the DM starts a demo game from /tracker/ (Dana, Marcus, Sam), seeds this device's library (invented monsters
Cog Hound, Brass Drone; one encounter) as test_z7_spoils.py does; a player opens the invite link at 390 px and, after
the unclaimed header is read, claims Marcus.

Readings (where the spec leaves a detail open):
ZP1 ZB3-AC3 the party-links card's heading (h2/h3) reads "Invite links". The marker: the invite-strip <summary>'s
    text, or its ::before, ::after or ::marker content, holds ▸ while closed and ▾ while open. The sentence is the
    fold's text (whitespace folded): "Read it out: players type it on Play a character or at <host>/join/." with
    <host> the server's host:port.
ZP2 ZB3-AC1 the DM's party-role reads "DM"; the DM's Party tab text holds no "GM" word (case-sensitive).
ZP3 ZB3-AC4 the DM's app-title is the game's name (party-name) on the Party and Fight (status) tabs; the selected
    crawler's name (__dccTracker.current(), " (sample)" dropped) is in the header outside the h1. A player before
    claiming: app-title is the game's name. Claimed: app-title is the crawler's name as today ("Marcus" or
    "Crawler Marcus") and party-role exactly "Player".
ZP4 ZB4-AC3 each sample's party-row on the DM's Party tab holds sample-chip reading "Sample".
ZP5 ZB4-AC4 on the DM's Sheet tab (edit) for Marcus, lvl-go's press sends no levelUp, hides lvl-go and shows
    lvl-confirm and lvl-cancel; cancel brings lvl-go back sending nothing; confirm sends one levelUp. Ops are read from
    the page's WebSocket frames.
ZP6 ZB4-AC5 after a levelUp, the player's Roll tab Recent rolls (closed, recent-roll-row) has no row with
    data-kind="level"; the full log (a claimed player has no Log tab: Recent rolls' All rolls, recent-rolls-all, opens
    it) has a log-row with data-kind="level".
ZP7 ZB5-AC1 "scrolls into view": after the player (390 x 560, page scrolled to the top, the list below the fold) presses the first attack
    (fight-action with data-act=fight-action), fight-enemies' top is inside the viewport within 1 s. "Not offered":
    a downed mob's fight-enemy row (data-band="down") holds no fight-target; a standing mob's row holds one.
ZP8 ZB5-AC2 lvl-all's <label> is at least 44 px tall (1 px slack).
ZP9 ZB1-AC1, ZB4-AC1 "the demo is unchanged": the DM's Party tab keeps link-reset-gm, the invite fold (invite-strip)
    and the loot panel (kit-panel); the header keeps combat-open; there is no run-on-board.
"""
import sys, os, re, json, atexit, subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_zb_party')
check, section, T, S = R.check, R.section, V.T, R.S
GM_WORD = re.compile(r'\bGM\b')
B32 = 'abcdefghijklmnopqrstuvwxyz234567'
SAMPLES = ['Dana', 'Marcus', 'Sam']


def rid(prefix, n):
    return prefix + ''.join(B32[(n * 7 + i * 3) % 32] for i in range(20))


def monster(name, slots):
    return {'v': 1, 'name': name, 'where': 'Test Hall', 'kind': 'mob', 'size': 2, 'type': 'Construct', 'level': 1,
            'hb': {'slots': slots, 'each': 1}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 0, 'f': False},
            'evade': {'n': 8, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
            'stats': {'STR': 1, 'INT': 1, 'CON': 1, 'DEX': 1, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
            'attacks': [{'name': 'Nip', 'hit': {'n': 3, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Piercing',
                         'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
            'special': [], 'loot': ''}


ID = {'hound': rid('m_', 21), 'drone': rid('m_', 22), 'enc': rid('e_', 23)}
ENC = {'v': 1, 'name': 'ZB Party Fight', 'floor': 1, 'threat': 'weak', 'status': 'ready', 'notes': '',
       'entries': [{'monsterId': ID['hound'], 'count': 1}, {'monsterId': ID['drone'], 'count': 1}]}


def validated(kind, value):
    fn = {'monsters': 'validateMonster', 'encounters': 'validateEncounter'}[kind]
    js = ("const L=require(process.argv[1]);const v=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          f"const r=L.{fn}(v);if(!r.ok){{console.error(JSON.stringify(r.errors));process.exit(1)}}"
          "process.stdout.write(JSON.stringify(r.value));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/library/library.js'], input=json.dumps(value), capture_output=True, text=True)
    if out.returncode:
        raise RuntimeError(f'test record {value.get("name")!r} does not validate: {out.stderr[:300]}')
    return json.loads(out.stdout)


def seed():
    def rows(pairs, n0=0):
        return [{'id': i, 'version': 1, 'value': v, 'updated': f'2026-12-13 10:00:{n0 + k:02d}.000'} for k, (i, v) in enumerate(pairs)]
    mons = [(ID['hound'], validated('monsters', monster('Cog Hound', 1))), (ID['drone'], validated('monsters', monster('Brass Drone', 3)))]
    return {'dcc.lib.monsters': json.dumps(rows(mons)), 'dcc.lib.encounters': json.dumps(rows([(ID['enc'], validated('encounters', ENC))], 10))}


def watch(p):
    p.frames_out = []

    def parse(x):
        try:
            return json.loads(x)
        except Exception:  # noqa: BLE001
            return None
    p.on('websocket', lambda ws: ws.on('framesent', lambda m: p.frames_out.append(parse(m))))
    return p


def ops(p, n=0, typ=None):
    out = [f['op'] for f in p.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op' and isinstance(f.get('op'), dict)]
    return [o for o in out if typ is None or o.get('type') == typ]


def tab(p, name):
    t = T(p, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        t.first.click()
        p.wait_for_timeout(250)


def select(p, name):
    tab(p, 'party')
    p.locator('[data-testid="party-row"]').filter(has_text=f'Crawler {name}').first.click()
    p.wait_for_timeout(250)


def header_outside_h1(p):
    return p.evaluate("""() => { const h = document.getElementById('hdr') || document.querySelector('header'); if (!h) return '';
        const c = h.cloneNode(true); c.querySelectorAll('h1').forEach((x) => x.remove()); return c.innerText || c.textContent; }""")


def marker(p):
    return p.evaluate("""() => { const d = document.querySelector('[data-testid="invite-strip"]'); if (!d) return null;
        const s = d.querySelector('summary'); if (!s) return null;
        const parts = [s.textContent];
        for (const pe of ['::before', '::after', '::marker']) parts.push(getComputedStyle(s, pe).content || '');
        return { open: d.open, text: parts.join(' ') }; }""")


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
    if not check('ZB setup: a demo game with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['inv'] = inv['id'], inv
    g.evaluate("(seed) => { for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }", seed())
    g.reload()
    g.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    S['g'] = g
    S['name'] = V.wait_for(lambda: V.txt(T(g, 'party-name')), 10, page=g)
    P = V.new_ctx(R, b, base, 'player', vp=(390, 800))
    q = P.new_page()
    q.goto(inv['url'])
    V.wait_for(lambda: V.shown(T(q, 'join-screen')), 15, page=q)
    title = V.txt(T(q, 'app-title'))
    check('ZB3-AC4 ZP3 a player who has not claimed a crawler: app-title is the game\'s name', title == S['name'], (title, S['name']))
    btn = q.locator('[data-testid="join-claim"]').filter(has_text='Marcus')
    if V.wait_for(lambda: btn.count() > 0, 10, page=q):
        btn.first.click()
    ok = V.wait_for(lambda: not V.shown(T(q, 'join-screen')) and T(q, 'tab-status').count() == 1, 15, page=q)
    if not check('ZB setup: the player claimed Marcus', ok):
        raise RuntimeError('no claim')
    S['q'] = q


# ------------------------------------------------------------------ the DM's Party tab
def t_gm(b):
    g, host = S['g'], re.sub(r'^https?://', '', S['base'])
    tab(g, 'party')
    g.wait_for_timeout(300)
    check('ZB1-AC1 ZP9 the demo is unchanged: the DM keeps link-reset-gm', V.shown(T(g, 'link-reset-gm')), T(g, 'link-reset-gm').count())
    check('ZB4-AC1 ZP9 the demo is unchanged: Combat button, invite fold and loot panel stay; no run-on-board',
          V.shown(T(g, 'combat-open')) and T(g, 'invite-strip').count() == 1 and T(g, 'kit-panel').count() >= 1 and T(g, 'run-on-board').count() == 0,
          {t: T(g, t).count() for t in ('combat-open', 'invite-strip', 'kit-panel', 'run-on-board')})
    hd = T(g, 'party-links').first.locator('h2, h3')
    check('ZB3-AC3 ZP1 the card reads "Invite links" (was "Party links")', hd.count() and hd.first.inner_text().strip() == 'Invite links',
          hd.count() and hd.first.inner_text())
    m = marker(g)
    check('ZB3-AC3 ZP1 the closed invite fold shows ▸', m and not m['open'] and '▸' in m['text'], m)
    if T(g, 'invite-strip').count():
        T(g, 'invite-strip').first.locator('summary').first.click()
        g.wait_for_timeout(200)
    m = marker(g)
    check('ZB3-AC3 ZP1 the open invite fold shows ▾', m and m['open'] and '▾' in m['text'], m)
    t = re.sub(r'\s+', ' ', V.txt(T(g, 'invite-strip')))
    line = f'Read it out: players type it on Play a character or at {host}/join/.'
    check('ZB3-AC3 ZP1 the fold uses the board\'s sentence', line in t, t[:300])
    check('ZB3-AC1 ZP2 the DM\'s role label reads "DM"', V.txt(T(g, 'party-role')) == 'DM', V.txt(T(g, 'party-role')))
    hits = [ln for ln in g.inner_text('body').split('\n') if GM_WORD.search(ln)]
    check('ZB3-AC1 ZP2 the DM\'s Party tab says DM, never GM', not hits, hits[:6])
    for n in SAMPLES:
        row = g.locator('[data-testid="party-row"]').filter(has_text=f'Crawler {n}')
        chip = row.locator('[data-testid="sample-chip"]')
        check(f'ZB4-AC3 ZP4 {n}\'s party row shows the Sample chip', row.count() >= 1 and V.shown(chip) and V.txt(chip) == 'Sample', chip.count())
    title = V.txt(T(g, 'app-title'))
    check('ZB3-AC4 ZP3 DM, Party tab: app-title is the game\'s name', title == S['name'], (title, S['name']))
    select(g, 'Marcus')
    tab(g, 'status')
    title = V.txt(T(g, 'app-title'))
    check('ZB3-AC4 ZP3 DM, Fight tab with Marcus selected: app-title is still the game\'s name', title == S['name'], title)
    check('ZB3-AC4 ZP3 ... and Marcus is on the sub-line', 'Marcus' in header_outside_h1(g), header_outside_h1(g)[:300])


# ------------------------------------------------------------------ ZB4-AC4, ZB5-AC2, ZB4-AC5
def t_level(b):
    g, q = S['g'], S['q']
    select(g, 'Marcus')
    tab(g, 'edit')
    T(g, 'lvl-go').first.wait_for(timeout=10000)
    lab = g.evaluate("""() => { const e = document.querySelector('[data-testid="lvl-all"]'); if (!e) return null;
        const l = (e.labels && e.labels[0]) || e.closest('label'); return l ? l.getBoundingClientRect().height : 0; }""")
    check('ZB5-AC2 ZP8 the Whole party tick box (lvl-all) has a 44 px tall label row', lab is not None and lab >= 43, lab)
    T(g, 'lvl-all').first.evaluate('e => { if (e.checked) e.click(); }')
    T(g, 'lvl-reason').first.select_option('hours')
    n0 = len(g.frames_out)
    T(g, 'lvl-go').first.click()
    g.wait_for_timeout(500)
    conf, canc = T(g, 'lvl-confirm'), T(g, 'lvl-cancel')
    check('ZB4-AC4 ZP5 the party page\'s lvl-go sends no levelUp on its own', not ops(g, n0, 'levelUp'), ops(g, n0))
    check('ZB4-AC4 ZP5 ... it swaps for lvl-confirm and lvl-cancel', V.shown(conf) and V.shown(canc) and not V.shown(T(g, 'lvl-go')),
          (V.txt(conf), V.txt(canc)))
    if V.shown(canc):
        canc.first.click()
        g.wait_for_timeout(300)
        check('ZB4-AC4 ZP5 lvl-cancel brings lvl-go back and sends nothing', V.shown(T(g, 'lvl-go')) and not ops(g, n0, 'levelUp'))
        T(g, 'lvl-go').first.click()
        g.wait_for_timeout(300)
    if V.shown(conf):
        conf.first.click()
        check('ZB4-AC4 ZP5 only lvl-confirm sends levelUp', V.wait_for(lambda: len(ops(g, n0, 'levelUp')) == 1, 10, page=g), ops(g, n0))
    else:
        check('ZB4-AC4 lvl-confirm is there to press', False)
    sent = V.wait_for(lambda: ops(g, n0, 'levelUp'), 5, page=g)
    check('ZB4-AC5 setup: a level-up was sent', sent, ops(g, n0))
    # ZB4-AC5 on the player's page
    q.reload()
    V.wait_for(lambda: T(q, 'tab-roll').count() == 1, 15, page=q)
    tab(q, 'roll')
    T(q, 'recent-rolls').first.wait_for(timeout=10000)
    V.wait_for(lambda: q.locator('[data-testid="recent-roll-row"]').count() >= 1, 5, page=q)
    n = q.locator('[data-testid="recent-roll-row"][data-kind="level"]').count()
    check('ZB4-AC5 ZP6 the player\'s Recent rolls on the Roll tab shows no level-up', n == 0, n)
    hits = [ln for ln in q.inner_text('body').split('\n') if GM_WORD.search(ln)]
    check('ZB3-AC1 ZP2 the player\'s Roll tab says DM, never GM', not hits, hits[:4])
    if T(q, 'recent-rolls-all').count():
        T(q, 'recent-rolls-all').first.click()
        q.wait_for_timeout(300)
    lv = q.locator('[data-testid="recent-rolls"] [data-testid="log-row"][data-kind="level"]')
    has = V.wait_for(lambda: lv.count() >= 1, 10, page=q)
    check('ZB4-AC5 ZP6 the player\'s full log (All rolls) keeps the level-up', has, q.locator('[data-testid="log-row"]').count())
    if T(q, 'recent-rolls-all').count():
        T(q, 'recent-rolls-all').first.click()
    title = V.txt(T(q, 'app-title'))
    check('ZB3-AC4 ZP3 the claimed player: app-title stays the crawler\'s name (Marcus)', title in ('Marcus', 'Crawler Marcus'), title)
    check('ZB3-AC4 ZP3 ... and party-role reads "Player", not "Player · Marcus"', V.txt(T(q, 'party-role')) == 'Player', V.txt(T(q, 'party-role')))


# ------------------------------------------------------------------ ZB5-AC1 the player's Fight tab
def t_fight(b):
    g, q = S['g'], S['q']
    if T(g, 'combat-open').count() and not V.shown(T(g, 'combat-board')):
        T(g, 'combat-open').first.click()
    T(g, 'combat-start-btn').first.wait_for(state='visible', timeout=10000)
    sel = T(g, 'combat-encounter')
    V.wait_for(lambda: sel.count() and ID['enc'] in sel.first.evaluate('(s) => [...s.options].map((o) => o.value)'), 10, page=g)
    sel.first.select_option(ID['enc'])
    T(g, 'combat-start-btn').first.click()
    mob = lambda L: g.locator(f'[data-testid="mob-row"][data-letter="{L}"]')  # noqa: E731
    if not check('ZB5-AC1 setup: the DM starts a fight (Cog Hound A, Brass Drone B)', V.wait_for(lambda: mob('B').count() == 1, 10, page=g)):
        return
    mob('A').locator('[data-testid="mob-select"]').first.click()
    T(g, 'hit-amount').first.wait_for(state='visible', timeout=10000)
    if T(g, 'hit-source').count():
        T(g, 'hit-source').first.select_option(value='')
    T(g, 'hit-amount').first.fill('99')
    T(g, 'hit-amount').first.evaluate('e => e.blur()')
    if T(g, 'hit-mode').count():
        T(g, 'hit-mode').first.select_option(value='normal')
    T(g, 'hit-apply').first.click()
    g.wait_for_timeout(600)
    tab(q, 'status')
    down = q.locator('[data-testid="fight-enemy"][data-letter="A"]')
    if not check('ZB5-AC1 setup: the player\'s Fight tab shows A as down', V.wait_for(lambda: down.count() and down.first.get_attribute('data-band') == 'down', 10, page=q),
                 down.count() and down.first.get_attribute('data-band')):
        return
    q.set_viewport_size({'width': 390, 'height': 560})
    q.evaluate('() => window.scrollTo(0, 0)')
    q.wait_for_timeout(300)
    below = q.evaluate("""() => { const e = document.querySelector('[data-testid="fight-enemies"]'); return e ? e.getBoundingClientRect().top >= innerHeight : null; }""")
    check('ZB5-AC1 setup: at 390 x 560, scrolled to the top, the enemy list starts below the fold', below, below)
    act = q.locator('button[data-testid="fight-action"][data-act="fight-action"]')
    if not check('ZB5-AC1 setup: an attack or spell to choose', act.count() >= 1, act.count()):
        return
    act.first.click()
    st = V.wait_for(lambda: (lambda s: s if s and 0 <= s['top'] < s['vh'] else None)(q.evaluate("""() => {
        const e = document.querySelector('[data-testid="fight-enemies"]'); if (!e) return null; const r = e.getBoundingClientRect();
        return { top: r.top, vh: innerHeight }; }""")), 1.5, page=q)
    check('ZB5-AC1 ZP7 after choosing an attack, the enemy list scrolls into view', st, q.evaluate("""() => {
        const e = document.querySelector('[data-testid="fight-enemies"]'); return e ? [e.getBoundingClientRect().top, innerHeight, scrollY] : null; }"""))
    n_down = down.first.locator('[data-testid="fight-target"]').count()
    live = q.locator('[data-testid="fight-enemy"][data-letter="B"] [data-testid="fight-target"]').count()
    check('ZB5-AC1 ZP7 a downed mob is not offered as a target', n_down == 0, n_down)
    check('ZB5-AC1 ZP7 a standing mob is offered', live == 1, live)
    q.set_viewport_size({'width': 390, 'height': 800})


def main():
    print('# test_zb_party.py (SPEC Workstream ZB, party page) against wrangler dev, demo config', flush=True)
    v8cov.reset()
    if not check('ZB dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('demo', tag='zb-party')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('ZB wrangler dev starts (demo config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'] = srv.base
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('ZB setup', t_setup, b)
            if 'q' in S:
                section('ZB DM party tab', t_gm, b)
                section('ZB4-AC4 ZB4-AC5 level', t_level, b)
                section('ZB5-AC1 fight', t_fight, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZB party')
    R.finish()


if __name__ == '__main__':
    main()
