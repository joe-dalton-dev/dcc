#!/usr/bin/env python3
"""Browser check for the table's library page through the real L-Routes (SPEC H3-AC1, AC2, AC4; L2-AC8).

Usage: node build.mjs && python3 tests/e2e/library/test_library_table.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network; any positional argument, such
       as the dist/library.html that scripts/test.sh passes to every tests/e2e/library/test_*.py, is ignored)
Env:   DCC_LIBTABLE_PORT (default: a free port)    DCC_LIBTABLE_KEEP=1 keeps the temporary folder (state, config)
Writes reports/test_library_table.json ({"suite","passed","failed"}), reports/library-table-dev.log and screenshots in
reports/library-table-shots/. Every check id starts with the AC id it covers. Exit code 1 if any check failed.

The server is the table app (wrangler/table.json, APP=table) run locally by tests/support/table-dev.mjs: Wrangler's
unstable_startWorker with a test Access key set (the Worker's request for the Access certs is answered locally;
any other outbound request is refused and recorded), the repository's D1 migrations applied to a temporary local
D1, ORIGIN set to the local URL and GM_EMAILS (a secret) set to two test GMs. Each browser context sends its own
Access token in Cf-Access-Jwt-Assertion, as Cloudflare Access does in front of the table. Nothing is faked in the
page: /library/ is the page the Worker serves (dist/site/library/table.html, <meta name="dcc-library"
content="api">) and every save goes to /api/library/<kind> and into D1.

Test writer's readings (listed in the test report):
  B1 A save is done when the record's row appears in the list (`<p>-row` with the record's name); the row's
     data-id is the id the server made (^m_[a-z2-7]{20}$ for a monster).
  B2 "Reload keeps the data" (L2-AC8) is checked by reloading the page and by asking GET /api/library/<kind> from
     outside the browser with the same token: the same id, name and version.
  B3 On the table the page keeps nothing in this device's storage: no localStorage key starting `dcc.lib.`.
  B4 With the rest of the site: zero CSP violations, zero console errors, nothing fetched from another origin.
"""
import sys, os, re, json, time, signal, socket, shutil, tempfile, subprocess, threading, traceback, atexit
import urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import CSP_INIT  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/library-table-shots'
os.makedirs(SHOTS, exist_ok=True)
TIMEOUT = 10000
GM = 'gm@example.test'
GM2 = 'second-gm@example.test'
PLAYER = 'player@example.test'
HOSTILE = '<img src=x onerror="window.__pwned=1">Brass'
MON_ID = re.compile(r'^m_[a-z2-7]{20}$')

