#!/usr/bin/env python3
"""Browser tests for SPEC Workstream X on the claimed player's Fight tab: X4-AC4 (player half: a mob's `aiText` on the
Enemies list as `enemy-aitext`), X4-AC3 (an item's `aiText` on the Fight item sheet as `item-aitext`, labelled "System AI
says") and X4-AC6 (hostile aiText as text, axe, zero CSP violations). Two browser contexts against
`wrangler dev -c wrangler/demo.json`, set up like tests/e2e/party/test_player_fight.py (whose server and helpers it uses).

Usage: node build.mjs && python3 tests/e2e/party/test_x_player_aitext.py
Writes reports/test_x_player_aitext.json. Every check id starts with the AC id. Exit 1 if any check failed.

Written from docs/SPEC.md "Workstream X" before the code. The GM seeds a library with invented monsters ("Grout Crab"
with aiText, "Plain Newt" without, "Nasty Newt" with markup) and starts a fight from an encounter of the three; the
player claims Marcus and adds invented items by hand-built DIT1. codes. Readings:
XP-R1  `enemy-aitext` sits inside the `fight-enemy` row of its mob (or, if outside, it is matched by its text); a mob
       without aiText has none.
XP-R2  The Fight item sheet's `item-aitext` (or its container or aria-label) reads "System AI says".
XP-R3  The GM description of a monster never reaches the player's page (as Q2), aiText does.
"""
import sys, os, re, json, atexit, base64

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_party as TP  # noqa: E402  (the server, contexts and helpers of the live party suite)
from kit_fold import open_kit_add  # noqa: E402  (SPEC ZA5-AC3: the folded Add an item form)
from test_party import T, txt, wait_for, fill, tab, ID_RE  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'combat'))
import test_combat as TC  # noqa: E402  (seed helpers, start_fight, open_board)

ROOT = TP.ROOT
REPORTS = TP.REPORTS
passed, failed = [], []
S = TP.S
CRAB_SAYS = 'A grout crab. It has seen worse than you. It has eaten worse than you.'
HOSTILE = '<img src=x onerror=window.__pwned=1>"><svg onload=window.__pwned=2>'
GM_ONLY = 'GM only: hates vinegar.'
ID = {'crab': TC.rid('m_', 80), 'newt': TC.rid('m_', 81), 'bad': TC.rid('m_', 82), 'enc': TC.rid('e_', 83)}
MOP_SAYS = 'A mop. The dungeon thanks you for volunteering as janitor.'
MOP = {'v': 1, 'name': 'Grout Mop', 'kind': 'gear', 'tier': 'bronze', 'description': 'A mop.', 'aiText': MOP_SAYS}
NASTY = {'v': 1, 'name': 'Nasty Mop', 'kind': 'gear', 'tier': 'bronze', 'description': 'Also a mop.', 'aiText': HOSTILE}
PAIL = {'v': 1, 'name': 'Plain Pail', 'kind': 'gear', 'tier': 'bronze', 'description': 'A pail.'}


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
        return None


def dit(rec):
    return 'DIT1.' + base64.urlsafe_b64encode(json.dumps(rec).encode()).decode().rstrip('=')


def said(value, text, description=None):
    v = TC.validated('monsters', value)
    v['aiText'] = text
    if description is not None:
        v['description'] = description
    return v


def soft(name):
    return TC.monster(name, slots=10, each=1, dr=(0, False), surprise=(0, False), evade=(0, False), attacks=[], special=[],
                      resist=(), vuln=(), immune=())


def seed():
    mons = [(ID['crab'], said(soft('Grout Crab'), CRAB_SAYS, GM_ONLY)), (ID['newt'], TC.validated('monsters', soft('Plain Newt'))),
            (ID['bad'], said(soft('Nasty Newt'), HOSTILE))]
    encs = [(ID['enc'], TC.validated('encounters', TC.encounter('Grout Patrol', [(ID['crab'], 1), (ID['newt'], 1), (ID['bad'], 1)])))]
    return {'dcc.lib.monsters': json.dumps(TC.rows_of(mons, 20)), 'dcc.lib.encounters': json.dumps(TC.rows_of(encs, 30))}


