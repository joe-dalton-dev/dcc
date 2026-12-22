#!/usr/bin/env python3
"""Browser tests for the tracker's visible codes (SPEC Workstream V: V2-AC1 to AC3, V3-AC1, V3-AC4, with V4; W3-AC1 to AC3).

Usage: python3 tests/e2e/tracker/test_visible_codes.py [dist/tracker.html]                     (file mode)
       python3 tests/e2e/tracker/test_visible_codes.py --base-url http://127.0.0.1:8790/tracker/   (served mode)
Part 1 (V2-AC1, AC2, V4) runs against the page in either mode. Part 2 (V2-AC3, V3-AC1, V3-AC4: the live party at
/p/<id>) starts its own `wrangler dev` with the demo config like tests/e2e/party/test_party.py (a free port, a temporary
state and session key outside the repository) and runs in file mode only, so one run of the script does not start
the server twice. Writes reports/test_visible_codes_tracker.json. Every check id starts with the AC id it covers.

Testids (docs/TRACKER-UI.md "Visible codes"): crawler-code-head, crawler-code-head-value (header, /tracker/: V2-AC5),
crawler-code-blocked, crawler-code-blocked-ok, crawler-code-top (blocked-copy banner); crawler-code-fold (in a party);
invite-strip, invite-strip-link, invite-strip-copy, invite-strip-new (GM, Party tab of /p/<id>, folded: W3-AC2), header-code, header-code-value (GM header: W3-AC1; in the dm-bar row with party-nav-sheets since ZE1-AC1, combat-open staying in the demo header). Existing: export-code
(Edit tab), import-code, import-add, party-start, link-invite, claim, party-row, tab-<name>. Readings V-R1 to V-R5
are in tests/support/vcommon.py. In addition:
VT1 The one line on the card is looked for as text inside crawler-code-card.
VT2 On a party page a crawler is opened by tapping its name in the party list, as in the party suite.
VT3 "Every tab": every element with a data-testid starting `tab-` and role=tab (or inside a tablist).
VT4 With no invite link on the device, the strip's text says so ("no invite link" or "this device" or "new invite link").
VT6 (V2-AC4) In a party the card is `<details data-testid="crawler-code-fold">` with a summary "Show character code" (ZA2 words); the
    code field and Copy are looked for only after the summary is clicked. "At the bottom" = no other visible data-testid
    element in the same tab panel starts below the fold's top. The old crawler-code-card testid is not required in a party.
VT5 A player is one who joined by the invite link (no GM cookie). Their own crawler is the one they claimed.
"""
import sys, os, re, json, subprocess, atexit
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, inject_axe, served_checks, positional, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
import vcommon as V  # noqa: E402
from zf_phone import open_menu  # noqa: E402  (SPEC ZF)
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/tracker.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
AXE = V.AXE
R = V.Suite('test_visible_codes_tracker')
check, section, T, S = R.check, R.section, V.T, R.S
GOLD = {c['id']: c for c in json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']}


def make_codes():
    drafts = {str(k): v['draft'] for k, v in GOLD.items()}
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    return json.loads(subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(drafts),
                                     capture_output=True, text=True, check=True).stdout)


CODES = make_codes()


# ------------------------------------------------------------------ helpers
def tab(p, name):
    t = T(p, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        t.first.click()


def import_codes(p, codes):
    tab(p, 'party')
    T(p, 'import-code').first.fill('\n'.join(codes))
    T(p, 'import-add').first.click()
    for _ in range(30):
        if V.shown(T(p, 'dup-prompt')):
            T(p, 'dup-replace').first.click()
        elif V.shown(T(p, 'cw-prompt')):
            T(p, 'cw-die-1d6').first.click()
            T(p, 'cw-stat-STR').first.click()
            T(p, 'cw-confirm').first.click()
        else:
            break


def names(p):
    return p.evaluate('() => window.__dccTracker.records().map((r) => r.identity.name)')


def select_local(p, name):
    tab(p, 'party')
    p.locator('[data-testid="party-row"]').filter(has_text=name).first.locator('[data-testid="party-row-name"]').first.click()
    tab(p, 'status')


def local_page(b, tag, vp=(1200, 900), scheme='light'):
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme,
                        permissions=['clipboard-read', 'clipboard-write'])
    setup(ctx)
    ctx.on('page', lambda p: (p.on('pageerror', lambda e: R.errors.append(f'{tag} pageerror: {e}')),
                              p.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and R.errors.append(f'{tag} console: {m.text}'))))
    p = ctx.new_page()
    p.goto(URL)
    p.wait_for_selector('[data-testid="app-title"]')
    return ctx, p


# ------------------------------------------------------------------ part 1: this-device tracker
def head_bar(p):
    """The header row holding the Saved chip (save-state) and its neighbours."""
    return p.locator('.top .hb').first


