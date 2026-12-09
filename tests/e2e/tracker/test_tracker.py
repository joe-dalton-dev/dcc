#!/usr/bin/env python3
"""Browser tests for the Party Tracker stage 1 (SPEC workstream B, B1-B20, N1, N2, N4, N5, N6, N8).

Usage: python3 tests/e2e/tracker/test_tracker.py [dist/tracker.html]
Env:   DCC_SEED (default 20261209; dice are driven by window.__dccTracker.setRng, the seed only labels the run)
Writes reports/test_tracker.json ({"suite","passed","failed"}) and screenshots in reports/tracker-shots/.
Every check id starts with the AC id it covers and ends with the viewport width. Exit code 1 if any check failed.

The page is driven only through the data-testids in docs/TRACKER-UI.md, the window.__dccTracker hook and
visible text the spec requires. Expected values are hand-computed from docs/RULES.md and the golden crawlers:
  Rex    (golden 1) STR 5 +2, INT 3 +2, CON 6 +3 (slot 3, health 30), DEX 4 +2, mana 3, AI Favor 1, Warhammer rk 3
  Marcus (golden 2) INT 6 +3, CON 4 +2 (slot 2, health 20), mana 6, Fire Fingers rk 3 (3 mana)
  Sam    (golden 3) STR 6 +3, CON 2 +1 (slot 1), DEX 3 +2, Dodge 2 (Evade +4), Handgun rk 3, Tuba Swing (custom), mana 5
  Whiskers (golden 4, animal, AI Favor 0), Dana (golden 5) Pugilism "AI Favor 2 if no Damage Effect"
"""
import sys, os, re, json, base64, subprocess, time, traceback, copy

ROOT = '/home/claude/dcc'
sys.path.insert(0, ROOT + '/tests/support')
from common import setup  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/tracker.html'
URL = 'file://' + PAGE
SEED = int(os.environ.get('DCC_SEED', '20261209'))
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/tracker-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
MINUS = '\u2212'

GOLDEN = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
GOLD = {c['id']: c for c in GOLDEN}
NAME = {c['id']: c['draft']['n'] for c in GOLDEN}  # 1 Rex, 2 Marcus, 3 Sam, 4 Whiskers, 5 Dana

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


def watch(page, tag):
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    page.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and ERRORS.append(f'{tag} console: {m.text}'))


def make_codes():
    """DCC5 codes for the golden drafts and a few variants, made by the shared rules module (DCCRules.encode)."""
    drafts = {str(c['id']): c['draft'] for c in GOLDEN}
    hostile = copy.deepcopy(GOLD[1]['draft'])
    hostile['n'] = '<img src=x onerror="window.__xss=1">Rex'
    hostile['no'] = '6660666'
    drafts['hostile'] = hostile
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(drafts),
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


CODES = make_codes()
OLD_CODE = 'DCC3.' + base64.b64encode(json.dumps({'n': 'Rosa', 'no': '7710244'}).encode()).decode()


# ------------------------------------------------------------------ page helpers
def T(page, tid):
    return page.get_by_test_id(tid)


def M(page, tid, name):
    """A (many) element picked by data-name."""
    return page.locator(f'[data-testid="{tid}"][data-name="{name}"]')


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def txt(loc):
    return loc.first.inner_text().strip() if loc.count() else ''


def num(s):
    m = re.search(r'[-\u2212]?\d+', s or '')
    return int(m.group(0).replace(MINUS, '-')) if m else None


def pressed(loc):
    return loc.first.get_attribute('aria-pressed') == 'true'


def toggle(loc, on):
    if pressed(loc) != on:
        loc.first.click()


def fill(loc, v):
    """Type a value like a user and commit it (input event, then blur fires change)."""
    loc.first.fill(str(v))
    loc.first.evaluate('e => e.blur()')


def cur(page):
    return page.evaluate('window.__dccTracker.current()')


def recs(page):
    return page.evaluate('window.__dccTracker.records()')


def skill(rec, name):
    return next((s for s in rec['skills'] if s['n'] == name), None)


def reminder_names(rec):
    return [r.get('t') for r in rec['state'].get('reminders', [])]


def set_rng(page, faces, tail=0.5):
    """Dice in order: faces = [(face, sides), ...] as midpoints, then `tail` for every later die."""
    vals = [(f - 0.5) / s for f, s in faces]
    page.evaluate("""([vals, tail]) => { let i = 0;
        window.__dccTracker.setRng(() => i < vals.length ? vals[i++] : tail); }""", [vals, tail])


def d20s(*faces):
    return [(f, 20) for f in faces]


def tab(page, name):
    t = T(page, f'tab-{name}')
    if t.first.get_attribute('aria-selected') != 'true':
        t.first.click()


def reset(page):
    # clear, and stop any save-on-unload from writing it back before the reload
    page.evaluate('() => { try { localStorage.clear(); Storage.prototype.setItem = function () {}; } catch (e) {} }')
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')


def import_codes(page, codes, dup='replace', cw=('1d6', 'STR')):
    tab(page, 'party')
    text = '\n'.join(codes)
    if len(text) > 100_000:  # Playwright's fill is too slow for megabytes; set it like a paste
        T(page, 'import-code').first.evaluate('(e, v) => { e.value = v; e.dispatchEvent(new Event("input", {bubbles: true})); '
                                              'e.dispatchEvent(new Event("change", {bubbles: true})); }', text)
    else:
        fill(T(page, 'import-code'), text)
    T(page, 'import-add').click()
    for _ in range(30):
        if shown(T(page, 'dup-prompt')):
            T(page, 'dup-replace' if dup == 'replace' else 'dup-keep').click()
            continue
        if shown(T(page, 'cw-prompt')):
            if cw:
                T(page, f'cw-die-{cw[0]}').click()
                T(page, f'cw-stat-{cw[1]}').click()
            T(page, 'cw-confirm').click()
            continue
        break
    return txt(T(page, 'import-msg'))


def fresh(page, ids):
    reset(page)
    import_codes(page, [CODES[str(i)] for i in ids])


def select(page, name):
    tab(page, 'party')
    page.locator('[data-testid="party-row"]').filter(has_text=f'Crawler {name}').first.click()
    tab(page, 'status')


def pick(page, kind, name=None):
    tab(page, 'roll')
    if shown(T(page, 'roll-done')):
        T(page, 'roll-done').click()
    T(page, f'roll-kind-{kind}').click()
    if name:
        M(page, 'roll-option', name).first.click()


def setup_roll(page, adv=False, dis=False, mod=0, target=None, typed=False):
    toggle(T(page, 'roll-adv'), adv)
    toggle(T(page, 'roll-dis'), dis)
    fill(T(page, 'roll-mod'), mod)
    fill(T(page, 'roll-target'), '' if target is None else target)
    T(page, 'dice-typed' if typed else 'dice-app').click()


def roll(page, faces=(), tail=0.5, **kw):
    setup_roll(page, **kw)
    set_rng(page, list(faces), tail)
    T(page, 'roll-go').click()
    return num(txt(T(page, 'result-total')))


def done(page):
    if shown(T(page, 'roll-done')):
        T(page, 'roll-done').click()


def edit(page, tid, v):
    tab(page, 'edit')
    fill(T(page, tid), v)


def open_damage(page, amount, dr=None, mode='normal', evade='none', area=False):
    close_sheet(page)
    tab(page, 'status')
    T(page, 'open-damage').click()
    fill(T(page, 'dmg-amount'), amount)
    if dr is not None:
        fill(T(page, 'dmg-dr'), dr)
    T(page, f'dmg-mode-{mode}').click()
    T(page, f'evade-{evade}').click()
    toggle(T(page, 'dmg-area'), area)
    return txt(T(page, 'dmg-working'))


def take(page, amount, **kw):
    w = open_damage(page, amount, **kw)
    T(page, 'dmg-apply').click()
    return w


def open_heal(page):
    close_sheet(page)
    tab(page, 'status')
    T(page, 'open-heal').click()


def close_sheet(page):
    if shown(T(page, 'sheet-close')):
        T(page, 'sheet-close').click()


def add_reminder(page, kind):
    tab(page, 'status')
    T(page, 'reminder-add-kind').select_option(kind)
    T(page, 'reminder-add').click()


def no_hscroll(page):
    return page.evaluate('() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')


