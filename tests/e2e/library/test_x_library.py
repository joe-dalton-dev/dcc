#!/usr/bin/env python3
"""Browser tests for SPEC Workstream X on the GM library page: X4-AC1 (the "System AI says" fields and preview), X4-AC2
(the Sample pack card) and X4-AC6 (hostile aiText as text; style, 44 px, axe at 390 and 1200 px, light and dark).

Usage: node build.mjs && python3 tests/e2e/library/test_x_library.py [dist/library.html]
       python3 tests/e2e/library/test_x_library.py --base-url http://127.0.0.1:8790/library/   (served mode: CSP checked)
Writes reports/test_x_library.json and screenshots in reports/x-library-shots/. Every check id starts with the AC id
and ends with the viewport width. Exit 1 if any check failed.

Written from docs/SPEC.md "Workstream X" before the code. Page helpers come from test_library.py (docs/LIBRARY-UI.md
testids). Every record here is invented. Readings (where the spec is open):
XL-R1  The hint "Players see this." is visible text in the open form (item and monster), near the textarea.
XL-R2  `loot-entry-aitext` is found inside the `loot-entry` row of that data-index, or as its own element carrying
       that data-index.
XL-R3  "names what is in the pack (counts)": the card text holds each of the four counts of window.DCCPack (monsters,
       items, encounters, loot tables) as numbers, and the words "original".
XL-R4  `pack-result` reads `Added N, skipped M` with N and M the totals over the four kinds; the first add on an
       empty library adds everything (N = all pack records, M = 0); the second adds nothing (N = 0, M = all).
XL-R5  An aiText over 500 characters cannot be saved: Save is disabled or `<p>-invalid` is shown, and nothing is
       stored.
"""
import sys, os, re, json

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
sys.path.insert(0, HERE)
sys.path.insert(0, ROOT + '/tests/support')
import test_library as TL  # noqa: E402  (page helpers, file or served mode)
from common import inject_axe, served_checks  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

T, shown, txt, ntxt, fill, tab, val = TL.T, TL.shown, TL.txt, TL.ntxt, TL.fill, TL.tab, TL.val
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/x-library-shots'
os.makedirs(SHOTS, exist_ok=True)
passed, failed = [], []
VW = ''

SAYS = 'You found a mop. The dungeon thanks you for your service, janitor.'
MON_SAYS = 'A grout crab. It has seen worse than you. It has eaten worse than you.'
HOSTILE = '<img src=x onerror=window.__pwned=1>"><svg onload=window.__pwned=2>'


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
        lines = str(e).splitlines()
        waiting = next((x.strip() for x in lines if 'waiting for' in x), '')
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {lines[0] if lines else ""} {waiting}')
        return None


def entry_ai(page, i):
    """XL-R2."""
    inner = page.locator(f'[data-testid="loot-entry"][data-index="{i}"] [data-testid="loot-entry-aitext"]')
    return inner if inner.count() else page.locator(f'[data-testid="loot-entry-aitext"][data-index="{i}"]')


def pack_counts(page):
    return page.evaluate("""() => { const p = window.DCCPack; if (!p) return null;
        return { monsters: p.monsters.length, items: p.items.length, encounters: p.encounters.length, loot: p.loot.length }; }""")


def form_text(page, view):
    return ntxt(T(page, f'view-{view}'))


def tag_of(loc):
    return loc.first.evaluate('e => e.tagName') if loc.count() else None


