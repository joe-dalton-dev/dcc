#!/usr/bin/env python3
"""Browser checks for SPEC Z4-AC1 (the library editors' Delete opens the approve pop-up, Z1) and Z5-AC1 for the
library: open, Cancel leaves the record, Escape leaves it, Approve deletes it (toast "Deleted", the list without it),
at 390 and 1200 px, light and dark; no window.confirm or alert is called. Also Z1-AC3 (DCCConfirm on the page) and
Z1-AC4 (axe-core with the pop-up open).

Usage: python3 tests/e2e/library/test_z_library_delete.py [dist/library.html]                  (file mode)
       python3 tests/e2e/library/test_z_library_delete.py --base-url http://localhost:8790/library/ (served mode)
Writes reports/test_z_library_delete.json. Every check id starts with the AC id it covers. Exit 1 if any check failed.

Readings:
  ZL1 Records are seeded through the page's own store (window.__dccLibrary.store().<kind>.create), then the page is
      reloaded and the record's row (<p>-row) is clicked to open it in its editor, as tests/e2e/library/test_library.py
      does after a save. The editor prefixes are the page's (mon, item, enc, loot): the spec's `itm` is read as the
      items prefix in use today, `item` (Z4-AC1 "prefixes as today").
  ZL2 The pop-up, its lines and its buttons are read as in tests/e2e/table/test_z_delete.py (ZD1, ZD2: Approve and
      Cancel read "Approve" and "Cancel"); the kind word is the page's own: monster, item, encounter, loot table.
"""
import sys, os, re, json, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, inject_axe, served_checks, positional, mode_label, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()
from playwright.sync_api import sync_playwright  # noqa: E402

v8cov.SERVED.update({'/library/page.js': 'src/library/page.js', '/library/stores.js': 'src/library/stores.js'})
ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/library.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/z-library-shots'
os.makedirs(SHOTS, exist_ok=True)
VIEWPORTS = [(1200, 900), (390, 800)]
AXE = ROOT + '/vendor/node_modules/axe-core/axe.min.js'
TIMEOUT = 8000

MON = {'v': 1, 'name': 'Brass Drone', 'where': 'Test Hall', 'kind': 'mob', 'size': 3, 'type': 'Construct',
       'level': 2, 'hb': {'slots': 2, 'each': 2}, 'dr': {'n': 0, 'f': False}, 'surprise': {'n': 1, 'f': False},
       'evade': {'n': 9, 'f': False}, 'move': {'ft': 30, 'step': False, 'note': ''},
       'stats': {'STR': 2, 'INT': 1, 'CON': 2, 'DEX': 3, 'CHA': 1}, 'resist': [], 'vuln': [], 'immune': [],
       'attacks': [{'name': 'Zap', 'hit': {'n': 4, 'f': False}, 'dmg': '1d4', 'dmgF': False, 'type': 'Shock',
                    'shape': 'single', 'range': 'Melee', 'splash': False, 'debuff': ''}],
       'special': [], 'loot': 'Brass bits'}
ITEM = {'v': 1, 'name': 'Copper Kettle', 'kind': 'gear', 'tier': 'silver'}
ENC = {'v': 1, 'name': 'Quiet Hall', 'floor': 1, 'threat': 'weak', 'entries': []}
LOOT = {'v': 1, 'name': 'Rust Pile', 'tier': '', 'entries': [{'text': 'Rust Lamp', 'weight': 3}]}
# tab id, editor prefix, store key, record, kind word (ZL1, ZL2)
KINDS = [('monsters', 'mon', 'monsters', MON, 'monster'), ('items', 'item', 'items', ITEM, 'item'),
         ('encounters', 'enc', 'encounters', ENC, 'encounter'), ('loot', 'loot', 'loot', LOOT, 'loot table')]

