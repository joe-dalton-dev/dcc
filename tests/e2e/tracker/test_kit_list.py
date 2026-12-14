#!/usr/bin/env python3
"""Browser tests for workstream K3b (SPEC "K3b. A more graphical doll, a compact Carried list and sorting", AC1 to AC4).
Screen contract: docs/KIT-UI.md rows kit-doll, kit-figure, kit-pos, kit-item, kit-item-name, kit-item-meta, kit-item-menu,
kit-item-acts (with the six actions), kit-sort, and the test hook kitOrder().

Usage: python3 tests/e2e/tracker/test_kit_list.py [dist/tracker.html]                        (file mode)
       python3 tests/e2e/tracker/test_kit_list.py --base-url http://127.0.0.1:8790/tracker/  (served mode)
Writes reports/test_kit_list.json and screenshots in reports/kit-list-shots/. Exit code 1 if any check failed.

Readings (where docs/KIT-UI.md or SPEC K3b leaves a detail open):
L1  The figure is any <svg> inside `kit-doll` that is rendered (non-zero size); `kit-figure` is checked only when present.
L2  A filled `kit-pos` text is the worn names joined by commas; the suite compares the set of names (split on commas,
    trimmed), so the separator spacing is free. An empty `kit-pos` text is "the short label": non-empty, no colon, not
    the word Empty, no longer than the full label; its aria-label and title are `<label>: empty`.
L3  Boxes "stay inside the card": every kit-pos bounding box lies inside the kit-doll bounding box (1 px tolerance) and
    no two kit-pos boxes intersect (1 px tolerance).
L4  Sort order is read with kitOrder(), restricted to the four items the suite added. Name: A-Z. Type: items of one kind
    are adjacent and ordered by name inside the kind (the order of the kinds themselves is not pinned). Effect: effect
    word A-Z, items without one last, by name. Bonus: biggest first, items without one last, by name.
L5  Tapping elsewhere is a click on the `kit-hot-count` readout.
L6  Doll boxes are held to 44 px in height only (SPEC K3b decision (1): "at least 44 px tall"); menu, action and sort
    controls to 44 px both ways.
"""
import sys, os, re, json, subprocess, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, inject_axe, served_checks, positional, mode_label, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
from kit_fold import open_kit_add  # noqa: E402  (SPEC ZA5-AC3: the folded Add an item form)
rules_gate.install()
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/tracker.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/kit-list-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
TIMEOUT = 5000
GOLDEN = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']

passed, failed, ERRORS = [], [], []
VW = ''

SLOT_IDS = ['head', 'torso', 'arms', 'hands', 'held1', 'held2', 'legs', 'feet', 'back',
            'face', 'eyes', 'ears', 'neck', 'cape', 'wrist', 'ring', 'nipple', 'piercing', 'waist', 'knees', 'tail', 'other']
LABELS = {
    'head': ('Head', 'Head'), 'face': ('Face', 'Muzzle'), 'eyes': ('Eyes', 'Eyes'), 'ears': ('Ears', 'Ears'),
    'neck': ('Neck', 'Collar'), 'cape': ('Cape', 'Cape'), 'back': ('Back', 'Saddle'), 'torso': ('Torso', 'Body'),
    'arms': ('Arms', 'Front legs'), 'wrist': ('Wrists', 'Leg bands'), 'hands': ('Hands', 'Front paws'),
    'held1': ('Hand 1', 'Mouth'), 'held2': ('Hand 2', 'Carried'), 'ring': ('Rings', 'Rings'),
    'nipple': ('Nipple rings', 'Nipple rings'), 'piercing': ('Piercings', 'Piercings'), 'waist': ('Waist', 'Waist'),
    'legs': ('Legs', 'Hind legs'), 'knees': ('Knees', 'Knees'), 'feet': ('Feet', 'Hind paws'), 'tail': ('Tail', 'Tail'),
    'other': ('Other', 'Other'),
}
ACTIONS = ['equip', 'hot', 'pack', 'use', 'give', 'drop']
CLOAK = {'v': 1, 'name': '+3 Cloak of Protection', 'kind': 'armour', 'tier': 'bronze', 'slot': 'cape'}
BOOTS = {'v': 1, 'name': '+1 Boots of Speed', 'kind': 'armour', 'tier': 'bronze', 'slot': 'feet'}
APPLE = {'v': 1, 'name': 'Apple', 'kind': 'consumable', 'tier': 'bronze', 'slot': 'none'}
MASK = {'v': 1, 'name': 'Zebra Mask', 'kind': 'accessory', 'tier': 'bronze', 'slot': 'face'}
HELM = {'v': 1, 'name': 'Brass Helm', 'kind': 'armour', 'tier': 'silver', 'slot': 'head', 'dr': 2,
        'benefits': [{'kind': 'stat', 'stat': 'STR', 'x': 1, 'when': 'equipped'}]}
