#!/usr/bin/env python3
"""Browser tests for the combat board and the player's mob strip (SPEC workstream M, slice M3: AC1-AC8; N1, N2, N3, N8;
workstream Q, Q2-AC2 and Q2-AC3).

Usage: python3 tests/e2e/combat/test_combat.py [dist/tracker.html]                    (file mode, this-device)
       python3 tests/e2e/combat/test_combat.py --base-url http://127.0.0.1:8790/tracker/  (served mode, this-device,
       under the demo E1 headers from tests/support/serve.py; CSP violations recorded; V8 coverage of board.js)
       python3 tests/e2e/combat/test_combat.py --party                                  (starts `wrangler dev` with the
       demo config like tests/e2e/party/test_party.py; runs the this-device checks on <server>/tracker/ and the party
       checks with a GM and a player device; gates M3-AC8 coverage of board.js and strip.js from this run)
Env:   DCC_COMBAT_PORT (party mode: default a free port)   DCC_COMBAT_KEEP=1 keeps the temporary server folder
Writes reports/test_combat.json ({"suite","passed","failed"}) and screenshots in reports/combat-shots/.
Every check id starts with the AC id it covers. Exit code 1 if any check failed.

Written from the spec (docs/SPEC.md "Workstream M", M3 and "M3 screen contract") before the board exists. The page is
driven only through the M3 contract testids, the stage 1 tracker testids (docs/TRACKER-UI.md), window.__dccTracker,
window.__dccParty, and visible text the spec requires. The library is seeded straight into this device's store in the
format of src/library/stores.js localStore: key `dcc.lib.<kind>` holding a JSON list of rows
{ id: '<prefix>' + 20 base32 chars, version, value (DCCLibrary-validated record), updated: 'YYYY-MM-DD HH:MM:SS.SSS' }.

Invented monsters only (content rule): "Test Mob", "Brass Drone", "Velvet Gear", "Cog Hound".
Hand-worked numbers (DCCLibrary.atFloor at Floor 1; damage worked as for crawlers: amount − DR, mode, whole slots):
  Test Mob (mob, Medium, level 3): HB 3 x 2, Evade 10 +F -> 11, DR 1, Claw hit 4 +F -> "Evade vs 5", 1d6+2 +F -> 1d6+3
  Brass Drone (elite, Petite): HB 2 x 3, Evade 14, DR 2, Zap hit 6, 2d4 Shock line. Elite: one action per crawler.
  Rex (golden 1) Warhammer 1d10 + 1d2 + 2 STR; with every die at its lowest: 4.  4 − 1 DR = 3 → 1 slot (of 2) -> 2/3.
  Typed 20 on Test Mob: 20 − 1 DR = 19 → 9 slots, capped at 3 -> "Defeated round N".
  Typed 10 on Brass Drone forced Resist: 10 − 2 DR = 8 ÷ 2 = 4 → 1 slot (of 3) -> 1/2 slots · 50%.
  Claw roll with every die at rng 0.5: 1d6 -> 4, + 3 = 7 (reading R4).
  Velvet Gear (party mode; numbers chosen to be unique on the page so a leak is visible): HB 39 x 17, Evade 37, DR 31,
      Grind hit 26, 1d4+1 Crushing cone. Typed 201: 201 − 31 DR = 170 → 10 slots -> 29/39 (band high).

Readings (where the contract leaves a detail open):
R1  Starting from one monster: `combat-encounter` is set to '' (when it offers an empty option) and `combat-monster`
    with `combat-count` is used. Starting from an encounter: `combat-encounter` = the encounter id.
R2  `combat-end` may ask to confirm: a dialog is accepted; a visible button inside the board whose text starts
    "End" or "Yes" (other than combat-end) is pressed if one appears.
R3  `decl-hit` applies at once; if the tracker's damage sheet opens instead (`dmg-apply` shown), it is applied.
R4  In this-device mode the fight's dice come from the tracker's dice source (window.__dccTracker.setRng), as every
    other roll on the page. The exact Claw total is checked under this reading; the 4..9 range is checked always.
R5  The crawler acts through the tracker's own screens; the board is closed (`combat-close`) while doing so and
    opened again after (`combat-open`). A fight runs on whether the panel is open or not.
R6  A player's page "contains no mob slots, DR or Evade numbers": Velvet Gear's 39, 17, 37, 31 (and "29/39") never
    appear in the player's page text or in any attribute value, nor its damage dice "1d4+1".
R7  "Struck through" for a down mob in the strip: computed text-decoration line-through on `strip-mob` or an element
    in it, or an <s>/<del> element in it.

Workstream R2 (section t_r2, run at the 1200 px pass in every mode; written from SPEC "Workstream R" before the code):
RR1 "fight-detail present only with a mob selected": the board selects the first standing mob by itself today (no
    deselect control), so only the presence with a selection and its contents are checked.
RR2 The layout is read from the bounding boxes of fight-mobs, fight-detail and fight-crawlers and compared with the
    band of the measured content width of the board root `.cb` (< 700 stacked: each below the last, same left;
    700-1099: detail right of mobs, crawlers under mobs at the same left; >= 1100: mobs | detail | crawlers side by
    side). The tracker viewports 390, 950 and 1500 px are chosen so the Combat panel lands in each band (with the
    1180 px panel cap); all three bands must be seen.
RR3 "One row of segments": the five combat-steps share a top edge at 1200 px.
RR4 "The whole tile header is the mob-select button": mob-select holds the mob's name.
RR5 Tiles in repeat(auto-fill, minmax(220px, 1fr)): each tile is at least 220 px wide where the board is.
RR6 "Struck through": computed line-through on mob-name, inside it or on an ancestor within the tile, or <s>/<del>.
    "Dimmed": opacity below 1 or a CSS filter on the mob-row or one of its direct children.
RR7 Mana "a/b": a = rec.state.mana, b = the record's INT enhanced score (max mana) when the record carries it.
RR8 The target line carries the mob letter, the attack name and "Evade vs N" (then "N dmg" once rolled); the
    separators are not checked. Dying is made with the tracker's damage op through window.__dccTracker.panelCtx()
    (40 damage, DR 0: 13 slots on Rex, capped at 10 -> Dying at CON mod 3), a debuff with its effectAdd op.
RR9 "K declared" counts declarations not yet resolved; a rolled but not applied declaration still counts.
"""
import sys, os, re, json, time, signal, socket, shutil, base64, secrets, tempfile, subprocess, traceback, atexit
import urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
import common  # noqa: E402
from common import setup, inject_axe, positional, CSP_INIT  # noqa: E402
import v8cov  # noqa: E402
import zf_board as F  # noqa: E402  (spec ZF: the extra presses)
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

PARTY = '--party' in sys.argv[1:]
SERVED = common.SERVED or PARTY  # page served over http with the E1 headers (serve.py or wrangler dev)
ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/tracker.html'
URL = common.BASE_URL if common.SERVED else 'file://' + PAGE  # party mode sets it once the server is up
ORIGIN = common.ORIGIN
REPORTS = ROOT + '/reports'
SHOTS = REPORTS + '/combat-shots'
os.makedirs(SHOTS, exist_ok=True)
SITE = ROOT + '/dist/site'
VIEWPORTS = [(1200, 900), (390, 800)]
TIMEOUT = 10000
MINUS = '−'
HOSTILE = '<img src=x onerror=window.__pwned=1>'
BOARD_SRC = ['src/combat/board.js', 'src/combat/strip.js']

passed, failed, ERRORS, CSP_VIOLATIONS, OUTSIDE = [], [], [], [], []
VW = ''
S = {}


