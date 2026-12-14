#!/usr/bin/env python3
"""Browser tests for workstream K3c (SPEC "K3c. Item weight bands", AC3 and AC4, tracker side).
Screen contract: docs/KIT-UI.md "Weight bands (K3c)": kit-add-weight, kit-pos-weight, kit-item-heavy, kit-item-meta,
kit-msg, kit-sort (option weight), test hook kitOrder().

Usage: python3 tests/e2e/tracker/test_kit_weight.py [dist/tracker.html]                        (file mode)
       python3 tests/e2e/tracker/test_kit_weight.py --base-url http://127.0.0.1:8790/tracker/  (served mode)
Writes reports/test_kit_weight.json and screenshots in reports/kit-weight-shots/. Exit code 1 if any check failed.

Readings (where the contract leaves a detail open):
W1  The crawler under test is golden crawler 1 (Rex). Its enhanced Strength is read from window.__dccTracker.current()
    (stats.STR.enh) and every expectation is worked from it with the band rule (need = ceil(max / 15)), so the suite
    does not hard-code Rex's Strength. The suite requires 1 <= STR < 6 (a low-STR crawler: Heavy is too heavy).
W2  Option values of kit-add-weight and kit-pos-weight: `none` for Not set, then the DCCKit.WEIGHTS ids; the suite picks
    by value and falls back to the option text. Option texts are `Not set` then the band names, in order.
W3  The warning in kit-item-heavy is matched as exact text after whitespace is collapsed:
    `Too heavy to lift: needs STR <n>` or `Can't be lifted by anyone` (a straight or curly apostrophe is accepted).
W4  The kit-msg line is read right after the add or give. It must contain the item name and
    `too heavy to lift (needs STR <n>)` or `can't be lifted by anyone`; a light item leaves no such text in kit-msg.
W5  Give: the receiver is picked in kit-give-to (by option value = crawler id, else by option text holding the name)
    and kit-preview-ok pressed, as in test_kit.py. The warning for a given item is read from kit-msg on the giver's
    page after the give.
W6  kit-sort `weight`: heaviest band first, then name A-Z, items with no weight last, read with kitOrder(), restricted
    to the items the suite added.
W7  Targets: kit-add-weight, kit-pos-weight and kit-sort are held to 44 px both ways when visible.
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
SHOTS = REPORTS + '/kit-weight-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
TIMEOUT = 5000
GOLDEN = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']

passed, failed, ERRORS = [], [], []
VW = ''

BANDS = [('light', 'Light', 15), ('medium', 'Medium', 45), ('heavy', 'Heavy', 90), ('veryheavy', 'Very heavy', 150),
         ('massive', 'Massive', 225), ('colossal', 'Colossal', 300), ('unliftable', 'Unliftable', None)]
NAME = {b[0]: b[1] for b in BANDS}
MAXW = {b[0]: b[2] for b in BANDS}
ACTIONS_GIVE = 'kit-item-give'


def need(band):
    m = MAXW[band]
    return None if m is None else -(-m // 15)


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
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(drafts),
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


CODES = make_codes()


# ------------------------------------------------------------------ helpers (conventions of test_kit_list.py)
def T(page, tid):
    return page.get_by_test_id(tid)


def pos(page, slot):
    return page.locator(f'[data-testid="kit-pos"][data-slot="{slot}"]')


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def txt(loc):
    return re.sub(r'\s+', ' ', loc.first.inner_text()).strip() if loc.count() else ''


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


def no_hscroll(page):
    return page.evaluate('() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')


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


def strength(page):
    return page.evaluate('() => window.__dccTracker.current().stats.STR.enh')


def option_values(loc):
    return loc.first.evaluate('e => [...e.options].map(o => o.value)')


def option_texts(loc):
    return loc.first.evaluate('e => [...e.options].map(o => o.textContent.trim())')


def pick(loc, band):
    vals = option_values(loc)
    if band in vals:
        loc.first.select_option(value=band)
    else:
        loc.first.select_option(label=NAME[band] if band != 'none' else 'Not set')


def add_typed(page, name, band='none', kind='gear'):
    open_kit_add(page)  # ZA5-AC3
    fill(T(page, 'kit-add-name'), name)
    T(page, 'kit-add-kind').first.select_option(kind)
    pick(T(page, 'kit-add-weight'), band)
    T(page, 'kit-add-go').first.click()
    return entry(kit(page), name)


def row(page, e):
    return page.locator(f'[data-testid="kit-item"][data-id="{e["id"]}"]')


def heavy_text(page, e):
    return txt(row(page, e).locator('[data-testid="kit-item-heavy"]'))


def meta(page, e):
    return txt(row(page, e).locator('[data-testid="kit-item-meta"]'))


def norm_apos(s):
    return s.replace('’', "'")


def want_warning(band):
    n = need(band)
    return "Can't be lifted by anyone" if n is None else f'Too heavy to lift: needs STR {n}'


def close_sheet(page):
    if shown(T(page, 'kit-pos-sheet')):
        if T(page, 'kit-pos-close').count():
            T(page, 'kit-pos-close').first.click()
        else:
            page.keyboard.press('Escape')


def order_names(page):
    ids = page.evaluate('() => window.__dccTracker.kitOrder()')
    names = {e['id']: e['item']['name'] for e in kit(page)['items']}
    return [names.get(i, i) for i in ids]


def low_band(s):
    """A band that a crawler of Strength s cannot lift, the lightest one."""
    return next(b[0] for b in BANDS if need(b[0]) is None or need(b[0]) > s)


# ------------------------------------------------------------------ AC3 the Add an item form
def t_form(page):
    fresh(page, [1])
    gear(page, 'Rex')
    s = strength(page)
    check('K3c fixture: Rex has a low Strength (1 to 5) so Heavy is too heavy', 1 <= s < 6, s)
    open_kit_add(page)  # ZA5-AC3
    sel = T(page, 'kit-add-weight')
    check('K3c-AC3 kit-add-weight exists once, visible', sel.count() == 1 and shown(sel), sel.count())
    if not sel.count():
        return
    vals, texts = option_values(sel), option_texts(sel)
    check('K3c-AC3 kit-add-weight values: none first, then the seven band ids',
          vals == ['none'] + [b[0] for b in BANDS], vals)
    check('K3c-AC3 kit-add-weight texts: Not set first, then the band names in order',
          texts == ['Not set'] + [b[1] for b in BANDS], texts)
    check('K3c-AC3 kit-add-weight starts on Not set', sel.first.input_value() == 'none')
    nw = add_typed(page, 'Plain Lump')
    check('K3c-AC3 an item added with Not set has no weight in its record', nw is not None and 'weight' not in nw['item'], nw)
    check('K3c-AC3 no kit-item-heavy and no band name on a no-weight row',
          row(page, nw).locator('[data-testid="kit-item-heavy"]').count() == 0
          and not any(NAME[b] in meta(page, nw) for b in NAME if b != 'light'), meta(page, nw))
    # light: no warning
    li = add_typed(page, 'Feather Bundle', 'light')
    check('K3c-AC3 a Light item is stored with weight light', li is not None and li['item'].get('weight') == 'light', li)
    check('K3c-AC3 a Light item shows no kit-item-heavy', row(page, li).locator('[data-testid="kit-item-heavy"]').count() == 0)
    check('K3c-AC3 the Light item meta carries "Light"', 'Light' in meta(page, li), meta(page, li))
    check('K3c-AC3 kit-msg has no weight warning after a light item', 'too heavy' not in txt(T(page, 'kit-msg')).lower()
          and "can't be lifted" not in norm_apos(txt(T(page, 'kit-msg')).lower()), txt(T(page, 'kit-msg')))
    # heavy: warn, still added
    band = 'heavy'
    he = add_typed(page, 'Stone Anvil', band)
    check('K3c-AC3 a Heavy item is still added to a low-Strength crawler', he is not None and he['item'].get('weight') == 'heavy', he)
    if he is None:
        return
    check('K3c-AC3 the Heavy row has kit-item-heavy "Too heavy to lift: needs STR 6"',
          norm_apos(heavy_text(page, he)) == want_warning('heavy'), heavy_text(page, he))
    check('K3c-AC3 the Heavy row meta carries "Heavy"', 'Heavy' in meta(page, he), meta(page, he))
    m = norm_apos(txt(T(page, 'kit-msg')))
    check('K3c-AC3 kit-msg warns with the item name after adding the Heavy item',
          'Stone Anvil' in m and 'too heavy to lift (needs STR 6)' in m, m)
    # unliftable
    un = add_typed(page, 'Moon Rock', 'unliftable')
    check('K3c-AC3 an Unliftable item is still added', un is not None and un['item'].get('weight') == 'unliftable', un)
    if un:
        check("K3c-AC3 the Unliftable row says \"Can't be lifted by anyone\"", norm_apos(heavy_text(page, un)) == want_warning('unliftable'), heavy_text(page, un))
        check('K3c-AC3 the Unliftable meta carries "Unliftable"', 'Unliftable' in meta(page, un), meta(page, un))
        m = norm_apos(txt(T(page, 'kit-msg')))
        check("K3c-AC3 kit-msg: \"Moon Rock: can't be lifted by anyone\"", 'Moon Rock' in m and "can't be lifted by anyone" in m, m)
    # every band edge for this crawler: warning iff liftOk is false
    bad = []
    for b, nm, _ in BANDS[:6]:
        e = add_typed(page, f'Edge {nm}', b)
        has = e is not None and row(page, e).locator('[data-testid="kit-item-heavy"]').count() == 1
        if has != (need(b) > s):
            bad.append((b, s, has))
        elif has and norm_apos(heavy_text(page, e)) != want_warning(b):
            bad.append((b, heavy_text(page, e)))
    check('K3c-AC3 a row warns exactly when its band needs more Strength than the crawler has, with the right number', not bad, bad)
    # a crawler with enough Strength: a code carrying weight
    code = page.evaluate("() => window.DCCLibrary.encode('item', {v: 1, name: 'Coded Beam', kind: 'gear', tier: 'bronze', slot: 'none', weight: 'light'})")
    open_kit_add(page)  # ZA5-AC3
    fill(T(page, 'kit-add-code'), code)
    T(page, 'kit-add-code-go').first.click()
    ce = entry(kit(page), 'Coded Beam')
    check('K3c-AC3 a DIT1. code item keeps its weight and shows the band', ce is not None and ce['item'].get('weight') == 'light'
          and 'Light' in meta(page, ce), ce)
    page.screenshot(path=f'{SHOTS}/form-{VW}.png', full_page=True)


# ------------------------------------------------------------------ AC3 the slot sheet
def t_sheet(page):
    fresh(page, [1])
    gear(page, 'Rex')
    pos(page, 'back').first.click()
    page.get_by_test_id('kit-pos-sheet').first.wait_for(state='visible')
    sel = T(page, 'kit-pos-weight')
    check('K3c-AC3 kit-pos-weight is in the slot sheet', sel.count() == 1, sel.count())
    if not sel.count():
        close_sheet(page)
        return
    check('K3c-AC3 kit-pos-weight offers Not set, then the seven bands',
          option_texts(sel) == ['Not set'] + [b[1] for b in BANDS] and option_values(sel)[0] == 'none', option_texts(sel))
    fill(T(page, 'kit-pos-name'), 'Iron Saddlebag')
    pick(sel, 'veryheavy')
    T(page, 'kit-pos-add').first.click()
    close_sheet(page)
    e = entry(kit(page), 'Iron Saddlebag')
    check('K3c-AC3 Add and wear keeps the chosen weight and wears the item',
          e is not None and e['item'].get('weight') == 'veryheavy' and e.get('at') == 'back', e)
    if e:
        check('K3c-AC3 the worn too-heavy item shows its warning "needs STR 10" in Carried',
              norm_apos(heavy_text(page, e)) == want_warning('veryheavy'), heavy_text(page, e))
        check('K3c-AC3 its meta carries "Very heavy"', 'Very heavy' in meta(page, e), meta(page, e))
    # default is Not set again
    pos(page, 'eyes').first.click()
    page.get_by_test_id('kit-pos-sheet').first.wait_for(state='visible')
    check('K3c-AC3 a fresh slot sheet starts on Not set', T(page, 'kit-pos-weight').first.input_value() == 'none')
    fill(T(page, 'kit-pos-name'), 'Glass Monocle')
    T(page, 'kit-pos-add').first.click()
    close_sheet(page)
    m = entry(kit(page), 'Glass Monocle')
    check('K3c-AC3 Add and wear with Not set stores no weight', m is not None and 'weight' not in m['item'], m)


# ------------------------------------------------------------------ AC3 give
def t_give(page):
    fresh(page, [1, 4])
    gear(page, 'Rex')
    e = add_typed(page, 'Granite Block', 'colossal')
    if not check('K3c-AC3 give: the Colossal item was added', e is not None, txt(T(page, 'kit-msg'))):
        return
    row(page, e).locator('[data-testid="kit-item-menu"]').first.click()
    row(page, e).locator('[data-testid="kit-item-give"]').first.click()
    to = T(page, 'kit-give-to')
    vals = option_values(to)
    other = next((v for v in vals if v and v != page.evaluate('() => window.__dccTracker.current().id')), None)
    if other is None:
        check('K3c-AC3 give: a receiver is offered', False, vals)
        return
    to.first.select_option(value=other)
    T(page, 'kit-preview-ok').first.click()
    gone = entry(kit(page), 'Granite Block') is None
    m = norm_apos(txt(T(page, 'kit-msg')))
    check('K3c-AC3 give: the item left the giver', gone, kit(page))
    check('K3c-AC3 give: kit-msg warns "Granite Block: too heavy to lift (needs STR 20)"',
          'Granite Block' in m and 'too heavy to lift (needs STR 20)' in m, m)
    got = page.evaluate("(id) => { const r = window.__dccTracker.records(); const c = (Array.isArray(r) ? r : Object.values(r)).find(x => x.id === id);"
                        " return c && c.kit ? c.kit.items.map(i => [i.item.name, i.item.weight]) : null; }", other)
    check('K3c-AC3 give: the receiver holds the item with weight colossal', got is not None and ['Granite Block', 'colossal'] in got, got)


# ------------------------------------------------------------------ AC3 sort
def t_sort(page):
    fresh(page, [1])
    gear(page, 'Rex')
    names = {'Moon Rock': 'unliftable', 'Zed Slab': 'colossal', 'Anvil': 'heavy', 'Beam': 'heavy', 'Pebble': 'light', 'Apple': 'none', 'Acorn': 'none'}
    for n, b in names.items():
        add_typed(page, n, b)
    sel = T(page, 'kit-sort')
    vals = option_values(sel) if sel.count() else []
    check('K3c-AC3 kit-sort gains the option weight (last, text Weight)', vals[-1:] == ['weight'] and option_texts(sel)[-1] == 'Weight', (vals, option_texts(sel) if sel.count() else None))
    sel.first.select_option(value='weight')
    got = [n for n in order_names(page) if n in names]
    check('K3c-AC3 Weight sorts heaviest first, then name, with no weight last',
          got == ['Moon Rock', 'Zed Slab', 'Anvil', 'Beam', 'Pebble', 'Acorn', 'Apple'], got)
    tab(page, 'status')
    tab(page, 'kit')
    check('K3c-AC3 the Weight sort is kept for the page session', T(page, 'kit-sort').first.input_value() == 'weight')
    sel.first.select_option(value='name')
    got = [n for n in order_names(page) if n in names]
    check('K3c-AC3 back to Name restores A-Z', got == sorted(names), got)


# ------------------------------------------------------------------ AC4 accessibility
AXE_PATH = ROOT + '/vendor/node_modules/axe-core/axe.min.js'
AXE = AXE_PATH if os.path.exists(AXE_PATH) else None
SIZES_JS = """() => { const out = [];
  for (const e of document.querySelectorAll('[data-testid="kit-add-weight"], [data-testid="kit-pos-weight"], [data-testid="kit-sort"]')) {
    const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    if (r.width === 0 || r.height === 0 || s.visibility === 'hidden') continue;
    if (r.width < 43.5 || r.height < 43.5) out.push(`${e.dataset.testid} ${Math.round(r.width)}x${Math.round(r.height)}`); }
  return out; }"""


def stock(page):
    fresh(page, [1])
    gear(page, 'Rex')
    add_typed(page, 'Stone Anvil', 'heavy')
    add_typed(page, 'Moon Rock', 'unliftable')
    add_typed(page, 'Feather Bundle', 'light')


def t_a11y(page):
    stock(page)
    small = page.evaluate(SIZES_JS)
    pos(page, 'eyes').first.click()
    page.get_by_test_id('kit-pos-sheet').first.wait_for(state='visible')
    small += page.evaluate(SIZES_JS)
    check('K3c-AC4 kit-pos-weight, kit-add-weight and kit-sort are at least 44 px', not small, small)
    page.screenshot(path=f'{SHOTS}/sheet-{VW}.png', full_page=True)
    close_sheet(page)
    check('K3c-AC4 no sideways scroll with weight warnings shown', no_hscroll(page))
    page.screenshot(path=f'{SHOTS}/list-{VW}.png', full_page=True)


def t_axe(browser, vp):
    if not check('K3c-AC4 axe-core available (vendor/node_modules/axe-core)', AXE is not None, AXE_PATH):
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
            for label, sheet in (('Gear tab with warnings', False), ('slot sheet with Weight', True)):
                if sheet:
                    pos(p, 'eyes').first.click()
                    p.get_by_test_id('kit-pos-sheet').first.wait_for(state='visible')
                inject_axe(p, AXE)
                v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                    return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                      .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
                check(f'K3c-AC4 axe: {label} ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
                check(f'K3c-AC4 {label} ({scheme}): no sideways scroll', no_hscroll(p))
                p.screenshot(path=f'{SHOTS}/{re.sub(r"[^a-z]+", "-", label.lower())}-{vp[0]}-{scheme}.png', full_page=True)
                if sheet:
                    close_sheet(p)
            warn = p.locator('[data-testid="kit-item-heavy"]')
            colors = p.evaluate("""() => [...document.querySelectorAll('[data-testid="kit-item-heavy"]')].map(e => getComputedStyle(e).color)""")
            check(f'K3c-AC4 warnings are text, visible ({scheme})', warn.count() == 2 and all(warn.nth(i).is_visible() for i in range(2)) and len(colors) == 2, warn.count())
            bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        finally:
            ctx.close()
    check('K3c-AC4 light and dark modes differ', len(bgs) == 2 and bgs['light'] != bgs['dark'], bgs)


def main():
    global VW
    print(f'# test_kit_weight.py {mode_label() if SERVED else "page " + PAGE}', flush=True)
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
                section('K3c-AC3 form', t_form, page)
                section('K3c-AC3 sheet', t_sheet, page)
                section('K3c-AC3 give', t_give, page)
                section('K3c-AC3 sort', t_sort, page)
                section('K3c-AC4 targets', t_a11y, page)
                ctx.close()
                section('K3c-AC4 axe', t_axe, browser, vp)
            browser.close()
        VW = ''
        check('K3c-AC4 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
        served_checks(check, 'kit weight suite')
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_kit_weight.json', 'w') as f:
        json.dump({'suite': 'test_kit_weight', 'page': PAGE, 'mode': mode_label(), 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
