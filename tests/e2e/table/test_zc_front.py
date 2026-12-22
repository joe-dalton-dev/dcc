#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZC on the table's front page, /run/, /play/ and /library/, with the /api/ answers from
fixtures (the static harness of tests/e2e/table/test_table_home.py): ZC1-AC1 (a hidden card is not drawn), ZC1-AC2 (/run/ for
a caller who is not a DM), ZC1-AC3 (/library/ when the first request answers 403), ZC2-AC1 (a code for a game you already
play in), and the words of ZC5-AC1 on these pages. Written from docs/SPEC.md "Workstream ZC" and the pages as they were
before it (commit dbb93f8); nothing here reads the ZC build. The live-server half is tests/e2e/table/test_zc_table.py.

Usage: node build.mjs && python3 tests/e2e/table/test_zc_front.py [dist/site]
Writes reports/test_zc_front.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

As in test_table_home.py, the front page is /table/, /run/ is /table/run/ and /play/ is /table/play/ on this static server;
the table's library is /library/table.html here (the Worker serves it at /library/).

Readings (where the spec leaves a detail open):
ZCF1 ZC1-AC1 "no client rects": getClientRects().length is 0 for #f-run (the card), [data-testid=front-run] and what it
     holds, for me.gm false with no game run (a player, a new person); and the card is drawn for a DM. The test counts what is
     drawn, never the attribute.
ZCF2 ZC1-AC2 "no link" / "no note": table-library and run-signin-note are absent or have no client rects. The empty text is
     table-dm-empty and reads exactly "Only DMs on the table's list can start a game. Ask your DM to add you to theirs."
     (curly apostrophe allowed). For a DM (me.gm true) both are drawn as before.
