#!/usr/bin/env python3
"""Browser tests for the GM library page (SPEC workstream L, slice L2: AC1-AC10; N1, N2, N3, N5, N8; workstream Q, Q2).

Usage: python3 tests/e2e/library/test_library.py [dist/library.html]                  (file mode)
       python3 tests/e2e/library/test_library.py --base-url http://localhost:8790/library/  (served mode, SPEC F1-AC7,
       L2-AC1; start the server first: python3 tests/support/serve.py dist/site --port 8790)
Writes reports/test_library.json ({"suite","passed","failed"}) and screenshots in reports/library-shots/.
Every check id starts with the AC id it covers and ends with the viewport width. Exit code 1 if any check failed.

Written from the spec (docs/SPEC.md "Workstream L", L2) and the screen contract docs/LIBRARY-UI.md, before the page.
The page is driven only through the data-testids in docs/LIBRARY-UI.md, the window.__dccLibrary hook and visible text
the spec requires. Expected numbers are worked by hand from the spec:
  +F: a number flagged f shows as n + Floor; attack damage with dmgF gets the Floor added to its bonus.
  "Test Mob" (mob): evade 10 +F, DR 1, surprise 2 +F, HB 3 x 2, attack Claw hit 4 +F, damage 1d6+2 +F
      Floor 1: evade 11, DR 1, surprise 3, Claw Evade vs 5, 1d6+3;  Floor 2: evade 12, DR 1, surprise 4, vs 6, 1d6+4
  "Brass Drone" (elite): evade 14 (no F), HB 2 x 3
  Encounter at Floor 2, party 4: Test Mob x2 (A, B) + Brass Drone x2 (C, D) -> 4 mobs, 2 x 1 + 2 x 4 = 10 attacks,
      Evade 12 to 14; threat counts for party 4: weak 2, moderate 4, strong 6, overwhelming 8 or more;
      party 6: 3, 6, 9, 12 or more.
  Benefit d6 = 1 + floor(rng * 6): rng 0.5 -> 4, 0.0 -> 1, 0.7 -> 5, 0.55 -> 4 (weapon 4 passive, armour 5 dr,
      accessory 4 recovery). Loot by weight: weights 3 and 1 (total 4), r = floor(rng * 4): 0, 0.5, 0.74 -> first;
      0.75, 0.99 -> second.
Only invented names are used ("Test Mob", "Brass Drone", "Rust Lamp", ...).

The API store (L2-AC8) is exercised in served mode only: an init script adds <meta name="dcc-library" content="api">
to the document head before the page's scripts run, and Playwright routes /api/library/** to an in-test fake of the
L-Routes (no Worker routes exist yet). In file mode those checks are not run (a file:// page has no origin to route).
"""
import sys, os, re, json, traceback, base64
from urllib.parse import urlsplit, parse_qs

# repository root from this file's own location (tests/e2e/<page>/), so any checkout path works
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import common  # noqa: E402
from common import setup, inject_axe, served_checks, positional, mode_label, is_local, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

# Page scripts of the served library page (spec L2-AC10: page.js and stores.js, served under /library/).
# Added here so the V8 coverage of this suite maps them; the shared map in v8cov.py is the lead's wiring.
LIB_SERVED = {'/library/page.js': 'src/library/page.js', '/library/stores.js': 'src/library/stores.js'}
v8cov.SERVED.update(LIB_SERVED)

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/library.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/library-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
TIMEOUT = 10000  # ms per Playwright action; a local page answers far faster

HOSTILE = '<img src=x onerror=window.__pwned=1>'
HOSTILE2 = '"><svg onload=window.__pwned=2>'

VIEWS = {'monsters': 'mon', 'items': 'item', 'encounters': 'enc', 'loot': 'loot'}
COUNT_LABEL = {'mon': 'My monsters', 'item': 'My items', 'enc': 'Saved encounters', 'loot': 'Loot tables'}
DUMP_KEY = {'mon': 'monsters', 'item': 'items', 'enc': 'encounters', 'loot': 'loot'}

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
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


def watch(page, tag, ignore=()):
    """N8: every uncaught error and console error is recorded. `ignore`: console texts expected in a test (the
    browser's own 'Failed to load resource' line for a 4xx/5xx the test serves on purpose)."""
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))

    def on_console(m):
        if m.type != 'error' or 'net::' in m.text or any(s in m.text for s in ignore):
            return
        ERRORS.append(f'{tag} console: {m.text}')
    page.on('console', on_console)


# ------------------------------------------------------------------ page helpers
def T(page, tid):
    return page.get_by_test_id(tid)


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def txt(loc):
    return loc.first.inner_text().strip() if loc.count() else ''


def norm(s):
    return re.sub(r'\s+', ' ', (s or '').replace(' ', ' ')).strip()


def ntxt(loc):
    return norm(txt(loc))


def num(s):
    m = re.search(r'[-−]?\d+', s or '')
    return int(m.group(0).replace('−', '-')) if m else None


def val(loc):
    return loc.first.input_value() if loc.count() else None


def pressed(loc):
    return loc.count() > 0 and loc.first.get_attribute('aria-pressed') == 'true'


def disabled(loc):
    return loc.count() > 0 and loc.first.get_attribute('disabled') is not None


def set_flag(loc, on):
    """A +F tick or other on/off control: aria-pressed button (contract) or a checkbox."""
    e = loc.first
    if e.evaluate("e => e.matches('input[type=checkbox]')"):
        e.set_checked(on)
    elif pressed(loc) != on:
        e.click()


def fill(loc, v):
    """Type a value like a user (input event), then blur (change event)."""
    loc.first.fill(str(v))
    loc.first.evaluate('e => e.blur()')


def choose(loc, want):
    """Pick a <select> option by value, by its text, or by text starting with `want` (e.g. '4' -> '4 · Medium')."""
    want = str(want)
    opts = loc.first.evaluate('e => [...e.options].map(o => [o.value, o.textContent.trim()])')
    pick = next((v for v, t in opts if v == want), None)
    if pick is None:
        pick = next((v for v, t in opts if t.lower() == want.lower()), None)
    if pick is None:
        pick = next((v for v, t in opts if t.lower().startswith(want.lower())), None)
    if pick is None:
        raise ValueError(f'no option {want!r} in {opts}')
    loc.first.select_option(value=pick)
    return pick


def wait_until(page, fn, timeout=5000):
    t = 0
    while True:
        try:
            if fn():
                return True
        except Exception:  # noqa: BLE001
            pass
        if t >= timeout:
            return False
        page.wait_for_timeout(50)
        t += 50


def hook(page, expr):
    return page.evaluate(expr)


def dump(page):
    return page.evaluate('window.__dccLibrary.dump()')


def rows(page, p):
    return page.locator(f'[data-testid="{p}-row"]')


def row_named(page, p, name):
    return rows(page, p).filter(has_text=name)


def sub(page, tid, index, inner):
    """An element inside a (many) row picked by data-index."""
    return page.locator(f'[data-testid="{tid}"][data-index="{index}"] [data-testid="{inner}"]')


def set_rng(page, vals, tail=0.5):
    page.evaluate("""([vals, tail]) => { let i = 0;
        window.__dccLibrary.setRng(() => i < vals.length ? vals[i++] : tail); }""", [list(vals), tail])


def tab(page, name):
    t = T(page, f'tab-{name}')
    if t.first.get_attribute('aria-selected') != 'true':
        t.first.click()
    T(page, f'view-{name}').first.wait_for(state='visible')


def wait_ready(page):
    page.wait_for_selector('[data-testid="lib-title"]', timeout=TIMEOUT)


def reset(page):
    """Empty this device's library: clear storage (stop any late write putting it back), reload."""
    page.evaluate('() => { try { localStorage.clear(); Storage.prototype.setItem = function () {}; } catch (e) {} }')
    page.reload()
    wait_ready(page)


def no_hscroll(page):
    return page.evaluate('() => document.documentElement.scrollWidth <= window.innerWidth + 1')


def new_form(page, p):
    if shown(T(page, f'{p}-new')):
        T(page, f'{p}-new').first.click()
    else:
        T(page, f'{p}-empty-new').first.click()


def stored(page, p):
    return [(r['id'], r['version']) for r in (dump(page).get(DUMP_KEY[p]) or [])]


def save(page, p, expect=True):
    """Click Save; wait for the store to change. Returns the saved row (or None)."""
    before = stored(page, p)
    T(page, f'{p}-save').first.click()
    if not expect:
        page.wait_for_timeout(300)
        return None
    ok = wait_until(page, lambda: stored(page, p) != before or shown(T(page, 'save-error')))
    after = dump(page).get(DUMP_KEY[p]) or []
    changed = [r for r in after if (r['id'], r['version']) not in before]
    return changed[0] if ok and changed else None


def open_import(page, p):
    if not shown(T(page, f'{p}-import-text')):
        T(page, f'{p}-import-open').first.click()


def do_import(page, p, code):
    open_import(page, p)
    fill(T(page, f'{p}-import-text'), code)
    T(page, f'{p}-import-go').first.click()
    page.wait_for_timeout(100)


def share_code(page, p):
    T(page, f'{p}-share').first.click()
    wait_until(page, lambda: (val(T(page, f'{p}-share-code')) or '') != '')
    return val(T(page, f'{p}-share-code')) or ''


def all_text(page):
    return page.evaluate('() => document.body.innerText')


def injected(page):
    """N4 / L2-AC9: elements a hostile name would have made if it were parsed as markup."""
    return page.evaluate("""() => document.querySelectorAll('img[src="x"], svg[onload], [onerror]').length
                            + (window.__pwned === undefined ? 0 : 100)""")


# ------------------------------------------------------------------ records used by the tests (invented)
MOB = dict(name='Test Mob', where='Test Hall', type='Construct', kind='mob', size=4, level=3, slots=3, each=2,
           dr=(1, False), surprise=(2, True), evade=(10, True), move=30,
           stats=dict(STR=3, INT=2, CON=4, DEX=5, CHA=1),
           attacks=[dict(name='Claw', hit=(4, True), dmg='1d6+2', dmgF=True, type='Slashing', shape='single',
                         range='Melee', debuff='Bleeding')],
           resist=['Fire'], vuln=['Holy'], immune=['Cold'],
           special=[dict(name='Sticky', text='Clings to walls.')], loot='Brass bits')
DRONE = dict(name='Brass Drone', where='Test Hall', type='Construct', kind='elite', size=3, level=5, slots=2, each=3,
             dr=(2, False), surprise=(1, False), evade=(14, False), move=40,
             stats=dict(STR=4, INT=3, CON=3, DEX=6, CHA=1),
             attacks=[dict(name='Zap', hit=(6, False), dmg='2d4', dmgF=False, type='Shock', shape='line',
                           range='30 ft', debuff='')])
WEAPON = dict(name='Brass Cutter', kind='weapon', tier='gold', slot='held1', dr=0, uses=0,
              weapon=dict(skill='Cutting', stat='STR', dmgstat='None', die='1d8', type='Slashing', range='Melee',
                          reminders=['Loud']),
              description='A cutter made of brass.')
LAMP = dict(name='Rust Lamp', kind='gear', tier='silver', slot='none', dr=0, uses=3, description='It glows a little.')


def fill_monster(page, m):
    for k in ('name', 'where', 'type'):
        if k in m:
            fill(T(page, f'mon-{k}'), m[k])
    if 'kind' in m:
        T(page, f'mon-kind-{m["kind"]}').first.click()
    if 'size' in m:
        choose(T(page, 'mon-size'), m['size'])
    if 'level' in m:
        fill(T(page, 'mon-level'), m['level'])
    if 'slots' in m:
        fill(T(page, 'mon-hb-slots'), m['slots'])
    if 'each' in m:
        fill(T(page, 'mon-hb-each'), m['each'])
    for k in ('dr', 'surprise', 'evade'):
        if k in m:
            fill(T(page, f'mon-{k}'), m[k][0])
            set_flag(T(page, f'mon-{k}-f'), m[k][1])
    if 'move' in m:
        fill(T(page, 'mon-move'), m['move'])
    for s, v in (m.get('stats') or {}).items():
        fill(T(page, f'mon-stat-{s}'), v)
    for lst in ('resist', 'vuln', 'immune'):
        for t in m.get(lst) or []:
            fill(T(page, f'mon-{lst}-input'), t)
            T(page, f'mon-{lst}-add').first.click()
    for a in m.get('attacks') or []:
        i = page.locator('[data-testid="mon-attack"]').count()
        T(page, 'mon-attack-add').first.click()
        page.locator(f'[data-testid="mon-attack"][data-index="{i}"]').first.wait_for()
        fill(sub(page, 'mon-attack', i, 'mon-attack-name'), a['name'])
        fill(sub(page, 'mon-attack', i, 'mon-attack-hit'), a['hit'][0])
        set_flag(sub(page, 'mon-attack', i, 'mon-attack-hit-f'), a['hit'][1])
        fill(sub(page, 'mon-attack', i, 'mon-attack-dmg'), a['dmg'])
        set_flag(sub(page, 'mon-attack', i, 'mon-attack-dmg-f'), a['dmgF'])
        fill(sub(page, 'mon-attack', i, 'mon-attack-type'), a['type'])
        choose(sub(page, 'mon-attack', i, 'mon-attack-shape'), a['shape'])
        fill(sub(page, 'mon-attack', i, 'mon-attack-range'), a['range'])
        if a.get('debuff'):
            fill(sub(page, 'mon-attack', i, 'mon-attack-debuff'), a['debuff'])
    for s in m.get('special') or []:
        i = page.locator('[data-testid="mon-special"]').count()
        T(page, 'mon-special-add').first.click()
        fill(sub(page, 'mon-special', i, 'mon-special-name'), s['name'])
        fill(sub(page, 'mon-special', i, 'mon-special-text'), s['text'])
    if 'loot' in m:
        fill(T(page, 'mon-loot'), m['loot'])


