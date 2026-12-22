#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZF on the party page /p/<id> of the table app (`wrangler dev`, table config, test
Access setup; tests/support/zc_live.py builds the game): AC-S2 to AC-S4, ZF4 (the header), ZF5 (the Fight tab), ZF6
(gear slots) and ZF7 (the player's Sheet folds). Written from docs/SPEC.md "Workstream ZF" and the page as it was
before it (commit 47838ec); nothing here reads the ZF build.

Usage: node build.mjs && python3 tests/e2e/party/test_zf_party.py
Writes reports/test_zf_party.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh and CI run the party suites by name: each needs a line for this file.

The game "ZC Main": the three samples, and Ann's crawler Juno (Unarmed Combat, Warhammer, the spell Heal, an empty
Hotlist, health 30 in ten slots of 3, DR 0). The DM adds a monster with a lot of health, so fights can be stepped.

Readings (where the spec leaves a detail open):
ZFP1 AC-S2 "one row plus the clock line": the parts the spec names as hd-more are not drawn; app-title and header-menu
     share a row (their boxes overlap vertically). "Level N · <game>" is read as visible header text "Level 1 · ZC Main".
ZFP2 ZF5-AC2 "band colours": the colour of the bar's first segment (always filled while health is over 0) is one of the
     colours (background, text or border) of the band chip in Juno's party-strip item.
ZFP3 ZF5-AC1 "first screen above the tab bar": at 390 x 844, scrollY 0, the bounding boxes end at or above the top of the
     fixed tab bar (#tabs or its nav).
ZFP4 ZF5-AC5 "right after the attacks": both buttons start at or below the last attack and end at or above the Hotlist.
ZFP5 ZF5-AC8 "its result line": document.activeElement is the fight-result element, or inside it. A refusal is brought
     out by changing the mob letter in the op on its way to the server.
ZFP6 ZF5-AC3: "Your actions are used up" is reached with two attacks in the crawlers' step.
ZFP7 ZF6-AC1 "outline": the element's CSS outline when it has one, else its border.
"""
import atexit
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: localStorage dccRules.v1.owned = "1" in every context
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
import zc_live as Z  # noqa: E402
from kit_fold import open_kit_add  # noqa: E402
from zf_phone import open_fold, open_menu  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

tab = Z.tab
R = V.Suite('test_zf_party')
check, section, T, S = R.check, R.section, V.T, R.S
norm = Z.norm
WIDTHS = (360, 390, 600, 900, 1200, 1680)
BIG = dict(Z.MON, name='Brass Colossus', hb={'slots': 30, 'each': 5}, evade={'n': 0, 'f': False},
           surprise={'n': 0, 'f': False})
NOTE = "Heal isn't on your Hotlist. Add it now: you can't in a fight."
FULL = 'Your Hotlist is full. Make room on the Gear tab.'
EMPTY_HOT = 'Empty. Items here are one tap to use.'
TURNS = {0: 'Surprise! You get one free action.', 1: 'Mobs are choosing. Your turn is step 4.',
         2: 'Reactions: you can Evade or Interrupt now.', 3: 'Mobs hit now. Enter any damage you take.',
         4: 'Your turn. Pick an attack, then a target.', 5: 'The round is ending.'}
USED_UP = 'Your actions are used up. Wait for the next round.'
DYING = "You're Dying. Any healing ends it."
DEAD = "You're dead. The DM has the final word."


# ------------------------------------------------------------------ page helpers
def shown(p, tid):
    return V.shown(T(p, tid))


def rect(p, sel):
    return p.evaluate("""(s) => { const e = document.querySelector(s); if (!e || !e.getClientRects().length) return null;
        const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        w: r.width, h: r.height }; }""", sel)


def boxes(p, sel):
    return p.evaluate("""(s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length).map((e) => {
        const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        w: r.width, h: r.height }; })""", sel)


def tid_sel(t):
    return f'[data-testid="{t}"]'


ATTACKS = '[data-testid="fight-action"][data-act="fight-action"]'


def open_party(p, w=390, h=844):
    p.set_viewport_size({'width': w, 'height': h})
    Z.settle(p, f'{S["base"]}/p/{S["pid"]}', 300)
    Z.party_ready(p)


def header_text(p):
    return norm(p.evaluate("() => (document.getElementById('hdr') || document.querySelector('header')).innerText"))


def hd_state(p):
    return p.evaluate("""() => { const h = document.getElementById('hdr') || document.querySelector('header');
        const inn = h.querySelector('.in'); const b = h.querySelector('[data-testid="header-menu"]');
        const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        return { height: h.getBoundingClientRect().height, menu: inn && inn.getAttribute('data-menu'),
                 btn: b && { vis: vis(b), text: b.textContent.trim(), exp: b.getAttribute('aria-expanded'),
                             cls: b.className, h: b.getBoundingClientRect().height, w: b.getBoundingClientRect().width },
                 moreShown: [...h.querySelectorAll('.hd-more')].filter(vis).map((e) => e.getAttribute('data-testid') || e.tagName),
                 more: h.querySelectorAll('.hd-more').length }; }""")


def focused(p, tid):
    return p.evaluate("""(t) => { const a = document.activeElement; return !!a && !!a.closest(`[data-testid="${t}"]`); }""", tid)


def active_desc(p):
    return p.evaluate("""() => { const a = document.activeElement; return a ? a.tagName + ' ' +
        (a.getAttribute('data-testid') || a.textContent.trim().slice(0, 40)) : null; }""")


def health(p):
    """(slots left, percent, band) from the Fight tab's health bar."""
    bar = T(p, 'fight-health-bar')
    if not bar.count():
        return None
    m = re.match(r'Health (\d+) of 10 slots, (\d+) percent', bar.first.get_attribute('aria-label') or '')
    return (int(m.group(1)), int(m.group(2)), bar.first.get_attribute('data-band')) if m else None


