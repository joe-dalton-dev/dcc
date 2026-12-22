#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZF, the DM board slice (ZF1 the tile row, Arrange and the fight view; ZF2 the
fight itself; ZF3 the header on a phone and the roster; AC-S1 to AC-S4 for the board), on the table app (`wrangler
dev`, table config, test Access setup; tests/support/zc_live.py builds the game). Written from docs/SPEC.md
"Workstream ZF" and the board as it was before it (commit 47838ec); nothing here reads the ZF build.

Usage: node build.mjs && python3 tests/e2e/board/test_zf_board.py
Writes reports/test_zf_board.json. Every check id starts with the AC id it covers (ZF1-AC1 ...). Exit 1 on failure.
scripts/test.sh and CI run the board suites by name: this file needs its own line and step there (not tests/**).

Readings (where the spec leaves a detail open):
ZF-R1 "Drawn": an element is drawn when it has a client rect and is not visibility hidden. A tucked panel's section is
    not drawn; a tool that is not "drawn" (ZF1-AC3) may be in the DOM.
ZF-R2 A tile "reads the panel's title": its visible text is the text of the panel's heading. board-arrange's words
    are its visible text or its aria-label: "Arrange tiles", "Done arranging" while on.
ZF-R3 "Directly above the grid": the nav's next element sibling is board-grid.
ZF-R4 Declare / hit order (ZF2-AC3) is DOM order of declare-btn against hit-apply. A card is the smallest ancestor
    holding both its own controls (declare: declare-btn and declare-target; hit: hit-amount and hit-source).
ZF-R5 ZF2-AC5 "one row": at a hit card at least 360 px wide the vertical centres of hit-amount, hit-type and
    hit-apply are within 24 px (a label above a field moves a centre by less than that); hit-source and hit-mode start
    below the lowest of the three.
ZF-R6 ZF3-AC1 "the code itself is behind the menu": board-party-code is not drawn with the menu closed and is drawn
    with it open. The closed button's visible text is "Copy code".
ZF-R7 "Not Live" is made with page.route_web_socket closing the socket at once.
ZF-R8 ZF1-AC4 "for the rest of this fight": a panel shown by its tile is still shown after the next step.
ZF-R9 ZF2-AC1 "1 mob" counts mobs still to declare including the one named.
"""
import sys, os, re, json, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned = '1'
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
import zc_live as Z  # noqa: E402
import zf_board as F  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_zf_board')
check, section, T, S = R.check, R.section, V.T, R.S
norm = Z.norm
PHONE = (390, 844)
WIDTHS = [360, 390, 600, 900, 1200, 1680]
LAYOUT_KEY = 'dccBoard.v1.layout'
TOOLS = ('panel-up', 'panel-down', 'panel-wide', 'panel-full')
BEETLE = dict(Z.MON, name='Tin Beetle')
ENC3 = dict(Z.ENC, name='ZF Fight', entries=[{'monsterId': '', 'count': 1}, {'monsterId': '', 'count': 1},
                                             {'monsterId': '', 'count': 1}])
LONG_NAME = 'The Very Long Winded Basement Level Game'  # 40 characters

# ------------------------------------------------------------------ page readers
# checkVisibility is false inside a closed details (content-visibility), where getClientRects still answers
DRAWN_JS = "(e) => !!e && e.getClientRects().length > 0 && e.checkVisibility({ visibilityProperty: true })"
PANELS_JS = """() => { const d = %s;
  return [...document.querySelectorAll('[data-testid="board-panel"]')].map((s) => {
    const b = s.querySelector('.bp-b') || s.querySelector('[id$="-b"]'); const h = s.querySelector('h2');
    const r = s.getBoundingClientRect(); const c = s.querySelector('[data-testid="panel-collapse"]');
    return { id: s.getAttribute('data-panel'), title: h ? h.textContent.trim() : '', drawn: d(s), body: d(b), top: r.top,
             bottom: r.bottom, w: r.width, left: r.left, collapse: d(c), ctext: c ? c.textContent.replace(/\\s+/g, ' ').trim() : '' };
  }); }""" % DRAWN_JS
TILES_JS = """() => { const nav = document.querySelector('[data-testid="board-tiles"]'); if (!nav) return null;
  const d = %s; const a = nav.querySelector('[data-testid="board-arrange"]');
  const tiles = [...nav.querySelectorAll('[data-testid="board-tile"]')].map((t) => { const r = t.getBoundingClientRect();
    return { id: t.getAttribute('data-panel'), text: t.innerText.replace(/\\s+/g, ' ').trim(), tag: t.tagName, drawn: d(t),
             pressed: t.getAttribute('aria-pressed'), top: r.top, h: r.height, w: r.width }; });
  const next = nav.nextElementSibling;
  const order = [...nav.querySelectorAll('[data-testid="board-tile"], [data-testid="board-arrange"]')].map((e) => e.getAttribute('data-testid'));
  return { tag: nav.tagName, label: nav.getAttribute('aria-label'), aboveGrid: !!next && next.getAttribute('data-testid') === 'board-grid',
    tiles, order, scroll: [nav.scrollWidth, nav.clientWidth],
    arrange: a ? { text: (a.getAttribute('aria-label') || a.innerText).trim(), shown: a.innerText.trim(), pressed: a.getAttribute('aria-pressed'),
                   h: a.getBoundingClientRect().height, top: a.getBoundingClientRect().top, drawn: d(a) } : null }; }""" % DRAWN_JS


NO_TILES = {'tiles': [], 'scroll': [0, 0], 'arrange': None}  # no tile row: the checks fail instead of raising


def panels(p):
    return p.evaluate(PANELS_JS)


def panel(p, pid):
    return next((x for x in panels(p) if x['id'] == pid), {})


def tiles(p):
    return p.evaluate(TILES_JS)


def tile(p, pid):
    return p.locator(f'[data-testid="board-tile"][data-panel="{pid}"]')


def box(p, pid):
    return p.locator(f'[data-testid="board-panel"][data-panel="{pid}"]')


def layout(p):
    return p.evaluate('(k) => localStorage.getItem(k)', LAYOUT_KEY)


def drawn(p, tid):
    return p.evaluate("""(t) => [...document.querySelectorAll(`[data-testid="${t}"]`)].filter(%s).length""" % DRAWN_JS, tid)


def rect(p, tid):
    return p.evaluate("""(t) => { const e = [...document.querySelectorAll(`[data-testid="${t}"]`)].find(%s); if (!e) return null;
        const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height }; }""" % DRAWN_JS, tid)


def focus_info(p):
    return p.evaluate("""() => { const a = document.activeElement; const s = a && a.closest('[data-testid="board-panel"]');
        return { tag: a ? a.tagName : null, tid: a ? a.getAttribute('data-testid') : null, panel: s ? s.getAttribute('data-panel') : null }; }""")


def step(p):
    cur = p.locator('[data-testid="combat-step"][aria-current="step"]')
    return int(cur.first.get_attribute('data-step')) if cur.count() == 1 else None


def round_no(p):
    m = re.search(r'\d+', V.txt(T(p, 'combat-round')))
    return int(m.group(0)) if m else None


def advance(p):
    before = (round_no(p), step(p))
    T(p, 'combat-next').first.click()
    V.wait_for(lambda: (round_no(p), step(p)) != before, 8, page=p)
    p.wait_for_timeout(150)


def say(p):
    return norm(V.txt(T(p, 'fight-say')))


def select(p, letter):
    p.locator(f'[data-testid="mob-row"][data-letter="{letter}"] [data-testid="mob-select"]').first.click()
    p.wait_for_timeout(250)


def declare_text(p):
    return norm(V.txt(T(p, 'declare-btn')))


def declare_precedes_hit(p):
    return p.evaluate("""() => { const a = document.querySelector('[data-testid="declare-btn"]'), b = document.querySelector('[data-testid="hit-apply"]');
        return a && b ? !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) : null; }""")


def resize(p, w, h=900):
    p.set_viewport_size({'width': w, 'height': h})
    p.wait_for_timeout(300)


def hdr_height(p):
    return p.evaluate("() => (document.getElementById('hdr') || document.querySelector('header')).getBoundingClientRect().height")


def axe_and_overflow(p, cid, tag):
    ok, sw = V.no_sideways(p)
    check(f'{cid} AC-S4 no sideways scroll ({tag})', ok, sw)
    v = V.axe(p)
    check(f'{cid} AC-S4 axe clean ({tag})', not v, '; '.join(v)[:700])


def small_targets(p):
    return p.evaluate("""() => [...document.querySelectorAll('header button, header a, [data-testid="board"] button, [data-testid="board"] select, [data-testid="board"] summary, [data-testid="board"] a[data-testid], [data-testid="board"] input:not([type=hidden])')]
        .map((e) => (e.type === 'checkbox' || e.type === 'radio') ? e.closest('label') || e : e)
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && (r.width < 43.5 || r.height < 43.5); })
        .map((e) => `${e.getAttribute('data-testid') || e.textContent.trim().slice(0, 20)} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`)""")


def open_board(ctx, pid=None, n=4):
    p = Z.watch(ctx.new_page())
    p.goto(f'{S["base"]}/b/{pid or S["pid"]}')
    Z.board_ready(p, n)
    return p


def reload_board(p):
    p.reload()
    Z.board_ready(p, 4)
    V.wait_for(lambda: box(p, 'combat').locator('.cb').count() > 0, 10, page=p)


# ------------------------------------------------------------------ setup
def t_setup(b):
    if not Z.build_main(R, b, S):
        raise RuntimeError('no game')
    p = open_board(S['G'])
    made = p.evaluate("""async ([a, c, e]) => { const L = DCCBoard.library(); if (!L) return null;
        const x = await L.monsters.create(a); const y = await L.monsters.create(c); if (!x.ok || !y.ok) return null;
        [x, y, x].forEach((m, i) => { e.entries[i].monsterId = m.value.id; });
        const r = await L.encounters.create(e); return r.ok ? r.value.id : null; }""", [Z.MON, BEETLE, ENC3])
    if not check('ZF setup: two invented monsters and a three-mob encounter in the DM library', made, made):
        raise RuntimeError('no encounter')
    S['enc'] = made
    reload_board(p)
    S['p'] = p


# ------------------------------------------------------------------ ZF1-AC1 to AC3 tiles and Arrange (no fight)
def t_tiles(b):
    p = S['p']
    ps = panels(p)
    ids = [x['id'] for x in ps]
    t = tiles(p)
    if not check('ZF1-AC1 board-tiles is there', t, t):
        return
    check('ZF1-AC1 it is a nav named "Board tiles", directly above the grid', t['tag'] == 'NAV' and t['label'] == 'Board tiles' and t['aboveGrid'],
          (t['tag'], t['label'], t['aboveGrid']))
    want = ['combat'] + [i for i in ids if i != 'combat']
    got = [x['id'] for x in t['tiles']]
    check('ZF1-AC1 one button board-tile per mounted panel, Combat first, the others in the board\'s order',
          got == want and all(x['tag'] == 'BUTTON' and x['drawn'] for x in t['tiles']), (got, want))
    titles = {x['id']: x['title'] for x in ps}
    check('ZF1-AC1 ZF-R2 each tile reads its panel\'s title', all(x['text'] == titles.get(x['id']) for x in t['tiles']),
          [(x['id'], x['text']) for x in t['tiles']])
    check('ZF1-AC1 board-arrange is at the end of the row', t['order'][-1:] == ['board-arrange'], t['order'])
    check('AC-S4 ZF1-AC1 tiles and board-arrange are at least 44 px', t['arrange'] and t['arrange']['h'] >= 43.5
          and all(x['h'] >= 43.5 and x['w'] >= 43.5 for x in t['tiles']), [(x['id'], x['w'], x['h']) for x in t['tiles']])
    check('ZF1-AC2 aria-pressed is true on a tile whose panel\'s body is showing', all(
        (x['pressed'] == 'true') == bool(panel(p, x['id']).get('body')) for x in t['tiles']), [(x['id'], x['pressed']) for x in t['tiles']])

    # AC3: not arranging
    check('ZF1-AC3 not arranging: no panel-up, panel-down, panel-wide or panel-full is drawn', not any(drawn(p, x) for x in TOOLS),
          {x: drawn(p, x) for x in TOOLS})
    check('ZF1-AC3 ... and every panel has its panel-collapse drawn', drawn(p, 'panel-collapse') == len(ids), drawn(p, 'panel-collapse'))
    a = t['arrange']
    check('ZF1-AC3 board-arrange reads "Arrange tiles", aria-pressed false', a and a['text'] == 'Arrange tiles' and a['pressed'] == 'false', a)
    F.arrange(p)
    a = tiles(p)['arrange']
    check('ZF1-AC3 pressed it reads "Done arranging", aria-pressed true', a['text'] == 'Done arranging' and a['pressed'] == 'true', a)
    check('ZF1-AC3 arranging: every panel draws panel-up, panel-down, panel-wide and panel-full (1200 px)',
          all(drawn(p, x) == len(ids) for x in TOOLS), {x: drawn(p, x) for x in TOOLS})
    axe_and_overflow(p, 'ZF1-AC3', 'arranging, 1200 light')

    # moving a panel moves its tile
    others = [i for i in ids if i != 'combat']
    first = others[0]
    box(p, first).locator('[data-testid="panel-down"]').first.click()
    p.wait_for_timeout(200)
    now = [x['id'] for x in panels(p)]
    check('ZF1-AC1 after a move the tiles follow the board\'s order, Combat still first',
          now != ids and [x['id'] for x in tiles(p)['tiles']] == ['combat'] + [i for i in now if i != 'combat'],
          (now, [x['id'] for x in tiles(p)['tiles']]))
    box(p, first).locator('[data-testid="panel-up"]').first.click()
    p.wait_for_timeout(200)

    # a full-screen panel always shows its panel-full
    full = box(p, 'roster').locator('[data-testid="panel-full"]').first
    full.click()
    p.wait_for_timeout(200)
    T(p, 'board-arrange').first.evaluate('e => e.click()')  # it lies under the full-screen panel
    p.wait_for_timeout(200)
    check('ZF1-AC3 a panel that is full screen still shows its panel-full after arranging ends',
          full.is_visible() and box(p, 'roster').get_attribute('data-full') == 'true', (full.is_visible(), box(p, 'roster').get_attribute('data-full')))
    full.evaluate('e => e.click()')
    p.wait_for_timeout(200)
    check('ZF1-AC3 ... and once it is no longer full screen the tool is gone', not any(drawn(p, x) for x in TOOLS), {x: drawn(p, x) for x in TOOLS})
    F.arrange(p)
    reload_board(p)
    check('ZF1-AC3 arranging is not kept across a reload', tiles(p)['arrange']['pressed'] == 'false' and not any(drawn(p, x) for x in TOOLS),
          {x: drawn(p, x) for x in TOOLS})

    # AC2: press a tile
    last = [x['id'] for x in panels(p)][-1]
    resize(p, 1200, 500)
    p.evaluate('() => scrollTo(0, 0)')
    tile(p, last).first.click()
    p.wait_for_timeout(700)
    st = panel(p, last)
    f = focus_info(p)
    check(f'ZF1-AC2 pressing the {last} tile scrolls its panel into view', st and 0 <= st['top'] < 500, st)
    check('ZF1-AC2 ... and moves focus to its heading', f['tag'] == 'H2' and f['panel'] == last, f)
    p.evaluate('() => scrollTo(0, 0)')
    col = box(p, 'roster').locator('[data-testid="panel-collapse"]').first
    col.click()
    p.wait_for_timeout(200)
    check('ZF1-AC2 a collapsed panel\'s tile has aria-pressed false', tile(p, 'roster').get_attribute('aria-pressed') == 'false',
          tile(p, 'roster').get_attribute('aria-pressed'))
    p.evaluate('() => scrollTo(0, document.body.scrollHeight)')
    tile(p, 'roster').first.evaluate('e => e.click()')
    p.wait_for_timeout(700)
    st = panel(p, 'roster')
    check('ZF1-AC2 pressing it opens the panel (body drawn, aria-pressed true)', st.get('body') and tile(p, 'roster').get_attribute('aria-pressed') == 'true', st)
    check('ZF1-AC2 ... in view, focus on its heading', 0 <= st.get('top', -1) < 500 and focus_info(p)['panel'] == 'roster' and focus_info(p)['tag'] == 'H2',
          (st, focus_info(p)))
    resize(p, 1200, 900)


# ------------------------------------------------------------------ ZF3, AC-S1, AC-S2 the header on a phone
MORE = ['board-rename', 'board-nav-board', 'board-tracker', 'party-delete', 'home-link', 'logout']


def has_more_class(p, tid):
    return p.evaluate("(t) => !!document.querySelector(`[data-testid=\"${t}\"]`)?.closest('.hd-more')", tid)


def menu_state(p):
    return T(p, 'header-menu').first.get_attribute('aria-expanded') if T(p, 'header-menu').count() else None


def t_header(b):
    tok = Z.ctx_for(R, b, S, Z.GM, 'gm-phone', vp=PHONE)
    S['phone_ctx'] = tok
    q = open_board(tok)
    S['q'] = q
    V.wait_for(lambda: re.search(r'[0-9A-Z]{4}-[0-9A-Z]{4}', T(q, 'board-party-code').first.text_content() or ''), 10, page=q)
    tokens = q.evaluate("""() => Object.fromEntries(['--fs-1','--fs-2','--fs-3','--fs-4','--fs-5','--sp-1','--sp-2','--sp-3','--sp-4','--sp-5','--rd-1','--rd-2','--rd-3']
        .map((k) => [k, getComputedStyle(document.documentElement).getPropertyValue(k).trim()]))""")
    want = dict(zip(tokens, ['14px', '16px', '18px', '24px', '32px', '4px', '8px', '12px', '16px', '24px', '8px', '12px', '14px']))
    check('AC-S1 the board page has the one token list (--fs-*, --sp-*, --rd-*)', tokens == want, tokens)

    menu = T(q, 'header-menu')
    check('AC-S2 ZF3-AC1 at 390 px header-menu is drawn, reads "Menu", class hd-menu, aria-expanded false, 44 px',
          V.shown(menu) and V.txt(menu) == 'Menu' and 'hd-menu' in (menu.first.get_attribute('class') or '')
          and menu_state(q) == 'false' and V.height_of(menu) >= 43.5 and menu.first.bounding_box()['width'] >= 43.5,
          (V.shown(menu), V.txt(menu), menu_state(q), V.height_of(menu)))
    copy = T(q, 'board-party-code-copy')
    check('ZF3-AC1 the copy-code button reads "Copy code"', norm(V.txt(copy)).lower() == 'copy code', V.txt(copy))
    check('ZF3-AC1 the game\'s name, the copy button and header-menu are one row', (lambda r: r[0] and r[1] and r[2] and max(
        (x['top'] + x['bottom']) / 2 for x in r) - min((x['top'] + x['bottom']) / 2 for x in r) <= 24)(
            [rect(q, 'party-name'), rect(q, 'board-party-code-copy'), rect(q, 'header-menu')]),
          [rect(q, 'party-name'), rect(q, 'board-party-code-copy'), rect(q, 'header-menu')])
    row, clock = rect(q, 'board-party-code-copy'), rect(q, 'clock-head')
    check('ZF3-AC1 the clock line is below the row', row and clock and clock['top'] >= row['bottom'] - 2, (row, clock))
    hidden = [x for x in MORE + ['board-party-code', 'conn-state'] if drawn(q, x)]
    check('ZF3-AC1 ZF-R6 menu closed: Rename, DM board, Character sheets, Delete game, Home, Log out, the code and the Live pill are not drawn',
          not hidden, hidden)
    check('AC-S2 ZF3-AC1 those six are hd-more', all(has_more_class(q, x) for x in MORE), {x: has_more_class(q, x) for x in MORE})
    check('ZF3-AC1 the header is at most 130 px tall with the menu closed', hdr_height(q) <= 130, hdr_height(q))
    axe_and_overflow(q, 'ZF3-AC1', '390 light, menu closed')

    F.open_menu(q)
    shown_ = {x: drawn(q, x) for x in MORE + ['board-party-code', 'conn-state']}
    check('ZF3-AC1 menu open: every one of them is drawn, with the code and the Live pill', all(shown_.values()), shown_)
    check('AC-S2 header-menu has aria-expanded true', menu_state(q) == 'true', menu_state(q))
    code = norm(T(q, 'board-party-code').first.text_content())
    check('ZF3-AC1 ... and the code shows there', re.fullmatch(r'[0-9A-Z]{4}-[0-9A-Z]{4}', code) is not None, code)
    small = small_targets(q)
    check('AC-S4 44 px targets with the menu open at 390', not small, small[:10])
    axe_and_overflow(q, 'AC-S2', '390 light, menu open')
    clip = V.clip_after(q, copy)  # copying redraws the header
    q.wait_for_timeout(300)
    check('AC-S2 the open state survives a redraw of the header', menu_state(q) == 'true' and drawn(q, 'board-rename') == 1,
          (menu_state(q), clip))
    q.keyboard.press('Escape')
    q.wait_for_timeout(200)
    check('AC-S2 Escape closes the menu and focus goes back to header-menu',
          menu_state(q) == 'false' and not drawn(q, 'board-rename') and focus_info(q)['tid'] == 'header-menu', (menu_state(q), focus_info(q)))
    F.open_menu(q)
    reload_board(q)
    check('AC-S2 the open state is not kept across a reload', menu_state(q) == 'false' and not drawn(q, 'board-rename'), menu_state(q))

    q.emulate_media(color_scheme='dark')
    axe_and_overflow(q, 'ZF3-AC1', '390 dark, menu closed')
    F.open_menu(q)
    axe_and_overflow(q, 'AC-S2', '390 dark, menu open')
    q.emulate_media(color_scheme='light')
    ell = q.evaluate("() => getComputedStyle(document.querySelector('[data-testid=party-name]')).textOverflow")
    check('ZF3-AC1 the game\'s name is cut with an ellipsis', ell == 'ellipsis', ell)

    for w in (360, 390):
        resize(q, w, 844)
        F.open_menu(q)
        ok, sw = V.no_sideways(q)
        check(f'AC-S4 no sideways scroll at {w} px with the menu open', ok, sw)

    # a long name stays one row
    F.open_menu(q)
    T(q, 'board-rename').first.click()
    T(q, 'board-rename-input').first.fill(LONG_NAME)
    T(q, 'board-rename-input').first.press('Enter')
    V.wait_for(lambda: V.txt(T(q, 'party-name')) == LONG_NAME, 10, page=q)
    reload_board(q)
    V.wait_for(lambda: V.txt(T(q, 'party-name')) == LONG_NAME, 10, page=q)
    resize(q, 390, 844)
    ok, sw = V.no_sideways(q)
    check('ZF3-AC1 a 40-character name: header still at most 130 px, no sideways scroll, one row with Menu',
          ok and hdr_height(q) <= 130 and abs((rect(q, 'party-name') or {}).get('top', 0) - (rect(q, 'header-menu') or {}).get('top', 999)) <= 30,
          (sw, hdr_height(q), rect(q, 'party-name'), rect(q, 'header-menu')))

    for w in (600, 1200):
        resize(q, w, 900)
        miss = [x for x in MORE + ['board-party-code', 'conn-state'] if not drawn(q, x)]
        check(f'AC-S2 from 600 px ({w}) header-menu is not drawn and nothing is hidden', not drawn(q, 'header-menu') and not miss,
              (drawn(q, 'header-menu'), miss))
    resize(q, 390, 844)

    # not Live: the pill is in the row
    r = Z.ctx_for(R, b, S, Z.GM, 'gm-offline', vp=PHONE)
    o = r.new_page()
    o.route_web_socket(re.compile(r'.*'), lambda ws: ws.close())
    o.goto(f'{S["base"]}/b/{S["pid"]}')
    ok = V.wait_for(lambda: T(o, 'conn-state').count() and T(o, 'conn-state').first.get_attribute('data-state') != 'open', 15, page=o)
    o.wait_for_timeout(300)
    check('ZF3-AC1 ZF-R7 not Live: the pill is drawn in the row with the menu closed', ok and drawn(o, 'conn-state') == 1 and menu_state(o) == 'false',
          (ok, drawn(o, 'conn-state'), menu_state(o)))
    r.close()


def t_roster(b):
    """ZF3-AC2."""
    p = S['p']
    st = p.evaluate("""() => { const c = document.querySelector('[data-testid="roster-card"]'); if (!c) return null;
        return Object.fromEntries(['roster-favor-up', 'roster-favor-down', 'roster-heal'].map((t) => { const s = getComputedStyle(c.querySelector(`[data-testid="${t}"]`));
            return [t, [s.backgroundColor, s.backgroundImage, s.color, s.borderTopColor, s.fontWeight]]; })); }""")
    check('ZF3-AC2 roster-favor-up has the same plain style as roster-favor-down and the heal button',
          st and st['roster-favor-up'] == st['roster-favor-down'] == st['roster-heal'], st)


# ------------------------------------------------------------------ AC-S3 words
def t_words(b):
    p = S['p']
    text = p.evaluate('() => document.body.innerText')
    check('AC-S3 the DM board says "DM", never "GM"', not re.search(r'\bGM\b', text), re.findall(r'.{0,30}\bGM\b.{0,30}', text)[:3])
    G = S['G']
    for status, label in ((500, 'a server error'), (0, 'no connection')):
        q = G.new_page()
        if status:
            q.route(re.compile(r'.*/api/parties/[0-9a-f]+/me$'), lambda route: route.fulfill(status=500, content_type='application/json', body='{}'))
        else:
            q.route(re.compile(r'.*/api/parties/[0-9a-f]+/me$'), lambda route: route.abort())
        q.goto(f'{S["base"]}/b/{S["pid"]}')
        V.wait_for(lambda: V.shown(T(q, 'party-error')), 15, page=q)
        msg = norm(V.txt(T(q, 'party-error')))
        check(f'AC-S3 the board\'s notice for {label} says "game", not "party"', msg and not re.search(r'\bparty\b', msg, re.I) and re.search(r'\bgame\b', msg, re.I), msg)
        q.close()
    R.errors[:] = [e for e in R.errors if 'ERR_FAILED' not in e]


# ------------------------------------------------------------------ ZF1-AC4 to AC7 the fight view
SAVED_ORDER = ['members', 'roster', 'kit', 'combat']


def saved(ids, collapsed, sizes):
    return json.dumps({'order': SAVED_ORDER + [i for i in ids if i not in SAVED_ORDER], 'collapsed': collapsed, 'sizes': sizes})


def mark(p):
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid="board-panel"]')].map((s) => { const e = s.querySelector('[id$="-b"] > *');
        s.__zf = true; if (e) e.__zf = true; return [s.getAttribute('data-panel'), !!e]; })""")


def same_mounts(p):
    """The panels whose section, or whose mounted root, is not the one `mark` saw. Feed and Clock redraw their whole
    content on an update, so only their sections are compared."""
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid="board-panel"]')].filter((s) => { const e = s.querySelector('[id$="-b"] > *');
        return !s.__zf || (e && !e.__zf && !['feed', 'clock'].includes(s.getAttribute('data-panel'))); }).map((s) => s.getAttribute('data-panel'))""")


