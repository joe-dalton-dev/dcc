#!/usr/bin/env python3
"""Browser tests for the DM board (SPEC H4: shell, panel registry, the panel contract and the built-in panels),
against `wrangler dev` running the demo config locally, like tests/e2e/party/test_party.py (whose server setup this
copies). The board is `/b/<partyId>` (SPEC H "Interfaces", Pages), served on both apps; this suite covers the demo.
Section t_floor covers SPEC H8 (the GM panel `floor` and the party op floorSet; readings F9-F12 above it).

Usage: node build.mjs && python3 tests/e2e/board/test_board.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Env:   DCC_BOARD_PORT (default: a free port)    DCC_BOARD_KEEP=1 keeps the temporary folder (state and logs)
Writes reports/test_board.json ({"suite","passed","failed","metrics"}), reports/board-wrangler.log and screenshots in
reports/board-shots/. Chromium V8 coverage of the page scripts goes to reports/v8cov/test_board-<pid>.json
(tests/support/v8cov.py; the H coverage table gates src/board/*.js and src/board/panels/*.js at 80%).
Every check id starts with the AC id it covers. Exit code 1 if any check failed.

The page is driven through the testids of SPEC H4-AC1 (docs/TRACKER-UI.md "DM board"), the hook window.__dccBoard
= { panels(), mounted(), subscribers() }, the F4 party testids (party-start, link-invite, claim, signed-out) and test
panels the suite registers itself.

Test panels (AC4, AC5). The response for the board's own script (any same-origin URL ending in /board.js) gets
PROBE_JS appended, which calls DCCBoard.register for these panels; it runs right after the shell defines DCCBoard
and before the panel files and start() (SPEC: each panel file calls DCCBoard.register; panels.json is the load
order). They record into window.__h4:
  h4-probe       roles gm+player, order -1000: keeps ctx, subscribes, counts callbacks; unmount unsubscribes
  h4-default     no roles, no apps (defaults: gm, both apps), order 1001
  h4-cb-throws   order 1002: its subscribe callback throws once window.__h4.cbArmed is true
  h4-mount-throws order 1003: mount throws
  h4-table-only  apps ['table'], order 1004 (never mounted on the demo)
  h4-player-only roles ['player'], order 1005 (never mounted for a GM)
Unmounts are counted in sessionStorage (`h4.unmounts`) so they can be read after the page is left.

Readings (where SPEC H4 leaves a detail open; listed in the test report):
B1  window.__dccBoard.panels() and mounted() return panel ids or panel objects with `id`; mounted() is the panels
    mounted now. subscribers() is a number: the live ctx.subscribe callbacks.
B2  getState() has the party store's state shape (src/tracker/party.js: { version, party, crawlers: [{ rec, ver,
    claimed }], logs, you }); a crawler's name is rec.identity.name, its AI Favor rec.state.aiFavor.
B3  "subscribe fires once per snapshot or event": the callbacks a panel gets equal the `snapshot` and `event` frames
    the board page's WebSocket received over the same period (counted from the first quiet point after mount).
B4  "leaving the page": navigating the tab to another page of the site. Unmount may run on pagehide or unload; the
    suite records subscribers() in its own pagehide and unload listeners (added after the board's) and passes when
    either saw 0.
B5  Each panel's box is `section[data-testid=board-panel][data-panel=<id>]` inside `board-grid`, with a heading
    (h2-h4 or role=heading) holding the panel's title and a `panel-collapse` button that carries aria-expanded.
    A collapsed panel's content (e.g. roster-card) is not visible.
B6  One column: every panel box has the same left edge. More columns: at least two different left edges.
B7  roster-damage / roster-heal: a click either sends the op at once or shows a number field (in the card or in an
    open dialog); the suite then fills 1 and presses Enter. Only the op sent (type and cid) is checked.
B8  roster-open is a link (href) or a button that navigates; either way the target is /p/<id>?crawler=<cid>.
B9  On the demo the members panel shows the invite link the device holds (F4-AC2 keeps it in
    dccParty.v1.invite.<id>) or none; invite-reset shows the new link from the reset response, and the GM link
    (`#gm=`) never appears on the board.
B10 "44 px targets": visible button, [role=button], select, input (not hidden, not checkbox/radio) and a[data-testid]
    inside `board` are at least 44 x 44 CSS px.
B11 A panel's thrown error is the board's to catch: no uncaught page error. Console messages naming the test panels'
    own errors (h4 ... boom) are allowed; any other console error fails N8 as in the party suite.
B12 A player opening /b/<id> sees board-gm-only (with a link to /p/<id>) and no GM panel (roster, members). Whether a
    player also gets panels whose roles include 'player' is not checked (the spec does not say).

Workstream R (SPEC "Workstream R"; sections t_r1 and t_r2_board, written from the spec before the code). Readings:
RB1 "Hidden" for a header button: computed display none on it or an ancestor (Playwright is_visible() false).
    "At least 44 px": its bounding box is at least 43.5 x 43.5 CSS px. The visually hidden title: the button's
    textContent holds the panel's title (as the collapse button's .vh span does today).
RB2 "Spans every grid column": the section's bounding box has the board-grid's left edge and width (2 px slack);
    a normal panel at 1200 px (2 columns) is under 60% of the grid width, at 1680 px (3 columns) under 40%.
RB3 Toggling a normal panel back to Narrow may store "normal" or drop its entry from "sizes"; the combat panel's
    override to narrow must be stored (it has to beat the panel's default), as "normal".
RB4 "Covers the window": the section's bounding box is the viewport (2 px slack), and the point at the top middle
    of the window (over the page header) belongs to the section. "The page behind does not scroll": body has class
    board-full and body or html computes overflow(-y) hidden (or clip).
RB5 "Stays mounted": window.__h4.mounts["h4-probe"] stays 1 with no unmount counted, mounted() is unchanged, and for
    the combat panel an expando put on its `.cb` element is still there (the same element, not a new mount).
RB6 "No sideways scroll": document.scrollingElement.scrollWidth <= clientWidth (+1). "Wide" for this check: every
    panel set wide through dccBoard.v1.layout "sizes" and a reload; "full": the roster full screen.
RB7 A second panel's panel-full is pressed while the first covers the window by a DOM click (el.click()), since the
    first panel lies over it; the spec's "turning on another turns the first off" is what is checked.
RB8 R2 on the board (t_r2_board): the fight layout is read from bounding boxes of fight-mobs, fight-detail and
    fight-crawlers inside the combat panel, and the band expected from the measured content width of its `.cb`
    (< 700 stacked, 700-1099 two columns, >= 1100 three). At 1680 px the wide combat panel must reach 1100 px and
    the narrow one (a third of the grid) must be under 700: the same viewport, two layouts, so no viewport query
    decides it.
"""
import sys, os, re, json, time, signal, socket, shutil, base64, secrets, tempfile, subprocess, traceback, copy, atexit
import urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import CSP_INIT  # noqa: E402
import v8cov  # noqa: E402
import zf_board as F  # noqa: E402  (spec ZF: the extra presses)
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/board-shots'
os.makedirs(SHOTS, exist_ok=True)
SITE = ROOT + '/dist/site'
CONFIG = 'wrangler/demo.json'
ID_RE = r'[0-9a-f]{64}'
OPID_RE = re.compile(r'^[A-Za-z0-9_-]{8,40}$')
TEST_PANELS = ['h4-probe', 'h4-default', 'h4-cb-throws', 'h4-mount-throws', 'h4-table-only', 'h4-player-only']
HOSTILE = '<img src=x onerror="window.__xss=1">Rex'

passed, failed, ERRORS, CSP_VIOLATIONS, OUTSIDE = [], [], [], [], []
METRICS = {}
S = {}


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


def need(key, what):
    if S.get(key) is None:
        raise RuntimeError(f'needs {what} from an earlier section')
    return S[key]


# ------------------------------------------------------------------ the server (wrangler dev, demo config)
def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Server:
    """As in test_party.py: wrangler dev with the demo config, a session key made for the run outside the repo."""

    def __init__(self):
        self.tmp = tempfile.mkdtemp(prefix='dcc-board-')
        self.port = int(os.environ.get('DCC_BOARD_PORT') or free_port())
        self.inspector = free_port()
        self.base = f'http://localhost:{self.port}'
        self.state = os.path.join(self.tmp, 'state')
        self.vars = os.path.join(self.tmp, '.dev.vars')
        key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')
        with open(self.vars, 'w') as f:
            f.write(f'SESSION_KEY={key}\n')
        os.chmod(self.vars, 0o600)
        self.proc = None
        self.log = open(REPORTS + '/board-wrangler.log', 'w')

    def cmd(self):
        wr = os.path.join(ROOT, 'node_modules', '.bin', 'wrangler')
        head = [wr] if os.path.exists(wr) else ['npx', 'wrangler']
        return head + ['dev', '-c', CONFIG, '--local', '--port', str(self.port), '--local-upstream', f'localhost:{self.port}',
                       '--var', f'ORIGIN:{self.base}', '--persist-to', self.state, '--env-file', self.vars,
                       '--inspector-port', str(self.inspector), '--show-interactive-dev-session=false']

    def start(self, timeout=90):
        env = {**os.environ, 'WRANGLER_SEND_METRICS': 'false', 'NO_COLOR': '1', 'CI': '1'}
        self.log.write(f'\n== start {time.strftime("%H:%M:%S")}: {" ".join(self.cmd())}\n')
        self.log.flush()
        self.proc = subprocess.Popen(self.cmd(), cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT, env=env,
                                     start_new_session=True)
        end = time.time() + timeout
        while time.time() < end:
            if self.proc.poll() is not None:
                raise RuntimeError(f'wrangler dev exited with {self.proc.returncode} (see reports/board-wrangler.log)')
            try:
                urllib.request.urlopen(self.base + '/favicon.svg', timeout=2)
                return True
            except urllib.error.HTTPError:
                return True
            except Exception:  # noqa: BLE001
                time.sleep(0.3)
        raise RuntimeError(f'wrangler dev did not answer on {self.base} within {timeout} s')

    def stop(self):
        if not self.proc or self.proc.poll() is not None:
            return
        try:
            os.killpg(self.proc.pid, signal.SIGTERM)
            self.proc.wait(timeout=15)
        except Exception:  # noqa: BLE001
            try:
                os.killpg(self.proc.pid, signal.SIGKILL)
                self.proc.wait(timeout=5)
            except Exception:  # noqa: BLE001
                pass

    def cleanup(self):
        self.stop()
        if not os.environ.get('DCC_BOARD_KEEP'):
            shutil.rmtree(self.tmp, ignore_errors=True)


# ------------------------------------------------------------------ the test panels (appended to board.js)
PROBE_JS = r"""
;(function () {
  'use strict';
  var B = typeof DCCBoard !== 'undefined' ? DCCBoard : window.DCCBoard;
  var H = (window.__h4 = { injected: !!B, calls: 0, versions: [], last: null, mounts: {}, unmounts: {}, ctx: null,
    keys: null, cbArmed: false, cbThrown: 0, regErrors: [], args: null });
  if (!B || typeof B.register !== 'function') return;
  function persist(id) {
    try {
      var o = JSON.parse(sessionStorage.getItem('h4.unmounts') || '{}');
      o[id] = (o[id] || 0) + 1;
      sessionStorage.setItem('h4.unmounts', JSON.stringify(o));
    } catch (e) {}
  }
  function reg(p) { try { B.register(p); } catch (e) { H.regErrors.push(p.id + ': ' + (e && e.message)); } }
  function mounted(id) { H.mounts[id] = (H.mounts[id] || 0) + 1; }
  function unmounted(id) { H.unmounts[id] = (H.unmounts[id] || 0) + 1; persist(id); }
  function plain(id, extra) {
    var p = { id: id, title: 'Test ' + id, order: 1000, mount: function (c) {
      mounted(id); c.textContent = 'Test panel ' + id;
      return function () { unmounted(id); };
    } };
    for (var k in extra) p[k] = extra[k];
    return p;
  }
  reg({ id: 'h4-probe', title: 'Test probe', roles: ['gm', 'player'], apps: ['demo', 'table'], order: -1000,
    mount: function (c, ctx) {
      mounted('h4-probe');
      H.args = arguments.length;
      H.container = c;
      H.ctx = ctx;
      H.keys = ctx && typeof ctx === 'object' ? Object.keys(ctx).sort() : null;
      c.textContent = 'Test probe';
      var un = ctx.subscribe(function (s) { H.calls++; H.versions.push(s && s.version); H.last = s; });
      H.unsubType = typeof un;
      return function () { unmounted('h4-probe'); if (typeof un === 'function') un(); };
    } });
  reg({ id: 'h4-default', title: 'Test defaults', order: 1001, mount: plain('h4-default').mount });
  reg({ id: 'h4-cb-throws', title: 'Test callback error', order: 1002, mount: function (c, ctx) {
      mounted('h4-cb-throws'); c.textContent = 'Test callback panel';
      var un = ctx.subscribe(function () { if (H.cbArmed) { H.cbThrown++; throw new Error('h4 callback boom'); } });
      return function () { unmounted('h4-cb-throws'); if (typeof un === 'function') un(); };
    } });
  reg({ id: 'h4-mount-throws', title: 'Test mount error', order: 1003, mount: function () {
      mounted('h4-mount-throws'); throw new Error('h4 mount boom');
    } });
  reg(plain('h4-table-only', { title: 'Test table only', apps: ['table'], order: 1004 }));
  reg(plain('h4-player-only', { title: 'Test player only', roles: ['player'], order: 1005 }));
})();
"""


# ------------------------------------------------------------------ browser contexts
NOISE = re.compile(r'Failed to load resource|net::ERR_|WebSocket connection to .* failed', re.I)
OWN_BOOM = re.compile(r'h4 (mount|callback) boom')


def new_ctx(tag, vp=(1200, 900), scheme='light', state=None, probe=True):
    """A browser context limited to the local server, recording CSP violations, page and console errors."""
    browser, base = need('browser', 'the browser'), need('base', 'the server')
    kw = {'viewport': {'width': vp[0], 'height': vp[1]}, 'color_scheme': scheme}
    if state is not None:
        kw['storage_state'] = state
    ctx = browser.new_context(**kw)
    ctx.expose_binding('__dccCspViolation', lambda source, v: CSP_VIOLATIONS.append(f'{tag}: {v}'))
    ctx.add_init_script(CSP_INIT)
    ctx.injected = []

    def guard(r):
        u = r.request.url
        if u == base or u.startswith(base + '/') or u.startswith(('data:', 'blob:', 'about:')):
            r.continue_()
        else:
            OUTSIDE.append(u)
            r.abort()
    ctx.route('**/*', guard)

    def inject(r):
        u = r.request.url
        if not u.startswith(base + '/'):
            return r.continue_()
        res = r.fetch()
        ctx.injected.append(u)
        r.fulfill(response=res, body=res.text() + '\n' + PROBE_JS)
    if probe:
        ctx.route(re.compile(r'/board\.js(\?[^#]*)?$'), inject)  # registered last, so tried first
    v8cov.track(ctx)

    def on_page(p):
        p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
        p.on('console', lambda m: (m.type == 'error' and not NOISE.search(m.text) and not OWN_BOOM.search(m.text))
             and ERRORS.append(f'{tag} console: {m.text}'))
        p.on('dialog', lambda d: d.accept())
    ctx.on('page', on_page)
    return ctx


