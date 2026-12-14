#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZC on the DM board /b/<id> of the table app (`wrangler dev`, table config, test
Access setup; tests/support/zc_live.py builds the game): ZC3-AC2 (Spoils and Give loot pick the right crawler first),
ZC3-AC3 (the damage hint is muted until a bad value; the Resist/Immune select is not clipped), ZC4-AC1 (the roster,
Level up and "Remove the sample crawlers" follow the server's mark, not the crawler number) and ZC5-AC2 ("DM library"
on the board). Written from docs/SPEC.md "Workstream ZC" and the board as it was before it (commit dbb93f8); nothing
here reads the ZC build. The server half of ZC4-AC1 is tests/workers/zc-samples.test.mjs.

Usage: node build.mjs && python3 tests/e2e/board/test_zc_board.py
Writes reports/test_zc_board.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh runs the board suites by name: it needs a line for this file in its "DM board" step.

Readings (where the spec leaves a detail open):
ZCD1 ZC3-AC2 the pick is read from the select's chosen option (loot-to, spoil-who). "Claimed by or assigned to a player":
     Ann's Juno in ZC Main. "First non-sample": in ZC Plain (no player), after the DM adds Tove (unclaimed). "First
     crawler": in ZC Plain before that (all samples) it is Dana. "Samples are listed last with their (sample) suffix":
     in loot-to's options every option whose text ends "(sample)" comes after every one that does not, and a sample
     option's text ends "(sample)". spoil-who is checked for the same default (ordering is checked on loot-to only).
ZCD2 ZC3-AC3 "muted": the hint is hit-working while it reads "Type the damage (0 to 9999), or pick a hit."; its colour
     is a grey that is not the panel's heading ink (the board's muted ink: both light and dark), and its left border is
     not the red accent rgb(212, 22, 60). After 12345 is typed (over the limit) the hint is not in that muted colour.
     "Not clipped": the chosen option's text, measured in the select's own font, fits in the select's content width less
     24 px for the arrow, at 1200 and at 390 px.
ZCD3 ZC4-AC1 the DM adds "Nell" through Add crawlers on the party page (a DCT1 code with crawler number 2041187, one of the
     sample numbers, unclaimed). The server did not seed her, so: no sample-chip on her roster card, on her Level up
     row, or on the party page's row; her Level up pick starts ticked; "Remove the sample crawlers" sends remove ops for
     exactly the three seeded crawlers and Nell stays.
