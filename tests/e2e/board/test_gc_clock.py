#!/usr/bin/env python3
"""Browser tests for SPEC Workstream GC (the game clock) on the table app (`wrangler dev`, table config, test Access
setup; tests/support/zc_live.py builds the game "ZC Main": the DM, three samples and Ann's Juno).

GC-AC8  The red header shows the clock to the DM (board) and the player (party page): floor, time to collapse, the time;
        in a fight the round. Phone (390) and laptop (1200), light and dark; no sideways scroll; axe finds nothing.
GC-AC9  The DM's Floor clock tile is at the bottom of the board, starts minimised and opens; +1 h, −10 m and the skip
        buttons move it; the tile's log keeps the last 3 moves; going back over a 2-hour mark asks (undo / keep /
        flashback / cancel).
GC-AC10 The player's Floor clock tile is at the bottom of their Sheet tab, starts minimised; they start a short rest
        and see it; the DM's tile lists who is resting; the rest ends as the DM moves the clock; "I'm leaving" and
        "I'm back".
GC-AC11 Each fight round moves the clock: the header shows the round and seconds.

Usage: node build.mjs && python3 tests/e2e/board/test_gc_clock.py
Writes reports/test_gc_clock.json and screenshots to reports/gc-clock/. Exit 1 on any failure.
"""
import sys, os, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
import zc_live as Z  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_gc_clock')
check, section, T, S = R.check, R.section, V.T, R.S
SHOTS = os.environ.get('GC_SHOTS', ROOT + '/reports/gc-clock')


def shot(p, name):
    os.makedirs(SHOTS, exist_ok=True)
    p.screenshot(path=f'{SHOTS}/{name}.png', full_page=True)


def board(ctx, n=4):
    p = Z.watch(ctx.new_page())
    p.goto(f'{S["base"]}/b/{S["pid"]}')
    Z.board_ready(p, n)
    return p


def tile(p):
    return p.locator('[data-testid="board-panel"][data-panel="clock"] [data-testid="clock-tile"]')


def stamp(p):
    return V.txt(T(p, 'clock-stamp'))


def click(p, tid):
    T(p, tid).first.click()
    p.wait_for_timeout(350)


def levels(p):
    """Every crawler's level as the server last sent it (the newest event that carried each crawler)."""
    seen = {}
    for f in p.frames_in:
        if isinstance(f, dict) and f.get('type') in ('snapshot', 'event'):
            for c in f.get('crawlers') or []:
                seen[c['rec']['id']] = c['rec']['state']['level']
    return sorted(seen.values())


def t_setup(b):
    Z.build_main(R, b, S)


