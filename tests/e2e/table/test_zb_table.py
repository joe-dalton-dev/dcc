#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZB on the live table app (wrangler dev with the board-table test config and a
test Access setup; tests/support/vcommon.py starts it), signed in as a DM, a second DM and three players. Covers the
table halves of ZB1-AC1 (no DM link card, a failed reset keeps the game open), ZB1-AC4 (the 404 page, in the
browser), ZB1-AC5 (a player on /b/<id>), ZB1-AC6 (/tracker/ for a non-DM), ZB2-AC2 (Bring <name> on the join
screen), ZB2-AC4 (a wrong code logs nothing, live), ZB3-AC1 (DM on screen, the library h1), ZB3-AC3 (Invite links),
ZB3-AC4 (the party page header), ZB4-AC1 (no Combat, loot or invite fold on /p/<id>), ZB4-AC2 (the board strip is the
game code only), ZB4-AC3 (no samples offered to a player with characters to bring), ZB4-AC7 (the library's Start
fight asks which game), ZB5-AC3 (join-play-link contrast in dark mode) and ZB5-AC6 (the library brand). The worker
half of ZB1-AC4 and ZB3-AC2 is tests/workers/h2/zb-table.test.mjs; the static fixtures are test_zb_front.py.
Written from docs/SPEC.md "Workstream ZB" and the code as it was before it (commit ccc5501); nothing here reads the
ZB build.

Usage: node build.mjs && python3 tests/e2e/table/test_zb_table.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_zb_table.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh globs tests/e2e/table/test_*.py with a dist/<page>.html argument; this suite ignores it (it starts
its own server).

Readings (where the spec leaves a detail open):
ZT1 ZB1-AC1 "no GM link": none of link-gm, link-gm-copy, link-gm-hidden, link-reset-gm is in the page, and the
    party-links card's text has no "GM link", "DM link" or "Anyone with the GM link runs the party". The failed reset
    is the card's New invite link (link-reset-invite), its POST answered 404 and then 500 by page.route: no
    party-missing notice, the tabs stay, and link-msg (data-kind error) shows inside party-links.
ZT2 ZB1-AC4 the browser half: /zb-nothing-here answers 404; a heading reads "Page not found"; notfound-home is shown,
    reads "Back to the front page" and a click lands on /; the fan-notice footer is shown.
ZT3 ZB1-AC5 "only the notice": board-gm-only and board-player-link are shown; party-name, conn-state and
    board-tracker are not shown (absent or hidden).
ZT4 ZB1-AC6 "no loot card": no visible kit-panel on any tab of /tracker/; "no library error": the visible text never
    holds "Couldn't read your library".
ZT5 ZB2-AC2 the player Ann has one saved character, Juno (POST /api/characters with a builder DCC5 code from
    tests/support/h5_join.py). Her join screen lists join-bring-pick "Bring Juno"; pressing it leaves the join screen
    and Juno is hers (the h1 app-title reads Juno or Crawler Juno). Bea has no character: no join-bring-pick, join-play-link stays.
ZT6 ZB3-AC1 "DM everywhere on screen": body innerText holds no "GM" as a word (case-sensitive), on each page as first
    shown. lib-title reads exactly "DM library".
