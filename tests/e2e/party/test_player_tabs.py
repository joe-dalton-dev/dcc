#!/usr/bin/env python3
"""Browser tests for SPEC Workstream W, W1 (AC1-AC7; AC8 is the updated older suites): the claimed player's four tabs
(Fight, Roll, Gear, Sheet), the party strip, Popularity on Fight, Roll's recent rolls and in-place full log, the crawler
code on Sheet, and the layout/axe/CSP checks. Two or more browser contexts against `wrangler dev -c wrangler/demo.json`,
started the same way as tests/e2e/party/test_party.py (whose server and context helpers this suite imports).

Usage: node build.mjs && python3 tests/e2e/party/test_player_tabs.py
       (needs `npm ci`, `(cd vendor && npm ci)`, Playwright and Chromium; no network)
Env:   DCC_PARTY_PORT (default: a free port)    DCC_PARTY_KEEP=1 keeps the temporary folder
Writes reports/test_player_tabs.json ({"suite","passed","failed","metrics"}), reports/player-tabs-wrangler.log and
screenshots in reports/player-tabs-shots/. Every check id starts with the AC id it covers. Exit 1 if any check failed.

Driven only through data-testids in SPEC W1 / docs/TRACKER-UI.md "Claimed player layout" and the stage 1 and F4 ones.
Readings (where W1 leaves a detail open):
W-R1 Tab labels are compared case-insensitively on textContent (CSS may upper-case them). Today's six tabs, in order:
     tab-party Party, tab-status Status, tab-roll Roll, tab-kit Gear, tab-log Log, tab-edit Edit.
W-R2 The strip item's text holds the crawler's short name and "NN%"; the player's own item also holds the word "You".
W-R3 The GM releases a crawler with `party-release` (data-id = crawler id) on the Party tab.
W-R4 A roll is made on the Roll tab with kind Stat, the first option, typed dice (dice-typed, typed-d20-1) as the
     party-mode combat checks do; `roll-done` closes the result.
W-R5 "At the bottom" of a tab means no other visible data-testid element of that view starts lower than the element.
"""
import sys, os, re, json, atexit

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_party as TP  # noqa: E402  (the server, contexts and helpers of the live party suite)
from test_party import T, shown, txt, wait_for, fill, tab, ID_RE  # noqa: E402

ROOT = TP.ROOT
REPORTS = TP.REPORTS
SHOTS = REPORTS + '/player-tabs-shots'
os.makedirs(SHOTS, exist_ok=True)

passed, failed = [], []
S = TP.S  # the party suite's state dict: browser, base (new_ctx reads them)
FOUR = ['status', 'roll', 'kit', 'edit']
FOUR_LABELS = ['fight', 'roll', 'gear', 'sheet']
SIX = ['party', 'status', 'roll', 'kit', 'log', 'edit']
# ZA2-AC6 (lead): every `edit` tab reads Sheet, the device tracker's and an unclaimed player's too
SIX_LABELS = ['party', 'status', 'roll', 'gear', 'log', 'sheet']
# ZA2-AC6 (GM, 13 Dec 2026): the GM's edit tab on /p/<id> is labelled Sheet, like the player's (tab ids unchanged)
GM_SIX_LABELS = ['party', 'status', 'roll', 'gear', 'log', 'sheet']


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


def tabs_of(p):
    """[(id, label)] of every tab button, in DOM order."""
    return p.evaluate("""() => [...document.querySelectorAll('[role=tab][data-testid^="tab-"], [data-testid^="tab-"][data-act="tab"]')]
        .map((e) => [e.getAttribute('data-testid').slice(4), (e.textContent || '').replace(/\\s+/g, ' ').replace(/^[^A-Za-z0-9]+/, '').trim().toLowerCase()])""")


def tab_ids(p):
    return [t[0] for t in tabs_of(p)]


def selected_tab(p):
    return p.evaluate("""() => { const e = document.querySelector('[data-testid^="tab-"][aria-selected="true"]');
        return e ? e.getAttribute('data-testid').slice(4) : null; }""")


def strip(p):
    return p.locator('[data-testid="party-strip-item"]')


