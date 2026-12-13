#!/usr/bin/env python3
"""Browser tests for SPEC Workstream X, X4-AC4 (DM half) and X4-AC6: the DM board's mob card shows a mob's `aiText` as
`mob-aitext`, labelled "Read aloud", when not empty; markup in it shows as text. This-device mode (the GM's own board on
the tracker page), as tests/e2e/combat/test_combat.py's Q2 checks. The player half (`enemy-aitext` on the Fight tab) is
in tests/e2e/party/test_x_player_aitext.py.

Usage: node build.mjs && python3 tests/e2e/combat/test_x_board_aitext.py [dist/tracker.html]
       python3 tests/e2e/combat/test_x_board_aitext.py --base-url http://127.0.0.1:8790/tracker/   (served mode)
Writes reports/test_x_board_aitext.json. Every check id starts with the AC id. Exit 1 if any check failed.

Written from docs/SPEC.md "Workstream X" before the code. The library is seeded into this device's store as
test_combat.py does; the aiText is added to each validated record (before X1 the store drops such rows, so the fight
cannot start and the checks fail). Invented monsters only: "Grout Crab", "Plain Newt", and a hostile name.
Readings: XM-R1 "labelled Read aloud": the words are in `mob-aitext`'s text, its parent's text or its aria-label.
          XM-R2 Mobs are lettered in encounter entry order (A Grout Crab, B Plain Newt, C the hostile one).
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
sys.path.insert(0, HERE)
sys.path.insert(0, ROOT + '/tests/support')
import test_combat as TC  # noqa: E402  (board helpers, this-device seed)
from playwright.sync_api import sync_playwright  # noqa: E402

T, shown, txt, ntxt = TC.T, TC.shown, TC.txt, TC.ntxt
REPORTS = ROOT + '/reports'
passed, failed = [], []
VW = ''
SAYS = 'A grout crab. It has seen worse than you. It has eaten worse than you.'
HOSTILE = TC.HOSTILE + '"><svg onload=window.__pwned=2>'
ID = {'crab': TC.rid('m_', 70), 'newt': TC.rid('m_', 71), 'bad': TC.rid('m_', 72), 'enc': TC.rid('e_', 73)}


def check(cid, cond, detail=''):
    cid = f'{cid} @{VW}' if VW else cid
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
        return None


def said(value, text, description=None):
    v = TC.validated('monsters', value)
    v['aiText'] = text
    if description is not None:
        v['description'] = description
    return v


def small(name):
    return TC.monster(name, size=2, level=1, slots=2, each=1, dr=(0, False), surprise=(0, False), evade=(8, False),
                      attacks=[TC.attack('Nip', 3, '1d4', 'Piercing')], resist=(), vuln=(), immune=())


def seed():
    mons = [(ID['crab'], said(small('Grout Crab'), SAYS, 'GM only: hates vinegar.')),
            (ID['newt'], TC.validated('monsters', small('Plain Newt'))),
            (ID['bad'], said(small('Nasty Newt'), HOSTILE))]
    encs = [(ID['enc'], TC.validated('encounters', TC.encounter('Grout Patrol', [(ID['crab'], 1), (ID['newt'], 1), (ID['bad'], 1)])))]
    return {'dcc.lib.monsters': json.dumps(TC.rows_of(mons, 50)), 'dcc.lib.encounters': json.dumps(TC.rows_of(encs, 55))}


SEED = seed()


def fresh(page):
    TC.reset(page)
    TC.import_codes(page, [TC.CODES['1'], TC.CODES['2']])
    page.evaluate("""(seed) => { for (const k of Object.keys(localStorage)) if (k.startsWith('dcc.lib.')) localStorage.removeItem(k);
        for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }""", SEED)
    page.reload()
    TC.wait_app(page)


def start(page):
    """Start the Grout Patrol fight; False when the board cannot (before X1 the store drops the aiText monsters)."""
    try:
        return TC.start_fight(page, encounter=ID['enc']) and TC.mob_row(page, 'C').count() == 1
    except Exception:  # noqa: BLE001
        return False


def ai(page):
    return T(page, 'mob-card').locator('[data-testid="mob-aitext"]')


def t_board(page):
    fresh(page)
    TC.open_board(page)
    ok = TC.wait_until(page, lambda: ID['enc'] in [v for v, _ in TC.options(T(page, 'combat-encounter'))], 5000)
    if not check('X4-AC4 the board takes monsters with aiText (the encounter is offered)', ok,
                 TC.options(T(page, 'combat-encounter')) if T(page, 'combat-encounter').count() else ntxt(TC.board(page))[:200]):
        return
    if not check('X4-AC4 X1-AC1 a fight starts from it (A, B, C: the store keeps the monsters with aiText)', start(page),
                 [ntxt(T(page, 'combat-error')), ntxt(TC.board(page))[:300]]):
        return
    TC.select_mob(page, 'A')
    raw = txt(ai(page))
    check('X4-AC4 the mob card shows the mob\'s aiText (mob-aitext)', shown(ai(page)) and SAYS in raw, raw)
    label = ai(page).first.evaluate('e => e.textContent + " " + (e.parentElement ? e.parentElement.textContent : "") + " " + (e.getAttribute("aria-label") || "")') if ai(page).count() else ''
    check('X4-AC4 XM-R1 it is labelled "Read aloud"', re.search(r'read aloud', label, re.I) is not None, label[:200])
    desc = T(page, 'mob-card').locator('[data-testid="mob-description"]')
    check('X4-AC4 the GM description stays separate (mob-description) and is not in mob-aitext',
          'hates vinegar' in txt(desc) and 'vinegar' not in raw, (txt(desc), raw))
    check('X4-AC4 one mob-aitext on the board: the selected mob\'s', T(page, 'mob-aitext').count() == 1, T(page, 'mob-aitext').count())
    TC.select_mob(page, 'B')
    check('X4-AC4 a mob with no aiText has no mob-aitext', ai(page).count() == 0 and T(page, 'mob-aitext').count() == 0, txt(ai(page)))
    TC.select_mob(page, 'C')
    raw = txt(ai(page))
    check('X4-AC6 markup in a mob aiText shows as text on the card', HOSTILE in raw, raw)
    check('X4-AC6 nothing injected by the card aiText', TC.injected(page) == 0 and page.evaluate('window.__pwned === undefined'),
          TC.injected(page))
    fam = ai(page).first.evaluate('e => getComputedStyle(e).fontFamily') if ai(page).count() else ''
    check('X4-AC6 mob-aitext uses the house type (Barlow or Bungee)', 'Barlow' in fam or 'Bungee' in fam, fam)
    check('X4-AC6 no sideways scroll with the card open', TC.no_hscroll(page))
    # a reinforcement from a monster with aiText carries it
    T(page, 'combat-reinforce').first.click()
    TC.choose(T(page, 'combat-monster'), ID['crab'])
    TC.fill(T(page, 'combat-count'), 1)
    T(page, 'combat-reinforce-btn').first.click()
    if TC.wait_until(page, lambda: TC.mob_row(page, 'D').count() == 1, TC.TIMEOUT):
        TC.select_mob(page, 'D')
        check('X4-AC4 X1-AC4 a reinforcement carries the monster aiText', SAYS in txt(ai(page)), txt(ai(page)))
    else:
        check('X4-AC4 a reinforcement (D) joins the fight', False, ntxt(TC.board(page))[:300])


def t_axe(browser, vp):
    for scheme in ('light', 'dark'):
        ctx = TC.new_ctx(browser, vp, scheme=scheme, tag=f'x-axe-{scheme}')
        p = ctx.new_page()
        try:
            p.goto(TC.URL)
            TC.wait_app(p)
            fresh(p)
            TC.open_board(p)
            if not start(p):
                check(f'X4-AC6 axe: a fight with aiText mobs starts ({scheme})', False)
                continue
            TC.select_mob(p, 'A')
            v = TC.run_axe(p)
            check(f'X4-AC6 axe: the board with mob-aitext ({scheme}) has no serious or critical violations', not v, '; '.join(v or [])[:700])
        finally:
            ctx.close()


def main():
    global VW
    print(f'# test_x_board_aitext.py {TC.URL}', flush=True)
    if not TC.SERVED and not os.path.exists(TC.PAGE):
        check('build: dist/tracker.html exists (node build.mjs)', False, TC.PAGE)
        return finish()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for vp in TC.VIEWPORTS:
            VW = str(vp[0])
            ctx = TC.new_ctx(browser, vp, tag='x-main')
            page = ctx.new_page()
            page.goto(TC.URL)
            TC.wait_app(page)
            section('X4-AC4 board', t_board, page)
            ctx.close()
            section('X4-AC6 axe', t_axe, browser, vp)
        browser.close()
    VW = ''
    check('X4-AC6 zero console errors', not TC.ERRORS, '\n'.join(TC.ERRORS[:10]))
    if TC.SERVED:
        check('X4-AC6 zero CSP violations', not TC.CSP_VIOLATIONS, TC.CSP_VIOLATIONS[:10])
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_x_board_aitext.json', 'w') as f:
        json.dump({'suite': 'test_x_board_aitext', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
