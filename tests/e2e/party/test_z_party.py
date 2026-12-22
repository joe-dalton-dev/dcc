#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZA on the party page /p/<id>: the GM's tab labels (ZA2-AC6) and phones and layout
(ZA5-AC1 to AC5), against `wrangler dev` with the demo config (tests/support/vcommon.py starts it, as the V suites do).
The party page is the same code on the demo and the table (tests/e2e/table/test_z_table.py covers the table's own
words). Written from docs/SPEC.md "Workstream ZA" and the page as it was before it (commit 0317882); nothing here
reads the Z build.

Usage: node build.mjs && python3 tests/e2e/party/test_z_party.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_z_party.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh runs the party suites by name: it needs a line for this file in its "live party" step.

Setup: the GM starts a live party from /tracker/ (party-start), a player opens the invite link at 390 px and claims
Marcus; the player then adds five consumable items on the Gear tab and moves them to the Hotlist (fight-pack-hot).

Readings (where the spec leaves a detail open):
ZP1 ZA2-AC6 tab labels are read as test_player_tabs.py reads them (textContent, case ignored).
ZP2 ZA5-AC1 the Fight tab's regions, each the union box of its elements, in the order of the spec:
      health card    fight-top
      attacks        every fight-action
      Hotlist        fight-hot-item, fight-hot-empty, fight-hot-cap
      enemies        fight-enemies (or fight-no-fight)
      party          party-strip
      other rows     every fight-more (ZF5-AC5 moved open-heal up beside open-damage, right after the attacks)
      inventory      fight-hands, fight-pack-item, fight-junk
    "One column, in this order": each region starts at or below the bottom of the one before it (1 px slack). Regions
    that are not on the page are skipped (the health card, attacks, Hotlist, party and inventory must be there).
    "Not clipped at 360 px": no horizontal scroll of the page (documentElement.scrollWidth <= clientWidth + 1), and no
    visible element inside fight-view reaches past the viewport's right edge.
ZP3 ZA5-AC2 "a single row": every fight-hot-item has the same top (2 px slack); their common parent computes overflow-x
    auto or scroll; when its scrollWidth is over its clientWidth, setting scrollLeft moves it (it scrolls sideways).
    Each item is at least 44 x 44 px. The check is made at 360 and 390 px.
ZP4 ZA5-AC4 the tab bar is #tabs (or the <nav> holding it) when it computes position fixed. Then, on every tab of
    the claimed player (and of the GM) at 390 px, after scrolling to the end of the page, the visible control
    (button, a[href], input, select, textarea) lowest on the page, outside the bar and not itself pinned (fixed, such
    as the confirm bar or a toast), ends at or above the bar's top.
