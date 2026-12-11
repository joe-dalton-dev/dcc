"""Shared harness for the Workstream V suites (spec "Visible crawler and party codes"): a tiny check runner, the local
`wrangler dev` servers (demo config, and the table test config with a test Access setup), browser contexts limited to the
local server that record CSP violations and console errors, and the page helpers the three suites share.

Used by tests/e2e/builder/test_visible_codes.py, tests/e2e/tracker/test_visible_codes.py and
tests/e2e/board/test_board_invite.py. Written from docs/SPEC.md (Workstream V) and docs/TRACKER-UI.md ("Visible codes").
The server code follows tests/e2e/party/test_party.py and tests/e2e/board-table/test_board_table.py.

Readings (where the spec leaves a detail open; listed in the report):
V-R1 "Read-only field": an input or textarea with `readonly` (or an element that is not editable), selectable text
     (user-select is not none). The code or link is its `value` (or text content). A code field holds only the code.
V-R2 Copy puts the field's text on the clipboard; the suites grant clipboard permissions to the context and read it back.
V-R3 The invite strip text: the link is the text, value or href of `invite-strip-link` (or of an element inside it), shaped
     <ORIGIN>/p/<partyId>#join=<secret>. "This device has no invite link" = localStorage has no
     `dccParty.v1.invite.<partyId>`; then `invite-strip-link` is absent or empty and `invite-strip-new` is shown.
V-R4 The kept invite (`dccParty.v1.invite.<partyId>`) holds the link or its secret (F4 reading P2).
V-R5 "Near the top" of the Status tab: the code card's top is within 700 px of the page top at 1200 px wide.
V-R6 A GM link (`#gm=`) is in no storage value, on the table too (H4-AC7 unchanged). V-R7 On the table no
     `dccParty.v1.invite.*` key is ever stored (V3-AC3, GM 11 Dec): see invite_keys().
"""
import os
import re
import sys
import json
import time
import base64
import signal
import socket
import shutil
import secrets
import tempfile
import traceback
import subprocess
import urllib.request
import urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT + '/tests/support')
from common import CSP_INIT  # noqa: E402
import v8cov  # noqa: E402

REPORTS = ROOT + '/reports'
ID_RE = r'[0-9a-f]{64}'
AXE = ROOT + '/vendor/node_modules/axe-core/axe.min.js'
NOISE = re.compile(r'Failed to load resource|net::ERR_|WebSocket connection to .* failed', re.I)
VIEWPORTS = [(1200, 900), (390, 800)]
SCHEMES = ['light', 'dark']


class Suite:
    def __init__(self, name):
        self.name = name
        self.passed, self.failed, self.errors, self.csp, self.outside = [], [], [], [], []
        self.S = {}

    def check(self, cid, cond, detail=''):
        if cond:
            self.passed.append(cid)
            print('PASS', cid, flush=True)
        else:
            d = str(detail)
            self.failed.append({'id': cid, 'detail': d[:800]})
            print('FAIL', cid, '::', d[:300], flush=True)
        return bool(cond)

    def section(self, cid, f, *a, **k):
        try:
            return f(*a, **k)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self.check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
            return None

    def need(self, key, what):
        if self.S.get(key) is None:
            raise RuntimeError(f'needs {what} from an earlier section')
        return self.S[key]

    def finish(self):
        os.makedirs(REPORTS, exist_ok=True)
        with open(f'{REPORTS}/{self.name}.json', 'w') as f:
            json.dump({'suite': self.name, 'passed': self.passed, 'failed': self.failed}, f, indent=1)
        print(f'\n{len(self.passed)} passed, {len(self.failed)} failed', flush=True)
        sys.exit(1 if self.failed else 0)

    def final_checks(self, label):
        self.check(f'{label} V4-AC2 zero securitypolicyviolation events across the suite', not self.csp, self.csp[:10])
        self.check(f'{label} V4-AC2 nothing requested from another origin', not self.outside, sorted(set(self.outside))[:10])
        self.check(f'{label} V4-AC2 zero uncaught page or console errors', not self.errors, '\n'.join(self.errors[:20]))


