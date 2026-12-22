#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZA on the table's front page, /run/, /play/ and /join/, with GET /api/me and
GET /api/characters answered from fixtures (the static harness of tests/e2e/table/test_table_home.py, whose open_page,
fixtures and error log this suite imports). Covers ZA1-AC1 (home-link on /run/ and /play/, none on the front page),
ZA1-AC4 (no demo words), ZA1-AC5 (no "Elsewhere"), ZA2-AC1, ZA2-AC2, ZA2-AC6 (/play/'s Sheet link), ZA3-AC1, ZA3-AC2, ZA3-AC3
(the Continue card), ZA3-AC7 (run-signin-note). Written from docs/SPEC.md "Workstream ZA" and the pages as they were
before it (commit 0317882); nothing here reads the Z build. The live-server half is tests/e2e/table/test_z_table.py.

Changed for SPEC ZF8 (22 Dec 2026): the tour card is checked for a new user (ZF8-AC2: with games it is a row, "Take the
tour"), and Continue is now "Pick up where you left off" (ZF8-AC1): the cards are there whenever the caller runs or plays
a game, and dccParty.last only picks which game (ZF4 below is read that way).

Usage: node build.mjs && python3 tests/e2e/table/test_z_front.py [dist/site]
Writes reports/test_z_front.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

As in test_table_home.py, the front page is /table/, /run/ is /table/run/ and /play/ is /table/play/ on this static
server (the Worker maps them on the table); /join/ is /join/.

Readings (where the spec leaves a detail open):
ZF1 ZA1-AC1 home-link: one <a data-testid="home-link" href="/">Home</a> in the header, before the one logout, in the
    same parent element, at least 44 px tall. The front page has no home-link.
ZF2 ZA1-AC5 "drops the Elsewhere card heading": no heading (h1-h6) reads "Elsewhere". "front-back stays at the bottom":
    every visible section or .card in main that does not hold front-back ends above front-back's top (+1 px).
ZF3 ZA3-AC2 the tour card is the section or .card holding front-tour: its heading reads "New here?", it has exactly one
    paragraph, reading "A five-minute walk through making a character and playing a round.", and front-tour reads
    "Take the tour".
ZF4 ZA3-AC3 the key is written before the page loads (an init script on this origin). front-continue is "at the top":
    its top is above the tour, Play and Run cards. "A link named after that party's name": an <a> inside front-continue
    whose text holds the party's name (shown as text, never as markup). The card holds the word "Continue".
    "Absent" means no visible front-continue.
ZF5 ZA2-AC6 /play/'s in-game Sheet link is the placed row's <a> whose href ends "&tab=sheet" (testid char-sheet, or the
    older char-edit); it reads "Sheet". The unplaced row's builder link (/builder/?character=<id>) keeps "Edit".
ZF6 ZA3-AC7 run-signin-note's text is exactly the spec sentence pair (spaces folded), shown on /run/.
ZF7 ZA1-AC4 / ZA3-AC1 the visible text of /, /run/, /play/ and /join/ holds no "free demo", "No sign-in" or "Private table".
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_table_home as TH  # noqa: E402  (static server harness, fixtures, open_page, ERRORS)
from playwright.sync_api import sync_playwright  # noqa: E402

ROOT, REPORTS, SITE = TH.ROOT, TH.REPORTS, TH.SITE
FRONT, RUN, PLAY, JOIN = TH.FRONT, TH.RUN, TH.PLAY, '/join/'
ID1, ID2, ID3 = TH.ID1, TH.ID2, TH.ID3
SIGNIN = ("New players need their email added to the table's sign-in list before they can sign in. "
          'Then read them the game code.')
TOUR_LINE = 'A five-minute walk through making a character and playing a round.'
passed, failed = [], []
ERRORS = TH.ERRORS


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        failed.append({'id': cid, 'detail': str(detail)[:800]})
        print('FAIL', cid, '::', str(detail)[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        import traceback
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')


def ready(p, path):
    try:
        p.locator('[data-testid=table-who]').first.wait_for(timeout=5000)
        p.wait_for_function('() => !/loading/i.test(document.querySelector("[data-testid=table-who]").textContent)', timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    p.wait_for_timeout(200)


def open_at(browser, base, me, path, tag, last=None, vp=(1200, 900), chars=None):
    """ZF4: the dccParty.last value (a str, or None to leave it out) is written before the page's scripts run."""
    if last is None:
        ctx, p, resp, outside, api = TH.open_page(browser, base, me, vp, 'light', tag, path=path, chars=chars)
    else:
        ctx, p, resp, outside, api = TH.open_page(browser, base, me, vp, 'light', tag, path=path, chars=chars, idle=False)
        p.evaluate('(v) => localStorage.setItem("dccParty.last", v)', last)
        p.reload()
        p.wait_for_load_state('networkidle')
    ready(p, path)
    return ctx, p, outside


HOME = """() => { const shown = (e) => !!e && e.getClientRects().length > 0;
    const h = [...document.querySelectorAll('[data-testid="home-link"]')], l = [...document.querySelectorAll('[data-testid="logout"]')];
    const a = h[0], b = l[0];
    return { home: h.length, logout: l.length, shown: shown(a), header: !!a && !!a.closest('header'), tag: a ? a.tagName : null,
             href: a ? a.getAttribute('href') : null, text: a ? a.textContent.trim() : null,
             same: !!a && !!b && a.parentElement === b.parentElement,
             before: !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
             hh: a ? a.getBoundingClientRect().height : 0 }; }"""


# ------------------------------------------------------------------ ZA1-AC1 home-link
def t_home(browser, base):
    for path, name in ((RUN, '/run/'), (PLAY, '/play/')):
        for vp in ((1200, 900), (390, 800)):
            ctx, p, outside = open_at(browser, base, TH.GM_ME, path, f'z1-{name}-{vp[0]}', vp=vp)
            try:
                p.locator('[data-testid=logout]').first.wait_for(timeout=5000)
            except Exception:  # noqa: BLE001
                pass
            h = p.evaluate(HOME)
            tag = f'{name} {vp[0]}px'
            check(f'ZA1-AC1 ZF1 {tag}: one home-link in the header, <a href="/">Home</a>',
                  h['home'] == 1 and h['shown'] and h['header'] and h['tag'] == 'A' and h['href'] == '/' and h['text'] == 'Home', h)
            check(f'ZA1-AC1 ZF1 {tag}: home-link is before logout in the same row, 44 px tall',
                  h['logout'] == 1 and h['same'] and h['before'] and h['hh'] >= 43.5, h)
            sw = TH.sideways(p)
            check(f'ZA1-AC1 {tag}: no sideways scroll with home-link and logout', sw[0] <= sw[1] + 1, sw)
            if vp[0] == 1200:
                p.evaluate("() => { DCCLogout.place(document.querySelector('header.top') || document.querySelector('header')); }")
                h2 = p.evaluate(HOME)
                check(f'ZA1-AC1 {tag}: calling DCCLogout.place again still leaves one home-link and one logout',
                      h2['home'] == 1 and h2['logout'] == 1, h2)
            ctx.close()
    ctx, p, outside = open_at(browser, base, TH.GM_ME, FRONT, 'z1-front')
    try:
        p.locator('[data-testid=logout]').first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    h = p.evaluate(HOME)
    check('ZA1-AC1 the front page / itself has no home-link (logout stays)', h['home'] == 0 and h['logout'] == 1, h)
    ctx.close()


# ------------------------------------------------------------------ ZA1-AC4, ZA3-AC1 words
def t_words(browser, base):
    for path, name in ((FRONT, '/'), (RUN, '/run/'), (PLAY, '/play/'), (JOIN, '/join/')):
        ctx, p, outside = open_at(browser, base, TH.GM_ME, path, f'z-words-{name}')
        t = p.evaluate('() => document.body.innerText').lower()
        check(f'ZA1-AC4 ZF7 {name}: no "free demo" and no "No sign-in"', 'free demo' not in t and 'no sign-in' not in t, t[:200])
        if name != '/join/':
            check(f'ZA3-AC1 ZF7 {name}: the "Private table" chip is gone', 'private table' not in t, t[:200])
        ctx.close()


# ------------------------------------------------------------------ ZA1-AC5 no Elsewhere, front-back at the bottom
BOTTOM = """() => { const b = document.querySelector('[data-testid=front-back]'); if (!b) return { back: false };
    const top = b.getBoundingClientRect().top;
    const heads = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => h.textContent.trim());
    const below = [...document.querySelectorAll('main section, main .card')].filter((s) => !s.contains(b) && s.getClientRects().length
        && s.getBoundingClientRect().bottom > top + 1).map((s) => s.getAttribute('data-testid') || s.id || s.className);
    return { back: true, heads, below }; }"""


def t_elsewhere(browser, base):
    for path, name, me in ((RUN, '/run/', TH.GM_ME), (PLAY, '/play/', TH.CHAR_ME)):
        for vp in ((1200, 900), (390, 800)):
            ctx, p, outside = open_at(browser, base, me, path, f'z1-5-{name}-{vp[0]}', vp=vp, chars=TH.CHARS)
            st = p.evaluate(BOTTOM)
            tag = f'{name} {vp[0]}px'
            check(f'ZA1-AC5 ZF2 {tag}: no "Elsewhere" heading', st.get('back') and 'Elsewhere' not in st['heads'], st)
            check(f'ZA1-AC5 ZF2 {tag}: front-back ("Back to the front page") stays at the bottom of the page',
                  st.get('back') and not st['below'], st)
            ctx.close()


# ------------------------------------------------------------------ ZA2-AC1 /run/
def t_run(browser, base):
    ctx, p, outside = open_at(browser, base, TH.GM_ME, RUN, 'z2-run')
    TH.wait_ready(p, 1, 'table-dm-empty')
    b = p.locator('[data-testid=table-new-party]')
    check('ZA2-AC1 table-new-party reads "New game"', b.count() == 1 and b.first.inner_text().strip() == 'New game', b.count() and b.first.inner_text())
    pl = p.locator(f'li[data-party="{ID1}"] a[data-testid=table-party-play]')
    check('ZA2-AC1 the GM row\'s link to /p/<id> reads "Character sheets" (testid table-party-play)',
          pl.count() == 1 and pl.first.inner_text().strip() == 'Character sheets' and pl.first.get_attribute('href') == f'/p/{ID1}',
          pl.count() and pl.first.inner_text())
    t = p.evaluate('() => document.body.innerText')
    check('ZA2-AC1 /run/ says "New party" and "Player screen" nowhere', 'New party' not in t and 'Player screen' not in t, t[:300])
    ctx.close()
    ctx, p, outside = open_at(browser, base, TH.GM_EMPTY_ME, RUN, 'z2-run-empty')
    TH.wait_ready(p, 0, 'table-dm-empty')
    e = p.locator('[data-testid=table-dm-empty]')
    et = e.first.inner_text() if e.count() else ''
    check('ZA2-AC1 the empty state says "Start one with New game."', 'Start one with New game.' in et, et)
    ctx.close()


# ------------------------------------------------------------------ ZA2-AC2 /play/ and /join/
def label_of(p, sel):
    return p.evaluate("""(s) => { const i = document.querySelector(s); if (!i) return null;
        return [...(i.labels || [])].map((l) => l.textContent.trim()).join(' | '); }""", sel)


def t_join_words(browser, base):
    ctx, p, outside = open_at(browser, base, TH.PLAYER_ME, PLAY, 'z2-play')
    lab = label_of(p, '[data-testid=table-join-code]')
    check('ZA2-AC2 /play/: the join label reads "Game code"', lab == 'Game code', lab)
    ph = p.locator('[data-testid=table-join-code]').first.get_attribute('placeholder')
    check('ZA2-AC2 /play/: the placeholder stays XXXX-XXXX', ph in (None, 'XXXX-XXXX'), ph)
    ctx.close()
    ctx, p, outside = open_at(browser, base, TH.PLAYER_ME, JOIN, 'z2-join')
    p.wait_for_selector('[data-testid=join-code-input]', timeout=5000)
    st = p.evaluate("""() => ({ title: document.title, h1: [...document.querySelectorAll('h1')].map((h) => h.textContent.trim()),
        jh: (document.getElementById('join-h') || {}).textContent, ph: document.querySelector('[data-testid=join-code-input]').getAttribute('placeholder') })""")
    check('ZA2-AC2 /join/: the title reads "Join a game"', st['title'] == 'Join a game', st)
    check('ZA2-AC2 /join/: the heading reads "Join a game"', st['h1'][:1] == ['Join a game'], st)
    check('ZA2-AC2 /join/: join-h reads "Game code"', (st['jh'] or '').strip() == 'Game code', st)
    lab = label_of(p, '[data-testid=join-code-input]')
    check('ZA2-AC2 /join/: the join label reads "Game code"', lab == 'Game code', lab)
    check('ZA2-AC2 /join/: the placeholder stays XXXX-XXXX', st['ph'] in (None, 'XXXX-XXXX'), st)
    ctx.close()


# ------------------------------------------------------------------ ZA2-AC6 /play/'s Sheet link
def t_sheet_link(browser, base):
    ctx, p, outside = open_at(browser, base, TH.CHAR_ME, PLAY, 'z2-6', chars=TH.CHARS)
    try:
        p.locator(TH.CHAR_ROW).first.wait_for(timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    links = p.evaluate(f"""() => [...document.querySelectorAll('{TH.CHAR_ROW}')].map((r) => ({{ kind: r.getAttribute('data-kind'),
        links: [...r.querySelectorAll('a[href]')].map((a) => ({{ tid: a.getAttribute('data-testid'), href: a.getAttribute('href'),
        text: a.textContent.trim() }})) }}))""")
    sheets = [a for r in links if r['kind'] == 'placed' for a in r['links'] if a['href'].endswith('&tab=sheet')
              and a['tid'] in ('char-sheet', 'char-edit')]
    check('ZA2-AC6 ZF5 each placed row has its &tab=sheet link (char-sheet)', len(sheets) == 2, links)
    check('ZA2-AC6 ZF5 ... and it reads "Sheet"', sheets and all(a['text'] == 'Sheet' for a in sheets), sheets)
    builder = [a for r in links if r['kind'] == 'unplaced' for a in r['links'] if a['href'].startswith('/builder/?character=')]
    check('ZA2-AC6 ZF5 the builder link of a character not yet in a game keeps "Edit"', builder and all(a['text'] == 'Edit' for a in builder),
          builder)
    ctx.close()


# ------------------------------------------------------------------ ZA3-AC2 the tour card
def t_tour_card(browser, base):
    # ZF8-AC2: the tour is the first card only for someone with no game and no crawler; ZF8-AC3 otherwise a row
    ctx, p, outside = open_at(browser, base, TH.GM_ME, FRONT, 'z3-2-row')
    row = p.evaluate("""() => { let e = document.querySelector('[data-testid=front-tour]'); if (!e) return null;
        if (!e.matches('a[href]')) e = e.querySelector('a[href]') || e;
        return { n: document.querySelectorAll('[data-testid=front-tour]').length, href: e.getAttribute('href'), text: e.textContent.trim() }; }""")
    check('ZA3-AC2 ZF8-AC3 with games, front-tour is one row "Take the tour" to /tour/',
          bool(row) and row['n'] == 1 and row['href'] == '/tour/' and row['text'].startswith('Take the tour'), row)
    ctx.close()
    ctx, p, outside = open_at(browser, base, TH.EMPTY_ME, FRONT, 'z3-2')
    st = p.evaluate("""() => { const a = document.querySelector('[data-testid=front-tour]'); if (!a) return null;
        const c = a.closest('section, .card');
        return { text: a.textContent.trim(), href: a.getAttribute('href'),
                 head: c ? [...c.querySelectorAll('h1, h2, h3, h4')].map((h) => h.textContent.trim()) : [],
                 paras: c ? [...c.querySelectorAll('p')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()) : [] }; }""")
    check('ZA3-AC2 ZF3 the tour card\'s heading reads "New here?"', bool(st) and st['head'] == ['New here?'], st)
    check('ZA3-AC2 ZF3 it has one line: "' + TOUR_LINE + '"', bool(st) and st['paras'] == [TOUR_LINE], st)
    check('ZA3-AC2 ZF3 front-tour reads "Take the tour" and goes to /tour/', bool(st) and st['text'] == 'Take the tour' and st['href'] == '/tour/', st)
    ctx.close()


# ------------------------------------------------------------------ ZA3-AC3 Continue
CONT = """() => { const c = document.querySelector('[data-testid=front-continue]');  // ZF8-AC1
    const shown = !!c && c.getClientRects().length > 0;
    if (!shown) return { shown: false };
    const top = c.getBoundingClientRect().top;
    const others = ['front-tour', 'front-play', 'front-run'].map((t) => document.querySelector(`[data-testid=${t}]`)).filter((e) => e && e.getClientRects().length)
        .map((e) => (e.closest('section, .card') || e).getBoundingClientRect().top);
    return { shown: true, text: c.innerText, links: [...c.querySelectorAll('a[href]')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent.trim() })),
             atTop: others.every((t) => top < t), made: [...c.querySelectorAll('img, b')].filter((e) => e.textContent === 'Bold' || e.getAttribute('src') === 'x').length,
             pwned: !!window.__pwned }; }"""


def t_continue(browser, base):
    # ZF8-AC1 replaces the single link of ZA3-AC3: the cards follow /api/me; dccParty.last only chooses between games.
    # GM_ME runs ID1 and plays ID2 (no crawler placed, so ID2's card says "Play in"); PLAYER_ME plays ID1.
    gm_want = ((f'/b/{ID1}', 'Thursday Crawl'), (f'/p/{ID2}', 'Second Floor Gang'))
    pl_want = ((f'/p/{ID1}', 'Thursday Crawl'),)
    cases = [
        ('gm, the caller runs it', TH.GM_ME, json.dumps({'id': ID1, 'as': 'gm'}), gm_want),
        ('play, the caller plays in it', TH.GM_ME, json.dumps({'id': ID2, 'as': 'play'}), gm_want),
        ('play, a player', TH.PLAYER_ME, json.dumps({'as': 'play', 'id': ID1}), pl_want),
        ('gm, but the caller is only a player in it', TH.GM_ME, json.dumps({'id': ID2, 'as': 'gm'}), gm_want),
        ('gm, a player', TH.PLAYER_ME, json.dumps({'id': ID1, 'as': 'gm'}), pl_want),
        ('an id not in /api/me', TH.GM_ME, json.dumps({'id': ID3, 'as': 'play'}), gm_want),
        ('no key', TH.GM_ME, None, gm_want),
        ('malformed: not JSON', TH.GM_ME, 'nope{', gm_want),
        ('malformed: a short id', TH.GM_ME, json.dumps({'id': 'abc', 'as': 'gm'}), gm_want),
        ('malformed: an upper-case id', TH.GM_ME, json.dumps({'id': ID1.upper().replace('1', 'A'), 'as': 'gm'}), gm_want),
        ('malformed: as is neither gm nor play', TH.GM_ME, json.dumps({'id': ID1, 'as': 'boss'}), gm_want),
        ('malformed: no as', TH.GM_ME, json.dumps({'id': ID1}), gm_want),
        ('malformed: an array', TH.GM_ME, json.dumps([ID1, 'gm']), gm_want),
        ('malformed: a path in the id', TH.GM_ME, json.dumps({'id': '../' + ID1, 'as': 'gm'}), gm_want),
    ]
    for label, me, last, want in cases:
        n0 = len(ERRORS)
        ctx, p, outside = open_at(browser, base, me, FRONT, f'z3-3 {label}', last=last if last is not None else None)
        st = p.evaluate(CONT)
        check(f'ZA3-AC3 ZF8-AC1 {label}: the card is shown, saying "Pick up where you left off"',
              st['shown'] and 'pick up where you left off' in st['text'].lower(), st)
        links = st.get('links', [])
        got = sorted(a['href'].split('?')[0] for a in links)
        check(f'ZA3-AC3 ZF4 ZF8-AC1 {label}: it links to exactly the caller\'s own games, built from their ids',
              got == sorted(h for h, _ in want), links)
        check(f'ZA3-AC3 ZF4 ZF8-AC1 {label}: it names them', st['shown'] and all(n in st['text'] for _, n in want), st)
        check(f'ZA3-AC3 ZF4 {label}: the card is at the top of the page', st.get('atTop'), st)
        errs = TH.errs_of(n0)
        check(f'ZA3-AC3 {label}: no page error', not errs, errs)
        ctx.close()
    ctx, p, outside = open_at(browser, base, TH.EMPTY_ME, FRONT, 'z3-3 nobody', last=json.dumps({'id': ID1, 'as': 'gm'}))
    st = p.evaluate(CONT)
    check('ZA3-AC3 ZF8-AC2 with no game, a kept dccParty.last makes no card', not st['shown'], st)
    ctx.close()
    # a party name holding markup shows as text
    ctx, p, outside = open_at(browser, base, TH.HOSTILE_ME, FRONT, 'z3-3 hostile', last=json.dumps({'id': ID3, 'as': 'play'}))
    st = p.evaluate(CONT)
    check('ZA3-AC3 ZF8-AC1 hostile: the card shows a name with markup as text', st['shown'] and TH.HOSTILE in st['text'], st)
    check('ZA3-AC3 hostile: no element is made from the name and nothing in it runs', st['shown'] and st['made'] == 0 and not st['pwned'], st)
    csp = p.evaluate('window.__csp')
    check('ZA3-AC3 hostile: zero securitypolicyviolation events', not csp, csp)
    ctx.close()
    ctx2, p2, resp, outside, api = TH.open_page(browser, base, TH.GM_ME, tag='z3-3 axe', path=FRONT, bypass_csp=True, idle=False)
    p2.evaluate('(v) => localStorage.setItem("dccParty.last", v)', json.dumps({'id': ID1, 'as': 'gm'}))
    p2.reload()
    p2.wait_for_load_state('networkidle')
    ready(p2, FRONT)
    v = TH.axe_run(p2)
    check('ZA3-AC3 axe-core reports no violations with the Continue card', not v, '; '.join(v)[:700])
    ctx2.close()


# ------------------------------------------------------------------ ZA3-AC7 the sign-in note
def t_signin(browser, base):
    for me, who in ((TH.GM_ME, 'GM'), (TH.GM_EMPTY_ME, 'GM with no games')):
        ctx, p, outside = open_at(browser, base, me, RUN, f'z3-7 {who}')
        n = p.locator('[data-testid=run-signin-note]')
        t = re.sub(r'\s+', ' ', n.first.inner_text()).strip().replace('’', "'") if n.count() else ''
        check(f'ZA3-AC7 ZF6 /run/ ({who}) shows run-signin-note with the spec text', n.count() == 1 and n.first.is_visible() and t == SIGNIN, t)
        ctx.close()


def main():
    print(f'# test_z_front.py site {SITE}', flush=True)
    srv, base = TH.serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZA1-AC1 home-link', t_home, browser, base)
            section('ZA1-AC4 ZA3-AC1 words', t_words, browser, base)
            section('ZA1-AC5 Elsewhere', t_elsewhere, browser, base)
            section('ZA2-AC1 run', t_run, browser, base)
            section('ZA2-AC2 join words', t_join_words, browser, base)
            section('ZA2-AC6 sheet link', t_sheet_link, browser, base)
            section('ZA3-AC2 tour card', t_tour_card, browser, base)
            section('ZA3-AC3 continue', t_continue, browser, base)
            section('ZA3-AC7 sign-in note', t_signin, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    errs = [e for e in ERRORS if 'Failed to load resource' not in e]
    check('Z zero uncaught page or console errors', not errs, '\n'.join(errs[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_z_front.json', 'w') as f:
        json.dump({'suite': 'test_z_front', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
