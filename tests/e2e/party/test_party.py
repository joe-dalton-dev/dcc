#!/usr/bin/env python3
"""Browser tests for the live party in the tracker (SPEC F4-AC2 to AC8, with AC1's hook and AC11's header check),
two or more browser contexts against `wrangler dev` running the demo config locally (lead decisions for F4).

Usage: node build.mjs && python3 tests/e2e/party/test_party.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Env:   DCC_PARTY_PORT (default: a free port)    DCC_PARTY_KEEP=1 keeps the temporary folder (state and logs)
Writes reports/test_party.json ({"suite","passed","failed","metrics"}), reports/party-wrangler.log and screenshots in
reports/party-shots/. Every check id starts with the AC id it covers. Exit code 1 if any check failed.

The server: `npx wrangler dev -c wrangler/demo.json --local --port <port> --local-upstream localhost:<port>
--var ORIGIN:http://localhost:<port> --persist-to <tmp>/state --env-file <tmp>/.dev.vars`, in its own process group,
stopped with it. The session key is 32 random bytes made for the run and written only to <tmp>/.dev.vars (outside
the repository, deleted afterwards), never committed. The demo has no Access, so nothing is bypassed.

The page is driven only through the data-testids in SPEC F4-AC1 (docs/TRACKER-UI.md "Party mode"), the stage 1
testids in docs/TRACKER-UI.md, window.__dccParty, and visible text the spec requires.

Readings (where SPEC F4 leaves a detail open; listed in the F4 test report):
P1  Links: the GM and invite links are the text, value or href of `link-gm` / `link-invite` (or of an element inside
    them), shaped `<ORIGIN>/p/<partyId>#gm=<secret>` and `#join=<secret>`, ORIGIN being http://localhost:<port> here.
P2  `party-start` on /tracker/ navigates to /p/<id> (a fragment may carry the secrets there; it must be gone after).
    The invite key `dccParty.v1.invite.<partyId>` holds the invite link (or its secret).
P3  `claim` (many) sits inside the crawler's `party-row`, or carries the crawler's id in `data-id`.
P4  A player is never shown `link-gm`; GM-only controls (`party-delete`, `link-reset-*`) are not rendered or disabled
    for a player. Read-only: on a crawler a player may not act on, every state-changing control is absent or disabled.
P5  `conn-state`: while connected it is either not rendered or its text says nothing of connecting, offline or a
    disconnect. While disconnected it says `Reconnecting…` and the state-changing controls listed in DISCONNECTED are
    in the DOM with `disabled` (TRACKER-UI: disabled controls stay in the DOM).
P6  A failed link exchange leaves the visitor without a session (GET /api/parties/<id>/me is 401) and with no `claim`.
P7  A GM link reset gives the caller a new cookie (F3-AC4), so the caller's page stays GM and does not show
    `signed-out`; every other device on the old GM link shows `signed-out`.
P8  Link resets are one click; a confirm() dialog, if the page uses one, is accepted. Delete is `party-delete`, then
    `party-delete-confirm`.
P9  "Zero console errors": page errors and console.error calls. Messages Chromium logs itself for a failed network
    request (`Failed to load resource`, `net::ERR_`, `WebSocket connection to ... failed`) are expected here (a 401 or
    404 answer, the server being restarted, the context set offline) and are not counted.
P10 Latency (AC4): from the click on device A (in-page timestamp just before el.click()) to the moment device B's
    DOM shows the new value (MutationObserver timestamp); both use performance.timeOrigin + performance.now().
P11 Wrangler rewrites the Origin header to the route's host (dcc.joedalton.us) unless `--local-upstream` names the
    local host, so the suite passes `--local-upstream localhost:<port>` (found 11 Dec 2026: without it every
    state-changing request is refused 403 `origin`).

H5 (joining, BL-1): sections t_h5_join and t_h5_state, on a party of their own, with the helpers, pinned testids
(join-screen, join-claim, join-import, join-import-go, join-msg) and readings J1-J7 in tests/support/h5_join.py.
"""
import sys, os, re, json, time, signal, socket, shutil, base64, secrets, tempfile, subprocess, traceback, copy, atexit
import urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import CSP_INIT  # noqa: E402
import v8cov  # noqa: E402
from zf_phone import open_fold  # noqa: E402  (SPEC ZF)
import h5_join as H5  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/party-shots'
os.makedirs(SHOTS, exist_ok=True)
SITE = ROOT + '/dist/site'
CONFIG = 'wrangler/demo.json'
ELL = '…'
ID_RE = r'[0-9a-f]{64}'

passed, failed, ERRORS, CSP_VIOLATIONS, OUTSIDE = [], [], [], [], []
METRICS = {}
S = {}  # state shared between sections: browser, contexts, pages, links, party id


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
    """Run a block of checks; if it crashes, record that as a failure and keep going."""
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
    def __init__(self):
        self.tmp = tempfile.mkdtemp(prefix='dcc-party-')
        self.port = int(os.environ.get('DCC_PARTY_PORT') or free_port())
        self.inspector = free_port()
        self.base = f'http://localhost:{self.port}'
        self.state = os.path.join(self.tmp, 'state')
        self.vars = os.path.join(self.tmp, '.dev.vars')
        key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')
        with open(self.vars, 'w') as f:
            f.write(f'SESSION_KEY={key}\n')
        os.chmod(self.vars, 0o600)
        self.proc = None
        self.log = open(REPORTS + '/party-wrangler.log', 'w')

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
                raise RuntimeError(f'wrangler dev exited with {self.proc.returncode} (see reports/party-wrangler.log)')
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
        self.log.write(f'== stopped {time.strftime("%H:%M:%S")}\n')
        self.log.flush()

    def cleanup(self):
        self.stop()
        if not os.environ.get('DCC_PARTY_KEEP'):
            shutil.rmtree(self.tmp, ignore_errors=True)


# ------------------------------------------------------------------ browser contexts
NOISE = re.compile(r'Failed to load resource|net::ERR_|WebSocket connection to .* failed', re.I)


def new_ctx(tag, vp=(1200, 900), scheme='light', state=None, ws_route=None):
    """A browser context limited to the local server, recording CSP violations, page errors and console errors."""
    browser = need('browser', 'the browser')
    base = need('base', 'the server')
    kw = {'viewport': {'width': vp[0], 'height': vp[1]}, 'color_scheme': scheme}
    if state is not None:
        kw['storage_state'] = state
    ctx = browser.new_context(**kw)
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
    v8cov.track(ctx)  # Chromium V8 coverage of the page scripts (review-F4 decision 7; tests/support/v8cov.py)
    if ws_route:
        ctx.route_web_socket('**/api/parties/*/ws', ws_route)
    ctx.sessions = []  # POST .../session requests seen in this context

    def on_page(p):
        p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
        p.on('console', lambda m: (m.type == 'error' and not NOISE.search(m.text)) and ERRORS.append(f'{tag} console: {m.text}'))
        p.on('dialog', lambda d: d.accept())
        p.on('request', lambda r: (r.method == 'POST' and r.url.endswith('/session')) and ctx.sessions.append(r.url))
    ctx.on('page', on_page)
    return ctx


def T(p, tid):
    return p.get_by_test_id(tid)


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def txt(loc):
    return loc.first.inner_text().strip() if loc.count() else ''


def num(s):
    m = re.search(r'[-−]?\d+', s or '')
    return int(m.group(0).replace('−', '-')) if m else None


def wait_for(fn, timeout=10.0, step=0.1, page=None):
    """Poll fn() until it is truthy; returns its last value. Waits through the page so Playwright handlers run."""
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


def fill(loc, v):
    loc.first.fill(str(v))
    loc.first.evaluate('e => e.blur()')


