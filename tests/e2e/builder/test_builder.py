#!/usr/bin/env python3
"""Browser tests for the Crawler Intake builder (SPEC workstream A, O1, O2, N4, N8).

Usage: python3 tests/e2e/builder/test_builder.py [dist/builder.html]                 (file mode)
       python3 tests/e2e/builder/test_builder.py --base-url http://127.0.0.1:8790/builder/   (served mode, SPEC F1-AC7;
       start the server first: python3 tests/support/serve.py dist/site --port 8790)
Env:   DCC_SEED (default 20261208)  DCC_SWEEP_N (builds per combo and viewport, default 15)
Writes reports/test_builder.json ({"suite","passed","failed"}), PDFs and PNG renders in reports/pdf/.
Every check id starts with the AC id it covers. Exit code 1 if any check failed.
"""
import sys, os, re, json, base64, random, subprocess, time, traceback

# repository root from this file's own location (tests/e2e/<page>/), so any checkout path works
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.insert(0, ROOT + '/tests/support')
from common import setup, saved_count, wait_saved, inject_axe, served_checks, positional, mode_args, mode_label, SERVED, BASE_URL  # noqa: E402
import v8cov  # noqa: E402
import rules_gate  # noqa: E402
rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned before page scripts run
from playwright.sync_api import sync_playwright  # noqa: E402

ARGS = positional()
PAGE = os.path.abspath(ARGS[0]) if ARGS else ROOT + '/dist/builder.html'
URL = BASE_URL if SERVED else 'file://' + PAGE
SEED = int(os.environ.get('DCC_SEED', '20261208'))
SWEEP_N = int(os.environ.get('DCC_SWEEP_N', '15'))
REPORTS = ROOT + '/reports'
PDFDIR = REPORTS + '/pdf'
os.makedirs(PDFDIR, exist_ok=True)
GOLDEN = json.load(open(ROOT + '/tests/golden/builder_golden.json'))['crawlers']
GOLD = {c['id']: c for c in GOLDEN}
ST = ['STR', 'INT', 'CON', 'DEX', 'CHA']
SN = {'STR': 'Strength', 'INT': 'Intelligence', 'CON': 'Constitution', 'DEX': 'Dexterity', 'CHA': 'Charisma'}
WEAPONS = ['Axe', 'Bow', 'Club', 'Crossbow', 'Dagger', 'Handgun', 'Improvised Weapons', 'Javelin', 'Longsword', 'Polearm',
           'Quarterstaff', 'Shotgun', 'Shuriken', 'Slingshot', 'Warhammer']
VIEWPORTS = [(1200, 900), (390, 800)]
OLD_RULES_LINE = "Animal crawlers and the rolled-stats option aren't built in"

passed, failed, ERRORS = [], [], []


def check(cid, cond, detail=''):
    if cond:
        passed.append(cid)
        print('PASS', cid, flush=True)
    else:
        d = str(detail)
        failed.append({'id': cid, 'detail': d[:800]})
        print('FAIL', cid, '::', d[:300], flush=True)
    return bool(cond)


