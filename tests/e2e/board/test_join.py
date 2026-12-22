#!/usr/bin/env python3
"""Browser tests for joining with a short party code (SPEC Workstream J: J2-AC1 to AC4), on the demo (`wrangler dev`,
demo config) and on the table (`wrangler dev` with the table test config and a test Access setup).

Usage: node build.mjs && python3 tests/e2e/board/test_join.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_join.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
It lives in tests/e2e/board/ beside test_board_invite.py so scripts/test.sh's file-mode loop (which skips the board
directory) does not run it against dist/*.html; the lead adds it to the DM board step next to test_board_invite.py.

Testids (SPEC J2): invite-strip with party-code, party-code-copy, party-code-reset (the party page /p/<id>);
on the board /b/<id> since ZE (the strip board-invite is gone, ZE3-AC3): the header's dm-bar button
board-party-code-copy holding board-party-code, and the Members and links panel (testid members) with members-code and
board-party-code-reset (ZE4-AC4); on /join/: join-code-input, join-code-go, join-code-msg. Existing: party-start,
claim / join-claim / join-screen, party-role.
Readings (where the spec leaves a detail open; listed in the report):
JB1 The code is the first XXXX-XXXX in the text (or value) of the element; it is read from `party-code`, which may be
    the element itself or hold an input or output.
JB2 "Large Bungee type": the computed font-family of `party-code` starts with or contains Bungee and its font-size is at
    least 24 px; when an invite link is shown in the same strip the code is at least 1.4 times its size and sits above it.
    On the board this is retired by ZE (the code is a small header button, ZE1-AC1/ZE2-AC2); board_checks() below has
    the ZE checks instead.
JB3 Copy puts the code on the clipboard as shown (XXXX-XXXX); an unhyphenated copy is also accepted (the same eight
    characters, case ignored).
JB4 "Asks to confirm": pressing New code either raises a native confirm() dialog (the suite records it, then accepts)
    or shows an in-page confirm (a visible button with testid `party-code-reset-confirm` / `board-party-code-reset-confirm`,
    or one whose text is Confirm, Yes or Reset); until it is confirmed the shown code is unchanged. After confirming the
    code changes; GET /api/parties/<id>/code agrees.
JB5 "Never stored on the device": no localStorage or sessionStorage key or value holds the code (hyphenated or not);
    the page requests GET /api/parties/<id>/code (once per load); no request URL holds the code; the fragment never does.
JB6 Auto-format: typing abcd1234 one key at a time leaves the field at ABCD-1234 (case may stay as typed; the hyphen is
    added by the page). After 'abcd' the value is 'abcd', 'ABCD' or the same plus a trailing hyphen.
JB7 Success goes to /p/<id> (no code and no secret in the URL), where the join screen (join-screen) or a claim button
    is shown. Failure shows the message in join-code-msg, the page stays on /join/ and the field keeps the text.
JB8 The home links: the demo home has a link to /join/ whose text matches /join a party/i; the table home has a link to
    /join/. The tracker start card (the element holding party-start) mentions a code (text matches /code/i).
"""
import sys, os, re, atexit
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
import v8cov  # noqa: E402
import zf_board as F  # noqa: E402  (spec ZF: the extra presses)
import vcommon as V  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_join')
check, section, T, S = R.check, R.section, V.T, R.S
SITE = ROOT + '/dist/site'
GM = 'gm@example.test'
ANN = 'ann@example.test'
BOB = 'bob@example.test'
EMAILS = [GM, ANN, BOB]
CODE = r'[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}'
NOT_FOUND = 'No game has that code. Check it with your DM.'  # ZA2-AC2 words
RATE = 'Too many tries. Wait a bit and try again.'


def final_msg(t):
    """True once the message is a final one: not empty and not the in-progress 'Joining…' status."""
    return bool(t) and not t.strip().startswith('Joining')


def board_ready(p):
    T(p, 'board').first.wait_for(timeout=15000)
    V.wait_for(lambda: p.locator('[data-testid="roster-card"]').count() >= 3, 15, page=p)
    p.wait_for_timeout(300)


