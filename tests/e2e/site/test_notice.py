#!/usr/bin/env python3
"""Browser checks for Workstream N: the credit (N1), the fan-project notice (N2), the rules gate (N3) and, in the
browser, the title rule of N4 (SPEC "Workstream N").

Usage: python3 tests/e2e/site/test_notice.py [dist/site]   (a directory; a file path means its directory)
Writes reports/test_notice.json ({"suite","passed","failed","skipped"}) and screenshots in reports/notice-shots/.
Every check id starts with the AC id it covers. Exit code 1 if any check failed.

dist/site is served from 127.0.0.1 by tests/support/serve.py with the demo's E1 headers (src/worker/headers.js), so
every page runs under the real CSP and Trusted Types. The run is offline: any request that is not to that server is
aborted and recorded as a failure. axe-core comes from vendor/node_modules/axe-core/axe.min.js (or pip
axe-playwright-python) and is added in a context that bypasses the CSP, as in test_site.py.

The contexts here do NOT pre-set localStorage["dccRules.v1.owned"] unless a check says so: this suite is where the gate
is tested. Other suites pre-set it (tests/support/rules_gate.py, N3-AC4).

Pages (N2-AC1): home /, builder /builder/, tracker /tracker/, library /library/, tour /tour/, holding /holding.html,
maintenance /maintenance.html, busy /busy.html, and Phase 3's board (board/index.html, served at /board/ here) and
table home (table/index.html, at /table/ here). Those two are still SKIPPED, with a SKIP line and an entry under
"skipped" in the report, if their files are missing from the tree under test.

Test writer's readings where the spec leaves a detail open (the lead can overrule them):
  R1 (N1) "Directly under the product name": the last visible text before the credit, in document order, ends with
     "Crawler Tools" (any letter case, so CSS or markup capitals both pass); the credit's box starts below that text's
     box (2 px slack), at most 48 px below it, and the two overlap horizontally.
  R2 (N2) "a footer": the fan-notice element is a <footer> or sits inside one. "In our words": each point of the AC is
     checked by key words (free, fan, not affiliated, endorsed, Renegade Game Studios, the title, trademark, official
     rules), not by an exact sentence.
  R3 (N3) "says the user must buy the official books from the official site": the dialog's text has "buy" or
     "purchase", "official", and "book" or "rules". The checkbox label must match the spec's text exactly (spaces
     collapsed).
  R4 (N3) "disabled": the Continue button has the disabled property, or aria-disabled="true"; a forced click on it
     neither closes the gate nor stores anything.
  R5 (N3) "nothing sent to the server" on Continue: no fetch, XHR, WebSocket, EventSource, beacon or non-GET request
     and no request to another origin in the 1.5 s after the click (a font or stylesheet the page loads as the tool is
     revealed is not a message to the server). Cookies and sessionStorage do not change; localStorage gains exactly
     dccRules.v1.owned = "1" and nothing else changes.
  R6 (N3) "focus returns to the page": after Continue, document.activeElement is an element of the page, not <body>,
     and not inside the (closed) gate.
  R7 (N3) "inert": while the gate is open the page's <main> is inside an [inert] subtree, the gate is not, and no
     focusable element outside the gate is reachable (outside every [inert] subtree). After Continue, nothing on the page
     is inert. Focus trap: 12 Tab and 12 Shift+Tab presses never put focus on an element outside the gate (focus
     leaving the document for the browser's own controls, which a native modal <dialog> allows, reads as <body> and is
     accepted); focus must be inside the gate when it opens.
  R8 (N3) tap targets: the buy link, the Continue button and the checkbox are at least 44 x 44 px; for the checkbox
     the box measured is its <label> when the label wraps it, else the larger of the checkbox and its label.
  R9 (N3) game-show style: the dialog's label (its heading) is set in Bungee, and the checkbox label in Barlow (or
     Barlow Condensed). Colours are left to the design review and axe's contrast check.
  R10 (N4 in the browser) The title's last word appears in no page's <title>, in no <meta content>, and nowhere in the
     page's text or alt/title/aria-label/placeholder attributes outside the fan notice and the rules gate.
  R11 (N3-AC2) Storage unavailable: two variants, localStorage access throws (SecurityError) and setItem throws
     (QuotaExceededError). In both the gate opens, Continue enables after the tick, and Continue closes it, with no
     uncaught page error.
  R12 (lead, Phase 3 integration) The table home asks GET /api/me on load (H1-AC6). Off the table there is no API, so
     this suite answers that one request from a fixture (a signed-in player with no parties), as
     tests/e2e/table/test_table_home.py does; every other request still goes to the static server.
"""
import sys, os, re, json, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import serve  # noqa: E402
import rules_gate  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
_arg = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/site'
SITE = _arg if os.path.isdir(_arg) or not os.path.splitext(_arg)[1] else os.path.dirname(_arg)
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/notice-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
SCHEMES = ('light', 'dark')