INIT = """window.__nativeDialogs = [];
for (const k of ['confirm', 'alert', 'prompt']) {
  window[k] = function () { window.__nativeDialogs.push(k); return k === 'confirm' ? false : undefined; };
}"""
DLG = """() => {
  const all = [...document.querySelectorAll('dialog[data-testid=confirm-dialog]')];
  const d = all.find((x) => x.open) || null;
  const a = document.activeElement;
  if (!d) return { open: false, focus: a && a.getAttribute('data-testid') };
  const t = d.querySelector('[data-testid=confirm-title]');
  const body = d.querySelector('[data-testid=confirm-body]');
  const r = d.getBoundingClientRect();
  return { open: true, modal: d.matches(':modal'), title: t ? t.textContent.trim() : null,
    lines: body ? [...body.querySelectorAll('p')].map((p) => p.textContent.trim()) : null,
    buttons: [...d.querySelectorAll('button')].map((b) => { const q = b.getBoundingClientRect();
      return { tid: b.getAttribute('data-testid'), text: b.textContent.trim(), h: q.height, w: q.width,
               bg: getComputedStyle(b).backgroundColor }; }),
    focus: a && a.getAttribute('data-testid'), box: [r.left, r.right, innerWidth] };
}"""

passed, failed, ERRORS = [], [], []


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
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


def T(p, tid):
    return p.get_by_test_id(tid)


def red(bg):
    m = [float(x) for x in re.findall(r'[\d.]+', bg or '')]
    return len(m) >= 3 and m[0] > 150 and m[1] < 110 and m[2] < 110