# ------------------------------------------------------------------ scenarios
def t_import(page):
    reset(page)
    check('B1-AC4 empty party shows party-empty', shown(T(page, 'party-empty')))
    msg = import_codes(page, [CODES[str(i)] for i in range(1, 6)], cw=('1d8', 'STR'))
    check('B1-AC1 five golden codes added', len(recs(page)) == 5 and T(page, 'party-row').count() == 5,
          f'{len(recs(page))} records, msg {msg!r}')
    check('B1-AC1 import message says Added', 'Added' in msg and T(page, 'import-msg').first.get_attribute('data-kind') == 'ok', msg)
    # derived values equal the builder's (golden expected values, computed by hand from RULES.md)
    for c in GOLDEN:
        e = c['expected']
        r = next((x for x in recs(page) if x['identity']['name'] == c['draft']['n']), None)
        if not check(f'B1-AC1 golden {c["id"]} on the device', r is not None):
            continue
        d = page.evaluate('r => window.DCCPlay.derive(r)', r)
        got = {'slotValue': d['slotValue'], 'health': d['health'], 'maxMana': d['maxMana'], 'evadeBonus': d['evadeBonus'], 'dodge': d['dodge']}
        want = {k: e['derived'][k] for k in got}
        check(f'B1-AC1 golden {c["id"]} derived values match the builder', got == want, f'{got} vs {want}')
        check(f'B1-AC1 golden {c["id"]} skills and ranks match the builder',
              [s['n'] for s in r['skills']] == e['skills'], [s['n'] for s in r['skills']])
        check(f'B1-AC1 golden {c["id"]} stats match', all(r['stats'][s]['base'] == e['stats'][s] and r['stats'][s]['enh'] == e['stats'][s] for s in e['stats']), r['stats'])
        check(f'B1-AC1 golden {c["id"]} starts full', r['state']['slotsLost'] == 0 and r['state']['mana'] == e['derived']['maxMana']
              and r['state']['aiFavor'] == e['derived']['aiFavor'] and r['state']['level'] == 1 and r['state']['floor'] == 1, r['state'])
    # Status of Rex shows the builder values
    select(page, 'Rex')
    check('B1-AC1 Rex status health 30/30', txt(T(page, 'health-now')) == '30/30', txt(T(page, 'health-now')))
    check('B1-AC1 Rex status mana 3/3', txt(T(page, 'mana-now')) == '3/3', txt(T(page, 'mana-now')))
    check('B1-AC1 Rex Evade d20 +2', txt(T(page, 'evade-value')) == 'd20 +2', txt(T(page, 'evade-value')))
    wh = txt(M(page, 'attack-row', 'Warhammer'))
    check('B1-AC1 Rex Warhammer line d20 +5 · 1d10 + 1d2 + 2', 'd20 +5' in wh and '1d10 + 1d2 + 2' in wh, wh)
    select(page, 'Sam')
    ev, det = txt(T(page, 'evade-value')), txt(T(page, 'evade-detail'))
    check('B1-AC1 B13-AC1 Sam Evade includes Dodge 2: d20 +4', ev == 'd20 +4' and 'Dodge 2' in det, f'{ev} / {det}')

    # B1-AC2: old, damaged, unknown codes; all-or-nothing
    before = recs(page)
    STORE = "() => JSON.stringify(Object.entries(localStorage).filter(([k]) => !k.endsWith('.ui')).sort())"
    store_before = page.evaluate(STORE)
    msg = import_codes(page, [OLD_CODE])
    k = T(page, 'import-msg').first.get_attribute('data-kind')
    check('B1-AC2 old DCC3 code refused with reason "old"', k == 'error' and 'old' in msg, msg)
    msg = import_codes(page, ['DCC5.@@@@not-base64'])
    check('B1-AC2 damaged code refused with reason "damaged"', 'damaged' in msg, msg)
    msg = import_codes(page, ['hello'])
    check('B1-AC2 unknown text refused: not a crawler code', 'not a crawler code' in msg, msg)
    hostile_ok = CODES['hostile']
    msg = import_codes(page, [hostile_ok, OLD_CODE])
    check('B1-AC2 a good code with a bad one: nothing added', len(recs(page)) == 5, f'{len(recs(page))} records; {msg}')
    check('B1-AC2 nothing else on the device changes', recs(page) == before and
          page.evaluate(STORE) == store_before)

    # B1-AC4: party list switches; duplicate asks Replace or Keep
    rows = page.locator('[data-testid="party-row"]')
    tab(page, 'party')
    rows.filter(has_text='Crawler Marcus').first.click()
    check('B1-AC4 tapping a party row selects it', cur(page)['identity']['name'] == 'Marcus' and txt(T(page, 'app-title')).find('Marcus') >= 0,
          txt(T(page, 'app-title')))
    tab(page, 'party')
    check('B1-AC4 selected row has aria-current',
          rows.filter(has_text='Crawler Marcus').first.get_attribute('aria-current') == 'true')
    select(page, 'Rex')
    take(page, 9, dr=0)  # 3 slots
    rex = cur(page)
    tab(page, 'party')
    fill(T(page, 'import-code'), CODES['1'])
    T(page, 'import-add').click()
    p = txt(T(page, 'dup-prompt'))
    check('B1-AC4 duplicate code asks: "Rex is already here"', 'Rex is already here' in p, p)
    T(page, 'dup-keep').click()
    r2 = next(x for x in recs(page) if x['identity']['name'] == 'Rex')
    check('B1-AC4 Keep leaves the existing crawler unchanged, no duplicate', len(recs(page)) == 5 and r2['state'] == rex['state'])
    import_codes(page, [CODES['1']], dup='replace')
    r3 = next(x for x in recs(page) if x['identity']['name'] == 'Rex')
    check('B1-AC4 Replace resets Rex to the code, same id, no duplicate',
          len(recs(page)) == 5 and r3['id'] == rex['id'] and r3['state']['slotsLost'] == 0, r3['state'])

    # B1-AC3: the tracker owns the crawler (rank edits without the builder)
    select(page, 'Rex')
    tab(page, 'edit')
    M(page, 'edit-skill', 'Warhammer').locator('[data-testid="edit-skill-plus"]').first.click()
    check('B1-AC3 rank edited in the tracker (Warhammer 3 → 4)', skill(cur(page), 'Warhammer')['rk'] == 4, skill(cur(page), 'Warhammer'))
    tab(page, 'status')
    check('B1-AC3 attack line follows the new rank (d20 +6)', 'd20 +6' in txt(M(page, 'attack-row', 'Warhammer')), txt(M(page, 'attack-row', 'Warhammer')))


def t_status(page):
    fresh(page, [1])
    select(page, 'Rex')
    check('B2-AC1 Level shown', txt(T(page, 'status-level')) == 'Level 1', txt(T(page, 'status-level')))
    check('B2-AC1 Floor shown', txt(T(page, 'status-floor')) == 'Floor 1', txt(T(page, 'status-floor')))
    slots = page.locator('[data-testid="health-slot"]')
    check('B2-AC1 Health Bar has 10 slots', slots.count() == 10, slots.count())
    ok = all('3' in slots.nth(i).inner_text() and f'{(i + 1) * 10}%' in slots.nth(i).inner_text() for i in range(slots.count()))
    check('B2-AC1 B20-AC3 each slot shows its value (3) and its percent', ok, [slots.nth(i).inner_text() for i in range(slots.count())])
    check('B2-AC1 mana current/max', txt(T(page, 'mana-now')) == '3/3')
    check('B2-AC1 Evade, DR, AI Favor shown', txt(T(page, 'evade-value')) == 'd20 +2' and num(txt(T(page, 'dr-value'))) == 0
          and num(txt(T(page, 'ai-value'))) == 1)
    check('B20-AC4 (lead decision) Popularity hidden on Floor 1', T(page, 'pop-row').count() == 0)
    check('B2-AC2 status fits the screen with no sideways scroll', no_hscroll(page))
    edit(page, 'edit-floor', 2)
    tab(page, 'status')
    check('B2-AC1 B20-AC4 Popularity shown from Floor 2', shown(T(page, 'pop-row')) and num(txt(T(page, 'pop-value'))) == 0)
    T(page, 'pop-plus').click()
    T(page, 'pop-plus').click()
    T(page, 'pop-minus').click()
    check('B20-AC4 Popularity plus and minus', cur(page)['state']['popularity'] == 1 and num(txt(T(page, 'pop-value'))) == 1)
    T(page, 'pop-minus').click()
    if T(page, 'pop-minus').first.is_enabled():
        T(page, 'pop-minus').click()
    check('B20-AC4 Popularity never below 0', cur(page)['state']['popularity'] == 0)
    # B19-AC1
    T(page, 'ai-minus').click()
    check('B19-AC1 AI Favor minus', cur(page)['state']['aiFavor'] == 0 and num(txt(T(page, 'ai-value'))) == 0)
    check('B19-AC1 AI Favor minus disabled at 0', T(page, 'ai-minus').first.is_disabled())
    T(page, 'ai-minus').first.click(force=True)
    check('B19-AC1 AI Favor never below 0', cur(page)['state']['aiFavor'] == 0)
    T(page, 'ai-plus').click()
    T(page, 'ai-plus').click()
    check('B19-AC1 AI Favor plus', cur(page)['state']['aiFavor'] == 2)
    # B20-AC3 bands (lead decision: green >= 70%, yellow 40-60%, red 10-30%)
    for lost, band, pct in [(3, 'green', 70), (4, 'yellow', 60), (6, 'yellow', 40), (7, 'red', 30), (9, 'red', 10)]:
        edit(page, 'edit-health', 10 - lost)
        tab(page, 'status')
        b = T(page, 'health-bar').first.get_attribute('data-band')
        hb = txt(T(page, 'health-band'))
        check(f'B20-AC3 {10 - lost}/10 slots is {band}', b == band and f'{pct}%' in hb and band in hb.lower(), f'{b} / {hb}')
    check('B20-AC3 lost slots marked data-on=0',
          page.locator('[data-testid="health-slot"][data-on="0"]').count() == 9 and page.locator('[data-testid="health-slot"][data-on="1"]').count() == 1)


