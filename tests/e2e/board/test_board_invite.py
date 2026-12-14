#!/usr/bin/env python3
"""Browser tests for the invite strip on the DM board (SPEC Workstream V: V3-AC2, V3-AC3, V3-AC4, with V4), on the demo
(`wrangler dev`, demo config) and on the table (`wrangler dev` with the table test config and a test Access setup).

Usage: node build.mjs && python3 tests/e2e/board/test_board_invite.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_visible_codes_board.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
It is not picked up by scripts/test.sh's tests/e2e/*/test_*.py loop (the board directory is skipped there); the lead
adds it to the DM board step next to test_board.py.

Testids (docs/TRACKER-UI.md "Visible codes"): board-invite (the strip), board-invite-link, board-invite-copy,
board-invite-new, in the board header above the panels. Existing: board, board-grid, board-panel, members panel with
invite-reset / invite-link / invite-hidden, board-gm-only, party-start, link-invite, claim. Readings V-R1 to V-R4 and V-R6
are in tests/support/vcommon.py. In addition:
VB1 "Above the panels": the strip's bottom is at or above the top of `board-grid`.
VB2 Table setup (as test_board_table.py BT1, BT2): each context sends Cf-Access-Jwt-Assertion for its email; the GM taps
    "New party" on the table home and lands on /b/<id>.
VB3 (V3-AC3, GM 11 Dec) On the table nothing is kept: after "New party" no dccParty.v1.invite.* key exists and the strip offers
    board-invite-new; pressing it (or invite-reset) shows the link from memory, stored nowhere; a reload loses it.
VB4 Strip and members panel show the same link, whichever made it (held in memory, on the demo too: the board never writes
    dccParty.v1.invite.<id>, and removes the old kept one).
VB5 Old links stop working after a reset: POST /api/parties/<id>/session with the old secret answers 401, 403 or 404.
"""
import sys, os, re, atexit
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_visible_codes_board')
check, section, T, S = R.check, R.section, V.T, R.S
SITE = ROOT + '/dist/site'
GM = 'gm@example.test'
ANN = 'ann@example.test'
EMAILS = [GM, ANN]
SHOTS = ROOT + '/reports/board-invite-shots'
os.makedirs(SHOTS, exist_ok=True)


def board_ready(p):
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
    p.wait_for_timeout(300)


def strip_checks(p, pid, expect, label, same_secret=True):
    """The GM strip on the board: link as text equal to `expect` (a dict with url/secret), copy, position."""
    strip = T(p, 'board-invite')
    ok = check(f'V3-AC2 {label}: the board header shows the invite strip (board-invite)', V.shown(strip), strip.count())
    if not ok:
        return None
    link = V.link_in(p, 'board-invite-link')
    check(f'V3-AC2 {label}: board-invite-link shows the invite link as text', link and link['id'] == pid and (not expect or link['url'] == expect['url']), link)
    f = V.field(T(p, 'board-invite-link'))
    check(f'V3-AC2 {label}: the link is in a read-only, selectable field (V-R1)', f and f['readonly'] and f['selectable'], f)
    check(f'V3-AC2 {label}: the strip says "Players open this link to join."', 'Players open this link to join.' in strip.first.inner_text(), strip.first.inner_text()[:200])
    check(f'V3-AC2 {label} VB1: the strip sits above the panels', p.evaluate("""() => { const s = document.querySelector('[data-testid="board-invite"]');
        const g = document.querySelector('[data-testid="board-grid"]'); return !!s && !!g && s.getBoundingClientRect().bottom <= g.getBoundingClientRect().top + 1; }"""), None)
    clip = V.clip_after(p, T(p, 'board-invite-copy')) if T(p, 'board-invite-copy').count() else ''
    check(f'V3-AC2 {label}: board-invite-copy puts exactly the shown link on the clipboard (V-R2)', f and clip == f['value'] and link and clip == link['url'], (clip[:60], f))
    return link


# ------------------------------------------------------------------ demo
def t_demo_setup(b):
    base = S['dbase']
    A = V.new_ctx(R, b, base, 'demo-gm')
    S['dA'] = A
    p = A.new_page()
    p.goto(base + '/tracker/')
    T(p, 'party-start').first.wait_for(timeout=15000)
    T(p, 'party-start').first.click()
    p.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    pid = re.search(r'/p/(' + V.ID_RE + ')', p.url).group(1)
    T(p, 'party-links').first.wait_for(timeout=15000)
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    S['dpid'], S['dinv'] = pid, V.link_in(p, 'link-invite')
    check('V3-AC2 demo setup: a party was started and its invite link is known', S['dinv'] and S['dinv']['id'] == pid, S['dinv'])