def section(cid, f, *a, **k):
    """Run a block of checks; if it crashes, record that as a failure and keep going."""
    try:
        return f(*a, **k)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        check(cid + ' ran to completion', False, f'{type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
        return None


def watch(page, tag):
    page.on('pageerror', lambda e: ERRORS.append(f'{tag} pageerror: {e}'))
    page.on('console', lambda m: (m.type == 'error' and 'net::' not in m.text) and ERRORS.append(f'{tag} console: {m.text}'))


def v1code(draft):
    """A DCC5 code exactly as the v1 page made them: 'DCC5.' + base64(UTF-8 JSON of pick(p))."""
    p = draft
    o = {'m': p['m'], 'an': p['an'], 'sp': p['sp'], 'sz': p['sz'], 'lp': p['lp'], 'n': p['n'], 'no': p['no'], 'pr': p['pr'],
         'ord': None, 'cb': {'k': p['cb']['k'], 'n': p['cb']['n'], 'st': p['cb']['st']},
         't': p['t'], 'l': p['l'], 'r': p['r'], 'cl': p['cl'], 'pk': p['pk'], 'od': p['od']}
    if p['m'] == 'real':
        o['ra'] = p['ra']
    else:
        o['a'] = p['a']
    return 'DCC5.' + base64.b64encode(json.dumps(o, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).decode()


# ------------------------------------------------------------------ page-side helpers
# Wraps html2canvas (loaded by the page from cdnjs, routed locally) so each PDF page element is inspected
# just before it is drawn: this is the PDF's source HTML (A6-AC2, A6-AC4).
INSPECT = r"""
window.__pdfPages=[];
(function(){
 function txt(x){return x?x.textContent.replace(/ /g,' ').trim():''}
 function inspect(el){
  const r={w:el.offsetWidth,h:el.offsetHeight,overflow:(el.scrollHeight>el.clientHeight+1)||(el.scrollWidth>el.clientWidth+1),text:el.innerText};
  r.fields=[...el.querySelectorAll('.l')].map(l=>[txt(l),txt(l.previousElementSibling)]);
  const ev=[...el.querySelectorAll('.r')].find(x=>/EVADE/i.test(txt(x.querySelector('.k'))));
  r.evade=ev?[...ev.querySelectorAll('.l')].map(l=>[txt(l),txt(l.previousElementSibling)]):null;
  r.stats=[...el.querySelectorAll('.sb')].map(b=>b.innerText.replace(/\s+/g,' ').trim());
  r.hb=[...el.querySelectorAll('.hb > div')].map(d=>(d.firstChild&&d.firstChild.nodeType===3?d.firstChild.textContent:d.textContent).trim());
  r.tables=[...el.querySelectorAll('table')].map(t=>({head:[...t.querySelectorAll('thead th')].map(txt),rows:[...((t.tBodies[0]||{rows:[]}).rows)].map(tr=>[...tr.cells].map(txt))}));
  r.cut=[...el.querySelectorAll('td,th,.fl,.hl div,.gr,.tip div')].filter(x=>x.scrollWidth>x.clientWidth+1||x.scrollHeight>x.clientHeight+1).map(x=>txt(x)).filter(Boolean);
  const P=el.getBoundingClientRect();
  r.clipped=[...el.querySelectorAll('*')].filter(x=>{const q=x.getBoundingClientRect();return q.width>0&&q.height>0&&(q.bottom>P.bottom+0.5||q.right>P.right+0.5||q.top<P.top-0.5||q.left<P.left-0.5)}).slice(0,10).map(x=>(x.className||x.tagName)+': '+txt(x).slice(0,40));
  const minfs=x=>Math.min(...[x,...x.querySelectorAll('*')].filter(y=>[...y.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())).map(y=>parseFloat(getComputedStyle(y).fontSize)).concat([999]));
  r.cells=[...el.querySelectorAll('table')].map(t=>[...((t.tBodies[0]||{rows:[]}).rows)].map(tr=>[...tr.cells].map(c=>({t:txt(c).replace(/\s+/g,' '),fs:minfs(c),ov:[c,...c.querySelectorAll('*')].some(y=>y.scrollWidth>y.clientWidth+1||y.scrollHeight>y.clientHeight+1)}))));
  r.tip=[...el.querySelectorAll('.tip > *')].map(c=>({t:txt(c).replace(/\s+/g,' '),fs:minfs(c)}));
  r.fonts=[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family.replace(/["']/g,''));
  return r;
 }
 let real;
 Object.defineProperty(window,'html2canvas',{configurable:true,
  get(){return real?function(el){try{window.__pdfPages.push(inspect(el))}catch(e){window.__pdfPages.push({error:String(e)})}return real.apply(this,arguments)}:undefined},
  set(v){real=v}});
})();
"""

READ_PREVIEW = r"""()=>{
 const pv=document.querySelector('#card .pv'); if(!pv) return null;
 const boxes={};
 pv.querySelectorAll('.pvs span').forEach(s=>{const sm=s.querySelector('small'),b=s.querySelector('b'),em=s.querySelector('em');
   if(sm&&b) boxes[sm.textContent.trim()]={b:b.textContent.replace(/\s+/g,' ').trim(),em:em?em.textContent.trim():''}});
 const tables=[...pv.querySelectorAll('table')].map(t=>[...((t.tBodies[0]||{rows:[]}).rows)].map(r=>[...r.cells].map((c,i)=>
   (i===0&&c.firstChild&&c.firstChild.nodeType===3?c.firstChild.textContent:c.textContent).replace(/\s+/g,' ').trim())));
 const u=document.querySelectorAll('#untr');
 return {text:pv.innerText,head:(pv.querySelector('.pvh')||pv).innerText,boxes,tables,untrCount:u.length,
   untr:u.length?u[0].textContent.replace(/\s+/g,' ').trim():null,untrInPv:!!pv.querySelector('#untr')};
}"""

READ_RULES = r"""()=>{
 try{
  const R=window.DCCRules, B=window.__dccBuilder;
  if(!R) return {error:'window.DCCRules is missing'};
  if(!B||typeof B.draft!=='function') return {error:'window.__dccBuilder.draft is missing'};
  const d=B.draft(), st=R.stats(d), sk=R.skills(d);
  return {stats:st, derived:R.derived(d), skills:sk.map(s=>s.n),
    attacks:sk.filter(s=>s.kind==='Attack'||s.sp).map(s=>Object.assign({n:s.n,rk:s.rk},R.attackLine(s,st))),
    note:R.UNTRAINED_NOTE, problems:R.problems(d)};
 }catch(e){return {error:String(e)}}
}"""


def nav_texts(p):
    return [t.strip() for t in p.locator('#card .nav button').all_inner_texts()]


def has_next(p):
    return 'Next' in nav_texts(p)


def click_next(p):
    p.locator('#card .nav button', has_text=re.compile(r'^\s*Next\s*$')).first.click()


def click_forward(p):
    """The forward nav button, whatever its label ('Next' or 'Skip for now')."""
    p.locator('#card .nav button').last.click()


def reset(p, fast=False):
    if fast:
        # From the Finish step, "Start over" (tap twice) clears the draft without reloading the page.
        r = p.locator('#card #restart')
        if r.count() and r.is_visible():
            r.click()
            r.click()
            if p.locator('#card [data-mode]').count() >= 2 and p.locator('#card [data-mode].sel').count() == 0:
                return
    try:
        p.evaluate('()=>{try{localStorage.clear()}catch(e){}}')
    except Exception:  # noqa: BLE001
        pass
    p.goto('about:blank')
    p.goto(URL)
    p.wait_for_selector('#card [data-mode]')


def steps_base(m):
    return 1 + (8 if m == 'who' else 10)  # index of the first life path stage


def pip(m, what):
    b = steps_base(m)
    return b + {'e0': 0, 'e1': 1, 'e2': 2, 'e3': 3, 'stats': 4, 'combat': 5, 'fin': 6}[what]


def start(p, m, an, sp='Cat', sz='Small'):
    p.click(f'#card [data-mode="{m}"]')
    p.click(f'#card [data-an="{1 if an else 0}"]')
    if an:
        p.fill('#f-sp', sp)
        p.click(f'#card [data-sz="{sz}"]')
    click_next(p)


def answer(p, m, vals):
    key = 'a' if m == 'who' else 'ra'
    for v in vals:
        p.click(f'#card [data-{key}="{v}"]')


def bg_button(p, b):
    return p.locator(f'#card .bgs [data-bg="{b}"]')


def do_stage(p, i, L):
    if L['b'] == -1:
        p.click('#card [data-bg="-1"]')
        p.fill(f'#cn{i}', L['cn'])
        for j, c in enumerate(L['cs']):
            p.fill(f'#card [data-cs="{i}.{j}"]', c['n'])
            if c['st']:
                sel = p.locator(f'#card [data-cst="{i}.{j}"]')
                if sel.count():
                    sel.select_option(c['st'])
    else:
        p.click(f'#card [data-bg="{L["b"]}"]')
        for n in L['pk']:
            p.click(f'#card [data-pk="{n}"]')


def do_combat_pick(p, cb):
    k = cb['k']
    if k == 'weapon':
        if cb.get('custom') or cb['n'] not in WEAPONS:
            p.click('#card [data-wp="__custom"]')
            p.fill('#cbn', cb['n'])
            p.select_option('#cbs', cb['st'])
        else:
            p.click(f'#card [data-wp="{cb["n"]}"]')
    elif k == 'spell':
        p.click(f'#card [data-sp="{cb["n"]}"]')
    else:
        p.click(f'#card [data-fs="{cb["n"]}"]')


def fill_finish(p, d):
    for f in ['n', 'no', 'pr', 't', 'l', 'r', 'cl', 'pk', 'od']:
        if d.get(f):
            p.fill(f'#f-{f}', d[f])


def read_clipboard_after(p, selector):
    p.evaluate("()=>navigator.clipboard.writeText('').catch(()=>{})")
    p.click(selector)
    t = ''
    for _ in range(40):
        try:
            t = p.evaluate('()=>navigator.clipboard.readText()')
        except Exception:  # noqa: BLE001
            t = ''
        if t:
            break
        time.sleep(0.1)
    if not t:
        fb = p.locator('#fallback')
        if fb.count() and fb.is_visible():
            t = fb.input_value()
    return t


def pdf_pages(path):
    try:
        from pypdf import PdfReader
    except ImportError:
        subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', '--break-system-packages', 'pypdf'], check=False)
        from pypdf import PdfReader
    r = PdfReader(path)
    return [(float(pg.mediabox.width), float(pg.mediabox.height)) for pg in r.pages]


def render_png(path):
    prefix = path[:-4]
    if subprocess.run(['which', 'pdftoppm'], capture_output=True).returncode == 0:
        subprocess.run(['pdftoppm', '-r', '72', '-png', path, prefix], check=False)
    else:
        try:
            import fitz  # PyMuPDF
            doc = fitz.open(path)
            for i, pg in enumerate(doc):
                pg.get_pixmap(dpi=72).save(f'{prefix}-{i + 1}.png')
        except ImportError:
            print('note: no pdftoppm or PyMuPDF; PNG renders skipped')


def save_pdf(p, n_before, name, msg_sel, timeout=120000):
    """Wait for a new saved file (downloads stub in file mode, a real download in served mode); write it to reports/pdf;
    return (path, pages)."""
    try:
        s = wait_saved(p, n_before, timeout=timeout)
    except Exception:  # noqa: BLE001
        return None, None, p.inner_text(msg_sel) if p.locator(msg_sel).count() else ''
    path = f'{PDFDIR}/{name}.pdf'
    open(path, 'wb').write(base64.b64decode(s['b64']))
    render_png(path)
    return path, pdf_pages(path), s['filename']


# ------------------------------------------------------------------ shared assertions
def attack_dmg_ok(ex, dmg):
    if ex['dmg'] is not None:
        return dmg == ex['dmg']
    return dmg.startswith(ex['dmgStartsWith']) and dmg.endswith(ex['dmgEndsWith'])


def check_untrained_text(cid, t):
    t = t or ''
    pats = [r'Disadvantage', r'stat mod', r'1 \+ STR', r'whatever the weapon', r'(?i)no die', r'Rank 1', r'2[- ]hour', r'Floors? 1[–-]2',
            r'(?i)spells', r'Passive']
    miss = [x for x in pats if not re.search(x, t)]
    return check(cid, not miss, f'missing {miss} in: {t[:200]}')


# Expected BOOK text for one crawler, from DCCRules (draft from the page, or decoded from a code)
BOOKEXP = r"""(code)=>{
 const R=window.DCCRules; const d=code?R.decode(code):window.__dccBuilder.draft(); const st=R.stats(d), sk=R.skills(d);
 const stat=s=>s.st==='—'?'None':(R.STATS.includes(s.st)?s.st+' +'+R.modOf(st[s.st]):s.st);
 return {note:R.UNTRAINED_NOTE,
  skills:sk.map(s=>({n:s.n,book:!!(s.bk||s.sp||s.n==='Heal'||s.src==='Everyone'),stat:stat(s),ck:s.ck})),
  attacks:sk.filter(s=>s.kind==='Attack'||s.sp).map(s=>{const a=R.attackLine(s,st);return {n:s.n,book:!!(s.bk||s.sp),dmg:a.dmg,rng:a.rng}})};
}"""
ELL = ('…', '...')
MIN_PDF_PX = 7


def norm(t):
    return re.sub(r'\s+', ' ', t or '').strip()


def check_book_cells(cid, pg, exp):
    """A6-AC2: every PDF cell holding book text holds all of it (no "…") at >= 7 px. "…" only in typed fields."""
    if not pg or not pg.get('cells'):
        return check(f'{cid}: PDF cells captured', False, pg and pg.get('error'))
    tabs = pg['cells']
    atk = next((t for t in tabs if t and len(t[0]) == 4), [])
    skl = next((t for t in tabs if t and len(t[0]) >= 5), [])
    bad = []

    def want(cell, text, what):
        if cell is None:
            bad.append(f'{what}: no cell')
        elif norm(text) not in cell['t'] or any(e in cell['t'] for e in ELL) or cell['fs'] < MIN_PDF_PX or cell.get('ov'):
            bad.append(f'{what}: {cell["t"]!r} at {cell["fs"]}px{" overflowing its cell" if cell.get("ov") else ""}, want {text!r}')
    for k, s in enumerate(exp['skills']):
        row = skl[k] if k < len(skl) else [None] * 4
        if s['book']:
            want(row[0], s['n'], f'skill {s["n"]} name')
        want(row[2], s['stat'], f'skill {s["n"]} stat')
        want(row[3], s['ck'], f'skill {s["n"]} check type')
    for k, a in enumerate(exp['attacks']):
        row = atk[k] if k < len(atk) else [None] * 4
        if a['book']:
            want(row[0], a['n'], f'attack {a["n"]} name')
        want(row[2], a['dmg'], f'attack {a["n"]} damage')
        want(row[3], a['rng'], f'attack {a["n"]} range')
    ut = next((c for c in pg.get('tip', []) if 'Untrained' in c['t']), None)
    want(ut, exp['note'], 'Untrained note')
    return check(f'{cid}: book text in every PDF cell is whole (no "…") at >= {MIN_PDF_PX} px', not bad, bad[:6])


def check_note_exact(cid, text, note):
    """A3-AC2: wherever the untrained note starts, the whole note follows, word for word."""
    t, n = norm(text), norm(note)
    head = n[:30]
    starts, full = t.count(head), t.count(n)
    return check(cid, bool(n) and starts >= 1 and starts == full, {'starts': starts, 'whole': full, 'note': n[:80]})


def check_pdf_page(tag, gold, pg, prev_atk):
    """A2/A3/A6/A7/O2 checks on the inspected source of one PDF page."""
    ex, gid = gold['expected'], gold['id']
    if not pg or pg.get('error'):
        check(f'A6-AC4 {tag} golden {gid}: PDF page source captured', False, pg)
        return
    fields = {}
    for k, v in pg['fields']:
        fields.setdefault(k, v)
    check(f'A2-AC1 {tag} golden {gid}: PDF Level field shows 1', fields.get('Level') == '1', fields.get('Level'))
    check(f'A3-AC1 {tag} golden {gid}: PDF footer has an Untrained cell', 'Untrained' in pg['text'], pg['text'][-300:])
    ev = dict(pg['evade'] or [])
    d = ex['derived']
    if d['dodge'] > 0:
        check(f'A7-AC1 {tag} golden {gid}: PDF Evade Buffs shows "{ex["pdfEvadeBuffs"]}"', ev.get('Buffs') == ex['pdfEvadeBuffs'], pg['evade'])
    check(f'A6-AC4 O2 {tag} golden {gid}: PDF Evade DEX field = DEX mod', ev.get('DEX') == str(d['dexMod']), pg['evade'])
    check(f'A6-AC4 O2 {tag} golden {gid}: PDF max mana = INT score', fields.get('Max (= INT)') == str(d['maxMana']), fields.get('Max (= INT)'))
    check(f'A6-AC4 O2 {tag} golden {gid}: PDF Health Bar is 10 slots of the slot value',
          pg['hb'] == [str(d['slotValue'])] * 10, pg['hb'])
    want_stats = [f'{t} {SN[t]} {ex["stats"][t]} / {ex["stats"][t]} +{ex["mods"][t]}' for t in ST]
    check(f'A6-AC4 O2 {tag} golden {gid}: PDF stats and mods', pg['stats'] == want_stats, pg['stats'])
    atk_t = next((t for t in pg['tables'] if t['head'] and t['head'][0] == 'Name' and any('Damage' in h for h in t['head'])), None)
    sk_t = next((t for t in pg['tables'] if any(h == 'Rank' for h in t['head'])), None)
    if atk_t:
        rows = [r for r in atk_t['rows'] if r and r[0]]
        check(f'A6-AC4 O2 {tag} golden {gid}: PDF attacks match the preview',
              [(r[0], r[2]) for r in rows] == [(a[0], a[2]) for a in prev_atk], (rows, prev_atk))
    else:
        check(f'A6-AC2 {tag} golden {gid}: PDF has an attacks table', False, [t['head'] for t in pg['tables']])
    if sk_t:
        rows = [r for r in sk_t['rows'] if r and r[0]]
        check(f'A6-AC4 O2 {tag} golden {gid}: PDF skills list matches', [r[0] for r in rows] == ex['skills'], [r[0] for r in rows])
        check(f'A6-AC2 {tag} golden {gid}: PDF skills table has room for 15 skills', len(sk_t['rows']) >= 15, len(sk_t['rows']))
    else:
        check(f'A6-AC2 {tag} golden {gid}: PDF has a skills table', False, [t['head'] for t in pg['tables']])
    check(f'A6-AC2 {tag} golden {gid}: PDF page content not cut off', not pg['clipped'] and not pg['cut'],
          {'outside_page': pg['clipped'][:6], 'cut': pg['cut'][:8]})
    fams = set(pg['fonts'])
    check(f'A6-AC2 {tag} golden {gid}: PDF fonts loaded (Bungee, Barlow, Barlow Condensed)',
          {'Bungee', 'Barlow', 'Barlow Condensed'} <= fams, sorted(fams))


def check_pdf_file(tag, label, path, pages, n_expected):
    if not path:
        check(f'A6-AC1 {tag} {label}: PDF saved', False, pages)
        return
    check(f'A6-AC1 {tag} {label}: PDF has {n_expected} page(s)', pages is not None and len(pages) == n_expected,
          f'{len(pages) if pages else None} pages')
    if pages:
        ok = all(w <= 595.28 + 0.5 and h <= 792 + 0.5 for w, h in pages)
        check(f'A6-AC2 {tag} {label}: page size fits both A4 and Letter', ok, pages[:2])


# ------------------------------------------------------------------ golden builds
def build_golden(p, gold, tag, hooks=None, quiet=False):
    hooks = hooks or {}
    d = gold['draft']
    gid = gold['id']
    reset(p)
    start(p, d['m'], d['an'], d.get('sp') or 'Cat', d.get('sz') or 'Small')
    vals = d['a'] if d['m'] == 'who' else d['ra']
    if d['an']:
        # spec Y: the builder now asks an animal the animal sets. Golden drafts carry no aq, so their answers are to
        # the human sets: give the same stat on each animal question or measure, keeping the golden stats.
        vals = p.evaluate(
            '''([m, vals]) => { const R = window.DCCRules;
              if (m === 'who') return vals.map((x, i) => x < 0 ? x : R.ANIMAL_QUESTIONS[i].a.findIndex((y) => y[1] === R.QUESTIONS[i].a[x][1]));
              return vals; }''', [d['m'], vals])
    answer(p, d['m'], vals)
    no_next = []
    for i, L in enumerate(d['lp']):
        if f'stage{i}' in hooks:
            hooks[f'stage{i}'](p)
        do_stage(p, i, L)
        if L['b'] == -1:
            click_forward(p)
        else:
            if not has_next(p):
                no_next.append((i, nav_texts(p)))
            click_forward(p)
    if not quiet:
        check(f'A1-AC2 {tag} golden {gid}: Next shows after two picks on every book background', not no_next, no_next)
    if 'stats' in hooks:
        hooks['stats'](p)
    click_forward(p)  # stats
    p.click(f'#card [data-cb="{d["cb"]["k"]}"]') if 'combat' not in hooks else hooks['combat'](p)
    do_combat_pick(p, d['cb'])
    click_forward(p)
    fill_finish(p, d)


def verify_finish(p, gold, tag, pdf=False):
    ex, gid = gold['expected'], gold['id']
    d = ex['derived']
    warn = p.locator('#card .warn')
    check(f'O1 {tag} golden {gid}: Finish step has no warning', warn.count() == 0, warn.all_inner_texts())
    check(f'O1 {tag} golden {gid}: sheet shows 11 of 11 skills', '11 of 11' in p.inner_text('#sheet'))
    pv = p.evaluate(READ_PREVIEW)
    if not check(f'O2 {tag} golden {gid}: preview present', pv is not None):
        return None
    check(f'A2-AC1 {tag} golden {gid}: preview header shows Level 1', 'Level 1' in pv['head'], pv['head'])
    check(f'A3-AC1 {tag} golden {gid}: preview has one #untr note', pv['untrCount'] == 1 and pv['untrInPv'], pv['untrCount'])
    check_untrained_text(f'A3-AC2 {tag} golden {gid}: preview untrained note wording', pv['untr'])
    B = pv['boxes']
    check(f'A7-AC1 {tag} golden {gid}: preview Evade shows "{ex["previewEvade"]}"', B.get('Evade', {}).get('b') == ex['previewEvade'], B.get('Evade'))
    bad = []
    for t in ST:
        s = ex['stats'][t]
        box = B.get(SN[t], {})
        if box.get('b') != f'{s} / {s}' or f'+{ex["mods"][t]}' not in box.get('em', ''):
            bad.append((t, box))
    check(f'O2 {tag} golden {gid}: preview stats and mods', not bad, bad)
    check(f'O2 {tag} golden {gid}: preview Health bar 10 x {d["slotValue"]}', f'10 × {d["slotValue"]}' in B.get('Health bar', {}).get('b', ''), B.get('Health bar'))
    check(f'O2 {tag} golden {gid}: preview Mana {d["maxMana"]} / {d["maxMana"]}', B.get('Mana', {}).get('b') == f'{d["maxMana"]} / {d["maxMana"]}', B.get('Mana'))
    check(f'O2 {tag} golden {gid}: preview AI Favor and size', B.get('AI Favor · Size', {}).get('b') == f'{d["aiFavor"]} · {d["size"]}', B.get('AI Favor · Size'))
    atk_rows = pv['tables'][0] if pv['tables'] else []
    sk_rows = pv['tables'][1] if len(pv['tables']) > 1 else []
    exp_atk = ex['attacks']
    atk_ok = [r[0] for r in atk_rows] == [a['n'] for a in exp_atk] and all(
        r[1] == a['hit'].replace('d20 + ', '') and attack_dmg_ok(a, r[2]) for r, a in zip(atk_rows, exp_atk))
    check(f'O2 {tag} golden {gid}: preview attack lines match the hand-computed values', atk_ok, atk_rows)
    check(f'O2 {tag} golden {gid}: preview lists the 11 expected skills', [r[0] for r in sk_rows] == ex['skills'], [r[0] for r in sk_rows])

    # A8-AC2: the rules module and the preview agree, and both agree with the hand-computed values
    rs = p.evaluate(READ_RULES)
    if check(f'A8-AC1 {tag} golden {gid}: window.DCCRules and __dccBuilder.draft available', 'error' not in rs, rs.get('error')):
        rd = rs['derived']
        diff = {k: (rd.get(k), v) for k, v in d.items() if rd.get(k) != v}
        check(f'A8-AC2 {tag} golden {gid}: DCCRules.derived(draft) equals golden values', not diff, diff)
        check(f'A8-AC2 {tag} golden {gid}: DCCRules.stats(draft) equals golden stats', rs['stats'] == ex['stats'], rs['stats'])
        check(f'A8-AC2 {tag} golden {gid}: DCCRules.skills(draft) equals preview skills', rs['skills'] == [r[0] for r in sk_rows] and len(rs['skills']) == 11, rs['skills'])
        ev = f'd20 +{rd.get("dexMod")}' + (f' +{rd.get("dodge")} Dodge' if rd.get('dodge') else '')
        pv_match = (B.get('Evade', {}).get('b') == ev and f'10 × {rd.get("slotValue")}' in B.get('Health bar', {}).get('b', '')
                    and B.get('Mana', {}).get('b') == f'{rd.get("maxMana")} / {rd.get("maxMana")}'
                    and B.get('AI Favor · Size', {}).get('b', '').startswith(f'{rd.get("aiFavor")} ·'))
        check(f'A8-AC2 {tag} golden {gid}: preview shows the DCCRules.derived numbers', pv_match, (rd, B))
        a_match = [(a['n'], f'{a["rk"]} + {a["hit"].split(" + ")[-1]}', a['dmg']) for a in rs['attacks']] == [(r[0], r[1], r[2]) for r in atk_rows]
        check(f'A6-AC4 O2 {tag} golden {gid}: preview attacks equal DCCRules.attackLine', a_match, (rs['attacks'], atk_rows))
        check(f'A3-AC1 {tag} golden {gid}: #untr holds DCCRules.UNTRAINED_NOTE',
              re.sub(r'\s+', ' ', (rs.get('note') or '')).strip() == (pv['untr'] or ''), (rs.get('note'), pv['untr']))

    # Text sheet (Copy character sheet)
    txt = read_clipboard_after(p, '#cpSheet')
    lines = txt.split('\n')
    check(f'A2-AC1 {tag} golden {gid}: text sheet line starts "Level: 1 "', any(x.startswith('Level: 1 ') for x in lines),
          [x for x in lines if x.startswith('Level')] or txt[:120])
    check(f'A7-AC1 {tag} golden {gid}: text sheet Evade line', ex['textEvade'] in lines, [x for x in lines if 'Evade' in x])
    last = [x for x in lines if x.strip()][-1] if txt.strip() else ''
    check(f'A3-AC1 {tag} golden {gid}: text sheet ends with "Untrained skills: " line', last.startswith('Untrained skills: '), last[:120])
    check_untrained_text(f'A3-AC2 {tag} golden {gid}: text sheet untrained wording', last)
    if 'error' not in rs:
        check(f'A3-AC2 {tag} golden {gid}: text sheet line is "Untrained skills: " + UNTRAINED_NOTE word for word',
              norm(last) == norm('Untrained skills: ' + (rs.get('note') or '')), (last[:120], (rs.get('note') or '')[:80]))
        check_note_exact(f'A3-AC2 {tag} golden {gid}: preview untrained note is word for word UNTRAINED_NOTE', pv['text'], rs.get('note'))
    ts_ok = (f'Health bar: 10 slots of {d["slotValue"]} ({d["health"]} total)' in txt and f'Max Mana: {d["maxMana"]} ' in txt
             and all(f'  {r[0]} | d20 + {r[1]} | {r[2]} |' in txt for r in atk_rows))
    check(f'O2 {tag} golden {gid}: text sheet health, mana and attack lines match the preview', ts_ok, txt[:600])
    code = read_clipboard_after(p, '#cpCode')
    check(f'A5-AC2 {tag} golden {gid}: party code starts DCC5.', code.startswith('DCC5.'), code[:20])

    if pdf:
        n_saved = saved_count(p)
        n_pages = p.evaluate('window.__pdfPages.length')
        p.click('#dlSheet')
        path, pages, fn = save_pdf(p, n_saved, f'golden{gid}-{tag.strip("[]")}', '#imsg')
        check_pdf_file(tag, f'golden {gid} single sheet', path, pages if path else fn, 1)
        new = p.evaluate('window.__pdfPages').__getitem__(slice(n_pages, None))
        check(f'A6-AC1 {tag} golden {gid}: one page drawn for one crawler', len(new) == 1, len(new))
        json.dump(new, open(f'{PDFDIR}/golden{gid}-{tag.strip("[]")}-source.json', 'w'), indent=1)
        if new:
            check_pdf_page(tag, gold, new[0], atk_rows)
            exp = p.evaluate(BOOKEXP, None)
            check_book_cells(f'A6-AC2 {tag} golden {gid}', new[0], exp)
            check_note_exact(f'A3-AC2 {tag} golden {gid}: PDF untrained note is word for word UNTRAINED_NOTE', new[0]['text'], exp['note'])
    return code


# ------------------------------------------------------------------ directed scenarios
def run_goldens(b, vp, pdf):
    tag = f'[{vp[0]}]'
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, permissions=['clipboard-read', 'clipboard-write'])
    setup(ctx)
    ctx.add_init_script(INSPECT)
    p = ctx.new_page()
    p.set_default_timeout(8000)
    watch(p, f'goldens{tag}')
    codes = {}

    # Golden 1 (+ N4 hostile name)
    def g1():
        build_golden(p, GOLD[1], tag)
        codes[1] = verify_finish(p, GOLD[1], tag, pdf=pdf)
        p.fill('#f-n', 'Dana <b>x</b>')
        bad = p.evaluate("()=>[...document.querySelectorAll('#card .pv b, #sheet b, #sheet h3 *')].some(e=>e.tagName==='B'&&e.textContent==='x')")
        shown = '<b>x</b>' in p.inner_text('#card .pv')
        check(f'N4 {tag}: typed HTML in the name is shown as text, not markup', not bad and shown, {'b_element': bad, 'literal_shown': shown})
        p.fill('#f-n', GOLD[1]['draft']['n'])
    section(f'O1 {tag} golden 1', g1)

    def g2():
        build_golden(p, GOLD[2], tag)
        codes[2] = verify_finish(p, GOLD[2], tag, pdf=pdf)
    section(f'O1 {tag} golden 2', g2)

    # Golden 3: custom backgrounds and weapon; Handgun from Military is disabled (A4-AC2 general rule)
    def g3_combat(p):
        p.click('#card [data-cb="weapon"]')
        hg = p.locator('#card [data-wp="Handgun"]')
        check(f'A4-AC2 {tag}: Handgun disabled after Military gave Handgun', hg.is_disabled())
        check(f'A4-AC2 {tag}: Handgun says "already have this"', 'already have this' in hg.inner_text(), hg.inner_text())
        check(f'A4-AC2 {tag}: Warhammer (not held) stays enabled', p.locator('#card [data-wp="Warhammer"]').is_enabled())

    def g3():
        build_golden(p, GOLD[3], tag, {'combat': g3_combat})
        codes[3] = verify_finish(p, GOLD[3], tag, pdf=pdf)
    section(f'O1 {tag} golden 3', g3)

    # Golden 4: animal; Back Claw from Stray; Magic only at INT 4+
    def g4_combat(p):
        cbs = p.locator('#card [data-cb]')
        kinds = [cbs.nth(i).get_attribute('data-cb') for i in range(cbs.count())]
        check(f'A4-AC1 {tag}: animal combat options are exactly Tooth and claw + Magic', kinds == ['nat', 'spell'], kinds)
        check(f'A4-AC1 {tag}: option labels', 'Tooth and claw' in p.inner_text('#card [data-cb="nat"]') and 'Magic' in p.inner_text('#card [data-cb="spell"]'))
        check(f'A4-AC1 {tag}: Magic disabled at Intelligence 3', p.locator('#card [data-cb="spell"]').is_disabled())
        m = GOLD[4]['draft']['m']
        p.dispatch_event(f'#pips [data-go="{pip(m, "stats")}"]', 'click')
        rows = p.locator('#card .orow b').all_inner_texts()
        i = rows.index('Intelligence')
        p.click(f'#card [data-up="{i}"]')
        p.dispatch_event(f'#pips [data-go="{pip(m, "combat")}"]', 'click')
        check(f'A4-AC1 {tag}: Magic enabled once Intelligence is 4', p.locator('#card [data-cb="spell"]').is_enabled())
        p.dispatch_event(f'#pips [data-go="{pip(m, "stats")}"]', 'click')
        p.click(f'#card [data-dn="{i - 1}"]')
        p.dispatch_event(f'#pips [data-go="{pip(m, "combat")}"]', 'click')
        check(f'A4-AC1 {tag}: Magic disabled again at Intelligence 3', p.locator('#card [data-cb="spell"]').is_disabled())
        p.click('#card [data-cb="nat"]')
        fs = p.locator('#card [data-fs]')
        names = [fs.nth(i).get_attribute('data-fs') for i in range(fs.count())]
        check(f'A4-AC1 {tag}: natural weapons are Bite and Back Claw', sorted(names) == ['Back Claw', 'Bite'], names)
        bc = p.locator('#card [data-fs="Back Claw"]')
        check(f'A4-AC2 {tag}: Back Claw disabled when taken from Stray', bc.is_disabled())
        check(f'A4-AC2 {tag}: Back Claw shows the reason "already have this"', 'already have this' in bc.inner_text(), bc.inner_text())
        check(f'A4-AC2 {tag}: Bite stays enabled', p.locator('#card [data-fs="Bite"]').is_enabled())
        card = p.inner_text('#card')
        check(f'A4-AC3/ZB3-AC1 {tag}: natural weapon note says "DM ruling"', 'DM ruling' in card and 'check this with your DM' not in card,
              [x for x in card.split('\n') if 'DM' in x or 'GM' in x])

    def g4():
        build_golden(p, GOLD[4], tag, {'combat': g4_combat})
        codes[4] = verify_finish(p, GOLD[4], tag, pdf=pdf)
    section(f'O1 {tag} golden 4', g4)

    # Golden 5: dead-end Career and Hobby backgrounds, roll, then back-edit clash
    g5 = GOLD[5]
    de = g5['deadEnds']

    def dead_checks(p, stage_name, dead, open_):
        for x in dead:
            el = bg_button(p, x['b'])
            want = 'Not available: you already have ' + ' and '.join(x['clash'])
            check(f'A1-AC1 {tag}: {stage_name} "{x["name"]}" disabled', el.is_disabled())
            check(f'A1-AC1 {tag}: {stage_name} "{x["name"]}" names the clash', want in el.inner_text(), el.inner_text())
        for x in open_:
            check(f'A1-AC2 {tag}: {stage_name} "{x["name"]}" (one clash) stays selectable', bg_button(p, x['b']).is_enabled())

    def g5_career(p):
        dead_checks(p, 'Career', de['career_dead'], de['career_open_with_one_clash'])
        deadset = set(p.locator('#card .bgs [data-bg][disabled]').evaluate_all('els=>els.map(e=>e.dataset.bg)')) | {str(x['b']) for x in de['career_dead']}
        bad = []
        for k in range(60):
            p.click('#card [data-roll]')
            sel = p.locator('#card .bgs [data-bg].sel')
            if sel.count() == 0:
                bad.append((k, 'nothing selected', p.locator('#card .note').all_inner_texts()))
                continue
            bsel = sel.first.get_attribute('data-bg')
            if bsel in deadset or sel.first.is_disabled():
                bad.append((k, bsel))
        check(f'A1-AC4 {tag}: 60 rolls never select a dead-end background', not bad, bad[:5])
        mm = de['career_open_with_one_clash'][0]
        p.click(f'#card [data-bg="{mm["b"]}"]')
        dec = p.locator('#card [data-pk="Deception"]')
        check(f'A1-AC1 {tag}: Deception (held) is disabled inside Middle Manager', dec.is_disabled())
        check(f'A1-AC1 {tag}: Deception says "you already have this"', 'you already have this' in dec.inner_text(), dec.inner_text())

    def g5_hobby(p):
        dead_checks(p, 'Hobby', de['hobby_dead'], [])

    def run_g5():
        build_golden(p, g5, tag, {'stage2': g5_career, 'stage3': g5_hobby})
        codes[5] = verify_finish(p, g5, tag, pdf=pdf)
        m = g5['draft']['m']
        # A1-AC1: the combat pick (Pugilism) counts; Childhood Problem Child and Gymnast are now dead ends
        p.dispatch_event(f'#pips [data-go="{pip(m, "e0")}"]', 'click')
        dead_checks(p, 'Childhood (after combat pick)', de['childhood_dead_after_combat'], [])
        check(f'A1-AC1 {tag}: the selected background (Military Brat) is not disabled', bg_button(p, 4).is_enabled())
        # A1-AC3: change Childhood to an own background that also has Perception (Hobby picked Perception)
        do_stage(p, 0, {'b': -1, 'cn': 'Scout', 'cs': [{'n': 'Perception', 'st': ''}, {'n': 'Knots', 'st': 'DEX'}]})
        e3 = p.locator(f'#pips [data-go="{pip(m, "e3")}"]')
        cls = e3.get_attribute('class') or ''
        aria = e3.get_attribute('aria-label') or ''
        check(f'A1-AC3 {tag}: later stage pip gets class "bad"', 'bad' in cls.split(), cls)
        check(f'A1-AC3 {tag}: later stage pip aria-label ends ", needs attention"', aria.endswith(', needs attention'), aria)
        for other in ['e1', 'e2']:
            c2 = p.locator(f'#pips [data-go="{pip(m, other)}"]').get_attribute('class') or ''
            check(f'A1-AC3 {tag}: untouched stage {other} pip not flagged', 'bad' not in c2.split(), c2)
        p.dispatch_event(f'#pips [data-go="{pip(m, "e3")}"]', 'click')
        check(f'A1-AC3 {tag}: later stage card shows one .warn', p.locator('#card .warn').count() == 1, p.locator('#card .warn').all_inner_texts())
        p.dispatch_event(f'#pips [data-go="{pip(m, "fin")}"]', 'click')
        w = ' '.join(p.locator('#card .warn').all_inner_texts())
        check(f'A1-AC3 {tag}: Finish lists the clash ("No double dipping")', 'No double dipping' in w, w)
    section(f'O1 {tag} golden 5', run_g5)

    # Party tab, rules tab
    def party():
        p.click('#t-party')
        check(f'A5-AC2 {tag}: party code box placeholder starts DCC5.', (p.get_attribute('#paste', 'placeholder') or '').startswith('DCC5.'),
              p.get_attribute('#paste', 'placeholder'))
        ui_codes = [codes[k] for k in sorted(codes) if codes.get(k)]
        p.click('#clearParty')
        p.fill('#paste', '\n'.join(ui_codes))
        p.click('#addCode')
        rows = p.locator('#pbody table.stack').first.locator('tbody tr')
        check(f'A2-AC1 {tag}: party table has every crawler', rows.count() == len(ui_codes), (rows.count(), p.inner_text('#pmsg')))
        tags = [rows.nth(i).locator('td').first.locator('.tag').inner_text() for i in range(rows.count())]
        check(f'A2-AC1 {tag}: party table tag line shows Level 1 for every crawler', tags and all('Level 1' in t for t in tags), tags)
        # v1-format codes still import (DCC5 codes unchanged), hostile name escaped (N4)
        p.click('#clearParty')
        hostile = json.loads(json.dumps(GOLD[1]['draft']))
        hostile['n'] = 'Dana <b>x</b>'
        p.fill('#paste', '\n'.join([v1code(GOLD[k]['draft']) for k in sorted(GOLD)] + [v1code(hostile)]))
        p.click('#addCode')
        msg = p.inner_text('#pmsg')
        check(f'A8-AC2 {tag}: codes made the v1 way import (6 crawlers)', 'Added 6' in msg, msg)
        bad = p.evaluate("()=>[...document.querySelectorAll('#pbody b')].some(e=>e.textContent==='x')")
        check(f'N4 {tag}: hostile name in an imported code is escaped in the party view', not bad and '<b>x</b>' in p.inner_text('#pbody'))
        if pdf:
            p.click('#clearParty')
            p.fill('#paste', '\n'.join(v1code(GOLD[k]['draft']) for k in sorted(GOLD)))
            p.click('#addCode')
            n = p.locator('#pbody table.stack').first.locator('tbody tr').count()
            n_saved = saved_count(p)
            n_pages = p.evaluate('window.__pdfPages.length')
            p.click('#dlAll')
            path, pages, fn = save_pdf(p, n_saved, f'party-{tag.strip("[]")}', '#pmsg', timeout=180000)
            check_pdf_file(tag, f'party of {n}', path, pages if path else fn, n)
            new = p.evaluate('window.__pdfPages')[n_pages:]
            json.dump(new, open(f'{PDFDIR}/party-{tag.strip("[]")}-source.json', 'w'), indent=1)
            check(f'A6-AC1 {tag}: party PDF draws one page per crawler', len(new) == n == len(GOLD), (len(new), n))
            for k, pg in zip(sorted(GOLD), new):
                gx = GOLD[k]
                exp_rows = [(a['n'], a['hit'].replace('d20 + ', ''), a['dmg']) for a in gx['expected']['attacks']]
                # spell damage is an open question: take it from the page itself for the comparison
                atk_t = next((t for t in pg.get('tables', []) if t['head'] and t['head'][0] == 'Name' and any('Damage' in h for h in t['head'])), {'rows': []})
                pdf_rows = [r for r in atk_t['rows'] if r and r[0]]
                exp_rows = [(n_, h, dm if dm is not None else next((r[2] for r in pdf_rows if r[0] == n_), '')) for n_, h, dm in exp_rows]
                check_pdf_page(f'{tag} party', gx, pg, exp_rows)
                check_book_cells(f'A6-AC2 {tag} party golden {k}', pg, p.evaluate(BOOKEXP, v1code(gx['draft'])))
            if vp[0] == 1200:
                xb = scenario(1, 'xbow', lp={0: {'b': 2, 'pk': ['Escape Artist', 'Running'], 'cn': '', 'cs': [{'n': '', 'st': ''}, {'n': '', 'st': ''}]}},
                              cb={'k': 'weapon', 'n': 'Crossbow', 'st': 'DEX'}, n='Bolt')['draft']
                three = [v1code(xb), v1code(GOLD[3]['draft']), v1code(GOLD[5]['draft'])]
                p.click('#clearParty')
                p.fill('#paste', '\n'.join(three))
                p.click('#addCode')
                n_saved = saved_count(p)
                n_pages = p.evaluate('window.__pdfPages.length')
                p.click('#dlAll')
                path, pages, fn = save_pdf(p, n_saved, f'party3-{tag.strip("[]")}', '#pmsg', timeout=120000)
                check_pdf_file(tag, 'party of 3 (Crossbow, Escape Artist, Throwing, Aiming)', path, pages if path else fn, 3)
                new3 = p.evaluate('window.__pdfPages')[n_pages:]
                json.dump(new3, open(f'{PDFDIR}/party3-{tag.strip("[]")}-source.json', 'w'), indent=1)
                for who, code, pg in zip(['Crossbow crawler', 'golden 3', 'golden 5'], three, new3):
                    check_book_cells(f'A6-AC2 {tag} party of 3, {who}', pg, p.evaluate(BOOKEXP, code))
        p.click('#t-rules')
        rules = p.inner_text('#v-rules')
        check(f'A5-AC1 {tag}: GM rules tab no longer says animals aren\'t built in', OLD_RULES_LINE not in rules)
        note = p.evaluate('()=>window.DCCRules&&window.DCCRules.UNTRAINED_NOTE')
        if note and norm(note)[:30] in norm(rules):
            check_note_exact(f'A3-AC2 {tag}: rules tab untrained note is word for word UNTRAINED_NOTE', rules, note)
        p.click('#t-intake')
    section(f'A2-AC1 {tag} party and rules tabs', party)

    def a8_ac1():
        has = p.evaluate("""()=>{const R=window.DCCRules;if(!R)return 'missing';
          const need=['modOf','rankDie','stats','skills','derived','attackLine','problems','encode','decode','heldOutside','clash','deadEnd','stageWarning','dodgeRank'];
          const miss=need.filter(f=>typeof R[f]!=='function');return miss.length?'missing '+miss.join(','):'ok'}""")
        check(f'A8-AC1 {tag}: page exposes window.DCCRules with the contract functions', has == 'ok', has)
    section(f'A8-AC1 {tag}', a8_ac1)
    ctx.close()


# ------------------------------------------------------------------ N4 hostile input, R-A3, R-A4 (fix round 1)
def P(code):
    """A hostile string (<= 40 chars, the cap on custom names) that appends ',code' to window.__x if parsed as HTML."""
    return f"<img src=x onerror=__x+=',{code}'>"


HOSTILE_INIT = "window.__x='';"
HOSTILE_STATE = """()=>({x:window.__x,imgs:document.querySelectorAll('img[src="x"]').length,
  els:[...document.querySelectorAll('img')].length})"""


def own(cn, a, b, sta='DEX', stb='DEX'):
    return {'b': -1, 'pk': [], 'cn': cn, 'cs': [{'n': a, 'st': sta}, {'n': b, 'st': stb}]}


def scenario(base_id, label, **changes):
    d = json.loads(json.dumps(GOLD[base_id]['draft']))
    lp = changes.pop('lp', {})
    for i, L in lp.items():
        d['lp'][i] = L
    d.update(changes)
    return {'id': label, 'draft': d}


def hostile_ok(p, cid, where):
    st = p.evaluate(HOSTILE_STATE)
    fields = [x for x in str(st['x'] if st['x'] is not None else '').split(',') if x]
    return check(f'{cid}: nothing typed ran or became an element ({where})', st['x'] == '' and st['imgs'] == 0,
                 {'fields_that_ran': fields, 'img[src=x]': st['imgs']})


def visit_all_pips(p):
    n = p.locator('#pips [data-go]').count()
    for k in range(n):
        el = p.locator('#pips [data-go]').nth(k)
        if el.is_visible():
            el.click()
        elif not p.locator('#pips').is_visible():  # ZB5-AC4: under 600 px the dots are hidden behind step-progress
            el.dispatch_event('click')
    p.locator('#pips [data-go]').last.dispatch_event('click')  # back to Finish


def run_hostile(b, vp, full):
    """N4: hostile strings in every free-text field; nothing may run or turn into markup anywhere."""
    tag = f'[{vp[0]}]'
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, permissions=['clipboard-read', 'clipboard-write'])
    setup(ctx)
    ctx.add_init_script(INSPECT)
    ctx.add_init_script(HOSTILE_INIT)
    p = ctx.new_page()
    p.set_default_timeout(8000)
    watch(p, f'hostile{tag}')
    # ZB5-AC5: the Crawler number takes digits only, so it is no longer a free text field here
    finish = {f: P(f) for f in ['n', 'pr', 't', 'l', 'r', 'cl', 'pk', 'od']}
    finish['no'] = '600000'

    # H1 (R-A1 shape): own backgrounds whose skill repeats in another stage, so Finish lists clash messages with the names
    def h1():
        sc = scenario(1, 'N4-H1', lp={0: own(P('cn0'), P('c00'), P('c01')), 1: own(P('cn1'), P('c00'), 'Knots')},
                      cb={'k': 'weapon', 'n': P('wp'), 'st': 'STR', 'custom': 1}, **finish)
        build_golden(p, sc, tag, quiet=True)
        cid = f'N4 {tag} H1 clashing own skills'
        hostile_ok(p, cid, 'Finish step, preview, side sheet')
        check(f'{cid}: Finish lists the clash', p.locator('#card .warn').count() >= 1)
        check(f'{cid}: the clash message shows the typed name as text', '<img src=x' in ' '.join(p.locator('#card .warn').all_inner_texts()),
              p.locator('#card .warn').all_inner_texts())
        visit_all_pips(p)
        hostile_ok(p, cid, 'every step visited')
    section(f'N4 {tag} H1', h1)

    # H3: the review's exact repro (R-A1): both own skills the same markup
    def h3():
        hs = '<img src=x onerror=window.__x=1>'
        sc = scenario(1, 'N4-H3', lp={0: own('Band', hs, hs)})
        build_golden(p, sc, tag, quiet=True)
        cid = f'N4 {tag} H3 R-A1 repro (two own skills both "<img src=x onerror=window.__x=1>")'
        hostile_ok(p, cid, 'Finish step')
        check(f'{cid}: no <img> inside the Finish warning', p.locator('#card .warn img').count() == 0)
    section(f'N4 {tag} H3', h3)

    # H2: clean human build with hostile strings everywhere; text sheet, PDF, Save crawler, party tab
    def h2():
        sc = scenario(1, 'N4-H2', lp={0: own(P('cn0'), P('c00'), P('c01'))},
                      cb={'k': 'weapon', 'n': P('wp'), 'st': 'STR', 'custom': 1}, **finish)
        build_golden(p, sc, tag, quiet=True)
        cid = f'N4 {tag} H2 every human text field'
        check(f'{cid}: the build is clean (no warning)', p.locator('#card .warn').count() == 0, p.locator('#card .warn').all_inner_texts())
        hostile_ok(p, cid, 'Finish step, preview, side sheet')
        txt = read_clipboard_after(p, '#cpSheet')
        miss = [k for k in ['n', 'pr', 't', 'l', 'r', 'cl', 'pk', 'od', 'cn0', 'c00', 'c01', 'wp'] if P(k) not in txt]
        check(f'{cid}: text sheet shows every typed string literally', not miss, {'missing': miss})
        hostile_ok(p, cid, 'text sheet copied')
        if full:
            n_saved = saved_count(p)
            p.click('#dlSheet')
            path, pages, fn = save_pdf(p, n_saved, f'hostile-{tag.strip("[]")}', '#imsg')
            check(f'{cid}: PDF saved', path is not None, fn)
            hostile_ok(p, cid, 'PDF built')
        p.click('#toParty')
        p.click('#t-party')
        p.wait_for_selector('#pbody table')
        hostile_ok(p, cid, 'party tab after Save crawler')
        check(f'{cid}: party tab shows the typed name as text', P('n') in p.inner_text('#pbody'))
        p.click('#t-intake')
    section(f'N4 {tag} H2', h2)

    # H4: clean animal build: species and an own background
    def h4():
        sc = scenario(4, 'N4-H4', sp=P('sp'), lp={3: own(P('cn3'), P('c30'), P('c31'))}, **finish)
        build_golden(p, sc, tag, quiet=True)
        cid = f'N4 {tag} H4 animal species and own background'
        check(f'{cid}: the build is clean (no warning)', p.locator('#card .warn').count() == 0, p.locator('#card .warn').all_inner_texts())
        hostile_ok(p, cid, 'Finish step, preview, side sheet')
        txt = read_clipboard_after(p, '#cpSheet')
        check(f'{cid}: text sheet shows the species literally', P('sp') in txt)
        p.click('#toParty')
        p.click('#t-party')
        p.wait_for_selector('#pbody table')
        hostile_ok(p, cid, 'party tab after Save crawler')
        p.click('#t-intake')
    section(f'N4 {tag} H4', h4)
    ctx.close()