def t_card(b):
    ctx, p = local_page(b, 'card')
    import_codes(p, [CODES['5'], CODES['2']])
    check('V2 setup: two crawlers imported', len(names(p)) == 2, names(p))
    select_local(p, 'Dana')
    # V2-AC5 (GM, 13 Dec 2026): on /tracker/ the code sits in the header beside Saved, not in a Status card
    check('V2-AC5 the Status tab has no Crawler code card on /tracker/', T(p, 'crawler-code-card').count() == 0, T(p, 'crawler-code-card').count())
    hd = T(p, 'crawler-code-head')
    check('V2-AC5 a crawler code button (crawler-code-head) is in the header', hd.count() == 1 and V.shown(hd) and
          p.evaluate("() => !!document.querySelector('.top [data-testid=crawler-code-head]')"), hd.count())
    check('V2-AC5 ... in the same header group as the Saved chip', hd.count() and
          head_bar(p).evaluate("(e) => !!e.querySelector('[data-testid=save-state]') && !!e.querySelector('[data-testid=crawler-code-head]')"), None)
    check('V2-AC5 ... and it sits right after the Saved chip', hd.count() and
          p.evaluate("() => { const s = document.querySelector('[data-testid=save-state]'); return !!s && s.nextElementSibling === document.querySelector('[data-testid=crawler-code-head]'); }"), None)
    shown = T(p, 'crawler-code-head-value')
    st = shown.first.inner_text() if shown.count() else ''
    check('V2-AC5 the button shows the start of the DCT1. code', st.startswith('DCT1.'), st)
    check('V2-AC5 the button holds no <span> (header .hb clashes with the health bar)', hd.count() and hd.first.evaluate("(e) => !e.querySelector('span')"), None)
    clip = V.clip_after(p, hd) if hd.count() else ''
    check('V2-AC5 clicking the code copies the whole DCT1. code', clip.startswith('DCT1.') and len(clip) > 20 and st.rstrip('…') and clip.startswith(st.rstrip('…')), clip[:30])
    check('V2-AC5 the button then says Copied', re.search(r'copied', hd.first.inner_text(), re.I) if hd.count() else False, hd.first.inner_text() if hd.count() else '')
    # AC2: the Edit tab keeps its move box
    tab(p, 'edit')
    ex = T(p, 'export-code')
    check('V2-AC2 the Edit tab keeps export-code (Move ... to another device)', V.shown(ex), ex.count())
    check('V2-AC2 ... and its DCT1. code equals the one the header copies', clip and ex.count() and ex.first.input_value() == clip, None)
    check('V2-AC2 ... and the box is still labelled for moving to another device', re.search(r'another device', p.inner_text('body'), re.I), None)
    check('V2-AC5 the header button stays on other tabs', V.shown(T(p, 'crawler-code-head')), None)
    # a second crawler gets its own code
    select_local(p, 'Marcus')
    clip2 = V.clip_after(p, T(p, 'crawler-code-head')) if T(p, 'crawler-code-head').count() else ''
    check('V2-AC5 each crawler\'s header button copies its own code', clip2.startswith('DCT1.') and clip2 != clip, None)
    # round trip: the copied code moves the crawler to another device
    if clip:
        ctx2, p2 = local_page(b, 'card-device2')
        import_codes(p2, [clip])
        check('V2-AC5 round trip: pasting the copied code into another tracker gives the same crawler', names(p2) == ['Dana'], names(p2))
        ctx2.close()
    served_checks(check, 'tracker crawler code header')
    ctx.close()
    # clipboard blocked: the code shows selected in a banner under the header
    ctx, p = local_page(b, 'card-blocked')
    import_codes(p, [CODES['5']])
    select_local(p, 'Dana')
    p.evaluate("() => { navigator.clipboard.writeText = () => Promise.reject(new Error('blocked')); }")
    T(p, 'crawler-code-head').first.click()
    top = T(p, 'crawler-code-top')
    try:
        top.first.wait_for(timeout=4000)
    except Exception:
        pass
    f = V.field(top) if top.count() else None
    check('V2-AC5 blocked copy shows the code in a read-only field (crawler-code-top)', f and f['readonly'] and f['value'].startswith('DCT1.'), f)
    check('V2-AC5 ... selected for the person to copy', top.count() and top.first.evaluate('(e) => document.activeElement === e && e.selectionEnd - e.selectionStart === e.value.length'), None)
    ok = T(p, 'crawler-code-blocked-ok')
    if ok.count():
        ok.first.click()
    check('V2-AC5 ... and OK closes it', T(p, 'crawler-code-top').count() == 0, None)
    ctx.close()


def txt_of(loc):
    return loc.first.inner_text() if loc.count() else ''


def t_quality(b):
    for vp in V.VIEWPORTS:
        for scheme in V.SCHEMES:
            tag = f'{vp[0]} {scheme}'
            ctx, p = local_page(b, f'quality {tag}', vp, scheme)
            import_codes(p, [CODES['5']])
            select_local(p, 'Dana')
            ok, sw = V.no_sideways(p)
            check(f'V4-AC1 Status tab with the header code has no horizontal scroll ({tag})', ok, sw)
            cp = T(p, 'crawler-code-head')
            check(f'V4-AC1 the header code button fits the screen ({tag})', cp.count() and
                  cp.first.evaluate('(e) => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1'), None)
            check(f'V4-AC1 the header code button is at least 44 px tall ({tag})', cp.count() and V.height_of(cp) >= 43.5, V.height_of(cp))
            if AXE:
                inject_axe(p, AXE)
                v = p.evaluate("""async () => (await axe.run(document, {resultTypes: ['violations']})).violations.map(x => x.id + ' x' + x.nodes.length)""")
                check(f'V4-AC2 axe clean on the Status tab with the header code ({tag})', not v, v)
            served_checks(check, f'tracker quality {tag}')
            ctx.close()


