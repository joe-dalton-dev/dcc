#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZB on the table's /play/, /run/, /join/ and front page, with the /api/ answers
from fixtures (the static harness of tests/e2e/table/test_table_home.py: open_page, fixtures and its error log).
Covers ZB1-AC3 (every game you play in is listed), ZB2-AC1 (Bring which character? after a game code), ZB2-AC3 (Use
in a game offers only the picker), ZB2-AC4 (a wrong code logs nothing), ZB3-AC1 (DM, not GM, on screen) and ZB3-AC2
(/run/'s name field). Written from docs/SPEC.md "Workstream ZB" and the pages as they were before it (commit
ccc5501); nothing here reads the ZB build. The live-server half is tests/e2e/table/test_zb_table.py.

Usage: node build.mjs && python3 tests/e2e/table/test_zb_front.py [dist/site]
Writes reports/test_zb_front.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

As in test_table_home.py, the front page is /table/, /run/ is /table/run/ and /play/ is /table/play/ on this static
server (the Worker maps them on the table); /join/ is /join/.

Readings (where the spec leaves a detail open):
ZF1 ZB1-AC3 "every game the caller is a member of (as a player)": every /api/me party with role "player" is a
    table-party row in /play/'s player list, with its Play link (table-party-open) to /p/<id>?crawler=mine, whether
    or not /api/characters lists a placed character in it. Games the caller runs (role "gm") are not in that list.
ZF2 ZB2-AC1 "characters not yet in a game": /api/characters `unplaced` rows with no `placing` mark (a row being
    placed is neither required nor refused). join-bring is shown after POST /api/join answers 200; it holds the text
    "Bring which character?", one join-bring-pick button per such character reading "Bring <name>", and join-bring-skip
    reading "Not now". The page does not leave /play/ until one is pressed. "Opens /p/<id>?crawler=mine": the path is
    /p/<id> and the query has crawler=mine (a character=<id> parameter, as Use in a game sends today, is allowed).
    "Not now ... goes to the game as today": /p/<id> (as the join form does today).
ZF3 ZB2-AC1 "the same request Use in a game uses": POST /api/characters/<id>/placing with JSON {"partyId": <id>}.
ZF4 ZB2-AC3 the char-use form has char-use-party, char-use-go and char-use-msg, and no char-use-code (no text input
    for a code, no "Or a game code" label).
ZF5 ZB2-AC4 "gives no console error": no pageerror and no console message of type error from the page, other than
    Chromium's own network line for the 404 ("Failed to load resource: ..."), which the spec allows ("the page may
    answer a 404 as today"); the page script itself logs nothing. The wrong code is answered 404 {"error":"not_found"}.
ZF6 ZB3-AC1 "DM everywhere on screen": the visible text (body innerText) of the page holds no "GM" as a word
    (case-sensitive: \\bGM\\b). Code, testids and API fields are not read.
ZF7 ZB3-AC2 table-new-party-name's label (its <label> text or aria-label) reads "Game name"; its placeholder reads
    "e.g. Saturday crew".
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_table_home as TH  # noqa: E402  (static server harness, fixtures, open_page, ERRORS)
import serve  # noqa: E402  (on sys.path through test_table_home)
import v8cov  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

ROOT, REPORTS, SITE = TH.ROOT, TH.REPORTS, TH.SITE
FRONT, RUN, PLAY, JOIN = TH.FRONT, TH.RUN, TH.PLAY, '/join/'
ID1, ID2, ID3, U1, U2 = TH.ID1, TH.ID2, TH.ID3, TH.U1, TH.U2
JOIN_ID = 'b' * 64
GM_WORD = re.compile(r'\bGM\b')
passed, failed = [], []
ERRORS = TH.ERRORS
U4 = 'u4' + 'd' * 30
TWO_FREE = json.loads(json.dumps(TH.CHARS))
TWO_FREE['unplaced'].append({'id': U4, 'name': 'Moth Wing', 'updated': '2031-01-04 12:00:00'})
# ZC2-AC1: Bring which character? is offered only for a game the caller is in with no character of theirs yet (`open`), so the
# game the fixtures join is listed there (it was not before ZC, when any accepted code offered it)
TWO_FREE['open'].append({'partyId': JOIN_ID, 'party': 'Joined game'})
ALL_PLACED = {'unplaced': [], 'placed': TH.CHARS['placed'], 'open': []}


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


