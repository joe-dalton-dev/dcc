#!/usr/bin/env python3
"""Browser tests for the Party Tracker stage 1 (SPEC workstream B, B1-B20, N1, N2, N4, N5, N6, N8) and C1 (health and mana by amount).
Also F2-AC5/AC6/AC8: this-device mode applies every change through DCCActions.applyOp (t_f2_local).

Usage: python3 tests/e2e/tracker/test_tracker.py [dist/tracker.html]                 (file mode)
       python3 tests/e2e/tracker/test_tracker.py --base-url http://127.0.0.1:8790/tracker/   (served mode, SPEC F1-AC7;
       start the server first: python3 tests/support/serve.py dist/site --port 8790)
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
import sys, os, re, json, base64, subprocess, traceback, copy

# repository root from this file's own location (tests/e2e/<page>/), so any checkout path works
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, inject_axe, served_checks, positional, mode_label, is_local, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/tracker.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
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
    check('B1-AC2 unknown text refused: not a character code (ZA2 words)', 'not a character code' in msg, msg)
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
    check('B3-AC3 working for 30 damage, DR 0, slot value 3: 30 − 0 DR = 30 → 10 slots', '30' in w and '10 slots' in w, w)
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
    # B20-AC2 C1: health and mana come back by amount (no preset potions)
    for tid, start, want in [('mana-full', 1, 6)]:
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
    # damage row (B5-AC2: base die + rank die (rank 3 -> 1d2, Table 14) + STR mod 2): its total is the dice shown plus 2
    fd = txt(first.locator('[data-testid="log-dice"]'))
    fdice = [int(x) for x in re.findall(r'\[(\d+)\]', fd)]
    check('B10-AC1 damage row has time, the d10 and d2 dice and a total of dice + 2 STR', re.fullmatch(r'\d\d:\d\d', txt(first.locator('[data-testid="log-time"]'))) is not None
          and 'd10' in fd and 'd2' in fd and len(fdice) == 2 and num(txt(first.locator('[data-testid="log-total"]'))) == sum(fdice) + 2, txt(first))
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
        (e.tagName === 'BUTTON' || e.tagName === 'A' ? e.textContent.trim() : '') || (e.getAttribute('title') || '').trim() || (e.getAttribute('placeholder') || '').trim();
      for (const e of document.querySelectorAll('button, [role=button], a[href], input:not([type=hidden]), select, textarea, [role=tab], [role=switch]')) {
        if (!vis(e)) continue;
        const r = e.getBoundingClientRect(); const id = e.dataset.testid || e.id || e.outerHTML.slice(0, 60);
        if (!e.matches('input[type=checkbox], input[type=radio]') && (r.width < 43.5 || r.height < 43.5)) out.small.push(`${id} ${Math.round(r.width)}x${Math.round(r.height)}`);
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
    check('N2 B12-AC2 V-N1 every visible tap target (buttons, inputs, selects) is at least 44 px', not small, '; '.join(small[:25]))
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


# ------------------------------------------------------------------ round 2: findings from reports/review-B.md
JS_HELPERS = """const q = t => document.querySelector(`[data-testid="${t}"]`);
  const set = (t, v) => { const e = q(t); e.value = v; e.dispatchEvent(new Event('input', {bubbles: true}));
                          e.dispatchEvent(new Event('change', {bubbles: true})); };"""

UNFINISHED = copy.deepcopy(GOLD[1]['draft'])
UNFINISHED.update({'n': 'Unfin', 'no': '1112223', 'cb': {'k': '', 'n': '', 'st': ''}})
for _i in (2, 3):
    UNFINISHED['lp'][_i] = {'b': None, 'pk': [], 'cn': '', 'cs': [{'n': '', 'st': ''}, {'n': '', 'st': ''}]}
_r2 = subprocess.run(['node', '-e', "const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
                      "process.stdout.write(JSON.stringify({code:R.encode(d),problems:R.problems(d),proto:R.encode(Object.assign({},d,{n:'__proto__',no:'0000001',cb:{k:'weapon',n:'Warhammer',st:'STR'}}))}))",
                      ROOT + '/src/rules/rules.js'], input=json.dumps(UNFINISHED), capture_output=True, text=True, check=True).stdout
R2 = json.loads(_r2)  # {code, problems, proto}


def new_page(browser, vp, init=None, tag='r2'):
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
    setup(ctx)
    if init:
        ctx.add_init_script(init)
    p = ctx.new_page()
    watch(p, f'{tag}@{vp[0]}')
    return ctx, p


def seeded_page(browser, vp, mutate_js, tag):
    """A context whose storage holds Rex as saved by an earlier visit, changed by `mutate_js` (rec, log) => void.
    The record is made by DCCPlay.fromCode in a throwaway page, then written before the app script runs."""
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
    setup(ctx)
    tmp = ctx.new_page()
    tmp.goto(URL)
    # the mutation is spliced into the evaluated source (no new Function: served mode's CSP forbids eval)
    data = tmp.evaluate("""(code) => { const rec = window.DCCPlay.fromCode(code, {now: new Date().toISOString(), id: 'cseed01'});
        const log = []; ((rec, log) => { %s })(rec, log); return {rec, log}; }""" % mutate_js, CODES['1'])
    tmp.close()
    ctx.add_init_script("""(() => { try { if (localStorage.getItem('test.seeded')) return;
        localStorage.clear();
        localStorage.setItem('dccRules.v1.owned', '1');  // N3-AC4: the clear above removed the harness's gate key
        localStorage.setItem('dccTracker.v1.crawler.cseed01', %s);
        localStorage.setItem('dccTracker.v1.log.cseed01', %s);
        localStorage.setItem('test.seeded', '1'); } catch (e) {} })();""" % (json.dumps(json.dumps(data['rec'])), json.dumps(json.dumps(data['log']))))
    p = ctx.new_page()
    watch(p, f'{tag}@{vp[0]}')
    p.goto(URL)
    p.wait_for_selector('[data-testid="app-title"]')
    return ctx, p


def exportable(page):
    """The current crawler's export code exists and imports again (DCCPlay.importExport)."""
    tab(page, 'edit')
    code = T(page, 'export-code').first.input_value() if T(page, 'export-code').count() else ''
    err = page.evaluate("c => { try { window.DCCPlay.importExport(c); return ''; } catch (e) { return String(e && e.message || e); } }", code)
    return code.startswith('DCT1.') and err == '', f'{code[:12]}… len {len(code)} import error {err!r}'