KEY = rules_gate.KEY
TITLE = rules_gate.TITLE
LAST = TITLE.split()[-1]
CORE_URL, STARTER_URL = rules_gate.CORE_URL, rules_gate.STARTER_URL
CHECK_LABEL = rules_gate.CHECK_LABEL
CREDIT = rules_gate.CREDIT

# name -> (URL path, file in dist/site)
PAGES = {
    'home': ('/', 'index.html'),
    'builder': ('/builder/', 'builder/index.html'),
    'tracker': ('/tracker/', 'tracker/index.html'),
    'library': ('/library/', 'library/index.html'),
    'tour': ('/tour/', 'tour/index.html'),
    'holding': ('/holding.html', 'holding.html'),
    'maintenance': ('/maintenance.html', 'maintenance.html'),
    'busy': ('/busy.html', 'busy.html'),
    'board': ('/board/', 'board/index.html'),  # Phase 3 (served at /b/<id> on the table); skipped if missing
    'table home': ('/table/', 'table/index.html'),  # Phase 3 (served at / on the table); skipped if missing
}
OPTIONAL = {'board', 'table home'}
TOOLS = ['builder', 'tracker', 'library', 'board']  # N3-AC1: the gate's pages
CREDIT_PAGES = ['home', 'tour', 'table home']  # N1-AC1

CHARS_FIXTURE = json.dumps({'placed': [], 'unplaced': [], 'open': []})  # R12, ZF8-AC1
ME_FIXTURE = json.dumps({'email': 'player@example.test', 'gm': False, 'parties': []})  # R12
GATE = '[data-testid="rules-gate"]'
T = lambda p, tid: p.locator(f'[data-testid="{tid}"]')  # noqa: E731

passed, failed, skipped, ERRORS = [], [], [], []


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        d = str(detail)
        failed.append({'id': cid, 'detail': d[:800]})
        print('FAIL', cid, '::', d[:300], flush=True)
    return bool(cond)


def skip(cid, why):
    skipped.append({'id': cid, 'why': why})
    print('SKIP', cid, '::', why, flush=True)


def section(cid, f, *a, **k):
    """Run a block of checks; if it crashes, record that as a failure and keep going."""
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


def have(name):
    return os.path.isfile(os.path.join(SITE, PAGES[name][1]))


INIT = """window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));"""

AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
try:
    import axe_playwright_python as _axe_pkg
    AXE_PATHS.append(os.path.join(os.path.dirname(_axe_pkg.__file__), 'axe.min.js'))
except ImportError:
    pass
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)

BLOCKED = {
    'localStorage access throws': "Object.defineProperty(window, 'localStorage', {configurable: true, get() { throw new DOMException('denied', 'SecurityError'); }});",
    'setItem throws': "Storage.prototype.setItem = function () { throw new DOMException('blocked', 'QuotaExceededError'); };",
}


class Ctx:
    """A browser context limited to the local server, recording requests, CSP violations and errors."""

    def __init__(self, browser, base, tag, vp=(1200, 900), scheme='light', owned=False, init=None, bypass_csp=False):
        self.base, self.tag = base, tag
        self.ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme, bypass_csp=bypass_csp)
        self.outside, self.bad, self.requests, self.errors, self.pageerrors = [], [], [], [], []

        def route(r):
            u = r.request.url
            if u == base + '/api/characters' and r.request.method == 'GET':  # ZF8-AC1: the front page's second call
                r.fulfill(status=200, content_type='application/json', body=CHARS_FIXTURE,
                          headers={'cache-control': 'no-store, no-transform'})
            elif u == base + '/api/me' and r.request.method == 'GET':  # R12: the table home's one API call
                r.fulfill(status=200, content_type='application/json', body=ME_FIXTURE,
                          headers={'cache-control': 'no-store, no-transform'})
            elif u.startswith(base + '/') or u == base or u.startswith(('data:', 'blob:', 'about:')):
                r.continue_()
            else:
                self.outside.append(u)
                r.abort()
        self.ctx.route('**/*', route)
        self.ctx.add_init_script(INIT)
        if owned:
            rules_gate.preset(self.ctx)
        if init:
            self.ctx.add_init_script(init)
        self.ctx.on('request', lambda r: self.requests.append({'url': r.url, 'method': r.method, 'type': r.resource_type}))
        self.p = self.ctx.new_page()
        self.p.on('pageerror', lambda e: (self.pageerrors.append(str(e)), ERRORS.append(f'{tag} pageerror: {e}')))
        self.p.on('console', lambda m: m.type == 'error' and (self.errors.append(m.text), ERRORS.append(f'{tag} console: {m.text}')))
        self.p.on('response', lambda r: r.status >= 400 and self.bad.append(f'{r.status} {r.url}'))

    def goto(self, name):
        resp = self.p.goto(self.base + PAGES[name][0])
        self.p.wait_for_load_state('networkidle')
        return resp

    def close(self):
        self.ctx.close()


def gate_shown(p, timeout=5000):
    try:
        p.locator(GATE).first.wait_for(state='visible', timeout=timeout)
        return True
    except Exception:  # noqa: BLE001
        return False