def code_of(p, tid):
    """JB1: the code shown in the element with this testid, or None."""
    loc = T(p, tid)
    if loc.count() == 0:
        return None
    f = V.field(loc)
    text = (f['value'] if f and f['value'] else '') + ' ' + loc.first.inner_text()
    m = re.search(CODE, text.upper())
    return m.group(0) if m else None


def same_code(a, b):
    return bool(a) and bool(b) and a.replace('-', '').upper() == b.replace('-', '').upper()


def api_code(p, pid):
    """The code as the server says it (GM only), through the page's own session."""
    return p.evaluate("""async (id) => { const r = await fetch(`/api/parties/${id}/code`);
        return r.ok ? (await r.json()).partyCode : 'HTTP ' + r.status; }""", pid)


def not_stored(p, code):
    flat = ' '.join(f'{k} {v}' for k, v in V.storage(p).items()).upper()
    return code.upper() not in flat and code.replace('-', '').upper() not in flat


def strip_checks(p, pid, label, ids, req_log):
    """J2-AC1 on one strip. ids = (strip, code, copy, reset, link) testids."""
    strip, code_id, copy_id, reset_id, link_id = ids
    ok = check(f'J2-AC1 {label}: the strip ({strip}) shows the party code in {code_id}', V.shown(T(p, strip)) and V.shown(T(p, code_id)) and code_of(p, code_id), V.txt(T(p, strip))[:200])
    if not ok:
        return None
    code = code_of(p, code_id)
    check(f'J2-AC1 ZA2-AC4 {label}: the strip leads with "Game code"', re.search(r'game code', T(p, strip).first.inner_text(), re.I) is not None, T(p, strip).first.inner_text()[:200])
    st = T(p, code_id).first.evaluate("""(e) => { const c = getComputedStyle(e); return { ff: c.fontFamily, fs: parseFloat(c.fontSize), top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom }; }""")
    check(f'J2-AC1 {label} JB2: the code is in Bungee at 24 px or more', 'bungee' in st['ff'].lower() and st['fs'] >= 24, st)
    lk = T(p, link_id)
    if lk.count() and lk.first.is_visible():
        ls = lk.first.evaluate("(e) => ({ fs: parseFloat(getComputedStyle(e).fontSize), top: e.getBoundingClientRect().top })")
        check(f'J2-AC1 {label} JB2: the code is bigger than the invite link text and above it', st['fs'] >= 1.4 * ls['fs'] and st['bottom'] <= ls['top'] + 2, (st, ls))
    check(f'J2-AC1 {label}: the copy and new-code buttons are at least 44 px tall', V.height_of(T(p, copy_id)) >= 43.5 and V.height_of(T(p, reset_id)) >= 43.5, (V.height_of(T(p, copy_id)), V.height_of(T(p, reset_id))))
    clip = V.clip_after(p, T(p, copy_id)) if T(p, copy_id).count() else ''
    check(f'J2-AC1 {label} JB3: {copy_id} puts the code on the clipboard', same_code(clip.strip(), code), clip[:40])
    check(f'J2-AC1 {label}: the server agrees that this is the code', same_code(api_code(p, pid), code), api_code(p, pid))
    check(f'J2-AC1 {label} JB5: the code is in no storage key or value on the device', not_stored(p, code), sorted(V.storage(p)))
    check(f'J2-AC1 {label} JB5: the page fetched GET /api/parties/<id>/code', any(u.endswith(f'/api/parties/{pid}/code') for u in req_log), [u for u in req_log if '/code' in u][:3])
    check(f'J2-AC1 {label} JB5: no request URL holds the code', not [u for u in req_log if code.replace('-', '') in u.upper().replace('-', '')], None)
    return code


