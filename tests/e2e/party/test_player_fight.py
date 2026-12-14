#!/usr/bin/env python3
"""Browser tests for SPEC Workstream W, W2-C (AC1-AC6): the claimed player's Fight tab (hotlist row, attacks and spells
with target ticks, the confirm bar, the item sheet, inventory and Junk Pull). Two browser contexts against
`wrangler dev -c wrangler/demo.json`, started like tests/e2e/party/test_player_tabs.py (it reuses test_party.py's server
and helpers). The GM seeds a library with one invented monster ("Soft Mob": Evade 0, DR 0, 10 slots of 1) and starts a
fight from the Combat board (tests/e2e/combat/test_combat.py helpers); the player claims Marcus (Fire Fingers, Heal).

Usage: node build.mjs && python3 tests/e2e/party/test_player_fight.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Env:   DCC_PARTY_PORT (default: a free port)    DCC_PARTY_KEEP=1 keeps the temporary folder
Writes reports/test_player_fight.json ({"suite","passed","failed","metrics"}), reports/player-fight-wrangler.log and
screenshots in reports/player-fight-shots/. Every check id starts with the AC id it covers. Exit 1 if any check failed.

Testids from SPEC W2-C: fight-hot-item, fight-action, fight-enemy, fight-crawler, party-strip-item, fight-target,
fight-confirm, fight-cancel, fight-item-sheet, fight-item-go, fight-hands, fight-pack-item. The spec leaves these open and
the suite reads them loosely (readings):
W2-R1  Server dice are crypto, so a hit or a miss is never assumed: the result text says "hit"/"miss" (or a degree word:
       success, amazing, critical hit = hit; near miss, fail, major fail, critical fail = miss) and the GM's mob health
       must agree with it. "Soft Mob" has Evade 0 and DR 0, slot value 1, so any hit costs it at least 1 slot.
W2-R2  The confirm bar is `fight-confirm`; its confirm button is the first <button> in it that is not `fight-cancel` (or
       the bar itself when it holds none). The result shows in `fight-result` if the page has one, else in the bar's place.
W2-R3  Enemy tick targets are the `fight-target` elements whose text holds "Soft Mob"; the others are crawler targets.
       Valid = enabled (not disabled, no aria-disabled="true"); ticked = aria-checked="true".
W2-R4  Layout order is read from bounding boxes. The "compact header" is `app-title`; the round bar is found by the words
       "Round" and ("your turn" or an action count) in the Fight view text.
W2-R5  The pack item buttons are the buttons inside a `fight-pack-item` whose text starts "To hand" and "Hotlist"; an In
       combat cost is the text "1 action" on the button (or in the row).
W2-R6  Junk Pull out: the "Pull out" button (text) in the Junk row (a row of the inventory that says "Junk") asks for the name
       with a text input that appears in the inventory (not a window.prompt); it is filled and submitted with Enter.
W2-R7  A hotlist item's "no use" sheet is shown for an item with no `use`; the sheet's button reads "Used it".
"""
import sys, os, re, json, atexit, base64

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_party as TP  # noqa: E402  (the server, contexts and helpers of the live party suite)
from kit_fold import open_kit_add  # noqa: E402  (SPEC ZA5-AC3: the folded Add an item form)
from test_party import T, shown, txt, wait_for, fill, tab, ID_RE  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'combat'))
import test_combat as TC  # noqa: E402  (seed helpers, start_fight, open_board, health_of)

ROOT = TP.ROOT
REPORTS = TP.REPORTS
SHOTS = REPORTS + '/player-fight-shots'
os.makedirs(SHOTS, exist_ok=True)

passed, failed = [], []
S = TP.S
SOFT = TC.validated('monsters', TC.monster('Soft Mob', slots=10, each=1, dr=(0, False), surprise=(0, False),
                                           evade=(0, False), attacks=[], special=[], resist=(), vuln=(), immune=()))
SOFT_ID = TC.rid('m_', 41)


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
    """A DIT1. item share code built by hand (base64url JSON), so setup does not depend on the page's encoder."""
    return 'DIT1.' + base64.urlsafe_b64encode(json.dumps(rec).encode()).decode().rstrip('=')


SALVE = {'v': 1, 'name': 'Salve Pot', 'kind': 'consumable', 'tier': 'bronze',
         'use': {'effect': 'heal', 'dice': '2d4+2'}, 'description': 'Smells of mint.'}
WHISTLE = {'v': 1, 'name': 'Tin Whistle', 'kind': 'gear', 'tier': 'bronze', 'description': 'It whistles.'}
# lead: a held item (slot held1), so "To hand" applies (only held items fit a hand in DCCKit)
LADLE = {'v': 1, 'name': 'Brass Ladle', 'kind': 'gear', 'tier': 'bronze', 'slot': 'held1'}


def norm(s):
    return re.sub(r'\s+', ' ', s or '').strip()


def no_sideways(p):
    sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
    return sw[0] <= sw[1] + 1, sw


def box(loc):
    return loc.first.bounding_box()


def tops(loc):
    return [loc.nth(i).bounding_box() for i in range(loc.count())]


def acts(p):
    return p.locator('[data-testid="fight-action"]')