def run_dupes(b, vp):
    """R-A4: duplicates inside an own stage, or with an everyone-skill or the chosen spell, flag the stage.
    R-A3: a typed custom weapon that is a held skill or not an attack is refused or flagged at Finish."""
    tag = f'[{vp[0]}]'
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]})
    setup(ctx)
    p = ctx.new_page()
    p.set_default_timeout(8000)
    watch(p, f'dupes{tag}')

    def stage_flagged(sc, stage, what):
        build_golden(p, sc, tag, quiet=True)
        m = sc['draft']['m']
        cid = f'R-A4 A1-AC3 {tag}: own Hobby skills {what}'
        p.locator('#pips [data-go]').last.dispatch_event('click')
        pipel = p.locator(f'#pips [data-go="{pip(m, stage)}"]')
        cls = pipel.get_attribute('class') or ''
        check(f'{cid}: the stage pip gets class "bad"', 'bad' in cls.split(), cls)
        check(f'{cid}: the pip aria-label ends ", needs attention"', (pipel.get_attribute('aria-label') or '').endswith(', needs attention'),
              pipel.get_attribute('aria-label'))
        p.dispatch_event(f'#pips [data-go="{pip(m, stage)}"]', 'click')
        check(f'{cid}: the stage card shows one .warn', p.locator('#card .warn').count() == 1, p.locator('#card .warn').all_inner_texts())
        p.locator('#pips [data-go]').last.dispatch_event('click')
        check(f'{cid}: Finish lists it', p.locator('#card .warn').count() >= 1)

    cases = [
        (scenario(1, 'RA4-same', lp={3: own('Crafts', 'Knitting', 'knitting')}), 'e3', '"Knitting" and "knitting" (same skill twice)'),
        (scenario(1, 'RA4-unarmed', lp={3: own('Boxing gym', 'Unarmed Combat', 'Skipping')}), 'e3', 'include Unarmed Combat (everyone has it)'),
        (scenario(1, 'RA4-heal', lp={3: own('Nursing', 'Heal', 'Bandaging', 'INT', 'INT')}), 'e3', 'include Heal (everyone has it)'),
    ]
    for sc, stage, what in cases:
        section(f'R-A4 {tag} {sc["id"]}', stage_flagged, sc, stage, what)

    # An own skill named like the spell: either the spell is refused at Combat ("already have this"),
    # or, if it can still be picked, the stage is flagged.
    def spell_case():
        sc = scenario(2, 'RA4-spell', lp={3: own('Wizardry', 'Fire Fingers', 'Candles', 'INT', 'INT')})
        seen = {}

        def combat(p):
            p.click('#card [data-cb="spell"]')
            ff = p.locator('#card [data-sp="Fire Fingers"]')
            seen['disabled'] = ff.is_disabled()
            seen['text'] = ff.inner_text()
            if seen['disabled']:
                sc['draft']['cb'] = {'k': 'spell', 'n': 'Frost Scar', 'st': 'INT'}
        build_golden(p, sc, tag, quiet=True, hooks={'combat': combat})
        cid = f'R-A4 A4-AC2 {tag}: own Hobby skill named Fire Fingers, the spell picked at Combat'
        if seen.get('disabled'):
            check(f'{cid}: refused at Combat with "already have this"', 'already have this' in seen['text'], seen['text'])
        else:
            m = sc['draft']['m']
            p.locator('#pips [data-go]').last.dispatch_event('click')
            cls = p.locator(f'#pips [data-go="{pip(m, "e3")}"]').get_attribute('class') or ''
            check(f'{cid}: the stage pip gets class "bad"', 'bad' in cls.split(), cls)
            p.dispatch_event(f'#pips [data-go="{pip(m, "e3")}"]', 'click')
            check(f'{cid}: the stage card shows one .warn', p.locator('#card .warn').count() == 1)
    section(f'R-A4 {tag} RA4-spell', spell_case)

    def weapon_refused(sc, what):
        build_golden(p, sc, tag, quiet=True)
        typed = sc['draft']['cb']['n']
        d = p.evaluate('()=>window.__dccBuilder?window.__dccBuilder.draft().cb:null')
        warn = ' '.join(p.locator('#card .warn').all_inner_texts())
        refused = d is not None and str(d.get('n', '')).strip().lower() != typed.lower()
        check(f'R-A3 A4-AC2 {tag}: custom weapon typed as {what} is refused or flagged at Finish', refused or bool(warn),
              {'draft_cb': d, 'finish_warn': warn})

    g1hobby_service = {2: {'b': 1, 'pk': ['Dagger', 'Sleight of Hand'], 'cn': '', 'cs': [{'n': '', 'st': ''}, {'n': '', 'st': ''}]},
                       3: {'b': 0, 'pk': ['Fabricate', 'Determine Value'], 'cn': '', 'cs': [{'n': '', 'st': ''}, {'n': '', 'st': ''}]}}
    wcases = [
        (scenario(1, 'RA3-held', lp=g1hobby_service, cb={'k': 'weapon', 'n': 'Dagger', 'st': 'DEX', 'custom': 1}),
         '"Dagger" (already held from Service Industry)'),
        (scenario(1, 'RA3-utility', cb={'k': 'weapon', 'n': 'Stealth', 'st': 'DEX', 'custom': 1}), '"Stealth" (a non-attack book skill)'),
        (scenario(1, 'RA3-held-utility', cb={'k': 'weapon', 'n': 'Repair', 'st': 'STR', 'custom': 1}), '"Repair" (held, and not an attack)'),
        (scenario(1, 'RA3-bite', cb={'k': 'weapon', 'n': 'Bite', 'st': 'STR', 'custom': 1}), '"Bite" (an animal-only attack, on a human)'),
    ]
    for sc, what in wcases:
        section(f'R-A3 {tag} {sc["id"]}', weapon_refused, sc, what)

    # R-A2 / A1-AC3: pips and Next update while typing (keystrokes only, no click after typing)
    def live_own():
        sc = scenario(1, 'RA2-own', lp={0: own('Band', 'Tuba', 'Knots')})
        build_golden(p, sc, tag, quiet=True)
        m = sc['draft']['m']
        p.dispatch_event(f'#pips [data-go="{pip(m, "e0")}"]', 'click')
        cid = f'R-A2 A1-AC3 {tag}: typing an own skill that Hobby already has'
        cls = lambda st: p.locator(f'#pips [data-go="{pip(m, st)}"]').get_attribute('class') or ''
        check(f'{cid}: before typing, Next shows and no pip is flagged', has_next(p) and 'bad' not in cls('e0').split() and 'bad' not in cls('e3').split(),
              (nav_texts(p), cls('e0'), cls('e3')))
        box = p.locator('#card [data-cs="0.1"]')
        box.click()
        box.press('Control+a')
        box.press_sequentially('perception', delay=15)
        p.wait_for_timeout(150)
        check(f'{cid}: a pip turns "bad" with no click', 'bad' in cls('e0').split() or 'bad' in cls('e3').split(), (cls('e0'), cls('e3')))
        check(f'{cid}: Next is replaced with no click', not has_next(p), nav_texts(p))
        box = p.locator('#card [data-cs="0.1"]')
        box.press('Control+a')
        box.press_sequentially('Knots', delay=15)
        p.wait_for_timeout(150)
        check(f'{cid}: clearing the clash restores the pips and Next with no click',
              has_next(p) and 'bad' not in cls('e0').split() and 'bad' not in cls('e3').split(), (nav_texts(p), cls('e0'), cls('e3')))
    section(f'R-A2 {tag} own skill', live_own)

    def live_weapon():
        sc = GOLD[3]
        build_golden(p, sc, tag, quiet=True)
        m = sc['draft']['m']
        p.dispatch_event(f'#pips [data-go="{pip(m, "combat")}"]', 'click')
        cid = f'R-A2 A1-AC3 {tag}: typing a custom weapon named like a Career skill (Tactics)'
        cls = lambda: p.locator(f'#pips [data-go="{pip(m, "e2")}"]').get_attribute('class') or ''
        box = p.locator('#cbn')
        box.click()
        box.press('Control+a')
        box.press_sequentially('tactics ', delay=15)
        p.wait_for_timeout(150)
        check(f'{cid}: the Career pip turns "bad" with no click', 'bad' in cls().split(), cls())
        box = p.locator('#cbn')
        box.press('Control+a')
        box.press_sequentially('Tuba Swing', delay=15)
        p.wait_for_timeout(150)
        check(f'{cid}: restoring the name clears the Career pip with no click', 'bad' not in cls().split(), cls())
    section(f'R-A2 {tag} custom weapon', live_weapon)
    ctx.close()


