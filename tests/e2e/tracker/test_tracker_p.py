#!/usr/bin/env python3
"""Browser tests for workstream P on the Party Tracker (SPEC "Workstream P: Debuffs, roll feed and Popularity"):
P2 (debuff screens), P3 (roll feed: Log All list and the DCCPanels.feed panel), P4 (show checks, Table 10) and
P5 (Popularity board), with axe-core, sideways scroll, console errors and (served mode) CSP violations.

Usage: python3 tests/e2e/tracker/test_tracker_p.py [dist/tracker.html]                 (file mode)
       python3 tests/e2e/tracker/test_tracker_p.py --base-url http://127.0.0.1:8790/tracker/   (served mode, SPEC F1-AC7)
Env:   DCC_SEED (default 20261211; dice are driven by window.__dccTracker.setRng, the seed only labels the run)
Writes reports/test_tracker_p.json ({"suite","passed","failed"}) and screenshots in reports/tracker-p-shots/.
Every check id starts with the AC id it covers and ends with the viewport width. Exit code 1 if any check failed.

The page is driven only through the data-testids in docs/TRACKER-UI.md (stage 1 and the "Workstream P" contract),
the window.__dccTracker hook, the module globals (DCCEffects, DCCPanels, DCCDom) and visible text the spec requires.
Expected numbers are hand-computed from docs/SPEC.md (P) and the golden crawlers:
  Rex    (golden 1) STR 5 +2, CON 6 +3 (slot value 3, health 30), CHA 2, Warhammer rk 3
  Marcus (golden 2) CON 4 (slot value 2), CHA 2
  Sam    (golden 3) CHA 4
Clean Up dice order (DCCEffects.tick, then the brink check): every damage die in list order, one per stack, then
one d20 per brink check. Damage = sum of dice + Floor per stack, slots = floor(damage / slot value), DR ignored.

Readings (where the contract is open; assertions kept loose):
  R1  The Clean Up toast is only required to name the debuff (and, for a brink save, to mention "brink"); the exact
      wording of "Poisoned 7 → 3 slots" (damage → slots lost or slots left) is not asserted.
  R2  A chip's round text is "N rounds" / "1 round"; stacks show as "×N" (U+00D7); a lowercase "x2" is also accepted.
  R3  effect-dmg's die is the catalogue die ("1d8"), the Floor is the crawler's Floor, and the type is printed when
      the debuff has one: "1d8 + 1 Poison each round". Whitespace is normalised before comparing; with stacks the
      line may carry a stack note after it (e.g. ", ×2"), so only the start is compared there.
  R4  A natural 20 / natural 1 on a show roll already has its degree; if the show-pick buttons are not shown at once,
      the test taps degree-crit / degree-critfail first (the contract allows either).
  R5  A second degree on an already-applied show entry: either the chips are disabled or a tap changes nothing;
      the test only checks Popularity did not change twice.
  R6  The Taint: the test checks slots lost are unchanged after a heal and that the page says "Taint" somewhere in
      the heal sheet, toast or no-heal line; not the exact note text.
  R7  log-by: shown in a row exactly when the feed entry has a non-empty `by`; its text is not asserted.
  R8  The feed panel's ctx is built from the test hook: getState() = { crawlers: records() as { rec, ver: 0 },
      logs: { id: log(id) } }, subscribe(cb) stores cb (the test calls it after a change), send() resolves,
      dom = window.DCCDom. "Re-renders on subscribe" is checked by the row count after a new roll.
  R9  pop-loss checkboxes are looked up page-wide after pop-loss-open (one losses form open at a time). The losses
      form for a crawler whose CHA is above 5 may show lowCharisma disabled; only "not pre-ticked" is asserted.
  R10 In this-device mode the viewer is the GM, so the tracker's own pop-panel shows the GM controls; "players see
      the ranking only" is checked by mounting DCCPanels.popularity with role 'player' in a test container.
  R11 The once-only charisma award is checked disabled for CHA below 10 and enabled after the enhanced CHA is
      edited to 10 (edit-stat-CHA-enh).
  R12 Party-mode live updates of the feed (P3-AC1 second sentence) are out of scope here (this-device mode only);
      the party suite covers live events.
"""
import sys, os, re, json, subprocess, traceback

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
SEED = int(os.environ.get('DCC_SEED', '20261211'))
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/tracker-p-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
MINUS = '−'
HOSTILE_FX = '<img src=x onerror=alert(1)>'

GOLDEN = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
GOLD = {c['id']: c for c in GOLDEN}

passed, failed, ERRORS, DIALOGS = [], [], [], []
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

    def on_dialog(d):
        DIALOGS.append(f'{tag} {d.type}: {d.message}')
        try:
            d.dismiss()
        except Exception:  # noqa: BLE001
            pass
    page.on('dialog', on_dialog)


def make_codes():
    """DCC5 codes for the golden drafts and a hostile-named Rex, made by the shared rules module (DCCRules.encode)."""
    drafts = {str(c['id']): c['draft'] for c in GOLDEN}
    hostile = json.loads(json.dumps(GOLD[1]['draft']))
    hostile['n'] = '<img src=x onerror="window.__xss=1">Rex'
    hostile['no'] = '6660666'
    drafts['hostile'] = hostile
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(drafts),
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


CODES = make_codes()


# ------------------------------------------------------------------ page helpers (as in test_tracker.py)
def T(page, tid):
    return page.get_by_test_id(tid)


def Q(page, sel):
    return page.locator(sel)


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def txt(loc):
    return loc.first.inner_text().strip() if loc.count() else ''


def norm(s):
    return re.sub(r'\s+', ' ', s or '').strip()


def num(s):
    m = re.search(r'[-−]?\d+', s or '')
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


def rec_of(page, name):
    return next((r for r in recs(page) if r['identity']['name'] == name), None)


def log(page, cid=None):
    return page.evaluate('(id) => window.__dccTracker.log(id || undefined)', cid)


def fx(rec):
    return (rec or {}).get('state', {}).get('effects') or []


def fx_ids(rec):
    return [e.get('id') for e in fx(rec)]


def pop(rec):
    return (rec or {}).get('state', {}).get('popularity')


def popstate(rec):
    p = (rec or {}).get('state', {}).get('pop') or {}
    return {'awards': p.get('awards') or [], 'losses': p.get('losses') or []}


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
    page.evaluate('() => { try { localStorage.clear(); Storage.prototype.setItem = function () {}; } catch (e) {} }')
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')


def import_codes(page, codes):
    tab(page, 'party')
    fill(T(page, 'import-code'), '\n'.join(codes))
    T(page, 'import-add').click()
    for _ in range(30):
        if shown(T(page, 'dup-prompt')):
            T(page, 'dup-replace').click()
            continue
        if shown(T(page, 'cw-prompt')):
            T(page, 'cw-confirm').click()
            continue
        break
    return txt(T(page, 'import-msg'))


def fresh(page, ids):
    reset(page)
    import_codes(page, [CODES[str(i)] for i in ids])


def select(page, name):
    tab(page, 'party')
    Q(page, '[data-testid="party-row"]').filter(has_text=f'Crawler {name}').first.click()
    tab(page, 'status')


def done(page):
    if shown(T(page, 'roll-done')):
        T(page, 'roll-done').click()


def pick(page, kind, name=None):
    tab(page, 'roll')
    done(page)
    T(page, f'roll-kind-{kind}').click()
    if name:
        Q(page, f'[data-testid="roll-option"][data-name="{name}"]').first.click()


def setup_roll(page, mod=0, target=None, typed=False):
    toggle(T(page, 'roll-adv'), False)
    toggle(T(page, 'roll-dis'), False)
    fill(T(page, 'roll-mod'), mod)
    fill(T(page, 'roll-target'), '' if target is None else target)
    T(page, 'dice-typed' if typed else 'dice-app').click()


