#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZD on the live table app (wrangler dev with the board-table test config and a test
Access setup): the party page's Sheet tab (ZD4 the "Background" section, ZD16 the party chips) and the builder flows
that need the real table (ZD1 a ?new=1 draft kept and cleared by a real save, ZD2 a saved character opened for edit,
ZD6-AC2 the "Not saved yet" line, ZD7 a first name to save, ZD9 a character that is not there). Written from
docs/SPEC.md "Workstream ZD", the "Fix (AC)" bullets of reports/review-zd.md and the pages as they were before it
(commit 7f53ae3); nothing here reads the ZD build. The static builder checks are tests/e2e/builder/test_zd_builder.py
(its helpers and readings ZDB1..ZDB16 are reused here).

Usage: node build.mjs && python3 tests/e2e/table/test_zd_table.py
Writes reports/test_zd_table.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh globs tests/e2e/table/test_*.py with a dist/site argument; this suite ignores it.

The scenario: the DM starts "ZD Main" (with its three seeded sample crawlers) and adds Ann and Bea. Ann saves Juno (the
golden crawler 1, renamed; its baggage: trauma "Lost a finger to a table saw", loose ends "Unpaid tab", regrets "Never
learned to swim", clothing "Work boots, overalls", pocket items "Lighter", odd item "Tape measure") and Kestrel, and
brings Juno into ZD Main from the join screen. Bea has no character. Names are invented; no dice are rolled.

Readings (where the spec leaves a detail open):
ZDT1 ZD4 the section is the drawn element testid sheet-baggage on Ann's Sheet tab (tab-edit), its text holds
     "Background", and it holds six fields found by their labels: "Past trauma", "Loose ends", "Regrets", "Clothing",
     "Pocket items" and "Odd item" (exact label text). "Shows the text it was saved with": each field's value is the
     builder's text. "Lets the owner edit ... saved with the existing edit op": after a new value and a blur (Tab), the
     page sends one WebSocket op of type "edit" whose value is the new text, and the text is there after a reload. "At
     most 400 characters": a 400-character text is kept whole; after 450 characters are entered, at most 400 are kept.
     "Plain text": "<b>bold</b> & co" comes back as those characters, with no <b> drawn inside the section.
ZDT2 ZD16 "not buttons (plain text)": inside the Sheet view (view-edit) no drawn element of the party strip
     (party-strip) is a <button>, an <a href> or has role=button; a teammate's name (Dana, a seeded sample) is drawn as
     text there. Clicking it leaves the Sheet tab open (view-edit drawn) and the header title (app-title) "Juno" (or "Crawler Juno").
ZDT3 ZD16 "The header always names the player's own crawler": also on Fight, after Ann selects Dana in the party strip
     (W1-AC3 keeps switching there, read-only), app-title still reads "Juno". (Open question in the report.)
ZDT4 ZD1/ZD6/ZD7 on the real table use /builder/?new=1; a finished crawler is put in through window.__dccBuilder.draft()
     as the builder suites do (ZDB readings). "No save" = no POST or PUT to /api/characters from the page, and Bea's
     GET /api/characters lists no character afterwards.
ZDT5 ZD9 a well-formed id that is not Ann's (zdmissing0123456789) answers 404 for GET /api/characters/<id>.
ZDT6 ZD17-AC5 (added for spec ZD17, written from docs/SPEC.md ZD17 and docs/KIT-UI.md before the ZD17 build): on Ann's
     Gear tab (tab-kit) the Hand 1 cell is [data-testid="kit-pos"][data-slot="held1"], data-filled "true", its text naming
     "Warhammer"; "the carried list" is the kit-item rows (KIT-UI: pack, Hotlist and equipped), so there are exactly four,
     one each named (kit-item-name) "Warhammer", "Work boots, overalls", "Lighter" and "Tape measure". "The Fight tab's
     attack line for that weapon skill is unchanged": on Fight (tab-status, W2-C) exactly one fight-action names
     Warhammer (the held item, which has no weapon block, adds no second attack) and it still reads the golden 1 line,
     "+5" to hit and "1d10 + 1d2 + 2" damage (the numbers of tests/golden/builder_golden.json crawler 1).
     ZD17-AC4 in the browser: after a reload, and again after the ZD4 Background edits, still exactly those four rows.
"""
import sys, os, re, json, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
sys.path.insert(0, ROOT + '/tests/e2e/builder')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
from zf_phone import open_fold  # noqa: E402  (SPEC ZF)
import zc_live as Z  # noqa: E402  (servers' helpers: new_game, api, settle, ctx_for, party_ready, tab, watch, ops, make_code)
import test_zd_builder as B  # noqa: E402  (builder helpers and readings ZDB1..ZDB16)
from playwright.sync_api import sync_playwright  # noqa: E402

R = V.Suite('test_zd_table')
check, section, T, S = R.check, R.section, V.T, R.S
norm = Z.norm
GM, ANN, BEA = Z.GM, Z.ANN, Z.BEA
EMAILS = [GM, ANN, BEA]
BAGGAGE = [('Past trauma', 'Lost a finger to a table saw'), ('Loose ends', 'Unpaid tab'), ('Regrets', 'Never learned to swim'),
           ('Clothing', 'Work boots, overalls'), ('Pocket items', 'Lighter'), ('Odd item', 'Tape measure')]
MISSING_ID = 'zdmissing0123456789'


def t_setup(b):
    G = Z.ctx_for(R, b, S, GM, 'gm')
    S['G'] = G
    S['pid'] = Z.new_game(R, b, S, G, 'ZD Main')
    h = G.new_page()
    h.goto(S['base'] + '/run/')
    for email in (ANN, BEA):
        r = Z.api(h, 'POST', f'/api/parties/{S["pid"]}/members', json.dumps({'email': email}))
        check(f'ZD setup: the DM adds {email} to ZD Main', r[0] in (200, 201), r)
    h.close()
    S['A'] = Z.ctx_for(R, b, S, ANN, 'ann', vp=(390, 800))
    S['B'] = Z.ctx_for(R, b, S, BEA, 'bea', vp=(390, 800))
    a = S['A'].new_page()
    Z.settle(a, S['base'] + '/play/', 200)
    for name, no in (('Juno', '7310042'), ('Kestrel', '7310047')):
        r = Z.api(a, 'POST', '/api/characters', json.dumps({'code': Z.make_code('DCC5', name, no, gid=1)}))
        check(f'ZD setup: Ann saves {name}', r[0] == 201 and r[1] and r[1].get('id'), r)
        S['id_' + name] = r[1].get('id') if r[1] else None
    a.close()
    a = S['A'].new_page()
    Z.settle(a, f'{S["base"]}/p/{S["pid"]}')
    V.wait_for(lambda: V.shown(T(a, 'join-screen')), 15, page=a)
    pick = a.locator('[data-testid="join-bring-pick"]').filter(has_text='Juno')
    ok = False
    if V.wait_for(lambda: pick.count() > 0, 10, page=a):
        pick.first.click()
        ok = V.wait_for(lambda: not V.shown(T(a, 'join-screen')) and 'Juno' in V.txt(T(a, 'app-title')), 20, page=a)
    check('ZD setup: Ann brings Juno into ZD Main', ok, V.txt(T(a, 'app-title')))
    a.close()
    if not ok:
        raise RuntimeError('Juno is not in the game')


# ------------------------------------------------------------------ ZD4
def sheet(p):
    Z.settle(p, f'{S["base"]}/p/{S["pid"]}')
    Z.party_ready(p)
    Z.tab(p, 'edit')
    V.wait_for(lambda: V.shown(T(p, 'view-edit')), 10, page=p)
    V.wait_for(lambda: T(p, 'sheet-baggage').count() > 0, 8, page=p)
    open_fold(p, 'sheet-fold-background')  # ZF7-AC1: the player's Background is a fold, closed at first


def bag_values(p):
    box = T(p, 'sheet-baggage')
    out = {}
    for label, _ in BAGGAGE:
        f = box.first.get_by_label(label, exact=True) if box.count() else None
        out[label] = f.first.input_value() if f is not None and f.count() and f.first.is_visible() else None
    return out


def t_baggage(b):
    a = Z.watch(S['A'].new_page())
    sheet(a)
    box = T(a, 'sheet-baggage')
    V.wait_for(lambda: V.shown(box), 8, page=a)
    if not check('ZD4-AC1 ZDT1 Ann\'s Sheet tab shows the "Background" section (sheet-baggage)', V.shown(box)
                 and 'Background' in V.txt(T(a, 'sheet-fold-background')),  # ZF7-AC1: the heading is the fold's summary
                 V.txt(box)[:200]):
        a.close()
        return
    vals = bag_values(a)
    check('ZD4-AC1 ZDT1 the section has the six fields: Past trauma, Loose ends, Regrets, Clothing, Pocket items, Odd item',
          all(v is not None for v in vals.values()), vals)
    for label, want in BAGGAGE:
        check(f'ZD4-AC2 ZDT1 brought from the builder, "{label}" shows the text it was saved with ("{want}")', vals.get(label) == want, vals.get(label))
    long400 = ('A long story about the night the stairwell opened, told slowly. ' * 7)[:399] + 'Z'
    edits = {'Past trauma': long400, 'Regrets': '<b>bold</b> & co'}
    for label, text in edits.items():
        f = box.first.get_by_label(label, exact=True)
        n0 = len(a.frames_out)
        f.first.fill(text)
        f.first.press('Tab')
        sent = V.wait_for(lambda: [o for o in Z.ops(a, n0, 'edit') if o.get('value') == text], 10, page=a)
        check(f'ZD4-AC1 ZDT1 editing "{label}" sends one edit op with the new text', sent and len(sent) == 1, Z.ops(a, n0))
        a.wait_for_timeout(400)
        box = T(a, 'sheet-baggage')
    f = box.first.get_by_label('Loose ends', exact=True)
    f.first.fill('x' * 450)
    f.first.press('Tab')
    a.wait_for_timeout(1200)
    a.close()
    a = S['A'].new_page()
    sheet(a)
    V.wait_for(lambda: V.shown(T(a, 'sheet-baggage')), 8, page=a)
    vals = bag_values(a)
    check('ZD4-AC1 ZDT1 after a reload a 400-character Past trauma is kept whole', vals.get('Past trauma') == long400,
          (len(vals.get('Past trauma') or ''), (vals.get('Past trauma') or '')[:60]))
    check('ZD4-AC1 ZDT1 plain text: "<b>bold</b> & co" comes back as typed', vals.get('Regrets') == '<b>bold</b> & co', vals.get('Regrets'))
    bold = T(a, 'sheet-baggage').first.evaluate('(e) => e.querySelectorAll("b, strong").length') if T(a, 'sheet-baggage').count() else -1
    check('ZD4-AC1 ZDT1 ... and draws no <b> from it', bold == 0 or (bold > 0 and 'bold' not in ''.join(
        T(a, 'sheet-baggage').first.evaluate('(e) => [...e.querySelectorAll("b, strong")].map((x) => x.textContent)'))), bold)
    lo = vals.get('Loose ends')
    check('ZD4-AC1 ZDT1 at most 400 characters: 450 entered, at most 400 kept', lo is not None and len(lo) <= 400 and lo != 'Unpaid tab',
          len(lo or ''))
    a.close()


# ------------------------------------------------------------------ ZD17
ZD17_ITEMS = ['Warhammer', 'Work boots, overalls', 'Lighter', 'Tape measure']


def gear_tab(p):
    Z.settle(p, f'{S["base"]}/p/{S["pid"]}')
    Z.party_ready(p)
    Z.tab(p, 'kit')
    V.wait_for(lambda: p.locator('[data-testid="kit-pos"][data-slot="held1"]').count() > 0, 10, page=p)


def gear_rows(p):
    return [norm(x) for x in p.locator('[data-testid="kit-item"]:visible [data-testid="kit-item-name"]').all_inner_texts()]


def t_gear(b):
    a = S['A'].new_page()
    gear_tab(a)
    hand = a.locator('[data-testid="kit-pos"][data-slot="held1"]')
    V.wait_for(lambda: hand.count() and hand.first.get_attribute('data-filled') == 'true', 8, page=a)
    check('ZD17-AC5 ZDT6 setup: Ann\'s Gear tab (tab-kit) shows the Hand 1 cell', hand.count() == 1, Z.tabs_of(a))
    check('ZD17-AC5 ZDT6 after Bring, Hand 1 holds the starting weapon Warhammer',
          hand.count() == 1 and hand.first.get_attribute('data-filled') == 'true' and 'Warhammer' in V.txt(hand),
          (hand.first.get_attribute('data-filled') if hand.count() else None, V.txt(hand)))
    rows = gear_rows(a)
    for name in ZD17_ITEMS[1:]:
        check(f'ZD17-AC5 ZDT6 the carried list shows "{name}"', rows.count(name) == 1, rows)
    check('ZD17-AC5 ZDT6 the list holds exactly the weapon and the three plain items', sorted(rows) == sorted(ZD17_ITEMS), rows)
    Z.tab(a, 'status')
    acts = a.locator('[data-testid="view-status"] [data-testid="fight-action"]')
    V.wait_for(lambda: acts.count() > 0, 10, page=a)
    names = [norm(x) for x in acts.all_inner_texts()]
    wh = [n for n in names if re.search(r'\bWarhammer\b', n)]
    check('ZD17-AC5 ZDT6 the Fight tab still has one Warhammer attack (the held item adds no second one)', len(wh) == 1, names)
    line = wh[0] if wh else ''
    check('ZD17-AC5 ZDT6 ... and its attack line is unchanged: d20 +5, then 1d10 + 1d2 + 2',
          re.search(r'\+\s?5\b', line) is not None and re.search(r'1d10\s?\+\s?1d2\s?\+\s?2', line) is not None, names)
    a.close()
    a = S['A'].new_page()
    gear_tab(a)
    V.wait_for(lambda: len(gear_rows(a)) >= 4, 8, page=a)
    rows = gear_rows(a)
    check('ZD17-AC4 ZDT6 after a reload the Gear tab still has exactly the four items (none added again)', sorted(rows) == sorted(ZD17_ITEMS), rows)
    a.close()


def t_gear_after_edits(b):
    a = S['A'].new_page()
    gear_tab(a)
    V.wait_for(lambda: len(gear_rows(a)) >= 4, 8, page=a)
    rows = gear_rows(a)
    check('ZD17-AC4 ZDT6 after the Background edits the Gear tab still has exactly the four items', sorted(rows) == sorted(ZD17_ITEMS), rows)
    a.close()


# ------------------------------------------------------------------ ZD16
STRIP = """() => { const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const v = document.querySelector('[data-testid="view-edit"]'); if (!v || !vis(v)) return null;
    const strips = [...v.querySelectorAll('[data-testid="party-strip"]')].filter(vis);
    const inner = strips.flatMap((s) => [s, ...s.querySelectorAll('*')]).filter(vis);
    const act = inner.filter((e) => e.tagName === 'BUTTON' || (e.tagName === 'A' && e.hasAttribute('href')) || e.getAttribute('role') === 'button');
    return { strips: strips.length, active: act.length, text: strips.map((s) => s.innerText.replace(/\\s+/g, ' ').trim()).join(' | ') }; }"""


def t_chips(b):
    a = S['A'].new_page()
    sheet(a)
    st = a.evaluate(STRIP)
    check('ZD16-AC1 ZDT2 setup: Ann\'s Sheet tab is open', st is not None, st)
    check('ZD16-AC1 ZDT2 the party chips on a claimed player\'s Sheet tab are not buttons', st is not None and st['active'] == 0, st)
    view = T(a, 'view-edit').first
    dana = view.get_by_text(re.compile(r'\bDana\b')).filter(visible=True)
    if check('ZD16-AC1 ZDT2 ... the teammate Dana is still named there, as text', dana.count() >= 1, st):
        try:
            dana.first.click(timeout=3000)
        except Exception:  # noqa: BLE001
            pass
        a.wait_for_timeout(600)
        check('ZD16-AC1 ZDT2 tapping Dana on the Sheet tab leaves the Sheet tab open', V.shown(T(a, 'view-edit')) and not V.shown(T(a, 'view-status')),
              Z.tabs_of(a))
        check('ZD16-AC2 ZDT2 ... and the header still names Juno', re.fullmatch(r'(Crawler )?Juno', norm(V.txt(T(a, 'app-title')))), V.txt(T(a, 'app-title')))
    a.close()
    a = S['A'].new_page()
    Z.settle(a, f'{S["base"]}/p/{S["pid"]}')
    Z.party_ready(a)
    Z.tab(a, 'status')
    item = a.locator('[data-testid="party-strip-item"]:visible').filter(has_text='Dana')
    if check('ZD16-AC2 ZDT3 setup: Fight shows Dana in the party strip', item.count() >= 1):
        item.first.click()
        a.wait_for_timeout(600)
        check('ZD16-AC2 ZDT3 after selecting Dana on Fight the header still names Juno', re.fullmatch(r'(Crawler )?Juno', norm(V.txt(T(a, 'app-title')))),
              V.txt(T(a, 'app-title')))
    a.close()


# ------------------------------------------------------------------ ZD1, ZD6-AC2, ZD7 on the real table
def builder(ctx, path):
    p = ctx.new_page()
    p.posts = []
    p.on('request', lambda r: r.method in ('POST', 'PUT') and '/api/characters' in r.url and p.posts.append(r.method + ' ' + r.url))
    Z.settle(p, S['base'] + path, 400)
    p.wait_for_selector('#card', state='attached', timeout=10000)
    return p


def my_names(p):
    r = Z.api(p, 'GET', '/api/characters')
    if r[0] != 200 or not isinstance(r[1], dict):
        return None
    return [c.get('name') for k in ('unplaced', 'placed') for c in (r[1].get(k) or [])]


def t_name(b):
    p = builder(S['B'], '/builder/?new=1')
    B.fill_live(p, B.draft(1, n=''))
    B.go_last(p)
    B.click_save(p)
    check('ZD7-AC1 ZDT4 live: a blank first name sends no save', not p.posts, p.posts)
    check(f'ZD7-AC1 ZDT4 live: ... and says "{B.NAME_LINE}"', B.NAME_LINE in B.save_msg(p), B.save_msg(p))
    check('ZD7-AC1 ZDT4 live: ... First name is aria-invalid', B.aria_invalid(p, '#f-n') == 'true', B.aria_invalid(p, '#f-n'))
    check('ZD7-AC1 ZDT4 live: ... and Bea still has no character', my_names(p) == [], my_names(p))
    # ZD1 keeps this unsaved draft on the device; drop it so t_new starts from a blank ?new=1.
    p.evaluate("() => localStorage.removeItem('dccgen-new.v1')")
    p.close()


def t_new(b):
    p = builder(S['B'], '/builder/?new=1')
    B.start_who(p)
    for j in (0, 1, 2):
        B.answer(p, j)
    before = B.qline(p)
    p.reload()
    p.wait_for_selector('#card', state='attached')
    p.wait_for_timeout(600)
    check('ZD1-AC2 ZD1-AC5 live: a reload of /builder/?new=1 reopens the draft on Question 4', B.qline(p) == before == 'Question 4 of 8', (before, B.qline(p)))
    check(f'ZD1-AC2 live: ... saying "{B.KEPT_LINE}"', B.KEPT_LINE in B.page_text(p), B.page_text(p)[:300])
    B.fill_live(p, B.draft(1, n='Wren', no='7310050'))
    B.go_last(p)
    kept_before = check('ZD1-AC1 ZDB2 live: the finished draft is kept under dccgen-new.v1 before its save', B.kept(B.ls(p, 'dccgen-new.v1')))
    st = p.evaluate(B.LAST)
    was = check('ZD6-AC2 live: before the first save "Not saved yet. ..." is drawn', st['notSaved'] >= 1, st)
    B.click_save(p)
    V.wait_for(lambda: 'Saved' in B.save_msg(p), 8, page=p)
    check('ZD1-AC1 setup live: Bea saves Wren', 'Saved' in B.save_msg(p) and 'Wren' in (my_names(p) or []), (B.save_msg(p), my_names(p)))
    check('ZD1-AC1 ZDB2 live: dccgen-new.v1 is cleared by the save', kept_before and B.cleared(B.ls(p, 'dccgen-new.v1')), B.ls(p, 'dccgen-new.v1'))
    st = p.evaluate(B.LAST)
    check('ZD6-AC2 live: after the save the "Not saved yet" line is gone', was and st['notSaved'] == 0, st)
    p.close()
    p = builder(S['B'], '/builder/?new=1')
    check('ZD1-AC1 live: a new /builder/?new=1 after the save starts blank', B.h2(p) == B.H2_PATH and B.KEPT_LINE not in B.page_text(p), B.h2(p))
    p.close()


def t_edit(b):
    kid = S.get('id_Kestrel')
    if not check('ZD2 setup live: Kestrel\'s id is known', kid):
        return
    p = builder(S['A'], f'/builder/?character={kid}')
    V.wait_for(lambda: B.h2(p) not in (None, B.H2_PATH), 8, page=p)
    check('ZD2-AC2 live: a finished saved character opens on Finish', B.h2(p) == B.H2_FINISH, B.h2(p))
    st = B.heads(p)
    check('ZD2-AC4 live: the <h1> reads "Edit Kestrel" and the <title> "Edit Kestrel · Make a character"',
          st['h1'] == ['Edit Kestrel'] and st['title'] == 'Edit Kestrel · Make a character', st)
    p.close()


def t_missing(b):
    p = S['A'].new_page()
    Z.settle(p, f'{S["base"]}/builder/?character={MISSING_ID}', 800)
    r = Z.api(p, 'GET', f'/api/characters/{MISSING_ID}')
    check('ZD9 setup live (ZDT5): GET /api/characters/<unknown id> answers 404', r[0] == 404, r)
    V.wait_for(lambda: p.evaluate(B.MISSING)['n'] > 0, 8, page=p)
    st = p.evaluate(B.MISSING)
    check('ZD9-AC1 live: character-missing says "That character isn\'t in your list any more."',
          st['n'] == 1 and "That character isn't in your list any more." in norm(st['text']), st)
    check('ZD9-AC1 live: ... links to /play/ and /builder/?new=1', '/play/' in st['links'] and '/builder/?new=1' in st['links'], st['links'])
    check('ZD9-AC1 ZDB12 live: ... and no builder steps', st['steps'] == 0 and not st['path'], st)
    p.close()


def main():
    print('# test_zd_table.py (SPEC Workstream ZD, table app) against wrangler dev', flush=True)
    v8cov.reset()
    if not check('ZD dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=EMAILS, gm=GM, tag='zd-table')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('ZD wrangler dev starts (table config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'], S['tokens'] = srv.base, srv.tokens
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('ZD setup', t_setup, b)
            if S.get('pid') and S.get('A'):
                section('ZD17 gear', t_gear, b)
                section('ZD4 background', t_baggage, b)
                section('ZD17 gear after edits', t_gear_after_edits, b)
                section('ZD16 chips', t_chips, b)
                section('ZD7 name live', t_name, b)
                section('ZD1 ZD6 new live', t_new, b)
                section('ZD2 edit live', t_edit, b)
                section('ZD9 missing live', t_missing, b)
            b.close()
    finally:
        srv.cleanup()
    R.check('ZD table builder suite errors (ZDB) are empty', not B.ERRORS, B.ERRORS[:10])
    R.final_checks('ZD table')
    R.finish()


if __name__ == '__main__':
    main()