def reset_flow(p, pid, label, ids, old):
    """J2-AC1 / AC3 JB4: New code asks to confirm; confirming changes the code."""
    strip, code_id, copy_id, reset_id, link_id = ids
    dialogs = []
    p.on('dialog', lambda d: dialogs.append(d.type))
    T(p, reset_id).first.click()
    p.wait_for_timeout(400)
    confirm = p.locator(f'[data-testid="{reset_id}-confirm"]')
    if confirm.count() == 0:
        confirm = T(p, strip).first.get_by_role('button', name=re.compile(r'^(confirm|yes|reset)\b', re.I))
    in_page = confirm.count() > 0 and confirm.first.is_visible()
    check(f'J2-AC1 {label} JB4: New code asks to confirm (a confirm dialog or an in-page confirm)', bool(dialogs) or in_page, (dialogs, in_page))
    if in_page:
        check(f'J2-AC1 {label} JB4: until confirmed the code is unchanged', same_code(code_of(p, code_id), old), code_of(p, code_id))
        confirm.first.click()
    new = V.wait_for(lambda: (lambda c: c if c and not same_code(c, old) else None)(code_of(p, code_id)), 10, page=p)
    check(f'J2-AC1 {label}: after confirming, the strip shows a different code', new, code_of(p, code_id))
    if new:
        check(f'J2-AC1 {label}: the server now holds the new code', same_code(api_code(p, pid), new), api_code(p, pid))
        check(f'J2-AC1 {label} JB5: the new code is not stored on the device either', not_stored(p, new), sorted(V.storage(p)))
    return new


BOARD_IDS = ('members', 'board-party-code', 'board-party-code-copy', 'board-party-code-reset', 'invite-link')


def board_checks(p, pid, label, req_log):
    """J2-AC1 on the DM board as ZE made it: the code in the header button, New code in the Members and links panel."""
    check(f'ZE3-AC3 J2-AC1 {label}: no gold invite strip (board-invite absent)', T(p, 'board-invite').count() == 0, T(p, 'board-invite').count())
    in_bar = p.locator('[data-testid="dm-bar"] [data-testid="board-party-code-copy"] [data-testid="board-party-code"]').count() == 1
    ok = check(f'ZE1-AC1 J2-AC1 {label}: the header\'s dm-bar shows the code (board-party-code in board-party-code-copy)',
               in_bar and V.shown(T(p, 'board-party-code')) and code_of(p, 'board-party-code'), V.txt(T(p, 'board-party-code-copy')))
    if not ok:
        return None
    code = code_of(p, 'board-party-code')
    check(f'ZE2-AC2 ZA2-AC4 {label}: the button leads with "Game code"', re.match(r'\s*game code', T(p, 'board-party-code-copy').first.inner_text(), re.I) is not None,
          T(p, 'board-party-code-copy').first.inner_text()[:100])
    m = p.locator('[data-testid="board-panel"][data-panel="members"]')
    check(f'ZE4-AC4 J2-AC1 {label}: the Members and links panel shows the same code (members-code)', same_code(code_of(p, 'members-code'), code)
          and m.locator('[data-testid="members-code"]').count() == 1, code_of(p, 'members-code'))
    check(f'ZE4-AC4 J2-AC1 {label}: New code (board-party-code-reset) is in the panel',
          m.locator('[data-testid="board-party-code-reset"]').count() == 1, m.locator('[data-testid="board-party-code-reset"]').count())
    check(f'ZE1-AC1 J2-AC1 {label}: the copy and new-code buttons are 44 px tall',
          abs(V.height_of(T(p, 'board-party-code-copy')) - 44) <= 1 and V.height_of(T(p, 'board-party-code-reset')) >= 43.5,
          (V.height_of(T(p, 'board-party-code-copy')), V.height_of(T(p, 'board-party-code-reset'))))
    clip = V.clip_after(p, T(p, 'board-party-code-copy')) if T(p, 'board-party-code-copy').count() else ''
    check(f'ZE2-AC2 J2-AC1 {label} JB3: board-party-code-copy puts the code on the clipboard', same_code(clip.strip(), code), clip[:40])
    check(f'J2-AC1 {label}: the server agrees that this is the code', same_code(api_code(p, pid), code), api_code(p, pid))
    check(f'J2-AC1 {label} JB5: the code is in no storage key or value on the device', not_stored(p, code), sorted(V.storage(p)))
    check(f'J2-AC1 {label} JB5: the page fetched GET /api/parties/<id>/code', any(u.endswith(f'/api/parties/{pid}/code') for u in req_log), [u for u in req_log if '/code' in u][:3])
    check(f'J2-AC1 {label} JB5: no request URL holds the code', not [u for u in req_log if code.replace('-', '') in u.upper().replace('-', '')], None)
    return code