def create_monster(page, m):
    tab(page, 'monsters')
    new_form(page, 'mon')
    fill_monster(page, m)
    return save(page, 'mon')


def fill_item(page, it):
    if 'name' in it:
        fill(T(page, 'item-name'), it['name'])
    if 'kind' in it:
        T(page, f'item-kind-{it["kind"]}').first.click()
    if 'tier' in it:
        T(page, f'item-tier-{it["tier"]}').first.click()
    if 'slot' in it:
        choose(T(page, 'item-slot'), it['slot'])
    if 'dr' in it:
        fill(T(page, 'item-dr'), it['dr'])
    if 'uses' in it:
        fill(T(page, 'item-uses'), it['uses'])
    w = it.get('weapon')
    if w:
        fill(T(page, 'item-w-skill'), w['skill'])
        choose(T(page, 'item-w-stat'), w['stat'])
        choose(T(page, 'item-w-dmgstat'), w['dmgstat'])
        fill(T(page, 'item-w-die'), w['die'])
        fill(T(page, 'item-w-type'), w['type'])
        fill(T(page, 'item-w-range'), w['range'])
        for r in w.get('reminders') or []:
            fill(T(page, 'item-w-rem-input'), r)
            T(page, 'item-w-rem-add').first.click()
    if 'description' in it:
        fill(T(page, 'item-description'), it['description'])


def create_item(page, it):
    tab(page, 'items')
    new_form(page, 'item')
    fill_item(page, it)
    return save(page, 'item')


def bestiary_add(page, mid):
    page.locator(f'[data-testid="enc-bestiary-row"][data-id="{mid}"] [data-testid="enc-bestiary-add"]').first.click()


def entry(page, mid, inner=None):
    base = f'[data-testid="enc-entry"][data-id="{mid}"]'
    return page.locator(base + (f' [data-testid="{inner}"]' if inner else ''))


def build_encounter(page, mob_id, drone_id, name='Test Ambush', threat='moderate'):
    tab(page, 'encounters')
    new_form(page, 'enc')
    fill(T(page, 'enc-name'), name)
    fill(T(page, 'enc-floor'), 2)
    fill(T(page, 'enc-party'), 4)
    bestiary_add(page, mob_id)
    entry(page, mob_id, 'enc-entry-plus').first.click()
    bestiary_add(page, drone_id)
    entry(page, drone_id, 'enc-entry-plus').first.click()
    T(page, f'enc-threat-{threat}').first.click()


def build_loot(page, name='Rust Pile', entries=(('Rust Lamp', 3), ('Brass Coin', 1))):
    tab(page, 'loot')
    new_form(page, 'loot')
    fill(T(page, 'loot-name'), name)
    choose(T(page, 'loot-tier'), 'Any')
    for i, (t, w) in enumerate(entries):
        T(page, 'loot-entry-add').first.click()
        fill(sub(page, 'loot-entry', i, 'loot-entry-text'), t)
        fill(sub(page, 'loot-entry', i, 'loot-entry-weight'), w)


def populate(page):
    """One of each record, for screenshots, axe and the a11y run."""
    a = create_monster(page, MOB)
    b = create_monster(page, DRONE)
    create_item(page, WEAPON)
    if a and b:
        build_encounter(page, a['id'], b['id'])
        save(page, 'enc')
    build_loot(page)
    save(page, 'loot')
    return a, b


# ------------------------------------------------------------------ L2-AC6 and the page frame
def t_empty(page):
    reset(page)
    check('L2 page title reads DM library (ZB3-AC1)', 'DM library' in txt(T(page, 'lib-title')), txt(T(page, 'lib-title')))
    check('L2-AC8 the local store is used by default: mode() is local', hook(page, 'window.__dccLibrary.mode()') == 'local',
          hook(page, 'window.__dccLibrary.mode()'))
    check('L2-AC8 store-mode chip says This device', 'This device' in txt(T(page, 'store-mode')), txt(T(page, 'store-mode')))
    d = dump(page)
    check('L2-AC6 nothing is preloaded: the store holds no monsters, items, encounters or loot tables',
          all(d.get(k) == [] for k in ('monsters', 'items', 'encounters', 'loot')), d)
    for name, p in VIEWS.items():
        tab(page, name)
        check(f'L2-AC4 tab-{name} is selected and only view-{name} is rendered',
              T(page, f'tab-{name}').first.get_attribute('aria-selected') == 'true'
              and all(T(page, f'view-{o}').count() == 0 for o in VIEWS if o != name),
              [o for o in VIEWS if o != name and T(page, f'view-{o}').count()])
        e = ntxt(T(page, f'{p}-empty'))
        check(f'L2-AC6 {name}: empty prompt shown ("create your first ...")', shown(T(page, f'{p}-empty'))
              and 'first' in e.lower(), e)
        check(f'L2-AC6 {name}: the prompt has its new button', shown(T(page, f'{p}-empty-new')))
        check(f'L2-AC6 {name}: no rows', rows(page, p).count() == 0, rows(page, p).count())
        c = ntxt(T(page, f'{p}-count'))
        check(f'L2-AC6 {name}: count reads "{COUNT_LABEL[p]} · 0"', c == f'{COUNT_LABEL[p]} · 0', c)
    tab(page, 'encounters')
    b = ntxt(T(page, 'enc-bestiary-empty'))
    check('L2-AC4 L2-AC6 with no monsters the bestiary is empty and points to the Monsters tab',
          shown(T(page, 'enc-bestiary-empty')) and 'monster' in b.lower() and T(page, 'enc-bestiary-row').count() == 0, b)


# ------------------------------------------------------------------ L2-AC2 monsters
def t_monster(page):
    reset(page)
    tab(page, 'monsters')
    new_form(page, 'mon')
    fill_monster(page, MOB)
    mods = page.evaluate('s => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, DCCRules.modOf(v)]))', MOB['stats'])
    for s, v in MOB['stats'].items():
        r = ntxt(T(page, f'mon-mod-{s}'))
        check(f'L2-AC2 mon-mod-{s} shows the stat mod (+{mods[s]} from DCCRules.modOf({v}))', f'+{mods[s]}' in r, r)
    # kind buttons
    check('L2-AC2 kind mob is pressed, the others are not', pressed(T(page, 'mon-kind-mob'))
          and not any(pressed(T(page, f'mon-kind-{k}')) for k in ('elite', 'boss', 'rival', 'npc')))
    check('L2-AC2 +F ticks are aria-pressed toggles', pressed(T(page, 'mon-evade-f')) and pressed(T(page, 'mon-surprise-f'))
          and not pressed(T(page, 'mon-dr-f')))
    # chips
    for lst, want in (('resist', 'Fire'), ('vuln', 'Holy'), ('immune', 'Cold')):
        ch = page.locator(f'[data-testid="mon-{lst}-chip"]')
        check(f'L2-AC2 {lst} chip "{want}" shown', ch.count() == 1 and want in ch.first.inner_text(), ch.count())
    # preview at Floor 1
    T(page, 'mon-floor-1').first.click()
    check('L2-AC2 Floor 1 toggle is pressed', pressed(T(page, 'mon-floor-1')) and not pressed(T(page, 'mon-floor-2')))
    check('L2-AC2 preview name', ntxt(T(page, 'mon-preview-name')) == 'Test Mob', ntxt(T(page, 'mon-preview-name')))
    line = ntxt(T(page, 'mon-preview-line'))
    check('L2-AC2 preview line: Mob · Medium (4) · Construct · Level 3 · Test Hall',
          'Mob · Medium (4) · Construct · Level 3 · Test Hall' in line, line)
    check('L2-AC2 preview health: 3 slots of 2', '3 slots of 2' in ntxt(T(page, 'mon-preview-health')), ntxt(T(page, 'mon-preview-health')))
    f1 = {k: num(txt(T(page, f'mon-preview-{k}'))) for k in ('evade', 'dr', 'surprise', 'move')}
    check('L2-AC2 Floor 1: evade 10 +F = 11, DR 1 (no F) = 1, surprise 2 +F = 3, move 30', f1 == {'evade': 11, 'dr': 1, 'surprise': 3, 'move': 30}, f1)
    st = ntxt(T(page, 'mon-preview-stats'))
    want_st = ' · '.join(f'{s} {v} (+{mods[s]})' for s, v in MOB['stats'].items())
    check(f'L2-AC2 preview stats with mods: {want_st}', want_st in st, st)
    atk = ntxt(T(page, 'mon-preview-attack'))
    check('L2-AC2 Floor 1 attack: Claw · Evade vs 5 · 1d6+3 Slashing · Melee', 'Claw · Evade vs 5 · 1d6+3 Slashing · Melee' in atk, atk)
    check('L2-AC2 the debuff adds a line: Major Fail or worse: Bleeding', 'Major Fail or worse: Bleeding' in atk
          or 'Major Fail or worse: Bleeding' in ntxt(T(page, 'mon-preview')), atk)
    board = ntxt(T(page, 'mon-preview-board'))
    mob = page.evaluate("""m => DCCLibrary.mobFromMonster(m, 1, 0)""", {
        'name': 'Test Mob', 'hb': {'slots': 3, 'each': 2}, 'evade': {'n': 10, 'f': True}, 'dr': {'n': 1, 'f': False}})
    check('L2-AC2 board line heading: On the combat board', 'On the combat board' in board, board)
    check('L2-AC2 board line at Floor 1 from mobFromMonster: Test Mob A 3/3 slots · Evade 11 · DR 1',
          'Test Mob A 3/3 slots · Evade 11 · DR 1' in board and mob['evade'] == 11 and mob['letter'] == 'A', [board, mob])
    # Floor 2
    T(page, 'mon-floor-2').first.click()
    check('L2-AC2 Floor 2 toggle is pressed', pressed(T(page, 'mon-floor-2')) and not pressed(T(page, 'mon-floor-1')))
    f2 = {k: num(txt(T(page, f'mon-preview-{k}'))) for k in ('evade', 'dr', 'surprise', 'move')}
    check('L2-AC2 Floor 2: evade 12, DR 1, surprise 4, move 30', f2 == {'evade': 12, 'dr': 1, 'surprise': 4, 'move': 30}, f2)
    atk = ntxt(T(page, 'mon-preview-attack'))
    check('L2-AC2 Floor 2 attack: Claw · Evade vs 6 · 1d6+4 Slashing · Melee', 'Claw · Evade vs 6 · 1d6+4 Slashing · Melee' in atk, atk)
    board = ntxt(T(page, 'mon-preview-board'))
    check('L2-AC2 board line at Floor 2: Evade 12 · DR 1', 'Test Mob A 3/3 slots · Evade 12 · DR 1' in board, board)
    # live preview on input (no update button)
    fill(T(page, 'mon-evade'), 11)
    check('L2-AC2 the preview follows typing: evade 11 +F at Floor 2 = 13', num(txt(T(page, 'mon-preview-evade'))) == 13, txt(T(page, 'mon-preview-evade')))
    fill(T(page, 'mon-evade'), 10)
    # invalid damage
    check('L2-AC2 a valid form can be saved (Save enabled, no reasons shown)', not disabled(T(page, 'mon-save'))
          and not shown(T(page, 'mon-invalid')), ntxt(T(page, 'mon-invalid')))
    fill(sub(page, 'mon-attack', 0, 'mon-attack-dmg'), 'lots')
    inv = ntxt(T(page, 'mon-invalid'))
    check('L2-AC2 bad damage text disables Save', disabled(T(page, 'mon-save')))
    check('L2-AC2 the reason is shown: "Damage needs dice and a bonus, like 1d6+2 or 2d8"',
          shown(T(page, 'mon-invalid')) and 'Damage needs dice and a bonus' in inv, inv)
    check('L2-AC7 Copy share code is not offered while the form does not validate', not shown(T(page, 'mon-share')))
    fill(sub(page, 'mon-attack', 0, 'mon-attack-dmg'), '1d6+2')
    fill(T(page, 'mon-name'), '')
    check('L2-AC2 a missing name disables Save with a reason', disabled(T(page, 'mon-save')) and ntxt(T(page, 'mon-invalid')) != '',
          ntxt(T(page, 'mon-invalid')))
    fill(T(page, 'mon-name'), 'Test Mob')
    check('L2-AC2 fixed again: Save enabled and the reasons gone', not disabled(T(page, 'mon-save')) and not shown(T(page, 'mon-invalid')))
    # add and remove: a second attack, a chip, a special rule
    T(page, 'mon-attack-add').first.click()
    check('L2-AC2 + attack adds a second attack', page.locator('[data-testid="mon-attack"]').count() == 2)
    sub(page, 'mon-attack', 1, 'mon-attack-remove').first.click()
    check('L2-AC2 removing it leaves one attack', page.locator('[data-testid="mon-attack"]').count() == 1)
    fill(T(page, 'mon-resist-input'), 'Acid')
    T(page, 'mon-resist-add').first.click()
    check('L2-AC2 a second resist chip is added', page.locator('[data-testid="mon-resist-chip"]').count() == 2)
    page.locator('[data-testid="mon-resist-chip"]').filter(has_text='Acid').locator('[data-testid="mon-resist-remove"]').first.click()
    chips = [c.inner_text() for c in page.locator('[data-testid="mon-resist-chip"]').all()]
    check('L2-AC2 its remove button removes only that chip', len(chips) == 1 and 'Fire' in chips[0], chips)
    T(page, 'mon-special-add').first.click()
    check('L2-AC2 + special rule adds a rule', page.locator('[data-testid="mon-special"]').count() == 2)
    sub(page, 'mon-special', 1, 'mon-special-remove').first.click()
    check('L2-AC2 the rule can be removed', page.locator('[data-testid="mon-special"]').count() == 1)
    # save
    check('L2-AC2 an unsaved form has no delete button', not shown(T(page, 'mon-delete')))
    row = save(page, 'mon')
    check('L2-AC2 Save stores the monster', row is not None, dump(page))
    if not row:
        return
    v = row['value']
    check('L2-AC2 +F is stored as the printed number and the flag, never the sum',
          v.get('evade') == {'n': 10, 'f': True} and v.get('surprise') == {'n': 2, 'f': True} and v.get('dr') == {'n': 1, 'f': False}
          and (v.get('attacks') or [{}])[0].get('hit') == {'n': 4, 'f': True} and v['attacks'][0].get('dmg') == '1d6+2'
          and v['attacks'][0].get('dmgF') is True, v)
    check('L2-AC2 stored record has the form values', v.get('name') == 'Test Mob' and v.get('kind') == 'mob' and v.get('size') == 4
          and v.get('level') == 3 and v.get('hb') == {'slots': 3, 'each': 2} and v.get('stats') == MOB['stats']
          and v.get('resist') == ['Fire'] and v.get('vuln') == ['Holy'] and v.get('immune') == ['Cold']
          and v.get('special') == [{'name': 'Sticky', 'text': 'Clings to walls.'}] and v.get('loot') == 'Brass bits', v)
    check('L2-AC2 the stored record passes DCCLibrary.validateMonster', page.evaluate('v => DCCLibrary.validateMonster(v).ok', v))
    check('L2-AC2 toast says Saved', 'Saved' in txt(T(page, 'toast')), txt(T(page, 'toast')))
    check('L2-AC2 the list shows the row and "My monsters · 1"', row_named(page, 'mon', 'Test Mob').count() == 1
          and ntxt(T(page, 'mon-count')) == 'My monsters · 1' and not shown(T(page, 'mon-empty')), ntxt(T(page, 'mon-count')))
    check('L2-AC2 the row carries the record id', rows(page, 'mon').first.get_attribute('data-id') == row['id'])
    # reload keeps it (N5)
    page.reload()
    wait_ready(page)
    tab(page, 'monsters')
    d = dump(page)['monsters']
    check('L2-AC8 N5 the monster is still there after a reload', row_named(page, 'mon', 'Test Mob').count() == 1
          and len(d) == 1 and d[0]['value'] == v, d)
    # edit and save again
    row_named(page, 'mon', 'Test Mob').first.click()
    check('L2-AC2 clicking the row opens it in the form', val(T(page, 'mon-name')) == 'Test Mob'
          and val(T(page, 'mon-level')) == '3' and pressed(T(page, 'mon-evade-f')), val(T(page, 'mon-name')))
    check('L2-AC2 a saved record has a delete button', shown(T(page, 'mon-delete')))
    fill(T(page, 'mon-level'), 4)
    check('L2-AC2 the preview follows the edit: Level 4', 'Level 4' in ntxt(T(page, 'mon-preview-line')), ntxt(T(page, 'mon-preview-line')))
    r2 = save(page, 'mon')
    d = dump(page)['monsters']
    check('L2-AC2 saving an edit updates the same record (one row, version 2, level 4)',
          r2 is not None and len(d) == 1 and d[0]['id'] == row['id'] and d[0]['version'] == 2 and d[0]['value']['level'] == 4, d)
    check('L2-AC2 still one row in the list after the edit', rows(page, 'mon').count() == 1 and ntxt(T(page, 'mon-count')) == 'My monsters · 1')
    # delete with confirm
    T(page, 'mon-delete').first.click()
    check('L2-AC2 delete asks for a second click (mon-delete-confirm shown), nothing deleted yet',
          shown(T(page, 'mon-delete-confirm')) and len(dump(page)['monsters']) == 1)
    T(page, 'mon-delete-confirm').first.click()
    wait_until(page, lambda: dump(page)['monsters'] == [])
    check('L2-AC2 confirming deletes the monster', dump(page)['monsters'] == [] and rows(page, 'mon').count() == 0)
    check('L2-AC2 L2-AC6 the list is empty again with its prompt and "My monsters · 0"', shown(T(page, 'mon-empty'))
          and ntxt(T(page, 'mon-count')) == 'My monsters · 0')
    check('L2-AC2 toast says Deleted', 'Deleted' in txt(T(page, 'toast')), txt(T(page, 'toast')))
    page.reload()
    wait_ready(page)
    check('L2-AC8 N5 the delete survives a reload', dump(page)['monsters'] == [])