# ------------------------------------------------------------------ servers
def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


def _wrangler():
    wr = os.path.join(ROOT, 'node_modules', '.bin', 'wrangler')
    return [wr] if os.path.exists(wr) else ['npx', 'wrangler']


class Server:
    """wrangler dev. kind 'demo': wrangler/demo.json with a session key. kind 'table': the board-table test config with a
    test Access key set (tests/e2e/board-table/access-keys.mjs) and GM_EMAILS; the local D1 gets the migrations first."""

    TABLE_DIR = ROOT + '/tests/e2e/board-table'

    def __init__(self, kind, emails=None, gm=None, tag='v'):
        self.kind = kind
        self.tmp = tempfile.mkdtemp(prefix=f'dcc-{tag}-')
        self.port = free_port()
        self.inspector = free_port()
        self.base = f'http://localhost:{self.port}'
        self.state = os.path.join(self.tmp, 'state')
        self.vars = os.path.join(self.tmp, '.dev.vars')
        self.proc = None
        self.migrated = False
        self.tokens = {}
        self.log = open(f'{REPORTS}/{tag}-wrangler.log', 'w')
        if kind == 'demo':
            self.config = 'wrangler/demo.json'
            key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')
            with open(self.vars, 'w') as f:
                f.write(f'SESSION_KEY={key}\n')
        else:
            self.config = os.path.relpath(self.TABLE_DIR + '/wrangler.test.json', ROOT)
            out = subprocess.run(['node', self.TABLE_DIR + '/access-keys.mjs', 'dcc-test.cloudflareaccess.com', '0f' * 32,
                                  str(6 * 3600), *emails], capture_output=True, text=True, check=True, timeout=60).stdout
            keys = json.loads(out)
            self.tokens = keys['tokens']
            with open(self.vars, 'w') as f:
                f.write(f'GM_EMAILS={gm}\n')
                f.write(f"TEST_ACCESS_JWKS='{keys['jwks']}'\n")
        os.chmod(self.vars, 0o600)

    def env(self):
        return {**os.environ, 'WRANGLER_SEND_METRICS': 'false', 'NO_COLOR': '1', 'CI': '1'}

    def migrate(self):
        cmd = _wrangler() + ['d1', 'migrations', 'apply', 'DB', '--local', '-c', self.config, '--persist-to', self.state]
        r = subprocess.run(cmd, cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT, env=self.env(), timeout=180)
        if r.returncode != 0:
            raise RuntimeError(f'wrangler d1 migrations apply exited {r.returncode}')
        self.migrated = True

    def cmd(self):
        return _wrangler() + ['dev', '-c', self.config, '--local', '--port', str(self.port), '--local-upstream',
                              f'localhost:{self.port}', '--var', f'ORIGIN:{self.base}', '--persist-to', self.state,
                              '--env-file', self.vars, '--inspector-port', str(self.inspector),
                              '--show-interactive-dev-session=false']

    def start(self, timeout=90):
        if self.kind == 'table' and not self.migrated:
            self.migrate()
        self.proc = subprocess.Popen(self.cmd(), cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT, env=self.env(),
                                     start_new_session=True)
        end = time.time() + timeout
        while time.time() < end:
            if self.proc.poll() is not None:
                raise RuntimeError(f'wrangler dev exited with {self.proc.returncode}')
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
        shutil.rmtree(self.tmp, ignore_errors=True)


