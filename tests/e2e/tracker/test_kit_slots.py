#!/usr/bin/env python3
"""Browser tests for workstream K3 (SPEC "K3. Equipment slots: the paper doll", K3-AC3 to AC6): the doll on the Gear
tab (two layouts of the same slots), the slot sheet, typed items worn in a slot, the "Worn on" select. Screen contract:
docs/KIT-UI.md, "Equipment slots (inside view-kit, workstream K3)", on top of docs/KIT-UI.md and docs/TRACKER-UI.md.

Usage: python3 tests/e2e/tracker/test_kit_slots.py [dist/tracker.html]                        (file mode)
       python3 tests/e2e/tracker/test_kit_slots.py --base-url http://127.0.0.1:8790/tracker/  (served mode)
Writes reports/test_kit_slots.json and screenshots in reports/kit-slots-shots/. Check ids start with the AC id and end
with the viewport width. Exit code 1 if any check failed.

Crawlers: golden Rex (human, biped by default) and golden Whiskers (animal, quadruped by default). Every item name is
invented for this suite (SPEC K3: nothing from the books); `Sunglasses`, `Cape`, `Kneepads`, `Backpack` are the generic
example names the spec lists for decision (6).

Readings (where docs/KIT-UI.md or SPEC K3 leaves a detail open):
S1  The cell for a slot is found by `[data-testid="kit-pos"][data-slot=<id>]`; its label is checked as a substring of the
    cell text (biped / quadruped label table in docs/KIT-UI.md).
S2  Whether the slot sheet closes by itself after `kit-pos-add` is not pinned: the suite closes it with `kit-pos-close`
    when it is still open before reading the cells.
S3  A refusal in the sheet (`kit-pos-msg`) is read while the sheet is still open; a second cape is typed in the cape cell
    (itemAdd then equip: the equip is refused `cap`), so the cape cell keeps exactly one worn item.
S4  The "Worn on" select (`kit-add-slot`): options are `none` ("Not worn") then every slot id, `none` first. Choosing a
    slot and pressing `kit-add-go` stores the typed item with that `slot` (it stays in the pack; wearing it is a
    separate step), so the suite checks the stored item's `slot`, not its place.
S5  Layout is a view setting: toggling it changes no crawler record (the records hook is equal before and after).
S6  Suggestions (decision 6) are the options of the <datalist> the `kit-pos-name` input points to (its `list` attribute).
S7  Colour is compared as the cell's computed background-color, border-top-color and color triple (on cell vs off cell).
"""
import sys, os, re, json, subprocess, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, inject_axe, served_checks, positional, mode_label, is_local, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
from kit_fold import open_kit_add  # noqa: E402  (SPEC ZA5-AC3: the folded Add an item form)
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/tracker.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/kit-slots-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
TIMEOUT = 5000
GOLDEN = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']

passed, failed, ERRORS = [], [], []
VW = ''

SLOT_IDS = ['head', 'torso', 'arms', 'hands', 'held1', 'held2', 'legs', 'feet', 'back',
            'face', 'eyes', 'ears', 'neck', 'cape', 'wrist', 'ring', 'nipple', 'piercing', 'waist', 'knees', 'tail', 'other']
LABELS = {  # slot: (biped, quadruped), docs/KIT-UI.md
    'head': ('Head', 'Head'), 'face': ('Face', 'Muzzle'), 'eyes': ('Eyes', 'Eyes'), 'ears': ('Ears', 'Ears'),
    'neck': ('Neck', 'Collar'), 'cape': ('Cape', 'Cape'), 'back': ('Back', 'Saddle'), 'torso': ('Torso', 'Body'),
    'arms': ('Arms', 'Front legs'), 'wrist': ('Wrists', 'Leg bands'), 'hands': ('Hands', 'Front paws'),
    'held1': ('Hand 1', 'Mouth'), 'held2': ('Hand 2', 'Carried'), 'ring': ('Rings', 'Rings'),
    'nipple': ('Nipple rings', 'Nipple rings'), 'piercing': ('Piercings', 'Piercings'), 'waist': ('Waist', 'Waist'),
    'legs': ('Legs', 'Hind legs'), 'knees': ('Knees', 'Knees'), 'feet': ('Feet', 'Hind paws'), 'tail': ('Tail', 'Tail'),
    'other': ('Other', 'Other'),
}
SUGGEST = {'eyes': 'Sunglasses', 'knees': 'Kneepads', 'cape': 'Cape', 'back': 'Backpack'}  # decision (6) examples
TAIL_RING = {'v': 1, 'name': 'Brass Tail Ring', 'kind': 'accessory', 'tier': 'bronze', 'slot': 'tail'}
KNEE_PAD = {'v': 1, 'name': 'Felt Knee Wrap', 'kind': 'accessory', 'tier': 'bronze', 'slot': 'knees'}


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