# ------------------------------------------------------------------ L2-AC3 items
def t_items(page):
    reset(page)
    tab(page, 'items')
    new_form(page, 'item')
    tiers = page.evaluate('DCCLibrary.TIERS')
    for t in tiers:
        b = txt(T(page, f'item-tier-{t["id"]}'))
        check(f'L2-AC3 tier {t["id"]} shows its benefit count {t["benefits"]}', str(t['benefits']) in b, b)
    fill(T(page, 'item-name'), 'Brass Cutter')
    T(page, 'item-kind-armour').first.click()
    check('L2-AC3 kind armour is pressed', pressed(T(page, 'item-kind-armour')))
    check('L2-AC3 no weapon section for armour', T(page, 'item-weapon').count() == 0)
    for k in ('accessory', 'consumable', 'scroll', 'gear'):
        T(page, f'item-kind-{k}').first.click()
        check(f'L2-AC3 no weapon section for {k}', T(page, 'item-weapon').count() == 0)
    T(page, 'item-kind-weapon').first.click()
    check('L2-AC3 the weapon section is shown for a weapon', shown(T(page, 'item-weapon')))
    for tid in ('item-w-skill', 'item-w-stat', 'item-w-dmgstat', 'item-w-die', 'item-w-type', 'item-w-range', 'item-w-rem-input'):
        check(f'L2-AC3 weapon field {tid} present', shown(T(page, tid)))
    opts = T(page, 'item-w-dmgstat').first.evaluate('e => [...e.options].map(o => o.textContent.trim())')
    check('L2-AC3 stat to damage offers None', 'None' in opts, opts)
    # bronze: no benefits, Roll disabled
    T(page, 'item-tier-bronze').first.click()
    check('L2-AC3 bronze: Benefits · 0 of 0', ntxt(T(page, 'item-benefits-count')) == 'Benefits · 0 of 0', ntxt(T(page, 'item-benefits-count')))
    check('L2-AC3 bronze: Roll is disabled', disabled(T(page, 'item-benefit-roll')))
    # gold: two benefits
    T(page, 'item-tier-gold').first.click()
    check('L2-AC3 gold: Benefits · 0 of 2', ntxt(T(page, 'item-benefits-count')) == 'Benefits · 0 of 2', ntxt(T(page, 'item-benefits-count')))
    check('L2-AC3 gold: Roll is enabled', not disabled(T(page, 'item-benefit-roll')))
    table = page.evaluate('DCCLibrary.BENEFIT_TABLES')
    set_rng(page, [0.5])
    T(page, 'item-benefit-roll').first.click()
    b0 = ntxt(sub(page, 'item-benefit', 0, 'item-benefit-kind'))
    want = table['weapon'][3]
    check(f'L2-AC3 Roll uses the hook rng: rng 0.5 -> d6 4 -> weapon benefit "{want["name"]}"',
          page.locator('[data-testid="item-benefit"]').count() == 1 and (want['name'] in b0 or want['id'] in b0.lower()), b0)
    check('L2-AC3 count: Benefits · 1 of 2', ntxt(T(page, 'item-benefits-count')) == 'Benefits · 1 of 2', ntxt(T(page, 'item-benefits-count')))
    opts = T(page, 'item-benefit-pick').first.evaluate('e => [...e.options].map(o => [o.value, o.textContent.trim()])')
    check('L2-AC3 Pick offers the weapon kinds (and not armour-only ones)',
          any(v == 'skill' or t == table['weapon'][1]['name'] for v, t in opts)
          and not any(v == 'dr' or t == '+1 DR' for v, t in opts), opts)
    choose(T(page, 'item-benefit-pick'), 'skill' if any(v == 'skill' for v, _ in opts) else table['weapon'][1]['name'])
    T(page, 'item-benefit-pick-add').first.click()
    b1 = ntxt(sub(page, 'item-benefit', 1, 'item-benefit-kind'))
    check('L2-AC3 Pick adds the chosen kind (skill)', table['weapon'][1]['name'] in b1 or 'skill' in b1.lower(), b1)
    check('L2-AC3 count: Benefits · 2 of 2', ntxt(T(page, 'item-benefits-count')) == 'Benefits · 2 of 2', ntxt(T(page, 'item-benefits-count')))
    check('L2-AC3 at the cap Roll is disabled', disabled(T(page, 'item-benefit-roll')))
    if not disabled(T(page, 'item-benefit-pick-add')):
        T(page, 'item-benefit-pick-add').first.click()
    check('L2-AC3 Pick cannot go past the tier (still 2 benefits)', page.locator('[data-testid="item-benefit"]').count() == 2)
    fill(sub(page, 'item-benefit', 1, 'item-benefit-skill'), 'Cutting')
    fill(sub(page, 'item-benefit', 1, 'item-benefit-x'), 1)
    sub(page, 'item-benefit', 0, 'item-benefit-remove').first.click()
    check('L2-AC3 a benefit can be removed (1 of 2, Roll enabled again)', page.locator('[data-testid="item-benefit"]').count() == 1
          and ntxt(T(page, 'item-benefits-count')) == 'Benefits · 1 of 2' and not disabled(T(page, 'item-benefit-roll')))
    set_rng(page, [0.0])
    T(page, 'item-benefit-roll').first.click()
    bl = ntxt(sub(page, 'item-benefit', 1, 'item-benefit-kind'))
    check(f'L2-AC3 rng 0.0 -> d6 1 -> "{table["weapon"][0]["name"]}"', table['weapon'][0]['name'] in bl or 'stat' in bl.lower(), bl)
    sub(page, 'item-benefit', 1, 'item-benefit-remove').first.click()
    # weapon fields, then save and check the card
    fill_item(page, {k: v for k, v in WEAPON.items() if k not in ('name', 'kind', 'tier')})
    chips = page.locator('[data-testid="item-w-rem-chip"]')
    check('L2-AC3 the reminder chip is added', chips.count() == 1 and 'Loud' in chips.first.inner_text(), chips.count())
    fill(T(page, 'item-w-rem-input'), 'Shiny')
    T(page, 'item-w-rem-add').first.click()
    chips.filter(has_text='Shiny').locator('[data-testid="item-w-rem-remove"]').first.click()
    check('L2-AC3 a reminder chip can be removed', chips.count() == 1)
    check('L2-AC3 item card title is shown live', ntxt(T(page, 'item-card-title')) == 'Brass Cutter', ntxt(T(page, 'item-card-title')))
    row = save(page, 'item')
    check('L2-AC3 the weapon is saved', row is not None, dump(page))
    if row:
        v = row['value']
        check('L2-AC3 stored weapon fields', v.get('kind') == 'weapon' and v.get('tier') == 'gold' and v.get('slot') == 'held1'
              and v.get('weapon', {}).get('skill') == 'Cutting' and v['weapon'].get('stat') == 'STR' and v['weapon'].get('dmgStat') == ''
              and v['weapon'].get('die') == '1d8' and v['weapon'].get('reminders') == ['Loud']
              and len(v.get('benefits') or []) == 1 and v['benefits'][0].get('kind') == 'skill', v)
        card = page.evaluate('v => DCCLibrary.itemCard(v)', v)
        got = {k: ntxt(T(page, f'item-card-{k}')) for k in ('title', 'tier', 'line1', 'line2', 'description')}
        check('L2-AC3 item card matches DCCLibrary.itemCard (title, tier, both lines, description)',
              got == {k: norm(card[k]) for k in got}, [got, card])
        rem = [norm(e.inner_text()) for e in page.locator('[data-testid="item-card-reminder"]').all()]
        check('L2-AC3 item card reminders', rem == card['reminders'], [rem, card['reminders']])
        check('L2-AC3 the row shows in "My items · 1"', row_named(page, 'item', 'Brass Cutter').count() == 1
              and ntxt(T(page, 'item-count')) == 'My items · 1')
    # armour and accessory tables, and a non-weapon card
    new_form(page, 'item')
    check('L2-AC3 + New gives an empty item form', (val(T(page, 'item-name')) or '') == ''
          and page.locator('[data-testid="item-benefit"]').count() == 0)
    fill_item(page, {'name': 'Rust Plate', 'kind': 'armour', 'tier': 'silver', 'slot': 'torso', 'dr': 2})
    set_rng(page, [0.7])
    T(page, 'item-benefit-roll').first.click()
    ba = ntxt(sub(page, 'item-benefit', 0, 'item-benefit-kind'))
    check(f'L2-AC3 armour, rng 0.7 -> d6 5 -> "{table["armour"][4]["name"]}"', table['armour'][4]['name'] in ba or ba.lower() == 'dr', ba)
    check('L2-AC3 silver at 1 of 1: Roll disabled', disabled(T(page, 'item-benefit-roll')))
    T(page, 'item-tier-bronze').first.click()
    check('L2-AC3 too many benefits for bronze: Save disabled with a reason', disabled(T(page, 'item-save')) and shown(T(page, 'item-invalid')),
          ntxt(T(page, 'item-invalid')))
    T(page, 'item-tier-silver').first.click()
    T(page, 'item-kind-accessory').first.click()
    while page.locator('[data-testid="item-benefit"]').count():
        sub(page, 'item-benefit', 0, 'item-benefit-remove').first.click()
    set_rng(page, [0.55])
    T(page, 'item-benefit-roll').first.click()
    bc = ntxt(sub(page, 'item-benefit', 0, 'item-benefit-kind'))
    check(f'L2-AC3 accessory, rng 0.55 -> d6 4 -> "{table["accessory"][3]["name"]}"',
          table['accessory'][3]['name'] in bc or 'recovery' in bc.lower(), bc)
    page.evaluate('window.__dccLibrary.setRng(null)')
    new_form(page, 'item')
    fill_item(page, LAMP)
    row = save(page, 'item')
    if check('L2-AC3 a gear item with uses is saved', row is not None):
        card = page.evaluate('v => DCCLibrary.itemCard(v)', row['value'])
        check('L2-AC3 gear card line 1 (kind and uses) matches itemCard', ntxt(T(page, 'item-card-line1')) == norm(card['line1'])
              and ntxt(T(page, 'item-card-description')) == 'It glows a little.', [ntxt(T(page, 'item-card-line1')), card['line1']])
        check('L2-AC3 no weapon section and no reminders on a gear card', T(page, 'item-weapon').count() == 0
              and page.locator('[data-testid="item-card-reminder"]').count() == 0)
        check('L2-AC3 "My items · 2"', ntxt(T(page, 'item-count')) == 'My items · 2', ntxt(T(page, 'item-count')))
    # K3c-AC3: the Weight select on the item editor (docs/LIBRARY-UI.md item-weight), next to item-slot
    new_form(page, 'item')
    wsel = T(page, 'item-weight')
    wopts = wsel.first.evaluate('e => [...e.options].map(o => o.textContent.trim())') if wsel.count() else []
    bands = [w['name'] for w in page.evaluate('DCCKit.WEIGHTS')]
    check('K3c-AC3 item-weight offers Not set first, then the seven weight bands', wopts == ['Not set'] + bands, wopts)
    check('K3c-AC3 item-weight starts on Not set', wsel.count() == 1 and wsel.first.evaluate('e => e.selectedIndex') == 0)
    fill_item(page, {'name': 'Stone Slab', 'kind': 'gear', 'tier': 'bronze'})
    choose(wsel, 'Heavy')
    row = save(page, 'item')
    check('K3c-AC3 a saved item keeps weight "heavy"', row is not None and row['value'].get('weight') == 'heavy', row and row['value'])
    row_named(page, 'item', 'Stone Slab').first.click()
    check('K3c-AC3 reopening the item shows Heavy chosen in item-weight',
          T(page, 'item-weight').first.evaluate('e => e.options[e.selectedIndex].textContent.trim()') == 'Heavy')
    new_form(page, 'item')
    fill_item(page, {'name': 'Loose Feather', 'kind': 'gear', 'tier': 'bronze'})
    row = save(page, 'item')
    check('K3c-AC3 an item saved with Not set has no weight key', row is not None and 'weight' not in row['value'], row and row['value'])