def t_damage(page):
    fresh(page, [1, 2])
    select(page, 'Rex')  # slot 3
    w = take(page, 14, dr=0)
    check('B3-AC2 slot value 3, damage 14, DR 0: 4 slots lost', cur(page)['state']['slotsLost'] == 4, cur(page)['state']['slotsLost'])
    T(page, 'undo').click()
    check('B3-AC5 undo reverses the damage', cur(page)['state']['slotsLost'] == 0)
    w = open_damage(page, 14, dr=2)
    check('B3-AC3 working shows "14 − 2 DR = 12" and "4 slots"', f'14 {MINUS} 2 DR = 12' in w and '4 slots' in w, w)
    check('B3-AC3 apply button names the slots', 'Take 4 slots' in txt(T(page, 'dmg-apply')), txt(T(page, 'dmg-apply')))
    T(page, 'dmg-apply').click()
    check('B3-AC2 slot value 3, damage 14, DR 2: 4 slots lost', cur(page)['state']['slotsLost'] == 4)
    check('B3-AC5 undo label names the change', 'Take' in txt(T(page, 'undo')), txt(T(page, 'undo')))
    select(page, 'Marcus')  # slot 2
    take(page, 1, dr=0)
    check('B3-AC2 slot value 2, damage 1: no slots lost', cur(page)['state']['slotsLost'] == 0)
    # B3-AC1 modes, slot value 2, DR 2, 14 damage (mockup 4a)
    w = open_damage(page, 14, dr=2, mode='resist')
    check('B3-AC1 resist: 12 halved → 6 → 3 slots', '3 slots' in w and '6' in w, w)
    w = open_damage(page, 14, dr=2, mode='vuln')
    check('B3-AC1 vulnerable: 12 doubled → 24 → 12 slots', '24' in w and '12 slots' in w, w)
    w = open_damage(page, 14, dr=2, mode='immune')
    check('B3-AC1 immune: 0 slots', '0 slots' in w, w)
    w = open_damage(page, 1, dr=2, mode='normal')
    check('B3-AC1 DR larger than damage: 0 slots', '0 slots' in w, w)
    w = open_damage(page, 7, dr=0, mode='normal')
    check('B3-AC1 remainder ignored: 7 at slot value 2 → 3 slots', '3 slots' in w, w)
    T(page, 'dmg-mode-resist').click()
    T(page, 'dmg-apply').click()
    check('B3-AC1 resist applied rounds down: 7 → 3 → 1 slot', cur(page)['state']['slotsLost'] == 1, cur(page)['state']['slotsLost'])
    # B13-AC2 / B13-AC4, Evade before DR (GM ruling), Marcus slot 2, DR 2
    edit(page, 'edit-health', 10)
    w = open_damage(page, 14, dr=2, evade='fail')
    check('B13-AC2 Evade Fail applies the damage entered: 6 slots', '12' in w and '6 slots' in w, w)
    w = open_damage(page, 14, dr=2, evade='major')
    check('B13-AC2 Evade Major Fail: 14 + 1 Floor = 15, − 2 DR = 13 → 6 slots', '14 + 1 Floor = 15' in w and '13' in w and '6 slots' in w, w)
    T(page, 'dmg-apply').click()
    check('B13-AC2 Major Fail notes a Minor Injury', 'Minor Injury' in reminder_names(cur(page)) and shown(M(page, 'reminder', 'Minor Injury')),
          reminder_names(cur(page)))
    edit(page, 'edit-health', 10)
    w = open_damage(page, 14, dr=2, evade='critfail')
    check('B13-AC2 Evade natural 1: 14 × 2 = 28, − 2 DR = 26 → 13 slots', '14 \u00d7 2 = 28' in w and '26' in w and '13 slots' in w, w)
    T(page, 'dmg-apply').click()
    check('B13-AC2 natural 1 notes a Major Injury', 'Major Injury' in reminder_names(cur(page)), reminder_names(cur(page)))
    edit(page, 'edit-health', 10)
    open_damage(page, 14, dr=2, evade='amazing')
    a = txt(T(page, 'dmg-apply'))
    T(page, 'dmg-apply').click()
    check('B13-AC3 Evade Amazing/natural 20 avoids the damage', 'Evaded' in a and cur(page)['state']['slotsLost'] == 0, a)
    open_damage(page, 14, dr=2, evade='success')
    T(page, 'dmg-apply').click()
    check('B13-AC2 Evade Success avoids the damage', cur(page)['state']['slotsLost'] == 0)
    w = open_damage(page, 14, dr=2, evade='success', area=True)
    check('B13-AC4 area attack, Evade success halves: 7 − 2 DR = 5 → 2 slots', '5' in w and '2 slots' in w, w)
    T(page, 'dmg-apply').click()
    check('B13-AC4 area success applied: 2 slots', cur(page)['state']['slotsLost'] == 2, cur(page)['state']['slotsLost'])


def t_dying(page):
    fresh(page, [1])
    select(page, 'Rex')  # CON 6 -> mod 3, slot 3
    w = open_damage(page, 30, dr=0)
    out = txt(T(page, 'dmg-outcome'))
    check('B3-AC4 outcome warns Dying with 3 rounds', 'Dying' in out and '3' in out, out)
    T(page, 'dmg-apply').click()
    check('B3-AC4 at 0 slots: Dying with countdown = CON mod (3)', shown(T(page, 'dying-banner')) and num(txt(T(page, 'dying-count'))) == 3
          and cur(page)['state']['dying'] == 3, cur(page)['state'])
    check('B20-AC3 0 slots while Dying reads "0% · dying"', 'dying' in txt(T(page, 'health-band')).lower(), txt(T(page, 'health-band')))
    T(page, 'dying-tick').click()
    check('B3-AC4 tick lowers the countdown by 1', cur(page)['state']['dying'] == 2 and num(txt(T(page, 'dying-count'))) == 2)
    take(page, 3, dr=0)
    check('B3-AC4 damage while Dying lowers it by 1 more', cur(page)['state']['dying'] == 1, cur(page)['state']['dying'])
    check('B3-AC4 Dying: cant-act shown', shown(T(page, 'cant-act')))
    check('B5-AC5 Dying crawler cannot cast Heal', T(page, 'status-cast-heal').first.is_disabled())
    tab(page, 'roll')
    check('B3-AC4 B18-AC3 Dying crawler cannot roll', shown(T(page, 'roll-blocked-dying')) and
          (T(page, 'roll-go').count() == 0 or T(page, 'roll-go').first.is_disabled()), txt(T(page, 'roll-blocked-dying')))
    check('B3-AC4 roll block says why', "can't roll" in txt(T(page, 'roll-blocked-dying')), txt(T(page, 'roll-blocked-dying')))
    tab(page, 'status')
    T(page, 'dying-tick').click()
    check('B3-AC4 (lead decision) countdown 0 marks dead, GM has the final word', cur(page)['state'].get('dead') is True and shown(T(page, 'dead-banner')),
          cur(page)['state'])
    T(page, 'undo').click()
    check('B3-AC5 undo brings the crawler back from dead', not cur(page)['state'].get('dead') and cur(page)['state']['dying'] == 1)
    open_heal(page)
    fill(T(page, 'heal-amount'), 1)
    T(page, 'heal-apply').click()
    close_sheet(page)
    st = cur(page)['state']
    check('B4-AC1 healing 1 slot ends Dying', st['dying'] is None and st['slotsLost'] == 9 and not shown(T(page, 'dying-banner')), st)


def t_heal_rest(page):
    fresh(page, [2])
    select(page, 'Marcus')  # slot 2, max mana 6
    edit(page, 'edit-health', 5)
    open_heal(page)
    fill(T(page, 'heal-amount'), 3)
    T(page, 'heal-apply').click()
    check('B4-AC1 heal 3 slots: 5 → 8', cur(page)['state']['slotsLost'] == 2)
    open_heal(page)
    fill(T(page, 'heal-amount'), 5)
    T(page, 'heal-apply').click()
    check('B4-AC1 healing never goes over 10 slots', cur(page)['state']['slotsLost'] == 0)
    close_sheet(page)

    def prep(slots, mana):
        edit(page, 'edit-health', slots)
        edit(page, 'edit-mana', mana)
        open_heal(page)

    prep(3, 0)
    T(page, 'rest-hour').click()
    s = cur(page)['state']
    check('B4-AC2 calm hour: +1 slot and +5 mana', s['slotsLost'] == 6 and s['mana'] == 5, s)
    open_heal(page)
    T(page, 'rest-hour').click()
    s = cur(page)['state']
    check('B4-AC2 B4-AC3 calm hour caps mana at max (INT 6)', s['slotsLost'] == 5 and s['mana'] == 6, s)
    close_sheet(page)
    prep(3, 0)
    T(page, 'rest-short').click()
    s = cur(page)['state']
    check('B4-AC2 short rest: +5 slots and half of max mana (3)', s['slotsLost'] == 2 and s['mana'] == 3, s)
    close_sheet(page)
    for kind in ('long', 'day'):
        prep(2, 1)
        T(page, f'rest-{kind}').click()
        s = cur(page)['state']
        check(f'B4-AC2 {kind} rest: full health and mana', s['slotsLost'] == 0 and s['mana'] == 6, s)
        close_sheet(page)
    # injuries cleared by rests (mockup-review decision), with undo
    add_reminder(page, 'Minor Injury')
    add_reminder(page, 'Major Injury')
    open_heal(page)
    T(page, 'rest-short').click()
    close_sheet(page)
    check('B4-AC2 short rest ends a Minor Injury, not a Major', reminder_names(cur(page)) == ['Major Injury'], reminder_names(cur(page)))
    T(page, 'undo').click()
    check('B4-AC2 undo brings back the injury a rest cleared', 'Minor Injury' in reminder_names(cur(page)), reminder_names(cur(page)))
    add_reminder(page, 'Fatigued')
    add_reminder(page, 'Fatigued')
    add_reminder(page, 'Long-Term Minor Injury')
    add_reminder(page, 'Long-Term Major Injury')
    open_heal(page)
    T(page, 'rest-long').click()
    close_sheet(page)
    check('B4-AC2 long rest ends Minor, Major, Long-Term Minor and all Fatigued; not Long-Term Major',
          reminder_names(cur(page)) == ['Long-Term Major Injury'], reminder_names(cur(page)))
    open_heal(page)
    T(page, 'rest-day').click()
    close_sheet(page)
    check('B4-AC2 a full day ends a Long-Term Major Injury', 'Long-Term Major Injury' not in reminder_names(cur(page)), reminder_names(cur(page)))
    # B4-AC3 mana bounds via edit
    edit(page, 'edit-mana', 99)
    check('B4-AC3 mana never over max', cur(page)['state']['mana'] == 6, cur(page)['state']['mana'])
    edit(page, 'edit-mana', -3)
    check('B4-AC3 mana never below 0', cur(page)['state']['mana'] == 0, cur(page)['state']['mana'])
    # B20-AC2 potions
    for tid, add in [('potion-healing', 5), ('potion-good', 6), ('potion-gold', 7), ('potion-supreme', 8), ('potion-severe', 9)]:
        edit(page, 'edit-health', 1)
        open_heal(page)
        T(page, tid).click()
        close_sheet(page)
        check(f'B20-AC2 {tid} heals {add} slots (capped at 10)', 10 - cur(page)['state']['slotsLost'] == min(10, 1 + add), cur(page)['state']['slotsLost'])
    add_reminder(page, 'Minor Injury')
    edit(page, 'edit-health', 1)
    open_heal(page)
    T(page, 'potion-gold').click()
    close_sheet(page)
    check('B20-AC2 Gold Standard mends a Minor Injury', 'Minor Injury' not in reminder_names(cur(page)), reminder_names(cur(page)))
    for tid, start, want in [('potion-mana', 0, 6), ('potion-goodmana', 0, 6), ('mana-full', 1, 6)]:
        edit(page, 'edit-mana', start)
        open_heal(page)
        T(page, tid).click()
        close_sheet(page)
        check(f'B20-AC2 {tid} restores mana to {want}', cur(page)['state']['mana'] == want, cur(page)['state']['mana'])
    edit(page, 'edit-mana', 0)
    open_heal(page)
    fill(T(page, 'mana-amount'), 2)
    T(page, 'mana-restore').click()
    close_sheet(page)
    check('B20-AC2 restore a mana amount', cur(page)['state']['mana'] == 2, cur(page)['state']['mana'])
    open_heal(page)
    fill(T(page, 'mana-amount'), 50)
    T(page, 'mana-restore').click()
    close_sheet(page)
    check('B4-AC3 restored mana capped at max', cur(page)['state']['mana'] == 6, cur(page)['state']['mana'])