def wait_state(p, want_open, ms=4000):
    s = p.evaluate(DLG)
    for _ in range(ms // 100):
        if bool(s.get('open')) == want_open:
            return s
        p.wait_for_timeout(100)
        s = p.evaluate(DLG)
    return s


def stored(p, key):
    return p.evaluate('async (k) => ((await window.__dccLibrary.dump())[k] || []).map((r) => r.value.name)', key)


def new_page(browser, vp, scheme, tag):
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
    ctx.set_default_timeout(TIMEOUT)
    setup(ctx)
    ctx.add_init_script(INIT)
    p = ctx.new_page()
    p.native = []
    p.on('dialog', lambda d: (p.native.append(d.type), d.dismiss()))
    p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    p.on('console', lambda m: m.type == 'error' and 'net::' not in m.text and ERRORS.append(f'{tag} console: {m.text}'))
    p.goto(URL)
    p.wait_for_selector('[data-testid="lib-title"]', timeout=TIMEOUT)
    return ctx, p


def seed(p):
    p.evaluate('() => localStorage.clear()')
    p.reload()
    p.wait_for_selector('[data-testid="lib-title"]', timeout=TIMEOUT)
    out = p.evaluate("""async (recs) => { const s = window.__dccLibrary.store(); const out = {};
        for (const [k, v] of recs) { const r = await s[k].create(v); out[k] = !!(r && r.ok); } return out; }""",
                     [[k[2], k[3]] for k in KINDS])
    p.reload()
    p.wait_for_selector('[data-testid="lib-title"]', timeout=TIMEOUT)
    return out


def open_record(p, tab_id, pre, name):
    t = T(p, f'tab-{tab_id}')
    if t.first.get_attribute('aria-selected') != 'true':
        t.first.click()
    T(p, f'view-{tab_id}').first.wait_for(state='visible')
    p.locator(f'[data-testid="{pre}-row"]').filter(has_text=name).first.click()
    T(p, f'{pre}-delete').first.wait_for(state='visible', timeout=4000)


def t_kinds(browser, vp, scheme):
    tag = f'{vp[0]}-{scheme}'
    n0 = len(ERRORS)
    ctx, p = new_page(browser, vp, scheme, tag)
    check(f'Z1-AC3 {tag}: DCCConfirm.ask is on the library page', p.evaluate("() => typeof (window.DCCConfirm || {}).ask === 'function'"))
    made = seed(p)
    check(f'Z4-AC1 {tag}: fixture sanity: one record of each kind is stored (ZL1)', all(made.values()), made)
    for tab_id, pre, key, rec, word in KINDS:
        name = rec['name']
        k = f'Z4-AC1 {tag} {pre}'
        section(k, one_kind, p, k, vp, tab_id, pre, key, name, word)
    check(f'Z5-AC1 {tag}: no window.confirm, alert or prompt was called',
          not (p.evaluate('() => window.__nativeDialogs') or []) and not p.native, [p.evaluate('() => window.__nativeDialogs'), p.native])
    errs = ERRORS[n0:]
    check(f'Z4-AC1 {tag}: zero console errors', not errs, errs)
    del ERRORS[n0:]
    ctx.close()


def one_kind(p, k, vp, tab_id, pre, key, name, word):
    open_record(p, tab_id, pre, name)
    T(p, f'{pre}-delete').first.click()
    s = wait_state(p, True)
    check(f'{k}: {pre}-delete opens the pop-up (a modal dialog)', s.get('open') and s.get('modal'), s)
    check(f'{k}: the title is "Delete {name}?"', s.get('title') == f'Delete {name}?', s.get('title'))
    line = f'This {word} is deleted from your library for good. This cannot be undone.'
    check(f'{k}: the line is "{line}"', line in (s.get('lines') or []), s.get('lines'))
    b = {x['tid']: x for x in s.get('buttons') or []}
    a, c = b.get(f'{pre}-delete-confirm'), b.get(f'{pre}-delete-cancel')
    check(f'{k}: Approve is {pre}-delete-confirm ("Approve", red) and Cancel is {pre}-delete-cancel ("Cancel")',
          a and c and a['text'] == 'Approve' and c['text'] == 'Cancel' and red(a['bg']), s.get('buttons'))
    check(f'{k}: both buttons are at least 44 x 44 px', a and c and min(a['h'], a['w'], c['h'], c['w']) >= 44, s.get('buttons'))
    check(f'{k}: focus is on Cancel', s.get('focus') == f'{pre}-delete-cancel', s.get('focus'))
    bx = s.get('box') or [0, 0, 0]
    check(f'{k}: the pop-up fits the {vp[0]} px screen', s.get('open') and bx[0] >= 0 and bx[1] <= bx[2] + 0.5, bx)
    if s.get('open'):
        p.screenshot(path=f'{SHOTS}/{pre}-{vp[0]}.png')
    was = s.get('open')
    if c:
        T(p, f'{pre}-delete-cancel').first.click()
    s = wait_state(p, False)
    check(f'{k}: Cancel closes it and the record stays', was and not s.get('open') and name in stored(p, key), stored(p, key))
    check(f'{k}: focus goes back to {pre}-delete', was and s.get('focus') == f'{pre}-delete', s.get('focus'))
    T(p, f'{pre}-delete').first.click()
    was = wait_state(p, True).get('open')
    p.keyboard.press('Escape')
    s = wait_state(p, False)
    check(f'{k}: Escape closes it and the record stays', was and not s.get('open') and name in stored(p, key), stored(p, key))
    T(p, f'{pre}-delete').first.click()
    wait_state(p, True)
    T(p, f'{pre}-delete-confirm').first.click(timeout=3000)
    ok = False
    for _ in range(50):
        if name not in stored(p, key):
            ok = True
            break
        p.wait_for_timeout(100)
    rows = p.locator(f'[data-testid="{pre}-row"]').filter(has_text=name)
    toast = T(p, 'toast')
    check(f'{k}: Approve deletes it: gone from the store and the list, toast "Deleted"',
          ok and rows.count() == 0 and toast.count() > 0 and 'Deleted' in toast.first.inner_text(),
          [stored(p, key), rows.count(), toast.first.inner_text() if toast.count() else None])
    check(f'{k}: the pop-up is closed after Approve', not p.evaluate(DLG).get('open'))


def t_axe(browser, vp, scheme):
    tag = f'axe {vp[0]}-{scheme}'
    ctx, p = new_page(browser, vp, scheme, tag)
    seed(p)
    open_record(p, 'monsters', 'mon', MON['name'])
    T(p, 'mon-delete').first.click()
    s = wait_state(p, True)
    if check(f'Z1-AC4 {tag}: the pop-up is open for axe', s.get('open')):
        inject_axe(p, AXE)
        v = p.evaluate("""async () => { const r = await axe.run(document, { resultTypes: ['violations'] });
            return r.violations.map(x => `${x.id} (${x.impact}) x${x.nodes.length}`); }""")
        check(f'Z1-AC4 {tag}: axe-core finds no violation with the pop-up open', not v, '; '.join(v)[:700])
    ctx.close()


def main():
    print(f'# test_z_library_delete.py {mode_label() if SERVED else "page " + PAGE}', flush=True)
    if SERVED:
        v8cov.reset()
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for vp in VIEWPORTS:
            for scheme in ('light', 'dark'):
                section(f'Z4-AC1 {vp[0]}-{scheme}', t_kinds, browser, vp, scheme)
                section(f'Z1-AC4 axe {vp[0]}-{scheme}', t_axe, browser, vp, scheme)
        browser.close()
    served_checks(check, 'Z4 library')
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_z_library_delete.json', 'w') as f:
        json.dump({'suite': 'test_z_library_delete', 'mode': mode_label(), 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