# ------------------------------------------------------------------ N2 tap targets at 390 px
TAPS = r"""()=>{
 const vis=e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>0&&r.height>0&&c.visibility!=='hidden'&&c.display!=='none'&&!e.closest('[aria-hidden="true"]')};
 const name=e=>(e.id?'#'+e.id:'')+(e.tagName.toLowerCase())+Object.entries(e.dataset).map(([k,v])=>`[data-${k}="${v}"]`).join('')+' '+(e.innerText||e.value||e.getAttribute('aria-label')||e.placeholder||'').replace(/\s+/g,' ').trim().slice(0,30);
 const view=document.querySelector('.view.on')||document;
 const els=[...view.querySelectorAll('button,select,textarea,input:not([type=hidden]):not([type=checkbox]):not([type=radio])')];
 view.querySelectorAll('input[type=checkbox],input[type=radio]').forEach(c=>els.push(c.closest('label')||c));
 const bad=[];
 els.filter(vis).forEach(e=>{const r=e.getBoundingClientRect(),m=Math.min(r.width,r.height);if(m<43.5)bad.push(name(e)+' '+Math.round(r.width)+'x'+Math.round(r.height))});
 return {n:els.filter(vis).length,bad};
}"""


def run_n2(b, vp=(390, 800)):
    """N2: every visible button, input, select, textarea and label-wrapped checkbox is >= 44 px in its smaller dimension."""
    tag = f'[{vp[0]}]'
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, permissions=['clipboard-read', 'clipboard-write'])
    setup(ctx)
    p = ctx.new_page()
    p.set_default_timeout(8000)
    watch(p, f'n2{tag}')

    def taps(where):
        r = p.evaluate(TAPS)
        bad = sorted(r['bad'], key=lambda x: 'data-go' in x)  # list anything other than the step pips first
        pips = sum('data-go' in x for x in bad)
        check(f'N2 {tag} {where}: every control is at least 44 px ({r["n"]} checked)', r['n'] > 0 and not bad,
              {'too_small': [x for x in bad if 'data-go' not in x][:8] + bad[-1:] * (pips > 0), 'step_pips_too_small': pips})

    def flow():
        d = GOLD[3]['draft']
        reset(p)
        taps('step: choose path')
        p.click('#card [data-an="1"]')
        taps('step: choose path, animal (species and size)')
        p.click('#card [data-an="0"]')
        start(p, 'who', False)
        taps('step: personality question')
        answer(p, 'who', d['a'])
        do_stage(p, 0, d['lp'][0])
        taps('step: life path, own background')
        click_forward(p)
        do_stage(p, 1, d['lp'][1])
        taps('step: life path, book background with skill picks')
        click_forward(p)
        for i in (2, 3):
            do_stage(p, i, d['lp'][i])
            click_forward(p)
        taps('step: stats')
        click_forward(p)
        p.click('#card [data-cb="weapon"]')
        taps('step: combat, weapon list')
        do_combat_pick(p, d['cb'])
        taps('step: combat, custom weapon')
        click_forward(p)
        fill_finish(p, d)
        taps('step: Finish')
        p.click('#toParty')
        p.click('#t-party')
        p.wait_for_selector('#v-party.on #pbody table')
        taps('party tab')
        p.click('#t-rules')
        p.wait_for_selector('#v-rules.on')
        taps('rules tab')
        p.click('#t-intake')
        p.wait_for_selector('#v-intake.on')
        reset(p)
        start(p, 'real', True)
        taps('step: real-world measure')
        answer(p, 'real', [1] * 10)
        p.click('#card [data-roll]')
        taps('step: animal life path after a roll')
    section(f'N2 {tag}', flow)
    ctx.close()