passed, failed, ERRORS, CSP_VIOLATIONS, OUTSIDE, OUTBOUND = [], [], [], [], [], []


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        d = str(detail)
        failed.append({'id': cid, 'detail': d[:800]})
        print('FAIL', cid, '::', d[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


# ------------------------------------------------------------------ the server
class Server:
    def __init__(self):
        self.tmp = tempfile.mkdtemp(prefix='dcc-libtable-')
        self.port = int(os.environ.get('DCC_LIBTABLE_PORT') or free_port())
        self.base = None
        self.tokens = {}
        self.proc = None
        self.ready = threading.Event()
        self.log = open(REPORTS + '/library-table-dev.log', 'w')

    def start(self, timeout=120):
        cmd = ['node', 'tests/support/table-dev.mjs', '--port', str(self.port), '--state', os.path.join(self.tmp, 'state'),
               '--gm', f' GM@Example.TEST , {GM2} ', '--emails', ','.join([GM, GM2, PLAYER])]
        env = {**os.environ, 'WRANGLER_SEND_METRICS': 'false', 'NO_COLOR': '1', 'CI': '1', 'WRANGLER_HIDE_BANNER': 'true'}
        self.log.write(f'== start {time.strftime("%H:%M:%S")}: {" ".join(cmd)}\n')
        self.log.flush()
        self.proc = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
                                     start_new_session=True, text=True)
        threading.Thread(target=self._read, daemon=True).start()
        if not self.ready.wait(timeout):
            raise RuntimeError('table-dev.mjs did not start (see reports/library-table-dev.log)')
        if not self.base:
            raise RuntimeError(f'table-dev.mjs exited with {self.proc.poll()} (see reports/library-table-dev.log)')

    def _read(self):
        for line in self.proc.stdout:
            if line.startswith('DCC-READY '):
                info = json.loads(line[len('DCC-READY '):])
                self.base, self.tokens = info['url'], info['tokens']
                self.log.write('DCC-READY (tokens not logged)\n')
                self.ready.set()
                continue
            if line.startswith('DCC-OUTBOUND '):
                OUTBOUND.append(json.loads(line[len('DCC-OUTBOUND '):]).get('outbound'))
            self.log.write(line)
            self.log.flush()
        self.ready.set()

    def stop(self):
        if self.proc and self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
                self.proc.wait(timeout=15)
            except Exception:  # noqa: BLE001
                try:
                    os.killpg(self.proc.pid, signal.SIGKILL)
                except Exception:  # noqa: BLE001
                    pass
        if not os.environ.get('DCC_LIBTABLE_KEEP'):
            shutil.rmtree(self.tmp, ignore_errors=True)


SRV = Server()
atexit.register(SRV.stop)


def api(email, method, path, body=None):
    """The L-Routes from outside the browser, signed in as `email` (B2)."""
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(SRV.base + path, data=data, method=method)
    req.add_header('Cf-Access-Jwt-Assertion', SRV.tokens[email])
    if method != 'GET':
        req.add_header('Origin', SRV.base)
        req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            text = r.read().decode()
            return r.status, (json.loads(text) if text else None), dict(r.headers)
    except urllib.error.HTTPError as e:
        text = e.read().decode()
        try:
            return e.code, json.loads(text), dict(e.headers)
        except ValueError:
            return e.code, text, dict(e.headers)


# ------------------------------------------------------------------ page helpers
def T(page, tid):
    return page.get_by_test_id(tid)


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def ntxt(loc):
    return re.sub(r'\s+', ' ', (loc.first.inner_text() if loc.count() else '').replace(' ', ' ')).strip()


def fill(loc, v):
    loc.first.fill(str(v))
    loc.first.evaluate('e => e.blur()')


def wait_until(page, fn, timeout=8000):
    t = 0
    while True:
        try:
            if fn():
                return True
        except Exception:  # noqa: BLE001
            pass
        if t >= timeout:
            return False
        page.wait_for_timeout(50)
        t += 50


def rows(page, p):
    return page.locator(f'[data-testid="{p}-row"]')


def row_named(page, p, name):
    return rows(page, p).filter(has_text=name)


def tab(page, name):
    t = T(page, f'tab-{name}')
    if t.first.get_attribute('aria-selected') != 'true':
        t.first.click()
    T(page, f'view-{name}').first.wait_for(state='visible')


def new_form(page, p):
    if shown(T(page, f'{p}-new')):
        T(page, f'{p}-new').first.click()
    else:
        T(page, f'{p}-empty-new').first.click()


def open_page(browser, email, tag):
    ctx = browser.new_context(viewport={'width': 1200, 'height': 900},
                              extra_http_headers={'Cf-Access-Jwt-Assertion': SRV.tokens[email]})
    ctx.set_default_timeout(TIMEOUT)
    ctx.expose_binding('__dccCspViolation', lambda source, v: CSP_VIOLATIONS.append(f'{tag}: {v}'))
    ctx.add_init_script(CSP_INIT)

    def guard(r):
        if r.request.url.startswith(SRV.base + '/'):
            r.continue_()
        else:
            OUTSIDE.append(r.request.url)
            r.abort()
    ctx.route('**/*', guard)
    p = ctx.new_page()
    net = []
    p.on('console', lambda m: m.type == 'error' and ERRORS.append(f'{tag} console: {m.text}'))
    p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    p.on('response', lambda r: '/api/library/' in r.url and net.append((r.request.method, r.url, r.status)))
    p.goto(SRV.base + '/library/')
    p.wait_for_selector('[data-testid="lib-title"]', timeout=TIMEOUT)
    return ctx, p, net


def lib_keys(page):
    return page.evaluate("() => Object.keys(localStorage).filter(k => k.startsWith('dcc.lib.'))")


# ------------------------------------------------------------------ checks
def t_page(browser):
    st, _, headers = api(GM, 'GET', '/api/library/monsters')
    check('H3-AC1 (setup) GET /api/library/monsters answers 200 for a GM on the local table app', st == 200, st)
    ctx, p, net = open_page(browser, GM, 'gm')
    try:
        meta = p.evaluate('() => document.querySelector(\'meta[name="dcc-library"]\')?.content')
        check('H3-AC4 /library/ on the table is the API-store page (<meta name="dcc-library" content="api">)', meta == 'api', meta)
        mode = p.evaluate('() => window.__dccLibrary && window.__dccLibrary.mode()')
        check('H3-AC4 L2-AC8 the page uses the API store (mode() is api)', mode == 'api', mode)
        check('H3-AC4/ZB5-AC6 the Table store-mode chip is gone on the table', T(p, 'store-mode').count() == 0 or not shown(T(p, 'store-mode')))
        tab(p, 'monsters')
        ok = wait_until(p, lambda: any(m == 'GET' and '/api/library/monsters' in u and s == 200 for m, u, s in net))
        check('H3-AC4 the page loads the monsters list from GET /api/library/monsters (200)', ok, net)
        check('H3-AC4 L2-AC6 a new GM starts with an empty list', wait_until(p, lambda: ntxt(T(p, 'mon-count')) == 'My monsters · 0'),
              ntxt(T(p, 'mon-count')))
    finally:
        ctx.close()


def t_save_reload(browser):
    ctx, p, net = open_page(browser, GM, 'gm-save')
    try:
        tab(p, 'monsters')
        new_form(p, 'mon')
        fill(T(p, 'mon-name'), 'Test Mob')
        T(p, 'mon-kind-mob').first.click()
        fill(T(p, 'mon-level'), 3)
        save = T(p, 'mon-save').first
        check('H3-AC4 (setup) the monster form validates (Save enabled)', wait_until(p, lambda: save.is_enabled()),
              ntxt(T(p, 'mon-invalid')))
        save.click()
        ok = wait_until(p, lambda: row_named(p, 'mon', 'Test Mob').count() == 1)
        posts = [(m, u, s) for m, u, s in net if m == 'POST']
        check('H3-AC4 Save sends POST /api/library/monsters and the server answers 201', ok and len(posts) == 1
              and posts[0][2] == 201 and posts[0][1].endswith('/api/library/monsters'), posts)
        rid = row_named(p, 'mon', 'Test Mob').first.get_attribute('data-id') if ok else None
        check('H3-AC4 B1 the new row carries the id the server made', bool(rid and MON_ID.match(rid)), rid)
        check('H3-AC4 no save-error after a good save', not shown(T(p, 'save-error')), ntxt(T(p, 'save-error')))
        st, body, _ = api(GM, 'GET', f'/api/library/monsters/{rid}')
        check('H3-AC1 B2 the record is in D1, the GM\'s own: GET /api/library/monsters/<id> 200 with the name',
              st == 200 and isinstance(body, dict) and body.get('value', {}).get('name') == 'Test Mob'
              and body.get('version') == 1, [st, body])
        # reload: the list comes back from the server
        p.reload()
        p.wait_for_selector('[data-testid="lib-title"]')
        tab(p, 'monsters')
        ok = wait_until(p, lambda: row_named(p, 'mon', 'Test Mob').count() == 1)
        check('H3-AC4 L2-AC8 after a reload the saved monster is listed again, from the API',
              ok and row_named(p, 'mon', 'Test Mob').first.get_attribute('data-id') == rid
              and ntxt(T(p, 'mon-count')) == 'My monsters · 1', ntxt(T(p, 'mon-count')))
        check('H3-AC4 B3 nothing is kept in this device\'s storage (no dcc.lib. keys)', lib_keys(p) == [], lib_keys(p))
        # edit, save, reload
        row_named(p, 'mon', 'Test Mob').first.click()
        fill(T(p, 'mon-level'), 4)
        n_put = len([x for x in net if x[0] == 'PUT'])
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: len([x for x in net if x[0] == 'PUT']) > n_put)
        puts = [x for x in net if x[0] == 'PUT']
        check('H3-AC4 saving an edit sends PUT /api/library/monsters/<id>, answered 200', ok and puts[-1][2] == 200
              and puts[-1][1].endswith(f'/api/library/monsters/{rid}'), puts)
        st, body, _ = api(GM, 'GET', f'/api/library/monsters/{rid}')
        check('H3-AC1 B2 the edit is in D1: version 2, level 4', st == 200 and body.get('version') == 2
              and body.get('value', {}).get('level') == 4, [st, body])
        p.reload()
        p.wait_for_selector('[data-testid="lib-title"]')
        tab(p, 'monsters')
        wait_until(p, lambda: row_named(p, 'mon', 'Test Mob').count() == 1)
        row_named(p, 'mon', 'Test Mob').first.click()
        check('H3-AC4 after a reload the edited value is in the form', wait_until(p, lambda: T(p, 'mon-level').first.input_value() == '4'),
              T(p, 'mon-level').first.input_value())
        # a second save after the reload uses the server's version (no stale)
        fill(T(p, 'mon-level'), 5)
        T(p, 'mon-save').first.click()
        ok = wait_until(p, lambda: api(GM, 'GET', f'/api/library/monsters/{rid}')[1].get('version') == 3)
        check('H3-AC4 a save after the reload is not stale (version 3 in D1)', ok and not shown(T(p, 'save-error')),
              [api(GM, 'GET', f'/api/library/monsters/{rid}')[1], ntxt(T(p, 'save-error'))])
        # an item and a loot table too
        tab(p, 'items')
        new_form(p, 'item')
        fill(T(p, 'item-name'), 'Rust Lamp')
        T(p, 'item-kind-gear').first.click()
        T(p, 'item-tier-bronze').first.click()
        T(p, 'item-save').first.click()
        ok = wait_until(p, lambda: row_named(p, 'item', 'Rust Lamp').count() == 1)
        st, body, _ = api(GM, 'GET', '/api/library/items')
        check('H3-AC4 an item saves through POST /api/library/items into D1', ok and st == 200
              and [x['value']['name'] for x in body.get('items', [])] == ['Rust Lamp'], [st, body])
        tab(p, 'loot')
        new_form(p, 'loot')
        fill(T(p, 'loot-name'), 'Rust Drops')
        T(p, 'loot-entry-add').first.click()
        fill(p.locator('[data-testid="loot-entry"][data-index="0"] [data-testid="loot-entry-text"]'), 'A bent spoon')
        fill(p.locator('[data-testid="loot-entry"][data-index="0"] [data-testid="loot-entry-weight"]'), 3)
        T(p, 'loot-save').first.click()
        ok = wait_until(p, lambda: row_named(p, 'loot', 'Rust Drops').count() == 1)
        st, body, _ = api(GM, 'GET', '/api/library/loot')
        check('H3-AC4 a loot table saves through POST /api/library/loot into D1', ok and st == 200
              and [x['value']['name'] for x in body.get('items', [])] == ['Rust Drops'], [st, body])
        p.screenshot(path=SHOTS + '/gm-saved.png')
        return rid
    finally:
        ctx.close()


