#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZB on the DM board /b/<id> (demo app, `wrangler dev` with the demo config that
tests/support/vcommon.py starts): ZB1-AC5 (a player sees only the notice), ZB3-AC1 (DM on screen), ZB3-AC2 (the
rename label), ZB4-AC3 (sample chips, samples unticked in Level up, Remove the sample crawlers), ZB4-AC4 (Level up
asks first), ZB4-AC6 (a pending encounter opens the Combat panel; the single-monster fields hide) and ZB5-AC2 (44 px
tick rows). The table half is tests/e2e/table/test_zb_table.py. Written from docs/SPEC.md "Workstream ZB" and the
board as it was before it (commit ccc5501); nothing here reads the ZB build.

Usage: node build.mjs && python3 tests/e2e/board/test_zb_board.py
Writes reports/test_zb_board.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh runs the board suites by name: it needs a line for this file in its "DM board" step.

Setup: the DM starts a demo game from /tracker/ (its three samples Dana, Marcus and Sam); player one opens the invite
link and claims Marcus; player two opens it and brings Wren, a non-sample crawler, with its code (tests/support/
h5_join.py make_codes, the join screen's paste box). The DM then opens /b/<id>.

Readings (where the spec leaves a detail open):
ZZ1 ZB4-AC3 "a crawler made from the samples" = its record's identity.no is one of DCCSamples' three numbers
    (2041187, 1650302, 8887123): Dana, Marcus and Sam here; Wren is not. "Shows a Sample chip (sample-chip)": an element
    data-testid=sample-chip reading "Sample" inside that crawler's roster-card, and inside the label of its lvlb-pick
    (the label holding the checkbox, or the row holding it). No chip for Wren.
ZZ2 ZB4-AC3 roster-clear-samples reads "Remove the sample crawlers" and is in the roster panel; the first press
    sends no remove op and shows roster-clear-confirm and roster-clear-cancel; cancel sends nothing; confirm sends one
    remove op { type: 'remove', cid } per unclaimed sample (Dana, Sam), none for the claimed Marcus or for Wren. After,
    with no unclaimed sample left, roster-clear-samples is not shown. Ops are read from the page's WebSocket frames.
ZZ3 ZB4-AC4 lvlb-go's press sends no levelUp, hides lvlb-go and shows lvlb-confirm (its text holds "Level up" and N,
    the ticked count) and lvlb-cancel "Cancel"; cancel brings lvlb-go back, sending nothing; confirm sends one levelUp.
ZZ4 ZB4-AC6 "collapsed": the Combat panel's panel-collapse is pressed (aria-expanded false) before the pending entry
    is set and the page reloads. After: the panel body shows (panel-collapse aria-expanded true), the panel's top is in
    the viewport, and document.activeElement is the panel's heading (its h2, #bp-combat-h). "Single-monster fields":
    combat-monster and combat-count inside combat-start; hidden (not shown) while combat-encounter has an encounter
    chosen, shown again when it is set back to none.
ZZ5 ZB5-AC2 "a 44 px tall clickable label row": each lvlb-pick's <label> (input.labels[0], or the closest label) is
    at least 44 px tall (1 px slack), and a click on the label's text toggles the box.
ZZ6 ZB3-AC2 the rename label is board-rename-input's <label> (visually hidden or not); it reads "Game name".
ZZ7 ZB3-AC1 no "GM" word in the board's visible text (body innerText), for the DM and in the player's notice.
ZZ8 ZB1-AC5 the player's /b/<id>: board-gm-only and board-player-link shown; party-name, conn-state and board-tracker
    not shown.