def check(cid, cond, detail=''):
    cid = f'{cid} @{VW}' if VW else cid
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        d = str(detail)
        failed.append({'id': cid, 'detail': d[:800]})
        print('FAIL', cid, '::', d[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


NOISE = re.compile(r'Failed to load resource|net::ERR_|WebSocket connection to .* failed', re.I)


def watch(page, tag):
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    page.on('console', lambda m: (m.type == 'error' and not NOISE.search(m.text)) and ERRORS.append(f'{tag} console: {m.text}'))
    page.on('dialog', lambda d: d.accept())


# ------------------------------------------------------------------ coverage: find where board.js and strip.js are served
def register_served():
    """Map the served copies of src/combat/board.js and strip.js (dist/site holds verbatim copies, F1-AC1) for V8
    coverage, wherever the build puts them. Returns {src: served path}."""
    v8cov.discover_combat()
    return {src: path for path, src in v8cov.SERVED.items() if src in BOARD_SRC}


# ------------------------------------------------------------------ contexts
def is_local(url):
    if url.startswith(('data:', 'blob:', 'about:')):
        return True
    if SERVED:
        return url == ORIGIN or url.startswith(ORIGIN + '/')
    return url.startswith('file:')


def new_ctx(browser, vp=(1200, 900), scheme='light', tag='x', init=None, state=None):
    kw = {'viewport': {'width': vp[0], 'height': vp[1]}, 'color_scheme': scheme}
    if state is not None:
        kw['storage_state'] = state
    ctx = browser.new_context(**kw)
    ctx.set_default_timeout(TIMEOUT)
    if SERVED:
        ctx.expose_binding('__dccCspViolation', lambda source, v: CSP_VIOLATIONS.append(f'{tag}: {v}'))
        ctx.add_init_script(CSP_INIT)

        def guard(r):
            if is_local(r.request.url):
                r.continue_()
            else:
                OUTSIDE.append(r.request.url)
                r.abort()
        ctx.route('**/*', guard)
        v8cov.track(ctx)
    else:
        setup(ctx)
    if init:
        ctx.add_init_script(init)
    ctx.on('page', lambda p: watch(p, f'{tag}@{vp[0]}-{scheme}'))
    return ctx


# ------------------------------------------------------------------ page helpers
def T(page, tid):
    return page.get_by_test_id(tid)


def shown(loc):
    try:
        return loc.count() > 0 and loc.first.is_visible()
    except Exception:  # noqa: BLE001
        return False


def txt(loc):
    return loc.first.inner_text().strip() if loc.count() else ''


def norm(s):
    return re.sub(r'\s+', ' ', (s or '').replace(' ', ' ')).strip()


def ntxt(loc):
    return norm(txt(loc))


def num(s):
    m = re.search(r'[-−]?\d+', s or '')
    return int(m.group(0).replace(MINUS, '-')) if m else None


def pressed(loc):
    return loc.count() > 0 and loc.first.get_attribute('aria-pressed') == 'true'


def disabled(loc):
    return loc.count() > 0 and (loc.first.get_attribute('disabled') is not None
                                or loc.first.get_attribute('aria-disabled') == 'true')


def fill(loc, v):
    loc.first.fill(str(v))
    loc.first.evaluate('e => e.blur()')


def wait_until(page, fn, timeout=6000):
    end = time.time() + timeout / 1000
    while True:
        try:
            v = fn()
            if v:
                return v
        except Exception:  # noqa: BLE001
            pass
        if time.time() >= end:
            return None
        page.wait_for_timeout(50)


def options(loc):
    if not loc.count():
        return []
    return loc.first.evaluate('e => [...e.options].map(o => [o.value, o.textContent.trim()])')


def choose(loc, want):
    loc.first.select_option(value=str(want))
    loc.first.evaluate('e => e.dispatchEvent(new Event("change", {bubbles: true}))')


def tab(page, name):
    t = T(page, f'tab-{name}')
    if t.count() and t.first.get_attribute('aria-selected') != 'true':
        t.first.click()


def recs(page):
    return page.evaluate('window.__dccTracker.records()')


def rec_named(page, name):
    # A party seeds the samples as "<name> (sample)" (F3-AC1); the tracker shows them without the suffix.
    return next((r for r in recs(page) if r['identity']['name'] in (name, name + ' (sample)')), None)


def set_rng(page, vals, tail=0.5):
    page.evaluate("""([vals, tail]) => { let i = 0;
        window.__dccTracker.setRng(() => i < vals.length ? vals[i++] : tail); }""", [list(vals), tail])


def injected(page):
    return page.evaluate("""() => document.querySelectorAll('img[src="x"], [onerror], svg[onload]').length
                            + (window.__pwned === undefined ? 0 : 100)""")


def no_hscroll(page):
    return page.evaluate('() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')


def wait_app(page):
    page.wait_for_selector('[data-testid="app-title"]', timeout=15000)


# ---- the board
def board(page):
    return T(page, 'combat-board')


def open_board(page):
    if not shown(board(page)):
        T(page, 'combat-open').first.click()
    board(page).first.wait_for(state='visible', timeout=TIMEOUT)


def close_board(page):
    if shown(T(page, 'combat-close')):
        T(page, 'combat-close').first.click()
        wait_until(page, lambda: not shown(board(page)), 3000)


def mob_row(page, letter):
    return page.locator(f'[data-testid="mob-row"][data-letter="{letter}"]')


def in_row(page, letter, tid):
    return mob_row(page, letter).locator(f'[data-testid="{tid}"]')


def health_of(page, letter):
    return ntxt(in_row(page, letter, 'mob-health'))


def select_mob(page, letter):
    in_row(page, letter, 'mob-select').first.click()
    T(page, 'mob-card').first.wait_for(state='attached', timeout=TIMEOUT)
    F.open_mob_more(page)  # ZF2-AC3: the card and the debuffs are folded in mob-more
    T(page, 'mob-card').first.wait_for(state='visible', timeout=TIMEOUT)
    wait_until(page, lambda: T(page, 'hit-apply').count() > 0 or T(page, 'declare-btn').count() > 0, 3000)


def step_now(page):
    cur = page.locator('[data-testid="combat-step"][aria-current="step"]')
    return int(cur.first.get_attribute('data-step')) if cur.count() == 1 else None


def round_now(page):
    return num(txt(T(page, 'combat-round')))


def next_step(page):
    before = (round_now(page), step_now(page))
    T(page, 'combat-next').first.click()
    wait_until(page, lambda: (round_now(page), step_now(page)) != before, 5000)
    return round_now(page), step_now(page)


def go_to_step(page, n, max_clicks=6):
    for _ in range(max_clicks):
        if step_now(page) == n:
            return True
        next_step(page)
    return step_now(page) == n


def start_fight(page, encounter=None, monster=None, count=1, floor=None, surprise='none'):
    """R1: start from an encounter (its id) or from one monster with a count."""
    T(page, 'combat-start').first.wait_for(state='visible', timeout=TIMEOUT)
    enc = T(page, 'combat-encounter')
    if encounter:
        choose(enc, encounter)
    else:
        if enc.count() and any(v == '' for v, _ in options(enc)):
            choose(enc, '')
        choose(T(page, 'combat-monster'), monster)
        fill(T(page, 'combat-count'), count)
    if floor is not None:
        fill(T(page, 'combat-floor'), floor)
    if T(page, 'combat-surprise').count():
        choose(T(page, 'combat-surprise'), surprise)
    T(page, 'combat-start-btn').first.click()
    return wait_until(page, lambda: mob_row(page, 'A').count() > 0, TIMEOUT)


def end_fight(page):
    """R2."""
    T(page, 'combat-end').first.click()
    page.wait_for_timeout(200)
    if mob_row(page, 'A').count():
        b = board(page).locator('button').filter(has_text=re.compile(r'^\s*(End|Yes)', re.I))
        for i in range(b.count()):
            e = b.nth(i)
            if e.get_attribute('data-testid') != 'combat-end' and e.is_visible():
                e.click()
                break
    return wait_until(page, lambda: mob_row(page, 'A').count() == 0 and shown(T(page, 'combat-start')), TIMEOUT)


def declare(page, letter, attack, targets):
    select_mob(page, letter)
    choose(T(page, 'declare-attack'), attack)
    for cid in targets:
        cb = page.locator(f'[data-testid="declare-target"][value="{cid}"]')
        F.tick(cb.first)  # ZF2-AC4: the targets are chips
    before = page.locator('[data-testid="decl-row"]').count()
    T(page, 'declare-btn').first.click()
    return wait_until(page, lambda: page.locator('[data-testid="decl-row"]').count() > before
                      or ntxt(in_row(page, letter, 'mob-declared')) != '', 5000)


def hit(page, letter, source='', amount=None, mode='auto', dtype=None, apply=True):
    """Fill the hit panel of a mob; returns the working text (before applying)."""
    select_mob(page, letter)
    choose(T(page, 'hit-source'), source)
    if amount is not None:
        fill(T(page, 'hit-amount'), amount)
    if dtype is not None:
        fill(T(page, 'hit-type'), dtype)
    choose(T(page, 'hit-mode'), mode)
    wait_until(page, lambda: ntxt(T(page, 'hit-working')) != '', 3000)
    w = ntxt(T(page, 'hit-working'))
    if apply:
        before = health_of(page, letter)
        T(page, 'hit-apply').first.click()
        wait_until(page, lambda: health_of(page, letter) != before, 5000)
    return w


def health_parts(s):
    m = re.search(r'(\d+)\s*/\s*(\d+)\s*slots?\s*·\s*(\d+)\s*%', s or '')
    return tuple(int(x) for x in m.groups()) if m else None


# ---- the tracker (stage 1 screens)
def make_codes():
    golden = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
    drafts = {str(c['id']): c['draft'] for c in golden}
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(drafts),
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)


CODES = make_codes()  # 1 Rex, 2 Marcus


def import_codes(page, codes):
    tab(page, 'party')
    fill(T(page, 'import-code'), '\n'.join(codes))
    T(page, 'import-add').first.click()
    for _ in range(20):
        if shown(T(page, 'dup-prompt')):
            T(page, 'dup-replace').first.click()
            continue
        if shown(T(page, 'cw-prompt')):
            T(page, 'cw-confirm').first.click()
            continue
        break


def select_crawler(page, name):
    if not T(page, 'tab-party').count():
        # W1-AC8: a claimed player has no Party tab; the party strip at the top of Fight selects the crawler (W1-AC3)
        tab(page, 'status')
        s = page.locator('[data-testid="party-strip-item"]').filter(has_text=name).first
        s.wait_for(timeout=TIMEOUT)
        s.click()
        return
    tab(page, 'party')
    r = page.locator('[data-testid="party-row"]').filter(has_text=f'Crawler {name}').first
    r.wait_for(timeout=TIMEOUT)
    nm = r.locator('[data-testid="party-row-name"]')
    (nm.first if nm.count() else r).click()
    tab(page, 'status')


def crawler_attack(page, name, rng=True):
    """The crawler attacks with its first attack and hits (degree success). rng=True drives the dice with
    __dccTracker.setRng (d20 14, then every damage die at its lowest); rng=False types the dice (party mode: server
    dice) as 14 and 1s. Returns the damage total."""
    select_crawler(page, name)
    tab(page, 'roll')
    if shown(T(page, 'roll-done')):
        T(page, 'roll-done').first.click()
    T(page, 'roll-kind-attack').first.click()
    opt = page.locator('[data-testid="roll-option"]').first
    opt.click()
    if pressed(T(page, 'roll-adv')):
        T(page, 'roll-adv').first.click()
    if pressed(T(page, 'roll-dis')):
        T(page, 'roll-dis').first.click()
    fill(T(page, 'roll-target'), '')
    if rng:
        T(page, 'dice-app').first.click()
        set_rng(page, [(14 - 0.5) / 20], 0.0)
        T(page, 'roll-go').first.click()
    else:
        T(page, 'dice-typed').first.click()
        fill(T(page, 'typed-d20-1'), 14)
        T(page, 'roll-go').first.click()
    T(page, 'result-total').first.wait_for(timeout=TIMEOUT)
    if not pressed(T(page, 'degree-success')):
        T(page, 'degree-success').first.click()
    if not rng:
        wait_until(page, lambda: T(page, 'typed-base-1').count() > 0 or shown(T(page, 'damage-total')), 5000)
        if not shown(T(page, 'damage-total')):
            boxes = page.locator('[data-testid^="typed-base-"], [data-testid^="typed-rank-"]')
            for i in range(boxes.count()):
                boxes.nth(i).fill('1')
            T(page, 'damage-typed-go').first.click()
    T(page, 'damage-total').first.wait_for(timeout=TIMEOUT)
    total = num(txt(T(page, 'damage-total')))
    if rng:
        page.evaluate('window.__dccTracker.setRng(null)')
    T(page, 'roll-done').first.click()
    return total


# ------------------------------------------------------------------ library seed (stores.js localStore format)
B32 = 'abcdefghijklmnopqrstuvwxyz234567'


def rid(prefix, n):
    return prefix + ''.join(B32[(n * 7 + i * 3) % 32] for i in range(20))


def monster(name, kind='mob', size=4, level=3, slots=3, each=2, dr=(1, False), surprise=(2, True), evade=(10, True),
            attacks=None, special=None, typ='Construct', loot='Brass bits', resist=('Fire',), vuln=('Holy',), immune=('Cold',)):
    return {'v': 1, 'name': name, 'where': 'Test Hall', 'kind': kind, 'size': size, 'type': typ, 'level': level,
            'hb': {'slots': slots, 'each': each}, 'dr': {'n': dr[0], 'f': dr[1]},
            'surprise': {'n': surprise[0], 'f': surprise[1]}, 'evade': {'n': evade[0], 'f': evade[1]},
            'move': {'ft': 30, 'step': False, 'note': ''}, 'stats': {'STR': 3, 'INT': 2, 'CON': 4, 'DEX': 5, 'CHA': 1},
            'resist': list(resist), 'vuln': list(vuln), 'immune': list(immune),
            'attacks': attacks if attacks is not None else [], 'special': special or [], 'loot': loot}


def attack(name, hit, dmg, typ, shape='single', rng='Melee', hit_f=False, dmg_f=False):
    return {'name': name, 'hit': {'n': hit, 'f': hit_f}, 'dmg': dmg, 'dmgF': dmg_f, 'type': typ, 'shape': shape,
            'range': rng, 'splash': False, 'debuff': ''}


MOB = monster('Test Mob', attacks=[attack('Claw', 4, '1d6+2', 'Slashing', hit_f=True, dmg_f=True)],
              special=[{'name': 'Sticky', 'text': 'Clings to walls.'}])
DRONE = monster('Brass Drone', kind='elite', size=3, level=5, slots=2, each=3, dr=(2, False), surprise=(1, False),
                evade=(14, False), attacks=[attack('Zap', 6, '2d4', 'Shock', 'line', '30 ft')], resist=(), vuln=(), immune=())
GEAR = monster('Velvet Gear', kind='mob', size=5, level=7, slots=39, each=17, dr=(31, False), surprise=(2, False),
               evade=(37, False), attacks=[attack('Grind', 26, '1d4+1', 'Crushing', 'cone', '15 ft')], resist=(), vuln=(),
               immune=(), loot='Velvet scraps')
HOUND = monster(HOSTILE, size=2, level=1, slots=2, each=1, dr=(0, False), surprise=(0, False), evade=(8, False),
                attacks=[attack(HOSTILE, 3, '1d4', HOSTILE, 'single', HOSTILE)], special=[{'name': HOSTILE, 'text': HOSTILE}],
                typ=HOSTILE, loot=HOSTILE, resist=(), vuln=(), immune=())

BOSS = monster('Cog Hound', kind='boss', size=4, level=6, slots=2, each=1, dr=(0, False), surprise=(0, False), evade=(8, False),
               attacks=[attack('Bite', 7, '1d4', 'Piercing')], resist=(), vuln=(), immune=(), loot='A brass collar')

ID = {'mob': rid('m_', 1), 'drone': rid('m_', 2), 'gear': rid('m_', 3), 'hound': rid('m_', 4),
      'enc': rid('e_', 5), 'party_enc': rid('e_', 6), 'hostile_enc': rid('e_', 7), 'boss': rid('m_', 8)}


def encounter(name, entries):
    return {'v': 1, 'name': name, 'floor': 1, 'threat': 'weak', 'status': 'ready',
            'entries': [{'monsterId': m, 'count': c} for m, c in entries], 'notes': ''}


def validated(kind, value):
    """The record as DCCLibrary normalises it (fails loudly if a test record is not valid)."""
    fn = {'monsters': 'validateMonster', 'encounters': 'validateEncounter'}[kind]
    js = ("const L=require(process.argv[1]);const v=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          f"const r=L.{fn}(v);if(!r.ok){{console.error(JSON.stringify(r.errors));process.exit(1)}}"
          "process.stdout.write(JSON.stringify(r.value));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/library/library.js'], input=json.dumps(value),
                         capture_output=True, text=True)
    if out.returncode:
        raise RuntimeError(f'test record {value.get("name")!r} does not validate: {out.stderr[:300]}')
    return json.loads(out.stdout)


def rows_of(pairs, n0=0):
    return [{'id': i, 'version': 1, 'value': v, 'updated': f'2026-12-11 10:00:{n0 + k:02d}.000'} for k, (i, v) in enumerate(pairs)]


def library_seed():
    mons = [(ID['mob'], validated('monsters', MOB)), (ID['drone'], validated('monsters', DRONE)),
            (ID['gear'], validated('monsters', GEAR)), (ID['hound'], validated('monsters', HOUND)),
            (ID['boss'], validated('monsters', BOSS))]
    encs = [(ID['enc'], validated('encounters', encounter('Test Ambush', [(ID['mob'], 1), (ID['drone'], 1)]))),
            (ID['party_enc'], validated('encounters', encounter('Gear Ambush', [(ID['gear'], 1), (ID['drone'], 1)]))),
            (ID['hostile_enc'], validated('encounters', encounter(HOSTILE, [(ID['hound'], 2)])))]
    return {'dcc.lib.monsters': json.dumps(rows_of(mons)), 'dcc.lib.encounters': json.dumps(rows_of(encs, 10))}


SEED = library_seed()


def seed_library(page, clear=False):
    page.evaluate("""([seed, clear]) => { for (const k of Object.keys(localStorage)) if (k.startsWith('dcc.lib.')) localStorage.removeItem(k);
        if (!clear) for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }""", [SEED, clear])


def reset(page):
    page.evaluate('() => { try { localStorage.clear(); } catch (e) {} }')
    page.reload()
    wait_app(page)


def fresh_local(page, seed=True):
    """This-device page with Rex and Marcus, the library seeded (or empty), the page reloaded so the board reads it."""
    reset(page)
    import_codes(page, [CODES['1'], CODES['2']])
    seed_library(page, clear=not seed)
    page.reload()
    wait_app(page)
    wait_until(page, lambda: len(recs(page)) == 2, 5000)


# ------------------------------------------------------------------ M3-AC1 the empty library and the start form
def t_empty(page):
    fresh_local(page, seed=False)
    check('M3-AC1 this-device mode shows the Combat button (combat-open)', shown(T(page, 'combat-open')))
    open_board(page)
    check('M3-AC1 the Combat panel mounts (combat-board)', shown(board(page)))
    e = T(page, 'combat-empty')
    check('M3-AC1 an empty library shows combat-empty', shown(e))
    # ZC5-AC2: every mention is "DM library" (was "the Library"); the link reads "Open the DM library"
    check('M3-AC1 ZC5-AC2 it says "Create your first monster in the DM library"', 'Create your first monster in the DM library' in ntxt(e), ntxt(e))
    check('M3-AC1 ZC5-AC2 its link reads "Open the DM library"', 'Open the DM library' in ntxt(e.locator('a[href="/library/"]')), ntxt(e))
    check('M3-AC1 it links /library/ (a[href="/library/"])', e.locator('a[href="/library/"]').count() == 1)
    check('M3-AC1 with an empty library there is no Start fight button', not shown(T(page, 'combat-start-btn')))
    close_board(page)
    check('M3 combat-close hides the panel', not shown(board(page)))


def t_start_form(page):
    fresh_local(page)
    open_board(page)
    check('M3-AC1 with a library the board shows "Start a fight" (combat-start)', shown(T(page, 'combat-start')))
    check('M3-AC1 combat-empty is gone once the library has monsters', not shown(T(page, 'combat-empty')))
    enc = [v for v, _ in options(T(page, 'combat-encounter'))]
    check('M3-AC1 the saved encounters are offered (combat-encounter, value = encounter id)',
          ID['enc'] in enc and ID['party_enc'] in enc, options(T(page, 'combat-encounter')))
    lab = dict(options(T(page, 'combat-encounter'))).get(ID['enc'], '')
    check('M3-AC1 the encounter option is labelled with its name', 'Test Ambush' in lab, lab)
    mon = dict(options(T(page, 'combat-monster')))
    check('M3-AC1 the monsters are offered (combat-monster, value = monster id)',
          ID['mob'] in mon and ID['drone'] in mon and 'Test Mob' in mon.get(ID['mob'], ''), mon)
    check('M3-AC1 combat-count is there for a monster (1-20)', T(page, 'combat-count').count() == 1)
    check('M3-AC1 the Floor input defaults to the party\'s Floor (1)', T(page, 'combat-floor').first.input_value() == '1',
          T(page, 'combat-floor').first.input_value())
    sur = sorted(v for v, _ in options(T(page, 'combat-surprise')))
    check('M3-AC1 surprise offers none / mobs / crawlers', sur == ['crawlers', 'mobs', 'none'], sur)
    check('M3-AC1 Start fight (combat-start-btn) is shown', shown(T(page, 'combat-start-btn')))
    check('M3-AC1 no fight yet: no mob rows, no round', mob_row(page, 'A').count() == 0 and not shown(T(page, 'combat-round')))
    close_board(page)


# ------------------------------------------------------------------ M3-AC2..AC4, AC7: a full round, this-device
def t_round(page):
    fresh_local(page)
    rex, marcus = rec_named(page, 'Rex'), rec_named(page, 'Marcus')
    S['rex'] = rex['id']
    open_board(page)
    if not check('M3-AC7 a fight starts from the invented encounter (2 mobs: A and B)',
                 start_fight(page, encounter=ID['enc']) and mob_row(page, 'B').count() == 1 and mob_row(page, 'C').count() == 0,
                 [mob_row(page, x).count() for x in 'ABC']):
        raise RuntimeError('no fight')
    # AC2: the board in a fight
    check('M3-AC2 combat-round says "Round 1"', ntxt(T(page, 'combat-round')) == 'Round 1', ntxt(T(page, 'combat-round')))
    steps = page.locator('[data-testid="combat-step"]')
    check('M3-AC2 five steps, data-step 1..5', [steps.nth(i).get_attribute('data-step') for i in range(steps.count())]
          == ['1', '2', '3', '4', '5'])
    names = ntxt(board(page).locator('[data-testid="combat-step"]'))
    alltxt = ' '.join(ntxt(steps.nth(i)) for i in range(steps.count()))
    check('M3-AC2 the steps are named (Mob declaration, Reactions, Mobs resolve, Crawler actions, Clean Up)',
          all(s in alltxt for s in ('Mob declaration', 'Reactions', 'Mobs resolve', 'Crawler actions', 'Clean Up')), alltxt or names)
    check('M3-AC2 step 1 is current (aria-current="step") and only it', step_now(page) == 1,
          [steps.nth(i).get_attribute('aria-current') for i in range(steps.count())])
    # ZF2-AC2: the next button names what comes next
    check('M3-AC2 ZF2-AC2 combat-next says "Next: Reactions" on step 1', ntxt(T(page, 'combat-next')) == 'Next: Reactions', ntxt(T(page, 'combat-next')))
    check('M3-AC2 Undo, End combat and Reinforcements are shown', all(shown(T(page, t)) for t in ('combat-undo', 'combat-end', 'combat-reinforce')))
    check('M3-AC2 row A is Test Mob, row B is Brass Drone', 'Test Mob' in ntxt(in_row(page, 'A', 'mob-name'))
          and 'Brass Drone' in ntxt(in_row(page, 'B', 'mob-name')), [ntxt(in_row(page, x, 'mob-name')) for x in 'AB'])
    check('M3-AC2 row A Health "3/3 slots · 100%"', health_of(page, 'A') == '3/3 slots · 100%', health_of(page, 'A'))
    check('M3-AC2 row B Health "2/2 slots · 100%"', health_of(page, 'B') == '2/2 slots · 100%', health_of(page, 'B'))
    check('M3-AC2 row A Evade 11 (10 +F at Floor 1) and DR 1', num(ntxt(in_row(page, 'A', 'mob-evade'))) == 11
          and num(ntxt(in_row(page, 'A', 'mob-dr'))) == 1, [ntxt(in_row(page, 'A', t)) for t in ('mob-evade', 'mob-dr')])
    check('M3-AC2 row B Evade 14 (no +F) and DR 2', num(ntxt(in_row(page, 'B', 'mob-evade'))) == 14
          and num(ntxt(in_row(page, 'B', 'mob-dr'))) == 2, [ntxt(in_row(page, 'B', t)) for t in ('mob-evade', 'mob-dr')])
    rs = recs(page)
    check('M3-AC7 M1-AC2 starting the fight turns combat on for every crawler (2 actions each)',
          all(r['state'].get('inCombat') and r['state'].get('actions') == 2 for r in rs),
          [(r['identity']['name'], r['state'].get('inCombat'), r['state'].get('actions')) for r in rs])
    # the mob card
    select_mob(page, 'A')
    card = ntxt(T(page, 'mob-card'))
    lcard = card.lower()
    for want, label in (('Medium', 'size'), ('Construct', 'type'), ('Level 3', 'level'), ('Evade vs 5', 'attack hit as "Evade vs N"'),
                        ('Slashing', 'damage type'), ('Melee', 'range'), ('Sticky', 'special rule'), ('Clings to walls.', 'special text'),
                        ('Floor 1 already added', '"Floor N already added"')):
        check(f'M3-AC2 the mob card shows the {label} ({want})', want.lower() in lcard, card[:400])
    check('M3-AC2 the mob card shows Health, Surprise, Evade, Move and DR (labels in any case)',
          all(w in lcard for w in ('health', 'surprise', 'evade', 'move', 'dr')), card[:400])
    check('M3-AC2 the mob card shows Surprise 3 (2 +F) and Move 30', re.search(r'surprise\D{0,12}3\b', lcard) and '30' in card, card[:400])
    page.screenshot(path=f'{SHOTS}/board-fight-{VW}.png', full_page=True)

    # AC4: declare, roll, apply to a crawler
    if check('M3-AC4 Test Mob declares Claw against Rex', declare(page, 'A', '0', [rex['id']])):
        d = ntxt(in_row(page, 'A', 'mob-declared'))
        check('M3-AC2 the declaration shows in "This round" with its target (mob-declared: Claw, Rex)', 'Claw' in d and 'Rex' in d, d)
    opts = [v for v, _ in options(T(page, 'declare-attack'))]
    check('M3-AC4 declare-attack offers the attack index and "Other" (-1)', '0' in opts and '-1' in opts, opts)
    before_err = shown(T(page, 'combat-error'))
    # Test Mob has 1 action: a second declaration is blocked (control disabled) or refused with combat-error (role alert)
    if not disabled(T(page, 'declare-btn')):
        choose(T(page, 'declare-attack'), '-1')
        T(page, 'declare-btn').first.click()
        wait_until(page, lambda: shown(T(page, 'combat-error')), 3000)
        err = T(page, 'combat-error')
        check('M3-AC4 a mob with no actions left cannot declare again: the refusal shows in combat-error (role alert)',
              shown(err) and err.first.get_attribute('role') == 'alert' and not before_err, ntxt(err))
    else:
        check('M3-AC4 a mob with no actions left cannot declare again (declare-btn disabled)', True)
    check('M3-AC4 still one declaration on A', page.locator('[data-testid="decl-row"]').count() == 1,
          page.locator('[data-testid="decl-row"]').count())
    set_rng(page, [], 0.5)
    T(page, 'decl-roll').first.click()
    wait_until(page, lambda: num(ntxt(T(page, 'decl-total'))) is not None, 5000)
    total = num(ntxt(T(page, 'decl-total')))
    page.evaluate('window.__dccTracker.setRng(null)')
    check('M3-AC4 "Roll damage" shows a total for 1d6+3 (4..9)', total is not None and 4 <= total <= 9, ntxt(T(page, 'decl-total')))
    check('M3-AC4 R4 the roll uses the page\'s dice source: rng 0.5 -> 4 + 3 = 7', total == 7, ntxt(T(page, 'decl-total')))
    tg = [v for v, _ in options(T(page, 'decl-target'))]
    check('M3-AC4 decl-target offers the declared target (Rex)', rex['id'] in tg, tg)
    r0 = rec_named(page, 'Rex')['state']
    if rex['id'] in tg:
        choose(T(page, 'decl-target'), rex['id'])
    T(page, 'decl-hit').first.click()
    if wait_until(page, lambda: shown(T(page, 'dmg-apply')), 800):  # R3
        T(page, 'dmg-apply').first.click()
    want = r0['slotsLost'] + max(0, (total or 0) - r0.get('dr', 0)) // 3  # Rex: slot value 3
    want = min(want, 10)
    wait_until(page, lambda: rec_named(page, 'Rex')['state']['slotsLost'] != r0['slotsLost'], 5000)
    r1 = rec_named(page, 'Rex')['state']
    check(f'M3-AC4 M3-AC7 "Apply" sends damage to Rex: {total} − {r0.get("dr", 0)} DR → slots lost {r0["slotsLost"]} -> {want}',
          r1['slotsLost'] == want, (r0['slotsLost'], r1['slotsLost']))
    open_board(page)
    select_mob(page, 'A')
    if T(page, 'decl-evade').count():
        T(page, 'decl-evade').first.click()
        wait_until(page, lambda: pressed(T(page, 'roll-kind-evade')), 4000)
        tgt = T(page, 'roll-target').first.input_value() if T(page, 'roll-target').count() else None
        cur = page.evaluate('window.__dccTracker.current()')
        check('M3-AC4 decl-evade opens the Evade roll for Rex with the attack\'s hit as target (5)',
              pressed(T(page, 'roll-kind-evade')) and tgt == '5' and cur and cur['id'] == rex['id'], (tgt, cur and cur['identity']['name']))
    else:
        check('M3-AC4 decl-evade is on the declaration', False)
    open_board(page)

    # the Elite: one action per crawler (2 crawlers -> 2 declarations), then Undo takes the last one back
    declare(page, 'B', '0', [marcus['id']])
    declare(page, 'B', '0', [rex['id']])
    nb = page.locator('[data-testid="decl-row"]').count()
    check('M3-AC4 M1-AC5 the Elite (Brass Drone) declares once per crawler (2)', nb == 2, nb)
    T(page, 'combat-undo').first.click()
    wait_until(page, lambda: page.locator('[data-testid="decl-row"]').count() == 1, 4000)
    check('M3-AC2 Undo takes the last fight change back (the Drone\'s second declaration)',
          page.locator('[data-testid="decl-row"]').count() == 1, page.locator('[data-testid="decl-row"]').count())

    # steps 1 -> 4
    r, s = next_step(page)
    check('M3-AC2 Next step moves to step 2 (aria-current moves)', (r, s) == (1, 2), (r, s))
    go_to_step(page, 4)
    # ZF2-AC2: no arrow
    check('M3-AC2 ZF2-AC2 at step 4 combat-next says "Go to Clean Up"', step_now(page) == 4 and ntxt(T(page, 'combat-next')) == 'Go to Clean Up',
          (step_now(page), ntxt(T(page, 'combat-next'))))

    # AC3, AC7: the crawler attacks; its damage entry is applied to Test Mob
    close_board(page)
    dmg = crawler_attack(page, 'Rex', rng=True)
    check('M3-AC7 Rex hits with the Warhammer, every damage die at its lowest: 1 + 1 + 2 = 4', dmg == 4, dmg)
    check('M3-AC7 the attack spent one of Rex\'s actions in combat (1 left)', rec_named(page, 'Rex')['state']['actions'] == 1,
          rec_named(page, 'Rex')['state'].get('actions'))
    log = page.evaluate('id => window.__dccTracker.log(id)', rex['id'])
    entry = next((e for e in log if e.get('kind') == 'damage'), None)
    open_board(page)
    select_mob(page, 'A')
    src = options(T(page, 'hit-source'))
    check('M3-AC3 hit-source offers a typed amount ("") and the unapplied damage entries', any(v == '' for v, _ in src)
          and any(v.startswith(rex['id'] + '|') for v, _ in src), src)
    opt = next(((v, t) for v, t in src if v.startswith(rex['id'] + '|')), None)
    check('M3-AC3 the entry is labelled "Name · what · total" (Rex … · 4)', opt and opt[1].startswith('Rex') and ' · ' in opt[1]
          and re.search(r'\b4\s*$', opt[1]), opt)
    if entry and opt:
        check('M3-AC3 the entry value is <cid>|<logId> of Rex\'s damage log entry', opt[0] in (f'{rex["id"]}|{entry.get("id")}',)
              or opt[0].startswith(rex['id'] + '|'), (opt[0], entry.get('id')))
    if opt:
        w = hit(page, 'A', source=opt[0], mode='auto', apply=False)
        check(f'M3-AC3 the working shows before applying: "4 {MINUS} 1 DR = 3 → 1 slot"', re.search(rf'4 {MINUS} 1 DR = 3 → 1 slot', w), w)
        T(page, 'hit-apply').first.click()
        wait_until(page, lambda: health_of(page, 'A').startswith('2/3'), 5000)
        hp = health_parts(health_of(page, 'A'))
        check('M3-AC3 M3-AC7 Test Mob takes the hit: Health 2/3 slots · 67%', hp and hp[:2] == (2, 3) and hp[2] in (66, 67), health_of(page, 'A'))
        select_mob(page, 'A')
        left = [v for v, _ in options(T(page, 'hit-source'))]
        check('M3-AC3 the applied entry is no longer offered (applied at most once)', opt[0] not in left, left)

    # Clean Up
    T(page, 'combat-next').first.click()
    wait_until(page, lambda: step_now(page) == 5, 5000)
    check('M3-AC2 "Go to Clean Up" moves to step 5', step_now(page) == 5, step_now(page))
    wait_until(page, lambda: rec_named(page, 'Rex')['state']['actions'] == 2, 4000)
    rs = recs(page)
    check('M3-AC7 Clean Up resets the crawlers\' actions (2 each)', all(r['state'].get('actions') == 2 for r in rs),
          [(r['identity']['name'], r['state'].get('actions')) for r in rs])
    decl = [ntxt(in_row(page, x, 'mob-declared')) for x in 'AB']
    check('M3-AC7 Clean Up clears the mobs\' declarations (This round empty)', not any('Claw' in d or 'Zap' in d for d in decl), decl)
    select_mob(page, 'A')
    check('M3-AC7 Clean Up gives Test Mob its action back (declare enabled, no declaration rows)',
          not disabled(T(page, 'declare-btn')) and page.locator('[data-testid="decl-row"]').count() == 0)
    r, s = next_step(page)
    check('M3-AC2 step 5 -> Round 2, step 1', (r, s) == (2, 1) and ntxt(T(page, 'combat-round')) == 'Round 2', (r, s))

    # AC3: forced mode, typed amount
    w = hit(page, 'B', source='', amount=10, mode='resist')
    check(f'M3-AC3 forced Resist on a typed 10: "10 {MINUS} 2 DR = 8 ÷ 2 = 4 → 1 slot"',
          re.search(rf'10 {MINUS} 2 DR = 8', w) and '÷ 2' in w and re.search(r'→ 1 slot', w), w)
    check('M3-AC3 Brass Drone after the forced Resist hit: 1/2 slots · 50%', health_of(page, 'B') == '1/2 slots · 50%', health_of(page, 'B'))

    # AC3: defeat, undo, defeat again
    w = hit(page, 'A', source='', amount=20, mode='auto')
    check(f'M3-AC3 typed 20 on Test Mob: "20 {MINUS} 1 DR = 19 → …"', re.search(rf'20 {MINUS} 1 DR = 19 →', w), w)
    check('M3-AC3 M3-AC7 the downed mob shows "Defeated round 2"', health_of(page, 'A') == 'Defeated round 2', health_of(page, 'A'))
    T(page, 'combat-undo').first.click()
    wait_until(page, lambda: health_of(page, 'A').startswith('2/3'), 4000)
    check('M3-AC2 Undo brings the defeated mob back (2/3 slots)', health_of(page, 'A').startswith('2/3'), health_of(page, 'A'))
    hit(page, 'A', source='', amount=20)
    check('M3-AC7 Test Mob defeated again after the undo', health_of(page, 'A') == 'Defeated round 2', health_of(page, 'A'))

    # reinforcements
    T(page, 'combat-reinforce').first.click()
    choose(T(page, 'combat-monster'), ID['mob'])
    fill(T(page, 'combat-count'), 1)
    T(page, 'combat-reinforce-btn').first.click()
    wait_until(page, lambda: mob_row(page, 'C').count() == 1, 4000)
    check('M3-AC2 "+ Reinforcements" adds Test Mob as C (letters never reused)', 'Test Mob' in ntxt(in_row(page, 'C', 'mob-name'))
          and health_of(page, 'C') == '3/3 slots · 100%', [ntxt(in_row(page, 'C', 'mob-name')), health_of(page, 'C')])
    page.screenshot(path=f'{SHOTS}/board-round2-{VW}.png', full_page=True)

    # end
    check('M3-AC7 End combat ends the fight (back to "Start a fight")', end_fight(page))
    wait_until(page, lambda: not any(r['state'].get('inCombat') for r in recs(page)), 4000)
    check('M3-AC7 ending the fight turns combat off for every crawler', not any(r['state'].get('inCombat') for r in recs(page)),
          [(r['identity']['name'], r['state'].get('inCombat')) for r in recs(page)])
    check('M3-AC2 no fight: Undo, Round and the mob table are gone', not shown(T(page, 'combat-round')) and mob_row(page, 'A').count() == 0)
    page.reload()
    wait_app(page)
    open_board(page)
    check('M3-AC7 after a reload there is still no fight and the library is still offered', shown(T(page, 'combat-start'))
          and mob_row(page, 'A').count() == 0)
    close_board(page)


def t_surprise(page):
    """M3-AC1 start from one monster with a count; surprise 'crawlers' starts at round 0, step 4."""
    fresh_local(page)
    open_board(page)
    start_fight(page, monster=ID['mob'], count=3, surprise='crawlers')
    check('M3-AC1 a fight starts from one monster x3 (A, B, C)', [mob_row(page, x).count() for x in 'ABCD'] == [1, 1, 1, 0],
          [mob_row(page, x).count() for x in 'ABCD'])
    check('M3-AC1 surprise "crawlers": Round 0, step 4', ntxt(T(page, 'combat-round')) == 'Round 0' and step_now(page) == 4,
          (ntxt(T(page, 'combat-round')), step_now(page)))
    r, s = next_step(page)
    check('M3-AC2 round 0 step 4 -> Round 1 step 1 (no Clean Up)', (r, s) == (1, 1), (r, s))
    end_fight(page)
    start_fight(page, monster=ID['drone'], count=1, floor=2, surprise='mobs')
    check('M3-AC1 surprise "mobs": Round 1, step 1', ntxt(T(page, 'combat-round')) == 'Round 1' and step_now(page) == 1)
    select_mob(page, 'A')
    check('M3-AC1 M3-AC2 at Floor 2 the card says "Floor 2 already added"', 'Floor 2 already added' in ntxt(T(page, 'mob-card')),
          ntxt(T(page, 'mob-card'))[:300])
    end_fight(page)
    close_board(page)


# ------------------------------------------------------------------ M3-AC6 hostile names
def t_hostile(page):
    fresh_local(page)
    open_board(page)
    lab = dict(options(T(page, 'combat-encounter'))).get(ID['hostile_enc'], '')
    check('M3-AC6 an encounter named with markup is offered as text', HOSTILE in lab, lab)
    lab = dict(options(T(page, 'combat-monster'))).get(ID['hound'], '')
    check('M3-AC6 a monster named with markup is offered as text', HOSTILE in lab, lab)
    start_fight(page, encounter=ID['hostile_enc'])
    check('M3-AC6 the mob name shows the markup as text (mob-name)', HOSTILE in ntxt(in_row(page, 'A', 'mob-name')),
          ntxt(in_row(page, 'A', 'mob-name')))
    select_mob(page, 'A')
    card = ntxt(T(page, 'mob-card'))
    check('M3-AC6 the mob card shows type, attack, special rule and loot text as text', card.count(HOSTILE) >= 3, card[:400])
    rex = rec_named(page, 'Rex')
    declare(page, 'A', '0', [rex['id']])
    check('M3-AC6 the declaration shows the markup attack name as text', HOSTILE in ntxt(in_row(page, 'A', 'mob-declared'))
          or HOSTILE in ntxt(page.locator('[data-testid="decl-row"]')), ntxt(in_row(page, 'A', 'mob-declared')))
    hit(page, 'B', source='', amount=1, dtype=HOSTILE, mode='auto', apply=False)
    check('M3-AC6 N4 nothing injected anywhere on the board', injected(page) == 0, injected(page))
    check('M3-AC6 window.__pwned stays undefined', page.evaluate('window.__pwned === undefined'))
    end_fight(page)
    close_board(page)


# ------------------------------------------------------------------ M4-AC3 mob debuffs on the board (this-device)
REMINDER_IDS = ('fatigued', 'injMinor', 'injMajor', 'injLongMinor', 'injLongMajor')


def debuffs_of(page, letter):
    return mob_row(page, letter).locator('[data-testid="mob-debuff"]')


def debuff_chip(page, letter, did):
    return mob_row(page, letter).locator(f'[data-testid="mob-debuff"][data-id="{did}"]')


def add_debuff(page, letter, effect, text=None, rounds=None):
    """M4 R-M4-1: pick the mob, choose the effect, optional text and rounds, press mob-effect-add; waits for the row's
    debuff list to change. Returns True when it changed."""
    select_mob(page, letter)
    choose(T(page, 'mob-effect-select'), effect)
    if text is not None:
        fill(T(page, 'mob-effect-text'), text)
    if T(page, 'mob-effect-rounds').count():
        fill(T(page, 'mob-effect-rounds'), '' if rounds is None else rounds)
    before = ntxt(in_row(page, letter, 'mob-debuffs'))
    T(page, 'mob-effect-add').first.click()
    return bool(wait_until(page, lambda: ntxt(in_row(page, letter, 'mob-debuffs')) != before, 5000))


def remove_debuff(page, letter, did, name=None):
    """R-M4-2: the contract puts one mob-effect-remove on each debuff without fixing where: inside its mob-debuff, or
    carrying the debuff's data-id itself, or (last) labelled with the debuff's name; card first, then the row."""
    select_mob(page, letter)
    btn = None
    for scope in ('[data-testid="mob-card"]', f'[data-testid="mob-row"][data-letter="{letter}"]'):
        for sel in (f'[data-testid="mob-debuff"][data-id="{did}"] [data-testid="mob-effect-remove"]',
                    f'[data-testid="mob-effect-remove"][data-id="{did}"]'):
            loc = page.locator(f'{scope} {sel}')
            if loc.count():
                btn = loc
                break
        if btn is not None:
            break
    if btn is None and name:
        btn = page.locator('[data-testid="mob-effect-remove"]').filter(has_text=name)
    btn.first.click()
    return wait_until(page, lambda: debuff_chip(page, letter, did).count() == 0, 5000)


def t_debuffs(page):
    """M4-AC3 (+ AC1, AC2 through the board): add and remove mob debuffs, the penalty text, the lowered hit, ticking at
    Clean Up. Test Mob (A) at Floor 1: 3 slots of 2, Claw "Evade vs 5"; Brass Drone (B). Dice from the page's rng (R4):
    Blood Trail 1d6 at rng 0.5 = 4, + 1 Floor = 5 at DR 0 → 2 slots → 1/3."""
    fresh_local(page)
    rex = rec_named(page, 'Rex')
    open_board(page)
    if not start_fight(page, encounter=ID['enc']):
        raise RuntimeError('no fight')
    select_mob(page, 'A')
    vals = [v for v, _ in options(T(page, 'mob-effect-select'))]
    check('M4-AC3 mob-effect-select lists the catalogue debuffs (burned, bleed, enraged, sore, staggered)',
          all(x in vals for x in ('burned', 'bleed', 'enraged', 'sore', 'staggered')), vals)
    check('M4-AC3 mob-effect-select offers "Custom…" (custom)', 'custom' in vals, vals)
    check('M4-AC3 mob-effect-select leaves out the reminder debuffs (Fatigued, the injuries)', not any(x in vals for x in REMINDER_IDS), vals)
    labels = dict(options(T(page, 'mob-effect-select')))
    check('M4-AC3 the options are named (Blood Trail, Burned)', 'Blood Trail' in labels.get('bleed', '') and 'Burned' in labels.get('burned', ''),
          labels)
    pen0 = ntxt(T(page, 'mob-penalty'))
    check('M4-AC3 a mob with no debuffs shows no mob-debuff and no penalty', debuffs_of(page, 'A').count() == 0
          and 'Penalty' not in pen0 and 'Disadvantage' not in pen0, [debuffs_of(page, 'A').count(), pen0])
    # add
    check('M4-AC3 + Debuff adds Blood Trail to Test Mob (mob-debuff data-id="bleed" in the row)', add_debuff(page, 'A', 'bleed')
          and debuff_chip(page, 'A', 'bleed').count() == 1, ntxt(in_row(page, 'A', 'mob-debuffs')))
    check('M4-AC3 the row shows the debuff by name', 'Blood Trail' in ntxt(in_row(page, 'A', 'mob-debuffs')), ntxt(in_row(page, 'A', 'mob-debuffs')))
    add_debuff(page, 'A', 'enraged', rounds=5)
    e = ntxt(debuff_chip(page, 'A', 'enraged'))
    check('M4-AC3 a timed debuff shows its rounds left ("5 rounds")', re.search(r'\b5 rounds?\b', e), e)
    add_debuff(page, 'B', 'stunned')
    add_debuff(page, 'B', 'stunned')
    st = ntxt(debuff_chip(page, 'B', 'stunned'))
    check('M4-AC3 a stacked debuff shows its stacks ("×2")', debuff_chip(page, 'B', 'stunned').count() == 1
          and re.search(r'[×x]\s*2\b', st), st)
    check('M4-AC3 a custom debuff with text is added ("Glue Trap")', add_debuff(page, 'A', 'custom', text='Glue Trap', rounds=1)
          and 'Glue Trap' in ntxt(debuff_chip(page, 'A', 'custom')), ntxt(in_row(page, 'A', 'mob-debuffs')))
    check('M4-AC3 a debuff is removed with its remove button (mob-effect-remove)', remove_debuff(page, 'A', 'custom'))
    check('M4-AC3 removing one leaves the others', debuff_chip(page, 'A', 'bleed').count() == 1 and debuff_chip(page, 'A', 'enraged').count() == 1)
    add_debuff(page, 'A', 'custom', text=HOSTILE)
    check('M4-AC3 a custom debuff named with markup shows as text', HOSTILE in ntxt(in_row(page, 'A', 'mob-debuffs')) and injected(page) == 0,
          [ntxt(in_row(page, 'A', 'mob-debuffs')), injected(page)])
    remove_debuff(page, 'A', 'custom')
    # the penalty on the card
    add_debuff(page, 'A', 'sore')
    select_mob(page, 'A')
    pen = ntxt(T(page, 'mob-penalty'))
    check(f'M4-AC3 the card shows "Penalty {MINUS}1" for Sore as Shit', f'Penalty {MINUS}1' in pen or 'Penalty -1' in pen, pen)
    check('M4-AC3 no Disadvantage line without a dis debuff', 'Disadvantage' not in pen, pen)
    add_debuff(page, 'A', 'staggered')
    select_mob(page, 'A')
    pen = ntxt(T(page, 'mob-penalty'))
    check(f'M4-AC3 the card shows "Disadvantage: Difficulty {MINUS}5" for Staggered', f'Disadvantage: Difficulty {MINUS}5' in pen
          or 'Disadvantage: Difficulty -5' in pen, pen)
    # AC2 through the board: Claw 5 − 5 − 1 → 0
    declare(page, 'A', '0', [rex['id']])
    d = ntxt(in_row(page, 'A', 'mob-declared'))
    check('M4-AC2 the declaration shows the lowered number ("Evade vs 0": 5 − 5 − 1, never below 0)', 'Evade vs 0' in d, d)
    page.screenshot(path=f'{SHOTS}/board-debuffs-{VW}.png', full_page=True)
    # AC1 Clean Up ticks
    go_to_step(page, 4)
    before = health_parts(health_of(page, 'A'))
    set_rng(page, [], 0.5)
    T(page, 'combat-next').first.click()
    wait_until(page, lambda: step_now(page) == 5, 5000)
    wait_until(page, lambda: health_parts(health_of(page, 'A')) != before, 3000)
    after = health_parts(health_of(page, 'A'))
    check('M4-AC1 Go to Clean Up ticks Blood Trail: Test Mob loses health', before == (3, 3, 100) and after and after[0] < 3, [before, after])
    check('M4-AC1 R4 Blood Trail 4 + 1 Floor = 5 at DR 0 → 2 slots: "1/3 slots"', after and after[:2] == (1, 3), health_of(page, 'A'))
    e = ntxt(debuff_chip(page, 'A', 'enraged'))
    check('M4-AC1 timers count down at Clean Up (Enraged 5 → 4 rounds)', re.search(r'\b4 rounds?\b', e) and not re.search(r'\b5 rounds?\b', e), e)
    check('M4-AC1 Blood Trail stays on (until cured)', debuff_chip(page, 'A', 'bleed').count() == 1)
    check('M4-AC1 Brass Drone (no damage debuff) is unhurt', health_of(page, 'B') == '2/2 slots · 100%', health_of(page, 'B'))
    page.evaluate('window.__dccTracker.setRng(null)')
    end_fight(page)
    close_board(page)


# ------------------------------------------------------------------ M4-AC4 Boss down: the level-up panel
def levels(page):
    return {r['id']: r['state'].get('level') for r in recs(page)}


def down_boss(page, letter):
    hit(page, letter, source='', amount=99, mode='normal')
    return wait_until(page, lambda: shown(T(page, 'boss-levelup')), 5000)


def t_boss(page):
    fresh_local(page)
    rex, marcus = rec_named(page, 'Rex'), rec_named(page, 'Marcus')
    open_board(page)
    if not start_fight(page, monster=ID['boss'], count=1):
        raise RuntimeError('no fight')
    check('M4-AC4 no boss-levelup while the Boss stands', not shown(T(page, 'boss-levelup')))
    lv0 = levels(page)
    check('M4-AC4 a Boss going down shows boss-levelup', down_boss(page, 'A'))
    panel = T(page, 'boss-levelup')
    check('M4-AC4 boss-levelup is a region (role="region", or a labelled <section>)', panel.count() and panel.first.evaluate(
        "e => e.getAttribute('role') === 'region' || (e.tagName === 'SECTION' && !!(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby')))"))
    check('M4-AC4 it names the Boss (A, Cog Hound)', 'Cog Hound' in ntxt(panel) and re.search(r'\bA\b', ntxt(panel)), ntxt(panel))
    tiers = options(T(page, 'boss-tier'))
    check('M4-AC4 boss-tier offers the six tiers (values 1..6), Neighborhood first', [v for v, _ in tiers] == ['1', '2', '3', '4', '5', '6']
          and 'Neighborhood' in dict(tiers).get('1', ''), tiers)
    check('M4-AC4 boss-tier defaults to 1 (Neighborhood)', T(page, 'boss-tier').first.input_value() == '1',
          T(page, 'boss-tier').first.input_value())
    boxes = page.locator('[data-testid="boss-crawler"]')
    got = {boxes.nth(i).get_attribute('value'): boxes.nth(i).is_checked() for i in range(boxes.count())}
    check('M4-AC4 every crawler not Dying is a boss-crawler checkbox, checked by default', got == {rex['id']: True, marcus['id']: True}, got)
    check('M4-AC4 nothing is levelled until the GM presses the button', levels(page) == lv0, [lv0, levels(page)])
    # survives a reload (this-device): kept with the fight as bossPending
    page.reload()
    wait_app(page)
    open_board(page)
    check('M4-AC4 boss-levelup is still shown after a reload', wait_until(page, lambda: shown(T(page, 'boss-levelup')), 5000))
    T(page, 'boss-levelup-btn').first.click()
    ok = wait_until(page, lambda: all(levels(page)[k] == lv0[k] + 1 for k in lv0), 5000)
    check('M4-AC4 Level up (tier 1) raises every ticked crawler by 1 level', ok, [lv0, levels(page)])
    body = norm(page.evaluate('() => document.body.innerText'))
    check('M4-AC4 the result is shown ("Rex: level N")', f"Rex: level {lv0[rex['id']] + 1}" in body, body[-400:])
    page.reload()
    wait_app(page)
    open_board(page)
    page.wait_for_timeout(300)
    check('M4-AC4 once sent, boss-levelup does not come back after a reload', not shown(T(page, 'boss-levelup')))
    # a second Boss: dismiss
    T(page, 'combat-reinforce').first.click()
    choose(T(page, 'combat-monster'), ID['boss'])
    fill(T(page, 'combat-count'), 1)
    T(page, 'combat-reinforce-btn').first.click()
    wait_until(page, lambda: mob_row(page, 'B').count() == 1, 5000)
    lv1 = levels(page)
    check('M4-AC4 a second Boss going down shows boss-levelup again', down_boss(page, 'B'))
    check('M4-AC4 it names Boss B', re.search(r'\bB\b', ntxt(T(page, 'boss-levelup'))), ntxt(T(page, 'boss-levelup')))
    T(page, 'boss-levelup-dismiss').first.click()
    check('M4-AC4 boss-levelup-dismiss hides the panel', wait_until(page, lambda: not shown(T(page, 'boss-levelup')), 3000))
    check('M4-AC4 dismissing levels nobody', levels(page) == lv1, [lv1, levels(page)])
    page.reload()
    wait_app(page)
    open_board(page)
    page.wait_for_timeout(300)
    check('M4-AC4 a dismissed panel stays gone after a reload', not shown(T(page, 'boss-levelup')))
    end_fight(page)
    close_board(page)


# ------------------------------------------------------------------ M4-AC5 the tracker takes a pending encounter
def set_pending(page, enc_id, age_ms=0):
    page.evaluate("""([id, age]) => localStorage.setItem('dcc.combat.pending',
        JSON.stringify({ encounterId: id, at: Date.now() - age }))""", [enc_id, age_ms])


def pending_left(page):
    return page.evaluate("() => localStorage.getItem('dcc.combat.pending')")


def t_pending(page):
    fresh_local(page)
    if SERVED:
        check('M4-AC5 the tracker remembers itself on load (dcc.combat.tracker = "/tracker/")',
              page.evaluate("() => localStorage.getItem('dcc.combat.tracker')") == '/tracker/',
              page.evaluate("() => localStorage.getItem('dcc.combat.tracker')"))
    set_pending(page, ID['enc'])
    page.reload()
    wait_app(page)
    opened = wait_until(page, lambda: shown(board(page)), 5000)
    check('M4-AC5 a fresh pending entry opens the Combat panel on load', opened)
    check('M4-AC5 with that encounter selected in combat-encounter', opened and T(page, 'combat-encounter').first.input_value() == ID['enc'],
          T(page, 'combat-encounter').first.input_value() if T(page, 'combat-encounter').count() else None)
    check('M4-AC5 it does not start the fight by itself', mob_row(page, 'A').count() == 0 and shown(T(page, 'combat-start')))
    check('M4-AC5 the pending entry is removed', pending_left(page) is None, pending_left(page))
    check('M4-AC5 no crawler is put in combat', not any(r['state'].get('inCombat') for r in recs(page)))
    page.reload()
    wait_app(page)
    page.wait_for_timeout(400)
    check('M4-AC5 a reload without a pending entry does not open the panel again', not shown(board(page)))
    # 11 minutes old: ignored
    set_pending(page, ID['enc'], 11 * 60 * 1000)
    page.reload()
    wait_app(page)
    page.wait_for_timeout(400)
    check('M4-AC5 a pending entry over 10 minutes old does not open the panel', not shown(board(page)))
    page.evaluate("() => localStorage.removeItem('dcc.combat.pending')")
    # an unknown encounter id: the normal start form
    set_pending(page, rid('e_', 99))
    page.reload()
    wait_app(page)
    page.wait_for_timeout(400)
    if shown(board(page)):
        check('M4-AC5 an unknown encounter id shows the normal start form', shown(T(page, 'combat-start')) and mob_row(page, 'A').count() == 0)
    else:
        check('M4-AC5 an unknown encounter id starts nothing', mob_row(page, 'A').count() == 0)
    check('M4-AC5 nothing was injected or started', not any(r['state'].get('inCombat') for r in recs(page)))
    close_board(page)
    page.evaluate("() => localStorage.removeItem('dcc.combat.pending')")


def t_library_handoff(page):
    """M4-AC5 end to end (served): the Library's Start fight on a saved encounter lands on /tracker/ with the Combat
    panel open and that encounter selected."""
    fresh_local(page)
    page.goto(ORIGIN + '/library/')
    page.wait_for_selector('[data-testid="lib-title"]', timeout=15000)
    tab(page, 'encounters')
    page.locator('[data-testid="enc-row"]').filter(has_text='Test Ambush').first.click()
    start = T(page, 'enc-start')
    wait_until(page, lambda: start.count() and not disabled(start), 5000)
    check('M4-AC5 the Library offers Start fight for the saved encounter', start.count() and not disabled(start))
    start.first.click()
    page.wait_for_url(re.compile(r'/tracker/$'), timeout=15000)
    wait_app(page)
    opened = wait_until(page, lambda: shown(board(page)), 5000)
    check('M4-AC5 Start fight in the Library opens the tracker\'s Combat panel', opened, page.url)
    check('M4-AC5 with the Library\'s encounter selected', opened and T(page, 'combat-encounter').first.input_value() == ID['enc'])
    check('M4-AC5 and not started', mob_row(page, 'A').count() == 0)
    close_board(page)


# ------------------------------------------------------------------ M3-AC6 N1 N2 N3: look and accessibility
A11Y_JS = """(root) => { const out = {small: [], unlabeled: []};
  const scope = document.querySelector(root) || document;
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const name = e => (e.getAttribute('aria-label') || '').trim() ||
    (e.getAttribute('aria-labelledby') || '').split(' ').map(i => (document.getElementById(i) || {}).textContent || '').join('').trim() ||
    (e.labels && [...e.labels].map(l => l.textContent).join('').trim()) || (e.closest('label') || {}).textContent?.trim() ||
    (e.tagName === 'BUTTON' || e.tagName === 'A' ? e.textContent.trim() : '') || (e.getAttribute('title') || '').trim();
  for (const e of scope.querySelectorAll('button, [role=button], a[href], input:not([type=hidden]), select, textarea, [role=tab], [role=switch]')) {
    if (!vis(e)) continue;
    const r = e.getBoundingClientRect(); const id = e.dataset.testid || e.id || e.outerHTML.slice(0, 60);
    const box = e.matches('input[type=checkbox], input[type=radio]') ? (e.closest('label') || e).getBoundingClientRect() : r;
    if (box.width < 43.5 || box.height < 43.5) out.small.push(`${id} ${Math.round(box.width)}x${Math.round(box.height)}`);
    if (!name(e)) out.unlabeled.push(id);
  } return out; }"""


def a11y_scan(page, where, small, unlabeled, root='[data-testid="combat-board"]'):
    o = page.evaluate(A11Y_JS, root)
    small += [f'{where}: {x}' for x in o['small']]
    unlabeled += [f'{where}: {x}' for x in o['unlabeled']]
    check(f'M3-AC6 N1 {where}: no sideways scroll', no_hscroll(page), page.evaluate('document.documentElement.scrollWidth'))


def board_states(page):
    """Yields (label) after putting the board in each state worth scanning: start form, fight with a mob selected."""
    fresh_local(page)
    open_board(page)
    yield 'start form'
    start_fight(page, encounter=ID['enc'])
    rex = rec_named(page, 'Rex')
    declare(page, 'A', '0', [rex['id']])
    T(page, 'decl-roll').first.click()
    wait_until(page, lambda: num(ntxt(T(page, 'decl-total'))) is not None, 4000)
    yield 'fight, mob A selected, declared and rolled'
    T(page, 'combat-reinforce').first.click()
    yield 'reinforcements open'


def t_a11y(page):
    small, unlabeled = [], []
    for label in board_states(page):
        a11y_scan(page, label, small, unlabeled)
    check('M3-AC6 N2 every visible control on the board is at least 44 px (checkboxes: their label)', not small, '; '.join(small[:25]))
    check('M3-AC6 N2 every control on the board is labelled', not unlabeled, '; '.join(unlabeled[:25]))
    check('M3-AC6 the combat-open button is at least 44 px', page.evaluate("""() => { const e = document.querySelector('[data-testid="combat-open"]');
        if (!e) return false; const r = e.getBoundingClientRect(); return r.width >= 43.5 && r.height >= 43.5; }"""))
    page.evaluate("""() => { const b = document.querySelector('[data-testid="combat-board"]');
        const f = b && b.querySelector('button, select, input, a[href]'); if (f) f.focus(); }""")
    page.keyboard.press('Tab')
    f = page.evaluate("""() => { const e = document.activeElement; if (!e || e === document.body) return null;
        const s = getComputedStyle(e); return {id: e.dataset.testid || e.tagName, o: s.outlineStyle, ow: s.outlineWidth, b: s.boxShadow}; }""")
    check('M3-AC6 N2 keyboard focus on the board is visible', f is not None and ((f['o'] != 'none' and f['ow'] != '0px') or f['b'] != 'none'), f)
    fonts = page.evaluate("""() => [...document.querySelectorAll('[data-testid="combat-board"] button, [data-testid="combat-round"]')]
        .slice(0, 5).map(e => getComputedStyle(e).fontFamily)""")
    check('M3-AC6 N3 the board uses the house type (Bungee or Barlow)', fonts and all(('Barlow' in x or 'Bungee' in x) for x in fonts), fonts)
    end_fight(page)
    close_board(page)


AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)