def damage(p, slots):
    T(p, 'open-damage').first.click()
    T(p, 'dmg-amount').first.fill(str(slots * 3))
    T(p, 'dmg-amount').first.press('Tab')
    T(p, 'dmg-apply').first.click()
    p.wait_for_timeout(500)
    if T(p, 'sheet-close').count() and T(p, 'sheet-close').first.is_visible():
        T(p, 'sheet-close').first.click()


def rest_full(p):
    T(p, 'open-heal').first.click()
    T(p, 'rest-long').first.click()
    p.wait_for_timeout(500)
    if T(p, 'sheet-close').count() and T(p, 'sheet-close').first.is_visible():
        T(p, 'sheet-close').first.click()


def fight_turn(p, want, secs=6):
    if not T(p, 'fight-turn').count():
        secs = 0.5
    V.wait_for(lambda: norm(V.txt(T(p, 'fight-turn'))) == want, secs, page=p)
    return norm(V.txt(T(p, 'fight-turn')))


def hot_names(p):
    return [norm(x) for x in p.locator(tid_sel('fight-hot-item')).all_inner_texts()]


def heal_on_hotlist(p):
    tab(p, 'kit')
    spell = p.locator(tid_sel('kit-spell-hot')).filter(has_text='Heal')
    V.wait_for(lambda: spell.count() == 1, 8, page=p)
    return spell.first.get_attribute('aria-pressed') == 'true' if spell.count() else None


# ------------------------------------------------------------------ setup
def t_setup(b):
    if not Z.build_main(R, b, S):
        raise RuntimeError('no main game')
    ctx = Z.ctx_for(R, b, S, Z.ANN, 'ann390', vp=(390, 844))
    ctx.set_default_timeout(6000)  # a missing testid fails fast
    a = Z.watch(ctx.new_page())
    S['actx'], S['a'] = ctx, a
    a.route_web_socket(re.compile(r'.*'), relay)
    open_party(a)
    g = Z.watch(S['G'].new_page())
    g.set_default_timeout(10000)
    g.set_viewport_size({'width': 1200, 'height': 900})
    g.goto(f'{S["base"]}/b/{S["pid"]}')
    Z.board_ready(g, 4)
    eid = g.evaluate("""async ([mon, e]) => { const L = DCCBoard.library();
        const a = await L.monsters.create(mon); if (!a.ok) return null; e.entries[0].monsterId = a.value.id;
        const x = await L.encounters.create(e); return x.ok && x.value.id; }""", [BIG, Z.ENC])
    check('ZF setup: an encounter with a big monster in the DM library', eid, eid)
    g.reload()
    Z.board_ready(g, 4)
    S['g'], S['enc'] = g, eid


def relay(ws):
    """The player's socket goes through here, so a test can change an op (ZFP5) or drop the line (ZF4-AC2)."""
    if S.get('offline'):
        ws.close()
        return
    server = ws.connect_to_server()

    def up(m):
        try:
            S['a'].frames_out.append(json.loads(m))  # what the page sent (ZF5-AC6, AC8 read the ops)
        except Exception:  # noqa: BLE001
            pass
        if S.get('mangle') and isinstance(m, str) and '"letter":"A"' in m:
            m = m.replace('"letter":"A"', '"letter":"Z"')
        server.send(m)
    ws.on_message(up)
    server.on_message(lambda m: ws.send(m))
    S['sock'] = ws


def end_fight():
    g = S['g']
    if V.shown(T(g, 'combat-end')):
        Z.end_fight(g)
        V.wait_for(lambda: g.locator('[data-testid="mob-row"]').count() == 0, 8, page=g)


def start_fight(surprise='none'):
    g = S['g']
    end_fight()  # a section that stopped early must not leave its fight running
    sel = g.locator('[data-testid="board-panel"][data-panel="combat"] [data-testid="combat-encounter"]')
    if not V.wait_for(lambda: sel.count() and sel.first.is_visible(), 3, page=g):
        g.reload()
        Z.board_ready(g, 4)
    V.wait_for(lambda: sel.count() and S['enc'] in sel.first.evaluate('(s) => [...s.options].map((o) => o.value)'), 10, page=g)
    sel.first.select_option(S['enc'])
    sel.first.evaluate('e => e.dispatchEvent(new Event("change", {bubbles: true}))')
    if T(g, 'combat-surprise').count():
        T(g, 'combat-surprise').first.select_option(surprise)
    T(g, 'combat-start-btn').first.click()
    return V.wait_for(lambda: g.locator('[data-testid="mob-row"][data-letter="A"]').count() == 1, 10, page=g)


def next_step():
    T(S['g'], 'combat-next').first.click()
    S['g'].wait_for_timeout(300)


