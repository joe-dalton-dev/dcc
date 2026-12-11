"""Tracker smoke run (builder's own check, not the acceptance suite).
Usage: python3 scripts/smoke_tracker.py [dist/tracker.html]
Imports DCC5 codes made with DCCRules.encode, takes damage, heals, rests, rolls with typed and app dice,
casts spells, exports/imports DCT1, reloads, blocks storage, and checks 390 px width. Saves screenshots to reports/shots/."""
import sys, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tests', 'support'))
from common import setup  # read-only use of the shared Playwright setup
import rules_gate  # noqa: E402

rules_gate.install()  # N3-AC4: every context pre-sets dccRules.v1.owned (file mode: page.evaluate, then reload)
from playwright.sync_api import sync_playwright

PAGE = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'dist', 'tracker.html'))
URL = 'file://' + PAGE
SHOTS = os.path.join(ROOT, 'reports', 'shots'); os.makedirs(SHOTS, exist_ok=True)
ok_n = 0; bad = []
MINUS = '−'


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


DRAFTS = r"""
const base = p => Object.assign({an:false,sp:'',sz:'Small',pr:'',t:'',l:'',r:'',cl:'',pk:'',od:''}, p, {lp:p.lp.map(L=>Object.assign({pk:[],cn:'',cs:[{n:'',st:''},{n:'',st:''}]},L))});
const D = {
 dana: base({m:'who',n:'Dana',no:'2041187',a:[4,0,0,0,0,4,0,4],lp:[{b:2,pk:['Escape Artist','Running']},{b:5,pk:['Jumping','Throwing']},{b:11,pk:['Survival','Tactics']},{b:8,pk:['Climbing','Endurance']}],ord:null,cb:{k:'weapon',n:'Warhammer',st:'STR'}}),
 marcus: base({m:'who',n:'Marcus',no:'1650302',a:[2,3,2,4,2,3,2,3],lp:[{b:5,pk:['Fabricate','Engineering']},{b:10,pk:['Investigation','Repair']},{b:3,pk:['Detect Lies','First Aid']},{b:3,pk:['Aiming','Perception']}],ord:null,cb:{k:'spell',n:'Fire Fingers',st:'INT'}}),
 sam: base({m:'real',n:'Sam <b>x</b>',no:'8887123',ra:[2,2,1,1,2,1,0,1,1,0],lp:[{b:7,pk:['Climbing','Swimming']},{b:0,pk:['Animal Handling','Tracking']},{b:-1,cn:'Welder',cs:[{n:'Welding',st:'DEX'},{n:'Fabricate',st:''}]},{b:-1,cn:'Fly fishing',cs:[{n:'Fly Tying',st:'DEX'},{n:'Survival',st:''}]}],ord:null,cb:{k:'fist',n:'Noggin Nocker',st:'STR'}}),
 rosa: base({m:'who',n:'Rosa',no:'7710244',a:[0,1,2,3,4,0,1,2],lp:[{b:0,pk:['Streetwise','Perception']},{b:3,pk:['Negotiation','Taunt']},{b:0,pk:['Deception','Stealth']},{b:4,pk:['Running','Endurance']}],ord:null,cb:{k:'weapon',n:'Tire Iron',st:'STR'}})
};
const out = {}; for (const k in D) out[k] = DCCRules.encode(D[k]); return out;
"""


def T(p, tid):
    return p.get_by_test_id(tid)


def no_hscroll(p):
    return p.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')


def imp(p, codes):
    T(p, 'tab-party').click()
    T(p, 'import-code').fill('\n'.join(codes))
    T(p, 'import-add').click()