def tab(p, name):
    t = T(p, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        t.first.click()


def row(p, name):
    return p.locator('[data-testid="party-row"]').filter(has_text=f'Crawler {name}')


def on_strip(p):
    """W1-AC8: a claimed player has no Party tab (W1-AC1); crawlers are picked from the party strip on Fight (W1-AC3)."""
    return T(p, 'tab-party').count() == 0 and T(p, 'tab-status').count() > 0


def strip_items(p):
    return p.locator('[data-testid="party-strip-item"]')


def strip_pct(item):
    m = re.search(r'(\d+)\s*%', item.text_content() or '')
    return int(m.group(1)) if m else None


def strip_name(item):
    t = re.sub(r'\d+\s*%', ' ', item.text_content() or '')
    return re.sub(r'\s+', ' ', re.sub(r'\bYou\b', ' ', t)).strip()


def select(p, name):
    """Open a crawler's Status view: tap its name in the party list (not the row's centre, where `claim` may sit)."""
    if on_strip(p):
        tab(p, 'status')
        it = strip_items(p).filter(has_text=name).first
        it.wait_for(timeout=10000)
        it.click()
        return
    tab(p, 'party')
    r = row(p, name).first
    r.wait_for(timeout=10000)
    nm = r.locator('[data-testid="party-row-name"]')
    (nm.first if nm.count() else r).click()
    tab(p, 'status')


def rows(p):
    """name -> health text, from the party list (W1-AC8: name -> percent text, from the party strip, for a claimed player)."""
    if on_strip(p):
        tab(p, 'status')
        strip_items(p).first.wait_for(timeout=10000)
        return {strip_name(strip_items(p).nth(i)): str(strip_pct(strip_items(p).nth(i))) for i in range(strip_items(p).count())}
    tab(p, 'party')
    out = {}
    for i in range(p.locator('[data-testid="party-row"]').count()):
        r = p.locator('[data-testid="party-row"]').nth(i)
        n = txt(r.locator('[data-testid="party-row-name"]'))
        out[re.sub(r'^Crawler\s+', '', n)] = txt(r.locator('[data-testid="party-row-health"]'))
    return out


def health(p, name):
    """The crawler's health as a percent string, read the same way on every device (party-row-band, or the strip)."""
    if on_strip(p):
        return rows(p).get(name)
    tab(p, 'party')
    r = row(p, name).first
    m = re.search(r'(\d+)\s*%', txt(r.locator('[data-testid="party-row-band"]')) if r.count() else '')
    return m.group(1) if m else None


def hook(p, call):
    return p.evaluate(f'() => window.__dccParty ? window.__dccParty.{call} : undefined')


def version(p):
    try:
        return hook(p, 'version()')
    except Exception:  # noqa: BLE001
        return None


def connected(p):
    """P5: connected when conn-state is not rendered or says nothing of connecting, offline or a disconnect."""
    c = T(p, 'conn-state')
    if c.count() == 0 or not c.first.is_visible():
        return True
    return not re.search(r'connecting|offline|disconnect', txt(c), re.I)


def synced(*pages, timeout=10.0):
    """Wait until every page is connected and at the same party version; returns that version or None."""
    def same():
        vs = [version(p) for p in pages]
        return vs[0] if all(isinstance(v, int) for v in vs) and len(set(vs)) == 1 and all(connected(p) for p in pages) else None
    return wait_for(same, timeout, page=pages[0])


def link_of(p, tid, kind):
    """P1: the link held by link-gm / link-invite."""
    loc = T(p, tid)
    if loc.count() == 0:
        return None
    text = loc.first.evaluate("""(el) => { const out = []; const add = (v) => { if (v) out.push(String(v)); };
        const each = (e) => { add(e.value); add(e.getAttribute && e.getAttribute('href')); add(e.textContent); };
        each(el); el.querySelectorAll('input, textarea, a, output, code, span, div').forEach(each); return out.join('\\n'); }""")
    m = re.search(r'https?://[^\s"\'<>#]+/p/(' + ID_RE + r')#' + kind + r'=([A-Za-z0-9_-]+)', text or '')
    return {'url': m.group(0), 'id': m.group(1), 'secret': m.group(2)} if m else None


def storage(p):
    return p.evaluate("""() => { const o = {}; for (const s of [localStorage, sessionStorage])
        for (let i = 0; i < s.length; i++) { const k = s.key(i); o[(s === localStorage ? 'local:' : 'session:') + k] = s.getItem(k); }
        return o; }""")


def me_status(p, pid):
    return p.evaluate('async (id) => (await fetch(`/api/parties/${id}/me`)).status', pid)


def claim_button(p, name):
    r = row(p, name)
    inside = r.locator('[data-testid="claim"]')
    if inside.count():
        return inside.first
    rid = r.first.get_attribute('data-id') if r.count() else None
    return p.locator(f'[data-testid="claim"][data-id="{rid}"]').first if rid else None


def take_damage(p, name, amount):
    select(p, name)
    T(p, 'open-damage').first.click()
    fill(T(p, 'dmg-amount'), amount)
    if T(p, 'dmg-mode-normal').count():
        T(p, 'dmg-mode-normal').first.click()
    T(p, 'dmg-apply').first.click()


def open_party(ctx, url, ready=True):
    p = ctx.new_page()
    p.goto(url)
    if ready:  # W1-AC8: a claimed player's page shows the party strip, not the rows
        p.locator('[data-testid="party-row"], [data-testid="party-strip-item"]').first.wait_for(timeout=15000)
    return p


def enabled(loc):
    return loc.count() > 0 and any(loc.nth(i).is_enabled() and loc.nth(i).get_attribute('aria-disabled') != 'true'
                                   for i in range(loc.count()))


# state-changing controls on a crawler's Status view (stage 1 testids)
STATUS_CONTROLS = ['open-damage', 'open-heal', 'open-rest', 'combat-toggle', 'new-round', 'extra-action', 'ai-plus',
                   'ai-minus', 'pop-plus', 'pop-minus', 'reminder-add', 'status-cast-heal', 'dying-tick', 'standing-clear']
# P5: controls that must be in the DOM and disabled while a GM's page is disconnected (Dana, Status view)
DISCONNECTED = ['open-damage', 'open-heal', 'combat-toggle', 'new-round', 'ai-plus']


# ------------------------------------------------------------------ AC11 headers on the running demo
def t_headers():
    base = need('base', 'the server')
    for path in ['/', '/builder/', '/tracker/', '/api/parties/' + '0' * 64 + '/me']:
        r = subprocess.run(['node', 'scripts/check-headers.mjs', base + path, 'demo'], cwd=ROOT, capture_output=True,
                           text=True, timeout=60)
        check(f'F4-AC11 check-headers.mjs passes on {path} (wrangler dev, demo config)', r.returncode == 0,
              (r.stdout + r.stderr)[-500:])


# ------------------------------------------------------------------ AC2 start a party
def t_start():
    base = need('base', 'the server')
    A = new_ctx('A')
    S['A'] = A
    pA = A.new_page()
    S['sentA'] = []
    pA.on('websocket', lambda ws: ws.on('framesent', lambda payload: S['sentA'].append(payload)))
    pA.goto(base + '/tracker/')
    try:
        T(pA, 'party-start').first.wait_for(timeout=15000)
    except Exception:  # noqa: BLE001
        pass
    if not check('F4-AC2 /tracker/ shows "Start a live party" (party-start)', shown(T(pA, 'party-start')), pA.url):
        raise RuntimeError('no party-start')
    T(pA, 'party-start').first.click()
    try:
        pA.wait_for_url(re.compile(r'/p/' + ID_RE), timeout=15000)
    except Exception:  # noqa: BLE001
        pass
    m = re.search(r'/p/(' + ID_RE + ')', pA.url)
    if not check('F4-AC2 starting a party opens /p/<partyId> (64 lowercase hex)', m, pA.url):
        raise RuntimeError('no party page')
    pid = m.group(1)
    S['pid'], S['pA'] = pid, pA
    T(pA, 'party-links').first.wait_for(timeout=15000)
    gm, inv = link_of(pA, 'link-gm', 'gm'), link_of(pA, 'link-invite', 'join')
    check('F4-AC2 the page shows the GM link /p/<id>#gm=<secret> (link-gm)', gm and gm['id'] == pid, gm)
    check('F4-AC2 the page shows the invite link /p/<id>#join=<secret> (link-invite)', inv and inv['id'] == pid, inv)
    check('F4-AC2 the links start with the site origin', gm and inv and gm['url'].startswith(base + '/p/')
          and inv['url'].startswith(base + '/p/'), (gm, inv, base))
    check('F4-AC2 the GM link says "Keep this private"', re.search(r'keep this private', txt(T(pA, 'party-links')), re.I),
          txt(T(pA, 'party-links'))[:300])
    S['gm'], S['invite'] = gm, inv
    if not (gm and inv):
        raise RuntimeError('no links')
    check('F4-AC2 the GM and invite secrets differ', gm['secret'] != inv['secret'])
    wait_for(lambda: '#' not in pA.url, 5, page=pA)
    check('F4-AC2 F4-AC3 no secret is left in the address bar', gm['secret'] not in pA.url and inv['secret'] not in pA.url
          and pA.evaluate('location.hash') == '', pA.url)
    pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    names = sorted(rows(pA))
    check('F4-AC2 F3-AC1 the new party holds the three samples (Dana, Marcus, Sam)', names == ['Dana', 'Marcus', 'Sam'], names)
    check('F4-AC1 window.__dccParty has status(), version(), dropSocket(), dropAfterNextSend()',
          pA.evaluate("""() => !!window.__dccParty && ['status', 'version', 'dropSocket', 'dropAfterNextSend']
              .every((k) => typeof window.__dccParty[k] === 'function')"""))
    check('F4-AC2 the creator is GM: party-delete and the link resets are shown, no claim',
          shown(T(pA, 'party-delete')) and shown(T(pA, 'link-reset-gm')) and shown(T(pA, 'link-reset-invite'))
          and T(pA, 'claim').count() == 0)
    st = storage(pA)
    key = f'local:dccParty.v1.invite.{pid}'
    check(f'F4-AC2 the invite link is kept on the device (dccParty.v1.invite.{pid[:8]}…)', inv['secret'] in (st.get(key) or ''),
          {k: (v or '')[:80] for k, v in st.items()})
    check('F4-AC2 the GM link is not kept on the device (no storage value holds the GM secret)',
          not any(gm['secret'] in (v or '') for v in st.values()), list(st))
    check('F4-AC2 party mode keeps no crawler data on the device (no dccTracker.v1.crawler.* or log keys)',
          not any(k.startswith(('local:dccTracker.v1.crawler.', 'local:dccTracker.v1.log.')) for k in st), list(st))
    ck = [c for c in A.cookies() if c['name'] == f'__Host-dcc-{pid}']
    check('F4-AC2 F3-AC1 the creator holds the __Host- GM cookie (HttpOnly, Secure, SameSite=Lax, Path=/)',
          len(ck) == 1 and ck[0]['httpOnly'] and ck[0]['secure'] and ck[0]['sameSite'] == 'Lax' and ck[0]['path'] == '/', ck)
    pA.reload()
    pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    st = storage(pA)
    check('F4-AC2 after a reload the GM secret is still on no storage key', not any(gm['secret'] in (v or '') for v in st.values()))
    check('F4-AC2 after a reload the page is still the GM view of the party', shown(T(pA, 'party-delete')) and len(rows(pA)) == 3)
    pA.screenshot(path=f'{SHOTS}/gm-start.png', full_page=True)


# ------------------------------------------------------------------ AC3 open a link, join, claim
def t_join():
    pid, inv, pA = need('pid', 'a party'), need('invite', 'the invite link'), need('pA', 'the GM page')
    base = S['base']
    B = new_ctx('B', vp=(390, 800))
    S['B'] = B
    pB = B.new_page()
    # history.length as the document starts, before any page script (and so before the exchange) runs
    pB.add_init_script("window.__dccHist0 = history.length;")
    pB.goto(inv['url'])
    pB.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    wait_for(lambda: pB.evaluate('location.hash') == '', 5, page=pB)
    pB.wait_for_timeout(500)
    S['pB'] = pB
    check('F4-AC3 the invite link is traded once (one POST .../session)', len(B.sessions) == 1, B.sessions)
    check('F4-AC3 the fragment is removed (location.hash empty, no secret in the URL)',
          pB.evaluate('location.hash') == '' and inv['secret'] not in pB.url and pB.url.rstrip('/').endswith(f'/p/{pid}'), pB.url)
    # Lead reading: Chromium reports history.length 2 after one goto, so compare before and after the exchange.
    hist = pB.evaluate('[window.__dccHist0, history.length, location.hash]')
    base_page = B.new_page()
    base_page.goto(f'{base}/')
    plain = base_page.evaluate('history.length')
    base_page.close()
    check('F4-AC3 the fragment is removed with history.replaceState (no extra history entry)',
          isinstance(hist[0], int) and hist[1] == hist[0] and hist[1] <= plain and hist[2] == '',
          {'at document start': hist[0], 'after the exchange': hist[1], 'plain page, one goto': plain, 'hash': hist[2]})
    claims = T(pB, 'claim')
    wait_for(lambda: claims.count() == 3, 5, page=pB)
    check('F4-AC3 the player sees claim on each unclaimed crawler (3)', claims.count() == 3, claims.count())
    check('F4-AC3 P4 the player is not shown the GM link', link_of(pB, 'link-gm', 'gm') is None and not shown(T(pB, 'link-gm')))
    check('F4-AC3 P4 the player has no GM controls (party-delete, link resets)',
          not enabled(T(pB, 'party-delete')) and not enabled(T(pB, 'link-reset-gm')) and not enabled(T(pB, 'link-reset-invite')))
    st = storage(pB)
    check('F4-AC3 no storage value on the player device holds the invite secret except the invite key',
          all(inv['secret'] not in (v or '') or k == f'local:dccParty.v1.invite.{pid}' for k, v in st.items()), list(st))
    pB.reload()
    pB.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    pB.wait_for_timeout(500)
    check('F4-AC3 a reload trades nothing again (still one exchange) and keeps the player session',
          len(B.sessions) == 1 and T(pB, 'claim').count() == 3, (B.sessions, T(pB, 'claim').count()))

    # a wrong secret: traded once, fragment removed all the same, no session (P6)
    C = new_ctx('C-bad-link')
    pC = C.new_page()
    pC.goto(f'{base}/p/{pid}#join={"A" * 22}')
    wait_for(lambda: len(C.sessions) >= 1 and pC.evaluate('location.hash') == '', 10, page=pC)
    pC.wait_for_timeout(500)
    check('F4-AC3 a link with a wrong secret is traded once', len(C.sessions) == 1, C.sessions)
    check('F4-AC3 the fragment is removed even when the exchange fails', pC.evaluate('location.hash') == '' and '#' not in pC.url, pC.url)
    check('F4-AC3 P6 a failed exchange gives no session and no claim', me_status(pC, pid) == 401 and T(pC, 'claim').count() == 0,
          (me_status(pC, pid), T(pC, 'claim').count()))
    C.close()

    # claim Marcus; then the player acts only on Marcus
    btn = claim_button(pB, 'Marcus')
    if not check('F4-AC3 P3 Marcus has a claim button', btn is not None and btn.count() > 0):
        raise RuntimeError('no claim button')
    btn.click()
    wait_for(lambda: T(pB, 'claim').count() == 0, 10, page=pB)
    check('F4-AC3 after claiming, the player is offered no other claim', T(pB, 'claim').count() == 0, T(pB, 'claim').count())
    synced(pA, pB)
    h0 = health(pA, 'Marcus')
    take_damage(pB, 'Marcus', 4)
    wait_for(lambda: health(pA, 'Marcus') != h0 and health(pB, 'Marcus') == health(pA, 'Marcus'), 10, page=pA)
    check('F4-AC3 the player acts on its own crawler: damage on Marcus shows on both devices',
          health(pA, 'Marcus') != h0 and health(pB, 'Marcus') == health(pA, 'Marcus'), (h0, health(pA, 'Marcus'), health(pB, 'Marcus')))
    select(pB, 'Dana')
    pB.wait_for_timeout(300)
    check('F4-AC3 the player can see another crawler (Dana) read-only', shown(T(pB, 'health-now')), pB.url)
    live = [t for t in STATUS_CONTROLS if enabled(T(pB, t))]
    check('F4-AC3 P4 every state-changing control on another crawler is absent or disabled for the player', not live, live)
    tab(pB, 'roll')
    check('F4-AC3 P4 no roll on another crawler (roll-go absent or disabled)', not enabled(T(pB, 'roll-go')))
    tab(pB, 'edit')
    open_fold(pB, 'sheet-fold-add')  # ZF7-AC1: the player's Add a skill is a fold
    edits = [t for t in ('edit-name', 'edit-level', 'edit-health', 'remove-crawler', 'add-skill-go')
             if T(pB, t).count() and enabled(T(pB, t)) and T(pB, t).first.get_attribute('readonly') is None]
    check('F4-AC3 P4 no edit on another crawler (Edit inputs absent, disabled or read-only)', not edits, edits)
    select(pB, 'Marcus')
    check('F4-AC3 on its own crawler the player has the state-changing controls', enabled(T(pB, 'open-damage'))
          and enabled(T(pB, 'open-heal')))
    S['B_state'] = B.storage_state()
    pB.screenshot(path=f'{SHOTS}/player-390.png', full_page=True)


# ------------------------------------------------------------------ AC4 latency between two devices
def t_latency(n=20):
    pA, pB = need('pA', 'the GM page'), need('pB', 'the player page')
    select(pA, 'Dana')
    select(pB, 'Dana')
    synced(pA, pB)
    lat = []
    for i in range(n):
        v = num(txt(T(pA, 'ai-value')))
        btn = 'ai-plus' if i % 2 == 0 or v == 0 else 'ai-minus'
        target = v + 1 if btn == 'ai-plus' else v - 1
        pB.evaluate("""(target) => { window.__seen = null; if (window.__mo) window.__mo.disconnect();
            const check = () => { const e = document.querySelector('[data-testid="ai-value"]');
              const m = e && (e.textContent || '').match(/[-\\u2212]?\\d+/);
              if (window.__seen === null && m && Number(m[0].replace('\\u2212', '-')) === target) window.__seen = performance.timeOrigin + performance.now(); };
            window.__mo = new MutationObserver(check);
            window.__mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }); check(); }""", target)
        t0 = pA.evaluate("""(tid) => { const t = performance.timeOrigin + performance.now();
            document.querySelector(`[data-testid="${tid}"]`).click(); return t; }""", btn)
        seen = wait_for(lambda: pB.evaluate('window.__seen'), 5, step=0.02, page=pB)
        wait_for(lambda: num(txt(T(pA, 'ai-value'))) == target, 5, page=pA)
        lat.append(round(seen - t0, 1) if seen else None)
    pB.evaluate('() => window.__mo && window.__mo.disconnect()')
    got = sorted(x for x in lat if x is not None)
    missing = lat.count(None)
    p95 = got[max(0, int(round(0.95 * len(got))) - 1)] if got else None
    METRICS['F4-AC4 latency ms'] = {'samples': lat, 'p95': p95, 'max': got[-1] if got else None, 'n': n}
    print(f'# F4-AC4 latency over {n} changes: p95 {p95} ms, max {got[-1] if got else None} ms', flush=True)
    check(f'F4-AC4 every one of {n} changes on device A shows on device B', missing == 0, lat)
    check(f'F4-AC4 a change on one device shows on the other within 1 s (p95 {p95} ms, recorded)', p95 is not None and p95 <= 1000, lat)
    check(f'F4-AC4 ... and the maximum is within 1 s too (max {got[-1] if got else None} ms, recorded)',
          got and got[-1] <= 1000 and not missing, lat)


# ------------------------------------------------------------------ AC5 stale on a concurrent edit
def t_stale():
    pA, pid = need('pA', 'the GM page'), need('pid', 'a party')
    held, hold = [], {'on': False}

    def route(ws):
        srv = ws.connect_to_server()
        ws.on_message(lambda m: srv.send(m))

        def down(m):
            if hold['on']:
                held.append((ws, m))
            else:
                ws.send(m)
        srv.on_message(down)
    B2 = new_ctx('B2-held', state=need('B_state', 'the player session'), ws_route=route)
    pB2 = open_party(B2, f'{S["base"]}/p/{pid}')
    synced(pA, pB2)
    select(pA, 'Marcus')
    select(pB2, 'Marcus')
    h0 = health(pA, 'Marcus')
    hold['on'] = True
    take_damage(pA, 'Marcus', 6)
    wait_for(lambda: health(pA, 'Marcus') != h0, 10, page=pA)
    hA = health(pA, 'Marcus')
    take_damage(pB2, 'Marcus', 2)  # from the same ver: B2 has not seen A's change
    pB2.wait_for_timeout(800)
    hold['on'] = False
    for ws, m in held:
        ws.send(m)
    held.clear()
    banner = wait_for(lambda: shown(T(pB2, 'stale-banner')), 10, page=pB2)
    check('F4-AC5 the device whose change came second shows stale-banner', banner)
    wait_for(lambda: health(pB2, 'Marcus') == hA, 10, page=pB2)
    check('F4-AC5 ... with the current state (Marcus as the first device left it)', health(pB2, 'Marcus') == hA,
          (h0, hA, health(pB2, 'Marcus')))
    pA.wait_for_timeout(1000)
    check('F4-AC5 nothing is overwritten: the first change stands, the second is not applied', hA != h0 and health(pA, 'Marcus') == hA
          and health(S['pB'], 'Marcus') == hA, (h0, hA, health(pA, 'Marcus'), health(S['pB'], 'Marcus')))
    pB2.screenshot(path=f'{SHOTS}/stale.png', full_page=True)
    B2.close()


# ------------------------------------------------------------------ AC6 reconnect and resend
def op_ids(frames):
    out = []
    for f in frames:
        try:
            m = json.loads(f)
        except Exception:  # noqa: BLE001
            continue
        o = m.get('op') if isinstance(m, dict) and isinstance(m.get('op'), dict) else m
        if isinstance(o, dict) and o.get('opId'):
            out.append((o.get('opId'), o.get('type')))
    return out


def t_reconnect():
    A, pA, pB = need('A', 'the GM context'), need('pA', 'the GM page'), need('pB', 'the player page')
    select(pA, 'Dana')
    select(pB, 'Dana')
    synced(pA, pB)
    A.set_offline(True)
    pA.evaluate('() => window.__dccParty.dropSocket()')
    say = wait_for(lambda: ('Reconnecting' in txt(T(pA, 'conn-state'))) and txt(T(pA, 'conn-state')), 10, page=pA)
    check('F4-AC6 while disconnected, conn-state says "Reconnecting…"', say and ('Reconnecting' + ELL) in say, say)
    pA.wait_for_timeout(1500)
    live = [t for t in DISCONNECTED if T(pA, t).count() == 0 or enabled(T(pA, t))]
    check('F4-AC6 P5 while disconnected, the state-changing controls are in the DOM and disabled', not live, live)
    check('F4-AC6 still Reconnecting… after 1.5 s offline', 'Reconnecting' in txt(T(pA, 'conn-state')), txt(T(pA, 'conn-state')))
    A.set_offline(False)
    v = synced(pA, pB, timeout=30)
    check('F4-AC6 back online, the page reconnects and catches up (same version as the other device)', v is not None,
          (version(pA), version(pB), txt(T(pA, 'conn-state'))))

    # dropAfterNextSend: the op goes out, the socket drops before the ack; it is resent once, applied once
    v0 = num(txt(T(pA, 'ai-value')))
    n0 = len(S['sentA'])
    pA.evaluate('() => window.__dccParty.dropAfterNextSend()')
    T(pA, 'ai-plus').first.click()
    synced(pA, pB, timeout=30)
    wait_for(lambda: num(txt(T(pA, 'ai-value'))) == v0 + 1 and num(txt(T(pB, 'ai-value'))) == v0 + 1, 10, page=pA)
    pA.wait_for_timeout(1500)
    a, b = num(txt(T(pA, 'ai-value'))), num(txt(T(pB, 'ai-value')))
    check('F4-AC6 with dropAfterNextSend() the change appears exactly once on the device that sent it', a == v0 + 1, (v0, a))
    check('F4-AC6 ... and exactly once on the other device', b == v0 + 1, (v0, b))
    ids = [i for i, t in op_ids(S['sentA'][n0:]) if t == 'adjust']
    check('F4-AC6 the unacknowledged op is resent with the same opId after the reconnect', len(ids) >= 2 and len(set(ids)) == 1, ids)
    pB.reload()
    pB.locator('[data-testid="party-row"], [data-testid="party-strip-item"]').first.wait_for(timeout=15000)  # W1-AC8
    select(pB, 'Dana')
    check('F4-AC6 the server holds the change once (after a reload)', num(txt(T(pB, 'ai-value'))) == v0 + 1, num(txt(T(pB, 'ai-value'))))


# ------------------------------------------------------------------ review-F4 (lead decisions 5, 6 and 8)
# Readings for these sections (listed in the test report):
# R1 M4 note: visible text matching "DM of this game" (ZF AC-S3) (the decision's wording: "You're the GM of this party; share
#    the invite link instead"), anywhere on the page.
# R2 M5 "never in a URL": no main-frame URL Playwright reports (framenavigated, same-document changes included), no
#    URL given to history.pushState / replaceState, no location.href at the start of any document, no request URL
#    and no entry of the tab's history (CDP Page.getNavigationHistory) holds the GM secret or `#gm=`.
# R3 L1 is driven by a WebSocket route that holds the server's `event` frames and, right after the first op's
#    `ack`, adds `{"type":"rejected","opId":null,"code":"invalid"}` (what the server sends for an unreadable frame).
# R4 L2 is driven by holding every frame from the server while the GM taps twice (the second op is queued behind
#    the first, TRACKER-UI "Ops are sent one at a time"); a disconnected page can't act (AC6), so the queue is made
#    while connected, and the "disconnected" case drops the socket (offline) right after the two taps. Two taps on
#    one device are not a conflict (both apply); a change from another device that lands between them, before the
#    queued op is sent, makes the queued op `stale` (AC5: nothing is overwritten).
def frame_type(m):
    try:
        d = json.loads(m)
    except Exception:  # noqa: BLE001
        return None
    return d.get('type') if isinstance(d, dict) else None


def click_now(p, tid):
    """Click a control at once (no waiting for it to be enabled); returns whether it was enabled."""
    return p.evaluate("""(tid) => { const e = document.querySelector(`[data-testid="${tid}"]`);
        if (!e) return null; const on = !e.disabled && e.getAttribute('aria-disabled') !== 'true'; e.click(); return on; }""", tid)


def ai(p):
    return num(txt(T(p, 'ai-value')))


def t_m4_gm_opens_invite():
    """Decision 5 (M4): the GM opening their own invite link in the same browser stays GM; nothing is traded.
    The browser is a copy of the GM's (its cookies and storage), so a page that wrongly trades the link can't spoil the
    GM context the later sections use."""
    pA, pid, inv = need('pA', 'the GM page'), need('pid', 'a party'), need('invite', 'the invite link')
    A = new_ctx('M4-gm-browser', state=need('A', 'the GM context').storage_state())
    name = f'__Host-dcc-{pid}'
    before = [c['value'] for c in A.cookies() if c['name'] == name]
    n0 = len(A.sessions)
    p = A.new_page()
    p.goto(inv['url'])
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    wait_for(lambda: p.evaluate('location.hash') == '', 5, page=p)
    note = wait_for(lambda: re.search(r'DM of this game', p.locator('body').inner_text(), re.I), 5, page=p)
    p.wait_for_timeout(500)
    check('F4-AC3 (review-F4) M4 the GM opening the invite link in the same browser trades nothing (no POST .../session)',
          len(A.sessions) == n0, A.sessions[n0:])
    check('F4-AC3 (review-F4) M4 ... the fragment is removed', p.evaluate('location.hash') == '' and inv['secret'] not in p.url, p.url)
    check('F4-AC3 (review-F4) M4 ... the page says "You\'re the DM of this game; share the invite link instead" (ZB3-AC1, ZF AC-S3)', note,
          p.locator('body').inner_text()[:300])
    me = p.evaluate('async (id) => { const r = await fetch(`/api/parties/${id}/me`); return [r.status, await r.text()]; }', pid)
    role = None
    try:
        role = json.loads(me[1]).get('role')
    except Exception:  # noqa: BLE001
        pass
    after = [c['value'] for c in A.cookies() if c['name'] == name]
    check('F4-AC3 (review-F4) M4 ... the browser stays GM: /me says gm, the GM cookie is unchanged, the GM controls show',
          me[0] == 200 and role == 'gm' and after == before and shown(T(p, 'party-delete')) and T(p, 'claim').count() == 0,
          {'me': me, 'cookie unchanged': after == before, 'claim': T(p, 'claim').count()})
    check('F4-AC3 (review-F4) M4 ... and the GM still holds the GM link controls', me_status(pA, pid) == 200 and shown(T(p, 'link-reset-gm')))
    A.close()


def t_m5_no_secret_in_url():
    """Decision 6 (M5): "Start a live party" never puts the GM secret in a URL; the links come from memory."""
    base = need('base', 'the server')
    M = new_ctx('M5-start')
    log = []
    M.expose_binding('__dccUrlLog', lambda source, kind, url: log.append(f'{kind} {url}'))
    M.add_init_script("""(() => { const log = (k, u) => { try { window.__dccUrlLog(k, new URL(String(u), location.href).href); } catch (e) {} };
      log('document', location.href);
      for (const m of ['pushState', 'replaceState']) { const o = history[m];
        history[m] = function (s, t, u) { if (u !== undefined && u !== null) log(m, u); return o.apply(this, arguments); }; }
      addEventListener('hashchange', () => log('hashchange', location.href));
      addEventListener('popstate', () => log('popstate', location.href)); })();""")
    p = M.new_page()
    p.on('framenavigated', lambda f: f == p.main_frame and log.append(f'framenavigated {f.url}'))
    p.on('request', lambda r: log.append(f'request {r.url}'))
    hrefs = []
    p.on('load', lambda: hrefs.append(p.evaluate('location.href')))
    p.goto(base + '/tracker/')
    T(p, 'party-start').first.wait_for(timeout=15000)
    T(p, 'party-start').first.click()
    p.wait_for_url(re.compile(r'/p/' + ID_RE), timeout=15000)
    T(p, 'party-links').first.wait_for(timeout=15000)
    gm = wait_for(lambda: link_of(p, 'link-gm', 'gm'), 10, page=p)
    inv = link_of(p, 'link-invite', 'join')
    p.wait_for_timeout(1000)
    hrefs.append(p.evaluate('location.href'))
    cdp = M.new_cdp_session(p)
    hist = [e['url'] for e in cdp.send('Page.getNavigationHistory')['entries']]
    check('F4-AC2 (review-F4) M5 after "Start a live party" the page shows both links, from memory', gm and inv, (gm, inv))
    if not gm:
        M.close()
        return
    pid = gm['id']
    leaks = [x for x in log + hrefs + hist if gm['secret'] in x or '#gm=' in x]
    check('F4-AC2 (review-F4) M5 no URL ever held the GM secret: navigations, history.pushState/replaceState, location.href '
          'at every document start and load, requests', not leaks, leaks[:6])
    check('F4-AC2 (review-F4) M5 no entry of the tab\'s history holds the GM secret (CDP Page.getNavigationHistory)',
          not any(gm['secret'] in u or '#gm=' in u for u in hist), hist)
    check('F4-AC2 (review-F4) M5 the GM link was not traded: no POST .../session (the create answer gave the cookie)',
          not M.sessions, M.sessions)
    check('F4-AC2 (review-F4) M5 /p/<id> was opened without a fragment', p.url.rstrip('/').endswith(f'/p/{pid}') and '#' not in p.url, p.url)
    st = storage(p)
    check('F4-AC2 (review-F4) M5 the GM secret is in no storage key', not any(gm['secret'] in (v or '') for v in st.values()), list(st))
    p.reload()
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    p.wait_for_timeout(500)
    check('F4-AC2 (review-F4) M5 a reload of /p/<id> is still the GM view, by the cookie alone (no exchange)',
          shown(T(p, 'party-delete')) and me_status(p, pid) == 200 and not M.sessions, M.sessions)
    hist = [e['url'] for e in cdp.send('Page.getNavigationHistory')['entries']]
    leaks = [x for x in log + hist if gm['secret'] in x or '#gm=' in x]
    check('F4-AC2 (review-F4) M5 ... and still no URL or history entry holds the GM secret', not leaks, leaks[:6])
    M.close()


def gm_device(tag, route):
    """A second GM device on the party (the GM's saved cookies), with a WebSocket route, on Dana's Status view."""
    pid, pA = need('pid', 'a party'), need('pA', 'the GM page')
    G = new_ctx(tag, state=need('A', 'the GM context').storage_state(), ws_route=route)
    pG = open_party(G, f'{S["base"]}/p/{pid}')
    synced(pA, pG)
    select(pA, 'Dana')
    select(pG, 'Dana')
    return G, pG


def t_l1_null_rejected():
    """Decision 8 (L1): a `rejected` with no opId never rejects an op that already has its ack."""
    pA = need('pA', 'the GM page')
    ctl = {'hold': False, 'inject': False, 'injected': False}
    held = []

    def route(ws):
        srv = ws.connect_to_server()
        ws.on_message(lambda m: srv.send(m))

        def down(m):
            t = frame_type(m)
            if ctl['hold'] and t == 'event':
                held.append((ws, m))
                return
            ws.send(m)
            if ctl['inject'] and t == 'ack':
                ctl['inject'] = False
                ws.send(json.dumps({'type': 'rejected', 'opId': None, 'code': 'invalid'}))
                ctl['injected'] = True
        srv.on_message(down)
    G, pG = gm_device('L1-null-rejected', route)
    v0 = ai(pG)
    ctl.update(hold=True, inject=True)
    click_now(pG, 'ai-plus')
    got = wait_for(lambda: ctl['injected'], 10, page=pG)
    pG.wait_for_timeout(300)
    on = click_now(pG, 'ai-plus')
    pG.wait_for_timeout(800)
    ctl['hold'] = False
    for ws, m in held:
        ws.send(m)
    held.clear()
    synced(pA, pG, timeout=15)
    wait_for(lambda: ai(pG) == v0 + 2 and ai(pA) == v0 + 2, 10, page=pG)
    pG.wait_for_timeout(1000)
    detail = {'ai before': v0, 'device': ai(pG), 'other device': ai(pA), 'rejected sent': got,
              'second tap enabled': on, 'stale-banner': shown(T(pG, 'stale-banner'))}
    check('F4-AC6 (review-F4) L1 a rejected with opId null after an ack does not drop the acknowledged op: both taps apply '
          '(+2 on both devices)', ai(pG) == v0 + 2 and ai(pA) == v0 + 2, detail)
    check('F4-AC6 (review-F4) L1 ... and the op queued behind it is not sent early (no stale-banner)',
          not shown(T(pG, 'stale-banner')), detail)
    pend = pG.evaluate('() => window.__dccParty && window.__dccParty.pending ? window.__dccParty.pending() : null')
    check('F4-AC6 (review-F4) L1 ... nothing is left pending afterwards (__dccParty.pending() is 0)', pend == 0, pend)
    G.close()


def t_l2_base_when_acted():
    """Decision 8 (L2): an op's base is the crawler's ver when the user acted, not when the op is sent."""
    pA = need('pA', 'the GM page')
    ctl = {'hold': False}
    held = []

    def route(ws):
        srv = ws.connect_to_server()
        ws.on_message(lambda m: srv.send(m))

        def down(m):
            if ctl['hold']:
                held.append((ws, m))
            else:
                ws.send(m)
        srv.on_message(down)

    def release():
        ctl['hold'] = False
        for ws, m in held:
            ws.send(m)
        held.clear()
    G, pG = gm_device('L2-queued', route)

    # (a) two taps on one device, the second queued behind the first: no conflict, both apply
    v0 = ai(pG)
    ctl['hold'] = True
    click_now(pG, 'ai-plus')
    pG.wait_for_timeout(400)
    on = click_now(pG, 'ai-plus')
    pG.wait_for_timeout(400)
    release()
    synced(pA, pG, timeout=15)
    wait_for(lambda: ai(pG) == v0 + 2 and ai(pA) == v0 + 2, 10, page=pG)
    pG.wait_for_timeout(800)
    check('F4-AC5 (review-F4) L2 two taps on one device, the second queued behind the first: both apply, no stale-banner',
          ai(pG) == v0 + 2 and ai(pA) == v0 + 2 and not shown(T(pG, 'stale-banner')),
          {'before': v0, 'device': ai(pG), 'other': ai(pA), 'second tap enabled': on, 'stale': shown(T(pG, 'stale-banner'))})

    # (b) the same, with another device's change to the crawler landing between the two: the second is stale
    synced(pA, pG)
    v1, h1 = ai(pG), health(pA, 'Dana')
    select(pA, 'Dana')
    select(pG, 'Dana')
    ctl['hold'] = True
    click_now(pG, 'ai-plus')
    pG.wait_for_timeout(400)
    on = click_now(pG, 'ai-plus')  # queued; made from the view before the other device's change
    pG.wait_for_timeout(300)
    take_damage(pA, 'Dana', 5)  # enough to empty at least one health slot, so the change shows in the list
    wait_for(lambda: health(pA, 'Dana') != h1, 10, page=pA)
    h2 = health(pA, 'Dana')
    select(pA, 'Dana')
    release()
    stale = wait_for(lambda: shown(T(pG, 'stale-banner')), 10, page=pG)
    synced(pA, pG, timeout=15)
    pG.wait_for_timeout(1000)
    detail = {'ai before': v1, 'device': ai(pG), 'other': ai(pA), 'health before': h1, 'after the other change': h2,
              'device health': health(pG, 'Dana'), 'second tap enabled': on}
    check('F4-AC5 (review-F4) L2 a queued op made before another device changed the crawler is refused stale (stale-banner)',
          stale, detail)
    select(pG, 'Dana')
    select(pA, 'Dana')
    check('F4-AC5 (review-F4) L2 ... nothing is overwritten: the first tap and the other device\'s change stand, the queued '
          'tap does not apply', ai(pG) == v1 + 1 and ai(pA) == v1 + 1 and h2 != h1 and health(pG, 'Dana') == h2, detail)
    G.close()

    # (c) the same across a disconnect: two taps (the second queued), the socket drops before any answer, the other
    # device changes the crawler, then the page reconnects (snapshot, the first op resent and found applied): the
    # queued tap was made from the view before the other change, so it is refused stale, not applied over it
    G2, pG2 = gm_device('L2-disconnected', route)
    synced(pA, pG2)
    v2, h3 = ai(pG2), health(pA, 'Dana')
    select(pA, 'Dana')
    ctl['hold'] = True
    click_now(pG2, 'ai-plus')
    pG2.wait_for_timeout(400)
    on = click_now(pG2, 'ai-plus')
    pG2.wait_for_timeout(300)
    G2.set_offline(True)
    pG2.evaluate('() => window.__dccParty.dropSocket()')
    held.clear()  # the frames of the dropped socket never arrive
    ctl['hold'] = False
    wait_for(lambda: 'Reconnecting' in txt(T(pG2, 'conn-state')), 10, page=pG2)
    take_damage(pA, 'Dana', 5)
    wait_for(lambda: health(pA, 'Dana') != h3, 10, page=pA)
    h4 = health(pA, 'Dana')
    select(pA, 'Dana')
    G2.set_offline(False)
    stale = wait_for(lambda: shown(T(pG2, 'stale-banner')), 30, page=pG2)
    synced(pA, pG2, timeout=30)
    pG2.wait_for_timeout(1000)
    select(pG2, 'Dana')
    detail = {'ai before': v2, 'device': ai(pG2), 'other': ai(pA), 'health before': h3, 'after the other change': h4,
              'device health': health(pG2, 'Dana'), 'second tap enabled': on}
    check('F4-AC5 F4-AC6 (review-F4) L2 across a disconnect: the queued tap, made before another device\'s change, is '
          'refused stale after the reconnect (stale-banner)', stale, detail)
    select(pG2, 'Dana')
    check('F4-AC5 F4-AC6 (review-F4) L2 ... the first tap applies once, the other device\'s change stands, the queued '
          'tap does not apply', ai(pG2) == v2 + 1 and ai(pA) == v2 + 1 and h4 != h3 and health(pG2, 'Dana') == h4, detail)
    G2.close()


# ------------------------------------------------------------------ AC8 names with markup
def make_hostile_code():
    golden = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
    d = copy.deepcopy(next(c['draft'] for c in golden if c['id'] == 1))
    d['n'] = '<img src=x onerror="window.__xss=1">Rex'
    d['no'] = '6660667'
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "process.stdout.write(R.encode(d));")
    return subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(d), capture_output=True,
                          text=True, check=True).stdout


