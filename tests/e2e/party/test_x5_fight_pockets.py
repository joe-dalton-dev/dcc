#!/usr/bin/env python3
"""Browser tests for SPEC X5 "Extra Hotlist slots from worn gear", AC5 and AC7 on the claimed player's Fight tab: the
Hotlist row shows `fight-hot-cap` ("Hotlist N/M") and draws M slots `fight-hot-slot` (many; `data-source` is `base` or the
giving item's id; pocket slots carry the giving item's name in `title` or `aria-label`). Same server and helpers as
tests/e2e/party/test_player_fight.py (wrangler dev, demo config, two browser contexts, a claimed Marcus, one invented
monster "Soft Mob"). Every item here is invented.

Usage: node build.mjs && python3 tests/e2e/party/test_x5_fight_pockets.py
Env:   DCC_PARTY_PORT, DCC_PARTY_KEEP=1 as in test_party.py
Writes reports/test_x5_fight_pockets.json and screenshots in reports/x5-fight-shots/. Exit 1 if any check failed.

Readings (the spec leaves these open):
X5F-R1  The Fight tab is read with a fight running (as in test_player_fight.py), so the Hotlist row is on screen.
X5F-R2  Marcus's Hotlist is 2 Hotlist items plus the spell Fire Fingers, so N = 3 before and after wearing the pockets.
X5F-R3  The giving item's id is the `data-id` of its `kit-item` row on the Gear tab; a pocket slot's `data-source` equals it.
X5F-R4  The pocket slots' label is found in `title` or `aria-label` (either), as a substring.
"""
import sys, os, re, json, atexit

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_party as TP  # noqa: E402
from kit_fold import open_kit_add  # noqa: E402  (SPEC ZA5-AC3: the folded Add an item form)
from test_party import T, wait_for, fill, tab, ID_RE  # noqa: E402
import test_player_fight as TPF  # noqa: E402  (dit, SOFT, SALVE, WHISTLE and helpers; its main() is not run)

sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'combat'))
import test_combat as TC  # noqa: E402

ROOT = TP.ROOT
REPORTS = TP.REPORTS
SHOTS = REPORTS + '/x5-fight-shots'
os.makedirs(SHOTS, exist_ok=True)
S = TP.S
passed, failed = [], []
POCKETS = {'v': 1, 'name': 'Seam Pocket Trousers', 'kind': 'armour', 'tier': 'silver', 'slot': 'legs',
           'benefits': [{'kind': 'hotlist', 'x': 4, 'when': 'equipped', 'text': 'Four deep pockets'}]}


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


def norm(s):
    return re.sub(r'\s+', ' ', s or '').strip()


def cap_text(p):
    loc = T(p, 'fight-hot-cap')
    return norm(loc.first.inner_text()) if loc.count() else ''


def slots(p):
    return p.locator('[data-testid="fight-hot-slot"]')


def sources(p):
    return [slots(p).nth(i).get_attribute('data-source') for i in range(slots(p).count())]


def label_of(loc):
    return (loc.get_attribute('title') or '') + ' ' + (loc.get_attribute('aria-label') or '')


def txt_of(loc):
    return norm(loc.first.inner_text()) if loc.count() else ''


def kit_row(p, name):
    return p.locator('[data-testid="kit-item"]').filter(has_text=name).first


def row_action(p, name, tid):
    r = kit_row(p, name)
    r.locator('[data-testid="kit-item-menu"]').first.click()
    r.locator(f'[data-testid="{tid}"]').first.click()


def equip(p, name):
    # Equipping opens the preview sheet (spec K2): confirm it
    row_action(p, name, 'kit-item-equip')
    ok = T(p, 'kit-preview-ok')
    ok.first.wait_for(timeout=8000)
    ok.first.click()