ZP5 ZA5-AC5 (ZF4-AC2: under 600 px read with header-menu open, and again at 700 px) "one live indicator": in the page header (#hdr or the header element), once Live, exactly one visible
    element's own text starts with "Live", and it is save-state. conn-state, if rendered, is not visible while Live.
"""
import sys, os, re, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
from zf_phone import open_menu  # noqa: E402  (SPEC ZF)
from kit_fold import open_kit_add  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_z_party')
check, section, T, S = R.check, R.section, V.T, R.S
SIX = ['party', 'status', 'roll', 'kit', 'log', 'edit']
GM_LABELS = ['party', 'status', 'roll', 'gear', 'log', 'sheet']
ITEMS = ['Brass Spoon', 'Tin Cup', 'Rope Coil', 'Chalk Stick', 'Lamp Oil']


def tabs_of(p):
    return p.evaluate("""() => [...document.querySelectorAll('[role=tab][data-testid^="tab-"], [data-testid^="tab-"][data-act="tab"]')]
        .map((e) => [e.getAttribute('data-testid').slice(4), (e.textContent || '').replace(/\\s+/g, ' ').replace(/^[^A-Za-z0-9]+/, '').trim().toLowerCase()])""")


def tab(p, name):
    t = T(p, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        t.first.click()
        p.wait_for_timeout(150)


def live(p):
    return V.wait_for(lambda: p.evaluate('() => !!window.__dccParty && window.__dccParty.status() === "open"'), 15, page=p)


# ------------------------------------------------------------------ setup
def t_setup(b):
    base = S['base']
    G = V.new_ctx(R, b, base, 'gm')
    S['G'] = G
    g = G.new_page()
    g.goto(base + '/tracker/')
    T(g, 'party-start').first.wait_for(timeout=15000)
    T(g, 'party-start').first.click()
    g.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    T(g, 'party-links').first.wait_for(timeout=15000)
    inv = V.wait_for(lambda: V.link_in(g, 'link-invite'), 10, page=g)
    if not check('Z setup: a demo party with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['g'], S['inv'] = inv['id'], g, inv
    P = V.new_ctx(R, b, base, 'player', vp=(390, 800))
    S['P'] = P
    p = P.new_page()
    p.goto(inv['url'])
    btn = p.locator('[data-testid="join-claim"], [data-testid="claim"]').filter(has_text='Marcus')
    if V.wait_for(lambda: btn.count() > 0, 15, page=p):
        btn.first.click()
    else:
        tab(p, 'party')
        row = p.locator('[data-testid="party-row"]').filter(has_text='Crawler Marcus')
        rid = row.first.get_attribute('data-id') if row.count() else None
        p.locator(f'[data-testid="claim"][data-id="{rid}"]').first.click()
    ok = V.wait_for(lambda: T(p, 'tab-party').count() == 0 and T(p, 'tab-status').count() == 1, 15, page=p)
    if not check('Z setup: the player claimed Marcus (four tabs)', ok, tabs_of(p)):
        raise RuntimeError('no claim')
    S['p'] = p
    live(p)
    # five consumables, then the Hotlist
    tab(p, 'kit')
    for name in ITEMS:
        open_kit_add(p)
        T(p, 'kit-add-name').first.fill(name)
        kind = T(p, 'kit-add-kind')
        if kind.count() and kind.first.locator('option[value="consumable"]').count():
            kind.first.select_option('consumable')
        T(p, 'kit-add-go').first.click()
        V.wait_for(lambda: p.locator('[data-testid="kit-item"]').filter(has_text=name).count() > 0, 8, page=p)
    tab(p, 'status')
    for name in ITEMS:
        hot = p.locator('[data-testid="fight-pack-item"]').filter(has_text=name).locator('[data-testid="fight-pack-hot"]')
        if hot.count() and hot.first.is_enabled():
            hot.first.click()
            V.wait_for(lambda: p.locator('[data-testid="fight-hot-item"]').filter(has_text=name).count() > 0, 8, page=p)
    n = p.locator('[data-testid="fight-hot-item"]').count()
    check('ZA5-AC2 setup: the player\'s Hotlist holds the five items (fight-hot-item)', n >= 5, n)


# ------------------------------------------------------------------ ZA2-AC6
def t_tabs(b):
    g = S['g']
    t = tabs_of(g)
    check('ZA2-AC6 the GM\'s tabs on /p/<id> read Party, Status, Roll, Gear, Log, Sheet (ids unchanged)',
          t == [[i, lbl] for i, lbl in zip(SIX, GM_LABELS)], t)


# ------------------------------------------------------------------ ZA5-AC1 order and no clipping
REGIONS = """() => {
  const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const grp = (sel) => { const els = [...document.querySelectorAll(sel)].filter(vis); if (!els.length) return null;
    const r = els.map((e) => e.getBoundingClientRect());
    return { top: Math.min(...r.map((x) => x.top)), bottom: Math.max(...r.map((x) => x.bottom)),
             left: Math.min(...r.map((x) => x.left)), right: Math.max(...r.map((x) => x.right)), n: els.length }; };
  const T = (ids) => ids.map((i) => `[data-testid="${i}"]`).join(', ');
  const fv = document.querySelector('[data-testid="fight-view"]');
  // ZA5-AC2: the Hotlist row scrolls sideways on purpose, so what sits inside a sideways scroller is not clipped
  const inScroller = (e) => { for (let a = e.parentElement; a && a !== fv; a = a.parentElement) {
    const ox = getComputedStyle(a).overflowX; if ((ox === 'auto' || ox === 'scroll') && a.getBoundingClientRect().right <= window.innerWidth + 1) return true; } return false; };
  const wide = fv ? [...fv.querySelectorAll('*')].filter(vis).filter((e) => !inScroller(e)).filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1)
    .slice(0, 5).map((e) => (e.getAttribute('data-testid') || e.tagName) + ' ' + Math.round(e.getBoundingClientRect().right)) : ['no fight-view'];
  return { regions: [
      ['health', grp(T(['fight-top']))], ['attacks', grp(T(['fight-action', 'open-damage', 'open-heal']))],
      ['hotlist', grp(T(['fight-hot-item', 'fight-hot-empty', 'fight-hot-cap']))],
      ['enemies', grp(T(['fight-enemies', 'fight-no-fight']))], ['party', grp(T(['party-strip']))],
      ['other', grp(T(['fight-more']))], ['inventory', grp(T(['fight-hands', 'fight-pack-item', 'fight-junk']))]],
    sw: [document.documentElement.scrollWidth, document.documentElement.clientWidth], wide };
}"""
MUST = ['health', 'attacks', 'hotlist', 'party', 'inventory']


def t_order(b):
    p = S['p']
    for w in (390, 360, 599):
        p.set_viewport_size({'width': w, 'height': 800})
        tab(p, 'status')
        p.wait_for_timeout(300)
        st = p.evaluate(REGIONS)
        regs = [(n, r) for n, r in st['regions'] if r]
        names = [n for n, _ in regs]
        check(f'ZA5-AC1 ZP2 {w}px: the Fight tab shows the health card, attacks, Hotlist, party and inventory', all(m in names for m in MUST), names)
        bad = [(regs[i - 1][0], n, round(regs[i - 1][1]['bottom']), round(r['top'])) for i, (n, r) in enumerate(regs)
               if i and r['top'] < regs[i - 1][1]['bottom'] - 1]
        check(f'ZA5-AC1 ZP2 {w}px: one column, in order health, attacks and spells, Hotlist, enemies, party, the other rows, inventory',
              not bad and names == [n for n in ['health', 'attacks', 'hotlist', 'enemies', 'party', 'other', 'inventory'] if n in names], (names, bad))
        if w == 360:
            check('ZA5-AC1 ZP2 360px: no horizontal overflow of the page', st['sw'][0] <= st['sw'][1] + 1, st['sw'])
            check('ZA5-AC1 ZP2 360px: no card\'s content reaches past the right edge (nothing clipped)', not st['wide'], st['wide'])
            p.screenshot(path=f'{V.REPORTS}/z-fight-360.png', full_page=True)
    p.set_viewport_size({'width': 390, 'height': 800})


# ------------------------------------------------------------------ ZA5-AC2 the Hotlist row
HOT = """() => { const it = [...document.querySelectorAll('[data-testid="fight-hot-item"]')].filter((e) => e.getClientRects().length);
  if (!it.length) return null;
  const tops = it.map((e) => Math.round(e.getBoundingClientRect().top));
  const sizes = it.map((e) => [Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().height)]);
  const row = it[0].parentElement; const same = it.every((e) => e.parentElement === row);
  const ox = getComputedStyle(row).overflowX;
  const before = row.scrollLeft; row.scrollLeft = 120; const moved = row.scrollLeft !== before; row.scrollLeft = before;
  return { n: it.length, tops, sizes, same, ox, sw: row.scrollWidth, cw: row.clientWidth, moved,
           page: [document.documentElement.scrollWidth, document.documentElement.clientWidth] }; }"""


def t_hotlist(b):
    p = S['p']
    for w in (360, 390):
        p.set_viewport_size({'width': w, 'height': 800})
        tab(p, 'status')
        p.wait_for_timeout(300)
        h = p.evaluate(HOT)
        if not check(f'ZA5-AC2 {w}px: the Hotlist items are on the Fight tab', h and h['n'] >= 2, h):
            continue
        check(f'ZA5-AC2 ZP3 {w}px: the Hotlist is a single row', max(h['tops']) - min(h['tops']) <= 2 and h['same'], h)
        check(f'ZA5-AC2 ZP3 {w}px: it scrolls sideways (overflow-x auto or scroll)', h['ox'] in ('auto', 'scroll'), h)
        if h['sw'] > h['cw'] + 1:
            check(f'ZA5-AC2 ZP3 {w}px: when the row does not fit it scrolls sideways', h['moved'], h)
        check(f'ZA5-AC2 ZP3 {w}px: each item keeps a 44 px tap target', all(x >= 44 and y >= 44 for x, y in h['sizes']), h['sizes'])
        check(f'ZA5-AC2 {w}px: the page itself does not scroll sideways', h['page'][0] <= h['page'][1] + 1, h['page'])
    p.set_viewport_size({'width': 390, 'height': 800})


# ------------------------------------------------------------------ ZA5-AC3 on the party page
def t_fold(b):
    p = S['p']
    p.reload()
    p.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
    live(p)
    tab(p, 'kit')
    p.wait_for_timeout(300)
    shown = [t for t in ('kit-add-name', 'kit-add-go', 'kit-add-code', 'kit-add-code-go') if V.shown(T(p, t))]
    btn = T(p, 'kit-add-open')
    check('ZA5-AC3 party page Gear tab: kit-add-open reads "Add an item"', V.shown(btn) and V.txt(btn) == 'Add an item', V.txt(btn))
    check('ZA5-AC3 party page Gear tab: the form and the share-code box start folded', not shown, shown)
    if V.shown(btn):
        btn.first.click()
        check('ZA5-AC3 party page: opening shows kit-add-name and kit-add-code', V.wait_for(lambda: V.shown(T(p, 'kit-add-name'))
              and V.shown(T(p, 'kit-add-code')), 3, page=p))


# ------------------------------------------------------------------ ZA5-AC4 room for the tab bar
BAR = """() => { const t = document.getElementById('tabs'); if (!t) return null;
  const bar = getComputedStyle(t).position === 'fixed' ? t : (t.closest('nav') || t);
  const fixed = getComputedStyle(bar).position === 'fixed';
  window.scrollTo(0, document.documentElement.scrollHeight);
  const top = bar.getBoundingClientRect().top;
  const pinned = (e) => { for (let x = e; x && x !== document.body; x = x.parentElement) if (getComputedStyle(x).position === 'fixed') return true; return false; };
  const ctl = [...document.querySelectorAll('button, a[href], input, select, textarea')].filter((e) => !bar.contains(e)
      && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && !pinned(e));
  let last = null;
  for (const e of ctl) { const r = e.getBoundingClientRect(); if (!last || r.bottom > last.bottom) last = { bottom: r.bottom, id: e.getAttribute('data-testid') || e.tagName + ' ' + e.textContent.trim().slice(0, 30) }; }
  return { fixed, top, last }; }"""


def room(p, who, tabs):
    for t in tabs:
        tab(p, t)
        p.wait_for_timeout(300)
        st = p.evaluate(BAR)
        if not check(f'ZA5-AC4 ZP4 {who} {t} tab: the tab bar is found', st, st):
            continue
        if not st['fixed']:
            check(f'ZA5-AC4 ZP4 {who} {t} tab: the bar is not fixed here, so it covers nothing', True)
            continue
        check(f'ZA5-AC4 ZP4 {who} {t} tab: the last control scrolls fully above the fixed tab bar',
              st['last'] and st['last']['bottom'] <= st['top'] + 1, st)


def t_room(b):
    room(S['p'], 'player', ['status', 'roll', 'kit', 'edit'])
    g = S['g']
    g.set_viewport_size({'width': 390, 'height': 800})
    room(g, 'GM', SIX)
    g.set_viewport_size({'width': 1200, 'height': 900})


# ------------------------------------------------------------------ ZA5-AC5 one live indicator
LIVE = """() => { const h = document.getElementById('hdr') || document.querySelector('header'); if (!h) return null;
  const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
  const lv = [...h.querySelectorAll('*')].filter(vis).filter((e) => /^Live\\b/.test(own(e) || (e.children.length ? '' : e.textContent.trim())));
  const conn = h.querySelector('[data-testid="conn-state"]');
  return { live: lv.map((e) => e.getAttribute('data-testid') || e.tagName), save: (h.querySelector('[data-testid="save-state"]') || {}).textContent || null,
           conn: conn ? { shown: vis(conn), text: conn.textContent.trim() } : null }; }"""


def t_live(b):
    for who in ('g', 'p'):
        p = S[who]
        live(p)
        tab(p, 'status')
        name = 'GM' if who == 'g' else 'player'
        vp = p.viewport_size
        if vp['width'] < 600:
            # ZF4-AC2: on a phone no live pill shows in the closed row while live
            st = p.evaluate(LIVE)
            check(f'ZA5-AC5 ZF4-AC2 {name} {vp["width"]}px: no live pill in the closed header row', st and not st['live'], st)
            open_menu(p)
            st = p.evaluate(LIVE)
            check(f'ZA5-AC5 ZF4-AC2 {name} {vp["width"]}px: with the menu open, no live indicator but save-state',
                  st and st['live'] in ([], ['save-state']), st)
            p.set_viewport_size({'width': 700, 'height': vp['height']})  # ZF4-AC2: from 600 px unchanged
            p.wait_for_timeout(200)
        st = p.evaluate(LIVE)
        check(f'ZA5-AC5 ZP5 {name}: save-state stays (Live)', st and st['save'] and st['save'].strip().startswith('Live'), st)
        check(f'ZA5-AC5 ZP5 {name}: the header shows one live indicator, save-state', st and st['live'] == ['save-state'], st)
        check(f'ZA5-AC5 ZP5 {name}: the party bar\'s second "Live" pill is gone', st and (not st['conn'] or not st['conn']['shown']), st)
        p.set_viewport_size(vp)


def main():
    print('# test_z_party.py (SPEC Workstream ZA, party page) against wrangler dev, demo config', flush=True)
    v8cov.reset()
    if not check('Z dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/tracker/index.html'), ROOT):
        return R.finish()
    srv = V.Server('demo', tag='z-party')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('Z wrangler dev starts (demo config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'] = srv.base
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('Z setup', t_setup, b)
            if 'p' in S:
                section('ZA2-AC6 tabs', t_tabs, b)
                section('ZA5-AC5 live', t_live, b)
                section('ZA5-AC1 order', t_order, b)
                section('ZA5-AC2 hotlist', t_hotlist, b)
                section('ZA5-AC4 room', t_room, b)
                section('ZA5-AC3 fold', t_fold, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('Z party')
    R.finish()


if __name__ == '__main__':
    main()