def page_errors(n0):
    """ZF5: the page's own errors since n0 (Chromium's network line for a 4xx left out); clears them."""
    out = [e for e in ERRORS[n0:] if 'Failed to load resource' not in e]
    del ERRORS[n0:]
    return out


def rows_of(p):
    return p.evaluate("""() => [...document.querySelectorAll('li[data-testid=table-party]')].map((li) => {
        const a = li.querySelector('a[data-testid=table-party-open]');
        return { id: li.getAttribute('data-party'), href: a ? a.getAttribute('href') : null, text: a ? a.textContent.trim() : null }; })""")


def path_q(url, base):
    rest = url[len(base):] if url.startswith(base) else url
    path, _, q = rest.partition('?')
    return path, dict(x.split('=', 1) for x in q.split('&') if '=' in x)


# ------------------------------------------------------------------ ZB1-AC3
def t_games(browser, base):
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb1-3')
    TH.wait_ready(p, 3, 'table-empty')
    rows = rows_of(p)
    ids = [r['id'] for r in rows]
    check('ZB1-AC3 ZF1 /play/ lists every game the caller plays in, also those holding one of their characters',
          sorted(ids) == sorted([ID1, ID2, ID3]), ids)
    for r in rows:
        check(f'ZB1-AC3 ZF1 the row for {r["id"][:4]}… has Play to /p/<id>?crawler=mine',
              r['href'] == f'/p/{r["id"]}?crawler=mine' and r['text'] == 'Play', r)
    check('ZB1-AC3 with games listed, no table-empty line', p.locator('[data-testid=table-empty]').count() == 0
          or not p.locator('[data-testid=table-empty]').first.is_visible())
    ctx.close()
    # every game holds a character of mine: still listed, no empty line
    me = {'email': 'player@example.test', 'gm': False, 'parties': [x for x in TH.CHAR_ME['parties'] if x['id'] in (ID1, ID2)]}
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb1-3-all', chars=ALL_PLACED, me=me)
    TH.wait_ready(p, 2, 'table-empty')
    ids = [r['id'] for r in rows_of(p)]
    check('ZB1-AC3 ZF1 games that each hold a character of mine are still listed', sorted(ids) == sorted([ID1, ID2]), ids)
    em = p.locator('[data-testid=table-empty]')
    check('ZB1-AC3 the empty text is not shown while the caller is in a game as a player', em.count() == 0 or not em.first.is_visible(),
          em.count() and em.first.inner_text())
    ctx.close()
    # a game the caller runs is not in the player list; with only that, the empty text shows
    me = {'email': 'gm@example.test', 'gm': True, 'parties': [{'id': ID1, 'name': 'Thursday Crawl', 'role': 'gm', 'updated': '2031-01-01 12:00:00'}]}
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb1-3-gm', chars=TH.NO_CHARS, me=me)
    TH.wait_ready(p, 0, 'table-empty')
    check('ZB1-AC3 a game the caller runs is not listed as one they play in', rows_of(p) == [], rows_of(p))
    em = p.locator('[data-testid=table-empty]')
    check('ZB1-AC3 in no game as a player: the empty text shows', em.count() >= 1 and em.first.is_visible(), em.count())
    ctx.close()
    page_errors(0)


# ------------------------------------------------------------------ ZB2-AC1
def join_with(p, code='abcdefgh'):
    form, inp, go, msg = TH.join_parts(p)
    inp.fill(code)
    go.click()
    return msg


