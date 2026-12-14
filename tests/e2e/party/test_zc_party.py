#!/usr/bin/env python3
"""Browser tests for SPEC Workstream ZC on the party page /p/<id> of the table app (`wrangler dev`, table config, test
Access setup; tests/support/zc_live.py builds the game): ZC2-AC2 (a player who has not picked a crawler), ZC2-AC3 (the
Sheet tab for a claimed player), ZC2-AC4 (party rows at 360 to 430 px) and ZC3-AC1 (spells that are off the Hotlist on
the Fight tab). Written from docs/SPEC.md "Workstream ZC" and the page as it was before it (commit dbb93f8); nothing
here reads the ZC build.

Usage: node build.mjs && python3 tests/e2e/party/test_zc_party.py
Writes reports/test_zc_party.json. Every check id starts with the AC id it covers. Exit 1 on any failure.
scripts/test.sh runs the party suites by name: it needs a line for this file in its "live party" step.

Readings (where the spec leaves a detail open):
ZCP1 ZC2-AC2 "no crawler card is selected": no [aria-current="true"] and no .sel inside party-list. "Header sub-line":
     app-sub (or an element of the header whose own text is exactly "Pick your crawler below"); the header outside the
     h1 holds no "#<crawler number>". "'This is me' appears once per crawler": the buttons whose text starts "This is me"
     (testid claim or join-claim) number one per unclaimed crawler (the party rows without a party-row-claimed chip)
     and every one is inside join-screen; none outside it.
ZCP2 ZC2-AC3 edit-level-plus and edit-ai-plus are present on the Sheet tab and disabled; edit-dm-raises reads "Your DM
     raises these." The forbidden refusal is brought out by taking `disabled` off the button in the page and pressing it
     (a stale screen); the toast (testid toast) then reads "Only your DM can raise that." The heading is an h2 or h3
     reading "<name>'s sheet" (Juno), and no heading starts "Edit ".
ZCP3 ZC2-AC4 "meta never breaks between a word and its number": every "Floor N" and "Level N" in party-row-meta lies on
     one line (one client rect for a Range over it). "Do not overlap any text": the bounding boxes of party-row-claimed
     and sample-chip intersect no text of the row (name, meta, band, health) and no other chip (area > 1 px).
ZCP4 ZC3-AC1 Ann is claimed to Juno, who has the Spell skill Heal and an empty Hotlist. Out of combat, hot-add-spell
     (reading "Put Heal on the Hotlist") is on her Fight tab (tab-status). Pressing it puts Heal on the Hotlist (Gear tab's
     kit-spell-hot aria-pressed true) and it goes away. While In combat (the DM starts a fight on the board) with Heal not on
     the Hotlist: one fight-spell-off line, "Heal isn't on your Hotlist, so it can't be cast in a fight. Add it between
     fights on the Gear tab.", and no Heal in the attacks list (fight-action). With Heal on the Hotlist: no
     fight-spell-off and Heal is a fight-action.
"""
import sys, os, re, atexit

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4
import v8cov  # noqa: E402
import vcommon as V  # noqa: E402
import zc_live as Z  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

tab = Z.tab
R = V.Suite('test_zc_party')
check, section, T, S = R.check, R.section, V.T, R.S
norm = Z.norm

def chips_and_text(p):
    return p.evaluate("""() => [...document.querySelectorAll('[data-testid="party-row"]')].map((row) => {
        const box = (e) => { const q = e.getBoundingClientRect(); return [q.left, q.top, q.right, q.bottom]; };
        const chips = [...row.querySelectorAll('[data-testid="party-row-claimed"], [data-testid="sample-chip"]')]
          .filter((e) => e.getClientRects().length > 0).map((e) => [e.textContent.trim(), ...box(e)]);
        const texts = [];
        const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT); let n;
        while ((n = w.nextNode())) { if (!n.textContent.trim()) continue;
          if (n.parentElement.closest('[data-testid="party-row-claimed"], [data-testid="sample-chip"]')) continue;
          const r = document.createRange(); r.selectNodeContents(n);
          for (const q of r.getClientRects()) if (q.width > 0) texts.push([n.textContent.trim().slice(0, 24), q.left, q.top, q.right, q.bottom]); }
        const breaks = [];
        const meta = row.querySelector('[data-testid="party-row-meta"]');
        if (meta) { const w2 = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT); let m;
          while ((m = w2.nextNode())) { const re = /(Floor|Level) \\d+/g; let x;
            while ((x = re.exec(m.textContent))) { const r = document.createRange(); r.setStart(m, x.index); r.setEnd(m, x.index + x[0].length);
              const rs = [...r.getClientRects()].filter((q) => q.width > 0);
              if (rs.length > 1 && Math.abs(rs[0].top - rs[rs.length - 1].top) > 2) breaks.push(x[0]); } } }
        return { name: (row.querySelector('[data-testid="party-row-name"]') || {}).textContent, chips, texts, breaks }; })""")


