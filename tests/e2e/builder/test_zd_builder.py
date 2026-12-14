#!/usr/bin/env python3
"""Browser checks for SPEC Workstream ZD in the builder (building a character, usability pass): ZD1 (a draft in progress
survives a reload), ZD2 (jump to a step, open on the right step, "Edit <name>"), ZD3 (what each stat does), ZD5 (confirm
before Human / Animal wipes the answers), ZD6 (the last step on the table), ZD7 (a first name to save), ZD8 (a refused
crawler number refuses Save and Copy), ZD9 (a missing character), ZD10 (the dots' names), ZD11 (focus after a step
change), ZD12 (animal wording), ZD13 (no finished-looking stats before the Stats step), ZD14 ("Skip this one for now",
"Answer measure N") and ZD15 ("Move any stat up or down."). Written from docs/SPEC.md "Workstream ZD", the "Fix (AC)"
bullets of reports/review-zd.md and the builder as it was before it (commit 7f53ae3); nothing here reads the ZD build.

Usage: node build.mjs && python3 tests/e2e/builder/test_zd_builder.py [dist/site]
       (scripts/test.sh passes dist/builder.html or --base-url: both are ignored, as in test_zc_builder.py)
Writes reports/test_zd_builder.json. Every check id starts with the AC id it covers. Exit 1 on any failure.

The table builder is dist/site/builder/table.html (the Worker serves it at /builder/, here /builder/table.html); the demo
builder is /builder/. /api/characters is answered by Playwright (`answers`, as in test_save_character.py); any other /api/
request is answered 404 and nothing leaves the server. The live table halves (a real save, a real 404) are in
tests/e2e/table/test_zd_table.py.

AC ids: ZDn-ACm is finding n's m-th "Fix (AC)" bullet in reports/review-zd.md, with the lead's calls in the spec:
  ZD1-AC1 the ?new=1 draft is kept under `dccgen-new.v1`, dccgen-draft5 untouched; cleared on a save and on Start over.
  ZD1-AC2 reloading ?new=1 reopens the draft at the same step, "We kept your unfinished character." and a "Start a fresh
          one instead" button.
  ZD1-AC3 unsaved changes on ?character=<id> are kept under `dccgen-edit.v1.<id>` (and cleared on a save).
  ZD1-AC4 while unsaved changes exist, leaving (a link, reload or close) shows the browser's leave-page prompt.
  ZD1-AC5 answer 3 questions, reload: the same 3 answers are selected and the progress text is unchanged.
  ZD2-AC1 at 390 px a `<select>` step-jump lists every step by name; unfinished ones end in " (not done)".
  ZD2-AC2 ?character=<id> opens on Finish with no problems, else on the first unfinished step.
  ZD2-AC3 each "To finish" item is a button (finish-goto) that opens its step.
  ZD2-AC4 editing: <h1> "Edit <name>", <title> "Edit <name> · Make a character".
  ZD3-AC1 one line per stat row on Stats; ZD3-AC2 the INT < 4 line; ZD3-AC3 "Change my stats" by the disabled Magic.
  ZD5-AC1 the Switch pop-up (DCCConfirm), ZD5-AC2 Cancel changes nothing, ZD5-AC3 nothing answered: no pop-up.
  ZD6-AC1 save-character gold at the top and again in the button row; ZD6-AC2 "Not saved yet..." until the first save;
  ZD6-AC3 the code field's hint; ZD6-AC4 "Start over" last, muted.
  ZD7-AC1 table: a blank first name refuses the save with "Give your character a first name.", aria-invalid; the
          crawler number stays optional (lead's call, review G2).
  ZD8-AC1 an invalid crawler number refuses save-character and Copy with the field's own line, aria-invalid; the value
          saved is the value shown.
  ZD9-AC1 a 404 for GET /api/characters/<id> shows character-missing, links to /play/ and /builder/?new=1, no steps.
  ZD10-AC1 the dots' title and aria-label: "Question N", "Measure N", the stage names.
  ZD11-AC1 after a step change focus is on the new step's <h2> (tabindex -1); Tab then reaches the first answer.
  ZD12-AC1..AC4 animal wording (name field, pocket items, Combat heading, the baggage note); ZD12-AC5 human unchanged.
  ZD13-AC1 "?" and "Your answers set these." until Stats is reached once.
  ZD14-AC1 "Skip this one for now"; ZD14-AC2 "Answer measure N" on the measures path.
  ZD15-AC1 "Move any stat up or down." (controls unchanged).

Readings (where the spec leaves a detail open):
ZDB1 "Selected" answer = the answer button drawn with the builder's selected style (class `sel`, as every builder suite
     reads it); "progress text" = the text of step-progress at 390 px ("Step N of M"), and the card's own "Question N of
     8" line at both sizes. "The same step" = the card's <h2> text is the same before and after the reload.
ZDB2 The device draft key `dccgen-new.v1` (and `dccgen-edit.v1.<id>`) is "kept" when localStorage holds a non-empty
     value under it; "cleared" when it is absent, or holds a draft with no path and no answer. dccgen-draft5 (seeded with
     a distinctive raw string) must be byte-for-byte unchanged by any ?new=1 or ?character=<id> page.
ZDB3 The leave-page prompt is Chromium's `beforeunload` dialog (Playwright dialog type "beforeunload"), raised by
     page.close(run_before_unload=True), by clicking the header's Home link, and by location.reload(). With no unsaved
     change (a fresh ?new=1, a loaded ?character=<id> untouched, right after a successful save) none is raised.
ZDB4 "Start over" is pressed until it acts: a second tap if its text changes to a "tap again" prompt, or Approve if the
     shared pop-up (confirm-dialog) opens.
ZDB5 step-jump at 390 px: a drawn <select> (data-testid step-jump). Its options' text, with a trailing " (not done)"
     removed, is exactly: Path, Question 1..8 (or Measure 1..10), Childhood, Adolescence, Career, Hobby, Stats, Combat,
     Finish. After the path and 3 answers: Question 4..8, the four stages and Combat end in " (not done)"; Path,
     Question 1..3 and Stats do not. For a finished character no option but possibly Finish is marked. Choosing an option
     opens that step. Finish's own mark is not checked.
ZDB6 "Opens on Finish" = the last step's card (#cpCode drawn, <h2> "Who walks into the dungeon?"). "First unfinished
     step": a saved code whose Career stage has one skill opens on "What do you do for work?"; one with no combat pick on
     the Combat step ("What did you walk into the dungeon with?").
ZDB7 finish-goto: drawn <button>s inside the "To finish" box. The questions item opens an unanswered question (Question
     4..8 of 8 after 3 answers); the backgrounds item a life path stage; the combat item the Combat step.
ZDB8 The stat lines (ZD3-AC1), in our own words, are matched by key words in the row of each stat (the parent of its
     "Move <Stat> up" button), case-insensitive: STR "melee" and "damage"; DEX "evade" and "ranged"; CON "health" and
     "10"; INT "mana", "spell" and "4 or more"; CHA "social" and "viewers". Each row's line is its own.
ZDB9 "Change my stats" is a drawn button in the card (next to the disabled Magic option, which cannot hold a button);
     pressing it opens the Stats step ("Here's how your answers rank you").
ZDB10 ZD6: "primary (gold)" = computed background rgb(255, 201, 41) (--gold). "At the top of the step, above Your sheet":
     a drawn save-character whose top is above the "Your sheet" <h3>. "Again in the button row": a drawn button reading
     "Save to my characters" in the same parent row as #dlSheet. The line "Not saved yet. ..." is drawn below the top save
     button. "Start over" is the last drawn button of its row; "muted": its text colour differs from that of Copy
     character code and its background is neither gold nor the ink colour.
ZDB11 ZD7, ZD8: "refuses" = no POST or PUT to /api/characters, and save-character-msg holds the line. For Copy (Copy
     character code, Copy character sheet) the line is in #imsg and the clipboard is not written. The field is marked
     with aria-invalid="true" (the spec names the attribute).
ZDB12 ZD9 "no builder steps": no drawn step dot, no drawn step-progress, no drawn answer button in the card and no
     drawn "How should the System measure you?".
ZDB13 ZD10 at 1200 px: each dot's title equals its name, and its aria-label starts with it (", needs attention" may
     follow). Animal stages use the builder's own animal stage names (Youth, Training, Adult, Quirk).
ZDB14 ZD12 "the name field reads": the text of the First name field's box (label and hint) matches
     "Name (you'll be Crawler ...)" and holds no "First name"; "Pocket items reads": the label of #f-pk.
ZDB15 ZD13: the mini strip (#mini) and each stat row of the side panel (#sheet, the row holding the stat's key) show
     "?" and no score digit; "Your answers set these." is drawn in #sheet. Once the Stats step has been shown, scores show
     again, also back on step 1; a saved character opened with ?character=<id> shows scores from the start.
ZDB16 ZD14 the forward button is the last nav button of the card; the finish list on the measures path holds "Answer
     measure" and no "Answer question"; the personality path keeps "Answer question".
"""
import sys, os, re, json, subprocess, copy, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import test_z_builder as Z  # noqa: E402  (SITE, REPORTS, GOLD, TABLE, DEMO)
import serve  # noqa: E402
import v8cov  # noqa: E402  (page-script coverage of builder.js, review-F4 decision 7)
from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = Z.ROOT
SITE, REPORTS, TABLE, DEMO, GOLD = Z.SITE, Z.REPORTS, Z.TABLE, Z.DEMO, Z.GOLD
CID = 'zd' + '7' * 30
NEW_ID = 'ch_zdnewcharacter2345'
NUM_LINE = 'Use a number from 500,000 to 12,900,000.'
NAME_LINE = 'Give your character a first name.'
KEPT_LINE = 'We kept your unfinished character.'
NOT_SAVED = 'Not saved yet. Save it, then join a game from Play a character.'
CODE_HINT = 'Only needed if your DM asks for it. To play, save the character and join the game from Play a character.'
SWITCH_LINE = ('Animals answer their own questions and use their own backgrounds, so your answers, backgrounds and combat '
               'pick are cleared.')