def item(p, name):
    return strip(p).filter(has_text=name).first


def current_ids(p):
    return [strip(p).nth(i).get_attribute('data-id') for i in range(strip(p).count())
            if strip(p).nth(i).get_attribute('aria-current') == 'true']


def no_sideways(p):
    sw = p.evaluate('() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]')
    return sw[0] <= sw[1] + 1, sw


def at_bottom(p, host_js):
    """W-R5: testids of the current view that start lower than the element found by host_js."""
    return p.evaluate("""(js) => { const host = eval(js); if (!host) return ['<missing>'];
        const view = host.closest('[data-testid^="view-"], #view') || document.body; const top = host.getBoundingClientRect().top;
        return [...view.querySelectorAll('[data-testid]')].filter((x) => !host.contains(x) && !x.contains(host)
          && x.getClientRects().length && x.getBoundingClientRect().top > top + 1).map((x) => x.getAttribute('data-testid')); }""", host_js)


def claim(p, name):
    tab(p, 'party')
    b = TP.claim_button(p, name)
    b.wait_for(timeout=10000)
    b.click()


def roll_once(p):
    tab(p, 'roll')
    if shown(T(p, 'roll-done')):
        T(p, 'roll-done').first.click()
    T(p, 'roll-kind-stat').first.click()
    p.locator('[data-testid="roll-option"]').first.click()
    T(p, 'dice-typed').first.click()
    fill(T(p, 'typed-d20-1'), 14)
    T(p, 'roll-go').first.click()
    T(p, 'result-total').first.wait_for(timeout=15000)
    if shown(T(p, 'roll-done')):
        T(p, 'roll-done').first.click()


# ------------------------------------------------------------------ setup: a party, a GM, an unclaimed player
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
    if not check('W1 setup: a demo party with an invite link', inv, inv):
        raise RuntimeError('no party')
    S['pid'], S['pA'], S['inv'] = inv['id'], pA, inv
    pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    B = TP.new_ctx('B', vp=(390, 800))
    S['B'] = B
    pB = B.new_page()
    pB.goto(inv['url'])
    pB.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    TP.wait_for(lambda: T(pB, 'claim').count() == 3, 10, page=pB)
    S['pB'] = pB
    TP.synced(pA, pB)


