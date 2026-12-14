#!/usr/bin/env python3
"""Browser tests for the builder's visible crawler codes (SPEC Workstream V: V1-AC1 to AC3, with V4).

Usage: python3 tests/e2e/builder/test_visible_codes.py [dist/builder.html]                    (file mode)
       python3 tests/e2e/builder/test_visible_codes.py --base-url http://127.0.0.1:8790/builder/   (served mode)
Writes reports/test_visible_codes_builder.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

Testids (docs/TRACKER-UI.md "Visible codes"): sheet-code (last step), crawler-code (many, data-name) and
crawler-code-copy (many) on the Party tab. Existing ids: #cpCode, #paste, #addCode, #clearParty, #t-party, #pips.
Readings V-R1, V-R2 are in tests/support/vcommon.py. In addition:
VB1 The last step is reached by seeding the saved draft (localStorage dccgen-draft5, golden Dana) and clicking the last pip.
VB2 "Copy puts the code on the clipboard" is read back with navigator.clipboard.readText (permissions granted).
VB3 Sample crawlers are the ones the Party tab shows on a fresh page; they show no crawler-code and no copy button.
VB4 The copy message is looked for in the page text (#pmsg or #imsg or anywhere in the view).
"""
import sys, os, re, json, subprocess
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, inject_axe, served_checks, positional, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
import vcommon as V  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/builder.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
TRACKER = (BASE_URL.rstrip('/').rsplit('/', 1)[0] + '/tracker/') if SERVED else 'file://' + ROOT + '/dist/tracker.html'
AXE = V.AXE
R = V.Suite('test_visible_codes_builder')
check, section, T = R.check, R.section, V.T
GOLD = {c['id']: c for c in json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']}
COPY_MSG = 'Character code copied. Send it to your DM.'  # ZA2-AC3, ZB3-AC1 (was Party code copied.)


def make_codes():
    drafts = {str(k): v['draft'] for k, v in GOLD.items()}
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(drafts), capture_output=True,
                         text=True, check=True).stdout
    return json.loads(out)


CODES = make_codes()
NAMES = {str(k): v['draft']['n'] for k, v in GOLD.items()}


def ctx_for(b, tag, vp=(1200, 900), scheme='light'):
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme,
                        permissions=['clipboard-read', 'clipboard-write'])
    setup(ctx)
    ctx.on('page', lambda p: (p.on('pageerror', lambda e: R.errors.append(f'{tag} pageerror: {e}')),
                              p.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and R.errors.append(f'{tag} console: {m.text}'))))
    return ctx


def fresh(b, tag, vp=(1200, 900), scheme='light'):
    ctx = ctx_for(b, tag, vp, scheme)
    p = ctx.new_page()
    p.goto(URL)
    p.wait_for_selector('#card', state='attached')
    return ctx, p


def to_finish(p, gid=5):
    """VB1: seed the draft, reload, go to the last step ("Your sheet")."""
    p.evaluate('(d) => localStorage.setItem("dccgen-draft5", JSON.stringify(d))', GOLD[gid]['draft'])
    p.reload()
    p.wait_for_selector('#card', state='attached')
    if p.locator('#t-intake').first.is_visible():  # ZB5-AC4: on the table the one-tab strip is not shown
        p.click('#t-intake')
    p.locator('#pips [data-go]').last.dispatch_event('click')
    p.wait_for_selector('#cpCode', timeout=10000)


def add_codes(p, codes):
    p.click('#t-party')
    p.click('#clearParty')
    p.fill('#paste', '\n'.join(codes))
    p.click('#addCode')


