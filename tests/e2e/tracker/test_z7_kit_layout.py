#!/usr/bin/env python3
"""Browser tests for SPEC ZA7-AC3: the Gear tab remembers Two legs / Four legs per character on this device, in
localStorage `dcc.kit.layout.<character id>` = "biped" or "quadruped", read when the Gear tab draws; with no value the
default stays as today (four legs for an animal, two otherwise).

Usage: python3 tests/e2e/tracker/test_z7_kit_layout.py [dist/tracker.html]                        (file mode)
       python3 tests/e2e/tracker/test_z7_kit_layout.py --base-url http://127.0.0.1:8790/tracker/  (served mode)
Writes reports/test_z7_kit_layout.json. Exit code 1 if any check failed.

Crawlers: golden Rex (human, biped by default) and golden Whiskers (animal, quadruped by default), as in
test_kit_slots.py.

Readings:
ZA1  "Read when the Gear tab draws": a value written straight to localStorage takes effect the next time the Gear tab is
    drawn (the suite writes it, reloads the page and opens the Gear tab).
ZA2  A value that is neither "biped" nor "quadruped" is ignored (the default applies).
"""
import sys, os, re, json, subprocess, traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, served_checks, positional, mode_label, is_local, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/tracker.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
REPORTS = ROOT + '/reports'
VIEWPORT = (1200, 900)
TIMEOUT = 5000
GOLDEN = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
PREFIX = 'dcc.kit.layout.'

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
        lines = str(e).splitlines()
        waiting = next((x.strip() for x in lines if 'waiting for' in x), '')
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {lines[0] if lines else ""} {waiting}')


def watch(page, tag):
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    page.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and ERRORS.append(f'{tag} console: {m.text}'))


def make_codes():
    drafts = {str(c['id']): c['draft'] for c in GOLDEN if c['id'] in (1, 4)}
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(drafts),
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


CODES = make_codes()


def T(page, tid):
    return page.get_by_test_id(tid)


def shown(loc):
    return loc.count() > 0 and loc.first.is_visible()


def tab(page, name):
    t = T(page, f'tab-{name}')
    if t.first.get_attribute('aria-selected') != 'true':
        t.first.click()


def doll(page):
    """The layout the Gear tab drew: the doll's data-layout, and the hook's kitLayout()."""
    return (T(page, 'kit-doll').first.get_attribute('data-layout'), page.evaluate('() => window.__dccTracker.kitLayout()'))


def pressed(page):
    return [b for b in ('biped', 'quadruped')
            if page.locator(f'[data-testid="kit-layout"][data-layout="{b}"]').first.get_attribute('aria-pressed') == 'true']


def ls(page, key):
    return page.evaluate('(k) => localStorage.getItem(k)', key)


def ls_set(page, key, v):
    page.evaluate('([k, v]) => v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v)', [key, v])


def fresh(page):
    """An empty device (storage cleared, writes kept), then Rex and Whiskers imported."""
    page.evaluate('() => localStorage.clear()')
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')
    tab(page, 'party')
    T(page, 'import-code').first.fill('\n'.join(CODES[str(i)] for i in (1, 4)))
    T(page, 'import-add').click()
    for _ in range(10):
        if shown(T(page, 'dup-prompt')):
            T(page, 'dup-replace').click()
        elif shown(T(page, 'cw-prompt')):
            T(page, 'cw-confirm').click()
        else:
            break


def ids(page):
    recs = page.evaluate('() => window.__dccTracker.records()')
    out = {}
    for r in recs:
        name = r['identity']['name']
        for n in ('Rex', 'Whiskers'):
            if name.startswith(n):
                out[n] = r['id']
    return out


def gear(page, name):
    tab(page, 'party')
    page.locator('[data-testid="party-row"]').filter(has_text=f'Crawler {name}').first.click()
    tab(page, 'status')
    tab(page, 'kit')


def set_layout(page, which):
    page.locator(f'[data-testid="kit-layout"][data-layout="{which}"]').first.click()


def reload(page):
    page.reload()
    page.wait_for_selector('[data-testid="app-title"]')


# ------------------------------------------------------------------ ZA7-AC3
def t_defaults(page):
    fresh(page)
    who = ids(page)
    if not check('ZA7-AC3 setup: Rex and Whiskers imported', set(who) == {'Rex', 'Whiskers'}, who):
        return
    check('ZA7-AC3 no layout keys before any choice', not [k for k in page.evaluate('() => Object.keys(localStorage)')
                                                         if k.startswith(PREFIX)])
    gear(page, 'Rex')
    check('ZA7-AC3 no value: a human crawler still defaults to Two legs', doll(page) == ('biped', 'biped'), doll(page))
    gear(page, 'Whiskers')
    check('ZA7-AC3 no value: an animal crawler still defaults to Four legs', doll(page) == ('quadruped', 'quadruped'), doll(page))