# ------------------------------------------------------------------ AC1, AC2
def t_ac1_ac2():
    pA, pB = S['pA'], S['pB']
    gm, un = tabs_of(pA), tabs_of(pB)
    check('W1-AC1 ZA2-AC6 the GM keeps six tabs, in order, labelled Party, Status, Roll, Gear, Log, Sheet',
          gm == [[i, l] for i, l in zip(SIX, GM_SIX_LABELS)], gm)
    check('W1-AC1 a player who has not claimed keeps today\'s six tabs and labels, in order',
          un == [[i, l] for i, l in zip(SIX, SIX_LABELS)], un)
    check('W1-AC2 a player who has not claimed sees the Party tab with the join box (claim buttons)',
          selected_tab(pB) == 'party' and T(pB, 'claim').count() == 3 and shown(T(pB, 'view-party')), (selected_tab(pB), T(pB, 'claim').count()))
    check('W1-AC3 no party strip for a player who has not claimed', T(pB, 'party-strip').count() == 0)
    # /tracker/ on this device is unchanged: six tabs
    L = TP.new_ctx('local')
    pl = L.new_page()
    pl.goto(S['base'] + '/tracker/')
    T(pl, 'party-start').first.wait_for(timeout=15000)
    check('W1-AC1 /tracker/ on this device keeps today\'s six tabs and labels', tabs_of(pl) == [[i, l] for i, l in zip(SIX, SIX_LABELS)], tabs_of(pl))
    L.close()

    S['marcus'] = TP.row(pB, 'Marcus').first.get_attribute('data-id')
    claim(pB, 'Marcus')
    wait_for(lambda: T(pB, 'tab-party').count() == 0, 10, page=pB)
    t = tabs_of(pB)
    check('W1-AC1 a claimed player sees exactly four tabs, in order Fight, Roll, Gear, Sheet (tab-status, tab-roll, tab-kit, tab-edit)',
          t == [[i, l] for i, l in zip(FOUR, FOUR_LABELS)], t)
    check('W1-AC1 a claimed player has no tab-party and no tab-log', T(pB, 'tab-party').count() == 0 and T(pB, 'tab-log').count() == 0)
    check('W1-AC2 right after claiming, the page shows Fight (tab-status selected, view-status shown)',
          selected_tab(pB) == 'status' and shown(T(pB, 'view-status')), (selected_tab(pB), T(pB, 'view-status').count()))
    check('W1-AC1 Sheet is the old Edit view (tab-edit opens view-edit)', (tab(pB, 'edit') or True) and shown(T(pB, 'view-edit')))
    tab(pB, 'status')
    check('W1-AC1 the GM still has six tabs while the player has four', tab_ids(pA) == SIX, tab_ids(pA))
    pB.screenshot(path=f'{SHOTS}/fight-390.png', full_page=True)

    # release by the GM brings the Party tab back and shows it
    mid = S['marcus']
    tab(pA, 'party')
    rel = pA.locator(f'[data-testid="party-release"][data-id="{mid}"]')
    if not check('W1-AC2 setup: the GM has a release button for Marcus (party-release)', rel.count() > 0, rel.count()):
        return
    rel.first.click()
    wait_for(lambda: T(pB, 'tab-party').count() == 1, 10, page=pB)
    t = tabs_of(pB)
    check('W1-AC2 after the GM releases the crawler the player has six tabs again', t == [[i, l] for i, l in zip(SIX, SIX_LABELS)], t)
    check('W1-AC2 ... and the Party tab is shown (selected, view-party, claim buttons)',
          selected_tab(pB) == 'party' and shown(T(pB, 'view-party')) and T(pB, 'claim').count() >= 1, (selected_tab(pB), T(pB, 'claim').count()))
    check('W1-AC2 ... and the party strip is gone', T(pB, 'party-strip').count() == 0 or not shown(T(pB, 'party-strip')))
    claim(pB, 'Marcus')
    wait_for(lambda: T(pB, 'tab-party').count() == 0, 10, page=pB)
    check('W1-AC2 claiming again lands on Fight again', selected_tab(pB) == 'status' and tab_ids(pB) == FOUR, (selected_tab(pB), tab_ids(pB)))
    TP.synced(pA, pB)