# ------------------------------------------------------------------ contexts and pages
def new_ctx(R, browser, base, tag, vp=(1200, 900), scheme='light', state=None, token=None, clipboard=True):
    """A context limited to `base`, recording CSP violations, page errors and console errors into the suite."""
    kw = {'viewport': {'width': vp[0], 'height': vp[1]}, 'color_scheme': scheme}
    if state is not None:
        kw['storage_state'] = state
    if token:
        kw['extra_http_headers'] = {'Cf-Access-Jwt-Assertion': token}
    if clipboard:
        kw['permissions'] = ['clipboard-read', 'clipboard-write']
    ctx = browser.new_context(**kw)
    ctx.expose_binding('__dccCspViolation', lambda source, v: R.csp.append(f'{tag}: {v}'))
    ctx.add_init_script(CSP_INIT)

    def guard(r):
        u = r.request.url
        if u == base or u.startswith(base + '/') or u.startswith(('data:', 'blob:', 'about:')):
            r.continue_()
        else:
            R.outside.append(u)
            r.abort()
    ctx.route('**/*', guard)
    v8cov.track(ctx)
    ctx.requests = []

    def on_page(p):
        p.on('pageerror', lambda e: R.errors.append(f'{tag} pageerror: {e}'))
        p.on('console', lambda m: (m.type == 'error' and not NOISE.search(m.text)) and R.errors.append(f'{tag} console: {m.text}'))
        p.on('dialog', lambda d: d.accept())
        p.on('request', lambda r: ctx.requests.append(r.url))
    ctx.on('page', on_page)
    return ctx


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


FIELD_JS = """(el) => {
  const tag = el.tagName.toLowerCase();
  const own = (tag === 'input' || tag === 'textarea') ? el : el.querySelector('input, textarea');
  const val = own ? own.value : el.textContent;
  const ro = own ? own.readOnly === true || own.disabled === true
                 : !(el.isContentEditable);
  const cs = getComputedStyle(own || el);
  return { value: (val || '').trim(), readonly: ro, selectable: cs.userSelect !== 'none' && cs.webkitUserSelect !== 'none',
           tag: (own || el).tagName.toLowerCase(), overflowX: (own || el).scrollWidth > (own || el).clientWidth + 1 };
}"""


def field(loc):
    """V-R1: {'value', 'readonly', 'selectable', 'tag', 'overflowX'} of the first match, or None."""
    return loc.first.evaluate(FIELD_JS) if loc.count() else None


def clip_after(p, loc, timeout=4.0):
    """V-R2: click `loc` (a Copy button) and return what the clipboard then holds ('' if nothing)."""
    p.evaluate("() => navigator.clipboard.writeText('').catch(() => {})")
    loc.first.click(timeout=3000)
    return wait_for(lambda: p.evaluate('() => navigator.clipboard.readText()'), timeout, page=p) or ''


def link_in(p, tid, kind='join'):
    """V-R3: the link in the first element with this testid, or None."""
    loc = T(p, tid)
    if loc.count() == 0:
        return None
    text = loc.first.evaluate("""(el) => { const out = []; const add = (v) => { if (v) out.push(String(v)); };
        const each = (e) => { add(e.value); add(e.getAttribute && e.getAttribute('href')); add(e.textContent); };
        each(el); el.querySelectorAll('input, textarea, a, output, code, span, div').forEach(each); return out.join('\\n'); }""")
    m = re.search(r'https?://[^\s"\'<>#]+/p/(' + ID_RE + r')#' + kind + r'=([A-Za-z0-9_-]+)', text or '')
    return {'url': m.group(0), 'id': m.group(1), 'secret': m.group(2)} if m else None


def kept_invite(p, pid):
    """V-R4: the value kept in localStorage for this party's invite, or None."""
    return p.evaluate('(id) => localStorage.getItem("dccParty.v1.invite." + id)', pid)


def invite_keys(p):
    """V-R7: the dccParty.v1.invite.* keys in localStorage or sessionStorage (empty on the table, always)."""
    return [k for k in storage(p) if 'dccParty.v1.invite.' in k]


def axe(p):
    p.evaluate(open(AXE, encoding='utf-8').read())
    return p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def no_sideways(p):
    sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
    return sw[0] <= sw[1] + 1, sw


def height_of(loc):
    return loc.first.evaluate('(e) => e.getBoundingClientRect().height') if loc.count() else 0
