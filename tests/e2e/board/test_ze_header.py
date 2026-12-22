#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZE (one DM header with a small game code button) on the live table app
(wrangler dev with the board-table test config and a test Access setup; tests/support/vcommon.py starts it), signed in
as a DM and a player. Covers ZE-AC1 (the dm-bar on the DM board and the DM's party page, at 390 and 1200 px), ZE-AC2
(the game code button: words, copy, Copied for 2 s, blocked copy, load failure), ZE-AC3 (no gold invite strip),
ZE-AC4 (the Game code block in the Members and links panel, New code) and ZE-AC5 (players never see dm-bar or the
code). The demo halves (combat-open stays, no run-on-board) are in tests/e2e/tracker/test_visible_codes.py and
tests/e2e/party/test_zb_party.py. Written from docs/SPEC.md "Workstream ZE", docs/TRACKER-UI.md "Visible codes" and
the code as it was before ZE (commit 7735eae); nothing here reads the ZE build.

Usage: node build.mjs && python3 tests/e2e/board/test_ze_header.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_ze_header.json. Every check id starts with the AC id it covers (ZE1-AC1 = Workstream ZE, AC1).
Exit 1 on any failure. It lives in tests/e2e/board/, which scripts/test.sh's file-mode loop skips; the DM board step
runs it by name.

Readings (where the spec leaves a detail open):
ZE-R1 The controls of dm-bar are its visible a, button and [role=button] elements that are not inside another one,
    in DOM order, by data-testid. Board: board-party-code-copy, board-nav-board, board-tracker, party-delete (the
    delete control, as in spec Z), home-link, logout. Party page (table): header-code, run-on-board,
    party-nav-sheets, home-link, logout. Nothing else is in the row. "The same on both pages": the two lists give the
    same roles (code, DM board, Character sheets, Home, Log out) in the same order once the board's delete is left out.
ZE-R2 "In this order" holds both in the DOM and on screen: controls are grouped into lines by their vertical centre
    (within 11 px), lines are read top to bottom and each line left to right.
ZE-R3 "44 px tall": every control's bounding box is 44 +/- 1 px high. "8 px between them": for two controls next to
    each other on the same line, the space between them is 8 +/- 1 px, except across the flexible gap (after
    Character sheets). When the row wraps, the space between one line's lowest bottom and the next line's highest
    top is 8 +/- 1 px too.
ZE-R4 "Below the game's name": dm-bar is inside the page's header (#hdr, else header) and its top is at or below the
    bottom of the header's visible h1.
ZE-R5 "Filled white": the current link's computed background colour is white or near it (each of r, g, b >= 240,
    alpha >= 0.9); it carries aria-current="page" and the other link does not (no attribute, or "false").
ZE-R6 The button's words: its textContent with spaces squeezed is "Game code <code> Copy" (the code as
    GET /api/parties/<id>/code gives it). After a tap it reads "... Copied" for at least 1 s, and "Copy" again within
    4 s. The code element (board-party-code / header-code-value) holds exactly the code.
ZE-R7 Blocked copy: navigator.clipboard.writeText rejects and document.execCommand returns false (as in
    test_visible_codes.py). The tap then leaves the code as the page selection; on the board board-party-code-msg is
    shown inside the header. A load failure is GET /api/parties/<id>/code answered 500 through page.route; the board
    then shows board-party-code-msg inside the header.
ZE-R8 "The panels start right under the header": no element with testid board-invite (or its old parts) is in the
    page, and the first board-panel's top is no more than 32 px below the header's bottom.
ZE-R9 "At its top": members-code's top is above every other control in the members panel (invite-reset and
    friends). The help line is looked for in the panel's text, spaces squeezed; host = the server's host:port.
    "A new code updates the header button at once": the header's board-party-code shows the new code within 5 s, with
    no reload.
ZF   Spec ZF3-AC1 and ZF4-AC1 change ZE1-AC1's phone wrap: under 600 px the copy button ("Copy code") shares the
    top row with the game's name and header-menu, the rest of dm-bar is behind the menu, which the checks open first.
    ZF1-AC1 puts the tile row between the header and the panels (ZE3-AC3).
ZE-R10 A player is a member who opened /p/<id> (the join screen, then after claiming a sample with join-claim) and
    /b/<id> (the board-gm-only notice). Neither page has dm-bar, header-code, board-party-code or members-code, and the
    code (with or without its hyphen) is not in the page's HTML.