# ------------------------------------------------------------------ AC3 the party strip
def t_ac3():
    pA, pB = S['pA'], S['pB']
    tab(pB, 'status')
    st = T(pB, 'party-strip')
    check('W1-AC3 the Fight tab starts with a party strip (party-strip)', shown(st), st.count())
    first_top = pB.evaluate("""() => { const s = document.querySelector('[data-testid="party-strip"]'); const v = document.querySelector('[data-testid="view-status"]');
        if (!s || !v) return null; const top = s.getBoundingClientRect().top; return [...v.querySelectorAll('[data-testid]')].filter((x) => !s.contains(x)
        && !x.contains(s) && x.getClientRects().length && x.getBoundingClientRect().bottom <= top + 1).map((x) => x.getAttribute('data-testid')); }""")
    # W2-C AC1 (GM, 12 Dec 2026) moves the strip into the Party card of the Fight tab's right column
    in_party = pB.evaluate("""() => { const s = document.querySelector('[data-testid="party-strip"]');
        return !!(s && s.closest('[data-testid="view-status"]')); }""")
    check('W1-AC3 (as amended by W2-C AC1) the strip is on the Fight tab, in its Party card', in_party, first_top)
    check('W1-AC3 one party-strip-item per crawler in the party (3)', strip(pB).count() == 3, strip(pB).count())
    ids = [strip(pB).nth(i).get_attribute('data-id') for i in range(strip(pB).count())]
    # lead: party crawler ids are short record ids, not 64-hex party ids; the spec asks only for the crawler's id
    check('W1-AC3 each item carries the crawler\'s data-id (distinct, Marcus\'s among them)',
          all(ids) and len(set(ids)) == len(ids) and S['marcus'] in ids, ids)
    texts = [(strip(pB).nth(i).text_content() or '') for i in range(strip(pB).count())]
    check('W1-AC3 each item shows the short name and a health percent',
          all(re.search(n, tx, re.I) and re.search(r'\d+\s*%', tx) for n, tx in zip(('Dana', 'Marcus', 'Sam'), sorted(texts, key=lambda s: s))) or
          all(re.search(r'\d+\s*%', tx) for tx in texts) and all(any(re.search(n, tx, re.I) for tx in texts) for n in ('Dana', 'Marcus', 'Sam')), texts)
    band = pB.evaluate("""() => [...document.querySelectorAll('[data-testid="party-strip-item"]')].map((e) => {
        const cs = [e, ...e.querySelectorAll('*')].map((x) => { const c = getComputedStyle(x); return [c.color, c.backgroundColor, c.borderTopColor]; });
        return { band: e.getAttribute('data-band') || [...e.querySelectorAll('[data-band]')].map((x) => x.getAttribute('data-band'))[0] || null,
                 distinct: new Set(cs.flat().filter((c) => c && c !== 'rgba(0, 0, 0, 0)')).size }; })""")
    check('W1-AC3 each item carries a band colour (a data-band or at least two distinct colours)',
          all(b['band'] or b['distinct'] >= 2 for b in band), band)
    mine = [strip(pB).nth(i) for i in range(strip(pB).count()) if re.search(r'\bYou\b', strip(pB).nth(i).text_content() or '')]
    check('W1-AC3 only the player\'s own crawler (Marcus) is marked "You"',
          len(mine) == 1 and mine[0].get_attribute('data-id') == S['marcus'], len(mine))
    check('W1-AC3 aria-current="true" is on the crawler shown (Marcus) and on no other', current_ids(pB) == [S['marcus']], current_ids(pB))
    check('W1-AC3 the GM page (a different role) has no claimed-player strip item marked You',
          not any(re.search(r'\bYou\b', strip(pA).nth(i).text_content() or '') for i in range(strip(pA).count())))
    # select another crawler: read-only
    dana = item(pB, 'Dana')
    did = dana.get_attribute('data-id')
    dana.click()
    wait_for(lambda: current_ids(pB) == [did], 5, page=pB)
    check('W1-AC3 selecting Dana moves aria-current to her item', current_ids(pB) == [did], current_ids(pB))
    check('W1-AC3 selecting a crawler shows it on Fight (view-status, her name in the header)',
          shown(T(pB, 'view-status')) and re.search('Dana', txt(T(pB, 'app-title')) + txt(T(pB, 'party-role')) + txt(T(pB, 'view-status')), re.I) is not None,
          txt(T(pB, 'app-title')))
    live = [t for t in TP.STATUS_CONTROLS if TP.enabled(T(pB, t))]
    check('W1-AC3 another player\'s crawler is read-only: open-damage and every state-changing control are absent or disabled', not live, live)
    check('W1-AC3 ... open-damage in particular is absent or disabled', not TP.enabled(T(pB, 'open-damage')))
    check('W1-AC3 the strip stays on Fight while viewing another crawler and the tabs stay four', shown(T(pB, 'party-strip')) and tab_ids(pB) == FOUR, tab_ids(pB))
    item(pB, 'Marcus').click()
    wait_for(lambda: current_ids(pB) == [S['marcus']], 5, page=pB)
    check('W1-AC3 selecting Marcus again shows her own crawler with its controls enabled',
          current_ids(pB) == [S['marcus']] and TP.enabled(T(pB, 'open-damage')), current_ids(pB))
    # health on the strip follows a change made elsewhere
    def pct(p, n):
        m = re.search(r'(\d+)\s*%', item(p, n).text_content() or '')
        return int(m.group(1)) if m else None
    p0 = pct(pB, 'Marcus')
    TP.take_damage(pB, 'Marcus', 6)
    ok = wait_for(lambda: pct(pB, 'Marcus') is not None and pct(pB, 'Marcus') != p0, 10, page=pB)
    check('W1-AC3 the strip\'s health percent follows damage to the crawler', ok, (p0, pct(pB, 'Marcus')))
    TP.synced(pA, pB)
    tab(pB, 'status')