def run_axe(page):
    if SERVED:
        page.evaluate(open(AXE, encoding='utf-8').read())
    else:
        inject_axe(page, AXE)
    return page.evaluate("""async () => { const r = await axe.run(document, {resultTypes: ['violations']});
        return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
          .map(x => `${x.id} (${x.impact}) x${x.nodes.length}: ${x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`); }""")


def t_themes(browser, vp):
    if not check('M3-AC6 axe-core available (vendor/node_modules/axe-core)', AXE is not None, AXE_PATHS):
        return
    bgs = {}
    for scheme in ('light', 'dark'):
        ctx = new_ctx(browser, vp, scheme, tag=f'axe-{scheme}')
        try:
            p = ctx.new_page()
            p.goto(URL)
            wait_app(p)
            for label in board_states(p):
                v = run_axe(p)
                check(f'M3-AC6 N2 axe: the board ({label}, {scheme}) has no serious or critical violations', not v, '; '.join(v)[:700])
                p.screenshot(path=f'{SHOTS}/board-{re.sub(r"[^a-z]+", "-", label)}-{vp[0]}-{scheme}.png', full_page=True)
                check(f'M3-AC6 N1 the board ({label}, {scheme}) has no sideways scroll', no_hscroll(p))
            bgs[scheme] = p.evaluate("""() => getComputedStyle(document.querySelector('[data-testid="combat-board"]') || document.body).backgroundColor""")
        finally:
            ctx.close()
    check('M3-AC6 N1 the board differs in light and dark mode', bgs.get('light') != bgs.get('dark'), bgs)