AXE_PATHS = [ROOT + '/vendor/node_modules/axe-core/axe.min.js']
try:
    import axe_playwright_python as _axe_pkg
    AXE_PATHS.append(os.path.join(os.path.dirname(_axe_pkg.__file__), 'axe.min.js'))
except ImportError:
    pass
AXE = next((x for x in AXE_PATHS if os.path.exists(x)), None)
AXE_RUN = """async () => { const r = await axe.run(document, {resultTypes: ['violations']});
  return r.violations.filter(x => x.impact === 'serious' || x.impact === 'critical')
    .map(x => ({id: x.id, impact: x.impact, help: x.help, nodes: x.nodes.map(n => ({target: n.target.join(' '), html: n.html.slice(0, 200)}))})); }"""


def run_axe(b, vp):
    """N2 (plan step 5, review M1): axe-core on each main builder screen, light and dark; fails on serious or critical
    violations (colour contrast included), as the tracker's scan does. Every violation found is also written in full to
    reports/axe-builder-<width>.json (rule id, impact, element, screen, scheme, width)."""
    w = vp[0]
    found = []
    if not check(f'N2 axe-core available (vendor/node_modules/axe-core or pip axe-playwright-python) @{w}', AXE is not None, AXE_PATHS):
        return
    d = GOLD[1]['draft']  # golden 1: human, questions path, book backgrounds, Warhammer
    for scheme in ('light', 'dark'):
        ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
        setup(ctx)
        p = ctx.new_page()
        p.set_default_timeout(8000)
        watch(p, f'axe-{scheme}@{w}')

        def scan(screen):
            inject_axe(p, AXE)
            v = p.evaluate(AXE_RUN)
            for x in v:
                for n in x['nodes']:
                    found.append({'rule': x['id'], 'impact': x['impact'], 'help': x['help'], 'element': n['target'], 'html': n['html'],
                                  'screen': screen, 'scheme': scheme, 'width': w})
            check(f'N2 axe: {screen} ({scheme}) has no serious or critical violations @{w}', not v,
                  '; '.join(f"{x['id']} ({x['impact']}) x{len(x['nodes'])}: {' | '.join(n['target'] for n in x['nodes'][:3])}" for x in v)[:700])

        def flow():
            reset(p)
            scan('start, method choice')
            start(p, d['m'], d['an'])
            scan('questions step')
            answer(p, d['m'], d['a'])
            do_stage(p, 0, d['lp'][0])
            scan('life path step')
            click_forward(p)
            for i in (1, 2, 3):
                do_stage(p, i, d['lp'][i])
                click_forward(p)
            click_forward(p)  # stats
            p.click(f'#card [data-cb="{d["cb"]["k"]}"]')
            scan('combat step')
            do_combat_pick(p, d['cb'])
            click_forward(p)
            fill_finish(p, d)
            p.wait_for_selector('#card .pv')
            scan('preview (#card .pv)')
            p.click('#toParty')
            p.click('#t-party')
            p.wait_for_selector('#v-party.on #pbody table')
            scan('party tab')
            p.click('#t-rules')
            p.wait_for_selector('#v-rules.on')
            scan('GM rules tab (#v-rules)')
        section(f'N2 axe ({scheme}) @{w}', flow)
        ctx.close()
    os.makedirs(REPORTS, exist_ok=True)
    json.dump({'width': w, 'violations': found}, open(f'{REPORTS}/axe-builder-{w}.json', 'w'), indent=1)


