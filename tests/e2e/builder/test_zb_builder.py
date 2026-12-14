#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZB in the builder: ZB1-AC2 (Save to my characters whenever the last step
shows, a reload included), ZB3-AC1 (DM, not GM, on screen), ZB5-AC2 (the rules gate's 44 px tick row), ZB5-AC4 (no
one-tab strip on the table; "Step N of M" and a progress bar under 600 px; the dots' order and words) and ZB5-AC5
(Crawler number: digits only, 500,000 to 12,900,000). Written from docs/SPEC.md "Workstream ZB" and the builder as it
was before it (commit ccc5501); nothing here reads the ZB build.

Usage: node build.mjs && python3 tests/e2e/builder/test_zb_builder.py [dist/site]
       (scripts/test.sh passes dist/builder.html or --base-url: both are ignored, as in test_z_builder.py; this suite
       serves dist/site itself, since it needs the table's builder file next to the demo's)
Writes reports/test_zb_builder.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

The table builder is dist/site/builder/table.html (served at /builder/ by the Worker, here at /builder/table.html);
the demo builder is /builder/. Any /api/ request is answered 404 by Playwright (test_z_builder.open_page).

Readings (where the spec leaves a detail open):
ZBB1 ZB1-AC2 the last step ("Your sheet", #cpCode shown) is reached as test_z_builder.py does (seed dccgen-draft5
     with a golden crawler, press the last step dot); then the page is reloaded and the builder, which keeps the step
     in the draft, opens straight onto the last step. save-character must be there both times.
ZBB2 ZB5-AC4 "the one-tab strip is not shown": #t-intake (and its nav.tabs) is not shown on the table builder, at
     1200 and 390 px; the demo builder keeps it. "Under 600 px": at 390 px #pips' dots are not shown, and
     step-progress is shown: the text "Step N of M" (N <= M) is in step-progress or its parent, and a progress bar is
     step-progress itself or inside it (<progress> or role=progressbar). At 1200 px the dots show and step-progress
     does not. "Keep their order": the dots' data-go values rise left to right. "Stats and Combat show their words in
     their titles": the stats and combat dots' title attribute (or text) holds "Stats" and "Combat".
ZBB3 ZB5-AC5 the Crawler number field (#f-no) is on the "Who walks into the dungeon?" step. "Not saved": after the
     input, dccgen-draft5's `no` keeps the last good value. "A message under the field": the text of the field's
     .fld box grows (a message appears) after a bad value, and is back to its plain text after a good one. Bad: "abc",
     "499999", "12900001", "-600000"; good: "500000", "12900000", "600000" and, since ZC5-AC5, "1,000,000" and
     "12 900 000" (saved as 1000000 and 12900000).
ZBB4 ZB5-AC2 the rules gate opens on a context whose dccRules.v1.owned key is removed after the preset; the
     <label> holding rules-gate-check (input.labels[0] or the closest label) is at least 44 px tall (1 px slack).
ZBB5 ZB3-AC1 the visible text (body innerText) holds no "GM" word (case-sensitive) on the first step, the "Who walks
     in" step and the last step of the table builder, and on the demo builder's first step.
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_z_builder as Z  # noqa: E402  (open_page, to_finish, GOLD, TABLE, DEMO and its error log)
import serve  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

SITE, REPORTS, TABLE, DEMO, GOLD = Z.SITE, Z.REPORTS, Z.TABLE, Z.DEMO, Z.GOLD
GM_WORD = re.compile(r'\bGM\b')
passed, failed = [], []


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


def seed(p, gid=5, step=None):
    d = dict(GOLD[gid]['draft'])
    if step is not None:
        d['step'] = step
    p.evaluate('(d) => localStorage.setItem("dccgen-draft5", JSON.stringify(d))', d)
    p.reload()
    p.wait_for_selector('#card', state='attached')
    if p.locator('#t-intake').count() and p.locator('#t-intake').first.is_visible():
        p.click('#t-intake')


def gm_hits(p):
    return [ln.strip() for ln in p.inner_text('body').split('\n') if GM_WORD.search(ln)][:5]


def stored_no(p):
    return p.evaluate('() => { try { return JSON.parse(localStorage.getItem("dccgen-draft5")).no; } catch (e) { return null; } }')


# ------------------------------------------------------------------ ZB1-AC2
def t_save(browser, base):
    ctx, p = Z.open_page(browser, base, TABLE, 'zb1-2')
    Z.to_finish(p)
    check('ZB1-AC2 ZBB1 the last step shows "Save to my characters" (save-character)', p.get_by_test_id('save-character').count() == 1)
    hits = gm_hits(p)
    check('ZB3-AC1 ZBB5 table builder, last step: the page says DM, never GM', not hits, hits)
    p.reload()
    p.wait_for_selector('#card', state='attached')
    try:
        p.wait_for_selector('#cpCode', timeout=8000)
        on_last = True
    except Exception:  # noqa: BLE001
        on_last = False
    check('ZB1-AC2 setup: a reload opens straight onto the last step', on_last)
    p.wait_for_timeout(300)
    sc = p.get_by_test_id('save-character')
    check('ZB1-AC2 ZBB1 after a reload onto the last step, save-character is still there', sc.count() == 1 and sc.first.is_visible(), sc.count())
    ctx.close()


# ------------------------------------------------------------------ ZB5-AC4
STEPS = """() => { const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const pips = [...document.querySelectorAll('#pips [data-go]')];
    const sp = document.querySelector('[data-testid="step-progress"]');
    const scope = sp ? (sp.parentElement || sp) : null;
    const bar = sp && (sp.matches('progress, [role=progressbar]') ? sp : sp.querySelector('progress, [role=progressbar]'));
    const lab = (e) => ((e.getAttribute('title') || '') + ' ' + e.textContent + ' ' + (e.getAttribute('aria-label') || ''));
    return { tabs: vis(document.getElementById('t-intake')), pipsShown: pips.some(vis), order: pips.map((e) => +e.dataset.go),
             titles: pips.map((e) => e.getAttribute('title') || e.textContent.trim()),
             sp: vis(sp), spText: scope ? scope.textContent.replace(/\\s+/g, ' ').trim() : '', bar: vis(bar) }; }"""


def t_steps(browser, base):
    for vp in ((1200, 900), (390, 800)):
        for path, label in ((TABLE, 'table'), (DEMO, 'demo')):
            ctx, p = Z.open_page(browser, base, path, f'zb5-4-{label}-{vp[0]}', vp)
            seed(p, step=1)
            p.wait_for_timeout(300)
            st = p.evaluate(STEPS)
            tag = f'{label} builder {vp[0]}px'
            if label == 'table':
                check(f'ZB5-AC4 ZBB2 {tag}: the one-tab strip (t-intake) is not shown', not st['tabs'], st)
            else:
                check(f'ZB5-AC4 ZBB2 {tag}: the demo keeps its tab strip', st['tabs'], st)
            if vp[0] < 600:
                m = re.search(r'Step (\d+) of (\d+)', st['spText'])
                check(f'ZB5-AC4 ZBB2 {tag}: the step dots are not shown', not st['pipsShown'], st)
                check(f'ZB5-AC4 ZBB2 {tag}: step-progress shows "Step N of M" and a progress bar',
                      st['sp'] and st['bar'] and m and int(m.group(1)) <= int(m.group(2)), st)
            else:
                check(f'ZB5-AC4 ZBB2 {tag}: the dots show and step-progress does not', st['pipsShown'] and not st['sp'], st)
                check(f'ZB5-AC4 ZBB2 {tag}: the dots keep their order', st['order'] == sorted(st['order']) and len(st['order']) > 3, st['order'])
                t = ' | '.join(st['titles'])
                check(f'ZB5-AC4 ZBB2 {tag}: the stats and combat dots show "Stats" and "Combat" in their titles',
                      any(re.search(r'\bStats\b', x) for x in st['titles']) and any(re.search(r'\bCombat\b', x) for x in st['titles']), t)
            if vp[0] == 1200:
                hits = gm_hits(p)
                check(f'ZB3-AC1 ZBB5 {tag}, first step: the page says DM, never GM', not hits, hits)
            ctx.close()


# ------------------------------------------------------------------ ZB5-AC5
def to_who(p):
    """ZBB3: press the step dots from the last back until #f-no shows."""
    pips = p.locator('#pips [data-go]')
    for i in range(pips.count() - 1, -1, -1):
        pips.nth(i).dispatch_event('click')  # works at any width (ZB5-AC4 hides the dots under 600 px)
        p.wait_for_timeout(150)
        if p.locator('#f-no').count():
            return True
    return False


def fld_text(p):
    return p.evaluate("() => { const i = document.getElementById('f-no'); const f = i && i.closest('.fld'); return f ? f.innerText.replace(/\\s+/g, ' ').trim() : null; }")


def t_number(browser, base):
    ctx, p = Z.open_page(browser, base, TABLE, 'zb5-5')
    seed(p)
    if not check('ZB5-AC5 setup: the Crawler number field is reached', to_who(p)):
        ctx.close()
        return
    hits = gm_hits(p)
    check('ZB3-AC1 ZBB5 table builder, "Who walks in" step: the page says DM, never GM', not hits, hits)
    f = p.locator('#f-no')
    f.fill('600000')
    p.wait_for_timeout(200)
    plain = fld_text(p)
    check('ZB5-AC5 ZBB3 a good number (600000) is saved', stored_no(p) == '600000', stored_no(p))
    # ZC5-AC5 moved "1,000,000" and "12 900 000" from bad to good: commas and spaces are stripped before the check and the
    # digits are stored (tests/e2e/builder/test_zc_builder.py pins the typing, the stored digits and the hint)
    for bad in ('abc', '499999', '12900001', '-600000'):
        f.fill(bad)
        p.wait_for_timeout(250)
        check(f'ZB5-AC5 ZBB3 "{bad}" is not saved', stored_no(p) == '600000', stored_no(p))
        t = fld_text(p)
        check(f'ZB5-AC5 ZBB3 "{bad}" shows a message under the field', t is not None and t != plain and len(t) > len(plain), (t, plain))
    for good, digits in (('500000', '500000'), ('12900000', '12900000'), ('1,000,000', '1000000'), ('12 900 000', '12900000')):
        f.fill(good)
        p.wait_for_timeout(250)
        check(f'ZB5-AC5 ZC5-AC5 ZBB3 "{good}" is accepted and saved as digits, and no message shows', stored_no(p) == digits and fld_text(p) == plain,
              (stored_no(p), fld_text(p)))
    ctx.close()


# ------------------------------------------------------------------ ZB5-AC2 the rules gate
def t_gate(browser, base):
    ctx, p = Z.open_page(browser, base, DEMO, 'zb5-2-gate')
    ctx.add_init_script("try { localStorage.removeItem('dccRules.v1.owned'); } catch (e) {}")
    p.reload()
    try:
        p.get_by_test_id('rules-gate').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    h = p.evaluate("""() => { const e = document.querySelector('[data-testid="rules-gate-check"]'); if (!e) return null;
        const l = (e.labels && e.labels[0]) || e.closest('label'); return l ? l.getBoundingClientRect().height : 0; }""")
    check('ZB5-AC2 ZBB4 the rules gate is shown (setup)', h is not None, h)
    check('ZB5-AC2 ZBB4 the rules gate tick box has a 44 px tall clickable label row', h is not None and h >= 43, h)
    ctx.close()


def main():
    print(f'# test_zb_builder.py site {SITE}', flush=True)
    if not check('ZB builder/table.html and builder/index.html are built', os.path.isfile(SITE + '/builder/table.html')
                 and os.path.isfile(SITE + '/builder/index.html'), SITE):
        return finish()
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZB1-AC2 save', t_save, browser, base)
            section('ZB5-AC4 steps', t_steps, browser, base)
            section('ZB5-AC5 number', t_number, browser, base)
            section('ZB5-AC2 gate', t_gate, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('ZB zero uncaught page or console errors', not Z.ERRORS, '\n'.join(Z.ERRORS[:20]))
    finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_zb_builder.json', 'w') as f:
        json.dump({'suite': 'test_zb_builder', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