# ------------------------------------------------------------------ L2-AC4 encounters
def t_encounters(page):
    reset(page)
    tab(page, 'encounters')
    check('L2-AC4 bestiary empty state with no monsters', shown(T(page, 'enc-bestiary-empty')))
    a = create_monster(page, MOB)
    b = create_monster(page, DRONE)
    if not check('L2-AC4 two monsters saved for the bestiary', a is not None and b is not None):
        return
    tab(page, 'encounters')
    new_form(page, 'enc')
    check('L2-AC4 the bestiary lists both monsters (no empty state)', page.locator('[data-testid="enc-bestiary-row"]').count() == 2
          and not shown(T(page, 'enc-bestiary-empty')))
    fill(T(page, 'enc-floor'), 2)
    fill(T(page, 'enc-party'), 4)
    br = ntxt(page.locator(f'[data-testid="enc-bestiary-row"][data-id="{a["id"]}"]'))
    check('L2-AC4 bestiary row: name, level, HB 3×2, Evade at Floor 2 (12)', 'Test Mob' in br and '3' in br and 'HB 3×2' in br
          and re.search(r'Evade\D*12\b', br) is not None, br)
    fill(T(page, 'enc-search'), 'Brass')
    vis = [e.get_attribute('data-id') for e in page.locator('[data-testid="enc-bestiary-row"]').all() if e.is_visible()]
    check('L2-AC4 search filters the bestiary by name', vis == [b['id']], vis)
    fill(T(page, 'enc-search'), '')
    vis = [e for e in page.locator('[data-testid="enc-bestiary-row"]').all() if e.is_visible()]
    check('L2-AC4 clearing the search shows both again', len(vis) == 2)
    # threat buttons for party 4
    for th, n in (('weak', 2), ('moderate', 4), ('strong', 6)):
        t = ntxt(T(page, f'enc-threat-{th}'))
        check(f'L2-AC4 party 4: {th} shows about {n} mobs', f'about {n} mobs' in t, t)
    t = ntxt(T(page, 'enc-threat-overwhelming'))
    check('L2-AC4 party 4: overwhelming shows 8 or more', '8 or more' in t, t)
    fill(T(page, 'enc-party'), 6)
    got = [ntxt(T(page, f'enc-threat-{th}')) for th in ('weak', 'moderate', 'strong', 'overwhelming')]
    check('L2-AC4 party 6: about 3 / 6 / 9 mobs, 12 or more', 'about 3 mobs' in got[0] and 'about 6 mobs' in got[1]
          and 'about 9 mobs' in got[2] and '12 or more' in got[3], got)
    fill(T(page, 'enc-party'), 4)
    T(page, 'enc-threat-moderate').first.click()
    check('L2-AC4 the picked threat is pressed', pressed(T(page, 'enc-threat-moderate'))
          and not any(pressed(T(page, f'enc-threat-{x}')) for x in ('weak', 'strong', 'overwhelming')))
    # entries
    bestiary_add(page, a['id'])
    check('L2-AC4 + adds an entry with count 1', entry(page, a['id']).count() == 1 and num(txt(entry(page, a['id'], 'enc-entry-count'))) == 1)
    entry(page, a['id'], 'enc-entry-plus').first.click()
    bestiary_add(page, b['id'])
    entry(page, b['id'], 'enc-entry-plus').first.click()
    ea, eb = ntxt(entry(page, a['id'])), ntxt(entry(page, b['id']))
    check('L2-AC4 plus raises the count to 2', num(txt(entry(page, a['id'], 'enc-entry-count'))) == 2
          and num(txt(entry(page, b['id'], 'enc-entry-count'))) == 2)
    check('L2-AC4 letters: Test Mob A, B; Brass Drone C, D', 'Test Mob' in ea and 'A, B' in ea and 'Brass Drone' in eb and 'C, D' in eb, [ea, eb])
    check('L2-AC4 entry shows HB and Evade at the Floor', 'HB' in ea and re.search(r'Evade\D*12\b', ea) is not None
          and re.search(r'Evade\D*14\b', eb) is not None, [ea, eb])
    bestiary_add(page, a['id'])
    check('L2-AC4 + on a monster already in the encounter adds 1 to its entry', entry(page, a['id']).count() == 1
          and num(txt(entry(page, a['id'], 'enc-entry-count'))) == 3, txt(entry(page, a['id'], 'enc-entry-count')))
    entry(page, a['id'], 'enc-entry-minus').first.click()
    check('L2-AC4 minus lowers it again', num(txt(entry(page, a['id'], 'enc-entry-count'))) == 2)
    # summary
    s = ntxt(T(page, 'enc-summary'))
    check('L2-AC4 summary heading: What the party is facing', 'What the party is facing' in s, s)
    check('L2-AC4 summary: 4 mobs, 10 attacks a round (2 mobs x 1 + 2 elites x party 4)',
          ntxt(T(page, 'enc-summary-mobs')) == '4 mobs, 10 attacks a round.', ntxt(T(page, 'enc-summary-mobs')))
    check('L2-AC4 summary: Evade checks against 12 to 14 at Floor 2', ntxt(T(page, 'enc-summary-evade')) == 'Evade checks against 12 to 14.',
          ntxt(T(page, 'enc-summary-evade')))
    check('L2-AC4 summary names the threat and its suggested count (moderate, 4 for party 4)',
          'moderate' in s.lower() and re.search(r'\b4\b', s.lower().split('moderate', 1)[1]) is not None, s)
    fill(T(page, 'enc-floor'), 1)
    check('L2-AC4 the summary follows the Floor: Evade 11 to 14 at Floor 1', ntxt(T(page, 'enc-summary-evade')) == 'Evade checks against 11 to 14.',
          ntxt(T(page, 'enc-summary-evade')))
    fill(T(page, 'enc-floor'), 2)
    want = page.evaluate("""([a, b]) => DCCLibrary.encounterSummary({ v: 1, name: 'x', floor: 2, threat: 'moderate', status: 'ready',
        entries: [{ monsterId: a.id, count: 2 }, { monsterId: b.id, count: 2 }] }, { [a.id]: a.value, [b.id]: b.value }, 2, 4)""", [a, b])
    check('L2-AC4 hand-worked numbers agree with DCCLibrary.encounterSummary', want['mobs'] == 4 and want['attacksPerRound'] == 10
          and want['evadeRange'] == [12, 14] and want['suggested'] == {'count': 4, 'orMore': False}, want)
    # minus at 1 removes
    entry(page, b['id'], 'enc-entry-minus').first.click()
    eb = ntxt(entry(page, b['id']))
    check('L2-AC4 Brass Drone at 1 keeps only letter C', re.search(r'Brass Drone\s+C\b', eb) is not None and 'C, D' not in eb, eb)
    entry(page, b['id'], 'enc-entry-minus').first.click()
    check('L2-AC4 minus at 1 removes the entry', entry(page, b['id']).count() == 0)
    check('L2-AC4 summary after removal: 2 mobs, 2 attacks a round', ntxt(T(page, 'enc-summary-mobs')) == '2 mobs, 2 attacks a round.',
          ntxt(T(page, 'enc-summary-mobs')))
    bestiary_add(page, b['id'])
    entry(page, b['id'], 'enc-entry-plus').first.click()
    # Start fight: disabled until the encounter is saved (SPEC M4-AC5 replaces L2-AC4's "coming next" note)
    check('M4-AC5 L2-AC4 Start fight is shown and disabled for an unsaved encounter', shown(T(page, 'enc-start')) and disabled(T(page, 'enc-start')))
    note = ntxt(T(page, 'enc-start-note')) or ntxt(T(page, 'view-encounters'))
    check('M4-AC5 an unsaved encounter says "Save the encounter first"', 'Save the encounter first' in note, note[:300])
    # save for later
    fill(T(page, 'enc-name'), 'Test Ambush')
    fill(T(page, 'enc-notes'), 'They come from the vents.')
    check('L2-AC4 Save is labelled Save for later', 'Save for later' in txt(T(page, 'enc-save')), txt(T(page, 'enc-save')))
    row = save(page, 'enc')
    if not check('L2-AC4 Save for later stores the encounter', row is not None, dump(page)):
        return
    v = row['value']
    check('L2-AC4 stored encounter: Floor 2, moderate, entries by monster id with counts, notes',
          v.get('floor') == 2 and v.get('threat') == 'moderate' and v.get('name') == 'Test Ambush'
          and v.get('entries') == [{'monsterId': a['id'], 'count': 2}, {'monsterId': b['id'], 'count': 2}]
          and v.get('notes') == 'They come from the vents.', v)
    check('M4-AC5 Start fight is enabled once the encounter is saved', shown(T(page, 'enc-start')) and not disabled(T(page, 'enc-start')))
    check('L2-AC4 it appears in the saved encounters list', row_named(page, 'enc', 'Test Ambush').count() == 1
          and ntxt(T(page, 'enc-count')) == 'Saved encounters · 1', ntxt(T(page, 'enc-count')))
    page.reload()
    wait_ready(page)
    tab(page, 'encounters')
    row_named(page, 'enc', 'Test Ambush').first.click()
    check('L2-AC4 N5 after a reload the saved encounter opens with its entries', val(T(page, 'enc-name')) == 'Test Ambush'
          and entry(page, a['id']).count() == 1 and entry(page, b['id']).count() == 1
          and ntxt(T(page, 'enc-summary-mobs')) == '4 mobs, 10 attacks a round.', ntxt(T(page, 'enc-summary-mobs')))
    check('L2-AC4 no missing-monster note while both exist', not shown(T(page, 'enc-missing')))
    # a monster that no longer exists
    tab(page, 'monsters')
    row_named(page, 'mon', 'Brass Drone').first.click()
    T(page, 'mon-delete').first.click()
    T(page, 'mon-delete-confirm').first.click()
    wait_until(page, lambda: len(dump(page)['monsters']) == 1)
    tab(page, 'encounters')
    row_named(page, 'enc', 'Test Ambush').first.click()
    check('L2-AC4 enc-missing shows when an entry names a deleted monster', shown(T(page, 'enc-missing')), ntxt(T(page, 'enc-summary')))
    check('L2-AC4 the summary skips the missing monster: 2 mobs, 2 attacks a round', ntxt(T(page, 'enc-summary-mobs')) == '2 mobs, 2 attacks a round.',
          ntxt(T(page, 'enc-summary-mobs')))