"""
import sys, os, re, json, atexit, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
import zf_board as ZF  # noqa: E402  (spec ZF: the extra presses)
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_ze_header')
check, section, T, S = R.check, R.section, V.T, R.S
GM = 'gm@example.test'
ANN = 'ann@example.test'   # a player in the game
EMAILS = [GM, ANN]
WIDTHS = [(390, 800), (1200, 900)]
BOARD_IDS = ['board-party-code-copy', 'board-nav-board', 'board-tracker', 'party-delete', 'home-link', 'logout']
PARTY_IDS = ['header-code', 'run-on-board', 'party-nav-sheets', 'home-link', 'logout']
ROLE = {'board-party-code-copy': 'code', 'header-code': 'code', 'board-nav-board': 'DM board', 'run-on-board': 'DM board',
        'board-tracker': 'Character sheets', 'party-nav-sheets': 'Character sheets', 'party-delete': 'delete',
        'home-link': 'Home', 'logout': 'Log out'}
FLEX_AFTER = ('board-tracker', 'party-nav-sheets')  # the flexible gap follows Character sheets
HELP = 'Players type it on Play a character or at {host}/join/.'
WARN = 'The old code stops working. Players already in stay in.'
OLD_STRIP = ('board-invite', 'board-invite-link', 'board-invite-copy', 'board-invite-new')
HDR = "(document.getElementById('hdr') || document.querySelector('header'))"

BAR_JS = """() => {
  const bar = document.querySelector('[data-testid="dm-bar"]'); if (!bar) return null;
  const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const CTL = 'a, button, [role="button"]';
  const hdr = %s;
  const h1 = hdr ? [...hdr.querySelectorAll('h1')].find(vis) : null;
  const items = [...bar.querySelectorAll(CTL)].filter(vis).filter((e) => { const up = e.parentElement && e.parentElement.closest(CTL);
      return !up || !bar.contains(up); }).map((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
      return { tid: e.getAttribute('data-testid'), tag: e.tagName, text: e.textContent.replace(/\\s+/g, ' ').trim(),
               href: e.getAttribute('href'), cur: e.getAttribute('aria-current'), top: r.top, bottom: r.bottom,
               left: r.left, right: r.right, h: r.height, bg: cs.backgroundColor }; });
  const br = bar.getBoundingClientRect();
  return { count: document.querySelectorAll('[data-testid="dm-bar"]').length, shown: vis(bar), inHeader: !!hdr && hdr.contains(bar),
           h1: h1 ? { text: h1.textContent.trim(), bottom: h1.getBoundingClientRect().bottom } : null,
           top: br.top, bottom: br.bottom, items };
}""" % HDR


def urlpath(u):
    return re.sub(r'^https?://[^/]+', '', u).split('#')[0]


def squeeze(s):
    return re.sub(r'\s+', ' ', s or '').strip()


def api(p, method, path, body=None):
    return p.evaluate("""async ([m, path, body]) => { const init = { method: m, headers: {} };
        if (m !== 'GET') { init.headers['Content-Type'] = 'application/json'; if (body !== null) init.body = body; }
        const r = await fetch(path, init); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; }""",
                      [method, path, body])


def api_code(p, pid):
    r = api(p, 'GET', f'/api/parties/{pid}/code')
    return (r[1] or {}).get('partyCode') if r[0] == 200 else None


def settle(p, url, ms=600):
    resp = p.goto(url)
    p.wait_for_load_state('load')
    try:
        p.wait_for_load_state('networkidle', timeout=8000)
    except Exception:  # noqa: BLE001
        pass
    p.wait_for_timeout(ms)
    return resp


def ctx_for(b, email, tag, vp=(1200, 900), clipboard=True):
    return V.new_ctx(R, b, S['base'], tag, vp=vp, token=S['tokens'][email], clipboard=clipboard)


def board_ready(p):
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
    p.wait_for_timeout(300)


def party_ready(p):
    V.wait_for(lambda: p.locator('[data-testid^="tab-"]').count() >= 1 or V.shown(T(p, 'join-screen')), 15, page=p)
    p.wait_for_timeout(400)


def tabs_of(p):
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid^="tab-"]')].filter((e) => e.getClientRects().length > 0)
        .map((e) => e.getAttribute('data-testid').slice(4))""")


