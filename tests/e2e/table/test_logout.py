#!/usr/bin/env python3
"""Browser tests for Workstream O, log out on the table (docs/SPEC.md "Workstream O"), on the table (`wrangler dev`, the
table test config with a test Access setup) and on the demo (`wrangler dev`, demo config).

Usage: node build.mjs && python3 tests/e2e/table/test_logout.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Writes reports/test_logout.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

Readings (the spec names no testid; listed in the report):
O-R1 The control has data-testid="logout" (the spec writes `logout`), is an <a>, href attribute exactly
     "/cdn-cgi/access/logout", no target attribute (same tab), visible text containing "log out" (any case).
O-R2 Pages: the table home /, /run/ and /play/ (U2-AC4: O1-AC1 gains them), the DM board /b/<id>, the party page /p/<id>,
     /library/ (the GM is signed in on all of them).
O-R3 Clicking: the test answers GET /cdn-cgi/access/logout itself (page.route), so nothing needs the network; the request
     must be made (the click navigates there). Storage is read on the page that results, which is the same origin.
O-R4 AC3 (lead decision, 11 Dec): keys starting `dccParty.` in localStorage and keys starting `dcc` in sessionStorage are
     removed; other localStorage keys (starting `dcc` or not) stay.
O-R5 The demo shows no `logout` testid, no link to /cdn-cgi/access/logout, and no link or button whose text is "log out".
"""
import sys, os, re, atexit
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
import zf_phone as F  # noqa: E402  (spec ZF: the phone menu)
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_logout')
check, section, T, S = R.check, R.section, V.T, R.S
GM = 'gm@example.test'
EMAILS = [GM]
HREF = '/cdn-cgi/access/logout'
LOGOUT_RE = re.compile(r'log\s*out', re.I)
LOCAL_GONE = ['dccParty.v1.invite.' + 'a' * 64, 'dccParty.v1.keep', 'dccParty.x']
LOCAL_STAY = ['dccRules.v1.owned.test', 'dccBuilder.draft', 'dcc', 'dccparty.lower', 'other.key']
SESSION_GONE = ['dccSession.one', 'dcc', 'dccParty.v1.tmp']
SESSION_STAY = ['other.session']


def logout_info(p):
    return p.evaluate("""() => { const l = [...document.querySelectorAll('[data-testid="logout"]')];
        return { n: l.length, tag: l[0] && l[0].tagName.toLowerCase(), href: l[0] && l[0].getAttribute('href'),
                 hasTarget: !!l[0] && l[0].hasAttribute('target'), text: l[0] ? l[0].textContent.trim() : '',
                 visible: !!l[0] && !!(l[0].offsetWidth || l[0].offsetHeight) }; }""")


def wait_logout(p):
    V.wait_for(lambda: V.shown(T(p, 'logout')), 15, page=p)


def pages_for(base, pid):
    return [('home', base + '/'), ('run', base + '/run/'), ('play', base + '/play/'), ('board', f'{base}/b/{pid}'), ('party', f'{base}/p/{pid}'), ('library', base + '/library/')]


def settle(p, url, ready=None):
    p.goto(url)
    p.wait_for_load_state('load')
    if ready:
        ready(p)
    p.wait_for_timeout(500)


# ------------------------------------------------------------------ table
def t_table_setup(b):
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
    if not check('O1 setup: the GM started a party on the table', m, h.url):
        raise RuntimeError('no party')
    S['tpid'] = m.group(1)
    h.close()


def t_table_link(b):
    base, pid, G = S['tbase'], S['tpid'], S['tG']
    for name, url in pages_for(base, pid):
        p = G.new_page()
        settle(p, url, wait_logout)
        i = logout_info(p)
        check(f'O1-AC1 {name}: exactly one logout control is shown', i['n'] == 1 and i['visible'], i)
        check(f'O1-AC1 {name}: it is an <a> with href "{HREF}"', i['tag'] == 'a' and i['href'] == HREF, i)
        check(f'O1-AC1 {name}: it opens in the same tab (no target)', i['n'] == 1 and not i['hasTarget'], i)
        check(f'O1-AC1 {name}: its text says log out', bool(LOGOUT_RE.search(i['text'] or '')), i['text'])
        check(f'O1-AC4 {name}: the control is at least 44 px tall', V.height_of(T(p, 'logout')) >= 43.5, V.height_of(T(p, 'logout')))
        p.close()


