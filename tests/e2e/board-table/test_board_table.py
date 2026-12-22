#!/usr/bin/env python3
"""Browser tests for table parties (SPEC H2) and the table half of the DM board's members panel (SPEC H4-AC7, the
table parts of H4-AC2/AC6/AC8), against `wrangler dev` running the table app locally with a test Access setup.

Usage: node build.mjs && python3 tests/e2e/board-table/test_board_table.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Env:   DCC_TABLE_PORT (default: a free port)    DCC_TABLE_KEEP=1 keeps the temporary folder (state, logs, .dev.vars)
Writes reports/test_board_table.json ({"suite","passed","failed","metrics"}), reports/board-table-wrangler.log and
screenshots in reports/board-table-shots/. Chromium V8 coverage of the page scripts goes to
reports/v8cov/test_board_table-<pid>.json (tests/support/v8cov.py); tests/support/page_coverage.py merges it with the
other suites (the H coverage table gates src/board/*.js and src/board/panels/*.js at 80%: this suite is the one that
runs the table half of src/board/panels/members.js). Every check id starts with the AC id it covers. Exit 1 if any
check failed.

The server (SPEC H "H coverage and tests": "The test Access setup (a local key pair and ACCESS_* pointing at a local
key server) lives only in test configs and is never in wrangler/*.json"):
  wrangler dev -c tests/e2e/board-table/wrangler.test.json --local, whose entry (access-entry.mjs) is the real Worker
  plus a test-only answer for https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs (access-fetch.mjs). The key pair is
  made for the run by access-keys.mjs; the public key set and GM_EMAILS go into a .dev.vars in a temporary folder
  outside the repository; ORIGIN is set with --var to the local address. The local D1 gets the repository's
  migrations first (wrangler d1 migrations apply DB --local, same --persist-to).

Readings (where the spec leaves a detail open; listed in the H2 test report):
BT1 Access: each browser context sends `Cf-Access-Jwt-Assertion` for its email on every request, page loads,
    fetches and the WebSocket upgrade included (Playwright extra_http_headers), as Access does at the edge.
BT2 The GM starts the party from the table home's "New party" and lands on /b/<id> (test_table_home's 201 case).
BT3 The member list (member-list) is read when the panel mounts and after each of its own changes; a join made on
    another device shows after the board is reloaded (the suite reloads before checking).
BT4 member-row carries data-email; its text holds the email and the role; the owner's row has no member-remove.
BT5 `assign` is a <select> per crawler (data-id = crawler id); the option for a member has the email as its value or
    its label; `Nobody` has value ''. Choosing one sends op assign { cid, email } (seen in the page's WebSocket
    frames).
BT6 roster-player on the GM board shows the member's email for an assigned crawler and stops showing it after an
    unassign or a removal.
BT7 A removed member's open tracker page shows `signed-out` (close 4001, TRACKER-UI); reopening the party it sees
    `signed-out` on the board (H4 table rule) and on the tracker (/me answers 404; lead, wave 2 decision 7).
BT8 An assigned member opening /p/<id> lands on its crawler (H5-AC4): that party-row has aria-current="true" and
    party-role says Player.
BT9 "44 px targets", axe-core, CSP and console rules as in tests/e2e/board/test_board.py (B10, B11).

H5 (joining, BL-1): sections t_h5_join and t_h5_state, on a party of their own, with the helpers, pinned testids
(join-screen, join-claim, join-import, join-import-go, join-msg) and readings J1-J7 in tests/support/h5_join.py.
"""
import sys, os, re, json, time, signal, socket, shutil, tempfile, subprocess, traceback
import urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import CSP_INIT  # noqa: E402
import v8cov  # noqa: E402
import zf_board as ZF  # noqa: E402  (spec ZF: the extra presses)
import h5_join as H5  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/board-table-shots'
os.makedirs(SHOTS, exist_ok=True)
CONFIG = os.path.relpath(os.path.join(HERE, 'wrangler.test.json'), ROOT)
TEAM = 'dcc-test.cloudflareaccess.com'
AUD = '0f' * 32
ID_RE = r'[0-9a-f]{64}'
GM = 'gm@example.test'
ANN = 'ann@example.test'     # joins by the invite link; assigned Dana
BO = 'bo@example.test'       # added by email; assigned Marcus, then removed
CY = 'cy@example.test'       # added, used for the add/remove round trip
STRANGER = 'stranger@example.test'
DEE = 'dee@example.test'     # H5: added by email, no crawler: the join screen, claims Sam
EVE = 'eve@example.test'     # H5: joins by the invite link, imports a DCT1. code
FAY = 'fay@example.test'     # H5: added by email and assigned Marcus before she ever opens the party
GUS = 'gus@example.test'     # T2: added by email to the H5 party, no crawler; opens ?crawler=mine, then claims Dana
EMAILS = [GM, ANN, BO, CY, STRANGER, DEE, EVE, FAY, GUS]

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


# ------------------------------------------------------------------ the server (wrangler dev, table test config)
def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


def make_keys():
    out = subprocess.run(['node', os.path.join(HERE, 'access-keys.mjs'), TEAM, AUD, str(6 * 3600), *EMAILS],
                         capture_output=True, text=True, check=True, timeout=60).stdout
    return json.loads(out)


class Server:
    """wrangler dev with the table test config; the key set and GM_EMAILS in a .dev.vars outside the repository."""

    def __init__(self, keys):
        self.tmp = tempfile.mkdtemp(prefix='dcc-board-table-')
        self.port = int(os.environ.get('DCC_TABLE_PORT') or free_port())
        self.inspector = free_port()
        self.base = f'http://localhost:{self.port}'
        self.state = os.path.join(self.tmp, 'state')
        self.vars = os.path.join(self.tmp, '.dev.vars')
        with open(self.vars, 'w') as f:
            f.write(f'GM_EMAILS={GM}\n')
            f.write(f"TEST_ACCESS_JWKS='{keys['jwks']}'\n")
        os.chmod(self.vars, 0o600)
        self.proc = None
        self.migrated = False
        self.log = open(REPORTS + '/board-table-wrangler.log', 'w')

    def wrangler(self):
        wr = os.path.join(ROOT, 'node_modules', '.bin', 'wrangler')
        return [wr] if os.path.exists(wr) else ['npx', 'wrangler']

    def env(self):
        return {**os.environ, 'WRANGLER_SEND_METRICS': 'false', 'NO_COLOR': '1', 'CI': '1'}

    def migrate(self):
        cmd = self.wrangler() + ['d1', 'migrations', 'apply', 'DB', '--local', '-c', CONFIG, '--persist-to', self.state]
        self.log.write(f'\n== migrate: {" ".join(cmd)}\n')
        self.log.flush()
        r = subprocess.run(cmd, cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT, env=self.env(), timeout=180)
        if r.returncode != 0:
            raise RuntimeError(f'wrangler d1 migrations apply exited {r.returncode} (see reports/board-table-wrangler.log)')
        self.migrated = True

    def cmd(self):
        return self.wrangler() + ['dev', '-c', CONFIG, '--local', '--port', str(self.port),
                                  '--local-upstream', f'localhost:{self.port}', '--var', f'ORIGIN:{self.base}',
                                  '--persist-to', self.state, '--env-file', self.vars,
                                  '--inspector-port', str(self.inspector), '--show-interactive-dev-session=false']

    def start(self, timeout=90):
        if not self.migrated:
            self.migrate()
        self.log.write(f'\n== start {time.strftime("%H:%M:%S")}: {" ".join(self.cmd())}\n')
        self.log.flush()
        self.proc = subprocess.Popen(self.cmd(), cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT, env=self.env(),
                                     start_new_session=True)
        end = time.time() + timeout
        while time.time() < end:
            if self.proc.poll() is not None:
                raise RuntimeError(f'wrangler dev exited with {self.proc.returncode} (see reports/board-table-wrangler.log)')
            try:
                urllib.request.urlopen(self.base + '/favicon.svg', timeout=2)
                return True
            except urllib.error.HTTPError:
                return True  # 403 without a token: the Worker is up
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
        if not os.environ.get('DCC_TABLE_KEEP'):
            shutil.rmtree(self.tmp, ignore_errors=True)


# ------------------------------------------------------------------ browser contexts
NOISE = re.compile(r'Failed to load resource|net::ERR_|WebSocket connection to .* failed', re.I)