def t_r2_long_lists_ui(page):
    """N5 R-B1 built through play: 45 avoided Evades, every untrained roll the sheet allows, 110 added skills."""
    fresh(page, [1])
    select(page, 'Rex')
    page.evaluate("""(n) => { %s
        for (let i = 0; i < n; i++) { q('tab-status').click(); q('open-damage').click(); set('dmg-amount', 5);
            q('evade-amazing').click(); q('dmg-apply').click(); } }""" % JS_HELPERS, 45)
    roll_all = """() => { %s let n = 0;
        for (const k of ['skill', 'attack']) { q('tab-roll').click(); q('roll-kind-' + k).click();
          const opts = [...q('untrained-pick').options].map(o => o.value).filter(v => v);
          for (const v of opts) { q('tab-roll').click(); const d0 = q('roll-done'); if (d0) d0.click();
            q('roll-kind-' + k).click(); if (!q('untrained-pick')) break; set('untrained-pick', v);
            const g = q('roll-go'); if (!g || g.disabled) continue; g.click(); n++; const d = q('roll-done'); if (d) d.click(); } }
        return n; }""" % JS_HELPERS
    n1 = page.evaluate(roll_all)
    tab(page, 'edit')
    for sk in [s['n'] for s in cur(page)['skills'] if s['n'] != 'Heal']:
        b = M(page, 'edit-skill', sk).locator('[data-testid="edit-skill-remove"]')
        if b.count():
            b.first.click()
    n2 = page.evaluate(roll_all)
    n3 = page.evaluate("""(n) => { %s let k = 0;
        for (let i = 1; i <= n; i++) { q('tab-edit').click();
            if (!q('add-skill-name') || !q('add-skill-go')) break;  // the page may stop offering more (a cap is allowed)
            set('add-skill-name', 'Custom skill ' + i); if (q('add-skill-rank')) set('add-skill-rank', 1);
            q('add-skill-go').click(); k++; } return k; }""" % JS_HELPERS, 110)
    st = cur(page)['state']
    counts = f"reminders {len(st['reminders'])}, untried {len(st['untried'])}, skills {len(cur(page)['skills'])}, untrained rolls {n1}+{n2}, add-skill taps {n3}"
    print('# info: R-B1 UI build:', counts, flush=True)
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')
    r = recs(page)
    check('N5 R-B1 long campaign lists (UI-built): crawler still there after reload', len(r) == 1 and r[0]['identity']['name'] == 'Rex'
          and not shown(T(page, 'load-problem')), counts + f'; records {len(r)}; load-problem {txt(T(page, "load-problem"))!r}')
    if r:
        select(page, 'Rex')
        ok, d = exportable(page)
        check('N5 R-B1 long campaign lists (UI-built): crawler still exportable', ok, d)


def t_r2_long_lists_stored(browser, vp):
    """N5 R-B1 from storage: 45 Advantage reminders, 70 tried-untrained, 120 skills saved by an earlier visit."""
    mut = """for (let i = 0; i < 45; i++) rec.state.reminders.push({t: 'Advantage on your next attack against that mob', pen: 0, on: true});
        for (let i = 0; i < 70; i++) rec.state.untried.push('Tried skill ' + i);
        for (let i = 0; i < 120; i++) rec.skills.push({n: 'Custom skill ' + i, rk: 1, st: 'STR', kind: 'Utility', ck: 'GM decides', tick: false, src: 'Added', bk: 0});"""
    ctx, p = seeded_page(browser, vp, mut, 'r2-long')
    r = recs(p)
    check('N5 R-B1 45 reminders, 70 tried-untrained, 120 skills in storage: crawler still there after load', len(r) == 1 and r[0]['identity']['name'] == 'Rex'
          and not shown(T(p, 'load-problem')), f'records {len(r)}; load-problem {txt(T(p, "load-problem"))!r}')
    if r:
        select(p, 'Rex')
        ok, d = exportable(p)
        check('N5 R-B1 long-list crawler still exportable', ok, d)
    ctx.close()


def t_r2_partial_save(browser, vp):
    """N5 R-B2: only crawler writes fail; a later log write that works must not hide it."""
    init = """(() => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) {
        if (String(k).includes('.crawler.')) throw new DOMException('blocked', 'QuotaExceededError'); return o.call(this, k, v); }; })();"""
    ctx, p = new_page(browser, vp, init, 'r2-partial')
    p.goto(URL)
    p.wait_for_selector('[data-testid="app-title"]')
    import_codes(p, [CODES['1']])
    states = [txt(T(p, 'save-state'))]
    check('N5 R-B2 crawler write fails: banner shown after import', shown(T(p, 'save-banner')), states)
    select(p, 'Rex')
    pick(p, 'skill', 'Perception')
    roll(p, d20s(10))
    done(p)
    states.append(txt(T(p, 'save-state')))
    tab(p, 'status')
    T(p, 'ai-plus').click()
    pick(p, 'stat', 'STR')
    roll(p, d20s(10))
    done(p)
    states.append(txt(T(p, 'save-state')))
    check('N5 R-B2 after a roll whose log saved, the banner still shows', shown(T(p, 'save-banner')) and
          txt(T(p, 'save-banner')).startswith("This device can't save"), states)
    check('N5 R-B2 the header never says Saved ✓ while the crawler is unsaved', all('Saved' not in x or 'Not saved' in x for x in states), states)
    ctx.close()