# ------------------------------------------------------------------ helpers (same conventions as test_kit.py)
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


def layout(page):
    return page.evaluate('() => window.__dccTracker.kitLayout()')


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


def encode(page, rec):
    code = page.evaluate("(r) => window.DCCLibrary.encode('item', r)", rec)
    if not code:
        raise RuntimeError(f'DCCLibrary.encode refused {rec["name"]}')
    return code


def add_item(page, rec):
    open_kit_add(page)  # ZA5-AC3
    fill(T(page, 'kit-add-code'), encode(page, rec))
    T(page, 'kit-add-code-go').click()
    e = entry(kit(page), rec['name'])
    if e is None:
        raise RuntimeError(f'{rec["name"]} not in the kit: {txt(T(page, "kit-msg"))}')
    return e


def open_cell(page, slot):
    pos(page, slot).first.click()
    page.get_by_test_id('kit-pos-sheet').first.wait_for(state='visible')


def close_sheet(page):
    if shown(T(page, 'kit-pos-sheet')):
        if T(page, 'kit-pos-close').count():
            T(page, 'kit-pos-close').first.click()
        else:
            page.keyboard.press('Escape')


def type_in_cell(page, slot, name):
    open_cell(page, slot)
    fill(T(page, 'kit-pos-name'), name)
    T(page, 'kit-pos-add').first.click()


def option_values(loc):
    return loc.first.evaluate('s => [...s.options].map(o => o.value)') if loc.count() else []


def option_texts(loc):
    return loc.first.evaluate('s => [...s.options].map(o => o.textContent.trim())') if loc.count() else []


def style(loc):
    return loc.first.evaluate("e => { const s = getComputedStyle(e); return [s.backgroundColor, s.borderTopColor, s.color].join('|'); }")


