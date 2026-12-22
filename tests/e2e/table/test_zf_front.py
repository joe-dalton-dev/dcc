#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZF on the site pages: the front page (ZF8), /run/ and /play/ (ZF9), the words
(ZF10, AC-S3) and AC-S4, with GET /api/me and GET /api/characters answered from fixtures (the static harness of
tests/e2e/table/test_table_home.py, whose open_page, axe and error log this suite imports). Written from docs/SPEC.md
"Workstream ZF" and the pages as they were before it (commit 47838ec); nothing here reads the ZF build.

Usage: node build.mjs && python3 tests/e2e/table/test_zf_front.py [dist/site]
Writes reports/test_zf_front.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

As in test_table_home.py, the front page is /table/, /run/ is /table/run/ and /play/ is /table/play/ on this static
server; every context has localStorage dccRules.v1.owned = "1" (rules_gate, installed by test_table_home).

Readings (where the spec leaves a detail open):
ZFF1 "a gold button/link": its computed background-color is the palette's gold (#ffc929). "Outlined": anything else.
     "A black and gold card": its background is near black and its link is gold.
ZFF2 ZF8-AC2 the second card for a game with no placed crawler is the part of front-continue, other than
     front-resume-game, that says "Play in <game>" and links to /p/<that game's id> (any query).
ZFF3 ZF8-AC3 each front-* testid is the link or holds it; "title and one line": its text starts with the title and
     goes on. With games, the five rows are inside front-links. Without, front-tour is above the list, in its card.
ZFF4 ZF8-AC5 "share the same left and right edges": the brand, the h1, both cards, the list and (right edge) Log out.
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_table_home as TH  # noqa: E402  (static server harness, fixtures, open_page, axe_run, ERRORS)
from playwright.sync_api import sync_playwright  # noqa: E402

ROOT, REPORTS, SITE = TH.ROOT, TH.REPORTS, TH.SITE
FRONT, RUN, PLAY, JOIN = TH.FRONT, TH.RUN, TH.PLAY, '/join/'
ID1, ID2, ID3, ID4, ID5 = TH.ID1, TH.ID2, TH.ID3, '4' * 64, '5' * 64
ERRORS = TH.ERRORS
passed, failed = [], []
WIDTHS = (360, 390, 600, 900, 1200, 1680)
HEAD = 'Pick up where you left off'
ROWS = [('front-run', 'Games you run', '/run/'), ('front-play', 'Your characters', '/play/'),
        ('front-join', 'Join a game', '/join/'), ('front-library', 'DM library', '/library/'),
        ('front-tour', 'Take the tour', '/tour/')]


def party(pid, name, role):
    return {'id': pid, 'name': name, 'role': role, 'updated': '2031-01-01 12:00:00'}


def placed(pid, gname, cid, name, level, unspent=0):
    return {'partyId': pid, 'party': gname, 'crawlerId': cid, 'name': name, 'level': level, 'unspent': unspent}


def me(gm, *parties, email='someone@example.test'):
    return {'email': email, 'gm': gm, 'parties': list(parties)}


def chars(*rows, unplaced=(), open_=()):
    return {'unplaced': list(unplaced), 'placed': list(rows), 'open': list(open_)}


DM_PLAYS = me(True, party(ID1, 'Thursday Crawl', 'gm'), party(ID4, 'Friday Crawl', 'gm'),
              party(ID2, 'Second Floor Gang', 'player'), party(ID5, 'Open Floor', 'player'), email='dm@example.test')
PLAYER = me(False, party(ID2, 'Second Floor Gang', 'player'), party(ID5, 'Open Floor', 'player'))
MEMBER = me(False, party(ID1, 'Thursday Crawl', 'player'))
TWO = chars(placed(ID2, 'Second Floor Gang', 'c1', 'Pat Longfellow', 3), placed(ID5, 'Open Floor', 'c2', 'Quinn Vale', 1))
NONE = chars()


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