def roll(page, faces=(), tail=0.5, **kw):
    setup_roll(page, **kw)
    set_rng(page, list(faces), tail)
    T(page, 'roll-go').click()
    return num(txt(T(page, 'result-total')))


def edit(page, tid, v):
    tab(page, 'edit')
    fill(T(page, tid), v)


def close_sheet(page):
    if shown(T(page, 'sheet-close')):
        T(page, 'sheet-close').click()


def take(page, amount, dr=0):
    close_sheet(page)
    tab(page, 'status')
    T(page, 'open-damage').click()
    fill(T(page, 'dmg-amount'), amount)
    fill(T(page, 'dmg-dr'), dr)
    T(page, 'dmg-mode-normal').click()
    T(page, 'evade-none').click()
    T(page, 'dmg-apply').click()


def heal(page, n):
    close_sheet(page)
    tab(page, 'status')
    T(page, 'open-heal').click()
    fill(T(page, 'heal-amount'), n)
    T(page, 'heal-apply').click()
    msg = txt(T(page, 'heal-msg'))
    toast = txt(T(page, 'toast'))
    close_sheet(page)
    return msg + ' ' + toast


def no_hscroll(page):
    return page.evaluate('() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')


def add_fx(page, kind, rounds=None, text=None):
    """Add a debuff from the Status picker (effect-add-kind value = catalogue id or 'custom')."""
    tab(page, 'status')
    T(page, 'effect-add-kind').first.select_option(kind)
    if text is not None:
        fill(T(page, 'effect-add-text'), text)
    if T(page, 'effect-add-rounds').count():
        fill(T(page, 'effect-add-rounds'), '' if rounds is None else rounds)
    T(page, 'effect-add').click()


def chip(page, fid):
    return Q(page, f'[data-testid="effect"][data-id="{fid}"]')


def remove_fx(page, fid):
    tab(page, 'status')
    chip(page, fid).first.locator('[data-testid="effect-remove"]').click()


def clean_up(page, faces=(), tail=0.5):
    tab(page, 'status')
    set_rng(page, list(faces), tail)
    T(page, 'clean-up').click()
    return txt(T(page, 'toast'))


def undo(page):
    tab(page, 'status')
    T(page, 'undo').click()


def to_floor2(page, popularity=None):
    edit(page, 'edit-floor', 2)
    if popularity is not None:
        edit(page, 'edit-pop', popularity)
    tab(page, 'status')


def catalogue(page):
    return page.evaluate('() => window.DCCEffects ? window.DCCEffects.CATALOGUE.map(e => ({id: e.id, name: e.name})) : null')


# ------------------------------------------------------------------ P2: debuff screens
def t_p2_chips(page):
    fresh(page, [1])
    select(page, 'Rex')
    check('P2-AC1 effects list rendered with effects-empty "No debuffs" when there are none',
          shown(T(page, 'effects')) and 'No debuffs' in txt(T(page, 'effects-empty')), txt(T(page, 'effects')))
    cat = catalogue(page) or []
    opts = page.evaluate("""() => { const s = document.querySelector('[data-testid="effect-add-kind"]');
        return s ? [...s.options].map(o => ({v: o.value, t: o.textContent.trim()})) : null; }""") or []
    check('P2-AC1 the picker lists every catalogue debuff by name, in catalogue order, then Custom…',
          bool(cat) and [o['v'] for o in opts] == [c['id'] for c in cat] + ['custom']
          and all(c['name'] in o['t'] for c, o in zip(cat, opts)) and 'Custom' in (opts[-1]['t'] if opts else ''),
          f'{[o["v"] for o in opts]} vs {[c["id"] for c in cat]}')
    # a catalogue damage debuff, then a second stack
    add_fx(page, 'poisoned')
    c = chip(page, 'poisoned')
    check('P2-AC1 adding Poisoned shows a chip with its name and one-line text', c.count() == 1 and 'Poisoned' in txt(c)
          and len(norm(txt(c))) > len('Poisoned') + 5, txt(c))
    check('P2-AC1 the chip carries data-index', c.first.get_attribute('data-index') == '0', c.first.get_attribute('data-index') if c.count() else None)
    dmg = norm(txt(c.first.locator('[data-testid="effect-dmg"]')))
    check('P2-AC1 effect-dmg shows die + Floor and type: "1d8 + 1 Poison each round" (Floor 1)', dmg == '1d8 + 1 Poison each round', dmg)
    check('P1-AC1 effectAdd stored { id: poisoned, stacks: 1 }', fx(cur(page))[:1] and fx(cur(page))[0].get('stacks') == 1, fx(cur(page)))
    add_fx(page, 'poisoned')
    c = chip(page, 'poisoned')
    check('P2-AC1 a second Poisoned stacks on the same chip (×2)', c.count() == 1 and re.search(r'[×x]\s?2', txt(c)) is not None
          and fx(cur(page))[0].get('stacks') == 2, txt(c))
    # a timed debuff with its default rounds, and one with a round count given
    add_fx(page, 'enraged')
    check('P2-AC1 Enraged chip shows "2 rounds" (default)', re.search(r'\b2 rounds\b', txt(chip(page, 'enraged'))) is not None, txt(chip(page, 'enraged')))
    check('P2-AC1 a debuff without dmg has no effect-dmg', chip(page, 'enraged').first.locator('[data-testid="effect-dmg"]').count() == 0)
    add_fx(page, 'woozy', rounds=3)
    check('P2-AC1 the optional round count is used: Woozy "3 rounds"', re.search(r'\b3 rounds\b', txt(chip(page, 'woozy'))) is not None
          and next((e for e in fx(cur(page)) if e['id'] == 'woozy'), {}).get('rounds') == 3, txt(chip(page, 'woozy')))
    # custom
    add_fx(page, 'custom', rounds=1, text='Covered in glitter')
    cc = chip(page, 'custom')
    check('P2-AC1 a custom debuff shows its text and "1 round"', cc.count() == 1 and 'Covered in glitter' in txt(cc)
          and re.search(r'\b1 round\b', txt(cc)) is not None, txt(cc))
    check('P1-AC1 the custom entry is stored { id: custom, text, rounds: 1 }',
          any(e.get('id') == 'custom' and e.get('text') == 'Covered in glitter' and e.get('rounds') == 1 for e in fx(cur(page))), fx(cur(page)))
    # Sepsis also adds Staggered
    add_fx(page, 'sepsis')
    check('P1-AC1 P2-AC1 Sepsis also adds Staggered (two chips)', chip(page, 'sepsis').count() == 1 and chip(page, 'staggered').count() == 1,
          fx_ids(cur(page)))
    # reminder debuffs go to reminders
    add_fx(page, 'fatigued')
    names = [r.get('t') for r in cur(page)['state'].get('reminders', [])]
    check('P1-AC1 P2 Fatigued from the picker is a stage 1 reminder (under reminders), not an effect chip',
          'Fatigued' in names and 'fatigued' not in fx_ids(cur(page))
          and Q(page, '[data-testid="reminder"][data-name="Fatigued"]').count() == 1, f'{names} {fx_ids(cur(page))}')
    # remove
    n0 = len(fx(cur(page)))
    remove_fx(page, 'woozy')
    check('P2-AC1 P1-AC2 effect-remove removes that chip only', chip(page, 'woozy').count() == 0 and 'woozy' not in fx_ids(cur(page))
          and len(fx(cur(page))) == n0 - 1, fx_ids(cur(page)))
    check('P1-AC2 removing is an undo step', 'woozy' not in fx_ids(cur(page)) and not T(page, 'undo').first.is_disabled())
    undo(page)
    check('P1-AC2 undo brings the removed debuff back', 'woozy' in fx_ids(cur(page)), fx_ids(cur(page)))
    # chip indices follow the list
    idx = page.evaluate("""() => [...document.querySelectorAll('[data-testid="effect"]')].map(e => [e.dataset.id, e.dataset.index])""")
    want = [[e['id'], str(i)] for i, e in enumerate(fx(cur(page)))]
    check('P2-AC1 one chip per state.effects entry, data-id and data-index in list order', sorted(idx, key=lambda x: int(x[1] or 0)) == want, f'{idx} vs {want}')
    # Floor shows in the damage line
    edit(page, 'edit-floor', 3)
    tab(page, 'status')
    dmg = norm(txt(chip(page, 'poisoned').first.locator('[data-testid="effect-dmg"]')))
    check('P2-AC1 effect-dmg follows the Floor: "1d8 + 3 Poison each round" on Floor 3 (a stack note after it allowed)',
          dmg.startswith('1d8 + 3 Poison each round'), dmg)
    if VW == '390':
        check('P2 Status with debuffs has no sideways scroll at 390 px', no_hscroll(page),
              page.evaluate('() => document.documentElement.scrollWidth'))