# ------------------------------------------------------------------ AC-S2, ZF4-AC2 the claimed player's header
def t_header(b):
    a = S['a']
    open_party(a)
    tab(a, 'status')
    st = hd_state(a)
    btn = st['btn'] or {}
    check('AC-S2 390px: header-menu (class hd-menu) is drawn, reads "Menu", aria-expanded="false"',
          btn.get('vis') and btn.get('text') == 'Menu' and btn.get('exp') == 'false' and 'hd-menu' in btn.get('cls', ''), st)
    check('AC-S2 390px: header-menu is at least 44 x 44 px', btn.get('h', 0) >= 43.5 and btn.get('w', 0) >= 43.5, btn)
    check('AC-S2 390px: nothing marked hd-more is drawn while the menu is closed', st['more'] > 0 and not st['moreShown'], st)
    for t in ('home-link', 'logout', 'status-floor'):
        check(f'ZF4-AC2 390px: {t} is behind the menu', not shown(a, t), t)
    t = header_text(a)
    check('ZF4-AC2 ZFP1 390px: the row holds the crawler\'s name and "Level 1 · ZC Main"',
          'Juno' in V.txt(T(a, 'app-title')) and re.search(r'Level 1\s*·\s*ZC Main', t, re.I), t)
    check('ZF4-AC2 390px: number, species, size and floor are not on screen', '7310042' not in t and 'Floor' not in t and 'Human' not in t, t)
    title, menu = rect(a, tid_sel('app-title')), rect(a, tid_sel('header-menu'))
    check('ZF4-AC2 ZFP1 390px: the name and header-menu are on one row', title and menu and title['top'] < menu['bottom']
          and menu['top'] < title['bottom'], (title, menu))
    check('ZF4-AC2 390px: the header is at most 130 px tall with the menu closed', st['height'] <= 130.5, st['height'])
    check('ZF4-AC2 390px: no live pill while live', not shown(a, 'save-state') and not shown(a, 'conn-state'), t)

    open_menu(a)
    st = hd_state(a)
    check('AC-S2 390px: opening sets data-menu="open" on the header\'s .in and aria-expanded="true"',
          st['menu'] == 'open' and st['btn'] and st['btn']['exp'] == 'true', st)
    for t in ('home-link', 'logout', 'status-floor'):
        check(f'ZF4-AC2 390px: {t} is in the open menu', shown(a, t), t)
    check('ZF4-AC2 390px: number and species are in the open menu', '7310042' in header_text(a), header_text(a))
    check('AC-S4 390px: Home and Log out in the menu are 44 px targets',
          all((rect(a, tid_sel(x)) or {}).get('h', 0) >= 43.5 for x in ('home-link', 'logout')), [rect(a, tid_sel(x)) for x in ('home-link', 'logout')])
    for scheme in V.SCHEMES:
        a.emulate_media(color_scheme=scheme)
        v = V.axe(a)
        check(f'AC-S4 axe: header menu open at 390 px ({scheme})', not v, v)
    a.emulate_media(color_scheme='light')
    tab(a, 'kit')
    tab(a, 'status')
    st = hd_state(a)
    check('AC-S2 390px: the menu stays open across a redraw (tab change)', st['menu'] == 'open' and shown(a, 'logout'), st)
    a.locator(tid_sel('logout')).first.focus()
    a.keyboard.press('Escape')
    a.wait_for_timeout(200)
    st = hd_state(a)
    check('AC-S2 Escape closes the menu', st['menu'] != 'open' and st['btn'] and st['btn']['exp'] == 'false' and not shown(a, 'logout'), st)
    check('AC-S2 Escape puts the focus back on header-menu', focused(a, 'header-menu'), active_desc(a))
    open_menu(a)
    open_party(a)
    st = hd_state(a)
    check('AC-S2 the open menu is not kept across a reload', st['menu'] != 'open' and st['btn'] and st['btn']['exp'] == 'false', st)
    for w in (600, 900):
        a.set_viewport_size({'width': w, 'height': 844})
        a.wait_for_timeout(250)
        check(f'AC-S2 {w}px: header-menu is not drawn', not shown(a, 'header-menu'), hd_state(a))
        for t in ('home-link', 'logout', 'status-floor', 'save-state'):
            check(f'ZF4-AC2 {w}px: {t} is in the header as before', shown(a, t), header_text(a))
    a.set_viewport_size({'width': 390, 'height': 844})

    # the pill shows in the row when not live
    S['offline'] = True
    if S.get('sock'):
        S['sock'].close()
        got = V.wait_for(lambda: re.search(r'offline|reconnect|connecting|closed', header_text(a), re.I), 10, page=a)
        check('ZF4-AC2 390px: the connection pill shows in the row while not live (menu closed)',
              got and hd_state(a)['menu'] != 'open', header_text(a))
    else:
        check('ZF4-AC2 setup: the socket is relayed', False)
    S['offline'] = False
    open_party(a)


# ------------------------------------------------------------------ ZF4-AC1 the DM's party page header
def t_dm_header(b):
    ctx = Z.ctx_for(R, b, S, Z.GM, 'gm390', vp=(390, 844))
    p = ctx.new_page()
    open_party(p)
    st = hd_state(p)
    check('ZF4-AC1 390px: the DM has header-menu and no hd-more part is drawn', st['btn'] and st['btn']['vis'] and st['more'] > 0
          and not st['moreShown'], st)
    for t in ('run-on-board', 'party-nav-sheets', 'home-link', 'logout', 'header-code-value', 'save-state'):
        check(f'ZF4-AC1 390px: {t} is behind the menu', not shown(p, t), t)
    code = T(p, 'header-code')
    check('ZF4-AC1 390px: the copy-code button is in the row, reading "Copy code"', V.shown(code) and norm(V.txt(code)) == 'Copy code',
          V.txt(code))
    title, menu, cr = rect(p, tid_sel('app-title')), rect(p, tid_sel('header-menu')), rect(p, tid_sel('header-code'))
    check('ZF4-AC1 390px: game name, copy-code and header-menu are on one row', title and menu and cr
          and all(x['top'] < menu['bottom'] and menu['top'] < x['bottom'] for x in (title, cr)), (title, cr, menu))
    check('ZF4-AC1 390px: the game\'s name is cut with an ellipsis if long (one line, text-overflow)',
          T(p, 'app-title').first.evaluate("(e) => { const s = getComputedStyle(e); return s.textOverflow === 'ellipsis' && s.whiteSpace === 'nowrap'; }"))
    check('ZF4-AC1 390px: the DM header is at most 130 px tall, menu closed', st['height'] <= 130.5, st['height'])
    check('ZF4-AC1 390px: copy-code and Menu are 44 px targets', cr and menu and cr['h'] >= 43.5 and menu['h'] >= 43.5, (cr, menu))
    open_menu(p)
    for t in ('run-on-board', 'party-nav-sheets', 'home-link', 'logout', 'header-code-value', 'save-state'):
        check(f'ZF4-AC1 390px: {t} is shown with the menu open', shown(p, t), t)
    words = []
    for t in Z.tabs_of(p):
        tab(p, t)
        body = p.inner_text('body')
        if re.search(r'\bGM\b', body):
            words.append(t)
        ok, sw = V.no_sideways(p)
        check(f'AC-S4 DM {t} tab: no sideways scroll at 390 px', ok, sw)
    check('AC-S3 the DM\'s party page says "DM", never "GM"', not words, words)
    tab(p, 'edit')
    check('ZF7-AC1 the DM\'s Sheet is unchanged: no sheet-fold-* details',
          not any(T(p, x).count() for x in ('sheet-fold-background', 'sheet-fold-skills', 'sheet-fold-add')))
    check('ZF7-AC1 the DM\'s Sheet still shows Background, skills and Add a skill unfolded',
          shown(p, 'sheet-baggage') and shown(p, 'add-skill-go') and p.locator(tid_sel('edit-skill')).first.is_visible())
    for w in WIDTHS:
        p.set_viewport_size({'width': w, 'height': 844})
        p.wait_for_timeout(200)
        ok, sw = V.no_sideways(p)
        check(f'AC-S4 DM party page: no sideways scroll at {w} px', ok, sw)
    ctx.close()


