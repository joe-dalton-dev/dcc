#!/usr/bin/env python3
"""Browser checks for Workstream Z on the table pages that need no Worker: the approve pop-up (SPEC Z1) on /play/,
/run/ and the table builder; Z2-AC1 (builder Delete), Z2-AC2 and AC3 (/play/ rows), Z3-AC2 (/run/ Delete), Z3-AC5
(played rows on /play/ and in the builder) and Z5-AC1 (each flow at 390 and 1200 px, light and dark; no
window.confirm or alert on any page).

Usage: node build.mjs && python3 tests/e2e/table/test_z_delete.py [dist/site]
Writes reports/test_z_delete.json ({"suite","passed","failed"}) and screenshots in reports/z-delete-shots/.
Every check id starts with the AC id it covers. Exit 1 if any check failed.

As tests/e2e/table/test_table_home.py: dist/site is served by tests/support/serve.py (E1 CSP and Trusted Types), so
/play/ is /table/play/, /run/ is /table/run/ and the table builder is /builder/table.html (test_save_character.py).
/api/* is answered by Playwright from fixtures; nothing leaves the server.

Readings (the spec leaves them open):
  ZD1 The pop-up is the one element dialog[data-testid=confirm-dialog]; it is "open" when dialog.open is true and it
      matches :modal. Its lines are the <p> elements inside confirm-body (each line's text is compared trimmed).
  ZD2 Approve and Cancel read "Approve" and "Cancel" (AC1 defaults) on every flow here: no flow names other words.
      The /play/ and builder flows name no testids, so they carry confirm-approve and confirm-cancel; /run/ uses
      party-delete-confirm and party-delete-cancel (Z3-AC2 "as AC1").
  ZD3 "Red": the Approve button's computed background has red > 150 and green, blue < 110 (the game-show red).
  ZD4 A click on the backdrop is a mouse click at (4, 4) of the viewport, outside the dialog box.
  ZD5 Z1-AC5 "the page shows that it is working and the Delete button is disabled": while the DELETE is held, the
      opener (char-delete, table-party-delete or character-delete) is disabled (disabled or aria-disabled="true") or
      is gone with the pop-up still showing a disabled Approve. A failure changes the page's visible text (a line) and
      leaves the row.
  ZD6 DCCConfirm is a global (window.DCCConfirm) on every page that deletes, as DCCDom is.
  ZD7 Z3-AC2's lines are AC1's first line, the general line(s) and "This cannot be undone." (no names).
  ZD8 The builder's played message, Z3-AC5, is read anywhere in the page's text once the character has loaded.
"""
import sys, os, re, json, subprocess, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import serve  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
SITE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/site'
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/z-delete-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
SCHEMES = ('light', 'dark')
PLAY, RUN, BUILDER = '/table/play/', '/table/run/', '/builder/table.html'
AXE = ROOT + '/vendor/node_modules/axe-core/axe.min.js'

ID1, ID2, ID3 = '1' * 64, '2' * 64, '3' * 64
U1, U2, U3 = 'u1' + 'a' * 30, 'u2' + 'b' * 30, 'u3' + 'c' * 30
HOSTILE = '<img src=x onerror="window.__pwned=1"><b>Bold</b> & Co'
CHAR_ME = {'email': 'player@example.test', 'gm': False, 'parties': [
    {'id': ID1, 'name': 'Thursday Crawl', 'role': 'player', 'updated': '2031-01-01 12:00:00'},
    {'id': ID3, 'name': 'Open Floor', 'role': 'player', 'updated': '2031-01-03 12:00:00'},
]}
CHARS = {
    'unplaced': [
        {'id': U1, 'name': 'Rook Test', 'updated': '2031-01-01 12:00:00'},
        {'id': U2, 'name': 'Busy Bee', 'updated': '2031-01-02 12:00:00', 'placing': ID3},
        {'id': U3, 'name': 'Old Hand', 'updated': '2031-01-03 12:00:00', 'played': True},
    ],
    'placed': [{'partyId': ID1, 'party': 'Thursday Crawl', 'crawlerId': 'c1', 'name': 'Placed Pat', 'level': 3, 'unspent': 0}],
    'open': [{'partyId': ID3, 'party': 'Open Floor'}],
}
HOSTILE_CHARS = {'unplaced': [{'id': U1, 'name': HOSTILE, 'updated': '2031-01-01 12:00:00'}], 'placed': [], 'open': []}
GM_ME = {'email': 'gm@example.test', 'gm': True, 'parties': [
    {'id': ID1, 'name': 'Thursday Crawl', 'role': 'gm', 'updated': '2031-01-01 12:00:00'},
    {'id': ID2, 'name': 'Second Floor Gang', 'role': 'gm', 'updated': '2031-01-02 12:00:00'},
]}
NO_CHARS = {'unplaced': [], 'placed': [], 'open': []}

CHAR_LINE = 'This character is deleted for good. This cannot be undone.'
PARTY_FIRST = 'Everyone is signed out of this game and its board, fights and logs are deleted.'
PARTY_GENERAL = "Players' characters go back to their My characters list. Characters with no player are deleted."
UNDONE = 'This cannot be undone.'
PLAYED_META = 'Not in a game yet · has played before'
PLAYED_BUILDER = ("This character has played in a game, so the builder can't change it. Put it in a game to edit it on "
                  'its Sheet.')