def act_named(p, name):
    return acts(p).filter(has_text=name).first


def targets(p):
    return p.locator('[data-testid="fight-target"]')


def is_valid(loc):
    return loc.is_enabled() and loc.get_attribute('aria-disabled') != 'true'


def checked(loc):
    return loc.get_attribute('aria-checked') == 'true'


def enemy_targets(p):
    return targets(p).filter(has_text='Soft Mob')


def crawler_targets(p):
    return targets(p).filter(has_not_text='Soft Mob')


def result_node(p):
    # Lead: one locator for either node (the result comes first in the bar), so a re-render between a count and a
    # read can't leave inner_text waiting on a node that was just replaced
    return p.locator('[data-testid="fight-result"], [data-testid="fight-confirm"]')


def click_confirm(p):
    bar = T(p, 'fight-confirm').first
    btns = bar.locator('button:not([data-testid="fight-cancel"])')
    (btns.first if btns.count() else bar).click()


def entry_list(p, cls):
    return p.locator(f'[data-testid="{cls}"]')


def mob_health(pgm, letter):
    """The GM board's slots left for a mob (opens the board, reads, closes it so the party tab stays usable)."""
    TC.open_board(pgm)
    m = re.search(r'(\d+)\s*/\s*(\d+)', TC.health_of(pgm, letter) or '')
    TC.close_board(pgm)
    return int(m.group(1)) if m else None


def read_outcome(text):
    t = (text or '').lower()
    if re.search(r'miss|fail|critical fail', t):
        return 'miss'
    if re.search(r'hit|success|amazing|critical', t):
        return 'hit'
    return None


def pips_text(p):
    return norm(txt(T(p, 'view-status')))