def t_demo_board(b):
    base, pid, inv, A = S['dbase'], S['dpid'], S['dinv'], S['dA']
    p = A.new_page()
    p.goto(f'{base}/b/{pid}')
    board_ready(p)
    strip_checks(p, pid, inv, 'demo', True)
    m = p.locator('[data-testid="board-panel"][data-panel="members"]')
    check('V3-AC2 the members panel keeps its own invite controls (invite-reset)', m.locator('[data-testid="invite-reset"]').count() == 1, m.count())
    check('V3-AC2 the strip is not inside a panel (it is in the header)', p.evaluate("""() => { const s = document.querySelector('[data-testid="board-invite"]');
        return !!s && !s.closest('[data-testid="board-panel"]'); }"""), None)
    check('V3-AC4 the GM link never appears on the demo board', '#gm=' not in p.content(), None)
    # no link on this device -> New invite link
    p.evaluate('(id) => localStorage.removeItem("dccParty.v1.invite." + id)', pid)
    p.reload()
    board_ready(p)
    check('V3-AC2 with no invite link on this device the strip shows "New invite link" and no link',
          V.shown(T(p, 'board-invite')) and V.shown(T(p, 'board-invite-new')) and not V.link_in(p, 'board-invite-link')
          and re.search(r'new invite link', V.txt(T(p, 'board-invite-new')), re.I), V.txt(T(p, 'board-invite')))
    if V.shown(T(p, 'board-invite-new')):
        T(p, 'board-invite-new').first.click()
        new = V.wait_for(lambda: (lambda x: x if x and x['secret'] != inv['secret'] else None)(V.link_in(p, 'board-invite-link')), 10, page=p)
        p.wait_for_timeout(300)
        check('V3-AC3 demo: after board-invite-new the key dccParty.v1.invite.<id> is absent (the old kept link is removed; nothing is stored)',
              not V.invite_keys(p) and V.kept_invite(p, pid) is None, V.invite_keys(p))
        check('V3-AC2 "New invite link" on the board shows a new link in the strip', new and new['id'] == pid, new)
        if new:
            check('V3-AC3 demo: no other storage key holds the new secret', new['secret'] not in ' '.join(str(v) for v in V.storage(p).values()), sorted(V.storage(p)))
            mem = V.link_in(p, 'invite-link')
            check('V3-AC3 the members panel shows the same new link from memory', mem is not None and mem['secret'] == new['secret'], mem)
            p.reload()
            board_ready(p)
            check('V3-AC3 demo: after a reload the strip offers board-invite-new and shows no link',
                  V.shown(T(p, 'board-invite-new')) and not V.link_in(p, 'board-invite-link') and not V.invite_keys(p), V.txt(T(p, 'board-invite')))
            # the members panel's reset also keeps nothing
            p.locator('[data-testid="invite-reset"]').first.click()
            newer = V.wait_for(lambda: (lambda x: x if x and x['secret'] != new['secret'] else None)(V.link_in(p, 'invite-link')), 10, page=p)
            check('V3-AC3 VB4 a reset in the members panel makes another link', newer and newer['id'] == pid, newer)
            if newer:
                st = V.wait_for(lambda: (lambda x: x if x and x['secret'] == newer['secret'] else None)(V.link_in(p, 'board-invite-link')), 5, page=p)
                check('V3-AC3 VB4 ... the strip shows it too, and nothing is stored (no invite key, no secret in any value)',
                      st is not None and not V.invite_keys(p) and newer['secret'] not in ' '.join(str(v) for v in V.storage(p).values()), V.invite_keys(p))
                S['dinv'] = newer
    p.close()
    # a player never sees the strip
    inv = S['dinv']
    P = V.new_ctx(R, b, base, 'demo-player', vp=(390, 800))
    pp = P.new_page()
    pp.goto(inv['url'])
    V.wait_for(lambda: T(pp, 'claim').count() > 0, 15, page=pp)
    bp = P.new_page()
    bp.goto(f'{base}/b/{pid}')
    V.wait_for(lambda: V.shown(T(bp, 'board-gm-only')), 15, page=bp)
    bp.wait_for_timeout(500)
    check('V3-AC2 a player on /b/<id> sees board-gm-only and no invite strip', V.shown(T(bp, 'board-gm-only')) and T(bp, 'board-invite').count() == 0
          and T(bp, 'board-invite-link').count() == 0 and inv['secret'] not in bp.content(), T(bp, 'board-invite').count())
    check('V3-AC2 the invite key is not stored on the player\'s device', not [k for k in V.storage(bp) if 'dccParty.v1.invite.' in k], list(V.storage(bp)))
    P.close()
    check('V3-AC4 the invite secret is in no request URL of the GM device', not [u for u in A.requests if inv['secret'] in u], [u for u in A.requests if inv['secret'] in u][:3])