ZCD4 ZC5-AC2 every a[href="/library/"] on the board reads "Open the DM library"; the board's visible text holds no
     "library" that is not directly preceded by "DM " (case-insensitive on library, "DM" exact). Checked on the DM with an
     empty library (the Combat panel's empty line) and with one saved encounter.
"""
import sys, os, re, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
import zc_live as Z  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_zc_board')
check, section, T, S = R.check, R.section, V.T, R.S
norm = Z.norm
SAMPLES = ['Dana', 'Marcus', 'Sam']
MUTED = """() => { const e = document.querySelector('[data-testid="hit-working"]'); if (!e) return null; const cs = getComputedStyle(e);
  const ink = getComputedStyle(document.getElementById('cb-hit-h') || e.parentElement).color;
  const v = cs.color.match(/[\\d.]+/g).map(Number); const grey = Math.abs(v[0] - v[1]) < 50 && Math.abs(v[0] - v[2]) < 50;
  return { text: e.textContent.trim(), color: cs.color, ink, muted: cs.color !== ink && grey, border: cs.borderLeftColor, bw: parseFloat(cs.borderLeftWidth) }; }"""
CLIP = """() => { const s = document.querySelector('[data-testid="hit-mode"]'); if (!s) return null;
  const cs = getComputedStyle(s); const c = document.createElement('canvas').getContext('2d');
  c.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const t = s.options[s.selectedIndex].textContent.trim();
  const room = s.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 24;
  return { text: t, width: c.measureText(t).width, room, client: s.clientWidth }; }"""


def select_info(p, tid):
    return p.evaluate("""(tid) => { const s = document.querySelector(`[data-testid="${tid}"]`); if (!s) return null;
        return { value: s.value, chosen: s.options[s.selectedIndex] ? s.options[s.selectedIndex].textContent.trim() : null,
                 opts: [...s.options].map((o) => [o.value, o.textContent.trim()]) }; }""", tid)


def open_board(ctx, pid, n=3):
    p = Z.watch(ctx.new_page())
    p.goto(f'{S["base"]}/b/{pid}')
    Z.board_ready(p, n)
    return p


def add_code(ctx, pid, code):
    p = ctx.new_page()
    Z.settle(p, f'{S["base"]}/p/{pid}')
    Z.party_ready(p)
    Z.tab(p, 'party')
    T(p, 'import-code').first.fill(code)
    T(p, 'import-add').first.click()
    for _ in range(10):
        p.wait_for_timeout(200)
        if V.shown(T(p, 'cw-prompt')):
            T(p, 'cw-confirm').first.click()
        elif V.shown(T(p, 'dup-prompt')):
            T(p, 'dup-keep').first.click()
    V.wait_for(lambda: 'data-kind="ok"' in (p.content() or '') or V.shown(T(p, 'import-msg')), 8, page=p)
    p.close()


def kit_target(p, label, want, nonsamples_first=True):
    """ZCD1: the Give loot panel's `Give to` pick and order."""
    V.wait_for(lambda: T(p, 'loot-to').count() > 0, 10, page=p)
    info = select_info(p, 'loot-to')
    if not check(f'ZC3-AC2 ZCD1 {label}: the Give loot panel has its target select', info, info):
        return
    names = [norm(t) for _, t in info['opts']]
    check(f'ZC3-AC2 ZCD1 {label}: Give to starts on {want}', info['chosen'] and norm(info['chosen']).startswith(want), info)
    flags = [n.endswith('(sample)') for n in names]
    check(f'ZC3-AC2 ZCD1 {label}: samples are listed last, with their "(sample)" suffix',
          flags == sorted(flags) and sum(flags) >= 3 and all(any(n.startswith(s) for n, f in zip(names, flags) if f) for s in SAMPLES), names)


# ------------------------------------------------------------------ setup
def t_setup(b):
    if not Z.build_main(R, b, S):
        raise RuntimeError('no main game')
    S['pid_plain'] = Z.new_game(R, b, S, S['G'], 'ZC Plain')
    S['pid_samples'] = Z.new_game(R, b, S, S['G'], 'ZC Samples')


# ------------------------------------------------------------------ ZC3-AC2 Give loot
def t_give(b):
    G = S['G']
    p = open_board(G, S['pid_plain'])
    kit_target(p, 'all samples', 'Dana')
    p.close()
    add_code(G, S['pid_plain'], Z.make_code('DCT1', 'Tove', '7310043', 4))
    p = open_board(G, S['pid_plain'], 4)
    kit_target(p, 'an unclaimed non-sample', 'Tove')
    p.close()
    p = open_board(G, S['pid'], 4)
    kit_target(p, 'a crawler a player holds', 'Juno')
    S['bm'] = p


# ------------------------------------------------------------------ ZC3-AC2 Spoils, ZC3-AC3
def t_fight(b):
    G = S['G']
    p = S['bm']
    eid = Z.seed_library(p)
    check('ZC3-AC2 setup: an encounter in the DM library', eid, eid)
    if not eid:
        return
    p.reload()
    Z.board_ready(p, 4)
    check('ZC3-AC3 setup: the DM starts a fight', Z.start_fight(p, eid))
    # the damage hint
    p.locator('[data-testid="mob-row"][data-letter="A"] [data-testid="mob-select"]').first.click()
    T(p, 'hit-amount').first.wait_for(state='visible', timeout=10000)
    p.wait_for_timeout(300)
    m = p.evaluate(MUTED)
    check('ZC3-AC3 ZCD2 the first view of the hit panel shows the hint "Type the damage..."', m and m['text'].startswith('Type the damage'), m)
    check('ZC3-AC3 ZCD2 ... in the muted colour, not the red accent', m and m['muted'] and not (m['bw'] > 0 and m['border'] == 'rgb(212, 22, 60)'), m)
    T(p, 'hit-amount').first.fill('12345')
    T(p, 'hit-amount').first.evaluate('e => e.blur()')
    p.wait_for_timeout(300)
    m2 = p.evaluate(MUTED)
    check('ZC3-AC3 ZCD2 after an amount over 9999 is typed, the hint is no longer drawn in the muted colour', m and m['muted'] and m2 and not m2['muted'], (m, m2))
    T(p, 'hit-amount').first.fill('')
    for vp in ((1200, 900), (390, 800)):
        p.set_viewport_size({'width': vp[0], 'height': vp[1]})
        p.wait_for_timeout(300)
        c = p.evaluate(CLIP)
        check(f'ZC3-AC3 ZCD2 at {vp[0]} px the Resist/Immune select\'s chosen text is not clipped', c and c['width'] <= c['room'], c)
    p.set_viewport_size({'width': 1200, 'height': 900})
    # spoils: Juno (a player's crawler) is the default
    Z.defeat_a(p)
    Z.end_fight(p)
    V.wait_for(lambda: V.shown(T(p, 'fight-spoils')), 10, page=p)
    info = select_info(p, 'spoil-who')
    check('ZC3-AC2 ZCD1 Spoils: the loot goes first to the crawler a player holds (Juno)', info and norm(info['chosen']).startswith('Juno'), info)
    check('ZC3-AC2 ZCD1 Spoils: the samples are listed after the others (Juno first)', info and norm(info['opts'][0][1]).startswith('Juno'), info)
    # the ZC Plain game: Tove, the first non-sample
    q = open_board(G, S['pid_plain'], 4)
    q.reload()
    Z.board_ready(q, 4)
    Z.start_fight(q, eid)
    Z.defeat_a(q)
    Z.end_fight(q)
    V.wait_for(lambda: V.shown(T(q, 'fight-spoils')), 10, page=q)
    info = select_info(q, 'spoil-who')
    check('ZC3-AC2 ZCD1 Spoils: with no player\'s crawler, the first non-sample (Tove)', info and norm(info['chosen']).startswith('Tove'), info)
    check('ZC3-AC2 ZCD1 Spoils: ... and the samples are listed after it', info and norm(info['opts'][0][1]).startswith('Tove'), info)
    q.close()


# ------------------------------------------------------------------ ZC5-AC2
def library_words(p):
    return p.evaluate("""() => { const t = document.body.innerText;
        const bad = []; const re = /library/gi; let m;
        while ((m = re.exec(t))) { if (t.slice(Math.max(0, m.index - 3), m.index) !== 'DM ') bad.push(t.slice(Math.max(0, m.index - 25), m.index + 8)); }
        const links = [...document.querySelectorAll('a[href="/library/"]')].map((a) => a.textContent.replace(/\\s+/g, ' ').trim());
        return { bad, links }; }""")


def t_words(b):
    p = S['bm']
    w = library_words(p)
    check('ZC5-AC2 ZCD4 the board (one encounter saved): every link to /library/ reads "Open the DM library"', all(x == 'Open the DM library' for x in w['links']), w)
    check('ZC5-AC2 ZCD4 ... and every mention is "DM library"', not w['bad'], w)
    G2 = Z.ctx_for(R, S['b'], S, Z.GM2, 'gm2')
    pid = Z.new_game(R, S['b'], S, G2, 'ZC Empty Lib')
    q = open_board(G2, pid)
    V.wait_for(lambda: V.shown(T(q, 'combat-empty')), 10, page=q)
    check('ZC5-AC2 setup: the empty library line shows in the Combat panel', V.shown(T(q, 'combat-empty')), T(q, 'combat-empty').count())
    w = library_words(q)
    check('ZC5-AC2 ZCD4 the empty Combat panel says "Create your first monster in the DM library"', 'Create your first monster in the DM library' in norm(V.txt(T(q, 'combat-empty'))), V.txt(T(q, 'combat-empty')))
    check('ZC5-AC2 ZCD4 ... its link reads "Open the DM library"', w['links'] and all(x == 'Open the DM library' for x in w['links']), w)
    check('ZC5-AC2 ZCD4 ... and no mention is a bare "Library"', not w['bad'], w)
    G2.close()


# ------------------------------------------------------------------ ZC4-AC1
def pick_rows(p):
    return {r['name']: r for r in p.evaluate("""() => [...document.querySelectorAll('[data-testid="lvlb-pick"]')].map((e) => {
        const lab = (e.labels && e.labels[0]) || e.closest('label'); const row = lab || e.parentElement;
        const nm = row.querySelector('[data-testid="lvlb-name"]');
        return { name: (nm ? nm.textContent : row.textContent).replace(/\\s+/g, ' ').trim().split(' ')[0], checked: e.checked,
                 chip: !!row.querySelector('[data-testid="sample-chip"]') }; })""")}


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


def t_samples(b):
    G, pid = S['G'], S['pid_samples']
    add_code(G, pid, Z.make_code('DCT1', 'Nell', '2041187', 4))
    p = open_board(G, pid, 4)
    card = lambda n: p.locator('[data-testid="roster-card"]').filter(has=p.locator('[data-testid="roster-name"]', has_text=re.compile(rf'^{n}'))).first  # noqa: E731
    nell = card('Nell')
    check('ZC4-AC1 ZCD3 setup: Nell (sample number, added by the DM) is on the roster', nell.count() == 1 and V.wait_for(lambda: nell.is_visible(), 5, page=p))
    for n in SAMPLES:
        check(f'ZC4-AC1 ZCD3 roster: {n} (seeded) shows the Sample chip', V.shown(card(n).locator('[data-testid="sample-chip"]')))
    check('ZC4-AC1 ZCD3 roster: Nell has no Sample chip although her number is a sample number', card('Nell').locator('[data-testid="sample-chip"]').count() == 0)
    rows = pick_rows(p)
    n = rows.get('Nell') or {}
    check('ZC4-AC1 ZCD3 Level up: Nell has no chip and starts ticked', n and not n.get('chip') and n.get('checked') is True, n)
    check('ZC4-AC1 ZCD3 Level up: the seeded samples have the chip and start unticked', all((rows.get(s) or {}).get('chip') and (rows.get(s) or {}).get('checked') is False for s in SAMPLES), rows)
    # the party page
    d = G.new_page()
    Z.settle(d, f'{S["base"]}/p/{pid}')
    Z.party_ready(d)
    Z.tab(d, 'party')
    V.wait_for(lambda: d.locator('[data-testid="party-row"]').count() >= 4, 10, page=d)
    nr = d.locator('[data-testid="party-row"]').filter(has_text='Nell')
    check('ZC4-AC1 ZCD3 party page: Nell\'s row has no Sample chip', nr.count() == 1 and nr.first.locator('[data-testid="sample-chip"]').count() == 0, nr.count())
    sr = d.locator('[data-testid="party-row"]').filter(has_text='Dana')
    check('ZC4-AC1 ZCD3 party page: Dana\'s row has the Sample chip', V.shown(sr.first.locator('[data-testid="sample-chip"]')))
    d.close()
    # Remove the sample crawlers
    ids = names_by_id(p)
    n0 = len(p.frames_out)
    btn = p.locator('[data-testid="board-panel"][data-panel="roster"] [data-testid="roster-clear-samples"]')
    if check('ZC4-AC1 ZCD3 "Remove the sample crawlers" is there', V.shown(btn), btn.count()):
        btn.first.click()
        V.wait_for(lambda: V.shown(T(p, 'roster-clear-confirm')), 5, page=p)
        T(p, 'roster-clear-confirm').first.click()
        V.wait_for(lambda: len(Z.ops(p, n0, 'remove')) >= 3, 10, page=p)
        p.wait_for_timeout(500)
        gone = sorted(ids.get(o.get('cid'), o.get('cid')) for o in Z.ops(p, n0, 'remove'))
        check('ZC4-AC1 ZCD3 it removes exactly Dana, Marcus and Sam', gone == SAMPLES, gone)
        left = [V.txt(p.locator('[data-testid="roster-card"]').nth(i).locator('[data-testid="roster-name"]')) for i in range(p.locator('[data-testid="roster-card"]').count())]
        check('ZC4-AC1 ZCD3 Nell stays', len(left) == 1 and left[0].startswith('Nell'), left)


def main():
    print('# test_zc_board.py (SPEC Workstream ZC, DM board) against wrangler dev, table config', flush=True)
    v8cov.reset()
    if not check('ZC dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=Z.EMAILS, gm=f'{Z.GM},{Z.GM2}', tag='zc-board')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('ZC wrangler dev starts (table config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'], S['tokens'] = srv.base, srv.tokens
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            S['b'] = b
            section('ZC setup', t_setup, b)
            if 'pid_samples' in S:
                section('ZC3-AC2 give loot', t_give, b)
                if 'bm' in S:
                    section('ZC3-AC2 ZC3-AC3 fight', t_fight, b)
                    section('ZC5-AC2 words', t_words, b)
                section('ZC4-AC1 samples', t_samples, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZC board')
    R.finish()


if __name__ == '__main__':
    main()