GOLD = {c['id']: c for c in json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']}
NAME5 = GOLD[5]['draft']['n']
CID = 'ch_' + 'zdeletezdeletezdelet'
NEW_ID = 'ch_' + 'zneww2zneww2zneww2zn'

passed, failed, ERRORS = [], [], []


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
        return None


def codes():
    """The golden draft 5 as a DCC5 code, and the same crawler as a DCT1 export (what a returned character holds)."""
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "import(process.argv[2]).then(m=>{const c=R.encode(d);const t=m.DCCPlay.exportCode(m.DCCPlay.fromCode(c));"
          "process.stdout.write(JSON.stringify({dcc5:c,dct1:t}));});")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js', 'file://' + ROOT + '/dist/lib/dcc-rules.mjs'],
                         input=json.dumps(GOLD[5]['draft']), capture_output=True, text=True, check=True, timeout=60).stdout
    return json.loads(out)


CODES = codes()

# Z5-AC1: window.confirm, alert and prompt are wrapped so every call is recorded (and a confirm says no).
INIT = """window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
window.__nativeDialogs = [];
for (const k of ['confirm', 'alert', 'prompt']) {
  window[k] = function () { window.__nativeDialogs.push(k); return k === 'confirm' ? false : undefined; };
}"""

DLG = """() => {
  const all = [...document.querySelectorAll('dialog[data-testid=confirm-dialog]')];
  const d = all.find((x) => x.open) || all[0] || null;
  const btn = (b) => { if (!b) return null; const r = b.getBoundingClientRect(); const cs = getComputedStyle(b);
    return { tid: b.getAttribute('data-testid'), text: b.textContent.trim(), w: r.width, h: r.height, bg: cs.backgroundColor,
             disabled: b.disabled || b.getAttribute('aria-disabled') === 'true' }; };
  const a = document.activeElement;
  if (!d) return { exists: false, count: all.length, open: false, focus: a && a.getAttribute('data-testid') };
  const t = d.querySelector('[data-testid=confirm-title]');
  const body = d.querySelector('[data-testid=confirm-body]');
  const r = d.getBoundingClientRect();
  const buttons = [...d.querySelectorAll('button')];
  return {
    exists: true, count: all.length, openCount: all.filter((x) => x.open).length, open: d.open, modal: d.matches(':modal'),
    title: t ? t.textContent.trim() : null, titleTag: t ? t.tagName : null,
    titleRole: t ? (t.getAttribute('role') || '') : null,
    titleFont: t ? getComputedStyle(t).fontFamily : '', bodyFont: body ? getComputedStyle(body).fontFamily : '',
    lines: body ? [...body.querySelectorAll('p')].map((p) => p.textContent.trim()) : null,
    buttons: buttons.map(btn), focus: a && a.getAttribute('data-testid'), inDialog: !!(a && d.contains(a)),
    box: [r.left, r.right, r.top, r.bottom, innerWidth, innerHeight],
    html: d.innerHTML.length, imgs: d.querySelectorAll('img').length, bolds: d.querySelectorAll('b').length,
  };
}"""


def dlg(p):
    return p.evaluate(DLG)


def wait_open(p, ms=4000):
    for _ in range(ms // 100):
        s = dlg(p)
        if s.get('open'):
            return s
        p.wait_for_timeout(100)
    return dlg(p)


def wait_closed(p, ms=3000):
    for _ in range(ms // 100):
        s = dlg(p)
        if not s.get('open'):
            return s
        p.wait_for_timeout(100)
    return dlg(p)


def button(s, tid):
    return next((b for b in (s.get('buttons') or []) if b['tid'] == tid), None)


def red(bg):
    m = [float(x) for x in re.findall(r'[\d.]+', bg or '')]
    return len(m) >= 3 and m[0] > 150 and m[1] < 110 and m[2] < 110 and (len(m) < 4 or m[3] > 0.5)


def T(p, tid):
    return p.get_by_test_id(tid)


def open_page(browser, base, path, vp=(1200, 900), scheme='light', me=None, chars=None, answers=None, tag='z',
              bypass_csp=False, init=None, held=None):
    """answers: {'METHOD /api/path': (status, body) | 'hold'}; a held route goes into `held` for the test to answer."""
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme, bypass_csp=bypass_csp)
    v8cov.track(ctx)
    ctx.set_default_timeout(4000)
    reqs, outside = [], []

    def route(r):
        url = r.request.url
        if url.startswith(base + '/api/'):
            key = f'{r.request.method} {url[len(base):]}'
            reqs.append({'key': key, 'body': r.request.post_data})
            got = (answers or {}).get(key)
            if got == 'hold' and held is not None:
                held.append(r)
            elif got is not None:
                r.fulfill(status=got[0], content_type='application/json', body=got[1], headers={'cache-control': 'no-store'})
            elif key == 'GET /api/characters':
                r.fulfill(status=200, content_type='application/json', body=json.dumps(chars or NO_CHARS))
            elif key == 'GET /api/me':
                r.fulfill(status=200, content_type='application/json', body=json.dumps(me or CHAR_ME))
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
    p.native = []
    p.on('dialog', lambda d: (p.native.append(d.type), d.dismiss()))
    p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    p.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and 'net::' not in m.text
         and ERRORS.append(f'{tag} console: {m.text}'))
    p.goto(base + path)
    p.wait_for_load_state('networkidle')
    return ctx, p, reqs, outside