def new_ctx(email, vp=(1200, 900), scheme='light'):
    """A context signed in as `email` (BT1), limited to the local server, recording CSP violations and errors."""
    browser, base = need('browser', 'the browser'), need('base', 'the server')
    tag = f'{email.split("@")[0]}@{vp[0]}-{scheme}'
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme,
                              extra_http_headers={'Cf-Access-Jwt-Assertion': S['tokens'][email]})
    ctx.expose_binding('__dccCspViolation', lambda source, v: CSP_VIOLATIONS.append(f'{tag}: {v}'))
    ctx.add_init_script(CSP_INIT)

    def guard(r):
        u = r.request.url
        if u == base or u.startswith(base + '/') or u.startswith(('data:', 'blob:', 'about:')):
            r.continue_()
        else:
            OUTSIDE.append(u)
            r.abort()
    ctx.route('**/*', guard)
    v8cov.track(ctx)

    def on_page(p):
        p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
        p.on('console', lambda m: (m.type == 'error' and not NOISE.search(m.text)) and ERRORS.append(f'{tag} console: {m.text}'))
        p.on('dialog', lambda d: d.accept())
    ctx.on('page', on_page)
    return ctx


def watch_ws(p):
    """Record the page's WebSocket frames: p.frames_in (parsed server frames), p.frames_out (client frames)."""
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


def enabled(loc):
    return loc.count() > 0 and any(loc.nth(i).is_enabled() and loc.nth(i).get_attribute('aria-disabled') != 'true'
                                   for i in range(loc.count()))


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


def ops_sent(p, since=0, typ=None):
    return [f['op'] for f in p.frames_out[since:] if isinstance(f, dict) and f.get('type') == 'op'
            and (typ is None or (f.get('op') or {}).get('type') == typ)]


def invite_of(p):
    """The invite link shown in invite-link (value, href or text), or None."""
    loc = T(p, 'invite-link')
    if loc.count() == 0:
        return None
    text = loc.first.evaluate("""(el) => { const out = []; const add = (v) => { if (v) out.push(String(v)); };
        const each = (e) => { add(e.value); add(e.getAttribute && e.getAttribute('href')); add(e.textContent); };
        each(el); el.querySelectorAll('input, textarea, a, output, code, span, div').forEach(each); return out.join('\\n'); }""")
    m = re.search(r'https?://[^\s"\'<>#]+/p/(' + ID_RE + r')#join=([A-Za-z0-9_-]+)', text or '')
    return {'url': m.group(0), 'id': m.group(1), 'secret': m.group(2)} if m else None


def box(p, pid):
    return p.locator(f'[data-testid="board-panel"][data-panel="{pid}"]')


def hook(p, name):
    return p.evaluate("""(n) => { const b = window.__dccBoard; if (!b || typeof b[n] !== 'function') return null;
        const v = b[n](); if (Array.isArray(v)) return v.map((x) => typeof x === 'string' ? x : (x && x.id)); return v; }""", name)


def member_rows(p):
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid="member-row"]')].map((r) => ({
        email: r.getAttribute('data-email'), text: r.textContent.replace(/\\s+/g, ' ').trim(),
        remove: !!r.querySelector('[data-testid="member-remove"]') }))""")


def row_for(p, email):
    return next((r for r in member_rows(p) if r['email'] == email), None)


def card(p, name):
    # ZB4-AC3: whole words, so 'Sam' doesn't match every card's "Sample" chip
    return p.locator('[data-testid="roster-card"]').filter(has_text=re.compile(r'\b' + re.escape(name) + r'\b'))


def crawler_ids(p):
    return p.evaluate("""() => Object.fromEntries([...document.querySelectorAll('[data-testid="roster-card"]')].map((c) => {
        const n = c.querySelector('[data-testid="roster-name"]'); return [(n ? n.textContent : c.textContent).trim().split(/\\s+/)[0], c.getAttribute('data-id')]; }))""")


def assign_select(p, cid):
    return p.locator(f'[data-testid="assign"][data-id="{cid}"]')


def choose(p, cid, email):
    """BT5: pick the option for `email` ('' = Nobody) in the crawler's assign select."""
    sel = assign_select(p, cid).first
    opts = sel.evaluate('(s) => [...s.options].map((o) => [o.value, o.textContent.trim()])')
    for v, label in opts:
        if (email == '' and (v == '' or label.lower() == 'nobody')) or (email and (v == email or email in label)):
            sel.select_option(value=v)
            return True
    return False


def open_board(ctx, pid, ready=True):
    p = watch_ws(ctx.new_page())
    p.goto(f'{S["base"]}/b/{pid}')
    if ready:
        T(p, 'board').first.wait_for(timeout=15000)
        wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
        wait_for(lambda: T(p, 'member-row').count() >= 1, 15, page=p)
        p.wait_for_timeout(300)
    return p


def reload_board(p):
    p.reload()
    T(p, 'board').first.wait_for(timeout=15000)
    wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
    wait_for(lambda: T(p, 'member-row').count() >= 1, 15, page=p)
    p.wait_for_timeout(300)


def party_version(p):
    try:
        return p.evaluate('() => window.__dccParty ? window.__dccParty.version() : null')
    except Exception:  # noqa: BLE001
        return None


def party_status(p):
    try:
        return p.evaluate('() => window.__dccParty ? window.__dccParty.status() : null')
    except Exception:  # noqa: BLE001
        return None


AXE = next((x for x in [ROOT + '/vendor/node_modules/axe-core/axe.min.js'] if os.path.exists(x)), None)


def axe(p):
    p.evaluate(open(AXE, encoding='utf-8').read())
    return p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def small_targets(p):
    """BT9 (B10): visible controls inside `board` under 44 x 44 px."""
    return p.evaluate("""() => { const root = document.querySelector('[data-testid="board"]'); if (!root) return ['no board'];
        const sel = 'button, [role="button"], select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), a[data-testid]';
        return [...root.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
            return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && (r.width < 44 || r.height < 44); })
          .map((e) => `${e.tagName.toLowerCase()}[${e.getAttribute('data-testid') || e.textContent.trim().slice(0, 20)}] ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`); }""")


def api_status(p, method, path, body=None):
    """A same-origin fetch from the page (it carries the context's Access header, BT1)."""
    return p.evaluate("""async ([m, path, body]) => { const init = { method: m, headers: {} };
        if (m !== 'GET') { init.headers['Content-Type'] = 'application/json'; if (body !== null) init.body = body; }
        const r = await fetch(path, init); let j = null; try { j = await r.json(); } catch (e) {} return [r.status, j]; }""",
                      [method, path, body])


