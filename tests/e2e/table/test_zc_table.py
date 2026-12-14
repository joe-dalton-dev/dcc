#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZC on the live table app (wrangler dev with the board-table test config and a test
Access setup; tests/support/zc_live.py builds the game): the live halves of ZC1-AC1 (the front page), ZC1-AC3 (/library/ for
a non-DM), ZC1-AC4 (a non-member's notice on /p/<id> and /b/<id>), ZC2-AC1 (a code for a game you already play in) and
ZC5-AC1 (the party page's title and Add crawlers words, no old names on any table page). Written from docs/SPEC.md
"Workstream ZC" and the pages as they were before it (commit dbb93f8); nothing here reads the ZC build. The static fixtures are
tests/e2e/table/test_zc_front.py.

Usage: node build.mjs && python3 tests/e2e/table/test_zc_table.py
Writes reports/test_zc_table.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh globs tests/e2e/table/test_*.py with a dist/site argument; this suite ignores it.

Readings (where the spec leaves a detail open):
ZCT1 ZC1-AC4 the notice is the element testid signed-out, its heading (h2) reads "You're not in this game" (curly apostrophe
     allowed). "Its header shows no conn-state pill, no crawler count and no Live game": in #hdr (or the first <header>) no
     drawn conn-state, and the header's text holds none of "Live game", "Offline", "crawler" (as a count word, "N crawlers"), and
     "Live". The brand, Home and Log out may stay.
ZCT2 ZC2-AC1 Ann has Juno in ZC Main and Kestrel unplaced. Typing ZC Main's game code (read from the DM board) on /play/ goes
     straight to /p/<main id>?crawler=mine with no join-bring ever drawn. Typing the code of ZC Second (she is not in it) shows
     join-bring (a "Bring Kestrel" button) and, at that moment, "Games you play in" (table-party rows) holds ZC Second.
ZCT3 ZC5-AC1 the title is read once the page has drawn (polled up to 8 s): the DM's /p/<id> "ZC Main · Character sheets"; Ann's
     (claimed to Juno) "Juno · ZC Main". The DM's Party tab: the label of import-code reads "Paste character codes"; the
     note "Once added, the crawler's ranks, level and gear change on its Sheet, not in the builder." is in the tab's text. "No
     table page shows" the three old names: body innerText and document.title of /, /run/, /play/, /join/, /library/,
     /builder/, /tracker/ and /p/<id> (DM, Ann, Bea, and an empty game for the DM) hold none of "Crawler Intake", "Party
     Tracker", "DCC5 or DCT1".
ZCT4 ZC1-AC1 live: for OUT (not a DM, no game) the Run card on / has no client rects; for the DM it has.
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

R = V.Suite('test_zc_table')
check, section, T, S = R.check, R.section, V.T, R.S
norm = Z.norm
OLD = re.compile(r'Crawler Intake|Party Tracker|DCC5 or DCT1')


def old_words(p):
    return OLD.findall(p.evaluate('() => document.body.innerText + "\\n" + document.title'))


def drawn(p, sel):
    return p.evaluate('(s) => [...document.querySelectorAll(s)].map((e) => e.getClientRects().length)', sel)


def title_of(p, want, secs=8):
    V.wait_for(lambda: want in p.title(), secs, page=p)
    return p.title()


def t_setup(b):
    if not Z.build_main(R, b, S):
        raise RuntimeError('no main game')
    S['pid2'] = Z.new_game(R, b, S, S['G'], 'ZC Second')
    S['pid_empty'] = Z.new_game(R, b, S, S['G'], 'ZC Empty')


# ------------------------------------------------------------------ ZC1-AC1, ZC1-AC3
def t_front(b):
    base = S['base']
    p = S['O'].new_page()
    Z.settle(p, base + '/', 600)
    check('ZC1-AC1 ZCT4 a signed-in non-DM in no game: the Run card on / has no client rects', not any(drawn(p, '#f-run, [data-testid=front-run]')), drawn(p, '#f-run, [data-testid=front-run]'))
    check('ZC1-AC1 ZCT4 ... and Playwright finds front-run not visible', not V.shown(T(p, 'front-run')))
    p.close()
    p = S['A'].new_page()
    Z.settle(p, base + '/', 600)
    check('ZC1-AC1 ZCT4 a player (Ann, in a game): the Run card has no client rects', not any(drawn(p, '#f-run, [data-testid=front-run]')), drawn(p, '#f-run, [data-testid=front-run]'))
    p.close()
    p = S['G'].new_page()
    Z.settle(p, base + '/', 600)
    check('ZC1-AC1 ZCT4 the DM sees the Run card', V.shown(T(p, 'front-run')))
    p.close()
    # /run/ and /library/ for a non-DM
    p = S['O'].new_page()
    Z.settle(p, base + '/run/', 600)
    check('ZC1-AC2 live: /run/ for a non-DM has no library link and no sign-in note',
          not any(drawn(p, '[data-testid=table-library], [data-testid=run-signin-note]')), drawn(p, '[data-testid=table-library], [data-testid=run-signin-note]'))
    p.close()
    p = S['O'].new_page()
    Z.settle(p, base + '/library/', 800)
    n = T(p, 'lib-dm-only')
    V.wait_for(lambda: V.shown(n), 8, page=p)
    check('ZC1-AC3 ZCT1 /library/ for a non-DM: one lib-dm-only notice "The DM library is for DMs."', n.count() == 1 and 'The DM library is for DMs.' in norm(V.txt(n)), V.txt(n))
    check('ZC1-AC3 ZCT1 ... with a link home, no tabs, no Sample pack and no "(403)" text',
          V.shown(T(p, 'lib-dm-only-home')) and not any(drawn(p, '[data-testid=tab-monsters], [data-testid=pack-open], [data-testid=mon-new]'))
          and '(403)' not in p.inner_text('body') and 'answered with an error' not in p.inner_text('body'), p.inner_text('body')[:300])
    p.close()


# ------------------------------------------------------------------ ZC1-AC4
def t_outsider(b):
    base, pid = S['base'], S['pid']
    for path in (f'/p/{pid}', f'/b/{pid}'):
        p = S['O'].new_page()
        Z.settle(p, base + path, 400)
        n = T(p, 'signed-out')
        V.wait_for(lambda: V.shown(n), 12, page=p)
        p.wait_for_timeout(500)
        h = n.first.locator('h2') if n.count() else None
        check(f'ZC1-AC4 ZCT1 {path.split("/")[1]}: the notice is titled "You\'re not in this game"', h is not None and h.count() and norm(V.txt(h)) == "You're not in this game", V.txt(n))
        hd = p.evaluate("""() => { const h = document.getElementById('hdr') || document.querySelector('header'); if (!h) return null;
            const conn = [...h.querySelectorAll('[data-testid="conn-state"]')].filter((e) => e.getClientRects().length > 0).length;
            return { conn, text: (h.innerText || '').replace(/\\s+/g, ' ') }; }""")
        check(f'ZC1-AC4 ZCT1 {path.split("/")[1]}: the header has no connection pill', hd is not None and hd['conn'] == 0, hd)
        check(f'ZC1-AC4 ZCT1 {path.split("/")[1]}: ... no crawler count, no "Live game", no "Offline"',
              hd is not None and not re.search(r'Live game|Offline|\d+ crawlers?|crawlers? (in this party|on this device)|Live ✓', hd['text']), hd)
        p.close()


# ------------------------------------------------------------------ ZC2-AC1
def t_join(b):
    base = S['base']
    main_code = Z.game_code(S['G'], S, S['pid'])
    second_code = Z.game_code(S['G'], S, S['pid2'])
    if not check('ZC2-AC1 setup: both game codes are read from the DM board', main_code and second_code, (main_code, second_code)):
        return
    a = S['A'].new_page()
    Z.settle(a, base + '/play/', 400)
    T(a, 'table-join-code').first.fill(main_code)
    T(a, 'table-join-go').first.click()
    ok = V.wait_for(lambda: re.search(r'/p/' + S['pid'], a.url), 15, page=a)
    check('ZC2-AC1 ZCT2 typing the code of a game she already plays in goes straight to /p/<id>?crawler=mine', ok and 'crawler=mine' in a.url, a.url)
    a.close()
    a = S['A'].new_page()
    Z.settle(a, base + '/play/', 400)
    T(a, 'table-join-code').first.fill(second_code)
    T(a, 'table-join-go').first.click()
    bring = T(a, 'join-bring')
    V.wait_for(lambda: V.shown(bring), 15, page=a)
    check('ZC2-AC1 ZCT2 the code of a game she is not in shows "Bring which character?"', V.shown(bring) and 'Bring which character?' in V.txt(bring), V.txt(bring))
    picks = [V.txt(a.locator('[data-testid="join-bring-pick"]').nth(i)) for i in range(a.locator('[data-testid="join-bring-pick"]').count())]
    check('ZC2-AC1 ZCT2 ... offering Kestrel', 'Bring Kestrel' in picks, picks)
    ids = [li.get_attribute('data-party') for li in a.locator('li[data-testid="table-party"]').all()]
    check('ZC2-AC1 ZCT2 ... and "Games you play in" already lists the joined game', S['pid2'] in ids, ids)
    a.close()


# ------------------------------------------------------------------ ZC5-AC1
def t_words(b):
    base, pid = S['base'], S['pid']
    p = S['G'].new_page()
    Z.settle(p, f'{base}/p/{pid}')
    Z.party_ready(p)
    title = title_of(p, 'Character sheets')
    check('ZC5-AC1 ZCT3 the DM\'s /p/<id> title is "ZC Main · Character sheets"', title == 'ZC Main · Character sheets', title)
    Z.tab(p, 'party')
    lab = p.evaluate("() => { const i = document.querySelector('[data-testid=\"import-code\"]'); const l = i && ((i.labels && i.labels[0]) || null); return l ? l.textContent.trim() : null; }")
    check('ZC5-AC1 ZCT3 the Add crawlers label reads "Paste character codes"', lab == 'Paste character codes', lab)
    t = norm(p.inner_text('body'))
    check('ZC5-AC1 ZCT3 the note reads "Once added, the crawler\'s ranks, level and gear change on its Sheet, not in the builder."',
          "Once added, the crawler's ranks, level and gear change on its Sheet, not in the builder." in t, t[-400:])
    for tb in (['party'] + [x for x in Z.tabs_of(p) if x != 'party']):
        Z.tab(p, tb)
        w = old_words(p)
        check(f'ZC5-AC1 ZCT3 the DM\'s party page, {tb} tab: no old product names', not w, w)
    p.close()
    a = S['A'].new_page()
    Z.settle(a, f'{base}/p/{pid}')
    Z.party_ready(a)
    title = title_of(a, 'Juno')
    check('ZC5-AC1 ZCT3 a claimed player\'s title is "Juno · ZC Main"', title == 'Juno · ZC Main', title)
    check('ZC5-AC1 ZCT3 ... and no old names on her page', not old_words(a), old_words(a))
    a.close()
    q = S['B'].new_page()
    Z.settle(q, f'{base}/p/{pid}')
    Z.party_ready(q)
    check('ZC5-AC1 ZCT3 the join screen (Bea): no old names', not old_words(q), old_words(q))
    q.close()
    e = S['G'].new_page()
    Z.settle(e, f'{base}/p/{S["pid_empty"]}')
    Z.party_ready(e)
    Z.tab(e, 'party')
    # remove the seeded crawlers so the empty-game line shows
    b2 = Z.watch(S['G'].new_page())
    b2.goto(f'{base}/b/{S["pid_empty"]}')
    Z.board_ready(b2, 3)
    if V.shown(T(b2, 'roster-clear-samples')):
        T(b2, 'roster-clear-samples').first.click()
        V.wait_for(lambda: V.shown(T(b2, 'roster-clear-confirm')), 5, page=b2)
        T(b2, 'roster-clear-confirm').first.click()
        V.wait_for(lambda: b2.locator('[data-testid="roster-card"]').count() == 0, 10, page=b2)
    b2.close()
    Z.settle(e, f'{base}/p/{S["pid_empty"]}')
    Z.party_ready(e)
    Z.tab(e, 'party')
    V.wait_for(lambda: V.shown(T(e, 'party-empty')), 8, page=e)
    check('ZC5-AC1 ZCT3 setup: the empty game shows its empty line', V.shown(T(e, 'party-empty')), e.inner_text('body')[:200])
    check('ZC5-AC1 ZCT3 the empty game line and page hold no old names', not old_words(e), old_words(e) or V.txt(T(e, 'party-empty')))
    e.close()
    for path in ('/', '/run/', '/play/', '/join/', '/library/', '/builder/', '/tracker/'):
        p = S['G'].new_page()
        Z.settle(p, base + path, 500)
        w = old_words(p)
        check(f'ZC5-AC1 ZCT3 table {path}: no old product names (text or title)', not w, w)
        p.close()


def main():
    print('# test_zc_table.py (SPEC Workstream ZC, table app) against wrangler dev', flush=True)
    v8cov.reset()
    if not check('ZC dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=Z.EMAILS, gm=f'{Z.GM},{Z.GM2}', tag='zc-table')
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
            section('ZC setup', t_setup, b)
            if 'pid_empty' in S:
                section('ZC1-AC1 ZC1-AC3 front and library', t_front, b)
                section('ZC1-AC4 outsider', t_outsider, b)
                section('ZC2-AC1 join', t_join, b)
                section('ZC5-AC1 words', t_words, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZC table')
    R.finish()


if __name__ == '__main__':
    main()