def t_mana_heal(page):
    fresh(page, [2])
    select(page, 'Marcus')  # Fire Fingers 3 mana, max 6; to hit d20 + 3 rank + 3 INT
    pick(page, 'spell', 'Fire Fingers')
    check('B5-AC4 cast button names the mana', 'Fire Fingers' in txt(T(page, 'roll-go')) and '3 mana' in txt(T(page, 'roll-go')), txt(T(page, 'roll-go')))
    t = roll(page, d20s(10))
    check('B5-AC1 spell to-hit d20 + rank 3 + INT 3', t == 16, t)
    check('B5-AC4 a spell spends its mana when cast', cur(page)['state']['mana'] == 3, cur(page)['state']['mana'])
    done(page)
    tab(page, 'status')
    T(page, 'undo').click()
    check('B3-AC5 undo reverses a mana spend', cur(page)['state']['mana'] == 6, cur(page)['state']['mana'])
    edit(page, 'edit-mana', 2)
    pick(page, 'spell', 'Fire Fingers')
    b = txt(T(page, 'roll-blocked'))
    check('B5-AC4 short mana blocks the spell with a reason', 'Needs 3 mana' in b and (T(page, 'roll-go').count() == 0 or T(page, 'roll-go').first.is_disabled()), b)
    check('B5-AC4 no mana spent by a blocked cast', cur(page)['state']['mana'] == 2)
    # B5-AC5 Heal: 1 mana, +2 slots, no roll
    edit(page, 'edit-health', 5)
    tab(page, 'status')
    T(page, 'status-cast-heal').click()
    s = cur(page)['state']
    check('B5-AC5 Heal costs 1 mana and restores 2 slots', s['mana'] == 1 and s['slotsLost'] == 3, s)
    check('B7-AC1 Heal is never ticked', not skill(cur(page), 'Heal').get('tick'))
    T(page, 'status-cast-heal').click()
    edit(page, 'edit-mana', 0)
    tab(page, 'status')
    check('B5-AC5 B5-AC4 Heal blocked with 0 mana', T(page, 'status-cast-heal').first.is_disabled())


def t_rolls(page):
    fresh(page, [1])
    select(page, 'Rex')  # Warhammer rank 3, STR +2: to hit +5; damage 1d10 + 1d2 + 2
    pick(page, 'attack', 'Warhammer')
    t = roll(page, d20s(14))
    check('B5-AC1 to-hit = d20 + rank + stat mod (14 + 3 + 2)', t == 19, t)
    w = txt(T(page, 'result-working'))
    check('B5-AC1 working shows the terms', '14' in w and '3 rank' in w and '2 STR' in w, w)
    check('B6-AC3 no target: the GM calls the degree', 'Tap the degree' in txt(T(page, 'result-degree')) and
          not any(pressed(T(page, f'degree-{d}')) for d in ['amazing', 'success', 'near', 'fail', 'major']), txt(T(page, 'result-degree')))
    check('B7-AC1 an attack roll ticks its skill', skill(cur(page), 'Warhammer').get('tick') is True and 'Warhammer' in txt(T(page, 'tick-msg')),
          txt(T(page, 'tick-msg')))
    set_rng(page, [], 0.0)
    T(page, 'degree-success').click()
    check('B5-AC2 damage 1d10 + 1d2 + 2 (all ones): 4', num(txt(T(page, 'damage-total'))) == 4, txt(T(page, 'damage-working')))
    done(page)
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(14))
    set_rng(page, [], 0.999999)
    T(page, 'degree-success').click()
    check('B5-AC2 damage 1d10 + 1d2 + 2 (max): 14', num(txt(T(page, 'damage-total'))) == 14, txt(T(page, 'damage-working')))
    done(page)
    # Advantage / Disadvantage / both
    pick(page, 'attack', 'Warhammer')
    t = roll(page, d20s(14, 9), adv=True)
    kept = page.locator('[data-testid="result-d20"][data-kept="1"]')
    check('B5-AC1 Advantage rolls 2 d20 and keeps the higher', t == 19 and page.locator('[data-testid="result-d20"]').count() == 2
          and txt(kept) == '14', f'{t} {txt(T(page, "result-mode"))}')
    done(page)
    pick(page, 'attack', 'Warhammer')
    t = roll(page, d20s(14, 9), dis=True)
    check('B5-AC1 Disadvantage keeps the lower', t == 14 and 'lower' in txt(T(page, 'result-mode')), f'{t} {txt(T(page, "result-mode"))}')
    done(page)
    pick(page, 'attack', 'Warhammer')
    t = roll(page, d20s(14, 9), adv=True, dis=True)
    check('B5-AC1 both on cancel out to one d20', t == 19 and page.locator('[data-testid="result-d20"]').count() == 1, t)
    done(page)
    # B5-AC3 natural 20: base die doubled only, no Floor
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(20), tail=0.999999)
    check('B6-AC2 natural 20 picks Critical Hit', pressed(T(page, 'degree-crit')))
    if not shown(T(page, 'damage-total')) and not pressed(T(page, 'degree-crit')):
        T(page, 'degree-crit').click()
    dt, dw = num(txt(T(page, 'damage-total'))), txt(T(page, 'damage-working'))
    check('B5-AC3 natural 20 doubles only the base die: 2d10 [10,10] + 1d2 [2] + 2 = 24', dt == 24 and '2d10' in dw and 'Floor' not in dw, dw)
    done(page)
    # B5-AC3 Amazing adds the Floor
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(14), tail=0.0)
    T(page, 'degree-amazing').click()
    dt, dw = num(txt(T(page, 'damage-total'))), txt(T(page, 'damage-working'))
    check('B5-AC3 B6-AC3 Amazing (tapped) adds the Floor: 1 + 1 + 2 + 1 = 5', dt == 5 and 'Floor' in dw, dw)
    done(page)
    # B6-AC1 difficulty chips
    pick(page, 'stat', 'STR')
    check('B6-AC1 Floor 1: Stat 11, Unopposed 12, Opposed 11 + mod',
          'Stat 11' in txt(T(page, 'diff-stat')) and 'Unopposed 12' in txt(T(page, 'diff-unopposed')) and 'Opposed 11 + mod' in txt(T(page, 'diff-opposed')),
          [txt(T(page, x)) for x in ('diff-stat', 'diff-unopposed', 'diff-opposed')])
    edit(page, 'edit-floor', 2)
    pick(page, 'stat', 'STR')
    check('B6-AC1 Floor 2: Stat 12, Unopposed 14, Opposed 12 + mod',
          'Stat 12' in txt(T(page, 'diff-stat')) and 'Unopposed 14' in txt(T(page, 'diff-unopposed')) and 'Opposed 12 + mod' in txt(T(page, 'diff-opposed')),
          [txt(T(page, x)) for x in ('diff-stat', 'diff-unopposed', 'diff-opposed')])
    T(page, 'diff-stat').click()
    check('B6-AC1 tapping a chip fills the target', T(page, 'roll-target').first.input_value() == '12', T(page, 'roll-target').first.input_value())
    edit(page, 'edit-floor', 1)
    # B6-AC2 degrees with a target (STR check, +2)
    cases = [(20, 40, 'crit'), (18, 10, 'amazing'), (10, 12, 'success'), (9, 12, 'near'), (8, 12, 'near'), (7, 12, 'fail'),
             (2, 14, 'major'), (1, 0, 'critfail')]
    for face, target, want in cases:
        pick(page, 'stat', 'STR')
        t = roll(page, d20s(face), target=target)
        check(f'B6-AC2 d20 {face} + 2 = {face + 2} vs {target}: {want}', pressed(T(page, f'degree-{want}')),
              f'total {t}, label {txt(T(page, "result-degree"))}')
        done(page)
    pick(page, 'stat', 'STR')
    t = roll(page, d20s(11))
    check('B7-AC4 stat check = d20 + stat mod (11 + 2)', t == 13 and 'Strength' in txt(T(page, 'result-title')), f'{t} {txt(T(page, "result-title"))}')
    done(page)
    # B7-AC1 skill check ticks; Perception rank 2, INT +2
    pick(page, 'skill', 'Perception')
    t = roll(page, d20s(10))
    check('B7-AC1 skill check d20 + rank + stat mod (10 + 2 + 2)', t == 14, t)
    check('B7-AC1 skill check ticks its advancement box', skill(cur(page), 'Perception').get('tick') is True and 'Perception' in txt(T(page, 'tick-msg')))
    done(page)
    # B7-AC2 untrained skill: Lockpicking (DEX +2)
    tab(page, 'roll')
    T(page, 'roll-kind-skill').click()
    T(page, 'untrained-pick').select_option('Lockpicking')
    t = roll(page, d20s(15, 7))
    check('B7-AC2 untrained skill rolls with Disadvantage, stat mod only (7 + 2)', t == 9 and page.locator('[data-testid="result-d20"]').count() == 2, t)
    check('B7-AC2 untrained skill joins Tried untrained', 'Lockpicking' in cur(page)['state']['untried'] and shown(T(page, 'untrained-msg')),
          cur(page)['state']['untried'])
    done(page)
    # B7-AC3 spells and Passive skills can't be rolled untrained
    tab(page, 'roll')
    T(page, 'roll-kind-spell').click()
    T(page, 'untrained-pick').select_option('Frost Scar')
    b = txt(T(page, 'roll-blocked'))
    check("B7-AC3 B18-AC3 untrained spell blocked: Spells can't be used untrained", "Spells can't be used untrained" in b and
          (T(page, 'roll-go').count() == 0 or T(page, 'roll-go').first.is_disabled()), b)
    T(page, 'roll-kind-skill').click()
    T(page, 'untrained-pick').select_option('Dodge')
    b = txt(T(page, 'roll-blocked'))
    check("B7-AC3 untrained Passive blocked: Passive skills can't be used untrained", "Passive skills can't be used untrained" in b, b)
    # B16-AC1 untrained attack: Longsword, STR +2
    tab(page, 'roll')
    T(page, 'roll-kind-attack').click()
    T(page, 'untrained-pick').select_option('Longsword')
    t = roll(page, d20s(15, 12))
    check('B16-AC1 untrained attack: Disadvantage, stat mod only (12 + 2)', t == 14, t)
    T(page, 'degree-success').click()
    dt, dw = num(txt(T(page, 'damage-total'))), txt(T(page, 'damage-working'))
    check('B16-AC1 untrained hit deals 1 + STR mod (3), no die', dt == 3 and 'Untrained hit' in dw and page.locator('[data-testid="damage-die"]').count() == 0, dw)
    T(page, 'degree-amazing').click()
    check('B16-AC1 (lead decision) untrained Amazing adds the Floor: 4', num(txt(T(page, 'damage-total'))) == 4, txt(T(page, 'damage-working')))
    done(page)
    # B14-AC1 modifier, B14-AC2 standing modifier
    pick(page, 'stat', 'STR')
    t = roll(page, d20s(11), mod=1)
    check('B14-AC1 roll modifier added to the total (11 + 2 + 1)', t == 14 and '1 mod' in txt(T(page, 'result-working')), txt(T(page, 'result-working')))
    done(page)
    tab(page, 'log')
    ld = txt(page.locator('[data-testid="log-row"]').first.locator('[data-testid="log-dice"]'))
    check('B14-AC1 modifier shown in the log', re.search(r'\+\s?1 mod', ld) is not None, ld)
    edit(page, 'edit-standing', -2)
    tab(page, 'status')
    check('B14-AC2 standing modifier shown on status', txt(T(page, 'standing-value')) == f'{MINUS}2', txt(T(page, 'standing-value')))
    pick(page, 'stat', 'STR')
    check('B14-AC2 roll sheet shows the standing modifier', txt(T(page, 'roll-standing')) == f'{MINUS}2', txt(T(page, 'roll-standing')))
    t = roll(page, d20s(11))
    check('B14-AC2 standing applies to every check (11 + 2 − 2)', t == 11, t)
    done(page)
    pick(page, 'attack', 'Warhammer')
    t = roll(page, d20s(11))
    check('B14-AC2 standing applies to attack rolls too (11 + 5 − 2)', t == 14, t)
    done(page)
    tab(page, 'status')
    T(page, 'standing-clear').click()
    check('B14-AC2 standing cleared', txt(T(page, 'standing-value')) == 'None' and cur(page)['state']['standing']['v'] == 0, txt(T(page, 'standing-value')))


