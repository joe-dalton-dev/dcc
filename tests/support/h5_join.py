"""Shared helpers for the joining checks (SPEC H5, with H2-AC4 and H2-AC6), used by the demo party suite
(tests/e2e/party/test_party.py, section t_h5_join) and the table suite (tests/e2e/board-table/test_board_table.py,
section t_h5_join). Written from docs/SPEC.md H5 and docs/TRACKER-UI.md; nothing here reads the implementation.

Testids pinned for the join screen (the builder adds them to docs/TRACKER-UI.md "Party page"):
  join-screen          the join screen: shown to a player of the party who owns no crawler (H5-AC1); gone once it owns one
  join-claim (many)    inside join-screen, one per unclaimed crawler, data-id = crawler id; tapping it claims that crawler
  join-import          inside join-screen, the box (textarea or input) for one DCC5. or DCT1. code
  join-import-go       inside join-screen, the button that imports the code in join-import
  join-msg             inside join-screen, the result line; data-kind="error" when a code is refused

Readings (where the spec leaves a detail open; listed in the H5 test report):
J1 The join screen replaces nothing the F4 checks need: party-row (with data-id) and party-role stay in the DOM.
   A claim button inside join-screen may carry the F4 testid `claim` instead of `join-claim` (TRACKER-UI already
   pins `claim`); either is accepted, and it must carry data-id.
J2 "An import box for one code": a box holding two codes is refused with join-msg data-kind="error" and nothing is
   sent that changes the party (the server takes exactly one code from a player, H2-AC6).
J3 Import prompts the tracker already has for codes (cw-prompt, dup-prompt) may appear; the suite confirms or keeps.
J4 After a claim or an import, party-role reads `Player · <crawler name>` (TRACKER-UI) and the crawler's party-row on
   the player's own page has aria-current="true" (BT8's reading).
J5 "A second import while owning one is refused forbidden": the page offers no second import (join-screen is gone), so
   the suite sends the op itself over a second WebSocket from the player's page (same origin, same session or Access
   header; frame { type: 'op', op }, f3-readings R1) and expects `rejected` code `forbidden`.
J6 "Whatever the outcome": a good link, a wrong secret (signed-out) and a party that does not exist (party-missing on
   the demo, signed-out on the table). Each time location.hash ends empty, history.replaceState was called with a URL
   that has no fragment, history.pushState was never called with the secret, and history.length did not grow.
J7 "No secret reaches a path, query, Referer, log": every request URL and Referer header seen by the context, every
   console message and page error, every URL the page passed to pushState/replaceState, and the Wrangler log of the
   run; "D1 row": every file under the run's local state folder (D1 and Durable Object SQLite files, WAL included)
   is scanned for the secret's bytes (the object keeps only its SHA-256, H2-AC1). localStorage and sessionStorage hold
   it nowhere, except on the demo under `dccParty.v1.invite.<partyId>` (F4-AC2).
"""
import copy
import json
import os
import subprocess

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

HIST_INIT = """(() => {
  const send = (k, u) => { try { window.__dccH5Hist(k, u === null || u === undefined ? '' : new URL(String(u), location.href).href, history.length); } catch (e) {} };
  send('start', location.href);
  for (const m of ['pushState', 'replaceState']) {
    const o = history[m];
    history[m] = function (s, t, u) { send(m, u === undefined || u === null ? location.href : u); return o.apply(this, arguments); };
  }
})();"""


def trace(ctx):
    """Record, for the whole context: request URLs and Referers, console text and page errors, history calls (J6, J7).
    Call before the context opens a page."""
    log = {'requests': [], 'referers': [], 'console': [], 'history': [], 'sessions': []}
    ctx.expose_binding('__dccH5Hist', lambda source, kind, url, n: log['history'].append({'kind': kind, 'url': url, 'len': n}))
    ctx.add_init_script(HIST_INIT)

    def on_page(p):
        def req(r):
            log['requests'].append(r.url)
            log['referers'].append(r.headers.get('referer') or '')
            if r.method == 'POST' and r.url.endswith('/session'):
                log['sessions'].append(r.url)
        p.on('request', req)
        p.on('console', lambda m: log['console'].append(m.text))
        p.on('pageerror', lambda e: log['console'].append(str(e)))
    ctx.on('page', on_page)
    ctx.h5 = log
    return log


def leaks(log, secret, pages=()):
    """J7: every place in the trace (and the pages' current URLs) that holds the secret. 'start' is the URL the visitor
    opened (the link itself), so it is left out."""
    out = [f'request {u}' for u in log['requests'] if secret in u]
    out += [f'referer {u}' for u in log['referers'] if secret in u]
    out += [f'console {t[:120]}' for t in log['console'] if secret in t]
    out += [f'{h["kind"]} {h["url"]}' for h in log['history'] if h['kind'] != 'start' and secret in h['url']]
    out += [f'page url {p.url}' for p in pages if secret in p.url]
    return out


def fragment_removed(log, page, secret):
    """J6: (ok, detail) for the page that opened a link with `secret` in its fragment."""
    starts = [h for h in log['history'] if h['kind'] == 'start' and secret in h['url']]
    after = log['history'][log['history'].index(starts[-1]) + 1:] if starts else []
    reps = [h for h in after if h['kind'] == 'replaceState']
    pushes = [h for h in after if h['kind'] == 'pushState' and (secret in h['url'] or '#' in h['url'])]
    try:
        now = page.evaluate('[location.hash, history.length]')
    except Exception as e:  # noqa: BLE001
        return False, f'page gone: {e}'
    ok = (bool(starts) and now[0] == '' and secret not in page.url and any('#' not in h['url'] for h in reps)
          and not pushes and now[1] <= starts[-1]['len'])
    return ok, {'start': starts[-1] if starts else None, 'replaceState': reps, 'pushState': pushes, 'hash, length now': now}