def t_r2_blocked_at_load(browser, vp):
    """N5 / B11-AC2: storage unavailable when the page opens shows the banner straight away."""
    variants = {
        'setItem throws': "Storage.prototype.setItem = function () { throw new DOMException('blocked', 'QuotaExceededError'); };",
        'localStorage denied': "Object.defineProperty(window, 'localStorage', {configurable: true, get() { throw new DOMException('denied', 'SecurityError'); }});",
    }
    for name, init in variants.items():
        ctx, p = new_page(browser, vp, init, 'r2-blocked')
        p.goto(URL)
        p.wait_for_selector('[data-testid="app-title"]')
        if name == 'localStorage denied':
            rules_gate.pass_gate(p)  # N3-AC2/AC4: with no storage the gate opens on every view; tick and continue
        check(f'N5 R-B7 storage blocked at load ({name}): banner shown before any change', shown(T(p, 'save-banner'))
              and 'Saved ✓' not in txt(T(p, 'save-state')), f'banner {shown(T(p, "save-banner"))}, header {txt(T(p, "save-state"))!r}')
        ctx.close()


def t_r2_two_tabs(browser, vp):
    """N5 R-B3: a stale second tab must not overwrite damage taken in the first."""
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
    setup(ctx)
    a = ctx.new_page()
    watch(a, f'r2-tabA@{vp[0]}')
    a.goto(URL)
    fresh(a, [1])
    b = ctx.new_page()
    watch(b, f'r2-tabB@{vp[0]}')
    b.goto(URL)
    b.wait_for_selector('[data-testid="app-title"]')
    select(b, 'Rex')
    select(a, 'Rex')
    take(a, 9, dr=0)  # slot 3: 3 slots
    b.wait_for_timeout(300)
    tab(b, 'status')
    notice = shown(T(b, 'conflict-banner')) and 'Changed in another tab' in txt(T(b, 'conflict-banner'))
    if T(b, 'ai-plus').count() and T(b, 'ai-plus').first.is_enabled():
        T(b, 'ai-plus').first.click()
    b.wait_for_timeout(200)
    c = ctx.new_page()
    watch(c, f'r2-tabC@{vp[0]}')
    c.goto(URL)
    c.wait_for_selector('[data-testid="app-title"]')
    stored = next((r for r in recs(c) if r['identity']['name'] == 'Rex'), None)
    check('N5 R-B3 damage taken in tab A is not lost when stale tab B acts', stored is not None and stored['state']['slotsLost'] == 3,
          stored and stored['state'])
    refreshed = (cur(b) or {}).get('state', {}).get('slotsLost') == 3
    notice = notice or (shown(T(b, 'conflict-banner')) and 'Changed in another tab' in txt(T(b, 'conflict-banner')))
    check('N5 R-B3 tab B shows "Changed in another tab" or refreshes', notice or refreshed, f'notice {notice}, B slotsLost {(cur(b) or {}).get("state", {}).get("slotsLost")}')
    ctx.close()


def t_r2_typed_reroll(page):
    """B9-AC1 B8-AC1 R-B4: an AI Favor reroll in typed mode asks for new typed values (both under Adv/Dis) and uses them.
    Uses reroll-d20-1/2, reroll-error and ai-reroll from docs/TRACKER-UI.md."""
    fresh(page, [1])
    select(page, 'Rex')
    edit(page, 'edit-ai', 3)
    for adv, first, again in [(False, [4], [15]), (True, [4, 3], [15, 12])]:
        pick(page, 'stat', 'STR')
        setup_roll(page, adv=adv, typed=True)
        fill(T(page, 'typed-d20-1'), first[0])
        if adv:
            fill(T(page, 'typed-d20-2'), first[1])
        T(page, 'roll-go').click()
        fav = cur(page)['state']['aiFavor']
        T(page, 'ai-reroll').click()
        lab = 'Advantage' if adv else 'one d20'
        after = page.evaluate('window.__dccTracker.log()[0]')
        reused = cur(page)['state']['aiFavor'] == fav - 1 and after.get('reroll') and sorted(after.get('dice') or []) == sorted(first)
        check(f'B9-AC1 R-B4 typed reroll ({lab}) does not reuse the old typed values', not reused, after)
        boxes = [T(page, f'reroll-d20-{i}') for i in range(1, len(again) + 1)]
        check(f'B9-AC1 R-B4 typed reroll ({lab}) asks for {len(again)} new value(s)', all(shown(b) for b in boxes),
              [shown(b) for b in boxes])
        check(f'B9-AC1 R-B4 typed reroll ({lab}) with empty new values spends nothing', cur(page)['state']['aiFavor'] == fav
              and (shown(T(page, 'reroll-error')) or T(page, 'ai-reroll').first.is_enabled()), txt(T(page, 'reroll-error')))
        fill(boxes[0], 21)
        T(page, 'ai-reroll').click()
        check(f'B8-AC2 R-B4 typed reroll ({lab}) refuses 21', cur(page)['state']['aiFavor'] == fav and shown(T(page, 'reroll-error')), txt(T(page, 'reroll-error')))
        for v, b in zip(again, boxes):
            fill(b, v)
        T(page, 'ai-reroll').click()
        last = page.evaluate('window.__dccTracker.log()[0]')
        check(f'B9-AC1 R-B4 typed reroll ({lab}) uses the new values: total {max(again) + 2}',
              num(txt(T(page, 'result-total'))) == max(again) + 2 and sorted(last.get('dice') or []) == sorted(again)
              and cur(page)['state']['aiFavor'] == fav - 1, f'{txt(T(page, "result-total"))} {last}')
        done(page)