def native_calls(p):
    try:
        return (p.evaluate('() => window.__nativeDialogs || []') or []) + p.native
    except Exception:  # noqa: BLE001
        return p.native


def deletes(reqs, since=0):
    return [r['key'] for r in reqs[since:] if r['key'].startswith('DELETE ')]


def disabled(loc):
    return loc.count() > 0 and loc.first.evaluate("e => e.disabled === true || e.getAttribute('aria-disabled') === 'true'")


def axe_run(p):
    p.add_script_tag(path=AXE)
    return p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def look_checks(p, s, tag, approve_tid, cancel_tid, vp):
    """Z1-AC1, AC2 (focus), AC4 on an open pop-up."""
    check(f'Z1-AC1 {tag}: one dialog[data-testid=confirm-dialog] opens, as a modal', s.get('open') and s.get('modal')
          and s.get('openCount') == 1, s)
    check(f'Z1-AC1 {tag}: confirm-title is a heading', s.get('titleTag') in ('H1', 'H2', 'H3', 'H4', 'H5', 'H6')
          or s.get('titleRole') == 'heading', [s.get('titleTag'), s.get('titleRole')])
    a, c = button(s, approve_tid), button(s, cancel_tid)
    check(f'Z1-AC1 {tag}: Approve ({approve_tid}) reads "Approve" and Cancel ({cancel_tid}) reads "Cancel" (ZD2)',
          a and c and a['text'] == 'Approve' and c['text'] == 'Cancel', s.get('buttons'))
    check(f'Z1-AC1 {tag}: Approve is red (ZD3)', a and red(a['bg']), a and a['bg'])
    check(f'Z1-AC2 {tag}: focus is on Cancel when the pop-up opens', s.get('focus') == cancel_tid, s.get('focus'))
    check(f'Z1-AC4 {tag}: Approve and Cancel are at least 44 x 44 px',
          a and c and min(a['h'], c['h'], a['w'], c['w']) >= 44, s.get('buttons'))
    check(f'Z1-AC4 {tag}: Bungee title and Barlow body', 'bungee' in (s.get('titleFont') or '').lower()
          and 'barlow' in (s.get('bodyFont') or '').lower(), [s.get('titleFont'), s.get('bodyFont')])
    b = s.get('box') or [0, 0, 0, 0, 0, 0]
    check(f'Z1-AC4 {tag}: the pop-up fits the {vp[0]} px screen', s.get('open') and b[0] >= 0 and b[1] <= b[4] + 0.5, b)
    if vp[0] == 390:
        sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
        check(f'Z1-AC4 {tag}: no sideways scroll at 390 px with the pop-up open', sw[0] <= sw[1] + 1, sw)


def flow(p, reqs, tag, vp, opener, approve_tid, cancel_tid, title, lines, still_there, backdrop=True):
    """Open, look, Cancel, Escape, backdrop: nothing is sent and the thing stays. Returns the last open state."""
    n = len(reqs)
    opener().click()
    s = wait_open(p)
    look_checks(p, s, tag, approve_tid, cancel_tid, vp)
    check(f'Z1-AC1 {tag}: confirm-title is "{title}"', s.get('title') == title, s.get('title'))
    for want in lines:
        check(f'Z1-AC1 {tag}: confirm-body has the line "{want[:60]}"', want in (s.get('lines') or []), s.get('lines'))
    opener_tid = opener().first.get_attribute('data-testid')
    p.get_by_test_id(cancel_tid).first.click()
    s2 = wait_closed(p)
    check(f'Z5-AC1 {tag}: Cancel closes the pop-up, sends nothing and leaves the thing', s.get('open') and not s2.get('open') and not deletes(reqs, n)
          and still_there(), [s2.get('open'), deletes(reqs, n)])
    check(f'Z1-AC2 {tag}: after Cancel focus is back on the button that opened it', s.get('open') and s2.get('focus') == opener_tid, s2.get('focus'))
    opener().click()
    was = wait_open(p).get('open')
    p.keyboard.press('Escape')
    s3 = wait_closed(p)
    check(f'Z5-AC1 {tag}: Escape closes the pop-up, sends nothing and leaves the thing', was and not s3.get('open') and not deletes(reqs, n)
          and still_there(), [s3.get('open'), deletes(reqs, n)])
    if backdrop:
        opener().click()
        was = wait_open(p).get('open')
        p.mouse.click(4, 4)
        s4 = wait_closed(p)
        check(f'Z1-AC1 {tag}: a click on the backdrop closes it and sends nothing (ZD4)', was and not s4.get('open') and not deletes(reqs, n),
              [s4.get('open'), deletes(reqs, n)])
    return s


