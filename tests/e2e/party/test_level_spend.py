#!/usr/bin/env python3
"""Browser tests for SPEC Workstream U: U6-AC4..AC6 (the level banner, the level card, spending a level) and U5-AC6 (the
tracker's `tab=sheet` and `character=<id>` parameters). Two or more browser contexts against `wrangler dev -c
wrangler/demo.json`, started the way tests/e2e/party/test_party.py does (whose server and helpers this suite imports).
The tracker page is the same code on the demo and the table, so the party screens are driven on the demo party; U5-AC6's
`character=<id>` fetch and delete are answered by Playwright from a fixture (the demo has no /api/characters).

Usage: node build.mjs && python3 tests/e2e/party/test_level_spend.py
Writes reports/test_level_spend.json ({"suite","passed","failed"}) and screenshots in reports/level-spend-shots/.
Every check id starts with the AC id it covers. Exit 1 if any check failed.

Readings (where the spec leaves a detail open):
U-R1 The GM levels a crawler on the Sheet tab of its own page (lvl-reason, lvl-go), as test_kit does.
U-R2 "within 1 s" is measured from the GM's click on lvl-go to the banner being visible on the player's page.
U-R3 The banner text is matched as /Level up!\\s*N to spend/ on textContent; level-card text holds the new level and N.
U-R4 "On the same page" is: the URL path and the WebSocket (no navigation: a window marker survives).
U-R5 The character code is a golden crawler with an invented name; its import ack is the crawler appearing on the strip.
U-R6 `history.replaceState` is read as: the URL no longer has `character=` and the history length did not grow.
"""
import sys, os, re, json, atexit, subprocess, copy, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_party as TP  # noqa: E402
from test_party import T, shown, txt, wait_for, fill, tab, ID_RE  # noqa: E402
import time  # noqa: E402

ROOT = TP.ROOT
REPORTS = TP.REPORTS
SHOTS = REPORTS + '/level-spend-shots'
os.makedirs(SHOTS, exist_ok=True)
S = TP.S
passed, failed = [], []
CHAR_ID = 'chr0123456789abcdef'
CHAR_NAME = 'Quill Tester'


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
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


def selected_tab(p):
    return p.evaluate("""() => { const e = document.querySelector('[data-testid^="tab-"][aria-selected="true"]');
        return e ? e.getAttribute('data-testid').slice(4) : null; }""")


def character_code():
    golden = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
    d = copy.deepcopy(next(c['draft'] for c in golden if c['id'] == 1))
    d['n'] = CHAR_NAME
    d['no'] = '4242'
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "process.stdout.write(R.encode(d));")
    return subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(d), capture_output=True,
                          text=True, check=True).stdout


def gm_level(pA, reason='hours', n=None):
    """U-R1: level the selected crawler (Marcus) from the GM page; returns the time of the click."""
    TP.select(pA, 'Marcus')
    tab(pA, 'edit')
    T(pA, 'lvl-reason').select_option(reason)
    if n is not None:
        fill(T(pA, 'lvl-n'), n)
    T(pA, 'lvl-all').first.evaluate('e => { if (e.checked) e.click(); }') if T(pA, 'lvl-all').count() else None
    T(pA, 'lvl-go').first.click()
    # ZB4-AC4: lvl-go asks first; only lvl-confirm sends levelUp, so U-R2 times from the confirm click
    conf = T(pA, 'lvl-confirm')
    asked = wait_for(lambda: conf.count() > 0 and conf.first.is_visible(), 3, page=pA)
    check('ZB4-AC4 the party page\'s lvl-go swaps for an inline confirm (lvl-confirm, lvl-cancel)',
          asked and T(pA, 'lvl-cancel').count() > 0, (conf.count(), T(pA, 'lvl-cancel').count()))
    t0 = time.time()
    if asked:
        conf.first.click()
    return t0


def banner_text(p):
    b = T(p, 'level-banner')
    return re.sub(r'\s+', ' ', b.first.text_content() or '').strip() if b.count() else ''