def t_table_click(b):
    base, pid, G = S['tbase'], S['tpid'], S['tG']
    for name, url in pages_for(base, pid):
        p = G.new_page()
        hits = []

        def answer(r):  # one parameter: Playwright passes (route, request) when a handler takes two
            hits.append(r.request.url)
            r.fulfill(status=200, content_type='text/html', body='<!doctype html><title>signed out</title><p>signed out</p>')
        p.route('**' + HREF + '*', answer)
        settle(p, url, wait_logout)
        if not V.shown(T(p, 'logout')):
            check(f'O1-AC3 {name}: logout is there to click', False, 'not shown')
            p.close()
            continue
        p.evaluate("""([lg, ls, sg, ss]) => { localStorage.clear(); sessionStorage.clear();
            for (const k of [...lg, ...ls]) localStorage.setItem(k, 'v-' + k);
            for (const k of [...sg, ...ss]) sessionStorage.setItem(k, 'v-' + k); }""", [LOCAL_GONE, LOCAL_STAY, SESSION_GONE, SESSION_STAY])
        try:
            with p.expect_navigation(timeout=10000):
                T(p, 'logout').first.click(timeout=10000)
        except Exception as e:  # noqa: BLE001
            check(f'O1-AC1 {name}: clicking logout navigates', False, str(e).splitlines()[0])
        p.wait_for_timeout(300)
        check(f'O1-AC1 {name}: clicking asks for {HREF} (same tab)', len(hits) >= 1 and urlpath(p.url) == HREF, (hits, p.url))
        st = V.storage(p)
        left_local = sorted(k[6:] for k in st if k.startswith('local:'))
        left_sess = sorted(k[8:] for k in st if k.startswith('session:'))
        check(f'O1-AC3 {name}: every localStorage key starting dccParty. is removed', not [k for k in left_local if k.startswith('dccParty.')], left_local)
        check(f'O1-AC3 {name}: every sessionStorage key starting dcc is removed', not [k for k in left_sess if k.startswith('dcc')], left_sess)
        check(f'O1-AC3 {name}: other localStorage keys stay (dcc* and others)', all(k in left_local for k in LOCAL_STAY), left_local)
        check(f'O1-AC3 {name}: other sessionStorage keys stay', all(k in left_sess for k in SESSION_STAY), left_sess)
        p.close()


def urlpath(u):
    return re.sub(r'^https?://[^/]+', '', u).split('?')[0]


def t_table_quality(b):
    base, pid, tok = S['tbase'], S['tpid'], S['tokens']
    for scheme in V.SCHEMES:
        for vp in V.VIEWPORTS:
            G = V.new_ctx(R, b, base, f'table-quality {scheme} {vp[0]}', vp=vp, scheme=scheme, token=tok[GM])
            for name, url in pages_for(base, pid):
                tag = f'{name} {scheme} {vp[0]}px'
                p = G.new_page()
                settle(p, url, wait_logout)
                F.open_menu(p)  # ZF3-AC1, ZF4: under 600 px Log out is behind header-menu
                check(f'O1-AC4 {tag}: logout is visible', V.shown(T(p, 'logout')), None)
                check(f'O1-AC4 {tag}: logout is at least 44 px tall', V.height_of(T(p, 'logout')) >= 43.5, V.height_of(T(p, 'logout')))
                ok, sw = V.no_sideways(p)
                check(f'O1-AC4 {tag}: no sideways scroll', ok, sw)
                v = V.axe(p)
                check(f'O1-AC4 {tag}: axe clean', not v, '; '.join(v)[:500])
                p.close()
            G.close()


# ------------------------------------------------------------------ demo
def t_demo(b):
    base = S['dbase']
    A = V.new_ctx(R, b, base, 'demo')
    p = A.new_page()
    p.goto(base + '/tracker/')
    T(p, 'party-start').first.wait_for(timeout=15000)
    T(p, 'party-start').first.click()
    p.wait_for_url(re.compile(r'/p/' + V.ID_RE), timeout=15000)
    pid = re.search(r'/p/(' + V.ID_RE + ')', p.url).group(1)
    T(p, 'party-links').first.wait_for(timeout=15000)
    p.close()
    for name, url in [('home', base + '/'), ('tracker', base + '/tracker/'), ('party', f'{base}/p/{pid}'), ('board', f'{base}/b/{pid}')]:
        q = A.new_page()
        settle(q, url)
        n = q.evaluate("""([href, re]) => { const rx = new RegExp(re, 'i');
            return { tid: document.querySelectorAll('[data-testid="logout"]').length,
                     link: document.querySelectorAll('a[href*="cdn-cgi/access/logout"]').length,
                     text: [...document.querySelectorAll('a, button, [role=button], [role=link]')].filter(e => rx.test(e.textContent)).length }; }""",
                       [HREF, r'log\s*out'])
        check(f'O1-AC2 demo {name}: no logout control (testid, link to {HREF}, or log out text)', n == {'tid': 0, 'link': 0, 'text': 0}, n)
        q.close()
    A.close()


def run(pw, kind):
    srv = V.Server(kind, emails=EMAILS, gm=GM, tag=f'logout-{kind}')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check(f'O1 wrangler dev starts ({kind} config)', False, e)
        srv.cleanup()
        return
    b = pw.chromium.launch()
    try:
        if kind == 'demo':
            S['dbase'] = srv.base
            section('O1-AC2 demo has no logout', t_demo, b)
        else:
            S['tbase'], S['tokens'] = srv.base, srv.tokens
            section('O1 table setup', t_table_setup, b)
            if 'tpid' in S:
                section('O1-AC1 table logout link', t_table_link, b)
                section('O1-AC3 table logout click and storage', t_table_click, b)
                section('O1-AC4 table quality', t_table_quality, b)
    finally:
        b.close()
        srv.cleanup()


def main():
    print('# test_logout.py (SPEC Workstream O: log out)', flush=True)
    v8cov.reset()
    if not check('O1 dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    with sync_playwright() as pw:
        run(pw, 'table')
        run(pw, 'demo')
    R.final_checks('logout')
    R.finish()


if __name__ == '__main__':
    main()