def t_fight_start(b):
    p = S['p']
    resize(p, 1200, 800)
    check('ZF1 setup: the DM starts a fight with three mobs (A Brass Drone, B Tin Beetle, C Brass Drone)', Z.start_fight(p, S['enc']))
    V.wait_for(lambda: p.locator('[data-testid="mob-row"]').count() == 3, 10, page=p)
    p.wait_for_timeout(500)
    f = focus_info(p)
    check('ZF1-AC6 the fight starts from Combat: focus is on the Combat heading', f['panel'] == 'combat' and f['tag'] == 'H2', f)
    ids = [x['id'] for x in panels(p)]
    S['ids'] = ids
    value = saved(ids, ['roster'], {'combat': 'normal'})
    p.evaluate('([k, v]) => localStorage.setItem(k, v)', [LAYOUT_KEY, value])
    S['layout'] = value


def t_fight_view(b):
    p, value = S['p'], S['layout']
    ids = S['ids']
    for size in ((1200, 800), PHONE):
        resize(p, *size)
        reload_board(p)
        p.wait_for_timeout(700)
        rr = rect(p, 'combat-round')
        check(f'ZF1-AC6 loading mid-fight at {size[0]}x{size[1]}: combat-round is inside the first screen with no scrolling',
              rr and rr['top'] >= 0 and rr['bottom'] <= size[1] and p.evaluate('() => scrollY') == 0, (rr, p.evaluate('() => scrollY')))
        first = [x for x in panels(p) if x['drawn']]
        t = tiles(p) or NO_TILES
        check(f'ZF1-AC6 ... and Combat is directly under the tile row ({size[0]})', first and first[0]['id'] == 'combat' and t
              and 0 <= first[0]['top'] - (t['tiles'][0]['top'] + t['tiles'][0]['h']) <= 32, (first[:1], t and t['tiles'][:1]))
        if size == PHONE and t and t['tiles'] and t['arrange']:
            tops = [x['top'] for x in t['tiles']] + [t['arrange']['top']]
            check('ZF1-AC1 on a phone the tiles are one row', max(tops) - min(tops) <= 3, tops)
            ok, sw = V.no_sideways(p)
            check('ZF1-AC1 ... that scrolls sideways inside itself, not the page', t['scroll'][0] > t['scroll'][1] and ok, (t['scroll'], sw))
    resize(p, 1200, 800)
    reload_board(p)
    p.wait_for_timeout(500)
    ps = {x['id']: x for x in panels(p)}
    g = rect(p, 'board-grid')
    c = ps.get('combat', {})
    check('ZF1-AC4 Combat is first, full width and open whatever the saved layout says', c.get('body') and abs(c.get('w', 0) - g['w']) <= 2
          and [x for x in panels(p) if x['drawn']][0]['id'] == 'combat', (c, g))
    check('ZF1-AC4 every other panel is tucked away (section not drawn)', not [i for i, x in ps.items() if i != 'combat' and x['drawn']],
          [i for i, x in ps.items() if x['drawn']])
    t = tiles(p) or NO_TILES
    check('ZF1-AC4 ... and its tile stays in the row, aria-pressed false', sorted(x['id'] for x in t['tiles']) == sorted(ids)
          and all(x['drawn'] and x['pressed'] == ('true' if x['id'] == 'combat' else 'false') for x in t['tiles']),
          [(x['id'], x['pressed']) for x in t['tiles']])
    check('ZF1-AC4 Combat has no panel-collapse in the fight view', not c.get('collapse'), c)
    check('ZF1-AC4 loading did not change the saved layout', layout(p) == value, layout(p))
    mark(p)

    tile(p, 'roster').first.click()
    p.wait_for_timeout(600)
    r, c = panel(p, 'roster'), panel(p, 'combat')
    check('ZF1-AC4 pressing a tucked tile shows that panel below Combat, open', r.get('drawn') and r.get('body') and r['top'] >= c['bottom'] - 2
          and tile(p, 'roster').get_attribute('aria-pressed') == 'true', (r, c))
    check('ZF1-AC2 ... scrolled into view with focus on its heading', 0 <= r.get('top', -1) < 800 and focus_info(p)['panel'] == 'roster'
          and focus_info(p)['tag'] == 'H2', (r, focus_info(p)))
    check('ZF1-AC4 its panel-collapse reads "Hide"', r.get('collapse') and r.get('ctext', '').startswith('Hide'), r.get('ctext'))
    advance(p)
    check('ZF1-AC4 ZF-R8 it stays shown for the rest of the fight (after the next step)', panel(p, 'roster').get('drawn'))
    box(p, 'roster').locator('[data-testid="panel-collapse"]').first.click()
    p.wait_for_timeout(300)
    check('ZF1-AC4 "Hide" tucks it away again', not panel(p, 'roster').get('drawn') and tile(p, 'roster').get_attribute('aria-pressed') == 'false',
          panel(p, 'roster'))
    check('ZF1-AC4 showing and hiding leaves the saved layout untouched', layout(p) == value, layout(p))

    F.arrange(p)
    ps = panels(p)
    check('ZF1-AC5 arranging during a fight shows every panel', ps and all(x['drawn'] for x in ps), [x['id'] for x in ps if not x['drawn']])
    want = json.loads(value)['order']
    check('ZF1-AC5 ... in the saved layout (order, Roster collapsed, Combat not wide)', [x['id'] for x in ps] == want
          and not panel(p, 'roster').get('body') and box(p, 'combat').get_attribute('data-size') is None,
          ([x['id'] for x in ps], panel(p, 'roster').get('body'), box(p, 'combat').get_attribute('data-size')))
    check('ZF1-AC3 ... with the four tools drawn', all(drawn(p, x) for x in TOOLS), {x: drawn(p, x) for x in TOOLS})
    F.arrange(p, False)
    ps = panels(p)
    check('ZF1-AC5 "Done arranging" goes back to the fight view', [x for x in ps if x['drawn']][0]['id'] == 'combat' and not panel(p, 'members').get('drawn')
          and abs(panel(p, 'combat').get('w', 0) - rect(p, 'board-grid')['w']) <= 2 and layout(p) == value, ([x['id'] for x in ps if x['drawn']], layout(p)))
    check('ZF1-AC7 no panel was unmounted or mounted again (tiles, Hide, Arrange)', not same_mounts(p), same_mounts(p))