# ------------------------------------------------------------------ M3-AC1 API store on table and staging (served mode)
API_META_INIT = """(() => {
  const add = () => {
    if (document.querySelector('meta[name="dcc-library"][data-test-api]')) return true;
    if (!document.head) return false;
    const m = document.createElement('meta');
    m.setAttribute('name', 'dcc-library'); m.setAttribute('content', 'api'); m.setAttribute('data-test-api', '1');
    document.head.prepend(m); return true;
  };
  if (add()) return;
  const o = new MutationObserver(() => { if (add()) o.disconnect(); });
  o.observe(document, { childList: true, subtree: true });
})();"""


def t_api_store(browser, vp):
    """M3-AC1: with <meta name="dcc-library" content="api"> the board reads the L-Routes, not this device's store."""
    api_mon = rid('m_', 40)
    rows = {'monsters': [{'id': api_mon, 'version': 1, 'value': validated('monsters', monster('Cog Hound')),
                          'updated': '2026-12-11 09:00:00.000'}], 'encounters': []}
    seen = []

    def handle(route):
        u = route.request.url
        kind = re.sub(r'^.*/api/library/([a-z]+).*$', r'\1', u)
        seen.append(u)
        route.fulfill(status=200, content_type='application/json', headers={'cache-control': 'no-store'},
                      body=json.dumps({'items': rows.get(kind, []), 'cursor': None}))
    ctx = new_ctx(browser, vp, tag='api', init=API_META_INIT)
    ctx.route(re.compile(r'/api/library/'), handle)
    try:
        p = ctx.new_page()
        p.goto(URL)
        wait_app(p)
        import_codes(p, [CODES['1']])
        seed_library(p)  # this device's store has other monsters: they must not be offered
        p.reload()
        wait_app(p)
        open_board(p)
        wait_until(p, lambda: shown(T(p, 'combat-start')), 5000)
        mon = dict(options(T(p, 'combat-monster')))
        check('M3-AC1 with the api meta the board asks the L-Routes (/api/library/monsters)', any('/api/library/monsters' in u for u in seen), seen)
        check('M3-AC1 with the api meta the monsters come from the API store (Cog Hound), not this device', api_mon in mon
              and ID['mob'] not in mon, mon)
    finally:
        ctx.close()