def watch_ws(p):
    """Record the board page's WebSocket frames: p.frames_in (parsed server frames), p.frames_out (client frames)."""
    p.frames_in, p.frames_out = [], []

    def parse(payload):
        try:
            return json.loads(payload)
        except Exception:  # noqa: BLE001
            return None

    def on_ws(ws):
        ws.on('framereceived', lambda payload: p.frames_in.append(parse(payload)))
        ws.on('framesent', lambda payload: p.frames_out.append(parse(payload)))
    p.on('websocket', on_ws)
    return p


def T(p, tid):
    return p.get_by_test_id(tid)


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def txt(loc):
    return loc.first.inner_text().strip() if loc.count() else ''


def wait_for(fn, timeout=10.0, step=0.1, page=None):
    end = time.time() + timeout
    v = None
    while True:
        try:
            v = fn()
        except Exception:  # noqa: BLE001
            v = None
        if v or time.time() >= end:
            return v
        if page is not None:
            page.wait_for_timeout(step * 1000)
        else:
            time.sleep(step)


def storage(p):
    return p.evaluate("""() => { const o = {}; for (const s of [localStorage, sessionStorage])
        for (let i = 0; i < s.length; i++) { const k = s.key(i); o[(s === localStorage ? 'local:' : 'session:') + k] = s.getItem(k); }
        return o; }""")


def link_of(p, tid, kind):
    loc = T(p, tid)
    if loc.count() == 0:
        return None
    text = loc.first.evaluate("""(el) => { const out = []; const add = (v) => { if (v) out.push(String(v)); };
        const each = (e) => { add(e.value); add(e.getAttribute && e.getAttribute('href')); add(e.textContent); };
        each(el); el.querySelectorAll('input, textarea, a, output, code, span, div').forEach(each); return out.join('\\n'); }""")
    m = re.search(r'https?://[^\s"\'<>#]+/p/(' + ID_RE + r')#' + kind + r'=([A-Za-z0-9_-]+)', text or '')
    return {'url': m.group(0), 'id': m.group(1), 'secret': m.group(2)} if m else None


def hook(p, name):
    """B1: window.__dccBoard.<name>() with ids for panels."""
    return p.evaluate("""(n) => { const b = window.__dccBoard; if (!b || typeof b[n] !== 'function') return null;
        const v = b[n](); if (Array.isArray(v)) return v.map((x) => typeof x === 'string' ? x : (x && x.id));
        return v; }""", name)


def panels_meta(p):
    return p.evaluate("""() => { const b = window.__dccBoard; if (!b || typeof b.panels !== 'function') return null;
        return b.panels().map((x) => typeof x === 'string' ? { id: x } : { id: x.id, order: x.order, title: x.title }); }""")


def boxes(p):
    """B5: the panel boxes in DOM order: id, tag, inside board-grid, left/top/width, heading text, collapse button."""
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid="board-panel"]')].map((el) => {
        const r = el.getBoundingClientRect();
        const h = el.querySelector('h2, h3, h4, [role="heading"]');
        const c = el.querySelector('[data-testid="panel-collapse"]');
        return { id: el.getAttribute('data-panel'), tag: el.tagName, inGrid: !!el.closest('[data-testid="board-grid"]'),
                 left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), visible: r.width > 0 && r.height > 0,
                 heading: h ? h.textContent.trim() : null, collapse: !!c,
                 expanded: c ? c.getAttribute('aria-expanded') : null,
                 error: !!el.querySelector('[data-testid="panel-error"]') }; })""")


def box(p, pid):
    return p.locator(f'[data-testid="board-panel"][data-panel="{pid}"]')


def h4(p, expr):
    return p.evaluate(f'() => {{ const H = window.__h4; return {expr}; }}')


def state_of(p):
    return p.evaluate('() => window.__h4 && window.__h4.ctx ? JSON.parse(JSON.stringify(window.__h4.ctx.getState())) : null')


def crawler(p, name, wait=10.0):
    """The named crawler from getState(); waits for it, since after a reload the board's state arrives over the socket."""
    end = time.time() + wait
    while True:
        s = state_of(p) or {}
        for c in s.get('crawlers') or []:
            if name in ((c.get('rec') or {}).get('identity') or {}).get('name', ''):
                return c
        if time.time() >= end:
            return None
        p.wait_for_timeout(200)


def send(p, op):
    """ctx.send(op) from the probe: {'ok': result} or {'err': message, 'isError': bool}."""
    return p.evaluate("""async (op) => { try { const r = await window.__h4.ctx.send(op); return { ok: r === undefined ? null : r, resolved: true }; }
        catch (e) { return { err: e && e.message, isError: e instanceof Error }; } }""", op)


def card(p, name):
    # ZB4-AC3: whole words, so 'Sam' doesn't match every card's "Sample" chip
    return p.locator('[data-testid="roster-card"]').filter(has_text=re.compile(r'\b' + re.escape(name) + r'\b'))


def counted(p):
    return len([f for f in p.frames_in if isinstance(f, dict) and f.get('type') in ('snapshot', 'event')])


def open_board(ctx, pid, ready=True):
    p = watch_ws(ctx.new_page())
    p.goto(f'{S["base"]}/b/{pid}')
    if ready:
        T(p, 'board').first.wait_for(timeout=15000)
        wait_for(lambda: h4(p, 'H.ctx !== null && H.mounts["h4-probe"] >= 1'), 15, page=p)
        wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
        p.wait_for_timeout(300)
    return p


def make_hostile_code():
    golden = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
    d = copy.deepcopy(next(c['draft'] for c in golden if c['id'] == 1))
    d['n'] = HOSTILE
    d['no'] = '6660668'
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "process.stdout.write(R.encode(d));")
    return subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(d), capture_output=True,
                          text=True, check=True).stdout


AXE = next((x for x in [ROOT + '/vendor/node_modules/axe-core/axe.min.js'] if os.path.exists(x)), None)


def axe(p):
    p.evaluate(open(AXE, encoding='utf-8').read())
    return p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def small_targets(p):
    """B10: visible controls inside `board` under 44 x 44 px."""
    return p.evaluate("""() => { const root = document.querySelector('[data-testid="board"]'); if (!root) return ['no board'];
        const sel = 'button, [role="button"], select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), a[data-testid]';
        return [...root.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
            return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && (r.width < 44 || r.height < 44); })
          .map((e) => `${e.tagName.toLowerCase()}[${e.getAttribute('data-testid') || e.textContent.trim().slice(0, 20)}] ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`); }""")


def no_sideways(p):
    sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
    return sw[0] <= sw[1] + 1, sw


# ------------------------------------------------------------------ AC8 headers on /b/<id>
def t_headers():
    base = need('base', 'the server')
    for path in ['/b/' + '0' * 64, '/b/' + 'a' * 64]:
        r = subprocess.run(['node', 'scripts/check-headers.mjs', base + path, 'demo'], cwd=ROOT, capture_output=True,
                           text=True, timeout=60)
        check(f'H4-AC8 E1 check-headers.mjs passes on {path[:10]}… (wrangler dev, demo config)', r.returncode == 0,
              (r.stdout + r.stderr)[-500:])
        try:
            res = urllib.request.urlopen(base + path, timeout=10)
            body, status = res.read().decode('utf-8', 'replace'), res.status
        except urllib.error.HTTPError as e:
            body, status = '', e.code
        check(f'H4-AC2 GET {path[:10]}… answers 200 with the board page (data-testid="board" in it or a board script)',
              status == 200 and ('board' in body), status)


# ------------------------------------------------------------------ set up: a GM starts a party on the demo
def t_setup():
    base = need('base', 'the server')
    A = new_ctx('A')
    S['A'] = A
    p = A.new_page()
    p.goto(base + '/tracker/')
    T(p, 'party-start').first.wait_for(timeout=15000)
    T(p, 'party-start').first.click()
    p.wait_for_url(re.compile(r'/p/' + ID_RE), timeout=15000)
    pid = re.search(r'/p/(' + ID_RE + ')', p.url).group(1)
    T(p, 'party-links').first.wait_for(timeout=15000)
    S['pid'], S['ptracker'] = pid, p
    S['invite'] = link_of(p, 'link-invite', 'join')
    S['gmlink'] = link_of(p, 'link-gm', 'gm')
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    S['keys0'] = set(storage(p))
    check('H4 setup: a demo party was started (3 samples) and its invite link is known', S['invite'] is not None, S['invite'])


# ------------------------------------------------------------------ AC2 mounting
def t_mount():
    pid, A = need('pid', 'a party'), need('A', 'the GM context')
    p = open_board(A, pid)
    S['pb'] = p
    check('H4-AC2 the test panels were added to the served board.js (a same-origin script ending /board.js)',
          A.injected and h4(p, 'H && H.injected'), A.injected)
    check('H4-AC2 the test panels registered without error', h4(p, 'H.regErrors') == [], h4(p, 'H.regErrors'))
    check('H4-AC1 window.__dccBoard has panels(), mounted() and subscribers()',
          p.evaluate("""() => !!window.__dccBoard && ['panels', 'mounted', 'subscribers']
              .every((k) => typeof window.__dccBoard[k] === 'function')"""))
    check('H4-AC2 /b/<id> shows the board (board, board-grid)', shown(T(p, 'board')) and T(p, 'board-grid').count() > 0)
    registered = hook(p, 'panels') or []
    check('H4-AC2 panels() lists the built-in panels and the test panels',
          all(i in registered for i in ['roster', 'members'] + TEST_PANELS), registered)
    mounted = hook(p, 'mounted') or []
    want = ['roster', 'members', 'h4-probe', 'h4-default', 'h4-cb-throws']
    check('H4-AC2 the GM board mounts every panel whose roles include gm and apps include demo (B1)',
          all(i in mounted for i in want), mounted)
    check('H4-AC2 a panel for the table only is not mounted on the demo',
          'h4-table-only' not in mounted and not h4(p, 'H.mounts["h4-table-only"]') and box(p, 'h4-table-only').count() == 0,
          mounted)
    check('H4-AC2 a player-only panel is not mounted for the GM',
          'h4-player-only' not in mounted and not h4(p, 'H.mounts["h4-player-only"]') and box(p, 'h4-player-only').count() == 0,
          mounted)
    check('H4-AC2 (Interfaces) a panel with no roles and apps gets the defaults (GM, both apps): mounted for the GM on the demo',
          h4(p, 'H.mounts["h4-default"]') == 1, h4(p, 'H.mounts'))
    check('H4-AC2 each panel is mounted once', all((h4(p, 'H.mounts') or {}).get(i) == 1 for i in
                                                   ['h4-probe', 'h4-default', 'h4-cb-throws']), h4(p, 'H.mounts'))
    bx = boxes(p)
    ids = [b['id'] for b in bx]
    check('H4-AC2 B5 each mounted panel has its own section[data-testid=board-panel][data-panel=<id>] in board-grid',
          all(ids.count(i) == 1 for i in want + ['h4-mount-throws'])
          and all(b['tag'] == 'SECTION' and b['inGrid'] for b in bx), bx)
    meta = {m['id']: m for m in (panels_meta(p) or [])}
    titles_ok = all(b['heading'] and meta.get(b['id'], {}).get('title') and meta[b['id']]['title'] in b['heading'] for b in bx)
    check('H4-AC2 B5 each panel section has a heading with the panel title', titles_ok,
          [(b['id'], b['heading']) for b in bx])
    check('H4-AC2 B5 each panel section has a collapse button (panel-collapse) with aria-expanded',
          all(b['collapse'] and b['expanded'] in ('true', 'false') for b in bx), [(b['id'], b['collapse'], b['expanded']) for b in bx])
    orders = [meta.get(i, {}).get('order') for i in ids]
    check('H4-AC2 panels are mounted in `order` (DOM order of the sections)',
          all(isinstance(o, (int, float)) for o in orders) and orders == sorted(orders), list(zip(ids, orders)))
    check('H4-AC2 the probe (order -1000) is first and the GM panels are in the DOM', ids[:1] == ['h4-probe'], ids)
    p.screenshot(path=f'{SHOTS}/gm-board-1200.png', full_page=True)