HOSTILE = '<img src=x onerror="window.__xss=1">Rex'


def t_markup():
    pA, pB = need('pA', 'the GM page'), need('pB', 'the player page')
    tab(pA, 'party')
    fill(T(pA, 'import-code'), make_hostile_code())
    T(pA, 'import-add').first.click()
    for _ in range(10):
        if shown(T(pA, 'cw-prompt')):
            T(pA, 'cw-confirm').first.click()
        elif shown(T(pA, 'dup-prompt')):
            T(pA, 'dup-keep').first.click()
        else:
            break
    for p, who in ((pA, 'GM'), (pB, 'player')):
        ok = wait_for(lambda: HOSTILE in rows(p), 10, page=p)
        check(f'F4-AC8 a name with markup shows as text on the {who} device', ok, list(rows(p)))
        check(f'F4-AC8 ... no element was made from it on the {who} device (no img src=x, window.__xss unset)',
              p.evaluate('() => window.__xss === undefined && !document.querySelector(\'img[src="x"]\')'))
    # ZD16: a claimed player's header always names their own crawler, so the check reads the selected crawler's chip.
    select(pB, HOSTILE)
    cur = pB.locator('[data-testid="party-strip-item"][aria-current="true"]')
    check('F4-AC8 the markup name shows as text on the selected crawler of the other device', HOSTILE in (cur.first.text_content() or ''),
          cur.first.text_content())


