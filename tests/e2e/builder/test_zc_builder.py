#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZC in the builder: ZC5-AC4 (the table builder's header shows the site brand
"Crawler Tools"; the demo builder is unchanged) and ZC5-AC5 (the Crawler number strips commas and spaces before the
check and keeps digits only; the hint still reads "500,000 to 12,900,000"). Written from docs/SPEC.md "Workstream ZC" and
the builder as it was before it (commit dbb93f8); nothing here reads the ZC build.

Usage: node build.mjs && python3 tests/e2e/builder/test_zc_builder.py [dist/site]
       (scripts/test.sh passes dist/builder.html or --base-url: both are ignored, as in test_zb_builder.py)
Writes reports/test_zc_builder.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

Readings (where the spec leaves a detail open):
ZCB1 ZC5-AC4 "shows brand": [data-testid=brand] is shown inside the page's header, reads exactly "Crawler Tools", and its
     top is above the h1's top (as on /play/, where the brand sits over the title). The demo builder has no shown brand.
ZCB2 ZC5-AC5 the field is typed into like a person does (its text is selected, then the new text is typed key by key, so
     the input's maxlength counts: "2,041,187" is 9 characters and must be typeable). A bad value is pasted in one input
     event (so no prefix of it is stored on its own). Stored = dccgen-draft5's `no`. Good
     inputs: "2,041,187", "2041187", "2 041 187", " 2,041,187 " (all store "2041187"); "500,000" stores "500000".
     A bad one (after stripping: not 500000 to 12900000, or not digits) is not stored (the last good value stays) and
     shows the message under the field (the .fld text grows). Bad: "499,999", "12,900,001", "abc", "2,04x,187", "-600,000".
ZCB3 ZC5-AC5 the hint ("500,000 to 12,900,000") is still in the field's box, with commas.
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_z_builder as Z  # noqa: E402
import test_zb_builder as ZB  # noqa: E402  (seed, to_who, stored_no, fld_text)
import serve  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

SITE, REPORTS, TABLE, DEMO = Z.SITE, Z.REPORTS, Z.TABLE, Z.DEMO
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


BRAND = """() => { const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const all = [...document.querySelectorAll('[data-testid="brand"]')].filter(shown);
    const b = all[0]; const h1 = [...document.querySelectorAll('h1')].find(shown);
    return { n: all.length, text: b ? b.textContent.trim() : null, inHeader: !!b && !!b.closest('header'),
             above: !!b && !!h1 ? b.getBoundingClientRect().top < h1.getBoundingClientRect().top : null,
             h1: h1 ? h1.textContent.trim() : null }; }"""


# ------------------------------------------------------------------ ZC5-AC4
def t_brand(browser, base):
    for vp in ((1200, 900), (390, 800)):
        ctx, p = Z.open_page(browser, base, TABLE, f'zc5-4-table-{vp[0]}', vp)
        p.wait_for_timeout(300)
        st = p.evaluate(BRAND)
        check(f'ZC5-AC4 ZCB1 the table builder at {vp[0]} px shows brand "Crawler Tools" in its header', st['n'] == 1
              and st['text'] == 'Crawler Tools' and st['inHeader'], st)
        check(f'ZC5-AC4 ZCB1 ... above the page title at {vp[0]} px', st['above'] is True, st)
        ctx.close()
    ctx, p = Z.open_page(browser, base, DEMO, 'zc5-4-demo')
    p.wait_for_timeout(300)
    st = p.evaluate(BRAND)
    check('ZC5-AC4 ZCB1 the demo builder is unchanged: no brand', st['n'] == 0, st)
    ctx.close()


# ------------------------------------------------------------------ ZC5-AC5
def type_no(p, text):
    """ZCB2: select the box's text and type the new one key by key (a person's typing; maxlength counts)."""
    f = p.locator('#f-no')
    f.click()
    p.keyboard.press('Control+a')
    f.press_sequentially(text, delay=15)
    p.wait_for_timeout(250)


def paste_no(p, text):
    """ZCB2: one input event with the whole text (a paste), so no prefix of it is ever stored on its own."""
    p.locator('#f-no').fill(text)
    p.wait_for_timeout(250)


def t_number(browser, base):
    ctx, p = Z.open_page(browser, base, TABLE, 'zc5-5')
    ZB.seed(p)
    if not check('ZC5-AC5 setup: the Crawler number field is reached', ZB.to_who(p)):
        ctx.close()
        return
    hint = p.evaluate("() => { const i = document.getElementById('f-no'); const f = i && i.closest('.fld'); return f ? f.innerText : ''; }")
    check('ZC5-AC5 ZCB3 the hint still reads "500,000 to 12,900,000"', '500,000 to 12,900,000' in hint, hint)
    type_no(p, '600000')
    plain = ZB.fld_text(p)
    check('ZC5-AC5 setup: a plain good number (600000) is stored', ZB.stored_no(p) == '600000', ZB.stored_no(p))
    for text, digits in (('2,041,187', '2041187'), ('2041187', '2041187'), ('2 041 187', '2041187'), (' 2,041,187 ', '2041187'),
                         ('500,000', '500000')):
        type_no(p, '600000' if digits != '600000' else '700000')  # a different good number first, so a refusal cannot pass on a stale value
        type_no(p, text)
        check(f'ZC5-AC5 ZCB2 typing "{text}" stores {digits}', ZB.stored_no(p) == digits, ZB.stored_no(p))
        check(f'ZC5-AC5 ZCB2 typing "{text}" shows no message', ZB.fld_text(p) == plain, (ZB.fld_text(p), plain))
        val = p.locator('#f-no').input_value()
        check(f'ZC5-AC5 ZCB2 "{text}" leaves the box holding the number (digits, with or without commas)',
              re.sub(r'[ ,]', '', val) == digits, val)
    type_no(p, '600000')
    type_no(p, '2,041,187')
    same = ZB.stored_no(p)
    type_no(p, '600000')
    type_no(p, '2041187')
    check('ZC5-AC5 ZCB2 "2,041,187" and "2041187" save the same value', same == ZB.stored_no(p) == '2041187', (same, ZB.stored_no(p)))
    for bad in ('499,999', '12,900,001', 'abc', '2,04x,187', '-600,000'):
        type_no(p, '2041187')
        paste_no(p, bad)
        check(f'ZC5-AC5 ZCB2 "{bad}" is not stored (the last good value stays)', ZB.stored_no(p) == '2041187', ZB.stored_no(p))
        t = ZB.fld_text(p)
        check(f'ZC5-AC5 ZCB2 "{bad}" shows a message under the field', t is not None and len(t) > len(plain) and t != plain, (t, plain))
    ctx.close()


def main():
    print(f'# test_zc_builder.py site {SITE}', flush=True)
    if not check('ZC builder/table.html and builder/index.html are built', os.path.isfile(SITE + '/builder/table.html')
                 and os.path.isfile(SITE + '/builder/index.html'), SITE):
        return finish()
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZC5-AC4 brand', t_brand, browser, base)
            section('ZC5-AC5 number', t_number, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('ZC zero uncaught page or console errors', not Z.ERRORS, '\n'.join(Z.ERRORS[:20]))
    finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_zc_builder.json', 'w') as f:
        json.dump({'suite': 'test_zc_builder', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