ZCF3 ZC1-AC3 every /api/library/* request is answered 403 {"error":"forbidden"}. "Tabs, editors and Sample pack not shown":
     no drawn tab-monsters, tab-items, tab-encounters, tab-loot, pack-open, mon-new, mon-empty, enc-new. One lib-dm-only
     (drawn) reads "The DM library is for DMs." and holds lib-dm-only-home, an <a href="/">. The body text holds no
     "answered with an error" and no "(403)".
ZCF4 ZC2-AC1 /api/characters `placed` holds a character with partyId = the joined game, or the game is not in `open`: after
     POST /api/join answers 200 the page goes to /p/<id>?crawler=mine and join-bring is never drawn. With the game in `open`
     (and a character to bring) join-bring shows, and "Games you play in" (table-party rows) already holds the game (the
     fixtures give /api/me without the game until the join was answered, then with it).
ZCF5 ZC5-AC1 the visible text and <title> of the pages here hold none of "Crawler Intake", "Party Tracker", "DCC5 or DCT1".
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_table_home as TH  # noqa: E402
import test_zb_front as ZF  # noqa: E402  (TH_wait, join_with, path_q, JOIN_ID)
import serve  # noqa: E402
import v8cov  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

ROOT, REPORTS, SITE = TH.ROOT, TH.REPORTS, TH.SITE
FRONT, RUN, PLAY = TH.FRONT, TH.RUN, TH.PLAY
LIB = '/library/table.html'
ERRORS = TH.ERRORS
passed, failed = [], []
OLD = re.compile(r'Crawler Intake|Party Tracker|DCC5 or DCT1')
RUN_EMPTY = "Only DMs on the table's list can start a game. Ask your DM to add you to theirs."
JOIN_ID = ZF.JOIN_ID


def norm(s):
    return re.sub(r'\s+', ' ', (s or '').replace('’', "'")).strip()


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        failed.append({'id': cid, 'detail': str(detail)[:800]})
        print('FAIL', cid, '::', str(detail)[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        import traceback
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')


DRAWN = """(sel) => [...document.querySelectorAll(sel)].map((e) => e.getClientRects().length)"""


def old_words(p):
    t = p.evaluate('() => document.body.innerText + "\\n" + document.title')
    return OLD.findall(t)


# ------------------------------------------------------------------ ZC1-AC1
def t_front(browser, base):
    for who, me, runs in (('a player', TH.PLAYER_ME, False), ('a new person', TH.EMPTY_ME, False), ('a DM', TH.GM_ME, True)):
        for vp in ((1200, 900), (390, 800)):
            ctx, p, resp, outside, api = TH.open_page(browser, base, me, vp, 'light', f'zc1-1-{who}', path=FRONT)
            try:
                p.wait_for_function('() => !/loading/i.test(document.body.innerText)', timeout=5000)
            except Exception:  # noqa: BLE001
                pass
            p.wait_for_timeout(300)
            card = p.evaluate(DRAWN, '#f-run')
            link = p.evaluate(DRAWN, '[data-testid=front-run]')
            tag = f'{who} at {vp[0]} px'
            if runs:
                # ZF8-AC3: "Run a game" is a plain row now, so there may be no #f-run card; its link is what must be drawn
                check(f'ZC1-AC1 ZF8-AC3 ZCF1 {tag}: the Run link is drawn (and its card, if it has one)',
                      (not card or card[0] > 0) and link and link[0] > 0, [card, link])
            else:
                check(f'ZC1-AC1 ZCF1 {tag}: the Run card (#f-run) has no client rects', not card or card[0] == 0, card)
                check(f'ZC1-AC1 ZCF1 {tag}: front-run has no client rects', not link or link[0] == 0, link)
                vis = p.locator('[data-testid=front-run]').first.is_visible() if p.locator('[data-testid=front-run]').count() else False
                check(f'ZC1-AC1 ZCF1 {tag}: Playwright finds front-run not visible', not vis, vis)
            if vp[0] == 1200:
                check(f'ZC5-AC1 ZCF5 front page ({who}): no old product names', not old_words(p), old_words(p))
            ctx.close()


# ------------------------------------------------------------------ ZC1-AC2
def t_run(browser, base):
    for who, me in (('a player', TH.PLAYER_ME), ('a new person', TH.EMPTY_ME)):
        ctx, p, resp, outside, api = TH.open_page(browser, base, me, tag=f'zc1-2-{who}', path=RUN)
        TH.wait_ready(p, 0, 'table-dm-empty')
        p.wait_for_timeout(300)
        lib = p.evaluate(DRAWN, '[data-testid=table-library]')
        note = p.evaluate(DRAWN, '[data-testid=run-signin-note]')
        check(f'ZC1-AC2 ZCF2 {who}: no table-library link is drawn', not any(lib), lib)
        check(f'ZC1-AC2 ZCF2 {who}: no run-signin-note is drawn', not any(note), note)
        e = p.locator('[data-testid=table-dm-empty]')
        check(f'ZC1-AC2 ZCF2 {who}: the empty text reads "{RUN_EMPTY}"', e.count() >= 1 and norm(e.first.inner_text()) == RUN_EMPTY,
              e.count() and e.first.inner_text())
        check(f'ZC5-AC1 ZCF5 /run/ ({who}): no old product names', not old_words(p), old_words(p))
        ctx.close()
    ctx, p, resp, outside, api = TH.open_page(browser, base, TH.GM_ME, tag='zc1-2-dm', path=RUN)
    TH.wait_ready(p, 1, 'table-dm-empty')
    lib = p.evaluate(DRAWN, '[data-testid=table-library]')
    note = p.evaluate(DRAWN, '[data-testid=run-signin-note]')
    check('ZC1-AC2 ZCF2 a DM still sees the library link and the sign-in note', lib and lib[0] > 0 and note and note[0] > 0, [lib, note])
    t = norm(p.locator('[data-testid=table-library]').first.inner_text()) if p.locator('[data-testid=table-library]').count() else ''
    check('ZC5-AC2 every link to /library/ on /run/ reads "Open the DM library"', t == 'Open the DM library', t)
    ctx.close()


# ------------------------------------------------------------------ ZC1-AC3
def t_library(browser, base):
    # the page's first request answers 403 (every /api/ request does, from the start)
    ctx = browser.new_context(viewport={'width': 1200, 'height': 900})
    ctx.set_default_timeout(5000)
    ctx.route('**/*', lambda r: (r.fulfill(status=403, content_type='application/json', body='{"error":"forbidden"}')
                                 if r.request.url.startswith(base + '/api/') else
                                 (r.continue_() if r.request.url.startswith(base + '/') else r.abort())))
    p = ctx.new_page()
    p.on('pageerror', lambda e: ERRORS.append(f'zc1-3 pageerror: {e}'))
    p.goto(base + LIB)
    p.wait_for_load_state('networkidle')
    notice = p.locator('[data-testid=lib-dm-only]')
    ZF.TH_wait(p, lambda: notice.count() and notice.first.is_visible())
    check('ZC1-AC3 ZCF3 one lib-dm-only notice is drawn', notice.count() == 1 and notice.first.is_visible(), notice.count())
    check('ZC1-AC3 ZCF3 it reads "The DM library is for DMs."', notice.count() >= 1 and 'The DM library is for DMs.' in norm(notice.first.inner_text()),
          notice.count() and notice.first.inner_text())
    home = p.locator('[data-testid=lib-dm-only-home]')
    check('ZC1-AC3 ZCF3 it holds lib-dm-only-home, a link to /', home.count() == 1 and home.first.evaluate('(e) => e.tagName') == 'A'
          and home.first.get_attribute('href') == '/', home.count())
    drawn = {t: p.evaluate(DRAWN, f'[data-testid={t}]') for t in ('tab-monsters', 'tab-items', 'tab-encounters', 'tab-loot', 'pack-open',
                                                                  'mon-new', 'mon-empty', 'enc-new', 'save-error')}
    check('ZC1-AC3 ZCF3 the tabs, the editors and the Sample pack are not drawn', not any(any(v) for v in drawn.values()), drawn)
    t = p.evaluate('() => document.body.innerText')
    check('ZC1-AC3 ZCF3 no "answered with an error (403)" text anywhere on the page', 'answered with an error' not in t and '(403)' not in t, t[:400])
    ctx.close()