# ------------------------------------------------------------------ ZF2 the fight itself
DRONE, BEETLE_N = 'Brass Drone', 'Tin Beetle'


def t_say_and_detail(b):
    p = S['p']
    resize(p, 1200, 900)
    reload_board(p)
    for _ in range(6):
        if step(p) == 1:
            break
        advance(p)
    rnd = round_no(p)

    def label(want):
        check(f'ZF2-AC2 step {step(p)}: combat-next reads "{want}"', norm(V.txt(T(p, 'combat-next'))) == want, V.txt(T(p, 'combat-next')))

    check('ZF2-AC2 the five steps keep combat-step', p.locator('[data-testid="combat-step"]').count() == 5)
    check('ZF2-AC1 fight-say is in fight-head', p.locator('[data-testid="fight-head"] [data-testid="fight-say"]').count() == 1)
    check('ZF2-AC1 step 1: the first standing mob still to declare, 3 to go',
          say(p) == f'Mobs declare: choose what {DRONE} A does. 3 mobs still to declare.', say(p))
    label('Next: Reactions')
    select(p, 'A')
    check('ZF2-AC3 step 1: the declare card comes before the hit card', declare_precedes_hit(p) is True, declare_precedes_hit(p))

    # the declare card (AC4)
    head = p.locator('[data-testid="fight-detail"] :is(h2, h3, h4)').filter(has_text=re.compile(rf'^{DRONE} declares$'))
    check(f'ZF2-AC4 the declare card is headed "{DRONE} declares"', head.count() >= 1, norm(V.txt(T(p, 'fight-detail')))[:300])
    boxes = p.locator('[data-testid="declare-target"]')
    hs = boxes.evaluate_all("es => es.map(e => { const r = (e.closest('label') || e).getBoundingClientRect(); return [r.height, r.width]; })")
    check('ZF2-AC4 the targets are check boxes declare-target in 44 px chips', boxes.count() == 4 and all(h >= 43.5 and w >= 43.5 for h, w in hs), hs)
    T(p, 'declare-attack').first.select_option('0')
    p.wait_for_timeout(100)
    check('ZF2-AC4 declare-btn with none ticked reads "Declare Zap"', declare_text(p) == 'Declare Zap', declare_text(p))
    names = []
    for i in range(3):
        cb = boxes.nth(i)
        names.append(norm(cb.evaluate("e => (e.closest('label') || e.parentElement).innerText")))
        F.tick(cb)
        p.wait_for_timeout(200)
        t = declare_text(p)
        if i == 0:
            check('ZF2-AC4 one ticked: "Declare Zap at <name>"', t == f'Declare Zap at {names[0]}', (t, names))
        elif i == 1:
            check('ZF2-AC4 two ticked: both names', t.startswith('Declare Zap at ') and all(n in t for n in names), (t, names))
        else:
            check('ZF2-AC4 three ticked: "at 3 crawlers"', t == 'Declare Zap at 3 crawlers', t)

    # the hit card (AC5)
    hh = p.locator('[data-testid="fight-detail"] :is(h2, h3, h4)').filter(has_text=re.compile(rf'^Hit {DRONE}$'))
    check(f'ZF2-AC5 the hit card is headed "Hit {DRONE}"', hh.count() >= 1, norm(V.txt(T(p, 'fight-detail')))[:400])
    seen = False
    for w in (1200, 1680, 900, 600):
        resize(p, w, 900)
        m = p.evaluate("""() => { const q = (t) => document.querySelector(`[data-testid="${t}"]`); let c = q('hit-amount');
            while (c && !(c.contains(q('hit-source')) && c.contains(q('hit-apply')))) c = c.parentElement; if (!c) return null;
            const r = (t) => q(t).getBoundingClientRect(); const mid = (t) => r(t).top + r(t).height / 2;
            return { w: c.clientWidth, mids: ['hit-amount', 'hit-type', 'hit-apply'].map(mid), low: Math.max(...['hit-amount', 'hit-type', 'hit-apply'].map((t) => r(t).bottom)),
                     below: ['hit-source', 'hit-mode'].map((t) => r(t).top) }; }""")
        if m and m['w'] >= 360:
            seen = True
            check(f'ZF2-AC5 ZF-R5 {w} px (card {m["w"]}): amount, damage type and Apply are one row', max(m['mids']) - min(m['mids']) <= 24, m)
            check(f'ZF2-AC5 {w} px: the hit source and the resist choice follow below', all(t >= m['low'] - 2 for t in m['below']), m)
    check('ZF2-AC5 the hit card was at least 360 px wide at some width', seen)
    resize(p, 1200, 900)

    # mob-more (AC3)
    more = T(p, 'mob-more')
    info = more.first.evaluate("""e => ({ tag: e.tagName, open: e.open, sum: e.querySelector('summary')?.textContent.trim(),
        card: !!e.querySelector('[data-testid="mob-card"]'), fx: !!e.querySelector('[data-testid="mob-effect-add"]') })""") if more.count() else None
    check('ZF2-AC3 mob-more is a details "Stats, debuffs and loot", closed, holding mob-card and the debuffs',
          info and info['tag'] == 'DETAILS' and info['open'] is False and info['sum'] == 'Stats, debuffs and loot' and info['card'] and info['fx'], info)
    check('ZF2-AC3 mob-more comes after the declare and hit cards', p.evaluate("""() => { const m = document.querySelector('[data-testid="mob-more"]');
        return !!m && ['declare-btn', 'hit-apply'].every((t) => document.querySelector(`[data-testid="${t}"]`).compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING); }"""))
    check('ZF2-AC3 closed, the card is not drawn', not drawn(p, 'mob-card'), drawn(p, 'mob-card'))
    F.open_mob_more(p)
    select(p, 'B')
    check('ZF2-AC3 it stays open over a change of mob (a redraw)', more.count() and more.first.evaluate('e => e.open') and drawn(p, 'mob-card') == 1,
          drawn(p, 'mob-card'))

    # declare one by one; the sentence follows (AC1)
    select(p, 'A')
    T(p, 'declare-attack').first.select_option('0')
    F.tick(p.locator('[data-testid="declare-target"]').first)
    T(p, 'declare-btn').first.click()
    V.wait_for(lambda: BEETLE_N in say(p), 8, page=p)
    check('ZF2-AC1 after A declares it names B, "2 mobs still to declare"', say(p) == f'Mobs declare: choose what {BEETLE_N} does. 2 mobs still to declare.', say(p))
    select(p, 'B')
    T(p, 'declare-btn').first.click()
    V.wait_for(lambda: '1 mob' in say(p), 8, page=p)
    check('ZF2-AC1 ZF-R9 then C, "1 mob still to declare."', say(p) == f'Mobs declare: choose what {DRONE} C does. 1 mob still to declare.', say(p))
    select(p, 'C')
    T(p, 'declare-btn').first.click()
    V.wait_for(lambda: say(p).startswith('Every mob'), 8, page=p)
    check('ZF2-AC1 then "Every mob has declared. Go on to reactions."', say(p) == 'Every mob has declared. Go on to reactions.', say(p))

    steps = ((2, 'Reactions: crawlers can Evade or Interrupt now.', 'Next: Mobs resolve'),
             (3, 'Mobs resolve: roll each attack\'s damage and apply it.', 'Next: Crawlers act'),
             (4, 'Crawlers act: apply their hits here.', 'Go to Clean Up'),
             (5, 'Clean Up is done: timers and debuffs have run.', f'Start round {rnd + 1}'))
    for n, sentence, nxt in steps:
        advance(p)
        check(f'ZF2-AC1 step {n}: fight-say', step(p) == n and say(p) == sentence, (step(p), say(p)))
        label(nxt)
        want = n != 4
        check(f'ZF2-AC3 step {n}: the {"declare" if want else "hit"} card comes first', declare_precedes_hit(p) is want, declare_precedes_hit(p))
    check('ZF2-AC3 mob-more stayed open through the steps', T(p, 'mob-more').count() and T(p, 'mob-more').first.evaluate('e => e.open'))
    reload_board(p)
    check('ZF2-AC3 ... and is closed again after a reload', T(p, 'mob-more').count() and not T(p, 'mob-more').first.evaluate('e => e.open'))
    check('AC-S3 the fight view says "DM", never "GM"', not re.search(r'\bGM\b', p.evaluate('() => document.body.innerText')))
    small = small_targets(p)
    check('AC-S4 44 px targets in the fight view (1200)', not small, small[:10])


