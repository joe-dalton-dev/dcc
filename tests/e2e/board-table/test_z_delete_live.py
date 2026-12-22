#!/usr/bin/env python3
"""Browser checks for Workstream Z on the live table app (wrangler dev, table test config): Z2-AC4 (the owner's
Delete on the Sheet tab of /p/<id>), Z2-AC5 (?crawler=mine&tab=sheet&delete=1), Z3-AC1 (party-delete on the DM board
/b/<id>), Z3-AC3 (party-delete on the GM's /p/<id> party card), Z3-AC4 and AC5 end to end (a deleted party's
claimed crawler is back in its player's My characters, played), Z1 on those pages and Z5-AC1 (no window.confirm or
alert). Each flow runs at one of 390 / 1200 px and light / dark, so all four are covered across the suite.

Usage: node build.mjs && python3 tests/e2e/board-table/test_z_delete_live.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_z_delete_live.json, reports/z-delete-live/board-table-wrangler.log and screenshots in
reports/z-delete-live-shots/. Every check id starts with the AC id it covers. Exit 1 if any check failed.

The server, the Access tokens and the browser contexts are tests/e2e/board-table/test_board_table.py's (imported as
BT, as test_player_tabs.py imports test_party.py): BT1 (the Access header on every request), BT5 (assign selects).

Readings:
  ZL1 Parties are made with POST /api/parties {name} and members added with POST /api/parties/<id>/members from the
      GM's page (same origin, the GM's Access header); crawlers are assigned on the GM's board (BT5).
  ZL2 <name> in the pop-up and in remove-crawler is the crawler's name as GET /api/characters gives it to its player
      (`placed[].name`); <party> is the party's name.
  ZL3 The pop-up is read as in tests/e2e/table/test_z_delete.py (ZD1, ZD2); Approve and Cancel read "Approve" and
      "Cancel". Z3-AC1's name lists are read as: the line starts with its fixed words and holds every name.
  ZL4 "On the ack a player goes to /play/": the player's page URL path becomes /play/ within 10 s.
  ZL5 party-delete on the board may sit in a menu: when it is in the page but not visible, the board header's menu
      button (aria-haspopup or aria-expanded, inside board-header if there is one, else the board) is clicked first.
  ZL6 The Sheet tab is the tab whose testid is tab-edit and whose label is "Sheet" (W1, test_player_tabs.py).
"""
import sys, os, re, json, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
sys.path.insert(0, HERE)
sys.path.insert(0, ROOT + '/tests/support')
import test_board_table as BT  # noqa: E402  (also installs rules_gate)
import v8cov  # noqa: E402
import zf_board as F  # noqa: E402  (spec ZF: the extra presses)
from playwright.sync_api import sync_playwright  # noqa: E402

REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/z-delete-live-shots'
LOGDIR = REPORTS + '/z-delete-live'
os.makedirs(SHOTS, exist_ok=True)
GM = BT.GM
ANN = 'zann@example.test'
BEA = 'zbea@example.test'
BT.EMAILS[:] = [GM, ANN, BEA]
S = BT.S
T, shown, txt, wait_for = BT.T, BT.shown, BT.txt, BT.wait_for

PARTY_FIRST = 'Everyone is signed out of this game and its board, fights and logs are deleted.'
BACK = "These characters go back to their players' My characters: "
GONE = 'These characters have no player and are deleted: '
UNDONE = 'This cannot be undone.'
REMOVE_LAST = 'This cannot be undone. Copy the export code first if you might want them back.'
PLAYED_META = 'Not in a game yet · has played before'
SHEET = 'edit'  # ZL6: the player's Sheet tab is tab-edit (test_player_tabs.py FOUR / FOUR_LABELS)
SHEET_TAB = 'tab-' + SHEET

passed, failed = BT.passed, BT.failed
check, section = BT.check, BT.section