def hits(a, b):
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    return w > 1 and h > 1


# ------------------------------------------------------------------ setup
def t_setup(b):
    if not Z.build_main(R, b, S):
        raise RuntimeError('no main game')
    # a claimed player's page stays open for the later sections
    a = S['A'].new_page()
    Z.watch(a)
    Z.settle(a, f'{S["base"]}/p/{S["pid"]}')
    Z.party_ready(a)
    S['a'] = a


# ------------------------------------------------------------------ ZC2-AC2
def t_unpicked(b):
    p = S['B'].new_page()
    Z.settle(p, f'{S["base"]}/p/{S["pid"]}')
    js = T(p, 'join-screen')
    if not check('ZC2-AC2 setup: Bea (no character) sees the join screen', V.wait_for(lambda: V.shown(js), 15, page=p)):
        return
    p.wait_for_timeout(500)
    cur = p.evaluate("""() => { const l = document.querySelector('[data-testid="party-list"]'); if (!l) return null;
        return { current: l.querySelectorAll('[aria-current="true"]').length, sel: l.querySelectorAll('.sel').length,
                 rows: l.querySelectorAll('[data-testid="party-row"]').length }; }""")
    check('ZC2-AC2 ZCP1 no crawler card is selected (no aria-current="true", no .sel)', cur and cur['rows'] >= 3 and cur['current'] == 0 and cur['sel'] == 0, cur)
    head = p.evaluate("""() => { const h = document.getElementById('hdr') || document.querySelector('header'); if (!h) return null;
        const hits = [...h.querySelectorAll('*')].filter((e) => e.children.length === 0 && e.textContent.replace(/\\s+/g, ' ').trim() === 'Pick your crawler below');
        const c = h.cloneNode(true); c.querySelectorAll('h1').forEach((x) => x.remove());
        return { n: hits.length, rest: (c.innerText || '').replace(/\\s+/g, ' ') }; }""")
    check('ZC2-AC2 ZCP1 the header sub-line reads "Pick your crawler below"', head and head['n'] >= 1, head)
    check('ZC2-AC2 ZCP1 ... and shows no crawler number or name as if one were chosen', head and not re.search(r'#\d{4,}|Crawler (Dana|Marcus|Sam)', head['rest']), head)
    st = p.evaluate("""() => { const btns = [...document.querySelectorAll('button, a')].filter((e) => e.getClientRects().length > 0
          && /^This is me/.test(e.textContent.trim()));
        const free = [...document.querySelectorAll('[data-testid="party-row"]')].filter((r) => !r.querySelector('[data-testid="party-row-claimed"]')).length;
        return { n: btns.length, inside: btns.filter((e) => e.closest('[data-testid="join-screen"]')).length, free }; }""")
    check('ZC2-AC2 ZCP1 "This is me" appears once per unclaimed crawler', st['n'] == st['free'] and st['free'] >= 3, st)
    check('ZC2-AC2 ZCP1 ... and only inside join-screen', st['inside'] == st['n'], st)
    p.close()