SEED_RAW = json.dumps(GOLD[2]['draft'], indent=1) + '\n'  # dccgen-draft5's distinctive raw text (ZDB2)
GOLD_RGB = 'rgb(255, 201, 41)'
STAGES_H = ['Childhood', 'Adolescence', 'Career', 'Hobby']
STAGES_A = ['Youth', 'Training', 'Adult', 'Quirk']
H2_PATH = 'How should the System measure you?'
H2_STATS = "Here's how your answers rank you"
H2_COMBAT = 'What did you walk into the dungeon with?'
H2_FINISH = 'Who walks into the dungeon?'
H2_CAREER = 'What do you do for work?'
passed, failed, ERRORS = [], [], []
INIT = """window.__csp = [];
document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));"""
SEED_INIT = ("if (!sessionStorage.getItem('__zdSeeded')) { sessionStorage.setItem('__zdSeeded', '1'); "
             f"localStorage.setItem('dccgen-draft5', {json.dumps(SEED_RAW)}); }}")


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


def norm(s):
    return re.sub(r'\s+', ' ', (s or '').replace('’', "'").replace(' ', ' ')).strip()


# ------------------------------------------------------------------ codes and drafts
def draft(gid, **over):
    d = copy.deepcopy(GOLD[gid]['draft'])
    d.update(over)
    return d


def encode_all(drafts):
    js = ("const R=require(process.argv[1]);const d=JSON.parse(require('fs').readFileSync(0,'utf8'));"
          "const o={};for(const k in d)o[k]=R.encode(d[k]);process.stdout.write(JSON.stringify(o));")
    out = subprocess.run(['node', '-e', js, ROOT + '/src/rules/rules.js'], input=json.dumps(drafts), capture_output=True,
                         text=True, check=True, timeout=60).stdout
    return json.loads(out)


def _lp_short():
    d = draft(1)
    d['lp'][2]['pk'] = d['lp'][2]['pk'][:1]  # Career: one skill of two
    return d


CODES = encode_all({'rex': draft(1), 'dana': draft(5), 'career': _lp_short(),
                    'nocombat': draft(1, cb={'k': '', 'n': '', 'st': 'STR'})})


def char_get(code, name='Rex'):
    return (200, json.dumps({'id': CID, 'name': name, 'code': code, 'placing': None}))


def answers_for(code, name='Rex'):
    return {f'GET /api/characters/{CID}': char_get(code, name),
            f'PUT /api/characters/{CID}': (200, json.dumps({'id': CID, 'name': name, 'code': code, 'placing': None})),
            f'PUT /api/characters/{NEW_ID}': (200, json.dumps({'id': NEW_ID, 'name': name, 'code': code, 'placing': None})),
            'POST /api/characters': (201, json.dumps({'id': NEW_ID, 'name': name}))}


# ------------------------------------------------------------------ pages
def open_page(browser, base, path, tag, vp=(1200, 900), answers=None, seed=True, wait_card=True):
    """answers: {'METHOD /api/path': (status, body)}. The page records its /api requests (p.reqs) and its dialogs
    (p.dialogs, types); p.dlg is 'accept' or 'dismiss' for the next dialog (ZDB3)."""
    ctx = browser.new_context(viewport={'width': vp[0], 'height': vp[1]}, permissions=['clipboard-read', 'clipboard-write'])
    ctx.set_default_timeout(5000)
    v8cov.track(ctx)
    reqs = []

    def route(r):
        url = r.request.url
        if url.startswith(base + '/api/'):
            key = f'{r.request.method} {url[len(base):]}'
            reqs.append({'key': key, 'body': r.request.post_data})
            got = (answers or {}).get(key)
            if got:
                r.fulfill(status=got[0], content_type='application/json', body=got[1], headers={'cache-control': 'no-store'})
            else:
                r.fulfill(status=404, content_type='application/json', body='{"error":"not_found"}')
        elif url.startswith(base + '/') or url.startswith(('data:', 'blob:', 'about:')):
            r.continue_()
        else:
            r.abort()
    ctx.route('**/*', route)
    ctx.add_init_script(INIT)
    if seed:
        ctx.add_init_script(SEED_INIT)
    p = ctx.new_page()
    p.reqs, p.dialogs, p.dlg = reqs, [], 'accept'

    def on_dialog(d):
        p.dialogs.append(d.type)
        try:
            d.accept() if p.dlg == 'accept' else d.dismiss()
        except Exception:  # noqa: BLE001
            pass
    p.on('dialog', on_dialog)
    p.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    p.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and 'net::' not in m.text
         and ERRORS.append(f'{tag} console: {m.text}'))
    p.goto(base + path)
    if wait_card:
        p.wait_for_selector('#card', state='attached', timeout=8000)
    p.wait_for_timeout(400)
    return ctx, p


def ls(p, key):
    return p.evaluate('(k) => localStorage.getItem(k)', key)


def kept(raw):
    """ZDB2: a non-empty value."""
    return raw is not None and raw.strip() not in ('', 'null', '{}')


def cleared(raw):
    """ZDB2: absent, or a draft with no path and no answer."""
    if raw is None:
        return True
    try:
        d = json.loads(raw)
    except ValueError:
        return False
    if not isinstance(d, dict):
        return d in (None, '')
    return not d.get('m') and all(x < 0 for x in (d.get('a') or [])) and all(x < 0 for x in (d.get('ra') or []))


def h2(p):
    return p.evaluate("() => { const h = [...document.querySelectorAll('#card h2')].find((e) => e.getClientRects().length > 0); "
                      "return h ? h.textContent.replace(/\\s+/g, ' ').trim() : null; }")


def card_text(p):
    return norm(p.evaluate("() => { const c = document.getElementById('card'); return c ? c.innerText : ''; }"))


def page_text(p):
    return norm(p.evaluate('() => document.body.innerText'))


def progress(p):
    return norm(p.evaluate("() => { const e = document.querySelector('[data-testid=\"step-progress\"]'); "
                           "return e && e.getClientRects().length > 0 ? (e.parentElement || e).innerText : ''; }"))


def qline(p):
    m = re.search(r'(Question|Measure) \d+ of \d+', card_text(p))
    return m.group(0) if m else None


def sel_answer(p):
    return p.evaluate("() => { const b = document.querySelector('#card .ans button.sel[data-a], #card .ans button.sel[data-ra]'); "
                      "return b ? Number(b.dataset.a !== undefined ? b.dataset.a : b.dataset.ra) : null; }")


def go(p, i):
    """Open step i: its dot (dispatched, so it works when the dots are hidden), or Back from step 1 for the path step."""
    if i == 0:
        go(p, 1)
        p.locator('#card .nav button[data-go="0"]').first.click()
    else:
        p.locator(f'#pips [data-go="{i}"]').first.dispatch_event('click')
    p.wait_for_timeout(200)