GLYPH_CONTRAST = r"""(sel)=>{
 // WCAG 2 contrast of each visible element matching sel: its computed text colour against the background behind it
 // (semi-transparent ancestor backgrounds composited over the nearest opaque one). Colours are read through a canvas,
 // so any CSS colour syntax the browser returns (rgb, color(), light-dark() results) is converted to sRGB.
 const cv=document.createElement('canvas'); cv.width=cv.height=1; const cx=cv.getContext('2d',{willReadFrequently:true});
 const rgba=c=>{cx.clearRect(0,0,1,1); cx.fillStyle='#000'; cx.fillStyle=c; cx.fillRect(0,0,1,1); const d=cx.getImageData(0,0,1,1).data; return [d[0],d[1],d[2],d[3]/255];};
 const over=(top,bot)=>{const a=top[3]; return [0,1,2].map(i=>top[i]*a+bot[i]*(1-a)).concat([1]);};
 const lum=c=>{const f=v=>{v/=255; return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);}; return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);};
 const hex=c=>'#'+c.slice(0,3).map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
 const out=[];
 for(const e of document.querySelectorAll(sel)){
  const r=e.getBoundingClientRect(), cs=getComputedStyle(e);
  if(!r.width||!r.height||cs.visibility==='hidden'||!e.textContent.trim()) continue;
  const layers=[]; let x=e, base=null;
  while(x){const c=rgba(getComputedStyle(x).backgroundColor); if(c[3]>=1){base=c;break;} if(c[3]>0) layers.push(c); x=x.parentElement;}
  const fallback=!base; if(!base) base=[255,255,255,1];
  let bg=base; for(let i=layers.length-1;i>=0;i--) bg=over(layers[i],bg);
  const fg=over(rgba(cs.color),bg);
  const L1=lum(fg), L2=lum(bg), ratio=(Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05);
  let path=[], y=e; while(y&&y!==document.body&&path.length<4){path.push(y.id?'#'+y.id:y.tagName.toLowerCase()+(typeof y.className==='string'&&y.className?'.'+y.className.split(' ')[0]:'')); y=y.parentElement;}
  out.push({text:e.textContent.trim(), ratio:Math.round(ratio*100)/100, fg:hex(fg), bg:hex(bg), fallback, where:path.join(' < ')});
 }
 return out;
}"""