def enemy(p, name):
    return p.locator('[data-testid="fight-enemy"]').filter(has_text=name)


def t_setup():
    base = S['base']
    A = TP.new_ctx('A')
    pA = A.new_page()
    pA.goto(base + '/tracker/')
    T(pA, 'party-start').first.wait_for(timeout=15000)
    T(pA, 'party-start').first.click()
    pA.wait_for_url(re.compile(r'/p/' + ID_RE), timeout=15000)
    T(pA, 'party-links').first.wait_for(timeout=15000)
    inv = wait_for(lambda: TP.link_of(pA, 'link-invite', 'join'), 10, page=pA)
    if not check('X setup: a demo party with an invite link', inv, inv):
        raise RuntimeError('no party')
    pA.evaluate("""(seed) => { for (const k of Object.keys(localStorage)) if (k.startsWith('dcc.lib.')) localStorage.removeItem(k);
        for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }""", seed())
    pA.reload()
    pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    B = TP.new_ctx('B', vp=(390, 800))
    pB = B.new_page()
    pB.goto(inv['url'])
    pB.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    TP.wait_for(lambda: T(pB, 'claim').count() == 3, 10, page=pB)
    b = TP.claim_button(pB, 'Marcus')
    b.wait_for(timeout=10000)
    b.click()
    wait_for(lambda: T(pB, 'tab-party').count() == 0, 10, page=pB)
    S['pA'], S['pB'] = pA, pB
    TP.synced(pA, pB)
    tab(pB, 'kit')
    for rec in (MOP, NASTY, PAIL):
        open_kit_add(pB)  # ZA5-AC3
        fill(T(pB, 'kit-add-code'), dit(rec))
        T(pB, 'kit-add-code-go').first.click()
        wait_for(lambda: pB.locator('[data-testid="kit-item"]').filter(has_text=rec['name']).count() > 0, 8, page=pB)
    have = [n for n in ('Grout Mop', 'Nasty Mop', 'Plain Pail') if pB.locator('[data-testid="kit-item"]').filter(has_text=n).count()]
    check('X4-AC3 X1-AC6 the party server takes items with aiText (itemAdd by code)', have == ['Grout Mop', 'Nasty Mop', 'Plain Pail'],
          (have, txt(T(pB, 'kit-msg'))))
    for name in have:
        r = pB.locator('[data-testid="kit-item"]').filter(has_text=name).first
        r.locator('[data-testid="kit-item-menu"]').first.click()
        r.locator('[data-testid="kit-item-hot"]').first.click()
    tab(pB, 'status')
    TP.synced(pA, pB)


def t_enemies():
    pA, pB = S['pA'], S['pB']
    TC.open_board(pA)
    ok = TC.wait_until(pA, lambda: ID['enc'] in [v for v, _ in TC.options(T(pA, 'combat-encounter'))], 5000)
    try:
        ok = ok and TC.start_fight(pA, encounter=ID['enc'])
    except Exception:  # noqa: BLE001
        ok = False
    if not check('X4-AC4 X1-AC1 the GM starts a fight with monsters that carry aiText', ok, TC.ntxt(TC.board(pA))[:300]):
        return
    TC.close_board(pA)
    tab(pB, 'status')
    wait_for(lambda: pB.locator('[data-testid="fight-enemy"]').count() == 3, 10, page=pB)
    crab = enemy(pB, 'Grout Crab')
    ai = crab.locator('[data-testid="enemy-aitext"]')
    check('X4-AC4 XP-R1 the player\'s Enemies list shows the mob aiText (enemy-aitext in its fight-enemy row)',
          ai.count() == 1 and CRAB_SAYS in txt(ai), txt(crab))
    check('X4-AC4 XP-R1 a mob without aiText has no enemy-aitext', enemy(pB, 'Plain Newt').locator('[data-testid="enemy-aitext"]').count() == 0,
          txt(enemy(pB, 'Plain Newt')))
    check('X4-AC4 enemy-aitext appears once per mob that has aiText (2 of 3)', pB.locator('[data-testid="enemy-aitext"]').count() == 2,
          pB.locator('[data-testid="enemy-aitext"]').count())
    bad = enemy(pB, 'Nasty Newt').locator('[data-testid="enemy-aitext"]')
    check('X4-AC6 markup in a mob aiText shows as text on the Enemies list', HOSTILE in txt(bad), txt(bad))
    check('X4-AC6 nothing injected on the player\'s page', pB.evaluate("""() => document.querySelectorAll('img[src="x"], svg[onload]').length
        + (window.__pwned === undefined ? 0 : 100)""") == 0)
    html = pB.evaluate('() => document.documentElement.outerHTML')
    check('X4-AC4 XP-R3 the GM description never reaches the player (aiText does)', 'hates vinegar' not in html and CRAB_SAYS in html)
    v = TP.axe(pB)
    check('X4-AC6 axe-core: the Fight tab with enemy-aitext has no violations', not v, '; '.join(v)[:700])