def go_last(p):
    p.locator('#pips [data-go]').last.dispatch_event('click')
    p.wait_for_timeout(250)


def click_next(p):
    p.locator('#card .nav button[data-go]').last.click()
    p.wait_for_timeout(200)


def start_who(p):
    p.locator('#card [data-mode="who"]').first.click()
    p.wait_for_timeout(150)
    click_next(p)


def answer(p, j):
    p.locator(f'#card [data-a="{j}"]').first.click()
    p.wait_for_timeout(200)


def fill_live(p, d):
    """Put a golden draft into the page's own draft object (the hook the other builder suites use), then redraw by picking
    the draft's own path again (that keeps the answers)."""
    p.evaluate("""(d) => { const t = window.__dccBuilder.draft(); for (const k of Object.keys(t)) delete t[k];
        Object.assign(t, JSON.parse(JSON.stringify(d)), { step: 0 }); }""", d)
    if h2(p) != H2_PATH:
        go(p, 0)
    p.locator(f'#card [data-mode="{d["m"]}"]').first.click()
    p.wait_for_timeout(200)


def seed_plain(p, gid, step=None, **over):
    """dccgen-draft5 seeded (the plain table builder, not ?new=1 or ?character=<id>)."""
    d = draft(gid, **over)
    if step is not None:
        d['step'] = step
    p.evaluate('(d) => localStorage.setItem("dccgen-draft5", JSON.stringify(d))', d)
    p.reload()
    p.wait_for_selector('#card', state='attached')
    p.wait_for_timeout(300)


def save_msg(p):
    return norm(p.evaluate("() => [...document.querySelectorAll('[data-testid=\"save-character-msg\"]')]"
                           ".map((e) => e.innerText).join(' ')"))


def imsg(p):
    return norm(p.evaluate("() => { const e = document.getElementById('imsg'); return e ? e.innerText : ''; }"))


def writes(p):
    return [r for r in p.reqs if r['key'].startswith(('POST /api/characters', 'PUT /api/characters'))]


def click_save(p):
    """The first drawn save-character (the top one, ZD6)."""
    b = p.locator('[data-testid="save-character"]:visible').first
    b.click()
    p.wait_for_timeout(500)


def start_over(p):
    """ZDB4."""
    b = p.locator('#restart').first
    b.click()
    p.wait_for_timeout(250)
    if p.locator('[data-testid="confirm-dialog"]:visible').count():
        p.locator('[data-testid="confirm-approve"]').first.click()
    elif p.locator('#restart').count() and re.search(r'again', p.locator('#restart').first.inner_text(), re.I):
        p.locator('#restart').first.click()
    p.wait_for_timeout(300)


def leave_prompt(p, how):
    """ZDB3: try to leave; return True when a beforeunload dialog was raised (it is dismissed, so the page stays)."""
    p.dlg = 'dismiss'
    n0 = len(p.dialogs)
    try:
        if how == 'close':
            p.close(run_before_unload=True)
        elif how == 'link':
            p.locator('[data-testid="home-link"]').first.click(no_wait_after=True, timeout=3000)
        elif how == 'reload':
            p.evaluate('() => { setTimeout(() => location.reload(), 0); }')
    except Exception:  # noqa: BLE001
        pass
    for _ in range(20):
        if len(p.dialogs) > n0:
            break
        try:
            p.wait_for_timeout(100)
        except Exception:  # noqa: BLE001
            break
    p.dlg = 'accept'
    return 'beforeunload' in p.dialogs[n0:]


# ------------------------------------------------------------------ ZD1
def t_zd1_new(browser, base):
    for vp in ((390, 800), (1200, 900)):
        tag = f'{vp[0]} px'
        ctx, p = open_page(browser, base, TABLE + '?new=1', f'zd1-new-{vp[0]}', vp)
        start_who(p)
        for j in (0, 1, 2):
            answer(p, j)
        before = {'h2': h2(p), 'prog': progress(p), 'q': qline(p)}
        check(f'ZD1-AC1 ZDB2 {tag}: after 3 answers the ?new=1 draft is kept on the device under dccgen-new.v1',
              kept(ls(p, 'dccgen-new.v1')), ls(p, 'dccgen-new.v1'))
        check(f'ZD1-AC1 ZDB2 {tag}: ... and dccgen-draft5 is untouched (U7-AC2)', ls(p, 'dccgen-draft5') == SEED_RAW,
              (ls(p, 'dccgen-draft5') or '')[:80])
        p.dlg = 'accept'
        p.reload()
        p.wait_for_selector('#card', state='attached')
        p.wait_for_timeout(500)
        after = {'h2': h2(p), 'prog': progress(p), 'q': qline(p)}
        check(f'ZD1-AC2 ZD1-AC5 ZDB1 {tag}: the reload reopens the draft at the same step', after['h2'] == before['h2']
              and after['q'] == before['q'] == 'Question 4 of 8', (before, after))
        if vp[0] < 600:
            check(f'ZD1-AC5 ZDB1 {tag}: the progress text is unchanged ("Step N of M")', after['prog'] == before['prog']
                  and re.search(r'Step 5 of \d+', after['prog'] or ''), (before, after))
        t = page_text(p)
        check(f'ZD1-AC2 {tag}: the page says "{KEPT_LINE}"', KEPT_LINE in t, t[:400])
        fresh = p.get_by_role('button', name='Start a fresh one instead')
        check(f'ZD1-AC2 {tag}: a "Start a fresh one instead" button is drawn', fresh.count() >= 1 and fresh.first.is_visible())
        got = []
        if after['h2'] == before['h2']:
            for i in (1, 2, 3):
                go(p, i)
                got.append(sel_answer(p))
        check(f'ZD1-AC5 ZDB1 {tag}: questions 1 to 3 still show the same answers selected (0, 1, 2)', got == [0, 1, 2], got)
        check(f'ZD1-AC1 ZDB2 {tag}: dccgen-draft5 is still untouched after the reload', ls(p, 'dccgen-draft5') == SEED_RAW)
        if fresh.count() and fresh.first.is_visible():
            fresh.first.click()
            p.wait_for_timeout(400)
            t = page_text(p)
            check(f'ZD1-AC2 {tag}: "Start a fresh one instead" opens a blank character on the path step', h2(p) == H2_PATH
                  and KEPT_LINE not in t and not p.locator('#card [data-mode].sel').count(), (h2(p), t[:200]))
            p.reload()
            p.wait_for_selector('#card', state='attached')
            p.wait_for_timeout(400)
            check(f'ZD1-AC2 {tag}: ... and a reload after it keeps nothing', KEPT_LINE not in page_text(p) and h2(p) == H2_PATH,
                  (h2(p), page_text(p)[:200]))
        ctx.close()


def t_zd1_cleared(browser, base):
    # cleared on a successful save
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd1-save', answers=answers_for(CODES['rex']))
    fill_live(p, draft(1))
    go_last(p)
    was = check('ZD1-AC1 setup: a finished ?new=1 draft is kept under dccgen-new.v1 before its save', kept(ls(p, 'dccgen-new.v1')),
                ls(p, 'dccgen-new.v1'))
    click_save(p)
    ok = 'Saved' in save_msg(p) and [r for r in writes(p) if r['key'] == 'POST /api/characters']
    check('ZD1-AC1 setup: the save went through (POST, "Saved")', ok, (save_msg(p), [r['key'] for r in p.reqs]))
    check('ZD1-AC1 ZDB2 dccgen-new.v1 (kept before) is cleared on the first successful save', was and cleared(ls(p, 'dccgen-new.v1')),
          ls(p, 'dccgen-new.v1'))
    check('ZD1-AC3 ZDB2 ... and no unsaved-changes key is left for the new id', was and ls(p, 'dccgen-edit.v1.' + NEW_ID) is None,
          ls(p, 'dccgen-edit.v1.' + NEW_ID))
    check('ZD1-AC1 dccgen-draft5 untouched through the save', ls(p, 'dccgen-draft5') == SEED_RAW)
    check('ZD1-AC4 ZDB3 right after a successful save, closing the page raises no prompt', not leave_prompt(p, 'close'), p.dialogs)
    ctx.close()
    # cleared on Start over
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd1-restart')
    start_who(p)
    answer(p, 3)
    was = check('ZD1-AC1 setup: one answer is kept under dccgen-new.v1', kept(ls(p, 'dccgen-new.v1')))
    go_last(p)
    start_over(p)
    check('ZD1-AC1 ZDB2 dccgen-new.v1 (kept before) is cleared on Start over', was and cleared(ls(p, 'dccgen-new.v1')), ls(p, 'dccgen-new.v1'))
    p.reload()
    p.wait_for_selector('#card', state='attached')
    p.wait_for_timeout(400)
    check('ZD1-AC1 ... a reload after Start over keeps nothing', KEPT_LINE not in page_text(p) and h2(p) == H2_PATH, h2(p))
    check('ZD1-AC1 dccgen-draft5 untouched through Start over', ls(p, 'dccgen-draft5') == SEED_RAW)
    ctx.close()