def board_reset(p, pid, label, old):
    """J2-AC1 JB4 on the board: New code in the panel asks first; the header button and members-code follow."""
    new = reset_flow(p, pid, label, BOARD_IDS, old)
    if new:
        check(f'ZE4-AC4 J2-AC1 {label}: members-code shows the new code too', V.wait_for(lambda: same_code(code_of(p, 'members-code'), new), 5, page=p),
              code_of(p, 'members-code'))
    return new


# ------------------------------------------------------------------ the /join/ screen
def join_screen_checks(b, base, label, code, token=None, who=None):
    """J2-AC2 on a fresh device: format as typed, success to /p/<id>, nothing stored, 44 px."""
    ctx = V.new_ctx(R, b, base, f'{label}-join', vp=(390, 800), token=token)
    p = ctx.new_page()
    p.goto(base + '/join/')
    inp = T(p, 'join-code-input')
    inp.first.wait_for(timeout=15000)
    check(f'J2-AC2 {label}: the join screen has join-code-input, join-code-go and join-code-msg', V.shown(inp) and V.shown(T(p, 'join-code-go')) and T(p, 'join-code-msg').count() == 1, None)
    check(f'J2-AC2 {label}: the placeholder is XXXX-XXXX', inp.first.get_attribute('placeholder') == 'XXXX-XXXX', inp.first.get_attribute('placeholder'))
    check(f'J2-AC2 {label}: the field and the button are at least 44 px tall', V.height_of(inp) >= 43.5 and V.height_of(T(p, 'join-code-go')) >= 43.5, (V.height_of(inp), V.height_of(T(p, 'join-code-go'))))
    inp.first.click()
    p.keyboard.type('abcd', delay=40)
    v4 = inp.first.input_value()
    check(f'J2-AC2 {label} JB6: after four characters the field reads abcd/ABCD (a trailing hyphen allowed)', v4 in ('abcd', 'ABCD', 'abcd-', 'ABCD-'), v4)
    p.keyboard.type('1234', delay=40)
    v8 = inp.first.input_value()
    check(f'J2-AC2 {label} JB6: the field auto-formats to ABCD-1234 as typed', v8.upper() == 'ABCD-1234', v8)
    inp.first.fill('')
    # a wrong code: the not-found message, the page stays
    inp.first.fill('zzzz-zzzz')
    T(p, 'join-code-go').first.click()
    V.wait_for(lambda: final_msg(V.txt(T(p, 'join-code-msg'))), 10, page=p)
    check(f'J2-AC2 {label}: an unknown code shows "{NOT_FOUND}"', V.txt(T(p, 'join-code-msg')) == NOT_FOUND, V.txt(T(p, 'join-code-msg')))
    check(f'J2-AC2 {label} JB7: the page stays on /join/ and the field keeps the text', '/join/' in p.url and inp.first.input_value() != '', (p.url, inp.first.input_value()))
    # the good code, typed in lower case without the hyphen
    inp.first.fill(code.replace('-', '').lower())
    T(p, 'join-code-go').first.click()
    try:
        p.wait_for_url(re.compile(r'/p/' + V.ID_RE + r'$'), timeout=15000)
        landed = True
    except Exception:  # noqa: BLE001
        landed = False
    check(f'J2-AC2 {label} JB7: a good code goes to /p/<id> (no code or fragment in the URL)', landed and code.replace('-', '') not in p.url.upper().replace('-', '') and '#' not in p.url, p.url)
    if landed:
        pid = re.search(r'/p/(' + V.ID_RE + ')', p.url).group(1)
        got = V.wait_for(lambda: V.shown(T(p, 'join-screen')) or T(p, 'claim').count() > 0 or T(p, 'join-claim').count() > 0, 20, page=p)
        check(f'J2-AC2 {label}: /p/<id> offers the join screen to claim a crawler', got, V.txt(T(p, 'party-role')))
        claim = T(p, 'join-claim') if T(p, 'join-claim').count() else T(p, 'claim')
        if claim.count():
            claim.first.click()
            # ZB3-AC4: the party bar no longer repeats the crawler's name after the role
            ok = V.wait_for(lambda: re.fullmatch(r'player', V.txt(T(p, 'party-role')).strip(), re.I), 15, page=p)
            check(f'J2-AC2 ZB3-AC4 {label}: claiming a crawler makes the player (party-role "Player", no name after it)', ok, V.txt(T(p, 'party-role')))
        check(f'J2-AC2 {label} JB5: the code is on the joiner\'s device nowhere (storage, URL)', not_stored(p, code), sorted(V.storage(p)))
        S[f'{label}-joined'] = pid
    check(f'J2-AC2 {label} JB5: the code is in no request URL of the joiner\'s device', not [u for u in ctx.requests if code.replace('-', '') in u.upper().replace('-', '')], None)
    ctx.close()