ZT7 ZB3-AC3 the party-links card's heading (h2/h3) reads "Invite links".
ZT8 ZB3-AC4 app-title for the DM, on the Party and Fight (status) tabs, is the game's name (/api/me); the selected
    crawler's name (__dccTracker.current(), " (sample)" dropped) is in the header outside the h1. An unclaimed player
    (Bea) sees the game's name too. Claimed (Ann): app-title is the crawler's name as today ("Juno" or "Crawler
    Juno") and party-role reads exactly "Player".
ZT9 ZB4-AC1 on every DM tab of /p/<id>: no combat-open, combat-board, kit-panel or invite-strip; run-on-board is an
    <a> reading "DM board" (ZE1-AC1; was "Run the fight on the DM board") with href /b/<id>, inside dm-bar.
ZT10 ZB4-AC2 as changed by ZE: the board has no strip (board-invite absent, ZE3-AC3); the header's dm-bar has
    board-party-code-copy holding board-party-code; board-party-code-reset is in the Members and links panel (ZE4-AC4);
    no board-invite-link, board-invite-copy or board-invite-new anywhere; the members panel keeps invite-reset.
ZT11 ZB4-AC7 the DM runs two games. With dcc.combat.tracker = /b/<second>, enc-start shows lib-fight-game (a <select>
    of party ids, or radio inputs whose values are party ids) listing both games by name, the second chosen, and
    lib-fight-go; nothing navigates before lib-fight-go, which opens /b/<chosen>. A second DM (on the list) who runs
    one game goes straight to that game's board with nothing recorded.
ZT12 ZB5-AC3 contrast: join-play-link's computed colour against the first non-transparent background behind it, in a
    dark-scheme context, is at least 4.5:1 (WCAG relative luminance).
ZT13 ZB5-AC6 the library header holds [data-testid=brand] reading "Crawler Tools", shown; store-mode is not shown and
    no shown header element reads exactly "Table".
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

R = V.Suite('test_zb_table')
check, section, T, S = R.check, R.section, V.T, R.S
GM = 'gm@example.test'
GM2 = 'gm2@example.test'
ANN = 'ann@example.test'   # a player with a saved character
BEA = 'bea@example.test'   # a player with none
OUT = 'out@example.test'   # signed in, in no game, not on the DM list
EMAILS = [GM, GM2, ANN, BEA, OUT]
GM_WORD = re.compile(r'\bGM\b')
MON = {'v': 1, 'name': 'Brass Drone', 'where': 'Test Hall', 'kind': 'mob', 'size': 3, 'type': 'Construct',
       'level': 2, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
       'evade': {'n': 9, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
       'stats': {'STR': 2, 'INT': 1, 'CON': 2, 'DEX': 3, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
       'attacks': [{'name': 'Zap', 'hit': {'n': 4, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Shock',
                    'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
       'special': [], 'loot': 'Brass bits'}
ENC = {'v': 1, 'name': 'ZB Fight', 'floor': 1, 'threat': 'weak', 'status': 'ready', 'entries': [{'monsterId': '', 'count': 1}], 'notes': ''}
CONTRAST = """(el) => {
  const rgb = (s) => { const m = String(s).match(/rgba?\\(([^)]+)\\)/); if (!m) return null;
    const v = m[1].split(',').map((x) => parseFloat(x)); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
  const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const fg = rgb(getComputedStyle(el).color);
  let bg = null;
  for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) { bg = c; break; } }
  if (!bg) bg = rgb(getComputedStyle(document.documentElement).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  const a = lum(fg), b = lum(bg);
  return { fg: getComputedStyle(el).color, bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }; }"""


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


def ctx_for(b, email, tag, vp=(1200, 900), scheme='light'):
    return V.new_ctx(R, b, S['base'], tag, vp=vp, scheme=scheme, token=S['tokens'][email])


def board_ready(p):
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)


def party_ready(p):
    V.wait_for(lambda: p.locator('[data-testid^="tab-"]').count() >= 1 or V.shown(T(p, 'join-screen')), 15, page=p)
    p.wait_for_timeout(400)


def tab(p, name):
    t = T(p, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        try:
            t.first.click(timeout=5000)
        except Exception:  # noqa: BLE001  (a tab that cannot be pressed is skipped; the checks read what is shown)
            return
        p.wait_for_timeout(250)


def answer_with(status):
    return lambda route: route.fulfill(status=status, content_type='application/json', body=json.dumps({'error': 'x'}))


def tabs_of(p):
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid^="tab-"]')].filter((e) => e.getClientRects().length > 0)
        .map((e) => e.getAttribute('data-testid').slice(4))""")


def gm_hits(p):
    t = p.evaluate('() => document.body.innerText')
    return [ln.strip() for ln in t.split('\n') if GM_WORD.search(ln)][:6]


# ------------------------------------------------------------------ setup
def t_setup(b):
    base = S['base']
    G = ctx_for(b, GM, 'gm')
    S['G'] = G
    h = G.new_page()
    h.goto(base + '/run/')
    T(h, 'table-new-party-name').first.wait_for(timeout=15000)
    T(h, 'table-new-party-name').first.fill('ZB Main')
    with h.expect_navigation(timeout=15000):
        T(h, 'table-new-party').first.click()
    m = re.search(r'/b/(' + V.ID_RE + r')$', h.url)
    if not check('ZB setup: the DM starts "ZB Main" on /run/ and lands on /b/<id>', m, h.url):
        raise RuntimeError('no party')
    S['pid'] = m.group(1)
    S['name'] = 'ZB Main'
    r = api(h, 'POST', '/api/parties', json.dumps({'name': 'ZB Second'}))
    check('ZB setup: the DM starts a second game "ZB Second"', r[0] == 201 and r[1] and r[1].get('partyId'), r)
    S['pid2'] = (r[1] or {}).get('partyId')
    for email in (ANN, BEA):
        r = api(h, 'POST', f'/api/parties/{S["pid"]}/members', json.dumps({'email': email}))
        check(f'ZB setup: the DM adds {email} to ZB Main', r[0] in (200, 201), r)
    h.close()
    A = ctx_for(b, ANN, 'ann', vp=(390, 800))
    S['A'] = A
    a = A.new_page()
    settle(a, base + '/play/', 200)
    code = H5.make_codes()['Juno']
    r = api(a, 'POST', '/api/characters', json.dumps({'code': code}))
    check('ZB setup: Ann saves one character, Juno (POST /api/characters)', r[0] == 201, r)
    a.close()
    S['B'] = ctx_for(b, BEA, 'bea', vp=(390, 800))


# ------------------------------------------------------------------ ZB1-AC1, ZB3-AC3, ZB3-AC4, ZB4-AC1 on the DM's /p/<id>
def t_gm_party(b):
    base, pid, G = S['base'], S['pid'], S['G']
    p = G.new_page()
    settle(p, f'{base}/p/{pid}')
    party_ready(p)
    tab(p, 'party')
    T(p, 'party-links').first.wait_for(timeout=15000)
    gone = {t: T(p, t).count() for t in ('link-gm', 'link-gm-copy', 'link-gm-hidden', 'link-reset-gm')}
    check('ZB1-AC1 ZT1 the DM\'s Party tab shows no DM link and no "New GM link" (link-gm*, link-reset-gm absent)',
          not any(gone.values()), gone)
    card = V.txt(T(p, 'party-links'))
    check('ZB1-AC1 ZT1 ... and not the line "Anyone with the GM link runs the party"',
          'Anyone with the GM link' not in card and 'GM link' not in card and 'DM link' not in card, card[:300])
    head = T(p, 'party-links').first.locator('h2, h3').first
    check('ZB3-AC3 ZT7 the Party tab card reads "Invite links" (was "Party links")',
          T(p, 'party-links').first.locator('h2, h3').count() and head.inner_text().strip() == 'Invite links', card[:80])
    # ZB3-AC4 the header
    title = V.txt(T(p, 'app-title'))
    check('ZB3-AC4 ZT8 DM, Party tab: the <h1> (app-title) is the game\'s name', title == S['name'], title)
    tab(p, 'status')
    cur = p.evaluate('() => window.__dccTracker && window.__dccTracker.current()')
    nm = re.sub(r' \(sample\)$', '', ((cur or {}).get('identity') or {}).get('name') or '')
    title = V.txt(T(p, 'app-title'))
    out_h1 = p.evaluate("""() => { const h = document.getElementById('hdr') || document.querySelector('header'); if (!h) return '';
        const c = h.cloneNode(true); c.querySelectorAll('h1').forEach((x) => x.remove()); return c.innerText || c.textContent; }""")
    check('ZB3-AC4 ZT8 DM, Fight tab: app-title is still the game\'s name', title == S['name'], title)
    check('ZB3-AC4 ZT8 ... and the selected crawler\'s name is on the sub-line', bool(nm) and nm in out_h1, (nm, out_h1[:300]))
    # ZB4-AC1 on every tab
    for t in tabs_of(p):
        tab(p, t)
        p.wait_for_timeout(200)
        left = {x: T(p, x).count() for x in ('combat-open', 'combat-board', 'kit-panel', 'invite-strip') if T(p, x).count()}
        check(f'ZB4-AC1 ZT9 table /p/<id> ({t} tab): no Combat button or overlay, no loot panel, no invite fold', not left, left)
        lk = T(p, 'run-on-board')
        st = lk.first.evaluate("(e) => ({ tag: e.tagName, text: e.textContent.trim(), href: e.getAttribute('href') })") if lk.count() else None
        if t in ('party', 'status'):
            check(f'ZE1-AC1 ZB4-AC1 ZT9 ({t} tab): run-on-board reads "DM board" and goes to /b/<id>',
                  st == {'tag': 'A', 'text': 'DM board', 'href': f'/b/{pid}'} and V.shown(lk), st)
            check(f'ZE1-AC1 ZT9 ({t} tab): run-on-board is in the header\'s dm-bar',
                  p.locator('[data-testid="dm-bar"] [data-testid="run-on-board"]').count() == 1, None)
    # ZB1-AC1 a failed reset keeps the game open
    tab(p, 'party')
    for status in (404, 500):
        settle(p, f'{base}/p/{pid}')
        party_ready(p)
        tab(p, 'party')
        p.route(re.compile(rf'.*/api/parties/{pid}/links/invite$'), answer_with(status))
        btn = p.locator('[data-testid="party-links"] [data-testid="link-reset-invite"]')
        if not check(f'ZB1-AC1 ZT1 link-reset-invite is there to press ({status})', V.shown(btn), btn.count()):
            break
        btn.first.click()
        msg = p.locator('[data-testid="party-links"] [data-testid="link-msg"]')
        V.wait_for(lambda: V.shown(msg) or V.shown(T(p, 'party-missing')), 6, page=p)
        p.wait_for_timeout(300)
        check(f'ZB1-AC1 ZT1 a failed reset ({status}) never shows "This game is gone"',
              not V.shown(T(p, 'party-missing')) and 'This game is gone' not in p.inner_text('body'), V.txt(T(p, 'party-missing')))
        check(f'ZB1-AC1 ZT1 ... it shows an error line in the card and the game stays open ({status})',
              V.shown(msg) and msg.first.get_attribute('data-kind') == 'error' and len(tabs_of(p)) >= 4, (V.txt(msg), tabs_of(p)))
        p.unroute(re.compile(rf'.*/api/parties/{pid}/links/invite$'))
    p.close()


# ------------------------------------------------------------------ ZB4-AC2 the board's game code (ZE: header button, New code in the panel)
def t_board(b):
    base, pid, G = S['base'], S['pid'], S['G']
    p = G.new_page()
    p.goto(f'{base}/b/{pid}')
    board_ready(p)
    V.wait_for(lambda: V.shown(T(p, 'board-party-code')), 10, page=p)
    check('ZE3-AC3 ZT10 the table board has no gold invite strip (board-invite absent)', T(p, 'board-invite').count() == 0, T(p, 'board-invite').count())
    have = {t: p.locator(f'[data-testid="dm-bar"] [data-testid="{t}"]').count() == 1 and V.shown(T(p, t)) for t in ('board-party-code', 'board-party-code-copy')}
    check('ZE1-AC1 ZB4-AC2 ZT10 the header\'s dm-bar shows the game code button (board-party-code-copy holding board-party-code)', all(have.values()), have)
    rs = p.locator('[data-testid="board-panel"][data-panel="members"] [data-testid="board-party-code-reset"]')
    check('ZE4-AC4 ZB4-AC2 ZT10 New code (board-party-code-reset) is in the Members and links panel', rs.count() == 1 and V.shown(rs), rs.count())
    left = {t: T(p, t).count() for t in ('board-invite-link', 'board-invite-copy', 'board-invite-new') if T(p, t).count()}
    check('ZB4-AC2 ZT10 ... and no board invite link, its copy or "New invite link"', not left, left)
    check('ZB4-AC2 ZT10 invite links stay in the Members and links panel (invite-reset)', T(p, 'invite-reset').count() == 1, T(p, 'invite-reset').count())
    hits = gm_hits(p)
    check('ZB3-AC1 ZT6 table /b/<id> (DM): the page says DM, never GM', not hits, hits)
    made = p.evaluate("""async ([mon, e]) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); if (!a.ok) return { err: a }; e.entries[0].monsterId = a.value.id;
        const x = await L.encounters.create(e); return { enc: x.ok && x.value.id }; }""", [MON, ENC])
    S['enc'] = made and made.get('enc')
    check('ZB4-AC7 setup: an encounter saved in the DM\'s table library', S['enc'], made)
    p.close()


# ------------------------------------------------------------------ ZB3-AC1 words, ZB5-AC6 library header
def t_words(b):
    base, pid, G = S['base'], S['pid'], S['G']
    for path in ('/', '/run/', '/play/', '/join/', '/library/', f'/p/{pid}', '/tracker/', '/builder/'):
        p = G.new_page()
        settle(p, base + path)
        hits = gm_hits(p)
        check(f'ZB3-AC1 ZT6 table {path.replace(pid, "<id>")} (DM): the page says DM, never GM', not hits, hits)
        if path == '/library/':
            check('ZB3-AC1 ZT6 the library\'s <h1> reads "DM library"', V.txt(T(p, 'lib-title')) == 'DM library', V.txt(T(p, 'lib-title')))
            br = p.locator('header [data-testid="brand"]')
            check('ZB5-AC6 ZT13 the library header carries the brand "Crawler Tools"', V.shown(br) and V.txt(br) == 'Crawler Tools', br.count())
            chip = p.evaluate("""() => { const h = document.querySelector('header'); if (!h) return null;
                const sm = document.querySelector('[data-testid="store-mode"]');
                return { storeMode: !!sm && sm.getClientRects().length > 0,
                         table: [...h.querySelectorAll('*')].filter((e) => e.getClientRects().length > 0 && e.textContent.trim() === 'Table').length }; }""")
            check('ZB5-AC6 ZT13 the "Table" chip is gone', chip and not chip['storeMode'] and chip['table'] == 0, chip)
        p.close()


# ------------------------------------------------------------------ ZB1-AC4 the 404 page in the browser
def t_notfound(b):
    base, G = S['base'], S['G']
    p = G.new_page()
    resp = settle(p, base + '/zb-nothing-here', 300)
    check('ZB1-AC4 ZT2 an unknown path answers 404', resp is not None and resp.status == 404, resp and resp.status)
    heads = p.evaluate("() => [...document.querySelectorAll('h1, h2')].map((h) => h.textContent.trim())")
    check('ZB1-AC4 ZT2 the page says "Page not found"', 'Page not found' in heads, heads)
    check('ZB1-AC4 ZT2 the fan notice is shown', V.shown(T(p, 'fan-notice')) and len(V.txt(T(p, 'fan-notice'))) > 20, V.txt(T(p, 'fan-notice'))[:100])
    home = T(p, 'notfound-home')
    if check('ZB1-AC4 ZT2 notfound-home reads "Back to the front page"', V.shown(home) and V.txt(home) == 'Back to the front page', V.txt(home)):
        with p.expect_navigation(timeout=10000):
            home.first.click()
        check('ZB1-AC4 ZT2 ... and goes to /', urlpath(p.url) == '/', p.url)
    p.close()


# ------------------------------------------------------------------ ZB2-AC2, ZB4-AC3, ZB3-AC4, ZB5-AC3 the join screen
def t_join(b):
    base, pid = S['base'], S['pid']
    B = S['B']
    q = B.new_page()
    settle(q, f'{base}/p/{pid}')
    js = T(q, 'join-screen')
    if check('ZB2-AC2 setup: Bea (no character) sees the join screen', V.wait_for(lambda: V.shown(js), 15, page=q)):
        check('ZB2-AC2 ZT5 with no character to bring, no join-bring-pick and join-play-link stays',
              js.first.locator('[data-testid="join-bring-pick"]').count() == 0 and V.shown(js.first.locator('[data-testid="join-play-link"]')))
        check('ZB4-AC3 with no character of her own, the samples are still offered (join-claim)', js.first.locator('[data-testid="join-claim"]').count() >= 1)
        title = V.txt(T(q, 'app-title'))
        check('ZB3-AC4 ZT8 a player who has not claimed a crawler: app-title is the game\'s name', title == S['name'], title)
        hits = gm_hits(q)
        check('ZB3-AC1 ZT6 table join screen: the page says DM, never GM', not hits, hits)
    q.close()
    # dark mode contrast
    D = ctx_for(b, BEA, 'bea-dark', vp=(390, 800), scheme='dark')
    q = D.new_page()
    settle(q, f'{base}/p/{pid}')
    lk = T(q, 'join-play-link')
    if V.wait_for(lambda: V.shown(lk), 15, page=q):
        c = lk.first.evaluate(CONTRAST)
        check('ZB5-AC3 ZT12 join-play-link meets 4.5:1 contrast in dark mode', c['ratio'] >= 4.5, c)
    else:
        check('ZB5-AC3 join-play-link is there to measure (dark)', False, None)
    D.close()
    # Ann brings Juno
    A = S['A']
    a = A.new_page()
    settle(a, f'{base}/p/{pid}')
    js = T(a, 'join-screen')
    if not check('ZB2-AC2 setup: Ann (one saved character) sees the join screen', V.wait_for(lambda: V.shown(js), 15, page=a)):
        a.close()
        return
    picks = js.first.locator('[data-testid="join-bring-pick"]')
    texts = [picks.nth(i).inner_text().strip() for i in range(picks.count())]
    check('ZB2-AC2 ZT5 the join screen lists her unplaced character as "Bring Juno" (join-bring-pick)', texts == ['Bring Juno'], texts)
    check('ZB4-AC3 with a character of her own to bring, no sample is offered as "This is me" (join-claim)',
          js.first.locator('[data-testid="join-claim"]').count() == 0, [V.txt(x) for x in [js.first.locator('[data-testid="join-claim"]')]])
    if picks.count():
        picks.first.click()
        ok = V.wait_for(lambda: not V.shown(T(a, 'join-screen')) and V.txt(T(a, 'app-title')) in ('Juno', 'Crawler Juno'), 20, page=a)
        check('ZB2-AC2 ZT5 picking it places it in this game and claims it (the join screen goes, app-title Juno)', ok,
              (V.txt(T(a, 'app-title')), V.shown(T(a, 'join-screen'))))
        settle(a, f'{base}/p/{pid}')
        V.wait_for(lambda: V.txt(T(a, 'app-title')) in ('Juno', 'Crawler Juno'), 15, page=a)
        check('ZB3-AC4 ZT8 a claimed player: app-title stays the crawler\'s name', V.txt(T(a, 'app-title')) in ('Juno', 'Crawler Juno'), V.txt(T(a, 'app-title')))
        check('ZB3-AC4 ZT8 ... and the party bar reads "Player", not "Player · Juno"', V.txt(T(a, 'party-role')) == 'Player', V.txt(T(a, 'party-role')))
        S['ann_in'] = ok
    a.close()


# ------------------------------------------------------------------ ZB1-AC5, ZB1-AC6 a player off the DM pages
def t_player(b):
    base, pid = S['base'], S['pid']
    for who, ctx in (('Ann', S['A']), ('Bea', S['B'])):
        p = ctx.new_page()
        settle(p, f'{base}/b/{pid}')
        V.wait_for(lambda: V.shown(T(p, 'board-gm-only')), 15, page=p)
        p.wait_for_timeout(400)
        check(f'ZB1-AC5 ZT3 {who} on /b/<id> sees the notice board-gm-only and its board-player-link',
              V.shown(T(p, 'board-gm-only')) and V.shown(T(p, 'board-player-link')))
        extra = {t: V.shown(T(p, t)) for t in ('party-name', 'conn-state', 'board-tracker')}
        check(f'ZB1-AC5 ZT3 {who}: no board header name, connection pill or Character sheets link', not any(extra.values()), extra)
        hits = gm_hits(p)
        check(f'ZB3-AC1 ZT6 {who} on /b/<id>: the notice says DM, never GM', not hits, hits)
        p.close()
    for who, email in (('Ann', ANN), ('an outsider', OUT)):
        ctx = ctx_for(b, email, f'tracker-{email}')
        p = ctx.new_page()
        settle(p, base + '/tracker/', 800)
        seen_panel, seen_err = [], []
        for t in tabs_of(p) or ['']:
            if t:
                tab(p, t)
                p.wait_for_timeout(400)
            if V.shown(T(p, 'kit-panel')):
                seen_panel.append(t)
            if "Couldn't read your library" in p.inner_text('body'):
                seen_err.append(t)
        check(f'ZB1-AC6 ZT4 /tracker/ for {who} (not on the DM list): no loot card', not seen_panel, seen_panel)
        check(f'ZB1-AC6 ZT4 /tracker/ for {who}: no "Couldn\'t read your library"', not seen_err, seen_err)
        ctx.close()


# ------------------------------------------------------------------ ZB2-AC4 live wrong codes
def t_wrong_code(b):
    base, B = S['base'], S['B']
    for path, inp, go, msg in (('/join/', 'join-code-input', 'join-code-go', 'join-code-msg'),
                               ('/play/', 'table-join-code', 'table-join-go', 'table-join-msg')):
        p = B.new_page()
        settle(p, base + path, 300)
        n0 = len(R.errors)
        T(p, inp).first.fill('ZZZZ-ZZZZ')
        T(p, go).first.click()
        V.wait_for(lambda: 'No game has that code' in V.txt(T(p, msg)), 10, page=p)
        p.wait_for_timeout(400)
        new = R.errors[n0:]
        check(f'ZB2-AC4 {path}: a wrong code shows the not-found line', 'No game has that code' in V.txt(T(p, msg)), V.txt(T(p, msg)))
        check(f'ZB2-AC4 {path}: ... and no console error from the page (network line aside)', not new, new)
        p.close()


# ------------------------------------------------------------------ ZB4-AC7 the library's Start fight
def fight_choice(p):
    return p.evaluate("""() => { const el = document.querySelector('[data-testid="lib-fight-game"]'); if (!el) return null;
        const shown = el.getClientRects().length > 0;
        if (el.tagName === 'SELECT') return { shown, value: el.value, opts: [...el.options].map((o) => [o.value, o.textContent.trim()]) };
        const rs = [...el.querySelectorAll('input[type=radio]')];
        const lab = (r) => ((r.labels && r.labels[0]) ? r.labels[0].textContent : r.closest('label') ? r.closest('label').textContent : '').trim();
        return { shown, value: (rs.find((r) => r.checked) || {}).value || null, opts: rs.map((r) => [r.value, lab(r)]) }; }""")


def press_start(lib, tracker, enc_name='ZB Fight'):
    settle(lib, S['base'] + '/library/', 300)
    lib.evaluate("""(t) => { localStorage.removeItem('dcc.combat.pending');
        if (t === null) localStorage.removeItem('dcc.combat.tracker'); else localStorage.setItem('dcc.combat.tracker', t); }""", tracker)
    T(lib, 'tab-encounters').first.click()
    row = lib.locator('[data-testid="enc-row"]').filter(has_text=enc_name)
    row.first.wait_for(timeout=10000)
    row.first.click()
    V.wait_for(lambda: T(lib, 'enc-start').count() and T(lib, 'enc-start').first.is_enabled(), 5, page=lib)
    before = lib.url
    T(lib, 'enc-start').first.click()
    lib.wait_for_timeout(800)
    return before


def t_library(b):
    base, pid, pid2, G = S['base'], S['pid'], S['pid2'], S['G']
    lib = G.new_page()
    press_start(lib, f'/b/{pid2}')
    ch = V.wait_for(lambda: fight_choice(lib), 5, page=lib)
    check('ZB4-AC7 ZT11 running two games, Start fight asks which game first (lib-fight-game) and stays on the library',
          ch and ch['shown'] and urlpath(lib.url).startswith('/library/'), (ch, lib.url))
    if ch:
        names = sorted(n for _, n in ch['opts'])
        check('ZB4-AC7 ZT11 lib-fight-game lists the games the DM runs, by name', sorted(v for v, _ in ch['opts']) == sorted([pid, pid2])
              and all(any(w in n for n in names) for w in ('ZB Main', 'ZB Second')), ch['opts'])
        check('ZB4-AC7 ZT11 ... the one opened last is chosen', ch['value'] == pid2, ch['value'])
        go = T(lib, 'lib-fight-go')
        if check('ZB4-AC7 ZT11 lib-fight-go is there', V.shown(go)):
            with lib.expect_navigation(timeout=10000):
                go.first.click()
            check('ZB4-AC7 ZT11 lib-fight-go opens that game\'s board', urlpath(lib.url).split('?')[0] == f'/b/{pid2}', lib.url)
    lib.close()
    # a DM with one game: straight there
    G2 = ctx_for(b, GM2, 'gm2')
    h = G2.new_page()
    settle(h, base + '/run/', 200)
    r = api(h, 'POST', '/api/parties', json.dumps({'name': 'ZB Solo'}))
    solo = (r[1] or {}).get('partyId')
    if not check('ZB4-AC7 setup: a second DM runs one game', r[0] == 201 and solo, r):
        G2.close()
        return
    h.goto(f'{base}/b/{solo}')
    T(h, 'board').first.wait_for(timeout=15000)
    made = h.evaluate("""async ([mon, e]) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); if (!a.ok) return { err: a }; e.entries[0].monsterId = a.value.id;
        const x = await L.encounters.create(e); return { enc: x.ok && x.value.id }; }""", [MON, ENC])
    check('ZB4-AC7 setup: an encounter in the second DM\'s library', made and made.get('enc'), made)
    press_start(h, None)
    V.wait_for(lambda: '/b/' in h.url, 8, page=h)
    check('ZB4-AC7 ZT11 with one game, Start fight goes straight to its board', urlpath(h.url).split('?')[0] == f'/b/{solo}', h.url)
    G2.close()


def main():
    print('# test_zb_table.py (SPEC Workstream ZB, table app) against wrangler dev', flush=True)
    v8cov.reset()
    if not check('ZB dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=EMAILS, gm=f'{GM},{GM2}', tag='zb-table')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('ZB wrangler dev starts (table config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'], S['tokens'] = srv.base, srv.tokens
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('ZB setup', t_setup, b)
            if 'pid' in S:
                section('ZB1-AC1 ZB3-AC3 ZB3-AC4 ZB4-AC1 DM party page', t_gm_party, b)
                section('ZB4-AC2 ZE board', t_board, b)
                section('ZB3-AC1 ZB5-AC6 words', t_words, b)
                section('ZB1-AC4 404 page', t_notfound, b)
                section('ZB2-AC2 ZB4-AC3 ZB5-AC3 join screen', t_join, b)
                section('ZB1-AC5 ZB1-AC6 player', t_player, b)
                section('ZB2-AC4 wrong code', t_wrong_code, b)
                if S.get('enc') and S.get('pid2'):
                    section('ZB4-AC7 library', t_library, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZB table')
    R.finish()


if __name__ == '__main__':
    main()