# ------------------------------------------------------------------ part 2: the live party (demo, wrangler dev)
def tab_names(p):
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid^="tab-"]')].map((e) => e.getAttribute('data-testid').slice(4))""")


def open_crawler(p, name):
    if not T(p, 'tab-party').count():
        # W1-AC8: a claimed player has no Party tab; the party strip at the top of Fight picks the crawler (W1-AC3)
        tab(p, 'status')
        s = p.locator('[data-testid="party-strip-item"]').filter(has_text=name).first
        s.wait_for(timeout=10000)
        s.click()
        return
    tab(p, 'party')
    r = p.locator('[data-testid="party-row"]').filter(has_text=name).first
    r.wait_for(timeout=10000)
    r.locator('[data-testid="party-row-name"]').first.click()
    tab(p, 'status')


def open_invite(p):
    """W3-AC2: go to the Party tab and open the folded "Invite players" card by tapping its summary."""
    tab(p, 'party')
    s = T(p, 'invite-strip')
    if s.count() and not s.first.evaluate('(e) => e.open'):
        s.first.locator('summary').first.click()
    return s.count() and s.first.evaluate('(e) => e.open')


def fold_of(p):
    return T(p, 'crawler-code-fold')


def fold_is_open(p):
    f = fold_of(p)
    return bool(f.count() and f.first.evaluate('(e) => e.open'))


def open_fold(p):
    """Open the fold by tapping its summary (the way a person would)."""
    f = fold_of(p)
    if f.count() and not fold_is_open(p):
        f.first.locator('summary').first.click()
    return fold_is_open(p)


def no_code_for(p):
    return (not V.shown(T(p, 'crawler-code-card')) and not V.shown(fold_of(p)) and T(p, 'crawler-code-top').count() == 0
            and T(p, 'crawler-code-fold').count() == 0)


def fold_checks(p, who, name, expect_copy=True, where='status'):
    """V2-AC4 on the open crawler of a party page: folded at the bottom, opens to the code, Copy equals clipboard.
    W1-AC8 / W1-AC6: for a claimed player the fold is at the bottom of the Sheet tab (where='edit'), not on Status."""
    tab(p, where)
    fold = fold_of(p)
    check(f'V2-AC4 {who}: {name} has a folded crawler-code-fold on the {"Sheet" if where == "edit" else "Status"} tab',
          fold.count() == 1 and V.shown(fold) and fold.first.evaluate('(e) => e.tagName === "DETAILS"'), fold.count())
    if not fold.count():
        return None
    check(f'V2-AC4 {who}: the fold starts closed and the code field is not visible ({name})',
          not fold_is_open(p) and not V.shown(T(p, 'crawler-code-top')), fold_is_open(p))
    sm = fold.first.locator('summary').first
    check(f'V2-AC4 ZA2 {who}: the summary reads "Show character code" ({name})', re.search(r'show character code', V.txt(sm), re.I), V.txt(sm))
    check(f'V2-AC4 {who}: the summary is at least 44 px tall ({name})', V.height_of(sm) >= 43.5, V.height_of(sm))
    below = fold.first.evaluate("""(e) => {
        const panel = e.closest('[role=tabpanel]') || e.parentElement; const top = e.getBoundingClientRect().top;
        return [...panel.querySelectorAll('[data-testid]')].filter((x) => !e.contains(x) && !x.contains(e)
          && x.getClientRects().length && x.getBoundingClientRect().top > top + 1).map((x) => x.getAttribute('data-testid'));
    }""")
    check(f'V2-AC4 {who}: the fold is at the bottom of the Status tab, after the other content ({name})', not below, below[:6])
    open_fold(p)
    top = T(p, 'crawler-code-top')
    fv = V.field(top) if top.count() else None
    check(f'V2-AC4 {who}: opening the fold shows crawler-code-top with a DCT1. code ({name})',
          V.shown(top) and fv and fv['value'].startswith('DCT1.') and fv['readonly'] and fv['selectable'], fv)
    cp = T(p, 'crawler-code-top-copy')
    clip = V.clip_after(p, cp) if V.shown(cp) else ''
    check(f'V2-AC4 {who}: Copy in the fold equals the code shown and the clipboard ({name})', fv and clip == fv['value'], (clip[:30], (fv or {}).get('value', '')[:30]))
    return fv