def run_glyph_contrast(b, vp):
    """N2 (SPEC N2, re-review R2): text glyphs axe skips, here the rank dots (.dots), meet 4.5:1 against the background
    behind them, in light and dark mode. Measured on the Finish step (preview and character sheet) and on the party tab."""
    w = vp[0]
    for scheme in ('light', 'dark'):
        ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, color_scheme=scheme)
        setup(ctx)
        p = ctx.new_page()
        p.set_default_timeout(8000)
        watch(p, f'glyph-{scheme}@{w}')

        def flow():
            build_golden(p, GOLD[1], f'[{w}] glyph', quiet=True)
            p.wait_for_selector('#card .pv')
            m = p.evaluate(GLYPH_CONTRAST, '#card .pv .dots, #sheet .dots')
            p.click('#toParty')
            p.click('#t-party')
            p.wait_for_selector('#v-party.on #pbody table')
            m += p.evaluate(GLYPH_CONTRAST, '#v-party .dots')
            low = min(m, key=lambda x: x['ratio']) if m else None
            bad = [x for x in m if x['ratio'] < 4.5]
            check(f'N2 glyph contrast: rank dots ({scheme}) are at least 4.5:1 on their background @{w}', m and not bad,
                  (f"lowest {low['ratio']}:1 ({low['fg']} on {low['bg']}, {low['where']}); {len(bad)} of {len(m)} rank-dot elements below 4.5:1"
                   + ('; no opaque background found, white assumed' if any(x['fallback'] for x in m) else '')) if m else 'no visible rank dots (.dots) found to measure')
            if m and not bad:
                print(f"  N2 glyph contrast ({scheme}) @{w}: lowest {low['ratio']}:1 ({low['fg']} on {low['bg']}), {len(m)} elements", flush=True)
        section(f'N2 glyph contrast ({scheme}) @{w}', flow)
        ctx.close()


def run_no_downloads(b, vp=(1200, 900)):
    """A6-AC3 / F1-AC6: no downloads stub (window.claude absent). Served mode never has the stub.
    F1-AC6: without window.claude the page saves the PDF through a Blob and <a download> (a real browser download).
    File mode also accepts the stage 1 behaviour (A6-AC3: the button explains that downloads aren't available),
    so the single-file page built before F1 still passes; served mode requires the F1-AC6 download."""
    tag = f'[{vp[0]}]'
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]})
    setup(ctx, stub=False)
    p = ctx.new_page()
    p.set_default_timeout(8000)
    errs = []
    p.on('pageerror', lambda e: errs.append(str(e)))
    watch(p, f'no-downloads{tag}')
    p.goto(URL)
    check(f'F1-AC6 {tag}: window.claude is absent in this context', p.evaluate('typeof window.claude') == 'undefined')
    p.click('#t-party')
    p.click('#clearParty')
    p.fill('#paste', v1code(GOLD[1]['draft']) + '\n' + v1code(GOLD[4]['draft']))
    p.click('#addCode')
    n_saved = saved_count(p)
    p.click('#dlAll')
    explained = downloaded = False
    for _ in range(600):  # up to 120 s: building a 2-page PDF can take a while
        downloaded = saved_count(p) > n_saved
        explained = "isn't available" in p.inner_text('#pmsg')
        if downloaded or explained:
            break
        p.wait_for_timeout(200)
    msg = p.inner_text('#pmsg')
    if downloaded:
        path, pages, fn = save_pdf(p, n_saved, f'no-claude-party-{tag.strip("[]")}', '#pmsg', timeout=1000)
        check_pdf_file(tag, 'F1-AC6 party of 2 saved through <a download>', path, pages if path else fn, 2)
    if SERVED:
        check(f'F1-AC6 {tag}: without window.claude, Download all saves the PDF as a real browser download', downloaded, msg)
    else:
        check(f'A6-AC3 F1-AC6 {tag}: without window.claude, Download all either downloads the PDF (F1-AC6) or explains what to do '
              f'(isn\'t available, A6-AC3)', downloaded or explained, msg)
    first = p.locator('#pbody [data-sheet]').first
    if first.count():
        p.fill('#paste', '')
        p.evaluate("document.querySelector('#pmsg').textContent=''")
        n_saved = saved_count(p)
        first.click()
        one_dl = one_explained = False
        for _ in range(600):
            one_dl = saved_count(p) > n_saved
            one_explained = "isn't available" in p.inner_text('#pmsg')
            if one_dl or one_explained:
                break
            p.wait_for_timeout(200)
        if one_dl:
            path, pages, fn = save_pdf(p, n_saved, f'no-claude-sheet-{tag.strip("[]")}', '#pmsg', timeout=1000)
            check_pdf_file(tag, 'F1-AC6 single sheet saved through <a download>', path, pages if path else fn, 1)
        if SERVED:
            check(f'F1-AC6 {tag}: without window.claude, a single sheet button saves the PDF as a real download', one_dl, p.inner_text('#pmsg'))
        else:
            check(f'A6-AC3 F1-AC6 {tag}: without window.claude, a single sheet button downloads or explains too', one_dl or one_explained,
                  p.inner_text('#pmsg'))
    check(f'A6-AC3 {tag}: page still works afterwards (tabs switch, no page error)', not errs and p.locator('#t-intake').count() == 1, errs[:3])
    p.click('#t-intake')
    check(f'A6-AC3 {tag}: intake view still renders', p.locator('#card [data-mode]').count() >= 2)
    ctx.close()