def t_zd1_prompt(browser, base):
    # nothing changed: no prompt
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd1-p0')
    check('ZD1-AC4 ZDB3 a fresh ?new=1 page with nothing changed closes with no prompt', not leave_prompt(p, 'close'), p.dialogs)
    ctx.close()
    for how in ('link', 'reload', 'close'):
        ctx, p = open_page(browser, base, TABLE + '?new=1', f'zd1-p-{how}')
        start_who(p)
        answer(p, 1)
        url = p.url
        raised = leave_prompt(p, how)
        check(f'ZD1-AC4 ZDB3 with an unsaved answer, leaving by {how} shows the leave-page prompt', raised, p.dialogs)
        if how != 'close':
            check(f'ZD1-AC4 ZDB3 ... and staying keeps the page ({how})', raised and not p.is_closed() and p.url == url, p.url)
        ctx.close()
    # an edited saved character: no prompt until changed
    ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd1-p-edit', answers=answers_for(CODES['rex']))
    p.wait_for_timeout(500)
    check('ZD1-AC4 ZDB3 a loaded ?character=<id>, untouched, closes with no prompt', not leave_prompt(p, 'close'), p.dialogs)
    ctx.close()


def t_zd1_edit(browser, base):
    ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd1-edit', answers=answers_for(CODES['rex']))
    p.wait_for_timeout(500)
    if not p.locator('#f-n').count():
        go_last(p)
    f = p.locator('#f-n')
    if not check('ZD1-AC3 setup: the First name field of the loaded character is reached', f.count() == 1):
        ctx.close()
        return
    f.fill('Rexford')
    p.wait_for_timeout(300)
    key = 'dccgen-edit.v1.' + CID
    was = check('ZD1-AC3 ZDB2 an unsaved change to a saved character is kept under dccgen-edit.v1.<id>', kept(ls(p, key)), ls(p, key))
    check('ZD1-AC3 ZDB2 ... and dccgen-draft5 is untouched', ls(p, 'dccgen-draft5') == SEED_RAW)
    p.dlg = 'accept'
    p.reload()
    p.wait_for_selector('#card', state='attached')
    p.wait_for_timeout(700)
    if not p.locator('#f-n').count():
        go_last(p)
    val = p.locator('#f-n').first.input_value() if p.locator('#f-n').count() else None
    check('ZD1-AC3 a reload of ?character=<id> reopens the unsaved change (First name "Rexford"), not the saved version',
          val == 'Rexford', val)
    click_save(p)
    check('ZD1-AC3 setup: the edit saves (PUT)', [r for r in writes(p) if r['key'].startswith('PUT')], [r['key'] for r in p.reqs])
    check('ZD1-AC3 ZDB2 dccgen-edit.v1.<id> (kept before) is cleared on a successful save', was and (ls(p, key) is None or cleared(ls(p, key))), ls(p, key))
    ctx.close()
    # the leave-page prompt for an edited saved character (a page of its own: a close with no prompt ends the page)
    ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd1-edit-p', answers=answers_for(CODES['rex']))
    p.wait_for_timeout(500)
    if not p.locator('#f-n').count():
        go_last(p)
    if p.locator('#f-n').count():
        p.locator('#f-n').first.fill('Rexford')
        p.wait_for_timeout(300)
    check('ZD1-AC4 ZDB3 an unsaved change to a saved character: closing raises the leave-page prompt', leave_prompt(p, 'close'), p.dialogs)
    ctx.close()
    # and for a finished ?new=1 draft before its save
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd1-new-p')
    fill_live(p, draft(1))
    go_last(p)
    check('ZD1-AC4 ZDB3 a finished ?new=1 draft before its save: closing raises the leave-page prompt', leave_prompt(p, 'close'), p.dialogs)
    ctx.close()


# ------------------------------------------------------------------ ZD2
def jump_options(p):
    return p.evaluate("""() => { const s = document.querySelector('[data-testid="step-jump"]'); if (!s) return null;
        return { tag: s.tagName, drawn: s.getClientRects().length > 0 && getComputedStyle(s).visibility !== 'hidden',
                 opts: [...s.options].map((o) => o.textContent.replace(/\\s+/g, ' ').trim()) }; }""")


ND = ' (not done)'


def strip_nd(o):
    return o[:-len(ND)] if o.endswith(ND) else o


def t_zd2_jump(browser, base):
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd2-jump', (390, 800))
    start_who(p)
    for j in (0, 1, 2):
        answer(p, j)
    st = jump_options(p)
    if not check('ZD2-AC1 ZDB5 at 390 px step-jump is a drawn <select>', st and st['tag'] == 'SELECT' and st['drawn'], st):
        ctx.close()
        return
    want = ['Path'] + [f'Question {i}' for i in range(1, 9)] + STAGES_H + ['Stats', 'Combat', 'Finish']
    names = [strip_nd(o) for o in st['opts']]
    check('ZD2-AC1 ZDB5 it lists every step by name: Path, Question 1 to 8, the four stages, Stats, Combat, Finish',
          names == want, st['opts'])
    marks = {strip_nd(o): o.endswith(ND) for o in st['opts']}
    nd = [f'Question {i}' for i in range(4, 9)] + STAGES_H + ['Combat']
    check('ZD2-AC1 ZDB5 unfinished steps end in " (not done)": Question 4 to 8, the four stages and Combat',
          all(marks.get(n) for n in nd), st['opts'])
    check('ZD2-AC1 ZDB5 ... and finished ones do not: Path, Question 1 to 3, Stats',
          all(marks.get(n) is False for n in ['Path', 'Question 1', 'Question 2', 'Question 3', 'Stats']), st['opts'])
    idx = names.index('Question 6') if 'Question 6' in names else None
    if idx is not None:
        p.get_by_test_id('step-jump').first.select_option(index=idx)
        p.wait_for_timeout(300)
        check('ZD2-AC1 choosing "Question 6" in step-jump opens Question 6', qline(p) == 'Question 6 of 8', qline(p))
    if 'Stats' in names:
        p.get_by_test_id('step-jump').first.select_option(index=names.index('Stats'))
        p.wait_for_timeout(300)
        check('ZD2-AC1 choosing "Stats" opens the Stats step', h2(p) == H2_STATS, h2(p))
    ctx.close()
    # the measures path, a finished character
    ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd2-jump-real', (390, 800), answers=answers_for(CODES['dana'], 'Dana'))
    p.wait_for_timeout(600)
    st = jump_options(p)
    want = ['Path'] + [f'Measure {i}' for i in range(1, 11)] + STAGES_H + ['Stats', 'Combat', 'Finish']
    names = [strip_nd(o) for o in (st or {}).get('opts', [])]
    check('ZD2-AC1 ZDB5 measures path: step-jump lists Path, Measure 1 to 10, the stages, Stats, Combat, Finish',
          st and st['drawn'] and names == want, st)
    check('ZD2-AC1 ZDB5 a finished character: no step but Finish is marked " (not done)"',
          st and not [o for o in st['opts'] if o.endswith(ND) and strip_nd(o) != 'Finish'], st)
    ctx.close()


def t_zd2_open(browser, base):
    for code, name, want, label in ((CODES['rex'], 'Rex', H2_FINISH, 'a finished character opens on Finish'),
                                    (CODES['career'], 'Rex', H2_CAREER, 'Career one skill short opens on Career'),
                                    (CODES['nocombat'], 'Rex', H2_COMBAT, 'no combat pick opens on Combat')):
        ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd2-open', answers=answers_for(code, name))
        V_wait(p, lambda: h2(p) not in (None, H2_PATH), 4)
        check(f'ZD2-AC2 ZDB6 ?character=<id>: {label}', h2(p) == want, h2(p))
        ctx.close()


def V_wait(p, fn, secs):
    for _ in range(int(secs * 10)):
        try:
            if fn():
                return True
        except Exception:  # noqa: BLE001
            pass
        p.wait_for_timeout(100)
    return False