def t_party_gm(b):
    base = S['base']
    A = V.new_ctx(R, b, base, 'gm')
    S['A'] = A
    p = A.new_page()
    p.goto(base + '/tracker/')
    T(p, 'party-start').first.wait_for(timeout=15000)
    T(p, 'party-start').first.click()
    p.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    pid = re.search(r'/p/(' + V.ID_RE + ')', p.url).group(1)
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    T(p, 'party-links').first.wait_for(timeout=15000)
    inv = V.link_in(p, 'link-invite')
    check('V3-AC1 setup: a demo party was started and its invite link is known', inv and inv['id'] == pid, inv)
    S['pid'], S['inv'], S['gmpage'] = pid, inv, p
    kept = V.kept_invite(p, pid)
    check('V3-AC1 setup: the invite is kept on the GM device (F4-AC2)', kept and inv and inv['secret'] in kept, kept)
    tabs = tab_names(p)
    check('V3-AC1 VT3 the party page has several tabs', len(tabs) >= 3 and 'party' in tabs and 'status' in tabs, tabs)
    for t in tabs:
        tab(p, t)
        strip = T(p, 'invite-strip')
        if t != 'party':
            # W3-AC3: the strip is on the Party tab only (W3-AC2)
            check(f'V3-AC1 W3-AC3 the GM sees no Invite players strip on the {t} tab (W3-AC2: Party tab only)', strip.count() == 0, strip.count())
            continue
        check(f'V3-AC1 the GM sees the Invite players strip on the {t} tab', V.shown(strip), strip.count())
        if not V.shown(strip):
            continue
        open_invite(p)  # W3-AC3: the card starts folded, open it first
        link = V.link_in(p, 'invite-strip-link')
        check(f'V3-AC1 the strip on the {t} tab shows the invite link as text', link and inv and link['url'] == inv['url'], link)
        check(f'V3-AC1 the strip on the {t} tab says "Players open this link to join."', 'Players open this link to join.' in strip.first.inner_text(), strip.first.inner_text()[:200])
    # the field and the copy button
    open_invite(p)  # W3-AC3: the strip is on the Party tab, folded
    f = V.field(T(p, 'invite-strip-link'))
    check('V3-AC1 the link is in a read-only, selectable field (V-R1)', f and f['readonly'] and f['selectable'], f)
    clip = V.clip_after(p, T(p, 'invite-strip-copy')) if T(p, 'invite-strip-copy').count() else ''
    check('V3-AC1 the link shown equals what the strip\'s Copy puts on the clipboard (V-R2)', f and clip == f['value'] and inv and clip == inv['url'], (clip[:60], f))
    check('V3-AC1 the strip has no "New invite link" button while the device holds a link', not V.shown(T(p, 'invite-strip-new')), T(p, 'invite-strip-new').count())
    # V2-AC3: the GM sees the code card for every crawler
    for name in ('Dana', 'Marcus', 'Sam'):
        open_crawler(p, name)
        # before: the open card (crawler-code-card) was shown at once; after (V2-AC4): a closed fold, code after opening it
        fv = fold_checks(p, 'GM', name)
        check(f'V2-AC3 the GM sees the crawler code (in the fold) for {name}', fv and fv['value'].startswith('DCT1.'), fv)
        if name == 'Dana':
            S['dana_code'] = fv and fv['value']
            # opened fold, then another own crawler: starts folded again
            open_fold(p)
            open_crawler(p, 'Marcus')
            check('V2-AC4 GM: switching to another crawler starts folded', fold_of(p).count() == 1 and not fold_is_open(p), fold_is_open(p))
            open_crawler(p, 'Dana')
            check('V2-AC4 GM: going back to the first crawler starts folded again', fold_of(p).count() == 1 and not fold_is_open(p), fold_is_open(p))
    open_crawler(p, 'Dana')
    open_fold(p)
    p.reload()
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    open_crawler(p, 'Dana')
    check('V2-AC4 GM: after a reload the fold starts folded', fold_of(p).count() == 1 and not fold_is_open(p) and not V.shown(T(p, 'crawler-code-top')), fold_is_open(p))
    # V3-AC4: the secret is in no URL, path or query
    sec = inv['secret'] if inv else 'x' * 30
    check('V3-AC4 the invite secret is in no page URL and no request URL of the GM device',
          sec not in p.url and not [u for u in A.requests if sec in u], [u for u in A.requests if sec in u][:3])
    S['gm_state'] = A.storage_state()