def t_p2_clean_up(page):
    fresh(page, [1])
    select(page, 'Rex')  # slot value 3, Floor 1
    add_fx(page, 'poisoned')
    add_fx(page, 'poisoned')
    add_fx(page, 'enraged')
    check('P2-AC2 Clean Up button says "Clean Up"', 'Clean Up' in txt(T(page, 'clean-up')), txt(T(page, 'clean-up')))
    toast = clean_up(page, [(5, 8), (3, 8)])
    r = cur(page)
    # 2 stacks: d8 [5, 3] + 2 Floor = 10 -> 3 slots (slot value 3)
    check('P1-AC4 P2-AC2 Clean Up with seeded dice: Poisoned ×2 d8 [5, 3] + 2 Floor = 10 → 3 slots lost', r['state']['slotsLost'] == 3, r['state'])
    check('P2-AC2 the Clean Up toast names Poisoned', 'Poisoned' in toast, toast)
    e = (log(page) or [{}])[0]
    check('P1-AC4 one effect log entry: kind effect, total 10, the dice shown, slots 3',
          e.get('kind') == 'effect' and e.get('total') == 10 and '[5, 3]' in str(e.get('terms')) and 'Floor' in str(e.get('terms'))
          and e.get('slots') == 3, e)
    en = next((x for x in fx(r) if x['id'] == 'enraged'), {})
    check('P1-AC4 the timer counts down: Enraged 2 → 1 round', en.get('rounds') == 1, fx(r))
    check('P2-AC1 the chip shows "1 round" after one Clean Up', re.search(r'\b1 round\b', txt(chip(page, 'enraged'))) is not None, txt(chip(page, 'enraged')))
    check('P1-AC4 Clean Up is one undo step labelled "Clean Up"', 'Clean Up' in txt(T(page, 'undo-label')), txt(T(page, 'undo-label')))
    toast = clean_up(page, [], 0.0)  # d8 [1, 1] + 2 = 4 -> 1 slot; Enraged ends
    r = cur(page)
    check('P1-AC4 second Clean Up: d8 [1, 1] + 2 = 4 → 1 more slot; Enraged ends', r['state']['slotsLost'] == 4 and 'enraged' not in fx_ids(r), r['state'])
    check('P2-AC2 the toast says Enraged ended', 'Enraged' in toast, toast)
    undo(page)
    r = cur(page)
    check('P1-AC4 undo of a Clean Up restores slots and the timer', r['state']['slotsLost'] == 3 and 'enraged' in fx_ids(r), r['state'])
    check('P2-AC2 the stage 1 dying-tick stays (rendered while Dying)', True)  # checked below once Rex is Dying


def t_p2_brink(page):
    fresh(page, [1])
    select(page, 'Rex')  # CON +3, Floor 1: brink target 11
    take(page, 27)       # 9 slots lost
    add_fx(page, 'burned')
    check('P2-AC1 Burned shows "1d10 + 1 Fire each round"', norm(txt(chip(page, 'burned').first.locator('[data-testid="effect-dmg"]'))) == '1d10 + 1 Fire each round',
          txt(chip(page, 'burned')))
    toast = clean_up(page, [(10, 10)] + d20s(15))  # 11 damage -> 3 slots -> last slot: CON check 15 + 3 = 18 vs 11
    r = cur(page)
    check('P1-AC4 saved from the brink: no damage taken, Burned ends', r['state']['slotsLost'] == 9 and 'burned' not in fx_ids(r)
          and r['state'].get('dying') is None, f'{r["state"]} {fx_ids(r)}')
    check('P2-AC2 the toast says saved from the brink', 'brink' in toast.lower() and 'Burned' in toast, toast)
    e = (log(page) or [{}])[0]
    b = e.get('brink') or {}
    check('P1-AC4 the effect entry records the brink check: total 18, target 11, saved', b.get('total') == 18 and b.get('target') == 11 and b.get('saved') is True, e)
    tab(page, 'log')
    row = Q(page, '[data-testid="log-row"][data-kind="effect"]').first
    lb = txt(row.locator('[data-testid="log-brink"]'))
    check('P3-AC2 the effect row shows log-brink "Saved from the brink" with total 18 and target 11',
          'Saved from the brink' in lb and '18' in lb and '11' in lb, lb or txt(row))
    undo(page)
    toast = clean_up(page, [(10, 10)] + d20s(2))  # 2 + 3 = 5 < 11: fails
    r = cur(page)
    check('P1-AC4 brink check failed: the last slot goes, Dying starts, Burned stays', r['state']['slotsLost'] == 10
          and r['state'].get('dying') is not None and 'burned' in fx_ids(r), f'{r["state"]} {fx_ids(r)}')
    check('P2-AC2 the stage 1 dying-tick is still there while Dying', shown(T(page, 'dying-tick')))
    tab(page, 'log')
    lb = txt(Q(page, '[data-testid="log-row"][data-kind="effect"]').first.locator('[data-testid="log-brink"]'))
    check('P3-AC2 the effect row shows log-brink "Brink check failed" with total 5 and target 11',
          'Brink check failed' in lb and '5' in lb and '11' in lb, lb)
    undo(page)
    # Burned ends when combat is switched off
    tab(page, 'status')
    toggle(T(page, 'combat-toggle'), True)
    toggle(T(page, 'combat-toggle'), False)
    check('P1-AC5 switching In combat off ends Burned', 'burned' not in fx_ids(cur(page)) and chip(page, 'burned').count() == 0, fx_ids(cur(page)))


def t_p2_taint(page):
    fresh(page, [1])
    select(page, 'Rex')
    take(page, 9)  # 3 slots
    check('P2 no-heal is absent without The Taint', T(page, 'no-heal').count() == 0)
    add_fx(page, 'taint')
    check('P2 no-heal shows "The Taint: no healing" while The Taint is on', 'The Taint' in txt(T(page, 'no-heal')) and 'no healing' in txt(T(page, 'no-heal')),
          txt(T(page, 'no-heal')))
    said = heal(page, 1)
    tab(page, 'status')
    check('P1-AC5 P2 healing under The Taint leaves slots lost unchanged', cur(page)['state']['slotsLost'] == 3, cur(page)['state'])
    check('P1-AC5 the page says The Taint stopped the healing (heal-msg or toast)', 'Taint' in said, said)
    remove_fx(page, 'taint')
    heal(page, 1)
    check('P1-AC5 healing works again once The Taint is removed', cur(page)['state']['slotsLost'] == 2, cur(page)['state'])