def open_at(browser, base, who, path=FRONT, cs=None, last=None, vp=(1200, 900), tag='zf', answers=None, **kw):
    ctx, p, resp, outside, api = TH.open_page(browser, base, who, vp, kw.pop('scheme', 'light'), tag, path=path,
                                              chars=cs or NONE, answers=answers, **kw)
    if last is not None:
        p.evaluate('(v) => localStorage.setItem("dccParty.last", v)', last)
        p.reload()
        p.wait_for_load_state('networkidle')
    try:
        p.wait_for_function('() => !/loading/i.test(document.body.innerText)', timeout=4000)
    except Exception:  # noqa: BLE001
        pass
    p.wait_for_timeout(200)
    return ctx, p, outside


STATE = """() => {
  const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const fold = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height }; };
  const link = (a) => ({ href: a.getAttribute('href'), text: fold(a.innerText), bg: getComputedStyle(a).backgroundColor, h: a.getBoundingClientRect().height });
  const card = (e) => ({ text: fold(e.innerText), bg: getComputedStyle(e).backgroundColor, box: box(e),
    links: [...e.querySelectorAll('a[href]')].filter(shown).map(link) });
  const one = (t) => [...document.querySelectorAll(`[data-testid="${t}"]`)].filter(shown)[0];
  const cont = one('front-continue');
  const rows = {};
  for (const t of ['front-run', 'front-play', 'front-join', 'front-library', 'front-tour']) {
    const all = [...document.querySelectorAll(`[data-testid="${t}"]`)].filter(shown); const e = all[0];
    if (!e) continue;
    const a = e.matches('a[href]') ? e : e.querySelector('a[href]');
    const list = e.closest('[data-testid="front-links"]');
    rows[t] = { n: all.length, inList: !!list, href: a && a.getAttribute('href'), text: fold((a && a.contains(e) ? a : e).innerText),
      h: (a || e).getBoundingClientRect().height, box: box(e), bg: a && getComputedStyle(a).backgroundColor };
  }
  let c = null;
  if (cont) {
    const game = one('front-resume-game'), crawler = one('front-resume-crawler');
    c = { head: [...cont.querySelectorAll('h1, h2, h3')].map((h) => fold(h.textContent)), box: box(cont), ...card(cont),
          game: game ? card(game) : null, crawler: crawler ? card(crawler) : null };
  }
  const links = one('front-links');
  return { cont: c, rows, list: links ? box(links) : null,
    hrefs: [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
    made: document.querySelectorAll('main img, main b').length, pwned: !!window.__pwned, csp: window.__csp,
    text: document.body.innerText };
}"""


def rgb(s):
    n = [float(x) for x in re.findall(r'[\d.]+', s or '')]
    return n[:3] if len(n) >= 3 and (len(n) < 4 or n[3] > 0) else None


def gold(s):
    c = rgb(s)
    return bool(c) and abs(c[0] - 255) <= 6 and abs(c[1] - 201) <= 6 and abs(c[2] - 41) <= 6


def black(s):
    c = rgb(s)
    return bool(c) and max(c) <= 48


def link_to(card, href):
    return next((a for a in (card or {}).get('links', []) if a['href'] == href), None)


def resume_game(tag, st, pid, name):
    g = st['cont'] and st['cont']['game']
    a = link_to(g, f'/b/{pid}')
    check(f'ZF8-AC1 {tag}: front-resume-game is "{name}" with "You run this game."',
          g and name in g['text'] and 'You run this game.' in g['text'], g and g['text'])
    check(f'ZF8-AC1 {tag}: its link "Open the DM board" goes to /b/<id>', a and a['text'] == 'Open the DM board', g and g['links'])
    check(f'ZF8-AC1 ZFF1 {tag}: the card is black and its link gold, 44 px tall',
          g and black(g['bg']) and a and gold(a['bg']) and a['h'] >= 43.5, (g and g['bg'], a))