# ------------------------------------------------------------------ axe on the party screens
AXE = next((x for x in [ROOT + '/vendor/node_modules/axe-core/axe.min.js'] if os.path.exists(x)), None)


def axe(p):
    p.evaluate(open(AXE, encoding='utf-8').read())
    return p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def t_axe():
    pid = need('pid', 'a party')
    need('invite', 'the invite link')
    if not check('F4 axe-core available (vendor/node_modules/axe-core)', AXE):
        return
    gm_state = need('A', 'the GM context').storage_state()
    for vp in ((1200, 900), (390, 800)):
        for scheme in ('light', 'dark'):
            tag = f'{vp[0]}-{scheme}'
            G = new_ctx(f'axe-gm-{tag}', vp=vp, scheme=scheme, state=gm_state)
            p = open_party(G, f'{S["base"]}/p/{pid}')
            synced(p)
            tab(p, 'party')
            v = axe(p)
            check(f'F4 F1-AC10 axe: the GM party view has no violations ({tag})', not v, '; '.join(v)[:700])
            p.screenshot(path=f'{SHOTS}/gm-party-{tag}.png', full_page=True)
            G.close()
            P = new_ctx(f'axe-player-{tag}', vp=vp, scheme=scheme)
            p = open_party(P, S['invite']['url'])
            wait_for(lambda: T(p, 'claim').count() > 0, 10, page=p)
            v = axe(p)
            check(f'F4 F1-AC10 axe: the player party view with claim has no violations ({tag})', not v, '; '.join(v)[:700])
            if vp[0] == 390:
                sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
                check(f'F4 F1-AC10 no sideways scroll on the party view at 390 px ({scheme})', sw[0] <= sw[1] + 1, sw)
            p.screenshot(path=f'{SHOTS}/player-party-{tag}.png', full_page=True)
            P.close()