def t_sheet(b):
    ctx, p = fresh(b, 'sheet')
    to_finish(p, 5)
    code = T(p, 'sheet-code')
    ok = check('V1-AC1 the last step shows the code in sheet-code', V.shown(code), code.count())
    f = V.field(code) if ok else None
    check('V1-AC1 sheet-code holds a DCC5. code as text', f and f['value'].startswith('DCC5.') and len(f['value']) > 20, f)
    check('V1-AC1 sheet-code is a read-only, selectable field (V-R1)', f and f['readonly'] and f['selectable'], f)
    check('V1-AC1 ZA2-AC3 the field is labelled "Character code"', ok and (re.search(r'character code', p.locator('#card').inner_text(), re.I)
          and (T(p, 'sheet-code').first.evaluate("e => !!(e.labels && e.labels.length) || !!e.getAttribute('aria-label') || !!e.getAttribute('aria-labelledby')")
               or re.search(r'character code', (T(p, 'sheet-code').first.evaluate("e => (e.parentElement ? e.parentElement.innerText : '')") or ''), re.I))), None)
    cp = p.locator('#cpCode')
    check('V1-AC1 ZA2-AC3 the "Copy character code" button (#cpCode) stays', cp.count() == 1 and 'Copy character code' in cp.inner_text(), cp.count())
    if ok and cp.count():
        by = V.height_of(code) and p.evaluate('([a, b]) => document.querySelector(a).getBoundingClientRect().bottom <= document.querySelector(b).getBoundingClientRect().top + 1',
                                              ['[data-testid="sheet-code"]', '#cpCode'])
        check('V1-AC1 sheet-code sits above the button row', by, None)
        clip = V.clip_after(p, cp)
        check('V1-AC1 V1-AC3 the text shown equals what Copy character code puts on the clipboard (VB2)', f and clip == f['value'], (clip[:40], (f or {}).get('value', '')[:40]))
    # V1-AC3 round trip: the shown code imports into the builder's party box, same crawler
    check('V1-AC3 a code is shown to round-trip', f is not None, None)
    if f:
        add_codes(p, [f['value']])
        names = p.evaluate('() => window.__dccBuilder.party().map((x) => x.n)')
        check('V1-AC3 pasting the shown code into the builder\'s import box gives the same crawler', names == [NAMES['5']], names)
        # and into the tracker
        tp = ctx.new_page()
        tp.goto(TRACKER)
        tp.wait_for_selector('[data-testid="app-title"]')
        tp.get_by_test_id('tab-party').first.click()
        tp.get_by_test_id('import-code').first.fill(f['value'])
        tp.get_by_test_id('import-add').first.click()
        for _ in range(20):
            if V.shown(T(tp, 'cw-prompt')):
                T(tp, 'cw-die-1d6').first.click()
                T(tp, 'cw-stat-STR').first.click()
                T(tp, 'cw-confirm').first.click()
            else:
                break
        tn = V.wait_for(lambda: tp.evaluate('() => window.__dccTracker.records().map((r) => r.identity.name)'), 10, page=tp)
        check('V1-AC3 pasting the shown code into the tracker\'s import box gives the same crawler', tn == [NAMES['5']], tn)
    served_checks(check, 'builder sheet code')
    ctx.close()


def t_party_tab(b):
    ctx, p = fresh(b, 'party')
    p.click('#t-party')
    check('V1-AC2 sample crawlers show no code (crawler-code absent)', T(p, 'crawler-code').count() == 0, T(p, 'crawler-code').count())
    check('V1-AC2 sample crawlers have no Copy code button', T(p, 'crawler-code-copy').count() == 0, T(p, 'crawler-code-copy').count())
    check('V1-AC2 VB3 the Party tab shows the sample note and sample rows', 'sample crawlers' in p.locator('#pbody').inner_text(), p.locator('#pbody').inner_text()[:100])
    codes = [CODES['5'], CODES['2'], CODES['3']]
    add_codes(p, codes)
    names = [NAMES['5'], NAMES['2'], NAMES['3']]
    cc = T(p, 'crawler-code')
    check('V1-AC2 one crawler-code per saved crawler', cc.count() == 3, cc.count())
    check('V1-AC2 one crawler-code-copy per saved crawler', T(p, 'crawler-code-copy').count() == 3, T(p, 'crawler-code-copy').count())
    got = {cc.nth(i).get_attribute('data-name'): V.field(cc.nth(i)) for i in range(cc.count())}
    check('V1-AC2 each crawler-code carries data-name = the crawler\'s name', sorted(got) == sorted(names), sorted(got))
    check('V1-AC2 each is a read-only DCC5. text field (V-R1)', got and all(f['value'].startswith('DCC5.') and f['readonly'] and f['selectable'] for f in got.values()), got)
    check('V1-AC2 the text shown is the code that was added (same text the import box accepts)',
          all(got.get(n) and got[n]['value'] == c for n, c in zip(names, codes)), {n: (f['value'][:30]) for n, f in got.items()})
    for n, c in zip(names, codes):
        btn = p.locator(f'[data-testid="crawler-code-copy"][data-name="{n}"]')
        if btn.count() == 0:  # the copy button may sit in the same row without data-name: take it by position
            btn = T(p, 'crawler-code-copy').nth(names.index(n))
        clip = V.clip_after(p, btn) if T(p, 'crawler-code-copy').count() else ''
        check(f'V1-AC2 V1-AC3 Copy code for {n} puts exactly the shown code on the clipboard', clip == got[n]['value'] if n in got else False, clip[:40])
        check(f'V1-AC2 VB4 copying says "{COPY_MSG}"', COPY_MSG in p.locator('#v-party').inner_text() or COPY_MSG in p.inner_text('body'), p.inner_text('#pmsg'))
    # round trip: clear, paste the shown code back, same crawler
    if got.get(NAMES['2']):
        shown_code = got[NAMES['2']]['value']
        add_codes(p, [shown_code])
        again = p.evaluate('() => window.__dccBuilder.party().map((x) => x.n)')
        check('V1-AC3 round trip: the shown code pasted back gives the same crawler', again == [NAMES['2']], again)
        check('V1-AC3 ... and shows the same code again', V.field(T(p, 'crawler-code')) and V.field(T(p, 'crawler-code'))['value'] == shown_code, None)
    # a saved crawler from the last step ("Save crawler") shows a code too
    to_finish(p, 5)
    p.click('#toParty')
    p.click('#t-party')
    check('V1-AC2 a crawler saved with "Save crawler" shows its code on the Party tab',
          T(p, 'crawler-code').filter(has_text='').count() >= 1 and any(
              V.field(T(p, 'crawler-code').nth(i))['value'].startswith('DCC5.') for i in range(T(p, 'crawler-code').count())), T(p, 'crawler-code').count())
    served_checks(check, 'builder party tab codes')
    ctx.close()