# ------------------------------------------------------------------ ZC2-AC1
def with_joining(ctx, me_before, me_after):
    """ZCF4: GET /api/me answers `me_before` until POST /api/join was answered, then `me_after`."""
    st = {'joined': False}

    def me(r):
        r.fulfill(status=200, content_type='application/json', body=json.dumps(me_after if st['joined'] else me_before),
                  headers={'cache-control': 'no-store, no-transform'})
    ctx.route('**/api/me', me)

    def join(r):
        st['joined'] = True
        r.fulfill(status=200, content_type='application/json', body=json.dumps({'partyId': JOIN_ID}))
    ctx.route('**/api/join', join)
    return st


def t_join(browser, base):
    me_after = json.loads(json.dumps(TH.CHAR_ME))
    me_after['parties'].append({'id': JOIN_ID, 'name': 'Joined game', 'role': 'player', 'updated': '2031-01-04 12:00:00'})
    holds = json.loads(json.dumps(TH.CHARS))
    holds['unplaced'] = [TH.CHARS['unplaced'][0]]
    holds['placed'].append({'partyId': JOIN_ID, 'party': 'Joined game', 'crawlerId': 'c9', 'name': 'Placed Pat', 'level': 1, 'unspent': 0})
    notopen = json.loads(json.dumps(TH.CHARS))
    notopen['unplaced'] = [TH.CHARS['unplaced'][0]]
    isopen = json.loads(json.dumps(notopen))
    isopen['open'].append({'partyId': JOIN_ID, 'party': 'Joined game'})
    for name, chars, straight in (('it already holds one of the caller\'s characters (placed)', holds, True),
                                  ('it is not in `open`', notopen, True), ('it is in `open`', isopen, False)):
        ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zc2-1', chars=chars)
        with_joining(ctx, TH.CHAR_ME, me_after)
        TH.wait_ready(p, 3, 'table-empty')
        ZF.join_with(p)
        if straight:
            try:
                p.wait_for_url(re.compile(r'/p/' + JOIN_ID), timeout=5000)
            except Exception:  # noqa: BLE001
                pass
            path, q = ZF.path_q(p.url, base)
            check(f'ZC2-AC1 ZCF4 when {name}, the page goes straight to /p/<id>?crawler=mine', path == f'/p/{JOIN_ID}' and q.get('crawler') == 'mine', p.url)
        else:
            bring = p.locator('[data-testid=join-bring]')
            shown = ZF.TH_wait(p, lambda: bring.count() and bring.first.is_visible())
            check(f'ZC2-AC1 ZCF4 when {name}, Bring which character? shows', shown, bring.count())
            ids = [li.get_attribute('data-party') for li in p.locator('li[data-testid=table-party]').all()]
            check('ZC2-AC1 ZCF4 ... and "Games you play in" already lists the joined game', JOIN_ID in ids, ids)
        if straight:
            check(f'ZC2-AC1 ZCF4 when {name}: no join-bring was drawn', p.locator('[data-testid=join-bring]').count() == 0 or not p.locator('[data-testid=join-bring]').first.is_visible(), None)
        ctx.close()
    ERRORS[:] = [e for e in ERRORS if '404' not in e and 'Failed to load resource' not in e]


def main():
    print(f'# test_zc_front.py site {SITE}', flush=True)
    v8cov.reset()
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZC1-AC1 front', t_front, browser, base)
            section('ZC1-AC2 run', t_run, browser, base)
            section('ZC1-AC3 library', t_library, browser, base)
            section('ZC2-AC1 join', t_join, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('ZC zero uncaught page errors overall', not ERRORS, '\n'.join(ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_zc_front.json', 'w') as f:
        json.dump({'suite': 'test_zc_front', 'site': SITE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