# ------------------------------------------------------------------ K3-AC3 the doll
def t_doll_layouts(page):
    fresh(page, [1, 4])
    gear(page, 'Rex')
    check('K3-AC3 kit-doll is shown on the Gear tab', shown(T(page, 'kit-doll')))
    check('K3-AC3 a human crawler starts with data-layout biped', T(page, 'kit-doll').first.get_attribute('data-layout') == 'biped'
          and layout(page) == 'biped', (T(page, 'kit-doll').first.get_attribute('data-layout'), layout(page)))
    toggles = page.locator('[data-testid="kit-layout"]')
    check('K3-AC3 two layout buttons, Two legs and Four legs, biped pressed',
          toggles.count() == 2 and [toggles.nth(i).inner_text().strip() for i in range(2)] == ['Two legs', 'Four legs']
          and page.locator('[data-testid="kit-layout"][data-layout="biped"]').first.get_attribute('aria-pressed') == 'true'
          and page.locator('[data-testid="kit-layout"][data-layout="quadruped"]').first.get_attribute('aria-pressed') == 'false',
          [toggles.nth(i).inner_text() for i in range(toggles.count())])
    check('K3-AC3 the old kit-slot rows are gone', page.locator('[data-testid="kit-slot"]').count() == 0)
    # biped: each slot once, tail hidden while empty, labels
    ids = [pos(page, s).count() for s in SLOT_IDS]
    check('K3-AC3 biped: every slot id is present exactly once, except tail', ids == [0 if s == 'tail' else 1 for s in SLOT_IDS],
          dict(zip(SLOT_IDS, ids)))
    check('K3-AC3 biped: tail is hidden while nothing is worn there', pos(page, 'tail').count() == 0)
    bad = [s for s in SLOT_IDS if s != 'tail' and LABELS[s][0] not in txt(pos(page, s))]
    check('K3-AC3 biped: every cell shows its biped label', not bad, [(s, txt(pos(page, s))) for s in bad])
    check('K3-AC3 biped: held1 reads Hand 1 and feet reads Feet', 'Hand 1' in txt(pos(page, 'held1')) and 'Feet' in txt(pos(page, 'feet')))
    before = page.evaluate('() => JSON.stringify(window.__dccTracker.records())')
    set_layout(page, 'quadruped')
    check('K3-AC3 the toggle switches to quadruped (data-layout, aria-pressed, kitLayout())',
          T(page, 'kit-doll').first.get_attribute('data-layout') == 'quadruped' and layout(page) == 'quadruped'
          and page.locator('[data-testid="kit-layout"][data-layout="quadruped"]').first.get_attribute('aria-pressed') == 'true',
          (T(page, 'kit-doll').first.get_attribute('data-layout'), layout(page)))
    check('K3-AC3 quadruped: held1 reads Mouth and feet reads Hind paws', 'Mouth' in txt(pos(page, 'held1')) and 'Hind paws' in txt(pos(page, 'feet')),
          (txt(pos(page, 'held1')), txt(pos(page, 'feet'))))
    ids = [pos(page, s).count() for s in SLOT_IDS]
    check('K3-AC3 quadruped: every slot id is present exactly once (tail included)', ids == [1] * len(SLOT_IDS), dict(zip(SLOT_IDS, ids)))
    bad = [s for s in SLOT_IDS if LABELS[s][1] not in txt(pos(page, s))]
    check('K3-AC3 quadruped: every cell shows its quadruped label', not bad, [(s, txt(pos(page, s))) for s in bad])
    check('K3-AC3 quadruped relabels arms Front legs, hands Front paws, held2 Carried, legs Hind legs, torso Body, back Saddle, neck Collar, wrist Leg bands',
          all(LABELS[s][1] in txt(pos(page, s)) for s in ('arms', 'hands', 'held2', 'legs', 'torso', 'back', 'neck', 'wrist')))
    after = page.evaluate('() => JSON.stringify(window.__dccTracker.records())')
    check('K3-AC3 K3 decision 4: the layout is a view setting, the crawler record is unchanged', before == after)
    set_layout(page, 'biped')
    check('K3-AC3 toggling back gives biped again', layout(page) == 'biped' and pos(page, 'tail').count() == 0)
    # an animal crawler starts in quadruped
    gear(page, 'Whiskers')
    check('K3-AC3 an animal crawler (Whiskers) starts with data-layout quadruped',
          T(page, 'kit-doll').first.get_attribute('data-layout') == 'quadruped' and layout(page) == 'quadruped', layout(page))
    page.screenshot(path=f'{SHOTS}/doll-quadruped-{VW}.png', full_page=True)