def gate_visible_now(p):
    loc = p.locator(GATE)
    return loc.count() > 0 and loc.first.is_visible()


STORE = """() => { const dump = (s) => { const o = {}; try { for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k); } }
  catch (e) { return { __error: String(e) }; } return o; };
  let ls = null, ss = null; try { ls = dump(localStorage); } catch (e) { ls = { __error: String(e) }; }
  try { ss = dump(sessionStorage); } catch (e) { ss = { __error: String(e) }; }
  return { local: ls, session: ss, cookie: document.cookie }; }"""

NAME_OF = """(el) => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const by = el.getAttribute('aria-labelledby');
  if (by) return norm(by.split(/\\s+/).map((id) => (document.getElementById(id) || {}).textContent || '').join(' '));
  if (el.getAttribute('aria-label')) return norm(el.getAttribute('aria-label'));
  return norm([...(el.labels || [])].map((l) => l.textContent).join(' ')); }"""

GATE_INFO = """(sel) => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const g = document.querySelector(sel); if (!g) return null;
  const by = g.getAttribute('aria-labelledby');
  const labelEl = by ? document.getElementById(by.split(/\\s+/)[0]) : null;
  const label = by ? norm(by.split(/\\s+/).map((id) => (document.getElementById(id) || {}).textContent || '').join(' '))
                   : norm(g.getAttribute('aria-label'));
  const cb = g.querySelector('[data-testid="rules-gate-check"]');
  const cbBy = cb && cb.getAttribute('aria-labelledby');
  const cbLabel = cb && ((cb.labels && cb.labels[0]) || (cbBy && document.getElementById(cbBy.split(/\\s+/)[0])));
  const fam = (e) => e ? getComputedStyle(e).fontFamily.split(',')[0].replace(/["']/g, '').trim() : null;
  return { role: g.getAttribute('role'), modal: g.getAttribute('aria-modal'), label, text: norm(g.textContent),
           labelFont: fam(labelEl), cbLabelFont: fam(cbLabel),
           cbKind: cb ? (cb.tagName === 'INPUT' ? cb.type : cb.getAttribute('role')) : null }; }"""

INERT = """(sel) => { const g = document.querySelector(sel);
  const desc = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.dataset.testid ? `[${e.dataset.testid}]` : '');
  const focusable = [...document.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]')];
  const outside = focusable.filter((e) => !(g && g.contains(e)));
  const live = outside.filter((e) => !e.closest('[inert]') && !e.disabled && e.getClientRects().length > 0);
  const main = document.querySelector('main');
  return { gateInert: g ? !!g.closest('[inert]') : null, mainInert: main ? !!main.closest('[inert]') : null,
           live: live.slice(0, 10).map(desc), liveCount: live.length, anyInert: document.querySelectorAll('[inert]').length }; }"""

FOCUS = """(sel) => { const a = document.activeElement; const g = document.querySelector(sel);
  return { inGate: !!(g && a && g.contains(a)), body: a === document.body || a === null, tag: a ? a.tagName : null,
           connected: !!(a && a.isConnected), tid: a && a.dataset ? a.dataset.testid || null : null }; }"""

LINK = """(a) => ({ href: a.getAttribute('href'), rel: (a.getAttribute('rel') || '').toLowerCase().split(/\\s+/).filter(Boolean),
                target: a.getAttribute('target'), tag: a.tagName })"""


def link_ok(cid, info, url):
    check(f'{cid}: href is {url}', info and info['href'] == url, info)
    check(f'{cid}: rel has noopener and noreferrer', info and {'noopener', 'noreferrer'} <= set(info['rel']), info)
    check(f'{cid}: target="_blank"', info and info['target'] == '_blank', info)
    check(f'{cid}: is an <a> link', info and info['tag'] == 'A', info)


def page_hygiene(c, ac, tag, n_err=0):
    csp = c.p.evaluate('window.__csp')
    check(f'{ac} {tag}: zero CSP violations', not csp, csp)
    check(f'{ac} {tag}: no request to another origin', not c.outside, c.outside)
    check(f'{ac} {tag}: no failed same-origin requests (4xx/5xx)', not c.bad, c.bad)
    check(f'{ac} {tag}: zero console errors and page errors', len(c.errors) + len(c.pageerrors) == n_err, c.errors + c.pageerrors)


# ------------------------------------------------------------------ N2 the fan-project notice, on every page
NOTICE = """() => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const all = document.querySelectorAll('[data-testid="fan-notice"]'); if (all.length !== 1) return { count: all.length };
  const n = all[0]; const r = n.getBoundingClientRect();
  return { count: 1, footer: n.tagName === 'FOOTER' || !!n.closest('footer'), text: norm(n.textContent),
           visible: r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden',
           buy: n.querySelectorAll('[data-testid="fan-notice-buy"]').length,
           starter: n.querySelectorAll('[data-testid="fan-notice-starter"]').length }; }"""


