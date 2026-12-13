#!/usr/bin/env python3
"""Browser tests for SPEC Workstream X on the tracker page, this-device mode: X4-AC5 (the GM loot panel's "Open a loot
box"), X4-AC3 (an item's aiText on the Gear tab's item sheet) and X4-AC6 (hostile aiText as text; 44 px, axe at 390 and
1200 px, light and dark).

Usage: node build.mjs && python3 tests/e2e/tracker/test_x_loot_box.py [dist/tracker.html]
       python3 tests/e2e/tracker/test_x_loot_box.py --base-url http://127.0.0.1:8790/tracker/   (served mode)
Writes reports/test_x_loot_box.json and screenshots in reports/x-box-shots/. Every check id starts with the AC id and ends
with the viewport width. Exit 1 if any check failed.

Written from docs/SPEC.md "Workstream X" before the code. Helpers come from test_kit.py (docs/KIT-UI.md testids);
crawlers are the golden Rex and Marcus (Floor 1). Every item here is invented. Readings (where the spec is open):
XB-R1  The expected box is window.DCCLootBox.open({ type, tier, floor }, rng) in the page, with the same seeded rng
       given to window.__dccTracker.setBoxRng and floor = the `loot-to` crawler's Floor (1 for the goldens).
XB-R2  `box-type` and `box-tier` are <select>s whose option values are the type and tier ids, in DCCLootBox order.
XB-R3  `box-gold` holds the gold as a number (digits, thousands separators allowed); `box-line` text holds the item's
       name, its tier (id or name, any case) and its aiText.
XB-R4  `loot-result` reads `Box: N items and G gold → <crawler name>`; G may carry thousands separators.
XB-R5  "Gear item sheet": the Gear tab's item row once its menu (`kit-item-menu`) is open; if no `item-aitext` shows
       there, tapping the item name (`kit-item-name`) is tried. `item-aitext` (or its container) reads "System AI says".
XB-R6  Celestial gold is 0, so no `wealth` op is sent: the crawler's gold is unchanged.
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
sys.path.insert(0, HERE)
sys.path.insert(0, ROOT + '/tests/support')
import test_kit as TK  # noqa: E402  (tracker helpers, file or served mode)
from common import setup, inject_axe, served_checks, mode_label, SERVED  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

T, shown, txt, fill, tab = TK.T, TK.shown, TK.txt, TK.fill, TK.tab
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/x-box-shots'
os.makedirs(SHOTS, exist_ok=True)
passed, failed, ERRORS = [], [], []
VW = ''
ARROW = '→'
TYPES = ['adventurer', 'assassin', 'asshole', 'boss', 'blast', 'looter', 'longshot', 'roughluck', 'mechanic', 'pet',
         'quest', 'savage', 'survivor']
LABELS = ['Adventurer', "Assassin's", 'Asshole', 'Boss', 'Demolition', 'Looter', 'Long Shot', 'Rough Luck', "Mechanic's",
          'Pet', 'Quest', 'Savage', "Survivor's"]
TIERS = ['bronze', 'silver', 'gold', 'platinum', 'legendary', 'celestial']
HOSTILE = '<img src=x onerror=window.__pwned=1>"><svg onload=window.__pwned=2>'
MOP = {'v': 1, 'name': 'Grout Mop', 'kind': 'gear', 'tier': 'bronze', 'description': 'A mop.',
       'aiText': 'A mop. The dungeon thanks you for volunteering as janitor.'}
BUCKET = {'v': 1, 'name': 'Plain Bucket', 'kind': 'gear', 'tier': 'bronze'}
NASTY = {'v': 1, 'name': 'Nasty Mop', 'kind': 'gear', 'tier': 'bronze', 'aiText': HOSTILE}
MULBERRY = """(seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }"""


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
        return None


def watch(page, tag):
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    page.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and ERRORS.append(f'{tag} console: {m.text}'))


def set_box_rng(page, seed):
    page.evaluate(f'(seed) => window.__dccTracker.setBoxRng(({MULBERRY})(seed))', seed)


def expected(page, typ, tier, seed, floor=1):
    """XB-R1."""
    return page.evaluate(f"""([t, r, seed, floor]) => window.DCCLootBox.open({{ type: t, tier: r, floor }}, ({MULBERRY})(seed))""",
                         [typ, tier, seed, floor])


def digits(s):
    return [int(x.replace(',', '').replace(' ', '').replace(' ', '')) for x in re.findall(r'\d[\d,  ]*', s or '')]


def lines(page):
    return page.locator('[data-testid="box-line"]')


def line(page, i):
    return page.locator(f'[data-testid="box-line"][data-index="{i}"]')


def gold_re(g):
    return f'(?:{g}|{g:,})'


def open_box(page, typ, tier, seed):
    TK.set_value(T(page, 'box-type'), typ)
    TK.set_value(T(page, 'box-tier'), tier)
    set_box_rng(page, seed)
    T(page, 'box-open').first.click()
    TK.wait_until(page, lambda: shown(T(page, 'box-result')))


def result_matches(page, exp, label):
    q = txt(T(page, 'box-quip'))
    check(f'X4-AC5 {label}: box-quip is the box\'s opening line', exp is not None and q == exp['quip'], (q, exp and exp['quip']))
    check(f'X4-AC5 XB-R3 {label}: box-gold shows {exp and exp["gold"]}', exp is not None and exp['gold'] in digits(txt(T(page, 'box-gold'))),
          txt(T(page, 'box-gold')))
    n = len(exp['items']) if exp else -1
    check(f'X4-AC5 {label}: one box-line per item ({n})', lines(page).count() == n, lines(page).count())
    for i, it in enumerate((exp or {}).get('items', [])):
        t = txt(line(page, i))
        check(f'X4-AC5 XB-R3 {label}: box-line {i} shows name, tier and aiText ({it["name"]})',
              it['name'] in t and it['tier'].lower() in t.lower() and it['aiText'] in t, t[:300])


# ------------------------------------------------------------------ X4-AC5 the loot box opener
def t_box(page):
    TK.fresh(page, [1, 2])
    TK.select(page, 'Rex')
    tab(page, 'party')
    check('X4-AC5 the GM loot panel (kit-panel) is on the Party view', shown(T(page, 'kit-panel')))
    check('X4-AC5 window.DCCLootBox and window.DCCPack are on the tracker page',
          page.evaluate('() => typeof window.DCCLootBox === "object" && typeof window.DCCPack === "object"'))
    check('X4-AC5 the test hook has setBoxRng', page.evaluate('() => typeof window.__dccTracker.setBoxRng === "function"'))
    panel = T(page, 'kit-panel')
    check('X4-AC5 the panel offers "Open a loot box"', re.search(r'open a loot box', txt(panel), re.I) is not None, txt(panel)[:300])
    check('X4-AC5 XB-R2 box-type lists the 13 box types in order', TK.option_values(T(page, 'box-type')) == TYPES,
          TK.option_values(T(page, 'box-type')))
    opts = TK.option_texts(T(page, 'box-type'))
    check('X4-AC5 box-type shows our labels', len(opts) == 13 and all(lab in o for lab, o in zip(LABELS, opts)), opts)
    check('X4-AC5 XB-R2 box-tier lists the six tiers', TK.option_values(T(page, 'box-tier')) == TIERS, TK.option_values(T(page, 'box-tier')))
    check('X4-AC5 no box-result before a box is opened', not shown(T(page, 'box-result')))
    marcus = TK.rec_of(page, 'Marcus')
    TK.select_crawler(T(page, 'loot-to'), marcus)
    floor = marcus['state'].get('floor', 1) if marcus else 1
    open_box(page, 'pet', 'silver', 11)
    exp = expected(page, 'pet', 'silver', 11, floor)
    check('X4-AC5 box-open shows box-result', shown(T(page, 'box-result')))
    result_matches(page, exp, 'Silver Pet box')
    # reroll with another seed
    set_box_rng(page, 12)
    T(page, 'box-reroll').first.click()
    exp2 = expected(page, 'pet', 'silver', 12, floor)
    TK.wait_until(page, lambda: txt(T(page, 'box-quip')) != '' and exp2['gold'] in digits(txt(T(page, 'box-gold'))))
    result_matches(page, exp2, 'box-reroll')
    # give it all to Marcus
    before = TK.kit(page, marcus['id'])
    n0, g0 = len(before['items']), before.get('gold', 0)
    TK.select_crawler(T(page, 'loot-to'), marcus)
    T(page, 'box-give').first.click()
    TK.wait_until(page, lambda: len(TK.kit(page, marcus['id'])['items']) == n0 + len(exp2['items']))
    after = TK.kit(page, marcus['id'])
    got = [e['item'] for e in after['items'][n0:]]
    check('X4-AC5 box-give gives every item to the loot-to crawler (one itemAdd each)',
          sorted(i['name'] for i in got) == sorted(i['name'] for i in exp2['items']), [i['name'] for i in got])
    check('X4-AC5 X3-AC2 the given items keep their aiText', all(i.get('aiText') for i in got), [i.get('aiText') for i in got])
    check(f'X4-AC5 box-give adds the gold ({exp2["gold"]}) with wealth', after.get('gold', 0) == g0 + exp2['gold'], (g0, after.get('gold')))
    n, g = len(exp2['items']), exp2['gold']
    lr = txt(T(page, 'loot-result'))
    check('X4-AC5 XB-R4 loot-result reads "Box: N items and G gold → Marcus"',
          re.fullmatch(rf'Box: {n} items and {gold_re(g)} gold {ARROW} Marcus', lr) is not None, lr)
    check('X4-AC5 Rex got nothing', TK.kit(page, TK.rec_of(page, 'Rex')['id'])['items'] == [])
    # (lead: no log check here; itemAdd never writes the crawler's log and spec X4-AC5 doesn't ask for one)
    # celestial: no gold
    open_box(page, 'adventurer', 'celestial', 13)
    exp3 = expected(page, 'adventurer', 'celestial', 13, floor)
    result_matches(page, exp3, 'Celestial box')
    rex = TK.rec_of(page, 'Rex')
    TK.select_crawler(T(page, 'loot-to'), rex)
    g0 = TK.kit(page, rex['id']).get('gold', 0)
    T(page, 'box-give').first.click()
    TK.wait_until(page, lambda: len(TK.kit(page, rex['id'])['items']) == len(exp3['items']))
    check('X4-AC5 XB-R6 a box with no gold gives the items and leaves gold alone', len(TK.kit(page, rex['id'])['items']) == 3
          and TK.kit(page, rex['id']).get('gold', 0) == g0, TK.kit(page, rex['id']))
    lr = txt(T(page, 'loot-result'))
    check('X4-AC5 XB-R4 loot-result reads "Box: 3 items and 0 gold → Rex"', lr == f'Box: 3 items and 0 gold {ARROW} Rex', lr)
    # a boss box shows one enchanted item
    open_box(page, 'boss', 'bronze', 14)
    exp4 = expected(page, 'boss', 'bronze', 14, floor)
    result_matches(page, exp4, 'Bronze Boss box')


# ------------------------------------------------------------------ X4-AC3 Gear item sheet
def gear_ai(page, e):
    """XB-R5: the item-aitext shown for this kit entry once its sheet is open."""
    row = TK.row(page, e)
    menu = row.locator('[data-testid="kit-item-menu"]')
    if menu.count():
        menu.first.click()
    loc = page.locator('[data-testid="item-aitext"]').filter(visible=True)
    if not loc.count():
        nm = row.locator('[data-testid="kit-item-name"]')
        if nm.count():
            nm.first.click()
        loc = page.locator('[data-testid="item-aitext"]').filter(visible=True)
    return loc


def close_sheet(page):
    page.keyboard.press('Escape')
    page.wait_for_timeout(100)


def t_gear(page):
    TK.fresh(page, [1, 2])
    TK.gear(page)
    mop = TK.add_item(page, MOP)
    bucket = TK.add_item(page, BUCKET)
    nasty = TK.add_item(page, NASTY)
    check('X4-AC3 X1-AC6 an item added by code keeps its aiText', mop['item'].get('aiText') == MOP['aiText'], mop['item'])
    loc = gear_ai(page, mop)
    t = txt(loc)
    check('X4-AC3 XB-R5 the Gear item sheet shows the aiText (item-aitext)', loc.count() == 1 and MOP['aiText'] in t, t)
    label = loc.first.evaluate('e => (e.textContent + " " + (e.parentElement ? e.parentElement.textContent : "")) + " " + (e.getAttribute("aria-label") || "")') if loc.count() else ''
    check('X4-AC3 it is labelled "System AI says"', 'System AI says' in label, label[:200])
    close_sheet(page)
    loc = gear_ai(page, bucket)
    check('X4-AC3 an item with no aiText shows no item-aitext', loc.count() == 0, txt(loc))
    close_sheet(page)
    loc = gear_ai(page, nasty)
    check('X4-AC6 markup in an item aiText shows as text on the Gear sheet', HOSTILE in txt(loc), txt(loc))
    check('X4-AC6 nothing was injected', page.evaluate("""() => document.querySelectorAll('img[src="x"], svg[onload]').length
        + (window.__pwned === undefined ? 0 : 100)""") == 0)
    close_sheet(page)


# ------------------------------------------------------------------ X4-AC6 targets and axe
SMALL_JS = """(sel) => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length)
    .map(e => { const r = e.getBoundingClientRect(); return [e.dataset.testid || e.tagName, Math.round(r.width), Math.round(r.height)]; })
    .filter(x => x[1] < 43.5 || x[2] < 43.5)"""
NEW = ('[data-testid="box-type"], [data-testid="box-tier"], [data-testid="box-open"], [data-testid="box-give"], '
       '[data-testid="box-reroll"]')


def t_look(browser, vp):
    bgs = {}
    for scheme in ('light', 'dark'):
        ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
        setup(ctx)
        p = ctx.new_page()
        p.set_default_timeout(TK.TIMEOUT)
        watch(p, f'x-{scheme}@{vp[0]}')
        try:
            p.goto(TK.URL)
            p.wait_for_selector('[data-testid="app-title"]')
            TK.fresh(p, [1, 2])
            tab(p, 'party')
            open_box(p, 'adventurer', 'gold', 21)
            small = p.evaluate(SMALL_JS, NEW)
            check(f'X4-AC6 the loot box controls are at least 44 px ({scheme})', not small, small[:8])
            check(f'X4-AC6 no sideways scroll with box-result open ({scheme})', TK.no_hscroll(p))
            fam = T(p, 'box-result').first.evaluate('e => getComputedStyle(e).fontFamily') if T(p, 'box-result').count() else ''
            check(f'X4-AC6 box-result uses the house type ({scheme})', 'Barlow' in fam or 'Bungee' in fam, fam)
            if check('X4-AC6 axe-core available', TK.AXE is not None):
                inject_axe(p, TK.AXE)
                v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                    return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                      .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
                check(f'X4-AC6 axe: the party view with a box open ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
            p.screenshot(path=f'{SHOTS}/box-{vp[0]}-{scheme}.png', full_page=True)
            bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        finally:
            ctx.close()
    check('X4-AC6 light and dark differ', bgs.get('light') != bgs.get('dark'), bgs)


def main():
    global VW
    print(f'# test_x_loot_box.py {mode_label()} {TK.URL}', flush=True)
    if not SERVED and not os.path.exists(TK.PAGE):
        check('build: dist/tracker.html exists (node build.mjs)', False, TK.PAGE)
        return finish()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for vp in TK.VIEWPORTS:
            VW = str(vp[0])
            ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
            setup(ctx)
            page = ctx.new_page()
            page.set_default_timeout(TK.TIMEOUT)
            watch(page, f'x-main@{vp[0]}')
            page.goto(TK.URL)
            page.wait_for_selector('[data-testid="app-title"]')
            section('X4-AC5 box', t_box, page)
            section('X4-AC3 gear', t_gear, page)
            ctx.close()
            section('X4-AC6 look', t_look, browser, vp)
        browser.close()
    VW = ''
    check('X4-AC6 zero uncaught page errors and console errors', not ERRORS, '\n'.join(ERRORS[:10]))
    served_checks(check, 'x loot box suite')
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_x_loot_box.json', 'w') as f:
        json.dump({'suite': 'test_x_loot_box', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