def resume_crawler(tag, st, pid, gname, name, level):
    c = st['cont'] and st['cont']['crawler']
    first = name.split()[0]
    a = link_to(c, f'/p/{pid}?crawler=mine')
    check(f'ZF8-AC1 {tag}: front-resume-crawler is "{name}", "Level {level} crawler in {gname}."',
          c and name in c['text'] and f'Level {level} crawler in {gname}.' in c['text'], c and c['text'])
    check(f'ZF8-AC1 {tag}: its link "Play {first}" goes to /p/<id>?crawler=mine', a and a['text'] == f'Play {first}', c and c['links'])
    check(f'ZF8-AC1 ZFF1 {tag}: the card is black and its link gold, 44 px tall',
          c and black(c['bg']) and a and gold(a['bg']) and a['h'] >= 43.5, (c and c['bg'], a))


def play_in(tag, st, pid, gname):
    c = st['cont']
    hit = c and [a for a in c['links'] if (a['href'] or '').split('?')[0] == f'/p/{pid}']
    check(f'ZF8-AC2 ZFF2 {tag}: the second card says "Play in {gname}" and links to /p/<id>',
          c and f'Play in {gname}' in c['text'] and hit and gold(hit[0]['bg']), c and (c['text'], c['links']))


def first_thing(tag, st):
    c = st['cont']
    if not check(f'ZF8-AC1 {tag}: front-continue is shown, headed "{HEAD}"', c and c['head'][:1] == [HEAD], c and c['head']):
        return
    others = [r['box']['top'] for r in st['rows'].values()] + ([st['list']['top']] if st['list'] else [])
    check(f'ZF8-AC1 {tag}: it is the first thing on the page, above every row', others and c['box']['top'] < min(others), (c['box'], others))


def rows_are(tag, st, want, tour_first=False):
    for tid, title, href in ROWS:
        r = st['rows'].get(tid)
        if tid not in want:
            check(f'ZF8-AC3 {tag}: no {tid}', r is None, r)
            continue
        check(f'ZF8-AC3 ZFF3 {tag}: {tid} "{title}" goes to {href}, once',
              r and r['n'] == 1 and r['href'] == href and title in r['text'], r)
        if tid == 'front-tour' and tour_first:
            continue
        check(f'ZF8-AC3 ZFF3 {tag}: {tid} is a row of front-links with a title and a line',
              r and r['inList'] and r['text'].startswith(title) and len(r['text']) >= len(title) + 8, r)
        check(f'ZF8-AC3 {tag}: {tid} is not gold, and at least 44 px tall', r and not gold(r['bg']) and r['h'] >= 43.5, r)


ALL = [t for t, _, _ in ROWS]
PLAYER_ROWS = ['front-play', 'front-join', 'front-tour']