def tab(p, name):
    t = T(p, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        try:
            t.first.click(timeout=5000)
        except Exception:  # noqa: BLE001
            return
        p.wait_for_timeout(250)


def code_shown(p, tid):
    return squeeze(V.txt(T(p, tid))).upper()


def same(a, b):
    return bool(a) and bool(b) and a.replace('-', '').upper() == b.replace('-', '').upper()


def in_header(p, tid):
    return p.evaluate("""(id) => { const h = %s; const e = document.querySelector(`[data-testid="${id}"]`);
        return !!h && !!e && h.contains(e) && e.getClientRects().length > 0; }""" % HDR, tid)


def lines_of(items):
    """ZE-R2: controls grouped into lines by vertical centre, top to bottom, each left to right."""
    out = []
    for it in sorted(items, key=lambda i: (i['top'], i['left'])):
        c = (it['top'] + it['bottom']) / 2
        for ln in out:
            if abs(ln['c'] - c) < 11:
                ln['items'].append(it)
                break
        else:
            out.append({'c': c, 'items': [it]})
    for ln in out:
        ln['items'].sort(key=lambda i: i['left'])
    return sorted(out, key=lambda ln: ln['c'])


def white(bg):
    m = re.match(r'rgba?\(([^)]+)\)', bg or '')
    if not m:
        return False
    v = [float(x) for x in m.group(1).split(',')]
    return all(x >= 240 for x in v[:3]) and (len(v) < 4 or v[3] >= 0.9)


def bar_checks(p, page, tag, want, cur_id, other_id, cur_href, other_href):
    """ZE1-AC1 on one page at one width. Returns the role order seen (DOM), or None."""
    phone = tag.startswith('390')  # ZF3-AC1, ZF4-AC1: the menu is open here
    st = p.evaluate(BAR_JS)
    if not check(f'ZE1-AC1 {page} ({tag}): one dm-bar, shown, inside the header', st and st['count'] == 1 and st['shown'] and st['inHeader'],
                 st and {k: st[k] for k in ('count', 'shown', 'inHeader')}):
        return None
    if phone:  # ZF3-AC1: the copy button is in the name's own row; everything else is below the name
        check(f'ZE1-AC1 ZF3-AC1 ZE-R4 {page} ({tag}): dm-bar\'s controls but the copy button sit below the game\'s name',
              st['h1'] is not None and all(i['top'] >= st['h1']['bottom'] - 1 for i in st['items'] if i['tid'] not in (want[0], 'header-menu')),
              (st['h1'], [(i['tid'], i['top']) for i in st['items']]))
    else:
        check(f'ZE1-AC1 ZE-R4 {page} ({tag}): dm-bar sits below the game\'s name (the header h1)',
              st['h1'] is not None and st['top'] >= st['h1']['bottom'] - 1, (st['h1'], st['top']))
    check(f'ZE1-AC1 ZE-R4 {page} ({tag}): the header h1 is the game\'s name', st['h1'] and st['h1']['text'] == S['name'], st['h1'])
    # ZF3-AC1, ZF4-AC1: on a phone the bar also holds the menu button and Rename; they are not part of ZE1's set
    items = [i for i in st['items'] if not (phone and i['tid'] in ('header-menu', 'board-rename'))]
    dom = [i['tid'] for i in items]
    check(f'ZE1-AC1 ZE-R1 {page} ({tag}): dm-bar holds exactly {", ".join(want)}, in this order (DOM)', dom == want, dom)
    seen = [i['tid'] for ln in lines_of(items) for i in ln['items']]
    check(f'ZE1-AC1 ZE-R2 {page} ({tag}): ... and in this order on screen (lines top to bottom, left to right)', seen == want, seen)
    hs = {i['tid']: round(i['h'], 1) for i in items}
    check(f'ZE1-AC1 ZE-R3 {page} ({tag}): every control in dm-bar is 44 px tall', items and all(abs(i['h'] - 44) <= 1 for i in items), hs)
    lines = lines_of(items)
    gaps, bad = [], []
    for ln in lines:
        row = ln['items']
        for a, c in zip(row, row[1:]):
            if a['tid'] in FLEX_AFTER or (phone and want[0] in (a['tid'], c['tid'])):
                continue
            g = round(c['left'] - a['right'], 1)
            gaps.append((a['tid'], c['tid'], g))
            if abs(g - 8) > 1:
                bad.append((a['tid'], c['tid'], g))
    # ZF3-AC1: in the phone menu no two controls need share a line
    check(f'ZE1-AC1 ZE-R3 {page} ({tag}): 8 px between controls next to each other on a line', (gaps or phone) and not bad, bad or gaps)
    if len(lines) > 1:
        # ZF3-AC1: on a phone the clock line may come between the copy button's row and the menu's lines
        wl = [ln for ln in lines if not (phone and any(i['tid'] == want[0] for i in ln['items']))]
        vg = [round(min(i['top'] for i in n['items']) - max(i['bottom'] for i in a['items']), 1) for a, n in zip(wl, wl[1:])]
        check(f'ZE1-AC1 ZE-R3 {page} ({tag}): the wrapped lines are 8 px apart',
              all(g >= 7 if phone else abs(g - 8) <= 1 for g in vg), vg)
    if tag.startswith('1200'):
        check(f'ZE1-AC1 {page} ({tag}): at 1200 px the row is one line', len(lines) == 1, [[i['tid'] for i in ln['items']] for ln in lines])
        flex = [(a, c) for a, c in zip(dom, dom[1:]) if a in FLEX_AFTER]
        byid = {i['tid']: i for i in items}
        if flex and all(x in byid for x in flex[0]):
            g = byid[flex[0][1]]['left'] - byid[flex[0][0]]['right']
            check(f'ZE1-AC1 {page} ({tag}): a flexible gap after Character sheets pushes the rest to the end of the row', g > 16, round(g, 1))
    ok, sw = V.no_sideways(p)
    check(f'ZE1-AC1 {page} ({tag}): no sideways scroll', ok, sw)
    byid = {i['tid']: i for i in items}
    cur, oth = byid.get(cur_id), byid.get(other_id)
    check(f'ZE1-AC1 ZE-R5 {page} ({tag}): {cur_id} is the current page (aria-current="page", filled white)',
          cur and cur['cur'] == 'page' and white(cur['bg']), cur and (cur['cur'], cur['bg']))
    check(f'ZE1-AC1 ZE-R5 {page} ({tag}): {other_id} is not marked current', oth and oth['cur'] in (None, 'false'), oth and oth['cur'])
    texts = {'DM board': [x for x in (cur, oth) if x and ROLE[x['tid']] == 'DM board'],
             'Character sheets': [x for x in (cur, oth) if x and ROLE[x['tid']] == 'Character sheets']}
    for word, xs in texts.items():
        check(f'ZE1-AC1 {page} ({tag}): the {word} link reads "{word}"', xs and xs[0]['text'] == word, xs and xs[0]['text'])
    check(f'ZE1-AC1 {page} ({tag}): {other_id} is a link to {other_href}', oth and oth['tag'] == 'A' and urlpath(oth['href'] or '') == other_href,
          oth and (oth['tag'], oth['href']))
    check(f'ZE1-AC1 {page} ({tag}): {cur_id} is a link to this page ({cur_href})', cur and cur['tag'] == 'A' and urlpath(cur['href'] or '') == cur_href,
          cur and (cur['tag'], cur['href']))
    check(f'ZE1-AC1 {page} ({tag}): Home and Log out are the last two controls of dm-bar', dom[-2:] == ['home-link', 'logout'], dom)
    code = S['code']
    btn = squeeze(byid.get(want[0], {}).get('text', ''))
    if not phone:  # ZF3-AC1, ZF4-AC1: on a phone it reads "Copy code" (checked with the menu closed, in t_bars)
        check(f'ZE2-AC2 ZE-R6 {page} ({tag}): the game code button reads "Game code {code} Copy"',
              re.fullmatch(r'Game code\s*' + re.escape(code) + r'\s*Copy', btn, re.I) is not None, btn)
    v = V.axe(p)
    check(f'ZE1-AC1 {page} ({tag}): axe clean with dm-bar', not v, '; '.join(v)[:500])
    return [ROLE[t] for t in dom]


# ------------------------------------------------------------------ setup
def t_setup(b):
    base = S['base']
    G = ctx_for(b, GM, 'gm')
    S['G'] = G
    h = G.new_page()
    h.goto(base + '/run/')
    T(h, 'table-new-party-name').first.wait_for(timeout=15000)
    T(h, 'table-new-party-name').first.fill('ZE Game')
    with h.expect_navigation(timeout=15000):
        T(h, 'table-new-party').first.click()
    m = re.search(r'/b/(' + V.ID_RE + r')$', h.url)
    if not check('ZE setup: the DM starts "ZE Game" on /run/ and lands on /b/<id>', m, h.url):
        raise RuntimeError('no party')
    S['pid'], S['name'] = m.group(1), 'ZE Game'
    r = api(h, 'POST', f'/api/parties/{S["pid"]}/members', json.dumps({'email': ANN}))
    check('ZE setup: the DM adds Ann to the game', r[0] in (200, 201), r)
    S['code'] = api_code(h, S['pid'])
    check('ZE setup: GET /api/parties/<id>/code gives the game code', S['code'] and re.fullmatch(r'[0-9A-Z]{4}-[0-9A-Z]{4}', S['code']), S['code'])
    h.close()


def phone_menu(p, btn, page, tag):
    """ZF3-AC1, ZF4-AC1: under 600 px the button reads "Copy code"; then the menu is opened for the rest."""
    V.wait_for(lambda: V.shown(T(p, btn)), 10, page=p)
    check(f'ZE2-AC2 ZF3-AC1 {page} ({tag}): the game code button reads "Copy code"', squeeze(V.txt(T(p, btn))).lower() == 'copy code', V.txt(T(p, btn)))
    ZF.open_menu(p)


# ------------------------------------------------------------------ ZE1-AC1, ZE2-AC2, ZE3-AC3 the bar on both pages
def t_bars(b):
    base, pid = S['base'], S['pid']
    orders = {}
    for vp in WIDTHS:
        tag = f'{vp[0]} px'
        G = ctx_for(b, GM, f'bars {tag}', vp=vp)
        p = G.new_page()
        settle(p, f'{base}/b/{pid}')
        board_ready(p)
        if vp[0] < 600:
            phone_menu(p, 'board-party-code-copy', 'board', tag)
        V.wait_for(lambda: same(code_shown(p, 'board-party-code'), S['code']), 10, page=p)
        check(f'ZE2-AC2 ZE-R6 board ({tag}): board-party-code holds the game code', code_shown(p, 'board-party-code') == S['code'],
              (code_shown(p, 'board-party-code'), S['code']))
        # ZF3-AC1: on a phone the button reads "Copy code" and the code itself is a line in the menu
        check(f'ZE2-AC2 ZF3-AC1 board ({tag}): board-party-code is inside board-party-code-copy (on a phone: in the header, outside it)',
              p.locator('[data-testid="board-party-code-copy"] [data-testid="board-party-code"]').count() == (0 if vp[0] < 600 else 1)
              and p.locator('#hdr [data-testid="board-party-code"]').count() == 1, None)
        orders[('board', tag)] = bar_checks(p, 'board', tag, BOARD_IDS, 'board-nav-board', 'board-tracker', f'/b/{pid}', f'/p/{pid}')
        # ZE3-AC3 the gold strip is gone; the panels start right under the header
        left = {t: T(p, t).count() for t in OLD_STRIP if T(p, t).count()}
        check(f'ZE3-AC3 board ({tag}): no gold invite strip (board-invite and its parts absent)', not left, left)
        # ZF1-AC1: the tile row sits directly above the grid, so it starts under the header and the first panel under it
        ZF.open_menu(p)
        p.evaluate('() => scrollTo(0, 0)')
        gaps = p.evaluate("""() => { const h = %s; const f = document.querySelector('[data-testid="board-panel"]');
            const n = document.querySelector('[data-testid="board-tiles"]'); if (!h || !f || !n) return null;
            return [n.getBoundingClientRect().top - h.getBoundingClientRect().bottom, f.getBoundingClientRect().top - n.getBoundingClientRect().bottom]; }""" % HDR)
        check(f'ZE3-AC3 ZF1-AC1 ZE-R8 board ({tag}): the tile row starts right under the header and the first panel under it (0..32 px)',
              gaps and all(-1 <= g <= 32 for g in gaps), gaps)
        check(f'ZE4-AC4 board ({tag}): New code is not in the header any more', not in_header(p, 'board-party-code-reset'), None)
        q = G.new_page()
        settle(q, f'{base}/p/{pid}')
        party_ready(q)
        if vp[0] < 600:
            phone_menu(q, 'header-code', 'party page', tag)
        V.wait_for(lambda: V.shown(T(q, 'dm-bar')) and same(code_shown(q, 'header-code-value'), S['code']), 15, page=q)
        check(f'ZE2-AC2 ZE-R6 party page ({tag}): header-code-value holds the game code', code_shown(q, 'header-code-value') == S['code'],
              (code_shown(q, 'header-code-value'), S['code']))
        orders[('party', tag)] = bar_checks(q, 'party page', tag, PARTY_IDS, 'party-nav-sheets', 'run-on-board', f'/p/{pid}', f'/b/{pid}')
        missing = []
        for t in tabs_of(q):
            tab(q, t)
            if not V.shown(T(q, 'dm-bar')) or not V.shown(T(q, 'header-code')):
                missing.append(t)
            ok, sw = V.no_sideways(q)
            check(f'ZE1-AC1 party page ({tag}, {t} tab): no sideways scroll', ok, sw)
        check(f'ZE1-AC1 party page ({tag}): dm-bar with header-code is on every tab', not missing, missing)
        G.close()
    for tag in [f'{vp[0]} px' for vp in WIDTHS]:
        a, c = orders.get(('board', tag)), orders.get(('party', tag))
        check(f'ZE1-AC1 ZE-R1 ({tag}): dm-bar has the same controls in the same order on the board and the party page (the board\'s delete aside)',
              a and c and [x for x in a if x != 'delete'] == c, (a, c))


# ------------------------------------------------------------------ ZE2-AC2 copy, Copied, blocked copy, load failure
def copy_flow(p, btn_id, page):
    code = S['code']
    p.evaluate("() => navigator.clipboard.writeText('').catch(() => {})")
    T(p, btn_id).first.click()
    t0 = time.time()
    clip = V.wait_for(lambda: p.evaluate('() => navigator.clipboard.readText()'), 4, page=p) or ''
    check(f'ZE2-AC2 {page}: a tap on {btn_id} puts the game code on the clipboard', same(clip.strip(), code) and '-' in clip, clip)
    copied = V.wait_for(lambda: re.search(r'Copied', V.txt(T(p, btn_id))), 2, page=p)
    check(f'ZE2-AC2 ZE-R6 {page}: after the tap the button reads "Copied"', copied, V.txt(T(p, btn_id)))
    wait = 1.0 - (time.time() - t0)
    if wait > 0:
        p.wait_for_timeout(wait * 1000)
    check(f'ZE2-AC2 ZE-R6 {page}: ... still "Copied" a second after the tap', re.search(r'Copied', V.txt(T(p, btn_id))), V.txt(T(p, btn_id)))
    back = V.wait_for(lambda: re.fullmatch(r'Game code\s*' + re.escape(code) + r'\s*Copy', squeeze(T(p, btn_id).first.text_content()), re.I), 4, page=p)
    check(f'ZE2-AC2 ZE-R6 {page}: ... and "Copy" again after about 2 s', back, squeeze(T(p, btn_id).first.text_content()))


def t_copy(b):
    base, pid = S['base'], S['pid']
    G = ctx_for(b, GM, 'copy')
    p = G.new_page()
    settle(p, f'{base}/b/{pid}')
    board_ready(p)
    V.wait_for(lambda: same(code_shown(p, 'board-party-code'), S['code']), 10, page=p)
    copy_flow(p, 'board-party-code-copy', 'board')
    check('ZE2-AC2 board: a copy that works shows no failure line (board-party-code-msg)',
          not V.shown(T(p, 'board-party-code-msg')) or 'copied' in V.txt(T(p, 'board-party-code-msg')).lower(), V.txt(T(p, 'board-party-code-msg')))
    p.close()
    q = G.new_page()
    settle(q, f'{base}/p/{pid}')
    party_ready(q)
    V.wait_for(lambda: same(code_shown(q, 'header-code-value'), S['code']), 15, page=q)
    copy_flow(q, 'header-code', 'party page')
    G.close()
    # blocked copy selects the code; the board says so in the header
    B = ctx_for(b, GM, 'blocked', vp=(390, 800), clipboard=False)
    B.add_init_script("""Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('blocked')),
        readText: () => Promise.reject(new Error('blocked')) }, configurable: true });
        document.execCommand = () => false;""")
    for path, btn, page in ((f'/b/{pid}', 'board-party-code-copy', 'board'), (f'/p/{pid}', 'header-code', 'party page')):
        p = B.new_page()
        settle(p, base + path)
        value = 'board-party-code' if page == 'board' else 'header-code-value'
        V.wait_for(lambda: V.shown(T(p, btn)), 15, page=p)
        ZF.open_menu(p)  # ZF3-AC1, ZF4-AC1: on a phone the code itself is behind header-menu
        V.wait_for(lambda: same(code_shown(p, value), S['code']), 15, page=p)
        T(p, btn).first.click()
        sel = V.wait_for(lambda: p.evaluate('() => String(getSelection()).trim()'), 4, page=p) or ''
        check(f'ZE2-AC2 ZE-R7 {page}: with copying blocked, the tap selects the code text', same(sel.replace(' ', ''), S['code']), sel)
        if page == 'board':
            V.wait_for(lambda: V.shown(T(p, 'board-party-code-msg')), 4, page=p)
            check('ZE2-AC2 ZE-R7 board: a blocked copy shows board-party-code-msg in the header',
                  in_header(p, 'board-party-code-msg') and V.txt(T(p, 'board-party-code-msg')), V.txt(T(p, 'board-party-code-msg')))
        p.close()
    B.close()
    # the code fails to load
    F = ctx_for(b, GM, 'load-fail')
    p = F.new_page()
    p.route(re.compile(rf'.*/api/parties/{pid}/code$'), lambda route: route.fulfill(status=500, content_type='application/json', body='{"error":"x"}'))
    settle(p, f'{base}/b/{pid}')
    T(p, 'board').first.wait_for(timeout=15000)
    ok = V.wait_for(lambda: V.shown(T(p, 'board-party-code-msg')), 10, page=p)
    check('ZE2-AC2 ZE-R7 board: when the code cannot load, board-party-code-msg shows in the header',
          ok and in_header(p, 'board-party-code-msg') and V.txt(T(p, 'board-party-code-msg')), V.txt(T(p, 'board-party-code-msg')))
    check('ZE2-AC2 board: ... and the dm-bar is still there', V.shown(T(p, 'dm-bar')), T(p, 'dm-bar').count())
    F.close()


# ------------------------------------------------------------------ ZE4-AC4 the Members and links panel
def members(p):
    return p.locator('[data-testid="board-panel"][data-panel="members"]')


def t_panel(b):
    base, pid = S['base'], S['pid']
    host = re.sub(r'^https?://', '', base)
    G = ctx_for(b, GM, 'panel')
    p = G.new_page()
    settle(p, f'{base}/b/{pid}')
    board_ready(p)
    m = members(p)
    if not check('ZE4-AC4 the board has the Members and links panel', m.count() == 1, m.count()):
        G.close()
        return
    mc = m.locator('[data-testid="members-code"]')
    V.wait_for(lambda: same(squeeze(V.txt(mc)), S['code']), 10, page=p)
    check('ZE4-AC4 members-code in the panel shows the game code', mc.count() == 1 and squeeze(V.txt(mc)).upper() == S['code'], V.txt(mc))
    tops = m.first.evaluate("""(el) => { const vis = (e) => e.getClientRects().length > 0;
        const code = el.querySelector('[data-testid="members-code"]'); if (!code) return null;
        const others = [...el.querySelectorAll('button, input, select, textarea, a, code')].filter((e) => vis(e) && !e.closest('[data-testid="members-code"]')
            && !['board-party-code-reset', 'panel-collapse'].includes(e.getAttribute('data-testid')))
            .filter((e) => !e.closest('[data-testid="panel-collapse"]') && !/^panel-/.test(e.getAttribute('data-testid') || ''));
        return { code: code.getBoundingClientRect().top, others: others.map((e) => [e.getAttribute('data-testid'), e.getBoundingClientRect().top]) }; }""")
    check('ZE4-AC4 ZE-R9 the Game code block is at the top of the panel (above the invite and member controls)',
          tops and all(tops['code'] < t for _, t in tops['others']), tops)
    text = squeeze(m.first.inner_text())
    check('ZE4-AC4 the block is labelled "Game code"', 'Game code' in text, text[:200])
    line = HELP.format(host=host)
    check(f'ZE4-AC4 ZE-R9 the panel says "{line}"', line in text, text[:400])
    rs = m.locator('[data-testid="board-party-code-reset"]')
    check('ZE4-AC4 board-party-code-reset reads "New code", in the panel, 44 px tall',
          V.shown(rs) and V.txt(rs) == 'New code' and V.height_of(rs) >= 43.5, (V.txt(rs), V.height_of(rs)))
    if not V.shown(rs):
        G.close()
        return
    old = S['code']
    rs.first.click()
    cf, cn = T(p, 'board-party-code-reset-confirm'), T(p, 'board-party-code-reset-cancel')
    V.wait_for(lambda: V.shown(cf), 4, page=p)
    check('ZE4-AC4 New code asks first: "Make a new code" and "Keep this code"',
          V.shown(cf) and V.txt(cf) == 'Make a new code' and V.shown(cn) and V.txt(cn) == 'Keep this code', (V.txt(cf), V.txt(cn)))
    check('ZE4-AC4 the question is in the panel', m.locator('[data-testid="board-party-code-reset-confirm"]').count() == 1, None)
    check(f'ZE4-AC4 the question says "{WARN}"', WARN in squeeze(m.first.inner_text()), squeeze(m.first.inner_text())[:300])
    check('ZE4-AC4 the confirm and cancel buttons are 44 px tall', V.height_of(cf) >= 43.5 and V.height_of(cn) >= 43.5, (V.height_of(cf), V.height_of(cn)))
    check('ZE4-AC4 until confirmed the code is unchanged', same(api_code(p, pid), old) and same(squeeze(V.txt(mc)), old), api_code(p, pid))
    if V.shown(cn):
        cn.first.click()
        V.wait_for(lambda: not V.shown(cf) and V.shown(rs), 4, page=p)
        check('ZE4-AC4 "Keep this code" closes the question and changes nothing',
              not V.shown(cf) and V.shown(rs) and same(api_code(p, pid), old) and same(code_shown(p, 'board-party-code'), old),
              (V.shown(cf), api_code(p, pid)))
    rs.first.click()
    V.wait_for(lambda: V.shown(cf), 4, page=p)
    if not V.shown(cf):
        check('ZE4-AC4 the question comes back on a second New code', False, None)
        G.close()
        return
    cf.first.click()
    new = V.wait_for(lambda: (lambda c: c if c and re.fullmatch(r'[0-9A-Z]{4}-[0-9A-Z]{4}', c) and not same(c, old) else None)(squeeze(V.txt(mc)).upper()), 10, page=p)
    check('ZE4-AC4 after "Make a new code" members-code shows a new code', new, V.txt(mc))
    msg = m.locator('[data-testid="board-party-code-msg-panel"]')
    V.wait_for(lambda: V.shown(msg), 5, page=p)
    check('ZE4-AC4 the result shows in the panel (board-party-code-msg-panel)', V.shown(msg) and V.txt(msg), V.txt(msg))
    if new:
        check('ZE4-AC4 the server holds the new code', same(api_code(p, pid), new), api_code(p, pid))
        up = V.wait_for(lambda: same(code_shown(p, 'board-party-code'), new), 5, page=p)
        check('ZE4-AC4 ZE-R9 the header button shows the new code at once (no reload)', up, (code_shown(p, 'board-party-code'), new))
        check('ZE4-AC4 ... and reads "Game code <new> Copy"',
              re.fullmatch(r'Game code\s*' + re.escape(new) + r'\s*Copy', squeeze(T(p, 'board-party-code-copy').first.text_content()), re.I),
              squeeze(T(p, 'board-party-code-copy').first.text_content()))
        clip = V.clip_after(p, T(p, 'board-party-code-copy'))
        check('ZE4-AC4 ZE2-AC2 copying from the header now gives the new code', same(clip.strip(), new), clip)
        S['code'] = new
        q = G.new_page()
        settle(q, f'{base}/p/{pid}')
        party_ready(q)
        V.wait_for(lambda: same(code_shown(q, 'header-code-value'), new), 15, page=q)
        check('ZE4-AC4 the party page header shows the new code too', same(code_shown(q, 'header-code-value'), new), code_shown(q, 'header-code-value'))
        q.close()
    G.close()


# ------------------------------------------------------------------ ZE5-AC5 players
def no_dm_things(p, where):
    code = S['code']
    have = {t: T(p, t).count() for t in ('dm-bar', 'header-code', 'header-code-value', 'board-party-code', 'board-party-code-copy',
                                         'members-code', 'board-party-code-reset', 'run-on-board', 'board-nav-board', 'party-nav-sheets') if T(p, t).count()}
    check(f'ZE5-AC5 ZE-R10 {where}: no dm-bar, no game code button and no code block', not have, have)
    html = p.content().upper()
    check(f'ZE5-AC5 ZE-R10 {where}: the game code is nowhere in the page', code.upper() not in html and code.replace('-', '').upper() not in html.replace('-', ''), None)


def t_player(b):
    base, pid = S['base'], S['pid']
    for vp in WIDTHS:
        tag = f'{vp[0]} px'
        A = ctx_for(b, ANN, f'ann {tag}', vp=vp)
        a = A.new_page()
        settle(a, f'{base}/p/{pid}')
        party_ready(a)
        V.wait_for(lambda: V.shown(T(a, 'join-screen')) or T(a, 'party-row').count() > 0, 15, page=a)
        no_dm_things(a, f'a player on /p/<id> ({tag})')
        if V.shown(T(a, 'join-screen')) and T(a, 'join-claim').count():
            T(a, 'join-claim').first.click()
            ok = V.wait_for(lambda: not V.shown(T(a, 'join-screen')) and re.fullmatch(r'player', V.txt(T(a, 'party-role')), re.I), 15, page=a)
            check(f'ZE5-AC5 setup: the player claims a crawler ({tag})', ok, V.txt(T(a, 'party-role')))
            for t in tabs_of(a):
                tab(a, t)
                no_dm_things(a, f'a claimed player on /p/<id>, {t} tab ({tag})')
        bp = A.new_page()
        settle(bp, f'{base}/b/{pid}')
        V.wait_for(lambda: V.shown(T(bp, 'board-gm-only')), 15, page=bp)
        no_dm_things(bp, f'a player on /b/<id> ({tag})')
        A.close()


def main():
    print('# test_ze_header.py (SPEC Workstream ZE, table app) against wrangler dev', flush=True)
    v8cov.reset()
    if not check('ZE dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=EMAILS, gm=GM, tag='ze-header')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('ZE wrangler dev starts (table config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'], S['tokens'] = srv.base, srv.tokens
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('ZE setup', t_setup, b)
            if S.get('pid') and S.get('code'):
                section('ZE1-AC1 ZE2-AC2 ZE3-AC3 the DM bar', t_bars, b)
                section('ZE2-AC2 copy', t_copy, b)
                section('ZE4-AC4 members panel', t_panel, b)
                section('ZE5-AC5 players', t_player, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZE table')
    R.finish()


if __name__ == '__main__':
    main()