# ------------------------------------------------------------------ AC4 Popularity on Fight
def t_ac4():
    pB = S['pB']
    tab(pB, 'status')
    check('W1-AC4 on Floor 1 (no crawler on Floor 2 or above) there is no Popularity panel on Fight',
          pB.locator('#pop-host').count() == 0 or not shown(pB.locator('#pop-host')), pB.locator('#pop-host').count())
    tab(pB, 'edit')
    fill(T(pB, 'edit-floor'), 2)
    TP.synced(S['pA'], pB)
    tab(pB, 'status')
    host = pB.locator('#pop-host')
    wait_for(lambda: host.count() > 0, 10, page=pB)
    check('W1-AC4 a crawler on Floor 2 puts #pop-host on the Fight tab for the claimed player', shown(host), host.count())
    check('W1-AC4 ... the Popularity panel is mounted in it (not empty)', host.count() > 0 and host.first.evaluate('(e) => e.children.length > 0 && e.textContent.trim().length > 0'))
    check('W1-AC4 ... and it is at the bottom of the Fight tab', at_bottom(pB, "document.getElementById('pop-host')") == [],
          at_bottom(pB, "document.getElementById('pop-host')"))
    # also while viewing another crawler (any crawler on Floor 2+ counts)
    item(pB, 'Dana').click()
    check('W1-AC4 ... and it stays while another crawler is shown (it is the party\'s panel)', shown(pB.locator('#pop-host')), pB.locator('#pop-host').count())
    item(pB, 'Marcus').click()
    check('W1-AC4 a claimed player has no Party tab, so the panel is not duplicated there', T(pB, 'tab-party').count() == 0 and pB.locator('#pop-host').count() == 1,
          pB.locator('#pop-host').count())
    pB.screenshot(path=f'{SHOTS}/fight-pop-390.png', full_page=True)