def t_filled_empty(page):
    fresh(page, [1])
    gear(page, 'Rex')
    cell = pos(page, 'eyes')
    check('K3-AC3 K3 decision 5: an empty cell shows only its short label (K3b), data-filled=false, class off',
          txt(cell).strip() == 'Eyes' and cell.first.get_attribute('data-filled') == 'false'
          and 'off' in (cell.first.get_attribute('class') or '').split() and 'on' not in (cell.first.get_attribute('class') or '').split(),
          (txt(cell), cell.first.get_attribute('data-filled'), cell.first.get_attribute('class')))
    check('K3-AC3 an empty cell is a button whose aria-label is "<label>: empty"',
          cell.first.evaluate('e => e.tagName') == 'BUTTON' and (cell.first.get_attribute('aria-label') or '').lower() == 'eyes: empty',
          cell.first.get_attribute('aria-label'))
    off_style = style(pos(page, 'ears'))
    type_in_cell(page, 'eyes', 'Sunglasses')
    close_sheet(page)
    cell = pos(page, 'eyes')
    check('K3-AC3 K3-AC4 typing Sunglasses in the eyes cell and pressing kit-pos-add: the cell shows Sunglasses, filled',
          'Sunglasses' in txt(cell) and 'Empty' not in txt(cell) and cell.first.get_attribute('data-filled') == 'true',
          (txt(cell), cell.first.get_attribute('data-filled')))
    check('K3-AC3 a filled cell has class on (not off)', 'on' in (cell.first.get_attribute('class') or '').split()
          and 'off' not in (cell.first.get_attribute('class') or '').split(), cell.first.get_attribute('class'))
    check('K3-AC3 a filled cell aria-label is "<label>: <names>"', (cell.first.get_attribute('aria-label') or '') == 'Eyes: Sunglasses',
          cell.first.get_attribute('aria-label'))
    check('K3-AC3 K3 decision 5: a filled and an empty cell differ in computed colours', style(cell) != off_style, (style(cell), off_style))
    e = entry(kit(page), 'Sunglasses')
    check('K3-AC4 K3-AC2 Add and wear stored a bronze item with slot eyes, worn at eyes (itemAdd then equip)',
          e is not None and e['at'] == 'eyes' and e['item']['slot'] == 'eyes' and e['item']['tier'] == 'bronze'
          and e['item']['kind'] == 'accessory', e)
    check('K3-AC3 kit-acc-count counts it (Accessories 1/10)', txt(T(page, 'kit-acc-count')) == 'Accessories 1/10', txt(T(page, 'kit-acc-count')))
    check('K3-AC3 the worn item is listed in the kit list too (kit-item)', page.locator('[data-testid="kit-item"]').filter(has_text='Sunglasses').count() == 1)
    # sheet content for a filled cell
    open_cell(page, 'eyes')
    check('K3-AC4 the sheet is a dialog headed with the slot label', page.get_by_test_id('kit-pos-sheet').first.get_attribute('role') in ('dialog', 'alertdialog')
          or page.get_by_test_id('kit-pos-sheet').first.evaluate('e => e.tagName') == 'DIALOG', None)
    check('K3-AC4 the sheet heading says Eyes', 'Eyes' in txt(T(page, 'kit-pos-sheet')).split('\n')[0], txt(T(page, 'kit-pos-sheet'))[:80])
    check('K3-AC4 the sheet lists the worn item (kit-pos-item with data-id) with Take off',
          page.locator('[data-testid="kit-pos-item"]').count() == 1 and page.locator('[data-testid="kit-pos-item"]').first.get_attribute('data-id') == e['id']
          and page.locator('[data-testid="kit-pos-item"] [data-testid="kit-pos-off"]').count() == 1)
    page.locator('[data-testid="kit-pos-item"] [data-testid="kit-pos-off"]').first.click()
    close_sheet(page)
    e = entry(kit(page), 'Sunglasses')
    check('K3-AC4 Take off moves it to the pack (stow), the cell is empty again',
          e is not None and e['at'] == 'pack' and pos(page, 'eyes').first.get_attribute('data-filled') == 'false' and 'Sunglasses' not in txt(pos(page, 'eyes')),
          (e, pos(page, 'eyes').first.get_attribute('data-filled')))
    # an empty name is refused in words
    open_cell(page, 'ears')
    T(page, 'kit-pos-add').first.click()
    check('K3-AC4 an empty name is refused: kit-pos-msg "Type the item name first"', 'Type the item name first' in txt(T(page, 'kit-pos-msg')), txt(T(page, 'kit-pos-msg')))
    close_sheet(page)
    check('K3-AC4 the refused add changed nothing', pos(page, 'ears').first.get_attribute('data-filled') == 'false')