def t_bring(browser, base):
    n0 = len(ERRORS)
    joined = (200, json.dumps({'partyId': JOIN_ID}))
    # the picker
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb2-1-pick', chars=TWO_FREE,
                                               answers={'POST /api/join': joined})
    join_with(p)
    bring = p.locator('[data-testid=join-bring]')
    shown = TH_wait(p, lambda: bring.count() and bring.first.is_visible())
    check('ZB2-AC1 ZF2 after the code is accepted, "Bring which character?" (join-bring) is shown', shown
          and 'Bring which character?' in bring.first.inner_text(), bring.count() and bring.first.inner_text())
    check('ZB2-AC1 ZF2 ... and the page has not left /play/', PLAY in p.url, p.url)
    picks = p.locator('[data-testid=join-bring] [data-testid=join-bring-pick]')
    texts = [picks.nth(i).inner_text().strip() for i in range(picks.count())]
    check('ZB2-AC1 ZF2 one join-bring-pick button per unplaced character, "Bring <name>"',
          'Bring Rook Test' in texts and 'Bring Moth Wing' in texts and all(t.startswith('Bring ') for t in texts)
          and all(picks.nth(i).evaluate('(e) => e.tagName') == 'BUTTON' for i in range(picks.count())), texts)
    check('ZB2-AC1 ZF2 no placed character is offered', not any(n in ' '.join(texts) for n in ('Placed Pat', 'Placed Quinn')), texts)
    skip = p.locator('[data-testid=join-bring-skip]')
    check('ZB2-AC1 ZF2 join-bring-skip reads "Not now"', skip.count() == 1 and skip.first.inner_text().strip() == 'Not now',
          skip.count() and skip.first.inner_text())
    ctx.close()
    # pick one: the placing request, then the game
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb2-1-go', chars=TWO_FREE, answers={
        'POST /api/join': joined, f'POST /api/characters/{U1}/placing': (200, json.dumps({'id': U1, 'partyId': JOIN_ID}))})
    join_with(p)
    pick = p.locator('[data-testid=join-bring-pick]').filter(has_text='Rook Test')
    if TH_wait(p, lambda: pick.count() and pick.first.is_visible()):
        pick.first.click()
        try:
            p.wait_for_url(re.compile(r'/p/' + JOIN_ID), timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        path, q = path_q(p.url, base)
        sent = [r for r in TH.REQS if r['key'] == f'POST /api/characters/{U1}/placing']
        try:
            body = json.loads(sent[0]['body']) if sent else None
        except ValueError:
            body = None
        check('ZB2-AC1 ZF3 picking one sends POST /api/characters/<id>/placing {"partyId": <id>} as JSON',
              len(sent) == 1 and body == {'partyId': JOIN_ID} and 'application/json' in sent[0]['ctype'], sent)
        check('ZB2-AC1 ZF2 ... then opens /p/<id>?crawler=mine', path == f'/p/{JOIN_ID}' and q.get('crawler') == 'mine', p.url)
    else:
        check('ZB2-AC1 join-bring-pick is there to press', False, p.locator('[data-testid=join-bring]').count())
    ctx.close()
    # Not now: as today
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb2-1-skip', chars=TWO_FREE, answers={'POST /api/join': joined})
    join_with(p)
    skip = p.locator('[data-testid=join-bring-skip]')
    if TH_wait(p, lambda: skip.count() and skip.first.is_visible()):
        skip.first.click()
        try:
            p.wait_for_url(re.compile(r'/p/' + JOIN_ID), timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        path, q = path_q(p.url, base)
        check('ZB2-AC1 ZF2 "Not now" goes to the game as today (/p/<id>), placing nothing',
              path == f'/p/{JOIN_ID}' and not [r for r in TH.REQS if r['key'].endswith('/placing')], (p.url, TH.REQS[-3:]))
    else:
        check('ZB2-AC1 join-bring-skip is there to press', False, None)
    ctx.close()
    # a refusal
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb2-1-ref', chars=TWO_FREE, answers={
        'POST /api/join': joined, f'POST /api/characters/{U1}/placing': (409, '{"error":"has_crawler"}')})
    join_with(p)
    pick = p.locator('[data-testid=join-bring-pick]').filter(has_text='Rook Test')
    if TH_wait(p, lambda: pick.count() and pick.first.is_visible()):
        pick.first.click()
        msg = p.locator('[data-testid=join-bring-msg]')
        # the working text ("Bringing …") shows first; wait for the answer that replaces it
        got = TH_wait(p, lambda: msg.count() and msg.first.inner_text().strip() and not msg.first.inner_text().startswith('Bringing'))
        check('ZB2-AC1 a refusal shows its reason in join-bring-msg', got and 'You already have a character in that game.' in msg.first.inner_text(),
              msg.count() and msg.first.inner_text())
        check('ZB2-AC1 ... and the page stays on /play/', PLAY in p.url and '/p/' not in p.url.replace(PLAY, ''), p.url)
    else:
        check('ZB2-AC1 join-bring-pick is there to press (refusal)', False, None)
    ctx.close()
    # nothing unplaced: as today
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb2-1-none', chars=ALL_PLACED, answers={'POST /api/join': joined})
    join_with(p)
    try:
        p.wait_for_url(re.compile(r'/p/' + JOIN_ID), timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    path, q = path_q(p.url, base)
    check('ZB2-AC1 with no unplaced characters the join goes straight to /p/<id> as today', path == f'/p/{JOIN_ID}', p.url)
    ctx.close()
    # serve.py has no /p/<id> route: its 404 for the page itself is expected
    ERRORS[n0:] = [e for e in ERRORS[n0:] if '404' not in e]
    errs = page_errors(n0)
    check('ZB2-AC1 no page error in the bring flow', not errs, errs)


def TH_wait(p, fn, timeout=5.0):
    import time
    end = time.time() + timeout
    while True:
        try:
            v = fn()
        except Exception:  # noqa: BLE001
            v = None
        if v or time.time() >= end:
            return v
        p.wait_for_timeout(100)


# ------------------------------------------------------------------ ZB2-AC3
def t_use(browser, base):
    ctx, p, resp, outside, api = TH.chars_open(browser, base, tag='zb2-3')
    form, code, party, go, msg = TH.use_form(p)
    check('ZB2-AC3 ZF4 Use in a game opens the form with the game picker (char-use-party), Use here and its message',
          form.count() == 1 and party.count() == 1 and go.count() == 1 and msg.count() == 1, [form.count(), party.count(), go.count()])
    boxes = p.locator('[data-testid=char-use-code], [data-testid=char-use-form] input[type=text]')
    t = form.first.inner_text() if form.count() else ''
    check('ZB2-AC3 ZF4 the separate game code box is gone (no char-use-code, no "Or a game code")',
          boxes.count() == 0 and 'game code' not in t.lower(), [boxes.count(), t[:200]])
    jf = TH.join_parts(p)[0]
    check('ZB2-AC3 the join form at the top of "Games you play in" is still the place to type a code', jf.count() == 1 and jf.first.is_visible())
    ctx.close()
    page_errors(0)


# ------------------------------------------------------------------ ZB2-AC4
def t_wrong_code(browser, base):
    nf = (404, '{"error":"not_found"}')
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = TH.open_page(browser, base, TH.GM_ME, tag='zb2-4-play', path=PLAY, answers={'POST /api/join': nf})
    msg = join_with(p, 'zzzzzzzz')
    TH_wait(p, lambda: 'No game has that code' in msg.inner_text())
    p.wait_for_timeout(400)
    raw = list(ERRORS[n0:])
    errs = page_errors(n0)
    check('ZB2-AC4 ZF5 /play/: a wrong code shows the not-found line', 'No game has that code' in msg.inner_text(), msg.inner_text())
    check('ZB2-AC4 ZF5 /play/: a wrong code gives no console error from the page', not errs, (errs, raw))
    ctx.close()
    n0 = len(ERRORS)
    ctx, p, resp, outside, api = TH.open_page(browser, base, TH.GM_ME, tag='zb2-4-join', path=JOIN, answers={'POST /api/join': nf})
    inp = p.locator('[data-testid=join-code-input]')
    inp.first.fill('zzzzzzzz')
    p.locator('[data-testid=join-code-go]').first.click()
    m = p.locator('[data-testid=join-code-msg]')
    TH_wait(p, lambda: 'No game has that code' in m.first.inner_text())
    p.wait_for_timeout(400)
    raw = list(ERRORS[n0:])
    errs = page_errors(n0)
    check('ZB2-AC4 ZF5 /join/: a wrong code shows the not-found line', 'No game has that code' in m.first.inner_text(), m.first.inner_text())
    check('ZB2-AC4 ZF5 /join/: a wrong code gives no console error from the page', not errs, (errs, raw))
    ctx.close()


# ------------------------------------------------------------------ ZB3-AC1, ZB3-AC2
def t_words(browser, base):
    for path, name, me, chars in ((FRONT, '/', TH.GM_ME, None), (RUN, '/run/', TH.GM_ME, None), (RUN, '/run/ (empty)', TH.GM_EMPTY_ME, None),
                                  (PLAY, '/play/', TH.CHAR_ME, TH.CHARS), (PLAY, '/play/ (empty)', TH.EMPTY_ME, None), (JOIN, '/join/', TH.GM_ME, None)):
        ctx, p, resp, outside, api = TH.open_page(browser, base, me, tag=f'zb3-1-{name}', path=path, chars=chars)
        p.wait_for_timeout(300)
        t = p.evaluate('() => document.body.innerText')
        hits = [ln.strip() for ln in t.split('\n') if GM_WORD.search(ln)]
        check(f'ZB3-AC1 ZF6 {name}: the page says DM, never GM', not hits, hits[:5])
        ctx.close()
    # /run/'s refusal line for a caller not on the list
    ctx, p, resp, outside, api = TH.open_page(browser, base, TH.GM_ME, tag='zb3-1-403', path=RUN,
                                              answers={'POST /api/parties': (403, '{"error":"forbidden"}')})
    TH.wait_ready(p, 1, 'table-dm-empty')
    b = p.locator('[data-testid=table-new-party]')
    if b.count():
        b.first.click()
        p.wait_for_timeout(600)
    t = p.evaluate('() => document.body.innerText')
    check('ZB3-AC1 ZF6 /run/: the 403 line says DM ("Only a DM can start a game.")', 'Only a DM can start a game.' in t and not GM_WORD.search(t), t[-300:])
    ctx.close()
    page_errors(0)


def t_run_name(browser, base):
    ctx, p, resp, outside, api = TH.open_page(browser, base, TH.GM_ME, tag='zb3-2', path=RUN)
    TH.wait_ready(p, 1, 'table-dm-empty')
    info = p.evaluate("""() => { const i = document.querySelector('[data-testid=table-new-party-name]'); if (!i) return null;
        return { lab: (i.labels && i.labels[0] && i.labels[0].textContent.trim()) || i.getAttribute('aria-label') || '',
                 ph: i.getAttribute('placeholder') }; }""")
    check('ZB3-AC2 ZF7 /run/\'s name field is labelled "Game name"', bool(info) and info['lab'] == 'Game name', info)
    check('ZB3-AC2 ZF7 ... with the placeholder "e.g. Saturday crew"', bool(info) and info['ph'] == 'e.g. Saturday crew', info)
    ctx.close()


def main():
    print(f'# test_zb_front.py site {SITE}', flush=True)
    v8cov.reset()
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZB1-AC3 games', t_games, browser, base)
            section('ZB2-AC1 bring', t_bring, browser, base)
            section('ZB2-AC3 use', t_use, browser, base)
            section('ZB2-AC4 wrong code', t_wrong_code, browser, base)
            section('ZB3-AC1 words', t_words, browser, base)
            section('ZB3-AC2 run name', t_run_name, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    left = [e for e in ERRORS if 'Failed to load resource' not in e]
    check('ZB zero uncaught page errors overall', not left, '\n'.join(left[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_zb_front.json', 'w') as f:
        json.dump({'suite': 'test_zb_front', 'site': SITE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