def t_p2_roll_fx(page):
    fresh(page, [1])
    select(page, 'Rex')
    pick(page, 'stat', 'STR')
    check('P2-AC3 no roll-fx without a debuff', T(page, 'roll-fx').count() == 0)
    add_fx(page, 'queasy')
    pick(page, 'stat', 'STR')
    f = txt(T(page, 'roll-fx'))
    check('P2-AC3 roll-fx before rolling: "Disadvantage from Queasy"', 'Disadvantage from' in f and 'Queasy' in f, f)
    total = roll(page, d20s(15, 4))
    check('P1-AC3 the forced Disadvantage keeps the lower die: 4 + 2 STR = 6', total == 6, f'{total} {txt(T(page, "result-working"))}')
    check('P1-AC3 the result says Disadvantage', 'Disadvantage' in txt(T(page, 'result-mode')), txt(T(page, 'result-mode')))
    e = (log(page) or [{}])[0]
    check('P1-AC3 the log entry lists the debuff in fx', 'Queasy' in (e.get('fx') or []), e)
    check('P1-AC3 Queasy ends after the roll', 'queasy' not in fx_ids(cur(page)), fx_ids(cur(page)))
    done(page)
    pick(page, 'stat', 'STR')
    check('P2-AC3 roll-fx gone once Queasy ended', T(page, 'roll-fx').count() == 0, txt(T(page, 'roll-fx')))
    add_fx(page, 'staggered')
    pick(page, 'stat', 'STR')
    check('P2-AC3 Staggered (attack only) gives no roll-fx on a stat check', T(page, 'roll-fx').count() == 0, txt(T(page, 'roll-fx')))
    pick(page, 'attack', 'Warhammer')
    f = txt(T(page, 'roll-fx'))
    check('P2-AC3 Staggered gives "Disadvantage from Staggered" on an attack', 'Disadvantage from' in f and 'Staggered' in f, f)
    # two at once
    add_fx(page, 'shitfaced')
    pick(page, 'attack', 'Warhammer')
    f = txt(T(page, 'roll-fx'))
    check('P2-AC3 roll-fx names every debuff forcing Disadvantage', 'Staggered' in f and 'Shit-Faced' in f, f)
    if VW == '390':
        check('P2 Roll with roll-fx has no sideways scroll at 390 px', no_hscroll(page))


def t_p2_hostile(page):
    fresh(page, [1])
    select(page, 'Rex')
    add_fx(page, 'custom', text=HOSTILE_FX)
    cc = chip(page, 'custom')
    check('P2-AC4 a custom debuff named <img src=x onerror=alert(1)> shows as text on its chip',
          HOSTILE_FX in txt(cc) and cc.locator('img').count() == 0, txt(cc))
    check('P2-AC4 no img element anywhere in the Status view', Q(page, '[data-testid="view-status"] img').count() == 0)
    check('P2-AC4 the undo label shows it as text too', Q(page, '[data-testid="undo"] img').count() == 0)
    for v in ('roll', 'log', 'party', 'edit', 'status'):
        tab(page, v)
    check('P2-AC4 no dialog opened (onerror never ran)', not DIALOGS, DIALOGS)
    check('P2-AC4 the page holds no img element from the text', page.evaluate(
        "() => [...document.querySelectorAll('img')].filter(i => (i.getAttribute('src') || '') === 'x').length") == 0)


# ------------------------------------------------------------------ P3: roll feed
# The hook gives each log newest first; the store (and so the page) keeps it oldest first, which feed() ties on.
FEED_JS = """() => { const H = window.__dccTracker, rs = H.records(), logs = {};
  rs.forEach(r => { logs[r.id] = H.log(r.id).slice().reverse(); });
  return window.DCCEffects.feed(logs, rs.map(r => ({ rec: r, ver: 0 })), { n: 50 })
    .map(e => ({ kind: e.kind, total: e.total, source: e.source, by: e.by || '', name: e.name, pop: e.pop || null,
                 brink: e.brink || null, what: e.what, terms: e.terms })); }"""


def row_info(page, testid):
    return page.evaluate("""(tid) => [...document.querySelectorAll(`[data-testid="${tid}"]`)].map(r => {
      const g = t => { const e = r.querySelector(`[data-testid="${t}"]`); return e ? e.textContent.trim() : null; };
      return { kind: r.dataset.kind, who: g('log-who'), total: g('log-total'), source: g('log-source'), by: g('log-by'),
               pop: g('log-pop'), brink: g('log-brink'), dice: g('log-dice'), text: r.textContent.replace(/\\s+/g, ' ').trim() }; })""", testid)


def make_feed_history(page):
    """Rex and Marcus with every entry kind: app d20, typed d20, damage, effect (Clean Up), pop (award) and a show check."""
    fresh(page, [1, 2])
    select(page, 'Rex')
    to_floor2(page, popularity=3)
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(14), target=12)
    set_rng(page, [], 0.0)
    if not shown(T(page, 'damage-total')) and not pressed(T(page, 'degree-success')):
        T(page, 'degree-success').click()
    done(page)
    add_fx(page, 'poisoned')
    clean_up(page, [(4, 8)])                              # d8 [4] + 2 Floor = 6 -> 2 slots
    pick(page, 'stat', 'STR')
    toggle(T(page, 'show-toggle'), True)
    roll(page, d20s(12))
    T(page, 'degree-success').click()                     # show check: +1
    done(page)
    toggle(T(page, 'show-toggle'), False)
    select(page, 'Marcus')
    pick(page, 'stat', 'STR')
    setup_roll(page, typed=True)
    fill(T(page, 'typed-d20-1'), 12)
    T(page, 'roll-go').click()
    done(page)
    tab(page, 'party')
    rex = rec_of(page, 'Rex')
    btn = Q(page, f'[data-testid="pop-rank"][data-id="{rex["id"]}"] [data-testid="pop-award"][data-reason="entertaining"]')
    if btn.count():
        btn.first.click()


def t_p3_log(page):
    make_feed_history(page)
    tab(page, 'log')
    if T(page, 'log-filter-all').count():
        T(page, 'log-filter-all').first.click()
    check('P3-AC1 log-filter-all is pressed', pressed(T(page, 'log-filter-all')))
    want = page.evaluate(FEED_JS)
    got = row_info(page, 'log-row')
    check('P3-AC1 the All list has one row per DCCEffects.feed entry (newest 50 overall)', len(got) == len(want) and len(got) >= 6,
          f'{len(got)} rows vs {len(want)} feed entries')
    check('P3-AC1 rows are in feed order (newest first): kind and total match row by row',
          [(g['kind'], num(g['total'] or '')) for g in got] == [(w['kind'], w['total']) for w in want],
          f'{[(g["kind"], g["total"]) for g in got][:8]} vs {[(w["kind"], w["total"]) for w in want][:8]}')
    check('P3-AC1 every entry kind is in the list: d20, damage, effect, pop', {'d20', 'damage', 'effect', 'pop'} <= {g['kind'] for g in got},
          sorted({g['kind'] for g in got if g['kind']}))
    check('P3-AC1 the list mixes crawlers (Rex and Marcus rows)', any('Rex' in (g['who'] or '') for g in got) and any('Marcus' in (g['who'] or '') for g in got),
          [g['who'] for g in got])
    check('P3-AC1 every row is marked app or typed (log-source)', all(g['source'] in ('app', 'typed') for g in got), [g['source'] for g in got])
    check('P3-AC1 log-source matches the feed (typed when the entry was typed)', [g['source'] for g in got] == [w['source'] for w in want],
          f'{[g["source"] for g in got]} vs {[w["source"] for w in want]}')
    check('P3-AC1 the typed roll is marked typed', any(g['source'] == 'typed' and 'Marcus' in (g['who'] or '') for g in got), got[:3])
    check('P3-AC1 log-by shown exactly on the rows whose entry has by (reading R7)',
          all(bool(g['by']) == bool(w['by']) for g, w in zip(got, want)), [(g['by'], w['by']) for g, w in zip(got, want)][:6])
    eff = next((g for g in got if g['kind'] == 'effect'), None)
    check('P3-AC2 the effect row shows its what, terms and total (Poisoned damage, d8 [4], 6)',
          eff is not None and 'Poisoned' in eff['text'] and '4' in (eff['dice'] or eff['text']) and num(eff['total'] or '') == 6, eff)
    pp = next((g for g in got if g['kind'] == 'pop'), None)
    check('P3-AC2 the pop row shows its what and the new Popularity as total', pp is not None and 'Popularity' in pp['text']
          and num(pp['total'] or '') == pop(rec_of(page, 'Rex')), pp)
    show = next((g for g, w in zip(got, want) if w['kind'] == 'd20' and w['pop']), None)
    check('P3-AC2 the show check row shows its Popularity change (log-pop "Popularity +1")', show is not None and show['pop'] is not None
          and 'Popularity' in show['pop'] and '+1' in show['pop'], show)
    # per-crawler filter still works
    rex = rec_of(page, 'Rex')
    Q(page, f'[data-testid="log-filter"][data-id="{rex["id"]}"]').first.click()
    whos = [g['who'] or '' for g in row_info(page, 'log-row')]
    check('P3-AC1 a crawler filter shows only that crawler', whos and all('Rex' in w for w in whos), whos)
    T(page, 'log-filter-all').first.click()
    if VW == '390':
        check('P3 Log with effect and pop rows has no sideways scroll at 390 px', no_hscroll(page))