def t_typed(page):
    fresh(page, [1])
    select(page, 'Rex')
    pick(page, 'attack', 'Warhammer')
    setup_roll(page, typed=True)
    fill(T(page, 'typed-d20-1'), 17)
    T(page, 'roll-go').click()
    t = num(txt(T(page, 'result-total')))
    check('B8-AC1 typed d20 used (17 + 5)', t == 22, t)
    check('B8-AC2 typed roll marked "typed"', txt(T(page, 'result-typed')) == 'typed')
    T(page, 'degree-success').click()
    T(page, 'damage-type-dice').click()
    fill(T(page, 'typed-base-1'), 11)
    fill(T(page, 'typed-rank-1'), 1)
    T(page, 'damage-typed-go').click()
    e = txt(T(page, 'typed-error'))
    check('B8-AC2 out-of-range damage die refused (d10 = 11)', shown(T(page, 'typed-error')) and 'd10' in e, e)
    fill(T(page, 'typed-base-1'), 6)
    fill(T(page, 'typed-rank-1'), 1)
    T(page, 'damage-typed-go').click()
    check('B8-AC1 typed damage dice used: 6 + 1 + 2 = 9', num(txt(T(page, 'damage-total'))) == 9, txt(T(page, 'damage-working')))
    done(page)
    n_before = len(page.evaluate('window.__dccTracker.log()'))
    pick(page, 'attack', 'Warhammer')
    setup_roll(page, typed=True)
    fill(T(page, 'typed-d20-1'), 21)
    T(page, 'roll-go').click()
    e = txt(T(page, 'typed-error'))
    check('B8-AC2 typed d20 of 21 refused: "A d20 shows 1 to 20"', 'A d20 shows 1 to 20' in e, e)
    check('B8-AC2 a refused typed roll is not logged', len(page.evaluate('window.__dccTracker.log()')) == n_before)
    fill(T(page, 'typed-d20-1'), 0)
    T(page, 'roll-go').click()
    check('B8-AC2 typed d20 of 0 refused', shown(T(page, 'typed-error')) and len(page.evaluate('window.__dccTracker.log()')) == n_before)
    toggle(T(page, 'roll-adv'), True)
    check('B8-AC1 Advantage asks for a second typed d20', shown(T(page, 'typed-d20-2')))
    fill(T(page, 'typed-d20-1'), 4)
    fill(T(page, 'typed-d20-2'), 16)
    T(page, 'roll-go').click()
    check('B8-AC1 typed Advantage keeps the higher (16 + 5)', num(txt(T(page, 'result-total'))) == 21)
    done(page)
    tab(page, 'log')
    row = page.locator('[data-testid="log-row"]').first
    check('B8-AC2 typed roll marked "typed" in the log', txt(row.locator('[data-testid="log-typed"]')) == 'typed', txt(row))


def t_ai_actions(page):
    fresh(page, [1])
    select(page, 'Rex')  # AI Favor 1
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(5))
    set_rng(page, d20s(15))
    T(page, 'ai-reroll').click()
    check('B9-AC1 AI Favor reroll keeps the new result (15 + 5)', num(txt(T(page, 'result-total'))) == 20, txt(T(page, 'result-total')))
    check('B9-AC1 reroll spends 1 AI Favor', cur(page)['state']['aiFavor'] == 0)
    check('B9-AC1 only one reroll', T(page, 'ai-reroll').count() == 0 or T(page, 'ai-reroll').first.is_disabled())
    done(page)
    tab(page, 'log')
    check('B9-AC1 B10-AC1 reroll marked in the log', shown(page.locator('[data-testid="log-row"]').first.locator('[data-testid="log-reroll"]')))
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(9))
    check('B9-AC1 reroll blocked at 0 AI Favor', T(page, 'ai-reroll').count() == 0 or T(page, 'ai-reroll').first.is_disabled())
    done(page)
    edit(page, 'edit-ai', 3)
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(1))
    check('B9-AC1 reroll blocked on a natural 1', T(page, 'ai-reroll').count() == 0 or T(page, 'ai-reroll').first.is_disabled())
    done(page)
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(5, 3), adv=True)
    set_rng(page, d20s(15, 12))
    T(page, 'ai-reroll').click()
    faces = sorted(int(x) for x in page.locator('[data-testid="result-d20"]').all_inner_texts() if x.strip().isdigit())
    check('B9-AC1 (decision) reroll with Advantage rerolls both d20s, keeps the higher', faces == [12, 15] and num(txt(T(page, 'result-total'))) == 20,
          f'{faces} {txt(T(page, "result-total"))}')
    done(page)
    # B9-AC2 / B9-AC3 action pips
    tab(page, 'status')
    toggle(T(page, 'combat-toggle'), True)
    T(page, 'new-round').click()
    check('B9-AC2 two action pips per round', txt(T(page, 'actions-left')) == '2 of 2 left', txt(T(page, 'actions-left')))
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(10))
    done(page)
    tab(page, 'status')
    check('B9-AC2 an attack in combat spends a pip', txt(T(page, 'actions-left')) == '1 of 2 left', txt(T(page, 'actions-left')))
    ai = cur(page)['state']['aiFavor']
    T(page, 'extra-action').click()
    check('B9-AC3 AI Favor buys one extra action', cur(page)['state']['aiFavor'] == ai - 1 and '2 of 3 left' in txt(T(page, 'actions-left')),
          txt(T(page, 'actions-left')))
    check('B9-AC3 only one extra action per round', T(page, 'extra-action').first.is_disabled())
    T(page, 'new-round').click()
    check('B9-AC2 New Round refills the pips', txt(T(page, 'actions-left')) == '2 of 2 left', txt(T(page, 'actions-left')))
    # B13-AC1 Evade uses one pip and covers every attack that round
    select(page, 'Rex')
    pick(page, 'evade')
    if M(page, 'roll-option', 'Evade').count():
        M(page, 'roll-option', 'Evade').first.click()
    t = roll(page, d20s(10))
    check('B13-AC1 Evade = d20 + DEX mod + buffs (10 + 2)', t == 12, t)
    done(page)
    pick(page, 'evade')
    roll(page, d20s(20))
    check('B13-AC3 Evade natural 20: Advantage on the next attack against that mob',
          'Advantage on your next attack against that mob' in txt(T(page, 'evade-adv-msg')), txt(T(page, 'evade-adv-msg')))
    done(page)
    tab(page, 'status')
    check('B13-AC1 two Evade rolls in one round use one pip', txt(T(page, 'actions-left')) == '1 of 2 left', txt(T(page, 'actions-left')))
    # B5-AC5 Heal as an Interrupt spends a pip
    edit(page, 'edit-health', 5)
    tab(page, 'status')
    T(page, 'status-cast-heal').click()
    check('B5-AC5 B9-AC2 Heal (Interrupt) uses the same pips', txt(T(page, 'actions-left')) == '0 of 2 left', txt(T(page, 'actions-left')))
    # B18-AC3: no actions left never blocks a roll
    pick(page, 'attack', 'Warhammer')
    check('B18-AC3 no actions left does not block a roll', T(page, 'roll-go').count() and T(page, 'roll-go').first.is_enabled() and not shown(T(page, 'roll-blocked')))
    roll(page, d20s(10))
    done(page)
    check('B18-AC3 roll went through with 0 actions', page.evaluate('window.__dccTracker.log()')[0]['total'] == 15)