def t_phone_fight(b):
    q = S['q']
    resize(q, *PHONE)
    reload_board(q)
    q.wait_for_timeout(500)
    foot = rect(q, 'fight-foot')
    check('ZF2-AC6 at 390 px there is a fight-foot bar at the bottom of the window', foot and abs(foot['bottom'] - PHONE[1]) <= 2, foot)
    check('ZF2-AC6 combat-undo and combat-next sit in it', q.locator('[data-testid="fight-foot"] [data-testid="combat-undo"]').count() == 1
          and q.locator('[data-testid="fight-foot"] [data-testid="combat-next"]').count() == 1 and drawn(q, 'combat-next') == 1
          and drawn(q, 'combat-undo') == 1)
    # a refusal is said in the bar itself, not above the fight where nobody is looking (review finding 1)
    q.evaluate("""() => { const s = WebSocket.prototype.send; window.__send = s;
        WebSocket.prototype.send = function (d) { return s.call(this, String(d).replace('"fightStep"', '"fightNope"')); }; }""")
    T(q, 'combat-next').first.click()
    V.wait_for(lambda: q.locator('[data-testid="fight-foot"] [data-testid="combat-error"]').count() == 1, 6, page=q)
    check('ZF2-AC6 a refused Next says so inside fight-foot, in view', V.shown(q.locator('[data-testid="fight-foot"] [data-testid="combat-error"]')),
          norm(V.txt(T(q, 'fight-foot'))))
    q.evaluate('() => { WebSocket.prototype.send = window.__send; }')
    pos = q.evaluate("""() => { const h = document.querySelector('[data-testid="fight-head"]'); return h ? getComputedStyle(h).position : null; }""")
    check('ZF2-AC6 the rest of fight-head is not sticky there', pos is not None and pos not in ('sticky', 'fixed'), pos)
    q.evaluate('() => scrollTo(0, document.documentElement.scrollHeight)')
    q.wait_for_timeout(300)
    foot = rect(q, 'fight-foot')
    low = q.evaluate("""() => Math.max(...[...document.querySelectorAll('[data-testid="board-grid"] *:not([data-testid="fight-foot"]):not([data-testid="fight-foot"] *)')]
        .filter((e) => e.getClientRects().length && e.checkVisibility({ visibilityProperty: true }) && !e.children.length && !e.closest('.vh, .cb-vh'))
        .map((e) => e.getBoundingClientRect().bottom))""")
    # At the page's end the footer is in view, so the bar rests at the end of the fight, still inside the window
    check('ZF2-AC6 the end of the page scrolls clear of the bar, which stays in view', foot and foot['bottom'] <= PHONE[1] + 2 and low <= foot['top'] + 1,
          (foot, low))
    q.evaluate('() => scrollTo(0, 0)')
    select(q, 'C')
    q.wait_for_timeout(600)
    d = rect(q, 'fight-detail')
    check('ZF2-AC7 choosing a mob on a phone scrolls its detail into view', d and -2 <= d['top'] < PHONE[1] * 0.6 and q.evaluate('() => scrollY') > 0,
          (d, q.evaluate('() => scrollY')))
    for w, want in ((599, 1), (600, 0), (1200, 0)):
        resize(q, w, 900)
        in_head = q.locator('[data-testid="fight-head"] [data-testid="combat-next"]').count()
        check(f'ZF2-AC6 at {w} px fight-foot is {"there" if want else "absent, Next and Undo in fight-head"}',
              drawn(q, 'fight-foot') == want and (want == 1 or (in_head == 1 and q.locator('[data-testid="fight-head"] [data-testid="combat-undo"]').count() == 1)),
              (drawn(q, 'fight-foot'), in_head))
    for w in WIDTHS:
        resize(q, w, 844)
        ok, sw = V.no_sideways(q)
        check(f'AC-S4 no sideways scroll at {w} px in a fight', ok, sw)
    resize(q, *PHONE)
    axe_and_overflow(q, 'ZF2', '390 light, fight')
    q.emulate_media(color_scheme='dark')
    axe_and_overflow(q, 'ZF2', '390 dark, fight')
    small = small_targets(q)
    check('AC-S4 44 px targets in the fight at 390', not small, small[:10])
    q.emulate_media(color_scheme='light')
    p = S['p']
    resize(p, 1200, 900)
    axe_and_overflow(p, 'ZF1-AC4', '1200 light, fight view')
    p.emulate_media(color_scheme='dark')
    axe_and_overflow(p, 'ZF1-AC4', '1200 dark, fight view')
    p.emulate_media(color_scheme='light')