# ------------------------------------------------------------------ AC5 Roll: recent rolls and the full log
def t_ac5():
    pA, pB = S['pA'], S['pB']
    tab(pB, 'roll')
    rr = T(pB, 'recent-rolls')
    check('W1-AC5 the Roll tab has a "Recent rolls" card (recent-rolls)', shown(rr) and re.search(r'recent rolls', txt(rr), re.I) is not None, txt(rr)[:100])
    check('W1-AC5 with no rolls yet it says "No rolls yet." (recent-rolls-empty) and has no recent-roll-row',
          shown(T(pB, 'recent-rolls-empty')) and re.search(r'no rolls yet\.', txt(T(pB, 'recent-rolls-empty')), re.I) and T(pB, 'recent-roll-row').count() == 0,
          (txt(T(pB, 'recent-rolls-empty')), T(pB, 'recent-roll-row').count()))
    below = pB.evaluate("""() => { const r = document.querySelector('[data-testid="recent-rolls"]'); const g = document.querySelector('[data-testid="roll-go"]');
        return !!r && !!g && r.getBoundingClientRect().top >= g.getBoundingClientRect().bottom - 1; }""")
    check('W1-AC5 the card sits below the roll controls', below)
    btn = T(pB, 'recent-rolls-all')
    check('W1-AC5 a button "All rolls" (recent-rolls-all) with aria-expanded="false"',
          shown(btn) and re.search(r'all rolls', txt(btn), re.I) and btn.first.get_attribute('aria-expanded') == 'false', (txt(btn), btn.first.get_attribute('aria-expanded')))
    roll_once(pB)
    wait_for(lambda: T(pB, 'recent-roll-row').count() >= 1, 10, page=pB)
    check('W1-AC5 after a roll the card shows a recent-roll-row and no empty text',
          T(pB, 'recent-roll-row').count() >= 1 and not shown(T(pB, 'recent-rolls-empty')), (T(pB, 'recent-roll-row').count(), T(pB, 'recent-rolls-empty').count()))
    # the party's whole feed: a roll made by the GM on another crawler shows too
    for _ in range(5):
        roll_once(pB)
    wait_for(lambda: T(pB, 'recent-roll-row').count() >= 5, 10, page=pB)
    check('W1-AC5 six rolls later the card shows the newest 5 rows only', T(pB, 'recent-roll-row').count() == 5, T(pB, 'recent-roll-row').count())
    recent = [re.sub(r'\s+', ' ', T(pB, 'recent-roll-row').nth(i).text_content() or '').strip() for i in range(T(pB, 'recent-roll-row').count())]
    check('W1-AC5 ... and the card is still below the roll controls with the result closed', pB.evaluate("""() => { const r = document.querySelector('[data-testid="recent-rolls"]');
        const g = document.querySelector('[data-testid="roll-go"]'); return !!r && !!g && r.getBoundingClientRect().top >= g.getBoundingClientRect().bottom - 1; }"""))
    check('W1-AC5 nothing of the full log is open yet (no log-row, no log-filter-all)', T(pB, 'log-row').count() == 0 and T(pB, 'log-filter-all').count() == 0)
    btn.first.click()
    wait_for(lambda: T(pB, 'log-filter-all').count() > 0, 5, page=pB)
    check('W1-AC5 "All rolls" opens today\'s full log in place: aria-expanded="true", log-filter-all, log-filter, log-row',
          btn.first.get_attribute('aria-expanded') == 'true' and shown(T(pB, 'log-filter-all')) and T(pB, 'log-filter').count() >= 1 and T(pB, 'log-row').count() >= 6,
          (btn.first.get_attribute('aria-expanded'), T(pB, 'log-filter-all').count(), T(pB, 'log-filter').count(), T(pB, 'log-row').count()))
    check('W1-AC5 ... the button now reads "Fewer rolls"', re.search(r'fewer rolls', txt(btn), re.I) is not None, txt(btn))
    check('W1-AC5 ... and the tab stays Roll (opened in place, no tab-log)', selected_tab(pB) == 'roll' and T(pB, 'tab-log').count() == 0)
    logs = [re.sub(r'\s+', ' ', T(pB, 'log-row').nth(i).text_content() or '').strip() for i in range(T(pB, 'log-row').count())]
    check('W1-AC5 each recent row has the same row text as a log row', all(r in logs for r in recent), (recent[:2], logs[:2]))
    check('W1-AC5 log-empty is not shown while there are rolls', T(pB, 'log-empty').count() == 0)
    T(pB, 'log-filter').first.click()
    only = T(pB, 'log-row').count()
    T(pB, 'log-filter-all').first.click()
    check('W1-AC5 the log filters work in place (a crawler filter, then All, brings the rows back)', T(pB, 'log-row').count() >= 6 and only <= T(pB, 'log-row').count(), (only, T(pB, 'log-row').count()))
    pB.screenshot(path=f'{SHOTS}/roll-all-390.png', full_page=True)
    btn.first.click()
    wait_for(lambda: T(pB, 'log-filter-all').count() == 0, 5, page=pB)
    check('W1-AC5 pressed again it closes: aria-expanded="false", the log is gone, the label is "All rolls" again',
          btn.first.get_attribute('aria-expanded') == 'false' and T(pB, 'log-filter-all').count() == 0 and T(pB, 'log-row').count() == 0
          and re.search(r'all rolls', txt(btn), re.I) is not None, (btn.first.get_attribute('aria-expanded'), txt(btn)))
    btn.first.click()
    pB.reload()
    pB.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
    tab(pB, 'roll')
    check('W1-AC5 open or closed is held in memory only: after a reload it is closed',
          T(pB, 'recent-rolls-all').first.get_attribute('aria-expanded') == 'false' and T(pB, 'log-filter-all').count() == 0)
    # a player's roll shows for the GM's own recent feed too (the party's whole feed): GM page has the log tab as today
    tab(pA, 'log')
    check('W1-AC5 the GM keeps the Log tab (view-log, log-filter-all) as today', shown(T(pA, 'view-log')) and shown(T(pA, 'log-filter-all')))
    tab(pA, 'party')