def join_limits(b, base, label, token=None):
    """J2-AC2 rate message: eleven wrong codes from one client. Run last on a server (it limits that client)."""
    ctx = V.new_ctx(R, b, base, f'{label}-rate', vp=(390, 800), token=token)
    p = ctx.new_page()
    p.goto(base + '/join/')
    T(p, 'join-code-input').first.wait_for(timeout=15000)
    msg = ''
    for i in range(12):
        T(p, 'join-code-input').first.fill(f'{"23456789"[i % 8]}BCD-{"BCDFGHJK"[i % 8]}2{i % 10}{(i + 3) % 10}')
        T(p, 'join-code-go').first.click()
        V.wait_for(lambda: final_msg(V.txt(T(p, 'join-code-msg'))) and (V.txt(T(p, 'join-code-msg')) != msg or V.txt(T(p, 'join-code-msg')) == RATE), 8, page=p)
        msg = V.txt(T(p, 'join-code-msg'))
        if msg == RATE:
            break
        p.wait_for_timeout(150)
    check(f'J2-AC2 {label}: after repeated wrong codes the message is "{RATE}"', msg == RATE, msg)
    ctx.close()


# ------------------------------------------------------------------ demo
def t_demo_setup(b):
    base = S['dbase']
    A = V.new_ctx(R, b, base, 'demo-gm')
    S['dA'] = A
    p = A.new_page()
    p.goto(base + '/')
    jl = p.locator('a[href="/join/"], a[href$="/join/"]')
    check('J2-AC3 JB8 Z (words) the demo home links to /join/ with "Join a game"', jl.count() >= 1 and re.search(r'join a game', jl.first.inner_text(), re.I) is not None, [e.inner_text() for e in jl.all()][:3])
    p.goto(base + '/tracker/')
    T(p, 'party-start').first.wait_for(timeout=15000)
    card = T(p, 'party-start').first.evaluate("(e) => (e.closest('section, article, div') || e.parentElement).innerText")
    check('J2-AC3 JB8 the tracker start card mentions the party code', re.search(r'code', card, re.I) is not None, card[:200])
    T(p, 'party-start').first.click()
    p.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    pid = re.search(r'/p/(' + V.ID_RE + ')', p.url).group(1)
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    S['dpid'] = pid
    p.close()


def open_invite_fold(p):
    """W3-AC3: the invite strip is on the Party tab only and starts folded; open the tab, then the card."""
    t = T(p, 'tab-party')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        t.first.click()
    st = T(p, 'invite-strip')
    if st.count() and not st.first.evaluate('(e) => e.open'):
        st.first.locator('summary').first.click()