def t_custom_and_chips(page):
    reset(page)
    tab(page, 'party')
    fill(T(page, 'import-code'), CODES['3'])
    T(page, 'import-add').click()
    p = txt(T(page, 'cw-prompt'))
    check("B16-AC2 custom weapon asks: Sam's weapon needs damage", "Sam's weapon needs damage" in p and 'Tuba Swing' in p, p)
    T(page, 'cw-die-1d8').click()
    T(page, 'cw-stat-STR').click()
    T(page, 'cw-confirm').click()
    r = cur(page)
    check('B16-AC2 choice saved in record.attacks', r and r['attacks'].get('Tuba Swing') == {'die': '1d8', 'stat': 'STR'}, r and r['attacks'])
    page.reload()
    tab(page, 'party')
    check('B16-AC2 asks only once (not again after reload)', T(page, 'cw-prompt').count() == 0)
    select(page, 'Sam')
    pick(page, 'attack', 'Tuba Swing')
    t = roll(page, d20s(10))
    check('B16-AC2 custom weapon rolls like any attack: to hit 10 + 3 + 3', t == 16, t)
    set_rng(page, [], 0.999999)
    T(page, 'degree-success').click()
    check('B16-AC2 custom damage 1d8 + 1d2 + 3 STR (max) = 13', num(txt(T(page, 'damage-total'))) == 13, txt(T(page, 'damage-working')))
    done(page)
    # Handgun: no damage stat
    pick(page, 'attack', 'Handgun')
    roll(page, d20s(10))
    set_rng(page, [], 0.999999)
    T(page, 'degree-success').click()
    check('B5-AC2 Handgun has no stat mod: 1d8 + 1d2 (max) = 10', num(txt(T(page, 'damage-total'))) == 10, txt(T(page, 'damage-working')))
    done(page)
    # add skills for chips (B15-AC2)
    for sk in ['Crossbow', "Wrasslin'", 'Noggin Nocker']:
        tab(page, 'edit')
        fill(T(page, 'add-skill-name'), sk)
        fill(T(page, 'add-skill-rank'), 1)
        T(page, 'add-skill-go').click()
        check(f'B15-AC2 add skill {sk} at rank 1', skill(cur(page), sk) is not None and skill(cur(page), sk)['rk'] == 1, txt(T(page, 'add-skill-msg')))
    tab(page, 'status')

    def chips(name):
        return [c.strip() for c in M(page, 'attack-row', name).locator('[data-testid="attack-chip"]').all_inner_texts()]

    c = chips('Handgun')
    check('B18-AC1 Handgun chips: range, Needs ammo, Reload after a Major Fail, No damage stat',
          'Ranged 150 ft' in c and 'Needs ammo' in c and 'Reload after a Major Fail' in c and 'No damage stat' in c, c)
    c = chips('Crossbow')
    check('B18-AC1 Crossbow chips: Two hands, Needs ammo, Once per round', 'Two hands' in c and 'Needs ammo' in c and 'Once per round' in c, c)
    c = chips("Wrasslin'")
    check("B18-AC1 Wrasslin' chips: Two hands, Target Held on a hit", 'Two hands' in c and 'Target Held on a hit' in c, c)
    c = chips('Noggin Nocker')
    check('B18-AC1 Noggin Nocker chip: Lose 1 slot on a hit', 'Lose 1 slot on a hit' in c, c)
    ai = [x.strip() for x in M(page, 'attack-row', 'Noggin Nocker').locator('[data-testid="attack-ai"]').all_inner_texts()]
    check('B19-AC2 Noggin Nocker AI Favor tag', any(x.startswith('AI Favor 1') for x in ai), ai)
    # B18-AC2 Noggin Nocker: offered, never applied unasked
    for choice in ('noggin-skip', 'noggin-lose'):
        before = cur(page)['state']['slotsLost']
        pick(page, 'attack', 'Noggin Nocker')
        roll(page, d20s(15))
        T(page, 'degree-success').click()
        check(f'B18-AC2 Noggin Nocker hit offers "lose 1 slot" ({choice})', shown(T(page, 'noggin-prompt')) and cur(page)['state']['slotsLost'] == before)
        T(page, choice).click()
        want = before + (1 if choice == 'noggin-lose' else 0)
        check(f'B18-AC2 {choice} → slots lost {want}', cur(page)['state']['slotsLost'] == want, cur(page)['state']['slotsLost'])
        done(page)
    # B18-AC3 Crossbow twice in a round, Handgun after a Major Fail
    tab(page, 'status')
    toggle(T(page, 'combat-toggle'), True)
    T(page, 'new-round').click()
    for i in (1, 2):
        pick(page, 'attack', 'Crossbow')
        ok = T(page, 'roll-go').first.is_enabled() and not shown(T(page, 'roll-blocked'))
        roll(page, d20s(10))
        check(f'B18-AC3 Crossbow roll {i} in one round is not blocked', ok and shown(T(page, 'result-total')))
        done(page)
    pick(page, 'attack', 'Handgun')
    roll(page, d20s(2), target=20)
    check('B18-AC3 Handgun Major Fail', pressed(T(page, 'degree-major')))
    done(page)
    pick(page, 'attack', 'Handgun')
    check('B18-AC3 Handgun after a Major Fail is not blocked', T(page, 'roll-go').first.is_enabled() and not shown(T(page, 'roll-blocked')))
    # B7-AC1 passive never ticked (Sam's Dodge, after Evades)
    pick(page, 'evade')
    t = roll(page, d20s(10))
    check('B13-AC1 Sam Evade 10 + 2 DEX + 2 Dodge = 14', t == 14, t)
    done(page)
    check('B7-AC1 Passive skills are never ticked', not skill(cur(page), 'Dodge').get('tick'))
    # B15-AC2 remove a skill
    tab(page, 'edit')
    M(page, 'edit-skill', 'Crossbow').locator('[data-testid="edit-skill-remove"]').first.click()
    check('B15-AC2 a skill can be removed', skill(cur(page), 'Crossbow') is None)
    T(page, 'edit-undo').click()
    check('B15-AC3 removing a skill is undoable', skill(cur(page), 'Crossbow') is not None)


def t_ai_tags(page):
    fresh(page, [1, 5, 2])
    select(page, 'Rex')
    tag = [x.strip() for x in M(page, 'attack-row', 'Unarmed Combat').locator('[data-testid="attack-ai"]').all_inner_texts()]
    check('B19-AC2 Unarmed Combat tag "AI Favor 1"', 'AI Favor 1' in tag, tag)
    select(page, 'Dana')
    tag = [x.strip() for x in M(page, 'attack-row', 'Pugilism').locator('[data-testid="attack-ai"]').all_inner_texts()]
    check('B19-AC2 Pugilism tag "AI Favor 2 if no Damage Effect"', 'AI Favor 2 if no Damage Effect' in tag, tag)
    select(page, 'Marcus')
    tag = [x.strip() for x in M(page, 'attack-row', 'Fire Fingers').locator('[data-testid="attack-ai"]').all_inner_texts()]
    check('B19-AC2 spell tag Fire Fingers "AI Favor 1"', any(x.startswith('AI Favor 1') for x in tag), tag)
    select(page, 'Rex')
    pick(page, 'attack', 'Unarmed Combat')
    roll(page, d20s(18), target=5)
    done(page)
    check('B19-AC2 the app awards no AI Favor by itself', cur(page)['state']['aiFavor'] == 1)