def end_checks(p, tag, outside, n0):
    check(f'Z5-AC1 {tag}: no window.confirm, alert or prompt was called', not native_calls(p), native_calls(p))
    csp = p.evaluate('window.__csp')
    check(f'Z1-AC3 {tag}: zero securitypolicyviolation events', not csp, csp)
    check(f'Z1-AC3 {tag}: no request to another origin', not outside, outside)
    errs = [e for e in ERRORS[n0:]]
    check(f'Z1-AC3 {tag}: zero console errors', not errs, errs)
    del ERRORS[n0:]


# ------------------------------------------------------------------ /play/: Z1, Z2-AC2, AC3, Z3-AC5
def row(p, cid):
    return p.locator(f'li[data-testid=char-row][data-id="{cid}"]')


def open_play(browser, base, vp=(1200, 900), scheme='light', chars=None, **kw):
    ctx, p, reqs, outside = open_page(browser, base, PLAY, vp, scheme, me=CHAR_ME, chars=chars or CHARS, **kw)
    try:
        p.locator('li[data-testid=char-row]').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    return ctx, p, reqs, outside


def t_play_delete(browser, base, vp, scheme):
    tag = f'play@{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ctx, p, reqs, outside = open_play(browser, base, vp, scheme, tag=tag, answers={f'DELETE /api/characters/{U1}': (204, '')})
    check(f'Z1-AC3 {tag}: DCCConfirm.ask is on /play/ (ZD6)', p.evaluate("() => typeof (window.DCCConfirm || {}).ask === 'function'"))
    flow(p, reqs, f'Z2-AC2 {tag}', vp, lambda: row(p, U1).locator('[data-testid=char-delete]'), 'confirm-approve',
         'confirm-cancel', 'Delete Rook Test?', [CHAR_LINE], lambda: row(p, U1).count() == 1, backdrop=vp[0] == 1200)
    if scheme == 'dark' or vp[0] == 390:
        row(p, U1).locator('[data-testid=char-delete]').click()
        wait_open(p)
        p.screenshot(path=f'{SHOTS}/play-dialog-{vp[0]}-{scheme}.png')
        p.keyboard.press('Escape')
        wait_closed(p)
    n = len(reqs)
    row(p, U1).locator('[data-testid=char-delete]').click()
    wait_open(p)
    T(p, 'confirm-approve').first.click()
    for _ in range(40):
        if row(p, U1).count() == 0:
            break
        p.wait_for_timeout(100)
    check(f'Z2-AC2 {tag}: Approve sends DELETE /api/characters/<id> once and on 204 the row leaves the list',
          deletes(reqs, n) == [f'DELETE /api/characters/{U1}'] and row(p, U1).count() == 0, [deletes(reqs, n), row(p, U1).count()])
    check(f'Z1-AC1 {tag}: the pop-up is closed after Approve', not dlg(p).get('open'))
    check(f'Z2-AC2 {tag}: the other rows stay', row(p, U2).count() == 1 and row(p, U3).count() == 1)
    end_checks(p, tag, outside, n0)
    ctx.close()


def t_play_axe(browser, base, vp, scheme):
    tag = f'play axe@{vp[0]}-{scheme}'
    ctx, p, reqs, outside = open_play(browser, base, vp, scheme, tag=tag, bypass_csp=True)
    row(p, U1).locator('[data-testid=char-delete]').click()
    s = wait_open(p)
    if check(f'Z1-AC4 {tag}: the pop-up is open for axe', s.get('open')):
        v = axe_run(p)
        check(f'Z1-AC4 {tag}: axe-core finds no violation with the pop-up open', not v, '; '.join(v)[:700])
    ctx.close()


def t_play_rows(browser, base):
    n0 = len(ERRORS)
    ctx, p, reqs, outside = open_play(browser, base, tag='play rows', answers={f'DELETE /api/characters/{U2}': (204, '')})
    # Z2-AC2: a placing row says it is no longer joining that game
    b = row(p, U2).locator('[data-testid=char-delete]')
    check('Z2-AC2 a row being placed has char-delete', b.count() == 1, row(p, U2).inner_html()[:300] if row(p, U2).count() else '')
    if b.count():
        b.first.click()
        s = wait_open(p)
        text = ' '.join(s.get('lines') or [])
        check('Z2-AC2 the pop-up for a placing row names the game it is no longer joining (Open Floor)',
              'Open Floor' in text and 'joining' in text.lower(), s.get('lines'))
        check('Z2-AC2 the placing row pop-up is "Delete Busy Bee?" with the usual line',
              s.get('title') == 'Delete Busy Bee?' and CHAR_LINE in (s.get('lines') or []), s)
        n = len(reqs)
        T(p, 'confirm-approve').first.click()
        for _ in range(40):
            if row(p, U2).count() == 0:
                break
            p.wait_for_timeout(100)
        check('Z2-AC2 Approve on the placing row deletes it', deletes(reqs, n) == [f'DELETE /api/characters/{U2}']
              and row(p, U2).count() == 0, deletes(reqs, n))
    # Z2-AC3: the placed row's Delete link
    placed = p.locator('li[data-testid=char-row]').filter(has_text='Placed Pat')
    d = placed.locator('[data-testid=char-delete]')
    check('Z2-AC3 a placed row has char-delete, a link to /p/<partyId>?crawler=mine&tab=sheet&delete=1 reading "Delete"',
          d.count() == 1 and d.first.evaluate('e => e.tagName') == 'A'
          and d.first.get_attribute('href') == f'/p/{ID1}?crawler=mine&tab=sheet&delete=1' and d.first.inner_text().strip() == 'Delete',
          [d.count(), d.first.get_attribute('href') if d.count() else None])
    if d.count():
        h = d.first.bounding_box()['height']
        check('Z1-AC4 the placed row char-delete link is at least 44 px tall', h >= 44, h)
    # Z3-AC5: a played row
    r = row(p, U3)
    t = r.inner_text() if r.count() else ''
    check(f'Z3-AC5 a played row shows the meta "{PLAYED_META}"', PLAYED_META in t, t)
    check('Z3-AC5 a played row has char-use and char-delete and no char-edit',
          r.locator('[data-testid=char-use]').count() == 1 and r.locator('[data-testid=char-delete]').count() == 1
          and r.locator('[data-testid=char-edit]').count() == 0, r.inner_html()[:300] if r.count() else '')
    check('Z3-AC5 a row not played keeps char-edit and says "Not in a game yet" without "has played before"',
          row(p, U1).locator('[data-testid=char-edit]').count() == 1 and 'has played before' not in row(p, U1).inner_text(),
          row(p, U1).inner_text() if row(p, U1).count() else '')
    end_checks(p, 'Z2 play rows', outside, n0)
    ctx.close()