# ------------------------------------------------------------------ AC6 Sheet holds the code
def t_ac6():
    pA, pB = S['pA'], S['pB']
    tab(pB, 'status')
    check('W1-AC6 the crawler code fold is not on Fight', T(pB, 'crawler-code-fold').count() == 0, T(pB, 'crawler-code-fold').count())
    tab(pB, 'edit')
    fold = T(pB, 'crawler-code-fold')
    check('W1-AC6 the claimed player\'s Sheet tab has one crawler-code-fold (a <details>)',
          fold.count() == 1 and shown(fold) and fold.first.evaluate('(e) => e.tagName === "DETAILS"'), fold.count())
    below = at_bottom(pB, "document.querySelector('[data-testid=crawler-code-fold]')")
    check('W1-AC6 ... at the bottom of the Sheet tab', below == [], below)
    check('W1-AC6 ... folded to start with, summary "Show character code" (V2-AC4 behaviour, ZA2 words)',
          fold.count() == 1 and not fold.first.evaluate('(e) => e.open') and re.search(r'show character code', txt(fold.first.locator('summary')), re.I) is not None)
    fold.first.locator('summary').first.click()
    top = T(pB, 'crawler-code-top')
    v = top.first.input_value() if top.count() and top.first.evaluate('(e) => "value" in e') else txt(top)
    check('W1-AC6 opening it shows the DCT1. code (crawler-code-top)', shown(top) and (v or '').startswith('DCT1.'), (v or '')[:30])
    tx = txt(T(pB, 'view-edit'))
    check('W1-AC6 the Sheet tab has no "Move … to another device" export box, so the code shows once',
          not re.search(r'to another device', tx, re.I) and T(pB, 'crawler-code-top').count() == 1, (T(pB, 'crawler-code-top').count(), tx[-200:]))
    # another player's crawler on Sheet: no fold (V2-AC3)
    tab(pB, 'status')
    item(pB, 'Dana').click()
    tab(pB, 'edit')
    check('W1-AC6 on another player\'s crawler the Sheet has no fold and no code (V2-AC3)', T(pB, 'crawler-code-fold').count() == 0 and T(pB, 'crawler-code-top').count() == 0)
    tab(pB, 'status')
    item(pB, 'Marcus').click()
    # the GM is unchanged: fold on Status, export box on Edit
    tab(pA, 'party')
    pA.locator('[data-testid="party-row-name"]').filter(has_text='Marcus').first.click()
    tab(pA, 'status')
    check('W1-AC6 for the GM nothing changes: the fold is on Status', T(pA, 'crawler-code-fold').count() == 1, T(pA, 'crawler-code-fold').count())
    tab(pA, 'edit')
    check('W1-AC6 for the GM nothing changes: the Edit tab still has "Move … to another device"',
          re.search(r'to another device', txt(T(pA, 'view-edit')), re.I) is not None)
    tab(pA, 'party')


# ------------------------------------------------------------------ AC7 style, targets, scroll, axe, CSP
def box(loc):
    b = loc.bounding_box()
    return (round(b['width'], 1), round(b['height'], 1)) if b else None