# ------------------------------------------------------------------ ZF8-AC1 to AC3
def t_who(browser, base):
    def last(pid, how):
        return json.dumps({'id': pid, 'as': how})
    cases = [
        ('a DM who plays, never used before', None, (ID1, 'Thursday Crawl'), (ID2, 'Second Floor Gang', 'Pat Longfellow', 3)),
        ('dccParty.last gm Friday', last(ID4, 'gm'), (ID4, 'Friday Crawl'), (ID2, 'Second Floor Gang', 'Pat Longfellow', 3)),
        ('dccParty.last play Open Floor', last(ID5, 'play'), (ID1, 'Thursday Crawl'), (ID5, 'Open Floor', 'Quinn Vale', 1)),
        ('dccParty.last gm but only a player there', last(ID2, 'gm'), (ID1, 'Thursday Crawl'), (ID2, 'Second Floor Gang', 'Pat Longfellow', 3)),
        ('dccParty.last an unknown game', last(ID3, 'play'), (ID1, 'Thursday Crawl'), (ID2, 'Second Floor Gang', 'Pat Longfellow', 3)),
        ('dccParty.last malformed', 'nope{', (ID1, 'Thursday Crawl'), (ID2, 'Second Floor Gang', 'Pat Longfellow', 3)),
    ]
    for tag, lv, game, cr in cases:
        ctx, p, outside = open_at(browser, base, DM_PLAYS, cs=TWO, last=lv, tag=tag)
        st = p.evaluate(STATE)
        resume_game(tag, st, game[0], game[1])
        resume_crawler(tag, st, *cr)
        if lv is None:
            first_thing(tag, st)
            rows_are(tag, st, ALL)
            check('ZF8-AC1 one front-resume-game and one front-resume-crawler: at most two cards',
                  p.locator('[data-testid=front-resume-game]').count() == 1 and p.locator('[data-testid=front-resume-crawler]').count() == 1)
        ctx.close()

    ctx, p, outside = open_at(browser, base, PLAYER, cs=TWO, tag='player only')
    st = p.evaluate(STATE)
    first_thing('a player', st)
    check('ZF8-AC1 a player: no front-resume-game and no /b/ link', st['cont'] and not st['cont']['game']
          and not [h for h in st['hrefs'] if h.startswith('/b/')], st['hrefs'])
    resume_crawler('a player', st, ID2, 'Second Floor Gang', 'Pat Longfellow', 3)
    rows_are('a player', st, PLAYER_ROWS)
    ctx.close()

    for tag, who, pid, gname in (('a member without a placed crawler', MEMBER, ID1, 'Thursday Crawl'),
                                 ('a DM who plays with no crawler placed', DM_PLAYS, ID2, 'Second Floor Gang')):
        ctx, p, outside = open_at(browser, base, who, cs=NONE, tag=tag)
        st = p.evaluate(STATE)
        first_thing(tag, st)
        play_in(tag, st, pid, gname)
        ctx.close()

    runner = me(False, party(ID1, 'Thursday Crawl', 'gm'))
    ctx, p, outside = open_at(browser, base, runner, tag='runner')
    st = p.evaluate(STATE)
    resume_game('a runner not on the DM list', st, ID1, 'Thursday Crawl')
    check('ZF8-AC1 a runner with nothing played: one card only', st['cont'] and not st['cont']['crawler']
          and not [h for h in st['hrefs'] if h.startswith('/p/')], st['hrefs'])
    rows_are('a runner not on the DM list', st, ['front-run', 'front-play', 'front-join', 'front-tour'])
    ctx.close()

    for tag, who, want in (('a new user', me(False), PLAYER_ROWS), ('a DM with no games', me(True), ['front-play', 'front-join', 'front-library', 'front-tour', 'front-run'])):
        ctx, p, outside = open_at(browser, base, who, tag=tag)
        st = p.evaluate(STATE)
        check(f'ZF8-AC2 {tag}: front-continue is absent', not st['cont'] and HEAD not in st['text'], st['cont'])
        rows_are(tag, st, want, tour_first=True)
        t = st['rows'].get('front-tour')
        others = [r['box']['top'] for k, r in st['rows'].items() if k != 'front-tour']
        check(f'ZF8-AC2 {tag}: the tour is the first card, with the gold button', t and gold(t['bg']) and not t['inList']
              and others and t['box']['top'] < min(others), (t, others))
        ctx.close()


# ------------------------------------------------------------------ ZF8-AC4 failures
def t_fail(browser, base):
    for tag, answer in (('characters 500', (500, '{"error":"x"}')), ('characters unreachable', 'abort'), ('characters pending', 'hold')):
        n0 = len(ERRORS)
        ctx, p, outside = open_at(browser, base, DM_PLAYS, cs=TWO, answers={'GET /api/characters': answer}, tag=tag, idle=answer != 'hold')
        if answer == 'hold':  # a slow answer: the cards wait 3 seconds at most
            p.locator('[data-testid=front-resume-game]').wait_for(timeout=6000)
        st = p.evaluate(STATE)
        resume_game(tag, st, ID1, 'Thursday Crawl')
        rows_are(tag, st, ALL)
        check(f'ZF8-AC4 {tag}: the rest of the page works, with no crawler made up', 'crawler in' not in st['text'], st['text'][:200])
        errs = [e for e in TH.errs_of(n0) if 'net::' not in e]
        check(f'ZF8-AC4 {tag}: no page error', not errs, errs)
        ctx.close()
    n0 = len(ERRORS)
    ctx, p, outside = open_at(browser, base, DM_PLAYS, cs=TWO, answers={'GET /api/me': (500, '{"error":"config"}')}, tag='me 500')
    st = p.evaluate(STATE)
    check('ZF8-AC4 /api/me fails: today\'s error line shows', 'could not be loaded' in st['text'], st['text'][:300])
    for tid, href in (('front-play', '/play/'), ('front-join', '/join/'), ('front-tour', '/tour/')):
        r = st['rows'].get(tid)
        check(f'ZF8-AC4 /api/me fails: {tid} is there (it needs no answer)', r and r['href'] == href, r)
    check('ZF8-AC4 /api/me fails: no front-run, front-library or front-continue',
          not st['cont'] and 'front-run' not in st['rows'] and 'front-library' not in st['rows'], st['rows'].keys())
    errs = [e for e in TH.errs_of(n0) if 'net::' not in e]
    check('ZF8-AC4 /api/me fails: no page error', not errs, errs)
    ctx.close()