def t_demo_party_strip(b):
    base, pid, A = S['dbase'], S['dpid'], S['dA']
    p = A.new_page()
    p.goto(f'{base}/p/{pid}')
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    open_invite_fold(p)  # W3-AC3
    V.wait_for(lambda: V.shown(T(p, 'party-code')) and code_of(p, 'party-code') is not None, 15, page=p)
    ids = ('invite-strip', 'party-code', 'party-code-copy', 'party-code-reset', 'invite-strip-link')
    code = strip_checks(p, pid, 'demo party page', ids, A.requests)
    S['dcode'] = code
    if code:
        # a reload fetches it again and shows the same code
        p.reload()
        # the strip shows a placeholder (····-····) until GET .../code answers: wait for the code itself
        open_invite_fold(p)  # W3-AC3: a reload closes the card again
        V.wait_for(lambda: V.shown(T(p, 'party-code')) and code_of(p, 'party-code') is not None, 15, page=p)
        check('J2-AC1 demo party page: after a reload the same code is fetched again', same_code(code_of(p, 'party-code'), code), code_of(p, 'party-code'))
        # W3-AC3: the strip (so the code) is on the Party tab only now, not on every tab (W3-AC2)
        tabs = p.evaluate("""() => [...document.querySelectorAll('[data-testid^="tab-"]')].map((e) => e.getAttribute('data-testid').slice(4))""")
        seen = 0
        for t in tabs[:4]:
            tt = T(p, f'tab-{t}')
            if tt.count():
                tt.first.click()
                p.wait_for_timeout(150)
                seen += 1 if V.shown(T(p, 'party-code')) else 0
        check('J2-AC1 W3-AC3 demo party page: the code shows on the Party tab only, not on the other tabs', not tabs or seen == (1 if 'party' in tabs[:4] else 0), (tabs, seen))
        open_invite_fold(p)  # W3-AC3
        new = reset_flow(p, pid, 'demo party page', ids, code)
        S['dcode'] = new or code
    p.close()


def t_demo_board(b):
    base, pid, A = S['dbase'], S['dpid'], S['dA']
    p = A.new_page()
    p.goto(f'{base}/b/{pid}')
    board_ready(p)
    V.wait_for(lambda: V.shown(T(p, 'board-party-code')) and code_of(p, 'board-party-code') is not None, 15, page=p)
    code = board_checks(p, pid, 'demo board', A.requests)
    check('J2-AC1 demo board: it shows the same code as the party page', same_code(code, S.get('dcode')), (code, S.get('dcode')))
    # ZE3-AC3: "the strip is above the panels" is retired with the strip; the code button is in the header (board_checks)
    if code:
        new = board_reset(p, pid, 'demo board', code)
        S['dcode'] = new or code
    p.close()


def t_demo_player(b):
    base, pid = S['dbase'], S['dpid']
    code = S.get('dcode')
    if not code:
        check('J2-AC2 demo: a party code exists to join with', False, None)
        return
    join_screen_checks(b, base, 'demo', code)
    # a player never sees the GM's strip or the code
    P = V.new_ctx(R, b, base, 'demo-player-view', vp=(390, 800))
    pp = P.new_page()
    pp.goto(f'{base}/join/')
    T(pp, 'join-code-input').first.fill(code)
    T(pp, 'join-code-go').first.click()
    pp.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    V.wait_for(lambda: T(pp, 'party-row').count() > 0, 15, page=pp)
    pp.wait_for_timeout(500)
    check('J2-AC1 a player never sees party-code, its buttons or the code in the page', T(pp, 'party-code').count() == 0 and T(pp, 'party-code-copy').count() == 0
          and T(pp, 'party-code-reset').count() == 0 and code.replace('-', '') not in pp.content().upper().replace('-', ''), T(pp, 'party-code').count())
    bp = P.new_page()
    bp.goto(f'{base}/b/{pid}')
    V.wait_for(lambda: V.shown(T(bp, 'board-gm-only')), 15, page=bp)
    check('J2-AC1 ZE5-AC5 a player on the board sees no board-party-code, members-code or dm-bar', T(bp, 'board-party-code').count() == 0
          and T(bp, 'members-code').count() == 0 and T(bp, 'dm-bar').count() == 0 and code.replace('-', '') not in bp.content().upper().replace('-', ''), None)
    P.close()