# ------------------------------------------------------------------ X4-AC1 items
def t_item(page):
    TL.reset(page)
    tab(page, 'items')
    TL.new_form(page, 'item')
    fill(T(page, 'item-name'), 'Grout Mop')
    T(page, 'item-kind-gear').first.click()
    T(page, 'item-tier-bronze').first.click()
    ai = T(page, 'item-aitext')
    check('X4-AC1 the item form has a "System AI says" textarea (item-aitext)', shown(ai) and tag_of(ai) == 'TEXTAREA', tag_of(ai))
    check('X4-AC1 it is labelled "System AI says"', ai.count() > 0 and page.get_by_label(re.compile('System AI says', re.I)).count() > 0,
          form_text(page, 'items')[:300])
    check('X4-AC1 XL-R1 the hint "Players see this." shows in the item form', 'Players see this.' in form_text(page, 'items'),
          form_text(page, 'items')[:400])
    check('X4-AC1 an empty aiText shows no item-preview-aitext', T(page, 'item-preview-aitext').count() == 0 or not shown(T(page, 'item-preview-aitext')))
    ai.first.fill(f'  {SAYS}  ')
    check('X4-AC1 the preview shows the aiText as typed (item-preview-aitext, re-rendered on input)',
          TL.wait_until(page, lambda: SAYS in txt(T(page, 'item-preview-aitext'))), txt(T(page, 'item-preview-aitext')))
    row = TL.save(page, 'item')
    check('X4-AC1 the saved item stores aiText (trimmed)', bool(row) and row['value'].get('aiText') == SAYS, row)
    TL.new_form(page, 'item')
    TL.row_named(page, 'item', 'Grout Mop').first.click()
    check('X4-AC1 reopening the item fills item-aitext', TL.wait_until(page, lambda: val(T(page, 'item-aitext')) == SAYS), val(T(page, 'item-aitext')))
    # an item left empty stores no aiText
    TL.new_form(page, 'item')
    fill(T(page, 'item-name'), 'Plain Bucket')
    T(page, 'item-kind-gear').first.click()
    T(page, 'item-tier-bronze').first.click()
    T(page, 'item-aitext').first.fill('   ')
    check('X4-AC1 an all-space aiText shows no preview line', not shown(T(page, 'item-preview-aitext')), txt(T(page, 'item-preview-aitext')))
    row = TL.save(page, 'item')
    check('X4-AC1 X1-AC1 an item with an empty aiText stores none', bool(row) and 'aiText' not in row['value'], row)
    # over 500 characters (XL-R5)
    TL.new_form(page, 'item')
    fill(T(page, 'item-name'), 'Long Winded Mop')
    T(page, 'item-kind-gear').first.click()
    T(page, 'item-tier-bronze').first.click()
    fill(T(page, 'item-aitext'), 'w' * 501)
    before = len(TL.dump(page)['items'])
    blocked = TL.disabled(T(page, 'item-save')) or shown(T(page, 'item-invalid'))
    if not TL.disabled(T(page, 'item-save')):
        T(page, 'item-save').first.click()
        page.wait_for_timeout(300)
    check('X4-AC1 XL-R5 an aiText of 501 characters cannot be saved', blocked and len(TL.dump(page)['items']) == before,
          (TL.disabled(T(page, 'item-save')), txt(T(page, 'item-invalid'))))


# ------------------------------------------------------------------ X4-AC1 monsters
def t_monster(page):
    TL.reset(page)
    tab(page, 'monsters')
    TL.new_form(page, 'mon')
    fill(T(page, 'mon-name'), 'Grout Crab')
    T(page, 'mon-kind-mob').first.click()
    ai = T(page, 'mon-aitext')
    check('X4-AC1 the monster form has a "System AI says" textarea (mon-aitext)', shown(ai) and tag_of(ai) == 'TEXTAREA', tag_of(ai))
    check('X4-AC1 it is labelled "System AI says"', page.get_by_label(re.compile('System AI says', re.I)).count() > 0)
    check('X4-AC1 XL-R1 the hint "Players see this." shows in the monster form', 'Players see this.' in form_text(page, 'monsters'),
          form_text(page, 'monsters')[:400])
    check('X4-AC1 no mon-preview-aitext while it is empty', not shown(T(page, 'mon-preview-aitext')))
    ai.first.fill(MON_SAYS)
    if T(page, 'mon-description').count():
        fill(T(page, 'mon-description'), 'GM only: hates vinegar.')
    check('X4-AC1 the monster preview card shows it (mon-preview-aitext)',
          TL.wait_until(page, lambda: MON_SAYS in txt(T(page, 'mon-preview-aitext'))), txt(T(page, 'mon-preview-aitext')))
    check('X4-AC1 mon-preview-aitext is on the preview card', T(page, 'mon-preview').locator('[data-testid="mon-preview-aitext"]').count() == 1)
    row = TL.save(page, 'mon')
    check('X4-AC1 the saved monster stores aiText, separate from its description',
          bool(row) and row['value'].get('aiText') == MON_SAYS and 'vinegar' not in row['value'].get('aiText', ''), row)
    code = TL.share_code(page, 'mon')
    dec = page.evaluate('(c) => window.DCCLibrary.decode(c)', code)
    check('X4-AC1 X1-AC3 the share code carries aiText', bool(dec) and dec.get('ok') and dec['value'].get('aiText') == MON_SAYS, dec)