# ------------------------------------------------------------------ M4-AC5 Start fight hands the encounter to the tracker
HEX64 = 'ab12' * 16
EVIL = ['//evil.example', '//evil.example/tracker/', 'https://evil.example/tracker/', '/p/xyz', '/p/' + 'AB12' * 16,
        '/p/' + HEX64 + '/x', '/tracker/../evil', 'javascript:alert(1)', '/library/', '']


def t_start_fight(browser, vp):
    """M4-AC5 on the library side: enc-start writes dcc.combat.pending and goes to the tracker the GM last opened
    (dcc.combat.tracker, checked against ^/(tracker/|p/[0-9a-f]{64})$), else /tracker/. The tracker targets are stubbed
    here (the tracker side is in tests/e2e/combat/test_combat.py); every main-frame navigation is recorded."""
    ctx, page = new_page(browser, vp, tag='start-fight', ignore=(r'Failed to load resource',))
    navs, hosts = [], []

    def is_target(url):
        path = urlsplit(url).path
        return path == '/tracker/' or path.startswith('/p/') or path.startswith('/tracker/')

    def stub(r):
        r.fulfill(status=200, content_type='text/html', body='<!doctype html><title>stub</title><p>stub tracker</p>')

    ctx.route(lambda url: is_target(url) and urlsplit(url).netloc in ('', urlsplit(URL).netloc), stub)
    ctx.route(re.compile(r'.*evil\.example.*'), lambda r: (hosts.append(r.request.url), r.abort()))
    page.on('request', lambda r: r.is_navigation_request() and r.frame == page.main_frame and navs.append(r.url))
    try:
        page.goto(URL)
        wait_ready(page)
        reset(page)
        a = create_monster(page, MOB)
        b = create_monster(page, DRONE)
        if not check('M4-AC5 two monsters saved for the encounter', a is not None and b is not None):
            return
        build_encounter(page, a['id'], b['id'], name='Vent Ambush')
        check('M4-AC5 an unsaved new encounter cannot start a fight (enc-start disabled)', disabled(T(page, 'enc-start')))
        row = save(page, 'enc')
        if not check('M4-AC5 the encounter is saved', row is not None):
            return
        enc_id = row['id']

        def go(tracker):
            """Open the saved encounter, set dcc.combat.tracker (None removes it), press enc-start; returns the path
            navigated to and the pending entry as stored."""
            page.goto(URL)
            wait_ready(page)
            page.evaluate("""(t) => { localStorage.removeItem('dcc.combat.pending');
                if (t === null) localStorage.removeItem('dcc.combat.tracker'); else localStorage.setItem('dcc.combat.tracker', t); }""",
                          tracker)
            tab(page, 'encounters')
            row_named(page, 'enc', 'Vent Ambush').first.click()
            wait_until(page, lambda: val(T(page, 'enc-name')) == 'Vent Ambush' and not disabled(T(page, 'enc-start')))
            del navs[:]
            t0 = page.evaluate('Date.now()')
            T(page, 'enc-start').first.click()
            wait_until(page, lambda: any(is_target(u) for u in navs), 5000)
            page.wait_for_timeout(100)
            target = next((u for u in navs if is_target(u)), None)
            pend = None
            try:
                page.wait_for_load_state()
                pend = page.evaluate("() => localStorage.getItem('dcc.combat.pending')")
            except Exception:  # noqa: BLE001
                pass
            return (urlsplit(target).path if target else None), pend, t0

        path, pend, t0 = go(None)
        check('M4-AC5 with no tracker remembered, enc-start goes to /tracker/', path == '/tracker/', [path, navs])
        p = json.loads(pend) if pend else {}
        check('M4-AC5 it writes dcc.combat.pending = { encounterId, at }', isinstance(p, dict) and p.get('encounterId') == enc_id
              and isinstance(p.get('at'), (int, float)) and abs(p['at'] - t0) < 60000, pend)
        path, pend, _ = go('/tracker/')
        check('M4-AC5 a remembered /tracker/ is used', path == '/tracker/', [path, navs])
        path, pend, _ = go('/p/' + HEX64)
        check('M4-AC5 a remembered party path /p/<64 hex> is used', path == '/p/' + HEX64, [path, navs])
        check('M4-AC5 the pending entry is written for a party too', pend and json.loads(pend).get('encounterId') == enc_id, pend)
        for bad in EVIL:
            path, _, _ = go(bad)
            check(f'M4-AC5 a bad dcc.combat.tracker {bad!r} counts as missing: /tracker/ (no open redirect)', path == '/tracker/'
                  and all(urlsplit(u).netloc in ('', urlsplit(URL).netloc) for u in navs), [path, navs])
        check('M4-AC5 nothing was ever requested from evil.example', not hosts, hosts)
    finally:
        ctx.close()


# ------------------------------------------------------------------ L2-AC5 loot
def t_loot(page):
    reset(page)
    tab(page, 'loot')
    new_form(page, 'loot')
    check('L2-AC5 Roll is disabled with no entries', disabled(T(page, 'loot-roll')))
    opts = T(page, 'loot-tier').first.evaluate('e => [...e.options].map(o => o.textContent.trim())')
    check('L2-AC5 tier select: Any, then the tiers', len(opts) == 7 and opts[0] == 'Any', opts)
    build_loot(page)
    check('L2-AC5 two entries', page.locator('[data-testid="loot-entry"]').count() == 2)
    check('L2-AC5 Roll is enabled with entries', not disabled(T(page, 'loot-roll')))
    for r, want in ((0.0, 'Rust Lamp'), (0.5, 'Rust Lamp'), (0.74, 'Rust Lamp'), (0.75, 'Brass Coin'), (0.99, 'Brass Coin')):
        set_rng(page, [r])
        T(page, 'loot-roll').first.click()
        got = ntxt(T(page, 'loot-result'))
        check(f'L2-AC5 rng {r} picks "{want}" by weight (3 : 1)', got == want, got)
    T(page, 'loot-entry-add').first.click()
    sub(page, 'loot-entry', 2, 'loot-entry-remove').first.click()
    check('L2-AC5 an entry can be removed', page.locator('[data-testid="loot-entry"]').count() == 2)
    row = save(page, 'loot')
    if check('L2-AC5 the loot table is saved', row is not None, dump(page)):
        v = row['value']
        check('L2-AC5 stored entries with weights, tier Any', v.get('tier') == '' and v.get('name') == 'Rust Pile' and
              [(e.get('text'), e.get('weight')) for e in v.get('entries') or []] == [('Rust Lamp', 3), ('Brass Coin', 1)], v)
        check('L2-AC5 the list shows it: "Loot tables · 1"', row_named(page, 'loot', 'Rust Pile').count() == 1
              and ntxt(T(page, 'loot-count')) == 'Loot tables · 1')
    check('L2-AC7 loot tables have no share code or import', T(page, 'loot-share').count() == 0 and T(page, 'loot-import-open').count() == 0)
    page.evaluate('window.__dccLibrary.setRng(null)')


# ------------------------------------------------------------------ L2-AC7 share codes
def bad_import(page, p, code, label):
    before = dump(page)
    name_tid = {'mon': 'mon-name', 'item': 'item-name', 'enc': 'enc-name'}[p]
    name_before = val(T(page, name_tid))
    do_import(page, p, code)
    err = ntxt(T(page, f'{p}-import-error'))
    check(f'L2-AC7 {p}: {label} shows {p}-import-error', shown(T(page, f'{p}-import-error')) and err != '', err)
    check(f'L2-AC7 {p}: {label} changes nothing (form and store)', val(T(page, name_tid)) == name_before and dump(page) == before,
          [val(T(page, name_tid)), name_before])


def t_share(page):
    reset(page)
    a = create_monster(page, MOB)
    b = create_monster(page, DRONE)
    if not check('L2-AC7 monsters to share', a is not None and b is not None):
        return
    # monster
    tab(page, 'monsters')
    row_named(page, 'mon', 'Test Mob').first.click()
    code = share_code(page, 'mon')
    check('L2-AC7 monster share code starts DMN1.', code.startswith('DMN1.'), code[:12])
    dec = page.evaluate('c => DCCLibrary.decode(c)', code)
    check('L2-AC7 the code decodes (DCCLibrary.decode) to the saved record, with no id', dec.get('ok') and dec.get('kind') == 'monster'
          and dec.get('value') == a['value'] and 'id' not in json.dumps(dec.get('value')), dec)
    new_form(page, 'mon')
    do_import(page, 'mon', code)
    check('L2-AC7 a good monster code fills the form', val(T(page, 'mon-name')) == 'Test Mob' and ntxt(T(page, 'mon-preview-name')) == 'Test Mob'
          and pressed(T(page, 'mon-evade-f')), val(T(page, 'mon-name')))
    check('L2-AC7 importing does not save yet', len(dump(page)['monsters']) == 2 and not shown(T(page, 'mon-import-error')))
    r = save(page, 'mon')
    check('L2-AC7 monster round trip: the saved copy equals the original record', r is not None and r['value'] == a['value']
          and r['id'] != a['id'], r)
    bad_import(page, 'mon', 'DMN1.!!not-base64!!', 'a corrupt code')
    bad_import(page, 'mon', 'XYZ1.' + code[5:], 'a wrong prefix')
    other = page.evaluate("v => DCCLibrary.encode('monster', Object.assign({}, v, { name: 'x' }))", a['value'])
    bad = 'DMN1.' + base64.urlsafe_b64encode(json.dumps({**a['value'], 'level': 999}).encode()).decode().rstrip('=')
    bad_import(page, 'mon', bad, 'a code whose record fails validation (level 999)')
    check('L2-AC7 (sanity) the encoder makes codes for valid records', isinstance(other, str) and other.startswith('DMN1.'))
    # item
    it = create_item(page, WEAPON)
    if check('L2-AC7 item to share', it is not None):
        row_named(page, 'item', 'Brass Cutter').first.click()
        code = share_code(page, 'item')
        check('L2-AC7 item share code starts DIT1.', code.startswith('DIT1.'), code[:12])
        new_form(page, 'item')
        do_import(page, 'item', code)
        check('L2-AC7 a good item code fills the form (weapon section included)', val(T(page, 'item-name')) == 'Brass Cutter'
              and shown(T(page, 'item-weapon')) and val(T(page, 'item-w-die')) == '1d8', val(T(page, 'item-name')))
        r = save(page, 'item')
        check('L2-AC7 item round trip', r is not None and r['value'] == it['value'], r)
        bad_import(page, 'item', 'DIT1.%%%', 'a corrupt code')
        bad_import(page, 'item', page.evaluate("v => DCCLibrary.encode('monster', v)", a['value']), 'a monster code')
    # encounter
    build_encounter(page, a['id'], b['id'])
    e = save(page, 'enc')
    if check('L2-AC7 encounter to share', e is not None):
        row_named(page, 'enc', 'Test Ambush').first.click()
        code = share_code(page, 'enc')
        check('L2-AC7 encounter share code starts DEN1.', code.startswith('DEN1.'), code[:12])
        new_form(page, 'enc')
        do_import(page, 'enc', code)
        check('L2-AC7 a good encounter code fills the form', val(T(page, 'enc-name')) == 'Test Ambush'
              and entry(page, a['id']).count() == 1 and pressed(T(page, 'enc-threat-moderate')), val(T(page, 'enc-name')))
        r = save(page, 'enc')
        check('L2-AC7 encounter round trip', r is not None and r['value'] == e['value'], [r, e])
        bad_import(page, 'enc', 'DEN1.', 'an empty code')
        bad_import(page, 'enc', 'not a code at all', 'plain text')


# ------------------------------------------------------------------ L2-AC8 stores
BLOCK_INIT = """(() => { const real = Storage.prototype.setItem; window.__block = true;
  Storage.prototype.setItem = function (k, v) {
    if (window.__block) throw new DOMException('blocked', 'QuotaExceededError');
    return real.call(this, k, v); }; })();"""


def new_page(browser, vp, init=None, tag='x', scheme=None, ignore=()):
    kw = {'viewport': {'width': vp[0], 'height': vp[1]}}
    if scheme:
        kw['color_scheme'] = scheme
    ctx = browser.new_context(**kw)
    ctx.set_default_timeout(TIMEOUT)
    setup(ctx)
    if init:
        ctx.add_init_script(init)
    p = ctx.new_page()
    watch(p, f'{tag}@{vp[0]}', ignore)
    return ctx, p


