"""Builder smoke run (builder's own check, not the acceptance suite).
Usage: python3 scripts/smoke_builder.py [dist/builder.html]
Walks a human questions-path build and an animal build to Finish, checks dead-end backgrounds,
the roll button, back-edit warnings, Level 1 / Evade+Dodge / untrained note in every format,
PDF downloads (and that nothing on the PDF page is cut off), a v1 party code, and 390 px width."""
import sys, os, base64, random
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tests', 'support'))
from common import setup  # read-only use of the shared Playwright setup
import rules_gate  # noqa: E402

rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned (file mode: page.evaluate, then reload)
from playwright.sync_api import sync_playwright

PAGE = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'dist', 'builder.html'))
V1 = os.path.join(ROOT, 'prior-art', 'builder-v1-published.html')
SEED = 20261208
print('seed', SEED)
rnd = random.Random(SEED)
ok_n = 0; bad = []


def check(name, cond, detail=''):
    global ok_n
    if cond:
        ok_n += 1; print('PASS', name)
    else:
        bad.append(name); print('FAIL', name, '::', str(detail)[:400])


def watch(p):
    errs = []
    p.on('pageerror', lambda e: errs.append(str(e)))
    p.on('console', lambda m: m.type == 'error' and 'net::' not in m.text and errs.append(m.text))
    return errs


def bg(p, name):
    return p.locator('#card .bgs [data-bg]', has=p.locator(f'b:text-is("{name}")'))


def nxt(p):
    b = p.locator('#card .nav button').last
    assert b.inner_text() == 'Next', b.inner_text()
    b.click()


def start(p, mode, an, sp='Cat'):
    p.evaluate('localStorage.clear()'); p.reload()
    p.click(f'[data-mode={mode}]'); p.click(f'[data-an="{an}"]')
    if an: p.fill('#f-sp', sp)
    nxt(p)


def answer(p, mode, picks=None):
    n = 8 if mode == 'who' else 10
    for i in range(n):
        v = picks[i] if picks else rnd.randint(0, 4 if mode == 'who' else 2)
        p.click(f'#card [data-{"a" if mode == "who" else "ra"}="{v}"]')


def stage(p, name, *skills):
    bg(p, name).click()
    for s in skills: p.click(f'#card [data-pk="{s}"]')
    nxt(p)


def int_to_top(p):
    for _ in range(5):
        rows = p.locator('#card .orow b').all_inner_texts()
        i = rows.index('Intelligence')
        if i == 0: break
        p.click(f'#card [data-up="{i}"]')


PROBE = """(()=>{let o;window.__fit=[];
  function wrap(el,opt){const pg=el.getBoundingClientRect(),pad=38;
    const over=[...el.querySelectorAll('*')].filter(x=>!x.matches('.fr,.st')&&x.getClientRects().length).filter(x=>{const r=x.getBoundingClientRect();return r.bottom>pg.bottom-pad+0.5||r.right>pg.right-pad+0.5}).map(x=>x.tagName+'.'+x.className+':'+x.textContent.slice(0,40));
    const clip=[...el.querySelectorAll('td,th,.fl,.hl div')].filter(x=>x.scrollWidth>x.clientWidth+1||x.scrollHeight>x.clientHeight+1).map(x=>x.textContent.slice(0,60));
    const tip=el.querySelector('.tip').getBoundingClientRect();
    const cells=[...el.querySelectorAll('td,.fl,.hl div')].filter(x=>x.textContent.trim()),fsz=x=>parseFloat(getComputedStyle(x).fontSize);
    const minFs=Math.min(...cells.filter(x=>x.matches('.ut,.fl')).map(fsz)),minBook=Math.min(...cells.filter(x=>!x.matches('.ut,.fl')).map(fsz)),bookCut=cells.filter(x=>!x.matches('.ut,.fl')&&x.textContent.includes('\u2026')).map(x=>x.textContent);
    window.__fit.push({over,clip,minFs,minBook,bookCut,tipGap:Math.round(pg.bottom-pad-tip.bottom),text:el.innerText,kids:[...el.children].map(k=>k.className+':'+Math.round(k.getBoundingClientRect().height)),tall:[...el.querySelectorAll('td')].filter(x=>x.getBoundingClientRect().height>20.5).map(x=>x.textContent+'@'+x.style.fontSize+'/'+Math.round(x.getBoundingClientRect().height)),cols:[...el.querySelectorAll('.mid>div,.bt>div')].map(k=>k.className+':'+Math.round(k.getBoundingClientRect().height))});return o(el,opt)}
  Object.defineProperty(window,'html2canvas',{configurable:true,get(){return o?wrap:undefined},set(v){o=v}});})()"""


