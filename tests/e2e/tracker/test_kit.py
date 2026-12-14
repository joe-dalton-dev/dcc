#!/usr/bin/env python3
"""Browser tests for workstream K2 (SPEC "Workstream K", K2-AC1 to AC5): the Gear tab, the Advance and Level up
sections of the edit view and the GM loot panel, in this-device mode. Screen contract: docs/KIT-UI.md (testids,
texts, the test hook additions `kit(id?)` and `setLibrary(store)`), on top of docs/TRACKER-UI.md.

Usage: python3 tests/e2e/tracker/test_kit.py [dist/tracker.html]                        (file mode)
       python3 tests/e2e/tracker/test_kit.py --base-url http://127.0.0.1:8790/tracker/  (served mode, SPEC F1-AC7;
       start the server first: python3 tests/support/serve.py dist/site --port 8790)
Writes reports/test_kit.json ({"suite","passed","failed"}) and screenshots in reports/kit-shots/.
Every check id starts with the AC id it covers and ends with the viewport width. Exit code 1 if any check failed.

The page is driven only through the data-testids in docs/KIT-UI.md and docs/TRACKER-UI.md, window.__dccTracker,
window.DCCLibrary / window.DCCKit (module globals) and visible text the contract lists. Every item, loot table and
name below is invented for this suite (SPEC K decisions: nothing from the books). Crawlers are the golden Rex
(STR 5, Heal spell, Warhammer rk 3, Detect Lies rk 3, Perception rk 2, Floor 1, Level 1) and Marcus (golden 2).

Readings (where docs/KIT-UI.md or SPEC K leaves a detail open):
K1  Dice: a d20 face f comes from rng() = (f - 0.5) / 20 and a d6 face from (f - 0.5) / 6 (1 + floor(rng * sides), as
    the stage 1 dice); a loot table of two weight-1 entries picks the first for rng 0.25 and the second for 0.75
    (DCCLibrary.rollLoot: one rng() call). The suite sets a constant rng, so the order of the dice doesn't matter.
K2  A button that "can't apply" may be either `disabled` or enabled with a refusal in `kit-msg`; for the Hotlist cap
    the suite accepts `disabled`, or a click that leaves the kit unchanged and puts `Hotlist is full` in `kit-msg`.
K3  Give: `kit-item-give` shows `kit-give-to` (and the `kit-preview` sheet); the suite picks the receiver in
    `kit-give-to` (by option value = crawler id, else by option text holding the name), then presses
    `kit-preview-ok`. A pack item given away lists `No sheet changes` in the preview.
K4  Equip of a held item shows `kit-slot-pick` (still in the K2 table; K3 only removed the old `kit-slot` rows); the suite picks `held2` there and then presses `kit-preview-ok`.
    `kit-preview-line` texts equal DCCKit.effects(record, itemId, slot) (or `No sheet changes` when that is []).
K5  `kit-item` text shows the tier by its id or name (`bronze` / `Bronze`), compared case-insensitively; `×2` for qty 2.
K6  `lvl-reason`, `adv-learn`, `kit-add-kind`, `kit-slot-pick`, `loot-table`, `loot-item`, `loot-to` are <select>s.
    Reasons and kinds are chosen by option value (the ids in LEVEL_REASONS / ITEM_KINDS), the boss tier by value
    (`1`-`6`), everything else by the option's visible text. `lvl-all` and `lvl-d2` are checkboxes or aria-pressed
    toggles (either is accepted). `lvl-go` levels the selected crawler, or every crawler when `lvl-all` is on.
K7  The fake library store given to `setLibrary` has the `stores.js` shape (SPEC L AC8, `libraryStore` results):
    `{ monsters, items, encounters, loot }`, each with async `list({limit, cursor})` -> `{ ok: true, value: { items:
    [{ id, version, value, updated }], cursor: null } }`, `get(id)` -> `{ ok: true, value: { id, version, value,
    updated } }` or `{ ok: false, code: 'not_found' }`, and `create`/`update`/`remove`. After `setLibrary` the suite
    leaves and re-opens the Party tab so the panel lists again.
K8  "Loot: <text> → <crawler>" uses the picked entry's text and the crawler's name; a text-only entry gives a `gear`
    item named by the text at the table's tier; an item entry gives a copy of the library item.
K9  Level up applies to the selected crawler on this device (the user of this device is the GM: SPEC K2-AC4); the
    level shows in `app-sub` as `Level N`.
K10 This-device mode (K2-AC4) is checked through its effects: each K change is one undo step (`undoDepth` + 1, Undo
    takes it back) and the kit survives a reload (it is saved on the device).
K11 The use log: `__dccTracker.log()` holds an entry whose text includes `Used <name>` / `Cast <name> from a scroll`.
K12 44 px targets, labels and no sideways scroll are measured on the new screens only (inside `view-kit`,
    `kit-preview`, `kit-panel`, and the `adv-*` / `lvl-*` controls of the edit view).
"""
import sys, os, re, json, subprocess, traceback

# repository root from this file's own location (tests/e2e/<page>/), so any checkout path works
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
SHOTS = REPORTS + '/kit-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
TIMEOUT = 5000  # ms for one Playwright action: a missing testid fails fast instead of waiting 30 s
ARROW = '→'

GOLDEN = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']

passed, failed, ERRORS = [], [], []
VW = ''  # current viewport label, appended to every check id