# ------------------------------------------------------------------ ZC2-AC3
def t_sheet(b):
    a = S['a']
    V.wait_for(lambda: T(a, 'tab-edit').count() > 0, 10, page=a)
    tab(a, 'edit')
    lp, ap, hint = T(a, 'edit-level-plus'), T(a, 'edit-ai-plus'), T(a, 'edit-dm-raises')
    check('ZC2-AC3 ZCP2 the claimed player\'s edit-level-plus is present and disabled', lp.count() == 1 and lp.first.is_disabled(), lp.count())
    check('ZC2-AC3 ZCP2 ... and so is edit-ai-plus', ap.count() == 1 and ap.first.is_disabled(), ap.count())
    check('ZC2-AC3 ZCP2 edit-dm-raises reads "Your DM raises these."', V.shown(hint) and norm(V.txt(hint)) == 'Your DM raises these.', V.txt(hint))
    heads = a.evaluate("() => [...document.querySelectorAll('h2, h3')].filter((e) => e.getClientRects().length > 0).map((e) => e.textContent.trim())")
    check('ZC2-AC3 ZCP2 the Sheet heading reads "Juno\'s sheet"', any(norm(h) == "Juno's sheet" for h in heads), heads)
    check('ZC2-AC3 ZCP2 ... and no heading starts "Edit "', not any(h.startswith('Edit ') for h in heads), heads)
    # a stale screen: enable the button and press it; the server refuses with forbidden
    if lp.count():
        lp.first.evaluate('(e) => { e.disabled = false; e.removeAttribute("disabled"); }')
        lp.first.click(force=True)
        got = V.wait_for(lambda: norm(V.txt(T(a, 'toast'))) == 'Only your DM can raise that.', 6, page=a)
        check('ZC2-AC3 ZCP2 a forbidden refusal of an edit on her own crawler reads "Only your DM can raise that."', got, V.txt(T(a, 'toast')))
        check('ZC2-AC3 ZCP2 ... never "That isn\'t yours to change"', "isn't yours" not in norm(a.inner_text('body')), V.txt(T(a, 'toast')))


# ------------------------------------------------------------------ ZC2-AC4
def t_rows(b):
    for vp in ((360, 800), (390, 800), (430, 800)):
        ctx = Z.ctx_for(R, b, S, Z.GM, f'gm-rows-{vp[0]}', vp=vp)
        p = ctx.new_page()
        Z.settle(p, f'{S["base"]}/p/{S["pid"]}')
        Z.party_ready(p)
        tab(p, 'party')
        V.wait_for(lambda: p.locator('[data-testid="party-row"]').count() >= 4, 15, page=p)
        rows = chips_and_text(p)
        check(f'ZC2-AC4 ZCP3 {vp[0]} px: the Party tab lists the samples and Ann\'s crawler', len(rows) >= 4, [r['name'] for r in rows])
        br = [x for r in rows for x in r['breaks']]
        check(f'ZC2-AC4 ZCP3 {vp[0]} px: no "Floor N" or "Level N" breaks across lines', not br, br)
        bad = []
        for r in rows:
            for i, c in enumerate(r['chips']):
                for t in r['texts']:
                    if hits(c[1:], t[1:]):
                        bad.append((r['name'], c[0], t[0]))
                for d in r['chips'][i + 1:]:
                    if hits(c[1:], d[1:]):
                        bad.append((r['name'], c[0], d[0]))
        check(f'ZC2-AC4 ZCP3 {vp[0]} px: chips overlap no text and no other chip', not bad, bad)
        chips = sum(len(r['chips']) for r in rows)
        check(f'ZC2-AC4 ZCP3 {vp[0]} px: the chips are there to be checked (Sample and Claimed)', chips >= 4, chips)
        ctx.close()


# ------------------------------------------------------------------ ZC3-AC1
def fight_texts(a):
    return a.evaluate("""() => ({ off: [...document.querySelectorAll('[data-testid="fight-spell-off"]')].filter((e) => e.getClientRects().length > 0).map((e) => e.textContent),
        acts: [...document.querySelectorAll('[data-testid="fight-action"]')].filter((e) => e.getClientRects().length > 0).map((e) => e.textContent) })""")