def storage(p):
    return p.evaluate("""() => { const o = {}; for (const s of [localStorage, sessionStorage])
        for (let i = 0; i < s.length; i++) { const k = s.key(i); o[(s === localStorage ? 'local:' : 'session:') + k] = s.getItem(k); }
        return o; }""")


def storage_leaks(p, secret, allowed_key=None):
    """J7: storage keys whose value holds the secret, other than `allowed_key` (e.g. 'local:dccParty.v1.invite.<id>')."""
    return [k for k, v in storage(p).items() if secret in (v or '') and k != allowed_key]


def scan_files(folder, needles):
    """J7: files under `folder` whose bytes contain any of `needles` (str)."""
    hits = []
    bs = [n.encode() for n in needles if n]
    for dp, _, files in os.walk(folder):
        for f in files:
            path = os.path.join(dp, f)
            try:
                data = open(path, 'rb').read()
            except OSError:
                continue
            if any(b in data for b in bs):
                hits.append(os.path.relpath(path, folder))
    return hits


def file_has(path, needles):
    try:
        data = open(path, 'rb').read()
    except OSError:
        return False
    return any(n.encode() in data for n in needles if n)


def make_codes():
    """Original test crawlers (no names from the game): a builder DCC5. code for 'Juno', and tracker DCT1. export codes
    for 'Tove' and 'Wren', made by the repository's rules modules from the golden drafts (renamed, new numbers)."""
    golden = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
    drafts = {}
    for name, gid, no in (('Juno', 1, '7310042'), ('Tove', 4, '7310043'), ('Wren', 1, '7310044')):
        d = copy.deepcopy(next(c['draft'] for c in golden if c['id'] == gid))
        d['n'], d['no'] = name, no
        drafts[name] = d
    js = ("const R=require(process.argv[1]),P=require(process.argv[2]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "process.stdout.write(JSON.stringify({Juno:R.encode(d.Juno),Tove:P.exportCode(P.fromCode(R.encode(d.Tove))),"
          "Wren:P.exportCode(P.fromCode(R.encode(d.Wren)))}));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js', ROOT + '/src/rules/play.js'], input=json.dumps(drafts),
                         capture_output=True, text=True, check=True, timeout=60).stdout
    return json.loads(out)


def T(p, tid):
    return p.get_by_test_id(tid)


def join_screen(p):
    return T(p, 'join-screen')


def join_claims(p):
    """J1: the claim buttons inside join-screen (join-claim, or the F4 testid claim), each with data-id."""
    return p.locator('[data-testid="join-screen"] :is([data-testid="join-claim"], [data-testid="claim"])[data-id]')


def claim_ids(p):
    loc = join_claims(p)
    return sorted(loc.nth(i).get_attribute('data-id') for i in range(loc.count()))


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def on_join_screen(p):
    return shown(join_screen(p))


def submit_import(p, code):
    """Paste `code` in join-import and press join-import-go, answering the tracker's import prompts (J3)."""
    box = p.locator('[data-testid="join-screen"] [data-testid="join-import"]').first
    box.fill(code, timeout=5000)
    p.locator('[data-testid="join-screen"] [data-testid="join-import-go"]').first.click(timeout=5000)
    for _ in range(10):
        p.wait_for_timeout(200)
        if shown(T(p, 'cw-prompt')):
            T(p, 'cw-confirm').first.click()
        elif shown(T(p, 'dup-prompt')):
            T(p, 'dup-keep').first.click()
        else:
            break


def join_msg(p):
    loc = p.locator('[data-testid="join-screen"] [data-testid="join-msg"]')
    if loc.count() == 0:
        loc = T(p, 'join-msg')
    if loc.count() == 0:
        return None, ''
    return loc.first.get_attribute('data-kind'), loc.first.inner_text().strip()


def own_row_current(p, cid):
    """J4: the player's own crawler's party-row has aria-current="true". W1-AC8: a claimed player has no Party tab, so
    the same mark is read from the party strip item (party-strip-item, W1-AC3) when there is no row."""
    r = p.locator(f'[data-testid="party-row"][data-id="{cid}"]')
    if r.count() == 0:
        r = p.locator(f'[data-testid="party-strip-item"][data-id="{cid}"]')
    return r.count() > 0 and r.first.get_attribute('aria-current') == 'true'


def raw_op(p, pid, op, timeout_ms=8000):
    """J5: open a second WebSocket from the page (same origin, so the session cookie or Access header goes with it),
    wait for its snapshot, send one op frame and return { result: <ack|rejected frame>, frames, close }."""
    return p.evaluate("""([pid, op, ms]) => new Promise((resolve) => {
        const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/parties/${pid}/ws`);
        const out = { frames: [], sent: false };
        const done = () => { clearTimeout(t); try { ws.close(); } catch (e) {} resolve(out); };
        const t = setTimeout(() => { out.timeout = true; done(); }, ms);
        ws.onmessage = (e) => { let m = null; try { m = JSON.parse(e.data); } catch (x) { return; }
          out.frames.push(m && m.type);
          if (m && m.type === 'snapshot' && !out.sent) { out.sent = true; ws.send(JSON.stringify({ type: 'op', op })); }
          else if (m && (m.type === 'rejected' || m.type === 'ack') && m.opId === op.opId) { out.result = m; done(); } };
        ws.onclose = (e) => { out.close = e.code; if (!out.result) done(); };
        ws.onerror = () => { out.error = true; };
    })""", [pid, op, timeout_ms])