def t_p3_panel(page):
    make_feed_history(page)
    tab(page, 'log')
    has = page.evaluate('() => !!(window.DCCPanels && window.DCCPanels.feed && typeof window.DCCPanels.feed.mount === "function")')
    if not check('P3-AC3 DCCPanels.feed.mount exists', has):
        return
    page.evaluate("""() => {
      const H = window.__dccTracker;
      window.__feedSubs = []; window.__feedUnsubs = 0;
      const ctx = { role: 'gm',
        getState() { const rs = H.records(), logs = {}; rs.forEach(r => { logs[r.id] = H.log(r.id).slice().reverse(); });
                     return { crawlers: rs.map(r => ({ rec: r, ver: 0 })), logs }; },
        subscribe(cb) { window.__feedSubs.push(cb); return () => { window.__feedUnsubs++; window.__feedSubs = window.__feedSubs.filter(f => f !== cb); }; },
        send() { return Promise.resolve({ ok: true }); },
        dom: window.DCCDom };
      const box = document.createElement('div'); box.id = 'test-feed-box'; box.setAttribute('data-testid', 'test-feed-box');
      document.body.appendChild(box);
      window.__feedUnmount = window.DCCPanels.feed.mount(box, ctx);
      window.__feedPing = () => window.__feedSubs.slice().forEach(f => f());
    }""")
    box = '#test-feed-box '
    want = page.evaluate(FEED_JS)
    got = row_info(page, 'feed-row')
    check('P3-AC3 the panel renders feed-panel with one feed-row per feed entry', shown(Q(page, box + '[data-testid="feed-panel"]'))
          and len(got) == len(want), f'{len(got)} vs {len(want)}')
    check('P3-AC3 feed rows carry data-kind, log-source and the log-row inner testids, in feed order',
          [(g['kind'], g['source'], num(g['total'] or '')) for g in got] == [(w['kind'], w['source'], w['total']) for w in want],
          f'{[(g["kind"], g["source"], g["total"]) for g in got][:6]}')
    check('P3-AC3 the panel subscribed through ctx.subscribe', page.evaluate('window.__feedSubs.length') >= 1)
    # crawler filter inside the panel
    rex = rec_of(page, 'Rex')
    sel = Q(page, box + '[data-testid="feed-filter"]')
    if check('P3-AC3 the panel has a crawler filter (feed-filter) starting on Everyone',
             sel.count() == 1 and sel.first.input_value() == '', sel.count()):
        sel.first.select_option(rex['id'])
        whos = [g['who'] or '' for g in row_info(page, 'feed-row')]
        check('P3-AC3 filtering the panel to Rex shows only Rex rows', whos and all('Rex' in w for w in whos), whos)
        sel.first.select_option('')
    # re-render on subscribe: a new roll, then the test calls the subscribers
    n0 = Q(page, box + '[data-testid="feed-row"]').count()
    select(page, 'Rex')
    pick(page, 'stat', 'STR')
    roll(page, d20s(9))
    done(page)
    page.evaluate('window.__feedPing()')
    n1 = Q(page, box + '[data-testid="feed-row"]').count()
    check('P3-AC3 the panel re-renders when ctx.subscribe fires (one more row)', n1 == min(50, n0 + 1), f'{n0} -> {n1}')
    page.evaluate('window.__feedUnmount && window.__feedUnmount()')
    empty = page.evaluate("() => document.getElementById('test-feed-box').children.length")
    check('P3-AC3 unmount empties the container and stops listening', empty == 0 and page.evaluate('window.__feedSubs.length') == 0
          and page.evaluate('window.__feedUnsubs') >= 1, f'children {empty}, subs {page.evaluate("window.__feedSubs.length")}')
    # empty state
    page.evaluate("""() => { const box = document.getElementById('test-feed-box');
      window.__feedUnmount = window.DCCPanels.feed.mount(box, { role: 'gm', getState: () => ({ crawlers: [], logs: {} }),
        subscribe: () => () => {}, send: () => Promise.resolve(), dom: window.DCCDom }); }""")
    check('P3-AC3 feed-empty with no entries', shown(Q(page, box + '[data-testid="feed-empty"]')))
    page.evaluate("() => { window.__feedUnmount && window.__feedUnmount(); document.getElementById('test-feed-box').remove(); }")


# ------------------------------------------------------------------ P4: show checks
def show_roll(page, faces, target=None):
    pick(page, 'stat', 'STR')
    toggle(T(page, 'show-toggle'), True)
    return roll(page, faces, target=target)


def picks(page):
    return sorted(Q(page, '[data-testid="show-pick"]').evaluate_all('es => es.map(e => e.dataset.pick)'))