def t_demo_quality(b):
    base, pid = S['dbase'], S['dpid']
    for vp in V.VIEWPORTS:
        for scheme in V.SCHEMES:
            tag = f'{vp[0]} {scheme}'
            G = V.new_ctx(R, b, base, f'demo-quality {tag}', vp=vp, scheme=scheme, state=S['dA'].storage_state())
            j = G.new_page()
            j.goto(base + '/join/')
            T(j, 'join-code-input').first.wait_for(timeout=15000)
            ok, sw = V.no_sideways(j)
            check(f'J2-AC4 demo /join/ has no horizontal scroll ({tag})', ok, sw)
            v = V.axe(j)
            check(f'J2-AC4 axe clean on demo /join/ ({tag})', not v, '; '.join(v)[:500])
            T(j, 'join-code-input').first.fill('zzzz-zzzz')
            T(j, 'join-code-go').first.click()
            V.wait_for(lambda: final_msg(V.txt(T(j, 'join-code-msg'))), 10, page=j)
            v = V.axe(j)
            check(f'J2-AC4 axe clean on demo /join/ with an error shown ({tag})', not v, '; '.join(v)[:500])
            for path, tid, name in ((f'/p/{pid}', 'party-code', 'party page'), (f'/b/{pid}', 'board-party-code', 'board')):
                p = G.new_page()
                p.goto(base + path)
                p.locator('[data-testid="party-row"], [data-testid="board-party-code"]').first.wait_for(state='attached', timeout=15000)
                if tid == 'party-code':
                    open_invite_fold(p)  # W3-AC3: the party page's strip is folded, on the Party tab
                else:
                    F.open_menu(p)  # ZF3-AC1: under 600 px the code is behind the board's header-menu
                V.wait_for(lambda: V.shown(T(p, tid)), 20, page=p)
                p.wait_for_timeout(300)
                ok, sw = V.no_sideways(p)
                check(f'J2-AC4 demo {name} with the code has no horizontal scroll ({tag})', ok, sw)
                check(f'J2-AC4 demo {name}: the code fits inside the viewport ({tag})', V.shown(T(p, tid)) and T(p, tid).first.evaluate('(e) => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1'), None)
                v = V.axe(p)
                check(f'J2-AC4 axe clean on the demo {name} with the code ({tag})', not v, '; '.join(v)[:500])
            G.close()


# ------------------------------------------------------------------ table
def t_table(b):
    base, tok = S['tbase'], S['tokens']
    G = V.new_ctx(R, b, base, 'table-gm', token=tok[GM])
    S['tG'] = G
    h = G.new_page()
    # Spec U3/U5 (lead): the join link is on /play/ and New party on /run/ since the front page split
    h.goto(base + '/play/')
    jl = h.locator('a[href="/join/"], a[href$="/join/"]')
    jl.first.wait_for(timeout=15000)
    check('J2-AC3 JB8 the table home links to /join/', jl.count() >= 1 and V.shown(jl), jl.count())
    h.goto(base + '/run/')
    btn = h.get_by_role('button', name=re.compile('new game', re.I))  # ZA2-AC1 (was New party)
    btn.first.wait_for(timeout=15000)
    with h.expect_navigation(timeout=15000):
        btn.first.click()
    m = re.search(r'/b/(' + V.ID_RE + r')$', h.url)
    if not check('J2-AC1 table: "New party" opens /b/<id>', m, h.url):
        raise RuntimeError('no party')
    pid = m.group(1)
    S['tpid'] = pid
    board_ready(h)
    V.wait_for(lambda: V.shown(T(h, 'board-party-code')), 15, page=h)
    code = board_checks(h, pid, 'table board', G.requests)
    S['tcode'] = code
    if code:
        new = board_reset(h, pid, 'table board', code)
        S['tcode'] = new or code
    h.close()
    pg = G.new_page()
    pg.goto(f'{base}/p/{pid}')
    pg.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    # ZB4-AC1: on the table the GM's invite fold is gone from /p/<id> (the board has it), so the party page's
    # strip, same-code and new-code checks are gone; the board (header button, members panel) carries J2-AC1 on the table.
    pg.wait_for_timeout(800)
    gone = [i for i in ('invite-strip', 'party-code', 'party-code-copy', 'party-code-reset', 'invite-strip-link') if T(pg, i).count()]
    check('J2-AC1 ZB4-AC1 table: the GM\'s party page has no invite fold or game code strip', not gone, gone)
    check('J2-AC1 table: the code is in no storage on the GM device', not S['tcode'] or not_stored(pg, S['tcode']), sorted(V.storage(pg)))
    pg.close()


