#!/usr/bin/env python3
"""Browser tests for SPEC W2-A AC2: the "When used" section of the Library item editor and of the Gear tab's "Add an
item" form. The effect (None, Heal, Mana, Damage, Debuff) decides which fields show; the item saves its `use`; the
item's one-line summary shows it ("heal 2d4", "1d4 piercing · area").

Usage: node build.mjs && python3 tests/e2e/library/test_library_use.py [dist/library.html] [dist/tracker.html]
Writes reports/test_library_use.json. Every check id starts with the AC id. Exit 1 if any check failed.

The spec names the section ("When used") and its fields (effect, dice, damage type, targets, area, debuff, rounds) but
no testids, so fields are found by testid first and by label second (readings):
W2U-R1 Library editor testids tried: item-use-effect, item-use-dice, item-use-damagetype, item-use-targets, item-use-area,
       item-use-debuff, item-use-rounds. Gear tab form: kit-add-use-effect, kit-add-use-dice, ... (same suffixes).
       Fallback: a control inside the form whose accessible label matches the field name (effect, dice, damage type,
       targets, area, debuff, rounds); the effect control is a <select> with options None, Heal, Mana, Damage, Debuff
       (or buttons with those names).
W2U-R2 "Only the fields the effect uses" is checked as visibility: Heal and Mana show dice and targets; Damage shows dice,
       damage type, targets and area; Debuff shows debuff, rounds, targets and area; None shows none of them.
W2U-R3 The summary is read from the item's row text in the Library list (item list rows) and from the kit item's row on
       the Gear tab, matched loosely: /heal\\s*2d4/i and /1d4\\s*piercing.*area/i.
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'combat'))
sys.path.insert(0, ROOT + '/tests/support')
import test_library as TL  # noqa: E402  (page helpers)
import test_combat as TC  # noqa: E402  (this-device tracker helpers)
from common import setup  # noqa: E402
from kit_fold import open_kit_add  # noqa: E402  (SPEC ZA5-AC3: the folded Add an item form)
from playwright.sync_api import sync_playwright  # noqa: E402

T, shown, txt, fill, choose, tab = TL.T, TL.shown, TL.txt, TL.fill, TL.choose, TL.tab
REPORTS = ROOT + '/reports'
passed, failed = [], []
ERRORS = []
LIB = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].endswith('.html') else ROOT + '/dist/library.html'
TRK = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else ROOT + '/dist/tracker.html'
FIELDS = {'dice': r'dice', 'damagetype': r'damage type', 'targets': r'targets?', 'area': r'area', 'debuff': r'debuff', 'rounds': r'rounds?'}


def check(cid, cond, detail=''):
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
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')


def field(page, prefix, name):
    """The control for a When-used field: by testid, else by label within the page (W2U-R1)."""
    tid = f'{prefix}-use-{name}'
    if T(page, tid).count():
        return T(page, tid)
    return page.get_by_label(re.compile(FIELDS.get(name, name), re.I))


def effect_ctl(page, prefix):
    loc = T(page, f'{prefix}-use-effect')
    if loc.count():
        return loc
    return page.locator('select').filter(has=page.locator('option', has_text=re.compile('^Debuff$')))


def pick_effect(page, prefix, name):
    loc = effect_ctl(page, prefix)
    if loc.count() and loc.first.evaluate('e => e.tagName') == 'SELECT':
        choose(loc, name)
    else:
        page.get_by_role('button', name=re.compile(f'^{name}$', re.I)).first.click()


def visible_fields(page, prefix):
    return {n for n in FIELDS if field(page, prefix, n).count() and field(page, prefix, n).first.is_visible()}


def run_section(page, prefix, label):
    check(f'W2-A AC2 {label}: a "When used" section is shown', page.get_by_text(re.compile(r'when used', re.I)).first.is_visible())
    ctl = effect_ctl(page, prefix)
    opts = ctl.first.evaluate('e => e.tagName === "SELECT" ? [...e.options].map(o => o.textContent.trim()) : []') if ctl.count() else []
    check(f'W2-A AC2 {label}: the effect offers None, Heal, Mana, Damage, Debuff (in that order)', opts == ['None', 'Heal', 'Mana', 'Damage', 'Debuff'], opts)
    pick_effect(page, prefix, 'None')
    check(f'W2-A AC2 {label} W2U-R2: with None no effect field shows', visible_fields(page, prefix) == set(), visible_fields(page, prefix))
    pick_effect(page, prefix, 'Heal')
    vf = visible_fields(page, prefix)
    check(f'W2-A AC2 {label} W2U-R2: Heal shows dice and targets only', {'dice', 'targets'} <= vf and not ({'damagetype', 'area', 'debuff', 'rounds'} & vf), vf)
    pick_effect(page, prefix, 'Mana')
    vf = visible_fields(page, prefix)
    check(f'W2-A AC2 {label} W2U-R2: Mana shows dice and targets only', {'dice', 'targets'} <= vf and not ({'damagetype', 'area', 'debuff', 'rounds'} & vf), vf)
    pick_effect(page, prefix, 'Damage')
    vf = visible_fields(page, prefix)
    check(f'W2-A AC2 {label} W2U-R2: Damage shows dice, damage type, targets and area, not debuff or rounds',
          {'dice', 'damagetype', 'targets', 'area'} <= vf and not ({'debuff', 'rounds'} & vf), vf)
    pick_effect(page, prefix, 'Debuff')
    vf = visible_fields(page, prefix)
    check(f'W2-A AC2 {label} W2U-R2: Debuff shows debuff, rounds, targets and area, not dice or damage type',
          {'debuff', 'rounds', 'targets', 'area'} <= vf and not ({'dice', 'damagetype'} & vf), vf)


def t_library(page):
    TL.reset(page)
    tab(page, 'items')
    TL.new_form(page, 'item')
    fill(T(page, 'item-name'), 'Ember Jar')
    T(page, 'item-kind-consumable').first.click()
    T(page, 'item-tier-bronze').first.click()
    run_section(page, 'item', 'Library item editor')
    pick_effect(page, 'item', 'Damage')
    fill(field(page, 'item', 'dice'), '1d4')
    fill(field(page, 'item', 'damagetype'), 'piercing')
    a = field(page, 'item', 'area')
    a.first.check() if a.first.evaluate('e => e.type === "checkbox"') else a.first.click()
    row = TL.save(page, 'item')
    check('W2-A AC2 Library: the item saves with its use (effect damage, dice 1d4, damageType piercing, area true)',
          bool(row) and (row['value'].get('use') or {}).get('effect') == 'damage' and row['value']['use'].get('dice') == '1d4'
          and row['value']['use'].get('damageType') == 'piercing' and row['value']['use'].get('area') is True, row)
    body = txt(T(page, 'view-items'))
    check('W2-A AC2 Library: the one-line summary shows "1d4 piercing · area"', re.search(r'1d4\s*piercing.*area', body, re.I) is not None, body[:300])
    TL.new_form(page, 'item')
    fill(T(page, 'item-name'), 'Salve Pot')
    T(page, 'item-kind-consumable').first.click()
    T(page, 'item-tier-bronze').first.click()
    pick_effect(page, 'item', 'Heal')
    fill(field(page, 'item', 'dice'), '2d4')
    row = TL.save(page, 'item')
    check('W2-A AC1 AC2 Library: a heal item saves with use { effect heal, dice 2d4 } and default targets',
          bool(row) and (row['value'].get('use') or {}).get('effect') == 'heal' and row['value']['use'].get('dice') == '2d4'
          and row['value']['use'].get('targets', 'allies') == 'allies', row)
    body = txt(T(page, 'view-items'))
    check('W2-A AC2 Library: the summary shows "heal 2d4"', re.search(r'heal\s*2d4', body, re.I) is not None, body[:300])
    TL.new_form(page, 'item')
    fill(T(page, 'item-name'), 'Bad Pot')
    T(page, 'item-kind-consumable').first.click()
    pick_effect(page, 'item', 'Heal')
    fill(field(page, 'item', 'dice'), 'abc')
    check('W2-A AC1 AC2 Library: a heal with nonsense dice cannot be saved (Save disabled)', TL.disabled(T(page, 'item-save')), '')
    # an item with no use: no `use` is stored
    TL.reset(page)
    tab(page, 'items')
    TL.new_form(page, 'item')
    fill(T(page, 'item-name'), 'Plain Rag')
    T(page, 'item-kind-gear').first.click()
    T(page, 'item-tier-bronze').first.click()
    row = TL.save(page, 'item')
    check('W2-A AC1 Library: an item left at None stores no use', bool(row) and 'use' not in row['value'], row)


def t_gear(page):
    TC.fresh_local(page)
    TC.select_crawler(page, 'Marcus')
    tab(page, 'kit')
    open_kit_add(page)  # ZA5-AC3
    fill(T(page, 'kit-add-name'), 'Salve Pot')
    choose(T(page, 'kit-add-kind'), 'consumable')
    run_section(page, 'kit-add', 'Gear tab Add an item')
    pick_effect(page, 'kit-add', 'Heal')
    fill(field(page, 'kit-add', 'dice'), '2d4')
    T(page, 'kit-add-go').first.click()
    r = page.locator('[data-testid="kit-item"]').filter(has_text='Salve Pot')
    TL.wait_until(page, lambda: r.count() > 0)
    check('W2-A AC2 Gear tab: the added item row shows its effect ("heal 2d4")', r.count() == 1 and re.search(r'heal\s*2d4', txt(r), re.I) is not None, txt(r))
    open_kit_add(page)  # ZA5-AC3
    fill(T(page, 'kit-add-name'), 'Ember Jar')
    choose(T(page, 'kit-add-kind'), 'consumable')
    pick_effect(page, 'kit-add', 'Damage')
    fill(field(page, 'kit-add', 'dice'), '1d4')
    fill(field(page, 'kit-add', 'damagetype'), 'piercing')
    a = field(page, 'kit-add', 'area')
    a.first.check() if a.first.evaluate('e => e.type === "checkbox"') else a.first.click()
    T(page, 'kit-add-go').first.click()
    r = page.locator('[data-testid="kit-item"]').filter(has_text='Ember Jar')
    TL.wait_until(page, lambda: r.count() > 0)
    check('W2-A AC2 Gear tab: a damage item row shows "1d4 piercing · area"', r.count() == 1 and re.search(r'1d4\s*piercing.*area', txt(r), re.I) is not None, txt(r))


def main():
    print('# test_library_use.py (SPEC W2-A AC2)', flush=True)
    for p in (LIB, TRK):
        if not check(f'W2-A build: {os.path.basename(p)} exists (node build.mjs)', os.path.exists(p), p):
            return finish()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for vp in ((1200, 900), (390, 800)):
            ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
            ctx.set_default_timeout(TL.TIMEOUT)
            setup(ctx)
            page = ctx.new_page()
            page.on('pageerror', lambda e: ERRORS.append(f'pageerror: {e}'))
            page.on('dialog', lambda d: d.accept())
            page.goto('file://' + LIB)
            TL.wait_ready(page)
            section(f'W2-A AC2 library {vp[0]}', t_library, page)
            page.goto('file://' + TRK)
            section(f'W2-A AC2 gear {vp[0]}', t_gear, page)
            ctx.close()
        browser.close()
    check('W2-A zero uncaught page errors', not ERRORS, '\n'.join(ERRORS[:10]))
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_library_use.json', 'w') as f:
        json.dump({'suite': 'test_library_use', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