GOTO = """() => { const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    return [...document.querySelectorAll('[data-testid="finish-goto"]')].filter(vis)
      .map((e) => ({ tag: e.tagName, text: e.textContent.replace(/\\s+/g, ' ').trim() })); }"""


def t_zd2_goto(browser, base):
    for vp in ((1200, 900), (390, 800)):
        ctx, p = open_page(browser, base, TABLE + '?new=1', f'zd2-goto-{vp[0]}', vp)
        start_who(p)
        for j in (0, 1, 2):
            answer(p, j)
        go_last(p)
        items = p.evaluate(GOTO)
        check(f'ZD2-AC3 ZDB7 {vp[0]} px: the "To finish" items are drawn buttons (finish-goto), one per line (at least 3 here)',
              len(items) >= 3 and all(i['tag'] == 'BUTTON' for i in items), items)
        for word, ok, label in (('question', lambda: re.fullmatch(r'Question [4-8] of 8', qline(p) or ''), 'an unanswered question'),
                                ('background', lambda: h2(p) in {'Which kid were you?', 'How did you spend your teens?', H2_CAREER, "What's your hobby?"}, 'a life path stage'),
                                ('combat', lambda: h2(p) == H2_COMBAT, 'the Combat step')):
            go_last(p)
            b = p.locator('[data-testid="finish-goto"]:visible').filter(has_text=re.compile(word, re.I))
            if not check(f'ZD2-AC3 ZDB7 {vp[0]} px: a finish-goto for {word}s is there', b.count() >= 1, p.evaluate(GOTO)):
                continue
            b.first.click()
            p.wait_for_timeout(300)
            check(f'ZD2-AC3 ZDB7 {vp[0]} px: the {word} item opens {label}', ok(), (h2(p), qline(p)))
        ctx.close()


def heads(p):
    return p.evaluate("() => ({ h1: [...document.querySelectorAll('h1')].filter((e) => e.getClientRects().length > 0)"
                      ".map((e) => e.textContent.replace(/\\s+/g, ' ').trim()), title: document.title })")


def t_zd2_heading(browser, base):
    ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd2-h1', answers=answers_for(CODES['rex']))
    V_wait(p, lambda: heads(p)['title'] != 'Make a character', 4)
    st = heads(p)
    check('ZD2-AC4 editing a saved character: the <h1> reads "Edit Rex"', st['h1'] == ['Edit Rex'], st)
    check('ZD2-AC4 ... and the <title> reads "Edit Rex · Make a character"', st['title'] == 'Edit Rex · Make a character', st)
    ctx.close()
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd2-h1-new')
    st = heads(p)
    check('ZD2-AC4 a new character (?new=1) keeps "Make a character"', st['h1'] == ['Make a character'] and st['title'] == 'Make a character', st)
    ctx.close()


# ------------------------------------------------------------------ ZD3, ZD15
ROWS = """() => { const out = {}; const SN = { STR: 'Strength', DEX: 'Dexterity', CON: 'Constitution', INT: 'Intelligence', CHA: 'Charisma' };
    for (const [k, n] of Object.entries(SN)) { const b = document.querySelector(`#card button[aria-label="Move ${n} up"]`);
      const r = b && b.parentElement; out[k] = r ? r.innerText.replace(/\\s+/g, ' ').trim() : null; }
    const vals = [...document.querySelectorAll('#card button[aria-label^="Move "][aria-label$=" up"]')].map((b) => b.getAttribute('aria-label'));
    return { rows: out, order: vals.map((v) => v.replace(/^Move | up$/g, '')) }; }"""
WORDS = {'STR': ['melee', 'damage'], 'DEX': ['evade', 'ranged'], 'CON': ['health', '10'], 'INT': ['mana', 'spell', '4 or more'],
         'CHA': ['social', 'viewers']}
INT_LINE = 'Want to start with a spell? Intelligence needs 4 or more.'


def t_zd3(browser, base):
    ctx, p = open_page(browser, base, TABLE, 'zd3')
    seed_plain(p, 1, step=13)  # Rex, personality path, the Stats step; INT 3
    check('ZD3 setup: the Stats step is open', h2(p) == H2_STATS, h2(p))
    st = p.evaluate(ROWS)
    for k, ws in WORDS.items():
        row = (st['rows'].get(k) or '').lower()
        check(f'ZD3-AC1 ZDB8 the {k} row carries its line ({", ".join(ws)})', all(w in row for w in ws), st['rows'].get(k))
    t = card_text(p)
    check(f'ZD3-AC2 INT 3: the Stats step shows "{INT_LINE}"', INT_LINE in t, t[:600])
    # ZD15
    check('ZD15-AC1 the Stats step reads "Move any stat up or down."', 'Move any stat up or down.' in t, t[:400])
    check('ZD15-AC1 ... and no longer "Swap any two"', 'Swap any two' not in t, t[:400])
    o0 = st['order']
    i = o0.index('Intelligence')
    p.locator('#card button[aria-label="Move Intelligence up"]').first.click()
    p.wait_for_timeout(250)
    o1 = p.evaluate(ROWS)['order']
    exp = o0[:]
    exp[i - 1], exp[i] = exp[i], exp[i - 1]
    check('ZD15-AC1 the controls are unchanged: ▲ on Intelligence swaps it with the stat above, nothing else moves', o1 == exp, (o0, o1))
    t = card_text(p)
    check(f'ZD3-AC2 with Intelligence moved up to 4 the line "{INT_LINE}" is gone', INT_LINE not in t, t[:600])
    ctx.close()
    # ZD3-AC3: Combat with INT 3
    ctx, p = open_page(browser, base, TABLE, 'zd3-3')
    seed_plain(p, 1, step=14)
    check('ZD3 setup: the Combat step is open, Magic disabled (INT 3)', h2(p) in (H2_COMBAT,) and
          p.locator('#card button[data-cb="spell"]').first.is_disabled(), h2(p))
    b = p.get_by_role('button', name='Change my stats')
    check('ZD3-AC3 ZDB9 by the disabled Magic option a "Change my stats" button is drawn', b.count() >= 1 and b.first.is_visible())
    if b.count():
        b.first.click()
        p.wait_for_timeout(300)
        check('ZD3-AC3 ZDB9 "Change my stats" opens the Stats step', h2(p) == H2_STATS, h2(p))
    ctx.close()
    ctx, p = open_page(browser, base, TABLE, 'zd3-3b')
    seed_plain(p, 2, step=16)  # Marcus, INT 6, Combat
    check('ZD3-AC3 with Intelligence 6 (Magic open) no "Change my stats" is drawn', not p.get_by_role('button', name='Change my stats').filter(visible=True).count())
    seed_plain(p, 2, step=15)
    check('ZD3-AC2 with Intelligence 6 the Stats step has no INT line', h2(p) == H2_STATS and INT_LINE not in card_text(p), h2(p))
    ctx.close()


# ------------------------------------------------------------------ ZD5
def dialog_state(p):
    return p.evaluate("""() => { const d = [...document.querySelectorAll('[data-testid="confirm-dialog"]')].find((e) => e.getClientRects().length > 0);
        if (!d) return null; const q = (t) => { const e = d.querySelector(`[data-testid="${t}"]`); return e ? e.textContent.replace(/\\s+/g, ' ').trim() : ''; };
        return { title: q('confirm-title'), body: q('confirm-body') }; }""")


def is_animal(p):
    return p.locator('#f-sp').count() > 0 and p.locator('#f-sp').first.is_visible()