def t_local_store(page):
    reset(page)
    a = create_monster(page, MOB)
    create_item(page, LAMP)
    build_loot(page)
    save(page, 'loot')
    # lead decision 11 Dec, Workstream N: ignore exactly the key dccRules.v1.owned.
    # the harness's own rules-gate key (N3-AC4, set before page scripts run) is not the library's
    keys = [k for k in page.evaluate('() => Object.keys(localStorage)') if k != rules_gate.KEY]
    check('L2-AC8 the local store writes under the dcc.lib. prefix only', keys and all(k.startswith('dcc.lib.') for k in keys), keys)
    before = dump(page)
    page.reload()
    wait_ready(page)
    after = dump(page)
    check('L2-AC8 N5 reload keeps every record (monsters, items, loot)', before == after and len(after['monsters']) == 1
          and len(after['items']) == 1 and len(after['loot']) == 1, [before, after])
    st = page.evaluate('() => { const s = window.__dccLibrary.store(); return !!s && typeof s === "object"; }')
    check('L2-AC8 window.__dccLibrary.store() gives the store object', st)
    if a:
        r = page.evaluate('id => window.__dccLibrary.store().monsters.get(id)', a['id'])
        check('L2-AC8 localStore has the libraryStore result shape: get -> { ok: true, value: { id, version, value, updated } }',
              isinstance(r, dict) and r.get('ok') is True and r['value'].get('id') == a['id'] and r['value'].get('version') == 1
              and r['value'].get('value') == a['value'] and 'updated' in r['value'], r)
        r = page.evaluate("""id => window.__dccLibrary.store().monsters.update(id, { name: 'x' }, 99)""", a['id'])
        check('L2-AC8 localStore update with a stale version -> { ok: false, code: stale }', isinstance(r, dict) and r.get('ok') is False
              and r.get('code') in ('stale', 'invalid'), r)
        r = page.evaluate('() => window.__dccLibrary.store().monsters.get("m_nosuchrecord")')
        check('L2-AC8 localStore get of an unknown id -> not_found', isinstance(r, dict) and r.get('ok') is False and r.get('code') == 'not_found', r)
        r = page.evaluate('() => window.__dccLibrary.store().monsters.create({ name: "" })')
        check('L2-AC8 localStore refuses an invalid record (invalid, with errors)', isinstance(r, dict) and r.get('ok') is False
              and r.get('code') == 'invalid' and r.get('errors'), r)
        r = page.evaluate('() => window.__dccLibrary.store().monsters.list({ limit: 10 })')
        check('L2-AC8 localStore list -> { ok: true, value: { items, cursor } }', isinstance(r, dict) and r.get('ok') is True
              and isinstance(r['value'].get('items'), list) and len(r['value']['items']) == 1 and 'cursor' in r['value'], r)


def t_blocked(browser, vp):
    ctx, p = new_page(browser, vp, BLOCK_INIT, 'blocked')
    try:
        p.goto(URL)
        wait_ready(p)
        tab(p, 'monsters')
        new_form(p, 'mon')
        fill_monster(p, MOB)
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: shown(T(p, 'save-error')))
        e = T(p, 'save-error')
        check('L2-AC8 N5 storage blocked: the failed save is shown (save-error, role=alert), never silent', ok
              and e.first.get_attribute('role') == 'alert' and ntxt(e) != '', ntxt(e))
        check('L2-AC8 N5 the failed save does not say Saved', 'Saved' not in txt(T(p, 'toast')) or not shown(T(p, 'toast')), txt(T(p, 'toast')))
        check('L2-AC8 the form keeps what was typed after the failed save', val(T(p, 'mon-name')) == 'Test Mob')
        p.evaluate('window.__block = false')
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: len(dump(p)['monsters']) == 1)
        check('L2-AC8 once storage works the next save succeeds and clears save-error', ok and not shown(T(p, 'save-error')),
              ntxt(T(p, 'save-error')))
        p.evaluate('window.__block = true')
        row_named(p, 'mon', 'Test Mob').first.click()
        T(p, 'mon-delete').first.click()
        T(p, 'mon-delete-confirm').first.click()
        ok = wait_until(p, lambda: shown(T(p, 'save-error')))
        check('L2-AC8 N5 a failed delete is shown too', ok, ntxt(T(p, 'save-error')))
    finally:
        ctx.close()


# ---- the API store against an in-test fake of the L-Routes (served mode)
API_META_INIT = """(() => {
  const add = () => {
    if (document.querySelector('meta[name="dcc-library"][data-test-api]')) return true;
    if (!document.head) return false;
    const m = document.createElement('meta');
    m.setAttribute('name', 'dcc-library'); m.setAttribute('content', 'api'); m.setAttribute('data-test-api', '1');
    document.head.prepend(m); return true;
  };
  if (add()) return;
  const o = new MutationObserver(() => { if (add()) o.disconnect(); });
  o.observe(document, { childList: true, subtree: true });
})();"""
API_RE = re.compile(r'^[^?#]*/api/library(/[^?#]*)?([?#].*)?$')
PREFIX = {'monsters': 'm_', 'items': 'i_', 'encounters': 'e_', 'loot': 'l_'}


class FakeApi:
    """The L-Routes (spec "L-Routes") in memory: list, create, get, update, delete; `fail` makes the next write fail."""

    def __init__(self):
        self.rows = {k: {} for k in PREFIX}
        self.log = []
        self.fail = None  # None | 'stale' | 'limit' | 'network' | 'server'
        self.fail_get = False
        self.n = 0

    def seed(self, kind, value):
        self.n += 1
        rid = PREFIX[kind] + 'seeded' + 'a' * 13 + 'bcdefghijk'[self.n % 10]
        self.rows[kind][rid] = {'id': rid, 'version': 1, 'value': value, 'updated': f'2026-12-11T00:00:00.{self.n:03d}Z'}
        return rid

    def _json(self, route, status, body):
        route.fulfill(status=status, content_type='application/json', headers={'cache-control': 'no-store'},
                      body='' if body is None else json.dumps(body))

    def handle(self, route):
        req = route.request
        u = urlsplit(req.url)
        parts = [x for x in u.path.split('/') if x]
        i = parts.index('library') if 'library' in parts else -1
        kind = parts[i + 1] if i >= 0 and len(parts) > i + 1 else None
        rid = parts[i + 2] if i >= 0 and len(parts) > i + 2 else None
        try:
            body = json.loads(req.post_data) if req.post_data else None
        except ValueError:
            body = '<not json>'
        self.log.append({'method': req.method, 'kind': kind, 'id': rid, 'query': parse_qs(u.query), 'body': body,
                         'ctype': (req.headers.get('content-type') or '')})
        if kind not in self.rows:
            return self._json(route, 404, {'code': 'not_found'})
        if req.method == 'GET':
            if self.fail_get:
                return self._json(route, 500, {'code': 'server'})
            if rid:
                r = self.rows[kind].get(rid)
                return self._json(route, 200, r) if r else self._json(route, 404, {'code': 'not_found'})
            items = sorted(self.rows[kind].values(), key=lambda r: r['updated'], reverse=True)
            return self._json(route, 200, {'items': items, 'cursor': None})
        fail, self.fail = self.fail, None
        if fail == 'network':
            return route.abort('failed')
        if fail == 'server':
            return self._json(route, 500, {'code': 'server'})
        if fail in ('stale', 'limit'):
            return self._json(route, 409, {'code': fail})
        self.n += 1
        stamp = f'2026-12-11T01:00:00.{self.n:03d}Z'
        if req.method == 'POST' and not rid:
            nid = PREFIX[kind] + 'b' * 19 + 'cdefghijkmnpqrstuvwxyz'[self.n % 22]
            self.rows[kind][nid] = {'id': nid, 'version': 1, 'value': body, 'updated': stamp}
            return self._json(route, 201, {'id': nid, 'version': 1, 'value': body, 'updated': stamp})
        if req.method == 'PUT' and rid:
            r = self.rows[kind].get(rid)
            if not r:
                return self._json(route, 404, {'code': 'not_found'})
            if not isinstance(body, dict) or body.get('version') != r['version']:
                return self._json(route, 409, {'code': 'stale'})
            r.update({'version': r['version'] + 1, 'value': body.get('value'), 'updated': stamp})
            return self._json(route, 200, r)
        if req.method == 'DELETE' and rid:
            if self.rows[kind].pop(rid, None) is None:
                return self._json(route, 404, {'code': 'not_found'})
            return route.fulfill(status=204, headers={'cache-control': 'no-store'}, body='')
        return self._json(route, 405, {'code': 'method'})

    def calls(self, method, kind=None):
        return [c for c in self.log if c['method'] == method and (kind is None or c['kind'] == kind)]


def t_api_store(browser, vp):
    """L2-AC8: with <meta name="dcc-library" content="api"> the page uses apiStore against the L-Routes."""
    api = FakeApi()
    drone_value = page_free_monster(DRONE)
    seeded = api.seed('monsters', drone_value)
    ctx, p = new_page(browser, vp, API_META_INIT, 'api', ignore=('Failed to load resource',))
    try:
        p.route(API_RE, api.handle)
        p.goto(URL)
        wait_ready(p)
        meta = p.evaluate('() => document.querySelector(\'meta[name="dcc-library"]\')?.content')
        check('L2-AC8 (test setup) the api meta is in the document before the page scripts ran', meta == 'api', meta)
        mode = p.evaluate('window.__dccLibrary.mode()')
        if not check('L2-AC8 with <meta name="dcc-library" content="api"> the page uses the API store: mode() is api', mode == 'api', mode):
            return
        check('L2-AC8/ZB5-AC6 the Table store-mode chip is gone on the table', T(p, 'store-mode').count() == 0 or not shown(T(p, 'store-mode')))
        tab(p, 'monsters')
        wait_until(p, lambda: row_named(p, 'mon', 'Brass Drone').count() == 1)
        check('L2-AC8 apiStore lists the monsters from GET /api/library/monsters', api.calls('GET', 'monsters')
              and row_named(p, 'mon', 'Brass Drone').count() == 1 and ntxt(T(p, 'mon-count')) == 'My monsters · 1',
              [api.log[:5], ntxt(T(p, 'mon-count'))])
        check('L2-AC8 the seeded row carries its server id', rows(p, 'mon').first.get_attribute('data-id') == seeded)
        # create
        new_form(p, 'mon')
        fill_monster(p, MOB)
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: row_named(p, 'mon', 'Test Mob').count() == 1)
        posts = api.calls('POST', 'monsters')
        check('L2-AC8 Save sends POST /api/library/monsters with the record as JSON', ok and len(posts) == 1
              and isinstance(posts[0]['body'], dict) and posts[0]['body'].get('name') == 'Test Mob'
              and 'application/json' in posts[0]['ctype'] and 'id' not in posts[0]['body'], posts)
        new_id = next((r for r in api.rows['monsters'] if r != seeded), None)
        check('L2-AC8 the new row takes the id the server made', row_named(p, 'mon', 'Test Mob').first.get_attribute('data-id') == new_id)
        # update
        row_named(p, 'mon', 'Test Mob').first.click()
        fill(T(p, 'mon-level'), 4)
        T(p, 'mon-save').first.click()
        wait_until(p, lambda: api.calls('PUT', 'monsters'))
        puts = api.calls('PUT', 'monsters')
        check('L2-AC8 saving an edit sends PUT /api/library/monsters/<id> with { version, value }', len(puts) == 1
              and puts[0]['id'] == new_id and isinstance(puts[0]['body'], dict) and puts[0]['body'].get('version') == 1
              and puts[0]['body'].get('value', {}).get('level') == 4, puts)
        wait_until(p, lambda: api.rows['monsters'][new_id]['version'] == 2)
        check('L2-AC8 no save-error after a good save', not shown(T(p, 'save-error')), ntxt(T(p, 'save-error')))
        # stale
        api.fail = 'stale'
        fill(T(p, 'mon-level'), 5)
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: shown(T(p, 'save-error')))
        check('L2-AC8 N5 a stale save (409 stale) is shown, never silent', ok and T(p, 'save-error').first.get_attribute('role') == 'alert',
              ntxt(T(p, 'save-error')))
        check('L2-AC8 the stale save changed nothing on the server', api.rows['monsters'][new_id]['value'].get('level') == 4)
        # the next good save clears it (the page's version is 2, the server's is 2)
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: api.rows['monsters'][new_id]['value'].get('level') == 5 and not shown(T(p, 'save-error')))
        check('L2-AC8 the next successful save clears save-error', ok, [api.rows['monsters'][new_id], ntxt(T(p, 'save-error'))])
        # network failure
        api.fail = 'network'
        fill(T(p, 'mon-level'), 6)
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: shown(T(p, 'save-error')))
        check('L2-AC8 N5 a network failure on save is shown', ok, ntxt(T(p, 'save-error')))
        # limit
        new_form(p, 'mon')
        fill_monster(p, {**MOB, 'name': 'Rust Mob', 'attacks': [], 'special': [], 'resist': [], 'vuln': [], 'immune': []})
        api.fail = 'limit'
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: shown(T(p, 'save-error')))
        check('L2-AC8 N5 the per-GM limit (409 limit) is shown on create', ok and row_named(p, 'mon', 'Rust Mob').count() == 0,
              ntxt(T(p, 'save-error')))
        # delete
        row_named(p, 'mon', 'Test Mob').first.click()
        T(p, 'mon-delete').first.click()
        T(p, 'mon-delete-confirm').first.click()
        ok = wait_until(p, lambda: row_named(p, 'mon', 'Test Mob').count() == 0)
        dels = api.calls('DELETE', 'monsters')
        check('L2-AC8 delete sends DELETE /api/library/monsters/<id>', ok and len(dels) == 1 and dels[0]['id'] == new_id, dels)
        writes = [c for c in api.log if c['method'] != 'GET']
        check('L2-AC8 apiStore writes only under /api/library/<kind>', all(c['kind'] in PREFIX for c in api.log), writes[:5])
    finally:
        ctx.close()
    # a failed load is shown
    api2 = FakeApi()
    api2.fail_get = True
    ctx, p = new_page(browser, vp, API_META_INIT, 'api-load', ignore=('Failed to load resource',))
    try:
        p.route(API_RE, api2.handle)
        p.goto(URL)
        wait_ready(p)
        tab(p, 'monsters')
        ok = wait_until(p, lambda: shown(T(p, 'save-error')))
        check('L2-AC8 N5 a failed load (GET 500) is shown in save-error', ok, ntxt(T(p, 'save-error')))
    finally:
        ctx.close()


