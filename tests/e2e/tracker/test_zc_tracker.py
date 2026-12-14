#!/usr/bin/env python3
"""Browser check for SPEC ZC5-AC6: on the table's /tracker/, `tracker-old-home` uses the site's button colours (not the
browser's link blue and underline), with at least 4.5:1 text contrast in light and in dark mode. Written from docs/SPEC.md
"Workstream ZC" and the page as it was before it (commit dbb93f8); nothing here reads the ZC build.

Usage: node build.mjs && python3 tests/e2e/tracker/test_zc_tracker.py [dist/site]
       (scripts/test.sh passes dist/tracker.html or --base-url: both are ignored, as in test_z_tracker.py; this suite serves
       dist/site itself, since it needs the table's tracker file, dist/site/tracker/table.html)
Writes reports/test_zc_tracker.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

Readings:
  ZCK1 "the site's button colours": the link's text colour is not the browser's link colours (rgb(0, 0, 238) light,
       rgb(158, 158, 255) dark), it has no underline, and it equals the text colour of another plain `.btn` button of the
       page when one is drawn (the Party tab's Clear box, import-clear) in the same scheme.
  ZCK2 contrast: the link's text colour against its own background (the first non-transparent background at or behind it),
       WCAG relative luminance, at least 4.5:1, in a light and a dark context.
"""
import sys, os, json

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_z_tracker as Z  # noqa: E402  (open_page, ERRORS, SITE)
import serve  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

REPORTS = Z.REPORTS if hasattr(Z, 'REPORTS') else os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(HERE))), 'reports')
passed, failed = [], []
READ = """() => { const rgb = (s) => { const m = String(s).match(/rgba?\\(([^)]+)\\)/); if (!m) return null;
    const v = m[1].split(',').map((x) => parseFloat(x)); return { r: v[0], g: v[1], b: v[2], a: v.length > 3 ? v[3] : 1 }; };
  const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const a = document.querySelector('[data-testid="tracker-old-home"]'); if (!a) return null;
  const cs = getComputedStyle(a); const fg = rgb(cs.color); let bg = null;
  for (let e = a; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c && c.a > 0.5) { bg = c; break; } }
  if (!bg) bg = { r: 255, g: 255, b: 255, a: 1 };
  const l1 = lum(fg), l2 = lum(bg);
  const other = [...document.querySelectorAll('button.btn')].find((b) => b.getClientRects().length > 0 && !/\\b(pri|gold|red|ai)\\b/.test(b.className));
  return { color: cs.color, deco: cs.textDecorationLine, bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`, ratio: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
           other: other ? getComputedStyle(other).color : null }; }"""


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        failed.append({'id': cid, 'detail': str(detail)[:800]})
        print('FAIL', cid, '::', str(detail)[:300], flush=True)
    return bool(cond)


def main():
    print(f'# test_zc_tracker.py site {Z.SITE}', flush=True)
    srv, base = serve.start(Z.SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            for scheme, link in (('light', 'rgb(0, 0, 238)'), ('dark', 'rgb(158, 158, 255)')):
                try:
                    ctx = browser.new_context(color_scheme=scheme, viewport={'width': 1200, 'height': 900})
                    ctx.set_default_timeout(5000)
                    ctx.route('**/*', lambda r: (r.fulfill(status=200, content_type='application/json', body=json.dumps(Z.ME))
                                                 if r.request.url == base + '/api/me' else
                                                 r.fulfill(status=404, content_type='application/json', body='{"error":"not_found"}')
                                                 if r.request.url.startswith(base + '/api/') else r.continue_()))
                    p = ctx.new_page()
                    p.goto(base + '/tracker/table.html')
                    p.wait_for_selector('[data-testid="tracker-old-home"]', timeout=8000)
                    p.wait_for_timeout(300)
                    st = p.evaluate(READ)
                    check(f'ZC5-AC6 ZCK1 {scheme}: tracker-old-home is not in the browser\'s link colour', st and st['color'] != link, st)
                    check(f'ZC5-AC6 ZCK1 {scheme}: ... and is not underlined', st and 'underline' not in st['deco'], st)
                    check(f'ZC5-AC6 ZCK1 {scheme}: ... and has the text colour of the other buttons on the page', st and (st['other'] is None or st['color'] == st['other']), st)
                    check(f'ZC5-AC6 ZCK2 {scheme}: its text has at least 4.5:1 contrast', st and st['ratio'] >= 4.5, st)
                    ctx.close()
                except Exception as e:  # noqa: BLE001
                    import traceback
                    traceback.print_exc()
                    check(f'ZC5-AC6 {scheme} ran to completion', False, f'{type(e).__name__}: {e}')
            browser.close()
    finally:
        srv.shutdown()
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_zc_tracker.json', 'w') as f:
        json.dump({'suite': 'test_zc_tracker', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