def t_party_player(b):
    base, inv = S["base"], S["inv"]
    P = V.new_ctx(R, b, base, 'player', vp=(390, 800))
    p = P.new_page()
    p.goto(inv['url'])
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    T(p, 'claim').first.wait_for(timeout=10000)
    tabs = tab_names(p)
    for t in tabs:
        tab(p, t)
        check(f'V3-AC1 a player never sees the invite strip ({t} tab)', T(p, 'invite-strip').count() == 0 and not V.shown(T(p, 'invite-strip-link'))
              and not V.shown(T(p, 'invite-strip-new')) and not V.shown(T(p, 'invite-strip-copy')), T(p, 'invite-strip').count())
    check('V3-AC1 the invite secret is not on the player\'s page', inv['secret'] not in p.content(), None)
    # not their crawler yet: no card
    open_crawler(p, 'Dana')
    check('V2-AC3 a player has no code card or fold on a crawler they do not own (Dana, unclaimed)', no_code_for(p), T(p, 'crawler-code-card').count())
    # claim Dana: their own crawler now has the card; another does not
    tab(p, 'party')
    dana = p.locator('[data-testid="party-row"]').filter(has_text='Dana').first
    claim = dana.locator('[data-testid="claim"]')
    (claim.first if claim.count() else p.locator(f'[data-testid="claim"][data-id="{dana.get_attribute("data-id")}"]').first).click()
    V.wait_for(lambda: 'Dana' in V.txt(T(p, 'app-title')), 10, page=p)  # ZB3-AC4: the claimed crawler's name is the h1
    open_crawler(p, 'Dana')
    # W1-AC8: the claimed player's fold is on Sheet (tab-edit), and not on Fight (W1-AC6)
    fv = fold_checks(p, 'player', 'Dana (own)', where='edit')
    tab(p, 'status')
    check('V2-AC4 W1-AC6 the claimed player\'s Fight tab has no crawler-code-fold', fold_of(p).count() == 0, fold_of(p).count())
    check('V2-AC3 VT5 a player sees the code (in the fold) for their own crawler (Dana, claimed)', fv and fv['value'].startswith('DCT1.'), fv)
    check('V2-AC4 the player sees the same code as the GM did for Dana', fv and fv['value'] == S.get('dana_code'), None)
    open_crawler(p, 'Marcus')
    check('V2-AC3 a player has no card or fold on a crawler they do not own (Marcus)', no_code_for(p), T(p, 'crawler-code-card').count())
    open_crawler(p, 'Dana')
    tab(p, 'edit')  # W1-AC8: the player's fold is on Sheet
    check('V2-AC4 player: back on their own crawler the fold starts folded', fold_of(p).count() == 1 and not fold_is_open(p), fold_is_open(p))
    for t in tab_names(p):
        tab(p, t)
        if T(p, 'invite-strip').count():
            check(f'V3-AC1 a player never sees the invite strip after claiming ({t} tab)', False, t)
    check('V3-AC1 the invite key is not stored on a player device', not [k for k in V.storage(p) if 'dccParty.v1.invite.' in k], list(V.storage(p)))
    ok, sw = V.no_sideways(p)
    check('V4-AC1 the player\'s page has no horizontal scroll at 390', ok, sw)
    P.close()


def t_new_invite(b):
    base, pid, inv = S['base'], S['pid'], S['inv']
    G = V.new_ctx(R, b, base, 'gm-no-invite', state=S['gm_state'])
    p = G.new_page()
    p.goto(f'{base}/p/{pid}')
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    p.evaluate('(id) => localStorage.removeItem("dccParty.v1.invite." + id)', pid)
    p.reload()
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    tab(p, 'status')
    check('V3-AC1 W3-AC3 with no invite link on this device the strip is still not on the status tab (W3-AC2)', T(p, 'invite-strip').count() == 0, T(p, 'invite-strip').count())
    for t in ('party',):  # W3-AC3: the strip is on the Party tab only; status moved to the check above
        open_invite(p)  # W3-AC3: open the fold first
        check(f'V3-AC1 with no invite link on this device the strip still shows ({t} tab)', V.shown(T(p, 'invite-strip')), T(p, 'invite-strip').count())
        check(f'V3-AC1 VT4 ... with no link text, and "New invite link" ({t} tab)', not V.link_in(p, 'invite-strip-link')
              and V.shown(T(p, 'invite-strip-new')) and re.search(r'new invite link', V.txt(T(p, 'invite-strip-new')), re.I), V.txt(T(p, 'invite-strip')))
        check(f'V3-AC1 VT4 ... and the strip says this device has no link ({t} tab)', re.search(r'no invite link|this device|not on this device', V.txt(T(p, 'invite-strip')), re.I), V.txt(T(p, 'invite-strip'))[:200])
    open_invite(p)  # W3-AC3: the strip is on the Party tab, folded
    if not V.shown(T(p, 'invite-strip-new')):
        check('V3-AC1 "New invite link" (invite-strip-new) can be clicked', False, 'not shown')
        G.close()
        return
    T(p, 'invite-strip-new').first.click()
    new = V.wait_for(lambda: (lambda x: x if x and x['secret'] != inv['secret'] else None)(V.link_in(p, 'invite-strip-link')), 10, page=p)
    check('V3-AC1 "New invite link" shows a new link /p/<id>#join=<secret> in the strip', new and new['id'] == pid, new)
    if new:
        kept = V.kept_invite(p, pid)
        check('V3-AC1 the new link is kept on the device (dccParty.v1.invite.<id>)', kept and new['secret'] in kept, kept)
        check('V3-AC1 the strip\'s New invite link button gives way to the link', not V.shown(T(p, 'invite-strip-new')), None)
        open_invite(p)  # W3-AC3
        check('V3-AC1 the same new link shows on the Party tab strip and in link-invite', (V.link_in(p, 'invite-strip-link') or {}).get('secret') == new['secret']
              and (V.link_in(p, 'link-invite') or {}).get('secret') == new['secret'], V.link_in(p, 'link-invite'))
        code = p.evaluate("""async ([id, s]) => (await fetch(`/api/parties/${id}/session`, { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'join', secret: s }) })).status""", [pid, inv['secret']])
        check('V3-AC1 the old invite link no longer works after "New invite link"', code in (401, 403), code)
        check('V3-AC4 the new secret is in no URL of the GM device', new['secret'] not in p.url and not [u for u in G.requests if new['secret'] in u], None)
        S['inv'] = new
    G.close()


