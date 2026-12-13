#!/usr/bin/env python3
"""Browser checks for saving a builder character to "My characters" on the table (SPEC U5-AC5).

Usage: node build.mjs && python3 tests/e2e/builder/test_save_character.py [dist/site]
Writes reports/test_save_character.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

The table's builder is dist/site/builder/table.html (carries <meta name="dcc-characters" content="api">). The Worker serves
it at /builder/ on the table; the static test server (tests/support/serve.py) serves it at /builder/table.html, and the demo's
builder at /builder/ (U5-AC5: the demo's builder is unchanged, so it has no save-character). /api/characters is answered by
Playwright (POST, PUT, GET /api/characters/<id>); nothing else is called and nothing leaves the server.

Readings (the spec names no wording beyond "Save to my characters"):
  SC1 The control is a button (data-testid=save-character) on the last step ("Your sheet"), reached as in the visible-codes
      suite: seed the saved draft (localStorage dccgen-draft5, a golden crawler), reload, click the last step pip.
  SC2 A new character is POSTed as JSON {"code": <the sheet's DCC5. code>}; the code sent decodes to the draft's crawler.
  SC3 After a 201 the message save-character-msg is not empty and says "Saved" (any case). A failure (400, 409, a failed
      request) puts a different, non-empty message there, and the 409 `limit` one names 20.
  SC4 /builder/table.html?character=<id> asks GET /api/characters/<id> once, replaces the draft with its code (the draft's
      name is the character's), and saving then sends PUT /api/characters/<id> {"code"} and no POST.
"""
import sys, os, json, subprocess, traceback
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import serve  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
SITE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/site'
REPORTS = ROOT + '/reports'
VIEWPORTS = [(1200, 900), (390, 800)]
GOLD = {c['id']: c for c in json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']}
CID = 'c0ffee' + '1' * 26
passed, failed, ERRORS = [], [], []
INIT = """window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));"""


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
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')


def codes():
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps({str(k): v['draft'] for k, v in GOLD.items()}),
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


CODES = codes()
NAME5, NAME2 = GOLD[5]['draft']['n'], GOLD[2]['draft']['n']
AXE = ROOT + '/vendor/node_modules/axe-core/axe.min.js'


def open_page(browser, base, path, vp=(1200, 900), scheme='light', answers=None, bypass_csp=False, tag='sc'):
    """answers: {'METHOD /api/path': (status, body) or 'abort'}. Returns (ctx, page, reqs, outside)."""
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme, bypass_csp=bypass_csp)
    ctx.set_default_timeout(4000)
    reqs, outside = [], []

    def route(r):
        url = r.request.url
        if url.startswith(base + '/api/'):
            key = f'{r.request.method} {url[len(base):]}'
            reqs.append({'key': key, 'body': r.request.post_data, 'ctype': r.request.headers.get('content-type', '')})
            got = (answers or {}).get(key)
            if got == 'abort':
                r.abort()
            elif got:
                r.fulfill(status=got[0], content_type='application/json', body=got[1], headers={'cache-control': 'no-store'})
            else:
                r.fulfill(status=404, content_type='application/json', body='{"error":"not_found"}')
        elif url.startswith(base + '/') or url.startswith(('data:', 'blob:', 'about:')):
            r.continue_()
        else:
            outside.append(url)
            r.abort()
    ctx.route('**/*', route)
    ctx.add_init_script(INIT)
    p = ctx.new_page()
    p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    p.on('console', lambda m: m.type == 'error' and 'net::' not in m.text and 'Failed to load resource' not in m.text
         and ERRORS.append(f'{tag} console: {m.text}'))
    p.goto(base + path)
    p.wait_for_selector('#card', state='attached', timeout=8000)
    return ctx, p, reqs, outside


def to_finish(p, seed=None):
    if seed is not None:
        p.evaluate('(d) => localStorage.setItem("dccgen-draft5", JSON.stringify(d))', seed)
        p.reload()
        p.wait_for_selector('#card', state='attached')
    p.click('#t-intake')
    p.locator('#pips [data-go]').last.click()
    p.wait_for_selector('#cpCode', timeout=10000)


def T(p, tid):
    return p.get_by_test_id(tid)


def sheet_code(p):
    return T(p, 'sheet-code').first.evaluate("e => ((e.value !== undefined ? e.value : e.textContent) || '').trim()") if T(p, 'sheet-code').count() else ''


def msg(p):
    m = T(p, 'save-character-msg')
    return m.first.inner_text().strip() if m.count() else ''