def t_wear_and_cape(page):
    fresh(page, [1])
    gear(page, 'Rex')
    k = add_item(page, KNEE_PAD)
    open_cell(page, 'knees')
    check('K3-AC4 a carried item that fits shows kit-pos-fit and kit-pos-wear (no "Nothing carried fits here")',
          T(page, 'kit-pos-fit').count() == 1 and T(page, 'kit-pos-wear').count() == 1 and T(page, 'kit-pos-none').count() == 0,
          (T(page, 'kit-pos-fit').count(), T(page, 'kit-pos-wear').count()))
    check('K3-AC4 the fit select offers the carried item', k['id'] in option_values(T(page, 'kit-pos-fit')) or any('Felt Knee Wrap' in t for t in option_texts(T(page, 'kit-pos-fit'))),
          (option_values(T(page, 'kit-pos-fit')), option_texts(T(page, 'kit-pos-fit'))))
    T(page, 'kit-pos-wear').first.click()
    check('K3-AC4 Wear opens the Equip preview (kit-preview)', shown(T(page, 'kit-preview')))
    T(page, 'kit-preview-ok').click()
    close_sheet(page)
    check('K3-AC4 after OK the item is worn at knees and the cell is filled',
          entry(kit(page), 'Felt Knee Wrap')['at'] == 'knees' and pos(page, 'knees').first.get_attribute('data-filled') == 'true'
          and 'Felt Knee Wrap' in txt(pos(page, 'knees')), (entry(kit(page), 'Felt Knee Wrap'), txt(pos(page, 'knees'))))
    open_cell(page, 'ears')
    check('K3-AC4 a slot with nothing carried that fits shows kit-pos-none "Nothing carried fits here" and no Wear',
          'Nothing carried fits here' in txt(T(page, 'kit-pos-none')) and T(page, 'kit-pos-wear').count() == 0, txt(T(page, 'kit-pos-none')))
    close_sheet(page)
    # datalist suggestions (decision 6)
    for slot, want in SUGGEST.items():
        open_cell(page, slot)
        inp = T(page, 'kit-pos-name').first
        opts = page.evaluate("(id) => { const d = id && document.getElementById(id); return d ? [...d.options].map(o => o.value) : null; }",
                             inp.get_attribute('list'))
        check(f'K3-AC4 K3 decision 6: the {slot} name box suggests {want}', opts is not None and want in opts, opts)
        close_sheet(page)
    # one cape at most
    type_in_cell(page, 'cape', 'Rain Cloak')
    close_sheet(page)
    check('K3-AC1 K3-AC4 a first cape is worn at cape', entry(kit(page), 'Rain Cloak') and entry(kit(page), 'Rain Cloak')['at'] == 'cape')
    type_in_cell(page, 'cape', 'Spare Cape')
    msg = txt(T(page, 'kit-pos-msg'))
    check('K3-AC1 K3-AC4 a second cape is refused: kit-pos-msg in words (one cape)', 'cape' in msg.lower() and 'No room' in msg, msg)
    worn = [e for e in kit(page)['items'] if e['at'] == 'cape']
    check('K3-AC1 only one cape stays worn', len(worn) == 1 and worn[0]['item']['name'] == 'Rain Cloak', worn)
    close_sheet(page)
    # an accessory worn through the old Equip button lands in the same cell (tail shows in biped once filled)
    check('K3-AC3 biped: tail still hidden while empty', pos(page, 'tail').count() == 0)
    t = add_item(page, TAIL_RING)
    page.locator(f'[data-testid="kit-item"][data-id="{t["id"]}"] [data-testid="kit-item-menu"]').first.click()  # K3b
    page.locator(f'[data-testid="kit-item"][data-id="{t["id"]}"] [data-testid="kit-item-equip"]').first.click()
    T(page, 'kit-preview-ok').click()
    check('K3-AC3 biped: tail is shown once something is worn there, filled and named',
          pos(page, 'tail').count() == 1 and pos(page, 'tail').first.get_attribute('data-filled') == 'true' and 'Brass Tail Ring' in txt(pos(page, 'tail')),
          (pos(page, 'tail').count(), txt(pos(page, 'tail'))))


