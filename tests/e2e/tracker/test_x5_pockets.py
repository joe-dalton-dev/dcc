#!/usr/bin/env python3
"""Browser tests for SPEC X5 "Extra Hotlist slots from worn gear" on two pages: the tracker's Gear tab (AC4: kit-hot-count,
the Hotlist slot strip kit-hot-slots with kit-hot-slot, kit-hot-extra, the doll badge kit-pos-hot; AC3 seen from the page:
taking the pockets off sends the overflow back to the pack) and the library item form (AC6). AC7 (style, axe at 390 and
1200 px, light and dark, no sideways scroll, zero console errors) covers both. The Fight tab is in
tests/e2e/party/test_x5_fight_pockets.py.

Usage: node build.mjs && python3 tests/e2e/tracker/test_x5_pockets.py            (file mode: dist/tracker.html, dist/library.html)
       python3 tests/e2e/tracker/test_x5_pockets.py --base-url http://127.0.0.1:8790/tracker/   (served; library at /library/)
Writes reports/test_x5_pockets.json and screenshots in reports/x5-pockets-shots/. Check ids start with the AC id and end with
the viewport width. Exit 1 if any check failed. Every item here is invented.

Readings (the spec leaves these open):
X5-R1  The strip `kit-hot-slots` holds M `kit-hot-slot` elements with `data-index` 0..M-1 in order; base slots first, then
       the pocket slots. `data-filled` is "true"/"false". `data-source` is `base` or the giving item's id (its `kit-item`
       row's `data-id`).
X5-R2  A pocket slot says which item gave it in `title` or `aria-label` (either, as a substring); a filled slot shows the
       Hotlist item's name in its text.
X5-R3  `kit-hot-extra` is one element per giving item (many), text `+4 from <item name>`.
X5-R4  `kit-pos-hot` is inside the `kit-pos` cell of the slot the giving item is worn in, text `+4 Hotlist`.
X5-R5  The library benefit kind option has value `hotlist` and text `+X Hotlist slots`; its number goes in
       `item-benefit-x`; with no text typed the preview line reads `+4 Hotlist slots`.
X5-R6  Taking the pockets off through the row menu (`kit-item-pack`) moves the overflow in one step; the newest Hotlist
       items (last added) are the ones sent to the pack.
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'library'))
sys.path.insert(0, ROOT + '/tests/support')
import test_kit_slots as KS  # noqa: E402  (Gear tab helpers; its main() is not run)
import test_library as TL  # noqa: E402  (library page helpers)
from common import setup, inject_axe, served_checks, SERVED, BASE_URL  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

T, shown, txt, fill, tab = KS.T, KS.shown, KS.txt, KS.fill, KS.tab
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/x5-pockets-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
TIMEOUT = 5000
TRACKER_URL = KS.URL
LIBRARY_URL = BASE_URL.replace('/tracker/', '/library/') if SERVED else 'file://' + ROOT + '/dist/library.html'
passed, failed = [], []
VW = ''
ERRORS = []

POCKETS = {'v': 1, 'name': 'Seam Pocket Trousers', 'kind': 'armour', 'tier': 'silver', 'slot': 'legs',
           'benefits': [{'kind': 'hotlist', 'x': 4, 'when': 'equipped', 'text': 'Four deep pockets'}]}
APRON = {'v': 1, 'name': 'Tool Apron', 'kind': 'accessory', 'tier': 'silver', 'slot': 'waist',
         'benefits': [{'kind': 'hotlist', 'x': 3, 'when': 'equipped'}]}


def pebble(i):
    return {'v': 1, 'name': f'Pebble {i}', 'kind': 'gear', 'tier': 'bronze'}


def check(cid, cond, detail=''):
    cid = f'{cid} @{VW}' if VW else cid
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
        lines = str(e).splitlines()
        waiting = next((x.strip() for x in lines if 'waiting for' in x), '')
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {lines[0] if lines else ""} {waiting}')


def watch(page, tag):
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    page.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and ERRORS.append(f'{tag} console: {m.text}'))


def norm(s):
    return re.sub(r'\s+', ' ', (s or '').replace(' ', ' ')).strip()


def count_text(page):
    return norm(txt(T(page, 'kit-hot-count')))


def slots(page):
    return page.locator('[data-testid="kit-hot-slots"] [data-testid="kit-hot-slot"]')


def attrs(page, name):
    return [slots(page).nth(i).get_attribute(name) for i in range(slots(page).count())]


def label_of(loc):
    return (loc.get_attribute('title') or '') + ' ' + (loc.get_attribute('aria-label') or '')


def row(page, name):
    return page.locator('[data-testid="kit-item"]').filter(has_text=name).first


def row_act(page, name, tid):
    r = row(page, name)
    r.locator('[data-testid="kit-item-menu"]').first.click()
    r.locator(f'[data-testid="{tid}"]').first.click()


def add(page, rec):
    e = KS.add_item(page, rec)
    return e['id']


def wear(page, name):
    row_act(page, name, 'kit-item-equip')
    if shown(T(page, 'kit-preview-ok')):
        T(page, 'kit-preview-ok').first.click()


def to_hot(page, name):
    row_act(page, name, 'kit-item-hot')


def hot_names(page):
    return [e['item']['name'] for e in KS.kit(page)['items'] if e['at'] == 'hot']


def style_sig(loc):
    return loc.evaluate("e => { const s = getComputedStyle(e); return [s.backgroundColor, s.borderTopStyle, s.borderTopColor, s.borderTopWidth].join('|'); }")


# ------------------------------------------------------------------ AC4 the Gear tab
def t_gear(page):
    KS.fresh(page, [1])
    KS.gear(page, 'Rex')
    check('X5-AC4 kit-hot-count reads "Hotlist 0/10" with nothing worn', count_text(page) == 'Hotlist 0/10', count_text(page))
    check('X5-AC4 the strip kit-hot-slots is shown with ten kit-hot-slot, indexes 0 to 9',
          shown(T(page, 'kit-hot-slots')) and slots(page).count() == 10 and attrs(page, 'data-index') == [str(i) for i in range(10)],
          (slots(page).count(), attrs(page, 'data-index')))
    check('X5-AC4 all ten are base and empty (data-source base, data-filled false)',
          set(attrs(page, 'data-source')) == {'base'} and set(attrs(page, 'data-filled')) == {'false'}, (attrs(page, 'data-source'), attrs(page, 'data-filled')))
    check('X5-AC4 no kit-hot-extra line and no kit-pos-hot badge with nothing worn',
          T(page, 'kit-hot-extra').count() == 0 and T(page, 'kit-pos-hot').count() == 0)
    pid = add(page, POCKETS)
    check('X5-AC4 the pockets carried (not worn) give nothing: still Hotlist 0/10, ten slots, no badge',
          count_text(page) == 'Hotlist 0/10' and slots(page).count() == 10 and T(page, 'kit-pos-hot').count() == 0, (count_text(page), slots(page).count()))
    wear(page, 'Seam Pocket Trousers')
    check('X5-AC4 wearing them: kit-hot-count reads "Hotlist 0/14"', count_text(page) == 'Hotlist 0/14', count_text(page))
    src = attrs(page, 'data-source')
    check('X5-AC4 fourteen slots: ten base first, then four with data-source = the pockets item id',
          len(src) == 14 and src[:10] == ['base'] * 10 and src[10:] == [pid] * 4 and attrs(page, 'data-index') == [str(i) for i in range(14)], (src, pid))
    pockets = [slots(page).nth(i) for i in range(10, slots(page).count())]
    check('X5-AC4 X5-R2 each pocket slot names the giving item in title or aria-label',
          len(pockets) == 4 and all('Seam Pocket Trousers' in label_of(s) for s in pockets), [label_of(s) for s in pockets])
    check('X5-AC4 a pocket slot is drawn differently from a base slot (computed background, border or class)',
          len(pockets) == 4 and (style_sig(pockets[0]) != style_sig(slots(page).nth(0))
                                 or pockets[0].get_attribute('class') != slots(page).nth(0).get_attribute('class')),
          (style_sig(pockets[0]) if pockets else None, style_sig(slots(page).nth(0))))
    extra = T(page, 'kit-hot-extra')
    check('X5-AC4 X5-R3 kit-hot-extra reads "+4 from Seam Pocket Trousers", one line',
          extra.count() == 1 and norm(extra.first.inner_text()) == '+4 from Seam Pocket Trousers', [norm(extra.nth(i).inner_text()) for i in range(extra.count())])
    badge = KS.pos(page, 'legs').locator('[data-testid="kit-pos-hot"]')
    check('X5-AC4 X5-R4 the legs cell carries the badge kit-pos-hot "+4 Hotlist"',
          badge.count() == 1 and norm(badge.first.inner_text()) == '+4 Hotlist', (badge.count(), norm(badge.first.inner_text()) if badge.count() else None))
    check('X5-AC4 only the giving item has a badge (one kit-pos-hot on the doll)', T(page, 'kit-pos-hot').count() == 1, T(page, 'kit-pos-hot').count())
    # a second giver adds its own line and slots
    aid = add(page, APRON)
    wear(page, 'Tool Apron')
    check('X5-AC4 a second worn giver: "Hotlist 0/17", seventeen slots, two kit-hot-extra lines',
          count_text(page) == 'Hotlist 0/17' and slots(page).count() == 17 and T(page, 'kit-hot-extra').count() == 2
          and attrs(page, 'data-source').count(aid) == 3 and attrs(page, 'data-source').count(pid) == 4,
          (count_text(page), slots(page).count(), T(page, 'kit-hot-extra').count()))
    lines = sorted(norm(T(page, 'kit-hot-extra').nth(i).inner_text()) for i in range(T(page, 'kit-hot-extra').count()))
    check('X5-AC4 the two lines read "+3 from Tool Apron" and "+4 from Seam Pocket Trousers"',
          lines == ['+3 from Tool Apron', '+4 from Seam Pocket Trousers'], lines)
    check('X5-AC4 the apron badge reads "+3 Hotlist" in the waist cell',
          norm(KS.pos(page, 'waist').locator('[data-testid="kit-pos-hot"]').first.inner_text()) == '+3 Hotlist' if KS.pos(page, 'waist').locator('[data-testid="kit-pos-hot"]').count() else False)
    row_act(page, 'Tool Apron', 'kit-item-pack')
    check('X5-AC4 taking the apron off: back to "Hotlist 0/14", one extra line, its badge gone',
          count_text(page) == 'Hotlist 0/14' and slots(page).count() == 14 and T(page, 'kit-hot-extra').count() == 1
          and KS.pos(page, 'waist').locator('[data-testid="kit-pos-hot"]').count() == 0, (count_text(page), slots(page).count()))
    # fill the Hotlist: filled slots show names and count
    for i in range(12):
        add(page, pebble(i))
        to_hot(page, f'Pebble {i}')
    check('X5-AC4 twelve Hotlist items with the pockets worn: "Hotlist 12/14", twelve filled slots',
          count_text(page) == 'Hotlist 12/14' and attrs(page, 'data-filled').count('true') == 12 and slots(page).count() == 14,
          (count_text(page), attrs(page, 'data-filled')))
    filled_text = ' '.join(norm(slots(page).nth(i).inner_text()) + ' ' + label_of(slots(page).nth(i)) for i in range(slots(page).count()))
    check('X5-AC4 X5-R2 a filled slot shows its item name (Pebble 0 and Pebble 11 appear)', 'Pebble 0' in filled_text and 'Pebble 11' in filled_text, filled_text[:200])
    page.screenshot(path=f'{SHOTS}/gear-pockets-{VW}.png', full_page=True)
    # AC3 from the page: taking the pockets off sends the newest two back to the pack
    row_act(page, 'Seam Pocket Trousers', 'kit-item-pack')
    hn = hot_names(page)
    check('X5-AC3 taking the pockets off: Hotlist is down to ten, "Hotlist 10/10", the oldest ten stay',
          count_text(page) == 'Hotlist 10/10' and sorted(hn) == sorted(f'Pebble {i}' for i in range(10)), (count_text(page), hn))
    pack_names = [e['item']['name'] for e in KS.kit(page)['items'] if e['at'] == 'pack']
    check('X5-AC3 X5-R6 the two newest (Pebble 10 and Pebble 11) are back in the pack',
          'Pebble 10' in pack_names and 'Pebble 11' in pack_names, pack_names)
    check('X5-AC3 ten base slots again, no extras, no badge', slots(page).count() == 10 and T(page, 'kit-hot-extra').count() == 0
          and T(page, 'kit-pos-hot').count() == 0 and attrs(page, 'data-filled').count('true') == 10)
    # the Hotlist is full again at 10: the next one is refused in words
    # (the Gear tab disables Hotlist on a full Hotlist, as before X5, rather than sending a refused stow)
    r = row(page, 'Pebble 10')
    r.locator('[data-testid="kit-item-menu"]').first.click()
    hb = r.locator('[data-testid="kit-item-hot"]').first
    check('X5-AC2 X5-AC3 a full Hotlist (10, pockets off) refuses another: its Hotlist button is disabled',
          hb.is_disabled() and 'Pebble 10' not in hot_names(page), hb.is_disabled())


# ------------------------------------------------------------------ AC7 look, both pages
def scenario(page):
    KS.fresh(page, [1])
    KS.gear(page, 'Rex')
    add(page, POCKETS)
    add(page, APRON)
    wear(page, 'Seam Pocket Trousers')
    wear(page, 'Tool Apron')
    for i in range(3):
        add(page, pebble(i))
        to_hot(page, f'Pebble {i}')


def axe_violations(p):
    inject_axe(p, KS.AXE)
    return p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
        return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
          .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def t_look(browser, vp):
    bgs = {}
    for scheme in ('light', 'dark'):
        ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
        setup(ctx)
        p = ctx.new_page()
        p.set_default_timeout(TIMEOUT)
        watch(p, f'x5-{scheme}@{vp[0]}')
        try:
            p.goto(TRACKER_URL)
            p.wait_for_selector('[data-testid="app-title"]')
            scenario(p)
            check(f'X5-AC7 the Gear tab with 17 slots and two badges is set up ({scheme})', slots(p).count() == 17 and T(p, 'kit-pos-hot').count() == 2,
                  (slots(p).count(), T(p, 'kit-pos-hot').count()))
            v = axe_violations(p)
            check(f'X5-AC7 axe: Gear tab with pocket slots ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
            check(f'X5-AC7 no sideways scroll on the Gear tab ({scheme})', KS.no_hscroll(p), p.evaluate('() => document.documentElement.scrollWidth'))
            inside = p.evaluate("""() => { const w = document.documentElement.clientWidth;
                return [...document.querySelectorAll('[data-testid="kit-hot-slot"]')].every(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right <= w + 1 && r.left >= -1; }); }""")
            check(f'X5-AC7 every kit-hot-slot has a size and sits inside the screen ({scheme})', inside)
            fam = p.evaluate("() => getComputedStyle(document.querySelector('[data-testid=\"kit-hot-count\"]')).fontFamily")
            check(f'X5-AC7 the Hotlist count uses the house type ({scheme})', re.search(r'bungee|barlow', fam or '', re.I) is not None, fam)
            on, off = style_sig(slots(p).nth(0)), style_sig(slots(p).nth(16))
            check(f'X5-AC7 base and pocket slots differ in colour or border ({scheme})', on != off, (on, off))
            p.screenshot(path=f'{SHOTS}/gear-{vp[0]}-{scheme}.png', full_page=True)
            bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        finally:
            ctx.close()
    check('X5-AC7 light and dark differ on the Gear tab', len(bgs) == 2 and bgs['light'] != bgs['dark'], bgs)


# ------------------------------------------------------------------ AC6 the library form
def open_form(p, kind, tier='silver', slot=None):
    TL.reset(p)
    TL.tab(p, 'items')
    TL.new_form(p, 'item')
    TL.fill(T(p, 'item-name'), 'Seam Pocket Trousers')
    T(p, f'item-kind-{kind}').first.click()
    T(p, f'item-tier-{tier}').first.click()
    if slot:
        TL.choose(T(p, 'item-slot'), slot)


def pick_opts(p):
    return p.locator('[data-testid="item-benefit-pick"]').first.evaluate('e => [...e.options].map(o => [o.value, o.textContent.trim()])')


def t_library(page):
    for kind, slot in (('armour', 'legs'), ('accessory', 'waist'), ('gear', None)):
        open_form(page, kind, slot=slot)
        opts = pick_opts(page)
        check(f'X5-AC6 the benefit pick for {kind} offers "+X Hotlist slots" (value hotlist)',
              any(v == 'hotlist' and t == '+X Hotlist slots' for v, t in opts), opts)
    for kind in ('weapon', 'consumable', 'scroll'):
        open_form(page, kind, tier='gold' if kind == 'weapon' else 'silver')
        opts = pick_opts(page)
        check(f'X5-AC6 the benefit pick for {kind} does not offer it', not any(v == 'hotlist' for v, _ in opts), opts)
    open_form(page, 'armour', slot='legs')
    TL.choose(T(page, 'item-benefit-pick'), 'hotlist')
    T(page, 'item-benefit-pick-add').first.click()
    kind_txt = TL.ntxt(TL.sub(page, 'item-benefit', 0, 'item-benefit-kind'))
    check('X5-AC6 adding it shows a benefit row whose kind reads "+X Hotlist slots"', 'Hotlist slots' in kind_txt, kind_txt)
    xin = TL.sub(page, 'item-benefit', 0, 'item-benefit-x')
    check('X5-AC6 X is a number input', xin.first.get_attribute('type') == 'number', xin.first.get_attribute('type'))
    TL.fill(xin, 4)
    check('X5-AC6 the preview line reads "+4 Hotlist slots"', TL.wait_until(page, lambda: '+4 Hotlist slots' in TL.ntxt(T(page, 'item-card-line2'))),
          TL.ntxt(T(page, 'item-card-line2')))
    row_ = TL.save(page, 'item')
    v = row_['value'] if row_ else {}
    check('X5-AC6 saving stores a hotlist benefit with x 4 and when equipped',
          bool(row_) and len(v.get('benefits') or []) == 1 and v['benefits'][0].get('kind') == 'hotlist'
          and v['benefits'][0].get('x') == 4 and v['benefits'][0].get('when') == 'equipped', row_)
    # x out of range cannot be saved: 0 and 11
    for bad in (0, 11):
        open_form(page, 'armour', slot='legs')
        TL.choose(T(page, 'item-benefit-pick'), 'hotlist')
        T(page, 'item-benefit-pick-add').first.click()
        TL.fill(TL.sub(page, 'item-benefit', 0, 'item-benefit-x'), bad)
        before = len(TL.dump(page).get('items') or [])
        blocked = TL.disabled(T(page, 'item-save')) or shown(T(page, 'item-invalid'))
        if not TL.disabled(T(page, 'item-save')):
            T(page, 'item-save').first.click()
            page.wait_for_timeout(300)
        check(f'X5-AC6 X = {bad} cannot be saved (validateItem range)', blocked and len(TL.dump(page).get('items') or []) == before, TL.ntxt(T(page, 'item-invalid')))


def t_library_look(browser, vp):
    for scheme in ('light', 'dark'):
        ctx, p = TL.new_page(browser, vp, None, f'x5-lib-{scheme}', scheme=scheme)
        try:
            p.goto(LIBRARY_URL)
            TL.wait_ready(p)
            open_form(p, 'armour', slot='legs')
            TL.choose(T(p, 'item-benefit-pick'), 'hotlist')
            T(p, 'item-benefit-pick-add').first.click()
            TL.fill(TL.sub(p, 'item-benefit', 0, 'item-benefit-x'), 4)
            small = p.evaluate("""() => [...document.querySelectorAll('[data-testid^="item-benefit"] button, [data-testid^="item-benefit"] input, [data-testid^="item-benefit"] select')]
                .filter(e => e.getClientRects().length).map(e => { const r = e.getBoundingClientRect(); return [e.getAttribute('data-testid'), Math.round(r.height)]; })
                .filter(x => x[1] < 43.5)""")
            check(f'X5-AC7 the benefit controls on the item form are at least 44 px tall ({scheme})', not small, small[:6])
            check(f'X5-AC7 no sideways scroll on the item form ({scheme})', TL.no_hscroll(p))
            if check('X5-AC7 axe-core available', TL.AXE is not None, TL.AXE):
                v = axe_violations(p)
                check(f'X5-AC7 axe: item form with a Hotlist benefit ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
            p.screenshot(path=f'{SHOTS}/library-{vp[0]}-{scheme}.png', full_page=True)
        finally:
            ctx.close()


def main():
    global VW
    print(f'# test_x5_pockets.py {"served " + BASE_URL if SERVED else "file"}', flush=True)
    for need, path in (('tracker', KS.PAGE), ('library', ROOT + '/dist/library.html')):
        if not SERVED and not os.path.exists(path):
            check(f'build: dist/{need}.html exists (node build.mjs)', False, path)
            return finish()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for vp in VIEWPORTS:
            VW = str(vp[0])
            TL.VW = VW
            ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
            setup(ctx)
            page = ctx.new_page()
            page.set_default_timeout(TIMEOUT)
            watch(page, f'x5-main@{vp[0]}')
            page.goto(TRACKER_URL)
            page.wait_for_selector('[data-testid="app-title"]')
            section('X5-AC3 AC4 Gear tab', t_gear, page)
            ctx.close()
            section('X5-AC7 look', t_look, browser, vp)
            ctx, page = TL.new_page(browser, vp, None, f'x5-lib@{vp[0]}')
            page.goto(LIBRARY_URL)
            TL.wait_ready(page)
            section('X5-AC6 library form', t_library, page)
            ctx.close()
            section('X5-AC7 library look', t_library_look, browser, vp)
        browser.close()
    VW = ''
    errs = [e for e in ERRORS + TL.ERRORS + KS.ERRORS if 'blocked' not in e]
    check('X5-AC7 zero uncaught page errors and console errors', not errs, '\n'.join(errs[:10]))
    served_checks(check, 'x5 pockets suite')
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_x5_pockets.json', 'w') as f:
        json.dump({'suite': 'test_x5_pockets', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