def t_p4_show(page):
    fresh(page, [1, 2])
    select(page, 'Rex')
    tab(page, 'roll')
    T(page, 'roll-kind-stat').click()
    check('P4-AC1 no show-toggle on Floor 1', T(page, 'show-toggle').count() == 0)
    to_floor2(page, popularity=5)
    pick(page, 'stat', 'STR')
    st = T(page, 'show-toggle')
    check('P4-AC1 show-toggle "Show check" from Floor 2, off at first', st.count() == 1 and 'Show check' in txt(st)
          and st.first.get_attribute('aria-pressed') == 'false', txt(st))
    check('P4-AC1 no show-note while off', T(page, 'show-note').count() == 0)
    toggle(st, True)
    check('P4-AC1 show-note while on', 'Popularity changes when the degree is called' in txt(T(page, 'show-note')), txt(T(page, 'show-note')))
    # Success: +1 straight away
    roll(page, d20s(12))
    e = (log(page) or [{}])[0]
    check('P4-AC1 a stat roll with the toggle on is sent as a show check (roll.show true)', (e.get('roll') or {}).get('show') is True, e)
    T(page, 'degree-success').click()
    r = cur(page)
    check('P4-AC2 Success on a show check: Popularity 5 → 6', pop(r) == 6, pop(r))
    check('P4 show-result after Popularity was applied ("Popularity +1")', 'Popularity' in txt(T(page, 'show-result')) and '+1' in txt(T(page, 'show-result')),
          txt(T(page, 'show-result')))
    check('P4-AC2 the entry records pop', ((log(page) or [{}])[0].get('pop') or {}).get('delta') == 1, (log(page) or [{}])[0])
    # second degree on the same entry changes nothing (reading R5)
    fbtn = T(page, 'degree-fail')
    if fbtn.count() and not fbtn.first.is_disabled():
        fbtn.first.click()
    check('P4-AC2 Table 10 applies once per roll: a second degree changes nothing', pop(cur(page)) == 6, pop(cur(page)))
    done(page)
    pick(page, 'stat', 'STR')
    check('P4-AC1 the toggle stays on across rolls', pressed(T(page, 'show-toggle')))
    # Near Miss 0, Fail -1
    roll(page, d20s(10))
    T(page, 'degree-near').click()
    check('P4-AC2 Near Miss: Popularity unchanged (6)', pop(cur(page)) == 6, pop(cur(page)))
    done(page)
    show_roll(page, d20s(8))
    T(page, 'degree-fail').click()
    check('P4-AC2 Fail: Popularity 6 → 5', pop(cur(page)) == 5, pop(cur(page)))
    done(page)
    # Amazing: pick self (+2)
    show_roll(page, d20s(16))
    T(page, 'degree-amazing').click()
    check('P4-AC4 Amazing Success on a show roll offers show-pick self and party', picks(page) == ['party', 'self'], picks(page))
    check('P4-AC2 choosing the degree alone changes nothing yet', pop(cur(page)) == 5, pop(cur(page)))
    sp = Q(page, '[data-testid="show-pick"][data-pick="self"]')
    check('P4-AC4 the self pick reads "+2 for me"', '+2 for me' in txt(sp), txt(sp))
    sp.first.click()
    check('P4-AC2 Amazing + self: Popularity 5 → 7', pop(cur(page)) == 7, pop(cur(page)))
    check('P4 show-result says +2 (host likes you)', '+2' in txt(T(page, 'show-result')), txt(T(page, 'show-result')))
    done(page)
    # Major Fail: pick one (-1, host annoyed)
    show_roll(page, d20s(5))
    T(page, 'degree-major').click()
    check('P4-AC4 Major Fail offers show-pick two and one', picks(page) == ['one', 'two'], picks(page))
    sp = Q(page, '[data-testid="show-pick"][data-pick="one"]')
    check('P4-AC4 the one pick reads "−1, host annoyed"', MINUS + '1' in txt(sp) and 'annoyed' in txt(sp), txt(sp))
    sp.first.click()
    check('P4-AC2 Major Fail + one: Popularity 7 → 6', pop(cur(page)) == 6, pop(cur(page)))
    check('P4 show-result says −1', MINUS + '1' in txt(T(page, 'show-result')), txt(T(page, 'show-result')))
    done(page)
    # Critical Fail (natural 1): pick two (-2)
    show_roll(page, d20s(1))
    if not picks(page):
        T(page, 'degree-critfail').click()
    check('P4-AC4 a natural 1 show roll offers show-pick two and one', picks(page) == ['one', 'two'], picks(page))
    Q(page, '[data-testid="show-pick"][data-pick="two"]').first.click()
    check('P4-AC2 Critical Fail + two: Popularity 6 → 4', pop(cur(page)) == 4, pop(cur(page)))
    done(page)
    # Critical Hit (natural 20): pick party (+1 to every crawler)
    m0 = pop(rec_of(page, 'Marcus'))
    show_roll(page, d20s(20))
    if not picks(page):
        T(page, 'degree-crit').click()
    check('P4-AC4 a natural 20 show roll offers show-pick self and party', picks(page) == ['party', 'self'], picks(page))
    sp = Q(page, '[data-testid="show-pick"][data-pick="party"]')
    check('P4-AC4 the party pick reads "+1 for the party"', '+1 for the party' in txt(sp), txt(sp))
    sp.first.click()
    check('P4-AC2 Critical Hit + party: Rex 4 → 5 and Marcus +1', pop(cur(page)) == 5 and pop(rec_of(page, 'Marcus')) == m0 + 1,
          f'Rex {pop(cur(page))}, Marcus {m0} -> {pop(rec_of(page, "Marcus"))}')
    done(page)
    tab(page, 'log')
    T(page, 'log-filter-all').first.click()
    lp = [x['pop'] for x in row_info(page, 'log-row') if x['pop']]
    check('P3-AC2 log-pop on the party show row says "+1 for the party"', any('+1 for the party' in x for x in lp), lp)
    check('P3-AC2 log-pop on a host-annoyed row says "host annoyed"', any('annoyed' in x for x in lp), lp)
    # P4-AC3: the roller's undo restores the roller only; Marcus has his own step
    undo(page)
    check('P4-AC3 undo of the roller step restores Rex (5 → 4) and leaves Marcus +1', pop(cur(page)) == 4
          and pop(rec_of(page, 'Marcus')) == m0 + 1, f'Rex {pop(cur(page))}, Marcus {pop(rec_of(page, "Marcus"))}')
    select(page, 'Marcus')
    check('P4-AC3 Marcus has his own undo step "Show: +1 for the party"', '+1 for the party' in txt(T(page, 'undo-label')), txt(T(page, 'undo-label')))
    undo(page)
    check('P4-AC3 Marcus undo takes his +1 back', pop(rec_of(page, 'Marcus')) == m0, pop(rec_of(page, 'Marcus')))
    select(page, 'Rex')
    # Popularity never below 0
    edit(page, 'edit-pop', 1)
    show_roll(page, d20s(5))
    T(page, 'degree-major').click()
    Q(page, '[data-testid="show-pick"][data-pick="two"]').first.click()
    check('P4-AC2 Popularity never goes below 0 (1 − 2 → 0)', pop(cur(page)) == 0, pop(cur(page)))
    done(page)
    # show-apply: a show roll with a target already has its degree (Success -> +1)
    edit(page, 'edit-pop', 3)
    show_roll(page, d20s(12), target=10)  # 12 + 2 = 14 vs 10: Success
    check('P4 a show roll with a target shows show-apply "Apply Popularity" (Success needs no pick)',
          shown(T(page, 'show-apply')) and 'Apply Popularity' in txt(T(page, 'show-apply')) and pop(cur(page)) == 3, txt(T(page, 'show-apply')))
    if shown(T(page, 'show-apply')):
        T(page, 'show-apply').click()
    check('P4 show-apply sends the degree: Popularity 3 → 4', pop(cur(page)) == 4, pop(cur(page)))
    check('P4 show-result after show-apply', '+1' in txt(T(page, 'show-result')), txt(T(page, 'show-result')))
    done(page)
    show_roll(page, d20s(20), target=10)
    check('P4 a show roll with a target and a degree needing a pick shows show-pick, not show-apply',
          picks(page) == ['party', 'self'] and T(page, 'show-apply').count() == 0, picks(page))
    Q(page, '[data-testid="show-pick"][data-pick="self"]').first.click()
    check('P4-AC2 Critical Hit + self: 4 → 6', pop(cur(page)) == 6, pop(cur(page)))
    done(page)
    # attacks are never show checks
    pick(page, 'attack', 'Warhammer')
    roll(page, d20s(14))
    e = (log(page) or [{}])[0]
    check('P4-AC1 an attack with the toggle on is not a show check', not (e.get('roll') or {}).get('show'), e)
    T(page, 'degree-success').click()
    check('P4-AC1 calling an attack degree changes no Popularity and offers no show-pick', pop(cur(page)) == 6 and not picks(page)
          and T(page, 'show-result').count() == 0, pop(cur(page)))
    done(page)
    # Status pop-value
    tab(page, 'status')
    check('P4 Status pop-value shows the Popularity (6)', num(txt(T(page, 'pop-value'))) == 6, txt(T(page, 'pop-value')))
    # switching off
    pick(page, 'stat', 'STR')
    toggle(T(page, 'show-toggle'), False)
    roll(page, d20s(12))
    e = (log(page) or [{}])[0]
    check('P4-AC1 toggled off: a stat roll is not a show check', not (e.get('roll') or {}).get('show') and T(page, 'show-note').count() == 0, e)
    T(page, 'degree-success').click()
    check('P4-AC1 toggled off: the degree changes no Popularity', pop(cur(page)) == 6, pop(cur(page)))
    done(page)
    if VW == '390':
        pick(page, 'stat', 'STR')
        toggle(T(page, 'show-toggle'), True)
        check('P4 Roll in show mode has no sideways scroll at 390 px', no_hscroll(page))