def t_r2_proto_names(page):
    """N8 N4 R-B5: names that are Object.prototype keys are plain data."""
    n0 = len(ERRORS)
    fresh(page, [1])
    import_codes(page, [R2['proto']])
    select(page, 'Rex')
    for sk in ['constructor', '__proto__', 'toString']:
        tab(page, 'edit')
        fill(T(page, 'add-skill-name'), sk)
        T(page, 'add-skill-go').click()
    tab(page, 'status')
    T(page, 'reminder-add-kind').select_option('Other…')
    fill(T(page, 'reminder-add-text'), 'constructor')
    T(page, 'reminder-add').click()
    edit(page, 'edit-name', 'constructor')
    bodies = []
    for v in ('status', 'roll', 'log', 'edit', 'party'):
        tab(page, v)
        if v == 'roll':
            for k in ('attack', 'spell', 'skill', 'stat'):
                T(page, f'roll-kind-{k}').click()
                bodies.append(page.locator('body').inner_text())
                if k == 'skill' and M(page, 'roll-option', 'constructor').count():
                    M(page, 'roll-option', 'constructor').first.click()
                    roll(page, d20s(10))
                    done(page)
        bodies.append(page.locator('body').inner_text())
    select(page, '__proto__')
    bodies.append(page.locator('body').inner_text())
    bad = [b for b in bodies if 'function Object' in b or '[native code]' in b]
    check('N4 R-B5 no "function Object" text anywhere with constructor/__proto__ names', not bad, (bad[0][:300] if bad else ''))
    check('N8 R-B5 no uncaught error with constructor/__proto__ names', len(ERRORS) == n0, ERRORS[n0:n0 + 5])
    check('N4 R-B5 standing modifier stays a number', isinstance(cur(page)['state']['standing']['v'], (int, float)), cur(page)['state']['standing'])


def t_r2_rank0(page):
    """B7-AC2 R-B6: a skill edited to rank 0 rolls with Disadvantage and stat mod only (Endurance, CON +3)."""
    fresh(page, [1])
    select(page, 'Rex')
    tab(page, 'edit')
    fill(M(page, 'edit-skill', 'Endurance').locator('[data-testid="edit-skill-rank"]'), 0)
    tab(page, 'roll')
    T(page, 'roll-kind-skill').click()
    if M(page, 'roll-option', 'Endurance').count():
        M(page, 'roll-option', 'Endurance').first.click()
    else:
        T(page, 'untrained-pick').select_option('Endurance')
    t = roll(page, d20s(15, 7))
    check('B7-AC2 R-B6 rank 0 skill rolls with Disadvantage, stat mod only (7 + 3)', t == 10 and page.locator('[data-testid="result-d20"]').count() == 2,
          f'{t} {txt(T(page, "result-mode"))}')
    done(page)


def t_r2_tampered_log(browser, vp):
    """N4 N8 R-B8: a corrupted stored roll log loads without errors or injected elements."""
    n0 = len(ERRORS)
    mut = """log.push(null, 5, 'text', {dice: 'x', who: '<img src=x onerror="window.__xl1=1">', what: '<b>bold</b>', total: '<svg onload="window.__xl2=1">', t: 'bad'},
        {t: Date.now(), cid: rec.id, who: 'Rex', what: '<img src=x onerror="window.__xl3=1">', kind: 'd20', mode: 'adv',
         dice: [1, '<img src=x onerror="window.__xl4=1">'], kept: 1, first: ['<img src=x onerror="window.__xl5=1">'], terms: '<i>t</i>',
         total: 3, degree: '<u>x</u>', typed: true, reroll: true});"""
    ctx, p = seeded_page(browser, vp, mut, 'r2-log')
    select(p, 'Rex')
    tab(p, 'log')
    p.wait_for_timeout(100)
    inj = p.locator('[data-testid="view-log"] img, [data-testid="view-log"] svg, [data-testid="view-log"] b, [data-testid="view-log"] i, [data-testid="view-log"] u').count()
    xs = p.evaluate('() => [1,2,3,4,5].map(i => window["__xl" + i]).filter(Boolean).length')
    check('N4 R-B8 tampered log injects no elements', inj == 0 and xs == 0, f'{inj} elements, {xs} handlers ran')
    check('N8 R-B8 tampered log loads without errors', len(ERRORS) == n0 and shown(T(p, 'view-log')), ERRORS[n0:n0 + 5])
    pick(p, 'stat', 'STR')
    roll(p, d20s(10))
    done(p)
    check('N8 R-B8 rolling after a tampered log still works', len(ERRORS) == n0 and p.evaluate('window.__dccTracker.log()[0].total') == 12, ERRORS[n0:n0 + 5])
    ctx.close()


def t_r2_heal_dead(page):
    """B4-AC1 R-B19 (lead decision): healing or resting a dead crawler asks for confirmation first.
    Uses revive-prompt / revive-yes / revive-no from docs/TRACKER-UI.md; a native dialog would be dismissed and recorded."""
    dialogs = []

    def on_dialog(d):
        dialogs.append(d.message)
        d.dismiss()
    page.on('dialog', on_dialog)
    try:
        fresh(page, [1])
        select(page, 'Rex')
        take(page, 30, dr=0)
        for _ in range(3):
            T(page, 'dying-tick').click()
        check('B3-AC4 crawler is dead before the heal test', cur(page)['state'].get('dead') is True)
        for what in ('heal-apply', 'rest-hour'):
            open_heal(page)
            if what == 'heal-apply':
                fill(T(page, 'heal-amount'), 2)
            T(page, what).click()
            st = cur(page)['state']
            p = txt(T(page, 'revive-prompt'))
            check(f'B4-AC1 R-B19 {what} on a dead crawler asks first: "Bring Rex back? (GM\'s call)"', st.get('dead') is True and st['slotsLost'] == 10
                  and 'Bring Rex back?' in p, f'dead {st.get("dead")}, slotsLost {st["slotsLost"]}, prompt {p!r}, dialogs {dialogs}')
            if shown(T(page, 'revive-no')):
                T(page, 'revive-no').click()
            check(f'B4-AC1 R-B19 {what}: No keeps the crawler dead', cur(page)['state'].get('dead') is True and cur(page)['state']['slotsLost'] == 10)
            close_sheet(page)
        # C1-AC3, ZB3-AC1 (DM words): healing by amount, or any of the four rests, asks "Bring <name> back? (DM's call)" first
        for what in ('heal-apply', 'rest-hour', 'rest-short', 'rest-long', 'rest-day'):
            open_heal(page)
            if what == 'heal-apply':
                fill(T(page, 'heal-amount'), 2)
            T(page, what).click()
            st = cur(page)['state']
            p = txt(T(page, 'revive-prompt'))
            asked = (st.get('dead') is True and st['slotsLost'] == 10 and "Bring Rex back? (DM's call)" in p
                     and shown(T(page, 'revive-yes')) and shown(T(page, 'revive-no')))
            if shown(T(page, 'revive-no')):
                T(page, 'revive-no').click()
            st = cur(page)['state']
            check(f"C1-AC3 {what} on a dead crawler asks \"Bring Rex back? (DM's call)\"; No keeps the crawler dead",
                  asked and st.get('dead') is True and st['slotsLost'] == 10 and not shown(T(page, 'revive-prompt')),
                  f'prompt {p!r}, dead {st.get("dead")}, slotsLost {st["slotsLost"]}, dialogs {dialogs}')
            close_sheet(page)
        open_heal(page)
        fill(T(page, 'heal-amount'), 2)
        T(page, 'heal-apply').click()
        if shown(T(page, 'revive-yes')):
            T(page, 'revive-yes').click()
        close_sheet(page)
        st = cur(page)['state']
        check('B4-AC1 R-B19 Yes brings the crawler back and heals', not st.get('dead') and st['slotsLost'] == 8 and st['dying'] is None, st)
    finally:
        page.remove_listener('dialog', on_dialog)