def t_layout(b):
    for vp in V.VIEWPORTS:
        for scheme in V.SCHEMES:
            tag = f'{vp[0]} {scheme}'
            ctx, p = fresh(b, f'quality {tag}', vp, scheme)
            to_finish(p, 5)
            ok, sw = V.no_sideways(p)
            check(f'V4-AC1 sheet step has no horizontal scroll ({tag})', ok, sw)
            sc = T(p, 'sheet-code')
            f = V.field(sc)
            check(f'V4-AC1 the long code wraps inside its field ({tag})', f is not None and not f['overflowX'] and
                  sc.first.evaluate('(e) => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1'), f)
            if AXE:
                inject_axe(p, AXE)
                v = p.evaluate("""async () => (await axe.run(document, {resultTypes: ['violations']})).violations.map(x => x.id + ' x' + x.nodes.length)""")
                check(f'V4-AC2 axe clean on the last step ({tag})', not v, v)
            add_codes(p, [CODES['5'], CODES['2']])
            ok, sw = V.no_sideways(p)
            check(f'V4-AC1 Party tab with codes has no horizontal scroll ({tag})', ok, sw)
            fl = [V.field(T(p, 'crawler-code').nth(i)) for i in range(T(p, 'crawler-code').count())]
            check(f'V4-AC1 long codes wrap inside their fields on the Party tab ({tag})', fl and all(not x['overflowX'] for x in fl), fl)
            small = [i for i in range(T(p, 'crawler-code-copy').count()) if V.height_of(T(p, 'crawler-code-copy').nth(i)) < 43.5]
            check(f'V4-AC1 Copy code buttons are at least 44 px tall ({tag})', T(p, 'crawler-code-copy').count() and not small, small)
            if AXE:
                inject_axe(p, AXE)
                v = p.evaluate("""async () => (await axe.run(document, {resultTypes: ['violations']})).violations.map(x => x.id + ' x' + x.nodes.length)""")
                check(f'V4-AC2 axe clean on the Party tab with codes ({tag})', not v, v)
            served_checks(check, f'builder quality {tag}')
            ctx.close()


def main():
    print('# test_visible_codes.py (builder, SPEC Workstream V)', flush=True)
    v8cov.reset()
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        section('V1-AC1 sheet code', t_sheet, b)
        section('V1-AC2 party tab', t_party_tab, b)
        section('V4 layout and axe', t_layout, b)
        b.close()
    check('V4-AC2 zero console errors and page errors', not R.errors, R.errors[:10])
    R.finish()


if __name__ == '__main__':
    main()