def t_notice(browser, base, name):
    tag = name
    c = Ctx(browser, base, f'notice-{tag}', owned=True)
    resp = c.goto(name)
    check(f'N2-AC1 {tag}: page loads (HTTP {resp.status if resp else None})', resp is not None and resp.status == 200)
    info = c.p.evaluate(NOTICE)
    if not check(f'N2-AC1 {tag}: exactly one [data-testid="fan-notice"]', info.get('count') == 1, info):
        c.close()
        return
    check(f'N2-AC1 {tag}: the fan notice is a footer (<footer> or inside one) (R2)', info['footer'], info)
    c.p.locator('[data-testid="fan-notice"]').first.scroll_into_view_if_needed()
    check(f'N2-AC1 {tag}: the fan notice is shown', info['visible'], info)
    text = info['text']
    for label, pat in (
        ('names Crawler Tools', r'crawler\s+tools'),
        ('says it is free', r'\bfree\b'),
        ('says it is a fan project', r'\bfan\b'),
        ('says it is not affiliated', r'\bnot\b[^.]*\baffiliated\b'),
        ('says it is not endorsed', r'\bendorsed\b'),
        ('names Renegade Game Studios', r'renegade\s+game\s+studios'),
        ("names the game's title", r'\s+'.join(map(re.escape, TITLE.split()))),
        ('says the title is a trademark of its owners', r'\btrademark'),
        ('says you need the official rules to play', r'\bofficial\b[^.]*\brules\b|\brules\b[^.]*\bofficial\b'),
        ('says the rules are sold by Renegade Game Studios', r'\b(sold|buy|bought|available)\b'),
    ):
        check(f'N2-AC1 {tag}: the fan notice {label} (R2)', re.search(pat, text, re.I), text[:400])
    check(f'N2-AC1 {tag}: exactly one fan-notice-buy link inside the notice', info['buy'] == 1, info)
    buy = T(c.p, 'fan-notice-buy')
    if buy.count():
        link_ok(f'N2-AC1 {tag} fan-notice-buy', buy.first.evaluate(LINK), CORE_URL)
    if info['starter']:
        link_ok(f'N2-AC1 {tag} fan-notice-starter (optional link)', T(c.p, 'fan-notice-starter').first.evaluate(LINK), STARTER_URL)
    check(f'N2-AC2 {tag}: loading the page made no request to another origin', not c.outside, c.outside)
    check(f'N2-AC2 {tag}: zero CSP violations (Trusted Types and CSP unchanged)', not c.p.evaluate('window.__csp'), c.p.evaluate('window.__csp'))
    check(f'N2-AC1 {tag}: zero console errors and page errors', not c.errors and not c.pageerrors, c.errors + c.pageerrors)
    section(f'N4-AC1 {tag}', t_title_rule, c, tag)
    c.close()


TITLE_RULE = """(last) => { const re = new RegExp('(^|[^\\\\p{L}\\\\p{N}])' + last + '($|[^\\\\p{L}\\\\p{N}])', 'iu');
  const skip = (e) => !!(e && e.closest && e.closest('[data-testid="fan-notice"], [data-testid="rules-gate"]'));
  const metas = [...document.querySelectorAll('meta[content]')].map((m) => m.getAttribute('content')).filter((c) => re.test(c));
  const out = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
  while ((n = w.nextNode())) { if (!skip(n.parentElement) && re.test(n.nodeValue)) out.push(n.nodeValue.trim().slice(0, 80)); }
  for (const el of document.body.querySelectorAll('[alt], [title], [aria-label], [placeholder]'))
    if (!skip(el)) for (const a of ['alt', 'title', 'aria-label', 'placeholder']) { const v = el.getAttribute(a); if (v && re.test(v)) out.push(`${a}="${v.slice(0, 60)}"`); }
  return { title: document.title, titleHit: re.test(document.title), metas, out: out.slice(0, 10) }; }"""


def t_title_rule(c, tag):
    r = c.p.evaluate(TITLE_RULE, LAST)
    check(f"N4-AC1 {tag}: the page <title> does not hold the game's title (R10)", not r['titleHit'], r['title'])
    check(f"N4-AC1 {tag}: no <meta content> holds the game's title (R10)", not r['metas'], r['metas'])
    check(f"N4-AC1 {tag}: the game's title appears nowhere outside the fan notice and the rules gate (R10)", not r['out'], r['out'])