def t_writes(page):
    fresh(page)
    who = ids(page)
    gear(page, 'Rex')
    set_layout(page, 'quadruped')
    check('ZA7-AC3 choosing Four legs for Rex stores dcc.kit.layout.<Rex id> = "quadruped"',
          ls(page, PREFIX + who['Rex']) == 'quadruped', ls(page, PREFIX + who['Rex']))
    check('ZA7-AC3 Rex\'s choice writes no value for Whiskers', ls(page, PREFIX + who['Whiskers']) is None,
          ls(page, PREFIX + who['Whiskers']))
    gear(page, 'Whiskers')
    check('ZA7-AC3 Whiskers keeps its own default (Four legs) after Rex\'s choice', doll(page)[0] == 'quadruped', doll(page))
    set_layout(page, 'biped')
    check('ZA7-AC3 choosing Two legs for Whiskers stores dcc.kit.layout.<Whiskers id> = "biped"',
          ls(page, PREFIX + who['Whiskers']) == 'biped', ls(page, PREFIX + who['Whiskers']))
    gear(page, 'Rex')
    check('ZA7-AC3 Rex is still Four legs on coming back to it', doll(page) == ('quadruped', 'quadruped'), doll(page))
    set_layout(page, 'biped')
    check('ZA7-AC3 choosing Two legs again for Rex stores "biped" (the value is updated, not only first set)',
          ls(page, PREFIX + who['Rex']) == 'biped', ls(page, PREFIX + who['Rex']))
    set_layout(page, 'quadruped')


def t_reload(page):
    # continues from t_writes: Rex quadruped, Whiskers biped, both stored
    who = ids(page)
    before = page.evaluate('() => JSON.stringify(window.__dccTracker.records())')
    reload(page)
    after_ids = ids(page)
    if not check('ZA7-AC3 setup: the crawlers are still on this device after a reload', after_ids == who, (who, after_ids)):
        return
    gear(page, 'Rex')
    check('ZA7-AC3 after a reload Rex (human) opens in the remembered Four legs', doll(page) == ('quadruped', 'quadruped'),
          doll(page))
    check('ZA7-AC3 after a reload the Four legs button is the pressed one', pressed(page) == ['quadruped'], pressed(page))
    gear(page, 'Whiskers')
    check('ZA7-AC3 after a reload Whiskers (animal) opens in the remembered Two legs', doll(page) == ('biped', 'biped'),
          doll(page))
    after = page.evaluate('() => JSON.stringify(window.__dccTracker.records())')
    check('ZA7-AC3 the layout is a view setting: the crawler records are unchanged by it', before == after)


def t_read_on_draw(page):
    fresh(page)
    who = ids(page)
    gear(page, 'Rex')
    check('ZA7-AC3 setup: Rex starts on Two legs', doll(page)[0] == 'biped', doll(page))
    # ZA1: a stored value is read when the Gear tab draws
    ls_set(page, PREFIX + who['Rex'], 'quadruped')
    reload(page)
    gear(page, 'Rex')
    check('ZA7-AC3 a stored "quadruped" for a human crawler is used when the Gear tab draws', doll(page)[0] == 'quadruped',
          doll(page))
    ls_set(page, PREFIX + who['Whiskers'], 'biped')
    reload(page)
    gear(page, 'Whiskers')
    check('ZA7-AC3 a stored "biped" for an animal crawler is used when the Gear tab draws', doll(page)[0] == 'biped', doll(page))
    # ZA2: an unknown value falls back to the default
    ls_set(page, PREFIX + who['Whiskers'], 'tripod')
    reload(page)
    gear(page, 'Whiskers')
    check('ZA7-AC3 (reading ZA2) an unknown stored value is ignored: the animal default applies', doll(page)[0] == 'quadruped',
          doll(page))
    ls_set(page, PREFIX + who['Rex'], None)
    reload(page)
    gear(page, 'Rex')
    check('ZA7-AC3 with the value removed the human default (Two legs) is back', doll(page)[0] == 'biped', doll(page))


def main():
    print(f'# test_z7_kit_layout.py {mode_label() if SERVED else "page " + PAGE}', flush=True)
    if SERVED:
        v8cov.reset()
    if not SERVED and not os.path.exists(PAGE):
        check('build: tracker page exists', False, PAGE)
    else:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            ctx = browser.new_context(viewport={'width': VIEWPORT[0], 'height': VIEWPORT[1]})
            setup(ctx)
            outside = []
            ctx.on('request', lambda r: (not is_local(r.url)) and outside.append(r.url))
            page = ctx.new_page()
            page.set_default_timeout(TIMEOUT)
            watch(page, 'main')
            page.goto(URL)
            page.wait_for_selector('[data-testid="app-title"]')
            section('ZA7-AC3 defaults', t_defaults, page)
            section('ZA7-AC3 writes', t_writes, page)
            section('ZA7-AC3 reload', t_reload, page)
            section('ZA7-AC3 read on draw', t_read_on_draw, page)
            hosts = sorted({re.sub(r'^\w+://([^/]+).*$', r'\1', u) for u in outside})
            if SERVED:
                check('ZA7-AC3 the served page requests nothing from another origin', not hosts, hosts)
            ctx.close()
            browser.close()
        check('ZA7-AC3 zero uncaught console errors', not ERRORS, '\n'.join(ERRORS[:20]))
        served_checks(check, 'z7 kit layout suite')
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_z7_kit_layout.json', 'w') as f:
        json.dump({'suite': 'test_z7_kit_layout', 'page': PAGE, 'mode': mode_label(), 'passed': passed, 'failed': failed}, f,
                  indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