# ------------------------------------------------------------------ hostile names, bad ids
def t_hostile(browser, base):
    who = me(False, party(ID1, TH.HOSTILE, 'gm'), party(ID3, TH.HOSTILE, 'player'))
    ctx, p, outside = open_at(browser, base, who, cs=chars(placed(ID3, TH.HOSTILE, 'c1', TH.HOSTILE, 2)), tag='hostile')
    st = p.evaluate(STATE)
    c = st['cont']
    check('ZF8-AC1 a game name holding markup is shown as text on its card', c and c['game'] and TH.HOSTILE in c['game']['text'], c and c['game'])
    check('ZF8-AC1 a crawler and game name holding markup are shown as text', c and c['crawler'] and c['crawler']['text'].count(TH.HOSTILE) >= 2,
          c and c['crawler'])
    check('ZF8-AC1 nothing is made from a name and nothing in it runs', st['made'] == 0 and not st['pwned'] and not st['csp'], st['csp'])
    ctx.close()
    bad = ['abc', 'javascript:alert(1)', '../' + ID1, 'A' * 64, ID1 + '/x', '"><img src=x>']
    who = me(False, *[party(b, f'Bad {i}', 'gm' if i % 2 else 'player') for i, b in enumerate(bad)])
    n0 = len(ERRORS)
    ctx, p, outside = open_at(browser, base, who, cs=chars(*[placed(b, 'Bad', f'c{i}', 'Nobody Atall', 1) for i, b in enumerate(bad)]),
                              last=json.dumps({'id': 'javascript:alert(1)', 'as': 'gm'}), tag='bad ids')
    st = p.evaluate(STATE)
    games = [h for h in st['hrefs'] if h.startswith(('/b/', '/p/')) or 'javascript' in h.lower()]
    check('ZF8-AC1 a bad id never becomes a link', not games, games)
    errs = TH.errs_of(n0)
    check('ZF8-AC1 bad ids: no page error', not errs, errs)
    ctx.close()


# ------------------------------------------------------------------ ZF8-AC5 layout, ZF9 edges
EDGES = """() => { const shown = (e) => !!e && e.getClientRects().length > 0;
  const b = (sel) => [...document.querySelectorAll(sel)].filter(shown).map((e) => { const r = e.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; });
  const h = document.querySelector('header');
  return { header: h.getBoundingClientRect().height, brand: b('[data-testid=brand]')[0], who: b('[data-testid=table-who]')[0],
    out: b('[data-testid=logout]')[0], h1: b('header h1, h1')[0], cards: b('[data-testid=front-resume-game], [data-testid=front-resume-crawler]'),
    list: b('[data-testid=front-links]')[0], heads: b('main h2'), sections: b('main > .tiles > *, main > section'),
    rows: b('[data-testid=front-run], [data-testid=front-play], [data-testid=front-join], [data-testid=front-library], [data-testid=front-tour]') }; }"""


def mid(x):
    return (x['top'] + x['bottom']) / 2