def t_play_working_and_failure(browser, base):
    """Z1-AC5: working state while the DELETE is on its way; a failure shows a line and leaves the row (ZD5)."""
    n0 = len(ERRORS)
    held = []
    ctx, p, reqs, outside = open_play(browser, base, tag='play busy', answers={f'DELETE /api/characters/{U1}': 'hold'}, held=held)
    row(p, U1).locator('[data-testid=char-delete]').click()
    wait_open(p)
    T(p, 'confirm-approve').first.click()
    for _ in range(30):
        if held:
            break
        p.wait_for_timeout(100)
    opener = row(p, U1).locator('[data-testid=char-delete]')
    s = dlg(p)
    a = button(s, 'confirm-approve')
    busy = disabled(opener) or (s.get('open') and a and a['disabled'])
    check('Z1-AC5 while the DELETE is on its way the Delete button is disabled (ZD5)', held and busy,
          [len(held), disabled(opener), s.get('open'), a])
    before = p.evaluate('() => document.body.innerText')
    if held:
        held[0].fulfill(status=500, content_type='application/json', body='{"error":"oops"}')
    p.wait_for_timeout(800)
    after = p.evaluate('() => document.body.innerText')
    check('Z1-AC5 after a failed delete the row is still there', row(p, U1).count() == 1)
    check('Z1-AC5 after a failed delete a line on the page says so (the page text changes)', after != before, after[:300])
    check('Z1-AC5 after a failed delete char-delete works again', row(p, U1).count() == 1 and not disabled(opener))
    end_checks(p, 'Z1-AC5 play failure', outside, n0)
    ctx.close()


def t_one_at_a_time(browser, base):
    ctx, p, reqs, outside = open_play(browser, base, tag='one at a time')
    row(p, U1).locator('[data-testid=char-delete]').click()
    wait_open(p)
    got = p.evaluate("""async () => { if (!window.DCCConfirm) return 'no DCCConfirm';
        const r = await Promise.race([DCCConfirm.ask({ title: 'Second?', lines: ['x'] }),
                                      new Promise((res) => setTimeout(() => res('pending'), 1500))]);
        return r; }""")
    s = dlg(p)
    check('Z1-AC2 a second ask while one is open resolves false at once', got is False, got)
    check('Z1-AC2 only one pop-up is open, still the first one', s.get('openCount') == 1 and s.get('title') == 'Delete Rook Test?', s)
    p.keyboard.press('Escape')
    wait_closed(p)
    res = p.evaluate("""async () => { const pr = DCCConfirm.ask({ title: 'Third?' });
        await new Promise((r) => setTimeout(r, 300));
        const b = document.querySelector('[data-testid=confirm-approve]'); if (b) b.click(); return await pr; }""")
    check('Z1-AC1 DCCConfirm.ask resolves true on Approve (defaults: confirm-approve)', res is True, res)
    res = p.evaluate("""async () => { const pr = DCCConfirm.ask({ title: 'Fourth?', approve: 'Yes', cancel: 'No',
            approveTid: 'zz-ok', cancelTid: 'zz-no' });
        await new Promise((r) => setTimeout(r, 300));
        const ok = document.querySelector('[data-testid=zz-ok]'); const no = document.querySelector('[data-testid=zz-no]');
        const words = [ok && ok.textContent.trim(), no && no.textContent.trim()];
        if (no) no.click(); return [await pr, words]; }""")
    check('Z1-AC1 approve, cancel, approveTid and cancelTid are honoured; Cancel resolves false', res == [False, ['Yes', 'No']], res)
    ctx.close()