# ------------------------------------------------------------------ AC7 survive restarts
def t_survive(pw, server):
    pid, gm = need('pid', 'a party'), need('gm', 'the GM link')
    pA, pB = need('pA', 'the GM page'), need('pB', 'the player page')
    synced(pA, pB)
    before, ver = rows(pA), version(pA)
    a_state, b_state = S['A'].storage_state(), S['B'].storage_state()

    # a browser restart: cookies saved and loaded into a new browser
    S['browser'].close()
    S['browser'] = pw.chromium.launch()
    A = new_ctx('A2', state=a_state)
    pA = open_party(A, f'{S["base"]}/p/{pid}')
    B = new_ctx('B2', vp=(390, 800), state=b_state)
    pB = open_party(B, f'{S["base"]}/p/{pid}')
    S.update(A=A, pA=pA, B=B, pB=pB)
    synced(pA, pB)
    check('F4-AC7 after a browser restart the GM is back as GM without a link (cookie only, no exchange)',
          shown(T(pA, 'party-delete')) and not A.sessions, A.sessions)
    check('F4-AC7 after a browser restart the player is back on its crawler (no claim offered, Marcus editable)',
          T(pB, 'claim').count() == 0, T(pB, 'claim').count())
    check('F4-AC7 after a browser restart the party is unchanged', rows(pA) == before and version(pA) == ver, (before, rows(pA)))

    # a server restart (wrangler dev --persist-to)
    server.stop()
    down = wait_for(lambda: 'Reconnecting' in txt(T(pA, 'conn-state')), 15, page=pA)
    check('F4-AC7 F4-AC6 while the server is down the page says Reconnecting…', down, txt(T(pA, 'conn-state')))
    server.start()
    v = synced(pA, pB, timeout=45)
    check('F4-AC7 after a server restart both devices reconnect on their own', v is not None, (version(pA), version(pB)))
    check('F4-AC7 after a server restart the party is unchanged (--persist-to)', rows(pA) == before and version(pA) == ver,
          (before, rows(pA), ver, version(pA)))
    pA.reload()
    pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    check('F4-AC7 after a server restart a reload shows the same party', rows(pA) == before, rows(pA))

    # the GM link in a fresh context
    G2 = new_ctx('G2-gm-link')
    pG = open_party(G2, gm['url'])
    wait_for(lambda: pG.evaluate('location.hash') == '', 5, page=pG)
    synced(pG, pA)
    check('F4-AC7 the GM link in a fresh context opens the party as GM', shown(T(pG, 'party-delete')) and rows(pG) == before,
          rows(pG))
    check('F4-AC7 F4-AC3 ... traded once, fragment removed', len(G2.sessions) == 1 and pG.evaluate('location.hash') == '',
          (G2.sessions, pG.url))
    S.update(G2=G2, pG=pG)