def t_notice_axe(browser, base, name, vp, scheme):
    tag = f'{name}@{vp[0]}-{scheme}'
    if not check(f'N2-AC1 {tag}: axe-core available', AXE, AXE_PATHS):
        return
    c = Ctx(browser, base, f'axe-notice-{tag}', vp, scheme, owned=True, bypass_csp=True)
    c.goto(name)
    if T(c.p, 'fan-notice').count() == 0:
        check(f'N2-AC1 {tag}: axe on the fan notice (no fan notice on the page)', False)
        c.close()
        return
    c.p.evaluate('async () => { await document.fonts.ready; }')
    c.p.add_script_tag(path=AXE)
    v = c.p.evaluate("""async () => { const r = await axe.run({ include: [['[data-testid="fan-notice"]']] }, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
    check(f'N2-AC1 {tag}: axe-core reports no violations in the fan notice', not v, '; '.join(v)[:700])
    if vp[0] == 390:
        sw = c.p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
        check(f'N2-AC1 {tag}: no sideways scroll at 390 px with the fan notice', sw[0] <= sw[1] + 1, sw)
    c.close()


# ------------------------------------------------------------------ N1 the credit
CREDIT_JS = """() => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const all = document.querySelectorAll('[data-testid="credit"]'); if (all.length !== 1) return { count: all.length };
  const c = all[0]; const cr = c.getBoundingClientRect();
  const shown = (e) => { for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.display === 'none' || s.visibility === 'hidden') return false; } return true; };
  const before = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
  while ((n = w.nextNode())) {
    if (c.contains(n)) break;
    if (!n.nodeValue.trim() || !shown(n.parentElement)) continue;
    const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect();
    if (b.width > 0 && b.height > 0) before.push({ text: n.nodeValue, rect: { top: b.top, bottom: b.bottom, left: b.left, right: b.right } });
  }
  let joined = '', last = null, i = before.length - 1;
  while (i >= 0 && norm(joined).length < 13) { joined = before[i].text + joined; last = last || before[i].rect; i--; }
  const nameRect = before.length ? before[before.length - 1].rect : null;
  return { count: 1, text: norm(c.textContent), visible: cr.width > 0 && cr.height > 0 && shown(c),
           before: norm(joined), endsWithName: /crawler tools$/i.test(norm(joined)),
           credit: { top: cr.top, bottom: cr.bottom, left: cr.left, right: cr.right }, name: nameRect }; }"""


def t_credit(browser, base, name, vp):
    tag = f'{name}@{vp[0]}'
    c = Ctx(browser, base, f'credit-{tag}', vp, owned=True)
    c.goto(name)
    r = c.p.evaluate(CREDIT_JS)
    if not check(f'N1-AC1 {tag}: exactly one [data-testid="credit"]', r.get('count') == 1, r):
        c.close()
        return
    check(f'N1-AC1 {tag}: the credit reads exactly "{CREDIT}"', r['text'] == CREDIT, r['text'])
    check(f'N1-AC1 {tag}: the credit is shown', r['visible'], r)
    check(f'N1-AC1 {tag}: the text right before the credit is the product name "Crawler Tools" (R1)', r['endsWithName'], r['before'][-80:])
    nm, cr = r['name'], r['credit']
    if nm:
        gap = cr['top'] - nm['bottom']
        check(f'N1-AC1 {tag}: the credit sits directly under the product name (0 to 48 px below it) (R1)', -2 <= gap <= 48, {'gap': gap, 'name': nm, 'credit': cr})
        check(f'N1-AC1 {tag}: the credit and the product name overlap horizontally (R1)', min(cr['right'], nm['right']) > max(cr['left'], nm['left']), [nm, cr])
    else:
        check(f'N1-AC1 {tag}: there is shown text before the credit', False, r)
    c.close()


# ------------------------------------------------------------------ N3 the gate is only on the tool pages
def t_no_gate(browser, base, name):
    c = Ctx(browser, base, f'nogate-{name}')
    c.goto(name)
    c.p.wait_for_timeout(1000)
    check(f'N3-AC1 {name}: no rules gate on a page that is not a tool page', not gate_visible_now(c.p), T(c.p, 'rules-gate').count())
    inert = c.p.evaluate("() => document.querySelectorAll('[inert]').length")
    check(f'N3-AC1 {name}: nothing on the page is inert', inert == 0, inert)
    st = c.p.evaluate(STORE)
    check(f'N3-AC2 {name}: the page stores no {KEY} by itself', KEY not in (st['local'] or {}), st['local'])
    c.close()


# ------------------------------------------------------------------ N3 the gate on a tool page
def t_gate(browser, base, name):
    tag = name
    c = Ctx(browser, base, f'gate-{tag}')
    p = c.p
    resp = c.goto(name)
    check(f'N3-AC1 {tag}: page loads (HTTP {resp.status if resp else None})', resp is not None and resp.status == 200)
    if not check(f'N3-AC1 {tag}: the rules gate opens on first use (no {KEY} stored)', gate_shown(p)):
        p.screenshot(path=f'{SHOTS}/gate-missing-{name}.png', full_page=True)
        c.close()
        return
    check(f'N3-AC1 {tag}: exactly one rules gate', T(p, 'rules-gate').count() == 1, T(p, 'rules-gate').count())
    g = p.evaluate(GATE_INFO, GATE)
    check(f'N3-AC1 {tag}: the gate has role="dialog"', g['role'] == 'dialog', g['role'])
    check(f'N3-AC1 {tag}: the gate has aria-modal="true"', g['modal'] == 'true', g['modal'])
    check(f'N3-AC1 {tag}: the gate is labelled (aria-labelledby or aria-label, not empty)', bool(g['label']), g['label'])
    text = g['text']
    check(f'N3-AC1 {tag}: the gate says to buy the official books (buy/purchase, official, books/rules) (R3)',
          re.search(r'\b(buy|purchase)', text, re.I) and re.search(r'\bofficial\b', text, re.I) and re.search(r'\b(book|rules)', text, re.I), text[:400])
    buy = T(p, 'rules-gate-buy')
    if check(f'N3-AC1 {tag}: one rules-gate-buy link inside the gate', p.locator(f'{GATE} [data-testid="rules-gate-buy"]').count() == 1, buy.count()):
        link_ok(f'N3-AC1 {tag} rules-gate-buy', buy.first.evaluate(LINK), CORE_URL)
    cb, go = T(p, 'rules-gate-check'), T(p, 'rules-gate-continue')
    if not check(f'N3-AC1 {tag}: the checkbox and the Continue button are inside the gate',
                 p.locator(f'{GATE} [data-testid="rules-gate-check"]').count() == 1 and p.locator(f'{GATE} [data-testid="rules-gate-continue"]').count() == 1,
                 [cb.count(), go.count()]):
        c.close()
        return
    check(f'N3-AC1 {tag}: rules-gate-check is a checkbox', g['cbKind'] == 'checkbox', g['cbKind'])
    name_ = cb.first.evaluate(NAME_OF)
    check(f'N3-AC1 {tag}: the checkbox is labelled "{CHECK_LABEL}" (R3)', name_ == CHECK_LABEL, name_)
    check(f'N3-AC1 {tag}: the checkbox starts unticked', not cb.first.is_checked())
    p.wait_for_timeout(300)
    f = p.evaluate(FOCUS, GATE)
    check(f'N3-AC3 {tag}: focus is inside the gate when it opens', f['inGate'], f)
    disabled = lambda: go.first.evaluate("(b) => b.disabled === true || b.getAttribute('aria-disabled') === 'true'")  # noqa: E731
    check(f'N3-AC1 {tag}: Continue is disabled until the box is ticked (R4)', disabled())
    go.first.click(force=True)
    p.wait_for_timeout(300)
    check(f'N3-AC1 {tag}: pressing the disabled Continue does not close the gate (R4)', gate_visible_now(p))
    check(f'N3-AC2 {tag}: pressing the disabled Continue stores nothing (R4)', KEY not in (p.evaluate(STORE)['local'] or {}))

    # N3-AC3 while open: inert page, focus kept inside, Escape ignored
    i = p.evaluate(INERT, GATE)
    check(f'N3-AC3 {tag}: <main> is inert while the gate is open (R7)', i['mainInert'] is True, i)
    check(f'N3-AC3 {tag}: the gate itself is not inert (R7)', i['gateInert'] is False, i)
    check(f'N3-AC3 {tag}: no control outside the gate can be reached while it is open (R7)', i['liveCount'] == 0, i['live'])
    out = []
    for key in ['Tab'] * 12 + ['Shift+Tab'] * 12:
        p.keyboard.press(key)
        f = p.evaluate(FOCUS, GATE)
        if not f['inGate'] and not f['body']:
            out.append((key, f))
    check(f'N3-AC3 {tag}: the gate traps focus (12 Tab and 12 Shift+Tab never reach an element outside it) (R7)', not out, out[:3])
    p.keyboard.press('Escape')
    p.wait_for_timeout(300)
    check(f'N3-AC3 {tag}: Escape does not dismiss the gate', gate_visible_now(p))
    check(f'N3-AC3 {tag}: Escape stores nothing', KEY not in (p.evaluate(STORE)['local'] or {}))
    check(f'N3-AC3 {tag}: the gate heading is set in Bungee (R9)', g['labelFont'] == 'Bungee', g['labelFont'])
    check(f'N3-AC3 {tag}: the checkbox label is set in Barlow (R9)', (g['cbLabelFont'] or '').startswith('Barlow'), g['cbLabelFont'])

    # tick, untick, tick
    cb.first.check()
    check(f'N3-AC1 {tag}: ticking the box enables Continue', not disabled())
    cb.first.uncheck()
    check(f'N3-AC1 {tag}: unticking the box disables Continue again', disabled())
    cb.first.check()
    p.screenshot(path=f'{SHOTS}/gate-{name}-ticked.png')

    # N3-AC2 Continue: exactly one key, nothing sent
    before = p.evaluate(STORE)
    cookies_before = sorted((x['name'], x['value']) for x in c.ctx.cookies())
    n_req = len(c.requests)
    n_out = len(c.outside)
    go.first.click()
    p.wait_for_timeout(1500)
    after = p.evaluate(STORE)
    sent = [r for r in c.requests[n_req:] if r['method'] != 'GET' or r['type'] in ('fetch', 'xhr', 'websocket', 'eventsource', 'ping', 'other')]
    check(f'N3-AC2 {tag}: Continue sends nothing to the server (no fetch/XHR/WebSocket/beacon/non-GET) (R5)', not sent, sent)
    check(f'N3-AC2 {tag}: Continue makes no request to another origin', len(c.outside) == n_out, c.outside[n_out:])
    check(f'N3-AC2 {tag}: Continue stores localStorage["{KEY}"] = "1"', (after['local'] or {}).get(KEY) == '1', after['local'])
    bl, al = dict(before['local'] or {}), dict(after['local'] or {})
    al.pop(KEY, None)
    check(f'N3-AC2 {tag}: Continue changes nothing else in localStorage (R5)', al == bl and KEY not in bl, {'before': bl, 'after': after['local']})
    check(f'N3-AC2 {tag}: Continue changes nothing in sessionStorage or document.cookie (R5)',
          after['session'] == before['session'] and after['cookie'] == before['cookie'], [before, after])
    check(f'N3-AC2 {tag}: Continue sets no cookie (R5)', sorted((x['name'], x['value']) for x in c.ctx.cookies()) == cookies_before)
    check(f'N3-AC2 {tag}: Continue closes the gate', not gate_visible_now(p))
    f = p.evaluate(FOCUS, GATE)
    check(f'N3-AC2 {tag}: focus returns to the page (an element, not <body>, not in the gate) (R6)', f['connected'] and not f['body'] and not f['inGate'], f)
    i = p.evaluate(INERT, GATE)
    check(f'N3-AC3 {tag}: after Continue nothing on the page is inert (R7)', i['anyInert'] == 0 and not i['mainInert'], i)
    check(f'N3-AC1 {tag}: after Continue the tool is usable (its controls can be reached)', i['liveCount'] > 0, i)
    p.screenshot(path=f'{SHOTS}/gate-{name}-after.png')

    # the key is kept: no gate again on reload or on another tool page of the same site
    p.reload()
    p.wait_for_load_state('networkidle')
    p.wait_for_timeout(1000)
    check(f'N3-AC2 {tag}: with the key set, the gate does not show after a reload', not gate_visible_now(p))
    for other in TOOLS:
        if other != name and have(other):
            c.goto(other)
            p.wait_for_timeout(1000)
            check(f'N3-AC2 {tag}: with the key set, the gate does not show on {other} either', not gate_visible_now(p))
    c.goto(name)
    st = p.evaluate(STORE)
    check(f'N3-AC2 {tag}: the stored value is still exactly "1"', (st['local'] or {}).get(KEY) == '1', st['local'])
    # clearing it brings the gate back
    p.evaluate(f"() => localStorage.removeItem('{KEY}')")
    p.reload()
    p.wait_for_load_state('networkidle')
    check(f'N3-AC2 {tag}: after the key is cleared, the gate shows again', gate_shown(p))
    page_hygiene(c, 'N3-AC2 N2-AC2', tag)
    c.close()


def t_gate_preset(browser, base, name):
    """N3-AC2 / AC4: a context that sets the key before page scripts run never sees the gate."""
    c = Ctx(browser, base, f'gate-preset-{name}', owned=True)
    c.goto(name)
    c.p.wait_for_timeout(1500)
    check(f'N3-AC2 N3-AC4 {name}: with {KEY}="1" set before the page loads, the gate never shows', not gate_visible_now(c.p))
    check(f'N3-AC4 {name}: with the key pre-set nothing on the page is inert', c.p.evaluate("() => document.querySelectorAll('[inert]').length") == 0)
    c.close()


def t_gate_keyboard(browser, base, name):
    """N3-AC3: keyboard only: Tab to the box, Space, Tab to Continue, Enter."""
    tag = name
    c = Ctx(browser, base, f'gate-kbd-{tag}', (390, 800))
    p = c.p
    c.goto(name)
    if not check(f'N3-AC3 {tag}: the gate opens (keyboard run, 390 px)', gate_shown(p)):
        c.close()
        return
    p.wait_for_timeout(300)

    def tab_to(tid):
        for _ in range(12):
            if p.evaluate('() => document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.testid : null') == tid:
                return True
            p.keyboard.press('Tab')
        return False
    check(f'N3-AC3 {tag}: Tab reaches the checkbox', tab_to('rules-gate-check'))
    p.keyboard.press('Space')
    check(f'N3-AC3 {tag}: Space ticks the checkbox', T(p, 'rules-gate-check').first.is_checked())
    check(f'N3-AC3 {tag}: Tab reaches Continue', tab_to('rules-gate-continue'))
    p.keyboard.press('Enter')
    p.wait_for_timeout(800)
    check(f'N3-AC3 {tag}: Enter on Continue closes the gate', not gate_visible_now(p))
    check(f'N3-AC3 N3-AC2 {tag}: the keyboard run stores the key', (p.evaluate(STORE)['local'] or {}).get(KEY) == '1')
    c.close()


def t_gate_axe(browser, base, name, vp, scheme):
    tag = f'{name}@{vp[0]}-{scheme}'
    if not check(f'N3-AC3 {tag}: axe-core available', AXE, AXE_PATHS):
        return
    c = Ctx(browser, base, f'axe-gate-{tag}', vp, scheme, bypass_csp=True)
    p = c.p
    c.goto(name)
    if not check(f'N3-AC3 {tag}: the gate is open for the axe run', gate_shown(p)):
        c.close()
        return
    p.evaluate('async () => { await document.fonts.ready; }')
    p.add_script_tag(path=AXE)
    v = p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
        return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
    check(f'N3-AC3 {tag}: axe-core reports no violations with the gate open', not v, '; '.join(v)[:700])
    sizes = p.evaluate("""(sel) => { const g = document.querySelector(sel);
      const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { w: r.width, h: r.height }; };
      const cb = g.querySelector('[data-testid="rules-gate-check"]');
      const lab = cb && cb.labels && cb.labels[0];
      let cbBox = box(cb);
      if (lab && lab.contains(cb)) cbBox = box(lab);
      else if (lab) { const a = box(cb), b = box(lab); cbBox = { w: Math.max(a.w, b.w), h: Math.max(a.h, b.h) }; }
      return { buy: box(g.querySelector('[data-testid="rules-gate-buy"]')), check: cbBox,
               go: box(g.querySelector('[data-testid="rules-gate-continue"]')) }; }""", GATE)
    small = {k: v for k, v in sizes.items() if not v or v['w'] < 44 or v['h'] < 44}
    check(f'N3-AC3 {tag}: the buy link, the checkbox and Continue are at least 44 x 44 px (R8)', not small, sizes)
    box = p.locator(GATE).first.bounding_box()
    check(f'N3-AC3 {tag}: the gate fits the viewport width', box and box['x'] >= -1 and box['x'] + box['width'] <= vp[0] + 1, box)
    p.screenshot(path=f'{SHOTS}/gate-{tag}.png')
    c.close()


def t_gate_blocked(browser, base, name, variant):
    """N3-AC2: storage unavailable: the gate still opens and Continue works for that page view (R11)."""
    tag = f'{name} ({variant})'
    c = Ctx(browser, base, f'gate-blocked-{name}', init=BLOCKED[variant])
    p = c.p
    c.goto(name)
    if not check(f'N3-AC2 {tag}: the gate still opens when storage is unavailable', gate_shown(p)):
        c.close()
        return
    T(p, 'rules-gate-check').first.check()
    go = T(p, 'rules-gate-continue').first
    check(f'N3-AC2 {tag}: ticking the box enables Continue', go.evaluate("(b) => !(b.disabled === true || b.getAttribute('aria-disabled') === 'true')"))
    go.click()
    p.wait_for_timeout(800)
    check(f'N3-AC2 {tag}: Continue closes the gate for this page view', not gate_visible_now(p))
    check(f'N3-AC3 {tag}: after Continue nothing is inert', p.evaluate("() => document.querySelectorAll('[inert]').length") == 0)
    check(f'N3-AC2 {tag}: no uncaught page error', not c.pageerrors, c.pageerrors)
    c.close()


# ------------------------------------------------------------------ main
def main():
    print(f'# test_notice.py site {SITE}', flush=True)
    if not os.path.isdir(SITE):
        check(f'N2-AC1 the site folder exists ({SITE})', False, SITE)
    present = []
    for name in PAGES:
        if have(name):
            present.append(name)
        elif name in OPTIONAL:
            skip(f'N1 N2 N3 {name}', f'{PAGES[name][1]} is not in {os.path.relpath(SITE, ROOT)} (Phase 3 page, not built yet)')
        else:
            check(f'N2-AC1 {name}: {PAGES[name][1]} is in {os.path.relpath(SITE, ROOT)}', False, SITE)
    if os.path.isdir(SITE):
        srv, base = serve.start(SITE, 0)
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                for name in present:
                    section(f'N2-AC1 {name}', t_notice, browser, base, name)
                    for vp in VIEWPORTS:
                        for scheme in SCHEMES:
                            section(f'N2-AC1 axe {name}@{vp[0]}-{scheme}', t_notice_axe, browser, base, name, vp, scheme)
                for name in CREDIT_PAGES:
                    if name in present:
                        for vp in VIEWPORTS:
                            section(f'N1-AC1 {name}@{vp[0]}', t_credit, browser, base, name, vp)
                for name in present:
                    if name not in TOOLS:
                        section(f'N3-AC1 {name} no gate', t_no_gate, browser, base, name)
                for name in TOOLS:
                    if name not in present:
                        continue
                    section(f'N3 {name} gate', t_gate, browser, base, name)
                    section(f'N3-AC2 {name} preset', t_gate_preset, browser, base, name)
                    section(f'N3-AC3 {name} keyboard', t_gate_keyboard, browser, base, name)
                    for variant in BLOCKED:
                        section(f'N3-AC2 {name} {variant}', t_gate_blocked, browser, base, name, variant)
                    for vp in VIEWPORTS:
                        for scheme in SCHEMES:
                            section(f'N3-AC3 axe {name}@{vp[0]}-{scheme}', t_gate_axe, browser, base, name, vp, scheme)
                browser.close()
        finally:
            srv.shutdown()
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_notice.json', 'w') as f:
        json.dump({'suite': 'test_notice', 'site': SITE, 'passed': passed, 'failed': failed, 'skipped': skipped}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed, {len(skipped)} skipped', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