def t_table_join(b):
    base, tok, code = S['tbase'], S['tokens'], S.get('tcode')
    if not code:
        check('J2-AC2 table: a party code exists to join with', False, None)
        return
    join_screen_checks(b, base, 'table', code, token=tok[BOB])
    A = V.new_ctx(R, b, base, 'table-ann-view', vp=(390, 800), token=tok[ANN])
    p = A.new_page()
    p.goto(f'{base}/join/')
    T(p, 'join-code-input').first.fill(code)
    T(p, 'join-code-go').first.click()
    p.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    V.wait_for(lambda: T(p, 'party-row').count() > 0, 15, page=p)
    p.wait_for_timeout(500)
    check('J2-AC1 table: a player sees no party-code on the party page', T(p, 'party-code').count() == 0 and code.replace('-', '') not in p.content().upper().replace('-', ''), T(p, 'party-code').count())
    check('J2-AC2 table: a player who joined by code is a player in the party (party-role)', re.match(r'player', V.txt(T(p, 'party-role')), re.I) is not None, V.txt(T(p, 'party-role')))
    A.close()


def t_table_quality(b):
    base, tok, pid = S['tbase'], S['tokens'], S['tpid']
    for vp in V.VIEWPORTS:
        for scheme in V.SCHEMES:
            tag = f'{vp[0]} {scheme}'
            G = V.new_ctx(R, b, base, f'table-quality {tag}', vp=vp, scheme=scheme, token=tok[GM])
            j = G.new_page()
            j.goto(base + '/join/')
            T(j, 'join-code-input').first.wait_for(timeout=15000)
            ok, sw = V.no_sideways(j)
            check(f'J2-AC4 table /join/ has no horizontal scroll ({tag})', ok, sw)
            v = V.axe(j)
            check(f'J2-AC4 axe clean on table /join/ ({tag})', not v, '; '.join(v)[:500])
            p = G.new_page()
            p.goto(f'{base}/b/{pid}')
            board_ready(p)
            F.open_menu(p)  # ZF3-AC1: under 600 px the code is behind header-menu
            V.wait_for(lambda: V.shown(T(p, 'board-party-code')), 15, page=p)
            ok, sw = V.no_sideways(p)
            check(f'J2-AC4 table board with the code has no horizontal scroll ({tag})', ok, sw)
            v = V.axe(p)
            check(f'J2-AC4 axe clean on the table board with the code ({tag})', not v, '; '.join(v)[:500])
            G.close()


def run(pw, kind):
    srv = V.Server(kind, emails=EMAILS, gm=GM, tag=f'join-{kind}')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check(f'J2 wrangler dev starts ({kind} config)', False, e)
        srv.cleanup()
        return
    b = pw.chromium.launch()
    try:
        if kind == 'demo':
            S['dbase'] = srv.base
            section('J2-AC3 demo home and tracker', t_demo_setup, b)
            if 'dpid' in S:
                section('J2-AC1 demo party strip', t_demo_party_strip, b)
                section('J2-AC1 demo board strip', t_demo_board, b)
                section('J2-AC2 demo join screen', t_demo_player, b)
                section('J2-AC4 demo quality', t_demo_quality, b)
                section('J2-AC2 demo rate message', join_limits, b, srv.base, 'demo')
        else:
            S['tbase'], S['tokens'] = srv.base, srv.tokens
            section('J2-AC1 table board and party strip', t_table, b)
            if 'tpid' in S:
                section('J2-AC2 table join screen', t_table_join, b)
                section('J2-AC4 table quality', t_table_quality, b)
                section('J2-AC2 table rate message', join_limits, b, srv.base, 'table', srv.tokens[ANN])
    finally:
        b.close()
        srv.cleanup()


def main():
    print('# test_join.py (SPEC Workstream J: J2, demo and table)', flush=True)
    v8cov.reset()
    if not check('J2 dist/site is built (node build.mjs)', os.path.isfile(SITE + '/board/index.html'), SITE):
        return R.finish()
    check('J2-AC2 dist/site/join/index.html is built', os.path.isfile(SITE + '/join/index.html'), SITE + '/join/')
    with sync_playwright() as pw:
        run(pw, 'demo')
        run(pw, 'table')
    R.final_checks('join')
    R.finish()


if __name__ == '__main__':
    main()
