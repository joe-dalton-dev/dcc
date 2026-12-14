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
  U7 /builder/table.html?new=1 (U7-AC2..AC4) starts blank; the page's draft is in memory only, so a finished crawler is put in
      by filling the live draft object (window.__dccBuilder.draft(), the hook the other builder suites use) with a golden
      draft in place, then the last step pip is clicked. The device draft (dccgen-draft5) is seeded with a distinctive raw
      string through an init script and must be byte-for-byte unchanged. POST answers 201 {"id": "ch_" + 20 of [a-z2-7]}.
      The links are save-character-list (/play/, "Back to my characters") and save-character-new (/builder/?new=1,
      "Make another character"); hrefs are checked, not navigation (the static server has no /play/).
  SC4 /builder/table.html?character=<id> asks GET /api/characters/<id> once, replaces the draft with its code (the draft's
      name is the character's), and saving then sends PUT /api/characters/<id> {"code"} and no POST.
"""
import sys, os, re, json, subprocess, traceback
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


def open_page(browser, base, path, vp=(1200, 900), scheme='light', answers=None, bypass_csp=False, tag='sc', init=None):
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
    if init:
        ctx.add_init_script(init)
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
    if p.locator('#t-intake').first.is_visible():  # ZB5-AC4: on the table the one-tab strip is not shown
        p.click('#t-intake')
    p.locator('#pips [data-go]').last.dispatch_event('click')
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
        ok = wait_msg(p, lambda m: bool(m) and m.strip() != 'Saving...')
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


NEW_ID = 'ch_' + 'abcdefgh234567abcdef'[:20]
SEED_RAW = json.dumps(GOLD[2]['draft'], indent=1)
LS = '() => localStorage.getItem("dccgen-draft5")'


def fill_live_draft(p, d):
    """Replace the live draft's contents with a golden draft, in place (__dccBuilder.draft() is the page's own draft object)."""
    p.evaluate("""(d) => { const t = window.__dccBuilder.draft(); for (const k of Object.keys(t)) delete t[k];
        Object.assign(t, JSON.parse(JSON.stringify(d)), { step: 0 }); }""", d)


def seed_init(raw):
    return ("if (!sessionStorage.getItem('__seeded')) { sessionStorage.setItem('__seeded', '1'); "
            f"localStorage.setItem('dccgen-draft5', {json.dumps(raw)}); }}")


def new_page(browser, base, answers, tag):
    ctx, p, reqs, outside = open_page(browser, base, '/builder/table.html?new=1', answers=answers, tag=tag, init=seed_init(SEED_RAW))
    return ctx, p, reqs


def new_to_finish(p):
    fill_live_draft(p, GOLD[5]['draft'])
    # The page draws from the draft only when it re-renders: picking the draft's own mode again changes nothing in it
    # (the handler keeps the answers when the mode is the same) and redraws the step pips.
    p.locator(f'#card [data-mode="{GOLD[5]["draft"]["m"]}"]').click()
    to_finish(p)


def links_state(p):
    out = {}
    for tid in ('save-character-list', 'save-character-new'):
        loc = T(p, tid)
        out[tid] = ((loc.count(), loc.first.is_visible(), loc.first.get_attribute('href'), loc.first.inner_text().strip())
                    if loc.count() else (0, False, None, None))
    return out


def links_ok(st):
    return (st['save-character-list'] == (1, True, '/play/', 'Back to my characters')
            and st['save-character-new'] == (1, True, '/builder/?new=1', 'Make another character'))


def links_absent(st):
    return all(v[0] == 0 or not v[1] for v in st.values())


def t_new(browser, base):
    n0 = len(ERRORS)
    ans = {'POST /api/characters': (201, json.dumps({'id': NEW_ID, 'name': NAME5})),
           f'PUT /api/characters/{NEW_ID}': (200, json.dumps({'id': NEW_ID, 'name': NAME5}))}
    ctx, p, reqs = new_page(browser, base, ans, 'sc-new')
    st = p.evaluate("() => { const d = window.__dccBuilder.draft(); return { n: d.n || '', step: d.step || 0 }; }")
    check('U7-AC2 ?new=1 starts blank on step 0 (the seeded device draft is not loaded)', st['n'] == '' and st['n'] != NAME2 and st['step'] == 0, st)
    cur = p.evaluate("() => { const c = document.querySelector('#pips .cur'); return c ? c.getAttribute('data-go') : null; }")
    check('U7-AC2 ?new=1 shows the first step pip as current', cur in (None, '0'), cur)
    check('U7-AC2 ?new=1 leaves the seeded dccgen-draft5 as it was on load', p.evaluate(LS) == SEED_RAW)
    new_to_finish(p)
    check('U7-AC2 the last step of a new character shows a DCC5. code', sheet_code(p).startswith('DCC5.'), sheet_code(p)[:30])
    p.fill('#f-no', '654321')
    p.wait_for_timeout(300)
    check('U7-AC2 after editing a field dccgen-draft5 is byte-for-byte unchanged', p.evaluate(LS) == SEED_RAW)
    st = links_state(p)
    check('U7-AC4 before any save save-character-list and save-character-new are absent', links_absent(st), st)
    T(p, 'save-character').first.click()
    ok = wait_msg(p, lambda m: 'saved' in m.lower())
    check('U7-AC3 the first save from ?new=1 says "Saved"', ok, msg(p))
    posts = [r for r in reqs if r['key'] == 'POST /api/characters']
    check('U7-AC3 the first save from ?new=1 is one POST /api/characters and no PUT',
          len(posts) == 1 and not [r for r in reqs if r['key'].startswith('PUT ')], [r['key'] for r in reqs])
    check('U7-AC3 fixture sanity: the id answered is "ch_" + 20 characters of [a-z2-7]', re.fullmatch(r'ch_[a-z2-7]{20}', NEW_ID))
    loc = ''
    for _ in range(30):
        loc = p.evaluate('() => location.search')
        if loc == f'?character={NEW_ID}':
            break
        p.wait_for_timeout(100)
    check('U7-AC3 after the POST location.search is "?character=<id>"', loc == f'?character={NEW_ID}', loc)
    check('U7-AC3 the path is unchanged (replaceState, no navigation)', p.evaluate('() => location.pathname') == '/builder/table.html')
    st = links_state(p)
    check('U7-AC4 after a successful POST save-character-list ("Back to my characters", /play/) and save-character-new '
          '("Make another character", /builder/?new=1) are visible', links_ok(st), st)
    check('U7-AC2 after saving dccgen-draft5 is still byte-for-byte unchanged', p.evaluate(LS) == SEED_RAW)
    T(p, 'save-character').first.click()
    for _ in range(50):
        if [r for r in reqs if r['key'].startswith('PUT ')]:
            break
        p.wait_for_timeout(100)
    wait_msg(p, lambda m: 'saved' in m.lower())
    puts = [r for r in reqs if r['key'] == f'PUT /api/characters/{NEW_ID}']
    posts = [r for r in reqs if r['key'] == 'POST /api/characters']
    check('U7-AC3 a second click sends PUT /api/characters/<id> and no second POST', len(puts) == 1 and len(posts) == 1, [r['key'] for r in reqs])
    try:
        body = json.loads(puts[0]['body'])
    except (ValueError, IndexError, TypeError):
        body = None
    check('U7-AC3 the PUT carries {"code"} with a DCC5. code', isinstance(body, dict) and str(body.get('code', '')).startswith('DCC5.'), puts)
    st = links_state(p)
    check('U7-AC4 after a successful PUT both links are still visible with the same href and text', links_ok(st), st)
    check('U7-AC2 after the PUT dccgen-draft5 is still byte-for-byte unchanged', p.evaluate(LS) == SEED_RAW)
    errs = [e for e in ERRORS[n0:] if 'ERR_FAILED' not in e]
    check('U7 new: no page error', not errs, errs)
    del ERRORS[n0:]
    ctx.close()


def t_links_after_put(browser, base):
    """U7-AC4: on a loaded character (?character=<id>) the links are absent before the save and shown after a PUT."""
    ans = {f'GET /api/characters/{CID}': (200, json.dumps({'id': CID, 'name': NAME5, 'code': CODES['5']})),
           f'PUT /api/characters/{CID}': (200, json.dumps({'id': CID, 'name': NAME5}))}
    ctx, p, reqs, outside = open_page(browser, base, f'/builder/table.html?character={CID}', answers=ans, tag='sc-put-links')
    for _ in range(50):
        if p.evaluate('() => window.__dccBuilder && window.__dccBuilder.draft().n') == NAME5:
            break
        p.wait_for_timeout(100)
    to_finish(p)
    st = links_state(p)
    check('U7-AC4 a loaded character: links absent before saving', links_absent(st), st)
    T(p, 'save-character').first.click()
    wait_msg(p, lambda m: 'saved' in m.lower())
    st = links_state(p)
    check('U7-AC4 a loaded character: after a successful PUT both links are visible', links_ok(st), st)
    ctx.close()


def t_new_failures(browser, base):
    for label, ans in (('400 invalid', (400, '{"error":"invalid"}')), ('409 limit', (409, '{"error":"limit"}'))):
        n0 = len(ERRORS)
        ctx, p, reqs = new_page(browser, base, {'POST /api/characters': ans}, f'sc-new-{label}')
        new_to_finish(p)
        T(p, 'save-character').first.click()
        wait_msg(p, lambda m: bool(m) and m.strip() != 'Saving...')
        st = links_state(p)
        check(f'U7-AC4 {label}: after a failed save the links are absent', links_absent(st), st)
        check(f'U7-AC3 {label}: after a failed save location.search is still "?new=1"', p.evaluate('() => location.search') == '?new=1',
              p.evaluate('() => location.search'))
        T(p, 'save-character').first.click()
        for _ in range(30):
            if len([r for r in reqs if r['key'] == 'POST /api/characters']) >= 2:
                break
            p.wait_for_timeout(100)
        check(f'U7-AC3 {label}: a retry after a failed save is a POST again (no id yet)',
              len([r for r in reqs if r['key'] == 'POST /api/characters']) == 2 and not [r for r in reqs if r['key'].startswith('PUT ')],
              [r['key'] for r in reqs])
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
            section('U7 new', t_new, browser, base)
            section('U7 links after PUT', t_links_after_put, browser, base)
            section('U7 failures', t_new_failures, browser, base)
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