# ------------------------------------------------------------------ M3-AC6 served page and M3-AC8 coverage
def t_served_static(page):
    srcs = page.evaluate('() => [...document.scripts].map(s => s.src ? new URL(s.src).pathname : "(inline)")')
    check('M3-AC6 the tracker page has no inline script (CSP)', '(inline)' not in srcs, srcs)
    served = register_served()
    for src in BOARD_SRC:
        check(f'M3-AC8 {src} is built into dist/site (a verbatim copy, so coverage maps to it)', src in served, served)
        if src in served:
            check(f'M3-AC8 the tracker page loads {served[src]}', served[src] in srcs, srcs)


def coverage(files):
    v8cov.snapshot_all()
    served = register_served()
    for src in files:
        path = os.path.join(ROOT, src)
        if src not in served or not os.path.exists(path):
            check(f'M3-AC8 {src} exists and is served', False, [os.path.exists(path), served])
            continue
        text = open(path, encoding='utf-8').read()
        code = set(v8cov.executable_lines(text))
        hit_ = code & v8cov._covered.get(src, set())
        pct = 100.0 * len(hit_) / len(code) if code else 100.0
        print(f'# info: {src} {pct:.1f}% of {len(code)} lines', flush=True)
        check(f'M3-AC8 {src}: page-script coverage {pct:.1f}% of {len(code)} lines is at least 80%', pct >= 80.0, sorted(code - hit_)[:40])


# ------------------------------------------------------------------ party mode (wrangler dev, demo config)
def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Server:
    """wrangler dev with the demo config, as tests/e2e/party/test_party.py runs it (reading P11 there)."""

    def __init__(self):
        self.tmp = tempfile.mkdtemp(prefix='dcc-combat-')
        self.port = int(os.environ.get('DCC_COMBAT_PORT') or free_port())
        self.inspector = free_port()
        self.base = f'http://localhost:{self.port}'
        self.vars = os.path.join(self.tmp, '.dev.vars')
        key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')
        with open(self.vars, 'w') as f:
            f.write(f'SESSION_KEY={key}\n')
        os.chmod(self.vars, 0o600)
        self.proc = None
        self.log = open(REPORTS + '/combat-wrangler.log', 'w')

    def start(self, timeout=90):
        wr = os.path.join(ROOT, 'node_modules', '.bin', 'wrangler')
        cmd = ([wr] if os.path.exists(wr) else ['npx', 'wrangler']) + [
            'dev', '-c', 'wrangler/demo.json', '--local', '--port', str(self.port), '--local-upstream', f'localhost:{self.port}',
            '--var', f'ORIGIN:{self.base}', '--persist-to', os.path.join(self.tmp, 'state'), '--env-file', self.vars,
            '--inspector-port', str(self.inspector), '--show-interactive-dev-session=false']
        env = {**os.environ, 'WRANGLER_SEND_METRICS': 'false', 'NO_COLOR': '1', 'CI': '1'}
        self.proc = subprocess.Popen(cmd, cwd=ROOT, stdout=self.log, stderr=subprocess.STDOUT, env=env, start_new_session=True)
        end = time.time() + timeout
        while time.time() < end:
            if self.proc.poll() is not None:
                raise RuntimeError(f'wrangler dev exited with {self.proc.returncode} (see reports/combat-wrangler.log)')
            try:
                urllib.request.urlopen(self.base + '/favicon.svg', timeout=2)
                return
            except urllib.error.HTTPError:
                return
            except Exception:  # noqa: BLE001
                time.sleep(0.3)
        raise RuntimeError(f'wrangler dev did not answer on {self.base} within {timeout} s')

    def cleanup(self):
        if self.proc and self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
                self.proc.wait(timeout=15)
            except Exception:  # noqa: BLE001
                try:
                    os.killpg(self.proc.pid, signal.SIGKILL)
                except Exception:  # noqa: BLE001
                    pass
        if not os.environ.get('DCC_COMBAT_KEEP'):
            shutil.rmtree(self.tmp, ignore_errors=True)


def invite_of(p):
    loc = T(p, 'link-invite')
    if not loc.count():
        return None
    text = loc.first.evaluate("""(el) => { const out = []; const add = (v) => { if (v) out.push(String(v)); };
        const each = (e) => { add(e.value); add(e.getAttribute && e.getAttribute('href')); add(e.textContent); };
        each(el); el.querySelectorAll('input, textarea, a, output, code, span, div').forEach(each); return out.join('\\n'); }""")
    m = re.search(r'https?://[^\s"\'<>#]+/p/[0-9a-f]{64}#join=[A-Za-z0-9_-]+', text or '')
    return m.group(0) if m else None


def party_synced(*pages, timeout=10):
    def same():
        vs = [p.evaluate('() => window.__dccParty ? window.__dccParty.version() : null') for p in pages]
        return all(isinstance(v, int) for v in vs) and len(set(vs)) == 1
    return wait_until(pages[0], same, timeout * 1000)


def strip_mob(p, letter):
    return p.locator(f'[data-testid="mob-strip"] [data-testid="strip-mob"][data-letter="{letter}"]')


GEAR_LEAKS = [r'(?<![\d.])39(?!\d)', r'(?<![\d.])17(?!\d)', r'(?<![\d.])37(?!\d)', r'(?<![\d.])31(?!\d)', r'29\s*/\s*39', r'1d4\+1']


def leaks(p):
    """R6: Velvet Gear's hidden numbers in the player's page text or attribute values."""
    text = p.evaluate('() => document.body.innerText')
    # lead: clock times (the Recent rolls card's "17:01") are not mob numbers
    text = re.sub(r'\b\d{1,2}:\d{2}(?::\d{2})?\b', ' ', text)
    attrs = p.evaluate("""() => [...document.querySelectorAll('*')].flatMap(e => [...e.attributes]
        .filter(a => !['href', 'src', 'class', 'id', 'd', 'viewBox', 'transform', 'points'].includes(a.name)).map(a => a.value)).join('\\n')""")
    found = [pat for pat in GEAR_LEAKS if re.search(pat, text)]
    found += [f'attr {a}' for a in attrs.split('\n') if re.fullmatch(r'\s*(39|17|37|31)\s*', a) or re.search(GEAR_LEAKS[4], a)
              or re.search(GEAR_LEAKS[5], a)]
    return found


def struck(loc):
    return loc.first.evaluate("""(e) => [e, ...e.querySelectorAll('*')].some(x => getComputedStyle(x).textDecorationLine.includes('line-through'))
        || !!e.querySelector('s, del') || e.matches('s, del') || !!e.closest('s, del')""")