"""
import sys, os, re, json, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
import h5_join as H5  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_zb_board')
check, section, T, S = R.check, R.section, V.T, R.S
SAMPLES = ['Dana', 'Marcus', 'Sam']
GM_WORD = re.compile(r'\bGM\b')
MON = {'v': 1, 'name': 'Brass Drone', 'where': 'Test Hall', 'kind': 'mob', 'size': 3, 'type': 'Construct',
       'level': 2, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
       'evade': {'n': 9, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
       'stats': {'STR': 2, 'INT': 1, 'CON': 2, 'DEX': 3, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
       'attacks': [{'name': 'Zap', 'hit': {'n': 4, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Shock',
                    'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
       'special': [], 'loot': 'Brass bits'}
ENC = {'v': 1, 'name': 'ZB Board Fight', 'floor': 1, 'threat': 'weak', 'status': 'ready', 'entries': [{'monsterId': '', 'count': 1}], 'notes': ''}


def watch(p):
    p.frames_in, p.frames_out = [], []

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


def names_by_id(p):
    out = {}

    def walk(x):
        if isinstance(x, dict):
            idt = x.get('identity')
            if isinstance(idt, dict) and idt.get('name') and x.get('id'):
                out[x['id']] = re.sub(r' \(sample\)$', '', idt['name'])
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    for f in p.frames_in:
        walk(f)
    return out


def box(p, pid):
    return p.locator(f'[data-testid="board-panel"][data-panel="{pid}"]')


def open_board(ctx, pid, n=4):
    p = watch(ctx.new_page())
    p.goto(f'{S["base"]}/b/{pid}')
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= n, 15, page=p)
    p.wait_for_timeout(400)
    return p


def card_of(p, name):
    return p.locator('[data-testid="roster-card"]').filter(has=p.locator('[data-testid="roster-name"]', has_text=re.compile(rf'^{name}$')))


def pick_rows(p):
    """name -> {checked, chip, h, label} for each lvlb-pick (ZZ1, ZZ5)."""
    return {r['name']: r for r in p.evaluate("""() => [...document.querySelectorAll('[data-testid="lvlb-pick"]')].map((e) => {
        const lab = (e.labels && e.labels[0]) || e.closest('label');
        const row = lab || e.parentElement;
        const nm = row.querySelector('[data-testid="lvlb-name"]');
        return { name: (nm ? nm.textContent : row.textContent).replace(/\\s+/g, ' ').trim().split(' ')[0], checked: e.checked,
                 chip: !!row.querySelector('[data-testid="sample-chip"]') && row.querySelector('[data-testid="sample-chip"]').textContent.trim() === 'Sample',
                 h: lab ? lab.getBoundingClientRect().height : 0, label: !!lab }; })""")}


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
    if not check('ZB setup: a demo game with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['inv'] = inv['id'], inv
    g.close()
    P = V.new_ctx(R, b, base, 'player-1', vp=(390, 800))
    S['P'] = P
    q = P.new_page()
    q.goto(inv['url'])
    btn = q.locator('[data-testid="join-claim"]').filter(has_text='Marcus')
    if V.wait_for(lambda: btn.count() > 0, 15, page=q):
        btn.first.click()
    check('ZB setup: player one claims Marcus', V.wait_for(lambda: not V.shown(T(q, 'join-screen')), 15, page=q))
    q.close()
    Q = V.new_ctx(R, b, base, 'player-2', vp=(390, 800))
    q = Q.new_page()
    q.goto(inv['url'])
    V.wait_for(lambda: V.shown(T(q, 'join-screen')), 15, page=q)
    H5.submit_import(q, H5.make_codes()['Wren'])
    check('ZB setup: player two brings Wren (not a sample) with its code', V.wait_for(lambda: not V.shown(T(q, 'join-screen')), 15, page=q),
          H5.join_msg(q))
    q.close()
    Q.close()


# ------------------------------------------------------------------ ZB4-AC3 chips, ZB5-AC2, ZB4-AC4 level up
def t_level(b):
    p = open_board(S['G'], S['pid'])
    S['b'] = p
    for n in SAMPLES + ['Wren']:
        c = card_of(p, n)
        chip = c.locator('[data-testid="sample-chip"]')
        want = n in SAMPLES
        check(f'ZB4-AC3 ZZ1 roster: {n} {"shows" if want else "has no"} a "Sample" chip',
              c.count() == 1 and ((V.shown(chip) and V.txt(chip) == 'Sample') if want else chip.count() == 0), (c.count(), chip.count()))
    rows = pick_rows(p)
    for n in SAMPLES:
        r = rows.get(n) or {}
        check(f'ZB4-AC3 ZZ1 Level up: {n} shows the Sample chip and starts unticked', r.get('chip') and r.get('checked') is False, r)
    w = rows.get('Wren') or {}
    check('ZB4-AC3 ZZ1 Level up: Wren (not a sample) has no chip and starts ticked', w and not w.get('chip') and w.get('checked') is True, w)
    small = {n: r['h'] for n, r in rows.items() if r['h'] < 43}
    check('ZB5-AC2 ZZ5 each lvlb-pick has a 44 px tall label row', rows and all(r['label'] for r in rows.values()) and not small, rows)
    # a click on the label's text toggles the box
    lab = p.locator('[data-testid="lvlb-pick"]').first
    before = lab.is_checked()
    p.evaluate("""() => { const e = document.querySelector('[data-testid="lvlb-pick"]'); const l = (e.labels && e.labels[0]) || e.closest('label');
        l.scrollIntoView({ block: 'center' }); const r = l.getBoundingClientRect(); l.dataset.zbx = String(r.right - 6); l.dataset.zby = String(r.top + r.height / 2); }""")
    pt = p.evaluate("() => { const e = document.querySelector('[data-testid=\"lvlb-pick\"]'); const l = (e.labels && e.labels[0]) || e.closest('label'); return [+l.dataset.zbx, +l.dataset.zby]; }")
    p.mouse.click(pt[0], pt[1])
    p.wait_for_timeout(200)
    check('ZB5-AC2 ZZ5 a tap at the far end of the label row toggles the box', lab.is_checked() != before, before)
    if lab.is_checked() != before:
        p.mouse.click(pt[0], pt[1])
        p.wait_for_timeout(200)
    # ZB4-AC4: asks first
    go, conf, canc = T(p, 'lvlb-go'), T(p, 'lvlb-confirm'), T(p, 'lvlb-cancel')
    n_ticked = sum(1 for r in pick_rows(p).values() if r['checked'])
    n0 = len(p.frames_out)
    if not check('ZB4-AC4 setup: lvlb-go can be pressed (Wren ticked)', V.shown(go) and go.first.is_enabled()):
        return
    go.first.click()
    p.wait_for_timeout(500)
    check('ZB4-AC4 ZZ3 pressing lvlb-go sends no levelUp', not ops(p, n0, 'levelUp'), ops(p, n0))
    check('ZB4-AC4 ZZ3 ... lvlb-go swaps for lvlb-confirm "Level up N" and lvlb-cancel "Cancel"',
          V.shown(conf) and V.txt(conf).startswith('Level up') and str(n_ticked) in V.txt(conf) and V.shown(canc)
          and V.txt(canc) == 'Cancel' and not V.shown(go), (V.txt(conf), V.txt(canc), V.shown(go)))
    if V.shown(canc):
        canc.first.click()
        p.wait_for_timeout(300)
        check('ZB4-AC4 ZZ3 Cancel brings lvlb-go back and sends nothing', V.shown(go) and not V.shown(conf) and not ops(p, n0, 'levelUp'))
        go.first.click()
        p.wait_for_timeout(300)
    if V.shown(conf):
        conf.first.click()
        check('ZB4-AC4 ZZ3 only the confirm sends levelUp (one op)', V.wait_for(lambda: len(ops(p, n0, 'levelUp')) == 1, 10, page=p), ops(p, n0))
    else:
        check('ZB4-AC4 lvlb-confirm is there to press', False)


# ------------------------------------------------------------------ ZB3-AC2, ZB3-AC1 on the board
def t_words(b):
    p = S['b']
    hits = [ln for ln in p.inner_text('body').split('\n') if GM_WORD.search(ln)]
    check('ZB3-AC1 ZZ7 the DM board says DM, never GM', not hits, hits[:6])
    if V.shown(T(p, 'board-rename')):
        T(p, 'board-rename').first.click()
        lab = p.evaluate("""() => { const i = document.getElementById('board-rename-input'); return i && i.labels && i.labels[0] ? i.labels[0].textContent.trim() : null; }""")
        check('ZB3-AC2 ZZ6 the board\'s rename label reads "Game name"', lab == 'Game name', lab)
        cancel = T(p, 'board-rename-cancel')
        if cancel.count():
            cancel.first.click()
        else:
            p.keyboard.press('Escape')
    else:
        check('ZB3-AC2 board-rename is there to press', False)
    q = S['P'].new_page()
    q.goto(f'{S["base"]}/b/{S["pid"]}')
    V.wait_for(lambda: V.shown(T(q, 'board-gm-only')), 15, page=q)
    q.wait_for_timeout(500)
    check('ZB1-AC5 ZZ8 a player on /b/<id> sees board-gm-only and board-player-link', V.shown(T(q, 'board-gm-only')) and V.shown(T(q, 'board-player-link')))
    extra = {t: V.shown(T(q, t)) for t in ('party-name', 'conn-state', 'board-tracker')}
    check('ZB1-AC5 ZZ8 ... and no board header name, connection pill or Character sheets link', not any(extra.values()), extra)
    hits = [ln for ln in q.inner_text('body').split('\n') if GM_WORD.search(ln)]
    check('ZB3-AC1 ZZ7 the player\'s notice says DM, never GM', not hits, hits)
    q.close()


# ------------------------------------------------------------------ ZB4-AC6 start fight
def single_fields(p):
    f = box(p, 'combat').locator('[data-testid="combat-start"]')
    return {t: V.shown(f.locator(f'[data-testid="{t}"]')) for t in ('combat-monster', 'combat-count')}


def t_fight(b):
    p = S['b']
    made = p.evaluate("""async ([mon, e]) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); if (!a.ok) return { err: a }; e.entries[0].monsterId = a.value.id;
        const x = await L.encounters.create(e); return { enc: x.ok && x.value.id }; }""", [MON, ENC])
    eid = made and made.get('enc')
    if not check('ZB4-AC6 setup: an encounter in the board\'s library', eid, made):
        return
    p.reload()
    T(p, 'board').first.wait_for(timeout=15000)
    sel = box(p, 'combat').locator('[data-testid="combat-encounter"]')
    V.wait_for(lambda: sel.count() and eid in sel.first.evaluate('(s) => [...s.options].map((o) => o.value)'), 10, page=p)
    check('ZB4-AC6 ZZ4 with no encounter chosen, the single-monster fields show', all(single_fields(p).values()), single_fields(p))
    sel.first.select_option(eid)
    p.wait_for_timeout(300)
    check('ZB4-AC6 ZZ4 while an encounter is chosen, monster and how many are hidden', not any(single_fields(p).values()), single_fields(p))
    sel.first.select_option('')
    p.wait_for_timeout(300)
    check('ZB4-AC6 ZZ4 back to none, they show again', all(single_fields(p).values()), single_fields(p))
    # collapse the panel, scroll away, then pick up a pending entry
    col = box(p, 'combat').locator('[data-testid="panel-collapse"]').first
    if col.get_attribute('aria-expanded') == 'true':
        col.click()
        p.wait_for_timeout(300)
    check('ZB4-AC6 setup: the Combat panel is collapsed', col.get_attribute('aria-expanded') == 'false', col.get_attribute('aria-expanded'))
    p.evaluate("(id) => localStorage.setItem('dcc.combat.pending', JSON.stringify({ encounterId: id, at: Date.now() }))", eid)
    p.set_viewport_size({'width': 1200, 'height': 500})
    p.reload()
    T(p, 'board').first.wait_for(timeout=15000)
    sel = box(p, 'combat').locator('[data-testid="combat-encounter"]')
    V.wait_for(lambda: sel.count() and sel.first.input_value() == eid, 10, page=p)
    p.wait_for_timeout(600)
    col = box(p, 'combat').locator('[data-testid="panel-collapse"]').first
    check('ZB4-AC6 ZZ4 picking up a pending encounter opens the collapsed Combat panel',
          col.get_attribute('aria-expanded') == 'true' and V.shown(sel), col.get_attribute('aria-expanded'))
    st = p.evaluate("""() => { const b = document.querySelector('[data-testid="board-panel"][data-panel="combat"]'); if (!b) return null;
        const r = b.getBoundingClientRect(); const a = document.activeElement;
        return { top: r.top, vh: innerHeight, focus: a ? (a.id || a.tagName) : null,
                 heading: !!a && !!b.contains(a) && (/^H[1-6]$/.test(a.tagName) || a.getAttribute('role') === 'heading') }; }""")
    check('ZB4-AC6 ZZ4 ... scrolls it into view', st and 0 <= st['top'] < st['vh'], st)
    check('ZB4-AC6 ZZ4 ... and moves focus to its heading', st and st['heading'], st)
    p.set_viewport_size({'width': 1200, 'height': 900})


# ------------------------------------------------------------------ ZB4-AC3 Remove the sample crawlers
def t_clear(b):
    p = S['b']
    btn = T(p, 'roster-clear-samples')
    inroster = box(p, 'roster').locator('[data-testid="roster-clear-samples"]')
    if not check('ZB4-AC3 ZZ2 the roster panel has roster-clear-samples "Remove the sample crawlers"',
                 V.shown(inroster) and V.txt(inroster) == 'Remove the sample crawlers', btn.count()):
        return
    ids = names_by_id(p)
    n0 = len(p.frames_out)
    inroster.first.click()
    p.wait_for_timeout(400)
    conf, canc = T(p, 'roster-clear-confirm'), T(p, 'roster-clear-cancel')
    check('ZB4-AC3 ZZ2 the first press asks first (roster-clear-confirm, roster-clear-cancel) and removes nothing',
          V.shown(conf) and V.shown(canc) and not ops(p, n0, 'remove'), ops(p, n0))
    if V.shown(canc):
        canc.first.click()
        p.wait_for_timeout(300)
        check('ZB4-AC3 ZZ2 cancel removes nothing', not ops(p, n0, 'remove') and p.locator('[data-testid="roster-card"]').count() == 4)
        inroster.first.click()
        p.wait_for_timeout(300)
    if not V.shown(conf):
        check('ZB4-AC3 roster-clear-confirm is there to press', False)
        return
    conf.first.click()
    V.wait_for(lambda: len(ops(p, n0, 'remove')) >= 2 and p.locator('[data-testid="roster-card"]').count() == 2, 10, page=p)
    gone = sorted(ids.get(o.get('cid'), o.get('cid')) for o in ops(p, n0, 'remove'))
    check('ZB4-AC3 ZZ2 the confirm removes every unclaimed sample (Dana, Sam) with the remove op, and nothing else',
          gone == ['Dana', 'Sam'], gone)
    names = [V.txt(p.locator('[data-testid="roster-card"]').nth(i).locator('[data-testid="roster-name"]'))
             for i in range(p.locator('[data-testid="roster-card"]').count())]
    check('ZB4-AC3 ZZ2 the claimed sample (Marcus) and Wren stay', sorted(names) == ['Marcus', 'Wren'], names)
    p.wait_for_timeout(300)
    check('ZB4-AC3 ZZ2 with no unclaimed sample left, roster-clear-samples is not shown', not V.shown(T(p, 'roster-clear-samples')))


def main():
    print('# test_zb_board.py (SPEC Workstream ZB, DM board) against wrangler dev, demo config', flush=True)
    v8cov.reset()
    if not check('ZB dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('demo', tag='zb-board')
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
            if 'pid' in S:
                section('ZB4-AC3 ZB4-AC4 ZB5-AC2 level', t_level, b)
                if 'b' in S:
                    section('ZB3-AC1 ZB3-AC2 ZB1-AC5 words', t_words, b)
                    section('ZB4-AC6 fight', t_fight, b)
                    section('ZB4-AC3 clear samples', t_clear, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZB board')
    R.finish()


if __name__ == '__main__':
    main()