# ------------------------------------------------------------------ ZF5-AC2 health bar and bands
def band_colours(p):
    return p.evaluate("""() => { const bar = document.querySelector('[data-testid="fight-health-bar"]');
        const item = [...document.querySelectorAll('[data-testid="party-strip-item"]')].find((e) => /Juno/.test(e.textContent));
        const chip = item && item.querySelector('.band'); if (!bar || !bar.firstElementChild || !chip) return null;
        const s = getComputedStyle(chip);
        return { segments: bar.children.length, seg: getComputedStyle(bar.firstElementChild).backgroundColor,
                 chip: [s.backgroundColor, s.color, s.borderTopColor] }; }""")


def t_health(b):
    a = S['a']
    tab(a, 'status')
    bar = T(a, 'fight-health-bar')
    if not check('ZF5-AC2 fight-top holds fight-health-bar', bar.count() == 1 and T(a, 'fight-top').locator(tid_sel('fight-health-bar')).count() == 1,
                 bar.count()):
        return
    check('ZF5-AC2 it is role="img"', bar.first.get_attribute('role') == 'img')
    seen = {}
    for lost, slots, pct, band in ((0, 10, 100, 'green'), (3, 7, 70, 'green'), (1, 6, 60, 'yellow'), (2, 4, 40, 'yellow'), (1, 3, 30, 'red')):
        if lost:
            damage(a, lost)
            V.wait_for(lambda: (health(a) or (0,))[0] == slots, 8, page=a)
        h = health(a)
        check(f'ZF5-AC2 {pct}%: "Health {slots} of 10 slots, {pct} percent", data-band {band}', h == (slots, pct, band), h)
        c = band_colours(a)
        check(f'ZF5-AC2 {pct}%: ten segments', c and c['segments'] == 10, c)
        check(f'ZF5-AC2 ZFP2 {pct}%: the bar\'s colour is the party strip\'s band colour', c and c['seg'] in c['chip'], c)
        if c:
            seen.setdefault(band, set()).add(c['seg'])
    cols = [next(iter(v)) for v in seen.values() if len(v) == 1]
    check('ZF5-AC2 green, yellow and red are three different colours, one per band', len(seen) == 3 and len(cols) == 3 and len(set(cols)) == 3, seen)
    for scheme in V.SCHEMES:
        a.emulate_media(color_scheme=scheme)
        col = a.evaluate("""() => { const e = document.querySelector('[data-testid="health-now"]');
            const t = document.querySelector('[data-testid="fight-top"]');
            return { num: getComputedStyle(e).color, body: getComputedStyle(document.body).color, top: getComputedStyle(t).color }; }""")
        check(f'ZF5-AC2 the health number is in the text colour, not red ({scheme}, at 30%)', col['num'] in (col['body'], col['top']), col)
    a.emulate_media(color_scheme='light')
    num = rect(a, tid_sel('health-now'))
    beside = [rect(a, tid_sel(x)) for x in ('mana-now', 'evade-value', 'dr-value')]
    check('ZF5-AC2 Mana, Evade and DR sit beside the health number', num and all(x and x['left'] >= num['right'] - 1 for x in beside), (num, beside))
    rest_full(a)