def t_zd5(browser, base):
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd5')
    p.locator('#card [data-an="1"]').first.click()
    p.wait_for_timeout(300)
    check('ZD5-AC3 nothing answered: choosing Animal opens no pop-up', dialog_state(p) is None, dialog_state(p))
    check('ZD5-AC3 ... and switches to Animal at once', is_animal(p))
    p.locator('#card [data-an="0"]').first.click()
    p.wait_for_timeout(300)
    check('ZD5-AC3 ... and back to Human with no pop-up', dialog_state(p) is None and not is_animal(p), dialog_state(p))
    start_who(p)
    answer(p, 2)
    go(p, 0)
    p.locator('#card [data-an="1"]').first.click()
    p.wait_for_timeout(400)
    st = dialog_state(p)
    check('ZD5-AC1 with an answer, choosing Animal opens the approve pop-up titled "Switch to Animal?"', st and st['title'] == 'Switch to Animal?', st)
    check('ZD5-AC1 ... with the line about what is cleared', st and SWITCH_LINE in st['body'], st)
    if st:
        p.locator('[data-testid="confirm-cancel"]').first.click()
        p.wait_for_timeout(300)
    check('ZD5-AC2 Cancel: the pop-up closes and the crawler is still Human', dialog_state(p) is None and not is_animal(p))
    go(p, 1)
    check('ZD5-AC2 Cancel changes nothing: question 1 keeps its answer', sel_answer(p) == 2, sel_answer(p))
    go(p, 0)
    p.locator('#card [data-an="1"]').first.click()
    p.wait_for_timeout(300)
    if dialog_state(p):
        p.locator('[data-testid="confirm-approve"]').first.click()
        p.wait_for_timeout(300)
    check('ZD5-AC1 approving switches to Animal', is_animal(p))
    go(p, 1)
    check('ZD5-AC1 ... and clears the answers (spec Y)', sel_answer(p) is None, sel_answer(p))
    answer(p, 0)
    go(p, 0)
    p.locator('#card [data-an="0"]').first.click()
    p.wait_for_timeout(400)
    st = dialog_state(p)
    check('ZD5-AC1 an animal with an answer: choosing Human asks "Switch to Human?"', st and st['title'] == 'Switch to Human?', st)
    ctx.close()
    # a background alone, or a combat pick alone, also counts
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd5-cb')
    d = draft(1)
    d['a'] = [-1] * 8
    d['lp'] = [{'b': None, 'pk': [], 'cn': '', 'cs': [{'n': '', 'st': ''}, {'n': '', 'st': ''}]} for _ in range(4)]
    fill_live(p, d)  # only the combat pick (Warhammer) is set
    go(p, 0)
    p.locator('#card [data-an="1"]').first.click()
    p.wait_for_timeout(400)
    check('ZD5-AC1 a combat pick alone also opens the pop-up', dialog_state(p) is not None, dialog_state(p))
    ctx.close()


# ------------------------------------------------------------------ ZD6
LAST = """() => { const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const top = (e) => e.getBoundingClientRect().top;
    const saves = [...document.querySelectorAll('[data-testid="save-character"]')].filter(vis);
    const h3 = [...document.querySelectorAll('#card h3')].find((e) => vis(e) && /^Your sheet$/.test(e.textContent.trim()));
    const dl = document.getElementById('dlSheet');
    const rowBtns = dl ? [...dl.parentElement.querySelectorAll('button, a.btn')].filter(vis) : [];
    const inRow = rowBtns.filter((b) => /^Save to my characters$/.test(b.textContent.trim()));
    const first = saves[0];
    const ns = [...document.querySelectorAll('#card *')].filter((e) => vis(e) && e.children.length === 0
      && e.textContent.replace(/\\s+/g, ' ').trim() === %s);
    const rs = document.getElementById('restart') || rowBtns.find((b) => /Start over/.test(b.textContent));
    const cp = document.getElementById('cpCode'); const ink = getComputedStyle(document.body).color;
    return { n: saves.length, firstTop: first ? top(first) : null, firstBg: first ? getComputedStyle(first).backgroundColor : null,
             h3Top: h3 ? top(h3) : null, inRow: inRow.length, notSaved: ns.length, notSavedTop: ns.length ? top(ns[0]) : null,
             rowLast: rowBtns.length ? rowBtns[rowBtns.length - 1].textContent.trim() : null,
             rsColor: rs ? getComputedStyle(rs).color : null, rsBg: rs ? getComputedStyle(rs).backgroundColor : null,
             cpColor: cp ? getComputedStyle(cp).color : null, ink,
             inkBg: (() => { const b = document.createElement('div'); b.style.setProperty('background', 'var(--ink)'); document.body.appendChild(b);
                             const c = getComputedStyle(b).backgroundColor; b.remove(); return c; })() }; }""" % json.dumps(NOT_SAVED)


def code_hint(p):
    return norm(p.evaluate("() => { const t = document.getElementById('sheet-code'); const f = t && t.closest('.fld'); return f ? f.innerText : ''; }"))


def t_zd6(browser, base):
    for vp in ((1200, 900), (390, 800)):
        tag = f'{vp[0]} px'
        ctx, p = open_page(browser, base, TABLE + '?new=1', f'zd6-{vp[0]}', vp, answers=answers_for(CODES['rex']))
        fill_live(p, draft(1))
        go_last(p)
        p.wait_for_timeout(300)
        st = p.evaluate(LAST)
        shown_before = st['notSaved'] >= 1
        check(f'ZD6-AC1 ZDB10 {tag}: a save-character sits at the top of the step, above "Your sheet"', st['firstTop'] is not None
              and st['h3Top'] is not None and st['firstTop'] < st['h3Top'], st)
        check(f'ZD6-AC1 ZDB10 {tag}: ... as the primary (gold) button', st['firstBg'] == GOLD_RGB, st['firstBg'])
        check(f'ZD6-AC1 ZDB10 {tag}: ... and again in the button row (beside Download sheet)', st['inRow'] >= 1, st)
        check(f'ZD6-AC2 ZDB10 {tag}: before the first save the line "{NOT_SAVED}" is drawn under it', st['notSaved'] >= 1
              and st['firstTop'] is not None and st['notSavedTop'] > st['firstTop'], st)
        check(f'ZD6-AC3 {tag}: the code field\'s hint reads "{CODE_HINT}"', CODE_HINT in code_hint(p) and 'Send this to your DM.' not in code_hint(p),
              code_hint(p))
        check(f'ZD6-AC4 ZDB10 {tag}: "Start over" is the last button of its row', st['rowLast'] == 'Start over', st['rowLast'])
        check(f'ZD6-AC4 ZDB10 {tag}: ... in the muted style', st['rsColor'] is not None and st['rsColor'] != st['cpColor']
              and st['rsBg'] not in (GOLD_RGB, st['inkBg']), st)
        click_save(p)
        check(f'ZD6-AC2 setup {tag}: the save went through', 'Saved' in save_msg(p), save_msg(p))
        st = p.evaluate(LAST)
        check(f'ZD6-AC2 {tag}: after the first save the "Not saved yet" line is gone', shown_before and st['notSaved'] == 0, st)
        ctx.close()
    ctx, p = open_page(browser, base, DEMO, 'zd6-demo')
    seed_plain(p, 1)
    go_last(p)
    h = code_hint(p)
    check('ZD6-AC3 the demo builder\'s code hint is unchanged', 'Send this to your DM, or paste it into the party tab or the tracker.' in h, h)
    ctx.close()


# ------------------------------------------------------------------ ZD7, ZD8
def aria_invalid(p, sel):
    return p.evaluate("(s) => { const e = document.querySelector(s); return e ? e.getAttribute('aria-invalid') : null; }", sel)


def t_zd7(browser, base):
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd7', answers=answers_for(CODES['rex']))
    fill_live(p, draft(1, n=''))
    go_last(p)
    click_save(p)
    check('ZD7-AC1 ZDB11 a blank first name: save-character sends nothing', not writes(p), [r['key'] for r in p.reqs])
    check(f'ZD7-AC1 ZDB11 ... and says "{NAME_LINE}"', NAME_LINE in save_msg(p), save_msg(p))
    check('ZD7-AC1 ZDB11 ... and the First name field is aria-invalid', aria_invalid(p, '#f-n') == 'true', aria_invalid(p, '#f-n'))
    p.locator('#f-n').first.fill('Rex')
    p.wait_for_timeout(250)
    click_save(p)
    check('ZD7-AC1 with a first name the save goes through (one POST)', len(writes(p)) == 1 and 'Saved' in save_msg(p), (save_msg(p), [r['key'] for r in p.reqs]))
    check('ZD7-AC1 ... and First name is no longer aria-invalid', aria_invalid(p, '#f-n') in (None, 'false'), aria_invalid(p, '#f-n'))
    ctx.close()
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd7-no', answers=answers_for(CODES['rex']))
    fill_live(p, draft(1, no=''))
    go_last(p)
    click_save(p)
    check('ZD7-AC1 (lead\'s call) the crawler number stays optional: a blank number saves', len(writes(p)) == 1 and 'Saved' in save_msg(p),
          (save_msg(p), [r['key'] for r in p.reqs]))
    ctx.close()


def posted_no(p):
    w = writes(p)
    if not w:
        return None
    try:
        code = json.loads(w[-1]['body'])['code']
    except (ValueError, KeyError, TypeError):
        return None
    return p.evaluate('(c) => DCCRules.decode(c).no', code)