def wait_msg(p, pred, ms=5000):
    for _ in range(ms // 100):
        if pred(msg(p)):
            return True
        p.wait_for_timeout(100)
    return False


def t_pages(browser, base):
    ctx, p, reqs, outside = open_page(browser, base, '/builder/table.html')
    meta = p.evaluate("() => { const m = document.querySelector('meta[name=dcc-characters]'); return m ? m.getAttribute('content') : null; }")
    check('U5-AC5 the table builder page carries <meta name="dcc-characters" content="api">', meta == 'api', meta)
    ctx.close()
    ctx, p, reqs, outside = open_page(browser, base, '/builder/')
    meta = p.evaluate("() => document.querySelector('meta[name=dcc-characters]')")
    to_finish(p, GOLD[5]['draft'])
    check('U5-AC5 the demo builder (/builder/) has no dcc-characters meta and no save-character (unchanged)',
          meta is None and T(p, 'save-character').count() == 0 and T(p, 'save-character-msg').count() == 0, meta)
    check('U5-AC5 the demo builder makes no /api/characters request', not [r for r in reqs if '/api/characters' in r['key']], reqs)
    ctx.close()


def t_save(browser, base, vp, scheme):
    tag = f'save@{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ctx, p, reqs, outside = open_page(browser, base, '/builder/table.html', vp, scheme, tag=tag,
                                      answers={'POST /api/characters': (201, json.dumps({'id': CID, 'name': NAME5}))})
    to_finish(p, GOLD[5]['draft'])
    btn = T(p, 'save-character')
    check(f'U5-AC5 {tag}: the last step shows save-character "Save to my characters" (SC1)',
          btn.count() == 1 and btn.is_visible() and btn.inner_text().strip() == 'Save to my characters', btn.count())
    check(f'U5-AC5 {tag}: save-character-msg is present', T(p, 'save-character-msg').count() == 1, T(p, 'save-character-msg').count())
    if btn.count() == 1:
        h = btn.bounding_box()['height']
        check(f'U5-AC5 {tag}: save-character is at least 44 px tall', h >= 44, h)
        shown = sheet_code(p)
        btn.click()
        ok = wait_msg(p, lambda m: 'saved' in m.lower())
        check(f'U5-AC5 {tag}: after a 201 save-character-msg says "Saved" (SC3)', ok, msg(p))
        posts = [r for r in reqs if r['key'] == 'POST /api/characters']
        try:
            body = json.loads(posts[0]['body'])
        except (ValueError, IndexError, TypeError):
            body = None
        check(f'U5-AC5 {tag}: one POST /api/characters with JSON {{"code"}} holding a DCC5. code (SC2)',
              len(posts) == 1 and 'application/json' in posts[0]['ctype'] and isinstance(body, dict) and list(body) == ['code']
              and str(body['code']).startswith('DCC5.'), posts)
        check(f'U5-AC5 {tag}: the code sent is the one the sheet shows', bool(body) and shown.startswith('DCC5.') and body.get('code') == shown,
              [shown[:30], (body or {}).get('code', '')[:30]])
        check(f'U5-AC5 {tag}: nothing was sent to PUT', not [r for r in reqs if r['key'].startswith('PUT ')], reqs)
    if vp[0] == 390:
        sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
        check(f'U5-AC7 {tag}: no sideways scroll at 390 px', sw[0] <= sw[1] + 1, sw)
    csp = p.evaluate('window.__csp')
    check(f'U5-AC7 {tag}: zero securitypolicyviolation events', not csp, csp)
    check(f'U5-AC7 {tag}: no request to another origin', not outside, outside)
    check(f'U5-AC7 {tag}: zero console errors', len(ERRORS) == n0, ERRORS[n0:])
    ctx.close()


def t_save_errors(browser, base):
    cases = [('400 invalid', (400, '{"error":"invalid"}'), None), ('409 limit', (409, '{"error":"limit"}'), '20'),
             ('500 not JSON', (500, 'oops'), None), ('a failed request', 'abort', None)]
    for label, ans, word in cases:
        n0 = len(ERRORS)
        ctx, p, reqs, outside = open_page(browser, base, '/builder/table.html', answers={'POST /api/characters': ans}, tag=f'sc-{label}')
        to_finish(p, GOLD[5]['draft'])
        T(p, 'save-character').first.click()
        ok = wait_msg(p, lambda m: bool(m))
        m = msg(p)
        check(f'U5-AC5 {label}: save-character-msg shows a message that does not say "Saved" (SC3)', ok and 'saved' not in m.lower(), m)
        if word:
            check(f'U5-AC5 {label}: the message names {word}', word in m, m)
        check(f'U5-AC5 {label}: the button is usable again', T(p, 'save-character').first.is_enabled())
        errs = [e for e in ERRORS[n0:] if 'ERR_FAILED' not in e]
        check(f'U5-AC5 {label}: no page error', not errs, errs)
        del ERRORS[n0:]
        ctx.close()