def t_hostile(browser, base):
    ctx, p, reqs, outside = open_play(browser, base, tag='hostile', chars=HOSTILE_CHARS)
    row(p, U1).locator('[data-testid=char-delete]').click()
    s = wait_open(p)
    check('Z1-AC3 a name with markup shows as text in the title', s.get('title') == f'Delete {HOSTILE}?', s.get('title'))
    check('Z1-AC3 no element is made from the name and nothing in it runs',
          s.get('imgs') == 0 and s.get('bolds') == 0 and not p.evaluate('() => !!window.__pwned'), s)
    check('Z1-AC3 hostile: zero securitypolicyviolation events', not p.evaluate('window.__csp'), p.evaluate('window.__csp'))
    ctx.close()


# ------------------------------------------------------------------ /run/: Z3-AC2
def party_row(p, pid):
    return p.locator(f'li[data-testid=table-party][data-party="{pid}"]')


def t_run_delete(browser, base, vp, scheme):
    tag = f'run@{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ctx, p, reqs, outside = open_page(browser, base, RUN, vp, scheme, me=GM_ME, tag=tag,
                                      answers={f'DELETE /api/parties/{ID1}': (204, ''),
                                               f'DELETE /api/parties/{ID2}': (404, '{"error":"not_found"}')})
    try:
        party_row(p, ID2).wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    check(f'Z1-AC3 {tag}: DCCConfirm.ask is on /run/ (ZD6)', p.evaluate("() => typeof (window.DCCConfirm || {}).ask === 'function'"))
    for pid in (ID1, ID2):
        b = party_row(p, pid).locator('[data-testid=table-party-delete]')
        check(f'Z3-AC2 {tag}: each table-party row has table-party-delete reading "Delete"',
              b.count() == 1 and b.first.inner_text().strip() == 'Delete', b.count())
    flow(p, reqs, f'Z3-AC2 {tag}', vp, lambda: party_row(p, ID1).locator('[data-testid=table-party-delete]'),
         'party-delete-confirm', 'party-delete-cancel', 'Delete Thursday Crawl?', [PARTY_FIRST, PARTY_GENERAL, UNDONE],
         lambda: party_row(p, ID1).count() == 1, backdrop=vp[0] == 1200)
    # flow() leaves the pop-up closed: open it again to read its lines, then cancel
    party_row(p, ID1).locator('[data-testid=table-party-delete]').click()
    wait_open(p)
    s = dlg(p)
    p.locator('[data-testid=party-delete-cancel]').click()
    check(f'Z3-AC2 {tag}: the lines are the first line, the general line and "This cannot be undone." (ZD7)',
          s.get('lines') in ([PARTY_FIRST, PARTY_GENERAL, UNDONE],
                             [PARTY_FIRST, "Players' characters go back to their My characters list.",
                              'Characters with no player are deleted.', UNDONE]), s.get('lines'))
    if vp[0] == 390 or scheme == 'dark':
        party_row(p, ID1).locator('[data-testid=table-party-delete]').click()
        wait_open(p)
        p.screenshot(path=f'{SHOTS}/run-dialog-{vp[0]}-{scheme}.png')
        p.keyboard.press('Escape')
        wait_closed(p)
    for pid, label in ((ID1, '204'), (ID2, '404')):
        n = len(reqs)
        party_row(p, pid).locator('[data-testid=table-party-delete]').click()
        wait_open(p)
        T(p, 'party-delete-confirm').first.click()
        for _ in range(40):
            if party_row(p, pid).count() == 0:
                break
            p.wait_for_timeout(100)
        check(f'Z3-AC2 {tag}: Approve sends DELETE /api/parties/<id>; on {label} the row leaves the list',
              deletes(reqs, n) == [f'DELETE /api/parties/{pid}'] and party_row(p, pid).count() == 0, deletes(reqs, n))
    end_checks(p, tag, outside, n0)
    ctx.close()


def t_run_failure(browser, base):
    n0 = len(ERRORS)
    ctx, p, reqs, outside = open_page(browser, base, RUN, me=GM_ME, tag='run 500',
                                      answers={f'DELETE /api/parties/{ID1}': (500, '{"error":"delete_failed"}')})
    party_row(p, ID1).wait_for(timeout=5000)
    party_row(p, ID1).locator('[data-testid=table-party-delete]').click()
    wait_open(p)
    T(p, 'party-delete-confirm').first.click()
    p.wait_for_timeout(800)
    msg = T(p, 'table-msg')
    check('Z3-AC2 a failed delete (500) shows a line in table-msg and keeps the row',
          party_row(p, ID1).count() == 1 and msg.count() > 0 and msg.first.inner_text().strip() != '',
          msg.first.inner_text() if msg.count() else 'no table-msg')
    end_checks(p, 'Z3-AC2 run 500', outside, n0)
    ctx.close()


def t_run_axe(browser, base, vp, scheme):
    tag = f'run axe@{vp[0]}-{scheme}'
    ctx, p, reqs, outside = open_page(browser, base, RUN, vp, scheme, me=GM_ME, tag=tag, bypass_csp=True)
    party_row(p, ID1).wait_for(timeout=5000)
    party_row(p, ID1).locator('[data-testid=table-party-delete]').click()
    s = wait_open(p)
    if check(f'Z1-AC4 {tag}: the pop-up is open for axe', s.get('open')):
        v = axe_run(p)
        check(f'Z1-AC4 {tag}: axe-core finds no violation with the pop-up open', not v, '; '.join(v)[:700])
    ctx.close()