def t_party_quality(b):
    base, pid = S['base'], S['pid']
    for vp in V.VIEWPORTS:
        for scheme in V.SCHEMES:
            tag = f'{vp[0]} {scheme}'
            G = V.new_ctx(R, b, base, f'party-quality {tag}', vp=vp, scheme=scheme, state=S['A'].storage_state())
            p = G.new_page()
            p.goto(f'{base}/p/{pid}')
            p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
            tab(p, 'party')  # W3-AC3: the strip is on the Party tab only
            V.wait_for(lambda: V.shown(T(p, 'invite-strip')), 10, page=p)
            for t in ('party', 'status'):
                tab(p, t)
                if t == 'status':
                    open_crawler(p, 'Dana')
                ok, sw = V.no_sideways(p)
                check(f'V4-AC1 /p/<id> {t} tab with the strip has no horizontal scroll ({tag})', ok, sw)
                v = V.axe(p)
                check(f'V4-AC2 axe clean on /p/<id> {t} tab with strip and fold closed ({tag})', not v, '; '.join(v)[:500])
                if t == 'party':
                    # W3-AC3: the link field and Copy are looked for after opening the folded card
                    open_invite(p)
                    lk = T(p, 'invite-strip-link')
                    f = V.field(lk) if lk.count() else None
                    check(f'V4-AC1 the link wraps inside its field on the {t} tab ({tag})', f is not None and not f['overflowX']
                          and lk.first.evaluate('(e) => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1'), f)
                    small = [i for i in ('invite-strip-copy',) if V.height_of(T(p, i)) < 43.5]
                    check(f'V4-AC1 the strip\'s Copy button is at least 44 px tall on the {t} tab ({tag})', not small, V.height_of(T(p, 'invite-strip-copy')))
                    ok, sw = V.no_sideways(p)
                    check(f'V4-AC1 /p/<id> {t} tab with the strip open has no horizontal scroll ({tag})', ok, sw)
                    v = V.axe(p)
                    check(f'V4-AC2 axe clean on /p/<id> {t} tab with the strip open ({tag})', not v, '; '.join(v)[:500])
                if t == 'status':
                    # W3-AC3: the strip's link field and Copy button (V4-AC1) moved to the Party tab; here it is absent
                    check(f'V4-AC1 W3-AC3 the status tab has no invite strip, so no link field or Copy to size ({tag})', T(p, 'invite-strip').count() == 0, T(p, 'invite-strip').count())
                    sm = fold_of(p).first.locator('summary').first if fold_of(p).count() else None
                    check(f'V2-AC4 the fold summary is at least 44 px tall ({tag})', sm is not None and V.height_of(sm) >= 43.5, None)
                    open_fold(p)
                    top = T(p, 'crawler-code-top')
                    f2 = V.field(top) if V.shown(top) else None
                    check(f'V4-AC1 V2-AC4 the opened code wraps inside its field ({tag})', f2 is not None and not f2['overflowX'] and
                          top.first.evaluate('(e) => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1'), f2)
                    ok2, sw2 = V.no_sideways(p)
                    check(f'V4-AC1 Status tab with the fold open has no horizontal scroll ({tag})', ok2, sw2)
                    check(f'V4-AC1 the Copy button in the fold is at least 44 px tall ({tag})', V.height_of(T(p, 'crawler-code-top-copy')) >= 43.5, V.height_of(T(p, 'crawler-code-top-copy')))
                    v = V.axe(p)
                    check(f'V4-AC2 axe clean on /p/<id> status tab with the fold open ({tag})', not v, '; '.join(v)[:500])
            G.close()


def hc_box(p, tid):
    return p.evaluate("""(id) => { const e = document.querySelector(`[data-testid="${id}"]`); if (!e || !e.getClientRects().length) return null;
        const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height }; }""", tid)