def t_zd8(browser, base):
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd8', answers=answers_for(CODES['rex']))
    fill_live(p, draft(1, no='600000'))
    go_last(p)
    p.locator('#f-no').first.fill('300000')
    p.wait_for_timeout(300)
    click_save(p)
    check('ZD8-AC1 ZDB11 an invalid crawler number (300000): save-character sends nothing', not writes(p), [r['key'] for r in p.reqs])
    check(f'ZD8-AC1 ZDB11 ... and save-character-msg says "{NUM_LINE}"', NUM_LINE in save_msg(p), save_msg(p))
    check('ZD8-AC1 ZDB11 ... and the field is aria-invalid', aria_invalid(p, '#f-no') == 'true', aria_invalid(p, '#f-no'))
    for bid, what in (('cpCode', 'Copy character code'), ('cpSheet', 'Copy character sheet')):
        p.evaluate("() => navigator.clipboard.writeText('zd-empty')")
        p.evaluate("() => { const e = document.getElementById('imsg'); if (e) e.textContent = ''; }")
        p.locator('#' + bid).first.click()
        p.wait_for_timeout(400)
        clip = p.evaluate('() => navigator.clipboard.readText()')
        check(f'ZD8-AC1 ZDB11 {what} is refused while the number is invalid: the clipboard is not written', clip == 'zd-empty', clip[:80])
        check(f'ZD8-AC1 ZDB11 {what}: #imsg gives the field\'s line', NUM_LINE in imsg(p), imsg(p))
    p.locator('#f-no').first.fill('2,041,187')
    p.wait_for_timeout(300)
    click_save(p)
    check('ZD8-AC1 once the number is good the save goes through', len(writes(p)) == 1 and 'Saved' in save_msg(p), (save_msg(p), [r['key'] for r in p.reqs]))
    check('ZD8-AC1 ... and the number saved is the number shown (2041187)', posted_no(p) == '2041187', posted_no(p))
    ctx.close()


# ------------------------------------------------------------------ ZD9
MISSING = """() => { const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const m = [...document.querySelectorAll('[data-testid="character-missing"]')].filter(vis);
    const links = m.length ? [...m[0].querySelectorAll('a')].filter(vis).map((a) => a.getAttribute('href')) : [];
    const steps = [...document.querySelectorAll('#pips button, [data-testid="step-progress"], #card .ans button')].filter(vis).length;
    const path = [...document.querySelectorAll('h2')].some((h) => vis(h) && /How should the System measure you/.test(h.textContent));
    return { n: m.length, text: m.length ? m[0].innerText.replace(/\\s+/g, ' ').trim() : '', links, steps, path }; }"""


def t_zd9(browser, base):
    ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd9', wait_card=False)
    V_wait(p, lambda: p.evaluate(MISSING)['n'] > 0, 5)
    st = p.evaluate(MISSING)
    check('ZD9-AC1 a 404 for the character: character-missing is drawn with "That character isn\'t in your list any more."',
          st['n'] == 1 and "That character isn't in your list any more." in norm(st['text']), st)
    check('ZD9-AC1 ... with links to /play/ and /builder/?new=1', '/play/' in st['links'] and '/builder/?new=1' in st['links'], st['links'])
    check('ZD9-AC1 ZDB12 ... and no builder steps', st['steps'] == 0 and not st['path'], st)
    ctx.close()
    ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd9-ok', answers=answers_for(CODES['rex']))
    p.wait_for_timeout(600)
    check('ZD9-AC1 a character that is there shows no character-missing', p.evaluate(MISSING)['n'] == 0)
    ctx.close()


# ------------------------------------------------------------------ ZD10
PIPS = """() => [...document.querySelectorAll('#pips [data-go]')].map((e) => ({ title: e.getAttribute('title') || '',
    aria: e.getAttribute('aria-label') || '' }))"""


def t_zd10(browser, base):
    cases = ((1, 'personality', [f'Question {i}' for i in range(1, 9)] + STAGES_H),
             (5, 'measures', [f'Measure {i}' for i in range(1, 11)] + STAGES_H),
             (4, 'animal', [f'Question {i}' for i in range(1, 9)] + STAGES_A))
    for path, label in ((TABLE, 'table'), (DEMO, 'demo')):
        for gid, kind, names in cases:
            ctx, p = open_page(browser, base, path, f'zd10-{label}-{kind}')
            seed_plain(p, gid, step=1)
            pips = p.evaluate(PIPS)
            want = names + ['Stats', 'Combat', 'Finish']
            check(f'ZD10-AC1 ZDB13 {label} builder, {kind} path: the dots\' titles are {", ".join(names[:2])} ... {", ".join(names[-4:])}, Stats, Combat, Finish',
                  [x['title'] for x in pips] == want, [x['title'] for x in pips])
            check(f'ZD10-AC1 ZDB13 {label} builder, {kind} path: each dot\'s aria-label starts with its name',
                  len(pips) == len(want) and all(x['aria'] == w or x['aria'].startswith(w + ',') for x, w in zip(pips, want)),
                  [x['aria'] for x in pips])
            ctx.close()


# ------------------------------------------------------------------ ZD11
FOCUS = """() => { const a = document.activeElement; const h = [...document.querySelectorAll('#card h2')].find((e) => e.getClientRects().length > 0);
    return { tag: a ? a.tagName : null, isH2: !!h && a === h, tabindex: a ? a.getAttribute('tabindex') : null,
             text: a ? a.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80) : '', ans: a && a.dataset ? (a.dataset.a ?? null) : null }; }"""


def t_zd11(browser, base):
    for vp in ((1200, 900), (390, 800)):
        tag = f'{vp[0]} px'
        ctx, p = open_page(browser, base, TABLE + '?new=1', f'zd11-{vp[0]}', vp)
        p.locator('#card [data-mode="who"]').first.click()
        p.wait_for_timeout(200)
        p.locator('#card .nav button[data-go]').last.focus()
        p.keyboard.press('Enter')
        p.wait_for_timeout(300)
        f = p.evaluate(FOCUS)
        check(f'ZD11-AC1 {tag}: after Next (Enter) focus is on the new step\'s <h2>', f['isH2'] and f['tabindex'] == '-1', f)
        on_h2 = f['isH2']
        p.keyboard.press('Tab')
        p.wait_for_timeout(150)
        f = p.evaluate(FOCUS)
        check(f'ZD11-AC1 {tag}: Tab from the <h2> reaches the first answer', on_h2 and f['ans'] == '0', f)
        h_before = h2(p)
        p.keyboard.press('Enter')
        p.wait_for_timeout(300)
        f = p.evaluate(FOCUS)
        check(f'ZD11-AC1 {tag}: pressing Enter on an answer moves focus to the next question\'s <h2>, not the body',
              f['isH2'] and f['tag'] != 'BODY' and h2(p) != h_before, (f, h_before, h2(p)))
        go(p, 6)
        f = p.evaluate(FOCUS)
        check(f'ZD11-AC1 {tag}: opening a step from its dot also puts focus on its <h2>', f['isH2'], f)
        ctx.close()


# ------------------------------------------------------------------ ZD12
def field_box(p, sel):
    return norm(p.evaluate("(s) => { const i = document.querySelector(s); const f = i && i.closest('.fld'); return f ? f.innerText : ''; }", sel))


def label_of(p, sel):
    return norm(p.evaluate("(s) => { const i = document.querySelector(s); const l = i && ((i.labels && i.labels[0]) || null); return l ? l.textContent : ''; }", sel))


def t_zd12(browser, base):
    for gid, kind in ((4, 'animal'), (1, 'human')):
        ctx, p = open_page(browser, base, TABLE, f'zd12-{kind}')
        seed_plain(p, gid, step=15)
        if not check(f'ZD12 setup: the {kind} last step is open', p.locator('#f-n').count() == 1, h2(p)):
            ctx.close()
            continue
        nm, pk, t = field_box(p, '#f-n'), label_of(p, '#f-pk'), card_text(p)
        if kind == 'animal':
            check('ZD12-AC1 ZDB14 animal: the name field reads "Name (you\'ll be Crawler <name>)"',
                  re.search(r"Name \(you'll be Crawler [^)]*\)", nm) and 'First name' not in nm, nm)
            check('ZD12-AC2 ZDB14 animal: "Pocket items" reads "Collar, tags or anything you carry"', pk == 'Collar, tags or anything you carry', pk)
            check('ZD12-AC4 animal: the baggage note drops "Playing yourself?"', 'Playing yourself?' not in t, t[:300])
        else:
            check('ZD12-AC5 human: the name field still reads "First name"', 'First name' in nm, nm)
            check('ZD12-AC5 human: "Pocket items" unchanged', pk == 'Pocket items', pk)
            check('ZD12-AC5 human: the baggage note keeps "Playing yourself?"', 'Playing yourself?' in t, t[:300])
        go(p, 14)
        if kind == 'animal':
            check('ZD12-AC3 animal: the Combat heading reads "How do you fight?"', h2(p) == 'How do you fight?', h2(p))
        else:
            check('ZD12-AC5 human: the Combat heading is unchanged', h2(p) == H2_COMBAT, h2(p))
        ctx.close()