def t_layout(browser, base):
    for w in (900, 1200):
        ctx, p, outside = open_at(browser, base, DM_PLAYS, cs=TWO, vp=(w, 900), tag=f'layout {w}')
        d = p.evaluate(EDGES)
        row = [d['brand'], d['who'], d['out']]
        check(f'ZF8-AC5 {w}px: brand, email and Log out are one header row', all(row)
              and max(x['top'] for x in row) < min(x['bottom'] for x in row), row)  # they overlap in height
        check(f'ZF8-AC5 {w}px: the h1 is below that row', d['h1'] and all(row) and d['h1']['top'] >= max(x['bottom'] for x in row) - 1, (d['h1'], row))
        cards = d['cards']
        check(f'ZF8-AC5 {w}px: the two cards are side by side', len(cards) == 2 and abs(cards[0]['top'] - cards[1]['top']) <= 1
              and cards[1]['left'] >= cards[0]['right'] - 1, cards)
        cols = {round(r['left']) for r in d['rows']}
        check(f'ZF8-AC5 {w}px: the list is in two columns', len(d['rows']) == 5 and len(cols) == 2, d['rows'])
        if len(cards) == 2 and d['list'] and d['brand'] and d['h1'] and d['out']:
            left, right = cards[0]['left'], cards[1]['right']
            lefts = {'brand': d['brand']['left'], 'h1': d['h1']['left'], 'list': d['list']['left'],
                     'first row': min(r['left'] for r in d['rows'])}
            rights = {'Log out': d['out']['right'], 'list': d['list']['right'], 'last row': max(r['right'] for r in d['rows'])}
            check(f'ZF8-AC5 ZFF4 {w}px: header, headings, cards and list share the left edge', all(abs(v - left) <= 1 for v in lefts.values()), (left, lefts))
            check(f'ZF8-AC5 ZFF4 {w}px: ... and the right edge', all(abs(v - right) <= 1 for v in rights.values()), (right, rights))
        else:
            check(f'ZF8-AC5 ZFF4 {w}px: the cards, list and header are there to line up', False, d)
        ctx.close()
    for who, cs in ((DM_PLAYS, TWO), (PLAYER, TWO), (me(False), NONE)):
        for w in (360, 390):
            ctx, p, outside = open_at(browser, base, who, cs=cs, vp=(w, 800), tag=f'phone {w}')
            d = p.evaluate(EDGES)
            check(f'ZF8-AC5 {w}px ({who["email"]}, {len(who["parties"])} games): the header is at most 130 px tall', d['header'] <= 130.5, d['header'])
            ctx.close()


# ------------------------------------------------------------------ ZF9
GOLDS = """(sel) => [...document.querySelectorAll(sel)].map((row) => ({ kind: row.getAttribute('data-kind'), id: row.getAttribute('data-id'),
  gold: [...row.querySelectorAll('a, button')].filter((e) => e.getClientRects().length).filter((e) => {
    const c = getComputedStyle(e).backgroundColor.match(/[\\d.]+/g).map(Number);
    return (c.length < 4 || c[3] > 0) && Math.abs(c[0] - 255) <= 6 && Math.abs(c[1] - 201) <= 6 && Math.abs(c[2] - 41) <= 6; })
    .map((e) => e.textContent.trim()) }))"""


def bg(p, sel):
    loc = p.locator(sel)
    return loc.first.evaluate('(e) => getComputedStyle(e).backgroundColor') if loc.count() else None