# ------------------------------------------------------------------ AC4 the contract
def t_contract():
    p = need('pb', 'the GM board')
    check('H4-AC4 mount(container, ctx): the panel gets its container and ctx (2 arguments)',
          h4(p, 'H.args >= 2 && H.container instanceof HTMLElement && !!H.container.closest(\'[data-testid="board-panel"]\')'))
    check('H4-AC4 ctx has exactly the documented keys: dom, getState, role, send, subscribe',
          h4(p, 'H.keys') == ['dom', 'getState', 'role', 'send', 'subscribe'], h4(p, 'H.keys'))
    check('H4-AC4 ctx is frozen', h4(p, 'Object.isFrozen(H.ctx)'))
    check('H4-AC4 ctx cannot be changed (send replaced, a key added)', p.evaluate("""() => { const c = window.__h4.ctx;
        try { c.send = null; } catch (e) {} try { c.extra = 1; } catch (e) {}
        return typeof c.send === 'function' && !('extra' in c); }"""))
    check('H4-AC4 ctx.role is "gm" on the GM board', h4(p, 'H.ctx.role') == 'gm', h4(p, 'H.ctx.role'))
    check('H4-AC4 ctx.dom is DCCDom', h4(p, 'H.ctx.dom === window.DCCDom && typeof H.ctx.dom.html === "function"'))
    check('H4-AC4 getState, subscribe and send are functions',
          h4(p, '["getState", "subscribe", "send"].every((k) => typeof H.ctx[k] === "function")'))
    st = p.evaluate("""() => { const s = window.__h4.ctx.getState(); const seen = new Set(); const bad = [];
        (function walk(o, path) { if (o === null || typeof o !== 'object' || seen.has(o)) return; seen.add(o);
          if (!Object.isFrozen(o)) bad.push(path); for (const k of Object.keys(o)) walk(o[k], path + '.' + k); })(s, 'state');
        return { ok: !!s && typeof s.version === 'number' && Array.isArray(s.crawlers), n: s && s.crawlers && s.crawlers.length, bad: bad.slice(0, 8) }; }""")
    check('H4-AC4 B2 getState() is the party snapshot (version, crawlers: the 3 samples)', st['ok'] and st['n'] == 3, st)
    check('H4-AC4 getState() is deep-frozen (every nested object and array)', st['ok'] and not st['bad'], st['bad'])
    same = p.evaluate("""() => { const c = window.__h4.ctx; const s = c.getState(); const v = s.version;
        const n = s.crawlers[0].rec.identity.name, f = s.crawlers[0].rec.state.aiFavor, len = s.crawlers.length;
        try { s.version = -5; } catch (e) {} try { s.crawlers[0].rec.identity.name = 'Changed'; } catch (e) {}
        try { s.crawlers.push({}); } catch (e) {} try { s.crawlers[0].rec.state.aiFavor = 999; } catch (e) {}
        try { delete s.crawlers; } catch (e) {}
        const t = c.getState();
        return t.version === v && t.crawlers.length === len && t.crawlers[0].rec.identity.name === n
          && t.crawlers[0].rec.state.aiFavor === f && n !== 'Changed'; }""")
    check('H4-AC4 changes to getState() cannot reach the store (a later getState() is unchanged)', same)
    p.wait_for_timeout(300)
    check('H4-AC4 ... and the roster still shows the original names (no card says "Changed")',
          card(p, 'Changed').count() == 0 and card(p, 'Dana').count() == 1, card(p, 'Dana').count())
    check('H4-AC4 subscribe returns an unsubscribe function', h4(p, 'H.unsubType') == 'function', h4(p, 'H.unsubType'))

    # unsubscribe works and subscribers() follows it
    n0 = hook(p, 'subscribers')
    extra = p.evaluate("""() => { const H = window.__h4; H.extraCalls = 0;
        H.extraUn = H.ctx.subscribe(() => { H.extraCalls++; }); return window.__dccBoard.subscribers(); }""")
    check('H4-AC1 H4-AC4 subscribers() counts a new subscription (+1)', isinstance(n0, int) and extra == n0 + 1, (n0, extra))
    after = p.evaluate('() => { window.__h4.extraUn(); return window.__dccBoard.subscribers(); }')
    check('H4-AC4 calling the unsubscribe function removes it (subscribers() back to before)', after == n0, (n0, after))

    # subscribe fires once per snapshot or event (B3)
    wait_for(lambda: h4(p, 'H.last && H.last.version') == (state_of(p) or {}).get('version'), 5, page=p)
    p.wait_for_timeout(500)
    c0, f0 = h4(p, 'H.calls'), counted(p)
    r = send(p, {'type': 'rename', 'name': 'Board Test Party'})
    check('H4-AC4 send(op) resolves for an applied op (rename)', r.get('resolved'), r)
    sent = [f['op'] for f in p.frames_out if isinstance(f, dict) and f.get('type') == 'op' and (f.get('op') or {}).get('type') == 'rename']
    check('H4-AC4 send adds an opId when the op has none', sent and OPID_RE.match(str(sent[-1].get('opId'))), sent[-1:])
    acks = [f for f in p.frames_in if isinstance(f, dict) and f.get('type') == 'ack' and sent and f.get('opId') == sent[-1].get('opId')]
    check('H4-AC4 send resolves with the ack result', acks and json.dumps(acks[0].get('result'), sort_keys=True)
          == json.dumps(r.get('ok'), sort_keys=True), (acks[:1], r))
    r2 = send(p, {'type': 'rename', 'name': 'Board Test Party 2', 'opId': 'h4explicit-0001'})
    sent2 = [f['op'] for f in p.frames_out if isinstance(f, dict) and f.get('type') == 'op' and (f.get('op') or {}).get('opId') == 'h4explicit-0001']
    check('H4-AC4 send keeps an opId the op already has', r2.get('resolved') and len(sent2) == 1, (r2, sent2))
    # a change from another device (B: same GM, own board page)
    B = new_ctx('B-gm', state=need('A', 'the GM context').storage_state())
    S['B'] = B
    q = open_board(B, S['pid'])
    S['qb'] = q
    dana = crawler(q, 'Dana')
    rb = send(q, {'type': 'adjust', 'cid': dana['rec']['id'], 'base': dana['ver'], 'field': 'aiFavor', 'delta': 1})
    check('H4-AC4 (device B) send(adjust) resolves', rb.get('resolved'), rb)
    wait_for(lambda: (crawler(p, 'Dana') or {}).get('ver') == dana['ver'] + 1, 5, page=p)
    p.wait_for_timeout(700)
    c1, f1 = h4(p, 'H.calls'), counted(p)
    check('H4-AC4 B3 subscribe fires once per snapshot or event (callbacks = snapshot+event frames since)',
          f1 - f0 >= 3 and c1 - c0 == f1 - f0, {'callbacks': c1 - c0, 'frames': f1 - f0})
    check('H4-AC4 the callback gets the current state (its version = getState().version)',
          h4(p, 'H.last && H.last.version === H.ctx.getState().version'))
    check('H4-AC4 getState() follows the store (Dana AI Favor +1 from device B)',
          (crawler(p, 'Dana') or {}).get('rec', {}).get('state', {}).get('aiFavor') == dana['rec']['state']['aiFavor'] + 1)
    check('H4-AC4 the unsubscribed callback was not called again', h4(p, 'H.extraCalls') == 0, h4(p, 'H.extraCalls'))
    # rejected → Error(code)
    d = crawler(p, 'Dana')
    rr = send(p, {'type': 'adjust', 'cid': d['rec']['id'], 'base': d['ver'] + 1000, 'field': 'aiFavor', 'delta': 1})
    check('H4-AC4 send rejects with Error(code) on `rejected` (stale base → "stale")', rr.get('isError') and rr.get('err') == 'stale', rr)


# ------------------------------------------------------------------ AC5 a failing panel
def t_errors():
    p = need('pb', 'the GM board')
    pe = box(p, 'h4-mount-throws').locator('[data-testid="panel-error"]')
    check('H4-AC5 a panel that throws in mount shows panel-error in its own section', shown(pe), boxes(p))
    others = [b['id'] for b in boxes(p) if b['error'] and b['id'] not in ('h4-mount-throws',)]
    check('H4-AC5 ... and no other section shows panel-error', not others, others)
    check('H4-AC5 the other panels are mounted and working (roster shows the 3 crawlers)',
          p.locator('[data-testid="roster-card"]').count() >= 3)
    p.evaluate('() => { window.__h4.cbArmed = true; }')
    c0 = h4(p, 'H.calls')
    send(p, {'type': 'rename', 'name': 'Board Test Party 3'})
    ce = box(p, 'h4-cb-throws').locator('[data-testid="panel-error"]')
    wait_for(lambda: shown(ce), 5, page=p)
    check('H4-AC5 a panel whose subscribe callback throws shows panel-error in its own section',
          h4(p, 'H.cbThrown') >= 1 and shown(ce), {'thrown': h4(p, 'H.cbThrown'), 'boxes': boxes(p)})
    check('H4-AC5 ... the probe still got that update', h4(p, 'H.calls') > c0, (c0, h4(p, 'H.calls')))
    d = crawler(p, 'Dana')
    t0 = txt(card(p, 'Dana'))
    send(p, {'type': 'adjust', 'cid': d['rec']['id'], 'base': d['ver'], 'field': 'aiFavor', 'delta': 1})
    ok = wait_for(lambda: txt(card(p, 'Dana')) != t0, 5, page=p)
    check('H4-AC5 ... and the roster keeps updating after the other panel failed', ok, (t0, txt(card(p, 'Dana'))))
    others = [b['id'] for b in boxes(p) if b['error'] and b['id'] not in ('h4-mount-throws', 'h4-cb-throws')]
    check('H4-AC5 ... no healthy panel shows panel-error', not others, others)
    check('H4-AC5 B11 a panel error is caught by the board (no uncaught page error)',
          not [e for e in ERRORS if 'pageerror' in e], [e for e in ERRORS if 'pageerror' in e][:5])
    p.evaluate('() => { window.__h4.cbArmed = false; }')
    p.screenshot(path=f'{SHOTS}/gm-board-errors.png', full_page=True)