def t_board(b):
    p = board(S['G'])
    S['bm'] = p
    check('GC-AC8 the DM board header shows the floor and time to collapse', '150 h to collapse' in V.txt(T(p, 'clock-head')), V.txt(T(p, 'clock-head')))
    check('GC-AC8 the header shows Day 1, 00:00', stamp(p) == 'Day 1, 00:00', stamp(p))
    t = tile(p)
    check('GC-AC9 the board has a Floor clock tile', t.count() == 1)
    order = p.evaluate("""() => [...document.querySelectorAll('[data-testid="board-panel"]')].map((e) => e.dataset.panel)""")
    check('GC-AC9 the clock tile is the last panel on the board', order and order[-1] == 'clock', order)
    tg = T(p, 'clock-toggle').first
    check('GC-AC9 the tile starts minimised', tg.get_attribute('aria-expanded') == 'false' and T(p, 'clock-fwd60').count() == 0)
    shot(p, 'board-min-1200-light')
    tg.click()
    p.wait_for_timeout(300)
    check('GC-AC9 the tile opens to the DM moves', T(p, 'clock-fwd60').count() == 1 and tg.get_attribute('aria-expanded') == 'true')
    click(p, 'clock-fwd60')
    V.wait_for(lambda: stamp(p) == 'Day 1, 01:00', 10, page=p)
    check('GC-AC9 +1 h moves the clock (header Day 1, 01:00)', stamp(p) == 'Day 1, 01:00', stamp(p))
    click(p, 'clock-back10')
    V.wait_for(lambda: stamp(p) == 'Day 1, 00:50', 10, page=p)
    check('GC-AC9 −10 m with nothing passed over asks nothing', stamp(p) == 'Day 1, 00:50' and T(p, 'clock-confirm').count() == 0, stamp(p))
    click(p, 'clock-skip-short')
    V.wait_for(lambda: stamp(p) == 'Day 1, 02:50', 10, page=p)
    check('GC-AC9 Skip a short rest moves 2 h', stamp(p) == 'Day 1, 02:50', stamp(p))
    rows = [V.txt(T(p, 'clock-log-row').nth(i)) for i in range(T(p, 'clock-log-row').count())]
    check('GC-AC9 the tile log keeps the last 3 moves, newest first', len(rows) == 3 and 'Skipped a short rest' in rows[0], rows)
    lv = levels(p)
    check('GC-AC3 the 2-hour mark levelled every crawler (Level 2, from the server)', lv and set(lv) == {2}, lv)
    shot(p, 'board-open-1200-light')
    click(p, 'clock-back60')
    ok = V.wait_for(lambda: T(p, 'clock-confirm').count() == 1, 10, page=p)
    check('GC-AC5 going back over the 2-hour mark asks first', ok)
    check('GC-AC5 the question lists the level mark', '+1 level each' in V.txt(T(p, 'clock-confirm')), V.txt(T(p, 'clock-confirm')))
    shot(p, 'board-confirm-1200-light')
    click(p, 'clock-keep')
    V.wait_for(lambda: stamp(p) == 'Day 1, 01:50', 10, page=p)
    check('GC-AC5 Keep moves the clock only', stamp(p) == 'Day 1, 01:50' and set(levels(p)) == {2}, [stamp(p), levels(p)])
    click(p, 'clock-set-open')
    check('GC-AC9 Set time opens on the current day and time', T(p, 'clock-set').count() == 1 and T(p, 'clock-set-time').input_value() == '01:50', T(p, 'clock-set-time').input_value())
    click(p, 'clock-set-cancel')
    check('GC-AC9 Cancel closes Set time and moves nothing', T(p, 'clock-set').count() == 0 and stamp(p) == 'Day 1, 01:50', stamp(p))
    click(p, 'clock-set-open')
    T(p, 'clock-set-time').fill('31:00')
    click(p, 'clock-set-apply')
    check('GC-AC9 a time past 29:59 is refused in words', 'hours and minutes' in V.txt(T(p, 'clock-msg')) and stamp(p) == 'Day 1, 01:50', V.txt(T(p, 'clock-msg')))
    T(p, 'clock-set-time').fill('00:30')
    T(p, 'clock-set-days').select_option('6')
    shot(p, 'board-set-1200-light')
    click(p, 'clock-set-apply')
    V.wait_for(lambda: stamp(p) == 'Day 1, 00:30', 10, page=p)
    head = V.txt(T(p, 'clock-head'))
    check('GC-AC9 Set time moves the clock and the floor length (6 days: 179 h 30 m left)', stamp(p) == 'Day 1, 00:30' and '179 h' in head, [stamp(p), head])
    ok, sw = V.no_sideways(p)
    check('GC-AC8 no sideways scroll on the board at 1200', ok, sw)
    v = V.axe(p)
    check('GC-AC8 axe: no violations on the board with the clock open', not v, v)