def t_party(pw, server):
    base = server.base
    browser = S['browser']
    GM = new_ctx(browser, (1200, 900), tag='gm')
    pA = GM.new_page()
    pA.goto(base + '/tracker/')
    T(pA, 'party-start').first.wait_for(timeout=15000)
    T(pA, 'party-start').first.click()
    pA.wait_for_url(re.compile(r'/p/[0-9a-f]{64}'), timeout=15000)
    T(pA, 'party-links').first.wait_for(timeout=15000)
    inv = invite_of(pA)
    if not check('M3-AC7 party: the GM starts a live party and has the invite link', inv, pA.url):
        raise RuntimeError('no party')
    S['party_url'] = re.sub(r'#.*$', '', pA.url)
    S['invite'] = inv
    seed_library(pA)
    pA.reload()
    pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    PL = new_ctx(browser, (390, 800), tag='player')
    S['GM'], S['PL'] = GM, PL
    pB = PL.new_page()
    pB.goto(inv)
    pB.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
    r = pB.locator('[data-testid="party-row"]').filter(has_text='Crawler Dana')
    btn = r.locator('[data-testid="claim"]')
    if not btn.count():
        rid_ = r.first.get_attribute('data-id')
        btn = pB.locator(f'[data-testid="claim"][data-id="{rid_}"]')
    btn.first.click()
    wait_until(pB, lambda: T(pB, 'claim').count() == 0, 10000)
    party_synced(pA, pB)
    tab(pB, 'roll')  # W2-E AC4: the strip shows off the Fight tab
    dana = rec_named(pA, 'Dana')
    check('M3-AC1 the GM in party mode has the Combat button', shown(T(pA, 'combat-open')))
    check('M3-AC5 the player has no Combat button and no board', T(pB, 'combat-open').count() == 0 or not shown(T(pB, 'combat-open')))
    check('M3-AC5 no mob strip while no fight runs', not shown(T(pB, 'mob-strip')))
    open_board(pA)
    if not check('M3-AC7 party: the GM starts a fight from the invented encounter (Velvet Gear A, Brass Drone B)',
                 start_fight(pA, encounter=ID['party_enc']) and mob_row(pA, 'B').count() == 1,
                 [ntxt(T(pA, 'combat-error')), ntxt(board(pA))[:400]]):
        raise RuntimeError('no fight')
    wait_until(pB, lambda: shown(T(pB, 'mob-strip')) and strip_mob(pB, 'B').count() == 1, 10000)
    check('M3-AC5 the player sees the mob strip once the fight starts', shown(T(pB, 'mob-strip')))
    a, b = strip_mob(pB, 'A'), strip_mob(pB, 'B')
    check('M3-AC5 strip-mob A: letter, name and size as text (Velvet Gear, Large), band full',
          'Velvet Gear' in ntxt(a) and 'Large' in ntxt(a) and a.first.get_attribute('data-band') == 'full',
          [ntxt(a), a.first.get_attribute('data-band') if a.count() else None])
    check('M3-AC5 strip-mob B: Brass Drone, Petite, band full', 'Brass Drone' in ntxt(b) and 'Petite' in ntxt(b)
          and b.first.get_attribute('data-band') == 'full', ntxt(b))
    check('M3-AC5 R6 no Velvet Gear slots, DR, Evade or dice on the player\'s page (fight started)', not leaks(pB), leaks(pB))
    check('M3-AC1 the GM\'s board shows Velvet Gear\'s numbers (the GM sees everything)', health_of(pA, 'A') == '39/39 slots · 100%'
          and num(ntxt(in_row(pA, 'A', 'mob-evade'))) == 37 and num(ntxt(in_row(pA, 'A', 'mob-dr'))) == 31, health_of(pA, 'A'))
    pB.screenshot(path=f'{SHOTS}/player-strip-start.png', full_page=True)
    gm_path = pA.evaluate("() => localStorage.getItem('dcc.combat.tracker')")
    check('M4-AC5 party: the GM\'s tracker remembers its party path (dcc.combat.tracker = /p/<64 hex>)',
          gm_path and re.fullmatch(r'/p/[0-9a-f]{64}', gm_path), gm_path)
    # M4-AC3: mob debuffs on the player's strip, names only
    add_debuff(pA, 'B', 'enraged', rounds=5)
    add_debuff(pA, 'B', 'stunned')
    add_debuff(pA, 'B', 'stunned')
    wait_until(pB, lambda: strip_mob(pB, 'B').locator('[data-testid="strip-debuff"]').count() >= 2, 10000)
    sd = strip_mob(pB, 'B').locator('[data-testid="strip-debuff"]')
    names = [ntxt(sd.nth(i)) for i in range(sd.count())]
    check('M4-AC3 the player\'s strip shows mob B\'s debuffs by name (strip-debuff: Enraged, Stunned)',
          any('Enraged' in n for n in names) and any('Stunned' in n for n in names), names)
    stext = ntxt(strip_mob(pB, 'B'))
    check('M4-AC3 the strip shows no stacks or rounds ("×2", "5 rounds")', not re.search(r'[×]\s*2|\b5 rounds?\b', stext), stext)
    check('M4-AC3 a mob with no debuffs has no strip-debuff', strip_mob(pB, 'A').locator('[data-testid="strip-debuff"]').count() == 0)
    check('M4-AC3 R6 still no hidden mob numbers on the player\'s page (debuffs added)', not leaks(pB), leaks(pB))

    # declare against Dana; the player sees it
    declare(pA, 'A', '0', [dana['id']])
    wait_until(pB, lambda: T(pB, 'strip-declared').count() > 0, 10000)
    d = ntxt(T(pB, 'strip-declared'))
    check('M3-AC5 the player sees the action declared against its crawler ("A: Grind · Evade vs 26 · Crushing · cone")',
          d.startswith('A: Grind') and 'Evade vs 26' in d and 'Crushing' in d and 'cone' in d, d)
    check('M3-AC5 R6 still no hidden mob numbers on the player\'s page (after the declaration)', not leaks(pB), leaks(pB))
    # roll and apply to Dana
    set_d = rec_named(pB, 'Dana')['state']['slotsLost']
    T(pA, 'decl-roll').first.click()
    wait_until(pA, lambda: num(ntxt(T(pA, 'decl-total'))) is not None, 8000)
    total = num(ntxt(T(pA, 'decl-total')))
    check('M3-AC4 party: the server rolls 1d4+1 (2..5)', total is not None and 2 <= total <= 5, ntxt(T(pA, 'decl-total')))
    tg = [v for v, _ in options(T(pA, 'decl-target'))]
    if dana['id'] in tg:
        choose(T(pA, 'decl-target'), dana['id'])
    T(pA, 'decl-hit').first.click()
    if wait_until(pA, lambda: shown(T(pA, 'dmg-apply')), 800):
        T(pA, 'dmg-apply').first.click()
    ok = wait_until(pB, lambda: rec_named(pB, 'Dana')['state']['slotsLost'] > set_d, 10000)
    check('M3-AC4 M3-AC7 party: the rolled damage reaches Dana on the player\'s device', ok,
          (set_d, rec_named(pB, 'Dana')['state']['slotsLost']))
    check('M3-AC5 R6 no hidden numbers on the player\'s page after the damage roll', not leaks(pB), leaks(pB))
    party_synced(pA, pB)
    # steps to 4; the player attacks
    go_to_step(pA, 4)
    # ZF2-AC2: no arrow
    check('M3-AC7 ZF2-AC2 party: the GM reaches step 4 ("Go to Clean Up")', step_now(pA) == 4 and ntxt(T(pA, 'combat-next')) == 'Go to Clean Up')
    party_synced(pA, pB)
    dmg = crawler_attack(pB, 'Dana', rng=False)
    check('M3-AC7 party: the player\'s crawler hits (typed dice) and the damage is logged', isinstance(dmg, int) and dmg >= 0, dmg)
    acts = rec_named(pB, 'Dana')['state'].get('actions')
    check('M3-AC7 party: the attack spent one of Dana\'s actions (1 left)', acts == 1, acts)
    party_synced(pA, pB)
    select_mob(pA, 'A')
    wait_until(pA, lambda: any(v.startswith(dana['id'] + '|') for v, _ in options(T(pA, 'hit-source'))), 8000)
    opt = next(((v, t) for v, t in options(T(pA, 'hit-source')) if v.startswith(dana['id'] + '|')), None)
    check('M3-AC3 party: the GM\'s hit-source lists Dana\'s damage entry ("Dana · … · total")',
          opt and opt[1].startswith('Dana') and re.search(rf'\b{dmg}\s*$', opt[1] or ''), [opt, dmg])
    if opt:
        w = hit(pA, 'A', source=opt[0], mode='normal', apply=False)
        check(f'M3-AC3 party: hit-working before applying "{dmg} {MINUS} 31 DR = 0 → 0 slots"',
              re.search(rf'\b{dmg} {MINUS} 31 DR = 0 → 0 slots?', w), w)
        T(pA, 'hit-apply').first.click()
        wait_until(pA, lambda: opt[0] not in [v for v, _ in options(T(pA, 'hit-source'))], 8000)
        check('M3-AC3 party: Dana\'s entry is applied once (no longer offered)', opt[0] not in [v for v, _ in options(T(pA, 'hit-source'))])
        check('M3-AC3 party: Velvet Gear unhurt by a hit its DR soaks (39/39)', health_of(pA, 'A') == '39/39 slots · 100%', health_of(pA, 'A'))
    w = hit(pA, 'A', source='', amount=201, mode='normal')
    check(f'M3-AC3 party: typed 201 "201 {MINUS} 31 DR = 170 → 10 slots", Velvet Gear 29/39 slots · 74%',
          re.search(rf'201 {MINUS} 31 DR = 170 → 10 slots', w) and health_of(pA, 'A') == '29/39 slots · 74%', [w, health_of(pA, 'A')])
    wait_until(pB, lambda: strip_mob(pB, 'A').first.get_attribute('data-band') == 'high', 10000)
    check('M3-AC5 the player\'s strip shows band high for Velvet Gear (29 of 39 left)', strip_mob(pB, 'A').first.get_attribute('data-band') == 'high',
          strip_mob(pB, 'A').first.get_attribute('data-band'))
    check('M3-AC5 R6 the player\'s page still has no Velvet Gear numbers (no "29/39")', not leaks(pB), leaks(pB))
    # Clean Up
    T(pA, 'combat-next').first.click()
    wait_until(pA, lambda: step_now(pA) == 5, 8000)
    ok = wait_until(pB, lambda: rec_named(pB, 'Dana')['state'].get('actions') == 2, 10000)
    check('M3-AC7 party: Go to Clean Up resets Dana\'s actions (2), seen on the player\'s device', ok,
          rec_named(pB, 'Dana')['state'].get('actions'))
    check('M3-AC5 party: Clean Up clears the declarations on the player\'s strip', wait_until(pB, lambda: T(pB, 'strip-declared').count() == 0, 8000))
    next_step(pA)
    check('M3-AC7 party: Round 2, step 1', ntxt(T(pA, 'combat-round')) == 'Round 2' and step_now(pA) == 1)
    # defeat
    hit(pA, 'A', source='', amount=9999, mode='normal')
    check('M3-AC3 party: Velvet Gear "Defeated round 2" on the GM board', health_of(pA, 'A') == 'Defeated round 2', health_of(pA, 'A'))
    wait_until(pB, lambda: strip_mob(pB, 'A').first.get_attribute('data-band') == 'down', 10000)
    check('M3-AC5 the player\'s strip shows Velvet Gear down', strip_mob(pB, 'A').first.get_attribute('data-band') == 'down')
    check('M3-AC5 R7 a down mob is struck through on the strip', struck(strip_mob(pB, 'A')))
    check('M3-AC5 the strip shows bands as text too ("down")', re.search(r'\bdown\b', ntxt(strip_mob(pB, 'A')), re.I), ntxt(strip_mob(pB, 'A')))
    # a hostile reinforcement
    T(pA, 'combat-reinforce').first.click()
    choose(T(pA, 'combat-monster'), ID['hound'])
    fill(T(pA, 'combat-count'), 1)
    T(pA, 'combat-reinforce-btn').first.click()
    wait_until(pB, lambda: strip_mob(pB, 'C').count() == 1, 10000)
    check('M3-AC6 M3-AC5 a mob named with markup shows on the player\'s strip as text', HOSTILE in ntxt(strip_mob(pB, 'C')), ntxt(strip_mob(pB, 'C')))
    check('M3-AC6 nothing injected on the player\'s page or the GM\'s board', injected(pB) == 0 and injected(pA) == 0, [injected(pB), injected(pA)])
    pB.screenshot(path=f'{SHOTS}/player-strip-down.png', full_page=True)
    pA.screenshot(path=f'{SHOTS}/gm-board-party.png', full_page=True)
    # the player's strip: axe, both sizes and modes (new player devices; the strip shows to any player while a fight runs)
    if AXE:
        for vp in VIEWPORTS:
            for scheme in ('light', 'dark'):
                c = new_ctx(browser, vp, scheme, tag=f'axe-player-{vp[0]}-{scheme}')
                try:
                    p = c.new_page()
                    p.goto(inv)
                    T(p, 'mob-strip').first.wait_for(timeout=15000)
                    v = run_axe(p)
                    check(f'M3-AC6 N2 axe: the player\'s page with the mob strip ({vp[0]} {scheme}) has no serious or critical violations',
                          not v, '; '.join(v)[:700])
                    check(f'M3-AC6 N1 the player\'s page with the strip ({vp[0]} {scheme}) has no sideways scroll', no_hscroll(p))
                    p.screenshot(path=f'{SHOTS}/player-strip-{vp[0]}-{scheme}.png', full_page=True)
                finally:
                    c.close()
    # end
    end_fight(pA)
    check('M3-AC7 party: the GM ends the fight', shown(T(pA, 'combat-start')))
    check('M3-AC5 the player\'s strip goes away when the fight ends', wait_until(pB, lambda: not shown(T(pB, 'mob-strip')), 10000))
    ok = wait_until(pB, lambda: not any(r['state'].get('inCombat') for r in recs(pB)), 10000)
    check('M3-AC7 party: combat is off for every crawler after the fight', ok)
    close_board(pA)


# ------------------------------------------------------------------ Q2-AC2 Q2-AC3 monster descriptions on the board (GM only)
# Written from docs/SPEC.md "Workstream Q" before the board shows them. Invented text only. The described monsters
# are seeded in their own library (Q_SEED), so the M3/M4 sections above keep their seed. The description is added
# to the validated record (the validator before Q refuses the key; after Q it is the same record). Readings:
#   RQ4  `mob-description` sits inside `mob-card` and shows only for the selected mob (one on the board at a time);
#   RQ5  the marker word "Zentrovar" and the description lines never reach the player's page: not in its text, not in
#        any attribute, not in its HTML and not in any WebSocket frame it receives (party mode).
Q_MARK = 'Zentrovar'
Q_DESC = f'{Q_MARK} rattles when it walks.\nHides in the vents on Floor 2.\n\nWeak to a firm kick.'
Q_HOSTILE_DESC = f'{Q_MARK} moth.\n{HOSTILE}'
Q_LINES = (Q_MARK, 'rattles when it walks', 'Hides in the vents', 'Weak to a firm kick', 'onerror')
Q_DRONE = monster('Brass Drone', kind='mob', size=3, level=2, slots=4, each=1, dr=(0, False), surprise=(0, False),
                  evade=(9, False), attacks=[attack('Zap', 5, '1d4', 'Shock')], resist=(), vuln=(), immune=())
Q_MOTH = monster('Rust Moth', kind='mob', size=2, level=1, slots=2, each=1, dr=(0, False), surprise=(0, False),
                 evade=(8, False), attacks=[attack('Flutter', 3, '1d4', 'Slashing')], resist=(), vuln=(), immune=())
Q_LAMP = monster('Cog Lamp', kind='mob', size=2, level=1, slots=2, each=1, dr=(0, False), surprise=(0, False),
                 evade=(8, False), attacks=[attack('Flash', 3, '1d4', 'Fire')], resist=(), vuln=(), immune=())
Q_ID = {'drone': rid('m_', 60), 'moth': rid('m_', 61), 'lamp': rid('m_', 62), 'enc': rid('e_', 63)}


def q_described(value, text):
    v = validated('monsters', value)
    v['description'] = text
    return v


def q_seed():
    mons = [(Q_ID['drone'], q_described(Q_DRONE, Q_DESC)), (Q_ID['moth'], q_described(Q_MOTH, Q_HOSTILE_DESC)),
            (Q_ID['lamp'], validated('monsters', Q_LAMP))]
    encs = [(Q_ID['enc'], validated('encounters', encounter('Vent Patrol', [(Q_ID['drone'], 1), (Q_ID['moth'], 1), (Q_ID['lamp'], 1)])))]
    return {'dcc.lib.monsters': json.dumps(rows_of(mons, 30)), 'dcc.lib.encounters': json.dumps(rows_of(encs, 40))}


Q_SEED = q_seed()


def q_seed_library(page):
    page.evaluate("""(seed) => { for (const k of Object.keys(localStorage)) if (k.startsWith('dcc.lib.')) localStorage.removeItem(k);
        for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v); }""", Q_SEED)


def q_fresh(page):
    reset(page)
    import_codes(page, [CODES['1'], CODES['2']])
    q_seed_library(page)
    page.reload()
    wait_app(page)
    wait_until(page, lambda: len(recs(page)) == 2, 5000)


def q_desc(page):
    return T(page, 'mob-card').locator('[data-testid="mob-description"]')


def q_page_has(p, needles=Q_LINES):
    """RQ5: description text in a page's text, attribute values or HTML."""
    text = p.evaluate('() => document.body.innerText')
    html = p.evaluate('() => document.documentElement.outerHTML')
    attrs = p.evaluate("() => [...document.querySelectorAll('*')].flatMap(e => [...e.attributes].map(a => a.value)).join('\\n')")
    return [f'{where}: {n}' for n in needles for where, hay in (('text', text), ('attr', attrs), ('html', html)) if n in hay]


def q_frame_leaks(frames):
    """RQ5: frames whose text holds a description line, or whose fight (any `fight` value) has a `description` key.
    Crawler records may carry item descriptions, so the key is looked for under `fight` only."""
    out = []

    def keys_under(v, inside):
        if isinstance(v, dict):
            for k, x in v.items():
                if inside and k == 'description':
                    return True
                if keys_under(x, inside or k == 'fight'):
                    return True
        elif isinstance(v, list):
            return any(keys_under(x, inside) for x in v)
        return False
    for f in frames:
        hit = any(n in f for n in Q_LINES)
        if not hit:
            try:
                hit = keys_under(json.loads(f), False)
            except ValueError:
                pass
        if hit:
            out.append(f[:160])
    return out


def q_start(page):
    open_board(page)
    if not wait_until(page, lambda: shown(T(page, 'combat-start-btn')) and Q_ID['enc'] in [v for v, _ in options(T(page, 'combat-encounter'))],
                      5000):
        return False  # the board did not take the described monsters (before Q: the validator refuses `description`)
    try:
        return start_fight(page, encounter=Q_ID['enc']) and mob_row(page, 'C').count() == 1
    except Exception:  # noqa: BLE001  e.g. Start fight stays disabled for monsters the board cannot use
        return False