def t_hostile(browser):
    ctx, p, net = open_page(browser, GM, 'gm-hostile')
    try:
        tab(p, 'monsters')
        new_form(p, 'mon')
        fill(T(p, 'mon-name'), HOSTILE)
        T(p, 'mon-kind-mob').first.click()
        T(p, 'mon-save').first.click()
        wait_until(p, lambda: any(m == 'POST' and s == 201 for m, u, s in net))
        p.reload()
        p.wait_for_selector('[data-testid="lib-title"]')
        tab(p, 'monsters')
        ok = wait_until(p, lambda: rows(p, 'mon').filter(has_text='onerror').count() == 1)
        check('H3-AC4 L2-AC9 a name with markup comes back from D1 as text', ok, [ntxt(r) for r in rows(p, 'mon').all()])
        check('H3-AC4 L2-AC9 no script in it ran and no element was made from it',
              p.evaluate('() => window.__pwned === undefined && !document.querySelector(\'img[src="x"]\')'))
    finally:
        ctx.close()


def t_isolation(browser, rid):
    ctx, p, net = open_page(browser, GM2, 'gm2')
    try:
        tab(p, 'monsters')
        loaded = wait_until(p, lambda: any(m == 'GET' and '/api/library/monsters' in u and s == 200 for m, u, s in net))
        ok = loaded and wait_until(p, lambda: ntxt(T(p, 'mon-count')) == 'My monsters · 0')
        check('H3-AC2 a second GM opening /library/ sees none of the first GM\'s monsters', ok
              and row_named(p, 'mon', 'Test Mob').count() == 0, ntxt(T(p, 'mon-count')))
        tab(p, 'items')
        ok = wait_until(p, lambda: ntxt(T(p, 'item-count')) == 'My items · 0')
        check('H3-AC2 ... nor the first GM\'s items', ok, ntxt(T(p, 'item-count')))
        # the second GM's own save lands in its own rows only
        tab(p, 'monsters')
        new_form(p, 'mon')
        fill(T(p, 'mon-name'), 'Brass Drone')
        T(p, 'mon-kind-elite').first.click()
        T(p, 'mon-save').first.click()
        wait_until(p, lambda: row_named(p, 'mon', 'Brass Drone').count() == 1)
        st1, b1, _ = api(GM, 'GET', '/api/library/monsters')
        st2, b2, _ = api(GM2, 'GET', '/api/library/monsters')
        names1 = sorted(x['value']['name'] for x in b1.get('items', [])) if st1 == 200 else b1
        names2 = sorted(x['value']['name'] for x in b2.get('items', [])) if st2 == 200 else b2
        check('H3-AC2 each GM\'s list holds only its own monsters', 'Brass Drone' not in names1 and names2 == ['Brass Drone']
              and 'Test Mob' in names1, [names1, names2])
        st, body, _ = api(GM2, 'GET', f'/api/library/monsters/{rid}')
        check('H3-AC2 the second GM gets 404 for the first GM\'s monster id', st == 404, [st, body])
    finally:
        ctx.close()
    st, body, _ = api(PLAYER, 'GET', '/api/library/monsters')
    check('H3-AC2 a signed-in player (not on GM_EMAILS) gets 403 from the L-Routes', st == 403, [st, body])