# ------------------------------------------------------------------ ZF5-AC4, AC5 attacks, damage and heal
def t_attacks(b):
    a = S['a']
    tab(a, 'status')
    for w in (360, 390, 600, 900, 1200):
        a.set_viewport_size({'width': w, 'height': 844})
        a.wait_for_timeout(250)
        bx = boxes(a, ATTACKS)
        check(f'ZF5-AC4 {w}px: attacks and spells are two across', len(bx) >= 2 and abs(bx[0]['top'] - bx[1]['top']) <= 2
              and bx[1]['left'] >= bx[0]['right'] - 1 and (len(bx) < 3 or bx[2]['top'] >= bx[0]['bottom'] - 1), bx)
    a.set_viewport_size({'width': 360, 'height': 844})
    a.wait_for_timeout(250)
    lines = a.evaluate("""(s) => [...document.querySelectorAll(s)].map((e) => [...e.querySelectorAll('small')].map((x) => ({
        text: x.textContent.trim(), size: parseFloat(getComputedStyle(x).fontSize),
        cut: x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).display !== 'inline'
             || x.getBoundingClientRect().right > e.getBoundingClientRect().right + 1
             || x.getBoundingClientRect().bottom > e.getBoundingClientRect().bottom + 1
             || e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1 })))""", ATTACKS)
    check('ZF5-AC4 360px: every attack has its second line', len(lines) >= 3 and all(len(x) == 1 for x in lines), lines)
    check('ZF5-AC4 360px: the second line is at least 14 px', lines and all(y['size'] >= 14 for x in lines for y in x), lines)
    check('ZF5-AC4 360px: the second line is never cut off', lines and not any(y['cut'] for x in lines for y in x), lines)

    for w in (360, 390):
        a.set_viewport_size({'width': w, 'height': 844})
        a.wait_for_timeout(250)
        dmg, heal = rect(a, tid_sel('open-damage')), rect(a, tid_sel('open-heal'))
        atk, cap = boxes(a, ATTACKS), rect(a, tid_sel('fight-hot-cap'))
        check(f'ZF5-AC5 {w}px: "I took damage" and "Heal or rest" stand side by side', dmg and heal and abs(dmg['top'] - heal['top']) <= 2
              and heal['left'] >= dmg['right'] - 1, (dmg, heal))
        check(f'ZF5-AC5 ZFP4 {w}px: right after the attacks', dmg and heal and atk and cap
              and min(dmg['top'], heal['top']) >= max(x['bottom'] for x in atk) - 1 and max(dmg['bottom'], heal['bottom']) <= cap['top'] + 1,
              (dmg, heal, atk, cap))
        check(f'ZF5-AC5 {w}px: both are 44 px targets', dmg and heal and min(dmg['h'], heal['h']) >= 43.5, (dmg, heal))
    check('ZF5-AC5 the words are "I took damage" and "Heal or rest"', 'I took damage' in V.txt(T(a, 'open-damage'))
          and 'Heal or rest' in V.txt(T(a, 'open-heal')), (V.txt(T(a, 'open-damage')), V.txt(T(a, 'open-heal'))))
    check('ZF5-AC5 one open-heal on the Fight tab, and the row in the "more" card is gone',
          a.locator(tid_sel('open-heal')).count() == 1 and a.locator('.ft-more [data-testid="open-heal"]').count() == 0,
          a.locator(tid_sel('open-heal')).count())
    T(a, 'open-damage').first.click()
    check('ZF5-AC5 "I took damage" opens the damage sheet', V.wait_for(lambda: shown(a, 'sheet-damage'), 5, page=a))
    T(a, 'sheet-close').first.click()
    T(a, 'open-heal').first.click()
    check('ZF5-AC5 "Heal or rest" opens the heal and rest sheet', V.wait_for(lambda: shown(a, 'sheet-heal'), 5, page=a))
    T(a, 'sheet-close').first.click()
    a.set_viewport_size({'width': 390, 'height': 844})


# ------------------------------------------------------------------ ZF5-AC6, AC7, AC8 (out of a fight)
def t_hot(b):
    a = S['a']
    open_party(a)
    tab(a, 'status')
    n0 = len(a.frames_out)
    a.wait_for_timeout(1500)
    note = T(a, 'hot-spell-note')
    check('ZF5-AC6 out of a fight, hot-spell-note says Heal is not on the Hotlist', V.shown(note) and NOTE in norm(V.txt(note)), V.txt(note))
    add = T(a, 'hot-add-spell')
    near = note.count() and note.first.evaluate("(e) => !!(e.querySelector('[data-testid=hot-add-spell]') || e.parentElement.querySelector('[data-testid=hot-add-spell]'))")
    check('ZF5-AC6 it comes with the existing hot-add-spell button', V.shown(add) and near, (add.count(), near))
    ops = [o for o in Z.ops(a, n0) if 'hot' in o.get('type', '').lower()]
    check('ZF5-AC6 nothing is put on the Hotlist by itself (no op, no spell or item in it)', not ops and not hot_names(a)
          and V.txt(T(a, 'fight-hot-cap')).startswith('Hotlist 0/'), (ops, V.txt(T(a, 'fight-hot-cap'))))
    check('ZF5-AC6 ... and the Gear tab shows Heal not pressed', heal_on_hotlist(a) is False)
    tab(a, 'status')
    empty = T(a, 'fight-hot-empty')
    check(f'ZF5-AC7 an empty Hotlist says "{EMPTY_HOT}"', V.shown(empty) and norm(V.txt(empty)).startswith(EMPTY_HOT), V.txt(empty))
    go = T(a, 'fight-hot-add')
    check('ZF5-AC7 with a button fight-hot-add "Add items", 44 px tall', V.shown(go) and norm(V.txt(go)) == 'Add items'
          and V.height_of(go) >= 43.5, (V.txt(go), V.height_of(go)))
    if V.shown(go):
        go.first.click()
        check('ZF5-AC7 "Add items" opens the Gear tab', V.wait_for(lambda: T(a, 'tab-kit').first.get_attribute('aria-selected') == 'true', 5, page=a))
        tab(a, 'status')

    # ZF5-AC8: a cast out of a fight
    heal = a.locator(ATTACKS).filter(has_text='Heal')
    if check('ZF5-AC8 setup: Heal is an action out of a fight', heal.count() == 1, heal.count()):
        heal.first.click()
        T(a, 'fight-confirm').first.click()
        check('ZF5-AC8 ZFP5 after a cast is confirmed the focus is on its result line',
              V.wait_for(lambda: focused(a, 'fight-result'), 8, page=a), active_desc(a))


def fill_hotlist(a):
    """Items on the Gear tab, then "Hotlist" on each until the Hotlist is full."""
    cap = int(re.search(r'/(\d+)', V.txt(T(a, 'fight-hot-cap'))).group(1))
    tab(a, 'kit')
    for i in range(cap):
        name = f'Chalk Stick {i + 1}'
        open_kit_add(a)
        T(a, 'kit-add-name').first.fill(name)
        kind = T(a, 'kit-add-kind')
        if kind.count() and kind.first.locator('option[value="consumable"]').count():
            kind.first.select_option('consumable')
        T(a, 'kit-add-go').first.click()
        V.wait_for(lambda: a.locator(tid_sel('kit-item')).filter(has_text=name).count() > 0, 8, page=a)
    tab(a, 'status')
    for i in range(cap):
        btn = a.locator(tid_sel('fight-pack-hot') + ':not([disabled])')
        if not btn.count():
            break
        n = len(hot_names(a))
        btn.first.click()
        V.wait_for(lambda: len(hot_names(a)) > n, 8, page=a)
    return cap