def page_free_monster(m):
    """A valid monster record (spec "Records (v 1)") for the fake server, built by hand from a test monster."""
    return {'v': 1, 'name': m['name'], 'where': m['where'], 'kind': m['kind'], 'size': m['size'], 'type': m['type'],
            'level': m['level'], 'hb': {'slots': m['slots'], 'each': m['each']},
            'dr': {'n': m['dr'][0], 'f': m['dr'][1]}, 'surprise': {'n': m['surprise'][0], 'f': m['surprise'][1]},
            'evade': {'n': m['evade'][0], 'f': m['evade'][1]}, 'move': {'ft': m['move'], 'step': False, 'note': ''},
            'stats': dict(m['stats']), 'resist': [], 'vuln': [], 'immune': [], 'attacks': [], 'special': [], 'loot': ''}


# ------------------------------------------------------------------ L2-AC9 hostile input
def t_hostile(page):
    reset(page)
    hm = {**MOB, 'name': HOSTILE, 'where': HOSTILE2, 'type': HOSTILE, 'loot': HOSTILE, 'resist': [HOSTILE], 'vuln': [], 'immune': [],
          'attacks': [dict(name=HOSTILE, hit=(4, True), dmg='1d6+2', dmgF=True, type=HOSTILE2, shape='single', range=HOSTILE2, debuff=HOSTILE)],
          'special': [dict(name=HOSTILE, text=HOSTILE2)]}
    tab(page, 'monsters')
    new_form(page, 'mon')
    fill_monster(page, hm)
    check('L2-AC9 N4 preview name shows the markup as text', ntxt(T(page, 'mon-preview-name')) == HOSTILE, ntxt(T(page, 'mon-preview-name')))
    check('L2-AC9 N4 preview line shows type and where as text', HOSTILE in ntxt(T(page, 'mon-preview-line'))
          and HOSTILE2 in ntxt(T(page, 'mon-preview-line')), ntxt(T(page, 'mon-preview-line')))
    check('L2-AC9 N4 preview attack shows name, type, range and debuff as text', HOSTILE in ntxt(T(page, 'mon-preview'))
          and f'Major Fail or worse: {HOSTILE}' in ntxt(T(page, 'mon-preview')), ntxt(T(page, 'mon-preview-attack')))
    check('L2-AC9 N4 board line shows the name as text', f'{HOSTILE} A' in ntxt(T(page, 'mon-preview-board')), ntxt(T(page, 'mon-preview-board')))
    check('L2-AC9 N4 resist chip shows as text', HOSTILE in ntxt(page.locator('[data-testid="mon-resist-chip"]')))
    check('L2-AC9 N4 nothing injected by the monster form', injected(page) == 0, injected(page))
    m = save(page, 'mon')
    check('L2-AC9 the hostile monster saves as plain data', m is not None and m['value']['name'] == HOSTILE)
    check('L2-AC9 N4 monster row shows the name as text', row_named(page, 'mon', HOSTILE).count() == 1, ntxt(rows(page, 'mon')))
    b = create_monster(page, DRONE)
    # item
    hi = {**WEAPON, 'name': HOSTILE, 'description': HOSTILE2,
          'weapon': {**WEAPON['weapon'], 'skill': HOSTILE, 'type': HOSTILE2, 'reminders': [HOSTILE]}}
    tab(page, 'items')
    new_form(page, 'item')
    fill_item(page, hi)
    check('L2-AC9 N4 item card title as text', ntxt(T(page, 'item-card-title')) == HOSTILE, ntxt(T(page, 'item-card-title')))
    check('L2-AC9 N4 item card description and reminder as text', ntxt(T(page, 'item-card-description')) == HOSTILE2
          and ntxt(T(page, 'item-card-reminder')) == HOSTILE and HOSTILE in ntxt(T(page, 'item-card-line2')),
          [ntxt(T(page, 'item-card-description')), ntxt(T(page, 'item-card-reminder'))])
    check('L2-AC9 N4 reminder chip as text', HOSTILE in ntxt(page.locator('[data-testid="item-w-rem-chip"]')))
    save(page, 'item')
    check('L2-AC9 N4 item row shows the name as text', row_named(page, 'item', HOSTILE).count() == 1)
    # encounter
    if m and b:
        tab(page, 'encounters')
        new_form(page, 'enc')
        br = page.locator(f'[data-testid="enc-bestiary-row"][data-id="{m["id"]}"]')
        check('L2-AC9 N4 bestiary row shows the name as text', HOSTILE in ntxt(br), ntxt(br))
        fill(T(page, 'enc-search'), '<img')
        vis = [e.get_attribute('data-id') for e in page.locator('[data-testid="enc-bestiary-row"]').all() if e.is_visible()]
        check('L2-AC9 N4 searching for markup text is a plain text match', vis == [m['id']], vis)
        fill(T(page, 'enc-search'), '')
        fill(T(page, 'enc-name'), HOSTILE)
        fill(T(page, 'enc-notes'), HOSTILE2)
        T(page, 'enc-threat-weak').first.click()
        bestiary_add(page, m['id'])
        check('L2-AC9 N4 encounter entry shows the name as text', HOSTILE in ntxt(entry(page, m['id'])), ntxt(entry(page, m['id'])))
        save(page, 'enc')
        check('L2-AC9 N4 encounter row shows the name as text', row_named(page, 'enc', HOSTILE).count() == 1)
    # loot
    build_loot(page, name=HOSTILE, entries=((HOSTILE, 1), (HOSTILE2, 1)))
    set_rng(page, [0.0])
    T(page, 'loot-roll').first.click()
    check('L2-AC9 N4 loot result shows the entry as text', ntxt(T(page, 'loot-result')) == HOSTILE, ntxt(T(page, 'loot-result')))
    save(page, 'loot')
    check('L2-AC9 N4 loot row shows the name as text', row_named(page, 'loot', HOSTILE).count() == 1)
    page.evaluate('window.__dccLibrary.setRng(null)')
    check('L2-AC9 N4 nothing injected on any form', injected(page) == 0, injected(page))
    # reload: every list rendered from storage
    page.reload()
    wait_ready(page)
    for name, p in VIEWS.items():
        tab(page, name)
        if p != 'loot':
            if rows(page, p).count():
                row_named(page, p, HOSTILE).first.click()
        check(f'L2-AC9 N4 after reload, the {name} view shows the hostile text as text and injects nothing',
              HOSTILE in all_text(page) and injected(page) == 0, injected(page))
    check('L2-AC9 N4 window.__pwned stays undefined', page.evaluate('window.__pwned === undefined'))


# ------------------------------------------------------------------ Q2-AC1 Q2-AC3 monster descriptions (GM only)
# Written from docs/SPEC.md "Workstream Q" before the page. Invented text only. Readings:
#   RQ1  the hint "Only you see this. Players never do." is visible in the monster form with the textarea;
#   RQ2  the 2,000-character cap: the textarea stops at 2,000 (maxlength) or Save is disabled with a reason;
#   RQ3  "a monster whose code would pass 8 KiB has no code; the page says so": mon-share is not offered (hidden or
#        disabled) and the form says so in words matching too long / too big / too large / 8 KiB / no share code.
Q_DESC = 'Rattles when it walks.\nHides in the vents on Floor 2.\n\nWeak to a firm kick.'
Q_HOSTILE = HOSTILE + '\n' + HOSTILE2
WS_OK = ('pre-wrap', 'break-spaces')
TOO_BIG = re.compile(r'too (long|big|large)|8\s*KiB|no share code|can.t be shared|cannot be shared', re.I)


def q_desc_el(page):
    return T(page, 'mon-preview-description')


def q_open_monster(page, name):
    tab(page, 'monsters')
    row_named(page, 'mon', name).first.click()
    wait_until(page, lambda: val(T(page, 'mon-name')) == name)


def t_description(page):
    reset(page)
    tab(page, 'monsters')
    new_form(page, 'mon')
    d = T(page, 'mon-description')
    check('Q2-AC1 the monster form has a description textarea (mon-description)', shown(d)
          and d.first.evaluate('e => e.tagName') == 'TEXTAREA', d.count())
    view = ntxt(T(page, 'view-monsters'))
    check('Q2-AC1 the form has a "Description" section', 'Description' in view, view[:300])
    check('Q2-AC1 RQ1 the hint says "Only you see this. Players never do."', 'Only you see this. Players never do.' in view, view[:600])
    fill_monster(page, MOB)
    check('Q2-AC1 an empty description: no mon-preview-description in the preview', q_desc_el(page).count() == 0,
          ntxt(q_desc_el(page)))
    # line breaks kept, live preview
    fill(d, Q_DESC)
    wait_until(page, lambda: shown(q_desc_el(page)))
    raw = txt(q_desc_el(page))
    check('Q2-AC1 the preview shows the description (mon-preview-description)', shown(q_desc_el(page)) and 'Rattles when it walks.' in raw, raw)
    check('Q2-AC1 line breaks are kept in the preview', 'Rattles when it walks.\nHides in the vents on Floor 2.' in raw
          and 'Weak to a firm kick.' in raw, repr(raw))
    ws = q_desc_el(page).first.evaluate('e => getComputedStyle(e).whiteSpace') if q_desc_el(page).count() else None
    check('Q2-AC1 the preview description uses white-space: pre-wrap', ws in WS_OK, ws)
    check('Q2-AC1 the preview description sits inside the preview card', page.locator(
        '[data-testid="mon-preview"] [data-testid="mon-preview-description"]').count() == 1)
    fam = q_desc_el(page).first.evaluate('e => getComputedStyle(e).fontFamily') if q_desc_el(page).count() else ''
    check('Q2-AC3 the description uses the house type (Barlow or Bungee)', 'Barlow' in fam or 'Bungee' in fam, fam)
    # save, trimmed
    fill(d, '  ' + Q_DESC + '  \n')
    row = save(page, 'mon')
    check('Q2-AC1 Save stores the description trimmed, line breaks kept', row is not None
          and row['value'].get('description') == Q_DESC, row and row['value'].get('description'))
    check('Q2-AC1 the stored record passes DCCLibrary.validateMonster', row is not None
          and page.evaluate('v => DCCLibrary.validateMonster(v).ok', row['value']))
    # reload and open it again
    page.reload()
    wait_ready(page)
    q_open_monster(page, 'Test Mob')
    check('Q2-AC1 after a reload the textarea holds the description', val(T(page, 'mon-description')) == Q_DESC,
          repr(val(T(page, 'mon-description'))))
    check('Q2-AC1 after a reload the preview shows it with its line breaks',
          'Rattles when it walks.\nHides in the vents on Floor 2.' in txt(q_desc_el(page)), repr(txt(q_desc_el(page))))
    # share code carries it (Q1-AC3 on the page)
    code = share_code(page, 'mon')
    dec = page.evaluate('c => DCCLibrary.decode(c)', code) if code else {}
    check('Q2-AC1 Q1-AC3 the share code carries the description', dec.get('ok') and dec['value'].get('description') == Q_DESC, dec)
    new_form(page, 'mon')
    check('Q2-AC1 a new form starts with an empty description and no preview description',
          val(T(page, 'mon-description')) == '' and q_desc_el(page).count() == 0, val(T(page, 'mon-description')))
    if code:
        do_import(page, 'mon', code)
        check('Q2-AC1 importing the code fills the description', val(T(page, 'mon-description')) == Q_DESC,
              repr(val(T(page, 'mon-description'))))
    # clearing it removes the preview element and stores ''
    q_open_monster(page, 'Test Mob')
    fill(T(page, 'mon-description'), '')
    check('Q2-AC1 clearing the description removes mon-preview-description', wait_until(page, lambda: q_desc_el(page).count() == 0))
    fill(T(page, 'mon-description'), '   \n  ')
    check('Q2-AC1 a description of only spaces shows no mon-preview-description', wait_until(page, lambda: not shown(q_desc_el(page))))
    r2 = save(page, 'mon')
    check('Q2-AC1 the cleared description is stored as ""', r2 is not None and r2['value'].get('description') == '',
          r2 and r2['value'].get('description'))
    # RQ2 the cap
    fill(T(page, 'mon-description'), 'd' * 2001)
    held = val(T(page, 'mon-description')) or ''
    check('Q2-AC1 RQ2 a description over 2,000 characters cannot be saved (maxlength 2,000, or Save disabled)',
          len(held) <= 2000 or (disabled(T(page, 'mon-save')) and shown(T(page, 'mon-invalid'))), [len(held), ntxt(T(page, 'mon-invalid'))])
    fill(T(page, 'mon-description'), 'd' * 2000)
    check('Q2-AC1 a 2,000-character description can be saved', not disabled(T(page, 'mon-save')), ntxt(T(page, 'mon-invalid')))
    # RQ3 too big for a share code
    fill(T(page, 'mon-description'), '€' * 2000)
    big = save(page, 'mon')
    check('Q2-AC1 a monster with 2,000 three-byte characters saves (the record is valid)', big is not None
          and len((big['value'].get('description') or '')) == 2000)
    too = page.evaluate("v => DCCLibrary.encode('monster', v)", big['value']) if big else 'x'
    check('Q2-AC1 (sanity) its share code would pass 8 KiB: encode gives no code', too is None, (too or '')[:20])
    no_btn = not shown(T(page, 'mon-share')) or disabled(T(page, 'mon-share'))
    msg = ntxt(T(page, 'view-monsters'))
    check('Q2-AC1 RQ3 a monster too big for a share code has no share button', no_btn, shown(T(page, 'mon-share')))
    check('Q2-AC1 RQ3 the page says it is too big to share', bool(TOO_BIG.search(msg)), msg[-400:])
    # N1: a long unbroken word does not scroll the page sideways
    fill(T(page, 'mon-description'), 'Brass' * 60 + '\nshort line')
    check('Q2-AC3 N1 a long unbroken description line causes no sideways scroll', no_hscroll(page),
          page.evaluate('() => document.documentElement.scrollWidth'))