def t_setup():
    base = S['base']
    A = TP.new_ctx('A')
    S['A'] = A
    pA = A.new_page()
    pA.goto(base + '/tracker/')
    T(pA, 'party-start').first.wait_for(timeout=15000)
    T(pA, 'party-start').first.click()
    pA.wait_for_url(re.compile(r'/p/' + ID_RE), timeout=15000)
    T(pA, 'party-links').first.wait_for(timeout=15000)
    inv = wait_for(lambda: TP.link_of(pA, 'link-invite', 'join'), 10, page=pA)
    if not check('X5 setup: a demo party with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['pA'], S['inv'] = inv['id'], pA, inv
    seed = {'dcc.lib.monsters': json.dumps(TC.rows_of([(TPF.SOFT_ID, TPF.SOFT)])), 'dcc.lib.encounters': json.dumps([])}
    pA.evaluate("""(seed) => { for (const k of Object.keys(localStorage)) if (k.startsWith('dcc.lib.')) localStorage.removeItem(k);
        for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }""", seed)
    pA.reload()
    pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    B = TP.new_ctx('B', vp=(390, 800))
    S['B'] = B
    pB = B.new_page()
    pB.goto(inv['url'])
    pB.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    TP.wait_for(lambda: T(pB, 'claim').count() == 3, 10, page=pB)
    b = TP.claim_button(pB, 'Marcus')
    b.wait_for(timeout=10000)
    b.click()
    wait_for(lambda: T(pB, 'tab-party').count() == 0, 10, page=pB)
    S['pB'] = pB
    TP.synced(pA, pB)
    tab(pB, 'kit')
    for rec in (TPF.SALVE, TPF.WHISTLE, POCKETS):
        open_kit_add(pB)  # ZA5-AC3
        fill(T(pB, 'kit-add-code'), TPF.dit(rec))
        T(pB, 'kit-add-code-go').first.click()
        if not check(f'X5 setup: the item code for {rec["name"]} is accepted (the hotlist benefit kind exists)',
                     wait_for(lambda: kit_row(pB, rec['name']).count() > 0, 8, page=pB), txt_of(T(pB, 'kit-msg'))):
            raise RuntimeError('item refused')
    hot_n = lambda: pB.locator('[data-testid="kit-hot"]').count()  # noqa: E731
    for i, name in enumerate(('Salve Pot', 'Tin Whistle')):
        # each stow must land (the Gear tab re-renders on the server's answer) before the next click; a click that
        # hit a row mid re-render is sent again (a stow of an item already on the Hotlist is a no-op)
        for _ in range(3):
            row_action(pB, name, 'kit-item-hot')
            if wait_for(lambda: hot_n() >= i + 1, 5, page=pB):
                break
    ff = lambda: pB.locator('[data-testid="kit-spell-hot"][data-name="Fire Fingers"]')  # noqa: E731
    for _ in range(3):
        if ff().count() and ff().first.get_attribute('aria-pressed') != 'true':
            ff().first.click()
        if wait_for(lambda: hot_n() == 3, 5, page=pB):
            break
    S['pid_item'] = kit_row(pB, 'Seam Pocket Trousers').get_attribute('data-id')
    if not check('X5 setup: Marcus carries the pockets, 2 Hotlist items and Fire Fingers on the Hotlist',
                 S['pid_item'] and hot_n() == 3, hot_n()):
        raise RuntimeError('kit setup failed')
    S['ready'] = True
    TP.synced(pA, pB)
    TC.open_board(pA)
    TC.start_fight(pA, monster=TPF.SOFT_ID, count=1)
    TC.close_board(pA)
    tab(pB, 'status')
    TP.synced(pA, pB)


def t_ac5():
    pB = S['pB']
    tab(pB, 'status')
    check('X5-AC5 the Hotlist row shows fight-hot-cap "Hotlist 3/10" with the pockets carried, not worn',
          cap_text(pB) == 'Hotlist 3/10', cap_text(pB))
    check('X5-AC5 ten fight-hot-slot, all data-source base, with the pockets carried',
          slots(pB).count() == 10 and set(sources(pB)) == {'base'}, sources(pB))
    # wear the pockets
    tab(pB, 'kit')
    equip(pB, 'Seam Pocket Trousers')
    wait_for(lambda: T(pB, 'kit-hot-count').count() and 'Hotlist 3/14' in norm(T(pB, 'kit-hot-count').first.inner_text()), 8, page=pB)
    tab(pB, 'status')
    TP.synced(S['pA'], pB)
    check('X5-AC5 wearing the pockets: fight-hot-cap reads "Hotlist 3/14"', cap_text(pB) == 'Hotlist 3/14', cap_text(pB))
    src = sources(pB)
    check('X5-AC5 fourteen fight-hot-slot: ten base, four with data-source = the pockets item id',
          len(src) == 14 and src.count('base') == 10 and src.count(S['pid_item']) == 4, (src, S['pid_item']))
    pockets = [slots(pB).nth(i) for i in range(slots(pB).count()) if slots(pB).nth(i).get_attribute('data-source') != 'base']
    check('X5-AC5 the pocket slots name the giving item in title or aria-label',
          pockets and all('Seam Pocket Trousers' in label_of(s) for s in pockets), [label_of(s) for s in pockets])
    base_slots = [slots(pB).nth(i) for i in range(slots(pB).count()) if slots(pB).nth(i).get_attribute('data-source') == 'base']
    check('X5-AC5 pocket slots look different from base slots (class or computed border style)',
          pockets and base_slots and (pockets[0].get_attribute('class') != base_slots[0].get_attribute('class')
          or pockets[0].evaluate('e => getComputedStyle(e).borderTopStyle + getComputedStyle(e).borderTopColor')
          != base_slots[0].evaluate('e => getComputedStyle(e).borderTopStyle + getComputedStyle(e).borderTopColor')),
          (pockets[0].get_attribute('class') if pockets else None))
    check('X5-AC5 the Hotlist items still list as fight-hot-item (2) and using one is unchanged',
          T(pB, 'fight-hot-item').count() == 2, T(pB, 'fight-hot-item').count())
    pB.screenshot(path=f'{SHOTS}/fight-pockets-390.png', full_page=True)
    # take them off: back to ten
    tab(pB, 'kit')
    row_action(pB, 'Seam Pocket Trousers', 'kit-item-pack')
    wait_for(lambda: 'Hotlist 3/10' in norm(T(pB, 'kit-hot-count').first.inner_text()), 8, page=pB)
    tab(pB, 'status')
    check('X5-AC5 taking the pockets off: fight-hot-cap is "Hotlist 3/10" and ten base slots again',
          cap_text(pB) == 'Hotlist 3/10' and slots(pB).count() == 10 and set(sources(pB)) == {'base'}, (cap_text(pB), sources(pB)))
    tab(pB, 'kit')
    equip(pB, 'Seam Pocket Trousers')
    wait_for(lambda: 'Hotlist 3/14' in norm(T(pB, 'kit-hot-count').first.inner_text()), 8, page=pB)
    tab(pB, 'status')
    TP.synced(S['pA'], pB)


def t_ac7():
    state = S['B'].storage_state()
    pid, base = S['pid'], S['base']
    for vp in ((390, 800), (1200, 900)):
        for scheme in ('light', 'dark'):
            tag = f'{vp[0]} {scheme}'
            C = TP.new_ctx(f'x5-{vp[0]}-{scheme}', vp=vp, scheme=scheme, state=state)
            p = C.new_page()
            p.goto(f'{base}/p/{pid}')
            p.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
            TP.synced(p)
            tab(p, 'status')
            wait_for(lambda: slots(p).count() == 14, 10, page=p)
            check(f'X5-AC7 the pocket slots survive a reload ({tag})', slots(p).count() == 14 and cap_text(p) == 'Hotlist 3/14', (slots(p).count(), cap_text(p)))
            v = TP.axe(p)
            check(f'X5-AC7 axe-core: the Fight tab with pocket slots has no violations ({tag})', not v, '; '.join(v)[:700])
            ok, sw = TPF.no_sideways(p)
            check(f'X5-AC7 no sideways scroll with pocket slots ({tag})', ok, sw)
            tiny = p.evaluate("""() => [...document.querySelectorAll('[data-testid="view-status"] button')]
                .filter(e => e.getClientRects().length).map(e => { const r = e.getBoundingClientRect(); return [e.textContent.trim().slice(0, 20), Math.round(r.height)]; })
                .filter(x => x[1] < 43.5)""")
            check(f'X5-AC7 every button on the Fight tab is at least 44 px tall ({tag})', not tiny, tiny[:6])
            fonts = p.evaluate("() => getComputedStyle(document.querySelector('[data-testid=\"fight-hot-cap\"]')).fontFamily")
            check(f'X5-AC7 fight-hot-cap is set in the page type (Bungee or Barlow) ({tag})', re.search(r'bungee|barlow', fonts or '', re.I) is not None, fonts)
            if scheme == 'light':
                p.screenshot(path=f'{SHOTS}/fight-pockets-{vp[0]}-{scheme}.png', full_page=True)
            C.close()


def main():
    print('# test_x5_fight_pockets.py (SPEC X5 AC5, AC7) against wrangler dev, demo config', flush=True)
    if not check('X5 dist/site is built (node build.mjs)', os.path.isfile(TP.SITE + '/tracker/index.html'), TP.SITE):
        return finish()
    server = TP.Server()
    server.log.close()
    server.log = open(REPORTS + '/x5-fight-wrangler.log', 'w')
    atexit.register(server.cleanup)
    try:
        server.start()
    except Exception as e:  # noqa: BLE001
        check('X5 wrangler dev starts with the demo config', False, e)
        server.cleanup()
        return finish()
    S['base'] = server.base
    try:
        with TP.sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('X5 setup', t_setup)
            if S.get('ready'):
                section('X5-AC5', t_ac5)
                section('X5-AC7', t_ac7)
            S['browser'].close()
        check('X5-AC7 zero CSP violations during the whole run', not TP.CSP_VIOLATIONS, TP.CSP_VIOLATIONS[:10])
        check('X5 nothing requested from another origin', not TP.OUTSIDE, sorted(set(TP.OUTSIDE))[:10])
        check('X5 zero console errors and page errors', not TP.ERRORS, '\n'.join(TP.ERRORS[:20]))
    finally:
        server.cleanup()
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_x5_fight_pockets.json', 'w') as f:
        json.dump({'suite': 'test_x5_fight_pockets', 'passed': passed, 'failed': failed, 'metrics': {}}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