def t_demo_quality(b):
    base, pid = S['dbase'], S['dpid']
    for vp in V.VIEWPORTS:
        for scheme in V.SCHEMES:
            tag = f'{vp[0]} {scheme}'
            G = V.new_ctx(R, b, base, f'demo-quality {tag}', vp=vp, scheme=scheme, state=S['dA'].storage_state())
            p = G.new_page()
            p.goto(f'{base}/b/{pid}')
            board_ready(p)
            if T(p, 'board-invite-new').count() and not V.link_in(p, 'board-invite-link'):
                T(p, 'board-invite-new').first.click()  # nothing is kept, so make a link to measure
                V.wait_for(lambda: V.link_in(p, 'board-invite-link'), 10, page=p)
            ok, sw = V.no_sideways(p)
            check(f'V4-AC1 demo board with the strip has no horizontal scroll ({tag})', ok, sw)
            lk = T(p, 'board-invite-link')
            f = V.field(lk) if lk.count() else None
            check(f'V4-AC1 the link wraps inside its field ({tag})', f is not None and not f['overflowX']
                  and lk.first.evaluate('(e) => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1'), f)
            check(f'V4-AC1 the strip\'s Copy button is at least 44 px tall ({tag})', V.height_of(T(p, 'board-invite-copy')) >= 43.5, V.height_of(T(p, 'board-invite-copy')))
            v = V.axe(p)
            check(f'V4-AC2 axe clean on the demo board with the strip ({tag})', not v, '; '.join(v)[:500])
            G.close()


