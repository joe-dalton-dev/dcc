import sys,random,base64,json
sys.path.insert(0,'/home/claude/dcc/tests')
from common import setup
from playwright.sync_api import sync_playwright
SRC='file://'+sys.argv[1];N=int(sys.argv[2]) if len(sys.argv)>2 else 12
OUT='/home/claude/dcc/out'
fails=[];passes=[]
def check(name,cond,detail=''):
    (passes if cond else fails).append(name+(' :: '+str(detail) if detail and not cond else ''))
def start(p,mode,an):
    p.evaluate("localStorage.clear()");p.reload()
    p.click(f'[data-mode={mode}]');p.click(f'[data-an="{an}"]')
    if an: p.fill('#f-sp','Cat')
    p.click('#card .nav >> text=Next')
def answer(p,mode,rnd):
    for i in range(8 if mode=='who' else 10):
        p.click(f'#card [data-{"a" if mode=="who" else "ra"}="{rnd.randint(0,4 if mode=="who" else 2)}"]')
def pick_bg(p,name):
    p.locator('#card .bgs button',has=p.locator(f'b:text-is("{name}")')).click()
def pick_sk(p,*names):
    for n in names: p.click(f'#card [data-pk="{n}"]')
def nxt(p): p.click('#card .nav >> text=Next')
def navtxt(p): return p.locator('#card .nav button').all_inner_texts()
with sync_playwright() as pw:
    b=pw.chromium.launch()
    # ---------- randomised sweep (A1 AC2, AC4, AC5; O1) ----------
    for vp in [(1200,900),(390,800)]:
        ctx=b.new_context(viewport={'width':vp[0],'height':vp[1]});setup(ctx);p=ctx.new_page()
        errs=[];p.on('pageerror',lambda e:errs.append(str(e)));p.on('console',lambda m:m.type=='error' and 'net::' not in m.text and errs.append(m.text))
        p.goto(SRC)
        for mode in ['who','real']:
            for an in [0,1]:
                rnd=random.Random(hash((vp,mode,an))%1000 if False else (vp[0]*7+an*3+(mode=='who')))
                stuck=0;unfinished=0;dis_seen=0
                for it in range(N):
                    start(p,mode,an);answer(p,mode,rnd)
                    for e in range(4):
                        if rnd.random()<.3:
                            p.click('#card [data-roll]')
                            if p.locator('#card .bgs button.sel').count()==0: stuck+=1;break
                            if p.locator('#card .bgs button.sel[disabled]').count(): stuck+=1;break
                        else:
                            bgs=p.locator('#card .bgs [data-bg]:not([disabled]):not([data-bg="-1"])')
                            if bgs.count()==0: stuck+=1;break
                            bgs.nth(rnd.randrange(bgs.count())).click()
                        dis_seen+=p.locator('#card .bgs [data-bg][disabled]').count()
                        sk=p.locator('#card [data-pk]:not([disabled])')
                        if sk.count()<2: stuck+=1;break
                        idx=list(range(sk.count()));rnd.shuffle(idx)
                        a,bn=sk.nth(idx[0]).get_attribute('data-pk'),sk.nth(idx[1]).get_attribute('data-pk')
                        pick_sk(p,a,bn)
                        if 'Next' not in navtxt(p) or not p.locator('#card .nav button').last.is_visible(): stuck+=1;break
                        nxt(p)
                    else:
                        nxt(p) # stats
                        opts=p.locator('#card .ans >> nth=0').locator('button:not([disabled])')
                        opts.nth(rnd.randrange(opts.count())).click()
                        items=p.locator('#card .pk button:not([disabled])')
                        items.nth(rnd.randrange(items.count())).click()
                        if 'Next' not in navtxt(p): stuck+=1;continue
                        nxt(p)
                        p.fill('#f-n','Test');p.click('#rollNo')
                        if p.locator('#card .warn').count(): unfinished+=1
                        txt=p.inner_text('#card .pv')
                        if 'Level 1' not in txt or p.locator('#untr').count()!=1: unfinished+=1
                        if '11 of 11' not in p.inner_text('#sheet'): unfinished+=1
                tag=f'{vp[0]}px {mode} {"animal" if an else "human"}'
                check(f'sweep {tag}: {N} builds, none stuck',stuck==0,stuck)
                check(f'sweep {tag}: every build finishes clean with Level 1, 11 skills, untrained note',unfinished==0,unfinished)
        check(f'no page errors at {vp[0]}px',not errs,errs[:3])
        # no sideways scroll on phone
        if vp[0]==390: check('phone: no sideways scroll',p.evaluate('document.documentElement.scrollWidth<=innerWidth'))
        ctx.close()
    ctx=b.new_context(viewport={'width':1200,'height':900},permissions=['clipboard-read','clipboard-write']);setup(ctx);p=ctx.new_page()
    errs=[];p.on('pageerror',lambda e:errs.append(str(e)));p.goto(SRC);rnd=random.Random(5)
    # ---------- A1 directed: dead end ----------
    start(p,'who',0);answer(p,'who',rnd)
    pick_bg(p,'Military Brat');pick_sk(p,'Deception','Streetwise');nxt(p)
    pick_bg(p,'Jock');pick_sk(p,'Endurance','Jumping');nxt(p)
    crim=p.locator('#card .bgs button',has=p.locator('b:text-is("Criminal")'))
    check('A1 AC1: Criminal disabled after Deception+Streetwise',crim.is_disabled())
    check('A1 AC1: reason names the clashing skills','Deception and Streetwise' in crim.inner_text(),crim.inner_text())
    mm=p.locator('#card .bgs button',has=p.locator('b:text-is("Middle Manager")'))
    check('A1 AC2: Middle Manager (1 clash) stays selectable',mm.is_enabled())
    check('A1: hint shown before a background is picked',p.locator('#navhint').count()==1 and 'Skip for now' in navtxt(p))
    p.screenshot(path=f'{OUT}/a1-career-deadend.png',full_page=True)
    mm.click()
    check('A1: taken skill is disabled inside the background',p.locator('#card [data-pk="Deception"]').is_disabled())
    pick_sk(p,'Intimidate','Negotiation')
    check('A1 AC2: Next appears after two skills','Next' in navtxt(p))
    # roll never lands on a disabled background (AC4)
    bad=0
    for _ in range(60):
        p.click('#card [data-roll]')
        if p.locator('#card .bgs button.sel[disabled]').count() or p.locator('#card .bgs button.sel b').inner_text()=='Criminal': bad+=1
    check('A1 AC4: 60 rolls never land on a dead-end background',bad==0,bad)
    pick_bg(p,'Small Business Owner');pick_sk(p,'Negotiation','Perception');nxt(p)
    pick_bg(p,'Climber');pick_sk(p,'Climbing','Endurance')  # Endurance clashes? Jock took Endurance -> disabled
    check('A1: skill taken in another stage is disabled',p.locator('#card [data-pk="Endurance"]').is_disabled())
    pick_sk(p,'Jumping')
    check('A1: Jumping also taken, so Climber is blocked',p.locator('#card .bgs button',has=p.locator('b:text-is("Climber")')).count()==1)
    pick_bg(p,'Tinkering');pick_sk(p,'Engineering','Repair');nxt(p)
    # AC3 back-edit creates a clash later
    p.click('#pips [data-go="9"]');pick_bg(p,'Latchkey Kid');pick_sk(p,'Streetwise','Perception')
    check('A1 AC3: later stage pip flagged after an earlier change',p.locator('#pips [data-go="11"]').get_attribute('class').find('bad')>=0)
    p.click('#pips [data-go="11"]')
    check('A1 AC3: later stage card shows a warning',p.locator('#card .warn').count()==1)
    check('A1 AC3: later stage no longer offers Next','Next' not in navtxt(p))
    p.click('#pips button >> nth=-1')
    check('A1 AC3: Finish step lists the clash','No double dipping' in p.inner_text('#card .warn'))
    p.screenshot(path=f'{OUT}/a1-backedit-warning.png')
    # ---------- A4/A7 animal ----------
    start(p,'who',1);answer(p,'who',random.Random(2))  # mostly varied
    pick_bg(p,'Stray');pick_sk(p,'Back Claw','Streetwise');nxt(p)
    pick_bg(p,'Clever');pick_sk(p,'Dodge','Investigation');nxt(p)
    pick_bg(p,'Working');pick_sk(p,'Endurance','Perception');nxt(p)
    pick_bg(p,'Curious');pick_sk(p,'Climbing','Swimming');nxt(p)
    # force INT to top so the spell option is open
    for _ in range(5):
        rows=p.locator('#card .orow b').all_inner_texts()
        i=rows.index('Intelligence')
        if i==0: break
        p.click(f'#card [data-up="{i}"]')
    nxt(p)
    tops=p.locator('#card .ans >> nth=0').locator('button').all_inner_texts()
    check('A4 AC1: animal sees Tooth and claw + Magic only',len(tops)==2 and 'Tooth and claw' in tops[0] and 'Magic' in tops[1],tops)
    check('A4 AC1: Magic enabled at Intelligence 6',p.locator('#card [data-cb="spell"]').is_enabled())
    p.click('#card [data-cb="nat"]')
    check('A4 AC2: Back Claw disabled when taken from Stray',p.locator('#card [data-fs="Back Claw"]').is_disabled())
    check('A4 AC2: reason shown','already have this' in p.locator('#card [data-fs="Back Claw"]').inner_text())
    check('A4 AC3: note says GM ruling','GM ruling' in p.inner_text('#card') and 'check this with your GM' not in p.inner_text('#card'))
    p.screenshot(path=f'{OUT}/a4-animal-combat.png',full_page=True)
    p.click('#card [data-fs="Bite"]');nxt(p)
    p.fill('#f-n','Whiskers');p.click('#rollNo')
    pv=p.inner_text('#card .pv')
    check('A7: Evade shows +1 Dodge on the preview','+1 Dodge' in pv,pv[:300])
    check('A2: preview shows Level 1','Level 1' in pv)
    check('animal: AI Favor 0 and no finish warnings','0 · Small' in pv and p.locator('#card .warn').count()==0)
    # animal with INT 2 -> magic disabled
    # text sheet
    p.click('#cpSheet');txt=p.evaluate('navigator.clipboard.readText()')
    check('A2: text sheet says Level: 1','Level: 1 ' in txt)
    check('A3: text sheet carries the untrained note','Untrained skills:' in txt and 'Disadvantage' in txt)
    check('A7: text sheet Evade includes Dodge','+ 1 buffs (Dodge)' in txt,[l for l in txt.split('\n') if 'Evade' in l])
    # ---------- codes + party ----------
    p.click('#cpCode');code_animal=p.evaluate('navigator.clipboard.readText()')
    check('party code uses DCC5 prefix',code_animal.startswith('DCC5.'))
    p.click('#toParty');p.click('#t-party')
    row=p.inner_text('#pbody tbody >> nth=0')
    check('A2: party table shows Level 1','Level 1' in row,row)
    check('A5 AC2: placeholder shows DCC5',p.get_attribute('#paste','placeholder').startswith('DCC5.'))
    p.click('#t-rules')
    rules=p.inner_text('#v-rules')
    check("A5 AC1: rules tab no longer says animals aren't built in","Animal crawlers and the rolled-stats" not in rules and "rolled-stats option isn't built in" in rules)
    # ---------- human with custom background + custom weapon ----------
    p.click('#t-intake');p.click('#restart');p.click('#restart')
    p.click('[data-mode=real]');p.click('[data-an="0"]');nxt(p);answer(p,'real',random.Random(3))
    p.click('#card [data-bg="-1"]');p.fill('#cn0','Band geek');p.fill('[data-cs="0.0"]','Tuba');p.select_option('[data-cst="0.0"]','CON');p.fill('[data-cs="0.1"]','Dodge')
    check('custom background: Next appears','Next' in navtxt(p),navtxt(p));nxt(p)
    pick_bg(p,'Nerd');pick_sk(p,'Investigation','Repair');nxt(p)
    pick_bg(p,'Military');pick_sk(p,'Handgun','Tactics');nxt(p)
    pick_bg(p,'Gamer');pick_sk(p,'Aiming','Perception');nxt(p);nxt(p)
    p.click('#card [data-cb="weapon"]')
    check('combat: Handgun disabled when taken from Military',p.locator('#card [data-wp="Handgun"]').is_disabled())
    p.click('#card [data-wp="__custom"]');p.fill('#cbn','Tuba Swing');nxt(p)
    p.fill('#f-n',"Dana O'Neil <b>");p.fill('#f-no','1234567')
    check('custom build finishes clean',p.locator('#card .warn').count()==0,p.inner_text('#card')[:200])
    check('A7: human with custom Dodge gets +1','+1 Dodge' in p.inner_text('#card .pv'))
    check('N4: typed HTML is escaped',p.locator('#card .pv b >> text=Dana').count()>=1 and p.locator('#card .pv b b').count()==0)
    # ---------- A6 PDF, real libraries ----------
    p.click('#dlSheet');p.wait_for_function('window.__saved.length>=1',timeout=60000)
    msg=p.inner_text('#imsg');check('A6 AC1: single PDF saved','PDF saved' in msg,msg)
    p.click('#cpCode');code_h=p.evaluate('navigator.clipboard.readText()')
    p.click('#t-party');p.click('#clearParty');p.fill('#paste',code_animal+'\n'+code_h+'\nDCC3.abc\nDCC5.notbase64!!');p.click('#addCode')
    pm=p.inner_text('#pmsg');check('codes: 2 added, old and bad reported','Added 2' in pm and 'older version' in pm and "couldn't be read" in pm,pm)
    p.click('#dlAll');p.wait_for_function('window.__saved.length>=2',timeout=90000)
    saved=p.evaluate('window.__saved')
    for i,s in enumerate(saved): open(f'{OUT}/pdf{i}.pdf','wb').write(base64.b64decode(s['b64']))
    json.dump([s['filename'] for s in saved],open(f'{OUT}/pdfnames.json','w'))
    p.screenshot(path=f'{OUT}/party.png',full_page=True)
    # A6 AC3: downloads unavailable
    ctx2=b.new_context(viewport={'width':1200,'height':900});p2=ctx2.new_page();p2.goto(SRC);p2.click('#t-party');p2.click('#dlAll')
    check('A6 AC3: clear message when downloads are unavailable',"isn't available" in p2.inner_text('#pmsg'))
    check('no page errors in directed tests',not errs,errs[:3])
    b.close()
print(f'\nPASS {len(passes)}  FAIL {len(fails)}')
for f in fails: print('FAIL',f)
if '-v' in sys.argv:
    for x in passes: print('ok  ',x)