def t_delete(browser, rid):
    ctx, p, net = open_page(browser, GM, 'gm-delete')
    try:
        tab(p, 'monsters')
        wait_until(p, lambda: row_named(p, 'mon', 'Test Mob').count() == 1)
        row_named(p, 'mon', 'Test Mob').first.click()
        T(p, 'mon-delete').first.click()
        T(p, 'mon-delete-confirm').first.click()
        ok = wait_until(p, lambda: row_named(p, 'mon', 'Test Mob').count() == 0)
        dels = [x for x in net if x[0] == 'DELETE']
        check('H3-AC4 delete sends DELETE /api/library/monsters/<id>, answered 204', ok and len(dels) == 1
              and dels[0][2] == 204 and dels[0][1].endswith(f'/api/library/monsters/{rid}'), dels)
        st, _, _ = api(GM, 'GET', f'/api/library/monsters/{rid}')
        check('H3-AC1 the deleted monster is gone from D1 (404)', st == 404, st)
        p.reload()
        p.wait_for_selector('[data-testid="lib-title"]')
        tab(p, 'monsters')
        wait_until(p, lambda: any(m == 'GET' for m, u, s in net[len(dels):]))
        check('H3-AC4 after a reload the deleted monster stays gone', wait_until(p, lambda: row_named(p, 'mon', 'Test Mob').count() == 0))
    finally:
        ctx.close()