def t_setup():
    base = S['base']
    A = TP.new_ctx('A')
    S['A'] = A
    pA = A.new_page()
    pA.goto(base + '/tracker/')
    T(pA, 'party-start').first.wait_for(timeout=15000)
    T(pA, 'party-start').first.click()
    pA.wait_for_url(re.compile(r'/p/' + ID_RE), timeout=15000)
    T(pA, 'party-links').first.wait_for(timeout=15000)
    inv = wait_for(lambda: TP.link_of(pA, 'link-invite', 'join'), 10, page=pA)
    if not check('U6 setup: a party with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['pA'], S['inv'] = inv['id'], pA, inv
    pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    B = TP.new_ctx('B', vp=(390, 800))
    S['B'] = B
    pB = B.new_page()
    pB.goto(inv['url'])
    pB.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    TP.wait_for(lambda: T(pB, 'claim').count() == 3, 10, page=pB)
    b = TP.claim_button(pB, 'Marcus')
    b.wait_for(timeout=10000)
    b.click()
    wait_for(lambda: T(pB, 'tab-party').count() == 0, 10, page=pB)
    S['pB'] = pB
    S['marcus'] = TP.row(pA, 'Marcus').first.get_attribute('data-id') if TP.row(pA, 'Marcus').count() else None
    TP.synced(pA, pB)


# ------------------------------------------------------------------ U6-AC4
def t_ac4():
    pA, pB = S['pA'], S['pB']
    tab(pB, 'status')
    check('U6-AC4 no level-banner while the crawler has nothing to spend', T(pB, 'level-banner').count() == 0, T(pB, 'level-banner').count())
    t0 = gm_level(pA, 'hours')
    ok = wait_for(lambda: shown(T(pB, 'level-banner')), 1.0 + max(0, 0.0), page=pB)
    dt = time.time() - t0
    check('U6-AC4 the banner appears on the player\'s Fight tab within 1 s of the GM\'s levelUp, with no reload', ok and dt <= 1.5, (ok, round(dt, 2)))
    check('U6-AC4 it reads "Level up! 1 to spend"', re.search(r'Level up!\s*1 to spend', banner_text(pB)) is not None, banner_text(pB))
    check('U6-AC4 it has level-go', shown(T(pB, 'level-go')), T(pB, 'level-go').count())
    top = pB.evaluate("""() => { const b = document.querySelector('[data-testid="level-banner"]'); const v = document.querySelector('[data-testid="view-status"]');
        if (!b || !v) return ['<missing>']; const t = b.getBoundingClientRect().top;
        return [...v.querySelectorAll('[data-testid]')].filter((x) => !b.contains(x) && !x.contains(b) && x.getClientRects().length
          && x.getBoundingClientRect().top < t - 1).map((x) => x.getAttribute('data-testid')); }""")
    check('U6-AC4 the banner is at the top of the Fight tab (nothing else starts above it)', top == [], top)
    check('U6-AC4 the player is still on Fight (no forced jump) on the same page', selected_tab(pB) == 'status' and '/p/' in pB.url, (selected_tab(pB), pB.url))
    check('U6-AC4 the GM page shows no banner', T(pA, 'level-banner').count() == 0)
    # a second grant while it waits: the count follows
    gm_level(pA, 'quest', 2)
    ok = wait_for(lambda: re.search(r'Level up!\s*3 to spend', banner_text(pB)) is not None, 3, page=pB)
    check('U6-AC4 a second grant updates the count with no reload ("3 to spend")', ok, banner_text(pB))
    S['n'] = 3
    TP.synced(pA, pB)


# ------------------------------------------------------------------ U6-AC5
def t_ac5():
    pA, pB = S['pA'], S['pB']
    pB.evaluate('() => { window.__same = 1; }')
    T(pB, 'level-go').first.click()
    wait_for(lambda: selected_tab(pB) == 'edit', 3, page=pB)
    check('U6-AC5 level-go opens the Sheet tab (tab-edit selected, view-edit shown)', selected_tab(pB) == 'edit' and shown(T(pB, 'view-edit')), selected_tab(pB))
    card = T(pB, 'level-card')
    check('U6-AC5 the Sheet tab shows level-card', shown(card), card.count())
    first = pB.evaluate("""() => { const c = document.querySelector('[data-testid="level-card"]'); const v = document.querySelector('[data-testid="view-edit"]');
        if (!c || !v) return ['<missing>']; const t = c.getBoundingClientRect().top;
        return [...v.querySelectorAll('[data-testid]')].filter((x) => !c.contains(x) && !x.contains(c) && x.getClientRects().length
          && x.getBoundingClientRect().top < t - 1).map((x) => x.getAttribute('data-testid')); }""")
    check('U6-AC5 the card is the first thing on the Sheet tab', first == [], first)
    ctext = re.sub(r'\s+', ' ', txt(card))
    check('U6-AC5 the card shows N (3) and a level number', re.search(r'\b3\b', ctext) is not None and re.search(r'(?i)level\s*\d+|\b\d{1,2}\b', ctext) is not None, ctext)
    done = T(pB, 'level-done')
    check('U6-AC5 level-done reads "Done, back to the fight"', shown(done) and re.search(r'done, back to the fight', txt(done), re.I) is not None, txt(done))
    # the GM's edit view shows the count and level-done in the Advance section, with no banner
    TP.select(pA, 'Marcus')
    tab(pA, 'edit')
    wait_for(lambda: T(pA, 'level-done').count() > 0, 5, page=pA)
    gm_done = T(pA, 'level-done')
    adv = pA.evaluate("""() => { const d = document.querySelector('[data-testid="level-done"]'); const a = document.querySelector('[data-testid="adv-session"]');
        if (!d || !a) return null; const card = a.closest('.card'); return !!card && card.contains(d); }""")
    check('U6-AC5 the GM\'s edit view shows level-done', shown(gm_done), gm_done.count())
    check('U6-AC5 ... in the Advance section', adv is True, adv)
    ge = T(pA, 'level-card')
    check('U6-AC5 ... with the count of unspent levels (3) and no banner', T(pA, 'level-banner').count() == 0 and
          re.search(r'\b3\b', re.sub(r'\s+', ' ', txt(ge) + ' ' + txt(gm_done) + ' ' + (pA.locator('[data-testid="adv-session"]').first.evaluate("e => e.closest('.card').textContent")))) is not None, txt(ge))
    # the player spends
    done.first.click()
    ok = wait_for(lambda: selected_tab(pB) == 'status' and T(pB, 'level-banner').count() == 0, 5, page=pB)
    check('U6-AC5 level-done sends levelSpend and, on its ack, shows the Fight tab (tab-status selected)', ok, (selected_tab(pB), T(pB, 'level-banner').count()))
    check('U6-AC5 ... on the same page (no navigation, same URL path, marker kept)', pB.evaluate('() => window.__same') == 1 and '/p/' in pB.url)
    check('U6-AC5 ... the banner is gone', T(pB, 'level-banner').count() == 0)
    tab(pB, 'edit')
    check('U6-AC5 ... and the level-card is gone from the Sheet tab', T(pB, 'level-card').count() == 0, T(pB, 'level-card').count())
    TP.synced(pA, pB)
    ok = wait_for(lambda: T(pA, 'level-done').count() == 0, 5, page=pA)
    check('U6-AC5 the GM page follows: nothing left to spend, no level-done', ok, T(pA, 'level-done').count())
    tab(pB, 'status')


def t_ac5_tracker():
    """The GM's local /tracker/ page (no party): count and level-done in the Advance section, no banner."""
    L = TP.new_ctx('local')
    p = L.new_page()
    p.goto(S['base'] + '/tracker/')
    T(p, 'party-start').first.wait_for(timeout=15000)
    imp = T(p, 'import-code')
    if imp.count() == 0:
        check('U6-AC5 /tracker/: a crawler can be added on this device (setup)', False, 'no import-code')
        L.close()
        return
    fill(imp, character_code())
    T(p, 'import-add').first.click()
    for _ in range(10):
        if shown(T(p, 'cw-prompt')):
            T(p, 'cw-confirm').first.click()
        else:
            break
    wait_for(lambda: p.locator('[data-testid="party-row"]').count() >= 1, 10, page=p)
    TP.select(p, 'Quill')
    tab(p, 'edit')
    T(p, 'lvl-reason').select_option('quest')
    fill(T(p, 'lvl-n'), 2)
    T(p, 'lvl-go').first.click()
    if wait_for(lambda: T(p, 'lvl-confirm').count() > 0, 2, page=p):  # ZB4-AC4 (if /tracker/ shares the confirm)
        T(p, 'lvl-confirm').first.click()
    ok = wait_for(lambda: T(p, 'level-done').count() > 0, 5, page=p)
    check('U6-AC5 /tracker/ shows level-done after a levelUp', ok, T(p, 'level-done').count())
    check('U6-AC5 /tracker/ shows no level-banner', T(p, 'level-banner').count() == 0, T(p, 'level-banner').count())
    cardtxt = p.evaluate("""() => { const d = document.querySelector('[data-testid="level-done"]'); const c = d && d.closest('.card'); return c ? c.textContent : ''; }""")
    check('U6-AC5 /tracker/ shows the count (2) beside it', re.search(r'\b2\b', cardtxt or '') is not None, cardtxt[:200])
    if T(p, 'level-done').count():
        T(p, 'level-done').first.click()
        ok = wait_for(lambda: T(p, 'level-done').count() == 0, 5, page=p)
        check('U6-AC5 /tracker/ level-done spends the levels (the control goes away)', ok, T(p, 'level-done').count())
    L.close()


# ------------------------------------------------------------------ U6-AC6 style
def box(loc):
    b = loc.first.bounding_box()
    return (b['width'], b['height']) if b else None


def t_ac6():
    pA, pB = S['pA'], S['pB']
    gm_level(pA, 'quest', 2)
    wait_for(lambda: shown(T(pB, 'level-banner')), 5, page=pB)
    state = S['B'].storage_state()
    pid, base = S['pid'], S['base']
    for vp in ((390, 800), (1200, 900)):
        for scheme in ('light', 'dark'):
            tag = f'{vp[0]} {scheme}'
            C = TP.new_ctx(f'u6-{vp[0]}-{scheme}', vp=vp, scheme=scheme, state=state)
            p = C.new_page()
            p.goto(f'{base}/p/{pid}')
            p.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
            TP.synced(p)
            wait_for(lambda: shown(T(p, 'level-banner')), 5, page=p)
            check(f'U6-AC6 the banner shows on a reloaded page ({tag})', shown(T(p, 'level-banner')), T(p, 'level-banner').count())
            for what, tid in (('banner', 'level-go'),):
                sz = box(T(p, tid))
                check(f'U6-AC6 {tid} is at least 44 px tall ({tag})', sz is not None and sz[1] >= 43.5, sz)
            v = TP.axe(p)
            check(f'U6-AC6 axe-core: the Fight tab with the banner has no violations ({tag})', not v, '; '.join(v)[:700])
            if vp[0] == 390:
                sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
                check(f'U6-AC6 no sideways scroll on Fight with the banner at 390 px ({scheme})', sw[0] <= sw[1] + 1, sw)
            p.screenshot(path=f'{SHOTS}/banner-{vp[0]}-{scheme}.png', full_page=True)
            T(p, 'level-go').first.click()
            wait_for(lambda: shown(T(p, 'level-card')), 5, page=p)
            sz = box(T(p, 'level-done'))
            check(f'U6-AC6 level-done is at least 44 px tall ({tag})', sz is not None and sz[1] >= 43.5, sz)
            v = TP.axe(p)
            check(f'U6-AC6 axe-core: the Sheet tab with the level card has no violations ({tag})', not v, '; '.join(v)[:700])
            if vp[0] == 390:
                sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
                check(f'U6-AC6 no sideways scroll on the level card at 390 px ({scheme})', sw[0] <= sw[1] + 1, sw)
            p.screenshot(path=f'{SHOTS}/card-{vp[0]}-{scheme}.png', full_page=True)
            C.close()
    # leave nothing owing
    tab(pB, 'status')
    if shown(T(pB, 'level-go')):
        T(pB, 'level-go').first.click()
        T(pB, 'level-done').first.click()


# ------------------------------------------------------------------ U5-AC6
def t_u5_sheet():
    state = S['B'].storage_state()
    pid, base = S['pid'], S['base']
    C = TP.new_ctx('u5-sheet', vp=(390, 800), state=state)
    p = C.new_page()
    p.goto(f'{base}/p/{pid}?crawler=mine&tab=sheet')
    p.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
    TP.synced(p)
    ok = wait_for(lambda: selected_tab(p) == 'edit', 5, page=p)
    check('U5-AC6 ?crawler=mine&tab=sheet opens the player\'s own crawler on the Sheet tab (tab-edit selected)', ok and shown(T(p, 'view-edit')), selected_tab(p))
    mine = p.evaluate("""() => { const e = document.querySelector('[data-testid="party-strip-item"][aria-current="true"]'); return e ? e.getAttribute('data-id') : null; }""")
    check('U5-AC6 ... and it is the player\'s own crawler (Marcus)', mine == S['marcus'], (mine, S['marcus']))
    tab(p, 'status')
    p.wait_for_timeout(600)
    check('U5-AC6 the parameter acts once: going to Fight stays on Fight', selected_tab(p) == 'status', selected_tab(p))
    C.close()
    C = TP.new_ctx('u5-nosheet', vp=(390, 800), state=state)
    p = C.new_page()
    p.goto(f'{base}/p/{pid}?crawler=mine')
    p.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
    TP.synced(p)
    check('U5-AC6 without tab=sheet the page opens on Fight as before', selected_tab(p) == 'status', selected_tab(p))
    C.close()


def route_characters(page, code, calls, delete_status=204, get_status=200, placing=None):
    """`placing` (S2): the row's placing party, as GET /api/characters/<id> now returns it (null or a party id)."""
    def h(r):
        m = r.request.method
        calls.append(m)
        if m == 'GET':
            r.fulfill(status=get_status, content_type='application/json',
                      body=json.dumps({'id': CHAR_ID, 'name': CHAR_NAME, 'code': code, 'placing': placing}),
                      headers={'cache-control': 'no-store'})
        elif m == 'DELETE':
            r.fulfill(status=delete_status, body='')
        else:
            r.fulfill(status=405, body='')
    page.route(re.compile(r'/api/characters/' + CHAR_ID + r'$'), h)


def t_u5_character():
    code = character_code()
    base, inv = S['base'], S['inv']
    # a player with no crawler of their own in that game
    C = TP.new_ctx('u5-char', vp=(390, 800))
    p = C.new_page()
    calls = []
    route_characters(p, code, calls, placing=inv['id'])
    frames = []
    p.on('websocket', lambda ws: ws.on('framesent', lambda f: frames.append(f if isinstance(f, str) else f.decode('utf8', 'replace') if isinstance(f, bytes) else str(f))))
    url = f'{base}/p/{inv["id"]}?crawler=mine&character={CHAR_ID}#join={inv["secret"]}'
    p.goto(url)
    ok = wait_for(lambda: 'DELETE' in calls, 15, page=p)
    check('U5-AC6 character=<id> fetches the code (GET /api/characters/<id>) first', calls[:1] == ['GET'], calls)
    check('U5-AC6 ... runs the import op once with the code (a WebSocket op frame of type import)',
          sum(1 for f in frames if '"import"' in f) == 1, [f[:80] for f in frames][:6])
    check('U5-AC6 ... and DELETEs the row on the ack, once', ok and calls.count('DELETE') == 1, calls)
    check('U5-AC6 ... the crawler is in the party and the player is on Fight',
          wait_for(lambda: p.locator('[data-testid="party-strip-item"]').filter(has_text='Quill').count() == 1, 10, page=p)
          and selected_tab(p) == 'status', (selected_tab(p), calls))
    check('U5-AC6 ... then the character parameter is dropped from the URL (history.replaceState)', 'character=' not in p.url, p.url)
    check('U5-AC6 ... without a reload: the GET ran once', calls.count('GET') == 1, calls)
    C.close()
    # a player who already has a crawler there
    state = S['B'].storage_state()
    C = TP.new_ctx('u5-have', vp=(390, 800), state=state)
    p = C.new_page()
    calls2 = []
    route_characters(p, code, calls2, placing=S['pid'])
    frames2 = []
    p.on('websocket', lambda ws: ws.on('framesent', lambda f: frames2.append(str(f))))
    p.goto(f'{base}/p/{S["pid"]}?crawler=mine&character={CHAR_ID}')
    ok = wait_for(lambda: re.search(r'You already have a character in that game\.', p.content()) is not None, 15, page=p)
    check('U5-AC6 a player who already has a crawler sees "You already have a character in that game."', ok, '')
    p.wait_for_timeout(500)
    check('U5-AC6 ... the row is kept (no DELETE) and no import op is sent', 'DELETE' not in calls2 and not any('"import"' in f for f in frames2), (calls2, [f[:60] for f in frames2][:5]))
    C.close()
    # S2: the row is placed in a different game, or in none: no import, no DELETE, a message
    for label, plc in (('another game', 'f' * 64), ('no game', None)):
        C = TP.new_ctx('u5-s2', vp=(390, 800))
        p = C.new_page()
        calls3, frames3 = [], []
        route_characters(p, code, calls3, placing=plc)
        p.on('websocket', lambda ws: ws.on('framesent', lambda f: frames3.append(str(f))))
        p.goto(f'{base}/p/{inv["id"]}?crawler=mine&character={CHAR_ID}#join={inv["secret"]}')
        ok = wait_for(lambda: 'GET' in calls3, 15, page=p)
        p.wait_for_timeout(1500)
        msg = p.locator('[data-testid=char-msg]')
        shown_msg = (msg.first.inner_text().strip() if msg.count() else '')
        check(f'U5-AC6 S2 a character placed in {label} makes no import and no DELETE',
              ok and 'DELETE' not in calls3 and not any('"import"' in f for f in frames3), (calls3, [f[:60] for f in frames3][:5]))
        check(f'U5-AC6 S2 ... and the page shows a message ({label})', shown_msg != '' or 'character' in p.content().lower(), shown_msg)
        check(f'U5-AC6 S2 ... and no crawler named {CHAR_NAME.split()[0]} joins the strip ({label})',
              p.locator('[data-testid="party-strip-item"]').filter(has_text='Quill').count() == 0)
        C.close()
    # S3: the DELETE after the import fails: a message with "still", and one retry
    C = TP.new_ctx('u5-s3', vp=(390, 800))
    p = C.new_page()
    calls4 = []
    route_characters(p, code, calls4, delete_status=500, placing=inv['id'])
    p.goto(f'{base}/p/{inv["id"]}?crawler=mine&character={CHAR_ID}#join={inv["secret"]}')
    wait_for(lambda: calls4.count('DELETE') >= 2, 15, page=p)
    p.wait_for_timeout(1500)
    check('U5-AC6 S3 a failed DELETE is retried once (two DELETEs in all)', calls4.count('DELETE') == 2, calls4)
    check('U5-AC6 S3 ... and the page says the character is "still" listed',
          wait_for(lambda: re.search(r'\bstill\b', p.locator('body').inner_text(), re.I) is not None, 5, page=p),
          p.locator('body').inner_text()[:300])
    # lead: the party already holds a Quill from the U5-AC6 check above (another seat), so this import makes two
    check('U5-AC6 S3 ... the crawler did come in (the import is not undone)',
          p.locator('[data-testid="party-strip-item"]').filter(has_text='Quill').count() >= 1
          and 'You already have' not in p.locator('body').inner_text(),
          p.locator('[data-testid="party-strip-item"]').filter(has_text='Quill').count())
    C.close()


def t_u8_gm_character():
    """U8-AC5: `character=<id>` also runs for a GM: the import goes out with own: true, the row is deleted on the ack, the
    parameter is dropped; the GM view stays (every crawler on the strip); a GM who already owns one keeps the row."""
    code = character_code()
    base, pid = S['base'], S['pid']
    state = S['A'].storage_state()
    C = TP.new_ctx('u8-gm-char', vp=(1200, 900), state=state)
    p = C.new_page()
    calls, frames = [], []
    route_characters(p, code, calls, placing=pid)
    p.on('websocket', lambda ws: ws.on('framesent', lambda f: frames.append(f if isinstance(f, str) else f.decode('utf8', 'replace') if isinstance(f, bytes) else str(f))))
    p.goto(f'{base}/p/{pid}?crawler=mine&character={CHAR_ID}')
    ok = wait_for(lambda: 'DELETE' in calls, 15, page=p)
    imports = [f for f in frames if '"import"' in f]
    check('U8-AC5 a GM with character=<id> fetches the code (GET /api/characters/<id>) first', calls[:1] == ['GET'], calls)
    check('U8-AC5 ... runs the import op once', len(imports) == 1, [f[:80] for f in frames][:6])
    own = False
    try:
        m = json.loads(imports[0]) if imports else {}
        own = (m.get('op') or {}).get('own') is True and len((m.get('op') or {}).get('codes') or []) == 1 and 'replace' not in (m.get('op') or {})
    except ValueError:
        pass
    check('U8-AC5 ... the op carries own: true with exactly one code and no replace', own, imports[:1])
    check('U8-AC5 ... and DELETEs the row on the ack, once', ok and calls.count('DELETE') == 1, calls)
    # the GM view has no player strip: the crawlers are the party rows on the GM's Party tab
    p.locator('[data-testid="tab-party"]').first.click(timeout=15000)
    check('U8-AC5 ... the crawler is in the party', wait_for(lambda: p.locator('[data-testid="party-row"]').filter(has_text='Quill').count() >= 1, 10, page=p), '')
    check('U8-AC5 ... then the character parameter is dropped from the URL', 'character=' not in p.url, p.url)
    check('U8-AC5 ... the GM view stays: the other crawlers are still in the party rows,',
          p.locator('[data-testid="party-row"]').filter(has_text='Marcus').count() >= 1
          and p.locator('[data-testid="party-row"]').filter(has_text='Dana').count() >= 1, '')
    # crawler=mine for a GM who owns a crawler: the GM view stays, every crawler stays editable
    p.goto(f'{base}/p/{pid}?crawler=mine')
    # crawler=mine selects the GM's own crawler (its Status tab); the party rows are on the GM's Party tab
    p.locator('[data-testid="tab-party"]').first.click(timeout=15000)
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    p.wait_for_timeout(500)
    check('U8-AC5 crawler=mine for a GM who owns one keeps the GM view: the party rows of every crawler are present',
          p.locator('[data-testid="party-row"]').count() >= 4, p.locator('[data-testid="party-row"]').count())
    check('U8-AC5 ... and the GM-only links stay', T(p, 'party-links').count() >= 1, T(p, 'party-links').count())
    # a second character= for a GM who owns one: kept, no second import, the message of a player
    calls2, frames2 = [], []
    p2 = C.new_page()
    route_characters(p2, code, calls2, placing=pid)
    p2.on('websocket', lambda ws: ws.on('framesent', lambda f: frames2.append(str(f))))
    p2.goto(f'{base}/p/{pid}?crawler=mine&character={CHAR_ID}')
    shown_msg = wait_for(lambda: re.search(r'You already have a character in that game\.', p2.content()) is not None, 15, page=p2)
    p2.wait_for_timeout(500)
    check('U8-AC5 a GM who already owns a crawler sees "You already have a character in that game."', shown_msg, '')
    check('U8-AC5 ... the row is kept (no DELETE) and no import op is sent',
          'DELETE' not in calls2 and not any('"import"' in f for f in frames2), (calls2, [f[:60] for f in frames2][:5]))
    C.close()


def main():
    print('# test_level_spend.py (SPEC U6, U5-AC6) against wrangler dev, demo config', flush=True)
    if not check('U6 dist/site is built (node build.mjs)', os.path.isfile(TP.SITE + '/tracker/index.html'), TP.SITE):
        return finish()
    server = TP.Server()
    server.log.close()
    server.log = open(REPORTS + '/level-spend-wrangler.log', 'w')
    atexit.register(server.cleanup)
    try:
        server.start()
    except Exception as e:  # noqa: BLE001
        check('U6 wrangler dev starts with the demo config', False, e)
        server.cleanup()
        return finish()
    S['base'] = server.base
    print(f'# server {server.base}', flush=True)
    try:
        with TP.sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('U6 setup', t_setup)
            if 'pB' in S:
                section('U6-AC4', t_ac4)
                section('U6-AC5', t_ac5)
                section('U6-AC5 tracker', t_ac5_tracker)
                section('U6-AC6', t_ac6)
                section('U5-AC6 sheet', t_u5_sheet)
                section('U5-AC6 character', t_u5_character)
                section('U8-AC5 GM character', t_u8_gm_character)
            S['browser'].close()
        check('U6-AC6 zero CSP violations during the whole run', not TP.CSP_VIOLATIONS, TP.CSP_VIOLATIONS[:10])
        check('U6-AC6 nothing requested from another origin', not TP.OUTSIDE, sorted(set(TP.OUTSIDE))[:10])
        check('U6 zero console errors and page errors', not TP.ERRORS, '\n'.join(TP.ERRORS[:20]))
    finally:
        server.cleanup()
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_level_spend.json', 'w') as f:
        json.dump({'suite': 'test_level_spend', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