def t_w3_header(b):
    base, pid = S['base'], S['pid']
    code = None
    for vp in ((390, 800), (1200, 900)):
        for scheme in V.SCHEMES:
            tag = f'{vp[0]} {scheme}'
            G = V.new_ctx(R, b, base, f'w3 {tag}', vp=vp, scheme=scheme, state=S['A'].storage_state())
            p = G.new_page()
            p.goto(f'{base}/p/{pid}')
            p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
            V.wait_for(lambda: V.shown(T(p, 'header-code')), 10, page=p)
            check(f'W3-AC1 the GM sees header-code in the header ({tag})', V.shown(T(p, 'header-code')), T(p, 'header-code').count())
            if vp[0] < 600:
                # ZF4-AC1 (ZF3-AC1): on a phone the button reads "Copy code"; the code, the DM bar and the live pill are
                # behind header-menu, so the checks below open it
                check(f'ZF4-AC1 W3-AC1 header-code reads "Copy code" with the menu closed ({tag})',
                      ' '.join(V.txt(T(p, 'header-code')).split()) == 'Copy code', V.txt(T(p, 'header-code')))
                open_menu(p)
            hb, sb, cb = hc_box(p, 'header-code'), hc_box(p, 'save-state'), hc_box(p, 'combat-open')
            # ZE1-AC1: header-code moved from beside save-state into the dm-bar row; on the demo combat-open stays in the header
            where = p.evaluate("""() => { const h = document.getElementById('hdr') || document.querySelector('header');
                const q = (id) => document.querySelector(`[data-testid="${id}"]`); const bar = q('dm-bar');
                return { bar: !!bar && !!h && h.contains(bar), code: !!bar && bar.contains(q('header-code')),
                         combat: !!h && h.contains(q('combat-open')), sheets: !!bar && bar.contains(q('party-nav-sheets')),
                         sheetsCur: q('party-nav-sheets') ? q('party-nav-sheets').getAttribute('aria-current') : null,
                         board: !!q('run-on-board') }; }""")
            check(f'ZE1-AC1 W3-AC1 demo: header-code is in the header\'s dm-bar ({tag})', where['bar'] and where['code'], where)
            check(f'ZE1-AC1 demo: dm-bar has party-nav-sheets (aria-current="page") and no run-on-board ({tag})',
                  where['sheets'] and where['sheetsCur'] == 'page' and not where['board'], where)
            check(f'ZE1-AC1 W3-AC1 demo: combat-open stays in the header, shown ({tag})', where['combat'] and cb is not None, (where, cb))
            check(f'W3-AC1 header-code, save-state and combat-open are all visible ({tag})', hb and sb and cb and hb['top'] < 200, (hb, sb, cb))
            if hb:
                check(f'W3-AC1 header-code is 44 px tall ({tag})', abs(hb['h'] - 44) <= 1, hb['h'])
            tab(p, 'party')
            pc = V.txt(T(p, 'party-code')) or ''
            open_invite(p)
            pc = V.txt(T(p, 'party-code'))
            m = re.search(r'[A-Z0-9]{4}-[A-Z0-9]{4}', pc.upper())
            hv = V.txt(T(p, 'header-code-value'))
            code = m.group(0) if m else code
            check(f'W3-AC1 header-code-value shows the party code, the same as party-code ({tag})', m and hv.replace(' ', '') == m.group(0), (hv, pc))
            hct = ' '.join((T(p, 'header-code').first.text_content() or '').split()) if T(p, 'header-code').count() else ''
            if vp[0] >= 600:  # ZF4-AC1: the phone's words are checked above
                check(f'ZE2-AC2 W3-AC1 header-code reads "Game code <code> Copy" (was "Copy game code") ({tag})',
                      m and re.fullmatch(r'Game code\s*' + re.escape(m.group(0)) + r'\s*Copy', hct, re.I), hct)
            for t in tab_names(p):
                tab(p, t)
                ok, sw = V.no_sideways(p)
                check(f'W3-AC1 no horizontal scroll with header-code on the {t} tab ({tag})', ok, sw)
            tab(p, 'party')
            v = V.axe(p)
            check(f'W3-AC1 axe clean on the header with header-code ({tag})', not v, '; '.join(v)[:500])
            if vp[0] == 390 and scheme == 'light':
                S['w3p'] = p
                S['w3G'] = G
                continue
            G.close()
    p = S.pop('w3p')
    G = S.pop('w3G')
    # tap copies; the lower line reads Copied, then Copy code again
    tab(p, 'party')
    clip = V.clip_after(p, T(p, 'header-code'))
    check('W3-AC1 tapping header-code puts the party code on the clipboard', code and clip.upper().replace(' ', '') == code, (clip, code))
    check('W3-AC1 after the tap the lower line reads "Copied"', V.wait_for(lambda: re.search(r'copied', V.txt(T(p, 'header-code')), re.I), 3, page=p), V.txt(T(p, 'header-code')))
    check('W3-AC1 ZA2-AC4 the tap shows "Game code copied." in a status line', V.wait_for(lambda: 'Game code copied.' in p.inner_text('body'), 3, page=p), None)
    check('ZE2-AC2 W3-AC1 "Copied" goes back to "Copy" after about 2 seconds (until the next render)',
          # ZF4-AC1: on a phone the words are "Copy code"
          V.wait_for(lambda: re.search(r'copy(\s+code)?\s*$', V.txt(T(p, 'header-code')), re.I) and not re.search(r'copied', V.txt(T(p, 'header-code')), re.I), 6, page=p), V.txt(T(p, 'header-code')))
    # W3-AC2: the invite card
    for t in tab_names(p):
        tab(p, t)
        n = T(p, 'invite-strip').count()
        check(f'W3-AC2 invite-strip is {"on" if t == "party" else "not on"} the {t} tab', (n == 1) if t == 'party' else n == 0, n)
    G.close()
    G = V.new_ctx(R, b, base, 'w3 invite card', vp=(390, 800), state=S['A'].storage_state())
    p = G.new_page()
    p.goto(f'{base}/p/{pid}')
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    tab(p, 'party')
    st = T(p, 'invite-strip')
    check('W3-AC2 invite-strip is a <details> that starts closed', st.count() == 1 and st.first.evaluate('(e) => e.tagName === "DETAILS" && !e.open'), st.count())
    sm = st.first.locator('summary').first
    # ZB3-AC3 adds a disclosure marker (▸/▾) to the summary; the words stay "Invite players"
    check('W3-AC2 its summary reads "Invite players"', ' '.join(V.txt(sm).replace('▸', ' ').replace('▾', ' ').split()) == 'Invite players', V.txt(sm))
    check('W3-AC2 its summary is 44 px tall', abs(V.height_of(sm) - 44) <= 1 or V.height_of(sm) >= 43.5, V.height_of(sm))
    check('W3-AC2 closed, the code and the link are not shown', not V.shown(T(p, 'party-code')) and not V.shown(T(p, 'invite-strip-link')), None)
    sm.click()
    ctl = [i for i in ('party-code', 'party-code-copy', 'party-code-reset') if not V.shown(T(p, i))]
    check('W3-AC2 opening it shows party-code, party-code-copy and party-code-reset', not ctl, ctl)
    check('W3-AC2 opening it shows invite-strip-link with invite-strip-copy, or invite-strip-new',
          (V.shown(T(p, 'invite-strip-link')) and V.shown(T(p, 'invite-strip-copy'))) or V.shown(T(p, 'invite-strip-new')), None)
    # re-render: switch tabs and back, then an action that re-renders (open a crawler)
    tab(p, 'status')
    open_crawler(p, 'Dana')
    tab(p, 'party')
    check('W3-AC2 an opened card stays open after a re-render (another tab and back, a crawler opened)', st.count() == 1 and st.first.evaluate('(e) => e.open'), None)
    T(p, 'tab-roll').first.click() if T(p, 'tab-roll').count() else None
    p.wait_for_timeout(2500)  # past the 2 s "Copied" timer, which re-renders
    tab(p, 'party')
    check('W3-AC2 an opened card stays open across the timed re-render too', st.count() == 1 and st.first.evaluate('(e) => e.open'), None)
    p.reload()
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    tab(p, 'party')
    check('W3-AC2 after a reload the card is closed again', T(p, 'invite-strip').count() == 1 and not T(p, 'invite-strip').first.evaluate('(e) => e.open'), None)
    G.close()
    # blocked clipboard: the code text is selected
    G = V.new_ctx(R, b, base, 'w3 blocked clipboard', vp=(390, 800), state=S['A'].storage_state(), clipboard=False)
    G.add_init_script("""Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('blocked')),
        readText: () => Promise.reject(new Error('blocked')) }, configurable: true });
        document.execCommand = () => false;""")
    p = G.new_page()
    p.goto(f'{base}/p/{pid}')
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    V.wait_for(lambda: V.shown(T(p, 'header-code')), 10, page=p)
    open_menu(p)  # ZF4-AC1: on a phone the code text is behind the menu
    T(p, 'header-code').first.click()
    sel = V.wait_for(lambda: p.evaluate('() => String(getSelection()).trim()'), 4, page=p) or ''
    check('W3-AC1 with the clipboard blocked, tapping header-code selects the code text', code and sel.upper().replace(' ', '') == code, (sel, code))
    G.close()
    # a player never sees header-code
    P = V.new_ctx(R, b, base, 'w3 player', vp=(390, 800))
    p = P.new_page()
    p.goto(S['inv']['url'])
    p.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    p.wait_for_timeout(500)
    check('W3-AC1 ZE5-AC5 a player never sees header-code or dm-bar', T(p, 'header-code').count() == 0 and T(p, 'header-code-value').count() == 0
          and T(p, 'dm-bar').count() == 0, (T(p, 'header-code').count(), T(p, 'dm-bar').count()))
    P.close()