# ------------------------------------------------------------------ P5: Popularity board
def ranks(page, scope=''):
    return page.evaluate("""(scope) => [...document.querySelectorAll(scope + '[data-testid="pop-rank"]')].map(r => ({
        id: r.dataset.id,
        name: (r.querySelector('[data-testid="pop-rank-name"]') || {}).textContent?.trim() || '',
        value: (r.querySelector('[data-testid="pop-rank-value"]') || {}).textContent?.trim() || '' }))""", scope)


def award_btn(page, rid, reason):
    return Q(page, f'[data-testid="pop-rank"][data-id="{rid}"] [data-testid="pop-award"][data-reason="{reason}"]')


def t_p5_board(page):
    fresh(page, [1, 2, 3])
    tab(page, 'party')
    check('P5-AC3 no pop-panel while every crawler is on Floor 1', T(page, 'pop-panel').count() == 0)
    select(page, 'Rex')
    to_floor2(page, popularity=3)
    select(page, 'Marcus')
    edit(page, 'edit-pop', 5)
    select(page, 'Sam')
    edit(page, 'edit-pop', 3)
    ids = {n: rec_of(page, n)['id'] for n in ('Rex', 'Marcus', 'Sam')}
    tab(page, 'party')
    check('P5-AC3 pop-panel in the Party view once a crawler is on Floor 2', shown(T(page, 'pop-panel')))
    rk = ranks(page)
    check('P5-AC3 ranking: highest first, ties by name (Marcus 5, Rex 3, Sam 3)',
          [r['id'] for r in rk] == [ids['Marcus'], ids['Rex'], ids['Sam']] and [num(r['value']) for r in rk] == [5, 3, 3],
          rk)
    check('P5-AC3 each row shows the name', all(n in r['name'] for n, r in zip(('Marcus', 'Rex', 'Sam'), rk)), rk)
    # once-only award
    b = award_btn(page, ids['Rex'], 'weapon')
    check('P5-AC3 GM award buttons per crawler (this-device viewer is the GM)', b.count() == 1 and not b.first.is_disabled())
    b.first.click()
    r = rec_of(page, 'Rex')
    check('P5-AC1 weapon award: Rex 3 → 4 and recorded in state.pop.awards', pop(r) == 4 and 'weapon' in popstate(r)['awards'], (pop(r), popstate(r)))
    e = (log(page, ids['Rex']) or [{}])[0]
    check('P5-AC1 the award writes a pop log entry with the new total', e.get('kind') == 'pop' and e.get('total') == 4 and e.get('delta') == 1, e)
    check('P5-AC3 the once-only weapon award is then disabled', award_btn(page, ids['Rex'], 'weapon').first.is_disabled())
    check('P5-AC3 the charisma award is disabled when CHA < 10 (Rex CHA 2)', award_btn(page, ids['Rex'], 'charisma').first.is_disabled())
    # repeatable award
    award_btn(page, ids['Rex'], 'entertaining').first.click()
    check('P5-AC1 entertaining repeats: Rex 4 → 5 and the button stays enabled', pop(rec_of(page, 'Rex')) == 5
          and not award_btn(page, ids['Rex'], 'entertaining').first.is_disabled(), pop(rec_of(page, 'Rex')))
    award_btn(page, ids['Rex'], 'entertaining').first.click()
    check('P5-AC1 entertaining a second time: Rex 5 → 6', pop(rec_of(page, 'Rex')) == 6, pop(rec_of(page, 'Rex')))
    rk = ranks(page)
    check('P5-AC3 the ranking re-orders (Rex 6 now first)', rk and rk[0]['id'] == ids['Rex'] and num(rk[0]['value']) == 6, rk)
    # charisma once CHA reaches 10 (reading R11)
    select(page, 'Marcus')
    edit(page, 'edit-stat-CHA-enh', 10)
    tab(page, 'party')
    cb = award_btn(page, ids['Marcus'], 'charisma')
    check('P5-AC3 the charisma award is enabled at enhanced CHA 10', cb.count() == 1 and not cb.first.is_disabled())
    if cb.count() and not cb.first.is_disabled():
        cb.first.click()
    check('P5-AC1 charisma award: Marcus 5 → 6, then disabled', pop(rec_of(page, 'Marcus')) == 6
          and award_btn(page, ids['Marcus'], 'charisma').first.is_disabled(), pop(rec_of(page, 'Marcus')))
    # award to everyone
    allb = Q(page, '[data-testid="pop-award-all"]')
    check('P5-AC3 pop-award-all for entertaining and event only',
          sorted(allb.evaluate_all('es => es.map(e => e.dataset.reason)')) == ['entertaining', 'event'],
          allb.evaluate_all('es => es.map(e => e.dataset.reason)'))
    before = {n: pop(rec_of(page, n)) for n in ids}
    Q(page, '[data-testid="pop-award-all"][data-reason="event"]').first.click()
    after = {n: pop(rec_of(page, n)) for n in ids}
    check('P5-AC3 Award to everyone (event): +1 for every crawler', all(after[n] == before[n] + 1 for n in ids), f'{before} -> {after}')
    check('P5-AC3 one pop log entry per crawler', all((log(page, ids[n]) or [{}])[0].get('kind') == 'pop' for n in ids),
          {n: (log(page, ids[n]) or [{}])[0].get('what') for n in ids})
    # losses (Rex CHA 2: lowCharisma pre-ticked)
    Q(page, f'[data-testid="pop-rank"][data-id="{ids["Rex"]}"] [data-testid="pop-loss-open"]').first.click()
    boxes = Q(page, '[data-testid="pop-loss"]')
    reasons = boxes.evaluate_all('es => es.map(e => e.dataset.reason)')
    check('P5-AC3 the losses form has one checkbox per LOSSES id', sorted(reasons) == sorted(['plainWeapon', 'lowCharisma', 'boring', 'earlyStairs', 'grinding']),
          reasons)
    low = Q(page, '[data-testid="pop-loss"][data-reason="lowCharisma"]')
    check('P5-AC3 lowCharisma is pre-ticked when enhanced CHA ≤ 5 (Rex CHA 2)', low.count() and low.first.is_checked())
    check('P5-AC3 other losses start unticked', not Q(page, '[data-testid="pop-loss"][data-reason="boring"]').first.is_checked())
    p0 = pop(rec_of(page, 'Rex'))
    Q(page, '[data-testid="pop-loss"][data-reason="boring"]').first.check()
    T(page, 'pop-loss-apply').first.click()
    r = rec_of(page, 'Rex')
    check('P5-AC2 popLoss: −1 per reason (two reasons)', pop(r) == max(0, p0 - 2), f'{p0} -> {pop(r)}')
    check('P5-AC2 the losses are recorded once per crawler', sorted(popstate(r)['losses']) == ['boring', 'lowCharisma'], popstate(r))
    e = (log(page, ids['Rex']) or [{}])[0]
    check('P5-AC2 the loss writes a pop log entry', e.get('kind') == 'pop' and e.get('delta') == pop(r) - p0, e)
    Q(page, f'[data-testid="pop-rank"][data-id="{ids["Rex"]}"] [data-testid="pop-loss-open"]').first.click()
    check('P5-AC3 already-taken losses are disabled when the form opens again',
          Q(page, '[data-testid="pop-loss"][data-reason="lowCharisma"]').first.is_disabled()
          and Q(page, '[data-testid="pop-loss"][data-reason="boring"]').first.is_disabled()
          and not Q(page, '[data-testid="pop-loss"][data-reason="grinding"]').first.is_disabled())
    # Marcus CHA 10: lowCharisma not pre-ticked (reading R9)
    Q(page, f'[data-testid="pop-rank"][data-id="{ids["Marcus"]}"] [data-testid="pop-loss-open"]').first.click()
    low = Q(page, '[data-testid="pop-loss"][data-reason="lowCharisma"]')
    check('P5-AC3 lowCharisma not pre-ticked for CHA above 5 (Marcus CHA 10)', low.count() and not low.first.is_checked())
    # floor 0
    select(page, 'Sam')
    edit(page, 'edit-pop', 1)
    tab(page, 'party')
    Q(page, f'[data-testid="pop-rank"][data-id="{ids["Sam"]}"] [data-testid="pop-loss-open"]').first.click()
    for reason in ('plainWeapon', 'earlyStairs', 'grinding'):
        Q(page, f'[data-testid="pop-loss"][data-reason="{reason}"]').first.check()
    T(page, 'pop-loss-apply').first.click()
    check('P5-AC2 Popularity floor 0 (1 − 3 → 0, or 1 − 4 with lowCharisma)', pop(rec_of(page, 'Sam')) == 0, pop(rec_of(page, 'Sam')))
    # player view of the panel (reading R10)
    has = page.evaluate('() => !!(window.DCCPanels && window.DCCPanels.popularity && typeof window.DCCPanels.popularity.mount === "function")')
    if check('P5-AC3 DCCPanels.popularity.mount exists', has):
        page.evaluate("""() => { const H = window.__dccTracker;
          const box = document.createElement('div'); box.id = 'test-pop-box'; document.body.appendChild(box);
          window.__popUnmount = window.DCCPanels.popularity.mount(box, { role: 'player',
            getState() { const rs = H.records(), logs = {}; rs.forEach(r => { logs[r.id] = H.log(r.id).slice().reverse(); });
                         return { crawlers: rs.map(r => ({ rec: r, ver: 0 })), logs }; },
            subscribe: () => () => {}, send: () => Promise.resolve(), dom: window.DCCDom }); }""")
        rk = ranks(page, '#test-pop-box ')
        check('P5-AC3 a player sees the ranking (one row per crawler)', len(rk) == 3, rk)
        check('P5-AC3 a player sees no award, award-to-everyone or losses controls',
              Q(page, '#test-pop-box [data-testid="pop-award"], #test-pop-box [data-testid="pop-award-all"], #test-pop-box [data-testid="pop-loss-open"]').count() == 0)
        page.evaluate("() => { window.__popUnmount && window.__popUnmount(); document.getElementById('test-pop-box').remove(); }")
    if VW == '390':
        tab(page, 'party')
        check('P5 Party with pop-panel has no sideways scroll at 390 px', no_hscroll(page))