def t_add_slot(page):
    fresh(page, [1])
    gear(page, 'Rex')
    open_kit_add(page)  # ZA5-AC3
    vals = option_values(T(page, 'kit-add-slot'))
    texts = option_texts(T(page, 'kit-add-slot'))
    check('K3-AC5 kit-add-slot has Not worn first (value none)', vals[:1] == ['none'] and texts[:1] == ['Not worn'], (vals[:2], texts[:2]))
    check('K3-AC5 kit-add-slot offers every slot id', all(s in vals for s in SLOT_IDS) and len(vals) == len(SLOT_IDS) + 1, vals)
    old = page.locator('[data-testid="kit-add-slot"]').count()
    check('K3-AC5 exactly one kit-add-slot select', old == 1, old)
    fill(T(page, 'kit-add-name'), 'Trail Backpack')
    T(page, 'kit-add-slot').first.select_option('back')
    T(page, 'kit-add-go').click()
    e = entry(kit(page), 'Trail Backpack')
    check('K3-AC5 K3-AC2 an item added with Worn on = back keeps slot back (bronze)', e is not None and e['item']['slot'] == 'back' and e['item']['tier'] == 'bronze', e)
    fill(T(page, 'kit-add-name'), 'Plain Spoon')
    T(page, 'kit-add-go').click()
    e = entry(kit(page), 'Plain Spoon')
    check('K3-AC5 with Not worn the item has no slot (none)', e is not None and e['item'].get('slot', 'none') == 'none', e)
    # the item added "Worn on back" can be worn from the back cell
    open_cell(page, 'back')
    check('K3-AC4 the back cell offers the carried backpack to wear', T(page, 'kit-pos-wear').count() == 1
          and any('Trail Backpack' in t for t in option_texts(T(page, 'kit-pos-fit'))), option_texts(T(page, 'kit-pos-fit')))
    T(page, 'kit-pos-wear').first.click()
    T(page, 'kit-preview-ok').click()
    close_sheet(page)
    check('K3-AC4 the backpack is worn at back', entry(kit(page), 'Trail Backpack')['at'] == 'back' and pos(page, 'back').first.get_attribute('data-filled') == 'true')
    # a second item typed into the full back slot displaces the first to the pack
    type_in_cell(page, 'back', 'Day Satchel')
    close_sheet(page)
    check('K3-AC1 a new item in a full single slot sends the old one to the pack',
          entry(kit(page), 'Day Satchel')['at'] == 'back' and entry(kit(page), 'Trail Backpack')['at'] == 'pack',
          (entry(kit(page), 'Day Satchel'), entry(kit(page), 'Trail Backpack')))


# ------------------------------------------------------------------ K3-AC6 accessibility, layout, themes
AXE_PATH = ROOT + '/vendor/node_modules/axe-core/axe.min.js'
AXE = AXE_PATH if os.path.exists(AXE_PATH) else None
TARGETS_JS = """(scope) => { const out = {small: [], unlabeled: []};
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const name = e => (e.getAttribute('aria-label') || '').trim() ||
    (e.getAttribute('aria-labelledby') || '').split(' ').map(i => (document.getElementById(i) || {}).textContent || '').join('').trim() ||
    (e.labels && [...e.labels].map(l => l.textContent).join('').trim()) || (e.closest('label') || {}).textContent?.trim() ||
    (e.tagName === 'BUTTON' || e.tagName === 'A' ? e.textContent.trim() : '') || (e.getAttribute('title') || '').trim();
  const sel = 'button, [role=button], a[href], input:not([type=hidden]), select, textarea, [role=switch]';
  const seen = new Set();
  for (const root of document.querySelectorAll(scope)) {
    const els = root.matches(sel) ? [root] : [...root.querySelectorAll(sel)];
    for (const e of els) {
      if (seen.has(e) || !vis(e)) continue; seen.add(e);
      const r = e.getBoundingClientRect(); const id = e.dataset.testid || e.id || e.outerHTML.slice(0, 60);
      if (!e.matches('input[type=checkbox], input[type=radio]') && (r.width < 43.5 || r.height < 43.5)) out.small.push(`${id} ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (!name(e)) out.unlabeled.push(id);
    } }
  return out; }"""
SCOPE = '[data-testid="kit-doll"], [data-testid="kit-layout"], [data-testid="kit-pos-sheet"], [data-testid="kit-add-slot"]'


def stock(page):
    """Rex with a worn typed item, a carried item, and the doll in each layout available to the screens below."""
    fresh(page, [1])
    gear(page, 'Rex')
    type_in_cell(page, 'eyes', 'Sunglasses')
    close_sheet(page)
    add_item(page, KNEE_PAD)