# ------------------------------------------------------------------ table
def t_table(b):
    base, tok = S['tbase'], S['tokens']
    G = V.new_ctx(R, b, base, 'table-gm', token=tok[GM])
    S['tG'] = G
    h = G.new_page()
    # Spec U3 (lead): New party is on /run/ since the front page split
    h.goto(base + '/run/')
    btn = h.get_by_role('button', name=re.compile('new game', re.I))  # ZA2-AC1 (was New party)
    btn.first.wait_for(timeout=15000)
    with h.expect_navigation(timeout=15000):
        btn.first.click()
    m = re.search(r'/b/(' + V.ID_RE + r')$', h.url)
    if not check('V3-AC3 VB2 "New party" opens /b/<id>', m, h.url):
        raise RuntimeError('no party')
    pid = m.group(1)
    S['tpid'] = pid
    # V3-AC3: "New party" keeps nothing on the device, so the strip offers a new link
    check('V3-AC3 after "New party" no dccParty.v1.invite.* key exists on the device', not V.invite_keys(h), V.invite_keys(h))
    board_ready(h)
    check('V3-AC3 after "New party" the board strip shows "New invite link" (board-invite-new) and no link',
          V.shown(T(h, 'board-invite')) and V.shown(T(h, 'board-invite-new')) and not V.link_in(h, 'board-invite-link')
          and re.search(r'new invite link', V.txt(T(h, 'board-invite-new')), re.I), V.txt(T(h, 'board-invite')))
    check('V3-AC3 the members panel shows no link either (invite-reset offered)', not V.link_in(h, 'invite-link') and T(h, 'invite-reset').count() == 1, V.link_in(h, 'invite-link'))
    check('V3-AC3 V-R6 no GM link is stored on the device (storage holds no #gm=)', '#gm=' not in ' '.join(str(v) for v in V.storage(h).values()), None)
    check('V3-AC4 the GM link never appears on the table board', '#gm=' not in h.content(), None)
    if not V.shown(T(h, 'board-invite-new')):
        check('V3-AC3 board-invite-new can be pressed', False, 'not shown')
        h.close()
        return
    T(h, 'board-invite-new').first.click()
    new = V.wait_for(lambda: V.link_in(h, 'board-invite-link'), 10, page=h)
    check('V3-AC3 board-invite-new shows the new link in the strip (held in memory)', new and new['id'] == pid, new)
    if not new:
        h.close()
        return
    check('V3-AC3 ... and still nothing is stored on the device (no invite key, no secret in any storage value)',
          not V.invite_keys(h) and new['secret'] not in ' '.join(str(v) for v in V.storage(h).values()), V.invite_keys(h))
    strip_checks(h, pid, new, 'table', True)
    mem = V.wait_for(lambda: V.link_in(h, 'invite-link'), 5, page=h)
    check('V3-AC3 the strip and the members panel show the same link', mem and mem['secret'] == new['secret'], mem)
    # the members panel's reset makes another link; both places show it; the old one stops working
    h.locator('[data-testid="invite-reset"]').first.click()
    new2 = V.wait_for(lambda: (lambda x: x if x and x['secret'] != new['secret'] else None)(V.link_in(h, 'invite-link')), 10, page=h)
    check('V3-AC3 a reset in the members panel makes another link', new2 and new2['id'] == pid, new2)
    if not new2:
        h.close()
        return
    st = V.wait_for(lambda: (lambda x: x if x and x['secret'] == new2['secret'] else None)(V.link_in(h, 'board-invite-link')), 5, page=h)
    check('V3-AC3 ... and the board strip shows the same link', st is not None, V.link_in(h, 'board-invite-link'))
    check('V3-AC3 ... and still nothing is stored on the device', not V.invite_keys(h) and new2['secret'] not in ' '.join(str(v) for v in V.storage(h).values()), V.invite_keys(h))
    A = V.new_ctx(R, b, base, 'table-ann', vp=(390, 800), token=tok[ANN])
    ap = A.new_page()
    ap.goto(base + '/favicon.svg')
    body = """async ([id, s]) => (await fetch(`/api/parties/${id}/session`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'join', secret: s }) })).status"""
    old_code = ap.evaluate(body, [pid, new['secret']])
    check('V3-AC3 VB5 the old invite link no longer works after the reset', old_code in (401, 403, 404), old_code)
    S['tnew'] = new2
    S['tA'] = A
    # a reload loses the link: nothing was kept
    h.reload()
    board_ready(h)
    check('V3-AC3 after a reload the board strip shows no link again and offers "New invite link"',
          V.shown(T(h, 'board-invite-new')) and not V.link_in(h, 'board-invite-link') and not V.link_in(h, 'invite-link') and not V.invite_keys(h), V.txt(T(h, 'board-invite')))
    # the party page on the table: same, no kept link
    pg = G.new_page()
    pg.goto(f'{base}/p/{pid}')
    pg.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    # W3-AC3: the strip is on the Party tab only and starts folded: open the Party tab, then the fold
    if T(pg, 'tab-party').count() and T(pg, 'tab-party').first.get_attribute('aria-selected') != 'true':
        T(pg, 'tab-party').first.click()
    V.wait_for(lambda: V.shown(T(pg, 'invite-strip')), 10, page=pg)
    if not T(pg, 'invite-strip').first.evaluate('(e) => e.open'):
        T(pg, 'invite-strip').first.locator('summary').first.click()
    check('V3-AC3 V3-AC1 the party page on the table shows "New invite link" and no link (nothing kept)',
          V.shown(T(pg, 'invite-strip-new')) and not V.link_in(pg, 'invite-strip-link') and not V.invite_keys(pg), V.txt(T(pg, 'invite-strip')))
    pg.close()
    cur = new2
    check('V3-AC4 the invite secret is in no request URL of the GM device', bool(cur) and not [u for u in G.requests if cur['secret'] in u or new['secret'] in u], None)
    h.close()