# ------------------------------------------------------------------ ZF1-AC6 the end of a fight, and a start from elsewhere
def t_end_and_focus(b):
    p = S['p']
    resize(p, 1200, 500)
    value = saved(S['ids'], ['roster', 'combat'], {})
    p.evaluate('([k, v]) => localStorage.setItem(k, v)', [LAYOUT_KEY, value])
    reload_board(p)
    mark(p)
    Z.end_fight(p)
    V.wait_for(lambda: V.shown(T(p, 'fight-spoils')), 10, page=p)
    p.wait_for_timeout(700)
    check('ZF1-AC8 the spoils show though the saved layout has Combat collapsed, and the layout is not changed',
          V.shown(T(p, 'fight-spoils')) and p.evaluate('(k) => localStorage.getItem(k)', LAYOUT_KEY) == value,
          p.evaluate('(k) => localStorage.getItem(k)', LAYOUT_KEY))
    ps = panels(p)
    check('ZF1-AC6 the end of a fight brings the saved layout back (order, Roster collapsed, all panels drawn)',
          [x['id'] for x in ps] == json.loads(value)['order'] and all(x['drawn'] for x in ps) and not panel(p, 'roster').get('body') and layout(p) == value,
          ([x['id'] for x in ps if x['drawn']], layout(p)))
    c = panel(p, 'combat')
    check('ZF1-AC6 ... and scrolls Combat into view (the spoils show there)', c and c['top'] < 500 and c['bottom'] > 0 and p.evaluate('() => scrollY') > 0,
          (c, p.evaluate('() => scrollY')))
    check('ZF1-AC7 the end of the fight did not remount a panel', not same_mounts(p), same_mounts(p))
    check('ZF2-AC6 no fight, no fight-foot', not drawn(p, 'fight-foot'))
    resize(p, 390, 844)
    check('ZF2-AC6 ... also at 390 px', not drawn(p, 'fight-foot'))

    # a fight started on another device while the DM types in the Roster
    resize(p, 1200, 800)
    p.evaluate('(k) => localStorage.removeItem(k)', LAYOUT_KEY)
    reload_board(p)
    other = open_board(S['G'])
    amount = p.locator('[data-testid="roster-amount"]').first
    amount.focus()
    check('ZF1-AC6 setup: focus is in the Roster', focus_info(p)['panel'] == 'roster', focus_info(p))
    other.locator('[data-testid="combat-surprise"]').first.select_option('crawlers')
    Z.start_fight(other, S['enc'])
    V.wait_for(lambda: V.shown(T(p, 'combat-round')), 10, page=p)
    p.wait_for_timeout(600)
    f = focus_info(p)
    check('ZF1-AC6 when a fight starts, the panel holding the focus stays shown (focus kept)',
          panel(p, 'roster').get('drawn') and f['panel'] == 'roster' and f['tid'] == 'roster-amount', (f, panel(p, 'roster').get('drawn')))
    check('ZF1-AC4 ... the others are tucked, Combat first', not panel(p, 'members').get('drawn') and [x for x in panels(p) if x['drawn']][0]['id'] == 'combat',
          [x['id'] for x in panels(p) if x['drawn']])
    check('ZF2-AC1 round 0: the surprise sentence', say(p) == 'Surprise: each crawler gets one free action.', say(p))
    check('ZF2-AC2 round 0: combat-next reads "Start round 1"', norm(V.txt(T(p, 'combat-next'))) == 'Start round 1', V.txt(T(p, 'combat-next')))
    Z.end_fight(other)
    V.wait_for(lambda: not V.shown(T(p, 'combat-round')), 10, page=p)
    p.wait_for_timeout(300)
    p.evaluate('() => { document.activeElement && document.activeElement.blur(); scrollTo(0, document.body.scrollHeight); }')
    Z.start_fight(other, S['enc'])
    V.wait_for(lambda: V.shown(T(p, 'combat-round')), 10, page=p)
    p.wait_for_timeout(600)
    f = focus_info(p)
    c = panel(p, 'combat')
    check('ZF1-AC6 when a fight starts with focus lost, Combat\'s heading is focused and in view',
          f['panel'] == 'combat' and f['tag'] == 'H2' and 0 <= c.get('top', -1) < 800, (f, c))
    Z.end_fight(other)
    other.close()