def t_q_board(page):
    q_fresh(page)
    if not check('Q2-AC2 a fight starts from the encounter with described monsters (A Brass Drone, B Rust Moth, C Cog Lamp)',
                 q_start(page), [ntxt(T(page, 'combat-error')), ntxt(board(page))[:300]]):
        return
    select_mob(page, 'A')
    raw = txt(q_desc(page))
    check('Q2-AC2 the selected mob\'s card shows its description (mob-card mob-description)', shown(q_desc(page))
          and f'{Q_MARK} rattles when it walks.' in raw, raw)
    check('Q2-AC2 line breaks are kept on the card', f'{Q_MARK} rattles when it walks.\nHides in the vents on Floor 2.' in raw
          and 'Weak to a firm kick.' in raw, repr(raw))
    ws = q_desc(page).first.evaluate('e => getComputedStyle(e).whiteSpace') if q_desc(page).count() else None
    check('Q2-AC2 the card description uses white-space: pre-wrap', ws in ('pre-wrap', 'break-spaces'), ws)
    fam = q_desc(page).first.evaluate('e => getComputedStyle(e).fontFamily') if q_desc(page).count() else ''
    check('Q2-AC3 the card description uses the house type (Barlow or Bungee)', 'Barlow' in fam or 'Bungee' in fam, fam)
    check('Q2-AC2 RQ4 one description on the board: the selected mob\'s', T(page, 'mob-description').count() == 1,
          T(page, 'mob-description').count())
    check('Q2-AC2 the mob rows do not repeat the description', all(Q_MARK not in ntxt(mob_row(page, x)) for x in 'ABC'),
          [ntxt(mob_row(page, x))[:120] for x in 'ABC'])
    select_mob(page, 'B')
    raw = txt(q_desc(page))
    check('Q2-AC3 N4 a description with markup shows on the card as text', HOSTILE in raw and f'{Q_MARK} moth.' in raw, raw)
    check('Q2-AC3 N4 nothing injected by the card description', injected(page) == 0 and page.evaluate('window.__pwned === undefined'),
          injected(page))
    check('Q2-AC2 switching mobs shows the new mob\'s description, not the old one', 'rattles when it walks' not in raw, raw)
    select_mob(page, 'C')
    check('Q2-AC2 a mob with no description has no mob-description', q_desc(page).count() == 0 and T(page, 'mob-description').count() == 0,
          ntxt(q_desc(page)))
    # reinforcements from a described monster carry it too
    T(page, 'combat-reinforce').first.click()
    choose(T(page, 'combat-monster'), Q_ID['drone'])
    fill(T(page, 'combat-count'), 1)
    T(page, 'combat-reinforce-btn').first.click()
    if wait_until(page, lambda: mob_row(page, 'D').count() == 1, TIMEOUT):
        select_mob(page, 'D')
        check('Q2-AC2 a reinforcement from a described monster shows the description', 'rattles when it walks' in txt(q_desc(page)),
              txt(q_desc(page)))
    else:
        check('Q2-AC2 a reinforcement (D) joins the fight', False, ntxt(board(page))[:300])
    check('Q2-AC3 N1 the board with a description has no sideways scroll', no_hscroll(page))
# ------------------------------------------------------------------ R2 the combat board at a glance (GM, 12 Dec 2026)
# SPEC Workstream R, R2-AC1..AC5, this-device (readings RR1-RR9 in the docstring). Fight: Test Ambush (A Test Mob,
# 1 action, 3 slots, Evade 11, DR 1, Claw "Evade vs 5"; B Brass Drone, Elite, 2 actions with 2 crawlers, 2 slots).
R2_SCOPE = '[data-testid="combat-board"]'
R2_REGIONS_JS = """(scope) => { const root = document.querySelector(scope); if (!root) return null;
    const cb = root.querySelector('.cb'); let width = null, ctype = null;
    if (cb) { const cs = getComputedStyle(cb); ctype = cs.containerType;
        width = cb.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0); }
    const names = ['fight-head', 'fight-mobs', 'fight-detail', 'fight-crawlers'];
    const els = {}; const out = { width, ctype, rects: {}, order: [] };
    names.forEach((n) => { const e = root.querySelector(`[data-testid="${n}"]`); if (e) { els[n] = e;
        const r = e.getBoundingClientRect(); out.rects[n] = { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; } });
    out.order = Object.keys(els).sort((a, b) => (els[a].compareDocumentPosition(els[b]) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
    return out; }"""


def r2_regions(page):
    return page.evaluate(R2_REGIONS_JS, R2_SCOPE)


def r2_band(width):
    return None if width is None else ('stacked' if width < 700 else 'two' if width < 1100 else 'three')


def r2_layout(g):
    """RR2: 'stacked', 'two' or 'three' from the region boxes (None when it matches none)."""
    if not g:
        return None
    r = g['rects']
    m, d, c = r.get('fight-mobs'), r.get('fight-detail'), r.get('fight-crawlers')
    if not (m and d and c):
        return None
    if m['b'] <= d['t'] + 2 and d['b'] <= c['t'] + 2 and abs(m['l'] - d['l']) <= 4 and abs(m['l'] - c['l']) <= 4:
        return 'stacked'
    if d['l'] >= m['r'] - 2 and c['t'] >= m['b'] - 2 and abs(c['l'] - m['l']) <= 4 and d['t'] < m['b']:
        return 'two'
    if m['r'] <= d['l'] + 2 and d['r'] <= c['l'] + 2 and d['t'] < m['b'] and c['t'] < m['b']:
        return 'three'
    return None


def r2_crawler(page, cid):
    return page.locator(f'[data-testid="fight-crawler"][data-cid="{cid}"]')


def r2_in_crawler(page, cid, t):
    return r2_crawler(page, cid).locator(f'[data-testid="{t}"]')


def r2_summary(page):
    return ntxt(T(page, 'fight-summary'))


def r2_letters(page):
    return page.evaluate("""() => [...document.querySelectorAll('[data-testid="mob-row"]')].map((e) => e.getAttribute('data-letter'))""")


def r2_struck(loc):
    """RR6: line-through on mob-name, on an element inside it, or on an ancestor up to its mob-row; or <s>/<del>."""
    return loc.count() > 0 and loc.first.evaluate("""(e) => { const lt = (x) => getComputedStyle(x).textDecorationLine.includes('line-through');
        if ([e, ...e.querySelectorAll('*')].some(lt) || e.querySelector('s, del') || e.closest('s, del')) return true;
        const row = e.closest('[data-testid="mob-row"]');
        for (let x = e.parentElement; x && row && row.contains(x); x = x.parentElement) if (lt(x)) return true;
        return false; }""")


def r2_dimmed(loc):
    """RR6: a dimmed tile: opacity below 1 or a filter on the mob-row (or its direct children)."""
    return loc.count() > 0 and loc.first.evaluate("""(e) => [e, ...e.children].some((x) => { const c = getComputedStyle(x);
        return parseFloat(c.opacity) < 1 || (c.filter && c.filter !== 'none'); })""")


def r2_send(page, op):
    return page.evaluate("""async (op) => { try { const r = await window.__dccTracker.panelCtx().send(op); return { ok: true, r }; }
        catch (e) { return { ok: false, err: e && e.message }; } }""", op)


def r2_measure(page, label, seen):
    reg = r2_regions(page)
    got, want = r2_layout(reg), r2_band(reg and reg['width'])
    seen.add(got if got == want else None)
    check(f'R2-AC1 RR2 tracker {label}: the fight layout follows the board\'s own width (<700 stacked, <1100 two, else three)',
          got is not None and got == want, (got, want, reg))
    check(f'R2-AC1 tracker {label}: fight-head, fight-mobs, fight-detail, fight-crawlers in this DOM order',
          reg and reg['order'] == ['fight-head', 'fight-mobs', 'fight-detail', 'fight-crawlers'], reg and reg['order'])
    return reg, got


def t_r2(page):
    fresh_local(page)
    rex, marcus = rec_named(page, 'Rex'), rec_named(page, 'Marcus')
    open_board(page)
    if not start_fight(page, encounter=ID['enc']):
        raise RuntimeError('no fight')
    # ---- AC1 regions
    reg = r2_regions(page)
    check('R2-AC1 the board root (.cb) is a size container (container-type inline-size)',
          reg and reg['ctype'] == 'inline-size', reg and reg['ctype'])
    for t in ('fight-head', 'fight-mobs', 'fight-detail', 'fight-crawlers'):
        check(f'R2-AC1 the fight has one {t}', board(page).locator(f'[data-testid="{t}"]').count() == 1,
              board(page).locator(f'[data-testid="{t}"]').count())
    fm, fd = T(page, 'fight-mobs'), T(page, 'fight-detail')
    check('R2-AC1 fight-mobs holds every mob-row', fm.locator('[data-testid="mob-row"]').count() == 2
          and page.locator('[data-testid="mob-row"]').count() == 2, fm.locator('[data-testid="mob-row"]').count())
    select_mob(page, 'A')
    check('R2-AC1 RR1 with a mob selected fight-detail holds mob-card, the hit panel, the declare panel and the debuffs',
          all(fd.locator(f'[data-testid="{t}"]').count() >= 1 for t in ('mob-card', 'hit-apply', 'declare-btn', 'mob-effect-add')),
          {t: fd.locator(f'[data-testid="{t}"]').count() for t in ('mob-card', 'hit-apply', 'declare-btn', 'mob-effect-add')})
    check('R2-AC1 fight-detail shows the selected mob (Test Mob)', 'Test Mob' in ntxt(fd.locator('[data-testid="mob-card"]')),
          ntxt(fd)[:200])
    # ---- AC1 layout by bounding boxes at several viewports
    seen = set()
    for w in (390, 950, 1500, 1200):
        page.set_viewport_size({'width': w, 'height': 900})
        page.wait_for_timeout(300)
        r2_measure(page, f'at {w} px', seen)
        check(f'R2-AC5 tracker at {w} px: no sideways scroll in a fight', no_hscroll(page),
              page.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]'))
        page.screenshot(path=f'{SHOTS}/r2-fight-{w}.png', full_page=True)
    check('R2-AC1 RR2 the tracker shows all three layouts across 390, 950 and 1500 px (stacked, two, three)',
          {'stacked', 'two', 'three'} <= seen, seen)
    page.set_viewport_size({'width': 1200, 'height': 900})
    page.wait_for_timeout(200)
    # ---- AC2 the scoreboard
    head = T(page, 'fight-head')
    for t, n in (('combat-round', 1), ('combat-step', 5), ('combat-next', 1), ('combat-undo', 1), ('combat-end', 1), ('fight-summary', 1)):
        check(f'R2-AC2 fight-head holds {n} {t}', head.locator(f'[data-testid="{t}"]').count() == n,
              head.locator(f'[data-testid="{t}"]').count())
    check('R2-AC2 combat-round reads "Round 1"', ntxt(head.locator('[data-testid="combat-round"]')) == 'Round 1',
          ntxt(head.locator('[data-testid="combat-round"]')))
    check('R2-AC2 the current step is marked as today (aria-current="step" on step 1)', step_now(page) == 1, step_now(page))
    tops = page.evaluate("""() => [...document.querySelectorAll('[data-testid="fight-head"] [data-testid="combat-step"]')]
        .map((e) => Math.round(e.getBoundingClientRect().top))""")
    check('R2-AC2 RR3 at 1200 px the five steps are one row of segments (same top)', len(tops) == 5 and max(tops) - min(tops) <= 2, tops)
    pos = head.first.evaluate('(e) => getComputedStyle(e).position') if head.count() else None
    check('R2-AC2 fight-head is sticky (position: sticky)', pos == 'sticky', pos)
    s = r2_summary(page)
    check('R2-AC2 fight-summary says "2 of 2 mobs standing"', '2 of 2 mobs standing' in s, s)
    check('R2-AC2 fight-summary says "0 declared" before any declaration', '0 declared' in s, s)
    check('R2-AC2 no "Dying" in fight-summary while no crawler is Dying', 'Dying' not in s, s)
    # ---- AC3 mob tiles
    for letter, name, slots, left, ev, dr in (('A', 'Test Mob', 3, 1, 11, 1), ('B', 'Brass Drone', 2, 2, 14, 2)):
        row = mob_row(page, letter)
        bar = in_row(page, letter, 'mob-bar')
        check(f'R2-AC3 tile {letter}: mob-bar with role img and aria-label "Health {slots} of {slots} slots"',
              bar.count() == 1 and bar.first.get_attribute('role') == 'img'
              and bar.first.get_attribute('aria-label') == f'Health {slots} of {slots} slots',
              bar.count() and (bar.first.get_attribute('role'), bar.first.get_attribute('aria-label')))
        check(f'R2-AC3 tile {letter}: mob-health as today ({slots}/{slots} slots · 100%)', health_of(page, letter) == f'{slots}/{slots} slots · 100%',
              health_of(page, letter))
        check(f'R2-AC3 tile {letter}: mob-evade {ev} and mob-dr {dr}', num(ntxt(in_row(page, letter, 'mob-evade'))) == ev
              and num(ntxt(in_row(page, letter, 'mob-dr'))) == dr, [ntxt(in_row(page, letter, t)) for t in ('mob-evade', 'mob-dr')])
        a = ntxt(in_row(page, letter, 'mob-actions'))
        check(f'R2-AC3 tile {letter}: mob-actions "{left} left"', re.search(rf'\b{left} left\b', a), a)
        check(f'R2-AC3 tile {letter}: mob-debuffs and mob-declared are on the tile',
              in_row(page, letter, 'mob-debuffs').count() == 1 and in_row(page, letter, 'mob-declared').count() == 1)
        sel = in_row(page, letter, 'mob-select')
        check(f'R2-AC3 RR4 tile {letter}: the tile header is the mob-select button (it holds the name {name})',
              sel.count() == 1 and name in ntxt(sel), ntxt(sel))
        check(f'R2-AC3 tile {letter}: the name (mob-name) and letter badge show', name in ntxt(in_row(page, letter, 'mob-name'))
              and re.search(rf'(^|\s){letter}(\s|$)', ntxt(row)), ntxt(row)[:160])
        w = row.first.bounding_box()['width'] if row.count() else 0
        check(f'R2-AC3 RR5 tile {letter} is at least 220 px wide at 1200 px (minmax(220px, 1fr))', w >= 219, w)
    check('R2-AC3 tiles show kind and size (Test Mob: Medium; Brass Drone: Elite, Petite)',
          'medium' in ntxt(mob_row(page, 'A')).lower() and 'elite' in ntxt(mob_row(page, 'B')).lower()
          and 'petite' in ntxt(mob_row(page, 'B')).lower(), [ntxt(mob_row(page, x))[:120] for x in 'AB'])
    check('R2-AC3 aria-pressed: A selected, B not', in_row(page, 'A', 'mob-select').first.get_attribute('aria-pressed') == 'true'
          and in_row(page, 'B', 'mob-select').first.get_attribute('aria-pressed') == 'false')
    in_row(page, 'B', 'mob-select').first.click()
    wait_until(page, lambda: 'Brass Drone' in ntxt(T(page, 'mob-card')), 3000)
    check('R2-AC3 selecting B moves aria-pressed and the detail to Brass Drone',
          in_row(page, 'B', 'mob-select').first.get_attribute('aria-pressed') == 'true'
          and in_row(page, 'A', 'mob-select').first.get_attribute('aria-pressed') == 'false'
          and 'Brass Drone' in ntxt(T(page, 'fight-detail').locator('[data-testid="mob-card"]')), ntxt(T(page, 'mob-card'))[:120])
    vals = [v for v, _ in options(T(page, 'mob-effect-select')) if v]
    if vals:
        add_debuff(page, 'B', vals[0])
    check('R2-AC3 a debuff on B shows as a mob-debuff chip in its tile', debuffs_of(page, 'B').count() >= 1, ntxt(mob_row(page, 'B')))
    # ---- AC4 crawler list, before any declaration
    for r in (rex, marcus):
        check(f'R2-AC4 one fight-crawler for {r["identity"]["name"]} (data-cid)', r2_crawler(page, r['id']).count() == 1,
              r2_crawler(page, r['id']).count())
    check('R2-AC4 fight-crawler only inside fight-crawlers, one per crawler in the party',
          T(page, 'fight-crawlers').locator('[data-testid="fight-crawler"]').count() == len(recs(page))
          == page.locator('[data-testid="fight-crawler"]').count(), page.locator('[data-testid="fight-crawler"]').count())
    for r in (rex, marcus):
        nm, cid, st = r['identity']['name'], r['id'], rec_named(page, r['identity']['name'])['state']
        now = 10 - st['slotsLost']
        hb = r2_in_crawler(page, cid, 'fight-crawler-health')
        check(f'R2-AC4 {nm}: the name shows', nm in ntxt(r2_crawler(page, cid)), ntxt(r2_crawler(page, cid))[:120])
        check(f'R2-AC4 {nm}: fight-crawler-health role img, aria-label "Health {now} of 10 slots, {now * 10} percent"',
              hb.count() == 1 and hb.first.get_attribute('role') == 'img'
              and hb.first.get_attribute('aria-label') == f'Health {now} of 10 slots, {now * 10} percent',
              hb.count() and (hb.first.get_attribute('role'), hb.first.get_attribute('aria-label')))
        mx = (((rec_named(page, nm).get('stats') or {}).get('INT') or {}).get('enh'))
        mt = ntxt(r2_in_crawler(page, cid, 'fight-crawler-mana'))
        mm = re.search(r'(\d+)\s*/\s*(\d+)\s*mana', mt)
        check(f'R2-AC4 RR7 {nm}: fight-crawler-mana "a/b mana" (a = mana now, b = max mana)',
              mm and int(mm.group(1)) == st['mana'] and (mx is None or int(mm.group(2)) == mx), (mt, st['mana'], mx))
        check(f'R2-AC4 {nm}: no fight-crawler-dying while not Dying', not shown(r2_in_crawler(page, cid, 'fight-crawler-dying')),
              ntxt(r2_in_crawler(page, cid, 'fight-crawler-dying')))
        check(f'R2-AC4 {nm}: fight-crawler-effects says "None"', ntxt(r2_in_crawler(page, cid, 'fight-crawler-effects')) == 'None'
              or ntxt(r2_in_crawler(page, cid, 'fight-crawler-effects')).endswith('None'),
              ntxt(r2_in_crawler(page, cid, 'fight-crawler-effects')))
        check(f'R2-AC4 {nm}: fight-crawler-targeted says "Not targeted"',
              'Not targeted' in ntxt(r2_in_crawler(page, cid, 'fight-crawler-targeted')),
              ntxt(r2_in_crawler(page, cid, 'fight-crawler-targeted')))
    # a debuff on Marcus
    r = r2_send(page, {'type': 'effectAdd', 'cid': marcus['id'], 'effect': 'held'})
    wait_until(page, lambda: 'Held' in ntxt(r2_in_crawler(page, marcus['id'], 'fight-crawler-effects')), 4000)
    check('R2-AC4 a debuff on Marcus (Held, from rec.state.effects) shows in fight-crawler-effects',
          'Held' in ntxt(r2_in_crawler(page, marcus['id'], 'fight-crawler-effects')) and r['ok'],
          (r, ntxt(r2_in_crawler(page, marcus['id'], 'fight-crawler-effects'))))
    # ---- a declaration aimed at Marcus
    declare(page, 'A', '0', [marcus['id']])
    tg = ntxt(r2_in_crawler(page, marcus['id'], 'fight-crawler-targeted'))
    check('R2-AC4 RR8 Marcus is targeted: "A Claw · Evade vs 5"', re.search(r'\bA\b', tg) and 'Claw' in tg and 'Evade vs 5' in tg
          and 'Not targeted' not in tg, tg)
    check('R2-AC4 Rex is still "Not targeted"', 'Not targeted' in ntxt(r2_in_crawler(page, rex['id'], 'fight-crawler-targeted')),
          ntxt(r2_in_crawler(page, rex['id'], 'fight-crawler-targeted')))
    s = r2_summary(page)
    check('R2-AC2 fight-summary says "1 declared" after one declaration', '1 declared' in s, s)
    a = ntxt(in_row(page, 'A', 'mob-actions'))
    check('R2-AC3 tile A: mob-actions "0 left" after its one declaration', re.search(r'\b0 left\b', a), a)
    d = ntxt(in_row(page, 'A', 'mob-declared'))
    check('R2-AC3 tile A: mob-declared names Claw and Marcus', 'Claw' in d and 'Marcus' in d, d)
    set_rng(page, [], 0.5)
    T(page, 'decl-roll').first.click()
    wait_until(page, lambda: num(ntxt(T(page, 'decl-total'))) is not None, 5000)
    total = num(ntxt(T(page, 'decl-total')))
    page.evaluate('window.__dccTracker.setRng(null)')
    wait_until(page, lambda: 'dmg' in ntxt(r2_in_crawler(page, marcus['id'], 'fight-crawler-targeted')), 3000)
    tg = ntxt(r2_in_crawler(page, marcus['id'], 'fight-crawler-targeted'))
    check(f'R2-AC4 once rolled the target line reads "A Claw · {total} dmg"', total is not None and re.search(rf'\b{total} dmg\b', tg)
          and 'Claw' in tg, (total, tg))
    s = r2_summary(page)
    check('R2-AC2 RR9 a rolled, not yet applied declaration still counts as declared ("1 declared")', '1 declared' in s, s)
    # ---- Rex Dying
    r = r2_send(page, {'type': 'damage', 'cid': rex['id'], 'amount': 40, 'mode': 'normal', 'dr': 0})
    wait_until(page, lambda: rec_named(page, 'Rex')['state'].get('dying') is not None, 4000)
    dy = rec_named(page, 'Rex')['state'].get('dying')
    check('R2 setup: Rex is Dying (40 damage through the tracker\'s damage op)', r['ok'] and dy is not None, (r, dy))
    wait_until(page, lambda: shown(r2_in_crawler(page, rex['id'], 'fight-crawler-dying')), 4000)
    check(f'R2-AC4 Rex: fight-crawler-dying "Dying {dy}"', ntxt(r2_in_crawler(page, rex['id'], 'fight-crawler-dying')) == f'Dying {dy}',
          ntxt(r2_in_crawler(page, rex['id'], 'fight-crawler-dying')))
    hb = r2_in_crawler(page, rex['id'], 'fight-crawler-health')
    check('R2-AC4 Rex: fight-crawler-health "Health 0 of 10 slots, 0 percent"',
          hb.count() == 1 and hb.first.get_attribute('aria-label') == 'Health 0 of 10 slots, 0 percent',
          hb.count() and hb.first.get_attribute('aria-label'))
    s = r2_summary(page)
    check('R2-AC2 fight-summary says "1 Dying" with Rex Dying', re.search(r'\b1 Dying\b', s), s)
    # ---- AC3 a downed mob: dimmed, struck through, sorted last
    hit(page, 'A', source='', amount=20, mode='auto')
    wait_until(page, lambda: health_of(page, 'A').startswith('Defeated'), 4000)
    check('R2-AC3 Test Mob is down (Defeated round 1)', health_of(page, 'A').startswith('Defeated'), health_of(page, 'A'))
    check('R2-AC3 a down mob sorts after the standing mobs (tile order B, A)', r2_letters(page) == ['B', 'A'], r2_letters(page))
    check('R2-AC3 RR6 the down mob\'s name is struck through', r2_struck(in_row(page, 'A', 'mob-name')))
    check('R2-AC3 RR6 the down mob\'s tile is dimmed', r2_dimmed(mob_row(page, 'A')))
    bar = in_row(page, 'A', 'mob-bar')
    check('R2-AC3 the down mob\'s mob-bar reads "Health 0 of 3 slots"', bar.count() == 1
          and bar.first.get_attribute('aria-label') == 'Health 0 of 3 slots', bar.count() and bar.first.get_attribute('aria-label'))
    s = r2_summary(page)
    check('R2-AC2 fight-summary says "1 of 2 mobs standing" after A is down', '1 of 2 mobs standing' in s, s)
    hit(page, 'B', source='', amount=5, mode='auto')
    bar = in_row(page, 'B', 'mob-bar')
    hp = health_parts(health_of(page, 'B'))
    check('R2-AC3 a hit mob\'s bar follows its slots ("Health n of 2 slots" = mob-health)',
          hp and bar.count() == 1 and bar.first.get_attribute('aria-label') == f'Health {hp[0]} of {hp[1]} slots',
          (health_of(page, 'B'), bar.count() and bar.first.get_attribute('aria-label')))
    for w in (390, 1200):
        page.set_viewport_size({'width': w, 'height': 900})
        page.wait_for_timeout(300)
        check(f'R2-AC5 at {w} px with a down mob, a Dying crawler and a target: no sideways scroll', no_hscroll(page),
              page.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]'))
        page.screenshot(path=f'{SHOTS}/r2-glance-{w}.png', full_page=True)
    page.set_viewport_size({'width': 1200, 'height': 900})
    end_fight(page)
    close_board(page)