def t_edit(page):
    fresh(page, [1])
    select(page, 'Rex')
    for tid, v, key in [('edit-level', 2, 'level'), ('edit-floor', 2, 'floor'), ('edit-dr', 3, 'dr'), ('edit-ai', 4, 'aiFavor'),
                        ('edit-pop', 2, 'popularity'), ('edit-mana', 2, 'mana'), ('edit-evade-buff', 1, 'evadeBuff')]:
        edit(page, tid, v)
        check(f'B15-AC1 {tid} → state.{key} = {v}', cur(page)['state'][key] == v, cur(page)['state'].get(key))
    edit(page, 'edit-health', 7)
    check('B15-AC1 edit-health sets slots now', cur(page)['state']['slotsLost'] == 3)
    tab(page, 'status')
    check('B15-AC1 status follows the edits', txt(T(page, 'status-level')) == 'Level 2' and txt(T(page, 'status-floor')) == 'Floor 2'
          and num(txt(T(page, 'dr-value'))) == 3 and txt(T(page, 'evade-value')) == 'd20 +3' and txt(T(page, 'health-slots')).startswith('7 of 10')
          and txt(T(page, 'mana-now')) == '2/3', [txt(T(page, x)) for x in ('status-level', 'status-floor', 'dr-value', 'evade-value', 'health-slots', 'mana-now')])
    tab(page, 'edit')
    fill(M(page, 'edit-skill', 'Warhammer').locator('[data-testid="edit-skill-rank"]'), 5)
    check('B15-AC1 skill rank edited', skill(cur(page), 'Warhammer')['rk'] == 5)
    tab(page, 'status')
    check('B15-AC1 rank 5 attack line uses the 1d4 rank die (Table 14)', '1d10 + 1d4 + 2' in txt(M(page, 'attack-row', 'Warhammer')), txt(M(page, 'attack-row', 'Warhammer')))
    # B15-AC3 / B20-AC1 enhanced scores drive everything
    depth = page.evaluate('window.__dccTracker.undoDepth()')
    edit(page, 'edit-stat-CON-enh', 10)
    check('B20-AC1 enhanced CON 10 → mod +4, slot value 4, health 40', txt(T(page, 'edit-stat-CON-mod')) == '+4' and 'Slot value 4' in txt(T(page, 'edit-slot-value'))
          and 'Health 40' in txt(T(page, 'edit-health-max')), [txt(T(page, x)) for x in ('edit-stat-CON-mod', 'edit-slot-value', 'edit-health-max')])
    check('B20-AC1 unenhanced CON kept at 6', cur(page)['stats']['CON'] == {'base': 6, 'enh': 10}, cur(page)['stats']['CON'])
    check('B15-AC3 a stat edit is an undo step', page.evaluate('window.__dccTracker.undoDepth()') == depth + 1)
    T(page, 'edit-undo').click()
    check('B15-AC3 undo restores the stat and its derived values', cur(page)['stats']['CON']['enh'] == 6 and 'Slot value 3' in txt(T(page, 'edit-slot-value')))
    edit(page, 'edit-stat-INT-enh', 10)
    check('B20-AC1 enhanced INT 10 → max mana 10', 'Max mana 10' in txt(T(page, 'edit-max-mana')), txt(T(page, 'edit-max-mana')))
    edit(page, 'edit-stat-DEX-enh', 10)
    check('B20-AC1 enhanced DEX 10 → Evade d20 +5 (mod 4 + buff 1)', 'd20 +5' in txt(T(page, 'edit-evade')), txt(T(page, 'edit-evade')))
    edit(page, 'edit-stat-STR-enh', 10)
    tab(page, 'status')
    check('B20-AC1 enhanced STR drives attack lines (d20 +9)', 'd20 +9' in txt(M(page, 'attack-row', 'Warhammer')), txt(M(page, 'attack-row', 'Warhammer')))
    # B15-AC2 add from Tried untrained
    tab(page, 'roll')
    T(page, 'roll-kind-skill').click()
    T(page, 'untrained-pick').select_option('Lockpicking')
    roll(page, d20s(10, 10))
    done(page)
    tab(page, 'edit')
    chip = M(page, 'untried-chip', 'Lockpicking') if M(page, 'untried-chip', 'Lockpicking').count() else page.locator('[data-testid="untried-chip"]').filter(has_text='Lockpicking')
    chip.first.click()
    T(page, 'add-skill-go').click()
    r = cur(page)
    check('B15-AC2 Rank 1 gained from untrained use', skill(r, 'Lockpicking') is not None and skill(r, 'Lockpicking')['rk'] == 1 and 'Lockpicking' not in r['state']['untried'],
          (skill(r, 'Lockpicking'), r['state']['untried']))
    fill(T(page, 'add-skill-name'), 'Lockpicking')
    T(page, 'add-skill-go').click()
    check('B15-AC2 adding a skill already on the sheet is refused', 'Already on the sheet' in txt(T(page, 'add-skill-msg')), txt(T(page, 'add-skill-msg')))


def t_log(page):
    fresh(page, [1])
    select(page, 'Rex')
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(14), target=12)
    set_rng(page, [], 0.0)
    if not shown(T(page, 'damage-total')) and not pressed(T(page, 'degree-success')):
        T(page, 'degree-success').click()
    done(page)
    tab(page, 'log')
    rows = page.locator('[data-testid="log-row"]')
    check('B10-AC1 log shows attack and damage rows', rows.count() >= 2, rows.count())
    first, second = rows.nth(0), rows.nth(1)
    texts = [txt(rows.nth(i).locator('[data-testid="log-who"]')) for i in range(min(2, rows.count()))]
    check('B10-AC1 newest first: damage, then the attack', texts == ['Rex · Warhammer damage', 'Rex · Warhammer'], texts)
    check('B10-AC1 row has time, dice, total and degree', re.fullmatch(r'\d\d:\d\d', txt(second.locator('[data-testid="log-time"]'))) is not None
          and '14' in txt(second.locator('[data-testid="log-dice"]')) and txt(second.locator('[data-testid="log-total"]')) == '19'
          and 'Success' in txt(second.locator('[data-testid="log-degree"]')), txt(second))
    # cap at 50 per crawler
    pick(page, 'stat', 'STR')
    setup_roll(page)
    page.evaluate("""() => { for (let i = 0; i < 55; i++) {
        document.querySelector('[data-testid="roll-go"]').click();
        const d = document.querySelector('[data-testid="roll-done"]'); if (d) d.click(); } }""")
    n = len(page.evaluate('window.__dccTracker.log()'))
    tab(page, 'log')
    check('B10-AC1 log keeps the last 50 rolls per crawler', n == 50 and page.locator('[data-testid="log-row"]').count() == 50, f'hook {n}, rows {page.locator("[data-testid=log-row]").count()}')


def t_save(page, browser, vp):
    fresh(page, [1, 2])
    select(page, 'Rex')
    take(page, 9, dr=0)
    add_reminder(page, 'Minor Injury')
    pick(page, 'skill', 'Perception')
    roll(page, d20s(10))
    done(page)
    before = sorted(recs(page), key=lambda r: r['id'])
    check('B11-AC1 header says Saved ✓', 'Saved' in txt(T(page, 'save-state')), txt(T(page, 'save-state')))
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')
    after = sorted(recs(page), key=lambda r: r['id'])
    check('B11-AC1 N5 every change survives a reload', before == after, 'records differ after reload')
    check('B10-AC1 log survives a reload', len(page.evaluate(f'window.__dccTracker.log("{before[0]["id"]}")') or []) + len(page.evaluate(f'window.__dccTracker.log("{before[1]["id"]}")') or []) >= 1)
    # B11-AC3 export to another device
    select(page, 'Rex')
    tab(page, 'edit')
    code = T(page, 'export-code').first.input_value()
    check('B11-AC3 export code starts DCT1.', code.startswith('DCT1.'), code[:12])
    rex = cur(page)
    ctx2 = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
    setup(ctx2)
    p2 = ctx2.new_page()
    watch(p2, f'device2@{vp[0]}')
    p2.goto(URL)
    p2.wait_for_selector('[data-testid="app-title"]')
    msg = import_codes(p2, [code])
    r2 = cur(p2)
    check('B11-AC3 export moves health, mana and marks', r2 is not None and r2['state']['slotsLost'] == rex['state']['slotsLost']
          and r2['state']['mana'] == rex['state']['mana'] and r2['state']['reminders'] == rex['state']['reminders']
          and skill(r2, 'Perception').get('tick') == skill(rex, 'Perception').get('tick'), msg)
    check('B11-AC3 the roll log stays behind', len(p2.evaluate('window.__dccTracker.log()') or []) == 0)
    ctx2.close()
    # B11-AC2 / N5: storage blocked
    ctx3 = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
    setup(ctx3)
    ctx3.add_init_script("""Storage.prototype.setItem = function () { throw new DOMException('blocked', 'QuotaExceededError'); };""")
    p3 = ctx3.new_page()
    watch(p3, f'blocked@{vp[0]}')
    p3.goto(URL)
    p3.wait_for_selector('[data-testid="app-title"]')
    import_codes(p3, [CODES['1']])
    b = txt(T(p3, 'save-banner'))
    check("B11-AC2 N5 failed save shows the banner: This device can't save", b.startswith("This device can't save") and T(p3, 'save-banner').first.get_attribute('role') == 'alert', b)
    check('B11-AC2 banner offers the export code', T(p3, 'save-banner-code').first.input_value().startswith('DCT1.'))
    check('B11-AC2 header says Not saved!', 'Not saved!' in txt(T(p3, 'save-state')), txt(T(p3, 'save-state')))
    check('B11-AC2 the page keeps working without storage', cur(p3) is not None and cur(p3)['identity']['name'] == 'Rex')
    ctx3.close()


