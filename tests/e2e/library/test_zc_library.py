#!/usr/bin/env python3
"""Browser check for SPEC ZC5-AC3: the library's empty text reads "No <things> yet. Make one, or load the Sample pack." on
each of the four tabs of an empty library (monsters, items, encounters, loot tables), and the old line ("Your library starts
empty: nothing here is made for you.") is gone. Written from docs/SPEC.md "Workstream ZC" and the page as it was before it
(commit dbb93f8); nothing here reads the ZC build.

Usage: python3 tests/e2e/library/test_zc_library.py [dist/library.html]                    (file mode)
       python3 tests/e2e/library/test_zc_library.py --base-url http://localhost:8790/library/   (served mode)
Writes reports/test_zc_library.json. Every check id starts with the AC id it covers. Exit 1 if any check failed.

Readings:
  ZCL1 The empty block is `<p>-empty` (mon-empty, item-empty, enc-empty, loot-empty); its first paragraph is the sentence,
       with <things> the page's own plural: "monsters", "items", "encounters", "loot tables". The block's create button stays.
  ZCL2 "Sample pack" is the label of the pack-open button the sentence points at, which is shown on the page.
"""
import sys, os, re, json, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, positional, SERVED, BASE_URL  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/library.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
REPORTS = ROOT + '/reports'
passed, failed, ERRORS = [], [], []
KINDS = [('monsters', 'mon', 'monsters'), ('items', 'item', 'items'), ('encounters', 'enc', 'encounters'), ('loot', 'loot', 'loot tables')]


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        failed.append({'id': cid, 'detail': str(detail)[:800]})
        print('FAIL', cid, '::', str(detail)[:300], flush=True)
    return bool(cond)


def t_empty(browser, vp):
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]})
    ctx.set_default_timeout(8000)
    setup(ctx)
    p = ctx.new_page()
    p.on('pageerror', lambda e: ERRORS.append(f'pageerror: {e}'))
    p.goto(URL)
    p.wait_for_selector('[data-testid="lib-title"]')
    p.evaluate('() => localStorage.clear()')
    p.reload()
    p.wait_for_selector('[data-testid="lib-title"]')
    for tab, pre, many in KINDS:
        t = p.get_by_test_id(f'tab-{tab}')
        if t.first.get_attribute('aria-selected') != 'true':
            t.first.click()
        e = p.get_by_test_id(f'{pre}-empty')
        try:
            e.first.wait_for(timeout=5000)
        except Exception:  # noqa: BLE001
            pass
        txt = re.sub(r'\s+', ' ', e.first.inner_text()) if e.count() else ''
        want = f'No {many} yet. Make one, or load the Sample pack.'
        para = re.sub(r'\s+', ' ', e.first.locator('p').first.inner_text()) if e.count() else ''
        check(f'ZC5-AC3 ZCL1 {vp[0]} px, {tab}: the empty text reads "{want}"', para == want, txt)
        check(f'ZC5-AC3 ZCL1 {vp[0]} px, {tab}: the old line "nothing here is made for you" is gone', 'nothing here is made' not in txt and 'starts empty' not in txt, txt)
        pk = p.get_by_test_id('pack-open')
        check(f'ZC5-AC3 ZCL2 {vp[0]} px, {tab}: the Sample pack button the text points at is shown', pk.count() >= 1 and pk.first.is_visible(), pk.count())
    ctx.close()


def main():
    print(f'# test_zc_library.py ({"served " + BASE_URL if SERVED else "file " + PAGE})', flush=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for vp in ((1200, 900), (390, 800)):
            try:
                t_empty(browser, vp)
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                check(f'ZC5-AC3 {vp[0]} px ran to completion', False, f'{type(e).__name__}: {e}')
        browser.close()
    check('ZC5-AC3 zero page errors', not ERRORS, ERRORS[:5])
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_zc_library.json', 'w') as f:
        json.dump({'suite': 'test_zc_library', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