# ------------------------------------------------------------------ X4-AC1 loot entries
def t_loot(page):
    TL.reset(page)
    tab(page, 'loot')
    TL.new_form(page, 'loot')
    fill(T(page, 'loot-name'), 'Grout Bucket')
    for i, (t, w) in enumerate((('A wet sponge', 1), ('Grout float', 2))):
        T(page, 'loot-entry-add').first.click()
        fill(TL.sub(page, 'loot-entry', i, 'loot-entry-text'), t)
        fill(TL.sub(page, 'loot-entry', i, 'loot-entry-weight'), w)
    check('X4-AC1 XL-R2 each loot entry row has an AI text input (loot-entry-aitext, data-index)',
          entry_ai(page, 0).count() == 1 and entry_ai(page, 1).count() == 1, page.locator('[data-testid="loot-entry-aitext"]').count())
    fill(entry_ai(page, 0), 'It is a sponge. It is wet. Congratulations.')
    row = TL.save(page, 'loot')
    ents = (row or {}).get('value', {}).get('entries') or []
    check('X4-AC1 the saved table keeps entry 0 aiText and leaves it out of entry 1 (optional)',
          len(ents) == 2 and ents[0].get('aiText') == 'It is a sponge. It is wet. Congratulations.' and 'aiText' not in ents[1], ents)


# ------------------------------------------------------------------ X4-AC6 hostile aiText
def t_hostile(page):
    TL.reset(page)
    tab(page, 'items')
    TL.new_form(page, 'item')
    fill(T(page, 'item-name'), 'Nasty Mop')
    T(page, 'item-kind-gear').first.click()
    T(page, 'item-tier-bronze').first.click()
    T(page, 'item-aitext').first.fill(HOSTILE)
    TL.wait_until(page, lambda: 'onerror' in txt(T(page, 'item-preview-aitext')))
    check('X4-AC6 markup in an item aiText shows as text on the preview', HOSTILE in txt(T(page, 'item-preview-aitext')),
          txt(T(page, 'item-preview-aitext')))
    row = TL.save(page, 'item')
    check('X4-AC6 X1-AC1 the markup is stored exactly as typed', bool(row) and row['value'].get('aiText') == HOSTILE, row)
    tab(page, 'monsters')
    TL.new_form(page, 'mon')
    fill(T(page, 'mon-name'), 'Nasty Crab')
    T(page, 'mon-kind-mob').first.click()
    T(page, 'mon-aitext').first.fill(HOSTILE)
    TL.wait_until(page, lambda: 'onerror' in txt(T(page, 'mon-preview-aitext')))
    check('X4-AC6 markup in a monster aiText shows as text on the preview', HOSTILE in txt(T(page, 'mon-preview-aitext')),
          txt(T(page, 'mon-preview-aitext')))
    check('X4-AC6 nothing was injected', TL.injected(page) == 0, TL.injected(page))