def t_item_sheet():
    pB = S['pB']
    tab(pB, 'status')
    hot = T(pB, 'fight-hot-item').filter(has_text='Grout Mop')
    if not check('X4-AC3 the Grout Mop is on the Fight tab Hotlist row', hot.count() > 0, T(pB, 'fight-hot-item').count()):
        return
    hot.first.click()
    sheet = T(pB, 'fight-item-sheet')
    sheet.first.wait_for(timeout=5000)
    ai = sheet.locator('[data-testid="item-aitext"]')
    check('X4-AC3 the Fight item sheet shows the item aiText (item-aitext)', ai.count() == 1 and MOP_SAYS in txt(ai), txt(sheet))
    label = ai.first.evaluate('e => e.textContent + " " + (e.parentElement ? e.parentElement.textContent : "") + " " + (e.getAttribute("aria-label") || "")') if ai.count() else ''
    check('X4-AC3 XP-R2 it is labelled "System AI says"', 'System AI says' in label, label[:200])
    v = TP.axe(pB)
    check('X4-AC6 axe-core: the item sheet with item-aitext has no violations', not v, '; '.join(v)[:700])
    pB.keyboard.press('Escape')
    wait_for(lambda: T(pB, 'fight-item-sheet').count() == 0, 5, page=pB)
    for name, has, text in (('Plain Pail', False, None), ('Nasty Mop', True, HOSTILE)):
        h = T(pB, 'fight-hot-item').filter(has_text=name)
        if not h.count():
            check(f'X4-AC3 {name} is on the Hotlist row', False)
            continue
        h.first.click()
        T(pB, 'fight-item-sheet').first.wait_for(timeout=5000)
        ai = T(pB, 'fight-item-sheet').locator('[data-testid="item-aitext"]')
        if has:
            check('X4-AC6 markup in an item aiText shows as text on the Fight item sheet', text in txt(ai), txt(ai))
        else:
            check('X4-AC3 an item with no aiText shows no item-aitext on its sheet', ai.count() == 0, txt(ai))
        pB.keyboard.press('Escape')
        wait_for(lambda: T(pB, 'fight-item-sheet').count() == 0, 5, page=pB)


def main():
    print('# test_x_player_aitext.py (SPEC X4-AC3, X4-AC4) against wrangler dev, demo config', flush=True)
    if not check('X dist/site is built (node build.mjs)', os.path.isfile(TP.SITE + '/tracker/index.html'), TP.SITE):
        return finish()
    server = TP.Server()
    server.log.close()
    server.log = open(REPORTS + '/x-player-aitext-wrangler.log', 'w')
    atexit.register(server.cleanup)
    try:
        server.start()
    except Exception as e:  # noqa: BLE001
        check('X wrangler dev starts with the demo config', False, e)
        server.cleanup()
        return finish()
    S['base'] = server.base
    try:
        with TP.sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('X setup', t_setup)
            if 'pB' in S:
                section('X4-AC4 enemies', t_enemies)
                section('X4-AC3 item sheet', t_item_sheet)
            S['browser'].close()
        check('X4-AC6 zero CSP violations during the whole run', not TP.CSP_VIOLATIONS, TP.CSP_VIOLATIONS[:10])
        check('X4-AC6 zero console errors and page errors', not TP.ERRORS, '\n'.join(TP.ERRORS[:20]))
    finally:
        server.cleanup()
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_x_player_aitext.json', 'w') as f:
        json.dump({'suite': 'test_x_player_aitext', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
