import re,sys
s=open('builder.html',encoding='utf-8').read()
def rep(a,b,n=1):
    global s
    c=s.count(a)
    assert c>=1 and (n==0 or c==n), (c,a[:70])
    s=s.replace(a,b)
def rep1(a,b):
    global s
    assert a in s,a[:70]
    s=s.replace(a,b,1)
# A5 text
rep('placeholder="DCC3.eyJu…"','placeholder="DCC5.eyJu…"')
rep("Animal crawlers and the rolled-stats option aren't built in. Check","The rolled-stats option isn't built in. Check")
rep("or a specialised unarmed skill. Everyone also","or a specialised unarmed skill. Animals pick Bite or Back Claw in place of a weapon or unarmed style (a GM ruling, since the book pages we have don't say). Everyone also")
rep('and take two of its three skills. No skill twice. Anyone','and take two of its three skills. No skill twice, so a background with fewer than two skills you don\'t already have is greyed out. Anyone')
rep('Evade is d20 plus the Dexterity modifier, each','Evade is d20 plus the Dexterity modifier (plus 1 per rank of Dodge), each')
rep('<p class="note">Based on Rules for Survival (Table 1)','<p><b>Level and untrained skills.</b> Crawlers enter at Level 1. You can try an Attack or Utility skill you don\'t have: roll with Disadvantage and add only the stat mod. An untrained hit deals 1 + STR mod (GM ruling). On Floors 1 and 2, note each skill you try untrained; at the end of a 2-hour session you gain Rank 1 in one of them. Spells and Passive skills can\'t be used untrained.</p>\n        <p class="note">Based on Rules for Survival (Table 1)')
# css
rep('.bgs button.sel span{color:var(--gink)}','.bgs button.sel span{color:var(--gink)}\n.bgs button:disabled{opacity:.5;cursor:default}.bgs button:disabled:hover{border-color:var(--line)}\n.pip.bad{border-color:var(--red);color:var(--red);background:var(--bg)}')
# helpers
rep("const stMod=(s,st)=>ST.includes(s.st)?modOf(st[s.st]):null;","""const stMod=(s,st)=>ST.includes(s.st)?modOf(st[s.st]):null;
const UNTR='You can try an Attack or Utility skill you don\\'t have: roll with Disadvantage (two d20s, keep the lower) and add only the stat mod. An untrained hit deals 1 + STR mod. On Floors 1 and 2, note each skill you try untrained; at the end of a 2-hour session you gain Rank 1 in one of them. Spells and Passive skills can\\'t be used untrained.';
const dodgeOf=sk=>{const d=sk.find(s=>s.n==='Dodge');return d?d.rk:0};
const evadeTxt=(st,sk)=>'d20 '+fmtMod(st.DEX)+(dodgeOf(sk)?' +'+dodgeOf(sk)+' Dodge':'');
// Skills a crawler already holds outside life path stage i (other stages, plus a non-spell combat pick)
const others=(p,i)=>{const s=new Set(),T=lpt(p);(p.lp||[]).forEach((M,j)=>{if(j===i)return;if(M.b>=0&&T[j][M.b])(M.pk||[]).forEach(n=>s.add(n.toLowerCase()));if(M.b===-1)(M.cs||[]).forEach(c=>{if(String(c.n||'').trim())s.add(String(c.n).trim().toLowerCase())})});const cb=p.cb||{};if(cb.k&&cb.k!=='spell'&&String(cb.n||'').trim())s.add(String(cb.n).trim().toLowerCase());return s};
const clash=(p,i,j)=>{const o=others(p,i);return lpt(p)[i][j][1].filter(n=>o.has(n.toLowerCase()))};
// No double dipping: a background with fewer than two new skills can't be completed (GM ruling)
const deadEnd=(p,i,j)=>clash(p,i,j).length>1;
const lpWarn=(p,i)=>{const L=p.lp[i],o=others(p,i);if(L.b>=0&&lpt(p)[i][L.b])return deadEnd(p,i,L.b)||(L.pk||[]).some(n=>o.has(n.toLowerCase()));if(L.b===-1)return(L.cs||[]).some(c=>String(c.n||'').trim()&&o.has(String(c.n).trim().toLowerCase()));return false};""")
# intake render
rep("const done=x=>x[0]==='r'?dr.ra[+x.slice(1)]>=0:x[0]==='q'?dr.a[+x.slice(1)]>=0:x[0]==='e'?lpDone(dr.lp[+x.slice(1)]):","const lpOk=i=>lpDone(dr.lp[i])&&!lpWarn(dr,i);\n  const done=x=>x[0]==='r'?dr.ra[+x.slice(1)]>=0:x[0]==='q'?dr.a[+x.slice(1)]>=0:x[0]==='e'?lpOk(+x.slice(1)):")
rep("""`<button class="pip ${done(x)?'done':''} ${dr.step===i?'cur':''}" data-go="${i}" aria-label="${x==='fin'?'Finish':x==='stats'?'Stats':x==='combat'?'Combat':'Question '+i}">""","""`<button class="pip ${done(x)?'done':''} ${dr.step===i?'cur':''} ${x[0]==='e'&&lpWarn(dr,+x.slice(1))?'bad':''}" data-go="${i}" aria-label="${x==='fin'?'Finish':x==='stats'?'Stats':x==='combat'?'Combat':'Question '+i}${x[0]==='e'&&lpWarn(dr,+x.slice(1))?', needs attention':''}">""")
rep("""const nav=ok=>`<div class="nav">""","""const nav=(ok,hint)=>`${!ok&&hint?`<p class="note" id="navhint">${hint}</p>`:''}<div class="nav">""")
rep("""const before=new Set();dr.lp.forEach((M,j)=>{if(j===i)return;if(M.b>=0&&T&&lpt(dr)[j][M.b])M.pk.forEach(n=>before.add(n.toLowerCase()));if(M.b===-1)M.cs.forEach(c=>c.n&&before.add(c.n.trim().toLowerCase()))});""","""const before=others(dr,i);const nDead=T.filter((_,j)=>deadEnd(dr,i,j)).length;""")
rep("""${L.rolled?`<p class="note">You rolled a ${L.rolled}.</p>`:''}""","""${L.rolled?`<p class="note">${L.rolled==='none'?'Every background here clashes with skills you already have. Use "My own", or change another stage.':`You rolled a ${L.rolled}${nDead?' (rerolling any you can\\'t take)':''}.`}</p>`:''}""")
rep("""${T.map(([nm,sk],j)=>`<button data-bg="${j}" class="${L.b===j?'sel':''}"><b>${esc(nm)}</b><span>${sk.map(esc).join(', ')}</span></button>`).join('')}""","""${T.map(([nm,sk],j)=>{const cl=clash(dr,i,j),dead=cl.length>1;return`<button data-bg="${j}" class="${L.b===j?'sel':''}" ${dead&&L.b!==j?'disabled':''}><b>${esc(nm)}</b><span>${sk.map(esc).join(', ')}</span>${dead?`<span>Not available: you already have ${cl.map(esc).join(' and ')}</span>`:''}</button>`}).join('')}""")
rep("""${bg?`<h3 class="sub3" id="pickh">Take two from ${esc(bg[0])}</h3>""","""${lpWarn(dr,i)?`<div class="warn" style="margin-top:14px">${L.b>=0&&deadEnd(dr,i,L.b)?`You already have ${clash(dr,i,L.b).map(esc).join(' and ')} from elsewhere, so ${esc(bg[0])} can't give you two new skills. Pick a different background here, or change the other pick.`:'One of these skills is also picked somewhere else. No skill can be taken twice: change it here or there.'}</div>`:''}${bg?`<h3 class="sub3" id="pickh">Take two from ${esc(bg[0])}</h3>""")
rep("${nav(lpDone(L))}</div>`;","${nav(lpOk(i),L.b==null?'Pick a background to continue.':L.b>=0&&!lpWarn(dr,i)?'Pick two skills, then Next appears here.':'')}</div>`;")
# combat
rep("""const pickList=(arr,key,info)=>`<div class="ans pk" style="margin-top:14px">${arr.map(n=>`<button data-${key}="${esc(n)}" class="${cb.n===n?'sel':''}"><b>${esc(n)}</b><span class="fx">${info(n)}</span></button>`).join('')}</div>`;""","""const lpNames=new Set(lpSkills(dr).map(s=>s.n));
    const pickList=(arr,key,info)=>`<div class="ans pk" style="margin-top:14px">${arr.map(n=>{const has=lpNames.has(n);return`<button data-${key}="${esc(n)}" class="${cb.n===n?'sel':''}" ${has&&cb.n!==n?'disabled':''}><b>${esc(n)}</b><span class="fx">${info(n)}${has?'<br>You already have this from your life path, and no skill can be taken twice.':''}</span></button>`}).join('')}</div>`;""")