# ------------------------------------------------------------------ builder: Z2-AC1, Z3-AC5
def fill_live_draft(p, d):
    p.evaluate("""(d) => { const t = window.__dccBuilder.draft(); for (const k of Object.keys(t)) delete t[k];
        Object.assign(t, JSON.parse(JSON.stringify(d)), { step: 0 }); }""", d)


def to_finish(p):
    # ZB5-AC4: the table builder hides its one-tab strip, and under 600 px the step dots; a dispatched click works on both
    p.locator('#t-intake').dispatch_event('click')
    p.locator('#pips [data-go]').last.dispatch_event('click')
    p.wait_for_selector('#cpCode', timeout=10000)


def open_builder(browser, base, path, vp=(1200, 900), scheme='light', answers=None, tag='builder', **kw):
    ctx, p, reqs, outside = open_page(browser, base, path, vp, scheme, answers=answers, tag=tag, **kw)
    p.wait_for_selector('#card', state='attached', timeout=8000)
    return ctx, p, reqs, outside


def loaded(p, name):
    for _ in range(50):
        if p.evaluate('() => window.__dccBuilder && window.__dccBuilder.draft().n') == name:
            return True
        p.wait_for_timeout(100)
    return False


def t_builder_delete(browser, base, vp, scheme):
    tag = f'builder@{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ans = {f'GET /api/characters/{CID}': (200, json.dumps({'id': CID, 'name': NAME5, 'code': CODES['dcc5'], 'placing': None})),
           f'DELETE /api/characters/{CID}': (204, '')}
    ctx, p, reqs, outside = open_builder(browser, base, f'{BUILDER}?character={CID}', vp, scheme, ans, tag)
    check(f'Z1-AC3 {tag}: DCCConfirm.ask is in the builder (ZD6)', p.evaluate("() => typeof (window.DCCConfirm || {}).ask === 'function'"))
    loaded(p, NAME5)
    to_finish(p)
    d = T(p, 'character-delete')
    check(f'Z2-AC1 {tag}: the last step shows character-delete "Delete character" beside save-character',
          d.count() == 1 and d.first.is_visible() and d.first.inner_text().strip() == 'Delete character'
          and T(p, 'save-character').count() == 1, d.count())
    if d.count():
        h = d.first.bounding_box()['height']
        check(f'Z1-AC4 {tag}: character-delete is at least 44 px tall', h >= 44, h)
        flow(p, reqs, f'Z2-AC1 {tag}', vp, lambda: T(p, 'character-delete'), 'confirm-approve', 'confirm-cancel',
             f'Delete {NAME5}?', [CHAR_LINE], lambda: '/builder/' in p.url, backdrop=vp[0] == 1200)
        if vp[0] == 390 or scheme == 'dark':
            T(p, 'character-delete').first.click()
            wait_open(p)
            p.screenshot(path=f'{SHOTS}/builder-dialog-{vp[0]}-{scheme}.png')
            p.keyboard.press('Escape')
            wait_closed(p)
        n = len(reqs)
        T(p, 'character-delete').first.click()
        wait_open(p)
        try:
            with p.expect_navigation(timeout=6000):
                T(p, 'confirm-approve').first.click()
        except Exception:  # noqa: BLE001
            pass
        check(f'Z2-AC1 {tag}: Approve sends DELETE /api/characters/<id>, and on 204 the page goes to /play/',
              deletes(reqs, n) == [f'DELETE /api/characters/{CID}'] and p.url.split('?')[0].endswith('/play/'),
              [deletes(reqs, n), p.url])
        check(f'Z5-AC1 {tag}: no window.confirm, alert or prompt was called', not native_calls(p), native_calls(p))
    errs = [e for e in ERRORS[n0:] if '404' not in e]
    check(f'Z1-AC3 {tag}: zero console errors (the static server has no /play/)', not errs, errs)
    del ERRORS[n0:]
    ctx.close()


def t_builder_404(browser, base):
    ans = {f'GET /api/characters/{CID}': (200, json.dumps({'id': CID, 'name': NAME5, 'code': CODES['dcc5'], 'placing': None})),
           f'DELETE /api/characters/{CID}': (404, '{"error":"not_found"}')}
    ctx, p, reqs, outside = open_builder(browser, base, f'{BUILDER}?character={CID}', answers=ans, tag='builder 404')
    loaded(p, NAME5)
    to_finish(p)
    if T(p, 'character-delete').count():
        T(p, 'character-delete').first.click()
        wait_open(p)
        try:
            with p.expect_navigation(timeout=6000):
                T(p, 'confirm-approve').first.click()
        except Exception:  # noqa: BLE001
            pass
    check('Z2-AC1 a 404 answer to the DELETE also goes to /play/', p.url.split('?')[0].endswith('/play/'), p.url)
    del ERRORS[:]
    ctx.close()