def t_description_hostile(page):
    reset(page)
    tab(page, 'monsters')
    new_form(page, 'mon')
    fill_monster(page, {**MOB, 'name': 'Brass Drone'})
    fill(T(page, 'mon-description'), Q_HOSTILE)
    raw = txt(q_desc_el(page))
    check('Q2-AC3 N4 a description with markup shows in the preview as text', HOSTILE in raw and HOSTILE2 in raw, raw)
    check('Q2-AC3 N4 its line break is kept', HOSTILE + '\n' + HOSTILE2 in raw, repr(raw))
    check('Q2-AC3 N4 nothing injected by the description preview', injected(page) == 0, injected(page))
    m = save(page, 'mon')
    check('Q2-AC3 the hostile description is stored as typed', m is not None and m['value'].get('description') == Q_HOSTILE,
          m and m['value'].get('description'))
    page.reload()
    wait_ready(page)
    q_open_monster(page, 'Brass Drone')
    check('Q2-AC3 N4 after a reload the description still shows as text and injects nothing',
          HOSTILE in txt(q_desc_el(page)) and injected(page) == 0 and page.evaluate('window.__pwned === undefined'),
          [txt(q_desc_el(page)), injected(page)])


def t_description_look(browser, vp):
    """Q2-AC3: the form with a description, in light and dark: 44 px, labelled, axe clean, no sideways scroll."""
    for scheme in ('light', 'dark'):
        ctx, p = new_page(browser, vp, None, f'q-{scheme}', scheme=scheme)
        try:
            p.goto(URL)
            wait_ready(p)
            tab(p, 'monsters')
            new_form(p, 'mon')
            fill_monster(p, MOB)
            fill(T(p, 'mon-description'), Q_DESC)
            wait_until(p, lambda: shown(T(p, 'mon-preview-description')))
            o = p.evaluate(A11Y_JS)
            small = [x for x in o['small'] if x.startswith('mon-description')]
            check(f'Q2-AC3 N2 the description textarea is at least 44 px ({scheme})', not small and shown(T(p, 'mon-description')), small)
            check(f'Q2-AC3 N2 the description textarea is labelled ({scheme})', 'mon-description' not in o['unlabeled'], o['unlabeled'])
            lab = T(p, 'mon-description').first.evaluate("""e => (e.labels && [...e.labels].map(l => l.textContent).join(' '))
                || e.getAttribute('aria-label') || ''""")
            check(f'Q2-AC3 the textarea\'s label names it Description ({scheme})', 'Description' in (lab or ''), lab)
            check(f'Q2-AC3 N1 no sideways scroll with a description ({scheme})', no_hscroll(p))
            p.screenshot(path=f'{SHOTS}/monster-description-{vp[0]}-{scheme}.png', full_page=True)
            if AXE:
                inject_axe(p, AXE)
                v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                    return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                      .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
                check(f'Q2-AC3 N2 axe: the monster form with a description ({scheme}) has no serious or critical violations', not v,
                      '; '.join(v)[:700])
        finally:
            ctx.close()


# ------------------------------------------------------------------ N1 N2 N3: look, a11y, axe
A11Y_JS = """() => { const out = {small: [], unlabeled: []};
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const name = e => (e.getAttribute('aria-label') || '').trim() ||
    (e.getAttribute('aria-labelledby') || '').split(' ').map(i => (document.getElementById(i) || {}).textContent || '').join('').trim() ||
    (e.labels && [...e.labels].map(l => l.textContent).join('').trim()) || (e.closest('label') || {}).textContent?.trim() ||
    (e.tagName === 'BUTTON' || e.tagName === 'A' ? e.textContent.trim() : '') || (e.getAttribute('title') || '').trim() || (e.getAttribute('placeholder') || '').trim();
  for (const e of document.querySelectorAll('button, [role=button], a[href], input:not([type=hidden]), select, textarea, [role=tab], [role=switch]')) {
    if (!vis(e)) continue;
    const r = e.getBoundingClientRect(); const id = e.dataset.testid || e.id || e.outerHTML.slice(0, 60);
    if (!e.matches('input[type=checkbox], input[type=radio]') && (r.width < 43.5 || r.height < 43.5)) out.small.push(`${id} ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (!name(e)) out.unlabeled.push(id);
  } return out; }"""


def open_forms(page, name):
    """Show the view with a full form: the first saved record open, else a new form."""
    tab(page, name)
    p = VIEWS[name]
    if rows(page, p).count():
        rows(page, p).first.click()
    else:
        new_form(page, p)


def t_a11y(page):
    """N2 tap targets and labels on every view with a full form, visible focus; N3 type; N1 no sideways scroll."""
    reset(page)
    populate(page)
    small, unlabeled = [], []
    for name in VIEWS:
        open_forms(page, name)
        if name == 'monsters':
            T(page, 'mon-delete').first.click()  # the confirm button too
        if name == 'items':
            T(page, 'item-kind-weapon').first.click()
        o = page.evaluate(A11Y_JS)
        small += [f'{name}: {x}' for x in o['small']]
        unlabeled += [f'{name}: {x}' for x in o['unlabeled']]
        if name == 'monsters':
            T(page, 'mon-delete-cancel').first.click()  # Z4-AC1: the confirm is a modal pop-up now; close it
        check(f'N1 L2-AC9 {name} view has no sideways scroll', no_hscroll(page), page.evaluate('() => document.documentElement.scrollWidth'))
    check('N2 L2-AC9 every visible tap target (buttons, inputs, selects, tabs) is at least 44 px', not small, '; '.join(small[:25]))
    check('N2 every control is labelled', not unlabeled, '; '.join(unlabeled[:25]))
    tab(page, 'monsters')
    page.mouse.click(1, 1)
    page.keyboard.press('Tab')
    page.keyboard.press('Tab')
    f = page.evaluate("""() => { const e = document.activeElement; if (!e || e === document.body) return null;
        const s = getComputedStyle(e); return {id: e.dataset.testid || e.tagName, o: s.outlineStyle, ow: s.outlineWidth, b: s.boxShadow}; }""")
    check('N2 keyboard focus is visible', f is not None and ((f['o'] != 'none' and f['ow'] != '0px') or f['b'] != 'none'), f)
    fonts = page.evaluate("""() => [getComputedStyle(document.querySelector('[data-testid="lib-title"]')).fontFamily, getComputedStyle(document.body).fontFamily]""")
    check('N3 Bungee title and Barlow body', 'Bungee' in fonts[0] and 'Barlow' in fonts[1], fonts)


AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
try:
    import axe_playwright_python as _axe_pkg
    AXE_PATHS.append(os.path.join(os.path.dirname(_axe_pkg.__file__), 'axe.min.js'))
except ImportError:
    pass
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)


def t_themes(browser, vp):
    """N1: light and dark screenshots of every view at this size, no sideways scroll, dark differs from light;
    N2: axe-core on every view in both modes (serious or critical violations fail, colour contrast included)."""
    check('N2 axe-core available (vendor/node_modules/axe-core or pip axe-playwright-python)', AXE is not None, AXE_PATHS)
    bgs = {}
    for scheme in ('light', 'dark'):
        ctx, p = new_page(browser, vp, None, f'{scheme}', scheme=scheme)
        try:
            p.goto(URL)
            wait_ready(p)
            populate(p)
            for name in VIEWS:
                open_forms(p, name)
                if name == 'loot' and not disabled(T(p, 'loot-roll')):
                    set_rng(p, [0.0])
                    T(p, 'loot-roll').first.click()
                p.screenshot(path=f'{SHOTS}/{name}-{vp[0]}-{scheme}.png', full_page=True)
                check(f'N1 {name} ({scheme}) renders with no sideways scroll', no_hscroll(p))
                if AXE:
                    inject_axe(p, AXE)
                    v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                        return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                          .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
                    check(f'N2 L2-AC9 axe: {name} ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
            tab(p, 'monsters')
            new_form(p, 'mon')
            p.screenshot(path=f'{SHOTS}/monsters-empty-form-{vp[0]}-{scheme}.png', full_page=True)
            bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        finally:
            ctx.close()
    check('N1 light and dark modes differ', bgs.get('light') != bgs.get('dark'), bgs)


# ------------------------------------------------------------------ L2-AC1 served page (E1 headers, CSP)
def t_served_static(page):
    """L2-AC1: the served page is under the E1 headers; its HTML has no inline script or style."""
    r = page.request.get(URL)
    check('L2-AC1 /library/ is served (200)', r.status == 200, r.status)
    csp = r.headers.get('content-security-policy', '')
    check('L2-AC1 served with the E1 CSP (script-src self, Trusted Types required)', "script-src 'self'" in csp
          and "require-trusted-types-for 'script'" in csp, csp)
    html = r.text()
    inline = re.findall(r'<script\b(?![^>]*\bsrc=)[^>]*>', html, flags=re.I)
    check('L2-AC1 no inline <script> in the served page', not inline, inline[:3])
    check('L2-AC1 no <style> element in the served page', re.search(r'<style\b', html, flags=re.I) is None)
    check('L2-AC1 no style="" attribute in the served page', re.search(r'\sstyle\s*=', html, flags=re.I) is None,
          re.findall(r'.{30}\sstyle\s*=.{30}', html)[:3])
    check('L2-AC1 no on*="" handler attribute in the served page', re.search(r'\son[a-z]+\s*=', html, flags=re.I) is None,
          re.findall(r'.{20}\son[a-z]+\s*=.{20}', html)[:3])
    srcs = page.evaluate('() => [...document.scripts].map(s => s.src ? new URL(s.src).pathname : "(inline)")')
    check('L2-AC10 the page loads page.js and stores.js from /library/ (paths the coverage maps)',
          all(any(s.endswith(k) for s in srcs) for k in LIB_SERVED), srcs)


def coverage_checks():
    """L2-AC10: page.js and stores.js >= 80% of lines from this suite (served mode, Chromium V8)."""
    v8cov.snapshot_all()
    for served, src in LIB_SERVED.items():
        path = os.path.join(ROOT, src)
        copy = os.path.join(v8cov.SITE, served.lstrip('/'))
        if not os.path.exists(path) or not os.path.exists(copy):
            check(f'L2-AC10 {src} exists and is served at {served}', False, [os.path.exists(path), os.path.exists(copy)])
            continue
        text = open(path, encoding='utf-8').read()
        same = open(copy, encoding='utf-8').read() == text
        code = set(v8cov.executable_lines(text))
        hit = code & v8cov._covered.get(src, set())
        pct = 100.0 * len(hit) / len(code) if code else 100.0
        check(f'L2-AC10 {src}: served copy matches the source', same)
        check(f'L2-AC10 {src}: page-script coverage {pct:.1f}% of {len(code)} lines is at least 80%', pct >= 80.0,
              sorted(code - hit)[:40])


# ------------------------------------------------------------------ main
def main():
    global VW
    print(f'# test_library.py {mode_label() if SERVED else "page " + PAGE}', flush=True)
    if SERVED:
        v8cov.reset()  # served mode collects V8 page-script coverage (review-F4 decision 7)
    if not SERVED and not os.path.exists(PAGE):
        check('build: library page exists (dist/library.html; run node build.mjs)', False, PAGE)
    else:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ready = True
            for vp in VIEWPORTS:
                if not ready:
                    break
                VW = str(vp[0])
                ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
                ctx.set_default_timeout(TIMEOUT)
                setup(ctx)
                outside = []
                ctx.on('request', lambda r: (not is_local(r.url)) and outside.append(r.url))
                page = ctx.new_page()
                watch(page, f'main@{vp[0]}')
                resp = page.goto(URL)
                try:
                    wait_ready(page)
                except Exception as e:  # noqa: BLE001
                    ready = False
                    check('build: the library page loads and shows lib-title', False,
                          f'{URL} status {resp.status if resp else None}: {str(e).splitlines()[0]}')
                    ctx.close()
                    break
                if SERVED:
                    section('L2-AC1', t_served_static, page)
                section('L2-AC6', t_empty, page)
                section('L2-AC2', t_monster, page)
                section('L2-AC3', t_items, page)
                section('L2-AC4', t_encounters, page)
                section('L2-AC5', t_loot, page)
                section('L2-AC7', t_share, page)
                section('L2-AC8', t_local_store, page)
                section('L2-AC9', t_hostile, page)
                section('N2', t_a11y, page)
                section('Q2-AC1', t_description, page)
                section('Q2-AC3', t_description_hostile, page)
                hosts = sorted({re.sub(r'^\w+://([^/]+).*$', r'\1', u) for u in outside})
                if SERVED:
                    check('N7 F1-AC4 the served page requests nothing from another origin', not hosts, hosts)
                else:
                    check('N7 the page requests nothing outside except Google Fonts',
                          all(h in ('fonts.googleapis.com', 'fonts.gstatic.com') for h in hosts), hosts)
                ctx.close()
                section('L2-AC8 blocked', t_blocked, browser, vp)
                section('M4-AC5', t_start_fight, browser, vp)
                if SERVED:
                    section('L2-AC8 api', t_api_store, browser, vp)
                section('N1', t_themes, browser, vp)
                section('Q2-AC3 look', t_description_look, browser, vp)
            browser.close()
        VW = ''
        if ready:
            check('N8 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
            served_checks(check, 'library suite')
            if SERVED:
                check('L2-AC1 zero securitypolicyviolation events across the run (Trusted Types, no inline script or style)',
                      not common.CSP_VIOLATIONS, common.CSP_VIOLATIONS[:10])
                section('L2-AC10', coverage_checks)
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_library.json', 'w') as f:
        json.dump({'suite': 'test_library', 'page': PAGE, 'mode': mode_label(), 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