# ------------------------------------------------------------------ AC8 link resets and delete
def t_resets():
    pid, pA, pB, pG = need('pid', 'a party'), need('pA', 'the GM page'), need('pB', 'the player page'), need('pG', 'a second GM page')
    old_inv, old_gm = S['invite'], S['gm']
    synced(pA, pB, pG)

    T(pA, 'link-reset-invite').first.click()
    out = wait_for(lambda: shown(T(pB, 'signed-out')), 10, page=pB)
    check('F4-AC8 an invite link reset shows signed-out on the player device', out)
    check('F4-AC8 ... the GM devices stay signed in', not shown(T(pA, 'signed-out')) and not shown(T(pG, 'signed-out')))
    new_inv = wait_for(lambda: (lambda x: x if x and x['secret'] != old_inv['secret'] else None)(link_of(pA, 'link-invite', 'join')), 10, page=pA)
    check('F4-AC8 F4-AC2 the GM is shown the new invite link', new_inv, link_of(pA, 'link-invite', 'join'))
    st = storage(pA)
    check('F4-AC2 the device keeps the new invite link', new_inv and new_inv['secret'] in (st.get(f'local:dccParty.v1.invite.{pid}') or ''))
    D = new_ctx('D-old-invite')
    pD = D.new_page()
    pD.goto(old_inv['url'])
    wait_for(lambda: len(D.sessions) >= 1, 10, page=pD)
    pD.wait_for_timeout(500)
    check('F4-AC8 F4-AC3 the old invite link no longer joins (no session, no claim)', me_status(pD, pid) == 401
          and T(pD, 'claim').count() == 0 and pD.evaluate('location.hash') == '')
    D.close()
    if new_inv:
        E = new_ctx('E-new-invite')
        pE = open_party(E, new_inv['url'])
        wait_for(lambda: T(pE, 'claim').count() > 0, 10, page=pE)
        n = len(rows(pE))
        check(f'F4-AC8 F3-AC4 the new invite link joins, and the reset released every claim (all {n} crawlers claimable)',
              n >= 3 and T(pE, 'claim').count() == n, (T(pE, 'claim').count(), n))
        S.update(E=E, pE=pE)

    T(pA, 'link-reset-gm').first.click()
    out = wait_for(lambda: shown(T(pG, 'signed-out')), 10, page=pG)
    check('F4-AC8 a GM link reset shows signed-out on the other GM device', out)
    pA.wait_for_timeout(2000)
    check('F4-AC8 P7 the GM who reset keeps GM (new cookie), with no signed-out', not shown(T(pA, 'signed-out'))
          and shown(T(pA, 'party-delete')) and me_status(pA, pid) == 200)
    new_gm = link_of(pA, 'link-gm', 'gm')
    check('F4-AC8 the GM is shown the new GM link', new_gm and new_gm['secret'] != old_gm['secret'], new_gm)
    st = storage(pA)
    check('F4-AC2 the new GM link is not kept on the device', not new_gm or not any(new_gm['secret'] in (v or '') for v in st.values()))
    F = new_ctx('F-old-gm')
    pF = F.new_page()
    pF.goto(old_gm['url'])
    wait_for(lambda: len(F.sessions) >= 1, 10, page=pF)
    pF.wait_for_timeout(500)
    check('F4-AC8 the old GM link no longer signs in', me_status(pF, pid) == 401 and not shown(T(pF, 'party-delete')))
    F.close()