def t_builder_absent(browser, base):
    for path, label in (('/builder/', 'the demo builder'), (BUILDER, 'the plain table builder')):
        ctx, p, reqs, outside = open_builder(browser, base, path, tag=f'absent {label}')
        p.evaluate('(d) => localStorage.setItem("dccgen-draft5", JSON.stringify(d))', GOLD[5]['draft'])
        p.reload()
        p.wait_for_selector('#card', state='attached')
        to_finish(p)
        check(f'Z2-AC1 {label} has no character-delete', T(p, 'character-delete').count() == 0, T(p, 'character-delete').count())
        ctx.close()
    ans = {'POST /api/characters': (201, json.dumps({'id': NEW_ID, 'name': NAME5}))}
    ctx, p, reqs, outside = open_builder(browser, base, f'{BUILDER}?new=1', answers=ans, tag='absent new')
    fill_live_draft(p, GOLD[5]['draft'])
    p.locator(f'#card [data-mode="{GOLD[5]["draft"]["m"]}"]').click()
    to_finish(p)
    check('Z2-AC1 ?new=1 before its first save has no character-delete', T(p, 'character-delete').count() == 0)
    T(p, 'save-character').first.click()
    ok = False
    for _ in range(50):
        if T(p, 'character-delete').count() and T(p, 'character-delete').first.is_visible():
            ok = True
            break
        p.wait_for_timeout(100)
    check('Z2-AC1 ?new=1 after its first save shows character-delete (U7-AC3)', ok)
    del ERRORS[:]
    ctx.close()


def t_builder_played(browser, base):
    n0 = len(ERRORS)
    ans = {f'GET /api/characters/{CID}': (200, json.dumps({'id': CID, 'name': NAME5, 'code': CODES['dct1'], 'placing': None})),
           f'DELETE /api/characters/{CID}': (204, '')}
    ctx, p, reqs, outside = open_builder(browser, base, f'{BUILDER}?character={CID}', answers=ans, tag='builder played')
    found = False
    for _ in range(60):
        if PLAYED_BUILDER in p.evaluate('() => document.body.innerText'):
            found = True
            break
        p.wait_for_timeout(100)
    check('Z3-AC5 the builder says a played character cannot be changed here (ZD8)', found,
          p.evaluate('() => document.body.innerText')[:400])
    d = T(p, 'character-delete')
    check('Z3-AC5 a played character shows character-delete', d.count() == 1 and d.first.is_visible(), d.count())
    sv = T(p, 'save-character')
    check('Z3-AC5 a played character has no save', sv.count() == 0 or not sv.first.is_visible(), sv.count())
    check('Z3-AC5 nothing is PUT or POSTed for a played character',
          not [r for r in reqs if r['key'].startswith(('PUT ', 'POST '))], [r['key'] for r in reqs])
    if d.count():
        n = len(reqs)
        d.first.click()
        s = wait_open(p)
        check('Z3-AC5 its Delete opens the pop-up', s.get('open') and s.get('title') == f'Delete {NAME5}?', s)
        try:
            with p.expect_navigation(timeout=6000):
                T(p, 'confirm-approve').first.click()
        except Exception:  # noqa: BLE001
            pass
        check('Z3-AC5 Approve deletes the played character and goes to /play/',
              deletes(reqs, n) == [f'DELETE /api/characters/{CID}'] and p.url.split('?')[0].endswith('/play/'), p.url)
    check('Z5-AC1 builder played: no window.confirm, alert or prompt', not native_calls(p), native_calls(p))
    errs = [e for e in ERRORS[n0:] if '404' not in e]
    check('Z3-AC5 builder played: no page error', not errs, errs)
    del ERRORS[n0:]
    ctx.close()


def main():
    print(f'# test_z_delete.py site {SITE}', flush=True)
    v8cov.reset()
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            for vp in VIEWPORTS:
                for scheme in SCHEMES:
                    section(f'Z2-AC2 play@{vp[0]}-{scheme}', t_play_delete, browser, base, vp, scheme)
                    section(f'Z1-AC4 play axe@{vp[0]}-{scheme}', t_play_axe, browser, base, vp, scheme)
                    section(f'Z3-AC2 run@{vp[0]}-{scheme}', t_run_delete, browser, base, vp, scheme)
                    section(f'Z1-AC4 run axe@{vp[0]}-{scheme}', t_run_axe, browser, base, vp, scheme)
                    section(f'Z2-AC1 builder@{vp[0]}-{scheme}', t_builder_delete, browser, base, vp, scheme)
            section('Z2 play rows', t_play_rows, browser, base)
            section('Z1-AC5 play working and failure', t_play_working_and_failure, browser, base)
            section('Z1-AC2 one at a time', t_one_at_a_time, browser, base)
            section('Z1-AC3 hostile', t_hostile, browser, base)
            section('Z3-AC2 run failure', t_run_failure, browser, base)
            section('Z2-AC1 builder 404', t_builder_404, browser, base)
            section('Z2-AC1 builder absent', t_builder_absent, browser, base)
            section('Z3-AC5 builder played', t_builder_played, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_z_delete.json', 'w') as f:
        json.dump({'suite': 'test_z_delete', 'site': SITE, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