def screens(page):
    def biped():
        close_sheet(page)
        tab(page, 'kit')
        set_layout(page, 'biped')

    def quad():
        close_sheet(page)
        tab(page, 'kit')
        set_layout(page, 'quadruped')

    def sheet():
        close_sheet(page)
        tab(page, 'kit')
        set_layout(page, 'biped')
        open_cell(page, 'knees')
    return [('doll (two legs)', biped), ('doll (four legs)', quad), ('slot sheet open', sheet)]


def t_a11y(page):
    stock(page)
    small, unlabeled = [], []
    for label, prep in screens(page):
        prep()
        o = page.evaluate(TARGETS_JS, SCOPE)
        small += [f'{label}: {x}' for x in o['small']]
        unlabeled += [f'{label}: {x}' for x in o['unlabeled']]
        check(f'K3-AC6 {label}: no sideways scroll', no_hscroll(page), page.evaluate('() => document.documentElement.scrollWidth'))
        page.screenshot(path=f'{SHOTS}/{re.sub(r"[^a-z]+", "-", label.lower())}-{VW}.png', full_page=True)
    close_sheet(page)
    check('K3-AC6 every visible doll and sheet control is at least 44 px', not small, '; '.join(small[:25]))
    check('K3-AC6 every doll and sheet control is labelled', not unlabeled, '; '.join(unlabeled[:25]))


def t_axe(browser, vp):
    if not check('K3-AC6 axe-core available (vendor/node_modules/axe-core)', AXE is not None, AXE_PATH):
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
            stock(p)
            for label, prep in screens(p):
                prep()
                inject_axe(p, AXE)
                v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                    return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                      .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
                check(f'K3-AC6 axe: {label} ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
                check(f'K3-AC6 {label} ({scheme}): no sideways scroll', no_hscroll(p), p.evaluate('() => document.documentElement.scrollWidth'))
                p.screenshot(path=f'{SHOTS}/{re.sub(r"[^a-z]+", "-", label.lower())}-{vp[0]}-{scheme}.png', full_page=True)
            # filled green vs empty grey (ZF6-AC1; was red), in this colour scheme (K3-AC3)
            close_sheet(p)
            tab(p, 'kit')
            set_layout(p, 'biped')
            on_s, off_s = style(pos(p, 'eyes')), style(pos(p, 'ears'))
            check(f'K3-AC3 K3-AC6 filled and empty cells differ in computed colours ({scheme})', on_s != off_s, (on_s, off_s))
            bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        finally:
            ctx.close()
    check('K3-AC6 light and dark modes differ on the doll screens', len(bgs) == 2 and bgs['light'] != bgs['dark'], bgs)


def main():
    global VW
    print(f'# test_kit_slots.py {mode_label() if SERVED else "page " + PAGE}', flush=True)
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
                outside = []
                ctx.on('request', lambda r: (not is_local(r.url)) and outside.append(r.url))
                page = ctx.new_page()
                page.set_default_timeout(TIMEOUT)
                watch(page, f'main@{vp[0]}')
                page.goto(URL)
                page.wait_for_selector('[data-testid="app-title"]')
                check('K3 test hook has kitLayout()', page.evaluate('() => typeof window.__dccTracker.kitLayout === "function"'))
                section('K3-AC3 doll layouts', t_doll_layouts, page)
                section('K3-AC3 filled and empty, K3-AC4 sheet', t_filled_empty, page)
                section('K3-AC4 wear, suggestions, cape', t_wear_and_cape, page)
                section('K3-AC5 Worn on', t_add_slot, page)
                section('K3-AC6 targets', t_a11y, page)
                hosts = sorted({re.sub(r'^\w+://([^/]+).*$', r'\1', u) for u in outside})
                if SERVED:
                    check('K3-AC6 the served page requests nothing from another origin', not hosts, hosts)
                else:
                    check('K3-AC6 the page requests nothing outside except Google Fonts',
                          all(h in ('fonts.googleapis.com', 'fonts.gstatic.com') for h in hosts), hosts)
                ctx.close()
                section('K3-AC6 axe', t_axe, browser, vp)
            browser.close()
        VW = ''
        check('K3-AC6 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
        served_checks(check, 'kit slots suite')
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_kit_slots.json', 'w') as f:
        json.dump({'suite': 'test_kit_slots', 'page': PAGE, 'mode': mode_label(), 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