def main():
    print('# test_library_table.py (SPEC H3) against the table app (tests/support/table-dev.mjs)', flush=True)
    try:
        SRV.start()
    except Exception as e:  # noqa: BLE001
        check('H3-AC4 the local table app starts (tests/support/table-dev.mjs)', False, e)
        return finish()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            section('H3-AC4 page', t_page, browser)
            rid = section('H3-AC4 save and reload', t_save_reload, browser)
            section('H3-AC4 hostile name', t_hostile, browser)
            if rid:
                section('H3-AC2 isolation', t_isolation, browser, rid)
                section('H3-AC4 delete', t_delete, browser, rid)
        finally:
            browser.close()
    check('H3-AC4 B4 zero CSP violations', not CSP_VIOLATIONS, CSP_VIOLATIONS[:5])
    check('H3-AC4 B4 zero console errors and page errors', not ERRORS, ERRORS[:5])
    check('H3-AC4 B4 nothing requested from another origin', not OUTSIDE, OUTSIDE[:5])
    check('H3-AC4 the Worker made no outbound request besides the Access key set', not OUTBOUND, OUTBOUND[:5])
    return finish()


def finish():
    SRV.stop()
    with open(REPORTS + '/test_library_table.json', 'w') as f:
        json.dump({'suite': 'test_library_table', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