def t_full(b):
    a = S['a']
    end_fight()  # moving gear costs actions in a fight
    open_party(a)
    tab(a, 'status')
    cap = fill_hotlist(a)
    V.wait_for(lambda: V.txt(T(a, 'fight-hot-cap')).startswith(f'Hotlist {cap}/'), 8, page=a)
    check('ZF5-AC6 setup: the Hotlist is full', V.txt(T(a, 'fight-hot-cap')) == f'Hotlist {cap}/{cap}', V.txt(T(a, 'fight-hot-cap')))
    note = T(a, 'hot-spell-note')
    check(f'ZF5-AC6 with a full Hotlist the note says "{FULL}"', V.shown(note) and FULL in norm(V.txt(note)), V.txt(note))
    check('ZF5-AC6 ... with no hot-add-spell button to press', not shown(a, 'hot-add-spell'))
    ok, sw = V.no_sideways(a)
    check('AC-S4 390px: a full Hotlist gives no sideways scroll', ok, sw)
    # ZF5-AC8: an item used
    a.locator(tid_sel('fight-hot-item')).first.click()
    go = a.locator('[data-testid="fight-item-go"], [data-testid="fight-item-used"]')  # "Used it" for a plain item
    if check('ZF5-AC8 setup: the item sheet opens', V.wait_for(lambda: V.shown(go), 5, page=a)):
        a.wait_for_timeout(700)  # the moves just made are still redrawing the page
        go.first.click()
        ok = V.wait_for(lambda: focused(a, 'fight-result'), 8, page=a)
        a.wait_for_timeout(600)
        check('ZF5-AC8 after an item use is confirmed the focus is on its result line, never the body',
              ok and focused(a, 'fight-result'), (active_desc(a), V.txt(T(a, 'fight-result'))))


# ------------------------------------------------------------------ ZF5-AC3, AC8 in a fight
def t_fight(b):
    a = S['a']
    open_party(a)
    tab(a, 'status')
    if not check('ZF5-AC3 setup: the DM starts a fight with the crawlers surprising (round 0)', start_fight('crawlers')):
        return
    V.wait_for(lambda: shown(a, 'fight-turn'), 10, page=a)
    rnd = T(a, 'fight-round')
    check('ZF10-AC2 the player header clock shows the round in a fight (GC-AC8)',
          'Round' in V.txt(T(a, 'clock-round')), V.txt(T(a, 'clock-head')))
    check('ZF5-AC3 fight-turn is inside fight-round', rnd.locator(tid_sel('fight-turn')).count() == 1, rnd.count())
    got = fight_turn(a, TURNS[0])
    check(f'ZF5-AC3 round 0: "{TURNS[0]}"', got == TURNS[0], got)
    check('ZF5-AC3 round 0 keeps "Round 0" and the actions left', 'Round 0' in V.txt(rnd) and shown(a, 'actions-left'), V.txt(rnd))
    bg = a.evaluate("""() => { const e = document.querySelector('[data-testid="fight-round"]');
        return getComputedStyle(e).backgroundColor; }""")
    rgb = [int(x) for x in re.findall(r'\d+', bg)[:3]]
    check('ZF5-AC3 fight-round is black (and gold)', rgb and max(rgb) < 60, bg)
    check('ZF5-AC6 in a fight hot-spell-note is gone', not shown(a, 'hot-spell-note') and not shown(a, 'hot-add-spell'))
    size = T(a, 'fight-turn').first.evaluate('(e) => parseFloat(getComputedStyle(e).fontSize)') if T(a, 'fight-turn').count() else 0
    check('AC-S1 fight-turn is at least 14 px', size >= 14, size)
    for step, n in ((1, 1), (2, 2), (3, 3), (4, 4), (5, 5)):
        next_step()
        got = fight_turn(a, TURNS[step])
        check(f'ZF5-AC3 step {n}: "{TURNS[step]}"', got == TURNS[step], got)
        check(f'ZF5-AC3 step {n}: "Round 1" stays', 'Round 1' in V.txt(rnd), V.txt(rnd))
    # round 2, crawlers' step: the first screen
    for _ in range(4):
        next_step()
    got = fight_turn(a, TURNS[4])
    check('ZF5-AC1 setup: the crawlers\' step, one mob', 'Round 2' in V.txt(rnd) and a.locator(tid_sel('fight-enemy')).count() == 1,
          (V.txt(rnd), a.locator(tid_sel('fight-enemy')).count()))
    open_party(a)
    tab(a, 'status')
    V.wait_for(lambda: shown(a, 'fight-turn'), 3, page=a)
    a.evaluate('() => window.scrollTo(0, 0)')
    a.wait_for_timeout(500)
    bar = a.evaluate("""() => { const t = document.getElementById('tabs'); if (!t) return null;
        const bar = getComputedStyle(t).position === 'fixed' ? t : (t.closest('nav') || t);
        return { top: bar.getBoundingClientRect().top, y: scrollY }; }""")
    check('ZF5-AC1 setup: scrolled to the top, the tab bar is at the bottom', bar and bar['y'] == 0 and bar['top'] < 844, bar)
    atk = boxes(a, ATTACKS)
    parts = {'fight-top': rect(a, tid_sel('fight-top')), 'fight-round': rect(a, tid_sel('fight-round')),
             'attack 1': atk[0] if atk else None, 'attack 2': atk[1] if len(atk) > 1 else None, 'Evade': rect(a, tid_sel('open-evade'))}
    for name, r in parts.items():
        check(f'ZF5-AC1 ZFP3 390x844: {name} is inside the first screen above the tab bar',
              bar and r and r['top'] >= 0 and r['bottom'] <= bar['top'] + 1, (r, bar))
    for scheme in V.SCHEMES:
        a.emulate_media(color_scheme=scheme)
        v = V.axe(a)
        check(f'AC-S4 axe: the Fight tab in a fight at 390 px ({scheme})', not v, v)
    a.emulate_media(color_scheme='light')
    a.screenshot(path=f'{V.REPORTS}/zf-fight-390.png')
    for w in WIDTHS:
        a.set_viewport_size({'width': w, 'height': 844})
        a.wait_for_timeout(250)
        ok, sw = V.no_sideways(a)
        check(f'AC-S4 the Fight tab in a fight: no sideways scroll at {w} px', ok, sw)
    a.set_viewport_size({'width': 390, 'height': 844})

    # ZF5-AC8: a refused attack, then two attacks that use the actions up
    def pick_and_confirm():
        a.locator(ATTACKS).filter(has_text='Unarmed').first.click()
        tgt = a.locator(tid_sel('fight-enemy') + '[data-letter="A"] ' + tid_sel('fight-target'))
        V.wait_for(lambda: tgt.count() > 0, 5, page=a)
        if tgt.first.get_attribute('aria-checked') != 'true':
            tgt.first.click()
        n0 = len(a.frames_out)
        T(a, 'fight-confirm').first.click()
        V.wait_for(lambda: Z.ops(a, n0), 8, page=a)

    S['mangle'] = True
    pick_and_confirm()
    S['mangle'] = False
    V.wait_for(lambda: shown(a, 'fight-result'), 8, page=a)
    a.wait_for_timeout(500)
    check('ZF5-AC8 ZFP5 after an attack is refused the focus is on its result line, never the body',
          focused(a, 'fight-result'), (V.txt(T(a, 'fight-result')), active_desc(a)))
    for i in (1, 2):
        open_party(a)
        tab(a, 'status')
        V.wait_for(lambda: shown(a, 'fight-turn'), 4, page=a)
        pick_and_confirm()
        ok = V.wait_for(lambda: focused(a, 'fight-result'), 8, page=a)
        a.wait_for_timeout(600)
        check(f'ZF5-AC8 after attack {i} is confirmed the focus is on its result line, never the body',
              ok and focused(a, 'fight-result'), active_desc(a))
    got = fight_turn(a, USED_UP)
    check(f'ZF5-AC3 ZFP6 with no actions left: "{USED_UP}"', got == USED_UP, got)
    end_fight()