def t_gold(browser, base):
    ctx, p, outside = open_at(browser, base, DM_PLAYS, path=RUN, tag='zf9 run')
    rows = p.evaluate(GOLDS, 'li[data-testid=table-party]')
    check('ZF9-AC1 /run/: each game row has one gold button, "Open the DM board"', len(rows) == 2
          and all(r['gold'] == ['Open the DM board'] for r in rows), rows)
    for tid in ('table-new-party', 'table-library'):
        c = bg(p, f'[data-testid={tid}]')
        check(f'ZF9-AC1 /run/ with games: {tid} is outlined, not gold', c is not None and not gold(c), c)
    everything = p.evaluate(GOLDS, 'main')
    check('ZF9-AC1 /run/: no gold button other than the games\' own', everything and everything[0]['gold'] == ['Open the DM board'] * 2, everything)
    ctx.close()
    ctx, p, outside = open_at(browser, base, me(True), path=RUN, tag='zf9 run empty')
    c = bg(p, '[data-testid=table-new-party]')
    check('ZF9-AC1 /run/ with no games: New game is gold', c is not None and gold(c), c)
    c = bg(p, '[data-testid=table-library]')
    check('ZF9-AC1 /run/ with no games: Open the DM library is still outlined', c is not None and not gold(c), c)
    ctx.close()

    cs = chars(placed(ID2, 'Second Floor Gang', 'c1', 'Pat Longfellow', 3, 2), placed(ID5, 'Open Floor', 'c2', 'Quinn Vale', 1),
               unplaced=[{'id': 'u1', 'name': 'Rook Test', 'updated': '2031-01-01 12:00:00'},
                         {'id': 'u2', 'name': 'Busy Bee', 'updated': '2031-01-01 12:00:00', 'placing': ID5}],
               open_=[{'partyId': ID5, 'party': 'Open Floor'}])
    ctx, p, outside = open_at(browser, base, PLAYER, path=PLAY, cs=cs, tag='zf9 play')
    got = {r['id']: r['gold'] for r in p.evaluate(GOLDS, 'li[data-testid=char-row]')}
    want = {'c1': ['Play'], 'c2': ['Play'], 'u1': ['Use in a game'], 'u2': ['Finish joining']}
    for cid, w in want.items():
        check(f'ZF9-AC1 /play/: character {cid} has one gold button, "{w[0]}"', got.get(cid) == w, got)
    rows = p.evaluate(GOLDS, 'li[data-testid=table-party]')
    check('ZF9-AC1 /play/: each game played in has one gold button, "Play"', len(rows) == 2 and all(r['gold'] == ['Play'] for r in rows), rows)
    for tid in ('table-builder', 'table-join-go', 'char-levelup'):
        c = bg(p, f'[data-testid={tid}]')
        check(f'ZF9-AC1 /play/: {tid} is outlined, not gold', c is not None and not gold(c), c)
    p.locator('li[data-id=u1] [data-testid=char-use]').click()
    p.wait_for_timeout(200)
    r = p.evaluate(GOLDS, 'li[data-id=u1]')
    check('ZF9-AC1 /play/: with "Use in a game" opened the row still has at most one gold button', r and len(r[0]['gold']) <= 1, r)
    ctx.close()
    for path, who, name in ((RUN, DM_PLAYS, '/run/'), (PLAY, PLAYER, '/play/')):
        for w in (900, 1200):
            ctx, p, outside = open_at(browser, base, who, path=path, cs=cs if path == PLAY else NONE, vp=(w, 900), tag=f'zf9 edges {w}')
            d = p.evaluate(EDGES)
            s = d['sections']
            ok = s and d['brand'] and d['out'] and d['h1']
            if ok:
                left, right = min(x['left'] for x in s), max(x['right'] for x in s)
                ok = (all(abs(v - left) <= 1 for v in (d['brand']['left'], d['h1']['left']))
                      and all(abs(x['left'] - left) <= 1 for x in s if x['right'] - x['left'] > (right - left) * 0.7)
                      and all(left - 1 <= x['left'] and x['right'] <= right + 1 for x in (d['who'], d['out'])))
            check(f'ZF9-AC1 {name} {w}px: the header and the cards share their left and right edges', ok, d)
            ctx.close()