def t_hostile(page):
    reset(page)
    msg = import_codes(page, [CODES['hostile']])
    check('N4 hostile name imported as plain text', page.evaluate('window.__xss') is None and
          '<img' in txt(page.locator('[data-testid="party-row-name"]').first), txt(page.locator('[data-testid="party-row-name"]').first) + ' ' + msg)
    check('N4 no element injected by a name', page.locator('[data-testid="party-row-name"] img').count() == 0)
    tab(page, 'status')
    check('N4 header shows the hostile name as text', '<img' in txt(T(page, 'app-title')) and page.locator('[data-testid="app-title"] img').count() == 0)
    edit(page, 'edit-name', '<b>Bold</b><script>window.__xss2=1</script>')
    tab(page, 'status')
    check('N4 edited name escaped', page.evaluate('window.__xss2') is None and page.locator('[data-testid="app-title"] b').count() == 0
          and '<b>Bold</b>' in txt(T(page, 'app-title')), txt(T(page, 'app-title')))
    # DCT1 with an oversized name and a hostile payload
    code = page.evaluate('() => window.DCCPlay.exportCode(window.__dccTracker.current())')
    obj = json.loads(base64.b64decode(code[5:]).decode('utf-8'))
    obj['identity']['name'] = '<svg onload="window.__xss3=1">' + 'N' * 5000
    obj['identity']['no'] = '1234567'
    big = 'DCT1.' + base64.b64encode(json.dumps(obj).encode()).decode()
    n0 = len(recs(page))
    msg = import_codes(page, [big])
    names = [r['identity']['name'] for r in recs(page)]
    check('N4 DCT1 strings capped at 400 (or the code refused)', all(len(n) <= 400 for n in names) and page.evaluate('window.__xss3') is None,
          f'{[len(n) for n in names]} {msg[:120]}')
    n1 = len(recs(page))
    tab(page, 'party')
    ms, msg = page.evaluate('''(v) => { const box = document.querySelector('[data-testid="import-code"]');
        box.value = v; box.dispatchEvent(new Event('input', {bubbles: true}));
        const t = performance.now(); document.querySelector('[data-testid="import-add"]').click();
        return [performance.now() - t, (document.querySelector('[data-testid="import-msg"]') || {}).textContent || '']; }''',
        'DCC5.' + 'A' * 2_000_000)
    check('N4 a 2 MB code is refused without breaking the page', len(recs(page)) == n1 and T(page, 'import-msg').first.get_attribute('data-kind') == 'error'
          and cur(page) is not None, f'{ms:.0f} ms: {msg[:200]}')
    print(f'# info: 2 MB code refused in {ms:.0f} ms', flush=True)
    T(page, 'import-clear').click()
    bad = json.loads(base64.b64decode(code[5:]).decode('utf-8'))
    bad['state']['slotsLost'] = 'lots'
    bad['identity']['no'] = '7654321'
    msg = import_codes(page, ['DCT1.' + base64.b64encode(json.dumps(bad).encode()).decode()])
    check('N4 DCT1 field of the wrong type is refused', len(recs(page)) == n1 and T(page, 'import-msg').first.get_attribute('data-kind') == 'error', msg[:200])
    del n0


def t_timing(page):
    fresh(page, [1])
    select(page, 'Rex')
    pick(page, 'attack', 'Warhammer')
    setup_roll(page)
    ms = page.evaluate("""async () => { const t = performance.now();
        document.querySelector('[data-testid="roll-go"]').click();
        while (!document.querySelector('[data-testid="result-total"]')) {
            if (performance.now() - t > 2000) return 9999; await new Promise(r => requestAnimationFrame(r)); }
        return performance.now() - t; }""")
    check(f'N6 roll result shown in < 200 ms ({ms:.0f} ms)', ms < 200, ms)
    done(page)
    open_damage(page, 9, dr=0)
    ms = page.evaluate("""async () => { const t = performance.now();
        document.querySelector('[data-testid="dmg-apply"]').click();
        while (!(document.querySelector('[data-testid="health-now"]') || {}).textContent?.startsWith('21/')) {
            if (performance.now() - t > 2000) return 9999; await new Promise(r => requestAnimationFrame(r)); }
        return performance.now() - t; }""")
    check(f'N6 damage entry result shown in < 200 ms ({ms:.0f} ms)', ms < 200, ms)


def t_a11y(page):
    """N2 / B12-AC2 tap targets, labels and focus on every view; B12-AC1 type."""
    fresh(page, [1, 2])
    select(page, 'Rex')
    small, unlabeled = [], []
    js = """() => { const out = {small: [], unlabeled: []};
      const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
      const name = e => (e.getAttribute('aria-label') || '').trim() ||
        (e.getAttribute('aria-labelledby') || '').split(' ').map(i => (document.getElementById(i) || {}).textContent || '').join('').trim() ||
        (e.labels && [...e.labels].map(l => l.textContent).join('').trim()) || (e.closest('label') || {}).textContent?.trim() ||
        (e.tagName === 'BUTTON' ? e.textContent.trim() : '') || (e.getAttribute('title') || '').trim() || (e.getAttribute('placeholder') || '').trim();
      for (const e of document.querySelectorAll('button, [role=button], a[href], input:not([type=hidden]), select, textarea, [role=tab], [role=switch]')) {
        if (!vis(e)) continue;
        const r = e.getBoundingClientRect(); const id = e.dataset.testid || e.id || e.outerHTML.slice(0, 60);
        if (e.matches('button, [role=button], [role=tab], [role=switch], a[href]') && (r.width < 43.5 || r.height < 43.5)) out.small.push(`${id} ${Math.round(r.width)}x${Math.round(r.height)}`);
        if (!name(e)) out.unlabeled.push(id);
      } return out; }"""
    views = [('party', None), ('status', None), ('roll', 'attack'), ('log', None), ('edit', None)]
    for v, kind in views:
        tab(page, v)
        if kind:
            T(page, f'roll-kind-{kind}').click()
        o = page.evaluate(js)
        small += [f'{v}: {x}' for x in o['small']]
        unlabeled += [f'{v}: {x}' for x in o['unlabeled']]
        check(f'B2-AC2 N1 {v} view has no sideways scroll', no_hscroll(page))
    for sheet in ('open-damage', 'open-heal'):
        tab(page, 'status')
        T(page, sheet).click()
        o = page.evaluate(js)
        small += [f'{sheet}: {x}' for x in o['small']]
        unlabeled += [f'{sheet}: {x}' for x in o['unlabeled']]
        close_sheet(page)
    check('N2 B12-AC2 every visible tap target is at least 44 px', not small, '; '.join(small[:25]))
    check('N2 every control is labelled', not unlabeled, '; '.join(unlabeled[:25]))
    # visible focus via keyboard
    tab(page, 'status')
    page.mouse.click(1, 1)
    page.keyboard.press('Tab')
    page.keyboard.press('Tab')
    f = page.evaluate("""() => { const e = document.activeElement; if (!e || e === document.body) return null;
        const s = getComputedStyle(e); return {id: e.dataset.testid || e.tagName, o: s.outlineStyle, ow: s.outlineWidth, b: s.boxShadow}; }""")
    check('N2 keyboard focus is visible', f is not None and ((f['o'] != 'none' and f['ow'] != '0px') or f['b'] != 'none'), f)
    fonts = page.evaluate("""() => [getComputedStyle(document.querySelector('[data-testid="app-title"]')).fontFamily, getComputedStyle(document.body).fontFamily]""")
    check('B12-AC1 N3 Bungee title and Barlow body', 'Bungee' in fonts[0] and 'Barlow' in fonts[1], fonts)


def t_themes(browser, vp):
    """N1: light and dark screenshots at this size; no sideways scroll; dark differs from light."""
    bgs = {}
    for scheme in ('light', 'dark'):
        ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
        setup(ctx)
        p = ctx.new_page()
        watch(p, f'{scheme}@{vp[0]}')
        p.goto(URL)
        p.wait_for_selector('[data-testid="app-title"]')
        import_codes(p, [CODES['1'], CODES['2']])
        select(p, 'Rex')
        take(p, 12, dr=0)
        for v in ('status', 'roll', 'party'):
            tab(p, v)
            p.screenshot(path=f'{SHOTS}/{v}-{vp[0]}-{scheme}.png', full_page=True)
        check(f'N1 {scheme} mode renders with no sideways scroll', no_hscroll(p))
        bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        ctx.close()
    check('N1 light and dark modes differ', bgs['light'] != bgs['dark'], bgs)


# ------------------------------------------------------------------ main
def main():
    global VW
    print(f'# test_tracker.py seed {SEED} page {PAGE}', flush=True)
    if not os.path.exists(PAGE):
        check('build: tracker page exists', False, PAGE)
    else:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            for vp in VIEWPORTS:
                VW = str(vp[0])
                ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
                setup(ctx)
                page = ctx.new_page()
                watch(page, f'main@{vp[0]}')
                page.goto(URL)
                section('B1', t_import, page)
                section('B2', t_status, page)
                section('B3', t_damage, page)
                section('B3-AC4', t_dying, page)
                section('B4', t_heal_rest, page)
                section('B5-AC4', t_mana_heal, page)
                section('B5', t_rolls, page)
                section('B8', t_typed, page)
                section('B9', t_ai_actions, page)
                section('B16-AC2', t_custom_and_chips, page)
                section('B19-AC2', t_ai_tags, page)
                section('B15', t_edit, page)
                section('B10', t_log, page)
                section('B11', t_save, page, browser, vp)
                section('N4', t_hostile, page)
                section('N6', t_timing, page)
                section('N2', t_a11y, page)
                ctx.close()
                section('N1', t_themes, browser, vp)
            browser.close()
        VW = ''
        check('N8 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_tracker.json', 'w') as f:
        json.dump({'suite': 'test_tracker', 'seed': SEED, 'page': PAGE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