def t_spells(b):
    a = S['a']
    tab(a, 'status')
    add = T(a, 'hot-add-spell')
    check('ZC3-AC1 ZCP4 out of combat, with room on the Hotlist, hot-add-spell reads "Put Heal on the Hotlist"',
          V.shown(add) and norm(V.txt(add)) == 'Put Heal on the Hotlist', (add.count(), V.txt(add)))
    # the DM starts a fight on the board
    G = S['G']
    g = Z.watch(G.new_page())
    g.goto(f'{S["base"]}/b/{S["pid"]}')
    Z.board_ready(g, 4)
    eid = Z.seed_library(g)
    check('ZC3-AC1 setup: an encounter in the DM library', eid, eid)
    if not eid:
        return
    g.reload()
    Z.board_ready(g, 4)
    started = Z.start_fight(g, eid)
    check('ZC3-AC1 setup: the DM starts a fight', started)
    S['g'], S['enc'] = g, eid
    tab(a, 'status')
    V.wait_for(lambda: V.shown(T(a, 'fight-enemies')) or T(a, 'fight-spell-off').count(), 15, page=a)
    a.wait_for_timeout(500)
    ft = fight_texts(a)
    check('ZC3-AC1 ZCP4 in a fight, one muted line says Heal is off the Hotlist',
          len(ft['off']) == 1 and norm(ft['off'][0]) == "Heal isn't on your Hotlist, so it can't be cast in a fight. Add it between fights on the Gear tab.", ft)
    check('ZC3-AC1 ZCP4 ... and Heal is not an action in the fight', not any('Heal' in x for x in ft['acts']), ft)
    # the DM ends the fight; she adds Heal with one tap
    Z.defeat_a(g)
    Z.end_fight(g)
    tab(a, 'status')
    V.wait_for(lambda: V.shown(T(a, 'hot-add-spell')), 15, page=a)
    check('ZC3-AC1 ZCP4 after the fight, hot-add-spell is back', V.shown(T(a, 'hot-add-spell')), T(a, 'hot-add-spell').count())
    n0 = len(a.frames_out)
    if not V.shown(T(a, 'hot-add-spell')):
        return
    T(a, 'hot-add-spell').first.click()
    V.wait_for(lambda: Z.ops(a, n0), 8, page=a)
    check('ZC3-AC1 ZCP4 one tap sends one Hotlist op (the existing one)', len(Z.ops(a, n0)) == 1 and 'hot' in Z.ops(a, n0)[0].get('type', '').lower(), Z.ops(a, n0))
    V.wait_for(lambda: not V.shown(T(a, 'hot-add-spell')), 8, page=a)
    check('ZC3-AC1 ZCP4 ... then Heal is on the Hotlist and the button is gone', not V.shown(T(a, 'hot-add-spell')))
    tab(a, 'kit')  # W1: the Gear tab's id is tab-kit
    spell = a.locator('[data-testid="kit-spell-hot"]').filter(has_text='Heal')
    V.wait_for(lambda: spell.count() == 1, 8, page=a)  # the Gear tab draws after the switch
    check('ZC3-AC1 ZCP4 the Gear tab shows Heal pressed (on the Hotlist)', spell.count() == 1 and spell.first.get_attribute('aria-pressed') == 'true', spell.count())
    # a new fight: no off line, Heal castable
    tab(a, 'status')
    g.reload()
    Z.board_ready(g, 4)
    if Z.start_fight(g, eid):
        tab(a, 'status')
        a.wait_for_timeout(1500)
        ft = fight_texts(a)
        check('ZC3-AC1 ZCP4 with Heal on the Hotlist, no fight-spell-off line shows in a fight', not ft['off'], ft)
        check('ZC3-AC1 ZCP4 ... and Heal is an action', any('Heal' in x for x in ft['acts']), ft)


def main():
    print('# test_zc_party.py (SPEC Workstream ZC, party page) against wrangler dev, table config', flush=True)
    v8cov.reset()
    if not check('ZC dist/site is built (node build.mjs)', os.path.isfile(ROOT + '/dist/site/board/index.html'), ROOT):
        return R.finish()
    srv = V.Server('table', emails=Z.EMAILS, gm=f'{Z.GM},{Z.GM2}', tag='zc-party')
    atexit.register(srv.cleanup)
    try:
        srv.start()
    except Exception as e:  # noqa: BLE001
        check('ZC wrangler dev starts (table config)', False, e)
        srv.cleanup()
        return R.finish()
    S['base'], S['tokens'] = srv.base, srv.tokens
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch()
            section('ZC setup', t_setup, b)
            if 'a' in S:
                section('ZC2-AC2 unpicked', t_unpicked, b)
                section('ZC2-AC3 sheet', t_sheet, b)
                section('ZC2-AC4 rows', t_rows, b)
                section('ZC3-AC1 spells', t_spells, b)
            b.close()
    finally:
        srv.cleanup()
    R.final_checks('ZC party')
    R.finish()


if __name__ == '__main__':
    main()