def main():
    print('# test_zf_board.py (SPEC Workstream ZF, DM board) against wrangler dev, table config', flush=True)
    v8cov.reset()
    if not check('ZF dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=Z.EMAILS, gm=f'{Z.GM},{Z.GM2}', tag='zf-board')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('ZF wrangler dev starts (table config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'], S['tokens'] = srv.base, srv.tokens
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('ZF setup', t_setup, b)
            if 'p' in S:
                S['p'].set_default_timeout(8000)
                section('ZF1-AC1 ZF1-AC2 ZF1-AC3 tiles and Arrange', t_tiles, b)
                section('ZF3 AC-S2 header', t_header, b)
                section('ZF3-AC2 roster', t_roster, b)
                section('AC-S3 words', t_words, b)
                section('ZF1 fight start', t_fight_start, b)
                if 'layout' in S:
                    section('ZF1-AC4 ZF1-AC5 ZF1-AC6 ZF1-AC7 fight view', t_fight_view, b)
                    section('ZF2 the fight', t_say_and_detail, b)
                    if 'q' in S:
                        section('ZF2-AC6 ZF2-AC7 phone fight', t_phone_fight, b)
                    section('ZF1-AC6 end and start', t_end_and_focus, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZF board')
    R.finish()


if __name__ == '__main__':
    main()