INIT = """window.__nativeDialogs = [];
for (const k of ['confirm', 'alert', 'prompt']) {
  window[k] = function () { window.__nativeDialogs.push(k); return k === 'confirm' ? false : undefined; };
}"""
DLG = """() => {
  const d = [...document.querySelectorAll('dialog[data-testid=confirm-dialog]')].find((x) => x.open) || null;
  const a = document.activeElement;
  if (!d) return { open: false, focus: a && a.getAttribute('data-testid') };
  const t = d.querySelector('[data-testid=confirm-title]');
  const body = d.querySelector('[data-testid=confirm-body]');
  const r = d.getBoundingClientRect();
  return { open: true, modal: d.matches(':modal'), title: t ? t.textContent.trim() : null,
    lines: body ? [...body.querySelectorAll('p')].map((p) => p.textContent.trim()) : null,
    buttons: [...d.querySelectorAll('button')].map((b) => { const q = b.getBoundingClientRect();
      return { tid: b.getAttribute('data-testid'), text: b.textContent.trim(), h: q.height, w: q.width,
               bg: getComputedStyle(b).backgroundColor }; }),
    focus: a && a.getAttribute('data-testid'), box: [r.left, r.right, innerWidth] };
}"""


def ctx_for(email, vp=(1200, 900), scheme='light'):
    ctx = BT.new_ctx(email, vp, scheme)
    ctx.add_init_script(INIT)
    return ctx


def page(ctx, path):
    p = BT.watch_ws(ctx.new_page())
    p.native = []
    p.on('dialog', lambda d: p.native.append(d.type))
    p.goto(S['base'] + path)
    return p


def natives(p):
    try:
        return (p.evaluate('() => window.__nativeDialogs || []') or []) + getattr(p, 'native', [])
    except Exception:  # noqa: BLE001
        return getattr(p, 'native', [])


def short(n):
    """The tracker and board show a sample crawler's name without its " (sample)" suffix (tracker sname)."""
    return (n or '').removesuffix(' (sample)')


def red(bg):
    m = [float(x) for x in re.findall(r'[\d.]+', bg or '')]
    return len(m) >= 3 and m[0] > 150 and m[1] < 110 and m[2] < 110