# ------------------------------------------------------------------ INT-4 combat and kit on the table board (integrator, final wave)
# The lead's final-wave decision: the combat board and the GM loot panel mount on the DM board (GM-only, both apps);
# on the table ctx.library is the API store, so they read the GM's D1 library through /api/library (L-Routes), and
# nothing is kept in this device's localStorage.
FINAL_MON = {'v': 1, 'name': 'Brass Drone', 'where': 'Test Hall', 'kind': 'mob', 'size': 3, 'type': 'Construct',
             'level': 2, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
             'evade': {'n': 9, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
             'stats': {'STR': 2, 'INT': 1, 'CON': 2, 'DEX': 3, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
             'attacks': [{'name': 'Zap', 'hit': {'n': 4, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Shock',
                          'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
             'special': [], 'loot': 'Brass bits'}
FINAL_ITEM = {'v': 1, 'name': 'Copper Kettle', 'kind': 'gear', 'tier': 'silver'}


def t_final():
    G, pid = need('G', 'the GM context'), need('pid', 'a party')
    p = need('pg', 'the GM board')
    mounted = hook(p, 'mounted') or []
    check('INT-4 the table GM board mounts the combat and kit panels', 'combat' in mounted and 'kit' in mounted, mounted)
    lib_reqs = []
    q = open_board(G, pid, ready=False)
    q.on('request', lambda r: '/api/library/' in r.url and lib_reqs.append((r.method, r.url.split('/api/library/')[1])))
    made = p.evaluate("""async ([mon, item]) => { const L = DCCBoard.library(); if (!L) return null;
        const a = await L.monsters.create(mon); const b = await L.items.create(item);
        return { a: !!(a && a.ok), b: !!(b && b.ok), aCode: a && a.code, bCode: b && b.code,
                 keys: Object.keys(localStorage).filter((k) => k.startsWith('dcc.lib.')) }; }""", [FINAL_MON, FINAL_ITEM])
    check('INT-4 table: DCCBoard.library() is the API store (rows saved to D1; no dcc.lib.* key on this device)',
          made and made['a'] and made['b'] and not made['keys'], made)
    q.goto(f'{S["base"]}/b/{pid}')
    T(q, 'board').first.wait_for(timeout=15000)
    wait_for(lambda: q.locator('[data-testid="roster-card"]').count() >= 3, 15, page=q)
    cb = box(q, 'combat')
    ok = wait_for(lambda: cb.locator('[data-testid="combat-monster"] option').filter(has_text='Brass Drone').count() == 1, 10, page=q)
    check('INT-4 table combat: the start form lists the D1 library\'s monster', ok, txt(cb)[:300])
    kinds = sorted({u.split('?')[0].split('/')[0] for m, u in lib_reqs if m == 'GET'})
    check('INT-4 table: the combat and kit panels read /api/library (monsters, encounters, items, loot)',
          all(k in kinds for k in ('monsters', 'encounters', 'items', 'loot')), kinds)
    n = len(q.frames_out)
    T(q, 'combat-start-btn').first.click()
    ok = wait_for(lambda: shown(cb.locator('[data-testid="combat-round"]')), 10, page=q)
    check('INT-4 table combat: Start fight sends fightStart and the fight shows',
          ok and ops_sent(q, n, 'fightStart'), (ops_sent(q, n), txt(cb)[:300]))
    ZF.open_tile(q, 'kit')  # ZF1-AC4: tucked away in the fight view until its tile is pressed (kept for axe and targets)
    kb = box(q, 'kit')
    ok = wait_for(lambda: kb.locator('[data-testid="loot-item"] option').filter(has_text='Copper Kettle').count() == 1, 10, page=q)
    check('INT-4 table kit: loot-item lists the D1 library\'s item', ok, txt(kb)[:300])
    if AXE:
        v = axe(q)
        check('INT-4 table axe: the GM board with a fight running and the loot panel has no violations', not v, '; '.join(v)[:700])
        small = small_targets(q)
        check('INT-4 table 44 px targets in the combat and kit panels', not small, small[:10])
    n = len(q.frames_out)
    T(q, 'combat-end').first.click()
    q.wait_for_timeout(200)
    # ZA4-AC4: the first press of End asks first; only fight-end-confirm sends fightEnd
    if q.locator('[data-testid="fight-end-confirm"]').count():
        q.locator('[data-testid="fight-end-confirm"]').first.click()
    ok = wait_for(lambda: not shown(cb.locator('[data-testid="combat-round"]')), 10, page=q)
    check('INT-4 table combat: End fight sends fightEnd and the start card returns',
          ok and ops_sent(q, n, 'fightEnd'), ops_sent(q, n))
    check('INT-4 table: no panel-error or combat-error', q.locator('[data-testid="panel-error"]').count() == 0
          and q.locator('[data-testid="combat-error"]').count() == 0)
    q.close()


# ------------------------------------------------------------------ AC1 a GM starts a table party (BT2)
def t_setup():
    base = need('base', 'the server')
    G = new_ctx(GM)
    S['G'] = G
    h = G.new_page()
    # Spec U3 (lead): New party is on /run/ since the front page split
    h.goto(base + '/run/')
    btn = h.get_by_role('button', name=re.compile('new game', re.I))  # ZA2-AC1 (was New party)
    btn.first.wait_for(timeout=15000)
    with h.expect_navigation(timeout=15000):
        btn.first.click()
    m = re.search(r'/b/(' + ID_RE + r')$', h.url)
    check('H2-AC1 "New party" on the table home creates a party and the GM lands on /b/<id> (BT2)', m, h.url)
    if not m:
        raise RuntimeError('no party')
    S['pid'] = m.group(1)
    h.close()
    p = open_board(G, S['pid'])
    S['pg'] = p
    names = sorted(crawler_ids(p))
    check('H2-AC1 the new table party starts with the three samples (roster: Dana, Marcus, Sam)',
          names == ['Dana', 'Marcus', 'Sam'], names)
    S['ids'] = crawler_ids(p)
    me = api_status(p, 'GET', '/api/me')
    check('H2-AC2 /api/me lists the new party for the GM with role gm',
          me[0] == 200 and any(x.get('id') == S['pid'] and x.get('role') == 'gm' for x in (me[1] or {}).get('parties', [])), me)


# ------------------------------------------------------------------ H4-AC2 / AC7 the table board for the GM
def t_gm_board():
    p = need('pg', 'the GM board')
    mounted = hook(p, 'mounted') or []
    check('H4-AC2 the table GM board mounts roster and members', 'roster' in mounted and 'members' in mounted, mounted)
    # integrator, Phase 3 + 4: 4a's panels are GM board panels on the table too
    check('INT-2 the table GM board mounts the Phase 4 panels feed and pop', 'feed' in mounted and 'pop' in mounted, mounted)
    check('INT-2 table: the feed board panel holds the 4a feed panel',
          box(p, 'feed').locator('[data-testid="feed-panel"]').count() == 1)
    check('INT-2 table: no panel-error on the table board', p.locator('[data-testid="panel-error"]').count() == 0)
    check('H4-AC2 conn-state is Live on the table board', wait_for(lambda: T(p, 'conn-state').first.get_attribute('data-state') == 'open', 10, page=p))
    m = box(p, 'members')
    check('H4-AC7 table: the members panel shows member-list', shown(T(p, 'member-list')))
    for tid in ('member-email', 'member-add', 'invite-reset'):
        check(f'H4-AC7 table: the members panel has {tid}', T(p, tid).count() >= 1)
    rows = member_rows(p)
    check('H4-AC7 BT4 the member list has the GM (owner) row', [r['email'] for r in rows] == [GM], rows)
    own = row_for(p, GM)
    check('H4-AC7 BT4 the owner row shows its role and has no member-remove',
          own and re.search(r'\bgm\b', own['text'], re.I) and not own['remove'], own)
    check('H4-AC7 table: one assign select per crawler (data-id)',
          all(assign_select(p, cid).count() == 1 for cid in S['ids'].values()), S['ids'])
    inv = invite_of(p)
    check('H4-AC7 table: no invite link is shown until one is made (secrets only from the response that made them)',
          inv is None and '#join=' not in p.content(), inv)
    check('H4-AC7 table: invite-hidden says to make a new one', shown(T(m, 'invite-hidden')) or T(p, 'invite-hidden').count() > 0)
    for name in ('Dana', 'Marcus', 'Sam'):
        rp = card(p, name).locator('[data-testid="roster-player"]')
        check(f'H4-AC6 BT6 {name}\'s roster-player shows no email while unassigned', rp.count() == 1 and '@' not in txt(rp), txt(rp))


# ------------------------------------------------------------------ AC4 invite: reset on the board, trade by a player
def t_invite():
    p, pid, G = need('pg', 'the GM board'), need('pid', 'a party'), need('G', 'the GM context')
    T(p, 'invite-reset').first.click()
    inv = wait_for(lambda: invite_of(p), 10, page=p)
    check('H4-AC7 H2-AC4 invite-reset shows a new invite link /p/<id>#join=<secret>', inv and inv['id'] == pid, inv)
    if not inv:
        raise RuntimeError('no invite link')
    S['invite'] = inv
    check('H4-AC7 invite-msg reports the reset (data-kind ok)',
          wait_for(lambda: T(p, 'invite-msg').count() and T(p, 'invite-msg').first.get_attribute('data-kind') == 'ok', 5, page=p))
    st = storage(p)
    check('H4-AC7 table: the invite secret is never stored on the device', not any(inv['secret'] in (v or '') for v in st.values()), list(st))
    if T(p, 'invite-copy').count():
        G.grant_permissions(['clipboard-read', 'clipboard-write'], origin=S['base'])
        T(p, 'invite-copy').first.click()
        check('H4-AC7 invite-copy reports the copy (invite-msg)', wait_for(lambda: T(p, 'invite-msg').count() > 0, 5, page=p))
    # Ann trades the link (H2-AC4): she becomes a player member
    A = new_ctx(ANN, vp=(390, 800))
    S['A'] = A
    a = watch_ws(A.new_page())
    a.goto(inv['url'])
    wait_for(lambda: '#' not in a.url and party_status(a) == 'open', 15, page=a)
    check('H5-AC3 the fragment is removed from the address after opening the invite link', '#join=' not in a.url, a.url)
    me = api_status(a, 'GET', f'/api/parties/{pid}/me')
    check('H2-AC4 trading the invite made Ann a player member', me[0] == 200 and (me[1] or {}).get('role') == 'player', me)
    st = storage(a)
    check('H5-AC3 the invite secret is not kept on the player\'s device', not any(inv['secret'] in (v or '') for v in st.values()), list(st))
    S['pa'] = a
    reload_board(p)
    r = row_for(p, ANN)
    check('H4-AC7 BT3 after a reload the GM sees Ann in the member list as a player',
          r and re.search(r'player', r['text'], re.I) and r['remove'], member_rows(p))


# ------------------------------------------------------------------ AC5 add (and a refused add)
def t_add():
    p = need('pg', 'the GM board')
    n0 = len(member_rows(p))
    T(p, 'member-email').first.fill('not-an-email')
    T(p, 'member-add').first.click()
    wait_for(lambda: T(p, 'member-msg').count() and T(p, 'member-msg').first.get_attribute('data-kind') == 'error', 5, page=p)
    check('H2-AC5 H4-AC7 a bad email: member-msg shows an error and no row is added',
          T(p, 'member-msg').count() and T(p, 'member-msg').first.get_attribute('data-kind') == 'error' and len(member_rows(p)) == n0,
          (txt(T(p, 'member-msg')), member_rows(p)))
    T(p, 'member-email').first.fill('  Bo@Example.TEST ')
    T(p, 'member-add').first.click()
    r = wait_for(lambda: row_for(p, BO), 10, page=p)
    check('H2-AC5 H4-AC7 member-add adds the email lower-cased as a player (member-row data-email)',
          r and re.search(r'player', r['text'], re.I), member_rows(p))
    check('H4-AC7 member-msg reports the add (data-kind ok)', T(p, 'member-msg').count()
          and T(p, 'member-msg').first.get_attribute('data-kind') == 'ok', txt(T(p, 'member-msg')))
    T(p, 'member-email').first.fill(CY)
    T(p, 'member-add').first.click()
    check('H2-AC5 H4-AC7 a second add shows in the list too', wait_for(lambda: row_for(p, CY), 10, page=p), member_rows(p))
    wait_for(lambda: all(choose_has(p, cid, BO) for cid in S['ids'].values()), 5, page=p)
    check('H4-AC7 BT5 the assign selects offer the new member', all(choose_has(p, cid, BO) for cid in S['ids'].values()))


def choose_has(p, cid, email):
    sel = assign_select(p, cid)
    if sel.count() == 0:
        return False
    opts = sel.first.evaluate('(s) => [...s.options].map((o) => [o.value, o.textContent.trim()])')
    return any(v == email or email in label for v, label in opts) and any(v == '' or label.lower() == 'nobody' for v, label in opts)


# ------------------------------------------------------------------ AC6 assign from the board
def t_assign():
    p = need('pg', 'the GM board')
    ids = S['ids']
    for name, email in (('Dana', ANN), ('Marcus', BO)):
        n = len(p.frames_out)
        ok = choose(p, ids[name], email)
        check(f'H4-AC7 BT5 the {name} assign select has an option for {email}', ok)
        wait_for(lambda: ops_sent(p, n, 'assign'), 5, page=p)
        sent = ops_sent(p, n, 'assign')
        check(f'H2-AC6 H4-AC7 choosing {email} for {name} sends op assign {{ cid, email }}',
              any(o.get('cid') == ids[name] and o.get('email') == email for o in sent), sent)
        rp = card(p, name).locator('[data-testid="roster-player"]')
        check(f'H2-AC7 H4-AC6 BT6 {name}\'s roster-player shows {email}', wait_for(lambda: email in txt(rp), 5, page=p), txt(rp))
    reload_board(p)
    r = row_for(p, ANN)
    check('H2-AC5 H4-AC7 the member list shows Ann\'s crawler (Dana) after the assign', r is not None and ('Dana' in r['text'] or ids['Dana'] in r['text']), r)


# ------------------------------------------------------------------ AC7 the player's views
def t_player_views():
    pid, A = need('pid', 'a party'), need('A', 'Ann\'s context')
    ids = S['ids']
    a = A.new_page()
    watch_ws(a)
    a.goto(f'{S["base"]}/p/{pid}')
    # W1-AC8: an assigned member has a crawler, so she gets four tabs and no party-row; the strip stands in
    a.locator('[data-testid="party-row"], [data-testid="party-strip-item"]').first.wait_for(timeout=15000)
    wait_for(lambda: party_status(a) == 'open', 10, page=a)
    dana = a.locator(f'[data-testid="party-strip-item"][data-id="{ids["Dana"]}"]')  # W1-AC8: strip item, was party-row
    check('H5-AC4 BT8 Ann opens the party and lands on her assigned crawler (Dana row aria-current)',
          wait_for(lambda: dana.count() and dana.first.get_attribute('aria-current') == 'true', 10, page=a),
          dana.first.get_attribute('aria-current') if dana.count() else None)
    check('H2-AC7 BT8 party-role says Player', re.search(r'player', txt(T(a, 'party-role')), re.I), txt(T(a, 'party-role')))
    # integrator, Phase 3 + 4 (4c's request): the table's tracker reads the GM's D1 library
    metas = a.evaluate('''() => [...document.querySelectorAll('meta[name="dcc-library"]')].map((m) => m.content)''')
    check('INT-3 the table tracker page carries <meta name="dcc-library" content="api"> once', metas == ['api'], metas)
    check('H5-AC4 no claim buttons for a player who has a crawler', T(a, 'claim').count() == 0)
    # T2-AC4: the plain /p/<id> above still lands on her crawler; T2-AC2: ?crawler=mine opens her crawler's Status tab
    ctx_mine = A.new_page()
    watch_ws(ctx_mine)
    ctx_mine.goto(f'{S["base"]}/p/{pid}?crawler=mine')
    # lead: the Status tab has no party list, so wait for the tabs, not a party-row
    T(ctx_mine, 'tab-status').first.wait_for(timeout=15000)
    check('T2-AC2 /p/<id>?crawler=mine as a player with a crawler opens her crawler\'s Status tab (tab-status aria-selected)',
          wait_for(lambda: T(ctx_mine, 'tab-status').count() > 0 and T(ctx_mine, 'tab-status').first.get_attribute('aria-selected') == 'true', 10, page=ctx_mine),
          T(ctx_mine, 'tab-status').first.get_attribute('aria-selected') if T(ctx_mine, 'tab-status').count() else None)
    check('T2-AC2 ... and the sheet shows Dana (app-title names (ZB3-AC4) Dana)',
          wait_for(lambda: 'Dana' in txt(T(ctx_mine, 'app-title')), 10, page=ctx_mine),
          txt(T(ctx_mine, 'app-title')))
    check('T2-AC2 ... with no join screen', not H5.on_join_screen(ctx_mine))
    ctx_mine.close()
    page_text = a.content() + json.dumps(a.frames_in)
    check('H2-AC7 the player\'s page and frames carry no other member\'s email', all(e not in page_text for e in (GM, BO, CY)),
          [e for e in (GM, BO, CY) if e in page_text])
    # own crawler: actions on; another crawler: read-only
    T(a, 'tab-status').first.click()
    check('H2-AC7 on her own crawler Ann has the state-changing controls', wait_for(lambda: enabled(T(a, 'open-damage')), 5, page=a))
    # integrator, wave 2: the tracker shows one tab's view at a time (view-<tab>), so the party rows are on the Party tab
    # W1-AC8: a claimed player has no Party tab; she switches crawler with the party strip at the top of Fight (W1-AC3)
    T(a, 'tab-status').first.click()
    a.locator(f'[data-testid="party-strip-item"][data-id="{ids["Marcus"]}"]').first.click()
    T(a, 'tab-status').first.click()
    a.wait_for_timeout(300)
    live = [t for t in ('open-damage', 'open-heal', 'open-rest', 'ai-plus', 'pop-plus', 'reminder-add') if enabled(T(a, t))]
    check('H2-AC7 Marcus (another member\'s) is read-only for Ann: no enabled state-changing control', not live, live)
    S['pa_tracker'] = a
    # the board is GM only (H4-AC2), with a link to the tracker
    b = A.new_page()
    b.goto(f'{S["base"]}/b/{pid}')
    g = T(b, 'board-gm-only')
    check('H4-AC2 a table player opening /b/<id> sees board-gm-only', wait_for(lambda: shown(g), 15, page=b))
    hrefs = g.first.evaluate("(el) => [el, ...el.querySelectorAll('a')].map((x) => x.getAttribute && x.getAttribute('href')).filter(Boolean)") if g.count() else []
    check('H4-AC2 board-gm-only links to /p/<id>', any(h.rstrip('/').endswith(f'/p/{pid}') for h in hrefs), hrefs)
    check('H4-AC2 H4-AC7 the player gets no roster, no members panel and no member controls',
          box(b, 'roster').count() == 0 and box(b, 'members').count() == 0
          and all(T(b, t).count() == 0 for t in ('member-add', 'member-remove', 'assign', 'invite-reset')))
    if AXE:
        v = axe(b)
        check('H4-AC8 axe: the table player\'s board-gm-only view (390 light)', not v, '; '.join(v)[:700])
    b.screenshot(path=f'{SHOTS}/player-board-390.png', full_page=True)
    b.close()
    # a live change by the GM reaches the player's page
    p = need('pg', 'the GM board')
    v0 = party_version(a)
    card(p, 'Dana').locator('[data-testid="roster-favor-up"]').first.click()
    check('H2-AC10 a GM change on the board reaches the player\'s tracker (party version moves)',
          wait_for(lambda: (party_version(a) or 0) > (v0 or 0), 5, page=a), (v0, party_version(a)))


# ------------------------------------------------------------------ AC5 remove (BT7)
def t_remove():
    pid, p = need('pid', 'a party'), need('pg', 'the GM board')
    ids = S['ids']
    B = new_ctx(BO, vp=(390, 800))
    bo = B.new_page()
    bo.goto(f'{S["base"]}/p/{pid}')
    bo.locator('[data-testid="party-row"], [data-testid="party-strip-item"]').first.wait_for(timeout=15000)  # W1-AC8
    check('H2-AC6 Bo (added by email, assigned Marcus) opens the party as a player',
          wait_for(lambda: party_status(bo) == 'open', 10, page=bo) and re.search(r'player', txt(T(bo, 'party-role')), re.I),
          (party_status(bo), txt(T(bo, 'party-role'))))
    r = row_for(p, BO)
    btn = p.locator(f'[data-testid="member-remove"][data-email="{BO}"]')
    if btn.count() == 0 and r:
        btn = p.locator('[data-testid="member-row"]', has=p.locator(f'[data-email="{BO}"]')).locator('[data-testid="member-remove"]')
    check('H4-AC7 BT4 Bo\'s row has member-remove (data-email)', btn.count() >= 1)
    btn.first.click()
    check('H2-AC5 H4-AC7 member-remove takes Bo off the member list', wait_for(lambda: row_for(p, BO) is None, 10, page=p), member_rows(p))
    check('H2-AC5 BT7 Bo\'s open tracker shows signed-out (socket closed 4001)', wait_for(lambda: shown(T(bo, 'signed-out')), 10, page=bo),
          party_status(bo))
    rp = card(p, 'Marcus').locator('[data-testid="roster-player"]')
    check('H2-AC5 BT6 Marcus is released: roster-player no longer shows Bo', wait_for(lambda: BO not in txt(rp), 5, page=p), txt(rp))
    bo2 = B.new_page()
    bo2.goto(f'{S["base"]}/b/{pid}')
    check('H2-AC3 BT7 the removed member reopening the board sees signed-out', wait_for(lambda: shown(T(bo2, 'signed-out')), 15, page=bo2))
    check('H2-AC3 ... and no panel', box(bo2, 'roster').count() == 0 and T(bo2, 'roster-card').count() == 0)
    bo3 = B.new_page()
    bo3.goto(f'{S["base"]}/p/{pid}')
    # integrator, wave 2: the lead's answer to BT7 (wave 2 decision 7): on the table the tracker shows signed-out, as the
    # board does, never party-missing (the party is not revealed).
    check('H2-AC3 BT7 ... and reopening the tracker sees signed-out (not party-missing)',
          wait_for(lambda: shown(T(bo3, 'signed-out')), 15, page=bo3) and not shown(T(bo3, 'party-missing')))
    B.close()
    # the add/remove round trip for Cy; and unassign Dana (Nobody), then give her back
    btn = p.locator(f'[data-testid="member-remove"][data-email="{CY}"]')
    if btn.count():
        btn.first.click()
        check('H2-AC5 member-remove takes Cy off the list', wait_for(lambda: row_for(p, CY) is None, 10, page=p), member_rows(p))
    n = len(p.frames_out)
    check('H4-AC7 BT5 the Dana select has Nobody', choose(p, ids['Dana'], ''))
    wait_for(lambda: ops_sent(p, n, 'assign'), 5, page=p)
    sent = ops_sent(p, n, 'assign')
    check('H2-AC6 choosing Nobody sends op assign with email ""', any(o.get('cid') == ids['Dana'] and o.get('email') == '' for o in sent), sent)
    rp = card(p, 'Dana').locator('[data-testid="roster-player"]')
    check('H2-AC6 BT6 Dana\'s roster-player no longer shows Ann', wait_for(lambda: ANN not in txt(rp), 5, page=p), txt(rp))
    n = len(p.frames_out)
    choose(p, ids['Dana'], ANN)
    wait_for(lambda: ops_sent(p, n, 'assign'), 5, page=p)
    check('H2-AC6 Dana assigned to Ann again', wait_for(lambda: ANN in txt(rp), 5, page=p), txt(rp))


# ------------------------------------------------------------------ AC4 a second reset: the old link fails, members stay
def t_reset_again():
    pid, p = need('pid', 'a party'), need('pg', 'the GM board')
    old = need('invite', 'the invite link')
    T(p, 'invite-reset').first.click()
    new = wait_for(lambda: (lambda x: x if x and x['secret'] != old['secret'] else None)(invite_of(p)), 10, page=p)
    check('H2-AC4 a second invite-reset shows another new link', new is not None, new)
    X = new_ctx(STRANGER)
    x = X.new_page()
    x.goto(old['url'])
    check('H2-AC4 the old invite link no longer works (signed-out for a new device)',
          wait_for(lambda: shown(T(x, 'signed-out')), 15, page=x), party_status(x))
    check('H2-AC4 ... and the stranger is not a member', api_status(x, 'GET', f'/api/parties/{pid}/me')[0] == 404)
    b = X.new_page()
    b.goto(f'{S["base"]}/b/{pid}')
    check('H4-AC2 a non-member opening the board sees signed-out (the party is not revealed)',
          wait_for(lambda: shown(T(b, 'signed-out')), 15, page=b))
    X.close()
    a = need('pa_tracker', 'Ann\'s tracker')
    check('H2-AC4 a reset changes no membership: Ann\'s tracker stays Live', party_status(a) == 'open', party_status(a))
    check('H2-AC4 ... and Ann is still in the member list', row_for(p, ANN) is not None, member_rows(p))


# ------------------------------------------------------------------ AC10 live state under wrangler dev
def t_live_state():
    pid, G = need('pid', 'a party'), need('G', 'the GM context')
    t = watch_ws(G.new_page())
    t.goto(f'{S["base"]}/p/{pid}')
    t.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    wait_for(lambda: party_status(t) == 'open', 10, page=t)
    v0 = party_version(t)
    t.evaluate('() => window.__dccParty.dropSocket()')
    check('H2-AC10 after a dropped socket the tracker reconnects (Live again) at the same version',
          wait_for(lambda: party_status(t) == 'open' and party_version(t) == v0, 15, page=t), (party_status(t), party_version(t), v0))
    t.evaluate('() => window.__dccParty.dropAfterNextSend()')
    T(t, 'tab-status').first.click()
    (T(t, 'pop-plus') if enabled(T(t, 'pop-plus')) else T(t, 'ai-plus')).first.click()
    ok = wait_for(lambda: party_status(t) == 'open' and party_version(t) == (v0 or 0) + 1
                  and t.evaluate('() => window.__dccParty.pending()') == 0, 20, page=t)
    check('H2-AC10 an op whose ack was lost is resent with its opId and applied once (version +1 exactly)', ok,
          (party_status(t), party_version(t), v0))
    S['v_before_restart'] = party_version(t)
    S['names_before_restart'] = sorted(crawler_ids(need('pg', 'the GM board')).items())
    t.close()


def t_restart():
    srv = need('srv', 'the server')
    pid, G = need('pid', 'a party'), need('G', 'the GM context')
    srv.stop()
    srv.start()
    t = G.new_page()
    t.goto(f'{S["base"]}/p/{pid}')
    t.locator('[data-testid="party-row"]').first.wait_for(timeout=20000)
    wait_for(lambda: party_status(t) == 'open', 15, page=t)
    check('H2-AC10 restart survival: after wrangler dev restarts, the party opens at the same version',
          party_version(t) == S.get('v_before_restart'), (party_version(t), S.get('v_before_restart')))
    p = need('pg', 'the GM board')
    reload_board(p)
    check('H2-AC10 restart survival: same crawlers on the board', sorted(crawler_ids(p).items()) == S.get('names_before_restart'))
    check('H2-AC10 restart survival: members and assignments kept (Ann, Dana)', row_for(p, ANN) is not None
          and ANN in txt(card(p, 'Dana').locator('[data-testid="roster-player"]')), member_rows(p))
    t.close()


# ------------------------------------------------------------------ H4-AC8 on the table: axe, targets, layout
# ------------------------------------------------------------------ U9 name a party and rename it
U9_NAME = 'Crawl Club'


def u9_name(p):
    return txt(T(p, 'party-name'))


def u9_open_form(p):
    ZF.open_menu(p)  # ZF3-AC1: under 600 px Rename is behind header-menu
    T(p, 'board-rename').first.click()
    T(p, 'board-rename-input').first.wait_for(timeout=5000)


def t_u9_rename():
    p, pid, G, A = need('pg', 'the GM board'), need('pid', 'a party'), need('G', 'the GM context'), need('A', "Ann's context")
    check('U9-AC2 the GM board shows board-rename next to party-name, a button at least 44 px tall',
          shown(T(p, 'board-rename')) and T(p, 'board-rename').first.bounding_box()['height'] >= 44
          and T(p, 'board-rename').first.evaluate("(e) => e.tagName === 'BUTTON'") and txt(T(p, 'board-rename')) == 'Rename',
          (txt(T(p, 'board-rename')), T(p, 'board-rename').count()))
    old = u9_name(p)
    other = open_board(G, pid)  # a second GM device, to see the rename arrive live
    a = watch_ws(A.new_page())
    a.goto(f'{S["base"]}/p/{pid}')
    T(a, 'party-name').first.wait_for(state='attached', timeout=15000)
    ZF.open_menu(a)  # ZF4-AC2: under 600 px the game's own line is behind header-menu
    wait_for(lambda: party_status(a) == 'open', 10, page=a)
    check('U9-AC2 a player (Ann) sees no board-rename on her page', T(a, 'board-rename').count() == 0)
    u9_open_form(p)
    inp = T(p, 'board-rename-input').first
    info = inp.evaluate("""(e) => ({ v: e.value, max: e.getAttribute('maxlength'), sel: [e.selectionStart, e.selectionEnd],
        lab: (e.labels && e.labels[0] && e.labels[0].textContent.trim()) || e.getAttribute('aria-label') || '' })""")
    check('U9-AC2/ZB3-AC2 Rename opens board-rename-input (labelled "Game name", maxlength 40, current name, selected) with Save and Cancel',
          info['v'] == old and info['max'] == '40' and info['lab'] == 'Game name' and info['sel'] == [0, len(old)]
          and txt(T(p, 'board-rename-save')) == 'Save' and txt(T(p, 'board-rename-cancel')) == 'Cancel', info)
    n0 = len(p.frames_out)
    inp.fill('   ')
    T(p, 'board-rename-save').first.click()
    check('U9-AC3 an empty name sends nothing and says "Type a name of 1 to 40 characters." in board-rename-msg',
          wait_for(lambda: 'Type a name of 1 to 40 characters.' in txt(T(p, 'board-rename-msg')), 3, page=p)
          and not ops_sent(p, n0, 'rename') and shown(T(p, 'board-rename-input')), txt(T(p, 'board-rename-msg')))
    inp.fill(f'  {old}  ')
    T(p, 'board-rename-save').first.click()
    check('U9-AC3 the same name sends nothing and just closes the form',
          wait_for(lambda: T(p, 'board-rename-input').count() == 0, 3, page=p) and not ops_sent(p, n0, 'rename') and u9_name(p) == old,
          (u9_name(p), ops_sent(p, n0, 'rename')))
    u9_open_form(p)
    T(p, 'board-rename-input').first.fill('Throwaway')
    T(p, 'board-rename-input').first.press('Escape')
    check('U9-AC2 Escape cancels: the form closes, nothing is sent, the name is unchanged',
          wait_for(lambda: T(p, 'board-rename-input').count() == 0, 3, page=p) and not ops_sent(p, n0, 'rename') and u9_name(p) == old,
          (u9_name(p), ops_sent(p, n0, 'rename')))
    # typing survives live updates: another device changes the party while the form is open
    u9_open_form(p)
    T(p, 'board-rename-input').first.fill('half typed')
    v0 = party_version(a)
    tt = watch_ws(G.new_page())
    tt.goto(f'{S["base"]}/p/{pid}')
    T(tt, 'tab-status').first.wait_for(timeout=15000)
    wait_for(lambda: party_status(tt) == 'open', 10, page=tt)
    T(tt, 'tab-status').first.click()
    (T(tt, 'pop-plus') if enabled(T(tt, 'pop-plus')) else T(tt, 'ai-plus')).first.click()
    wait_for(lambda: (party_version(a) or 0) > (v0 or 0), 10, page=a)
    p.wait_for_timeout(800)
    check('U9-AC3 a live update while the form is open leaves what is typed (and the form) alone',
          shown(T(p, 'board-rename-input')) and T(p, 'board-rename-input').first.input_value() == 'half typed',
          T(p, 'board-rename-input').count() and T(p, 'board-rename-input').first.input_value())
    tt.close()
    T(p, 'board-rename-input').first.fill(f'  {U9_NAME}  ')
    n1 = len(p.frames_out)
    T(p, 'board-rename-input').first.press('Enter')
    ops = ops_sent(p, n1, 'rename')
    check('U9-AC3 Enter saves: one op rename { name } with the trimmed text',
          len(ops) == 1 and ops[0].get('name') == U9_NAME, ops)
    check('U9-AC3 on the ack the form closes and party-name shows the new name',
          wait_for(lambda: T(p, 'board-rename-input').count() == 0 and u9_name(p) == U9_NAME, 5, page=p), u9_name(p))
    check('U9-AC4 another GM device sees the new party-name on the board within 1 s, with no reload',
          wait_for(lambda: u9_name(other) == U9_NAME, 1.5, page=other), u9_name(other))
    check("U9-AC4 a player's tracker shows the new party-name within 1 s, with no reload",
          wait_for(lambda: u9_name(a) == U9_NAME, 1.5, page=a), u9_name(a))

    def me_name():
        r = api_status(a, 'GET', '/api/me')
        return next((x.get('name') for x in (r[1] or {}).get('parties', []) if x.get('id') == pid), None)
    check('U9-AC5 the D1 mirror writes parties.name: GET /api/me lists the new name within 15 s',
          wait_for(lambda: me_name() == U9_NAME, 15, step=0.5, page=a), me_name())
    other.close()
    a.close()


def t_u9_quality():
    pid = need('pid', 'a party')
    for vp in ((390, 800), (1200, 900)):
        for scheme in ('light', 'dark'):
            ctx = new_ctx(GM, vp=vp, scheme=scheme)
            p = open_board(ctx, pid)
            tag = f'{vp[0]} {scheme}'
            u9_open_form(p)
            if AXE:
                v = axe(p)
                check(f'U9-AC6 axe: the board with the rename form open ({tag})', not v, '; '.join(v)[:700])
            small = [x for x in small_targets(p) if 'board-rename' in x or 'Rename' in x or 'Save' in x or 'Cancel' in x]
            check(f'U9-AC6 the rename controls are at least 44 px ({tag})', not small, small)
            if vp[0] == 390:
                sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
                check(f'U9-AC6 no sideways scroll with the rename form open at 390 px ({scheme})', sw[0] <= sw[1] + 1, sw)
            p.screenshot(path=f'{SHOTS}/u9-rename-{vp[0]}-{scheme}.png')
            ctx.close()


def t_quality():
    pid = need('pid', 'a party')
    for vp in ((390, 800), (1200, 900)):
        for scheme in ('light', 'dark'):
            ctx = new_ctx(GM, vp=vp, scheme=scheme)  # the table keeps nothing the board needs on the device
            p = open_board(ctx, pid)
            tag = f'{vp[0]} {scheme}'
            if AXE:
                v = axe(p)
                check(f'H4-AC8 axe: the table GM board with the members panel ({tag})', not v, '; '.join(v)[:700])
            small = small_targets(p)
            check(f'H4-AC8 BT9 44 px targets on the table board ({tag})', not small, small[:10])
            if vp[0] == 390:
                sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
                check(f'H4-AC3 no sideways scroll on the table board at 390 px ({scheme})', sw[0] <= sw[1] + 1, sw)
            p.screenshot(path=f'{SHOTS}/gm-board-{vp[0]}-{scheme}.png', full_page=True)
            ctx.close()


def t_headers():
    base = need('base', 'the server')
    for path in ['/', '/b/' + '0' * 64, '/api/parties/' + '0' * 64 + '/members']:
        # check-headers.mjs sends no Access token: these are E3's 403 answers, which carry the table E1 headers too.
        r = subprocess.run(['node', 'scripts/check-headers.mjs', base + path, 'table'], cwd=ROOT, capture_output=True,
                           text=True, timeout=60)
        check(f'H7-AC2 check-headers.mjs passes on the table {path[:12]}… without a token (wrangler dev, test config)',
              r.returncode == 0, (r.stdout + r.stderr)[-500:])


# ------------------------------------------------------------------ H5 joining (BL-1) on the table
def t_h5_join():
    """SPEC H5 on the table (tests/support/h5_join.py readings J1-J7), on a party of its own: an assigned member lands
    on its crawler with no code and no link (AC4); a member added by email with no crawler gets the join screen and
    claims (AC1); a player joining by the invite link imports a DCT1. code (AC1, AC2); bad codes and a second import
    are refused (AC2); the fragment and secret rules (AC3)."""
    base, G = need('base', 'the server'), need('G', 'the GM context')
    codes = H5.make_codes()
    h = G.new_page()
    h.goto(base + '/')
    made = api_status(h, 'POST', '/api/parties', json.dumps({'name': 'Join test'}))
    if not check('H5 setup: the GM makes a second table party (201, partyId and inviteSecret)',
                 made[0] == 201 and (made[1] or {}).get('partyId') and (made[1] or {}).get('inviteSecret'), made):
        raise RuntimeError('no party')
    pid, secret = made[1]['partyId'], made[1]['inviteSecret']
    S['h5_secrets'] = [secret]
    url = f'{base}/p/{pid}#join={secret}'
    for email in (DEE, FAY, GUS):
        r = api_status(h, 'POST', f'/api/parties/{pid}/members', json.dumps({'email': email}))
        check(f'H5 setup: the GM adds {email} by email', r[0] in (200, 201), r)
    h.close()
    b = open_board(G, pid)
    ids = crawler_ids(b)
    n = len(b.frames_out)
    choose(b, ids['Marcus'], FAY)
    wait_for(lambda: ops_sent(b, n, 'assign'), 5, page=b)
    check('H5 setup: Marcus is assigned to Fay (roster-player)',
          wait_for(lambda: FAY in txt(card(b, 'Marcus').locator('[data-testid="roster-player"]')), 8, page=b))

    def member(email, goto):
        ctx = new_ctx(email, vp=(390, 800))
        log = H5.trace(ctx)
        p = watch_ws(ctx.new_page())
        p.goto(goto)
        p.locator('[data-testid="party-row"], [data-testid="party-strip-item"], [data-testid="join-screen"]').first.wait_for(timeout=15000)  # W1-AC8
        wait_for(lambda: party_status(p) == 'open', 10, page=p)
        return ctx, log, p

    seen = []  # (tag, trace, pages, context) for the J7 checks, which run whatever happened before them
    wrong = 'D' * 22

    def fay_lands():
        # AC4: Fay lands on Marcus, no code, no link
        F, lf, f = member(FAY, f'{base}/p/{pid}')
        seen.append(('Fay', lf, [f], F))
        check('H5-AC4 an assigned member opening /p/<id> lands on its crawler (Marcus row current, app-title names (ZB3-AC4) Marcus)',
              wait_for(lambda: H5.own_row_current(f, ids['Marcus']) and 'Marcus' in txt(T(f, 'app-title')), 10, page=f),
              txt(T(f, 'app-title')))
        f.wait_for_timeout(500)
        check('H5-AC4 ... with no join screen, no claim and no import box', not H5.on_join_screen(f) and H5.join_claims(f).count() == 0
              and T(f, 'join-import').count() == 0)
        check('H5-AC4 ... and with no link: no exchange was made (no POST .../session)', not lf['sessions'], lf['sessions'])
        me = api_status(f, 'GET', f'/api/parties/{pid}/me')
        check('H5-AC4 /me gives Fay her crawler', me[0] == 200 and (me[1] or {}).get('crawlerId') == ids['Marcus'], me)

    def dee_claims():
        # AC1: Dee, added by email, owns nothing: the join screen; she claims Sam
        D, ld, d = member(DEE, f'{base}/p/{pid}')
        seen.append(('Dee', ld, [d], D))
        check('H5-AC1 a member added by email who owns no crawler sees the join screen', wait_for(lambda: H5.on_join_screen(d), 10, page=d))
        check('H5-AC1 J1 join-claim on each unassigned crawler only (Dana, Sam; not Fay\'s Marcus)',
              wait_for(lambda: H5.claim_ids(d) == sorted([ids['Dana'], ids['Sam']]), 5, page=d), H5.claim_ids(d))
        # ZA2-AC7 (site map issue 13): on the table the paste box and join-import-go are gone; a line points to
        # Play a character instead (join-play-link to /play/). The demo keeps the paste box (test_party.py's H5).
        check('ZA2-AC7 the table join screen has no join-import and no join-import-go',
              d.locator('[data-testid="join-screen"] [data-testid="join-import"]').count() == 0
              and d.locator('[data-testid="join-screen"] [data-testid="join-import-go"]').count() == 0)
        jl = d.locator('[data-testid="join-screen"] [data-testid="join-play-link"]')
        check('ZA2-AC7 ... and has join-play-link to /play/', jl.count() == 1 and jl.first.is_visible()
              and (jl.first.get_attribute('href') or '').split('?')[0] in ('/play/', base + '/play/'), jl.count())
        if not H5.on_join_screen(d):
            raise RuntimeError('no join screen')
        if AXE:
            v = axe(d)
            check('H5-AC1 axe: the table join screen (390 light)', not v, '; '.join(v)[:700])
        d.screenshot(path=f'{SHOTS}/h5-join-table-390.png', full_page=True)
        d.locator(f'[data-testid="join-screen"] [data-id="{ids["Sam"]}"]').first.click(timeout=5000)
        check('H5-AC1 claiming Sam: the join screen goes away and app-title names (ZB3-AC4) Sam',
              wait_for(lambda: not H5.on_join_screen(d) and 'Sam' in txt(T(d, 'app-title')), 10, page=d), txt(T(d, 'app-title')))
        check('H5-AC1 ... the GM board shows Dee as Sam\'s player',
              wait_for(lambda: DEE in txt(card(b, 'Sam').locator('[data-testid="roster-player"]')), 8, page=b))

    def eve_imports():
        # AC1, AC2, AC3: Eve trades the invite link, bad codes change nothing, a DCT1. code becomes hers
        E, le, e = member(EVE, url)
        seen.append(('Eve', le, [e], E))
        ok, det = H5.fragment_removed(le, e, secret)
        check('H5-AC3 J6 table invite link: the fragment is removed with history.replaceState', ok, det)
        check('H2-AC4 the link made Eve a player', (api_status(e, 'GET', f'/api/parties/{pid}/me')[1] or {}).get('role') == 'player')
        check('H5-AC1 after trading the link Eve sees the join screen with claim on Dana only',
              wait_for(lambda: H5.on_join_screen(e) and H5.claim_ids(e) == [ids['Dana']], 10, page=e), H5.claim_ids(e))
        # ZA2-AC7: the table join screen has no paste box, so the UI bad-code checks (join-msg) are demo-only now
        # (test_party.py's H5). The server rule stays checked here: one import op from the player's own socket.
        check('ZA2-AC7 table: no join-import box on the join screen', e.locator('[data-testid="join-screen"] [data-testid="join-import"]').count() == 0)
        r0 = H5.raw_op(e, pid, {'opId': 'h5tablefirst1', 'type': 'import', 'codes': [codes['Wren']]})
        check('H5-AC2 table: one DCT1. import op from the player is accepted', (r0.get('result') or {}).get('type') == 'ack', r0)
        check('H5-AC2 importing one DCT1. code: the join screen goes away and app-title names (ZB3-AC4) Wren',
              wait_for(lambda: not H5.on_join_screen(e) and 'Wren' in txt(T(e, 'app-title')), 10, page=e), (H5.join_msg(e), txt(T(e, 'app-title'))))
        wait_for(lambda: 'Wren' in crawler_ids(b), 8, page=b)
        wren = crawler_ids(b).get('Wren')
        check('H5-AC2 ... the GM board shows Wren with Eve as its player',
              wren and wait_for(lambda: EVE in txt(card(b, 'Wren').locator('[data-testid="roster-player"]')), 8, page=b))
        me = api_status(e, 'GET', f'/api/parties/{pid}/me')
        check('H5-AC2 ... /me gives Eve the imported crawler', me[0] == 200 and wren and (me[1] or {}).get('crawlerId') == wren, me)
        check('H5-AC2 ... Dana is still unassigned', '@' not in txt(card(b, 'Dana').locator('[data-testid="roster-player"]')))
        v1, n1 = party_version(e), len(crawler_ids(b))
        r = H5.raw_op(e, pid, {'opId': 'h5tablesecond', 'type': 'import', 'codes': [codes['Juno']]})
        check('H5-AC2 J5 table: a second import while owning one is refused forbidden', (r.get('result') or {}).get('code') == 'forbidden', r)
        e.wait_for_timeout(500)
        check('H5-AC2 J5 ... and changes nothing', party_version(e) == v1 and len(crawler_ids(b)) == n1, (v1, party_version(e)))

    def wrong_secret():
        # AC3: a wrong secret on the table
        X = new_ctx(STRANGER)
        lx = H5.trace(X)
        x = X.new_page()
        seen.append(('stranger', lx, [x], X))
        x.goto(f'{base}/p/{pid}#join={wrong}')
        wait_for(lambda: shown(T(x, 'signed-out')), 15, page=x)
        ok, det = H5.fragment_removed(lx, x, wrong)
        check('H5-AC3 J6 table, wrong secret: signed-out and the fragment removed with history.replaceState',
              ok and shown(T(x, 'signed-out')) and not H5.on_join_screen(x), det)
        check('H5-AC3 ... the stranger did not become a member', api_status(x, 'GET', f'/api/parties/{pid}/me')[0] == 404)

    def gus_mine():
        # T2-AC3: ?crawler=mine with no crawler yet shows the join screen; after claiming, the Status tab opens
        G2, lg, g = member(GUS, f'{base}/p/{pid}?crawler=mine')
        try:
            check('T2-AC3 /p/<id>?crawler=mine as a player with no crawler shows the normal join screen (no error)',
                  wait_for(lambda: H5.on_join_screen(g), 10, page=g), H5.on_join_screen(g))
            if not H5.on_join_screen(g):
                raise RuntimeError('no join screen')
            ids_now = H5.claim_ids(g)
            check('T2-AC3 ... with a claim button for Dana', ids['Dana'] in ids_now, ids_now)
            g.locator(f'[data-testid="join-screen"] [data-id="{ids["Dana"]}"]').first.click(timeout=5000)
            check('T2-AC3 after claiming, the join screen goes away and app-title names (ZB3-AC4) Dana',
                  wait_for(lambda: not H5.on_join_screen(g) and 'Dana' in txt(T(g, 'app-title')), 10, page=g), txt(T(g, 'app-title')))
            check('T2-AC3 ... and the page opens her crawler\'s Status tab (tab-status aria-selected)',
                  wait_for(lambda: T(g, 'tab-status').count() > 0 and T(g, 'tab-status').first.get_attribute('aria-selected') == 'true', 10, page=g),
                  T(g, 'tab-status').first.get_attribute('aria-selected') if T(g, 'tab-status').count() else None)
        finally:
            G2.close()

    section('H5-AC4 assigned member (table)', fay_lands)
    section('H5-AC1 claim (table)', dee_claims)
    section('H5-AC2 import DCT1. (table)', eve_imports)
    section('H5-AC3 wrong secret (table)', wrong_secret)
    section('T2-AC3 ?crawler=mine without a crawler (table)', gus_mine)

    # AC3 J7: no secret in paths, queries, Referers, console, history URLs or storage (the table keeps none)
    for tag, log, pages, _ in seen:
        for sec, what in ((secret, 'invite secret'), (wrong, 'wrong secret')):
            lk = H5.leaks(log, sec, pages)
            check(f'H5-AC3 J7 table, {tag}: the {what} is in no request path or query, Referer, console message or history URL', not lk, lk[:5])
        sl = [k for p in pages for sec in (secret, wrong) for k in H5.storage_leaks(p, sec)]
        check(f'H5-AC3 J7 table, {tag}: no storage key holds a link secret', not sl, sl)
    check('H5-AC3 J7 table: every device of the section was checked (Fay, Dee, Eve, the stranger)', len(seen) == 4, [x[0] for x in seen])
    S['h5_secrets'].append(wrong)
    for _, _, _, ctx in seen:
        ctx.close()
    b.close()


def t_h5_state():
    """H5-AC3 J7 on the table: no link secret in any D1 row or object storage file of the run, nor in the Wrangler log."""
    srv, secs = need('srv', 'the server'), S.get('h5_secrets') or []
    if not check('H5-AC3 J7 the table H5 section recorded its secrets', secs):
        return
    hits = H5.scan_files(srv.state, secs)
    check('H5-AC3 J7 table: no file in the local state (D1 and object SQLite, WAL included) holds a link secret', not hits, hits[:5])
    srv.log.flush()
    check('H5-AC3 J7 table: the Wrangler log holds no link secret', not H5.file_has(REPORTS + '/board-table-wrangler.log', secs))


# ------------------------------------------------------------------ main
def main():
    print(f'# test_board_table.py config {CONFIG}', flush=True)
    v8cov.reset()
    srv = None
    try:
        keys = make_keys()
        S['tokens'] = keys['tokens']
        srv = Server(keys)
        S['srv'] = srv
        srv.start()
        S['base'] = srv.base
        with sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('H2-AC1 setup', t_setup)
            section('H4-AC7 GM board', t_gm_board)
            section('INT-4 combat and kit (table)', t_final)
            section('H2-AC4 invite', t_invite)
            section('H2-AC5 add', t_add)
            section('H2-AC6 assign', t_assign)
            section('H2-AC7 player views', t_player_views)
            section('U9 rename', t_u9_rename)
            section('H2-AC5 remove', t_remove)
            section('H2-AC4 reset again', t_reset_again)
            section('H5 joining (table)', t_h5_join)
            section('H5-AC3 state and log (table)', t_h5_state)
            section('H2-AC10 live state', t_live_state)
            section('H2-AC10 restart', t_restart)
            section('H4-AC8 quality', t_quality)
            section('U9-AC6 quality', t_u9_quality)
            section('H7-AC2 headers', t_headers)
            S['browser'].close()
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check('H2 the table server and browser ran', False, f'{type(e).__name__}: {e}')
    finally:
        if srv:
            srv.cleanup()
    check('H4-AC8 zero securitypolicyviolation events across the suite', not CSP_VIOLATIONS, CSP_VIOLATIONS[:10])
    check('F1-AC4 no request to another origin', not OUTSIDE, OUTSIDE[:10])
    check('H4-AC8 zero uncaught page or console errors', not ERRORS, '\n'.join(ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_board_table.json', 'w') as f:
        json.dump({'suite': 'test_board_table', 'passed': passed, 'failed': failed, 'metrics': METRICS}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