# ------------------------------------------------------------------ X4-AC2 the Sample pack card
def t_pack(page):
    TL.reset(page)
    counts = pack_counts(page)
    if not check('X4-AC2 window.DCCPack is on the library page', counts is not None):
        return
    total = sum(counts.values())
    check('X4-AC2 the "Sample pack" button (pack-open) is in the page frame', shown(T(page, 'pack-open'))
          and 'Sample pack' in txt(T(page, 'pack-open')), txt(T(page, 'pack-open')))
    for v in ('monsters', 'items', 'loot'):
        tab(page, v)
        check(f'X4-AC2 pack-open stays in the frame on the {v} view', shown(T(page, 'pack-open')))
    check('X4-AC2 the pack card is closed until asked for', not shown(T(page, 'pack-card')))
    T(page, 'pack-open').first.click()
    card = T(page, 'pack-card')
    check('X4-AC2 pack-open opens pack-card', TL.wait_until(page, lambda: shown(card)))
    ct = ntxt(card)
    nums = [int(n) for n in re.findall(r'\d+', ct)]
    check('X4-AC2 XL-R3 the card names the counts of monsters, items, encounters and loot tables',
          all(n in nums for n in counts.values()) and re.search(r'monster', ct, re.I) and re.search(r'item', ct, re.I)
          and re.search(r'encounter', ct, re.I) and re.search(r'loot', ct, re.I), (counts, ct[:400]))
    check('X4-AC2 XL-R3 the card says it is original content added to the GM\'s own library',
          re.search(r'original', ct, re.I) is not None and re.search(r'your (own )?library|own library', ct, re.I) is not None, ct[:400])
    check('X4-AC2 the library starts empty (the pack is opt-in)', all(len(TL.dump(page)[k]) == 0 for k in ('monsters', 'items', 'encounters', 'loot')))
    T(page, 'pack-add').first.click()
    ok = TL.wait_until(page, lambda: 'Added' in txt(T(page, 'pack-result')), 15000)
    check(f'X4-AC2 XL-R4 pack-add reports "Added {total}, skipped 0"', ok and ntxt(T(page, 'pack-result')) == f'Added {total}, skipped 0',
          ntxt(T(page, 'pack-result')))
    d = TL.dump(page)
    check('X4-AC2 the pack is now in the GM library as ordinary records', all(len(d[k]) == counts[k] for k in counts),
          {k: len(d[k]) for k in counts})
    ids = {r['id'] for r in d['monsters']}
    refs = [e.get('monsterId') for r in d['encounters'] for e in r['value'].get('entries', [])]
    check('X4-AC2 X2-AC4 stored encounters point at stored monsters', bool(refs) and all(x in ids for x in refs), refs[:5])
    tab(page, 'monsters')
    check('X4-AC2 the Monsters count shows them', TL.wait_until(page, lambda: ntxt(T(page, 'mon-count')).endswith(str(counts['monsters']))),
          txt(T(page, 'mon-count')))
    if not shown(T(page, 'pack-card')):
        T(page, 'pack-open').first.click()
    T(page, 'pack-add').first.click()
    ok = TL.wait_until(page, lambda: ntxt(T(page, 'pack-result')) == f'Added 0, skipped {total}', 15000)
    check(f'X4-AC2 XL-R4 a second add reads "Added 0, skipped {total}"', ok, ntxt(T(page, 'pack-result')))
    check('X4-AC2 nothing was added twice', all(len(TL.dump(page)[k]) == counts[k] for k in counts))
    # a pack record the GM edits is the GM's: deleting one and adding again adds just that one
    tab(page, 'monsters')
    first = TL.dump(page)['monsters'][0]
    TL.rows(page, 'mon').filter(has_text=first['value']['name']).first.click()
    T(page, 'mon-delete').first.click()
    T(page, 'mon-delete-confirm').first.click()
    TL.wait_until(page, lambda: len(TL.dump(page)['monsters']) == counts['monsters'] - 1)
    if not shown(T(page, 'pack-card')):
        T(page, 'pack-open').first.click()
    T(page, 'pack-add').first.click()
    ok = TL.wait_until(page, lambda: ntxt(T(page, 'pack-result')) == f'Added 1, skipped {total - 1}', 15000)
    check('X4-AC2 a deleted pack record is added back alone ("Added 1, ...")', ok, ntxt(T(page, 'pack-result')))


def t_pack_error(browser, vp):
    """X4-AC2: a failed add shows on save-error (storage blocked)."""
    ctx, p = TL.new_page(browser, vp, TL.BLOCK_INIT, 'x-pack-blocked')
    try:
        p.goto(TL.URL)
        TL.wait_ready(p)
        T(p, 'pack-open').first.click()
        T(p, 'pack-add').first.click()
        ok = TL.wait_until(p, lambda: shown(T(p, 'save-error')), 8000)
        check('X4-AC2 a failed pack add shows on save-error (role=alert), never silent', ok
              and T(p, 'save-error').first.get_attribute('role') == 'alert' and ntxt(T(p, 'save-error')) != '', ntxt(T(p, 'save-error')))
        check('X4-AC2 it does not claim to have added anything', not re.search(r'Added [1-9]', ntxt(T(p, 'pack-result'))), ntxt(T(p, 'pack-result')))
    finally:
        ctx.close()