def t_r2_unfinished(page):
    """B1-AC1 B1-AC2 R-B14 (lead decision): an unfinished crawler code shows a warning listing its problems and still imports."""
    reset(page)
    msg = import_codes(page, [R2['code']])
    if not any(r['identity']['name'] == 'Unfin' for r in recs(page)):
        btn = page.locator('[data-testid="view-party"] button:visible').filter(has_text=re.compile('add anyway', re.I))
        if btn.count():
            btn.first.click()
    body = txt(T(page, 'import-warn'))
    listed = shown(T(page, 'import-warn')) and all(pr.rstrip('.') in body for pr in R2['problems'])
    check('B1-AC2 R-B14 unfinished code shows a warning listing its problems', listed, f'problems {R2["problems"]}; import-warn {body[:300]!r}')
    check('B1-AC1 R-B14 the import message is ok, not an error', T(page, 'import-msg').first.get_attribute('data-kind') == 'ok', msg)
    import_codes(page, [CODES['2']])
    check('B1-AC2 R-B14 a finished code shows no unfinished warning', not shown(T(page, 'import-warn')), txt(T(page, 'import-warn')))
    check('B1-AC1 R-B14 unfinished code is still imported', any(r['identity']['name'] == 'Unfin' for r in recs(page)), msg)


def t_r2_mana_high_max(page):
    """B20-AC2 B4-AC3 R-B16 (scenario kept without the potion, C1): restoring mana by amount on a crawler whose max mana is above 15."""
    fresh(page, [2])
    select(page, 'Marcus')
    edit(page, 'edit-stat-INT-enh', 20)
    edit(page, 'edit-mana', 0)
    open_heal(page)
    fill(T(page, 'mana-amount'), 15)
    T(page, 'mana-restore').click()
    close_sheet(page)
    check('B20-AC2 R-B16 restore 15 mana by amount gives 15 (max 20)', cur(page)['state']['mana'] == 15, cur(page)['state']['mana'])
    open_heal(page)
    T(page, 'mana-full').click()
    close_sheet(page)
    check('B20-AC2 B4-AC3 R-B16 restore to full gives max mana 20', cur(page)['state']['mana'] == 20, cur(page)['state']['mana'])


HEAL_SHEET_CONTROLS = {'heal-amount', 'heal-minus', 'heal-plus', 'heal-apply', 'heal-cast',
                       'mana-amount', 'mana-restore', 'mana-full', 'rest-hour', 'rest-short', 'rest-long', 'rest-day'}
# allowed in the heal sheet, not required: sheet-close (docs/TRACKER-UI.md section 4, closes either sheet) and heal-msg (C1-AC1 lists it;
# it only shows after a heal or rest)
HEAL_SHEET_OPTIONAL = {'sheet-close', 'heal-msg'}
# C1-AC1 (d234b12): what counts as an interactive element
INTERACTIVE = ('button, input, select, textarea, a, [data-act], [role="button"], [role="link"], [role="menuitem"], [tabindex]')


def heal_sheet_controls(page):
    """data-testid of every interactive element inside sheet-heal ('(none)' when it has no testid)."""
    return page.evaluate("""(sel) => { const s = document.querySelector('[data-testid="sheet-heal"]');
        return s ? [...s.querySelectorAll(sel)].map(e => e.getAttribute('data-testid') || '(none)') : null; }""", INTERACTIVE)


def t_c1_heal_sheet(page):
    """C1-AC1: the heal sheet holds the listed controls and no others (no preset potion buttons); heal-msg shows what a heal did."""
    fresh(page, [2])
    select(page, 'Marcus')  # slot 2, max mana 6, has Heal
    edit(page, 'edit-health', 9)
    open_heal(page)
    ids = heal_sheet_controls(page)
    got = set(ids or [])
    extra = sorted(got - HEAL_SHEET_CONTROLS - HEAL_SHEET_OPTIONAL)
    missing = sorted(HEAL_SHEET_CONTROLS - got)
    dupes = sorted({i for i in (ids or []) if ids.count(i) > 1})
    check('C1-AC1 the heal sheet holds exactly the listed controls (heal, Cast Heal, restore mana, four rests) and no others',
          ids is not None and not extra and not missing and not dupes, f'controls {ids}; extra {extra}; missing {missing}; duplicated {dupes}')
    check('C1-AC1 no potion control anywhere on the page', page.locator('[data-testid^="potion"]').count() == 0,
          page.evaluate("""() => [...document.querySelectorAll('[data-testid^="potion"]')].map(e => e.getAttribute('data-testid'))"""))
    fill(T(page, 'heal-amount'), 2)
    T(page, 'heal-apply').click()
    msg = page.locator('[data-testid="sheet-heal"] [data-testid="heal-msg"]')
    check('C1-AC1 heal-msg in the heal sheet says what the heal did (+2 slots, capped at 10/10)',
          shown(msg) and '10/10' in txt(msg) and cur(page)['state']['slotsLost'] == 0, f'heal-msg {txt(msg)!r}, state {cur(page)["state"]["slotsLost"]}')
    close_sheet(page)