def state(p, want_open, ms=5000):
    s = p.evaluate(DLG)
    for _ in range(ms // 100):
        if bool(s.get('open')) == want_open:
            return s
        p.wait_for_timeout(100)
        s = p.evaluate(DLG)
    return s


def look(s, tag, approve, cancel, vp):
    b = {x['tid']: x for x in s.get('buttons') or []}
    a, c = b.get(approve), b.get(cancel)
    check(f'Z1-AC1 {tag}: the pop-up is a modal dialog', s.get('open') and s.get('modal'), s)
    check(f'Z1-AC1 {tag}: Approve is {approve} ("Approve", red), Cancel is {cancel} ("Cancel") (ZL3)',
          a and c and a['text'] == 'Approve' and c['text'] == 'Cancel' and red(a['bg']), s.get('buttons'))
    check(f'Z1-AC2 {tag}: focus is on Cancel', s.get('focus') == cancel, s.get('focus'))
    check(f'Z1-AC4 {tag}: Approve and Cancel are at least 44 x 44 px', a and c and min(a['h'], a['w'], c['h'], c['w']) >= 44,
          s.get('buttons'))
    bx = s.get('box') or [0, 0, 0]
    check(f'Z1-AC4 {tag}: the pop-up fits the {vp[0]} px screen', s.get('open') and bx[0] >= 0 and bx[1] <= bx[2] + 0.5, bx)


def cancel_and_escape(p, tag, opener, cancel, still):
    """Cancel and Escape each close the (open) pop-up and leave the thing (Z5-AC1)."""
    was = p.evaluate(DLG).get('open')
    if T(p, cancel).count():
        T(p, cancel).first.click()
    s = state(p, False)
    check(f'Z5-AC1 {tag}: Cancel closes the pop-up and leaves it', was and not s.get('open') and still(), s)
    opener().first.click()
    was = state(p, True).get('open')
    p.keyboard.press('Escape')
    s = state(p, False)
    check(f'Z5-AC1 {tag}: Escape closes the pop-up and leaves it', was and not s.get('open') and still(), s)


def api(p, method, path, body=None):
    return BT.api_status(p, method, path, None if body is None else json.dumps(body))


def new_party(gp, name, players):
    r = api(gp, 'POST', '/api/parties', {'name': name})
    if r[0] != 201:
        raise RuntimeError(f'create party: {r}')
    pid = r[1]['partyId']
    for e in players:
        a = api(gp, 'POST', f'/api/parties/{pid}/members', {'email': e})
        if a[0] not in (200, 201):
            raise RuntimeError(f'add {e}: {a}')
    return pid


def assign(G, pid, who):
    """who: {sample first name: email}; on the GM board (BT5). Returns the board page and the crawler ids."""
    b = BT.open_board(G, pid)
    ids = BT.crawler_ids(b)
    for nm, email in who.items():
        if not BT.choose(b, ids[nm], email):
            raise RuntimeError(f'no assign option for {email}')
        wait_for(lambda: BT.ops_sent(b, 0, 'assign'), 10, page=b)
        b.wait_for_timeout(500)
    return b, ids


def placed_name(p, pid):
    r = api(p, 'GET', '/api/characters')
    row = next((x for x in (r[1] or {}).get('placed', []) if x.get('partyId') == pid), None)
    return row['name'] if row else None


def open_sheet(ctx, pid, extra=''):
    p = page(ctx, f'/p/{pid}?crawler=mine&tab=sheet{extra}')
    wait_for(lambda: T(p, SHEET_TAB).count() > 0, 20, page=p)
    p.wait_for_timeout(500)
    return p


def selected_tab(p):
    return p.evaluate("""() => { const e = document.querySelector('[data-testid^="tab-"][aria-selected="true"]');
        return e ? e.getAttribute('data-testid').slice(4) : null; }""")


# ------------------------------------------------------------------ setup
def t_setup():
    G = ctx_for(GM)
    S['G'] = G
    gp = page(G, '/run/')
    gp.wait_for_load_state('networkidle')
    S['gp'] = gp
    S['p1'] = new_party(gp, 'Zed One', [ANN])
    S['p2'] = new_party(gp, 'Zed Two', [ANN, BEA])
    S['p3'] = new_party(gp, 'Zed Three', [])
    b1, S['ids1'] = assign(G, S['p1'], {'Dana': ANN})
    b1.close()
    b2, S['ids2'] = assign(G, S['p2'], {'Marcus': ANN})
    b2.close()
    A = ctx_for(ANN, (390, 800), 'dark')
    S['A'] = A
    ap = page(A, '/play/')
    ap.wait_for_load_state('networkidle')
    S['n1'], S['n2'] = placed_name(ap, S['p1']), placed_name(ap, S['p2'])
    check('Z2-AC4 setup: Ann has a crawler in Zed One and in Zed Two (ZL1)', S['n1'] and S['n2'], [S['n1'], S['n2']])
    ap.close()


# ------------------------------------------------------------------ Z2-AC4 the owner's Delete on the Sheet tab
def t_owner_delete():
    A, pid, name = S['A'], S['p1'], short(S['n1'])
    tag = 'Z2-AC4 player@390-dark'
    p = open_sheet(A, pid)
    check(f'Z1-AC3 {tag}: DCCConfirm.ask is on /p/<id>', p.evaluate("() => typeof (window.DCCConfirm || {}).ask === 'function'"))
    if selected_tab(p) != SHEET and T(p, SHEET_TAB).count():
        T(p, SHEET_TAB).first.click()
    rc = T(p, 'remove-crawler')
    wait_for(lambda: shown(rc), 10, page=p)
    check(f'{tag}: the owner sees remove-crawler "Delete {name}…" on the Sheet tab', shown(rc)
          and txt(rc) == f'Delete {name}…' and selected_tab(p) == SHEET, [txt(rc), selected_tab(p)])
    if not shown(rc):
        p.close()
        return
    rc.first.click()
    s = state(p, True)
    look(s, tag, 'remove-confirm', 'remove-cancel', (390, 800))
    check(f'{tag}: the title is "Delete {name}?"', s.get('title') == f'Delete {name}?', s.get('title'))
    want = [f'{name} is removed from Zed One for everyone, with their sheet, gear and roll log.', REMOVE_LAST]
    check(f'{tag}: the lines name the crawler and the party', s.get('lines') == want, s.get('lines'))
    if s.get('open'):
        p.screenshot(path=f'{SHOTS}/remove-390-dark.png')
    cancel_and_escape(p, tag, lambda: T(p, 'remove-crawler'), 'remove-cancel',
                      lambda: not BT.ops_sent(p, 0, 'remove') and shown(T(p, 'remove-crawler')))
    T(p, 'remove-crawler').first.click()
    state(p, True)
    n = len(p.frames_out)
    v8cov.snapshot_all()  # the page navigates itself after Approve, which drops its uncounted coverage
    T(p, 'remove-confirm').first.click(timeout=3000)
    gone = wait_for(lambda: p.url.split('?')[0].endswith('/play/'), 10, page=p)
    check(f'{tag}: Approve sends op remove for the crawler (ZL4) and the player goes to /play/',
          [o.get('cid') for o in BT.ops_sent(p, n, 'remove')] == [S['ids1']['Dana']] and gone,
          [BT.ops_sent(p, n), p.url])
    check(f'Z5-AC1 {tag}: no window.confirm, alert or prompt', not natives(p), natives(p))
    b = BT.open_board(S['G'], pid, ready=False)
    BT.T(b, 'board').first.wait_for(timeout=15000)
    b.wait_for_timeout(1500)
    check('Z2-AC4 the removed crawler is gone from the GM board', S['ids1']['Dana'] not in BT.crawler_ids(b).values(),
          BT.crawler_ids(b))
    b.close()
    p.close()


def t_gm_sees_remove():
    """Z2-AC4: the GM still sees remove-crawler on every crawler (here: Sam, unclaimed, in Zed One)."""
    G, pid = S['G'], S['p1']
    p = page(G, f'/p/{pid}')
    wait_for(lambda: p.locator('[data-testid="party-row"]').count() >= 1, 20, page=p)
    row = p.locator('[data-testid="party-row"]').filter(has_text=re.compile(r'\bSam\b'))  # ZB4-AC3: not the "Sample" chip
    if row.count():
        row.first.click()
    for t in ('edit',):
        if T(p, f'tab-{t}').count() and not shown(T(p, 'remove-crawler')):
            T(p, f'tab-{t}').first.click()
            p.wait_for_timeout(300)
    rc = T(p, 'remove-crawler')
    check('Z2-AC4 the GM sees remove-crawler on an unclaimed crawler', shown(rc), txt(rc))
    if shown(rc):
        rc.first.click()
        s = state(p, True)
        check('Z2-AC4 the GM\'s pop-up names the crawler and the party', s.get('open') and (s.get('title') or '').startswith('Delete ')
              and any('Zed One' in x for x in s.get('lines') or []), s)
        p.keyboard.press('Escape')
        state(p, False)
    check('Z5-AC1 GM /p/: no window.confirm, alert or prompt', not natives(p), natives(p))
    p.close()


# ------------------------------------------------------------------ Z2-AC5 delete=1
def t_delete_param():
    A, pid, name = S['A'], S['p2'], short(S['n2'])
    tag = 'Z2-AC5 player'
    p = open_sheet(A, pid, '&delete=1')
    s = state(p, True, 8000)
    check(f'{tag}: delete=1 with crawler=mine opens the pop-up on load for the own crawler',
          s.get('open') and s.get('title') == f'Delete {name}?', s)
    search = p.evaluate('() => location.search')
    check(f'{tag}: the delete parameter is dropped (history.replaceState)', 'delete' not in search and 'crawler=mine' in search, search)
    was = s.get('open')
    if T(p, 'remove-cancel').count():
        T(p, 'remove-cancel').first.click()
    s = state(p, False)
    check(f'{tag}: Cancel leaves the player on the Sheet tab with the crawler still there',
          was and not s.get('open') and selected_tab(p) == SHEET and not BT.ops_sent(p, 0, 'remove'), [selected_tab(p), s])
    p.reload()
    p.wait_for_timeout(2000)
    check(f'{tag}: after a reload (no delete parameter) no pop-up opens: it opened once', not p.evaluate(DLG).get('open'))
    p.close()
    G = S['G']
    g = page(G, f'/p/{pid}?crawler=mine&tab=sheet&delete=1')
    g.wait_for_timeout(3000)
    check(f'{tag}: the GM, who has no crawler here, gets no pop-up from delete=1', not g.evaluate(DLG).get('open'))
    g.close()
    q = page(A, f'/p/{pid}?delete=1')
    q.wait_for_timeout(3000)
    check(f'{tag}: delete=1 without crawler=mine opens no pop-up', not q.evaluate(DLG).get('open'))
    check(f'Z5-AC1 {tag}: no window.confirm, alert or prompt', not natives(q), natives(q))
    q.close()


# ------------------------------------------------------------------ Z3-AC1 the board
def board_delete(p):
    """ZL5: party-delete, opening the board header's menu first if it is hidden there."""
    F.open_menu(p)  # ZF3-AC1: under 600 px "Delete game" is behind header-menu
    d = T(p, 'party-delete')
    if d.count() and not d.first.is_visible():
        menu = p.locator('[data-testid="board-header"] [aria-haspopup], [data-testid="board-header"] [aria-expanded]')
        if not menu.count():
            menu = p.locator('[data-testid="board"] [aria-haspopup], [data-testid="board"] [aria-expanded]')
        if menu.count():
            menu.first.click()
            p.wait_for_timeout(300)
    return d


def t_board_delete():
    G, pid = S['G'], S['p2']
    tag = 'Z3-AC1 board@1200-light'
    b = BT.open_board(G, pid)
    ids = BT.crawler_ids(b)
    check(f'Z1-AC3 {tag}: DCCConfirm.ask is on /b/<id>', b.evaluate("() => typeof (window.DCCConfirm || {}).ask === 'function'"))
    d = board_delete(b)
    check(f'{tag}: the GM board has party-delete "Delete game…" (GM, 17 Dec: game, not party)', shown(d) and txt(d) == 'Delete game…', [d.count(), txt(d)])
    if not shown(d):
        b.close()
        return
    d.first.click()
    s = state(b, True)
    look(s, tag, 'party-delete-confirm', 'party-delete-cancel', (1200, 900))
    check(f'{tag}: the title is "Delete Zed Two?"', s.get('title') == 'Delete Zed Two?', s.get('title'))
    lines = s.get('lines') or []
    back = next((x for x in lines if x.startswith(BACK)), '')
    gone = next((x for x in lines if x.startswith(GONE)), '')
    dana = b.locator(f'[data-testid="roster-card"][data-id="{ids["Dana"]}"] [data-testid="roster-name"]')
    sam = b.locator(f'[data-testid="roster-card"][data-id="{ids["Sam"]}"] [data-testid="roster-name"]')
    dn, sn = txt(dana) or 'Dana', txt(sam) or 'Sam'
    check(f'{tag}: the lines: first line, the claimed names, the unclaimed names, "This cannot be undone." (ZL3)',
          lines and lines[0] == PARTY_FIRST and lines[-1] == UNDONE and short(S['n2']) in back and dn in gone and sn in gone
          and short(S['n2']) not in gone, lines)
    cancel_and_escape(b, tag, lambda: board_delete(b), 'party-delete-cancel',
                      lambda: '/b/' in b.url and BT.api_status(b, 'GET', f'/api/parties/{pid}/me')[0] == 200)
    board_delete(b).first.click()
    state(b, True)
    v8cov.snapshot_all()  # the page navigates itself after Approve, which drops its uncounted coverage
    T(b, 'party-delete-confirm').first.click(timeout=3000)
    went = wait_for(lambda: b.url.split('?')[0].endswith('/run/'), 15, page=b)
    check(f'{tag}: Approve deletes the party and the GM goes to /run/', went, b.url)
    me = BT.api_status(b, 'GET', '/api/me')
    check(f'{tag}: the party is gone from /api/me', not [x for x in (me[1] or {}).get('parties', []) if x.get('id') == pid], me)
    check(f'Z5-AC1 {tag}: no window.confirm, alert or prompt', not natives(b), natives(b))
    b.close()


def t_returned():
    """Z3-AC4, AC5 end to end: Ann's crawler from Zed Two is back in her My characters, played."""
    A = S['A']
    p = page(A, '/play/')
    p.wait_for_load_state('networkidle')
    r = api(p, 'GET', '/api/characters')
    row = next((x for x in (r[1] or {}).get('unplaced', []) if x.get('name') == S['n2']), None)
    check('Z3-AC4 the deleted party\'s claimed crawler is in its player\'s unplaced list', row is not None, r)
    check('Z3-AC5 ... marked played: true', bool(row) and row.get('played') is True, row)
    if row:
        li = p.locator(f'li[data-testid=char-row][data-id="{row["id"]}"]')
        wait_for(lambda: li.count() == 1, 10, page=p)
        t = li.inner_text() if li.count() else ''
        check(f'Z3-AC5 /play/ shows it with "{PLAYED_META}", char-use and char-delete, no char-edit',
              PLAYED_META in t and li.locator('[data-testid=char-use]').count() == 1
              and li.locator('[data-testid=char-delete]').count() == 1 and li.locator('[data-testid=char-edit]').count() == 0, t)
        one = api(p, 'GET', f'/api/characters/{row["id"]}')
        check('Z3-AC4 its code is the DCT1 export', one[0] == 200 and str((one[1] or {}).get('code', '')).startswith('DCT1.'), one[0])
    bea = ctx_for(BEA)
    q = page(bea, '/play/')
    q.wait_for_load_state('networkidle')
    r2 = api(q, 'GET', '/api/characters')
    check('Z3-AC4 a member with no crawler in the party gets nothing back', (r2[1] or {}).get('unplaced') == [], r2)
    q.close()
    bea.close()
    p.close()


# ------------------------------------------------------------------ Z3-AC3 the GM's /p/<id> party card
def t_tracker_party_delete():
    G2 = ctx_for(GM, (1200, 900), 'dark')
    pid = S['p3']
    tag = 'Z3-AC3 tracker@1200-dark'
    p = page(G2, f'/p/{pid}')
    wait_for(lambda: T(p, 'party-delete').count() > 0, 20, page=p)
    d = T(p, 'party-delete')
    check(f'{tag}: the GM\'s party card keeps party-delete', shown(d), d.count())
    if not shown(d):
        G2.close()
        return
    d.first.click()
    s = state(p, True)
    look(s, tag, 'party-delete-confirm', 'party-delete-cancel', (1200, 900))
    check(f'{tag}: the title is "Delete Zed Three?" and the first line is AC1\'s',
          s.get('title') == 'Delete Zed Three?' and (s.get('lines') or [''])[0] == PARTY_FIRST, s)
    check(f'{tag}: the inline confirm row is gone (only the pop-up holds party-delete-confirm)',
          T(p, 'party-delete-confirm').count() == 1 and p.evaluate(
              "() => !!document.querySelector('dialog[open] [data-testid=party-delete-confirm]')"))
    cancel_and_escape(p, tag, lambda: T(p, 'party-delete'), 'party-delete-cancel',
                      lambda: BT.api_status(p, 'GET', f'/api/parties/{pid}/me')[0] == 200)
    T(p, 'party-delete').first.click()
    state(p, True)
    v8cov.snapshot_all()  # the page navigates itself after Approve, which drops its uncounted coverage
    T(p, 'party-delete-confirm').first.click(timeout=3000)
    ok = wait_for(lambda: not [x for x in (BT.api_status(S['gp'], 'GET', '/api/me')[1] or {}).get('parties', [])
                               if x.get('id') == pid], 15)
    check(f'{tag}: Approve deletes the party', ok)
    check(f'Z5-AC1 {tag}: no window.confirm, alert or prompt', not natives(p), natives(p))
    G2.close()


def t_player_no_party_delete():
    A = S['A']
    p = page(A, f'/p/{S["p1"]}')
    p.wait_for_timeout(2500)
    check('Z3-AC1 a player sees no party-delete on /p/<id>', not shown(T(p, 'party-delete')))
    p.close()


def main():
    print('# test_z_delete_live.py (table, wrangler dev)', flush=True)
    v8cov.reset()
    srv = None
    try:
        keys = BT.make_keys()
        S['tokens'] = keys['tokens']
        # the wrangler log goes to reports/z-delete-live/, so board-table's own log is left alone
        os.makedirs(LOGDIR, exist_ok=True)
        BT.REPORTS = LOGDIR
        try:
            srv = BT.Server(keys)
        finally:
            BT.REPORTS = REPORTS
        S['srv'] = srv
        srv.start()
        S['base'] = srv.base
        with sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('Z setup', t_setup)
            section('Z3-AC1 player has no party-delete', t_player_no_party_delete)
            section('Z2-AC4 owner delete', t_owner_delete)
            section('Z2-AC4 GM sees remove', t_gm_sees_remove)
            section('Z2-AC5 delete=1', t_delete_param)
            section('Z3-AC1 board delete', t_board_delete)
            section('Z3-AC4 returned', t_returned)
            section('Z3-AC3 tracker party delete', t_tracker_party_delete)
            S['browser'].close()
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check('Z the table server and browser ran', False, f'{type(e).__name__}: {e}')
    finally:
        if srv:
            srv.cleanup()
    check('Z1-AC3 zero securitypolicyviolation events across the suite', not BT.CSP_VIOLATIONS, BT.CSP_VIOLATIONS[:10])
    check('Z1-AC3 no request to another origin', not BT.OUTSIDE, BT.OUTSIDE[:10])
    check('Z1-AC3 zero uncaught page or console errors', not BT.ERRORS, '\n'.join(BT.ERRORS[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_z_delete_live.json', 'w') as f:
        json.dump({'suite': 'test_z_delete_live', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