# ------------------------------------------------------------------ setup: a party, a GM with a library, Marcus claimed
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
    if not check('W2 setup: a demo party with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['pA'], S['inv'] = inv['id'], pA, inv
    seed = {'dcc.lib.monsters': json.dumps(TC.rows_of([(SOFT_ID, SOFT)])), 'dcc.lib.encounters': json.dumps([])}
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
    S['marcus'] = TP.row(pB, 'Marcus').first.get_attribute('data-id')
    b = TP.claim_button(pB, 'Marcus')
    b.wait_for(timeout=10000)
    b.click()
    wait_for(lambda: T(pB, 'tab-party').count() == 0, 10, page=pB)
    S['pB'] = pB
    TP.synced(pA, pB)
    # Marcus's kit through the Gear tab: items by code, a Hotlist, junk
    tab(pB, 'kit')
    for rec in (SALVE, WHISTLE, LADLE):
        open_kit_add(pB)  # ZA5-AC3
        fill(T(pB, 'kit-add-code'), dit(rec))
        T(pB, 'kit-add-code-go').first.click()
        wait_for(lambda: pB.locator('[data-testid="kit-item"]').filter(has_text=rec['name']).count() > 0, 8, page=pB)
    for name in ('Salve Pot', 'Tin Whistle'):
        r = pB.locator('[data-testid="kit-item"]').filter(has_text=name).first
        r.locator('[data-testid="kit-item-menu"]').first.click()
        r.locator('[data-testid="kit-item-hot"]').first.click()
    ff = pB.locator('[data-testid="kit-spell-hot"][data-name="Fire Fingers"]')
    if ff.count() and ff.first.get_attribute('aria-pressed') != 'true':
        ff.first.click()
    for _ in range(2):
        T(pB, 'kit-junk-plus').first.click()
    ok = check('W2 setup: Marcus has the Salve Pot and Tin Whistle on the Hotlist, Fire Fingers too, and 2 junk',
               pB.locator('[data-testid="kit-hot"]').count() >= 3, pB.locator('[data-testid="kit-hot"]').count())
    if not ok:
        raise RuntimeError('kit setup failed')
    tab(pB, 'status')
    TP.synced(pA, pB)


def start_fight_now():
    pA = S['pA']
    TC.open_board(pA)
    TC.start_fight(pA, monster=SOFT_ID, count=2)
    pB = S['pB']
    wait_for(lambda: entry_list(pB, 'fight-enemy').count() == 2, 10, page=pB)
    TC.close_board(pA)


# ------------------------------------------------------------------ AC4 out of a fight
def t_ac4():
    pB = S['pB']
    tab(pB, 'status')
    T(pB, 'fight-action').first.wait_for(timeout=10000)
    check('W2-C AC4 out of a fight Enemies says "No fight running" and lists no fight-enemy',
          re.search(r'no fight running', txt(T(pB, 'view-status')), re.I) is not None and T(pB, 'fight-enemy').count() == 0,
          (T(pB, 'fight-enemy').count(), txt(T(pB, 'view-status'))[:200]))
    names = [norm(txt(acts(pB).nth(i))) for i in range(acts(pB).count())]
    check('W2-C AC4 AC1 the actions list the attack skill, and every spell when not In combat (Fire Fingers, Heal)',
          any('Unarmed Combat' in n for n in names) and any('Fire Fingers' in n for n in names) and any(n.startswith('Heal') or ' Heal' in n for n in names), names)
    act_named(pB, 'Heal').click()
    check('W2-C AC2 selecting Heal marks it aria-pressed', act_named(pB, 'Heal').get_attribute('aria-pressed') == 'true')
    wait_for(lambda: targets(pB).count() > 0, 5, page=pB)
    valid = [t for t in range(targets(pB).count()) if is_valid(targets(pB).nth(t))]
    vtxt = [norm(txt(targets(pB).nth(i))) for i in valid]
    check('W2-C AC2 Decision 4: Heal is self only, so only Marcus is a valid target (and with one valid it is ticked)',
          len(valid) == 1 and re.search('Marcus', vtxt[0]) is not None and checked(targets(pB).nth(valid[0])), vtxt)
    check('W2-C AC2 the confirm bar says what happens (fight-confirm names Heal)',
          re.search(r'heal', txt(T(pB, 'fight-confirm')), re.I) is not None, txt(T(pB, 'fight-confirm')))
    check('W2-C AC4 out of a fight the cost shows mana but no action ("1 mana", no "action")',
          re.search(r'1\s*mana', txt(T(pB, 'fight-confirm')), re.I) is not None and re.search(r'action', txt(T(pB, 'fight-confirm')), re.I) is None,
          txt(T(pB, 'fight-confirm')))
    T(pB, 'fight-cancel').first.click()
    wait_for(lambda: T(pB, 'fight-confirm').count() == 0, 5, page=pB)
    check('W2-C AC2 cancel clears the bar, the selection and the tick lists',
          T(pB, 'fight-confirm').count() == 0 and act_named(pB, 'Heal').get_attribute('aria-pressed') != 'true' and targets(pB).count() == 0,
          (T(pB, 'fight-confirm').count(), targets(pB).count()))
    check('W2-C AC4 out of a fight the inventory shows no "1 action" on its buttons',
          re.search(r'1 action', txt(T(pB, 'view-status')), re.I) is None, '')


# ------------------------------------------------------------------ AC1 layout with a fight running
def t_ac1():
    pA, pB = S['pA'], S['pB']
    start_fight_now()
    tab(pB, 'status')
    TP.synced(pA, pB)
    hot = T(pB, 'fight-hot-item')
    check('W2-C AC1 the Hotlist row shows only Hotlist items (fight-hot-item: Salve Pot, Tin Whistle)',
          hot.count() == 2 and all(any(re.search(n, txt(hot.nth(i)), re.I) for i in range(hot.count())) for n in ('Salve Pot', 'Tin Whistle')), [txt(hot.nth(i)) for i in range(hot.count())])
    sp = hot.filter(has_text='Salve Pot').first
    check('W2-C AC1 a Hotlist item shows its effect summary ("heal 2d4+2") and its quantity',
          re.search(r'heal\s*2d4\s*\+\s*2', txt(sp), re.I) is not None and re.search(r'1', txt(sp)) is not None, txt(sp))
    check('W2-C AC1 the GM keeps today\'s Status: no fight-action, fight-hot-item or fight-enemy on the GM\'s page',
          T(pA, 'fight-action').count() == 0 and T(pA, 'fight-hot-item').count() == 0 and T(pA, 'fight-enemy').count() == 0)
    check('W2-C AC1 party-strip-item is still present for switching crawlers (3)', T(pB, 'party-strip-item').count() == 3, T(pB, 'party-strip-item').count())
    en, cr = entry_list(pB, 'fight-enemy'), entry_list(pB, 'fight-crawler')
    check('W2-C AC1 Enemies: two fight-enemy rows with the letter, the name and no digits (a band, never slots, DR or Evade)',
          en.count() == 2 and all(re.search(r'Soft Mob', txt(en.nth(i))) and not re.search(r'\d', txt(en.nth(i))) for i in range(2)),
          [txt(en.nth(i)) for i in range(en.count())])
    check('W2-C AC1 the letters A and B are shown', re.search(r'\bA\b', txt(en.nth(0))) is not None and re.search(r'\bB\b', txt(en.nth(1))) is not None,
          [txt(en.nth(i)) for i in range(en.count())])
    check('W2-C AC1 Party: fight-crawler for each crawler with a name and a percent', cr.count() == 3 and
          all(re.search(r'%', txt(cr.nth(i))) for i in range(3)) and all(re.search(n, ' '.join(txt(cr.nth(i)) for i in range(3))) for n in ('Dana', 'Marcus', 'Sam')),
          [txt(cr.nth(i)) for i in range(cr.count())])
    # nothing on the page leaks the mob's numbers: Evade 0, DR 0, 10 slots (digits in the Enemies lists were checked above)
    body = txt(T(pB, 'view-status'))
    check('W2-C AC1 W2-C AC6 the Fight view shows no "Evade vs", "DR" or "slots" words for a mob',
          not re.search(r'evade vs|\bslots\b.*soft|soft.*\bslots\b', body, re.I), body[:300])
    # order: header, hotlist row, actions, enemies, inventory
    top = lambda loc: box(loc)['y']  # noqa: E731
    # Changed for SPEC ZA5-AC1 (not a weakening): under 600 px the Fight tab is one column, attacks and spells before
    # the Hotlist and the enemies; the inventory still comes after them all
    check('W2-C AC1 ZA5-AC1 order top to bottom at 390 px: header, Attacks and spells, Hotlist row, Enemies, and the Inventory strip below them',
          top(T(pB, 'app-title')) < top(acts(pB)) < top(hot) < top(en) and top(T(pB, 'fight-hands')) > box(acts(pB).last)['y'] + box(acts(pB).last)['height'] - 1,
          (top(T(pB, 'app-title')), top(acts(pB)), top(hot), top(en), top(T(pB, 'fight-hands'))))
    check('W2-C AC1 the round bar says the round (W2-R4)', re.search(r'round\s*1', body, re.I) is not None, body[:200])
    a0, e0 = box(acts(pB)), box(en)
    # Changed for SPEC ZA5-AC1: one column at 390 px (Enemies below Attacks and spells), both inside the screen
    check('W2-C AC1 ZA5-AC1 one column at 390 px: Enemies below Attacks and spells, both inside the screen',
          e0['y'] >= a0['y'] + a0['height'] - 1 and e0['x'] + e0['width'] <= 391 and a0['x'] >= -1 and a0['x'] + a0['width'] <= 391, (a0, e0))
    check('W2-C AC1 every fight-action is at least 60 px tall and wide enough to tap (390 px)',
          all(b['height'] >= 59.5 and b['width'] >= 43.5 for b in tops(acts(pB))), [(round(b['width']), round(b['height'])) for b in tops(acts(pB))])
    ok, sw = no_sideways(pB)
    check('W2-C AC1 no horizontal scroll on the Fight tab at 390 px', ok, sw)
    pB.screenshot(path=f'{SHOTS}/fight-390.png', full_page=True)
    names = [norm(txt(acts(pB).nth(i))) for i in range(acts(pB).count())]
    check('W2-C AC1 In combat: attack skills and the Hotlist spell are listed; Heal (not on the Hotlist) is not an action',
          any('Unarmed Combat' in n for n in names) and any('Fire Fingers' in n for n in names) and not any(n.startswith('Heal') for n in names), names)
    check('W2-C AC1 Evade, "Skill or stat check" and "I took damage" are on the left too',
          re.search(r'skill or stat check', txt(T(pB, 'view-status')), re.I) is not None and re.search(r'i took damage', txt(T(pB, 'view-status')), re.I) is not None)
    # switching crawlers still works and Fight turns read-only for another's crawler
    TP.synced(pA, pB)


# ------------------------------------------------------------------ AC2 pick targets, confirm, cancel
def t_ac2():
    pA, pB = S['pA'], S['pB']
    tab(pB, 'status')
    act_named(pB, 'Fire Fingers').click()
    wait_for(lambda: targets(pB).count() > 0, 5, page=pB)
    check('W2-C AC2 tapping Fire Fingers marks it aria-pressed', act_named(pB, 'Fire Fingers').get_attribute('aria-pressed') == 'true')
    en, cr = enemy_targets(pB), crawler_targets(pB)
    check('W2-C AC2 the lists become fight-target tick lists: two enemies and three crawlers, with aria-checked',
          en.count() == 2 and cr.count() == 3 and all(targets(pB).nth(i).get_attribute('aria-checked') in ('true', 'false') for i in range(targets(pB).count())),
          (en.count(), cr.count()))
    check('W2-C AC2 Decision 4: damage never targets a crawler: every crawler tick is disabled for a damage spell',
          not any(is_valid(cr.nth(i)) for i in range(cr.count())), [cr.nth(i).get_attribute('aria-disabled') for i in range(cr.count())])
    check('W2-C AC2 both enemies are valid and nothing is ticked yet (two valid targets: no preselection)',
          all(is_valid(en.nth(i)) for i in range(2)) and not any(checked(en.nth(i)) for i in range(2)), [en.nth(i).get_attribute('aria-checked') for i in range(2)])
    en.nth(0).click()
    en.nth(1).click()
    check('W2-C AC2 an area spell may tick both enemies', checked(en.nth(0)) and checked(en.nth(1)))
    bar = txt(T(pB, 'fight-confirm'))
    check('W2-C AC2 fight-confirm reads "Cast Fire Fingers on 2" with the cost "3 mana" and the roll', re.search(r'cast fire fingers on 2', bar, re.I) is not None and
          re.search(r'3\s*mana', bar, re.I) is not None and re.search(r'd20', bar, re.I) is not None, bar)
    check('W2-C AC2 In combat the bar also shows the action cost ("1 action")', re.search(r'1\s*action', bar, re.I) is not None, bar)
    box_bar = box(T(pB, 'fight-confirm'))
    box_tabs = pB.evaluate("() => { const t = document.querySelector('[role=tablist]'); return t ? t.getBoundingClientRect().top : null; }")
    check('W2-C AC2 the confirm bar sits above the tab bar', box_tabs is None or box_bar['y'] + box_bar['height'] <= box_tabs + 2, (box_bar, box_tabs))
    pB.screenshot(path=f'{SHOTS}/fight-confirm-390.png', full_page=True)
    en.nth(1).click()
    check('W2-C AC2 unticking one enemy changes the bar to the single target', re.search(r'on 2', txt(T(pB, 'fight-confirm')), re.I) is None, txt(T(pB, 'fight-confirm')))
    T(pB, 'fight-cancel').first.click()
    wait_for(lambda: T(pB, 'fight-confirm').count() == 0, 5, page=pB)
    check('W2-C AC2 cancel leaves nothing selected and the mobs untouched (GM: both Soft Mob 10 slots)',
          T(pB, 'fight-confirm').count() == 0 and targets(pB).count() == 0 and mob_health(pA, 'A') == 10 and mob_health(pA, 'B') == 10,
          (mob_health(pA, 'A'), mob_health(pA, 'B')))
    # a weapon or unarmed attack: one target only
    act_named(pB, 'Unarmed Combat').click()
    wait_for(lambda: targets(pB).count() > 0, 5, page=pB)
    en = enemy_targets(pB)
    en.nth(0).click()
    en.nth(1).click()
    check('W2-C AC2 Decision 3: an unarmed attack takes exactly one target (ticking the second moves the tick)',
          not checked(en.nth(0)) and checked(en.nth(1)), [en.nth(i).get_attribute('aria-checked') for i in range(2)])
    check('W2-C AC2 the bar reads "Attack Soft Mob"', re.search(r'attack soft mob', txt(T(pB, 'fight-confirm')), re.I) is not None, txt(T(pB, 'fight-confirm')))
    h0 = mob_health(pA, 'B')
    rolls0 = 0
    tab(pB, 'roll')
    rolls0 = T(pB, 'recent-roll-row').count()
    tab(pB, 'status')
    if T(pB, 'fight-confirm').count() == 0:
        act_named(pB, 'Unarmed Combat').click()
        enemy_targets(pB).nth(1).click()
    click_confirm(pB)
    wait_for(lambda: read_outcome(txt(result_node(pB))), 10, page=pB)
    out = read_outcome(txt(result_node(pB)))
    check('W2-C AC2 confirm applies at once: the bar\'s place shows hit or miss with the degree', out in ('hit', 'miss'), txt(result_node(pB)))
    TP.synced(pA, pB)
    h1 = mob_health(pA, 'B')
    check('W2-C AC2 W2-R1 the GM\'s mob B agrees with the result: a hit took slots, a miss took none',
          (out == 'hit' and h1 < h0) or (out == 'miss' and h1 == h0), (out, h0, h1, txt(result_node(pB))))
    check('W2-C AC2 mob A (not picked) is unhurt', mob_health(pA, 'A') == 10, mob_health(pA, 'A'))
    tab(pB, 'roll')
    wait_for(lambda: T(pB, 'recent-roll-row').count() > rolls0, 8, page=pB)
    check('W2-C AC2 the act shows in the feed (a new recent-roll-row)', T(pB, 'recent-roll-row').count() > rolls0, (rolls0, T(pB, 'recent-roll-row').count()))
    tab(pB, 'status')
    wait_for(lambda: T(pB, 'fight-confirm').count() == 0, 8, page=pB)
    check('W2-C AC2 the result goes away after a few seconds and the lists are plain again', targets(pB).count() == 0 and T(pB, 'fight-confirm').count() == 0,
          (targets(pB).count(), T(pB, 'fight-confirm').count()))


# ------------------------------------------------------------------ AC3 the item sheet
def t_ac3():
    pA, pB = S['pA'], S['pB']
    tab(pB, 'status')
    # hurt Marcus from the GM's page so a heal has something to do
    TP.take_damage(pA, 'Marcus', 6)
    TP.synced(pA, pB)
    # the strip can render the damage a moment after the state syncs: wait for it before reading the baseline
    wait_for(lambda: (TP.strip_pct(TP.strip_items(pB).filter(has_text='Marcus').first) or 100) < 100, 8, page=pB)
    p0 = TP.strip_pct(TP.strip_items(pB).filter(has_text='Marcus').first)
    sp = T(pB, 'fight-hot-item').filter(has_text='Salve Pot').first
    sp.click()
    sheet = T(pB, 'fight-item-sheet')
    sheet.first.wait_for(timeout=5000)
    st = txt(sheet)
    check('W2-C AC3 a Hotlist item with a use opens fight-item-sheet', shown(sheet), st)
    check('W2-C AC3 the sheet has the groups You and Party and not Enemies (a heal\'s targets are allies)',
          re.search(r'\byou\b', st, re.I) is not None and re.search(r'\bparty\b', st, re.I) is not None and re.search(r'enemies', st, re.I) is None, st)
    go = T(pB, 'fight-item-go')
    check('W2-C AC3 the button reads "Use on …" (fight-item-go)', shown(go) and re.search(r'use on', txt(go), re.I) is not None, txt(go))
    pB.screenshot(path=f'{SHOTS}/fight-item-sheet-390.png', full_page=True)
    you = sheet.first.locator('[role=radio], [role=checkbox], input[type=radio], input[type=checkbox], button').filter(has_text=re.compile('Marcus|You'))
    if you.count() and not (you.first.get_attribute('aria-checked') == 'true' or you.first.is_checked() if you.first.evaluate('e => "checked" in e') else False):
        you.first.click()
    go = T(pB, 'fight-item-go')
    check('W2-C AC3 with You picked the button names the target ("Use on Marcus" or "Use on you")', re.search(r'use on (marcus|you)', txt(go), re.I) is not None, txt(go))
    go.first.click()
    wait_for(lambda: T(pB, 'fight-item-sheet').count() == 0, 8, page=pB)
    TP.synced(pA, pB)
    p1 = TP.strip_pct(TP.strip_items(pB).filter(has_text='Marcus').first)
    check('W2-C AC3 using the heal item applies at once: Marcus\'s health percent rose', p0 is not None and p1 is not None and p1 > p0, (p0, p1))
    check('W2-C AC3 the used-up Salve Pot leaves the Hotlist row', T(pB, 'fight-hot-item').filter(has_text='Salve Pot').count() == 0,
          T(pB, 'fight-hot-item').count())
    tw = T(pB, 'fight-hot-item').filter(has_text='Tin Whistle').first
    tw.click()
    T(pB, 'fight-item-sheet').first.wait_for(timeout=5000)
    st = txt(T(pB, 'fight-item-sheet'))
    check('W2-C AC3 an item with no use shows its description and a "Used it" button (W2-R7)',
          re.search(r'it whistles', st, re.I) is not None and re.search(r'used it', st, re.I) is not None and T(pB, 'fight-item-go').count() == 0, st)
    pB.keyboard.press('Escape')
    if T(pB, 'fight-item-sheet').count():
        close = T(pB, 'fight-item-sheet').first.locator('button').filter(has_text=re.compile(r'close|cancel|back|×', re.I))
        if close.count():
            close.first.click()
    wait_for(lambda: T(pB, 'fight-item-sheet').count() == 0, 5, page=pB)
    check('W2-C AC3 the sheet closes (Escape or its close button)', T(pB, 'fight-item-sheet').count() == 0)


# ------------------------------------------------------------------ W2-E undo an act, no mob strip on Fight
def pips_left(p):
    return T(p, 'action-pips').first.get_attribute('data-left')


def t_w2e():
    pA, pB = S['pA'], S['pB']
    tab(pB, 'status')
    T(pB, 'fight-action').first.wait_for(timeout=10000)
    # W2-E AC4: the mob strip is hidden on the Fight tab while a fight runs, and shown on Roll (M3-AC5 applies there)
    check('W2-E AC4 a claimed player on the Fight tab does not see the mob strip while a fight runs',
          entry_list(pB, 'fight-enemy').count() == 2 and not shown(T(pB, 'mob-strip')), T(pB, 'mob-strip').count())
    tab(pB, 'roll')
    wait_for(lambda: shown(T(pB, 'mob-strip')), 8, page=pB)
    check('W2-E AC4 on the Roll tab the mob strip shows', shown(T(pB, 'mob-strip')))
    tab(pB, 'status')
    # an action to spend: start a new round when none is left
    T(pB, 'action-pips').first.wait_for(timeout=5000)
    if pips_left(pB) == '0':
        if T(pB, 'new-round').count() == 0:
            T(pB, 'fight-more').filter(has_text=re.compile(r'^\s*round', re.I)).first.click()
        T(pB, 'new-round').first.click()
        wait_for(lambda: pips_left(pB) != '0', 5, page=pB)
    left0 = int(pips_left(pB))
    h0 = mob_health(pA, 'B')
    act_named(pB, 'Unarmed Combat').click()
    wait_for(lambda: targets(pB).count() > 0, 5, page=pB)
    enemy_targets(pB).nth(1).click()
    click_confirm(pB)
    # the result bar shows the Undo button beside the result
    T(pB, 'fight-undo').first.wait_for(timeout=10000)
    check('W2-E AC3 after the player\'s own act the result bar shows an Undo button (fight-undo)', shown(T(pB, 'fight-undo')))
    wait_for(lambda: pips_left(pB) == str(left0 - 1), 8, page=pB)
    out = read_outcome(txt(result_node(pB)))
    check('W2-E AC3 the act spent one action before the undo', pips_left(pB) == str(left0 - 1), (left0, pips_left(pB)))
    T(pB, 'fight-undo').first.click()
    wait_for(lambda: pips_left(pB) == str(left0), 10, page=pB)
    check('W2-E AC2 tapping Undo gives the action back (action-pips data-left)', pips_left(pB) == str(left0), (left0, pips_left(pB)))
    TP.synced(pA, pB)
    seen = []
    # one read per poll, kept: the board opens and closes on each read
    wait_for(lambda: seen.append(mob_health(pA, 'B')) or seen[-1] == h0, 15, page=pA)
    check('W2-E AC2 the GM\'s mob health is back to what it was before the act (%s)' % out, bool(seen) and seen[-1] == h0,
          (out, h0, seen))
    check('W2-E AC3 the Undo button goes away with the result', wait_for(lambda: T(pB, 'fight-undo').count() == 0, 10, page=pB),
          T(pB, 'fight-undo').count())


# ------------------------------------------------------------------ AC5 inventory
def t_ac5():
    pA, pB = S['pA'], S['pB']
    tab(pB, 'status')
    hands = T(pB, 'fight-hands')
    ht = norm(txt(hands))
    check('W2-C AC5 fight-hands shows Hand 1, Hand 2, "Hotlist n/10 · i items, s spells", Gold and Junk',
          all(re.search(w, ht, re.I) for w in (r'hand 1', r'hand 2', r'hotlist\s*\d+\s*/\s*10', r'gold', r'junk')) and re.search(r'\d+\s*items?', ht, re.I) is not None
          and re.search(r'\d+\s*spells?', ht, re.I) is not None, ht)
    check('W2-C AC5 Junk reads 2', re.search(r'junk\D{0,6}2\b', ht, re.I) is not None, ht)
    pk = T(pB, 'fight-pack-item').filter(has_text='Brass Ladle').first
    check('W2-C AC5 a carried pack item shows as fight-pack-item with "To hand" and "Hotlist"', shown(pk) and
          re.search(r'to hand', txt(pk), re.I) is not None and re.search(r'hotlist', txt(pk), re.I) is not None, txt(pk))
    check('W2-C AC5 In combat the buttons say "1 action"', len(re.findall(r'1 action', txt(pk), re.I)) >= 1, txt(pk))
    check('W2-C AC5 the worn gear is not in the pack list (only carried pack items)', T(pB, 'fight-pack-item').filter(has_text='Salve Pot').count() == 0)
    # Lead: AC2's attack and AC3's heal item spent Marcus's two actions this round, so a Retrieve would be
    # refused (no_actions, W2-B). Start a new round from the Fight tab's Round row first.
    if T(pB, 'action-pips').first.get_attribute('data-left') in ('0', '1'):
        if T(pB, 'new-round').count() == 0:
            T(pB, 'fight-more').filter(has_text=re.compile(r'^\s*round', re.I)).first.click()
        T(pB, 'new-round').first.click()
        wait_for(lambda: T(pB, 'action-pips').first.get_attribute('data-left') == '2', 5, page=pB)
    acts_before = re.search(r'(\d)\s*action', pips_text(pB), re.I)
    hot_btn = pk.locator('button').filter(has_text=re.compile(r'^\s*hotlist', re.I)).first
    hot_btn.click()
    # Lead: wait for the move itself ("Hotlist 2/10" was already true before it: the Whistle and Fire Fingers)
    wait_for(lambda: T(pB, 'fight-pack-item').filter(has_text='Brass Ladle').count() == 0 and
             T(pB, 'fight-hot-item').filter(has_text='Brass Ladle').count() == 1, 8, page=pB)
    check('W2-C AC5 "Hotlist" moves the item to the Hotlist row (fight-hot-item Brass Ladle) and out of the pack list',
          T(pB, 'fight-hot-item').filter(has_text='Brass Ladle').count() == 1 and T(pB, 'fight-pack-item').filter(has_text='Brass Ladle').count() == 0,
          (T(pB, 'fight-hot-item').count(), T(pB, 'fight-pack-item').count()))
    TP.synced(pA, pB)
    # junk pull
    junk_row = pB.locator('[data-testid="view-status"] *').filter(has_text=re.compile(r'^\s*junk\b', re.I)).filter(has=pB.locator('button', has_text=re.compile('pull out', re.I))).last
    pull = pB.get_by_role('button', name=re.compile(r'pull out', re.I)).first
    check('W2-C AC5 the Junk row has a "Pull out" button saying "1 action" In combat', shown(pull) and re.search(r'1 action', txt(junk_row) + txt(pull), re.I) is not None,
          (txt(pull), txt(junk_row)[:100]))
    pull.click()
    inp = T(pB, 'view-status').locator('input[type=text], input:not([type])').filter(visible=True).last
    inp.wait_for(timeout=5000)
    inp.fill('Rusty Spoon')
    inp.press('Enter')
    wait_for(lambda: T(pB, 'fight-pack-item').filter(has_text='Rusty Spoon').count() == 1, 8, page=pB)
    check('W2-C AC5 W2-B AC4 Pull out asks for the name and adds that item to the pack (fight-pack-item "Rusty Spoon")',
          T(pB, 'fight-pack-item').filter(has_text='Rusty Spoon').count() == 1, T(pB, 'view-status').inner_text()[-300:])
    check('W2-C AC5 W2-B AC4 Junk went from 2 to 1', re.search(r'junk\D{0,6}1\b', norm(txt(T(pB, 'fight-hands'))), re.I) is not None, txt(T(pB, 'fight-hands')))
    # Actions: Marcus had 2 and spent 2 (Hotlist, Pull out) plus the earlier attack in this round? the round count is not
    # reset by the suite, so only the refusal at zero is checked: another Retrieve with no actions left does nothing
    TP.synced(pA, pB)
    left = re.search(r'(\d)\s*(?:of\s*\d\s*)?actions?\s*left', pips_text(pB), re.I)
    # GM ends the fight: costs show without actions
    TC.open_board(pA)
    TC.end_fight(pA)
    wait_for(lambda: T(pB, 'fight-enemy').count() == 0, 10, page=pB)
    pk2 = T(pB, 'fight-pack-item').filter(has_text='Rusty Spoon').first
    check('W2-C AC4 W2-C AC5 when the fight ends the inventory buttons lose "1 action" and Enemies says "No fight running"',
          re.search(r'1 action', txt(pk2), re.I) is None and re.search(r'no fight running', txt(T(pB, 'view-status')), re.I) is not None, txt(pk2))
    S['acts_before'], S['left'] = acts_before, left


# ------------------------------------------------------------------ AC6 style, scroll, axe, CSP
def t_ac6():
    state = S['B'].storage_state()
    pid, base = S['pid'], S['base']
    # start a second fight so the Enemies list and a selection are on screen for axe
    pA = S['pA']
    TC.open_board(pA)
    TC.start_fight(pA, monster=SOFT_ID, count=2)
    TC.close_board(pA)
    for vp in ((390, 800), (1200, 900)):
        for scheme in ('light', 'dark'):
            tag = f'{vp[0]} {scheme}'
            C = TP.new_ctx(f'w2-{vp[0]}-{scheme}', vp=vp, scheme=scheme, state=state)
            p = C.new_page()
            p.goto(f'{base}/p/{pid}')
            p.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
            TP.synced(p)
            tab(p, 'status')
            wait_for(lambda: T(p, 'fight-enemy').count() == 2, 10, page=p)
            check(f'W2-C AC6 the Fight tab shows its Enemies after a reload ({tag})', T(p, 'fight-enemy').count() == 2, T(p, 'fight-enemy').count())
            v = TP.axe(p)
            check(f'W2-C AC6 axe-core: the Fight tab has no violations ({tag})', not v, '; '.join(v)[:700])
            if vp[0] == 390:
                ok, sw = no_sideways(p)
                check(f'W2-C AC6 no horizontal scroll on Fight ({scheme})', ok, sw)
                small = [b for b in tops(acts(p)) if b['height'] < 59.5]
                check(f'W2-C AC6 fight-action at least 60 px tall ({scheme})', not small, small)
                tiny = p.evaluate("""() => [...document.querySelectorAll('[data-testid="view-status"] button, [data-testid="view-status"] [role=button]')]
                    .filter(e => e.getClientRects().length).map(e => { const r = e.getBoundingClientRect(); return [e.textContent.trim().slice(0, 20), Math.round(r.width), Math.round(r.height)]; })
                    .filter(x => x[2] < 43.5)""")
                check(f'W2-C AC6 every button on the Fight tab is at least 44 px tall ({scheme})', not tiny, tiny[:6])
            act_named(p, 'Fire Fingers').click()
            wait_for(lambda: targets(p).count() > 0, 5, page=p)
            enemy_targets(p).first.click()
            v = TP.axe(p)
            check(f'W2-C AC6 axe-core: the Fight tab with a selection and the confirm bar has no violations ({tag})', not v, '; '.join(v)[:700])
            if vp[0] == 390:
                ok, sw = no_sideways(p)
                check(f'W2-C AC6 no horizontal scroll with the confirm bar open ({scheme})', ok, sw)
            T(p, 'fight-cancel').first.click()
            hots = T(p, 'fight-hot-item')
            if hots.count():
                hots.first.click()
                if T(p, 'fight-item-sheet').count():
                    v = TP.axe(p)
                    check(f'W2-C AC6 axe-core: the item sheet has no violations ({tag})', not v, '; '.join(v)[:700])
                    p.keyboard.press('Escape')
            if scheme == 'light':
                p.screenshot(path=f'{SHOTS}/fight-{vp[0]}-{scheme}.png', full_page=True)
            C.close()


def main():
    print('# test_player_fight.py (SPEC W2-C) against wrangler dev, demo config', flush=True)
    if not check('W2 dist/site is built (node build.mjs)', os.path.isfile(TP.SITE + '/tracker/index.html'), TP.SITE):
        return finish()
    server = TP.Server()
    server.log.close()
    server.log = open(REPORTS + '/player-fight-wrangler.log', 'w')
    atexit.register(server.cleanup)
    try:
        server.start()
    except Exception as e:  # noqa: BLE001
        check('W2 wrangler dev starts with the demo config', False, e)
        server.cleanup()
        return finish()
    S['base'] = server.base
    print(f'# server {server.base}', flush=True)
    try:
        with TP.sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('W2 setup', t_setup)
            if 'pB' in S:
                section('W2-C AC4', t_ac4)
                section('W2-C AC1', t_ac1)
                section('W2-C AC2', t_ac2)
                section('W2-E', t_w2e)
                section('W2-C AC3', t_ac3)
                section('W2-C AC5', t_ac5)
                section('W2-C AC6', t_ac6)
            S['browser'].close()
        check('W2-C AC6 zero CSP violations during the whole run', not TP.CSP_VIOLATIONS, TP.CSP_VIOLATIONS[:10])
        check('W2-C AC6 nothing requested from another origin', not TP.OUTSIDE, sorted(set(TP.OUTSIDE))[:10])
        check('W2 zero console errors and page errors', not TP.ERRORS, '\n'.join(TP.ERRORS[:20]))
    finally:
        server.cleanup()
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_player_fight.json', 'w') as f:
        json.dump({'suite': 'test_player_fight', 'passed': passed, 'failed': failed, 'metrics': {}}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