def t_table_player(b):
    base, pid, new = S["tbase"], S["tpid"], S.get("tnew")
    if not new:
        check('V3-AC3 table player: a new invite link exists to join with', False, None)
        return
    A = S['tA']
    ap = A.new_page()
    ap.goto(new['url'])
    V.wait_for(lambda: '#' not in ap.url and T(ap, 'claim').count() > 0, 15, page=ap)
    bp = A.new_page()
    bp.goto(f'{base}/b/{pid}')
    V.wait_for(lambda: V.shown(T(bp, 'board-gm-only')), 15, page=bp)
    bp.wait_for_timeout(500)
    check('V3-AC2 table: a player on /b/<id> sees board-gm-only and no invite strip', V.shown(T(bp, 'board-gm-only')) and T(bp, 'board-invite').count() == 0
          and T(bp, 'board-invite-link').count() == 0 and new['secret'] not in bp.content(), T(bp, 'board-invite').count())
    for pg in (ap, bp):
        check('V3-AC3 table: the player\'s device keeps no invite link', not [k for k in V.storage(pg) if 'dccParty.v1.invite.' in k], list(V.storage(pg)))
    tabs = ap.evaluate("""() => [...document.querySelectorAll('[data-testid^="tab-"]')].map((e) => e.getAttribute('data-testid').slice(4))""")
    for t in tabs:
        tt = T(ap, f'tab-{t}')
        if tt.count() and tt.first.get_attribute('aria-selected') != 'true':
            tt.first.click()
        if T(ap, 'invite-strip').count():
            check(f'V3-AC1 table: a player never sees the invite strip on the party page ({t} tab)', False, t)
    check('V3-AC1 table: a player never sees the invite strip on the party page', True)
    A.close()


def t_table_quality(b):
    base, pid, tok = S['tbase'], S['tpid'], S['tokens']
    for vp in V.VIEWPORTS:
        for scheme in V.SCHEMES:
            tag = f'{vp[0]} {scheme}'
            state = S['tG'].storage_state()
            G = V.new_ctx(R, b, base, f'table-quality {tag}', vp=vp, scheme=scheme, state=state, token=tok[GM])
            p = G.new_page()
            p.goto(f'{base}/b/{pid}')
            board_ready(p)
            if T(p, 'board-invite-new').count() and not V.link_in(p, 'board-invite-link'):
                T(p, 'board-invite-new').first.click()  # nothing is kept, so make a link to measure
                V.wait_for(lambda: V.link_in(p, 'board-invite-link'), 10, page=p)
            ok, sw = V.no_sideways(p)
            check(f'V4-AC1 table board with the strip has no horizontal scroll ({tag})', ok, sw)
            lk = T(p, 'board-invite-link')
            f = V.field(lk) if lk.count() else None
            check(f'V4-AC1 table: the link wraps inside its field ({tag})', f is not None and not f['overflowX'], f)
            check(f'V4-AC1 table: the strip\'s Copy button is at least 44 px tall ({tag})', V.height_of(T(p, 'board-invite-copy')) >= 43.5, V.height_of(T(p, 'board-invite-copy')))
            v = V.axe(p)
            check(f'V4-AC2 axe clean on the table board with the strip ({tag})', not v, '; '.join(v)[:500])
            G.close()


def run(pw, kind):
    srv = V.Server(kind, emails=EMAILS, gm=GM, tag=f'visible-codes-board-{kind}')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check(f'V3 wrangler dev starts ({kind} config)', False, e)
        srv.cleanup()
        return
    b = pw.chromium.launch()
    try:
        if kind == 'demo':
            S['dbase'] = srv.base
            section('V3-AC2 demo setup', t_demo_setup, b)
            if 'dpid' in S:
                section('V3-AC2 demo board strip', t_demo_board, b)
                section('V4 demo board quality', t_demo_quality, b)
        else:
            S['tbase'], S['tokens'] = srv.base, srv.tokens
            section('V3-AC3 table "New party" and the strip', t_table, b)
            if 'tpid' in S:
                section('V3-AC2 table player', t_table_player, b)
                section('V4 table board quality', t_table_quality, b)
    finally:
        b.close()
        srv.cleanup()


def main():
    print('# test_board_invite.py (SPEC Workstream V: board strip, demo and table)', flush=True)
    v8cov.reset()
    if not check('V3 dist/site/board/index.html is built (node build.mjs)', os.path.isfile(SITE + '/board/index.html'), SITE):
        return R.finish()
    with sync_playwright() as pw:
        run(pw, 'demo')
        run(pw, 'table')
    R.final_checks('board')
    R.finish()


if __name__ == '__main__':
    main()