# ------------------------------------------------------------------ X4-AC6 style, targets, axe
SMALL_JS = """(sel) => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length)
    .filter(e => !e.matches('input[type=checkbox], input[type=radio]'))
    .map(e => { const r = e.getBoundingClientRect(); return [e.dataset.testid || e.tagName, Math.round(r.width), Math.round(r.height)]; })
    .filter(x => x[1] < 43.5 || x[2] < 43.5)"""
NEW = ('[data-testid="pack-open"], [data-testid="pack-add"], [data-testid="pack-card"] button, '
       '[data-testid="item-aitext"], [data-testid="mon-aitext"], [data-testid="loot-entry-aitext"]')


def t_look(browser, vp):
    bgs = {}
    for scheme in ('light', 'dark'):
        ctx, p = TL.new_page(browser, vp, None, f'x-{scheme}', scheme=scheme)
        try:
            p.goto(TL.URL)
            TL.wait_ready(p)
            tab(p, 'items')
            TL.new_form(p, 'item')
            fill(T(p, 'item-name'), 'Grout Mop')
            T(p, 'item-kind-gear').first.click()
            T(p, 'item-tier-bronze').first.click()
            T(p, 'item-aitext').first.fill(SAYS)
            pv = T(p, 'item-preview-aitext')
            fam = pv.first.evaluate('e => getComputedStyle(e).fontFamily') if pv.count() else ''
            check(f'X4-AC6 the preview aiText uses the house type ({scheme})', 'Barlow' in fam or 'Bungee' in fam, fam)
            T(p, 'pack-open').first.click()
            T(p, 'pack-card').first.wait_for(state='visible')
            small = p.evaluate(SMALL_JS, NEW)
            check(f'X4-AC6 the new controls are at least 44 px ({scheme})', not small, small[:8])
            check(f'X4-AC6 no sideways scroll ({scheme})', TL.no_hscroll(p))
            if check('X4-AC6 axe-core available', TL.AXE is not None):
                inject_axe(p, TL.AXE)
                v = p.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
                    return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
                      .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")
                check(f'X4-AC6 axe: item form with aiText and the pack card ({scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
            p.screenshot(path=f'{SHOTS}/item-pack-{vp[0]}-{scheme}.png', full_page=True)
            bgs[scheme] = p.evaluate('() => getComputedStyle(document.body).backgroundColor')
        finally:
            ctx.close()
    check('X4-AC6 light and dark differ', bgs.get('light') != bgs.get('dark'), bgs)


def main():
    global VW
    print(f'# test_x_library.py {TL.mode_label()} {TL.URL}', flush=True)
    if not TL.SERVED and not os.path.exists(TL.PAGE):
        check('build: dist/library.html exists (node build.mjs)', False, TL.PAGE)
        return finish()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for vp in TL.VIEWPORTS:
            VW = str(vp[0])
            TL.VW = VW
            ctx, page = TL.new_page(browser, vp, None, 'x-main')
            page.goto(TL.URL)
            TL.wait_ready(page)
            section('X4-AC1 item', t_item, page)
            section('X4-AC1 monster', t_monster, page)
            section('X4-AC1 loot', t_loot, page)
            section('X4-AC6 hostile', t_hostile, page)
            section('X4-AC2 pack', t_pack, page)
            ctx.close()
            section('X4-AC2 pack error', t_pack_error, browser, vp)
            section('X4-AC6 look', t_look, browser, vp)
        browser.close()
    VW = ''
    errs = [e for e in TL.ERRORS if 'blocked' not in e]
    check('X4-AC6 zero uncaught page errors and console errors', not errs, '\n'.join(errs[:10]))
    served_checks(check, 'x library suite')
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_x_library.json', 'w') as f:
        json.dump({'suite': 'test_x_library', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