# ------------------------------------------------------------------ ZF10, AC-S3
def t_words(browser, base):
    for answer, want in (((403, '{"error":"forbidden"}'), 'Only the DM can delete that game.'),
                         ((500, '{"error":"x"}'), 'The game could not be deleted. Nothing changed. Try again.'),
                         ('abort', 'The game could not be deleted. Nothing changed. Try again.')):
        ctx, p, outside = open_at(browser, base, DM_PLAYS, path=RUN, answers={f'DELETE /api/parties/{ID1}': answer}, tag='zf10')
        p.locator(f'li[data-party="{ID1}"] [data-testid=table-party-delete]').click()
        p.locator('[data-testid=party-delete-confirm]').click()
        msg = p.locator('[data-testid=table-msg]')
        try:
            p.wait_for_function("(w) => document.querySelector('[data-testid=table-msg]').textContent.trim() === w", arg=want, timeout=4000)
        except Exception:  # noqa: BLE001
            pass
        kind = answer if answer == 'abort' else answer[0]
        check(f'ZF10-AC1 delete answered {kind}: "{want}"', msg.first.inner_text().strip() == want, msg.first.inner_text())
        ctx.close()
    cs = chars(placed(ID2, 'Second Floor Gang', 'c1', 'Pat Longfellow', 3))
    for who, path, name in ((DM_PLAYS, FRONT, '/'), (PLAYER, FRONT, '/ (player)'), (me(False), FRONT, '/ (new)'), (DM_PLAYS, RUN, '/run/'),
                            (PLAYER, RUN, '/run/ (player)'), (me(True), RUN, '/run/ (empty)'), (PLAYER, PLAY, '/play/'), (me(False), PLAY, '/play/ (new)'),
                            (PLAYER, JOIN, '/join/')):
        ctx, p, outside = open_at(browser, base, who, path=path, cs=cs, tag=f'words {name}')
        t = p.inner_text('body')
        bad = re.findall(r'[^\n]*(?:\bGM\b|\b[Pp]art(?:y|ies)\b)[^\n]*', t)
        check(f'AC-S3 {name}: "DM" not "GM", and "game" not "party"', not bad, bad)
        ctx.close()


# ------------------------------------------------------------------ AC-S4
SMALL = """() => [...document.querySelectorAll('header a, header button, main a, main button, main input, main select')]
  .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[data-testid=fan-notice]'))
  .map((e) => ({ n: e.getAttribute('data-testid') || e.textContent.trim().slice(0, 30), h: Math.round(e.getBoundingClientRect().height) }))
  .filter((x) => x.h < 44)"""


def t_a11y(browser, base):
    cs = chars(placed(ID2, 'Second Floor Gang', 'c1', 'Pat Longfellow', 3))
    for who, path, name in ((DM_PLAYS, FRONT, '/'), (me(False), FRONT, '/ (new)'), (DM_PLAYS, RUN, '/run/'), (PLAYER, PLAY, '/play/')):
        ctx, p, outside = open_at(browser, base, who, path=path, cs=cs, tag=f'a11y {name}')
        for w in WIDTHS:
            p.set_viewport_size({'width': w, 'height': 900})
            p.wait_for_timeout(120)
            sw = TH.sideways(p)
            check(f'AC-S4 {name}: no sideways scroll at {w} px', sw[0] <= sw[1] + 1, sw)
            if w in (390, 1200):
                small = p.evaluate(SMALL)
                check(f'AC-S4 {name} {w}px: 44 px targets', not small, small)
        check(f'AC-S4 {name}: no CSP error', not p.evaluate('window.__csp'), p.evaluate('window.__csp'))
        ctx.close()
        for scheme in ('light', 'dark'):
            for vp in ((390, 800), (1200, 900)):
                ctx, p, outside = open_at(browser, base, who, path=path, cs=cs, vp=vp, scheme=scheme, bypass_csp=True, tag=f'axe {name}')
                v = TH.axe_run(p)
                check(f'AC-S4 {name}: axe clean at {vp[0]} px ({scheme})', not v, '; '.join(v)[:600])
                ctx.close()


def main():
    print(f'# test_zf_front.py site {SITE}', flush=True)
    srv, base = TH.serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZF8-AC1 ZF8-AC2 ZF8-AC3 who sees what', t_who, browser, base)
            section('ZF8-AC4 failures', t_fail, browser, base)
            section('ZF8-AC1 hostile', t_hostile, browser, base)
            section('ZF8-AC5 layout', t_layout, browser, base)
            section('ZF9-AC1 gold buttons', t_gold, browser, base)
            section('ZF10-AC1 AC-S3 words', t_words, browser, base)
            section('AC-S4 pages', t_a11y, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    errs = [e for e in ERRORS if 'Failed to load resource' not in e and 'net::' not in e]
    check('AC-S4 ZF zero uncaught page or console errors', not errs, '\n'.join(errs[:20]))
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_zf_front.json', 'w') as f:
        json.dump({'suite': 'test_zf_front', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