def t_player(b):
    a = S['A'].new_page()
    Z.settle(a, f'{S["base"]}/p/{S["pid"]}')
    Z.party_ready(a)
    check('GC-AC8 the player header shows the clock', V.shown(T(a, 'clock-head')) and 'F1' in V.txt(T(a, 'clock-head')), V.txt(T(a, 'clock-head')))
    Z.tab(a, 'edit')
    tg = T(a, 'clock-toggle')
    check('GC-AC10 the player Sheet tab has a minimised Floor clock tile', tg.count() == 1 and tg.first.get_attribute('aria-expanded') == 'false')
    tg.first.click()
    a.wait_for_timeout(300)
    check('GC-AC10 the player tile has no DM moves', T(a, 'clock-fwd60').count() == 0 and T(a, 'prest-short').count() == 1)
    check('GC-AC10 the player sees the next level', 'Next level' in V.txt(T(a, 'clock-next-level')), V.txt(T(a, 'clock-next-level')))
    shot(a, 'player-sheet-390-light')
    T(a, 'prest-short').first.click()
    ok = V.wait_for(lambda: T(a, 'clock-my-rest').count() == 1, 10, page=a)
    check('GC-AC10 the player starts a short rest and sees it', ok and 'Short rest' in V.txt(T(a, 'clock-my-rest')), V.txt(T(a, 'clock-my-rest')))
    shot(a, 'player-resting-390-light')
    p = S['bm']
    ok = V.wait_for(lambda: T(p, 'clock-resting-row').count() == 1, 10, page=p)
    check('GC-AC10 the DM tile lists Juno resting', ok and 'Juno' in V.txt(T(p, 'clock-resting-row')), V.txt(T(p, 'clock-resting')))
    click(p, 'clock-fwd60')
    click(p, 'clock-fwd60')
    ok = V.wait_for(lambda: T(a, 'clock-my-rest').count() == 0 and T(a, 'prest-short').count() == 1, 10, page=a)
    check('GC-AC10 the rest ends when the DM moves the clock past it', ok)
    T(a, 'prest-away').first.click()
    ok = V.wait_for(lambda: T(a, 'prest-back').count() == 1, 10, page=a)
    check("GC-AC10 I'm leaving: the crawler rests until the player is back", ok and 'Away' in V.txt(T(a, 'clock-my-rest')))
    T(a, 'prest-back').first.click()
    ok = V.wait_for(lambda: T(a, 'prest-away').count() == 1, 10, page=a)
    check("GC-AC10 I'm back stops it", ok)
    ok, sw = V.no_sideways(a)
    check('GC-AC8 no sideways scroll on the player page at 390', ok, sw)
    v = V.axe(a)
    check('GC-AC8 axe: no violations on the player Sheet tab with the clock open', not v, v)
    a.close()


def t_phone_dark(b):
    G = Z.ctx_for(R, b, S, Z.GM, 'gm-phone', vp=(390, 844), scheme='dark')
    p = board(G)
    T(p, 'clock-toggle').first.click()
    p.wait_for_timeout(300)
    ok, sw = V.no_sideways(p)
    check('GC-AC8 no sideways scroll on the board at 390 (dark)', ok, sw)
    shot(p, 'board-open-390-dark')
    v = V.axe(p)
    check('GC-AC8 axe: no violations on the board at 390 (dark)', not v, v)
    p.close()


def t_fight(b):
    p = S['bm']
    enc = Z.seed_library(p)
    check('GC setup: an encounter in the library', bool(enc), enc)
    if not enc:
        return
    p.reload()
    Z.board_ready(p, 4)
    before = stamp(p)
    check('GC setup: the fight starts', Z.start_fight(p, enc))
    ok = V.wait_for(lambda: T(p, 'clock-round').count() == 1, 10, page=p)
    check('GC-AC11 the header shows Round 1 in a fight', ok and 'Round 1' in V.txt(T(p, 'clock-round')), V.txt(T(p, 'clock-head')))
    check('GC-AC11 the time has seconds in a fight, 10 s on', stamp(p).endswith(':10') and stamp(p)[:-3] == before, [before, stamp(p)])
    shot(p, 'board-fight-1200-light')
    Z.end_fight(p)
    ok = V.wait_for(lambda: T(p, 'clock-round').count() == 0, 10, page=p)
    check('GC-AC11 the round chip goes when the fight ends', ok)


def main():
    print('# test_gc_clock.py (SPEC Workstream GC) against wrangler dev, table config', flush=True)
    v8cov.reset()
    if not check('GC dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=Z.EMAILS, gm=f'{Z.GM},{Z.GM2}', tag='gc-clock')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('GC wrangler dev starts (table config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'], S['tokens'] = srv.base, srv.tokens
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            S['b'] = b
            section('GC setup', t_setup, b)
            if 'pid' in S:
                section('GC board', t_board, b)
                if 'bm' in S:
                    section('GC player', t_player, b)
                    section('GC phone', t_phone_dark, b)
                    section('GC fight', t_fight, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('GC clock')
    R.finish()


if __name__ == '__main__':
    main()