with sync_playwright() as pw:
    br = pw.chromium.launch()
    ctx = br.new_context(viewport={'width': 390, 'height': 800})
    setup(ctx)
    p = ctx.new_page(); errs = watch(p)
    p.goto(URL); p.wait_for_load_state('networkidle')
    codes = p.evaluate('(() => {' + DRAFTS + '})()')
    check('page title', p.title() == 'Party Tracker')
    check('empty party shown', T(p, 'party-empty').is_visible())

    # B1-AC2 old and bad codes
    imp(p, ['DCC3.eyJhIjoxfQ==', codes['dana']])
    m = T(p, 'import-msg')
    check('B1-AC2 old code refused with reason', m.get_attribute('data-kind') == 'error' and 'old' in m.inner_text(), m.inner_text())
    check('B1-AC2 nothing added', p.evaluate('__dccTracker.records().length') == 0)
    check('B1-AC2 nothing stored', p.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('dccTracker.v1.crawler.')).length") == 0)
    imp(p, [codes['dana'][:-12] + 'xxxx'])
    check('B1-AC2 damaged code refused', 'damaged' in T(p, 'import-msg').inner_text() or 'not a crawler' in T(p, 'import-msg').inner_text(), T(p, 'import-msg').inner_text())

    # B1-AC1 import several
    imp(p, [codes['dana'], codes['marcus'], codes['sam']])
    check('B1-AC1 three added', p.evaluate('__dccTracker.records().length') == 3, T(p, 'import-msg').inner_text())
    same = p.evaluate("""(codes) => __dccTracker.records().every((r,i) => { const d = DCCRules.decode(codes[i]); const st = DCCRules.stats(d), dv = DCCRules.derived(d), sk = DCCRules.skills(d);
      const pd = DCCPlay.derive(r); return DCCRules.STATS.every(t => r.stats[t].enh === st[t]) && pd.slotValue === dv.slotValue && pd.health === dv.health && pd.maxMana === dv.maxMana && pd.evadeBonus === dv.evadeBonus && r.state.aiFavor === dv.aiFavor
      && r.skills.length === sk.length && r.skills.every((s,j) => s.n === sk[j].n && s.rk === sk[j].rk); })""", [codes['dana'], codes['marcus'], codes['sam']])
    check('B1-AC1 values identical to builder rules', same)
    check('N4 escaped name', '<b>x</b>' in T(p, 'tab-party').evaluate('() => document.body.innerText') and p.locator('b:text-is("x")').count() == 0)

    # B1-AC4 duplicate
    imp(p, [codes['dana']])
    check('B1-AC4 duplicate asks', T(p, 'dup-prompt').is_visible())
    T(p, 'dup-keep').click()
    check('B1-AC4 keep leaves 3', p.evaluate('__dccTracker.records().length') == 3)
    # B16-AC2 custom weapon
    imp(p, [codes['rosa']])
    check('B16-AC2 custom weapon prompt', T(p, 'cw-prompt').is_visible())
    T(p, 'cw-die-1d8').click(); T(p, 'cw-stat-STR').click()
    check('B16-AC2 preview', '1d8' in T(p, 'cw-preview').inner_text(), T(p, 'cw-preview').inner_text())
    T(p, 'cw-confirm').click()
    cw = p.evaluate("__dccTracker.records().find(r=>r.identity.name==='Rosa').attacks")
    check('B16-AC2 stored once', cw.get('Tire Iron') == {'die': '1d8', 'stat': 'STR'}, cw)
    check('no sideways scroll on party', no_hscroll(p))

    # select Dana
    p.locator('[data-testid=party-row]', has_text='Dana').click()
    check('B2-AC1 status shows', T(p, 'health-now').inner_text() == '20/20' and T(p, 'mana-now').inner_text() == '5/5' and T(p, 'evade-value').inner_text() == 'd20 +2',
          [T(p, 'health-now').inner_text(), T(p, 'mana-now').inner_text(), T(p, 'evade-value').inner_text()])
    check('B2-AC1 ten slots with values and %', T(p, 'health-slot').count() == 10 and '10%' in T(p, 'health-slot').first.inner_text())
    check('B20-AC4 Popularity hidden on Floor 1', T(p, 'pop-row').count() == 0)
    check('B2-AC2 no sideways scroll', no_hscroll(p))
    p.screenshot(path=os.path.join(SHOTS, 'tracker-390-status.png'), full_page=True)

    # B3 damage
    T(p, 'open-damage').click()
    T(p, 'dmg-amount').fill('14'); T(p, 'dmg-dr').fill('2')
    w = T(p, 'dmg-working').inner_text()
    check('B3-AC3 working', f'14 {MINUS} 2 DR = 12' in w and '6 slots' in w, w)
    T(p, 'evade-major').click()
    w = T(p, 'dmg-working').inner_text()
    check('Evade Major Fail before DR', '14 + 1 Floor = 15' in w and '6 slots' in w, w)
    T(p, 'evade-none').click()
    p.screenshot(path=os.path.join(SHOTS, 'tracker-390-damage.png'), full_page=False)
    T(p, 'dmg-apply').click()
    check('B3 4/10 after 6 slots', T(p, 'health-slots').inner_text() == '4 of 10 slots' and 'yellow' in T(p, 'health-band').inner_text(), T(p, 'health-band').inner_text())
    T(p, 'undo').click()
    check('B3-AC5 undo', T(p, 'health-slots').inner_text() == '10 of 10 slots')
    # to Dying
    T(p, 'open-damage').click(); T(p, 'dmg-amount').fill('40'); T(p, 'dmg-apply').click()
    check('B3-AC4 Dying with CON mod countdown', T(p, 'dying-count').inner_text() == '2', T(p, 'dying-count').inner_text() if T(p, 'dying-count').count() else 'none')
    T(p, 'dying-tick').click()
    check('B3-AC4 tick', T(p, 'dying-count').inner_text() == '1')
    check('B5-AC5 can\'t cast Heal while Dying', T(p, 'status-cast-heal').is_disabled())
    T(p, 'tab-roll').click()
    check('B3-AC4 no rolls while Dying', T(p, 'roll-blocked-dying').is_visible() and T(p, 'roll-go').count() == 0)
    T(p, 'tab-status').click()
    T(p, 'open-heal').click(); T(p, 'heal-amount').fill('1'); T(p, 'heal-apply').click()
    check('B4-AC1 heal ends Dying', T(p, 'dying-banner').count() == 0 and p.evaluate('__dccTracker.current().state.dying') is None)
    HEAL_IDS = {'heal-amount', 'heal-minus', 'heal-plus', 'heal-apply', 'heal-cast', 'mana-amount', 'mana-restore', 'mana-full',
                'rest-hour', 'rest-short', 'rest-long', 'rest-day', 'heal-msg', 'sheet-close'}
    ids = set(p.evaluate("[...document.querySelectorAll('[data-testid=sheet-heal] [data-testid]')].map(e => e.dataset.testid)"))
    check('C1-AC1 heal sheet holds only the listed controls', ids == HEAL_IDS, sorted(ids ^ HEAL_IDS))
    T(p, 'heal-amount').fill('8'); T(p, 'heal-apply').click()
    check('C1-AC2 heal 8 → 9/10', p.evaluate('10-__dccTracker.current().state.slotsLost') == 9)
    T(p, 'heal-amount').fill('5'); T(p, 'heal-apply').click()
    check('B4-AC1 never over 10, cap shown', p.evaluate('__dccTracker.current().state.slotsLost') == 0 and 'over the cap' in T(p, 'heal-msg').inner_text(), T(p, 'heal-msg').inner_text())
    T(p, 'sheet-close').click()

    # B5 attack with typed dice
    p.locator('[data-testid=attack-roll][data-name=Warhammer]').click()
    check('Roll opens on Warhammer', T(p, 'roll-option').filter(has_text='Warhammer').get_attribute('aria-pressed') == 'true')
    T(p, 'dice-typed').click(); T(p, 'typed-d20-1').fill('21'); T(p, 'roll-go').click()
    check('B8-AC2 out of range refused', T(p, 'typed-error').is_visible())
    T(p, 'typed-d20-1').fill('20'); T(p, 'roll-go').click()
    check('B6 nat 20 picks crit', T(p, 'degree-crit').get_attribute('aria-pressed') == 'true' and T(p, 'degree-success').is_disabled())
    check('B5-AC1 total 20+3+3', T(p, 'result-total').inner_text() == '26', T(p, 'result-total').inner_text())
    check('B7-AC1 tick', T(p, 'tick-msg').is_visible() and p.evaluate("__dccTracker.current().skills.find(s=>s.n==='Warhammer').tick"))
    check('B8-AC1 typed mode asks for damage dice first', T(p, 'damage-total').count() == 0 and T(p, 'typed-base-2').is_visible())
    T(p, 'typed-base-1').fill('7'); T(p, 'typed-base-2').fill('4'); T(p, 'typed-rank-1').fill('2'); T(p, 'damage-typed-go').click()
    dw = T(p, 'damage-working').inner_text()
    check('B5-AC3 crit doubles base only', dw.startswith('base die doubled: 2d10') and '1d2 [2]' in dw and '+ 3 STR' in dw, dw)
    check('B5-AC3 typed crit damage 7+4+2+3=16', T(p, 'damage-total').inner_text() == '16', T(p, 'damage-total').inner_text())
    lg = p.evaluate('__dccTracker.log()')
    check('B8-AC2 typed in log', lg[0]['typed'] and lg[1]['typed'] and lg[1]['degree'] == 'Critical Hit', lg[:2])
    p.screenshot(path=os.path.join(SHOTS, 'tracker-390-roll.png'), full_page=True)
    T(p, 'roll-done').click()

    # app dice, Advantage, target, mod, standing
    p.evaluate('__dccTracker.setRng(() => 0.5)')
    T(p, 'dice-app').click(); T(p, 'roll-adv').click(); T(p, 'roll-mod-plus').click(); T(p, 'roll-target').fill('12')
    T(p, 'roll-go').click()
    check('B5-AC1 adv two dice', T(p, 'result-d20').count() == 2)
    check('B14-AC1 mod in total 11+3+3+1', T(p, 'result-total').inner_text() == '18', T(p, 'result-total').inner_text())
    check('B6-AC2 target picks success', T(p, 'degree-success').get_attribute('aria-pressed') == 'true')
    check('B5-AC2 damage 1d10+1d2+3', T(p, 'damage-total').inner_text() == str(6 + 2 + 3), T(p, 'damage-working').inner_text())
    T(p, 'degree-amazing').click()
    check('B5-AC3 Amazing adds Floor', T(p, 'damage-total').inner_text() == '12', T(p, 'damage-working').inner_text())
    T(p, 'ai-reroll').click()
    check('B9-AC1 reroll spends favor', p.evaluate('__dccTracker.current().state.aiFavor') == 0 and T(p, 'ai-reroll').is_disabled())
    check('B9-AC1 reroll whole roll (2 dice)', T(p, 'result-d20').count() == 2)
    T(p, 'roll-done').click(); T(p, 'roll-adv').click(); T(p, 'roll-target').fill('')
    # untrained
    T(p, 'untrained-pick').select_option('Longsword'); T(p, 'roll-go').click()
    check('B7-AC2 untrained disadvantage', T(p, 'result-mode').inner_text().startswith('Disadvantage'))
    T(p, 'degree-success').click()
    check('B16-AC1 untrained hit 1+STR', T(p, 'damage-total').inner_text() == '4', T(p, 'damage-working').inner_text())
    check('B7-AC2 tried untrained', 'Longsword' in p.evaluate('__dccTracker.current().state.untried'))
    T(p, 'roll-done').click()
    T(p, 'roll-kind-spell').click(); T(p, 'untrained-pick').select_option('Fire Fingers')
    check('B7-AC3 spell untrained blocked', 'untrained' in T(p, 'roll-blocked').inner_text() and T(p, 'roll-go').is_disabled())
    T(p, 'roll-kind-skill').click(); T(p, 'untrained-pick').select_option('Dodge')
    check('B7-AC3 passive untrained blocked', 'Passive' in T(p, 'roll-blocked').inner_text())
    T(p, 'roll-mod').fill('0'); T(p, 'roll-kind-stat').click(); T(p, 'roll-option').filter(has_text='Strength').click(); T(p, 'roll-go').click()
    check('B7-AC4 stat check 11+3', T(p, 'result-total').inner_text() == '14')
    T(p, 'roll-done').click()
    T(p, 'roll-kind-evade').click(); T(p, 'roll-go').click(); T(p, 'degree-amazing').click()
    check('B13-AC3 evade advantage reminder', T(p, 'evade-adv-msg').is_visible())
    T(p, 'evade-to-damage').click()
    check('B13 evade outcome carried to damage', T(p, 'evade-amazing').get_attribute('aria-pressed') == 'true')
    T(p, 'sheet-close').click()
    check('B6-AC1 difficulty chips', T(p, 'diff-stat').inner_text() == 'Stat 11' and T(p, 'diff-unopposed').inner_text() == 'Unopposed 12')
    check('no sideways scroll on roll', no_hscroll(p))

    # spells: Marcus
    T(p, 'tab-party').click(); p.locator('[data-testid=party-row]', has_text='Marcus').click()
    T(p, 'tab-roll').click(); T(p, 'roll-kind-spell').click()
    mana0 = p.evaluate('__dccTracker.current().state.mana')
    T(p, 'roll-go').click()
    check('B5-AC4 spell spends mana', p.evaluate('__dccTracker.current().state.mana') == mana0 - 3)
    T(p, 'roll-done').click()
    if mana0 - 3 < 3:
        check('B5-AC4 short mana blocked', T(p, 'roll-go').is_disabled() and 'Needs 3 mana' in T(p, 'roll-blocked').inner_text())

    # Sam: Noggin Nocker reminder
    T(p, 'tab-party').click(); p.locator('[data-testid=party-row]', has_text='Sam').click()
    T(p, 'tab-roll').click(); T(p, 'roll-kind-attack').click(); T(p, 'roll-option').filter(has_text='Noggin').click(); T(p, 'roll-go').click(); T(p, 'degree-success').click()
    check('B18-AC2 noggin offer', T(p, 'noggin-prompt').is_visible() and p.evaluate('__dccTracker.current().state.slotsLost') == 0)
    T(p, 'noggin-lose').click()
    check('B18-AC2 lose 1 slot on tap', p.evaluate('__dccTracker.current().state.slotsLost') == 1)
    T(p, 'roll-done').click()

    # B15 edits: CON enhanced
    T(p, 'tab-party').click(); p.locator('[data-testid=party-row]', has_text='Dana').click()
    T(p, 'tab-edit').click()
    T(p, 'edit-stat-CON-enh').fill('6'); T(p, 'edit-stat-CON-enh').press('Tab')
    check('B15-AC3 CON 6 → slot 3, health 30', T(p, 'edit-slot-value').inner_text() == 'Slot value 3' and T(p, 'edit-health-max').inner_text() == 'Health 30')
    T(p, 'edit-floor-plus').click()
    T(p, 'edit-undo').click()
    check('B15-AC3 undo edit', p.evaluate('__dccTracker.current().state.floor') == 1)
    T(p, 'edit-floor-plus').click()
    T(p, 'tab-status').click()
    check('B20-AC4 Popularity from Floor 2', T(p, 'pop-row').is_visible())
    T(p, 'tab-edit').click()
    T(p, 'untried-chip').first.click(); T(p, 'add-skill-go').click()
    check('B15-AC2 add skill from untried', p.evaluate("__dccTracker.current().skills.some(s=>s.n==='Longsword' && s.rk===1)"))
    check('no sideways scroll on edit', no_hscroll(p))
    p.screenshot(path=os.path.join(SHOTS, 'tracker-390-edit.png'), full_page=True)

    # B11-AC3 export / import
    before = p.evaluate('__dccTracker.current()')
    code = T(p, 'export-code').input_value()
    check('B11-AC3 DCT1 prefix', code.startswith('DCT1.'))
    T(p, 'remove-crawler').click(); T(p, 'remove-confirm').click()
    imp(p, [code])
    after = p.evaluate("__dccTracker.records().find(r=>r.identity.name==='Dana')")
    check('B11-AC3 export carries state', after and after['state'] == before['state'] and after['stats'] == before['stats'] and after['skills'] == before['skills'])
    T(p, 'tab-log').click()
    check('B10 log rows', T(p, 'log-row').count() >= 3)
    p.screenshot(path=os.path.join(SHOTS, 'tracker-390-log.png'), full_page=True)

    # B11-AC1 reload
    recs = p.evaluate('__dccTracker.records()')
    p.reload(); p.wait_for_load_state('networkidle')
    check('B11-AC1 survives reload', p.evaluate('__dccTracker.records()') == recs)
    check('N8 no console errors', not errs, errs)

    # 1200 px screenshots
    p.set_viewport_size({'width': 1200, 'height': 900})
    p.locator('[data-testid=party-row]', has_text='Dana').click() if T(p, 'tab-party').get_attribute('aria-selected') == 'true' else None
    T(p, 'tab-status').click()
    p.screenshot(path=os.path.join(SHOTS, 'tracker-1200-status.png'), full_page=True)
    T(p, 'tab-roll').click(); T(p, 'roll-kind-attack').click(); T(p, 'roll-go').click(); T(p, 'degree-success').click()
    p.screenshot(path=os.path.join(SHOTS, 'tracker-1200-roll.png'), full_page=True)
    T(p, 'tab-party').click(); p.screenshot(path=os.path.join(SHOTS, 'tracker-1200-party.png'), full_page=True)
    T(p, 'tab-edit').click(); p.screenshot(path=os.path.join(SHOTS, 'tracker-1200-edit.png'), full_page=True)
    p.emulate_media(color_scheme='dark'); T(p, 'tab-status').click()
    p.screenshot(path=os.path.join(SHOTS, 'tracker-1200-status-dark.png'), full_page=True)
    p.set_viewport_size({'width': 390, 'height': 800})
    p.screenshot(path=os.path.join(SHOTS, 'tracker-390-status-dark.png'), full_page=True)
    check('N8 no console errors (end)', not errs, errs)

    # B11-AC2 storage blocked
    ctx2 = br.new_context(viewport={'width': 390, 'height': 800}); setup(ctx2)
    ctx2.add_init_script("Storage.prototype.setItem = function(){ throw new Error('QuotaExceededError'); };")
    q = ctx2.new_page(); errs2 = watch(q)
    q.goto(URL); q.wait_for_load_state('networkidle')
    imp(q, [codes['dana']])
    check('B11-AC2 banner when save fails', T(q, 'save-banner').is_visible() and T(q, 'save-state').inner_text() == 'Not saved!')
    check('B11-AC2 banner offers code', T(q, 'save-banner-code').input_value().startswith('DCT1.'))
    q.screenshot(path=os.path.join(SHOTS, 'tracker-390-nosave.png'))
    check('N8 no errors when storage blocked', not errs2, errs2)
    check('V banner adds no sideways scroll at 390', no_hscroll(q), q.evaluate('document.documentElement.scrollWidth'))

    # R-B7 storage blocked at load: banner straight away
    ctx3 = br.new_context(viewport={'width': 390, 'height': 800}); setup(ctx3)
    ctx3.add_init_script("Object.defineProperty(window, 'localStorage', { get() { throw new Error('SecurityError'); } });")
    q3 = ctx3.new_page(); errs3 = watch(q3); q3.goto(URL); q3.wait_for_load_state('networkidle')
    check('R-B7 banner at load when storage blocked', T(q3, 'save-banner').is_visible() and T(q3, 'save-state').inner_text() == 'Not saved!')
    check('R-B7 no errors', not errs3, errs3)

    # R-B2 only crawler writes fail: banner stays even though the log write works
    ctx4 = br.new_context(viewport={'width': 390, 'height': 800}); setup(ctx4)
    q4 = ctx4.new_page(); errs4 = watch(q4); q4.goto(URL); q4.wait_for_load_state('networkidle')
    imp(q4, [codes['dana']])
    q4.evaluate("(() => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('dccTracker.v1.crawler.')) throw new Error('quota'); return o.call(this, k, v); }; })()")
    T(q4, 'tab-roll').click(); T(q4, 'roll-kind-skill').click(); T(q4, 'roll-go').click()
    check('R-B2 failed crawler write not hidden by a good log write', T(q4, 'save-banner').is_visible() and T(q4, 'save-state').inner_text() == 'Not saved!')
    q4.evaluate("(() => { delete Storage.prototype.setItem; })()") if False else None

    # R-B3 two tabs: stale tab refuses to overwrite
    ctx5 = br.new_context(viewport={'width': 390, 'height': 800}); setup(ctx5)
    a1 = ctx5.new_page(); ea = watch(a1); a1.goto(URL); a1.wait_for_load_state('networkidle')
    imp(a1, [codes['dana']])
    b1 = ctx5.new_page(); eb = watch(b1)
    # block storage events in tab B (registered before the page's own listener) so it stays stale
    b1.add_init_script("window.addEventListener('storage', e => e.stopImmediatePropagation(), true)")
    b1.goto(URL); b1.wait_for_load_state('networkidle')
    a1.bring_to_front(); T(a1, 'tab-status').click(); T(a1, 'open-damage').click(); T(a1, 'dmg-amount').fill('8'); T(a1, 'dmg-apply').click()
    b1.bring_to_front(); T(b1, 'tab-status').click(); T(b1, 'ai-plus').click()
    stored = a1.evaluate("JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith('dccTracker.v1.crawler.'))))")
    check('R-B3 stale tab does not overwrite', stored['state']['slotsLost'] == 4 and stored['state']['aiFavor'] == 1, stored['state'])
    check('R-B3 stale tab shows Changed in another tab', T(b1, 'conflict-banner').is_visible() and 'Changed in another tab' in T(b1, 'conflict-banner').inner_text())
    # a live tab C refreshes from the storage event
    c1 = ctx5.new_page(); c1.goto(URL); c1.wait_for_load_state('networkidle')
    a1.bring_to_front(); T(a1, 'open-heal').click(); T(a1, 'heal-amount').fill('1'); T(a1, 'heal-apply').click()
    c1.wait_for_timeout(300)
    check('R-B3 other tab refreshed by storage event', c1.evaluate('__dccTracker.current().state.slotsLost') == 3)
    check('R-B3 no errors', not ea and not eb, ea + eb)

    # R-B19 revive prompt, R-B9 injury prompt
    q5 = ctx4.new_page(); q5.goto(URL)
    q6 = br.new_context(viewport={'width': 390, 'height': 800}); setup(q6); p6 = q6.new_page(); e6 = watch(p6); p6.goto(URL); p6.wait_for_load_state('networkidle')
    imp(p6, [codes['dana']])
    T(p6, 'tab-status').click()
    T(p6, 'combat-toggle').click(); T(p6, 'open-damage').click(); T(p6, 'dmg-amount').fill('2'); T(p6, 'evade-major').click(); T(p6, 'dmg-apply').click()
    T(p6, 'combat-toggle').click()
    check('R-B9 combat off asks to start injuries', T(p6, 'injury-prompt').is_visible())
    T(p6, 'injury-start').click()
    check('R-B9 injury penalty on', T(p6, 'standing-value').inner_text() == MINUS + '2', T(p6, 'standing-value').inner_text())
    T(p6, 'tab-edit').click(); T(p6, 'edit-health').fill('0'); T(p6, 'edit-health').press('Tab')
    T(p6, 'tab-status').click()
    for _ in range(3):
        if T(p6, 'dying-tick').count(): T(p6, 'dying-tick').click()
    check('dead after countdown', p6.evaluate('__dccTracker.current().state.dead'))
    T(p6, 'open-heal').click(); T(p6, 'rest-hour').click()
    check('R-B19 resting a dead crawler asks first', T(p6, 'revive-prompt').is_visible() and p6.evaluate('__dccTracker.current().state.dead'))
    T(p6, 'revive-yes').click()
    check('R-B19 yes brings back', not p6.evaluate('__dccTracker.current().state.dead') and p6.evaluate('__dccTracker.current().state.slotsLost') == 9)
    T(p6, 'mana-amount').fill('15'); T(p6, 'mana-restore').click()
    check('C1-AC2 mana by amount, capped at max', p6.evaluate('(c => c.state.mana === c.stats.INT.enh)(__dccTracker.current())') and 'mana →' in T(p6, 'heal-msg').inner_text(), T(p6, 'heal-msg').inner_text())
    T(p6, 'sheet-close').click()
    check('toast clears on switching crawler', (T(p6, 'tab-party').click() or True) and (p6.locator('[data-testid=party-row]').first.click() or True) and T(p6, 'toast').inner_text() == '')
    check('R-B no errors in prompts', not e6, e6)
    br.close()

print(f'{ok_n} passed, {len(bad)} failed')
sys.exit(1 if bad else 0)