def t_edit(browser, base):
    n0 = len(ERRORS)
    ans = {f'GET /api/characters/{CID}': (200, json.dumps({'id': CID, 'name': NAME5, 'code': CODES['5']})),
           f'PUT /api/characters/{CID}': (200, json.dumps({'id': CID, 'name': NAME5}))}
    ctx, p, reqs, outside = open_page(browser, base, f'/builder/table.html?character={CID}', answers=ans, tag='sc-edit')
    p.evaluate('(d) => localStorage.setItem("dccgen-draft5", JSON.stringify(d))', GOLD[2]['draft'])
    p.reload()
    p.wait_for_selector('#card', state='attached')
    for _ in range(50):
        if p.evaluate('() => window.__dccBuilder && window.__dccBuilder.draft().n') == NAME5:
            break
        p.wait_for_timeout(100)
    gets = [r for r in reqs if r['key'] == f'GET /api/characters/{CID}']
    check('U5-AC5 ?character=<id> asks GET /api/characters/<id> (SC4)', len(gets) >= 1, [r['key'] for r in reqs])
    name = p.evaluate('() => window.__dccBuilder.draft().n')
    check('U5-AC5 ?character=<id> loads that character into the draft, replacing the saved draft', name == NAME5 and name != NAME2, name)
    to_finish(p)
    check('U5-AC5 the last step shows the loaded character\'s code', sheet_code(p).startswith('DCC5.'), sheet_code(p)[:30])
    T(p, 'save-character').first.click()
    ok = wait_msg(p, lambda m: 'saved' in m.lower())
    puts = [r for r in reqs if r['key'] == f'PUT /api/characters/{CID}']
    try:
        body = json.loads(puts[0]['body'])
    except (ValueError, IndexError, TypeError):
        body = None
    check('U5-AC5 saving a loaded character sends one PUT /api/characters/<id> {"code"} and no POST (SC4)',
          len(puts) == 1 and isinstance(body, dict) and str(body.get('code', '')).startswith('DCC5.')
          and not [r for r in reqs if r['key'] == 'POST /api/characters'], [r['key'] for r in reqs])
    check('U5-AC5 after the PUT save-character-msg says "Saved"', ok, msg(p))
    errs = [e for e in ERRORS[n0:] if 'ERR_FAILED' not in e]
    check('U5-AC5 edit: no page error', not errs, errs)
    del ERRORS[n0:]
    ctx.close()
    ctx, p, reqs, outside = open_page(browser, base, f'/builder/table.html?character={CID}', tag='sc-edit-404')
    p.wait_for_timeout(500)
    check('U5-AC5 an unknown character id (404) leaves the builder usable: #card is there and no page error',
          p.locator('#card').count() == 1 and not [e for e in ERRORS[n0:] if 'pageerror' in e], ERRORS[n0:])
    del ERRORS[n0:]
    ctx.close()


def t_axe(browser, base, vp, scheme):
    tag = f'save@{vp[0]}-{scheme}'
    ctx, p, reqs, outside = open_page(browser, base, '/builder/table.html', vp, scheme, bypass_csp=True, tag=f'axe-{tag}')
    to_finish(p, GOLD[5]['draft'])
    p.evaluate('async () => { await document.fonts.ready; }')
    p.evaluate(open(AXE, encoding='utf-8').read())
    v = p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
    check(f'U5-AC7 {tag}: axe-core reports no violations on the last step with save-character', not v, '; '.join(v)[:700])
    ctx.close()


def main():
    print(f'# test_save_character.py site {SITE}', flush=True)
    check('U5-AC5 builder/table.html is in the built site', os.path.isfile(os.path.join(SITE, 'builder', 'table.html')), SITE)
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('U5-AC5 pages', t_pages, browser, base)
            for vp in VIEWPORTS:
                for scheme in ('light', 'dark'):
                    section(f'U5-AC5 save@{vp[0]}-{scheme}', t_save, browser, base, vp, scheme)
                    section(f'U5-AC7 axe@{vp[0]}-{scheme}', t_axe, browser, base, vp, scheme)
            section('U5-AC5 errors', t_save_errors, browser, base)
            section('U5-AC5 edit', t_edit, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('U5-AC5 zero uncaught console errors overall', not ERRORS, '\n'.join(ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_save_character.json', 'w') as f:
        json.dump({'suite': 'test_save_character', 'site': SITE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