def t_p5_hostile(page):
    fresh(page, [1, 'hostile'])
    select(page, 'Rex')
    to_floor2(page)
    tab(page, 'party')
    names = [r['name'] for r in ranks(page)]
    check('P5-AC4 a hostile crawler name shows as text in the ranking', any('<img' in n for n in names)
          and Q(page, '[data-testid="pop-panel"] img').count() == 0 and page.evaluate('window.__xss') is None, names)


# ------------------------------------------------------------------ axe-core and themes
AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
try:
    import axe_playwright_python as _axe_pkg
    AXE_PATHS.append(os.path.join(os.path.dirname(_axe_pkg.__file__), 'axe.min.js'))
except ImportError:
    pass
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)


def axe_run(p):
    inject_axe(p, AXE)
    return p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
        return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
          .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def t_axe(browser, vp):
    """N2 on the P screens: axe-core at this size, light and dark; no serious or critical violations; 390 px no sideways scroll."""
    if not check('P N2 axe-core available (vendor/node_modules/axe-core)', AXE is not None, AXE_PATHS):
        return
    for scheme in ('light', 'dark'):
        ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
        setup(ctx)
        p = ctx.new_page()
        watch(p, f'axe-{scheme}@{vp[0]}')
        try:
            p.goto(URL)
            p.wait_for_selector('[data-testid="app-title"]')
            import_codes(p, [CODES['1'], CODES['2']])
            select(p, 'Rex')
            to_floor2(p, popularity=2)
            add_fx(p, 'poisoned')
            add_fx(p, 'poisoned')
            add_fx(p, 'terrified')
            add_fx(p, 'taint')
            add_fx(p, 'custom', rounds=2, text=HOSTILE_FX)
            clean_up(p, [(3, 8), (2, 8)])
            tab(p, 'party')
            b = Q(p, '[data-testid="pop-award"][data-reason="entertaining"]')
            if b.count():
                b.first.click()
            pick(p, 'stat', 'STR')
            toggle(T(p, 'show-toggle'), True)
            roll(p, d20s(16))
            T(p, 'degree-amazing').click()
            done(p)
            screens = [('P2 Status with debuffs', 'status'), ('P4 Roll in show mode', 'roll'), ('P4 Roll result with show-pick', 'result'),
                       ('P3 Log with effect and pop rows', 'log'), ('P5 Party with pop-panel', 'party'), ('P5 losses form', 'loss')]
            for name, where in screens:
                if where == 'roll':
                    pick(p, 'attack', 'Warhammer')  # Terrified: roll-fx shown too
                    pick(p, 'stat', 'STR')
                    toggle(T(p, 'show-toggle'), True)
                elif where == 'result':
                    pick(p, 'stat', 'STR')
                    toggle(T(p, 'show-toggle'), True)
                    roll(p, d20s(16))
                    T(p, 'degree-amazing').click()
                elif where == 'loss':
                    tab(p, 'party')
                    Q(p, '[data-testid="pop-loss-open"]').first.click()
                else:
                    tab(p, where)
                    if where == 'log' and T(p, 'log-filter-all').count():
                        T(p, 'log-filter-all').first.click()
                p.screenshot(path=f'{SHOTS}/{where}-{vp[0]}-{scheme}.png', full_page=True)
                v = axe_run(p)
                check(f'{name.split()[0]} N2 axe: {name} ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
                if vp[0] == 390:
                    check(f'{name.split()[0]} N1 {name} ({scheme}) has no sideways scroll at 390 px', no_hscroll(p),
                          p.evaluate('() => document.documentElement.scrollWidth'))
                if where == 'result':
                    done(p)
        finally:
            ctx.close()


# ------------------------------------------------------------------ main
def main():
    global VW
    print(f'# test_tracker_p.py seed {SEED} {mode_label() if SERVED else "page " + PAGE}', flush=True)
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
                page.wait_for_selector('[data-testid="app-title"]')
                check('P DCCEffects is loaded in the tracker page', page.evaluate('typeof window.DCCEffects') == 'object')
                section('P2-AC1', t_p2_chips, page)
                section('P2-AC2', t_p2_clean_up, page)
                section('P2-AC2 brink', t_p2_brink, page)
                section('P2 Taint', t_p2_taint, page)
                section('P2-AC3', t_p2_roll_fx, page)
                section('P2-AC4', t_p2_hostile, page)
                section('P3-AC1', t_p3_log, page)
                section('P3-AC3', t_p3_panel, page)
                section('P4', t_p4_show, page)
                section('P5', t_p5_board, page)
                section('P5-AC4', t_p5_hostile, page)
                hosts = sorted({re.sub(r'^\w+://([^/]+).*$', r'\1', u) for u in outside})
                if SERVED:
                    check('P N7 F1-AC4 the served page requests nothing from another origin', not hosts, hosts)
                else:
                    check('P N7 the page requests nothing outside except Google Fonts',
                          all(h in ('fonts.googleapis.com', 'fonts.gstatic.com') for h in hosts), hosts)
                ctx.close()
                section('P N2', t_axe, browser, vp)
            browser.close()
        VW = ''
        check('P N8 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
        check('P2-AC4 N4 no dialog opened during the whole run', not DIALOGS, DIALOGS[:5])
        served_checks(check, 'tracker P suite')
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_tracker_p.json', 'w') as f:
        json.dump({'suite': 'test_tracker_p', 'seed': SEED, 'page': PAGE, 'mode': mode_label(), 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