def t_c1_cant_act(page):
    """C1-AC6: the Can't act card says any healing ends Dying (by amount, an ally's healing, or an item the GM hands out),
    so an ally is not named as the only way, and no potion is named."""
    fresh(page, [2])
    select(page, 'Marcus')
    edit(page, 'edit-health', 0)  # 0 slots starts Dying (B15)
    tab(page, 'status')
    card = T(page, 'cant-act')
    t = txt(card)
    check("C1-AC6 the Can't act card shows while Dying", shown(card) and cur(page)['state']['dying'] is not None, t)
    check("C1-AC6 the Can't act card says healing ends Dying", re.search(r'heal', t, re.I) and re.search(r'ends? Dying', t, re.I), t)
    check("C1-AC6/ZB3-AC1 the Can't act card names healing by amount, an ally's healing and an item the DM hands out",
          re.search(r'amount', t, re.I) and re.search(r'\bally|\ballies', t, re.I) and re.search(r'\bitem', t, re.I) and 'DM' in t, t)
    check("C1-AC6 the Can't act card names no potion", not re.search(r'potion', t, re.I), t)


INJURIES = ['Minor Injury', 'Major Injury', 'Long-Term Minor Injury', 'Long-Term Major Injury']


def t_c1_injuries(page):
    """C1-AC4: nothing ends an injury as a side effect of healing by amount (or Cast Heal, or restoring mana); reminder-clear does."""
    fresh(page, [2])
    select(page, 'Marcus')  # max mana 6, has Heal
    for kind in INJURIES:
        add_reminder(page, kind)
    check('C1-AC4 four injuries are in Reminders before healing', sorted(reminder_names(cur(page))) == sorted(INJURIES), reminder_names(cur(page)))
    edit(page, 'edit-health', 3)
    open_heal(page)
    fill(T(page, 'heal-amount'), 5)
    T(page, 'heal-apply').click()
    close_sheet(page)
    s = cur(page)['state']
    check('C1-AC4 healing by amount leaves every injury in Reminders', s['slotsLost'] == 2 and sorted(reminder_names(cur(page))) == sorted(INJURIES),
          f'slotsLost {s["slotsLost"]}, reminders {reminder_names(cur(page))}')
    open_heal(page)
    T(page, 'heal-cast').click()
    close_sheet(page)
    s = cur(page)['state']
    check('C1-AC4 Cast Heal leaves every injury in Reminders', s['slotsLost'] == 0 and s['mana'] == 5 and sorted(reminder_names(cur(page))) == sorted(INJURIES),
          f'slotsLost {s["slotsLost"]}, mana {s["mana"]}, reminders {reminder_names(cur(page))}')
    edit(page, 'edit-mana', 0)
    open_heal(page)
    fill(T(page, 'mana-amount'), 2)
    T(page, 'mana-restore').click()
    close_sheet(page)
    open_heal(page)
    T(page, 'mana-full').click()
    close_sheet(page)
    check('C1-AC4 restoring mana (an amount, then full) leaves every injury in Reminders',
          cur(page)['state']['mana'] == 6 and sorted(reminder_names(cur(page))) == sorted(INJURIES), f'mana {cur(page)["state"]["mana"]}, reminders {reminder_names(cur(page))}')
    tab(page, 'status')
    page.locator('[data-testid="reminder"][data-name="Minor Injury"] [data-testid="reminder-clear"]').first.click()
    check('C1-AC4 reminder-clear ends that injury by hand and leaves the others', sorted(reminder_names(cur(page))) == sorted(INJURIES[1:]),
          reminder_names(cur(page)))


AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
try:
    import axe_playwright_python as _axe_pkg
    AXE_PATHS.append(os.path.join(os.path.dirname(_axe_pkg.__file__), 'axe.min.js'))
except ImportError:
    pass
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)


def t_r2_banner_scroll(browser, vp):
    """N1 B2-AC2 B11-AC2 V-B1: no sideways scroll on any screen while the can't-save banner shows."""
    ctx, p = new_page(browser, vp, "Storage.prototype.setItem = function () { throw new DOMException('blocked', 'QuotaExceededError'); };", 'r2-banner')
    p.goto(URL)
    p.wait_for_selector('[data-testid="app-title"]')
    import_codes(p, [CODES['1'], CODES['2']])
    check('B11-AC2 V-B1 banner is showing for the scroll checks', shown(T(p, 'save-banner')))
    select(p, 'Rex')
    for v in ('party', 'status', 'roll', 'log', 'edit'):
        tab(p, v)
        check(f'N1 B2-AC2 V-B1 {v} has no sideways scroll with the banner showing', no_hscroll(p),
              p.evaluate('() => document.documentElement.scrollWidth'))
    for sheet in ('open-damage', 'open-heal'):
        tab(p, 'status')
        T(p, sheet).click()
        check(f'N1 B2-AC2 V-B1 {sheet} sheet has no sideways scroll with the banner showing', no_hscroll(p),
              p.evaluate('() => document.documentElement.scrollWidth'))
        close_sheet(p)
    ctx.close()