def t_ac7():
    state = S['B'].storage_state()
    pid, base = S['pid'], S['base']
    for vp in ((390, 800), (1200, 900)):
        for scheme in ('light', 'dark'):
            tag = f'{vp[0]} {scheme}'
            C = TP.new_ctx(f'w1-{vp[0]}-{scheme}', vp=vp, scheme=scheme, state=state)
            p = C.new_page()
            p.goto(f'{base}/p/{pid}')
            p.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
            TP.synced(p)
            check(f'W1-AC7 the saved player session still has four tabs ({tag})', tab_ids(p) == FOUR, tab_ids(p))
            if vp[0] == 390:
                tl = p.evaluate("""() => [...document.querySelectorAll('[data-testid^="tab-"][role=tab]')].map((e) => { const r = e.getBoundingClientRect();
                    return [Math.round(r.left), Math.round(r.right), Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]; })""")
                check('W1-AC7 the phone tab bar fits four tabs at 390 px (all inside the viewport)',
                      len(tl) == 4 and all(l >= -1 and r <= 391 for l, r, _, _ in tl), tl)
                check('W1-AC7 each of the four tabs is at least 44 px wide and 44 px tall at 390 px',
                      len(tl) == 4 and all(w >= 43.5 and h >= 43.5 for _, _, w, h in tl), tl)
                sz = [box(strip(p).nth(i)) for i in range(strip(p).count())]
                check('W1-AC3 W1-AC7 every party-strip-item is at least 44 px wide and tall at 390 px',
                      len(sz) == 3 and all(s and s[0] >= 43.5 and s[1] >= 43.5 for s in sz), sz)
                strip_box = p.evaluate("""() => { const s = document.querySelector('[data-testid="party-strip"]'); const r = s.getBoundingClientRect();
                    return [r.left, r.right, s.scrollWidth, s.clientWidth]; }""")
                check('W1-AC3 the strip wraps inside the 390 px viewport (no inner or page sideways scroll)',
                      strip_box[0] >= -1 and strip_box[1] <= 391 and strip_box[2] <= strip_box[3] + 1, strip_box)
            for t in FOUR:
                tab(p, t)
                if t == 'roll':
                    T(p, 'recent-rolls-all').first.click()  # the full log open is the widest Roll layout
                    wait_for(lambda: T(p, 'log-row').count() > 0, 5, page=p)
                if t == 'edit':
                    fold = T(p, 'crawler-code-fold')
                    if fold.count():
                        fold.first.locator('summary').first.click()
                if vp[0] == 390:
                    ok, sw = no_sideways(p)
                    check(f'W1-AC3 W1-AC7 no horizontal scroll on {t} at 390 px ({scheme})', ok, sw)
                v = TP.axe(p)
                check(f'W1-AC7 axe-core: the claimed player\'s {t} tab has no violations ({tag})', not v, '; '.join(v)[:700])
                if t == 'status' and scheme == 'light':
                    p.screenshot(path=f'{SHOTS}/player-fight-{vp[0]}.png', full_page=True)
            C.close()
    # the style: Bungee for headings, Barlow body (the same fonts as the rest)
    C = TP.new_ctx('w1-fonts', vp=(390, 800), state=state)
    p = C.new_page()
    p.goto(f'{base}/p/{pid}')
    p.locator('[data-testid="party-strip-item"]').first.wait_for(timeout=15000)
    fam = p.evaluate("""() => getComputedStyle(document.body).fontFamily + ' | ' + getComputedStyle(document.querySelector('[data-testid="party-strip-item"]')).fontFamily""")
    check('W1-AC7 the party strip uses the site fonts (Barlow or Bungee)', re.search(r'barlow|bungee', fam, re.I) is not None, fam)
    C.close()


def main():
    print('# test_player_tabs.py (SPEC W1) against wrangler dev, demo config', flush=True)
    if not check('W1 dist/site is built (node build.mjs)', os.path.isfile(TP.SITE + '/tracker/index.html'), TP.SITE):
        return finish()
    server = TP.Server()
    server.log.close()
    server.log = open(REPORTS + '/player-tabs-wrangler.log', 'w')
    atexit.register(server.cleanup)
    try:
        server.start()
    except Exception as e:  # noqa: BLE001
        check('W1 wrangler dev starts with the demo config', False, e)
        server.cleanup()
        return finish()
    S['base'] = server.base
    print(f'# server {server.base}', flush=True)
    try:
        with TP.sync_playwright() as pw:
            S['browser'] = pw.chromium.launch()
            section('W1 setup', t_setup)
            if 'pB' in S:
                section('W1-AC1 W1-AC2', t_ac1_ac2)
                section('W1-AC3', t_ac3)
                section('W1-AC4', t_ac4)
                section('W1-AC5', t_ac5)
                section('W1-AC6', t_ac6)
                section('W1-AC7', t_ac7)
            S['browser'].close()
        check('W1-AC7 zero CSP violations during the whole run', not TP.CSP_VIOLATIONS, TP.CSP_VIOLATIONS[:10])
        check('W1-AC7 nothing requested from another origin', not TP.OUTSIDE, sorted(set(TP.OUTSIDE))[:10])
        check('W1 zero console errors and page errors', not TP.ERRORS, '\n'.join(TP.ERRORS[:20]))
    finally:
        server.cleanup()
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_player_tabs.json', 'w') as f:
        json.dump({'suite': 'test_player_tabs', 'passed': passed, 'failed': failed, 'metrics': {}}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