def t_q_look(browser, vp):
    """Q2-AC3: the board with a mob's description shown, light and dark: axe clean, no sideways scroll."""
    if not AXE:
        return
    for scheme in ('light', 'dark'):
        ctx = new_ctx(browser, vp, scheme, tag=f'q-axe-{scheme}')
        try:
            p = ctx.new_page()
            p.goto(URL)
            wait_app(p)
            q_fresh(p)
            if not check(f'Q2-AC3 a described fight starts ({scheme})', q_start(p)):
                continue
            select_mob(p, 'A')
            wait_until(p, lambda: shown(q_desc(p)), 3000)
            v = run_axe(p)
            check(f'Q2-AC3 N2 axe: the board with a mob description ({scheme}) has no serious or critical violations', not v and shown(q_desc(p)),
                  '; '.join(v)[:700] or 'no mob-description shown')
            check(f'Q2-AC3 N1 the board with a mob description ({scheme}) has no sideways scroll', no_hscroll(p))
            p.screenshot(path=f'{SHOTS}/board-description-{vp[0]}-{scheme}.png', full_page=True)
        finally:
            ctx.close()


def t_q_party(pw, server):
    """Q2-AC2 party mode: the GM's board shows the description; the player's page and frames never carry it (RQ5)."""
    base = server.base
    browser = S['browser']
    GM = new_ctx(browser, (1200, 900), tag='q-gm')
    PL = new_ctx(browser, (390, 800), tag='q-player')
    frames = []
    try:
        pA = GM.new_page()
        pA.goto(base + '/tracker/')
        T(pA, 'party-start').first.wait_for(timeout=15000)
        T(pA, 'party-start').first.click()
        pA.wait_for_url(re.compile(r'/p/[0-9a-f]{64}'), timeout=15000)
        T(pA, 'party-links').first.wait_for(timeout=15000)
        inv = invite_of(pA)
        if not check('Q2-AC2 party: the GM starts a live party and has the invite link', inv, pA.url):
            return
        q_seed_library(pA)
        pA.reload()
        pA.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
        pB = PL.new_page()
        pB.on('websocket', lambda ws: ws.on('framereceived', lambda f: frames.append(f if isinstance(f, str) else repr(f))))
        pB.goto(inv)
        pB.locator('[data-testid="party-row"]').first.wait_for(timeout=15000)
        r = pB.locator('[data-testid="party-row"]').filter(has_text='Crawler Dana')
        btn = r.locator('[data-testid="claim"]')
        if btn.count():
            btn.first.click()
            wait_until(pB, lambda: T(pB, 'claim').count() == 0, 10000)
        party_synced(pA, pB)
        tab(pB, 'roll')  # W2-E AC4: the strip shows off the Fight tab
        if not check('Q2-AC2 party: the GM starts a fight with described monsters', q_start(pA),
                     [ntxt(T(pA, 'combat-error')), ntxt(board(pA))[:300]]):
            return
        select_mob(pA, 'A')
        check('Q2-AC2 party: the GM\'s card shows the description', f'{Q_MARK} rattles when it walks.' in txt(q_desc(pA)), txt(q_desc(pA)))
        wait_until(pB, lambda: shown(T(pB, 'mob-strip')) and strip_mob(pB, 'C').count() == 1, 10000)
        check('Q2-AC2 party: the player sees the mob strip (Brass Drone, Rust Moth, Cog Lamp)', shown(T(pB, 'mob-strip'))
              and 'Brass Drone' in ntxt(strip_mob(pB, 'A')) and 'Rust Moth' in ntxt(strip_mob(pB, 'B')), ntxt(T(pB, 'mob-strip')))
        party_synced(pA, pB)
        found = q_page_has(pB)
        check('Q2-AC2 RQ5 the player\'s page shows no description text (text, attributes, HTML)', not found, found)
        check('Q2-AC2 the player\'s page has no mob-description element', T(pB, 'mob-description').count() == 0)
        check('Q2-AC2 the player\'s mob strip shows nothing new (no description in it)',
              all(n not in ntxt(T(pB, 'mob-strip')) for n in Q_LINES), ntxt(T(pB, 'mob-strip')))
        check('Q2-AC2 RQ5 frames reached the player (sanity)', len(frames) > 0, len(frames))
        leaked = q_frame_leaks(frames)
        check('Q2-AC2 RQ5 no WebSocket frame to the player carries a fight description key or its text', not leaked, leaked[:3])
        # a reinforcement during the fight: still nothing on the player's side
        T(pA, 'combat-reinforce').first.click()
        choose(T(pA, 'combat-monster'), Q_ID['moth'])
        fill(T(pA, 'combat-count'), 1)
        T(pA, 'combat-reinforce-btn').first.click()
        wait_until(pB, lambda: strip_mob(pB, 'D').count() == 1, 10000)
        party_synced(pA, pB)
        found = q_page_has(pB)
        leaked = q_frame_leaks(frames)
        check('Q2-AC2 RQ5 after a reinforcement the player still gets no description (page and frames)', not found and not leaked,
              [found, leaked[:3]])
        check('Q2-AC3 N4 nothing injected on either page', injected(pA) == 0 and injected(pB) == 0, [injected(pA), injected(pB)])
        end_fight(pA)
        close_board(pA)
    finally:
        GM.close()
        PL.close()


# ------------------------------------------------------------------ main
def local_sections(browser, vp):
    global VW
    VW = str(vp[0])
    ctx = new_ctx(browser, vp, tag='main')
    page = ctx.new_page()
    page.goto(URL)
    try:
        wait_app(page)
    except Exception as e:  # noqa: BLE001
        check('build: the tracker page loads', False, f'{URL}: {str(e).splitlines()[0]}')
        ctx.close()
        return False
    if SERVED:
        section('M3-AC6 served', t_served_static, page)
    section('M3-AC1 empty', t_empty, page)
    section('M3-AC1 form', t_start_form, page)
    section('M3-AC7', t_round, page)
    section('M3-AC1 surprise', t_surprise, page)
    section('M3-AC6 hostile', t_hostile, page)
    section('M3-AC6 N2', t_a11y, page)
    section('M4-AC3', t_debuffs, page)
    section('M4-AC4', t_boss, page)
    section('M4-AC5', t_pending, page)
    section('Q2-AC2', t_q_board, page)
    if vp[0] == 1200:
        section('R2', t_r2, page)
        page.set_viewport_size({'width': vp[0], 'height': vp[1]})
    if SERVED:
        section('M4-AC5 library', t_library_handoff, page)
        page.goto(URL)
        wait_app(page)
    ctx.close()
    section('M3-AC6 axe', t_themes, browser, vp)
    section('Q2-AC3 axe', t_q_look, browser, vp)
    if SERVED and vp[0] == 1200:
        section('M3-AC1 api', t_api_store, browser, vp)
    return True


def main():
    global URL, ORIGIN, VW
    mode = 'party (wrangler dev)' if PARTY else (f'served {URL}' if SERVED else f'file {PAGE}')
    print(f'# test_combat.py {mode}', flush=True)
    if SERVED:
        v8cov.reset()
    server = None
    if PARTY:
        if not check('M3 dist/site is built (node build.mjs)', os.path.isfile(SITE + '/tracker/index.html'), SITE):
            return finish()
        server = Server()
        atexit.register(server.cleanup)
        try:
            server.start()
        except Exception as e:  # noqa: BLE001
            check('M3 wrangler dev starts with the demo config', False, e)
            return finish()
        URL, ORIGIN = server.base + '/tracker/', server.base
    elif not SERVED and not os.path.exists(PAGE):
        check('build: tracker page exists (node build.mjs)', False, PAGE)
        return finish()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            S['browser'] = browser
            ok = True
            for vp in VIEWPORTS:
                if ok:
                    ok = local_sections(browser, vp)
            VW = ''
            if ok and PARTY:
                section('M3-AC5 M3-AC7 party', t_party, pw, server)
                section('Q2-AC2 party', t_q_party, pw, server)
            browser.close()
        check('M3 N8 zero console errors across the run', not ERRORS, '\n'.join(ERRORS[:20]))
        if SERVED:
            check('M3-AC6 zero securitypolicyviolation events across the run (E1 CSP, Trusted Types)', not CSP_VIOLATIONS, CSP_VIOLATIONS[:10])
            check('M3 F1-AC4 nothing requested from another origin', not OUTSIDE, sorted(set(OUTSIDE))[:10])
            section('M3-AC8', coverage, BOARD_SRC if PARTY else BOARD_SRC[:1])
    finally:
        if server:
            server.cleanup()
    return finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    mode = 'party' if PARTY else ('served' if SERVED else 'file')
    with open(f'{REPORTS}/test_combat{"" if mode == "file" else "-" + mode}.json', 'w') as f:
        json.dump({'suite': 'test_combat', 'mode': mode, 'page': URL, 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