def t_r2_axe(browser, vp):
    """N2 V-N2: axe-core on each screen at this size, light and dark; fails on serious or critical violations (colour contrast included)."""
    if not check('N2 V-N2 axe-core available (vendor/node_modules/axe-core or pip axe-playwright-python)', AXE is not None, AXE_PATHS):
        return
    for scheme in ('light', 'dark'):
        ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
        setup(ctx)
        p = ctx.new_page()
        watch(p, f'axe-{scheme}@{vp[0]}')
        p.goto(URL)
        p.wait_for_selector('[data-testid="app-title"]')
        import_codes(p, [CODES['1'], CODES['2']])
        select(p, 'Rex')
        take(p, 12, dr=0)
        pick(p, 'attack', 'Warhammer')
        roll(p, d20s(14))
        T(p, 'degree-success').click()
        done(p)
        screens = [('party', None), ('status', None), ('roll', None), ('roll-result', None), ('log', None), ('edit', None),
                   ('damage sheet', 'open-damage'), ('heal sheet', 'open-heal')]
        for name, sheet in screens:
            close_sheet(p)
            if name == 'roll-result':
                pick(p, 'attack', 'Warhammer')
                roll(p, d20s(14))
                T(p, 'degree-success').click()
            elif sheet:
                tab(p, 'status')
                T(p, sheet).click()
            else:
                tab(p, name)
            inject_axe(p, AXE)
            v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                  .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
            check(f'N2 V-N2 axe: {name} ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
            done(p)
        close_sheet(p)
        ctx.close()


def t_r2_toast_and_mod(page):
    """V-N3 the toast clears when switching crawler; V-N4 B14-AC1 the per-roll modifier resets to 0 after a roll."""
    fresh(page, [1, 2])
    select(page, 'Rex')
    take(page, 9, dr=0)
    open_heal(page)
    fill(T(page, 'heal-amount'), 1)
    T(page, 'heal-apply').click()
    close_sheet(page)
    old = txt(T(page, 'toast'))
    select(page, 'Marcus')
    now = txt(T(page, 'toast')) if shown(T(page, 'toast')) else ''
    check('V-N3 the toast clears when switching crawler', now == '', f'before {old!r}, after switching {now!r}')
    select(page, 'Rex')
    pick(page, 'stat', 'STR')
    t1 = roll(page, d20s(11), mod=1)
    done(page)
    val = T(page, 'roll-mod').first.input_value() if T(page, 'roll-mod').count() else None
    set_rng(page, d20s(11))
    T(page, 'roll-go').click()
    t2 = num(txt(T(page, 'result-total')))
    done(page)
    check('B14-AC1 V-N4 the per-roll modifier resets to 0 after a roll', t1 == 14 and val in ('0', '') and t2 == 13,
          f'first total {t1}, roll-mod after {val!r}, next total {t2}')


# ------------------------------------------------------------------ F2: shared play actions in this-device mode
# SPEC F2-AC6: this-device mode makes every crawler change through LocalStore.apply -> DCCActions.applyOp, and the
# __dccTracker hook (setRng included) works as before. The init script below wraps DCCActions.applyOp as the page's
# rules script defines it (the global `var DCCActions` assignment goes through this setter), and records the type of
# every op the page applies. F2-AC5: log entries carry `by`. F2-AC8: applyOp in the page gives the same outcomes and
# state as in Node for a fixed seed (tests/support/f2-fixed.mjs, run in both places).
F2_SPY = """(() => { window.__f2ops = []; let v;
  Object.defineProperty(window, 'DCCActions', { configurable: true, enumerable: true,
    get() { return v; },
    set(x) {
      if (!x || typeof x.applyOp !== 'function') { v = x; return; }
      const orig = x.applyOp, w = Object.assign({}, x);
      w.applyOp = function (state, op, ctx) {
        const rec = { type: op && op.type, ok: true };
        window.__f2ops.push(rec);
        try { return orig.apply(x, arguments); } catch (e) { rec.ok = false; rec.code = String(e && e.message); throw e; }
      };
      v = w;
    } });
})();"""
F2_FIXED = open(ROOT + '/tests/support/f2-fixed.mjs', encoding='utf-8').read().replace('export function runFixed', 'function runFixed')
F2_SEED = 20261210


def f2_node_fixed():
    js = ("import { runFixed } from %s; import { createRequire } from 'node:module';"
          "const r = createRequire(%s);"
          "const m = { DCCPlay: r('./src/rules/play.js'), DCCSamples: r('./src/rules/samples.js'), DCCActions: r('./src/rules/actions.js') };"
          "process.stdout.write(JSON.stringify(runFixed(m, %d)));") % (
        json.dumps('file://' + ROOT + '/tests/support/f2-fixed.mjs'), json.dumps(ROOT + '/'), F2_SEED)
    out = subprocess.run(['node', '--input-type=module', '-e', js], capture_output=True, text=True, cwd=ROOT)
    if out.returncode != 0:
        raise RuntimeError('node run of the fixed sequence failed: ' + (out.stderr or '')[-300:])
    return json.loads(out.stdout)


def f2_ops(page):
    return page.evaluate('window.__f2ops || []')


def f2_step(page, label, want, do):
    """Run `do`, then check the page applied an op of type `want` through DCCActions.applyOp."""
    n = len(f2_ops(page))
    do()
    new = f2_ops(page)[n:]
    check(f'F2-AC6 {label} goes through DCCActions.applyOp as a "{want}" op', any(o.get('type') == want and o.get('ok') for o in new),
          new or 'no applyOp call recorded')


def t_f2_local(browser, vp):
    ctx, p = new_page(browser, vp, F2_SPY, 'f2')
    try:
        p.goto(URL)
        p.wait_for_selector('[data-testid="app-title"]')
        api = p.evaluate("""() => { const A = window.DCCActions;
            return A ? [typeof A.applyOp, typeof A.newState, !!A.OPS].join(',') : 'missing'; }""")
        check('F2-AC6 the tracker page loads DCCActions (applyOp, newState, OPS)', api == 'function,function,true', api)
        reset(p)
        f2_step(p, 'importing a DCC5. code', 'import', lambda: import_codes(p, [CODES['1']]))
        select(p, 'Rex')  # CON 6: slot value 3, DR 0
        f2_step(p, 'taking damage', 'damage', lambda: take(p, 14))
        check('F2-AC6 B3-AC2 damage through applyOp: slot value 3, 14 damage, 4 slots lost', cur(p)['state']['slotsLost'] == 4,
              cur(p)['state']['slotsLost'])
        f2_step(p, 'undo', 'undo', lambda: (tab(p, 'status'), T(p, 'undo').click()))
        check('F2-AC6 B3-AC5 undo through applyOp restores health', cur(p)['state']['slotsLost'] == 0, cur(p)['state']['slotsLost'])
        take(p, 14)

        def heal_one():
            open_heal(p)
            fill(T(p, 'heal-amount'), 1)
            T(p, 'heal-apply').click()
            close_sheet(p)
        f2_step(p, 'healing by slots', 'heal', heal_one)
        check('F2-AC6 B4-AC1 heal 1 slot through applyOp', cur(p)['state']['slotsLost'] == 3, cur(p)['state']['slotsLost'])

        def rest_hour():
            open_heal(p)
            T(p, 'rest-hour').click()
            close_sheet(p)
        f2_step(p, 'a calm hour rest', 'rest', rest_hour)
        f2_step(p, 'AI Favor plus', 'adjust', lambda: (tab(p, 'status'), T(p, 'ai-plus').click()))
        check('F2-AC6 B19-AC1 AI Favor +1 through applyOp', cur(p)['state']['aiFavor'] == 2, cur(p)['state']['aiFavor'])
        f2_step(p, 'switching In combat on', 'round', lambda: (tab(p, 'status'), toggle(T(p, 'combat-toggle'), True)))
        f2_step(p, 'adding a reminder', 'reminderAdd', lambda: add_reminder(p, 'Held'))
        f2_step(p, 'editing the Level', 'edit', lambda: edit(p, 'edit-level', 2))
        check('F2-AC6 B15-AC1 Level edit through applyOp', cur(p)['state']['level'] == 2, cur(p)['state']['level'])
        totals = []

        def attack():
            pick(p, 'attack', 'Warhammer')
            totals.append(roll(p, d20s(14)))
        f2_step(p, 'an attack roll', 'roll', attack)
        check('F2-AC6 __dccTracker.setRng still drives the dice: Warhammer d20 14 + 3 + 2 = 19', totals == [19], totals)

        def hit():
            set_rng(p, [], 0.0)
            T(p, 'degree-success').click()
        f2_step(p, 'calling the degree', 'degree', hit)
        check('F2-AC6 B5-AC2 the hit rolls damage through applyOp (all ones: 1 + 1 + 2 = 4)', num(txt(T(p, 'damage-total'))) == 4,
              txt(T(p, 'damage-working')))
        done(p)
        log = p.evaluate('window.__dccTracker.log()')
        check('F2-AC5 every log entry keeps the stage 1 fields and adds by', bool(log) and all(
            all(k in e for k in ('t', 'who', 'what', 'kind', 'dice', 'total', 'degree', 'typed', 'by')) for e in log),
            log[:2])
        refused = [o for o in f2_ops(p) if not o.get('ok')]
        check('F2-AC6 the page sent no op that applyOp refused during normal play', not refused, refused[:5])
        # F2-AC8: the same fixed sequence in the page and in Node
        try:
            want = f2_node_fixed()
        except Exception as e:  # noqa: BLE001
            check('F2-AC8 the fixed op sequence runs in Node (src/rules/actions.js)', False, e)
            return
        got = p.evaluate("""(seed) => { %s
            if (!window.DCCSamples || !window.DCCActions) return 'DCCSamples or DCCActions missing in the page';
            return JSON.stringify(runFixed({ DCCPlay: window.DCCPlay, DCCSamples: window.DCCSamples, DCCActions: window.DCCActions }, seed)); }"""
                         % F2_FIXED, F2_SEED)
        got = json.loads(got) if got.startswith('{') else got
        check('F2-AC8 applyOp in the page gives the same outcomes and state as in Node for a fixed seed', got == want,
              got if isinstance(got, str) else 'outcomes or state differ')
    finally:
        ctx.close()


# ------------------------------------------------------------------ main
def main():
    global VW
    print(f'# test_tracker.py seed {SEED} {mode_label() if SERVED else "page " + PAGE}', flush=True)
    if SERVED:
        v8cov.reset()  # served mode collects V8 page-script coverage (review-F4 decision 7)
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
                section('R-B4', t_r2_typed_reroll, page)
                section('R-B5', t_r2_proto_names, page)
                section('R-B6', t_r2_rank0, page)
                section('R-B19', t_r2_heal_dead, page)
                section('R-B14', t_r2_unfinished, page)
                section('R-B16', t_r2_mana_high_max, page)
                section('C1-AC1', t_c1_heal_sheet, page)
                section('C1-AC4', t_c1_injuries, page)
                section('C1-AC6', t_c1_cant_act, page)
                section('V-N3', t_r2_toast_and_mod, page)
                if vp[0] == 1200:  # the slow play-built long-list run once
                    section('R-B1', t_r2_long_lists_ui, page)
                hosts = sorted({re.sub(r'^\w+://([^/]+).*$', r'\1', u) for u in outside})
                if SERVED:
                    check('N7 F1-AC4 the served page requests nothing from another origin (fonts are self-hosted)', not hosts, hosts)
                else:
                    check('N7 the page requests nothing outside except Google Fonts', all(h in ('fonts.googleapis.com', 'fonts.gstatic.com') for h in hosts), hosts)
                ctx.close()
                section('R-B1 stored', t_r2_long_lists_stored, browser, vp)
                section('R-B2', t_r2_partial_save, browser, vp)
                section('R-B7', t_r2_blocked_at_load, browser, vp)
                section('R-B3', t_r2_two_tabs, browser, vp)
                section('R-B8', t_r2_tampered_log, browser, vp)
                section('V-B1', t_r2_banner_scroll, browser, vp)
                if vp[0] == 390:
                    section('V-N2', t_r2_axe, browser, vp)
                section('N1', t_themes, browser, vp)
                section('F2-AC6', t_f2_local, browser, vp)
            browser.close()
        VW = ''
        check('N8 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
        served_checks(check, 'tracker suite')
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_tracker.json', 'w') as f:
        json.dump({'suite': 'test_tracker', 'seed': SEED, 'page': PAGE, 'mode': mode_label(), 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