# ------------------------------------------------------------------ ZF5-AC3 when the crawler can't act
def t_dying(b):
    a = S['a']
    open_party(a)
    tab(a, 'status')
    if not check('ZF5-AC3 setup: a new fight for the Dying crawler', start_fight('none')):
        return
    V.wait_for(lambda: shown(a, 'fight-turn'), 10, page=a)
    rest_full(a)
    damage(a, 10)
    got = fight_turn(a, DYING)
    check(f'ZF5-AC3 a Dying crawler reads "{DYING}"', got == DYING, got)
    for _ in range(8):
        if shown(a, 'dead-banner') or not T(a, 'dying-tick').count():
            break
        T(a, 'dying-tick').first.click()
        a.wait_for_timeout(500)
    got = fight_turn(a, DEAD)
    check(f'ZF5-AC3 a dead crawler reads "{DEAD}"', got == DEAD, got)
    end_fight()


# ------------------------------------------------------------------ ZF6 gear slots
def slot_style(p, slot):
    return p.evaluate("""(s) => { const e = document.querySelector(`[data-testid="kit-pos"][data-slot="${s}"]`); if (!e) return null;
        const c = getComputedStyle(e); const out = c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0;
        return { style: out ? c.outlineStyle : c.borderTopStyle, color: out ? c.outlineColor : c.borderTopColor,
                 bg: c.backgroundColor, text: e.textContent.trim(), label: e.getAttribute('aria-label') }; }""", slot)


def rgb(s):
    n = [float(x) for x in re.findall(r'[\d.]+', s or '')]
    if not n:
        return None
    return [x * 255 for x in n[:3]] if s.startswith('color(') else n[:3]


def t_gear(b):
    a = S['a']
    open_party(a)
    tab(a, 'kit')
    V.wait_for(lambda: a.locator(tid_sel('kit-pos') + '[data-slot="held1"]').count() > 0, 10, page=a)
    for scheme in V.SCHEMES:
        a.emulate_media(color_scheme=scheme)
        full, empty = slot_style(a, 'held1'), slot_style(a, 'eyes')
        if not check(f'ZF6-AC1 setup ({scheme}): a filled slot (Hand 1) and an empty one (eyes)', full and empty, (full, empty)):
            continue
        g, f = rgb(empty['color']), rgb(full['color'])
        check(f'ZF6-AC1 ({scheme}): an empty slot has a grey dashed outline', empty['style'] == 'dashed' and g
              and max(g) - min(g) <= 60, empty)
        check(f'ZF6-AC1 ({scheme}): a filled slot has a green solid outline', full['style'] == 'solid' and f
              and f[1] > f[0] + 30 and f[1] >= f[2], full)
        red = [x for x in (empty['color'], empty['bg'], full['color'], full['bg'])
               if rgb(x) and not x.endswith(' 0)') and rgb(x)[0] - max(rgb(x)[1:]) > 60]
        check(f'ZF6-AC1 ({scheme}): red is used for neither', not red, (empty, full))
        check(f'ZF6-AC1 ({scheme}): the word "empty" and the item\'s name stay', 'empty' in (empty['label'] or '').lower()
              and 'Warhammer' in full['text'], (empty['label'], full['text']))
        v = V.axe(a)
        check(f'AC-S4 axe: the Gear tab at 390 px ({scheme})', not v, v)
    a.emulate_media(color_scheme='light')
    for w in WIDTHS:
        a.set_viewport_size({'width': w, 'height': 844})
        a.wait_for_timeout(250)
        ok, sw = V.no_sideways(a)
        check(f'AC-S4 the Gear tab: no sideways scroll at {w} px', ok, sw)
    a.set_viewport_size({'width': 390, 'height': 844})