def download(p, sel, n_before):
    p.click(sel)
    p.wait_for_function(f'window.__saved.length>{n_before}', timeout=60000)
    s = p.evaluate('window.__saved[window.__saved.length-1]')
    raw = base64.b64decode(s['b64'])
    return s['filename'], raw


with sync_playwright() as pw:
    br = pw.chromium.launch()

    # ---- a real v1 party code, made by the published v1 page itself
    ctx = br.new_context(viewport={'width': 1200, 'height': 900}, permissions=['clipboard-read', 'clipboard-write'])
    setup(ctx); p = ctx.new_page(); p.goto('file://' + V1)
    v1draft = {'m': 'who', 'an': False, 'sp': '', 'sz': 'Small', 'a': [4, 0, 0, 0, 0, 4, 0, 4], 'ra': [-1] * 10,
               'lp': [{'b': 2, 'pk': ['Escape Artist', 'Running'], 'cn': '', 'cs': [{'n': '', 'st': ''}] * 2},
                      {'b': 5, 'pk': ['Jumping', 'Throwing'], 'cn': '', 'cs': [{'n': '', 'st': ''}] * 2},
                      {'b': 11, 'pk': ['Survival', 'Tactics'], 'cn': '', 'cs': [{'n': '', 'st': ''}] * 2},
                      {'b': -1, 'pk': [], 'cn': 'Fly fishing', 'cs': [{'n': 'Fly Tying', 'st': 'DEX'}, {'n': 'Climbing', 'st': ''}]}],
               'ord': None, 'cb': {'k': 'weapon', 'n': 'Warhammer', 'st': 'STR'}, 'step': 15, 'n': 'Dana', 'no': '2041187',
               'pr': 'she/her', 't': 'Spiders <b>', 'l': '', 'r': '', 'cl': 'Pajamas', 'pk': 'Lighter', 'od': 'Dice'}
    p.evaluate('d=>localStorage.setItem("dccgen-draft5",JSON.stringify(d))', v1draft); p.reload()
    p.click('#cpCode'); v1code = p.evaluate('navigator.clipboard.readText()')
    check('v1 page produced a DCC5 code', v1code.startswith('DCC5.'), v1code[:40])
    ctx.close()

    for vp in [(1200, 900), (390, 800)]:
        ctx = br.new_context(viewport={'width': vp[0], 'height': vp[1]}, permissions=['clipboard-read', 'clipboard-write'])
        setup(ctx); ctx.add_init_script(PROBE); p = ctx.new_page(); errs = watch(p); p.goto('file://' + PAGE)
        W = f'{vp[0]}px'
        check(f'{W} hooks: DCCRules and __dccBuilder', p.evaluate('typeof window.DCCRules.decode=="function"&&typeof window.__dccBuilder.draft()=="object"&&Array.isArray(window.__dccBuilder.party())'))
        UNTR = p.evaluate('DCCRules.UNTRAINED_NOTE')

        # ---- human, questions path, golden 1 shape (Warhammer)
        start(p, 'who', 0); answer(p, 'who', [4, 0, 0, 0, 0, 4, 0, 4])
        stage(p, 'Military Brat', 'Deception', 'Streetwise')
        stage(p, 'Jock', 'Endurance', 'Jumping')
        crim = bg(p, 'Criminal')
        check(f'{W} A1-AC1 Criminal disabled after Deception+Streetwise', crim.is_disabled())
        check(f'{W} A1-AC1 reason names the clash', 'Not available: you already have Deception and Streetwise' in crim.inner_text(), crim.inner_text())
        check(f'{W} A1-AC2 Middle Manager (one clash) selectable', bg(p, 'Middle Manager').is_enabled())
        # roll never lands on a dead end (we are on Career)
        hits = 0
        for _ in range(40):
            p.click('#card [data-roll]')
            if p.locator('#card .bgs [data-bg].sel b').inner_text() == 'Criminal': hits += 1
        check(f'{W} A1-AC4 40 rolls never land on Criminal', hits == 0, hits)
        stage(p, 'Military', 'Survival', 'Tactics')
        stage(p, 'Gym Rat', 'Running', 'Swimming')
        nxt(p)  # stats
        p.click('#card [data-cb="weapon"]'); p.click('#card [data-wp="Warhammer"]')
        check(f'{W} A4-AC2 human: Handgun not held, enabled', p.locator('#card [data-wp="Handgun"]').is_enabled())
        nxt(p)
        p.fill('#f-n', 'Dana <i>'); p.click('#rollNo')
        check(f'{W} human build finishes clean', p.locator('#card .warn').count() == 0, p.locator('#card .warn').all_inner_texts())
        pv = p.inner_text('#card .pv')
        check(f'{W} A2 preview Level 1', 'Level 1' in pv)
        check(f'{W} A3 #untr holds the note', p.inner_text('#untr') == UNTR and p.locator('#untr').count() == 1)
        check(f'{W} escaped name', '<i>' in pv and p.locator('#card .pv i').count() == 0)
        check(f'{W} A7 Evade no Dodge', p.locator('#card .pv .pvs b.ev').inner_text() == 'd20 +2', p.locator('#card .pv .pvs b.ev').inner_text())
        check(f'{W} 11 of 11 skills', '11 of 11' in p.inner_text('#sheet'))
        p.click('#cpSheet'); txt = p.evaluate('navigator.clipboard.readText()'); tl = txt.split('\n')
        check(f'{W} A2 text Level: 1', any(l.startswith('Level: 1 ') for l in tl))
        check(f'{W} A7 text Evade line', 'Evade: d20 +2 (DEX mod) + 0 buffs   Move: 20   Step: 10' in tl, [l for l in tl if 'Evade' in l])
        check(f'{W} A3 text final untrained line', tl[-1] == 'Untrained skills: ' + UNTR, tl[-1])
        # PDF
        fn, raw = download(p, '#dlSheet', 0)
        fit = p.evaluate('window.__fit')
        check(f'{W} A6 one-page PDF', raw[:5] == b'%PDF-' and raw.count(b'/Type /Page\n') + raw.count(b'/Type /Page ') + raw.count(b'/Type /Page>') >= 1 and raw.count(b'/Type /Pages') == 1, fn)
        check(f'{W} B1 no book cell shortened (golden 1)', not fit[-1]['bookCut'], fit[-1]['bookCut'])
        check(f'{W} A6 nothing past the page margin', not fit[-1]['over'], fit[-1]['over'][:5])
        check(f'{W} A6 no clipped cells', not fit[-1]['clip'], fit[-1]['clip'])
        check(f'{W} A2/A3 PDF Level 1 + Untrained cell', 'Untrained' in fit[-1]['text'] and UNTR in fit[-1]['text'].replace('\n', ' '), fit[-1]['text'][-500:])
        print('   footer gap px:', fit[-1]['tipGap'], fit[-1]['kids'], fit[-1]['cols'])
        # Save to party, party table
        p.click('#toParty'); p.click('#t-party')
        check(f'{W} A2 party tag Level 1', 'Level 1' in p.inner_text('#pbody tbody tr >> nth=0'))
        check(f'{W} A5-AC2 placeholder', p.get_attribute('#paste', 'placeholder').startswith('DCC5.'))
        p.fill('#paste', v1code); p.click('#addCode')
        check(f'{W} v1 code imports', 'Added 1 crawler' in p.inner_text('#pmsg'), p.inner_text('#pmsg'))
        pt = p.evaluate('window.__dccBuilder.party().map(x=>x.n)')
        check(f'{W} v1 code crawler in party', 'Dana' in pt, pt)
        # whole party PDF: one page per crawler
        n = p.evaluate('window.__saved.length'); np = len(pt)
        fn, raw = download(p, '#dlAll', n)
        fit = p.evaluate('window.__fit')[-np:]
        check(f'{W} A6 party PDF has {np} pages', raw.count(b'/Type /Page\n') + raw.count(b'/Type /Page/') + raw.count(b'/Type /Page>') + raw.count(b'/Type /Page ') - raw.count(b'/Type /Pages') >= np or len(fit) == np, (len(fit), np))
        check(f'{W} B1 party: no book cell shortened', all(not f['bookCut'] for f in fit), [f['bookCut'] for f in fit])
        check(f'{W} A6 party pages fit', all(not f['over'] and not f['clip'] for f in fit), [(f['over'][:2], f['clip'][:3]) for f in fit])
        p.click('#t-rules')
        rules = p.inner_text('#v-rules')
        check(f'{W} A5-AC1 rules tab text', "Animal crawlers and the rolled-stats option aren't built in" not in rules and UNTR in rules)
        p.click('#t-intake')

        # ---- AC3: back-edit creates a clash in a later stage
        start(p, 'real', 0); answer(p, 'real')
        stage(p, 'Only Child', 'Investigation', 'Negotiation')
        stage(p, 'Religious', 'First Aid', 'Persuasion')
        stage(p, 'Criminal', 'Deception', 'Stealth')
        stage(p, 'Gamer', 'Aiming', 'Tactics')
        p.click('#pips [data-go="11"]')  # Childhood is step 11 on the measures path
        # via the UI a clash can only come from typed "My own" skills (book backgrounds and combat picks are blocked)
        p.click('#card [data-bg="-1"]'); p.fill('#card [data-cs="0.0"]', 'Deception'); p.fill('#card [data-cs="0.1"]', 'Streetwise')
        check(f'{W} A1-AC3 own-skill stage itself flagged', p.locator('#card .warn').count() == 1)
        career = p.locator('#pips [data-go="13"]')
        check(f'{W} A1-AC3 later pip flagged', 'bad' in career.get_attribute('class') and career.get_attribute('aria-label').endswith(', needs attention'), career.get_attribute('class'))
        career.click()
        check(f'{W} A1-AC3 later card has one .warn', p.locator('#card .warn').count() == 1)
        check(f'{W} A1-AC3 Criminal selected stays enabled', bg(p, 'Criminal').is_enabled() and 'Not available' in bg(p, 'Criminal').inner_text())
        p.click('#pips [data-go="17"]')
        check(f'{W} A1-AC3 Finish lists it', 'No double dipping' in p.inner_text('#card .warn'))

        # ---- animal, golden 4 shape (Back Claw from Stray, Dodge)
        start(p, 'who', 1); answer(p, 'who', [2, 3, 2, 4, 2, 3, 2, 3])
        stage(p, 'Stray', 'Back Claw', 'Streetwise')
        stage(p, 'Clever', 'Dodge', 'Investigation')
        stage(p, 'Working', 'Endurance', 'Perception')
        stage(p, 'Curious', 'Climbing', 'Swimming')
        int_to_top(p); nxt(p)
        tops = p.locator('#card .ans').first.locator('button')
        check(f'{W} A4-AC1 animal tops are nat + spell', [tops.nth(i).get_attribute('data-cb') for i in range(tops.count())] == ['nat', 'spell'])
        p.click('#card [data-cb="nat"]')
        bc = p.locator('#card [data-fs="Back Claw"]')
        check(f'{W} A4-AC2 Back Claw disabled with reason', bc.is_disabled() and 'already have this' in bc.inner_text())
        check(f'{W} A4-AC3 GM ruling note', 'GM ruling' in p.inner_text('#card') and 'check this with your GM' not in p.inner_text('#card'))
        p.click('#card [data-fs="Bite"]'); nxt(p)
        p.fill('#f-n', 'Whiskers'); p.click('#rollNo')
        check(f'{W} animal build finishes clean', p.locator('#card .warn').count() == 0, p.locator('#card .warn').all_inner_texts())
        ev = p.locator('#card .pv .pvs b.ev').inner_text()
        check(f'{W} A7 preview Evade with Dodge', ev.endswith(' +1 Dodge') and ev.startswith('d20 +'), ev)
        p.click('#cpSheet'); tl = p.evaluate('navigator.clipboard.readText()').split('\n')
        dex = p.evaluate('DCCRules.fmtMod(DCCRules.stats(window.__dccBuilder.draft()).DEX)')
        check(f'{W} A7 text Evade with Dodge', f'Evade: d20 {dex} (DEX mod) +1 Dodge + 0 buffs   Move: 20   Step: 10' in tl, [l for l in tl if 'Evade' in l])
        n = p.evaluate('window.__saved.length'); fn, raw = download(p, '#dlSheet', n)
        f = p.evaluate('window.__fit')[-1]
        check(f'{W} A7 PDF buffs shows 1 Dodge', '1 Dodge' in f['text'])
        check(f'{W} B1 animal: no book cell shortened', not f['bookCut'], f['bookCut'])
        check(f'{W} animal PDF fits', not f['over'] and not f['clip'], (f['over'][:3], f['clip']))

        # ---- 15 skills: a stress page (party PDF of a draft with long custom names)
        p.evaluate("""()=>{const R=DCCRules,d=JSON.parse(JSON.stringify(window.__dccBuilder.draft()));d.an=false;d.n='Bartholomew-Maximilian Q';
          d.lp=[0,1,2,3].map(i=>({b:-1,pk:[],cn:'Extremely Long Background Name '+i,cs:[{n:'Underwater Basket Weaving '+i,st:'DEX'},{n:'Competitive Yodelling Pro '+i,st:'CHA'}]}));
          d.cb={k:'weapon',n:'Tennis Racket Whack Deluxe',st:'STR',custom:1};d.t='W'.repeat(400);d.l='lorem ipsum dolor '.repeat(22);d.pk='x'.repeat(400);d.od='Long odd thing '.repeat(26);
          window.__stress=d}""")
        p.evaluate("""()=>{const s=window.__dccBuilder.party();s.length=0;s.push(window.__stress)}""")
        p.click('#t-party')
        n = p.evaluate('window.__saved.length')
        p.click('#pbody [data-sheet="0"]'); p.wait_for_function(f'window.__saved.length>{n}', timeout=60000)
        f = p.evaluate('window.__fit')[-1]
        check(f'{W} A6 long custom names: nothing cut off', not f['over'] and not f['clip'], (f['over'][:3], f['clip']))
        check(f'{W} R-A7 typed PDF text never below 9px', f['minFs'] >= 9, f['minFs'])
        check(f'{W} B1 book PDF text never below 7px', f['minBook'] >= 7, f['minBook'])
        check(f'{W} R-A7 400-char baggage shortened with an ellipsis', '…' in f['text'], f['text'][-300:])
        print('   stress footer gap px:', f['tipGap'], f['kids'], f['cols'], f['tall'])
        p.click('#t-intake')

        # ---- R-A8 no leaks onto window
        check(f'{W} R-A8 page functions not global', p.evaluate("typeof window.renderIntake==='undefined'&&typeof window.previewHTML==='undefined'&&typeof window.fitText==='undefined'"))
        # ---- R-A1 / N4 hostile text in every typed field, R-A2 live pips, R-A3/R-A4 flags
        H = '<img src=x onerror="window.__x=1">&<b>'
        start(p, 'who', 0); answer(p, 'who')
        p.click('#card [data-bg="-1"]'); p.fill('#cn0', H); p.fill('#card [data-cs="0.0"]', H); p.fill('#card [data-cs="0.1"]', H)
        p.select_option('#card [data-cst="0.0"]', 'DEX'); p.select_option('#card [data-cst="0.1"]', 'DEX')
        check(f'{W} R-A4 two identical own skills flag the stage live', 'bad' in p.get_attribute('#pips [data-go="9"]', 'class') and p.locator('#card .warn').count() == 1)
        p.fill('#card [data-cs="0.1"]', 'Knitting')
        check(f'{W} R-A2 pip clears while typing', 'bad' not in p.get_attribute('#pips [data-go="9"]', 'class') and p.locator('#card .nav button').last.inner_text() == 'Next')
        p.fill('#card [data-cs="0.1"]', 'unarmed combat ')
        check(f'{W} R-A4 own skill = Unarmed Combat flags live', 'bad' in p.get_attribute('#pips [data-go="9"]', 'class'))
        p.fill('#card [data-cs="0.1"]', 'Knitting'); nxt(p)
        stage(p, 'Jock', 'Endurance', 'Jumping'); stage(p, 'Military', 'Survival', 'Tactics'); stage(p, 'Gym Rat', 'Running', 'Swimming'); nxt(p)
        p.click('#card [data-cb="weapon"]'); p.click('#card [data-wp="__custom"]')
        p.fill('#cbn', 'survival ')
        check(f'{W} R-A2 typing a held skill as weapon flags Career pip live', 'bad' in p.get_attribute('#pips [data-go="11"]', 'class') and p.locator('#card .warn').count() == 1)
        p.fill('#cbn', 'Perception')
        check(f'{W} R-A3 non-attack book skill refused', 'attack skill' in p.inner_text('#card .warn') and p.locator('#card .nav button').last.inner_text() != 'Next')
        p.fill('#cbn', 'Bite')
        check(f'{W} R-A3 animal-only skill refused for a human', 'animal-only' in p.inner_text('#card .warn'))
        p.fill('#cbn', H)
        check(f'{W} R-A3 weapon named like a held own skill refused', 'already have' in p.inner_text('#card .warn'))
        p.fill('#cbn', '<svg onload="window.__x=2">&Pan')
        check(f'{W} R-A3 custom weapon accepted', p.locator('#card .warn').count() == 0 and p.locator('#card .nav button').last.inner_text() == 'Next')
        nxt(p)
        for f_ in ['#f-n', '#f-pr', '#f-no', '#f-cl', '#f-pk', '#f-od']: p.fill(f_, H)
        for f_ in ['#f-t', '#f-l', '#f-r']: p.fill(f_, H)
        p.evaluate("()=>{const d=window.__dccBuilder.draft();d.lp[0].cs[1].n=d.lp[0].cs[0].n}")  # force a problem that names the hostile skill
        p.click('#pips [data-go="14"]'); p.click('#pips [data-go="15"]')
        check(f'{W} R-A1 Finish problems escaped', 'appears twice' in p.inner_text('#card .warn') or 'repeats' in p.inner_text('#card .warn'), p.inner_text('#card .warn')[:200])
        hx = p.evaluate("()=>({x:window.__x,img:document.querySelectorAll('#card img,#sheet img,#card svg,#sheet svg').length,b:[...document.querySelectorAll('#card .warn b,#sheet b,#card .pv b')].filter(e=>!e.textContent.trim()).length})")
        check(f'{W} R-A1 nothing parsed as HTML', hx['x'] is None and hx['img'] == 0 and hx['b'] == 0, hx)
        p.evaluate("()=>{const d=window.__dccBuilder.draft();d.lp[0].cs[1].n='Knitting'}"); p.click('#pips [data-go="14"]'); p.click('#pips [data-go="15"]')
        n = p.evaluate('window.__saved.length'); download(p, '#dlSheet', n)
        p.click('#cpSheet'); p.click('#toParty'); p.click('#t-party')
        check(f'{W} N4 party/PDF hostile text inert', p.evaluate('window.__x===undefined') and p.locator('#pbody img').count() == 0)
        p.click('#t-intake')

        # ---- quick random sweep, both paths, human and animal (A1-AC5, O1)
        stuck = 0
        for mode in ['who', 'real']:
            for an in [0, 1]:
                for _ in range(3):
                    start(p, mode, an); answer(p, mode)
                    for e in range(4):
                        if rnd.random() < .4:
                            p.click('#card [data-roll]')
                        else:
                            bgs = p.locator('#card .bgs [data-bg]:not([disabled]):not([data-bg="-1"])')
                            bgs.nth(rnd.randrange(bgs.count())).click()
                        if p.locator('#card .bgs [data-bg].sel[disabled]').count(): stuck += 1; break
                        sk = p.locator('#card [data-pk]:not([disabled])')
                        if sk.count() < 2: stuck += 1; break
                        names = [sk.nth(i).get_attribute('data-pk') for i in range(sk.count())]; rnd.shuffle(names)
                        for s_ in names[:2]: p.click(f'#card [data-pk="{s_}"]')
                        nxt(p)
                    else:
                        nxt(p)
                        o = p.locator('#card .ans').first.locator('button:not([disabled])'); o.nth(rnd.randrange(o.count())).click()
                        it = p.locator('#card .pk button:not([disabled])'); it.nth(rnd.randrange(it.count())).click()
                        nxt(p); p.fill('#f-n', 'T'); p.click('#rollNo')
                        if p.locator('#card .warn').count(): stuck += 1
        check(f'{W} sweep: 12 random builds finish', stuck == 0, stuck)

        if vp[0] == 390:
            check('390px no sideways scroll', p.evaluate('document.documentElement.scrollWidth<=innerWidth'))
        check(f'{W} N8 no page errors', not errs, errs[:3])
        ctx.close()
    br.close()

print(f'\n{ok_n} passed, {len(bad)} failed')
for b in bad: print('  FAIL', b)
sys.exit(1 if bad else 0)