def t_delete():
    pid, pA = need('pid', 'a party'), need('pA', 'the GM page')
    base = S['base']
    pE = S.get('pE')
    # the cookie a device held before the delete (lead reading: party-missing and /me 404 are for such a cookie)
    held = [c for c in S['A'].cookies() if c['name'] == f'__Host-dcc-{pid}']
    check('F4-AC8 the GM device holds a cookie before the delete', len(held) == 1, held)
    T(pA, 'party-delete').first.click()
    T(pA, 'party-delete-confirm').first.wait_for(timeout=5000)
    T(pA, 'party-delete-confirm').first.click()
    check('F4-AC8 a deleted party shows party-missing on the GM device', wait_for(lambda: shown(T(pA, 'party-missing')), 10, page=pA))
    if pE:
        check('F4-AC8 ... and on a player device', wait_for(lambda: shown(T(pE, 'party-missing')), 10, page=pE))
    check('F3-AC15 F4-AC8 the GM cookie is cleared', not [c for c in S['A'].cookies() if c['name'] == f'__Host-dcc-{pid}'])
    pA.screenshot(path=f'{SHOTS}/party-missing.png', full_page=True)

    # /me with the cookie held before the delete: 404 (checked from the home page, which does not call /me itself)
    held_state = {'cookies': held, 'origins': []}
    M = new_ctx('M-held-cookie-me', state=held_state)
    pM = M.new_page()
    pM.goto(f'{base}/')
    check('F3-AC15 F4-AC8 /me answers 404 for the deleted party (cookie held before the delete)', me_status(pM, pid) == 404,
          me_status(pM, pid))
    M.close()

    # a device that held a valid cookie opens the deleted party later: party-missing
    H = new_ctx('H-held-cookie', state=held_state)
    pH = H.new_page()
    pH.goto(f'{base}/p/{pid}')
    check('F4-AC8 opening the deleted party later on a device that held a cookie shows party-missing',
          wait_for(lambda: shown(T(pH, 'party-missing')), 10, page=pH))
    H.close()

    # a brand-new visitor (no cookie, no fragment) can't tell a deleted party from an existing one
    X = new_ctx('X-other-party')
    pX = X.new_page()
    pX.goto(f'{base}/tracker/')
    T(pX, 'party-start').first.wait_for(timeout=15000)
    T(pX, 'party-start').first.click()
    wait_for(lambda: re.search(r'/p/' + ID_RE, pX.url) is not None, 15, page=pX)
    m = re.search(r'/p/(' + ID_RE + r')', pX.url)
    other = m.group(1) if m else None
    X.close()
    if not check('F4-AC8 a second party exists to compare with', other and other != pid, pX.url):
        return
    N = new_ctx('N-new-visitor')
    seen = {}
    for label, id_ in (('existing', other), ('deleted', pid)):
        pN = N.new_page()
        resp = pN.goto(f'{base}/p/{id_}')
        out = wait_for(lambda: shown(T(pN, 'signed-out')) or shown(T(pN, 'party-missing')), 10, page=pN)
        pN.wait_for_timeout(500)
        seen[label] = {'status': resp.status if resp else None, 'signed-out': shown(T(pN, 'signed-out')),
                       'party-missing': shown(T(pN, 'party-missing')), 'me': me_status(pN, id_), 'shown': bool(out)}
        pN.close()
    check('F4-AC8 a new visitor with no cookie opening the deleted party sees signed-out, not party-missing',
          seen['deleted']['signed-out'] and not seen['deleted']['party-missing'], seen)
    check('F4-AC8 a new visitor gets the same page status and UI for an existing and a deleted party',
          seen['existing'] == seen['deleted'], seen)
    check('F3-AC15 F4-AC8 /me with no cookie answers 401 for the deleted party, as for an existing one',
          seen['deleted']['me'] == 401 and seen['existing']['me'] == 401, seen)
    N.close()


# ------------------------------------------------------------------ H5 joining (BL-1), demo
def demo_rows(p):
    """name -> crawler id, from the party list (party-row data-id, party-row-name without 'Crawler ')."""
    return p.evaluate("""() => Object.fromEntries([...document.querySelectorAll('[data-testid="party-row"]')].map((r) => {
        const n = r.querySelector('[data-testid="party-row-name"]');
        return [((n ? n.textContent : r.textContent) || '').trim().replace(/^Crawler\\s+/, ''), r.getAttribute('data-id')]; }))""")


def claimed_on(p, cid):
    r = p.locator(f'[data-testid="party-row"][data-id="{cid}"]')
    return r.count() > 0 and r.first.locator('[data-testid="party-row-claimed"]').count() > 0