rep("""'<p class="note">The pages I have don\\'t spell out an animal\\'s second combat skill, so check this with your GM.</p>'""","""'<p class="note">GM ruling for this table: animals take Bite or Back Claw here, or a spell under Magic if Intelligence is 4 or more.</p>'""")
# roll handler
rep("""else if(d.roll&&k[0]==='e'){const L=dr.lp[+k.slice(1)],r=1+Math.floor(Math.random()*+d.roll);L.rolled=r;if(L.b!==r-1){L.b=r-1;L.pk=[]}}""","""else if(d.roll&&k[0]==='e'){const i=+k.slice(1),L=dr.lp[i],ok=lpt(dr)[i].map((_,j)=>j).filter(j=>!deadEnd(dr,i,j));if(!ok.length)L.rolled='none';else{const r=1+ok[Math.floor(Math.random()*ok.length)];L.rolled=r;if(L.b!==r-1){L.b=r-1;L.pk=[]}}}""")
# preview / sheet
rep("<span>#${esc(p.no||'…')} · Floor 1</span>","<span>#${esc(p.no||'…')} · Level 1 · Floor 1</span>")
rep("<span><small>Evade</small><b>d20 ${fmtMod(st.DEX)}</b></span>","<span><small>Evade</small><b>${evadeTxt(st,sk)}</b></span>")
rep("""<b>Popularity</b> 0.</p></div>`;""","""<b>Popularity</b> 0.</p><p class="note" id="untr"><b>Untrained skills.</b> ${esc(UNTR)}</p></div>`;""")
rep("<span>Evade<b>d20 ${fmtMod(st.DEX)}</b></span>","<span>Evade<b>${evadeTxt(st,sk)}</b></span>")
rep("L.push(`Level: ____   Crawler Number","L.push(`Level: 1   Crawler Number")
rep("L.push(`Evade: d20 ${fmtMod(st.DEX)} (DEX mod) + 0 buffs   Move: 20   Step: 10`);","L.push(`Evade: d20 ${fmtMod(st.DEX)} (DEX mod) + ${dodgeOf(sk)} buffs${dodgeOf(sk)?' (Dodge)':''}   Move: 20   Step: 10`);")
rep("L.push(`Inventory: ${[p.pk,p.od].filter(Boolean).join('; ')||'-'}`);","L.push(`Inventory: ${[p.pk,p.od].filter(Boolean).join('; ')||'-'}`);\n  L.push('');L.push('Untrained skills: '+UNTR);")
rep("${fld('','Level')}","${fld('1','Level')}")
rep("""<span>d20 +</span>${fld(String(modOf(st.DEX)),'DEX')}<span>+</span>${fld('','Buffs')}""","""<span>d20 +</span>${fld(String(modOf(st.DEX)),'DEX')}<span>+</span>${fld(dodgeOf(sk)?dodgeOf(sk)+' Dodge':'','Buffs')}""")
rep(".tip{margin-top:auto;background:#141414;color:#fff;padding:7px 10px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;font:400 12px/1.35 Barlow,Arial,sans-serif}",".tip{margin-top:auto;background:#141414;color:#fff;padding:6px 10px;display:grid;grid-template-columns:1fr 1.25fr 1.1fr 2fr;gap:10px;font:400 11px/1.3 Barlow,Arial,sans-serif}")
rep("""<div><b>Advance</b> d20 ≥ rank: +1 rank. Rank ≤4 every 2 hrs of play, 5+ each floor. Max rank 15.</div></div></div>`;""","""<div><b>Advance</b> d20 ≥ rank: +1 rank. Rank ≤4 every 2 hrs of play, 5+ each floor. Max rank 15.</div><div><b>Untrained</b> Attack or Utility skill you lack: roll with Disadvantage, add stat mod only; a hit deals 1 + STR. Floors 1–2: note each one tried, gain Rank 1 in one per 2-hr session. No untrained spells or Passive skills.</div></div></div>`;""")
rep("""${p.an?esc(p.sp||'Animal'):'Human'} · ${p.m==='real'?'measures':'questions'}${pr.length?' · unfinished':''}""","""${p.an?esc(p.sp||'Animal'):'Human'} · Level 1 · ${p.m==='real'?'measures':'questions'}${pr.length?' · unfinished':''}""")
open('builder.html','w',encoding='utf-8').write(s)
print('patched',len(s))