# ------------------------------------------------------------------ randomised sweep (A1-AC2/4/5, O1)
def sweep_one(p, rnd, m, an, k, stats):
    reset(p, fast=True)
    start(p, m, an)
    answer(p, m, [rnd.randrange(5) for _ in range(8)] if m == 'who' else [rnd.choice([0, 1, 2, 9]) for _ in range(10)])
    for i in range(4):
        # A1-AC2: a disabled background must really be a dead end: it names 2+ skills the crawler already holds
        held = p.inner_text('#sheet')
        for t in p.locator('#card .bgs [data-bg][disabled]').all_inner_texts():
            mt = re.search(r'Not available: you already have (.+)', t)
            names = [x.strip() for x in mt.group(1).split(' and ')] if mt else []
            if len(names) < 2 or not all(n_ in held for n_ in names):
                stats['over'].append(f'build {k} stage {i}: disabled without a 2-skill reason held on the sheet: {t[:90]!r}')
        if rnd.random() < 0.3:
            stats['rolls'] += 1
            deadset = set(p.locator('#card .bgs [data-bg][disabled]').evaluate_all('els=>els.map(e=>e.dataset.bg)'))
            p.click('#card [data-roll]')
            sel = p.locator('#card .bgs [data-bg].sel')
            if sel.count() == 0:
                if p.locator('#card .note', has_text='Every background here clashes').count():
                    stats['none_left'] += 1
                    do_stage(p, i, {'b': -1, 'cn': f'Own {i}', 'cs': [{'n': f'Oddskill {k}{i}A', 'st': 'STR'}, {'n': f'Oddskill {k}{i}B', 'st': 'DEX'}]})
                    click_forward(p)
                    continue
                stats['roll'].append(f'build {k} stage {i}: roll selected nothing and gave no reason')
                return
            b = sel.first.get_attribute('data-bg')
            if b in deadset or sel.first.is_disabled():
                stats['roll'].append(f'build {k} stage {i}: roll landed on dead-end background {b}')
                return
        else:
            opts = p.locator('#card .bgs [data-bg]:not([disabled]):not([data-bg="-1"])')
            n = opts.count()
            if n == 0:
                stats['none_left'] += 1
                do_stage(p, i, {'b': -1, 'cn': f'Own {i}', 'cs': [{'n': f'Oddskill {k}{i}A', 'st': 'STR'}, {'n': f'Oddskill {k}{i}B', 'st': 'DEX'}]})
                click_forward(p)
                continue
            opts.nth(rnd.randrange(n)).click()
        bgname = p.locator('#card .bgs [data-bg].sel b').first.inner_text()
        names = p.locator('#card [data-pk]:not([disabled])').evaluate_all('els=>els.map(e=>e.dataset.pk)')
        if len(names) < 2:
            stats['dead'].append(f'build {k} stage {i}: enabled background "{bgname}" leaves {len(names)} enabled skill(s)')
            return
        rnd.shuffle(names)
        for n_ in names[:2]:
            p.click(f'#card [data-pk="{n_}"]')
        if not has_next(p):
            stats['next'].append(f'build {k} stage {i} ({bgname}): no Next after two picks: {nav_texts(p)}')
            return
        click_next(p)
    if rnd.random() < 0.5:
        ups = p.locator('#card [data-up]:not([disabled])')
        if ups.count():
            ups.nth(rnd.randrange(ups.count())).click()
    click_forward(p)
    tops = p.locator('#card [data-cb]:not([disabled])')
    tops.nth(rnd.randrange(tops.count())).click()
    items = p.locator('#card .pk button:not([disabled]):not([data-wp="__custom"])')
    if items.count() == 0:
        stats['finish'].append(f'build {k}: combat offers no enabled option')
        return
    items.nth(rnd.randrange(items.count())).click()
    if not has_next(p):
        stats['finish'].append(f'build {k}: combat shows no Next after a pick')
        return
    click_next(p)
    p.fill('#f-n', f'Sweep {k}')
    probs = []
    if p.locator('#card .warn').count():
        probs.append('warn: ' + ' '.join(p.locator('#card .warn').all_inner_texts())[:150])
    pv = p.locator('#card .pv')
    if not pv.count() or 'Level 1' not in pv.inner_text():
        probs.append('no "Level 1" in preview')
    if p.locator('#untr').count() != 1:
        probs.append(f'#untr count {p.locator("#untr").count()}')
    if '11 of 11' not in p.inner_text('#sheet'):
        probs.append('sheet not "11 of 11"')
    if probs:
        stats['finish'].append(f'build {k}: ' + '; '.join(probs))
    else:
        stats['ok'] += 1


def run_sweep(b, vp, combos=None):
    tag = f'[{vp[0]}]'
    ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]})
    setup(ctx)
    p = ctx.new_page()
    p.set_default_timeout(8000)
    watch(p, f'sweep{tag}')
    for m, an in (combos or [(m_, a_) for m_ in ['who', 'real'] for a_ in [False, True]]):
        if True:
            label = f'{tag} {"questions" if m == "who" else "measures"} {"animal" if an else "human"}'
            rnd = random.Random(f'{SEED}-{vp[0]}-{m}-{an}')
            stats = {'ok': 0, 'rolls': 0, 'none_left': 0, 'dead': [], 'next': [], 'roll': [], 'finish': [], 'crash': [], 'over': []}
            for k in range(SWEEP_N):
                try:
                    sweep_one(p, rnd, m, an, k, stats)
                except Exception as e:  # noqa: BLE001
                    stats['crash'].append(f'build {k}: {type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}')
            print(f'  sweep {label}: {stats["ok"]}/{SWEEP_N} clean, {stats["rolls"]} rolls, {stats["none_left"]} stages with no background left', flush=True)
            check(f'A1-AC1 A1-AC5 {label}: no enabled background leaves fewer than 2 enabled skills ({SWEEP_N} builds)', not stats['dead'], stats['dead'][:4])
            check(f'A1-AC2 A1-AC5 {label}: Next appears after 2 picks every time', not stats['next'], stats['next'][:4])
            check(f'A1-AC4 A1-AC5 {label}: roll never lands on a dead end', not stats['roll'], stats['roll'][:4])
            check(f'A1-AC2 A1-AC5 {label}: every disabled background names 2+ skills already held (no over-blocking)', not stats['over'], stats['over'][:4])
            check(f'O1 A1-AC5 {label}: all {SWEEP_N} builds reach Finish with no warning, Level 1, #untr, 11 of 11',
                  stats['ok'] == SWEEP_N and not stats['crash'], {'ok': stats['ok'], 'stopped_dead_end': len(stats['dead']), 'stopped_no_next': len(stats['next']),
                   'stopped_roll': len(stats['roll']), 'finish': stats['finish'][:3], 'crash': stats['crash'][:3]})
    ctx.close()


def a8_static():
    rules = ROOT + '/src/rules/rules.js'
    if SERVED:
        # F1 decision: the served pages load /js/dcc-rules.js, which joins the rules modules unchanged
        from urllib.parse import urljoin
        from urllib.request import urlopen
        try:
            served = urlopen(urljoin(BASE_URL, '/js/dcc-rules.js'), timeout=30).read().decode('utf-8')
        except Exception as e:  # noqa: BLE001
            served = f'(not served: {e})'
        check('A8-AC1 F1-AC1: served /js/dcc-rules.js holds src/rules/rules.js verbatim', open(rules, encoding='utf-8').read() in served,
              served[:200])
    elif PAGE.startswith(ROOT + '/dist/') and os.path.exists(rules):
        page = open(PAGE, encoding='utf-8').read()
        check('A8-AC1: built page embeds src/rules/rules.js verbatim', open(rules, encoding='utf-8').read() in page)
    else:
        check('A8-AC1: built page embeds src/rules/rules.js verbatim', False, f'not a dist build or no rules.js ({PAGE})')
    # TODO(A8-AC2 tracker half): build every golden crawler in dist/tracker.html (workstream B) and compare with the builder.


PARTS = ['static', 'goldens-1200', 'goldens-390', 'nodl', 'hostile-1200', 'hostile-390', 'dupes-1200', 'axe-1200', 'axe-390'] + [f'sweep-{w}-{m}-{a}' for w in (1200, 390) for m in ('who', 'real') for a in (0, 1)]
# one folder per run, so two runs at once (e.g. builder and verifier) don't mix their parts
PARTDIR = os.environ.get('DCC_PARTDIR') or f'{REPORTS}/.test_builder_parts/run-{os.getpid()}'


def run_part(name):
    """Run one part of the suite in this process; write its results to PARTDIR/<name>.json."""
    t0 = time.time()
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        if name == 'static':
            section('A8-AC1 static', a8_static)
        elif name.startswith('goldens-'):
            w = int(name.split('-')[1])
            vp = next(v for v in VIEWPORTS if v[0] == w)
            section(f'O1 goldens [{w}]', run_goldens, b, vp, pdf=True)
        elif name == 'nodl':
            for vp in VIEWPORTS:
                section(f'A6-AC3 no downloads [{vp[0]}]', run_no_downloads, b, vp)
            section('N2 [390]', run_n2, b, VIEWPORTS[1])
        elif name.startswith('hostile-'):
            w = int(name.split('-')[1])
            section(f'N4 hostile [{w}]', run_hostile, b, next(v for v in VIEWPORTS if v[0] == w), w == 1200)
        elif name == 'dupes-1200':
            section('R-A3 R-A4 [1200]', run_dupes, b, VIEWPORTS[0])
        elif name.startswith('axe-'):
            w = int(name.split('-')[1])
            section(f'N2 axe [{w}]', run_axe, b, next(v for v in VIEWPORTS if v[0] == w))
            section(f'N2 glyph contrast [{w}]', run_glyph_contrast, b, next(v for v in VIEWPORTS if v[0] == w))
        elif name.startswith('sweep-'):
            _, w, m, a = name.split('-')
            vp = next(v for v in VIEWPORTS if v[0] == int(w))
            section(f'O1 sweep [{w}] {m} {a}', run_sweep, b, vp, [(m, a == '1')])
        b.close()
    served_checks(check, f'part {name}')
    json.dump({'passed': passed, 'failed': failed, 'errors': ERRORS, 'secs': round(time.time() - t0)},
              open(f'{PARTDIR}/{name}.json', 'w'))


def main():
    os.makedirs(PARTDIR, exist_ok=True)
    part = next((a.split('=', 1)[1] for a in sys.argv[1:] if a.startswith('--part=')), None)
    if part:
        run_part(part)
        return
    workers = int(os.environ.get('DCC_WORKERS', '3'))
    if SERVED:
        v8cov.reset()  # served mode: each part writes its V8 page-script coverage (review-F4 decision 7)
    print(f'test_builder: {mode_label() if SERVED else "page " + PAGE}\nseed {SEED}, sweep {SWEEP_N} builds per combo and viewport, {workers} workers', flush=True)
    t0 = time.time()
    # longest parts first, so the workers finish together
    order = ['goldens-1200', 'goldens-390', 'dupes-1200', 'hostile-1200', 'hostile-390'] + [x for x in PARTS if x.startswith('sweep-')] + ['axe-1200', 'axe-390', 'nodl', 'static']
    todo, running = list(order), []
    while todo or running:
        while todo and len(running) < workers:
            name = todo.pop(0)
            running.append((name, subprocess.Popen([sys.executable, os.path.abspath(__file__), PAGE, f'--part={name}'] + mode_args(),
                                                   stdout=open(f'{PARTDIR}/{name}.log', 'w'), stderr=subprocess.STDOUT,
                                                   env=dict(os.environ, DCC_PARTDIR=PARTDIR))))
        time.sleep(0.5)
        for r in [r for r in running if r[1].poll() is not None]:
            running.remove(r)
    errors = []
    for name in order:
        try:
            d = json.load(open(f'{PARTDIR}/{name}.json'))
        except Exception as e:  # noqa: BLE001
            log = open(f'{PARTDIR}/{name}.log').read()[-600:] if os.path.exists(f'{PARTDIR}/{name}.log') else ''
            check(f'O1 part {name} ran', False, f'{e}; log tail: {log}')
            continue
        for x in d['passed']:
            print('PASS', x)
        for x in d['failed']:
            print('FAIL', x['id'], '::', x['detail'][:300])
        passed.extend(d['passed'])
        failed.extend(d['failed'])
        errors.extend(d['errors'])
        print(f'  part {name}: {d["secs"]}s', flush=True)
    check('N8: zero uncaught page errors / console errors across the run', not errors, errors[:5])
    if not failed:
        import shutil
        shutil.rmtree(PARTDIR, ignore_errors=True)
    else:
        print(f'part logs kept in {PARTDIR}')
    json.dump({'suite': 'test_builder', 'mode': mode_label(), 'passed': passed, 'failed': failed}, open(REPORTS + '/test_builder.json', 'w'), indent=1)
    print(f'\nPASS {len(passed)}  FAIL {len(failed)}  ({time.time() - t0:.0f}s)  seed {SEED}')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