def run_party(pw):
    server = V.Server('demo', tag='visible-codes-tracker')
    atexit.register(server.cleanup)
    try:
        server.start()
    except Exception as e:  # noqa: BLE001
        check('V2 V3 wrangler dev starts with the demo config', False, e)
        server.cleanup()
        return
    S['base'] = server.base
    b = pw.chromium.launch()
    try:
        section('V3-AC1 GM strip', t_party_gm, b)
        if 'gm_state' in S:
            section('V2-AC3 V3-AC1 player', t_party_player, b)
            section('V3-AC1 new invite link', t_new_invite, b)
            section('V4 party quality', t_party_quality, b)
            section('W3 header code and invite card', t_w3_header, b)
    finally:
        b.close()
        server.cleanup()
    R.final_checks('party')


def main():
    print('# test_visible_codes.py (tracker, SPEC Workstream V)', flush=True)
    v8cov.reset()
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        section('V2-AC5 header code', t_card, b)
        section('V4 quality', t_quality, b)
        b.close()
        if not SERVED:
            if not os.path.isfile(ROOT + '/dist/site/tracker/index.html'):
                check('V3 dist/site is built (node build.mjs)', False, ROOT + '/dist/site')
            else:
                run_party(pw)
    check('V4-AC2 zero console errors and page errors', not R.errors, R.errors[:10])
    R.finish()


if __name__ == '__main__':
    main()