# ------------------------------------------------------------------ AC6 roster
def t_roster():
    p, q = need('pb', 'the GM board'), need('qb', 'device B board')
    cards = p.locator('[data-testid="roster-card"]')
    s = state_of(p)
    check('H4-AC6 one roster-card per crawler', cards.count() == len(s['crawlers']), (cards.count(), len(s['crawlers'])))
    for name in ['Dana', 'Marcus', 'Sam']:
        t = txt(card(p, name))
        check(f'H4-AC6 {name}\'s card shows the name and AI Favor', name in t and re.search(r'AI\s*Favou?r', t, re.I), t[:200])
        check(f'H4-AC6 {name}\'s card hides Popularity on Floor 1', not re.search(r'popularity', t, re.I), t[:200])
        for tid in ['roster-open', 'roster-favor-up', 'roster-favor-down', 'roster-damage', 'roster-heal']:
            check(f'H4-AC6 {name}\'s card has {tid}', card(p, name).locator(f'[data-testid="{tid}"]').count() == 1)
    # quick actions
    for tid, delta in (('roster-favor-up', 1), ('roster-favor-down', -1)):
        d = crawler(p, 'Dana')
        n = len(p.frames_out)
        card(p, 'Dana').locator(f'[data-testid="{tid}"]').first.click()
        ok = wait_for(lambda: (crawler(p, 'Dana') or {}).get('rec', {}).get('state', {}).get('aiFavor') == d['rec']['state']['aiFavor'] + delta, 5, page=p)
        ops = [f['op'] for f in p.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op']
        check(f'H4-AC6 {tid} sends adjust aiFavor {delta:+d} for that crawler',
              any(o.get('type') == 'adjust' and o.get('field') == 'aiFavor' and o.get('delta') == delta
                  and o.get('cid') == d['rec']['id'] for o in ops), ops)
        check(f'H4-AC6 {tid}: the change is applied (getState and the card)', ok)
    for tid, typ in (('roster-damage', 'damage'), ('roster-heal', 'heal')):
        d = crawler(p, 'Dana')
        n = len(p.frames_out)
        card(p, 'Dana').locator(f'[data-testid="{tid}"]').first.click()
        p.wait_for_timeout(300)
        if not any(isinstance(f, dict) and f.get('type') == 'op' for f in p.frames_out[n:]):
            fld = p.locator('dialog[open] input[type="number"], [role="dialog"] input[type="number"]')
            if fld.count() == 0:
                fld = card(p, 'Dana').locator('input[type="number"], input[inputmode="numeric"]')
            if fld.count():
                fld.first.fill('1')
                fld.first.press('Enter')
        wait_for(lambda: any(isinstance(f, dict) and f.get('type') == 'op' for f in p.frames_out[n:]), 5, page=p)
        ops = [f['op'] for f in p.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op']
        check(f'H4-AC6 B7 {tid} sends a {typ} op for that crawler',
              any(o.get('type') == typ and o.get('cid') == d['rec']['id'] for o in ops), ops)
    # two devices: a change on B shows on A's board within 1 s
    lat = []
    for i in range(5):
        d = crawler(q, 'Dana')
        p.evaluate("""() => { const W = window; W.__h4lat = null;
            const read = () => { const c = [...document.querySelectorAll('[data-testid="roster-card"]')].find((x) => x.textContent.includes('Dana'));
              return c ? c.textContent : ''; };
            const t0 = read(); const mo = new MutationObserver(() => { if (W.__h4lat === null && read() !== t0) {
              W.__h4lat = performance.timeOrigin + performance.now(); mo.disconnect(); } });
            mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }); }""")
        t_send = q.evaluate("""(op) => { const t = performance.timeOrigin + performance.now(); window.__h4.ctx.send(op).catch(() => {}); return t; }""",
                            {'type': 'adjust', 'cid': d['rec']['id'], 'base': d['ver'], 'field': 'aiFavor', 'delta': 1 if i % 2 == 0 else -1})
        wait_for(lambda: p.evaluate('window.__h4lat') is not None, 5, page=p)
        t_seen = p.evaluate('window.__h4lat')
        lat.append(None if t_seen is None else round(t_seen - t_send, 1))
        wait_for(lambda: (crawler(q, 'Dana') or {}).get('ver') == d['ver'] + 1, 5, page=q)
    METRICS['roster_latency_ms'] = lat
    check('H4-AC6 two devices: a change on device B shows on the board within 1 s (5 changes)',
          all(x is not None and x <= 1000 for x in lat), lat)
    # roster-open
    d = crawler(p, 'Dana')
    o = card(p, 'Dana').locator('[data-testid="roster-open"]').first
    href = o.get_attribute('href')
    if href:
        target = href
    else:
        o.click()
        p.wait_for_url(re.compile(r'/p/'), timeout=10000)
        target = p.url
    want = f'/p/{S["pid"]}?crawler={d["rec"]["id"]}'
    check('H4-AC6 B8 roster-open opens /p/<id>?crawler=<cid>', target.endswith(want) or (want in target), (target, want))
    if not href:
        p.go_back()
        T(p, 'board').first.wait_for(timeout=15000)
        wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)


# ------------------------------------------------------------------ Phase 4 panels on the board (integrator)
# Integrator, Phase 3 + 4 (second test writer): 4a's panels DCCPanels.feed and DCCPanels.popularity mounted on the
# DM board through thin adapters (src/board/panels/feed.js and pop.js). Readings: the board panel ids are `feed` and
# `pop`; `pop` shows `board-pop-off` until a crawler is on Floor 2, then the 4a panel (pop-panel); a GM award from the
# board panel is sent as popAward with that crawler's cid and base.
def p4_ops(p, n, typ):
    return [f['op'] for f in p.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op' and f['op'].get('type') == typ]


def t_p4():
    p = need('pb', 'the GM board')
    m = hook(p, 'mounted') or []
    check('INT-2 the GM board mounts the Phase 4 panels feed and pop', 'feed' in m and 'pop' in m, m)
    check('INT-2 the board loads 4a\'s panels script (window.DCCPanels.feed and .popularity)',
          p.evaluate('() => !!(window.DCCPanels && DCCPanels.feed && DCCPanels.popularity)'))
    fb = box(p, 'feed')
    check('INT-2 feed: the board panel holds the 4a feed panel (feed-panel)', fb.locator('[data-testid="feed-panel"]').count() == 1)
    # a new log entry reaches the board's feed live
    d = crawler(p, 'Dana')
    before = fb.locator('[data-testid="feed-row"]').count()
    r = send(p, {'type': 'roll', 'cid': d['rec']['id'], 'base': d['ver'], 'kind': 'evade', 'name': 'Evade', 'mod': 0,
                 'target': None})
    ok = wait_for(lambda: fb.locator('[data-testid="feed-row"]').count() > before
                  or (before >= 50 and fb.locator('[data-testid="feed-row"]').count() == 50), 5, page=p)
    check('INT-2 feed: a roll sent from the board appears as a feed-row', bool(ok) and bool(r.get('resolved')), (before, r))
    first = txt(fb.locator('[data-testid="feed-row"]'))
    check('INT-2 feed: the newest row is first and names the crawler', 'Dana' in first, first[:200])
    # filter to one crawler
    m2 = crawler(p, 'Marcus')
    fb.locator('[data-testid="feed-filter"]').first.select_option(m2['rec']['id'])
    p.wait_for_timeout(300)
    whos = [w.inner_text() for w in fb.locator('[data-testid="feed-row"] [data-testid="log-who"]').all()]
    check('INT-2 feed: the filter shows only that crawler\'s rows (or feed-empty)',
          all('Marcus' in w for w in whos) and (whos or shown(fb.locator('[data-testid="feed-empty"]'))), whos[:5])
    fb.locator('[data-testid="feed-filter"]').first.select_option('')
    # Popularity: off on Floor 1
    pb = box(p, 'pop')
    check('INT-2 pop: on Floor 1 the board shows board-pop-off and no pop-panel',
          shown(pb.locator('[data-testid="board-pop-off"]')) and pb.locator('[data-testid="pop-panel"]').count() == 0,
          txt(pb))
    d = crawler(p, 'Dana')
    r = send(p, {'type': 'edit', 'cid': d['rec']['id'], 'base': d['ver'], 'field': 'floor', 'value': 2})
    ok = wait_for(lambda: pb.locator('[data-testid="pop-panel"]').count() == 1, 5, page=p)
    check('INT-2 pop: once a crawler is on Floor 2 the 4a Popularity panel is shown', ok, (r, txt(pb)[:200]))
    check('INT-2 pop: the note is gone', pb.locator('[data-testid="board-pop-off"]').count() == 0)
    ranks = pb.locator('[data-testid="pop-rank"]')
    check('INT-2 pop: one pop-rank per crawler', ranks.count() == len(state_of(p)['crawlers']), ranks.count())
    d = crawler(p, 'Dana')
    pop0 = d['rec']['state']['popularity']
    n = len(p.frames_out)
    pb.locator(f'[data-testid="pop-rank"][data-id="{d["rec"]["id"]}"] [data-testid="pop-award"][data-reason="event"]').first.click()
    ok = wait_for(lambda: (crawler(p, 'Dana') or {}).get('rec', {}).get('state', {}).get('popularity') == pop0 + 1, 5, page=p)
    ops = p4_ops(p, n, 'popAward')
    check('INT-2 pop: a GM award sends popAward with the crawler\'s cid and base',
          any(o.get('cid') == d['rec']['id'] and o.get('base') == d['ver'] and o.get('reason') == 'event' for o in ops), ops)
    check('INT-2 pop: the award is applied (Popularity +1) and the rank row shows it', ok and
          wait_for(lambda: txt(pb.locator(f'[data-testid="pop-rank"][data-id="{d["rec"]["id"]}"] [data-testid="pop-rank-value"]')) == str(pop0 + 1), 5, page=p),
          txt(pb)[:200])
    check('INT-2 no panel-error in the feed or pop panel',
          fb.locator('[data-testid="panel-error"]').count() == 0 and pb.locator('[data-testid="panel-error"]').count() == 0)
    # axe on the board as users get it (no test panels), with both Phase 4 panels shown
    if AXE:
        G = new_ctx('p4-axe', state=need('A', 'the GM context').storage_state(), probe=False)
        g = G.new_page()
        g.goto(f'{S["base"]}/b/{S["pid"]}')
        wait_for(lambda: g.locator('[data-testid="pop-panel"]').count() == 1 and g.locator('[data-testid="feed-row"]').count() > 0, 15, page=g)
        v = axe(g)
        check('INT-2 axe: the GM board with the feed and Popularity panels has no violations', not v, '; '.join(v)[:700])
        small = small_targets(g)
        check('INT-2 B10 44 px targets in the Phase 4 panels', not small, small[:10])
        g.screenshot(path=f'{SHOTS}/p4-panels.png', full_page=True)
        G.close()
    # back to Floor 1: the panel is unmounted and the note returns
    d = crawler(p, 'Dana')
    subs = hook(p, 'subscribers')
    send(p, {'type': 'edit', 'cid': d['rec']['id'], 'base': d['ver'], 'field': 'floor', 'value': 1})
    ok = wait_for(lambda: shown(pb.locator('[data-testid="board-pop-off"]')) and pb.locator('[data-testid="pop-panel"]').count() == 0, 5, page=p)
    check('INT-2 pop: back on Floor 1 the panel is unmounted and board-pop-off returns', ok, txt(pb)[:200])
    check('INT-2 pop: unmounting the inner panel drops its subscription', hook(p, 'subscribers') == subs - 1, (subs, hook(p, 'subscribers')))


# ------------------------------------------------------------------ INT-4 combat and kit on the board (integrator, final wave)
# The lead's final-wave decision: the combat board (DCCCombatBoard, spec M3) and the GM loot panel (DCCKitPanel, spec
# K2) mount on the DM board through the registry as thin adapters (src/board/panels/combat.js, kit.js), GM-only, on
# both apps, with ctx.library the device store on the demo (the API store on the table: test_board_table.py). The
# board's getState() carries the party store's `fight`. The tracker's own Combat button and loot panel are unchanged
# (test_combat.py, test_kit.py).
FINAL_MON = {'v': 1, 'name': 'Brass Drone', 'where': 'Test Hall', 'kind': 'mob', 'size': 3, 'type': 'Construct',
             'level': 2, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
             'evade': {'n': 9, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
             'stats': {'STR': 2, 'INT': 1, 'CON': 2, 'DEX': 3, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
             'attacks': [{'name': 'Zap', 'hit': {'n': 4, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Shock',
                          'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
             'special': [], 'loot': 'Brass bits'}
FINAL_ITEM = {'v': 1, 'name': 'Copper Kettle', 'kind': 'gear', 'tier': 'silver'}


def kit_names(p, name):
    c = crawler(p, name) or {}
    return [((x or {}).get('item') or {}).get('name') for x in (((c.get('rec') or {}).get('kit') or {}).get('items') or [])]


def t_final():
    p, A, pid = need('pb', 'the GM board'), need('A', 'the GM context'), need('pid', 'a party')
    m = hook(p, 'mounted') or []
    check('INT-4 the GM board mounts the combat and kit panels', 'combat' in m and 'kit' in m, m)
    meta = {x['id']: x for x in (panels_meta(p) or [])}
    check('INT-4 combat and kit are registered with titles', meta.get('combat', {}).get('title') == 'Combat'
          and meta.get('kit', {}).get('title') == 'Give loot', meta)
    check('INT-4 the board page loads DCCCombatBoard, DCCKitPanel and DCCLibraryStores',
          p.evaluate("() => typeof DCCCombatBoard === 'object' && typeof DCCKitPanel === 'object' && typeof DCCLibraryStores === 'object'"))
    st = state_of(p) or {}
    check('INT-4 getState() carries the fight (null before any fight)', 'fight' in st and st['fight'] is None, sorted(st))
    check('INT-4 the combat panel shows the start card (no fight yet)',
          box(p, 'combat').locator('.cb-start').count() == 1, txt(box(p, 'combat'))[:200])
    check('INT-4 the kit panel holds the loot panel (kit-panel)', box(p, 'kit').locator('[data-testid="kit-panel"]').count() == 1)
    # The demo's library is this device's store: rows land in localStorage (dcc.lib.*), nothing goes to /api/library
    api_calls = []
    p.on('request', lambda r: '/api/library' in r.url and api_calls.append(r.url))
    made = p.evaluate("""async ([mon, item]) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); const b = await L.items.create(item);
        return { same: DCCBoard.library() === L, a: !!(a && a.ok), b: !!(b && b.ok),
                 keys: Object.keys(localStorage).filter((k) => k.startsWith('dcc.lib.')).sort() }; }""", [FINAL_MON, FINAL_ITEM])
    check('INT-4 demo: DCCBoard.library() is this device\'s store (one per board; rows in localStorage dcc.lib.*)',
          made and made['same'] and made['a'] and made['b'] and 'dcc.lib.monsters' in made['keys']
          and 'dcc.lib.items' in made['keys'] and not api_calls, (made, api_calls))
    # A GM board as users get it (no test panels), opened after the rows were made, so the panels list them
    G = new_ctx('final', state=A.storage_state(), probe=False)
    g = watch_ws(G.new_page())
    g.goto(f'{S["base"]}/b/{pid}')
    T(g, 'board').first.wait_for(timeout=15000)
    wait_for(lambda: g.locator('[data-testid="roster-card"]').count() >= 3, 15, page=g)
    cb = box(g, 'combat')
    ok = wait_for(lambda: cb.locator('[data-testid="combat-monster"] option').filter(has_text='Brass Drone').count() == 1, 10, page=g)
    check('INT-4 combat: the start form lists the device library\'s monster', ok, txt(cb)[:300])
    n = len(g.frames_out)
    T(g, 'combat-start-btn').first.click()
    ok = wait_for(lambda: shown(cb.locator('[data-testid="combat-round"]')), 10, page=g)
    ops = [f['op'] for f in g.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op']
    check('INT-4 combat: Start fight sends fightStart over the board\'s socket and the fight shows (combat-round)',
          ok and any(o.get('type') == 'fightStart' for o in ops), (ops[:3], txt(cb)[:300]))
    ok = wait_for(lambda: ((state_of(p) or {}).get('fight') or {}).get('mobs'), 5, page=p)
    check('INT-4 the fight reaches the other GM board live (getState().fight has the mob)', bool(ok),
          (state_of(p) or {}).get('fight'))
    check('INT-4 combat: no combat-error and no panel-error', cb.locator('[data-testid="combat-error"]').count() == 0
          and g.locator('[data-testid="panel-error"]').count() == 0, txt(cb)[:300])
    # Kit: give the device library's item to Dana
    F.open_tile(g, 'kit')  # ZF1-AC4: in the fight view the other panels are tucked away until their tile is pressed
    kb = box(g, 'kit')
    ok = wait_for(lambda: kb.locator('[data-testid="loot-item"] option').filter(has_text='Copper Kettle').count() == 1, 10, page=g)
    check('INT-4 kit: loot-item lists the device library\'s item', ok, txt(kb)[:300])
    dana = crawler(p, 'Dana')
    had = kit_names(p, 'Dana').count('Copper Kettle')
    kb.locator('[data-testid="loot-item"]').first.select_option(label=kb.locator('[data-testid="loot-item"] option').filter(
        has_text='Copper Kettle').first.inner_text())
    kb.locator('[data-testid="loot-to"]').first.select_option(dana['rec']['id'])
    n = len(g.frames_out)
    T(g, 'loot-give').first.click()
    ok = wait_for(lambda: kit_names(p, 'Dana').count('Copper Kettle') == had + 1, 5, page=p)
    ops = [f['op'] for f in g.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op']
    check('INT-4 kit: loot-give sends itemAdd for Dana (cid, base) and Dana gets the item',
          ok and any(o.get('type') == 'itemAdd' and o.get('cid') == dana['rec']['id'] and isinstance(o.get('base'), int)
                     for o in ops), (ops[:3], kit_names(p, 'Dana')))
    if AXE:
        for scheme in ('light', 'dark'):
            g.emulate_media(color_scheme=scheme)
            v = axe(g)
            check(f'INT-4 axe: the GM board with a fight running and the loot panel has no violations ({scheme})', not v,
                  '; '.join(v)[:700])
        small = small_targets(g)
        check('INT-4 B10 44 px targets in the combat and kit panels', not small, small[:10])
        g.set_viewport_size({'width': 390, 'height': 800})
        g.wait_for_timeout(200)
        v = axe(g)
        check('INT-4 axe at 390 px with a fight running', not v, '; '.join(v)[:700])
        ok_w, sw = no_sideways(g)
        check('INT-4 no sideways scroll at 390 px with a fight running', ok_w, sw)
        g.screenshot(path=f'{SHOTS}/final-combat-kit.png', full_page=True)
    # End the fight from the board
    n = len(g.frames_out)
    T(g, 'combat-end').first.click()
    g.wait_for_timeout(200)
    # ZA4-AC4: the first press of End asks first; only fight-end-confirm sends fightEnd
    if g.locator('[data-testid="fight-end-confirm"]').count():
        g.locator('[data-testid="fight-end-confirm"]').first.click()
    ok = wait_for(lambda: (state_of(p) or {}).get('fight') is None, 5, page=p)
    ops = [f['op'] for f in g.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op']
    check('INT-4 combat: End fight sends fightEnd and every board goes back to no fight',
          ok and any(o.get('type') == 'fightEnd' for o in ops), (ops[:3], (state_of(p) or {}).get('fight')))
    G.close()


# ------------------------------------------------------------------ H8 party floor (GM, 11 Dec 2026)
# SPEC H8-AC2 and AC4: the built-in GM panel `floor` (floor-minus, floor-value, floor-plus, floor-set). Readings
# (listed in the H8 test report):
#   F9  "shows the party's current Floor (the floor most crawlers are on, or 'mixed' with the range)": with every
#       crawler on one Floor the panel shows that number and not "mixed"; with three crawlers on Floors 1, 2 and 3
#       (no floor shared by most) it shows "mixed" (any case) and the range written "1–3" (en dash, hyphen, em dash
#       or "to"). Which floor it shows when most but not all crawlers share one is not checked.
#   F10 floor-value is an input or a text element; its number is its value (input) or its text. The stepper changes
#       only the shown number; floor-set sends op floorSet { floor } (no cid, no base). The stepper never goes below
#       1 (floor-minus at 1 is disabled or leaves 1).
#   F11 "update live on every device": without a reload, within 2 s of the GM's ack, device B's board (state, roster
#       cards: roster-pop from Floor 2; the pop panel) and device B's tracker (difficulty chips on the Roll tab:
#       Stat 10+F, Unopposed 10+2F, Opposed 10+F + mod) follow, and a player's socket gets the event. If the tracker's
#       Roll tab drops the picked stat when the event re-renders it, the suite picks STR again (still no reload).
#   F12 A player sends floorSet over their own socket (opened from the tracker page with the session cookie):
#       refused `forbidden`.
FLOOR_TIDS = ['floor-minus', 'floor-value', 'floor-plus', 'floor-set']
RANGE_RE = re.compile(r'\b1\s*(?:–|—|-|to)\s*3\b')


def floor_map(p):
    # Keyed by first name (integrator, final wave): the samples are named 'Dana (sample)' etc., and the checks below
    # compare with {'Dana': n, ...}; matching the full name never matched (a test bug, not a weakening).
    s = state_of(p) or {}
    return {((c.get('rec') or {}).get('identity') or {}).get('name', '').split(' (')[0]:
            (c.get('rec') or {}).get('state', {}).get('floor')
            for c in s.get('crawlers') or []}


def floor_value(p):
    loc = box(p, 'floor').locator('[data-testid="floor-value"]')
    if loc.count() == 0:
        return None
    raw = loc.first.evaluate("(el) => (typeof el.value === 'string' && el.value !== '' ? el.value : el.textContent)")
    m = re.search(r'\d+', raw or '')
    return int(m.group(0)) if m else None


def floor_step_to(p, n):
    fb = box(p, 'floor')
    for _ in range(120):
        v = floor_value(p)
        if v is None or v == n:
            return v
        b = fb.locator('[data-testid="floor-plus"]' if v < n else '[data-testid="floor-minus"]').first
        if b.is_disabled():
            return v
        b.click()
        p.wait_for_timeout(30)
    return floor_value(p)


def floor_set_all(p, names_floors):
    for name, fl in names_floors:
        d = crawler(p, name)
        if d['rec']['state']['floor'] != fl:
            send(p, {'type': 'edit', 'cid': d['rec']['id'], 'base': d['ver'], 'field': 'floor', 'value': fl})


def diff_chips(t):
    return [txt(T(t, x)) for x in ('diff-stat', 'diff-unopposed', 'diff-opposed')]


def pick_str(t):
    rt = T(t, 'tab-roll').first
    if rt.get_attribute('aria-selected') != 'true':
        rt.click()
    if shown(T(t, 'roll-done')):
        T(t, 'roll-done').first.click()
    T(t, 'roll-kind-stat').first.click()
    t.locator('[data-testid="roll-option"][data-name="STR"]').first.click()


def chips_for(t, f):
    c = diff_chips(t)
    return (f'Stat {10 + f}' in c[0] and f'Unopposed {10 + 2 * f}' in c[1] and f'Opposed {10 + f} + mod' in c[2]), c


def t_floor():
    p, q, pid = need('pb', 'the GM board'), need('qb', 'device B board'), need('pid', 'a party')
    fb = box(p, 'floor')
    check('H8-AC2 panels() lists the floor panel and the GM board mounts it',
          'floor' in (hook(p, 'panels') or []) and 'floor' in (hook(p, 'mounted') or []), hook(p, 'mounted'))
    if not check('H8-AC2 the floor panel has its own section (board-panel data-panel=floor)', fb.count() == 1):
        return
    for tid in FLOOR_TIDS:
        check(f'H8-AC2 the floor panel has {tid}', fb.locator(f'[data-testid="{tid}"]').count() == 1)
    check('H8-AC2 no panel-error in the floor panel', fb.locator('[data-testid="panel-error"]').count() == 0)

    # every crawler on Floor 1 (after INT-2): the panel shows 1, not "mixed"
    floor_set_all(p, [('Dana', 1), ('Marcus', 1), ('Sam', 1)])
    wait_for(lambda: set(floor_map(p).values()) == {1}, 5, page=p)
    ok = wait_for(lambda: floor_value(p) == 1 and not re.search(r'mixed', txt(fb), re.I), 5, page=p)
    check('H8-AC2 F9 every crawler on Floor 1: the panel shows 1 and not "mixed"', ok, (floor_value(p), txt(fb)[:200]))

    # mixed: Dana 1, Marcus 2, Sam 3, sent from device B
    floor_set_all(q, [('Marcus', 2), ('Sam', 3)])
    mixed = {'Dana': 1, 'Marcus': 2, 'Sam': 3}
    ok = wait_for(lambda: floor_map(p) == mixed, 5, page=p)
    check('H8 setup: Dana on Floor 1, Marcus 2, Sam 3 (edits from device B)', ok, floor_map(p))
    for who, pg in (('A', p), ('B', q)):
        ok = wait_for(lambda: re.search(r'mixed', txt(box(pg, 'floor')), re.I) and RANGE_RE.search(txt(box(pg, 'floor'))), 5, page=pg)
        check(f'H8-AC2 F9 floors 1, 2 and 3: the panel shows "mixed" with the range 1–3 (device {who})', ok, txt(box(pg, 'floor'))[:200])

    # AC4 in the mixed state: axe light and dark at 390 and 1200 px; 44 px targets in the panel
    if AXE:
        gm = need('A', 'the GM context').storage_state()
        for vp in ((1200, 900), (390, 800)):
            for scheme in ('light', 'dark'):
                tag = f'{vp[0]}-{scheme}'
                G = new_ctx(f'floor-axe-{tag}', vp=vp, scheme=scheme, state=gm, probe=False)
                g = G.new_page()
                g.goto(f'{S["base"]}/b/{pid}')
                wait_for(lambda: box(g, 'floor').locator('[data-testid="floor-set"]').count() == 1
                         and g.locator('[data-testid="roster-card"]').count() >= 3, 15, page=g)
                g.wait_for_timeout(300)
                v = axe(g)
                check(f'H8-AC4 axe: the GM board with the floor panel ("mixed") has no violations ({tag})', not v, '; '.join(v)[:700])
                fsmall = box(g, 'floor').evaluate("""(el) => [...el.querySelectorAll('button, [role="button"], select, input:not([type="hidden"])')]
                    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.width < 44 || r.height < 44); })
                    .map((e) => `${e.getAttribute('data-testid') || e.tagName} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`)""") \
                    if box(g, 'floor').count() else ['no floor panel']
                check(f'H8-AC4 44 px targets in the floor panel ({tag})', not fsmall, fsmall[:10])
                ok, sw = no_sideways(g)
                check(f'H8-AC4 no sideways scroll with the floor panel ({tag})', ok, sw)
                g.screenshot(path=f'{SHOTS}/floor-{tag}.png', full_page=True)
                G.close()

    # the stepper changes only the shown number
    v0 = floor_value(p)
    check('H8-AC2 F10 floor-value shows a number 1..99', isinstance(v0, int) and 1 <= v0 <= 99, v0)
    n = len(p.frames_out)
    fb.locator('[data-testid="floor-plus"]').first.click()
    p.wait_for_timeout(200)
    up = floor_value(p)
    fb.locator('[data-testid="floor-minus"]').first.click()
    p.wait_for_timeout(200)
    down = floor_value(p)
    check('H8-AC2 F10 floor-plus adds 1 and floor-minus takes 1 from floor-value', v0 is not None and up == v0 + 1 and down == v0,
          (v0, up, down))
    check('H8-AC2 F10 the stepper sends nothing (only floor-set applies)',
          not any(isinstance(f, dict) and f.get('type') == 'op' for f in p.frames_out[n:]), p.frames_out[n:])
    floor_step_to(p, 1)
    mb = fb.locator('[data-testid="floor-minus"]').first
    if not mb.is_disabled():
        mb.click()
        p.wait_for_timeout(200)
    check('H8-AC2 F10 the stepper never goes below Floor 1', floor_value(p) == 1, floor_value(p))

    # device B's tracker on Dana's Roll tab (Floor 1), and a player's own socket, both open before the set
    B = need('B', 'device B context')
    tr = B.new_page()
    dana = crawler(p, 'Dana')
    tr.goto(f'{S["base"]}/p/{pid}?crawler={dana["rec"]["id"]}')
    wait_for(lambda: T(tr, 'tab-roll').count() > 0 and not T(tr, 'tab-roll').first.is_disabled(), 15, page=tr)
    try:
        pick_str(tr)
    except Exception:  # noqa: BLE001
        pass
    ok, c = chips_for(tr, 1)
    check('H8 setup: device B tracker, Dana on Floor 1: Stat 11, Unopposed 12, Opposed 11 + mod', ok, c)
    PL = new_ctx('H8-player', vp=(390, 800), probe=False)
    pl = PL.new_page()
    inv = need('invite', 'the invite link')
    pl.goto(inv['url'])
    wait_for(lambda: T(pl, 'claim').count() > 0, 15, page=pl)
    opened = pl.evaluate("""async (pid) => { const H = (window.__h8 = { frames: [] });
        const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/parties/' + pid + '/ws'); H.ws = ws;
        ws.onmessage = (e) => { try { H.frames.push(JSON.parse(e.data)); } catch (err) { H.frames.push(String(e.data)); } };
        return await new Promise((r) => { ws.onopen = () => r(true); ws.onerror = () => r(false); setTimeout(() => r(false), 5000); }); }""", pid)
    check('H8 setup: a player joined by the invite link has their own socket open', opened)

    # set Floor 4 for the whole party from the panel
    floor_step_to(p, 4)
    check('H8-AC2 F10 the stepper reaches 4', floor_value(p) == 4, floor_value(p))
    n = len(p.frames_out)
    t0 = time.time()
    fb.locator('[data-testid="floor-set"]').first.click()
    wait_for(lambda: any(isinstance(f, dict) and f.get('type') == 'op' for f in p.frames_out[n:]), 5, page=p)
    ops = [f['op'] for f in p.frames_out[n:] if isinstance(f, dict) and f.get('type') == 'op']
    check('H8-AC1 H8-AC2 floor-set sends one floorSet { floor: 4 } with no cid and no base',
          len(ops) == 1 and ops[0].get('type') == 'floorSet' and ops[0].get('floor') == 4
          and 'cid' not in ops[0] and 'base' not in ops[0] and OPID_RE.match(str(ops[0].get('opId'))), ops)
    want = {k: 4 for k in ('Dana', 'Marcus', 'Sam')}
    ok_a = wait_for(lambda: {k: v for k, v in floor_map(p).items() if k in want} == want, 5, page=p)
    check('H8-AC1 every crawler is on Floor 4 (device A state)', ok_a, floor_map(p))
    ok_b = wait_for(lambda: {k: v for k, v in floor_map(q).items() if k in want} == want, 5, page=q)
    METRICS['floor_set_device_b_ms'] = round((time.time() - t0) * 1000)
    check('H8-AC2 F11 device B\'s board has every crawler on Floor 4 within 2 s, no reload', ok_b and METRICS['floor_set_device_b_ms'] <= 2000,
          (floor_map(q), METRICS['floor_set_device_b_ms']))
    for who, pg in (('A', p), ('B', q)):
        ok = wait_for(lambda: floor_value(pg) == 4 and not re.search(r'mixed', txt(box(pg, 'floor')), re.I), 5, page=pg)
        check(f'H8-AC2 F9 the panel now shows 4 and not "mixed" (device {who})', ok, (floor_value(pg), txt(box(pg, 'floor'))[:200]))
        ok = wait_for(lambda: all(card(pg, nm).locator('[data-testid="roster-pop"]').count() == 1
                                  and card(pg, nm).locator('[data-testid="roster-pop"]').first.is_visible() for nm in want), 5, page=pg)
        check(f'H8-AC2 roster cards show Popularity (roster-pop) from Floor 2 (device {who})', ok)
        ok = wait_for(lambda: box(pg, 'pop').locator('[data-testid="pop-panel"]').count() == 1
                      and box(pg, 'pop').locator('[data-testid="board-pop-off"]').count() == 0, 5, page=pg)
        check(f'H8-AC2 the Popularity panel is shown on Floor 4 (device {who})', ok, txt(box(pg, 'pop'))[:200])
    ok = wait_for(lambda: chips_for(tr, 4)[0], 3, page=tr)
    if not ok:
        try:
            pick_str(tr)
        except Exception:  # noqa: BLE001
            pass
        ok = wait_for(lambda: chips_for(tr, 4)[0], 3, page=tr)
    check('H8-AC2 F11 device B tracker (no reload): Floor 4 difficulty chips Stat 14, Unopposed 18, Opposed 14 + mod',
          ok, chips_for(tr, 4)[1])
    got = wait_for(lambda: pl.evaluate("""() => window.__h8.frames.some((f) => f && f.type === 'event'
        && Array.isArray(f.crawlers) && f.crawlers.length >= 3 && f.crawlers.every((c) => c.rec.state.floor === 4))"""), 5, page=pl)
    check('H8-AC2 F11 the player\'s socket got the event with every crawler on Floor 4', got)

    # a player's floorSet is refused forbidden
    pl.evaluate("""() => window.__h8.ws.send(JSON.stringify({ type: 'op', op: { opId: 'h8player-0001', type: 'floorSet', floor: 2 } }))""")
    rej = wait_for(lambda: pl.evaluate("""() => window.__h8.frames.find((f) => f && f.opId === 'h8player-0001') || null"""), 5, page=pl)
    check('H8-AC1 F12 a player\'s floorSet is refused forbidden', rej and rej.get('type') == 'rejected' and rej.get('code') == 'forbidden', rej)
    p.wait_for_timeout(300)
    check('H8-AC1 ... and nothing changed (still Floor 4)', {k: v for k, v in floor_map(p).items() if k in want} == want, floor_map(p))
    b = PL.new_page()
    b.goto(f'{S["base"]}/b/{pid}')
    wait_for(lambda: shown(T(b, 'board-gm-only')), 15, page=b)
    check('H8-AC2 the player\'s board shows no floor panel and no floor-set',
          box(b, 'floor').count() == 0 and T(b, 'floor-set').count() == 0 and 'floor' not in (hook(b, 'mounted') or []))
    pl.evaluate('() => window.__h8.ws.close()')
    PL.close()
    p.screenshot(path=f'{SHOTS}/floor-set-4.png', full_page=True)

    # back to Floor 1 from the panel: Popularity is hidden again everywhere
    floor_step_to(p, 1)
    fb.locator('[data-testid="floor-set"]').first.click()
    want1 = {k: 1 for k in want}
    ok = wait_for(lambda: {k: v for k, v in floor_map(q).items() if k in want1} == want1, 5, page=q)
    check('H8-AC2 floor-set back to 1 reaches device B', ok, floor_map(q))
    for who, pg in (('A', p), ('B', q)):
        ok = wait_for(lambda: shown(box(pg, 'pop').locator('[data-testid="board-pop-off"]'))
                      and all(card(pg, nm).locator('[data-testid="roster-pop"]').count() == 0
                              or not card(pg, nm).locator('[data-testid="roster-pop"]').first.is_visible() for nm in want), 5, page=pg)
        check(f'H8-AC2 back on Floor 1: board-pop-off and no roster-pop (device {who})', ok)
    ok = wait_for(lambda: chips_for(tr, 1)[0], 3, page=tr)
    if not ok:
        try:
            pick_str(tr)
        except Exception:  # noqa: BLE001
            pass
        ok = wait_for(lambda: chips_for(tr, 1)[0], 3, page=tr)
    check('H8-AC2 F11 device B tracker follows back to Floor 1 (Stat 11, Unopposed 12)', ok, chips_for(tr, 1)[1])
    T(tr, 'tab-edit').first.click()
    ok = wait_for(lambda: all(T(tr, x).count() > 0 for x in ('edit-floor', 'edit-floor-minus', 'edit-floor-plus')), 5, page=tr)
    check('H8-AC3 the tracker\'s Edit tab still has the per-crawler Floor stepper (edit-floor, -minus, -plus)', ok)
    tr.close()


# ------------------------------------------------------------------ AC7 members (demo)
def t_members():
    p, pid = need('pb', 'the GM board'), need('pid', 'a party')
    m = box(p, 'members')
    check('H4-AC7 the members panel is on the demo board', m.count() == 1)
    check('H4-AC7 on the demo the members panel has invite-reset', m.locator('[data-testid="invite-reset"]').count() == 1)
    check('H4-AC7 no table-only member controls on the demo (member-add, member-remove, assign)',
          all(p.locator(f'[data-testid="{t}"]').count() == 0 for t in ('member-add', 'member-remove', 'assign')))
    shown_link = link_of(p, 'invite-link', 'join')
    old = need('invite', 'the invite link')
    check('H4-AC7 B9 the invite link shown (if any) is this party\'s current one',
          shown_link is None or (shown_link['id'] == pid and shown_link['secret'] == old['secret']), shown_link)
    check('H4-AC7 the GM link never appears on the board', '#gm=' not in p.content()
          and (S.get('gmlink') is None or S['gmlink']['secret'] not in p.content()))
    m.locator('[data-testid="invite-reset"]').first.click()
    new = wait_for(lambda: (lambda x: x if x and x['secret'] != old['secret'] else None)(link_of(p, 'invite-link', 'join')), 10, page=p)
    check('H4-AC7 invite-reset shows a new invite link /p/<id>#join=<secret>', new and new['id'] == pid, new)
    if not new:
        return
    S['invite'] = new
    st = storage(p)
    check('H4-AC7 the new invite secret is kept only where F4-AC2 keeps it (dccParty.v1.invite.<id>)',
          all(new['secret'] not in (v or '') or k == f'local:dccParty.v1.invite.{pid}' for k, v in st.items()), list(st))
    check('H4-AC7 the old secret appears nowhere on the page or in storage',
          old['secret'] not in p.content() and not any(old['secret'] in (v or '') for v in st.values()))
    C = new_ctx('C-links', probe=False)
    c = C.new_page()
    c.goto(S['base'] + '/favicon.svg')
    code = c.evaluate("""async ([id, s]) => (await fetch(`/api/parties/${id}/session`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'join', secret: s }) })).status""", [pid, old['secret']])
    check('H4-AC7 after the reset the old invite link no longer works', code in (401, 403), code)
    C.close()
    p.reload()
    T(p, 'board').first.wait_for(timeout=15000)
    wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
    check('H4-AC7 after a reload the GM link still never appears', '#gm=' not in p.content())


# ------------------------------------------------------------------ AC2 player and non-member
def t_player():
    pid, inv = need('pid', 'a party'), need('invite', 'the invite link')
    P = new_ctx('P-player', vp=(390, 800))
    pp = P.new_page()
    pp.goto(inv['url'])
    wait_for(lambda: T(pp, 'claim').count() > 0, 15, page=pp)
    check('H4 setup: a player joined by the invite link', T(pp, 'claim').count() > 0)
    S['P_state'] = P.storage_state()
    b = watch_ws(P.new_page())
    b.goto(f'{S["base"]}/b/{pid}')
    g = T(b, 'board-gm-only')
    wait_for(lambda: shown(g), 15, page=b)
    check('H4-AC2 a player opening /b/<id> sees board-gm-only', shown(g))
    hrefs = g.first.evaluate("(el) => [el, ...el.querySelectorAll('a')].map((a) => a.getAttribute && a.getAttribute('href')).filter(Boolean)") if g.count() else []
    check('H4-AC2 board-gm-only links to /p/<id>', any(h.rstrip('/').endswith(f'/p/{pid}') for h in hrefs), hrefs)
    b.wait_for_timeout(500)
    check('H4-AC2 B12 the player gets no GM panel (roster, members) and no roster card',
          box(b, 'roster').count() == 0 and box(b, 'members').count() == 0 and T(b, 'roster-card').count() == 0
          and 'roster' not in (hook(b, 'mounted') or []))
    check('H4-AC2 the player is shown no invite reset and no GM link', T(b, 'invite-reset').count() == 0 and '#gm=' not in b.content())
    if AXE:
        v = axe(b)
        check('H4-AC8 axe: the player\'s board-gm-only view has no violations (390 light)', not v, '; '.join(v)[:700])
    b.screenshot(path=f'{SHOTS}/player-board-390.png', full_page=True)
    P.close()
    N = new_ctx('N-stranger')
    n = N.new_page()
    n.goto(f'{S["base"]}/b/{pid}')
    so = T(n, 'signed-out')
    wait_for(lambda: shown(so), 15, page=n)
    check('H4-AC2 a device with no session for the party sees signed-out', shown(so))
    check('H4-AC2 ... and no panel or roster card', T(n, 'roster-card').count() == 0 and box(n, 'roster').count() == 0)
    N.close()


# ------------------------------------------------------------------ AC3 layout and storage
def t_layout():
    pid, A = need('pid', 'a party'), need('A', 'the GM context')
    gm = A.storage_state()
    for vp, cols in (((390, 800), 1), ((900, 900), 2), ((1200, 900), 2)):
        L = new_ctx(f'layout-{vp[0]}', vp=vp, state=gm)
        p = open_board(L, pid)
        bx = [b for b in boxes(p) if b['visible']]
        lefts = sorted({b['left'] for b in bx})
        if cols == 1:
            check(f'H4-AC3 B6 one column at {vp[0]} px (every panel box has the same left edge)',
                  len(bx) >= 3 and (max(lefts) - min(lefts) <= 2), lefts)
        else:
            check(f'H4-AC3 B6 more than one column at {vp[0]} px', len(bx) >= 3 and len(lefts) >= 2, lefts)
        ok, sw = no_sideways(p)
        check(f'H4-AC3 no sideways scroll at {vp[0]} px', ok, sw)
        small = small_targets(p)
        check(f'H4-AC8 B10 44 px targets on the board at {vp[0]} px', not small, small[:10])
        p.screenshot(path=f'{SHOTS}/layout-{vp[0]}.png', full_page=True)
        L.close()
    # collapse kept in localStorage dccBoard.v1.layout
    L = new_ctx('layout-collapse', state=gm)
    p = open_board(L, pid)
    keys0 = set(storage(p))
    btn = box(p, 'roster').locator('[data-testid="panel-collapse"]').first
    before = btn.get_attribute('aria-expanded')
    btn.click()
    p.wait_for_timeout(300)
    check('H4-AC3 B5 panel-collapse collapses the roster (aria-expanded false, cards hidden)',
          before == 'true' and btn.get_attribute('aria-expanded') == 'false'
          and not any(c.is_visible() for c in p.locator('[data-testid="roster-card"]').all()),
          (before, btn.get_attribute('aria-expanded')))
    raw = p.evaluate("() => localStorage.getItem('dccBoard.v1.layout')")
    check('H4-AC3 the layout is kept in localStorage dccBoard.v1.layout (JSON naming the roster)',
          raw is not None and (lambda: (json.loads(raw), 'roster' in raw))()[1], raw)
    names = [((c.get('rec') or {}).get('identity') or {}).get('name') for c in (state_of(p) or {}).get('crawlers', [])]
    secrets_ = [x['secret'] for x in (S.get('invite'), S.get('gmlink')) if x]
    check('H4-AC3 the layout key holds UI only: no crawler name, no secret, no game field',
          raw is not None and not any(n and n in raw for n in names) and not any(s in raw for s in secrets_)
          and not re.search(r'aiFavor|popularity|slotsLost|mana', raw), raw)
    p.reload()
    T(p, 'board').first.wait_for(timeout=15000)
    p.wait_for_timeout(1000)
    btn = box(p, 'roster').locator('[data-testid="panel-collapse"]').first
    check('H4-AC3 after a reload the roster is still collapsed',
          btn.get_attribute('aria-expanded') == 'false' and not any(c.is_visible() for c in p.locator('[data-testid="roster-card"]').all()))
    btn.click()
    p.wait_for_timeout(300)
    check('H4-AC3 expanding again shows the roster cards', btn.get_attribute('aria-expanded') == 'true'
          and wait_for(lambda: p.locator('[data-testid="roster-card"]').first.is_visible(), 5, page=p))
    new_keys = {k for k in set(storage(p)) - keys0 if k.startswith('local:')}
    check('H4-AC3 the board adds no localStorage key but dccBoard.v1.layout', new_keys <= {'local:dccBoard.v1.layout'}, new_keys)
    allk = {k for k in storage(p) if k.startswith('local:')}
    check('H4-AC3 no crawler or log data is kept on the device', not any(k.startswith(('local:dccTracker.v1.crawler.', 'local:dccTracker.v1.log.')) for k in allk), allk)
    L.close()


# ------------------------------------------------------------------ AC8 markup, axe, light/dark
def t_markup():
    p = need('pb', 'the GM board')
    r = send(p, {'type': 'import', 'codes': [make_hostile_code()]})
    check('H4-AC8 setup: the GM imports a crawler whose name holds markup (ctx.send import)', r.get('resolved'), r)
    ok = wait_for(lambda: card(p, 'Rex').count() == 1 and HOSTILE in txt(card(p, 'Rex')), 10, page=p)
    check('H4-AC8 a name with markup shows as text on its roster card', ok, txt(card(p, 'Rex'))[:200])
    check('H4-AC8 ... no element was made from it (no img[src=x], window.__xss unset)',
          p.evaluate('() => window.__xss === undefined && !document.querySelector(\'img[src="x"]\')'))
    q = S.get('qb')
    if q is not None:
        ok = wait_for(lambda: HOSTILE in txt(card(q, 'Rex')), 10, page=q)
        check('H4-AC8 ... and on the other device\'s board', ok)


def t_axe():
    pid, A = need('pid', 'a party'), need('A', 'the GM context')
    if not check('H4-AC8 axe-core available (vendor/node_modules/axe-core)', AXE):
        return
    gm = A.storage_state()
    bg = {}
    for vp in ((1200, 900), (390, 800)):
        for scheme in ('light', 'dark'):
            tag = f'{vp[0]}-{scheme}'
            # without the test panels: the board as users get it
            G = new_ctx(f'axe-{tag}', vp=vp, scheme=scheme, state=gm, probe=False)
            p = G.new_page()
            p.goto(f'{S["base"]}/b/{pid}')
            T(p, 'board').first.wait_for(timeout=15000)
            wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
            p.wait_for_timeout(300)
            v = axe(p)
            check(f'H4-AC8 axe: the GM board has no violations ({tag})', not v, '; '.join(v)[:700])
            small = small_targets(p)
            check(f'H4-AC8 B10 44 px targets ({tag})', not small, small[:10])
            bg[tag] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
            p.screenshot(path=f'{SHOTS}/axe-{tag}.png', full_page=True)
            G.close()
    check('H4-AC8 light and dark differ (body background)', bg.get('1200-light') != bg.get('1200-dark')
          and bg.get('390-light') != bg.get('390-dark'), bg)


# ------------------------------------------------------------------ AC4 leaving the page
def t_leave():
    p = need('pb', 'the GM board')
    n = hook(p, 'subscribers')
    check('H4-AC4 before leaving, subscribers() > 0', isinstance(n, int) and n > 0, n)
    p.evaluate("""() => { const rec = (ev) => { try { const b = window.__dccBoard;
        sessionStorage.setItem('h4.leave.' + ev, JSON.stringify({ subs: b.subscribers(), mounted: (b.mounted() || []).length })); }
        catch (e) { sessionStorage.setItem('h4.leave.' + ev, JSON.stringify({ error: String(e) })); } };
        addEventListener('pagehide', () => rec('pagehide')); }""")
    # Lead (11 Dec): no 'unload' listener here. Chromium refuses unload handlers by default and logs "Permissions
    # policy violation: unload is not allowed in this document", which N8 then counted against the board. pagehide
    # fires on every navigation away, so B4 is still checked in full.
    p.goto(S['base'] + '/builder/')
    got = p.evaluate("""() => ({ unmounts: JSON.parse(sessionStorage.getItem('h4.unmounts') || '{}'),
        pagehide: JSON.parse(sessionStorage.getItem('h4.leave.pagehide') || 'null'),
        unload: JSON.parse(sessionStorage.getItem('h4.leave.unload') || 'null') })""")
    um = got['unmounts']
    check('H4-AC4 leaving the page calls every unmount (the test panels that mounted)',
          all(um.get(i, 0) >= 1 for i in ('h4-probe', 'h4-default', 'h4-cb-throws')), um)
    recs = [r for r in (got['pagehide'], got['unload']) if r]
    check('H4-AC4 B4 after the unmounts, subscribers() is 0', any(r.get('subs') == 0 for r in recs), recs)


# ------------------------------------------------------------------ R1 panel sizes on the DM board (GM, 12 Dec 2026)
# SPEC Workstream R, R1-AC1..AC6 (readings RB1-RB7 in the docstring).
R1_BTNS_JS = """() => [...document.querySelectorAll('[data-testid="board-panel"]')].map((s) => {
    const h = s.querySelector('h2, h3, h4, [role="heading"]');
    const one = (t) => { const b = s.querySelector(`[data-testid="${t}"]`); if (!b) return null;
        const r = b.getBoundingClientRect(); const cs = getComputedStyle(b);
        return { inTools: !!b.closest('.bp-tools'), text: b.textContent.replace(/\\s+/g, ' ').trim(),
                 pressed: b.getAttribute('aria-pressed'), w: r.width, h: r.height, display: cs.display,
                 shown: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' }; };
    return { id: s.getAttribute('data-panel'), title: h ? h.textContent.trim() : '', size: s.getAttribute('data-size'),
             full: s.getAttribute('data-full'), wide: one('panel-wide'), fullBtn: one('panel-full') }; })"""


def r1_btns(p):
    return p.evaluate(R1_BTNS_JS)


def r1_btn(p, pid, tid):
    return box(p, pid).locator(f'[data-testid="{tid}"]').first


def r1_rect(loc):
    return loc.first.evaluate('(e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; }')


def r1_grid(p):
    return r1_rect(T(p, 'board-grid'))


def r1_spans(p, pid):
    g, s = r1_grid(p), r1_rect(box(p, pid))
    return abs(s['l'] - g['l']) <= 2 and abs(s['w'] - g['w']) <= 2, (round(s['l']), round(s['w']), round(g['l']), round(g['w']))


def r1_layout(p):
    raw = p.evaluate("() => localStorage.getItem('dccBoard.v1.layout')")
    try:
        return json.loads(raw) if raw else {}
    except Exception:  # noqa: BLE001
        return {'unreadable': raw}


def r1_sizes(p):
    v = r1_layout(p).get('sizes')
    return v if isinstance(v, dict) else {}


def r1_set_layout(p, value):
    if value is None:
        p.evaluate("() => localStorage.removeItem('dccBoard.v1.layout')")
    else:
        p.evaluate("(v) => localStorage.setItem('dccBoard.v1.layout', v)", json.dumps(value))


def r1_reload(p, probe=True):
    p.reload()
    T(p, 'board').first.wait_for(timeout=15000)
    if probe:
        wait_for(lambda: h4(p, 'H.ctx !== null && H.mounts["h4-probe"] >= 1'), 15, page=p)
    wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
    wait_for(lambda: box(p, 'combat').locator('.cb').count() > 0, 10, page=p)
    p.wait_for_timeout(300)
    F.arrange(p)  # ZF1-AC3: panel-up, -down, -wide and -full are drawn only while arranging (not kept across reloads)


def r1_size(p, w, h=900):
    p.set_viewport_size({'width': w, 'height': h})
    p.wait_for_timeout(300)


def r1_hscroll(p):
    v = p.evaluate('() => { const s = document.scrollingElement || document.documentElement; return [s.scrollWidth, s.clientWidth]; }')
    return v[0] <= v[1] + 1, v


def r1_mark_cb(p):
    return box(p, 'combat').locator('.cb').first.evaluate('(e) => { e.__r1mark = 1; return true; }') \
        if box(p, 'combat').locator('.cb').count() else False


def r1_cb_same(p):
    loc = box(p, 'combat').locator('.cb')
    return loc.count() == 1 and loc.first.evaluate('(e) => e.__r1mark === 1')


def r1_full_ids(p):
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid="board-panel"][data-full="true"]')]
        .map((s) => s.getAttribute('data-panel'))""")


def r1_body_full(p):
    return p.evaluate('() => document.body.classList.contains("board-full")')


def r1_active(p):
    return p.evaluate("""() => { const a = document.activeElement; const s = a && a.closest('[data-testid="board-panel"]');
        return a ? { tid: a.getAttribute('data-testid'), panel: s ? s.getAttribute('data-panel') : null } : null; }""")


def r1_click(p, pid, tid):
    """RB7: a DOM click, for a button another full screen panel may lie over."""
    r1_btn(p, pid, tid).evaluate('(e) => e.click()')
    p.wait_for_timeout(250)


def r1_cards_visible(p):
    return any(c.is_visible() for c in p.locator('[data-testid="roster-card"]').all())


def t_r1():
    pid, A = need('pid', 'a party'), need('A', 'the GM context')
    gm = A.storage_state()
    L = new_ctx('r1', vp=(1200, 900), state=gm)
    L.set_default_timeout(10000)
    p = open_board(L, pid)
    r1_set_layout(p, None)
    r1_reload(p)
    # ---- AC1: the buttons
    bt = r1_btns(p)
    check('R1-AC1 every board-panel has panel-wide and panel-full in its .bp-tools',
          bt and all(b['wide'] and b['fullBtn'] and b['wide']['inTools'] and b['fullBtn']['inTools'] for b in bt),
          [(b['id'], bool(b['wide']), bool(b['fullBtn'])) for b in bt])
    ok_txt = all(b['wide'] and b['fullBtn'] and (
        (b['size'] == 'wide' and b['wide']['text'].startswith('Narrow') and b['wide']['pressed'] == 'true')
        or (b['size'] != 'wide' and b['wide']['text'].startswith('Wide') and b['wide']['pressed'] == 'false')) for b in bt)
    check('R1-AC1 panel-wide reads "Wide" (aria-pressed false) on a normal panel and "Narrow" (true) on a wide one', ok_txt,
          [(b['id'], b['size'], b['wide'] and (b['wide']['text'], b['wide']['pressed'])) for b in bt])
    check('R1-AC1 panel-full reads "Full screen" with aria-pressed false',
          all(b['fullBtn'] and b['fullBtn']['text'].startswith('Full screen') and b['fullBtn']['pressed'] == 'false' for b in bt),
          [(b['id'], b['fullBtn'] and (b['fullBtn']['text'], b['fullBtn']['pressed'])) for b in bt])
    check('R1-AC1 RB1 panel-wide and panel-full each carry the panel title (visually hidden text)',
          all(b['wide'] and b['fullBtn'] and b['title'] and b['title'] in b['wide']['text'] and b['title'] in b['fullBtn']['text']
              for b in bt), [(b['id'], b['title'], b['wide'] and b['wide']['text']) for b in bt])
    check('R1-AC1 RB1 panel-wide and panel-full are at least 44 px at 1200 px',
          all(b['wide'] and b['fullBtn'] and min(b['wide']['w'], b['wide']['h'], b['fullBtn']['w'], b['fullBtn']['h']) >= 43.5
              for b in bt), [(b['id'], b['wide'] and (round(b['wide']['w']), round(b['wide']['h'])),
                              b['fullBtn'] and (round(b['fullBtn']['w']), round(b['fullBtn']['h']))) for b in bt])
    for w in (390, 899):
        r1_size(p, w, 800)
        bt = r1_btns(p)
        check(f'R1-AC1 RB1 at {w} px (one column) panel-wide is display none on every panel',
              bt and all(b['wide'] and not b['wide']['shown'] for b in bt) and all(
                  not r1_btn(p, b['id'], 'panel-wide').is_visible() for b in bt),
              [(b['id'], b['wide'] and b['wide']['display']) for b in bt])
        check(f'R1-AC1 at {w} px panel-full is shown and at least 44 px on every panel',
              bt and all(b['fullBtn'] and b['fullBtn']['shown'] and min(b['fullBtn']['w'], b['fullBtn']['h']) >= 43.5 for b in bt),
              [(b['id'], b['fullBtn'] and (round(b['fullBtn']['w']), round(b['fullBtn']['h']))) for b in bt])
    r1_size(p, 900)
    bt = r1_btns(p)
    check('R1-AC1 at 900 px panel-wide is shown on every panel', bt and all(b['wide'] and b['wide']['shown'] for b in bt),
          [(b['id'], b['wide'] and b['wide']['display']) for b in bt])

    # ---- AC3 and AC2: defaults, the combat panel wide, Wide on a normal panel
    r1_size(p, 1200)
    m0 = sorted(hook(p, 'mounted') or [])
    check('R1-AC2 a normal panel has no data-size (h4-probe, roster)',
          box(p, 'h4-probe').get_attribute('data-size') is None and box(p, 'roster').get_attribute('data-size') is None)
    g = r1_grid(p)
    check('R1-AC2 RB2 a normal panel at 1200 px is one cell (under 60% of the grid width)',
          r1_rect(box(p, 'h4-probe'))['w'] < 0.6 * g['w'], (r1_rect(box(p, 'h4-probe')), g))
    check('R1-AC3 the combat panel starts wide (data-size="wide", no layout stored)',
          box(p, 'combat').get_attribute('data-size') == 'wide', box(p, 'combat').get_attribute('data-size'))
    ok, d = r1_spans(p, 'combat')
    check('R1-AC2 RB2 the wide combat panel spans the whole grid row at 1200 px', ok, d)
    reg = p.evaluate("""() => { const out = {};
        try { DCCBoard.register({ id: 'r1-bad-size', title: 'Test bad size', size: 'huge', mount() { return () => {}; } }); out.bad = 'no error'; }
        catch (e) { out.bad = e instanceof TypeError ? 'TypeError' : String(e && e.name); }
        try { DCCBoard.register({ id: 'r1-normal', title: 'Test normal size', size: 'normal', order: 2001, mount(c) { c.textContent = 'Test normal panel'; return () => {}; } }); out.normal = 'ok'; }
        catch (e) { out.normal = String(e && e.message); }
        try { DCCBoard.register({ id: 'r1-wide', title: 'Test wide size', size: 'wide', order: 2002, mount(c) { c.textContent = 'Test wide panel'; return () => {}; } }); out.wide = 'ok'; }
        catch (e) { out.wide = String(e && e.message); }
        out.listed = DCCBoard.panels().map((x) => x.id).filter((i) => i.startsWith('r1-'));
        return out; }""")
    check('R1-AC3 a size other than wide or normal is a TypeError at register (and the panel is not registered)',
          reg['bad'] == 'TypeError' and 'r1-bad-size' not in reg['listed'], reg)
    check('R1-AC3 size "normal" and "wide" register', reg['normal'] == 'ok' and reg['wide'] == 'ok', reg)
    p.wait_for_timeout(300)
    check('R1-AC3 a panel registered with size "wide" starts wide; size "normal" does not',
          box(p, 'r1-wide').get_attribute('data-size') == 'wide' and box(p, 'r1-normal').get_attribute('data-size') is None,
          (box(p, 'r1-wide').get_attribute('data-size'), box(p, 'r1-normal').get_attribute('data-size')))
    r1_mark_cb(p)
    wb = r1_btn(p, 'h4-probe', 'panel-wide')
    wb.click()
    p.wait_for_timeout(300)
    check('R1-AC2 Wide sets data-size="wide" on the section', box(p, 'h4-probe').get_attribute('data-size') == 'wide',
          box(p, 'h4-probe').get_attribute('data-size'))
    check('R1-AC1 the pressed panel-wide reads "Narrow" with aria-pressed true',
          wb.get_attribute('aria-pressed') == 'true' and wb.inner_text().strip().startswith('Narrow'),
          (wb.get_attribute('aria-pressed'), wb.inner_text()))
    ok, d = r1_spans(p, 'h4-probe')
    check('R1-AC2 RB2 the wide panel spans every grid column at 1200 px (grid-column 1 / -1)', ok, d)
    check('R1-AC4 the choice is kept in dccBoard.v1.layout "sizes" ("h4-probe": "wide")',
          r1_sizes(p).get('h4-probe') == 'wide', r1_layout(p))
    check('R1-AC2 RB5 widening does not remount the panel (h4-probe mounted once, no unmount)',
          h4(p, 'H.mounts["h4-probe"]') == 1 and not h4(p, 'H.unmounts["h4-probe"]')
          and sorted(hook(p, 'mounted') or []) == sorted(m0 + ['r1-normal', 'r1-wide']),
          (h4(p, 'H.mounts'), h4(p, 'H.unmounts'), hook(p, 'mounted')))
    r1_size(p, 1680, 1000)
    ok, d = r1_spans(p, 'h4-probe')
    check('R1-AC2 RB2 the wide panel spans every grid column at 1680 px', ok, d)
    ok, d = r1_spans(p, 'combat')
    check('R1-AC2 RB2 the wide combat panel spans every grid column at 1680 px', ok, d)
    g = r1_grid(p)
    check('R1-AC2 RB2 a normal panel at 1680 px is one cell (under 40% of the grid width)',
          r1_rect(box(p, 'roster'))['w'] < 0.4 * g['w'], (r1_rect(box(p, 'roster')), g))
    r1_size(p, 390, 800)
    ws = {b['id']: round(r1_rect(box(p, b['id']))['w']) for b in r1_btns(p)}
    check('R1-AC2 below 900 px a wide panel is as wide as the others (nothing changes)',
          ws and max(ws.values()) - min(ws.values()) <= 2, ws)
    r1_size(p, 1200)
    r1_reload(p)
    check('R1-AC4 after a reload the panel is still wide', box(p, 'h4-probe').get_attribute('data-size') == 'wide'
          and r1_spans(p, 'h4-probe')[0], box(p, 'h4-probe').get_attribute('data-size'))
    check('R1-AC4 ... and the combat panel still wide by default', box(p, 'combat').get_attribute('data-size') == 'wide')
    r1_mark_cb(p)
    wb = r1_btn(p, 'h4-probe', 'panel-wide')
    wb.click()
    p.wait_for_timeout(300)
    check('R1-AC2 Narrow removes data-size', box(p, 'h4-probe').get_attribute('data-size') is None
          and wb.get_attribute('aria-pressed') == 'false' and wb.inner_text().strip().startswith('Wide'),
          (box(p, 'h4-probe').get_attribute('data-size'), wb.get_attribute('aria-pressed'), wb.inner_text()))
    check('R1-AC4 RB3 narrowing a normal panel stores "normal" or drops its entry',
          r1_sizes(p).get('h4-probe') in (None, 'normal'), r1_layout(p))
    check('R1-AC2 RB5 narrowing does not remount the panel', h4(p, 'H.mounts["h4-probe"]') == 1
          and not h4(p, 'H.unmounts["h4-probe"]'), (h4(p, 'H.mounts'), h4(p, 'H.unmounts')))
    # the GM overrides the combat panel's default
    cw = r1_btn(p, 'combat', 'panel-wide')
    cw.click()
    p.wait_for_timeout(300)
    check('R1-AC4 the GM can narrow the combat panel (no data-size, panel-wide "Wide", aria-pressed false)',
          box(p, 'combat').get_attribute('data-size') is None and cw.get_attribute('aria-pressed') == 'false',
          (box(p, 'combat').get_attribute('data-size'), cw.get_attribute('aria-pressed')))
    check('R1-AC4 RB3 the override is stored ("combat": "normal")', r1_sizes(p).get('combat') == 'normal', r1_layout(p))
    check('R1-AC2 RB5 narrowing the combat panel keeps its mount (same .cb element)', r1_cb_same(p))
    r1_reload(p)
    check('R1-AC4 after a reload the combat panel stays narrow (the GM override beats the default)',
          box(p, 'combat').get_attribute('data-size') is None and r1_rect(box(p, 'combat'))['w'] < 0.6 * r1_grid(p)['w'],
          box(p, 'combat').get_attribute('data-size'))
    r1_btn(p, 'combat', 'panel-wide').click()
    p.wait_for_timeout(300)
    r1_reload(p)
    check('R1-AC4 widening it again is kept too', box(p, 'combat').get_attribute('data-size') == 'wide', r1_layout(p))
    # other values ignored, old values still read
    r1_set_layout(p, {'order': [], 'collapsed': [], 'sizes': {'h4-probe': 'huge', 'roster': 'wide', 'Bad Id!': 'wide', 'members': 7}})
    n_err = len(ERRORS)
    r1_reload(p)
    check('R1-AC4 "sizes" values other than wide/normal are ignored; a valid one is applied',
          box(p, 'h4-probe').get_attribute('data-size') is None and box(p, 'members').get_attribute('data-size') is None
          and box(p, 'roster').get_attribute('data-size') == 'wide' and len(ERRORS) == n_err,
          ([box(p, i).get_attribute('data-size') for i in ('h4-probe', 'members', 'roster')], ERRORS[n_err:]))
    r1_set_layout(p, {'order': [], 'collapsed': ['roster']})
    r1_reload(p)
    check('R1-AC4 an old value without "sizes" still reads (roster collapsed, combat wide by default)',
          box(p, 'roster').locator('[data-testid="panel-collapse"]').first.get_attribute('aria-expanded') == 'false'
          and box(p, 'combat').get_attribute('data-size') == 'wide' and box(p, 'roster').get_attribute('data-size') is None,
          r1_layout(p))
    r1_set_layout(p, None)
    r1_reload(p)

    # ---- AC5: full screen
    m0 = sorted(hook(p, 'mounted') or [])
    fb = r1_btn(p, 'roster', 'panel-full')
    fb.click()
    p.wait_for_timeout(300)
    sec = box(p, 'roster')
    check('R1-AC5 Full screen sets data-full="true" and body.board-full',
          sec.get_attribute('data-full') == 'true' and r1_body_full(p), (sec.get_attribute('data-full'), r1_body_full(p)))
    check('R1-AC1 the pressed panel-full reads "Exit full screen" with aria-pressed true',
          fb.get_attribute('aria-pressed') == 'true' and fb.inner_text().strip().startswith('Exit full screen'),
          (fb.get_attribute('aria-pressed'), fb.inner_text()))
    r = r1_rect(sec)
    check('R1-AC5 RB4 the full screen panel covers the window (its box is the viewport)',
          abs(r['l']) <= 2 and abs(r['t']) <= 2 and abs(r['w'] - 1200) <= 2 and abs(r['h'] - 900) <= 2, r)
    check('R1-AC5 RB4 it lies above the page header (the top middle of the window is the panel)',
          p.evaluate("""() => { const e = document.elementFromPoint(innerWidth / 2, 4);
              return !!(e && e.closest('[data-testid="board-panel"][data-panel="roster"]')); }"""))
    check('R1-AC5 RB4 the page behind does not scroll (body or html overflow hidden)',
          p.evaluate("""() => [document.body, document.documentElement].some((e) => { const c = getComputedStyle(e);
              return /hidden|clip/.test(c.overflowY) || /hidden|clip/.test(c.overflow); })"""))
    hid = {t: r1_btn(p, 'roster', t).is_visible() for t in ('panel-up', 'panel-down', 'panel-collapse', 'panel-wide')}
    check('R1-AC5 in full screen panel-up, panel-down, panel-collapse and panel-wide are hidden', not any(hid.values()), hid)
    check('R1-AC5 ... and panel-full is shown', fb.is_visible())
    ok, sw = r1_hscroll(p)
    check('R1-AC6 RB6 no sideways scroll at 1200 px with a panel full screen', ok, sw)
    r1_click(p, 'h4-probe', 'panel-full')
    check('R1-AC5 RB7 at most one full screen panel: turning on another turns the first off',
          r1_full_ids(p) == ['h4-probe'] and r1_btn(p, 'roster', 'panel-full').get_attribute('aria-pressed') == 'false',
          r1_full_ids(p))
    p.keyboard.press('Escape')
    p.wait_for_timeout(300)
    check('R1-AC5 Escape ends full screen (no data-full, no body.board-full)', r1_full_ids(p) == [] and not r1_body_full(p),
          (r1_full_ids(p), r1_body_full(p)))
    a = r1_active(p)
    check('R1-AC5 after Escape focus is back on that panel\'s panel-full', a == {'tid': 'panel-full', 'panel': 'h4-probe'}, a)
    check('R1-AC5 ... whose aria-pressed is false again', r1_btn(p, 'h4-probe', 'panel-full').get_attribute('aria-pressed') == 'false')
    fb.click()
    p.wait_for_timeout(300)
    fb.click()
    p.wait_for_timeout(300)
    a = r1_active(p)
    check('R1-AC5 "Exit full screen" ends it and focus stays on that panel\'s panel-full',
          r1_full_ids(p) == [] and not r1_body_full(p) and fb.get_attribute('aria-pressed') == 'false'
          and a == {'tid': 'panel-full', 'panel': 'roster'}, (r1_full_ids(p), a))
    # a collapsed panel opened full screen
    col = r1_btn(p, 'roster', 'panel-collapse')
    col.click()
    p.wait_for_timeout(300)
    was_hidden = not r1_cards_visible(p)
    fb.click()
    p.wait_for_timeout(300)
    check('R1-AC5 a collapsed panel opened full screen shows its body', was_hidden and r1_cards_visible(p),
          (was_hidden, r1_cards_visible(p)))
    p.keyboard.press('Escape')
    p.wait_for_timeout(300)
    check('R1-AC5 ... and is collapsed again after', col.get_attribute('aria-expanded') == 'false' and not r1_cards_visible(p),
          col.get_attribute('aria-expanded'))
    col.click()
    p.wait_for_timeout(300)
    # the combat panel full screen keeps its mount
    r1_mark_cb(p)
    r1_btn(p, 'combat', 'panel-full').click()
    p.wait_for_timeout(300)
    r = r1_rect(box(p, 'combat'))
    check('R1-AC5 the combat panel full screen covers the window', abs(r['w'] - 1200) <= 2 and abs(r['h'] - 900) <= 2, r)
    check('R1-AC5 RB5 full screen keeps the combat panel mounted (same .cb element)', r1_cb_same(p))
    p.keyboard.press('Escape')
    p.wait_for_timeout(300)
    check('R1-AC5 RB5 after full screen the combat panel is still the same mount, and back to wide',
          r1_cb_same(p) and box(p, 'combat').get_attribute('data-size') == 'wide')
    check('R1-AC5 RB5 full screen did not remount any panel', h4(p, 'H.mounts["h4-probe"]') == 1
          and not h4(p, 'H.unmounts["h4-probe"]') and sorted(hook(p, 'mounted') or []) == m0,
          (h4(p, 'H.mounts'), hook(p, 'mounted')))
    fb.click()
    p.wait_for_timeout(300)
    r1_reload(p)
    check('R1-AC5 full screen is not kept across a reload', r1_full_ids(p) == [] and not r1_body_full(p), r1_full_ids(p))

    # ---- AC6: no sideways scroll, normal / wide / full
    ids = [b['id'] for b in r1_btns(p)]
    for w in (390, 900, 1200, 1680):
        r1_size(p, w, 800)
        for mode in ('normal', 'wide', 'full'):
            if mode == 'normal':
                r1_set_layout(p, {'order': [], 'collapsed': [], 'sizes': {i: 'normal' for i in ids}})
            elif mode == 'wide':
                r1_set_layout(p, {'order': [], 'collapsed': [], 'sizes': {i: 'wide' for i in ids}})
            r1_reload(p)
            if mode == 'full':
                r1_btn(p, 'roster', 'panel-full').click()
                p.wait_for_timeout(300)
            ok, sw = r1_hscroll(p)
            check(f'R1-AC6 RB6 no sideways scroll at {w} px ({mode})', ok and (mode != 'full' or r1_full_ids(p) == ['roster']),
                  (sw, r1_full_ids(p)))
            if mode == 'full':
                p.screenshot(path=f'{SHOTS}/r1-full-{w}.png')
                p.keyboard.press('Escape')
    r1_set_layout(p, None)
    L.close()

    # ---- AC6: axe in light and dark (the board as users get it), wide and full screen
    if not AXE:
        check('R1-AC6 axe-core available', False)
        return
    for scheme in ('light', 'dark'):
        G = new_ctx(f'r1-axe-{scheme}', vp=(1200, 900), scheme=scheme, state=gm, probe=False)
        g = G.new_page()
        g.goto(f'{S["base"]}/b/{pid}')
        T(g, 'board').first.wait_for(timeout=15000)
        r1_set_layout(g, {'order': [], 'collapsed': [], 'sizes': {'roster': 'wide'}})
        r1_reload(g, probe=False)
        v = axe(g)
        check(f'R1-AC6 axe: the board with wide panels has no violations ({scheme})', not v, '; '.join(v)[:700])
        r1_btn(g, 'roster', 'panel-full').click()
        g.wait_for_timeout(300)
        v = axe(g)
        check(f'R1-AC6 axe: the board with a panel full screen has no violations ({scheme})',
              not v and r1_full_ids(g) == ['roster'], ('; '.join(v)[:700], r1_full_ids(g)))
        g.screenshot(path=f'{SHOTS}/r1-axe-full-{scheme}.png')
        G.close()


# ------------------------------------------------------------------ R2 on the board: the fight layout in a wide and full panel
R2_MON = {'v': 1, 'name': 'Pewter Moth', 'where': 'Test Hall', 'kind': 'mob', 'size': 2, 'type': 'Construct',
          'level': 1, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
          'evade': {'n': 8, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
          'stats': {'STR': 1, 'INT': 1, 'CON': 1, 'DEX': 2, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
          'attacks': [{'name': 'Flutter', 'hit': {'n': 3, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Slashing',
                       'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
          'special': [], 'loot': 'Pewter dust'}

R2_REGIONS_JS = """(scope) => { const root = document.querySelector(scope); if (!root) return null;
    const cb = root.querySelector('.cb'); let width = null, ctype = null;
    if (cb) { const cs = getComputedStyle(cb); ctype = cs.containerType;
        width = cb.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0); }
    const names = ['fight-head', 'fight-mobs', 'fight-detail', 'fight-crawlers'];
    const els = {}; const out = { width, ctype, rects: {}, order: [] };
    names.forEach((n) => { const e = root.querySelector(`[data-testid="${n}"]`); if (e) { els[n] = e;
        const r = e.getBoundingClientRect(); out.rects[n] = { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; } });
    out.order = Object.keys(els).sort((a, b) => (els[a].compareDocumentPosition(els[b]) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
    return out; }"""


def r2_band(width):
    return None if width is None else ('stacked' if width < 700 else 'two' if width < 1100 else 'three')


def r2_layout(g):
    """RB8: 'stacked', 'two' or 'three' from the region boxes (None when it matches none)."""
    if not g:
        return None
    r = g['rects']
    m, d, c = r.get('fight-mobs'), r.get('fight-detail'), r.get('fight-crawlers')
    if not (m and d and c):
        return None
    if m['b'] <= d['t'] + 2 and d['b'] <= c['t'] + 2 and abs(m['l'] - d['l']) <= 4 and abs(m['l'] - c['l']) <= 4:
        return 'stacked'
    if d['l'] >= m['r'] - 2 and c['t'] >= m['b'] - 2 and abs(c['l'] - m['l']) <= 4 and d['t'] < m['b']:
        return 'two'
    if m['r'] <= d['l'] + 2 and d['r'] <= c['l'] + 2 and d['t'] < m['b'] and c['t'] < m['b']:
        return 'three'
    return None


def r2_end_board(g, cb):
    """End the board's fight (R2 of test_combat: a confirm button may follow combat-end)."""
    if r1_full_ids(g):
        g.keyboard.press('Escape')
    if cb.locator('[data-testid="mob-row"]').count() == 0:
        return
    T(g, 'combat-end').first.click()
    g.wait_for_timeout(300)
    if cb.locator('[data-testid="mob-row"]').count():
        b = cb.locator('button').filter(has_text=re.compile(r'^\s*(End|Yes)', re.I))
        for i in range(b.count()):
            if b.nth(i).get_attribute('data-testid') != 'combat-end' and b.nth(i).is_visible():
                b.nth(i).click()
                break
    check('R2 the board fight ends (combat-end)', wait_for(lambda: cb.locator('[data-testid="mob-row"]').count() == 0, 5, page=g))


def t_r2_board():
    pid, A = need('pid', 'a party'), need('A', 'the GM context')
    G = new_ctx('r2-board', vp=(1680, 1000), state=A.storage_state(), probe=False)
    G.set_default_timeout(10000)
    g = watch_ws(G.new_page())
    g.goto(f'{S["base"]}/b/{pid}')
    T(g, 'board').first.wait_for(timeout=15000)
    r1_set_layout(g, None)
    made = g.evaluate("""async (mon) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); return !!(a && a.ok); }""", R2_MON)
    check('R2 setup: an invented monster is put in the device library', made, made)
    r1_reload(g, probe=False)
    cb = box(g, 'combat')
    opt = cb.locator('[data-testid="combat-monster"] option').filter(has_text='Pewter Moth')
    wait_for(lambda: opt.count() >= 1, 10, page=g)
    enc = cb.locator('[data-testid="combat-encounter"]')
    if enc.count() and enc.first.evaluate('(e) => [...e.options].some((o) => o.value === "")'):
        enc.first.select_option('')
    cb.locator('[data-testid="combat-monster"]').first.select_option(opt.first.get_attribute('value'))
    cb.locator('[data-testid="combat-count"]').first.fill('2')
    T(g, 'combat-start-btn').first.click()
    ok = wait_for(lambda: cb.locator('[data-testid="mob-row"]').count() == 2, 10, page=g)
    if not check('R2 setup: a fight with 2 mobs runs on the board', ok, txt(cb)[:300]):
        G.close()
        return
    try:
        scope = '[data-testid="board-panel"][data-panel="combat"]'
        for label, w, h, full, wide in (('wide at 1680', 1680, 1000, False, True), ('narrow at 1680', 1680, 1000, False, False),
                                        ('full screen at 1200', 1200, 900, True, True), ('full screen at 1680', 1680, 1000, True, True)):
            r1_size(g, w, h)
            for want_on, tid in (((cb.get_attribute('data-size') == 'wide') != wide, 'panel-wide'), (full, 'panel-full')):
                if not want_on:
                    continue
                if not check(f'R2-AC1 board ({label}): the combat panel has {tid} (R1)',
                             box(g, 'combat').locator(f'[data-testid="{tid}"]').count() == 1):
                    continue
                r1_btn(g, 'combat', tid).click()
                g.wait_for_timeout(400)
            reg = g.evaluate(R2_REGIONS_JS, scope)
            got, want = r2_layout(reg), r2_band(reg and reg['width'])
            check(f'R2-AC1 board ({label}): fight-mobs, fight-detail and fight-crawlers in this DOM order',
                  reg and [n for n in reg['order'] if n != 'fight-head'] == ['fight-mobs', 'fight-detail', 'fight-crawlers'],
                  reg and reg['order'])
            check(f'R2-AC1 RB8 board ({label}): the layout follows the board\'s own width (<700 stacked, <1100 two, else three)',
                  got is not None and got == want, (got, want, reg))
            if label == 'wide at 1680':
                check('R2-AC1 RB8 the wide combat panel at 1680 px is three columns (mobs | detail | crawlers)', got == 'three', (got, reg))
            if label == 'narrow at 1680':
                check('R2-AC1 RB8 the narrow combat panel at 1680 px (one cell) stacks: no viewport query decides the layout',
                      got == 'stacked', (got, reg))
            if full:
                check(f'R2-AC1 board ({label}): the full screen combat panel lays out in three columns', got == 'three', (got, reg))
            ok, sw = r1_hscroll(g)
            check(f'R2-AC1 R1-AC6 board ({label}): no sideways scroll', ok, sw)
            g.screenshot(path=f'{SHOTS}/r2-board-{re.sub(r"[^a-z0-9]+", "-", label)}.png')
            if full and r1_full_ids(g):
                g.keyboard.press('Escape')
                g.wait_for_timeout(300)
    finally:
        r2_end_board(g, cb)
    G.close()


# ------------------------------------------------------------------ main
def main():
    print('# test_board.py (SPEC H4) against wrangler dev, demo config', flush=True)
    v8cov.reset()
    if not check('H4 dist/site/board/index.html is built (node build.mjs)', os.path.isfile(SITE + '/board/index.html'), SITE):
        return finish()
    server = Server()
    atexit.register(server.cleanup)
    try:
        server.start()
    except Exception as e:  # noqa: BLE001
        check('H4 wrangler dev starts with the demo config', False, e)
        server.cleanup()
        return finish()
    S['base'] = server.base
    print(f'# server {server.base}', flush=True)
    try:
        section('H4-AC8 headers', t_headers)
        with sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('H4 setup', t_setup)
            if 'pid' in S:
                section('H4-AC2 mount', t_mount)
                if 'pb' in S:
                    section('H4-AC4 contract', t_contract)
                    section('H4-AC5 errors', t_errors)
                    section('H4-AC6 roster', t_roster)
                    section('H4-AC7 members', t_members)
                    section('INT-2 Phase 4 panels', t_p4)
                    section('H8 party floor', t_floor)
                    section('INT-4 combat and kit on the board', t_final)
                    section('H4-AC8 markup', t_markup)
                section('H4-AC2 player', t_player)
                section('H4-AC3 layout', t_layout)
                section('H4-AC8 axe', t_axe)
                section('R1 panel sizes', t_r1)
                section('R2 board fight layout', t_r2_board)
                if 'pb' in S:
                    section('H4-AC4 leave', t_leave)
            try:
                S['browser'].close()
            except Exception:  # noqa: BLE001
                pass
        check('H4-AC8 F1-AC2 zero CSP violations during the whole run', not CSP_VIOLATIONS, CSP_VIOLATIONS[:10])
        check('H4-AC8 F1-AC4 nothing requested from another origin', not OUTSIDE, sorted(set(OUTSIDE))[:10])
        check('H4 N8 zero console errors (B11)', not ERRORS, '\n'.join(ERRORS[:20]))
    finally:
        server.cleanup()
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_board.json', 'w') as f:
        json.dump({'suite': 'test_board', 'passed': passed, 'failed': failed, 'metrics': METRICS}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