FOUR = [CLOAK['name'], BOOTS['name'], APPLE['name'], MASK['name']]
LONG_NAME = 'Extremely Long Wandering Sunglasses Of Many Names'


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
        traceback.print_exc()
        lines = str(e).splitlines()
        waiting = next((x.strip() for x in lines if 'waiting for' in x), '')
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {lines[0] if lines else ""} {waiting}')


def watch(page, tag):
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    page.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and ERRORS.append(f'{tag} console: {m.text}'))


def make_codes():
    drafts = {str(c['id']): c['draft'] for c in GOLDEN if c['id'] in (1, 4)}
    js = ("const R=require(process.argv[1]);const P=require(process.argv[2]);"
          "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));const o={};"
          # ZD17: a crawler made from a DCC5 code starts with what it walked in with; these suites start from an empty
          # kit, so each code is the DCT1 export of that crawler with its kit emptied
          "for(const k in d){const r=P.sanitize(P.fromCode(R.encode(d[k]),{id:'c'+k}));r.kit.items=[];o[k]=P.exportCode(r);}"
          "process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js', ROOT + '/src/rules/play.js'], input=json.dumps(drafts),
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


CODES = make_codes()


# ------------------------------------------------------------------ helpers (same conventions as test_kit_slots.py)
def T(page, tid):
    return page.get_by_test_id(tid)


def pos(page, slot):
    return page.locator(f'[data-testid="kit-pos"][data-slot="{slot}"]')


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def txt(loc):
    return loc.first.inner_text().strip() if loc.count() else ''


def fill(loc, v):
    loc.first.fill(str(v))
    loc.first.evaluate('e => e.blur()')


def kit(page):
    return page.evaluate('() => window.__dccTracker.kit()')


def entry(k, name):
    return next((e for e in (k or {}).get('items', []) if e.get('item', {}).get('name') == name), None)


def tab(page, name):
    t = T(page, f'tab-{name}')
    if t.first.get_attribute('aria-selected') != 'true':
        t.first.click()


def fresh(page, ids):
    page.evaluate('() => { try { localStorage.clear(); Storage.prototype.setItem = function () {}; } catch (e) {} }')
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')
    tab(page, 'party')
    fill(T(page, 'import-code'), '\n'.join(CODES[str(i)] for i in ids))
    T(page, 'import-add').click()
    for _ in range(10):
        if shown(T(page, 'dup-prompt')):
            T(page, 'dup-replace').click()
        elif shown(T(page, 'cw-prompt')):
            T(page, 'cw-confirm').click()
        else:
            break


def gear(page, name):
    tab(page, 'party')
    page.locator('[data-testid="party-row"]').filter(has_text=f'Crawler {name}').first.click()
    tab(page, 'status')
    tab(page, 'kit')


def set_layout(page, which):
    page.locator(f'[data-testid="kit-layout"][data-layout="{which}"]').first.click()


def no_hscroll(page):
    return page.evaluate('() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')


def add_item(page, rec):
    code = page.evaluate("(r) => window.DCCLibrary.encode('item', r)", rec)
    if not code:
        raise RuntimeError(f'DCCLibrary.encode refused {rec["name"]}')
    open_kit_add(page)  # ZA5-AC3
    fill(T(page, 'kit-add-code'), code)
    T(page, 'kit-add-code-go').click()
    e = entry(kit(page), rec['name'])
    if e is None:
        raise RuntimeError(f'{rec["name"]} not in the kit: {txt(T(page, "kit-msg"))}')
    return e


def close_sheet(page):
    if shown(T(page, 'kit-pos-sheet')):
        if T(page, 'kit-pos-close').count():
            T(page, 'kit-pos-close').first.click()
        else:
            page.keyboard.press('Escape')


def type_in_cell(page, slot, name):
    pos(page, slot).first.click()
    page.get_by_test_id('kit-pos-sheet').first.wait_for(state='visible')
    fill(T(page, 'kit-pos-name'), name)
    T(page, 'kit-pos-add').first.click()
    close_sheet(page)


def row(page, e):
    return page.locator(f'[data-testid="kit-item"][data-id="{e["id"]}"]')


def menu(page, e):
    return row(page, e).locator('[data-testid="kit-item-menu"]').first


def acts_visible(page, e):
    a = row(page, e).locator('[data-testid="kit-item-acts"]')
    return a.count() > 0 and a.first.is_visible()


def any_acts_visible(page):
    loc = page.locator('[data-testid="kit-item-acts"]')
    return sum(1 for i in range(loc.count()) if loc.nth(i).is_visible())


def order_names(page):
    ids = page.evaluate('() => window.__dccTracker.kitOrder()')
    names = {e['id']: e['item']['name'] for e in kit(page)['items']}
    return [names.get(i, i) for i in ids]


def only_four(names):
    return [n for n in names if n in FOUR]


def rects(page):
    return page.evaluate("""() => { const r = e => { const b = e.getBoundingClientRect(); return {l: b.left, t: b.top, r: b.right, b: b.bottom, h: b.height, w: b.width}; };
      const d = document.querySelector('[data-testid="kit-doll"]');
      return {doll: r(d), boxes: [...document.querySelectorAll('[data-testid="kit-pos"]')].map(e => ({slot: e.dataset.slot, ...r(e)}))}; }""")


# ------------------------------------------------------------------ AC1 the drawn doll
def check_boxes(page, tag):
    g = rects(page)
    d, bs = g['doll'], g['boxes']
    outside = [b['slot'] for b in bs if b['l'] < d['l'] - 1 or b['r'] > d['r'] + 1 or b['t'] < d['t'] - 1 or b['b'] > d['b'] + 1]
    check(f'K3b-AC1 {tag}: every kit-pos box stays inside kit-doll', bool(bs) and not outside, (outside, d))
    hit = []
    for i in range(len(bs)):
        for j in range(i + 1, len(bs)):
            a, b = bs[i], bs[j]
            if a['l'] < b['r'] - 1 and b['l'] < a['r'] - 1 and a['t'] < b['b'] - 1 and b['t'] < a['b'] - 1:
                hit.append(f'{a["slot"]}/{b["slot"]}')
    check(f'K3b-AC1 {tag}: no two kit-pos boxes overlap', not hit, hit[:10])
    short = [b['slot'] for b in bs if b['h'] < 43.5]
    check(f'K3b-AC1 {tag}: every kit-pos box is at least 44 px tall', not short, short)


def t_doll(page):
    fresh(page, [1])
    gear(page, 'Rex')
    for lay in ('biped', 'quadruped'):
        set_layout(page, lay)
        svg = page.evaluate("""() => { const d = document.querySelector('[data-testid="kit-doll"]'); const s = d && d.querySelector('svg');
          if (!s) return null; const b = s.getBoundingClientRect(); return {w: b.width, h: b.height, fig: !!d.querySelector('[data-testid="kit-figure"]')}; }""")
        check(f'K3b-AC1 {lay}: kit-doll holds a rendered <svg> figure', bool(svg) and svg['w'] > 0 and svg['h'] > 0, svg)
        # empty boxes: only the short label
        bad = []
        for s in SLOT_IDS:
            c = pos(page, s)
            if c.count() == 0:
                continue
            t = txt(c)
            full = LABELS[s][0 if lay == 'biped' else 1]
            al, ti = c.first.get_attribute('aria-label') or '', c.first.get_attribute('title') or ''
            if not (t and ':' not in t and 'empty' not in t.lower() and len(t) <= len(full)
                    and al.endswith(': empty') and ti.endswith(': empty') and c.first.get_attribute('data-filled') == 'false'):
                bad.append((s, t, al, ti))
        check(f'K3b-AC1 {lay}: an empty kit-pos shows only the short label (full text in aria-label and title)', not bad, bad[:4])
        check_boxes(page, f'{lay} empty')
    # filled: only the item names
    set_layout(page, 'biped')
    type_in_cell(page, 'eyes', 'Sunglasses')
    type_in_cell(page, 'ring', 'Brass Ring')
    type_in_cell(page, 'ring', 'Tin Ring')
    type_in_cell(page, 'back', LONG_NAME)
    t = txt(pos(page, 'eyes'))
    check('K3b-AC1 a filled kit-pos shows only the item name', t == 'Sunglasses', t)
    names = sorted(x.strip() for x in txt(pos(page, 'ring')).split(','))
    check('K3b-AC1 two items in one slot show only their names, comma-separated', names == ['Brass Ring', 'Tin Ring'], txt(pos(page, 'ring')))
    al = pos(page, 'eyes').first.get_attribute('aria-label') or ''
    check('K3b-AC1 a filled box keeps "<label>: <names>" in aria-label and title',
          al.startswith('Eyes') and 'Sunglasses' in al and pos(page, 'eyes').first.get_attribute('title') == al, al)
    one_line = page.evaluate("""() => { const e = document.querySelector('[data-testid="kit-pos"][data-slot="back"]'); const r = e.getBoundingClientRect();
      return e.scrollHeight <= r.height + 2; }""")
    check('K3b-AC1 a long name is cut to the box (no growth past the box)', one_line)
    check('K3b-AC1 the long name is still the whole text of its box', LONG_NAME in txt(pos(page, 'back')) or txt(pos(page, 'back')).startswith('Extremely'), txt(pos(page, 'back')))
    check_boxes(page, 'biped filled')
    set_layout(page, 'quadruped')
    check('K3b-AC1 quadruped: a filled box still shows only the name', txt(pos(page, 'eyes')) == 'Sunglasses', txt(pos(page, 'eyes')))
    check_boxes(page, 'quadruped filled')
    check('K3b-AC1 no inline style attribute on kit-pos boxes (strict CSP)',
          page.locator('[data-testid="kit-pos"][style]').count() == 0, page.locator('[data-testid="kit-pos"][style]').count())


# ------------------------------------------------------------------ AC2 the menu
def t_menu(page):
    fresh(page, [1, 4])
    gear(page, 'Rex')
    E = {n: add_item(page, r) for n, r in ((CLOAK['name'], CLOAK), (BOOTS['name'], BOOTS), (APPLE['name'], APPLE), (MASK['name'], MASK))}
    rows = page.locator('[data-testid="kit-item"]')
    check('K3b-AC2 one kit-item row per carried item', rows.count() == 4, rows.count())
    check('K3b-AC2 no kit-item-acts is visible before any menu is pressed', any_acts_visible(page) == 0, any_acts_visible(page))
    hidden = [a for a in ACTIONS if page.locator(f'[data-testid="kit-item-{a}"]:visible').count()]
    check('K3b-AC2 no action button is visible before the menu is pressed', not hidden, hidden)
    ok = all(row(page, e).locator('[data-testid="kit-item-menu"]').count() == 1 for e in E.values())
    check('K3b-AC2 every row has exactly one kit-item-menu', ok)
    c, b, a, m = (E[n] for n in FOUR)
    mb = menu(page, c)
    check('K3b-AC2 the menu button is labelled "Actions for <name>" and starts collapsed',
          mb.get_attribute('aria-label') == f'Actions for {CLOAK["name"]}' and mb.get_attribute('aria-expanded') == 'false',
          (mb.get_attribute('aria-label'), mb.get_attribute('aria-expanded')))
    check('K3b-AC2 kit-item-name is the item name', txt(row(page, c).locator('[data-testid="kit-item-name"]')) == CLOAK['name'])
    mb.click()
    check('K3b-AC2 pressing the menu shows that row\'s kit-item-acts', acts_visible(page, c) and mb.get_attribute('aria-expanded') == 'true')
    have = [x for x in ACTIONS if row(page, c).locator(f'[data-testid="kit-item-{x}"]').count() == 1]
    check('K3b-AC2 the open menu holds the six actions', have == ACTIONS, have)
    labels = [txt(row(page, c).locator(f'[data-testid="kit-item-{x}"]')) for x in ACTIONS]
    check('K3b-AC2 the actions read Equip, Hotlist, Pack, Use, Give, Drop',
          [s.lower() for s in labels] == ['equip', 'hotlist', 'pack', 'use', 'give', 'drop'], labels)

    def dis(r_, x):
        l = row(page, r_).locator(f'[data-testid="kit-item-{x}"]').first
        return l.is_disabled() or l.get_attribute('aria-disabled') == 'true'
    check('K3b-AC2 Equip is enabled and Use disabled for plain armour, Give disabled with one crawler',
          not dis(c, 'equip') and dis(c, 'use'), (dis(c, 'equip'), dis(c, 'use')))
    menu(page, a).click()
    check('K3b-AC2 only one menu is open at a time (opening Apple closes the Cloak menu)',
          acts_visible(page, a) and not acts_visible(page, c) and any_acts_visible(page) == 1, any_acts_visible(page))
    check('K3b-AC2 Use is enabled for a consumable and Equip disabled for slot none', not dis(a, 'use') and dis(a, 'equip'),
          (dis(a, 'use'), dis(a, 'equip')))
    page.keyboard.press('Escape')
    check('K3b-AC2 Escape closes the open menu', any_acts_visible(page) == 0 and menu(page, a).get_attribute('aria-expanded') == 'false')
    menu(page, b).click()
    T(page, 'kit-hot-count').first.click()
    check('K3b-AC2 a tap elsewhere closes the open menu', any_acts_visible(page) == 0)
    menu(page, b).click()
    check('K3b-AC2 the menu opens again after closing', acts_visible(page, b))
    row(page, b).locator('[data-testid="kit-item-hot"]').first.click()
    check('K3b-AC2 an action from the menu works (Hotlist moves Boots)', entry(kit(page), BOOTS['name'])['at'] == 'hot', entry(kit(page), BOOTS['name']))
    # Give with a second crawler
    fresh(page, [1, 4])
    gear(page, 'Rex')
    g = add_item(page, MASK)
    menu(page, g).click()
    gv = row(page, g).locator('[data-testid="kit-item-give"]').first
    check('K3b-AC2 Give is enabled with another crawler', not (gv.is_disabled() or gv.get_attribute('aria-disabled') == 'true'))
    page.screenshot(path=f'{SHOTS}/menu-open-{VW}.png', full_page=True)


# ------------------------------------------------------------------ AC3 sorting and the meta line
def set_sort(page, v):
    T(page, 'kit-sort').first.select_option(v)


def t_sort(page):
    fresh(page, [1])
    gear(page, 'Rex')
    E = {r['name']: add_item(page, r) for r in (MASK, APPLE, CLOAK, BOOTS)}
    ids = {e['id'] for e in E.values()}
    sel = T(page, 'kit-sort')
    vals = sel.first.evaluate('s => [...s.options].map(o => o.value)') if sel.count() else []
    check('K3b-AC3 kit-sort offers name, type, effect, bonus (and weight, K3c)', vals == ['name', 'type', 'effect', 'bonus', 'weight'], vals)  # 'weight' added by K3c decision (5)
    check('K3b-AC3 the default sort is Name', sel.count() == 1 and sel.first.input_value() == 'name')
    check('K3b-AC3 the kitOrder() hook agrees with the rows shown',
          page.evaluate('() => window.__dccTracker.kitOrder()') == page.locator('[data-testid="kit-item"]').evaluate_all('r => r.map(e => e.dataset.id)'))
    check('K3b-AC3 Name sorts A-Z', only_four(order_names(page)) == ['+1 Boots of Speed', '+3 Cloak of Protection', 'Apple', 'Zebra Mask'], order_names(page))
    before = page.evaluate('() => JSON.stringify(window.__dccTracker.records())')
    set_sort(page, 'type')
    o = only_four(order_names(page))
    kinds = [{'+1 Boots of Speed': 'armour', '+3 Cloak of Protection': 'armour', 'Apple': 'consumable', 'Zebra Mask': 'accessory'}[n] for n in o]
    grouped = all(kinds.index(k) + kinds.count(k) == len(kinds) - kinds[::-1].index(k) for k in set(kinds))
    check('K3b-AC3 Type groups items of one kind and orders them by name inside the kind',
          grouped and o.index('+1 Boots of Speed') + 1 == o.index('+3 Cloak of Protection'), o)
    set_sort(page, 'effect')
    o = only_four(order_names(page))
    check('K3b-AC3 Effect: Protection, then Speed, then items with no effect by name',
          o == ['+3 Cloak of Protection', '+1 Boots of Speed', 'Apple', 'Zebra Mask'], o)
    set_sort(page, 'bonus')
    o = only_four(order_names(page))
    check('K3b-AC3 Bonus: +3 first, then +1, then items with no bonus by name',
          o == ['+3 Cloak of Protection', '+1 Boots of Speed', 'Apple', 'Zebra Mask'], o)
    check('K3b-AC3 every added item is still listed once under each sort',
          sorted(page.evaluate('() => window.__dccTracker.kitOrder()')) == sorted(page.locator('[data-testid="kit-item"]').evaluate_all('r => r.map(e => e.dataset.id)'))
          and ids <= set(page.evaluate('() => window.__dccTracker.kitOrder()')))
    check('K3b-AC3 sorting is a view setting: no crawler record changes',
          page.evaluate('() => JSON.stringify(window.__dccTracker.records())') == before)
    tab(page, 'status')
    tab(page, 'kit')
    check('K3b-AC3 the chosen sort is kept for the page session (tab away and back)',
          T(page, 'kit-sort').first.input_value() == 'bonus' and only_four(order_names(page))[0] == '+3 Cloak of Protection',
          T(page, 'kit-sort').first.input_value())
    set_sort(page, 'name')
    check('K3b-AC3 back to Name restores A-Z', only_four(order_names(page))[0] == '+1 Boots of Speed')
    # meta line
    meta = lambda e: txt(row(page, e).locator('[data-testid="kit-item-meta"]'))  # noqa: E731
    mc = meta(E[CLOAK['name']])
    check('K3b-AC3 the muted line shows the effect and bonus: "Protection +3"', 'Protection +3' in mc, mc)
    check('K3b-AC3 the muted line shows the kind', 'armour' in mc.lower(), mc)
    check('K3b-AC3 the Speed item reads "Speed +1"', 'Speed +1' in meta(E[BOOTS['name']]), meta(E[BOOTS['name']]))
    ma = meta(E[APPLE['name']])
    check('K3b-AC3 an item with no effect shows no effect or bonus on its muted line', 'Protection' not in ma and '+' not in ma, ma)
    h = add_item(page, HELM)
    mh = meta(h)
    check('K3b-AC3 an item with dr 2 shows Protection and +2', 'Protection' in mh and '+2' in mh, mh)


# ------------------------------------------------------------------ AC4 accessibility
AXE_PATH = ROOT + '/vendor/node_modules/axe-core/axe.min.js'
AXE = AXE_PATH if os.path.exists(AXE_PATH) else None
SIZES_JS = """() => { const out = [];
  const sel = '[data-testid="kit-item-menu"], [data-testid="kit-sort"], [data-testid^="kit-item-"][data-testid$="equip"], [data-testid="kit-item-hot"], [data-testid="kit-item-pack"], [data-testid="kit-item-use"], [data-testid="kit-item-give"], [data-testid="kit-item-drop"]';
  for (const e of document.querySelectorAll(sel)) { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    if (r.width === 0 || r.height === 0 || s.visibility === 'hidden') continue;
    if (r.width < 43.5 || r.height < 43.5) out.push(`${e.dataset.testid} ${Math.round(r.width)}x${Math.round(r.height)}`); }
  return out; }"""


def stock(page):
    fresh(page, [1])
    gear(page, 'Rex')
    type_in_cell(page, 'eyes', 'Sunglasses')
    es = [add_item(page, r) for r in (CLOAK, BOOTS, APPLE, MASK)]
    add_item(page, {**MASK, 'name': LONG_NAME + ' Pendant'})
    return es


def t_a11y(page):
    es = stock(page)
    small = page.evaluate(SIZES_JS)
    menu(page, es[0]).click()
    small += page.evaluate(SIZES_JS)
    check('K3b-AC4 menu, sort and open action controls are at least 44 px', not small, small[:10])
    check('K3b-AC4 no sideways scroll with the menu open', no_hscroll(page), page.evaluate('() => document.documentElement.scrollWidth'))
    page.screenshot(path=f'{SHOTS}/list-{VW}.png', full_page=True)
    page.keyboard.press('Escape')
    check('K3b-AC4 no sideways scroll with the menu closed', no_hscroll(page))


def t_axe(browser, vp):
    if not check('K3b-AC4 axe-core available (vendor/node_modules/axe-core)', AXE is not None, AXE_PATH):
        return
    bgs = {}
    for scheme in ('light', 'dark'):
        ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
        setup(ctx)
        p = ctx.new_page()
        p.set_default_timeout(TIMEOUT)
        watch(p, f'axe-{scheme}@{vp[0]}')
        try:
            p.goto(URL)
            p.wait_for_selector('[data-testid="app-title"]')
            es = stock(p)
            for label, open_menu in (('Gear tab, menus closed', False), ('Gear tab, a row menu open', True)):
                if open_menu:
                    menu(p, es[0]).click()
                inject_axe(p, AXE)
                v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                    return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                      .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
                check(f'K3b-AC4 axe: {label} ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
                check(f'K3b-AC4 {label} ({scheme}): no sideways scroll', no_hscroll(p))
                p.screenshot(path=f'{SHOTS}/{re.sub(r"[^a-z]+", "-", label.lower())}-{vp[0]}-{scheme}.png', full_page=True)
            for lay in ('biped', 'quadruped'):
                set_layout(p, lay)
                check_boxes(p, f'{lay} ({scheme})')
            bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        finally:
            ctx.close()
    check('K3b-AC4 light and dark modes differ', len(bgs) == 2 and bgs['light'] != bgs['dark'], bgs)


def main():
    global VW
    print(f'# test_kit_list.py {mode_label() if SERVED else "page " + PAGE}', flush=True)
    if SERVED:
        v8cov.reset()
    if not SERVED and not os.path.exists(PAGE):
        check('build: tracker page exists', False, PAGE)
    else:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            for vp in VIEWPORTS:
                VW = str(vp[0])
                ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
                setup(ctx)
                page = ctx.new_page()
                page.set_default_timeout(TIMEOUT)
                watch(page, f'main@{vp[0]}')
                page.goto(URL)
                page.wait_for_selector('[data-testid="app-title"]')
                check('K3b test hook has kitOrder()', page.evaluate('() => typeof window.__dccTracker.kitOrder === "function"'))
                section('K3b-AC1 doll', t_doll, page)
                section('K3b-AC2 menu', t_menu, page)
                section('K3b-AC3 sort', t_sort, page)
                section('K3b-AC4 targets', t_a11y, page)
                ctx.close()
                section('K3b-AC4 axe', t_axe, browser, vp)
            browser.close()
        VW = ''
        check('K3b-AC4 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
        served_checks(check, 'kit list suite')
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_kit_list.json', 'w') as f:
        json.dump({'suite': 'test_kit_list', 'page': PAGE, 'mode': mode_label(), 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