# ------------------------------------------------------------------ ZD13
STATSHOW = """() => { const vis = (e) => !!e && e.getClientRects().length > 0;
    const mini = document.getElementById('mini'); const sh = document.getElementById('sheet');
    const rows = {}; for (const k of ['STR', 'INT', 'CON', 'DEX', 'CHA']) {
      const b = sh ? [...sh.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() === k) : null;
      rows[k] = b && b.parentElement ? b.parentElement.innerText.replace(/\\s+/g, ' ').trim() : null; }
    return { mini: mini && vis(mini) ? mini.innerText.replace(/\\s+/g, ' ').trim() : (mini ? mini.textContent.replace(/\\s+/g, ' ').trim() : ''),
             miniDrawn: vis(mini), sheet: sh ? sh.innerText.replace(/\\s+/g, ' ').trim() : '', rows }; }"""


def unknown(st):
    mini_ok = all(re.search(rf'\b{k}\s*\?', st['mini']) for k in ['STR', 'INT', 'CON', 'DEX', 'CHA']) and not re.search(r'(STR|INT|CON|DEX|CHA)\s*\d', st['mini'])
    rows_ok = all(r is not None and '?' in r and not re.search(r'[1-6]', r.replace(k, '')) for k, r in st['rows'].items())
    return mini_ok, rows_ok


def scores(st):
    return all(re.search(rf'{k}\s*[2-6](?![0-9])', st['mini']) for k in ['STR', 'INT', 'CON', 'DEX', 'CHA'])


def t_zd13(browser, base):
    for vp in ((1200, 900), (390, 800)):
        tag = f'{vp[0]} px'
        ctx, p = open_page(browser, base, TABLE + '?new=1', f'zd13-{vp[0]}', vp)
        st = p.evaluate(STATSHOW)
        mini_ok, rows_ok = unknown(st)
        check(f'ZD13-AC1 ZDB15 {tag}: before any answer the mini strip shows "?" for every stat', mini_ok, st['mini'])
        check(f'ZD13-AC1 ZDB15 {tag}: ... and the side panel\'s stat rows show "?"', rows_ok, st['rows'])
        check(f'ZD13-AC1 ZDB15 {tag}: ... with the line "Your answers set these."', 'Your answers set these.' in st['sheet'], st['sheet'][:200])
        start_who(p)
        answer(p, 0)
        mini_ok, _ = unknown(p.evaluate(STATSHOW))
        check(f'ZD13-AC1 ZDB15 {tag}: still "?" after an answer, before the Stats step', mini_ok, p.evaluate(STATSHOW)['mini'])
        go(p, 13)
        check(f'ZD13 setup {tag}: the Stats step is open', h2(p) == H2_STATS, h2(p))
        st = p.evaluate(STATSHOW)
        check(f'ZD13-AC1 ZDB15 {tag}: once the Stats step is reached the mini strip shows scores', scores(st), st['mini'])
        go(p, 0)
        st = p.evaluate(STATSHOW)
        check(f'ZD13-AC1 ZDB15 {tag}: ... and keeps showing them back on step 1', scores(st) and 'Your answers set these.' not in st['sheet'], st['mini'])
        ctx.close()
    ctx, p = open_page(browser, base, f'{TABLE}?character={CID}', 'zd13-saved', answers=answers_for(CODES['rex']))
    p.wait_for_timeout(600)
    st = p.evaluate(STATSHOW)
    check('ZD13-AC1 ZDB15 a saved character (?character=<id>) shows its scores', scores(st) and 'Your answers set these.' not in st['sheet'], st['mini'])
    ctx.close()


# ------------------------------------------------------------------ ZD14
def fwd(p):
    return norm(p.locator('#card .nav button[data-go]').last.inner_text())


def finish_box(p):
    return norm(p.evaluate("() => [...document.querySelectorAll('#card .warn')].filter((e) => e.getClientRects().length > 0).map((e) => e.innerText).join(' ')"))


def t_zd14(browser, base):
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd14')
    start_who(p)
    check('ZD14-AC1 an unanswered question: the forward button reads "Skip this one for now"', fwd(p) == 'Skip this one for now', fwd(p))
    for i, what in ((9, 'a life path stage with no background'), (14, 'the Combat step with no pick')):
        go(p, i)
        check(f'ZD14-AC1 {what}: the forward button reads "Skip this one for now"', fwd(p) == 'Skip this one for now', fwd(p))
    answer_at = 1
    go(p, answer_at)
    answer(p, 0)
    go(p, answer_at)
    check('ZD14-AC1 an answered question: the forward button reads "Next"', fwd(p) == 'Next', fwd(p))
    go_last(p)
    t = finish_box(p)
    check('ZD14-AC2 ZDB16 personality path: the finish list keeps "Answer question"', 'Answer question' in t, t)
    ctx.close()
    ctx, p = open_page(browser, base, TABLE + '?new=1', 'zd14-real')
    p.locator('#card [data-mode="real"]').first.click()
    p.wait_for_timeout(150)
    click_next(p)
    check('ZD14-AC1 an unanswered measure: the forward button reads "Skip this one for now"', fwd(p) == 'Skip this one for now', fwd(p))
    go_last(p)
    t = finish_box(p)
    check('ZD14-AC2 ZDB16 measures path: the finish list says "Answer measure ..."', re.search(r'Answer measures? 1\b', t), t)
    check('ZD14-AC2 ZDB16 ... and not "Answer question"', 'Answer question' not in t, t)
    check('ZD14-AC2 ... and backgrounds keep their stage names', all(s in t for s in STAGES_H), t)
    ctx.close()


def main():
    print(f'# test_zd_builder.py site {SITE}', flush=True)
    v8cov.reset()
    if not check('ZD builder/table.html and builder/index.html are built', os.path.isfile(SITE + '/builder/table.html')
                 and os.path.isfile(SITE + '/builder/index.html'), SITE):
        return finish()
    srv, base = serve.start(SITE, 0)
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            section('ZD1 new draft kept', t_zd1_new, browser, base)
            section('ZD1 cleared', t_zd1_cleared, browser, base)
            section('ZD1 leave prompt', t_zd1_prompt, browser, base)
            section('ZD1 edit kept', t_zd1_edit, browser, base)
            section('ZD2 jump', t_zd2_jump, browser, base)
            section('ZD2 open step', t_zd2_open, browser, base)
            section('ZD2 finish-goto', t_zd2_goto, browser, base)
            section('ZD2 heading', t_zd2_heading, browser, base)
            section('ZD3 ZD15 stats', t_zd3, browser, base)
            section('ZD5 switch', t_zd5, browser, base)
            section('ZD6 last step', t_zd6, browser, base)
            section('ZD7 name', t_zd7, browser, base)
            section('ZD8 number', t_zd8, browser, base)
            section('ZD9 missing', t_zd9, browser, base)
            section('ZD10 dots', t_zd10, browser, base)
            section('ZD11 focus', t_zd11, browser, base)
            section('ZD12 animal words', t_zd12, browser, base)
            section('ZD13 stats unknown', t_zd13, browser, base)
            section('ZD14 skip words', t_zd14, browser, base)
            browser.close()
    finally:
        srv.shutdown()
    check('ZD zero uncaught page or console errors', not ERRORS, '\n'.join(ERRORS[:20]))
    finish()


def finish():
    os.makedirs(REPORTS, exist_ok=True)
    with open(f'{REPORTS}/test_zd_builder.json', 'w') as f:
        json.dump({'suite': 'test_zd_builder', 'passed': passed, 'failed': failed}, f, indent=1)
    print(f'\n{len(passed)} passed, {len(failed)} failed', flush=True)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