def t_h5_join():
    """SPEC H5 on the demo: the join screen for a player with no crawler, claim, the import box, refusals, and the
    fragment and secret rules (tests/support/h5_join.py readings J1-J7). Its own party, so it changes nothing the F4
    sections use."""
    base = need('base', 'the server')
    codes = H5.make_codes()
    S['h5_secrets'] = []
    G = new_ctx('H5-gm')
    g = G.new_page()
    g.goto(base + '/tracker/')
    T(g, 'party-start').first.wait_for(timeout=15000)
    T(g, 'party-start').first.click()
    g.wait_for_url(re.compile(r'/p/' + ID_RE), timeout=15000)
    T(g, 'party-links').first.wait_for(timeout=15000)
    inv = wait_for(lambda: link_of(g, 'link-invite', 'join'), 10, page=g)
    gml = link_of(g, 'link-gm', 'gm')
    if not check('H5 setup: a fresh demo party with an invite link', inv is not None, inv):
        raise RuntimeError('no invite link')
    pid = inv['id']
    S['h5_secrets'] += [inv['secret']] + ([gml['secret']] if gml else [])
    tab(g, 'party')
    g.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    ids = demo_rows(g)
    check('H5-AC1 the GM is never shown the join screen', not H5.on_join_screen(g) and H5.join_claims(g).count() == 0)

    def player(tag, vp=(390, 800), scheme='light'):
        ctx = new_ctx(tag, vp=vp, scheme=scheme)
        log = H5.trace(ctx)
        p = ctx.new_page()
        p.goto(inv['url'])
        wait_for(lambda: H5.on_join_screen(p), 15, page=p)
        return ctx, log, p

    seen = []  # (tag, context, trace, pages) for the J7 checks, which run whatever happened before them
    wrong, gone = 'B' * 22, 'C' * 22

    def claim_flow():
        # P1: the join screen, then claim
        P1, l1, p1 = player('H5-P1')
        seen.append(('player 1', P1, l1, [p1]))
        check('H5-AC1 a player who traded the invite and owns no crawler sees the join screen (join-screen)', H5.on_join_screen(p1))
        ok, d = H5.fragment_removed(l1, p1, inv['secret'])
        check('H5-AC3 J6 good link: the fragment is removed with history.replaceState (no pushState, no new history entry)', ok, d)
        check('H5-AC1 J1 join-claim on each unclaimed crawler (3, data-id = the crawler ids)',
              wait_for(lambda: H5.claim_ids(p1) == sorted(ids.values()), 5, page=p1), (H5.claim_ids(p1), ids))
        check('H5-AC1 the join screen has the import box (join-import) and its button (join-import-go)',
              shown(p1.locator('[data-testid="join-screen"] [data-testid="join-import"]'))
              and shown(p1.locator('[data-testid="join-screen"] [data-testid="join-import-go"]')))
        if not H5.on_join_screen(p1):
            raise RuntimeError('no join screen')
        if AXE:
            v = axe(p1)
            check('H5-AC1 F1-AC10 axe: the join screen has no violations (390 light)', not v, '; '.join(v)[:700])
        small = p1.evaluate("""() => [...document.querySelectorAll('[data-testid="join-screen"] :is(button, input, textarea, select, a)')]
            .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.width < 44 || r.height < 44); })
            .map((e) => `${e.getAttribute('data-testid') || e.tagName} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`)""")
        check('H5-AC1 the join screen\'s controls are at least 44 x 44 px', not small, small)
        p1.screenshot(path=f'{SHOTS}/h5-join-390-light.png', full_page=True)
        p1.locator(f'[data-testid="join-screen"] [data-id="{ids["Marcus"]}"]').first.click(timeout=5000)
        check('H5-AC1 claiming from the join screen makes Marcus the player\'s: the join screen goes away',
              wait_for(lambda: not H5.on_join_screen(p1), 10, page=p1))
        check('H5-AC1 J4 ... app-title names (ZB3-AC4) Marcus and his row is the current one',
              wait_for(lambda: 'Marcus' in txt(T(p1, 'app-title')) and H5.own_row_current(p1, ids['Marcus']), 10, page=p1),
              txt(T(p1, 'app-title')))
        check('H5-AC1 ... and the GM sees Marcus claimed', wait_for(lambda: claimed_on(g, ids['Marcus']), 10, page=g))


    def import_dcc5():
        # P2: a second player sees only the unclaimed ones; bad codes change nothing; one DCC5. code becomes its own
        P2, l2, p2 = player('H5-P2', scheme='dark')
        seen.append(('player 2', P2, l2, [p2]))
        check('H5-AC1 a second player is offered claim only on the unclaimed crawlers (Dana, Sam)',
              wait_for(lambda: H5.claim_ids(p2) == sorted([ids['Dana'], ids['Sam']]), 5, page=p2), H5.claim_ids(p2))
        if not H5.on_join_screen(p2):
            raise RuntimeError('no join screen')
        if AXE:
            v = axe(p2)
            check('H5-AC1 F1-AC10 axe: the join screen has no violations (390 dark)', not v, '; '.join(v)[:700])
        synced(g, p2)
        v0, n0 = version(g), len(demo_rows(g))
        for label, bad in (('not a code', 'hello there'), ('a broken DCC5. code', 'DCC5.%%%%not-base64'),
                           ('a broken DCT1. code', 'DCT1.' + 'A' * 40), ('two codes in one box (J2)', codes['Juno'] + '\n' + codes['Tove'])):
            H5.submit_import(p2, bad)
            kind = wait_for(lambda: H5.join_msg(p2)[0] == 'error' and H5.join_msg(p2)[0], 8, page=p2)
            p2.wait_for_timeout(500)
            check(f'H5-AC2 {label}: join-msg shows an error (data-kind="error")', kind == 'error', H5.join_msg(p2))
            check(f'H5-AC2 {label}: nothing changes (party version, crawler count, still on the join screen)',
                  version(g) == v0 and len(demo_rows(g)) == n0 and H5.on_join_screen(p2) and len(H5.claim_ids(p2)) == 2,
                  (v0, version(g), n0, len(demo_rows(g)), H5.on_join_screen(p2)))
        H5.submit_import(p2, codes['Juno'])
        check('H5-AC2 importing one DCC5. code from the join screen: the join screen goes away',
              wait_for(lambda: not H5.on_join_screen(p2), 10, page=p2), H5.join_msg(p2))
        juno = wait_for(lambda: demo_rows(g).get('Juno'), 10, page=g)
        check('H5-AC2 ... the GM sees the new crawler Juno, claimed', juno and wait_for(lambda: claimed_on(g, juno), 10, page=g), demo_rows(g))
        check('H5-AC2 J4 ... it is the player\'s own (app-title names (ZB3-AC4) Juno, its row is current)',
              wait_for(lambda: 'Juno' in txt(T(p2, 'app-title')) and juno and H5.own_row_current(p2, juno), 10, page=p2),
              txt(T(p2, 'app-title')))
        select(p2, 'Juno')
        check('H5-AC2 ... and the player can act on it (open-damage enabled)', wait_for(lambda: enabled(T(p2, 'open-damage')), 5, page=p2))
        check('H5-AC2 ... the other crawlers were not claimed by the import', not claimed_on(g, ids['Dana']) and not claimed_on(g, ids['Sam']))
        synced(g, p2)
        v1, n1 = version(g), len(demo_rows(g))
        r = H5.raw_op(p2, pid, {'opId': 'h5second' + secrets.token_hex(4), 'type': 'import', 'codes': [codes['Tove']]})
        check('H5-AC2 J5 a second import while owning one is refused forbidden', (r.get('result') or {}).get('code') == 'forbidden', r)
        p2.wait_for_timeout(500)
        check('H5-AC2 J5 ... and changes nothing (version, crawler count)', version(g) == v1 and len(demo_rows(g)) == n1, (v1, version(g), n1))


    def import_dct1():
        # P3: a DCT1. code
        P3, l3, p3 = player('H5-P3', vp=(1200, 900))
        seen.append(('player 3', P3, l3, [p3]))
        if not check('H5-AC1 a third player who owns no crawler sees the join screen', H5.on_join_screen(p3)):
            raise RuntimeError('no join screen')
        H5.submit_import(p3, codes['Tove'])
        check('H5-AC1 H5-AC2 importing one DCT1. code from the join screen makes it the player\'s own',
              wait_for(lambda: not H5.on_join_screen(p3) and 'Tove' in txt(T(p3, 'app-title')), 10, page=p3),
              (H5.join_msg(p3), txt(T(p3, 'app-title'))))
        tove = wait_for(lambda: demo_rows(g).get('Tove'), 10, page=g)
        check('H5-AC2 ... the GM sees Tove, claimed', tove and wait_for(lambda: claimed_on(g, tove), 10, page=g), demo_rows(g))


    def other_outcomes():
        # J6: the other outcomes, a wrong secret and a party that does not exist
        W = new_ctx('H5-wrong')
        lw = H5.trace(W)
        seen.append(('wrong-link device', W, lw, []))
        pw_ = W.new_page()
        seen[-1][3].append(pw_)
        pw_.goto(f'{base}/p/{pid}#join={wrong}')
        wait_for(lambda: shown(T(pw_, 'signed-out')), 15, page=pw_)
        ok, d = H5.fragment_removed(lw, pw_, wrong)
        check('H5-AC3 J6 wrong secret: signed-out, and the fragment is removed with history.replaceState', ok and shown(T(pw_, 'signed-out')), d)
        check('H5-AC3 ... no join screen for a failed exchange', not H5.on_join_screen(pw_))
        pm = W.new_page()
        seen[-1][3].append(pm)
        pm.goto(f'{base}/p/{"ab" * 32}#join={gone}')
        wait_for(lambda: shown(T(pm, 'party-missing')) or shown(T(pm, 'signed-out')), 15, page=pm)
        ok, d = H5.fragment_removed(lw, pm, gone)
        check('H5-AC3 J6 a party that does not exist: the fragment is removed with history.replaceState', ok, d)


    section('H5-AC1 claim (demo)', claim_flow)
    section('H5-AC2 import DCC5. (demo)', import_dcc5)
    section('H5-AC2 import DCT1. (demo)', import_dct1)
    section('H5-AC3 other outcomes (demo)', other_outcomes)

    # J7: the secrets go nowhere but the exchange's body (and the demo invite key)
    for tag, ctx, log, pages in seen:
        for sec, what in ((inv['secret'], 'invite secret'), (wrong, 'wrong secret'), (gone, 'secret for a missing party')):
            lk = H5.leaks(log, sec, pages)
            check(f'H5-AC3 J7 {tag}: the {what} is in no request path or query, Referer, console message or history URL', not lk, lk[:5])
        sl = [k for p in pages for sec in (inv['secret'], wrong, gone)
              for k in H5.storage_leaks(p, sec, allowed_key=f'local:dccParty.v1.invite.{pid}')]
        check(f'H5-AC3 J7 {tag}: no storage key holds a link secret (except the demo invite key, F4-AC2)', not sl, sl)
        check(f'H5-AC3 {tag}: one exchange at most per link opened', len(log['sessions']) <= len(pages), log['sessions'])
    check('H5-AC3 J7 every device of the section was checked (3 players, the wrong-link device)', len(seen) == 4, [x[0] for x in seen])
    for _, ctx, _, _ in seen:
        ctx.close()
    G.close()


def t_h5_state(server):
    """H5-AC3 J7: no link secret in the run's local state (Durable Object storage) or the Wrangler log."""
    secs = S.get('h5_secrets') or []
    if not check('H5-AC3 J7 the H5 section recorded its secrets', secs):
        return
    hits = H5.scan_files(server.state, secs)
    check('H5-AC3 J7 no file in the local state folder (object storage, WAL included) holds a link secret', not hits, hits[:5])
    server.log.flush()
    check('H5-AC3 J7 the Wrangler log holds no link secret', not H5.file_has(REPORTS + '/party-wrangler.log', secs))


# ------------------------------------------------------------------ main
def main():
    print('# test_party.py (SPEC F4) against wrangler dev, demo config', flush=True)
    v8cov.reset()
    if not check('F4 dist/site is built (node build.mjs)', os.path.isfile(SITE + '/tracker/index.html'), SITE):
        return finish()
    server = Server()
    atexit.register(server.cleanup)
    try:
        server.start()
    except Exception as e:  # noqa: BLE001
        check('F4 wrangler dev starts with the demo config', False, e)
        server.cleanup()
        return finish()
    S['base'] = server.base
    print(f'# server {server.base} (state {server.state})', flush=True)
    try:
        section('F4-AC11', t_headers)
        with sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('F4-AC2', t_start)
            if 'gm' in S:
                section('F4-AC3 (review-F4) M4', t_m4_gm_opens_invite)
            section('F4-AC2 (review-F4) M5', t_m5_no_secret_in_url)
            section('H5 joining (demo)', t_h5_join)
            section('H5-AC3 state and log', t_h5_state, server)
            if 'gm' in S:
                section('F4-AC3', t_join)
                section('F4-AC4', t_latency)
                section('F4-AC5', t_stale)
                section('F4-AC6', t_reconnect)
                section('F4-AC6 (review-F4) L1', t_l1_null_rejected)
                section('F4-AC5 (review-F4) L2', t_l2_base_when_acted)
                section('F4-AC8 markup', t_markup)
                section('F4 axe', t_axe)
                section('F4-AC7', t_survive, pw, server)
                section('F4-AC8 resets', t_resets)
                section('F4-AC8 delete', t_delete)
            try:
                S['browser'].close()
            except Exception:  # noqa: BLE001
                pass
        check('F4-AC8 F1-AC2 zero CSP violations during the whole run', not CSP_VIOLATIONS, CSP_VIOLATIONS[:10])
        check('F4 F1-AC4 nothing requested from another origin', not OUTSIDE, sorted(set(OUTSIDE))[:10])
        check('F4 N8 zero console errors (P9)', not ERRORS, '\n'.join(ERRORS[:20]))
    finally:
        server.cleanup()
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_party.json', 'w') as f:
        json.dump({'suite': 'test_party', 'passed': passed, 'failed': failed, 'metrics': METRICS}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