def check(cid, cond, detail=''):
    cid = f'{cid} @{VW}' if VW else cid
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        d = str(detail)
        failed.append({'id': cid, 'detail': d[:800]})
        print('FAIL', cid, '::', d[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    """Run a block of checks; if it crashes, record that as a failure and keep going."""
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        lines = str(e).splitlines()
        waiting = next((x.strip() for x in lines if 'waiting for' in x), '')  # names the missing testid
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {lines[0] if lines else ""} {waiting}')
        return None


def watch(page, tag):
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    page.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and ERRORS.append(f'{tag} console: {m.text}'))


def make_codes():
    """Codes for golden Rex (1) and Marcus (2): DCCRules.encode, then the DCT1 export of the crawler with an empty kit (ZD17)."""
    drafts = {str(c['id']): c['draft'] for c in GOLDEN if c['id'] in (1, 2)}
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

# ------------------------------------------------------------------ invented item records (DCCLibrary item v1)
LADLE = {'v': 1, 'name': 'Brass Ladle', 'kind': 'gear', 'tier': 'bronze'}
VISOR = {'v': 1, 'name': 'Tin Visor', 'kind': 'armour', 'tier': 'silver', 'slot': 'head', 'dr': 1,
         'benefits': [{'kind': 'stat', 'stat': 'STR', 'x': 2, 'when': 'equipped'}]}
CAP = {'v': 1, 'name': 'Felt Cap', 'kind': 'armour', 'tier': 'bronze', 'slot': 'head'}
CHARM = {'v': 1, 'name': 'Tin Charm', 'kind': 'accessory', 'tier': 'silver', 'slot': 'neck',
         'benefits': [{'kind': 'buff', 'text': 'Hums near traps', 'when': 'equipped'}]}
COMPASS = {'v': 1, 'name': 'Brass Compass', 'kind': 'gear', 'tier': 'silver',
           'benefits': [{'kind': 'unique', 'text': 'Always points at the stairs', 'when': 'carried'}]}
MALLET = {'v': 1, 'name': 'Copper Mallet', 'kind': 'weapon', 'tier': 'bronze', 'slot': 'held1',
          'weapon': {'skill': 'Warhammer', 'stat': 'STR', 'dmgStat': 'STR', 'die': '1d8', 'type': 'Bludgeoning'}}
PELLET = {'v': 1, 'name': 'Smoke Pellet', 'kind': 'consumable', 'tier': 'bronze'}
LAMP = {'v': 1, 'name': 'Wind-up Lamp', 'kind': 'gear', 'tier': 'bronze', 'uses': 2}
SPARK = {'v': 1, 'name': 'Paper Spark', 'kind': 'scroll', 'tier': 'bronze'}
KETTLE = {'v': 1, 'name': 'Copper Kettle', 'kind': 'gear', 'tier': 'silver',
          'benefits': [{'kind': 'unique', 'text': 'Boils water in a breath', 'when': 'carried'}]}
KETTLE_ID = 'i_abcdefghijklmnopqrst'
CRATE = {'v': 1, 'name': 'Cellar Crate', 'tier': 'silver',
         'entries': [{'text': 'One copper kettle', 'weight': 1, 'itemId': KETTLE_ID}, {'text': 'Bent nails', 'weight': 1}]}
HOSTILE_NAME = '<img src=x onerror="window.__kx=1">Sock'
HOSTILE_TABLE = {'v': 1, 'name': '<img src=x onerror="window.__kx2=1">Crate', 'tier': '',
                 'entries': [{'text': '<b>Shiny</b> bits', 'weight': 1}]}


# ------------------------------------------------------------------ page helpers (as tests/e2e/tracker/test_tracker.py)
def T(page, tid):
    return page.get_by_test_id(tid)


def M(page, tid, name):
    """A (many) element picked by data-name."""
    return page.locator(f'[data-testid="{tid}"][data-name="{name}"]')


def D(page, tid, val, attr='data-id'):
    return page.locator(f'[data-testid="{tid}"][{attr}="{val}"]')


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def txt(loc):
    return loc.first.inner_text().strip() if loc.count() else ''


def texts(loc):
    return [loc.nth(i).inner_text().strip() for i in range(loc.count())]


def pressed(loc):
    return loc.first.get_attribute('aria-pressed') == 'true'


def fill(loc, v):
    """Type a value like a user and commit it (input event, then blur fires change)."""
    loc.first.fill(str(v))
    loc.first.evaluate('e => e.blur()')


def cur(page):
    return page.evaluate('window.__dccTracker.current()')


def recs(page):
    return page.evaluate('window.__dccTracker.records()')


def rec_of(page, name):
    return next((r for r in recs(page) if r['identity']['name'] == name), None)


def skill(rec, name):
    return next((s for s in rec['skills'] if s['n'] == name), None)


def kit(page, cid=None):
    """__dccTracker.kit(id?): a deep copy of the crawler's kit (default: the selected crawler)."""
    return page.evaluate('(id) => id ? window.__dccTracker.kit(id) : window.__dccTracker.kit()', cid)


def entry(k, name):
    return next((e for e in (k or {}).get('items', []) if e.get('item', {}).get('name') == name), None)


def undo_depth(page):
    return page.evaluate('window.__dccTracker.undoDepth()')


def const_rng(page, v):
    page.evaluate('(v) => window.__dccTracker.setRng(() => v)', v)


def d20(face):
    return (face - 0.5) / 20


def tab(page, name):
    t = T(page, f'tab-{name}')
    if t.first.get_attribute('aria-selected') != 'true':
        t.first.click()


def reset(page):
    # clear, and stop any save-on-unload from writing it back before the reload
    page.evaluate('() => { try { localStorage.clear(); Storage.prototype.setItem = function () {}; } catch (e) {} }')
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')


def import_codes(page, codes):
    tab(page, 'party')
    fill(T(page, 'import-code'), '\n'.join(codes))
    T(page, 'import-add').click()
    for _ in range(10):
        if shown(T(page, 'dup-prompt')):
            T(page, 'dup-replace').click()
        elif shown(T(page, 'cw-prompt')):
            T(page, 'cw-confirm').click()
        else:
            break
    return txt(T(page, 'import-msg'))


def fresh(page, ids):
    reset(page)
    import_codes(page, [CODES[str(i)] for i in ids])


def select(page, name):
    tab(page, 'party')
    page.locator('[data-testid="party-row"]').filter(has_text=f'Crawler {name}').first.click()
    tab(page, 'status')


def gear(page, name='Rex'):
    select(page, name)
    tab(page, 'kit')


def no_hscroll(page):
    return page.evaluate('() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')


def encode(page, rec):
    """A DIT1. share code made in the page by DCCLibrary.encode('item', record) (SPEC L, AC9)."""
    code = page.evaluate("(r) => window.DCCLibrary.encode('item', r)", rec)
    if not code:
        raise RuntimeError(f'DCCLibrary.encode refused {rec["name"]}')
    return code


def add_typed(page, name, kind='gear', qty=1):
    open_kit_add(page)  # ZA5-AC3
    fill(T(page, 'kit-add-name'), name)
    T(page, 'kit-add-kind').select_option(kind)
    fill(T(page, 'kit-add-qty'), qty)
    T(page, 'kit-add-go').click()


def add_code(page, code):
    open_kit_add(page)  # ZA5-AC3
    fill(T(page, 'kit-add-code'), code)
    T(page, 'kit-add-code-go').click()


def add_item(page, rec):
    """Add an item record through the Gear tab's code box; returns its kit entry."""
    add_code(page, encode(page, rec))
    e = entry(kit(page), rec['name'])
    if e is None:
        raise RuntimeError(f'{rec["name"]} not in the kit after kit-add-code-go: {txt(T(page, "kit-msg"))}')
    return e


def row(page, e):
    return D(page, 'kit-item', e['id'])


def act(page, e, action):
    """K3b: the row's actions stay hidden until its kit-item-menu (the ellipsis button) is pressed."""
    r = row(page, e)
    a = r.locator(f'[data-testid="kit-item-{action}"]').first
    if not (a.count() and a.is_visible()):
        r.locator('[data-testid="kit-item-menu"]').first.click()
    return a


def disabled(loc):
    return loc.count() > 0 and (loc.first.is_disabled() or loc.first.get_attribute('aria-disabled') == 'true')


def select_text(loc, text):
    """Pick the first option whose visible text includes `text` (K6)."""
    val = loc.first.evaluate('(s, t) => { const o = [...s.options].find(o => o.textContent.includes(t)); return o ? o.value : null; }', text)
    if val is None:
        raise RuntimeError(f'no option holding {text!r}: {option_texts(loc)}')
    loc.first.select_option(val)


def select_crawler(loc, rec):
    """K3: by option value = crawler id, else by option text holding the name."""
    vals = loc.first.evaluate('s => [...s.options].map(o => o.value)')
    if rec['id'] in vals:
        loc.first.select_option(rec['id'])
    else:
        select_text(loc, rec['identity']['name'])


def option_texts(loc):
    return loc.first.evaluate('s => [...s.options].map(o => o.textContent.trim())') if loc.count() else []


def option_values(loc):
    return loc.first.evaluate('s => [...s.options].map(o => o.value)') if loc.count() else []


def set_on(loc, on):
    """K6: a checkbox or an aria-pressed toggle."""
    el = loc.first
    if el.evaluate('e => e.tagName === "INPUT" && e.type === "checkbox"'):
        el.set_checked(on)
    elif pressed(loc) != on:
        el.click()


def set_value(loc, v):
    if loc.first.evaluate('e => e.tagName') == 'SELECT':
        loc.first.select_option(str(v))
    else:
        fill(loc, v)


def preview_lines(page):
    return texts(T(page, 'kit-preview-line'))


def effects(page, item_id, slot):
    return page.evaluate('([id, slot]) => window.DCCKit.effects(window.__dccTracker.current(), id, slot)', [item_id, slot])


def wait_until(page, fn, ms=3000):
    for _ in range(ms // 100):
        try:
            if fn():
                return True
        except Exception:  # noqa: BLE001
            pass
        page.wait_for_timeout(100)
    return bool(fn())


# ------------------------------------------------------------------ K2-AC1 Gear tab: frame, wealth, adding items
def t_gear_basics(page):
    fresh(page, [1, 2])
    select(page, 'Rex')
    check('K2-AC1 the Gear tab is labelled Gear', txt(T(page, 'tab-kit')) == 'Gear', txt(T(page, 'tab-kit')))
    tab(page, 'kit')
    check('K2-AC1 tab-kit opens view-kit (aria-selected)', shown(T(page, 'view-kit')) and T(page, 'tab-kit').first.get_attribute('aria-selected') == 'true')
    check('K2-AC1 a fresh crawler shows kit-empty "Nothing carried yet"', 'Nothing carried yet' in txt(T(page, 'kit-empty')), txt(T(page, 'kit-empty')))
    check('K2-AC1 the hook gives an empty kit', kit(page) == {'items': [], 'spells': [], 'gold': 0, 'junk': 0}, kit(page))
    check('K2-AC1 kit-hot-count reads Hotlist 0/10', txt(T(page, 'kit-hot-count')) == 'Hotlist 0/10', txt(T(page, 'kit-hot-count')))
    slots = [page.locator('[data-testid="kit-pos"]').nth(i).get_attribute('data-slot') for i in range(page.locator('[data-testid="kit-pos"]').count())]
    biped_ids = ['head', 'torso', 'arms', 'hands', 'held1', 'held2', 'legs', 'feet', 'back', 'face', 'eyes', 'ears', 'neck', 'cape',
                 'wrist', 'ring', 'nipple', 'piercing', 'waist', 'knees', 'other']  # K3: tail is hidden while empty (biped)
    check('K3-AC3 K2-AC1 the doll has one kit-pos cell per slot id (no tail while empty), each once', sorted(slots) == sorted(biped_ids), slots)
    check('K3b-AC1 K2-AC1 every slot is empty (data-filled false, aria-label ends in empty)',
          all(T(page, 'kit-pos').nth(i).get_attribute('data-filled') == 'false' and (T(page, 'kit-pos').nth(i).get_attribute('aria-label') or '').endswith(': empty')
              for i in range(T(page, 'kit-pos').count())), texts(T(page, 'kit-pos')))
    # gold and junk, -/+ and typed
    T(page, 'kit-gold-plus').click()
    check('K2-AC1 kit-gold-plus adds 1 gold', kit(page)['gold'] == 1 and T(page, 'kit-gold').first.input_value() == '1', kit(page)['gold'])
    fill(T(page, 'kit-gold'), 250)
    check('K2-AC1 typing 250 in kit-gold applies on change', kit(page)['gold'] == 250, kit(page)['gold'])
    T(page, 'kit-gold-minus').click()
    check('K2-AC1 kit-gold-minus takes 1 gold', kit(page)['gold'] == 249 and T(page, 'kit-gold').first.input_value() == '249', kit(page)['gold'])
    T(page, 'kit-junk-plus').click()
    T(page, 'kit-junk-plus').click()
    T(page, 'kit-junk-minus').click()
    check('K2-AC1 kit-junk -/+ (0 +1 +1 -1 = 1)', kit(page)['junk'] == 1 and T(page, 'kit-junk').first.input_value() == '1', kit(page)['junk'])
    fill(T(page, 'kit-junk'), 0)
    if not disabled(T(page, 'kit-junk-minus')):
        T(page, 'kit-junk-minus').click()
    check('K2-AC1 junk never goes below 0', kit(page)['junk'] == 0, kit(page)['junk'])
    fill(T(page, 'kit-gold'), 999999999)
    if not disabled(T(page, 'kit-gold-plus')):
        T(page, 'kit-gold-plus').click()
    check('K2-AC1 gold stays at its cap 999999999', kit(page)['gold'] == 999999999, kit(page)['gold'])
    fill(T(page, 'kit-gold'), 249)
    # add by name and kind
    open_kit_add(page)  # ZA5-AC3
    kinds = option_values(T(page, 'kit-add-kind'))
    want = page.evaluate('window.DCCLibrary.ITEM_KINDS')
    check('K2-AC1 kit-add-kind offers DCCLibrary.ITEM_KINDS', all(k in kinds for k in want), (kinds, want))
    depth = undo_depth(page)
    add_typed(page, LADLE['name'], 'gear', 2)
    e = entry(kit(page), 'Brass Ladle')
    check('K2-AC1 a typed-in item goes to the pack: gear, bronze, qty 2',
          e is not None and e['item']['kind'] == 'gear' and e['item']['tier'] == 'bronze' and e['qty'] == 2 and e['at'] == 'pack', e)
    r = txt(row(page, e)) if e else ''
    check('K2-AC1 kit-item shows name, tier and ×2 (K5)', 'Brass Ladle' in r and 'bronze' in r.lower() and '×2' in r, r)
    check('K2-AC1 kit-empty is gone once something is carried', T(page, 'kit-empty').count() == 0)
    check('K2-AC4 K10 adding an item is one undo step (this-device mode)', undo_depth(page) == depth + 1, (depth, undo_depth(page)))
    # add from a DIT1. code made by DCCLibrary.encode
    e2 = add_item(page, COMPASS)
    check('K2-AC1 a DIT1. code adds the item record to the pack', e2['at'] == 'pack' and e2['item']['tier'] == 'silver'
          and e2['item']['benefits'][0]['text'] == 'Always points at the stairs', e2)
    check('K2-AC1 kit-note lists a carried benefit with the item name',
          any('Brass Compass' in n and 'Always points at the stairs' in n for n in texts(T(page, 'kit-note'))), texts(T(page, 'kit-note')))
    n = len(kit(page)['items'])
    add_code(page, 'DIT1.not-a-real-code')
    check('K2-AC1 a bad code: kit-msg "Not a valid item code" and nothing added',
          'Not a valid item code' in txt(T(page, 'kit-msg')) and len(kit(page)['items']) == n, (txt(T(page, 'kit-msg')), len(kit(page)['items'])))
    add_code(page, 'DMN1.' + encode(page, LADLE)[5:])
    check('K2-AC1 a code of another kind (DMN1.) is refused too', 'Not a valid item code' in txt(T(page, 'kit-msg')) and len(kit(page)['items']) == n,
          txt(T(page, 'kit-msg')))
    # undo, reload
    tab(page, 'status')
    T(page, 'undo').click()
    tab(page, 'kit')
    check('K2-AC4 K10 Undo takes the last add back', entry(kit(page), 'Brass Compass') is None and entry(kit(page), 'Brass Ladle') is not None, kit(page))
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')
    rex = rec_of(page, 'Rex')
    k = kit(page, rex['id']) if rex else None
    check('K2-AC4 K10 the kit is saved on this device (reload keeps gold, junk and items)',
          k is not None and k['gold'] == 249 and k['junk'] == 0 and entry(k, 'Brass Ladle') is not None, k)
    check('K2-AC1 the other crawler kept an empty kit', kit(page, rec_of(page, 'Marcus')['id'])['items'] == [])


# ------------------------------------------------------------------ K2-AC1 equip, preview, slots, notes
def t_gear_equip(page):
    fresh(page, [1])
    gear(page)
    v = add_item(page, VISOR)
    check('K2-AC1 Equip is enabled for an item with a slot', not disabled(act(page, v, 'equip')))
    act(page, v, 'equip').click()
    lines = preview_lines(page)
    check('K2-AC1 Equip opens kit-preview with the sheet changes (STR enhanced 5 → 7, DR 0 → 1)',
          shown(T(page, 'kit-preview')) and f'STR enhanced 5 {ARROW} 7' in lines and f'DR 0 {ARROW} 1' in lines, lines)
    check('K2-AC1 K4 the preview lines are DCCKit.effects(rec, item, head)', lines == effects(page, v['id'], 'head'), (lines, effects(page, v['id'], 'head')))
    T(page, 'kit-preview-cancel').click()
    r = cur(page)
    check('K2-AC1 Cancel closes the preview and changes nothing', T(page, 'kit-preview').count() == 0 and entry(kit(page), 'Tin Visor')['at'] == 'pack'
          and r['stats']['STR']['enh'] == 5 and r['state']['dr'] == 0, (entry(kit(page), 'Tin Visor'), r['stats']['STR'], r['state']['dr']))
    depth = undo_depth(page)
    act(page, v, 'equip').click()
    T(page, 'kit-preview-ok').click()
    r = cur(page)
    check('K2-AC1 OK equips: the Tin Visor is at head, STR enhanced 7, DR 1',
          entry(kit(page), 'Tin Visor')['at'] == 'head' and r['stats']['STR'] == {'base': 5, 'enh': 7} and r['state']['dr'] == 1,
          (entry(kit(page), 'Tin Visor'), r['stats']['STR'], r['state']['dr']))
    check('K2-AC4 K10 equip is one undo step', undo_depth(page) == depth + 1, (depth, undo_depth(page)))
    check('K2-AC1 the head slot row names the Tin Visor', 'Tin Visor' in txt(D(page, 'kit-pos', 'head', 'data-slot')), txt(D(page, 'kit-pos', 'head', 'data-slot')))
    tab(page, 'edit')
    check('K2-AC1 the edit view shows the enhanced STR 7 from the equipped item', T(page, 'edit-stat-STR-enh').first.input_value() == '7',
          T(page, 'edit-stat-STR-enh').first.input_value())
    tab(page, 'status')
    check('K2-AC1 Status shows DR 1', txt(T(page, 'dr-value')) == '1', txt(T(page, 'dr-value')))
    # displacing: a second head item moves the first to the pack
    tab(page, 'kit')
    c = add_item(page, CAP)
    act(page, c, 'equip').click()
    lines = preview_lines(page)
    check('K2-AC1 the preview names the displaced item ("Moves Tin Visor to the pack")', 'Moves Tin Visor to the pack' in lines, lines)
    T(page, 'kit-preview-ok').click()
    r = cur(page)
    check('K2-AC1 the Felt Cap is at head, the Tin Visor back in the pack, STR 5 and DR 0 again',
          entry(kit(page), 'Felt Cap')['at'] == 'head' and entry(kit(page), 'Tin Visor')['at'] == 'pack'
          and r['stats']['STR']['enh'] == 5 and r['state']['dr'] == 0, (kit(page), r['stats']['STR'], r['state']['dr']))
    # unequip through Pack
    act(page, v, 'equip').click()
    T(page, 'kit-preview-ok').click()
    act(page, entry(kit(page), 'Tin Visor'), 'pack').click()
    r = cur(page)
    check('K2-AC1 Pack unequips and takes the bonus back exactly (STR 5, DR 0, head empty)',
          entry(kit(page), 'Tin Visor')['at'] == 'pack' and r['stats']['STR']['enh'] == 5 and r['state']['dr'] == 0
          and D(page, 'kit-pos', 'head', 'data-slot').first.get_attribute('data-filled') == 'false' and 'Tin Visor' not in txt(D(page, 'kit-pos', 'head', 'data-slot')), (r['stats']['STR'], r['state']['dr'], txt(D(page, 'kit-pos', 'head', 'data-slot'))))
    tab(page, 'edit')
    check('K2-AC1 the edit view is back to STR 5', T(page, 'edit-stat-STR-enh').first.input_value() == '5', T(page, 'edit-stat-STR-enh').first.input_value())
    # an accessory with a note-only benefit
    tab(page, 'kit')
    ch = add_item(page, CHARM)
    act(page, ch, 'equip').click()
    lines = preview_lines(page)
    check('K2-AC1 a benefit that changes no number previews as "No sheet changes"', lines == ['No sheet changes'], lines)
    T(page, 'kit-preview-ok').click()
    check('K2-AC1 an accessory worn shows in its kit-pos cell (neck) and kit-acc-count Accessories 1/10',
          'Tin Charm' in txt(D(page, 'kit-pos', 'neck', 'data-slot')) and txt(T(page, 'kit-acc-count')) == 'Accessories 1/10',
          (txt(D(page, 'kit-pos', 'neck', 'data-slot')), txt(T(page, 'kit-acc-count'))))
    check('K2-AC1 kit-note shows the equipped benefit, prefixed by the item name',
          any('Tin Charm' in n and 'Hums near traps' in n for n in texts(T(page, 'kit-note'))), texts(T(page, 'kit-note')))
    act(page, entry(kit(page), 'Tin Charm'), 'pack').click()
    check('K2-AC1 the note goes when the accessory is packed', not any('Hums near traps' in n for n in texts(T(page, 'kit-note'))), texts(T(page, 'kit-note')))
    # a held weapon: slot pick, custom weapon
    m = add_item(page, MALLET)
    act(page, m, 'equip').click()
    check('K2-AC1 a held item shows kit-slot-pick with held1 and held2',
          all(s in option_values(T(page, 'kit-slot-pick')) for s in ('held1', 'held2')), option_values(T(page, 'kit-slot-pick')))
    T(page, 'kit-slot-pick').select_option('held2')
    lines = preview_lines(page)
    check('K2-AC1 K4 the weapon preview is DCCKit.effects(rec, item, held2) and names the Warhammer',
          lines == effects(page, m['id'], 'held2') and any(x.startswith('Warhammer') for x in lines), (lines, effects(page, m['id'], 'held2')))
    T(page, 'kit-preview-ok').click()
    r = cur(page)
    check('K2-AC1 the mallet is in held2 and the Warhammer uses its 1d8 die',
          entry(kit(page), 'Copper Mallet')['at'] == 'held2' and (r['attacks'].get('Warhammer') or {}).get('die') == '1d8'
          and 'Copper Mallet' in txt(D(page, 'kit-pos', 'held2', 'data-slot')), (entry(kit(page), 'Copper Mallet'), r['attacks']))
    act(page, entry(kit(page), 'Copper Mallet'), 'pack').click()
    check('K2-AC1 packing the weapon takes the custom weapon back', 'Warhammer' not in cur(page)['attacks'], cur(page)['attacks'])
    # buttons that can't apply
    lad = entry(kit(page), 'Felt Cap')
    add_typed(page, 'Spare Cog')
    cog = entry(kit(page), 'Spare Cog')
    check('K2-AC1 Equip is disabled for an item with slot none', disabled(act(page, cog, 'equip')))
    check('K2-AC1 Use is disabled for plain gear', disabled(act(page, cog, 'use')))
    check('K2-AC1 Give is disabled with no other crawler', disabled(act(page, cog, 'give')) and disabled(act(page, lad, 'give')))
    page.screenshot(path=f'{SHOTS}/gear-{VW}.png', full_page=True)


# ------------------------------------------------------------------ K2-AC1 Hotlist
def t_gear_hotlist(page):
    fresh(page, [1])
    gear(page)
    heal = M(page, 'kit-spell-hot', 'Heal')
    check('K2-AC1 a kit-spell-hot toggle per Spell skill (Heal), off', heal.count() == 1 and not pressed(heal), heal.count())
    check('K2-AC1 no toggle for a non-spell skill', M(page, 'kit-spell-hot', 'Warhammer').count() == 0)
    heal.first.click()
    check('K2-AC1 the spell goes on the Hotlist (aria-pressed, Hotlist 1/10, kit.spells)',
          pressed(heal) and txt(T(page, 'kit-hot-count')) == 'Hotlist 1/10' and kit(page)['spells'] == ['Heal']
          and txt(M(page, 'kit-hot', 'Heal')) == 'Heal', (txt(T(page, 'kit-hot-count')), kit(page)['spells']))
    add_typed(page, 'Spare Cog 1')
    e = entry(kit(page), 'Spare Cog 1')
    act(page, e, 'hot').click()
    check('K2-AC1 an item goes on the Hotlist (at hot, kit-hot data-id, Hotlist 2/10)',
          entry(kit(page), 'Spare Cog 1')['at'] == 'hot' and txt(D(page, 'kit-hot', e['id'])) == 'Spare Cog 1'
          and txt(T(page, 'kit-hot-count')) == 'Hotlist 2/10', (entry(kit(page), 'Spare Cog 1'), txt(T(page, 'kit-hot-count'))))
    act(page, e, 'pack').click()
    check('K2-AC1 Pack takes it off the Hotlist (Hotlist 1/10)', entry(kit(page), 'Spare Cog 1')['at'] == 'pack'
          and txt(T(page, 'kit-hot-count')) == 'Hotlist 1/10' and D(page, 'kit-hot', e['id']).count() == 0, txt(T(page, 'kit-hot-count')))
    for i in range(1, 10):
        if i > 1:
            add_typed(page, f'Spare Cog {i}')
        act(page, entry(kit(page), f'Spare Cog {i}'), 'hot').click()
    check('K2-AC1 ten entries: Hotlist 10/10', txt(T(page, 'kit-hot-count')) == 'Hotlist 10/10' and T(page, 'kit-hot').count() == 10,
          (txt(T(page, 'kit-hot-count')), T(page, 'kit-hot').count()))
    add_typed(page, 'Spare Cog 10')
    e = entry(kit(page), 'Spare Cog 10')
    before = kit(page)
    b = act(page, e, 'hot')
    if disabled(b):
        check('K2-AC1 K2 Hotlist full: the Hotlist button is disabled', True)
    else:
        b.click()
        check('K2-AC1 K2 Hotlist full: kit-msg "Hotlist is full" and the kit is unchanged',
              'Hotlist is full' in txt(T(page, 'kit-msg')) and kit(page) == before, (txt(T(page, 'kit-msg')), entry(kit(page), 'Spare Cog 10')))
    heal.first.click()  # off: back to 9
    check('K2-AC1 the spell toggles off again (Hotlist 9/10)', not pressed(heal) and kit(page)['spells'] == []
          and txt(T(page, 'kit-hot-count')) == 'Hotlist 9/10', (txt(T(page, 'kit-hot-count')), kit(page)['spells']))


# ------------------------------------------------------------------ K2-AC1 use, give, drop
def t_gear_use_give(page):
    fresh(page, [1, 2])
    gear(page)
    p = add_item(page, PELLET)
    check('K2-AC1 Use is enabled for a consumable from a code', not disabled(act(page, p, 'use')))
    add_typed(page, 'Grey Pellet', 'consumable', 2)
    g = entry(kit(page), 'Grey Pellet')
    check('K2-AC1 Use is enabled for a consumable', not disabled(act(page, g, 'use')))
    act(page, g, 'use').click()
    g2 = entry(kit(page), 'Grey Pellet')
    check('K2-AC1 using a consumable takes 1 from qty (2 → 1, no ×2 shown)', g2 is not None and g2['qty'] == 1 and '×2' not in txt(row(page, g)),
          (g2, txt(row(page, g))))
    act(page, g, 'use').click()
    check('K2-AC1 using the last one removes the row', entry(kit(page), 'Grey Pellet') is None and row(page, g).count() == 0, kit(page))
    logs = json.dumps(page.evaluate('window.__dccTracker.log()'))
    check('K2-AC1 K11 the use is logged as "Used Grey Pellet"', 'Used Grey Pellet' in logs, logs[:300])
    s = add_item(page, SPARK)
    act(page, s, 'use').click()
    logs = json.dumps(page.evaluate('window.__dccTracker.log()'))
    check('K2-AC1 K11 a scroll logs "Cast Paper Spark from a scroll"', 'Cast Paper Spark from a scroll' in logs and entry(kit(page), 'Paper Spark') is None, logs[:300])
    lamp = add_item(page, LAMP)
    act(page, lamp, 'use').click()
    lp = entry(kit(page), 'Wind-up Lamp')
    check('K2-AC1 an item with uses loses one use (left 2 → 1) and stays', lp is not None and lp.get('left') == 1 and lp['qty'] == 1, lp)
    # give to Marcus: a pack item, no sheet changes
    marcus = rec_of(page, 'Marcus')
    lad = add_item(page, LADLE)
    check('K2-AC1 Give is enabled with another crawler', not disabled(act(page, lad, 'give')))
    act(page, lad, 'give').click()
    check('K2-AC1 K3 Give shows kit-give-to', shown(T(page, 'kit-give-to')))
    select_crawler(T(page, 'kit-give-to'), marcus)
    lines = preview_lines(page)
    check('K2-AC1 K3 Give shows the preview (a pack item: No sheet changes)', shown(T(page, 'kit-preview')) and lines == ['No sheet changes'], lines)
    T(page, 'kit-preview-ok').click()
    mk = kit(page, marcus['id'])
    check('K2-AC1 the Brass Ladle moved to Marcus\'s pack', entry(kit(page), 'Brass Ladle') is None and entry(mk, 'Brass Ladle') is not None
          and entry(mk, 'Brass Ladle')['at'] == 'pack', (kit(page), mk))
    # give an equipped item: unequipped first, the sheet goes back
    v = add_item(page, VISOR)
    act(page, v, 'equip').click()
    T(page, 'kit-preview-ok').click()
    act(page, entry(kit(page), 'Tin Visor'), 'give').click()
    select_crawler(T(page, 'kit-give-to'), marcus)
    T(page, 'kit-preview-ok').click()
    r = cur(page)
    mk = kit(page, marcus['id'])
    check('K2-AC1 giving an equipped item unequips it (STR 5, DR 0) and it lands in the receiver\'s pack',
          r['stats']['STR']['enh'] == 5 and r['state']['dr'] == 0 and (entry(mk, 'Tin Visor') or {}).get('at') == 'pack'
          and rec_of(page, 'Marcus')['stats']['STR']['enh'] == marcus['stats']['STR']['enh'], (r['stats']['STR'], r['state']['dr'], entry(mk, 'Tin Visor')))
    # drop
    d = entry(kit(page), 'Wind-up Lamp')
    act(page, d, 'drop').click()
    check('K2-AC1 Drop removes the item', entry(kit(page), 'Wind-up Lamp') is None and row(page, d).count() == 0, kit(page))
    # whatever is left, drop it all: kit-empty comes back
    for e in list(kit(page)['items']):
        act(page, e, 'drop').click()
    check('K2-AC1 dropping everything brings kit-empty back', kit(page)['items'] == [] and 'Nothing carried yet' in txt(T(page, 'kit-empty')),
          kit(page)['items'])
    select(page, 'Marcus')
    tab(page, 'kit')
    check('K2-AC1 Marcus\'s Gear tab lists what he was given', row(page, entry(kit(page), 'Brass Ladle') or {'id': 'none'}).count() == 1
          and row(page, entry(kit(page), 'Tin Visor') or {'id': 'none'}).count() == 1, kit(page))


# ------------------------------------------------------------------ K2-AC5 hostile names
def t_hostile(page):
    fresh(page, [1])
    gear(page)
    add_typed(page, HOSTILE_NAME)
    e = entry(kit(page), HOSTILE_NAME)
    check('K2-AC5 an item name with markup is kept as typed', e is not None, kit(page))
    r = row(page, e) if e else page.locator('[data-testid="kit-item"]')
    check('K2-AC5 the name shows as text in kit-item (no element made, onerror never ran)',
          '<img' in txt(r) and r.locator('img').count() == 0 and page.evaluate('window.__kx') is None, txt(r))
    add_item(page, {'v': 1, 'name': '<b>Bold</b> Spoon', 'kind': 'gear', 'tier': 'bronze',
                    'benefits': [], 'description': '<script>window.__kx3=1</script>'})
    check('K2-AC5 a DIT1. item with markup shows as text', '<b>Bold</b> Spoon' in txt(page.locator('[data-testid="kit-item"]').filter(has_text='Spoon'))
          and page.locator('[data-testid="view-kit"] b, [data-testid="view-kit"] img, [data-testid="view-kit"] script').count() == 0
          and page.evaluate('window.__kx3') is None)
    act(page, entry(kit(page), HOSTILE_NAME), 'hot').click()
    check('K2-AC5 the Hotlist shows the markup name as text', '<img' in txt(T(page, 'kit-hot')) and page.locator('[data-testid="kit-hot"] img').count() == 0,
          txt(T(page, 'kit-hot')))
    check('K2-AC5 no img src=x anywhere on the page', page.evaluate('() => !document.querySelector(\'img[src="x"]\')'))


# ------------------------------------------------------------------ K2-AC2 Advance
def tick(page, name, on=True):
    t = M(page, 'edit-skill', name).locator('[data-testid="edit-skill-tick"]')
    if pressed(t) != on:
        t.first.click()


def adv_row(page, name):
    return txt(M(page, 'adv-row', name))


def untrained_roll(page, name=None):
    """Roll a skill untrained (adds it to Tried untrained); returns its name."""
    tab(page, 'roll')
    if shown(T(page, 'roll-done')):
        T(page, 'roll-done').click()
    T(page, 'roll-kind-skill').click()
    pick = T(page, 'untrained-pick')
    if name is None:
        name = next(v for v in option_values(pick) if v and v != 'Lockpicking')
    pick.select_option(name)
    T(page, 'dice-app').click()
    const_rng(page, d20(10))
    T(page, 'roll-go').click()
    if shown(T(page, 'roll-done')):
        T(page, 'roll-done').click()
    return name


def t_advance(page):
    fresh(page, [1])
    select(page, 'Rex')
    tab(page, 'edit')
    check('K2-AC2 adv-session reads "Session check (ranks 1–4)"', txt(T(page, 'adv-session')) == 'Session check (ranks 1–4)', txt(T(page, 'adv-session')))
    check('K2-AC2 adv-floor reads "Floor check (all ranks)"', txt(T(page, 'adv-floor')) == 'Floor check (all ranks)', txt(T(page, 'adv-floor')))
    T(page, 'adv-session').click()
    check('K2-AC2 nothing ticked: adv-msg "Nothing ticked to check"', 'Nothing ticked to check' in txt(T(page, 'adv-msg')), txt(T(page, 'adv-msg')))
    tick(page, 'Warhammer')
    tick(page, 'Perception')
    const_rng(page, d20(12))
    depth = undo_depth(page)
    T(page, 'adv-session').click()
    check('K2-AC2 K1 a roll above the rank adds 1: "Warhammer 3 → 4 (rolled 12)"', adv_row(page, 'Warhammer') == f'Warhammer 3 {ARROW} 4 (rolled 12)', adv_row(page, 'Warhammer'))
    check('K2-AC2 "Perception 2 → 3 (rolled 12)"', adv_row(page, 'Perception') == f'Perception 2 {ARROW} 3 (rolled 12)', adv_row(page, 'Perception'))
    r = cur(page)
    check('K2-AC2 the ranks went up and the ticks are cleared', skill(r, 'Warhammer')['rk'] == 4 and skill(r, 'Perception')['rk'] == 3
          and not skill(r, 'Warhammer')['tick'] and not skill(r, 'Perception')['tick'], (skill(r, 'Warhammer'), skill(r, 'Perception')))
    check('K2-AC4 K10 a session check is one undo step', undo_depth(page) == depth + 1, (depth, undo_depth(page)))
    check('K2-AC2 the edit-skill row shows the new rank', M(page, 'edit-skill', 'Warhammer').locator('[data-testid="edit-skill-rank"]').first.input_value() == '4')
    tick(page, 'Detect Lies')
    const_rng(page, d20(2))
    T(page, 'adv-session').click()
    check('K2-AC2 a roll under the rank: "Detect Lies stays 3 (rolled 2)"', adv_row(page, 'Detect Lies') == 'Detect Lies stays 3 (rolled 2)', adv_row(page, 'Detect Lies'))
    check('K2-AC2 the result rows are those of the last check only', M(page, 'adv-row', 'Warhammer').count() == 0, texts(T(page, 'adv-row')))
    r = cur(page)
    check('K2-AC2 a failed roll keeps the rank and clears the tick', skill(r, 'Detect Lies')['rk'] == 3 and not skill(r, 'Detect Lies')['tick'], skill(r, 'Detect Lies'))
    tick(page, 'Detect Lies')
    const_rng(page, d20(3))
    T(page, 'adv-session').click()
    check('K2-AC2 a roll equal to the rank adds 1: "Detect Lies 3 → 4 (rolled 3)"', adv_row(page, 'Detect Lies') == f'Detect Lies 3 {ARROW} 4 (rolled 3)', adv_row(page, 'Detect Lies'))
    # session check skips rank 5+; floor check rolls it
    fill(M(page, 'edit-skill', 'Investigation').locator('[data-testid="edit-skill-rank"]'), 6)
    tick(page, 'Investigation')
    tick(page, 'Jumping')
    const_rng(page, d20(20))
    T(page, 'adv-session').click()
    r = cur(page)
    check('K2-AC2 a session check leaves a rank 6 skill alone (no row, still ticked)', M(page, 'adv-row', 'Investigation').count() == 0
          and skill(r, 'Investigation')['tick'] and skill(r, 'Investigation')['rk'] == 6 and adv_row(page, 'Jumping') == f'Jumping 1 {ARROW} 2 (rolled 20)',
          (texts(T(page, 'adv-row')), skill(r, 'Investigation')))
    T(page, 'adv-floor').click()
    check('K2-AC2 a floor check rolls every ticked rank: "Investigation 6 → 7 (rolled 20)"',
          adv_row(page, 'Investigation') == f'Investigation 6 {ARROW} 7 (rolled 20)', adv_row(page, 'Investigation'))
    # typed dice (B8)
    tab(page, 'roll')
    if shown(T(page, 'roll-done')):
        T(page, 'roll-done').click()
    T(page, 'roll-kind-skill').click()
    T(page, 'dice-typed').click()
    tab(page, 'edit')
    tick(page, 'Warhammer')
    T(page, 'adv-session').click()
    typed = M(page, 'adv-typed', 'Warhammer')
    check('K2-AC2 with typed dice the check asks for a d20 per ticked skill (adv-typed)', shown(typed), texts(T(page, 'adv-typed')))
    fill(typed, 15)
    T(page, 'adv-typed-go').click()
    check('K2-AC2 the typed d20 is used: "Warhammer 4 → 5 (rolled 15)"', adv_row(page, 'Warhammer') == f'Warhammer 4 {ARROW} 5 (rolled 15)', adv_row(page, 'Warhammer'))
    tab(page, 'roll')
    T(page, 'dice-app').click()
    # learning on Floors 1-2
    untrained_roll(page, 'Lockpicking')
    tab(page, 'edit')
    learn = T(page, 'adv-learn')
    opts = option_texts(learn)
    check('K2-AC2 adv-learn on Floor 1 lists Tried untrained plus None', shown(learn) and 'Lockpicking' in opts and 'None' in opts, opts)
    select_text(learn, 'Lockpicking')
    T(page, 'adv-session').click()
    r = cur(page)
    check('K2-AC2 learning with nothing ticked: "Learned Lockpicking (rank 1)"', adv_row(page, 'Lockpicking') == 'Learned Lockpicking (rank 1)', adv_row(page, 'Lockpicking'))
    check('K2-AC2 the learned skill is on the sheet at rank 1 and Tried untrained is cleared',
          skill(r, 'Lockpicking') is not None and skill(r, 'Lockpicking')['rk'] == 1 and r['state']['untried'] == [], (skill(r, 'Lockpicking'), r['state']['untried']))
    other = untrained_roll(page, 'Climbing')  # a Utility skill: Passive skills can't be tried untrained (B7-AC3)
    tab(page, 'edit')
    fill(T(page, 'edit-floor'), 3)
    check('K2-AC2 adv-learn is not shown on Floor 3', T(page, 'adv-learn').count() == 0 or not T(page, 'adv-learn').first.is_visible(), other)
    fill(T(page, 'edit-floor'), 2)
    check('K2-AC2 adv-learn is shown again on Floor 2', shown(T(page, 'adv-learn')) and other in option_texts(T(page, 'adv-learn')), option_texts(T(page, 'adv-learn')))


# ------------------------------------------------------------------ K2-AC2 Level up (GM; this device is the GM)
def level(page, name):
    return rec_of(page, name)['state']['level']


def lvl_go(page, reason, n=None, adjust=None, all_=False):
    tab(page, 'edit')
    T(page, 'lvl-reason').select_option(reason)
    if n is not None:
        set_value(T(page, 'lvl-n'), n)
    if adjust is not None:
        fill(T(page, 'lvl-adjust'), adjust)
    set_on(T(page, 'lvl-all'), all_)
    T(page, 'lvl-go').click()
    # ZB4-AC4: on the party page lvl-go asks first (lvl-confirm); confirm it here too if this page shares that step
    conf = T(page, 'lvl-confirm')
    try:
        conf.first.wait_for(state='visible', timeout=1500)
        conf.first.click()
    except Exception:
        pass


def t_level(page):
    fresh(page, [1, 2])
    select(page, 'Rex')
    tab(page, 'edit')
    reasons = option_values(T(page, 'lvl-reason'))
    check('K2-AC2 lvl-reason offers the six reasons', all(r in reasons for r in ('hours', 'quest', 'boss', 'kill', 'grind', 'other')), reasons)
    lvl_go(page, 'hours')
    check('K2-AC2 hours: Level 1 → 2, shown in app-sub', level(page, 'Rex') == 2 and 'Level 2' in txt(T(page, 'app-sub')) and level(page, 'Marcus') == 1,
          (txt(T(page, 'app-sub')), level(page, 'Marcus')))
    lvl_go(page, 'quest', n=3)
    check('K2-AC2 quest 3: Level 5', level(page, 'Rex') == 5 and 'Level 5' in txt(T(page, 'app-sub')), txt(T(page, 'app-sub')))
    T(page, 'lvl-reason').select_option('boss')
    check('K2-AC2 the boss number is the tier select (6 tiers)', T(page, 'lvl-n').first.evaluate('e => e.tagName') == 'SELECT'
          and len(option_values(T(page, 'lvl-n'))) == 6, option_texts(T(page, 'lvl-n')))
    lvl_go(page, 'boss', n=4)
    check('K2-AC2 boss tier 4: Level 9', level(page, 'Rex') == 9, level(page, 'Rex'))
    T(page, 'lvl-reason').select_option('kill')
    check('K2-AC2 lvl-adjust shows for kill, lvl-d2 does not', shown(T(page, 'lvl-adjust')) and not shown(T(page, 'lvl-d2')))
    const_rng(page, (4 - 0.5) / 6)
    lvl_go(page, 'kill', adjust=0)
    check('K2-AC2 K1 kill: 1d6 (4) + adjustment 0 → Level 13', level(page, 'Rex') == 13, level(page, 'Rex'))
    T(page, 'lvl-reason').select_option('grind')
    check('K2-AC2 lvl-d2 shows for grind, lvl-adjust does not', shown(T(page, 'lvl-d2')) and not shown(T(page, 'lvl-adjust')))
    set_on(T(page, 'lvl-d2'), False)
    lvl_go(page, 'grind')
    check('K2-AC2 grind without d2: +1 → Level 14', level(page, 'Rex') == 14, level(page, 'Rex'))
    lvl_go(page, 'other', n=2)
    check('K2-AC2 other 2: Level 16', level(page, 'Rex') == 16 and 'Level 16' in txt(T(page, 'app-sub')), txt(T(page, 'app-sub')))
    lvl_go(page, 'hours', all_=True)
    check('K2-AC2 lvl-all levels every crawler (Rex 17, Marcus 2)', level(page, 'Rex') == 17 and level(page, 'Marcus') == 2,
          (level(page, 'Rex'), level(page, 'Marcus')))
    check('K2-AC2 no stat points come with a level (stats unchanged)', rec_of(page, 'Rex')['stats']['STR'] == {'base': 5, 'enh': 5})
    fill(T(page, 'edit-level'), 99)
    lvl_go(page, 'quest', n=15)
    check('K2-AC2 the level stays at most 99', level(page, 'Rex') == 99, level(page, 'Rex'))


# ------------------------------------------------------------------ K2-AC3 Loot panel
FAKE_STORE = """([tables, items, failList]) => {
  const rows = (arr) => arr.map((r) => ({ id: r.id, version: 1, value: r.value, updated: '2026-12-11T00:00:00.000Z' }));
  const kind = (arr) => ({
    list: async () => failList ? { ok: false, code: 'network' } : ({ ok: true, value: { items: rows(arr), cursor: null } }),
    get: async (id) => { const r = rows(arr).find((x) => x.id === id); return r ? { ok: true, value: r } : { ok: false, code: 'not_found' }; },
    create: async () => ({ ok: false, code: 'invalid', errors: [] }),
    update: async () => ({ ok: false, code: 'stale' }),
    remove: async () => ({ ok: false, code: 'not_found' }),
  });
  window.__dccTracker.setLibrary({ monsters: kind([]), items: kind(items), encounters: kind([]), loot: kind(tables) });
}"""


def set_library(page, tables, items, fail=False):
    page.evaluate(FAKE_STORE, [tables, items, fail])
    tab(page, 'status')
    tab(page, 'party')


def t_loot(page):
    fresh(page, [1, 2])
    select(page, 'Rex')
    tab(page, 'party')
    check('K2-AC3 the loot panel (kit-panel) is in view-party on this device', shown(T(page, 'kit-panel')))
    check('K2-AC3 with the device library empty: loot-empty "No loot tables yet"', wait_until(page, lambda: 'No loot tables yet' in txt(T(page, 'loot-empty'))),
          txt(T(page, 'loot-empty')))
    href = T(page, 'loot-empty').locator('a').first.get_attribute('href') if T(page, 'loot-empty').locator('a').count() else None
    check('K2-AC3 loot-empty links to /library/', bool(href) and href.rstrip('/').endswith('library'), href)
    marcus = rec_of(page, 'Marcus')
    set_library(page, [{'id': 'l_abcdefghijklmnopqrst', 'value': CRATE}], [{'id': KETTLE_ID, 'value': KETTLE}])
    check('K2-AC3 K7 after setLibrary the loot-table select lists the GM table', wait_until(page, lambda: any('Cellar Crate' in t for t in option_texts(T(page, 'loot-table')))),
          option_texts(T(page, 'loot-table')))
    check('K2-AC3 loot-empty is gone when a table exists', T(page, 'loot-empty').count() == 0)
    select_text(T(page, 'loot-table'), 'Cellar Crate')
    select_crawler(T(page, 'loot-to'), marcus)
    const_rng(page, 0.25)
    T(page, 'loot-roll').click()
    wait_until(page, lambda: txt(T(page, 'loot-result')) != '')
    check('K2-AC3 K8 the roll shows "Loot: One copper kettle → Marcus"', txt(T(page, 'loot-result')) == f'Loot: One copper kettle {ARROW} Marcus', txt(T(page, 'loot-result')))
    mk = kit(page, marcus['id'])
    e = entry(mk, 'Copper Kettle')
    check('K2-AC3 K8 a linked entry puts the library item in Marcus\'s pack', e is not None and e['at'] == 'pack' and e['item']['tier'] == 'silver'
          and e['item']['benefits'][0]['text'] == 'Boils water in a breath', mk)
    check('K2-AC3 Rex got nothing', kit(page, rec_of(page, 'Rex')['id'])['items'] == [])
    const_rng(page, 0.75)
    T(page, 'loot-roll').click()
    wait_until(page, lambda: 'Bent nails' in txt(T(page, 'loot-result')))
    check('K2-AC3 K8 a text-only entry: "Loot: Bent nails → Marcus"', txt(T(page, 'loot-result')) == f'Loot: Bent nails {ARROW} Marcus', txt(T(page, 'loot-result')))
    e = entry(kit(page, marcus['id']), 'Bent nails')
    check('K2-AC3 K8 ... and a gear item named by the text at the table\'s tier (silver)', e is not None and e['item']['kind'] == 'gear' and e['item']['tier'] == 'silver', e)
    logs = json.dumps(page.evaluate('(id) => window.__dccTracker.log(id)', marcus['id']))
    check('K2-AC3 the loot is logged "Loot: Bent nails" on Marcus', 'Loot: Bent nails' in logs, logs[:300])
    # give one library item
    check('K2-AC3 loot-item lists the GM\'s library items', any('Copper Kettle' in t for t in option_texts(T(page, 'loot-item'))), option_texts(T(page, 'loot-item')))
    n = len(kit(page, marcus['id'])['items'])
    select_text(T(page, 'loot-item'), 'Copper Kettle')
    select_crawler(T(page, 'loot-to'), marcus)
    T(page, 'loot-give').click()
    wait_until(page, lambda: len(kit(page, marcus['id'])['items']) > n)
    check('K2-AC3 loot-give gives the library item to the chosen crawler', len([x for x in kit(page, marcus['id'])['items'] if x['item']['name'] == 'Copper Kettle']) == 2,
          kit(page, marcus['id']))
    # a pasted DIT1. code
    rex = rec_of(page, 'Rex')
    fill(T(page, 'loot-code'), encode(page, LADLE))
    select_crawler(T(page, 'loot-to'), rex)
    T(page, 'loot-code-go').click()
    wait_until(page, lambda: entry(kit(page, rex['id']), 'Brass Ladle') is not None)
    check('K2-AC3 loot-code gives a pasted DIT1. item to the chosen crawler', entry(kit(page, rex['id']), 'Brass Ladle') is not None, kit(page, rex['id']))
    n = len(kit(page, rex['id'])['items'])
    fill(T(page, 'loot-code'), 'DIT1.zzzz')
    T(page, 'loot-code-go').click()
    wait_until(page, lambda: txt(T(page, 'loot-msg')) != '')
    check('K2-AC3 a bad code is refused in loot-msg and gives nothing', txt(T(page, 'loot-msg')) != '' and len(kit(page, rex['id'])['items']) == n, txt(T(page, 'loot-msg')))
    # store error: never silent
    set_library(page, [], [], fail=True)
    check('K2-AC3 a store error shows in loot-msg (never silent)', wait_until(page, lambda: txt(T(page, 'loot-msg')) != ''), txt(T(page, 'loot-msg')))
    # hostile table and entry text
    set_library(page, [{'id': 'l_bbbbbbbbbbbbbbbbbbbb', 'value': HOSTILE_TABLE}], [])
    wait_until(page, lambda: any('Crate' in t for t in option_texts(T(page, 'loot-table'))))
    check('K2-AC5 a loot table name with markup shows as text in loot-table', any('<img' in t for t in option_texts(T(page, 'loot-table'))), option_texts(T(page, 'loot-table')))
    select_text(T(page, 'loot-table'), 'Crate')
    select_crawler(T(page, 'loot-to'), rex)
    const_rng(page, 0.25)
    T(page, 'loot-roll').click()
    wait_until(page, lambda: 'Shiny' in txt(T(page, 'loot-result')))
    check('K2-AC5 an entry text with markup shows as text in loot-result',
          '<b>Shiny</b> bits' in txt(T(page, 'loot-result')) and T(page, 'loot-result').locator('b').count() == 0
          and page.evaluate('window.__kx2') is None and page.evaluate('() => !document.querySelector(\'img[src="x"]\')'), txt(T(page, 'loot-result')))
    set_library(page, [], [])
    check('K2-AC3 setLibrary with no tables brings loot-empty back', wait_until(page, lambda: shown(T(page, 'loot-empty'))))


# ------------------------------------------------------------------ K2-AC5 accessibility, layout, themes
AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)
NEW_SCOPE = ('[data-testid="view-kit"], [data-testid="kit-preview"], [data-testid="kit-panel"], '
             '[data-testid^="adv-"], [data-testid^="lvl-"]')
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


def stock_gear(page):
    """Rex with a few items (one equipped, one on the Hotlist, one with a note) and Marcus to give to."""
    fresh(page, [1, 2])
    gear(page)
    fill(T(page, 'kit-gold'), 40)
    add_typed(page, 'Spare Cog', 'gear', 3)
    act(page, entry(kit(page), 'Spare Cog'), 'hot').click()
    v = add_item(page, VISOR)
    act(page, v, 'equip').click()
    T(page, 'kit-preview-ok').click()
    add_item(page, COMPASS)
    add_item(page, CAP)
    M(page, 'kit-spell-hot', 'Heal').first.click()


def screens(page):
    """(label, prepare) for every new screen: the Gear tab, the preview open, the edit view, the loot panel."""
    def gear_tab():
        tab(page, 'kit')

    def preview():
        tab(page, 'kit')
        if not shown(T(page, 'kit-preview')):
            act(page, entry(kit(page), 'Felt Cap'), 'equip').click()  # displaces the Tin Visor: several lines

    def close_preview():
        if shown(T(page, 'kit-preview-cancel')):
            T(page, 'kit-preview-cancel').click()

    def edit():
        close_preview()
        tab(page, 'edit')

    def loot():
        close_preview()
        tab(page, 'party')
    return [('Gear tab', gear_tab), ('Gear tab with the Equip preview open', preview),
            ('edit view (Advance, Level up)', edit), ('party view with the loot panel', loot)]


def t_a11y(page):
    """K2-AC5 N1/N2: 44 px targets, labels and no sideways scroll on the new screens at this width (K12)."""
    stock_gear(page)
    small, unlabeled = [], []
    for label, prep in screens(page):
        prep()
        o = page.evaluate(TARGETS_JS, NEW_SCOPE)
        small += [f'{label}: {x}' for x in o['small']]
        unlabeled += [f'{label}: {x}' for x in o['unlabeled']]
        check(f'K2-AC5 N1 {label}: no sideways scroll', no_hscroll(page), page.evaluate('() => document.documentElement.scrollWidth'))
    check('K2-AC5 N2 every visible new control is at least 44 px', not small, '; '.join(small[:25]))
    check('K2-AC5 N2 every new control is labelled', not unlabeled, '; '.join(unlabeled[:25]))


def t_axe(browser, vp):
    """K2-AC5 N2: axe-core on the new screens at this size, light and dark; fails on serious or critical violations."""
    if not check('K2-AC5 axe-core available (vendor/node_modules/axe-core)', AXE is not None, AXE_PATHS):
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
            stock_gear(p)
            for label, prep in screens(p):
                prep()
                inject_axe(p, AXE)
                v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                    return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                      .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
                check(f'K2-AC5 N2 axe: {label} ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
                check(f'K2-AC5 N1 {label} ({scheme}): no sideways scroll', no_hscroll(p), p.evaluate('() => document.documentElement.scrollWidth'))
                p.screenshot(path=f'{SHOTS}/{re.sub(r"[^a-z]+", "-", label.lower())}-{vp[0]}-{scheme}.png', full_page=True)
            bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        finally:
            ctx.close()
    check('K2-AC5 N1 light and dark modes differ on the new screens', len(bgs) == 2 and bgs['light'] != bgs['dark'], bgs)


# ------------------------------------------------------------------ main
def main():
    global VW
    print(f'# test_kit.py {mode_label() if SERVED else "page " + PAGE}', flush=True)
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
                check('K2 test hook has kit() and setLibrary()', page.evaluate(
                    '() => typeof window.__dccTracker.kit === "function" && typeof window.__dccTracker.setLibrary === "function"'))
                check('K2 DCCKit and DCCLibrary globals are on the page', page.evaluate(
                    '() => typeof window.DCCKit === "object" && typeof window.DCCLibrary === "object"'))
                section('K2-AC1 basics', t_gear_basics, page)
                section('K2-AC1 equip', t_gear_equip, page)
                section('K2-AC1 hotlist', t_gear_hotlist, page)
                section('K2-AC1 use/give/drop', t_gear_use_give, page)
                section('K2-AC5 hostile', t_hostile, page)
                section('K2-AC2 advance', t_advance, page)
                section('K2-AC2 level up', t_level, page)
                section('K2-AC3 loot', t_loot, page)
                section('K2-AC5 targets', t_a11y, page)
                hosts = sorted({re.sub(r'^\w+://([^/]+).*$', r'\1', u) for u in outside})
                if SERVED:
                    check('K2-AC5 F1-AC4 the served page requests nothing from another origin', not hosts, hosts)
                else:
                    check('K2-AC5 the page requests nothing outside except Google Fonts', all(h in ('fonts.googleapis.com', 'fonts.gstatic.com') for h in hosts), hosts)
                ctx.close()
                section('K2-AC5 axe', t_axe, browser, vp)
            browser.close()
        VW = ''
        check('K2-AC5 N8 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
        served_checks(check, 'kit suite')
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_kit.json', 'w') as f:
        json.dump({'suite': 'test_kit', 'page': PAGE, 'mode': mode_label(), 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