# ------------------------------------------------------------------ ZF7 the player's Sheet
FOLDS = ('sheet-fold-background', 'sheet-fold-skills', 'sheet-fold-add')
INSIDE = {'sheet-fold-background': 'sheet-baggage-trauma', 'sheet-fold-skills': 'edit-skill', 'sheet-fold-add': 'add-skill-go'}


def folds(p):
    return {f: p.evaluate("""(t) => { const e = document.querySelector(`[data-testid="${t}"]`); if (!e) return null;
        const s = e.querySelector('summary');
        return { tag: e.tagName, open: e.open, sum: s ? s.textContent.replace(/\\s+/g, ' ').trim() : null,
                 h: s ? s.getBoundingClientRect().height : 0 }; }""", f) for f in FOLDS}


def inside_shown(p, f):
    loc = p.locator(tid_sel(INSIDE[f]))
    return loc.count() > 0 and loc.first.is_visible()


def t_sheet(b):
    a = S['a']
    open_party(a)
    tab(a, 'edit')
    V.wait_for(lambda: shown(a, 'view-edit'), 8, page=a)
    st = folds(a)
    if not check('ZF7-AC1 the player\'s Sheet has three details: Background, Skills, Add a skill',
                 all(st[f] and st[f]['tag'] == 'DETAILS' for f in FOLDS), st):
        return
    check('ZF7-AC1 they are closed at first', not any(st[f]['open'] for f in FOLDS) and not any(inside_shown(a, f) for f in FOLDS), st)
    n = a.locator(tid_sel('edit-skill')).count()
    check('ZF7-AC1 the Background summary names it', 'Background' in st['sheet-fold-background']['sum'], st)
    check(f'ZF7-AC1 the Skills summary says what is inside ("Skills · {n}")', n > 0 and
          re.search(rf'Skills\s*·\s*{n}\b', st['sheet-fold-skills']['sum']), st)
    check('ZF7-AC1 the Add a skill summary names it', 'Add a skill' in st['sheet-fold-add']['sum'], st)
    check('AC-S4 390px: each summary is a 44 px target', all(st[f]['h'] >= 43.5 for f in FOLDS), st)
    for f in FOLDS:
        open_fold(a, f)
        check(f'ZF7-AC1 opening {f} shows what is in it', inside_shown(a, f), folds(a)[f])
    box = T(a, 'sheet-baggage-regrets')
    if box.count() and box.first.is_visible():
        box.first.fill('Left the gas on')
        box.first.press('Tab')
        a.wait_for_timeout(800)
    st = folds(a)
    check('ZF7-AC1 the open state survives a redraw (an edit)', all(st[f] and st[f]['open'] for f in FOLDS), st)
    tab(a, 'kit')
    tab(a, 'edit')
    st = folds(a)
    check('ZF7-AC1 ... and a tab change', all(st[f] and st[f]['open'] for f in FOLDS), st)
    for scheme in V.SCHEMES:
        a.emulate_media(color_scheme=scheme)
        v = V.axe(a)
        check(f'AC-S4 axe: the player\'s Sheet with the folds open at 390 px ({scheme})', not v, v)
    a.emulate_media(color_scheme='light')
    for w in WIDTHS:
        a.set_viewport_size({'width': w, 'height': 844})
        a.wait_for_timeout(250)
        ok, sw = V.no_sideways(a)
        check(f'AC-S4 the player\'s Sheet: no sideways scroll at {w} px', ok, sw)
    a.set_viewport_size({'width': 390, 'height': 844})
    body = []
    for t in Z.tabs_of(a):
        tab(a, t)
        if re.search(r'\bGM\b', a.inner_text('body')):
            body.append(t)
    check('AC-S3 the player\'s party page says "DM", never "GM"', not body, body)

    # levels to spend: Skills is open at first
    ctx = Z.ctx_for(R, b, S, Z.GM, 'gm-level')
    g = ctx.new_page()
    open_party(g, 1200, 900)
    tab(g, 'party')
    g.locator(tid_sel('party-row')).filter(has_text='Juno').first.click()
    tab(g, 'edit')
    T(g, 'lvl-reason').first.select_option('hours')
    T(g, 'lvl-all').first.evaluate('e => { if (e.checked) e.click(); }')
    T(g, 'lvl-go').first.click()
    T(g, 'lvl-confirm').first.click()
    g.wait_for_timeout(800)
    ctx.close()
    open_party(a)
    tab(a, 'edit')
    V.wait_for(lambda: shown(a, 'level-card'), 10, page=a)
    st = folds(a)
    check('ZF7-AC1 with levels to spend, Skills is open at first', shown(a, 'level-card') and st['sheet-fold-skills'] and st['sheet-fold-skills']['open'], st)
    check('ZF7-AC1 ... and Background and Add a skill are still closed', st['sheet-fold-background'] and not st['sheet-fold-background']['open']
          and not st['sheet-fold-add']['open'], st)


def main():
    print('# test_zf_party.py (SPEC Workstream ZF, party page) against wrangler dev, table config', flush=True)
    v8cov.reset()
    if not check('ZF dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=Z.EMAILS, gm=f'{Z.GM},{Z.GM2}', tag='zf-party')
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
            if 'a' in S:
                section('AC-S2 ZF4-AC2 header', t_header, b)
                section('ZF4-AC1 DM header', t_dm_header, b)
                section('ZF5-AC2 health', t_health, b)
                section('ZF5-AC4 ZF5-AC5 attacks', t_attacks, b)
                section('ZF5-AC6 ZF5-AC7 ZF5-AC8 Hotlist', t_hot, b)
                section('ZF6 gear', t_gear, b)
                section('ZF5-AC1 ZF5-AC3 ZF5-AC8 fight', t_fight, b)
                section('ZF5-AC6 ZF5-AC8 full Hotlist', t_full, b)
                section('ZF7 sheet', t_sheet, b)
                section('ZF5-AC3 dying and dead', t_dying, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZF party')
    R.finish()


if __name__ == '__main__':
    main()
