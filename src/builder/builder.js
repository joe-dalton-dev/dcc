/* global DCCConfirm, DCCLogout */
(function () {
  'use strict';
  // Every rule comes from the shared rules module (src/rules/rules.js, spec A8)
  const R = DCCRules,
    html = DCCDom.html;
  const ST = R.STATS,
    SN = R.STAT_NAMES,
    ARR = R.ARRAY,
    ERAH = R.ERAS_HUMAN,
    ERAA = R.ERAS_ANIMAL,
    LPH = R.LIFE_HUMAN,
    LPA = R.LIFE_ANIMAL;
  const SKD = R.SKILLS,
    SKN = R.SKILL_NAMES,
    ANIMAL_ONLY = R.ANIMAL_ONLY,
    WEAPONS = R.WEAPONS,
    FISTS = R.FISTS,
    NATURAL = R.ANIMAL_NATURAL;
  const SPD = R.SPELLS,
    SPELLS = R.SPELL_NAMES,
    AIF = R.AI_FAVOR,
    Q = R.QUESTIONS,
    RQ = R.MEASURES,
    PASS = R.PASS,
    UNTR = R.UNTRAINED_NOTE;
  const {
    eras,
    lifeTables: lpt,
    note,
    steps,
    modOf,
    fmtMod,
    isPerm,
    lean,
    autoOrder,
    order,
    stats,
    book,
    lpSkills,
    skills,
    stMod,
    attackLine,
    problems,
    problemItems,
    hotlist,
    upNote,
    clash,
    deadEnd,
    stageWarning,
    dodgeRank,
  } = R;
  const enc = R.encode,
    dec = R.decode;
  // Table 1 and Table 14 as printed ranges, built from the module's tables
  const modRanges = () =>
    R.MOD_TABLE.map(([hi, m], i, a) => {
      const lo = i ? a[i - 1][0] + 1 : 1;
      return [hi === Infinity ? lo + '+' : lo === hi ? String(lo) : lo + '–' + hi, m];
    });
  const dieRanges = () =>
    R.RANK_DIE.map(([hi, d], i, a) => {
      const lo = i ? a[i - 1][0] + 1 : 1;
      return [lo === hi ? String(lo) : lo + '–' + hi, d === '1' ? '+1' : d];
    });
  // Evade = d20 + DEX mod + 1 per Dodge rank (GM ruling, doc 12)
  const evadeTxt = (st, sk) => {
    const r = dodgeRank(sk);
    return 'd20 ' + fmtMod(st.DEX) + (r ? ' +' + r + ' Dodge' : '');
  };
  const DEF = { eff: false };
  // ZD3: what each stat does, one line each in our own words (doc 02 section 2)
  const STAT_WHAT = {
    STR: 'added to melee attacks and damage',
    DEX: 'sets Evade and ranged attacks',
    CON: 'sets health (10 x the modifier)',
    INT: 'sets max mana; 4 or more lets you start with a spell',
    CHA: 'social skills and viewers',
  };
  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const load = (k, d) => {
    try {
      const v = JSON.parse(localStorage.getItem(k));
      return v ?? d;
    } catch (e) {
      return d;
    }
  };
  let stored = true;
  // Editing a saved character (?character=<id> on the table): its changes stay in memory and never touch the device
  // draft, so a later plain /builder/ does not start from (and duplicate) that character.
  let editingChar = false;
  // Spec Z3-AC5: a saved character whose code is a DCT1. export (back from a deleted game) can't be changed here
  let playedChar = null; // { name } once GET /api/characters/<id> answered with a DCT1. code
  let missingChar = false; // ZD9: GET /api/characters/<id> answered 404
  // ZD1: on the table, a ?new=1 draft and the unsaved edits of a saved character are kept on the device under keys
  // of their own (never dccgen-draft5, U7-AC2), cleared on a successful save and on Start over.
  const NEW_KEY = 'dccgen-new.v1',
    editKey = (id) => 'dccgen-edit.v1.' + id;
  // What a draft holds, apart from the step it is on: unsaved changes are a difference from the saved (or blank) one
  const contentOf = (d) => JSON.stringify(Object.assign({}, d, { step: 0, ss: 0 }));
  let baseline = null; // contentOf the saved (or blank) draft, once known
  let baseDraft = null; // that draft itself, for "Start a fresh one instead" on a saved character
  let leaving = false; // a navigation this page started itself (after a delete): no leave-page prompt
  const keptKey = () => (charId ? editKey(charId) : newChar ? NEW_KEY : '');
  const dirty = () => editingChar && baseline !== null && !playedChar && contentOf(dr) !== baseline;
  function keepEdits() {
    const k = keptKey();
    if (!k || baseline === null) return;
    try {
      if (dirty()) localStorage.setItem(k, JSON.stringify(dr));
      else localStorage.removeItem(k);
    } catch (e) {}
  }
  function dropKept() {
    try {
      localStorage.removeItem(NEW_KEY);
      if (charId) localStorage.removeItem(editKey(charId));
    } catch (e) {}
  }
  let keptNote = false; // "We kept your unfinished character." shows until the step changes
  const save = (k, v) => {
    if (editingChar && k === 'dccgen-draft5') {
      keepEdits();
      return true;
    }
    try {
      localStorage.setItem(k, JSON.stringify(v));
      stored = JSON.parse(localStorage.getItem(k)) !== null;
    } catch (e) {
      stored = false;
    }
    return stored;
  };
  const savedMsg = (ok) =>
    ok
      ? 'Saved in this browser.'
      : "Saved for now, but this view won't keep it after you close the page. Copy your character code to keep your crawler.";
  const $ = (id) => document.getElementById(id);
  let set = Object.assign({}, DEF, load('dccgen-set3', {}));
  const blankLp = () =>
    [0, 1, 2, 3].map(() => ({
      b: null,
      pk: [],
      cn: '',
      cs: [
        { n: '', st: '' },
        { n: '', st: '' },
      ],
    }));
  const blank = () => ({
    m: '',
    an: false,
    sp: '',
    sz: 'Small',
    a: Array(Q.length).fill(-1),
    ra: Array(RQ.length).fill(-1),
    lp: blankLp(),
    ord: null,
    cb: { k: '', n: '', st: '' },
    step: 0,
    n: '',
    no: '',
    pr: '',
    t: '',
    l: '',
    r: '',
    cl: '',
    pk: '',
    od: '',
  });
  let dr = Object.assign(blank(), load('dccgen-draft5', {}));

  function previewHTML(p) {
    const st = stats(p),
      sk = skills(p),
      D = R.derived(p),
      cm = D.slotValue;
    const atk = sk
      .filter((s) => s.kind === 'Attack' || s.sp)
      .map((s) => {
        const a = attackLine(s, st);
        return `<tr><td data-l="Name">${esc(s.n)}</td><td data-l="To hit">${s.rk} + ${s.sp ? modOf(st.INT) : stMod(s, st)}</td><td data-l="Damage">${esc(a.dmg)}</td><td data-l="Effects">${esc(a.rng)}${a.extra ? ', ' + esc(a.extra) : ''}</td></tr>`;
      })
      .join('');
    const rows = sk
      .map(
        (s) =>
          `<tr><td data-l="Name">${esc(s.n)}<span class="tag">${esc(s.src)}</span></td><td class="n" data-l="Rank">${s.rk}</td><td data-l="Stat & Mod" class="u-nw">${s.st === '—' ? 'None' : esc(s.st) + (stMod(s, st) != null ? ' +' + stMod(s, st) : '')}</td><td data-l="Check">${esc(s.ck)}</td><td data-l="Notes">${esc(upNote(s))}</td></tr>`,
      )
      .join('');
    return `<div class="pv"><div class="pvh"><span><b>Crawler ${esc(p.n || '…')}</b> · ${p.an ? esc(p.sp || 'Animal') : 'Human'}${p.pr ? ' · ' + esc(p.pr) : ''}</span><span>#${esc(p.no || '…')} · Level ${D.level} · Floor ${D.floor}</span></div>
  <div class="pvs">${ST.map((t) => `<span><small>${SN[t]}</small><b>${st[t]} / ${st[t]}</b><em>${t} MOD ${fmtMod(st[t])}</em></span>`).join('')}</div>
  <div class="pvs"><span><small>Health bar</small><b>10 × ${cm}</b></span><span><small>Evade</small><b class="ev">${evadeTxt(st, sk)}</b></span><span><small>DR</small><b>${D.dr}</b></span><span><small>Mana</small><b>${D.maxMana} / ${D.maxMana}</b></span><span><small>Move · Step</small><b>${D.move} · ${D.step}</b></span><span><small>AI Favor · Size</small><b>${D.aiFavor} · ${esc(D.size)}</b></span></div>
  <h4>Attacks</h4><div class="scroll" tabindex="0" role="region" aria-label="Attacks table"><table class="stack"><thead><tr><th>Name</th><th>Rank + Stat Mod</th><th>Dice + Stat Mod</th><th>Effects</th></tr></thead><tbody>${atk}</tbody></table></div>
  <h4>Skills</h4><div class="scroll" tabindex="0" role="region" aria-label="Skills table"><table class="stack"><thead><tr><th>Name</th><th class="n">Rank</th><th>Stat & Mod</th><th>Check Type</th><th>Notes & Upgrades</th></tr></thead><tbody>${rows}</tbody></table></div>
  <p class="note"><b>Suggested Hotlist:</b> ${hotlist(sk).map(esc).join(', ')}. <b>Popularity</b> 0.</p><p class="note"><b>Untrained skills.</b> <span id="untr">${esc(UNTR)}</span></p></div>`;
  }
  // Stat bar widths are set through CSSOM: the CSP refuses style attributes (spec F1-AC2)
  // ZD13: until the Stats step has been reached once, the stats read "?" (the answers have not set them yet)
  const statsSeen = () => !!dr.ss || (!!dr.m && dr.step >= steps(dr.m).indexOf('stats'));
  function renderSheet() {
    html($('sheet'), sheetHTML(dr, !statsSeen()));
    $('sheet')
      .querySelectorAll('.bar i[data-w]')
      .forEach((i) => i.style.setProperty('width', i.dataset.w + '%'));
  }
  function sheetHTML(p, hide) {
    const st = stats(p),
      sk = skills(p),
      o = hide ? ST : order(p),
      D = R.derived(p),
      cm = D.slotValue;
    const rows = o
      .map((t) =>
        hide
          ? `<div class="sr unk"><b>${t}</b><div class="bar"><i data-w="0"></i></div><span class="v">?</span></div>`
          : `<div class="sr"><b>${t}</b><div class="bar"><i data-w="${(st[t] / 6) * 100}"></i></div><span class="v">${st[t]}<small>${fmtMod(st[t])}</small></span></div>`,
      )
      .join('');
    const der = hide
      ? `<p class="note unkn" data-testid="stats-unset">Your answers set these.</p><div class="der"><span>Evade<b class="ev">?</b></span><span>Health<b>?</b></span><span>Max mana<b>?</b></span></div>`
      : `<div class="der"><span>Evade<b class="ev">${evadeTxt(st, sk)}</b></span><span>Health<b>10 × ${cm} = ${D.health}</b></span><span>Max mana<b>${D.maxMana}</b></span></div>`;
    const atk = sk
      .filter((s) => s.kind === 'Attack' || s.sp)
      .map((s) => {
        const a = attackLine(s, st);
        return `<li class="atk"><span><b>${esc(s.n)}</b><em>${esc(a.rng)}${a.extra ? ' · ' + esc(a.extra) : ''}</em></span><span class="ad">${hide ? 'Hit ?<br>Dmg ?' : `Hit ${esc(a.hit)}<br>Dmg ${esc(a.dmg)}`}</span></li>`;
      })
      .join('');
    const list = sk
      .filter((s) => !(s.kind === 'Attack' || s.sp))
      .map(
        (s) =>
          `<li><span>${esc(s.n)} <em>${s.st === '—' ? 'None' : esc(s.st) + (!hide && stMod(s, st) != null ? ' +' + stMod(s, st) : '')} · ${esc(s.ck)}</em></span><span class="dots" aria-label="rank ${s.rk}">${'●'.repeat(s.rk)}</span></li>`,
      )
      .join('');
    const build =
      (p.an ? (p.sp ? esc(p.sp) : 'Animal') : 'Human') +
      ' · ' +
      (p.m === 'real' ? 'real-life measures' : p.m === 'who' ? 'personality questions' : 'pick a path');
    return `<div class="sh"><h3>${p.n ? 'Crawler ' + esc(p.n) : 'Your crawler'}</h3><div class="sub">${build} · Level ${D.level}${p.no ? ' · #' + esc(p.no) : ''}</div>${rows}${der}
  <div class="tot"><span>Attacks</span><span>Move ${D.move} · Step ${D.step}</span></div><ul class="sk">${atk}</ul>
  <div class="tot"><span>Skills</span><span>${sk.length} of ${2 * ERAH.length + 3}</span></div><ul class="sk">${list}</ul></div>`;
  }

  const lpDone = (L) =>
    L.b >= 0 ? L.pk.length === 2 : L.b === -1 ? L.cs.every((c) => c.n.trim() && (book(c.n) || c.st)) : false;
  const lpOk = (i) => lpDone(dr.lp[i]) && !stageWarning(dr, i);
  const isBad = (x) => x[0] === 'e' && stageWarning(dr, +x.slice(1));
  const cbOk = () => !!dr.cb.k && !!String(dr.cb.n).trim() && !R.combatIssue(dr);
  const isDone = (x) =>
    x[0] === 'r'
      ? dr.ra[+x.slice(1)] >= 0
      : x[0] === 'q'
        ? dr.a[+x.slice(1)] >= 0
        : x[0] === 'e'
          ? lpOk(+x.slice(1))
          : x === 'stats'
            ? true
            : x === 'combat'
              ? cbOk()
              : false;
  // ZB5-AC5: a crawler number is blank, or digits only from 500,000 to 12,900,000
  // ZC5-AC5: commas and spaces are stripped before the check, and the digits alone are stored
  const crawlerNoClean = (v) => String(v).replace(/[\s,]/g, '');
  const crawlerNoOk = (v) => v === '' || (/^[0-9]{6,8}$/.test(v) && Number(v) >= 500000 && Number(v) <= 12900000);
  // A step's name (the pip's label and title, ZD10, and the jump list, ZD2): "Path", "Question N" (personality),
  // "Measure N" (measures), the life path stage's own name, "Stats", "Combat" or "Finish"
  const stepName = (x) =>
    x === 'mode'
      ? 'Path'
      : x === 'fin'
        ? 'Finish'
        : x === 'stats'
          ? 'Stats'
          : x === 'combat'
            ? 'Combat'
            : x[0] === 'e'
              ? eras(dr)[+x.slice(1)].g
              : (x[0] === 'r' ? 'Measure ' : 'Question ') + (+x.slice(1) + 1);
  // ZD7: on the table a character needs a first name to be saved (the crawler number stays optional)
  const NAME_LINE = 'Give your character a first name.';
  const NO_LINE = 'Use a number from 500,000 to 12,900,000.';
  // What still stops the draft being finished, each with the step that fixes it (ZD2 finish-goto)
  const finishItems = (d) => {
    const out = problemItems(d);
    if (tableMode && !String(d.n || '').trim()) out.push({ msg: NAME_LINE, step: steps(d.m).length - 1, name: 1 });
    return out;
  };
  const finishMsgs = (d) => finishItems(d).map((x) => x.msg);
  const openStep = (d) => {
    const it = finishItems(d);
    return d.m ? (it.length ? it[0].step : steps(d.m).length - 1) : 0;
  };
  // A step counts as done for the jump list: the path once chosen (and the species named), Finish once nothing is left
  const stepDone = (x) =>
    x === 'mode' ? !!dr.m && !(dr.an && !String(dr.sp).trim()) : x === 'fin' ? !finishItems(dr).length : isDone(x);
  let noBad = false; // ZD8: the crawler number field holds a number that is not kept
  let nameTried = false; // ZD7: a save was refused for a missing first name
  function renderPips() {
    const ks = steps(dr.m);
    // ZB5-AC4: under 600 px the dots give way to "Step N of M" and a progress bar (builder.css); the dots keep their
    // order and each carries its step's name as its title. The path choice is step 1.
    const n = Math.min(dr.step, ks.length - 1) + 1,
      m = ks.length,
      k = ks[n - 1];
    const progress = dr.m
      ? `<div class="stepprog" data-testid="step-progress"><p>Step ${n} of ${m}${k === 'stats' || k === 'combat' ? ' · ' + stepName(k) : ''}</p><progress max="${m}" value="${n}" aria-label="Step ${n} of ${m}"></progress>
      <div class="stepjump"><label for="stepJump">Jump to step</label><select id="stepJump" data-testid="step-jump">${ks.map((x, i) => `<option value="${i}"${i === n - 1 ? ' selected' : ''}>${esc(stepName(x))}${stepDone(x) ? '' : ' (not done)'}</option>`).join('')}</select></div></div>`
      : '';
    html(
      $('pips'),
      dr.m
        ? progress +
            ks
              .map(
                (x, i) =>
                  x === 'mode'
                    ? ''
                    : `<button class="pip ${isDone(x) ? 'done' : ''} ${dr.step === i ? 'cur' : ''} ${isBad(x) ? 'bad' : ''}" data-go="${i}" title="${esc(stepName(x))}" aria-label="${esc(stepName(x))}${isBad(x) ? ', needs attention' : ''}">${x === 'fin' ? '✓' : x === 'stats' ? 'S' : x === 'combat' ? 'C' : x[0] === 'e' ? esc(stepName(x).charAt(0)) : i}</button>`, // a life path dot shows its stage's initial: axe skips one letter, not a number that isn't in the label
              )
              .join('')
        : '',
    );
  }
  const nav = (ok, hint) =>
    `${!ok && hint ? `<p class="note" id="navhint">${hint}</p>` : ''}<div class="nav"><button class="btn" data-go="${dr.step - 1}">Back</button><button class="btn" data-go="${dr.step + 1}">${ok ? 'Next' : 'Skip this one for now'}</button></div>`;
  // Life path stage: warning and nav (kept live while typing, R-A2)
  function stageWarnHTML(i) {
    if (!stageWarning(dr, i)) return '';
    const L = dr.lp[i],
      T = lpt(dr)[i];
    if (L.b >= 0 && deadEnd(dr, i, L.b))
      return `<div class="u-mt14 warn">You already have ${clash(dr, i, L.b).map(esc).join(' and ')} from another pick, so ${esc(T[L.b][0])} can't give you two new skills. Pick a different background here, or change the other pick.</div>`;
    const rp = R.stageRepeats(dr, i);
    return `<div class="u-mt14 warn">You already have ${rp.map(esc).join(' and ')}. No skill can be taken twice: change it here or in the other place.</div>`;
  }
  function stageNavHTML(i) {
    const L = dr.lp[i];
    return nav(
      lpOk(i),
      L.b == null
        ? 'Pick a background to continue.'
        : L.b >= 0 && !stageWarning(dr, i) && L.pk.length < 2
          ? 'Pick two skills, then Next appears here.'
          : '',
    );
  }
  // Combat step: warning and nav (kept live while typing a custom weapon)
  function combatWarnHTML() {
    const ci = dr.cb.k ? R.combatIssue(dr) : null;
    return ci ? `<div class="u-mt14 warn">${esc(ci.msg)}</div>` : '';
  }
  function refreshLive() {
    renderPips();
    const k = steps(dr.m)[dr.step] || '',
      w = $('lwarn'),
      n = $('lnav');
    if (k[0] === 'e') {
      const i = +k.slice(1);
      if (w) html(w, stageWarnHTML(i));
      if (n) html(n, stageNavHTML(i));
    } else if (k === 'combat') {
      if (w) html(w, combatWarnHTML());
      if (n) html(n, nav(cbOk()));
    }
  }
  function renderIntake() {
    if (missingChar) return renderMissing();
    if (playedChar) return renderPlayed();
    const ks = steps(dr.m);
    if (!dr.m) dr.step = 0;
    if (dr.step >= ks.length) dr.step = ks.length - 1;
    const k = ks[dr.step],
      st = stats(dr);
    if (k === 'stats') dr.ss = 1;
    noBad = false;
    renderHead();
    const seen = statsSeen();
    html($('mini'), ST.map((t) => `<span>${t} ${seen ? st[t] : '?'}</span>`).join(''));
    renderPips();
    renderSheet();
    const stOpts = (v) =>
      `<option value=""${v ? '' : ' selected'}>Stat…</option>` +
      ST.map((t) => `<option${t === v ? ' selected' : ''}>${t}</option>`).join('');
    let h = '';
    if (k === 'mode') {
      h = `<div class="qc"><div class="qh"><span class="stg">Choose your path</span></div><h2 tabindex="-1">How should the System measure you?</h2>
    <div class="ans"><button data-mode="who" class="${dr.m === 'who' ? 'sel' : ''}"><b>Personality questions</b><span class="fx">${dr.an && dr.aq ? 'Eight quick questions about how you act as an animal.' : 'Eight quick questions about how you act.'} Your answers decide which stat gets the 6 and which gets the 2.</span></button>
    <button data-mode="real" class="${dr.m === 'real' ? 'sel' : ''}"><b>Real-world measures</b><span class="fx">${dr.an && dr.aq ? 'Ten honest measures of a real animal, like jumping, tug-of-war and vet visits.' : 'Ten honest measures, like bench press, a balance test and sick days.'} Any of them can be passed.</span></button></div>
    <p class="note">Either way you then pick your life path backgrounds from the book. Everyone uses the standard array (6, 5, 4, 3, 2) and the same skill ranks.</p>
    <h3 class="sub3">Human or animal?</h3>
    <div class="ans two"><button data-an="0" class="${!dr.an ? 'sel' : ''}"><b>Human</b><span class="fx">AI Favor 1. Size Medium.</span></button><button data-an="1" class="${dr.an ? 'sel' : ''}"><b>Animal</b><span class="fx">Only one per party, with DM approval. Gives up AI Favor. Uses the animal tables.</span></button></div>
    ${dr.an ? `<div class="u-mt12 two"><div class="fld"><label for="f-sp">Species</label><input id="f-sp" value="${esc(dr.sp)}" placeholder="Cat, goat, emu…" autocomplete="off"></div><div class="fld"><label>Size</label><div class="u-m0 row">${['Small', 'Medium'].map((z) => `<button class="btn ${dr.sz === z ? 'pri' : ''}" data-sz="${z}">${z}</button>`).join('')}</div></div></div>` : ''}
    ${dr.m ? nav(true) : ''}</div>`;
    } else if (k[0] === 'r') {
      const i = +k.slice(1),
        MS = R.measures(dr),
        q = MS[i];
      h = `<div class="qc"><div class="qh"><span class="stg">Real life · stats</span><span>Measure ${i + 1} of ${MS.length}</span></div><h2 tabindex="-1">${q.q}</h2>
    <div class="ans">${q.a.map((x, j) => `<button data-ra="${j}" class="${dr.ra[i] === j ? 'sel' : ''}">${x}${set.eff ? `<span class="fx">${j} toward ${q.st}</span>` : ''}</button>`).join('')}
    <button data-ra="${PASS}" class="u-bgnone ${dr.ra[i] === PASS ? 'sel' : ''}">Pass. Count me as average</button></div>${nav(dr.ra[i] >= 0)}</div>`;
    } else if (k[0] === 'e') {
      const i = +k.slice(1),
        E = eras(dr)[i],
        T = lpt(dr)[i],
        L = dr.lp[i];
      const before = R.heldOutside(dr, i),
        allowed = T.map((_, j) => j).filter((j) => !deadEnd(dr, i, j));
      const bg = L.b >= 0 ? T[L.b] : null;
      h = `<div class="qc"><div class="qh"><span class="stg">${E.g}</span><span>${E.t} · two skills at rank ${E.rk}</span></div><h2 tabindex="-1">${E.q}</h2>
    <div class="rollrow"><p class="u-m0 note">Pick the background that fits you best, then take two of its three skills.</p><button class="btn" data-roll="${T.length}">Roll a d${T.length}</button></div>${L.rolled === 'none' ? (allowed.length ? '' : `<p class="note">Every background here clashes with skills you already have. Choose "My own", or change another stage.</p>`) : L.rolled ? `<p class="note">You rolled a ${L.rolled}${allowed.length < T.length ? ', rolling only among the backgrounds you can take' : ''}.</p>` : ''}
    <div class="bgs">${T.map(([nm, sk], j) => {
      const cl = clash(dr, i, j),
        dead = cl.length >= 2;
      return `<button data-bg="${j}" class="${L.b === j ? 'sel' : ''}"${dead && L.b !== j ? ' disabled' : ''}><b>${esc(nm)}</b><span>${sk.map(esc).join(', ')}</span>${dead ? `<span class="why">Not available: you already have ${cl.map(esc).join(' and ')}</span>` : ''}</button>`;
    }).join(
      '',
    )}<button data-bg="-1" class="${L.b === -1 ? 'sel' : ''}"><b>My own</b><span>None of these fit. Name your own background and skills.</span></button></div>
    <div id="lwarn">${stageWarnHTML(i)}</div>
    ${
      bg
        ? `<h3 class="sub3" id="pickh">Take two from ${esc(bg[0])}</h3><div class="ans">${bg[1]
            .map((n) => {
              const d = SKD[n],
                took = L.pk.includes(n),
                dupe = before.has(n.toLowerCase());
              return `<button data-pk="${esc(n)}" class="${took ? 'sel' : ''}" ${dupe && !took ? 'disabled' : ''}><b>${took ? '✓ ' : ''}${esc(n)}</b><span class="fx">${d[0] === '—' ? 'No stat' : d[0] + ' ' + fmtMod(st[d[0]])} · ${esc(d[2])}${dupe ? ' · you already have this' : ''}</span>${note(n) && note(n)[0] ? `<span class="fx what">${esc(note(n)[0])}</span>` : ''}</button>`;
            })
            .join('')}</div>`
        : ''
    }
    ${
      L.b === -1
        ? `<div class="u-mt14 fld"><label for="cn${i}">Background name</label><input id="cn${i}" data-cn="${i}" value="${esc(L.cn)}" placeholder="${['Theater kid', 'Band geek', 'Welder', 'Fly fishing'][i]}" maxlength="40" autocomplete="off"></div>
    <div class="kl">${L.cs
      .map((c, j) => {
        const b = book(c.n);
        return `<div class="skr"><input aria-label="Skill name" data-cs="${i}.${j}" value="${esc(c.n)}" placeholder="Skill ${j + 1}" list="sklist" maxlength="40" autocomplete="off">${b ? `<span class="rk">${SKD[b][0]} · book</span>` : `<select aria-label="Stat it uses" data-cst="${i}.${j}">${stOpts(c.st)}</select>`}<span class="rk">Rank ${E.rk}</span></div>`;
      })
      .join('')}</div>
    <p class="note">Type to pick from the book's skills, or invent one (the book says the list is endless) and give it a stat. Your DM has the final say.</p>
    <datalist id="sklist">${SKN.filter((n) => SKD[n][1] !== 'Attack' && (dr.an || !ANIMAL_ONLY.includes(n)))
      .map((n) => `<option value="${esc(n)}">`)
      .join('')}</datalist>`
        : ''
    }
    <div id="lnav">${stageNavHTML(i)}</div></div>`;
    } else if (k[0] === 'q') {
      const i = +k.slice(1),
        QS = R.questions(dr),
        q = QS[i];
      h = `<div class="qc"><div class="qh"><span class="stg">${q.g}</span><span>Question ${i + 1} of ${QS.length}</span></div><h2 tabindex="-1">${q.q}</h2>
    <div class="ans">${q.a.map((x, j) => `<button data-a="${j}" class="${dr.a[i] === j ? 'sel' : ''}">${x[0]}${set.eff ? `<span class="fx">Leans ${x[1]}</span>` : ''}</button>`).join('')}</div>${nav(dr.a[i] >= 0)}</div>`;
    } else if (k === 'stats') {
      const o = order(dr),
        { b } = lean(dr),
        auto = autoOrder(dr),
        moved = isPerm(dr.ord) && dr.ord.join() !== auto.join();
      const ties = new Set();
      o.forEach((t, i) => {
        if (i && b[t] === b[o[i - 1]]) {
          ties.add(t);
          ties.add(o[i - 1]);
        }
      });
      h = `<div class="qc"><div class="qh"><span class="stg">Stats</span><span>Standard array</span></div><h2 tabindex="-1">Here's how your answers rank you</h2>
    <p class="u-mtn8 note">Your strongest stat gets the 6 (+3) and your weakest gets the 2 (+1). The 5, 4 and 3 all give +2. Move any stat up or down. Constitution sets your health, so a 2 there means only 10.</p>
    ${st.INT < 4 ? '<p class="note spellhint" data-testid="stats-spell-hint">Want to start with a spell? Intelligence needs 4 or more.</p>' : ''}
    <div class="kl">${o.map((t, i) => `<div class="orow"><span class="big">${ARR[i]}</span><span><b>${SN[t]}</b> <span class="rk">${fmtMod(ARR[i])}</span><span class="tag">${dr.m === 'real' ? `${b[t]} of 4 from your measures` : `picked ${b[t]} time${b[t] === 1 ? '' : 's'}`}${ties.has(t) ? ' · tied, your call' : ''}</span><span class="what" data-testid="stat-what">${t}: ${STAT_WHAT[t]}</span></span><button class="mv" data-up="${i}" aria-label="Move ${SN[t]} up" ${i ? '' : 'disabled'}>▲</button><button class="mv" data-dn="${i}" aria-label="Move ${SN[t]} down" ${i < 4 ? '' : 'disabled'}>▼</button></div>`).join('')}</div>
    ${moved ? '<p class="note">You\'ve changed the suggested order. <button class="x" id="resetOrd">Go back to the suggestion</button></p>' : ''}${nav(true)}</div>`;
    } else if (k === 'combat') {
      const cb = dr.cb,
        canSpell = st.INT >= 4,
        AN = dr.an;
      // No double dipping (doc 02 §3): a combat skill already taken in the life path can't be taken again
      const held = new Set(lpSkills(dr).map((s) => s.n.toLowerCase()));
      const pickList = (arr, key, info) =>
        `<div class="u-mt14 ans pk">${arr
          .map((n) => {
            const has = held.has(n.toLowerCase());
            return `<button data-${key}="${esc(n)}" class="${cb.n === n ? 'sel' : ''}"${has ? ' disabled' : ''}><b>${esc(n)}</b><span class="fx">${info(n)}${has ? '<br>Not available: you already have this from your life path, and no skill can be taken twice.' : ''}</span></button>`;
          })
          .join('')}</div>`;
      const winfo = (n) => {
        const a = SKD[n][3],
          nt = note(n);
        return `${a[0]} · ${a[1]}${a[3] ? ' + ' + a[3] : ''} ${a[2]} · hits with ${SKD[n][0]}${AIF[n] ? ' · AI Favor ' + AIF[n] : ''}${nt && nt[0] ? '<br>' + esc(nt[0]) : ''}`;
      };
      const isCustom =
        (cb.k === 'weapon' && cb.n !== '' && !WEAPONS.includes(cb.n)) || (cb.k === 'weapon' && cb.custom);
      h = `<div class="qc"><div class="qh"><span class="stg">Combat</span><span>One extra skill at rank 3</span></div><h2 tabindex="-1">${AN ? 'How do you fight?' : 'What did you walk into the dungeon with?'}</h2>
    <p class="u-mtn8 note">You already have ${AN ? 'Slice Attack' : 'Unarmed Combat'} at rank 3 and the Heal spell at rank 1. Pick one more.</p>
    <div class="ans">
     ${AN ? `<button data-cb="nat" class="${cb.k === 'nat' ? 'sel' : ''}"><b>Tooth and claw</b><span class="fx">A natural attack.</span></button>` : `<button data-cb="weapon" class="${cb.k === 'weapon' ? 'sel' : ''}"><b>A weapon</b><span class="fx">Whatever was in your hands when the stairwell opened.</span></button>`}
     <button data-cb="spell" class="${cb.k === 'spell' ? 'sel' : ''}" ${canSpell ? '' : 'disabled'}><b>Magic</b><span class="fx">${canSpell ? 'One starting attack spell, since your Intelligence is 4 or more.' : `Needs Intelligence 4 or more. Yours is ${st.INT}.`}</span></button>
     ${AN ? '' : `<button data-cb="fist" class="${cb.k === 'fist' ? 'sel' : ''}"><b>Nothing but my fists</b><span class="fx">A specialised unarmed style.</span></button>`}</div>
    ${canSpell ? '' : `<div class="row"><button class="btn" data-go="${ks.indexOf('stats')}" data-testid="change-stats">Change my stats</button></div>`}
    ${cb.k === 'weapon' ? pickList(WEAPONS, 'wp', winfo) + `<div class="u-mt10 ans"><button data-wp="__custom" class="${isCustom ? 'sel' : ''}"><b>Something else</b><span class="fx">A tennis racket, a frying pan… Name it. Your DM sets the damage (Improvised Weapons is a good model).</span></button></div>` + (isCustom ? `<div class="u-mt10 skr"><input aria-label="Weapon skill name" id="cbn" value="${esc(cb.n)}" placeholder="Tennis Racket Whack" maxlength="40" autocomplete="off"><select aria-label="Stat it uses" id="cbs">${stOpts(cb.st || 'STR')}</select><span class="rk">Rank 3</span></div>` : '') : ''}
    ${
      cb.k === 'spell'
        ? pickList(SPELLS, 'sp', (n) => {
            const d = SPD[n];
            return `${d[0]} mana (${Math.floor(st.INT / d[0])} casts from full) · ${d[1]} · ${d[2]} + INT ${d[3]} · AI Favor ${d[4]}<br>${esc(note(n)[0])}`;
          })
        : ''
    }
    ${cb.k === 'fist' ? pickList(FISTS, 'fs', winfo) : ''}
    ${cb.k === 'nat' ? pickList(NATURAL, 'fs', winfo) + '<p class="note">DM ruling for this table: an animal\'s second combat skill is Bite or Back Claw at rank 3, or a starting spell under Magic if Intelligence is 4 or more.</p>' : ''}
    <div id="lwarn">${combatWarnHTML()}</div><div id="lnav">${nav(cbOk())}</div></div>`;
    } else {
      const pr = finishItems(dr),
        AN = dr.an,
        noName = !String(dr.n || '').trim(),
        nameBad = nameTried && noName && tableMode;
      // ZD2: each line of "To finish" opens the step that fixes it
      const toFinish = pr.length
        ? `<div class="warn">To finish: <ul class="fin-list">${pr.map((x) => `<li><button type="button" class="fgo" data-testid="finish-goto" data-go="${x.step}"${x.name ? ' data-focus="f-n"' : ''}>${esc(x.msg)}</button></li>`).join('')}</ul></div>`
        : '';
      h = `<div class="qc"><div class="qh"><span class="stg">On camera</span><span>Last step</span></div><h2 tabindex="-1">Who walks into the dungeon?</h2>
    ${toFinish}
    <div class="two"><div class="fld"><label for="f-n" id="f-n-label">${AN ? `Name (you'll be Crawler ${esc(String(dr.n || '').trim() || '…')})` : 'First name'}</label><small>${AN ? '&nbsp;' : "You'll be Crawler (your name)."}</small><input id="f-n" value="${esc(dr.n)}" autocomplete="off"${nameBad ? ' aria-invalid="true"' : ''}${tableMode ? ' aria-describedby="f-n-msg"' : ''}>${tableMode ? `<p class="nomsg" id="f-n-msg" data-testid="first-name-msg" role="status" aria-live="polite">${nameBad ? NAME_LINE : ''}</p>` : ''}</div>
    <div class="fld"><label for="f-pr">Gender / pronouns</label><small>&nbsp;</small><input id="f-pr" value="${esc(dr.pr)}" autocomplete="off"></div></div>
    <div class="fld"><label for="f-no">Crawler number</label><small>Pick or roll a number from 500,000 to 12,900,000, or take one from your DM.</small><div class="u-numrow"><input id="f-no" value="${esc(dr.no)}" inputmode="numeric" pattern="[0-9, ]*" maxlength="12" autocomplete="off" aria-describedby="f-no-msg"><button class="btn" id="rollNo">Roll</button></div><p class="nomsg" id="f-no-msg" data-testid="crawler-number-msg" role="status" aria-live="polite"></p></div>
    <h3 class="sub3">Baggage</h3><p class="u-mt0 note">${AN ? '' : 'Playing yourself? '}Lighter, made-up traumas are fine. This is supposed to be fun.</p>
    <div class="fld"><label for="f-t">Past trauma</label><small>The worst thing that ever happened to you, or a serious phobia.</small><textarea id="f-t">${esc(dr.t)}</textarea></div>
    <div class="fld"><label for="f-l">Loose ends</label><small>Unfinished business up top.</small><textarea id="f-l">${esc(dr.l)}</textarea></div>
    <div class="fld"><label for="f-r">Regrets</label><small>Something you did or didn't do that left a scar.</small><textarea id="f-r">${esc(dr.r)}</textarea></div>
    <h3 class="sub3">What you walked in with</h3><p class="u-mt0 note">The dungeon opened on Tuesday, January 3rd, around 2:30 a.m. Pacific. Where were you, and what were you wearing?</p>
    <div class="fld"><label for="f-cl">Clothing</label><input id="f-cl" value="${esc(dr.cl)}" autocomplete="off"></div>
    <div class="fld"><label for="f-pk">${AN ? 'Collar, tags or anything you carry' : 'Pocket items'}</label>${AN ? '' : '<small>A bit of food, a notebook, a lighter…</small>'}<input id="f-pk" value="${esc(dr.pk)}" autocomplete="off"></div>
    <div class="fld"><label for="f-od">One odd thing you always carry</label><small>Guitar picks, dice, a tape measure…</small><input id="f-od" value="${esc(dr.od)}" autocomplete="off"></div>
    <div id="saveTop"></div>
    <h3 class="sub3">Your sheet</h3><p class="u-mt0 note">Laid out like the paper sheet, so you can copy it across.</p>${previewHTML(dr)}
    <div class="fld codefld"><label for="sheet-code">Character code</label><small>${tableMode ? 'Only needed if your DM asks for it. To play, save the character and join the game from Play a character.' : 'Send this to your DM, or paste it into the party tab or the tracker.'}</small><textarea id="sheet-code" data-testid="sheet-code" class="codebox" readonly rows="3">${esc(safeCode(dr))}</textarea></div>
    <div class="row" id="finRow">${tableMode ? '<button class="btn pri gold" id="saveChar2" data-testid="save-character-row">Save to my characters</button>' : '<button class="btn pri" id="toParty">Save crawler</button>'}<button class="btn" id="dlSheet">Download sheet (PDF)</button><button class="btn" id="cpSheet">Copy character sheet</button><button class="btn" id="cpCode">Copy character code</button><button class="btn mutd" id="restart">Start over</button></div>
    <div class="msg" id="imsg" role="status"></div><textarea id="fallback"></textarea>
    <div class="nav"><button class="btn" data-go="${dr.step - 1}">Back</button></div></div>`;
    }
    if (keptNote)
      h =
        `<div class="kept" data-testid="draft-kept" role="status"><p>We kept your unfinished character.</p><button type="button" class="btn" id="keptFresh" data-testid="draft-fresh">Start a fresh one instead</button></div>` +
        h;
    html($('card'), h);
    addSaveControl();
  }

  // The table's builder (<meta name="dcc-characters" content="api">, spec U5-AC5) saves to "My characters". The control
  // is a <template> in the page, cloned into the last step; the demo page has neither the meta nor the template.
  const charsMeta = document.querySelector('meta[name="dcc-characters"]');
  const tableMode = !!charsMeta && charsMeta.getAttribute('content') === 'api';
  // ZC5-AC4: the table's builder header carries the site brand above its h1, as /play/ does (the demo is unchanged)
  if (tableMode) {
    const top = document.querySelector('.top h1');
    if (top && top.parentNode) {
      const brand = document.createElement('p');
      brand.className = 'brand';
      brand.dataset.testid = 'brand';
      brand.textContent = 'Crawler Tools';
      top.parentNode.insertBefore(brand, top);
    }
  }
  let charId = (() => {
    const id = new URLSearchParams(location.search).get('character');
    return tableMode && id && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : '';
  })();
  // U7-AC2: ?new=1 starts a new character from a blank draft, kept in memory like ?character=<id>, so the device
  // draft (and any character already in it) is never read or overwritten.
  const newChar = tableMode && !charId && new URLSearchParams(location.search).get('new') === '1';
  if (charId || newChar) {
    editingChar = true;
    dr = blank();
  }
  // ZD1: a ?new=1 draft kept on this device reopens at the step it was on
  if (newChar) {
    baseline = contentOf(blank());
    const kept = load(NEW_KEY, null);
    if (kept && typeof kept === 'object' && !Array.isArray(kept)) {
      dr = Object.assign(blank(), kept);
      keptNote = dirty();
    }
  }
  addEventListener('beforeunload', (e) => {
    if (leaving || !dirty()) return;
    e.preventDefault();
    e.returnValue = '';
  });
  // U7-AC4: after a save, links back to the list and to a fresh character, under the save message.
  function showAfterSave(out) {
    const old = document.querySelector('.after-save');
    if (old) old.remove();
    const row = document.createElement('div');
    row.className = 'row after-save';
    [
      ['save-character-list', '/play/', 'Back to my characters'],
      ['save-character-new', '/builder/?new=1', 'Make another character'],
    ].forEach(([tid, href, text]) => {
      const a = document.createElement('a');
      a.className = 'btn';
      a.setAttribute('data-testid', tid);
      a.href = href;
      a.textContent = text;
      row.appendChild(a);
    });
    out.parentNode.insertBefore(row, out.nextSibling);
  }
  function hideAfterSave() {
    const old = document.querySelector('.after-save');
    if (old) old.remove();
  }
  // ZB1-AC2: the template sits after this script in the page, so a first render straight onto the last step (a
  // reload, or an edited character that is finished) runs before it is parsed: it is added once the page is in.
  // ZD6: the control sits at the top of the last step, above "Your sheet", with "Not saved yet" until the first save
  function addSaveControl() {
    const tpl = $('save-tpl'),
      at = $('saveTop');
    if (!tableMode || !at || !$('cpCode') || $('saveChar')) return;
    if (!tpl) {
      if (document.readyState === 'loading')
        document.addEventListener('DOMContentLoaded', addSaveControl, { once: true });
      return;
    }
    at.appendChild(tpl.content.cloneNode(true));
    const ns = $('notSaved');
    if (ns && charId) ns.hidden = true;
    addDeleteControl();
  }
  // ZD2: while a saved character is being edited, the heading and the page title say so
  const PAGE_TITLE = document.title,
    PAGE_H1 = (document.querySelector('.top h1') || {}).textContent;
  function renderHead() {
    const h1 = document.querySelector('.top h1');
    if (!tableMode || !charId) return;
    if (playedChar || missingChar) {
      if (h1) h1.textContent = PAGE_H1;
      document.title = PAGE_TITLE;
      return;
    }
    const name = String(dr.n || '').trim() || 'character';
    if (h1) h1.textContent = 'Edit ' + name;
    document.title = 'Edit ' + name + ' · ' + PAGE_TITLE;
  }
  // ZD9: GET /api/characters/<id> answered 404: no builder steps, the reason and the two ways on
  function renderMissing() {
    renderHead();
    html($('mini'), '');
    html($('pips'), '');
    html($('sheet'), '');
    const card = $('card');
    html(card, '');
    const box = document.createElement('div');
    box.className = 'qc';
    box.setAttribute('data-testid', 'character-missing');
    const h = document.createElement('h2');
    h.textContent = "That character isn't in your list any more.";
    const row = document.createElement('div');
    row.className = 'row';
    [
      ['/play/', 'Back to my characters'],
      ['/builder/?new=1', 'Make a new character'],
    ].forEach(([href, text]) => {
      const a = document.createElement('a');
      a.className = 'btn';
      a.href = href;
      a.textContent = text;
      row.appendChild(a);
    });
    box.append(h, row);
    card.appendChild(box);
  }
  // Spec Z2-AC1: "Delete character" beside save-character, only for a character saved on the table (?character=<id>,
  // or ?new=1 after its first save)
  function deleteButton() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn red';
    b.id = 'delChar';
    b.setAttribute('data-testid', 'character-delete');
    b.textContent = 'Delete character';
    return b;
  }
  function addDeleteControl() {
    const save = $('saveChar');
    if (!tableMode || !charId || !save || $('delChar')) return;
    save.parentNode.appendChild(deleteButton());
  }
  // Spec Z3-AC5: the view for a character that has played in a game: the reason, Delete, and the way back
  function renderPlayed() {
    renderHead();
    html($('mini'), '');
    const card = $('card');
    html(card, '');
    const box = document.createElement('div');
    box.className = 'qc';
    const h = document.createElement('h2');
    h.textContent = playedChar.name || 'Saved character';
    const p = document.createElement('p');
    p.className = 'msg';
    p.setAttribute('data-testid', 'character-played');
    p.textContent =
      "This character has played in a game, so the builder can't change it. Put it in a game to edit it on its Sheet.";
    const row = document.createElement('div');
    row.className = 'row';
    const back = document.createElement('a');
    back.className = 'btn';
    back.href = '/play/';
    back.textContent = 'Back to my characters';
    row.appendChild(back);
    row.appendChild(deleteButton());
    const msg = document.createElement('div');
    msg.className = 'msg';
    msg.id = 'delMsg';
    msg.setAttribute('role', 'status');
    box.append(h, p, row, msg);
    card.appendChild(box);
  }
  // The approve pop-up (spec Z1); on 204 (or 404: already gone) the page goes to /play/
  async function deleteCharacter(btn) {
    if (!charId || btn.disabled) return;
    const name = (playedChar && playedChar.name) || String(dr.n || '').trim() || 'this character';
    const ok = await DCCConfirm.ask({
      title: `Delete ${name}?`,
      lines: ['This character is deleted for good. This cannot be undone.'],
    });
    if (!ok) return;
    const live = $('delChar') || btn;
    const out = $('delMsg') || document.querySelector('[data-testid="save-character-msg"]');
    const say = (t) => {
      if (out) out.textContent = t;
    };
    live.disabled = true;
    live.textContent = 'Deleting…';
    say('Deleting…');
    try {
      const r = await fetch('/api/characters/' + encodeURIComponent(charId), { method: 'DELETE' });
      if (r.status === 204 || r.status === 404 || r.ok) {
        leaving = true;
        dropKept();
        location.assign('/play/');
        return;
      }
      say("Couldn't delete the character. Nothing changed. Try again.");
    } catch (e) {
      say("Couldn't reach the table, so nothing was deleted. Try again.");
    }
    live.disabled = false;
    live.textContent = 'Delete character';
  }
  function markName() {
    const f = $('f-n'),
      m = $('f-n-msg'),
      bad = nameTried && !String(dr.n || '').trim();
    if (f) {
      if (bad) f.setAttribute('aria-invalid', 'true');
      else f.removeAttribute('aria-invalid');
    }
    if (m) m.textContent = bad ? NAME_LINE : '';
  }
  async function saveCharacter(btn) {
    const out = document.querySelector('[data-testid="save-character-msg"]');
    const say = (t) => {
      out.textContent = t;
    };
    // ZD8: a crawler number that is not kept is refused with the field's own line
    if (noBad) return say(NO_LINE);
    const pr = finishMsgs(dr);
    if (pr.length) {
      // ZD7: a missing first name marks the field
      if (pr.includes(NAME_LINE)) {
        nameTried = true;
        markName();
      }
      return say('Not yet. ' + pr.join(' '));
    }
    btn.disabled = true;
    hideAfterSave();
    say('Saving...');
    try {
      const r = await fetch('/api/characters' + (charId ? '/' + charId : ''), {
        method: charId ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: myCode() }),
      });
      if (r.ok) {
        // U7-AC3: the first save of a new character makes this page its editor, so a second save replaces it.
        if (newChar && !charId) {
          const o = await r.json().catch(() => null);
          const id = o && typeof o.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(o.id) ? o.id : '';
          if (id) {
            charId = id;
            editingChar = true;
            history.replaceState(null, '', location.pathname + '?character=' + encodeURIComponent(id) + location.hash);
            addDeleteControl();
            renderHead();
          }
        }
        // ZD1: what was saved is the new baseline, and the device copy goes
        dropKept();
        baseline = contentOf(dr);
        baseDraft = JSON.parse(JSON.stringify(dr));
        const ns = $('notSaved');
        if (ns) ns.hidden = true;
        say('Saved to your characters.');
        showAfterSave(out);
      } else if (r.status === 409)
        say('You already have 20 characters, the most you can keep. Delete one to save another.');
      else if (r.status === 400) say('The table refused that sheet as invalid. Check every step is finished.');
      else say('Could not save the character. Try again, and tell the DM if it keeps happening.');
    } catch (e) {
      say('Could not reach the table. Check your connection and try again.');
    }
    btn.disabled = false;
  }
  if (charId) {
    fetch('/api/characters/' + charId)
      .then((r) => (r.status === 404 ? { missing: true } : r.ok ? r.json() : null))
      .then((o) => {
        if (o && o.missing) {
          // ZD9: a deleted or unknown character: say so, with the ways on, and no builder steps
          missingChar = true;
          renderIntake();
          return;
        }
        if (!o || typeof o.code !== 'string') return;
        if (o.code.trim().startsWith('DCT1.')) {
          playedChar = { name: typeof o.name === 'string' ? o.name : '' };
          renderIntake();
          return;
        }
        // ZD2: a saved character opens on Finish when it is done, else on its first unfinished step
        const savedDr = Object.assign(blank(), dec(o.code), { ss: 1 });
        savedDr.step = openStep(savedDr);
        baseDraft = JSON.parse(JSON.stringify(savedDr));
        baseline = contentOf(savedDr);
        dr = savedDr;
        // ZD1: unsaved changes kept on this device reopen where they were
        const kept = load(editKey(charId), null);
        if (kept && typeof kept === 'object' && !Array.isArray(kept)) {
          dr = Object.assign(blank(), kept);
          keptNote = dirty();
          if (!keptNote) dr = savedDr;
        }
        save('dccgen-draft5', dr);
        renderIntake();
      })
      .catch(() => {});
  }

  const myCode = () => enc(dr);
  // The code text for display; empty if the draft can't be encoded yet
  const safeCode = (p) => {
    try {
      return enc(p);
    } catch (e) {
      return '';
    }
  };
  function sheetText(p) {
    const st = stats(p),
      sk = skills(p),
      D = R.derived(p),
      cm = D.slotValue,
      L = [];
    L.push('=== FRONT ===');
    L.push(
      `Name: Crawler ${p.n || 'Unnamed'}   Race: ${p.an ? p.sp || 'Animal' : 'Human'}   Gender/Pronouns: ${p.pr || '-'}`,
    );
    L.push(`Level: ${D.level}   Crawler Number: ${p.no || '____'}   Class: none until Floor 3   Floor: ${D.floor}`);
    ST.forEach((t) => L.push(`${SN[t]}: ${st[t]} / ${st[t]} (enhanced / unenhanced)   ${t} MOD ${fmtMod(st[t])}`));
    L.push(`Health bar: 10 slots of ${cm} (${D.health} total)`);
    const dg = D.dodge;
    L.push(
      `Evade: d20 +${D.dexMod} (DEX mod)${dg ? ` +${dg} Dodge` : ''} + 0 buffs   Move: ${D.move}   Step: ${D.step}`,
    );
    L.push(`Damage Resistance: ${D.dr} armor + 0 buffs = ${D.dr}   AI Favor: ${D.aiFavor}   Size: ${D.size}`);
    L.push(`Max Mana: ${D.maxMana} / Current: ${D.maxMana}`);
    L.push('Attacks (Name | To hit: Rank + Stat Mod | Damage: Dice + Stat Mod | Effects):');
    sk.filter((s) => s.kind === 'Attack' || s.sp).forEach((s) => {
      const a = attackLine(s, st);
      L.push(`  ${s.n} | ${a.hit} | ${a.dmg} | ${a.rng}${a.extra ? ', ' + a.extra : ''}`);
    });
    L.push('');
    L.push('=== BACK ===');
    L.push('Popularity: 0');
    L.push(`Past Trauma: ${p.t || '-'}`);
    L.push(`Loose Ends: ${p.l || '-'}`);
    L.push(`Regrets: ${p.r || '-'}`);
    L.push(`Gear slots (what you were wearing): ${p.cl || '-'}`);
    L.push('Skills (Name | Rank | Stat & Mod | Check Type | Notes):');
    sk.forEach((s) =>
      L.push(
        `  ${s.n} | ${s.rk} | ${s.st === '—' ? 'None' : s.st + (stMod(s, st) != null ? ' +' + stMod(s, st) : '')} | ${s.ck} | ${s.src}${upNote(s) ? '. ' + upNote(s) : ''}`,
      ),
    );
    L.push(`Hotlist (suggested): ${hotlist(sk).join(', ')}`);
    L.push(`Inventory: ${[p.pk, p.od].filter(Boolean).join('; ') || '-'}`);
    L.push('');
    L.push('Untrained skills: ' + UNTR);
    return L.join('\n');
  }
  // The PDF sheet styles are in pdf.css (scoped to #pdfroot), loaded with the page: an inline <style> is refused by the CSP.
  function sheetPage(p) {
    const st = stats(p),
      sk = skills(p),
      D = R.derived(p),
      cm = D.slotValue,
      e = esc;
    const fld = (v, l, span) =>
      `<div${span ? ` class="s${span}"` : ''}><div class="fl">${v === '' ? '&nbsp;' : e(v)}</div><div class="l">${l}</div></div>`;
    const ownBg = new Set(
      (p.lp || [])
        .map((L, i) => (L && L.b === -1 ? `${R.eras(p)[i].g}: ${L.cn || 'own background'}` : null))
        .filter(Boolean),
    );
    const atk = sk
      .filter((s) => s.kind === 'Attack' || s.sp)
      .map((s) => {
        const a = attackLine(s, st);
        return `<tr><td${s.bk === 0 ? ' class="ut"' : ''}>${e(s.n)}</td><td class="nw">${s.rk} + ${s.sp ? modOf(st.INT) : stMod(s, st)}</td><td>${e(a.dmg)}</td><td>${e(a.rng)}${s.sp ? ', ' + s.sp[0] + ' mana' : ''}</td></tr>`;
      });
    while (atk.length < 5) atk.push('<tr><td>&nbsp;</td><td></td><td></td><td></td></tr>');
    const rows = sk.map(
      (s) =>
        `<tr><td class="nw${s.bk === 0 ? ' ut' : ''}">${e(s.n)}</td><td class="nw">${s.rk}</td><td class="nw">${s.st === '—' ? 'None' : e(s.st) + (stMod(s, st) != null ? ' +' + stMod(s, st) : '')}</td><td class="nw">${e(s.ck)}</td><td class="nw${ownBg.has(s.src) ? ' ut' : ''}">${e(s.src)}</td><td></td></tr>`,
    );
    while (rows.length < 15) rows.push('<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td></tr>');
    const hot = hotlist(sk);
    const inv = [p.cl ? 'Wearing: ' + p.cl : '', p.pk, p.od].filter(Boolean);
    const wpn = (p.cb || {}).k === 'weapon' ? p.cb.n : '';
    return `<div class="pg"><div class="fr"></div><div class="tl st"></div><div class="tr st"></div><div class="bl st"></div><div class="br st"></div>
<div class="hd"><h1>Crawler<br>sheet</h1><div class="hg">${fld('Crawler ' + (p.n || ''), 'Name', 3)}${fld(p.an ? p.sp || 'Animal' : 'Human', 'Race', 2)}${fld(p.pr || '', 'Pronouns')}${fld(String(D.level), 'Level')}${fld(p.no || '', 'Crawler number', 2)}${fld('—', 'Class')}${fld(String(D.floor), 'Floor')}${fld('0', 'Popularity')}</div></div>
<div class="mid"><div class="lc">
<div><p class="h"><span class="c">Stats</span><span class="n">enh / unenh · mod</span></p>${ST.map((t) => `<div class="box sb"><div><b>${t}</b><small>${SN[t]}</small></div><div class="sv">${st[t]} / ${st[t]}</div><div class="sm">${fmtMod(st[t])}</div></div>`).join('')}</div>
<div><p class="h"><span class="c">Health bar</span><span class="n">each slot = CON mod</span></p><div class="hb">${[10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((x, i) => `<div>${cm}<i>${x}%</i></div>`).join('')}</div></div>
<div><p class="h"><span class="c">Defense &amp; movement</span></p><div class="box df">
<div class="r"><span class="k">EVADE</span><span>d20 +</span>${fld(String(D.dexMod), 'DEX')}<span>+</span>${fld(D.dodge ? D.dodge + ' Dodge' : '', 'Buffs')}<span>=</span>${fld('', 'Total')}</div>
<div class="r"><span class="k">DR</span>${fld(String(D.dr), 'Armor')}<span>+</span>${fld('', 'Buffs')}<span>=</span>${fld('', 'Total')}</div>
<div class="g4">${fld(String(D.move), 'Move')}${fld(String(D.step), 'Step')}${fld(String(D.aiFavor), 'AI Favor')}${fld(D.size, 'Size')}</div>
<div class="r"><span class="k">MANA</span>${fld(String(D.maxMana), 'Max (= INT)')}${fld('', 'Current')}</div></div></div>
</div><div class="rc">
<div><p class="h"><span class="c">Attacks</span></p><table><thead><tr><th class="w25">Name</th><th class="w10">To hit</th><th class="w33">Damage</th><th class="w32">Range, mana</th></tr></thead><tbody>${atk.join('')}</tbody></table></div>
<div><p class="h"><span class="c">Skills</span><span class="n">check = d20 + rank + stat mod · tick ✓ when used</span></p><table><thead><tr><th class="w24">Name</th><th class="w7">Rank</th><th class="w11">Stat</th><th class="w25">Check type</th><th class="w28">From / notes</th><th class="w5">✓</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
<div><p class="h"><span class="c">Buffs &amp; debuffs</span></p><div class="g2x4 box g2">${fld('', 'External buff 1')}${fld('', 'External buff 2')}${fld('', 'External buff 3')}${fld('', 'Debuffs')}</div></div>
</div></div>
<div class="bt"><div><p class="h"><span class="c">Hotlist</span></p><div class="hl">${Array.from({ length: 10 }, (_, i) => `<div class="box${hot[i] && !SKD[hot[i]] && !SPD[hot[i]] && hot[i] !== 'Heal' ? ' ut' : ''}">${e(hot[i] || '')}</div>`).join('')}</div></div>
<div><p class="h"><span class="c">Gear slots</span></p>${['Head', 'Torso', 'Arms', 'Hands', 'Legs', 'Feet'].map((g) => `<div class="gr"><span>${g}</span><em>${g === 'Hands' ? e(wpn) : ''}</em></div>`).join('')}<div class="gr"><span class="u-wauto">Accessories (max 10)</span></div></div>
<div><p class="h"><span class="c">Baggage</span></p>${fld(p.t || '', 'Past trauma')}${fld(p.l || '', 'Loose ends')}${fld(p.r || '', 'Regrets')}</div>
<div class="iv"><p class="h"><span class="c">Inventory</span></p>${Array.from({ length: 7 }, (_, i) => `<div class="fl">${inv[i] ? e(inv[i]) : '&nbsp;'}</div>`).join('')}</div></div>
<div class="tip"><div><b>Stat mods</b> ${modRanges()
      .slice(0, 6)
      .map(([r, m]) => r + ' +' + m)
      .join(
        ' · ',
      )}</div><div><b>Difficulty</b> unopposed 10 + floor × 2 · opposed 10 + foe's mod + floor · <b>rank die</b> ${dieRanges()
      .slice(0, 3)
      .map(([r, d]) => r + ': ' + d)
      .join(
        ' · ',
      )}</div><div><b>Advance</b> d20 ≥ rank: +1 rank. Rank ≤4 every 2 hrs of play, 5+ each floor. Max rank 15.</div><div class="ut"><b>Untrained</b> ${e(UNTR)}</div></div></div>`;
  }
  let DL = null;
  try {
    window.claude
      ?.use?.('downloads')
      .then((d) => {
        DL = d;
      })
      .catch(() => {});
  } catch (_) {}
  // Outside claude.ai (no window.claude) a file is saved through a Blob and <a download> (spec F1-AC6)
  const blobSaver = {
    save: async ({ filename, data }) => {
      const url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.hidden = true;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    },
  };
  const saver = () => DL || (window.claude ? null : blobSaver);
  let libs = null;
  // The PDF libraries are self-hosted (/vendor/) and loaded on first use through DCCDom (Trusted Types). The single-file
  // test page carries them inline, so they are already there.
  const pdfLibs = () =>
    libs ||
    (libs = (
      window.html2canvas && window.jspdf ? Promise.resolve() : Promise.all(DCCDom.SCRIPTS.map(DCCDom.loadScript))
    ).catch((e) => {
      libs = null;
      throw e;
    }));
  // Nothing on a sheet is cut off (A6 AC2, review R-A7, verify B1). Rows keep their printed height, so 15 skills and the
  // footer always fit. Text too wide for its box:
  //  - book/rules text is never shortened: it shrinks to 9px, then wraps onto two lines, then shrinks down to 7px;
  //  - player-typed text (class "ut", and the .fl fields: names, baggage, inventory) shrinks to 9px, wraps onto two
  //    lines where the box is tall enough, and past that is shortened at a character boundary with "…".
  const PDF_MIN_PX = 9,
    PDF_BOOK_MIN_PX = 7,
    PDF_LH = 1.05;
  function fitText(root) {
    const textH = (el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getBoundingClientRect().height;
    };
    root.querySelectorAll('.pg td').forEach((td) => {
      td.style.whiteSpace = 'nowrap';
    });
    root.querySelectorAll('.pg td,.pg .fl,.pg .hl div').forEach((el) => {
      const full = el.textContent;
      if (!full.trim()) return;
      const typed = el.classList.contains('ut') || el.classList.contains('fl');
      const wide = () => el.scrollWidth > el.clientWidth + 0.5;
      if (!wide()) return;
      const cs = getComputedStyle(el),
        room = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
        fs0 = parseFloat(cs.fontSize);
      const size = (v) => {
        el.style.fontSize = v + 'px';
      };
      let fs = fs0;
      while (wide() && fs > PDF_MIN_PX) {
        fs = Math.max(PDF_MIN_PX, fs - 0.5);
        size(fs);
      }
      if (!wide()) return;
      const floor = typed ? PDF_MIN_PX : PDF_BOOK_MIN_PX;
      const wrap = () =>
        Object.assign(el.style, {
          whiteSpace: 'normal',
          lineHeight: String(PDF_LH),
          overflowWrap: 'anywhere',
          wordBreak: 'normal',
          textOverflow: 'clip',
        });
      const twoFits = () => !wide() && textH(el) <= room + 0.5 && el.scrollHeight <= el.clientHeight + 0.5;
      // two lines, as large as the box allows (not above the original size)
      let two = Math.min(fs0, Math.floor((room / (2 * PDF_LH)) * 2) / 2),
        fits;
      if (two >= floor) {
        wrap();
        size(two);
        while (!twoFits() && !typed && two > floor) {
          two = Math.max(floor, two - 0.5);
          size(two);
        }
        fits = twoFits;
      } else {
        size(floor);
        Object.assign(el.style, { whiteSpace: 'nowrap', textOverflow: 'clip' });
        fits = () => !wide();
      }
      if (fits() || !typed) return;
      // typed text only: shorten at a character boundary (keeping whole surrogate pairs) until text + "…" fits
      const ch = Array.from(full);
      let lo = 0,
        hi = ch.length;
      const put = (n) => {
        el.textContent = ch.slice(0, n).join('').trimEnd() + '…';
      };
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        put(mid);
        if (fits()) lo = mid;
        else hi = mid - 1;
      }
      put(lo);
      el.title = full;
    });
  }
  let busy = false;
  async function saveSheets(list, msgEl) {
    if (busy) return;
    const out = saver();
    if (!out) {
      msgEl.textContent =
        "Saving files isn't available in this view. Open this page on claude.ai in a browser and try again, or use Copy character sheet.";
      return;
    }
    const clean = list.map((p) => Object.assign({}, p, { n: String(p.n || '').replace(' (sample)', '') }));
    const nm = clean.length === 1 ? `Crawler ${clean[0].n || 'sheet'}` : 'Party crawler sheets';
    const filename =
      nm
        .replace(/[^\p{L}\p{N} _-]/gu, '')
        .trim()
        .slice(0, 80) + '.pdf';
    busy = true;
    let root = null;
    try {
      msgEl.textContent = 'Building the PDF…';
      await pdfLibs();
      DCCDom.allowPdfClone(window);
      root = document.createElement('div');
      root.id = 'pdfroot';
      root.setAttribute('aria-hidden', 'true');
      html(root, clean.map(sheetPage).join(''));
      document.body.appendChild(root);
      try {
        await Promise.all(
          [
            '400 12px Bungee',
            '400 12px Barlow',
            '600 12px Barlow',
            '700 12px Barlow',
            '600 12px "Barlow Condensed"',
            '700 12px "Barlow Condensed"',
          ].map((f) => document.fonts.load(f)),
        );
        await document.fonts.ready;
      } catch (_) {}
      fitText(root);
      const W = 595.5,
        H = 792,
        pdf = new window.jspdf.jsPDF({ unit: 'pt', format: [W, H], compress: true });
      const pages = [...root.querySelectorAll('.pg')];
      for (let i = 0; i < pages.length; i++) {
        msgEl.textContent =
          pages.length > 1 ? `Building the PDF… page ${i + 1} of ${pages.length}` : 'Building the PDF…';
        const cv = await window.html2canvas(pages[i], {
          scale: 2,
          backgroundColor: '#ffffff',
          logging: false,
          width: 794,
          height: 1056,
        });
        if (i) pdf.addPage([W, H]);
        pdf.addImage(cv.toDataURL('image/jpeg', 0.93), 'JPEG', 0, 0, W, H);
      }
      const data = pdf.output('arraybuffer');
      await out.save({ filename, data });
      msgEl.textContent = 'PDF saved. One page per crawler; it fits A4 and Letter.';
    } catch (err) {
      msgEl.textContent =
        err && err.code === 'declined'
          ? 'Download cancelled.'
          : err && err.message === 'load'
            ? "Couldn't load the PDF tools. Check your connection and try again."
            : "The PDF couldn't be made here. Try again, or open this page in a browser.";
    } finally {
      if (root) root.remove();
      busy = false;
    }
  }
  async function copy(txt, okMsg) {
    try {
      await navigator.clipboard.writeText(txt);
      $('imsg').textContent = okMsg;
      $('fallback').style.display = 'none';
    } catch (e) {
      const f = $('fallback');
      f.style.display = 'block';
      f.value = txt;
      f.select();
      $('imsg').textContent = 'Copying was blocked here. Select the text below and copy it yourself.';
    }
  }
  // The sample crawlers come from the shared module (src/rules/samples.js); each use gets its own copy
  const SAMPLE = () => JSON.parse(JSON.stringify(DCCSamples.DRAFTS));
  let party = (load('dccgen-party5', null) || []).filter((p) => !p.smp);
  if (!party.length) party = SAMPLE();

  // ZD5: switching between Human and Animal clears the answers, backgrounds and combat pick (spec Y)
  function setKind(an) {
    dr.an = an;
    // spec Y: animals answer their own question sets, so the answers start again
    if (an) dr.aq = 1;
    else delete dr.aq;
    dr.a = Array(Q.length).fill(-1);
    dr.ra = Array(RQ.length).fill(-1);
    dr.ord = null;
    dr.lp = blankLp();
    dr.cb = { k: '', n: '', st: '' };
  }
  const hasPicks = () =>
    dr.a.some((v) => v >= 0) ||
    dr.ra.some((v) => v >= 0) ||
    dr.lp.some(
      (L) => !!L && (L.b != null || (L.pk || []).length > 0 || !!L.cn || (L.cs || []).some((c) => c && c.n)),
    ) ||
    !!dr.cb.k;
  async function askKind(an) {
    const kind = an ? 'Animal' : 'Human';
    const ok = await DCCConfirm.ask({
      title: `Switch to ${kind}?`,
      lines: [
        'Animals answer their own questions and use their own backgrounds, so your answers, backgrounds and combat pick are cleared.',
      ],
    });
    if (!ok || an === dr.an) return;
    setKind(an);
    save('dccgen-draft5', dr);
    renderIntake();
  }
  // ZD11: after a step change, focus goes to the new step's heading, so it is announced
  function focusStep() {
    const h = $('card').querySelector('h2');
    if (!h) return;
    try {
      h.focus({ preventScroll: true });
    } catch (_) {}
    if (h.getBoundingClientRect().top < 0) h.scrollIntoView({ block: 'start' });
  }
  $('v-intake').addEventListener('click', (e) => {
    const T = e.target.closest('button');
    if (!T || T.disabled) return;
    const k = steps(dr.m)[dr.step],
      d = T.dataset,
      was = dr.step;
    if (d.mode) {
      if (dr.m !== d.mode) {
        dr.m = d.mode;
        dr.ord = null;
      }
    } else if (d.an !== undefined) {
      const an = d.an === '1';
      if (an !== dr.an) {
        if (hasPicks()) {
          askKind(an);
          return;
        }
        setKind(an);
      }
    } else if (d.sz) {
      dr.sz = d.sz;
    } else if (d.bg !== undefined && k[0] === 'e') {
      const L = dr.lp[+k.slice(1)],
        b = +d.bg;
      if (L.rolled === 'none') delete L.rolled;
      if (L.b !== b) {
        L.b = b;
        L.pk = [];
      }
    } else if (d.roll && k[0] === 'e') {
      const i = +k.slice(1),
        L = dr.lp[i],
        table = lpt(dr)[i],
        ok = table.map((_, j) => j).filter((j) => !deadEnd(dr, i, j));
      if (!ok.length) {
        L.rolled = 'none';
        L.b = null;
        L.pk = [];
      } else {
        const r = 1 + ok[Math.floor(Math.random() * ok.length)];
        L.rolled = r;
        if (L.b !== r - 1) {
          L.b = r - 1;
          L.pk = [];
        }
      }
    } else if (d.pk && k[0] === 'e') {
      const L = dr.lp[+k.slice(1)];
      if (L.pk.includes(d.pk)) L.pk = L.pk.filter((x) => x !== d.pk);
      else {
        L.pk.push(d.pk);
        if (L.pk.length > 2) L.pk.shift();
      }
    } else if (d.ra !== undefined && k[0] === 'r') {
      dr.ra[+k.slice(1)] = +d.ra;
      dr.ord = null;
      dr.step++;
    } else if (d.a !== undefined && k[0] === 'q') {
      dr.a[+k.slice(1)] = +d.a;
      dr.ord = null;
      dr.step++;
    } else if (d.up !== undefined || d.dn !== undefined) {
      const o = order(dr).slice(),
        i = d.up !== undefined ? +d.up : +d.dn,
        j = d.up !== undefined ? i - 1 : i + 1;
      [o[i], o[j]] = [o[j], o[i]];
      dr.ord = o;
    } else if (T.id === 'resetOrd') {
      dr.ord = null;
    } else if (d.cb) {
      if (dr.cb.k !== d.cb) dr.cb = { k: d.cb, n: '', st: d.cb === 'spell' ? 'INT' : 'STR' };
    } else if (d.wp) {
      if (d.wp === '__custom') dr.cb = { k: 'weapon', n: '', st: 'STR', custom: 1 };
      else dr.cb = { k: 'weapon', n: d.wp, st: SKD[d.wp][0] };
    } else if (d.sp) {
      dr.cb.n = d.sp;
    } else if (d.fs) {
      dr.cb.n = d.fs;
    } else if (T.id === 'keptFresh') {
      // ZD1: "Start a fresh one instead": a blank draft (?new=1), or the saved version (?character=<id>)
      keptNote = false;
      dropKept();
      dr = charId && baseDraft ? JSON.parse(JSON.stringify(baseDraft)) : blank();
      renderIntake();
      focusStep();
      return;
    } else if (d.go !== undefined) {
      const n = +d.go;
      if (n < 0) return;
      dr.step = n;
    } else if (T.id === 'rollNo') {
      dr.no = String(500000 + Math.floor(Math.random() * 12400001));
    } else if (['cpSheet', 'cpCode', 'dlSheet'].includes(T.id) && noBad) {
      // ZD8: the number shown is not the one that would be used, so nothing is copied
      $('imsg').textContent = NO_LINE;
      return;
    } else if (['cpSheet', 'cpCode', 'toParty', 'dlSheet'].includes(T.id) && problems(dr).length) {
      $('imsg').textContent = 'Not yet. ' + problems(dr).join(' ');
      return;
    } else if (T.id === 'delChar') {
      deleteCharacter(T);
      return;
    } else if (T.id === 'saveChar' || T.id === 'saveChar2') {
      saveCharacter($('saveChar') || T);
      return;
    } else if (T.id === 'dlSheet') {
      saveSheets([dec(myCode())], $('imsg'));
      return;
    } else if (T.id === 'cpSheet') {
      copy(sheetText(dr), 'Character sheet copied.');
      return;
    } else if (T.id === 'cpCode') {
      copy(myCode(), 'Character code copied. Send it to your DM.');
      return;
    } else if (T.id === 'toParty') {
      const me = dec(myCode());
      party = party.filter((p) => !p.smp && p.n !== me.n);
      party.push(me);
      const ok = save('dccgen-party5', party);
      save('dccgen-draft5', dr);
      renderParty();
      html($('imsg'), esc(savedMsg(ok)) + ' <a href="#party">See it in the party tab</a>.');
      return;
    } else if (T.id === 'restart') {
      if (d.sure) {
        dr = blank();
        // ZD1: Start over also forgets the copy kept on this device
        if (editingChar) {
          keptNote = false;
          dropKept();
          renderIntake();
          focusStep();
          return;
        }
      } else {
        d.sure = 1;
        T.textContent = 'Tap again to wipe answers';
        return;
      }
    } else return;
    if (dr.step !== was) keptNote = false;
    save('dccgen-draft5', dr);
    renderIntake();
    if (dr.step !== was) {
      focusStep();
      if (d.focus && $(d.focus)) $(d.focus).focus();
    } else if (d.focus && $(d.focus)) $(d.focus).focus();
    if ((d.ra !== undefined || d.a !== undefined) && innerWidth < 820) $('card').scrollIntoView({ block: 'start' });
    if (d.bg !== undefined || d.roll) {
      const el = $('pickh') || $('cn' + k.slice(1));
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  });
  $('v-intake').addEventListener('input', (e) => {
    const t = e.target,
      d = t.dataset;
    if (d.cs) {
      const [i, j] = d.cs.split('.').map(Number);
      const c = dr.lp[i].cs[j],
        was = !!book(c.n);
      c.n = t.value;
      if (was !== !!book(t.value)) {
        save('dccgen-draft5', dr);
        const pos = t.selectionStart;
        renderIntake();
        const el = document.querySelector(`[data-cs="${d.cs}"]`);
        if (el) {
          el.focus();
          try {
            el.setSelectionRange(pos, pos);
          } catch (_) {}
        }
        return;
      }
    } else if (d.cst) {
      const [i, j] = d.cst.split('.').map(Number);
      dr.lp[i].cs[j].st = t.value;
    } else if (d.cn !== undefined) {
      dr.lp[+d.cn].cn = t.value;
    } else if (t.id === 'cbn') dr.cb.n = t.value;
    else if (t.id === 'cbs') dr.cb.st = t.value;
    else {
      const m = {
        'f-n': 'n',
        'f-no': 'no',
        'f-pr': 'pr',
        'f-sp': 'sp',
        'f-t': 't',
        'f-l': 'l',
        'f-r': 'r',
        'f-cl': 'cl',
        'f-pk': 'pk',
        'f-od': 'od',
      }[t.id];
      if (!m) return;
      if (m === 'no') {
        // ZB5-AC5: digits only, 500,000 to 12,900,000; anything else is not kept, and says so under the field
        const digits = crawlerNoClean(t.value);
        const ok = crawlerNoOk(digits);
        const msg = $('f-no-msg');
        if (msg) msg.textContent = ok ? '' : NO_LINE;
        t.setAttribute('aria-invalid', ok ? 'false' : 'true');
        noBad = !ok; // ZD8: Save and Copy are refused while the field shows a number that is not kept
        if (ok) dr.no = digits; // a bad value keeps the last good number
      } else dr[m] = t.value;
      if (m === 'n') {
        markName();
        renderHead();
        const lab = $('f-n-label');
        if (lab && dr.an) lab.textContent = `Name (you'll be Crawler ${String(dr.n || '').trim() || '…'})`;
      }
    }
    save('dccgen-draft5', dr);
    renderSheet();
    const pv = $('card').querySelector('.pv');
    if (pv) {
      const t = document.createElement('template');
      html(t, previewHTML(dr));
      pv.replaceWith(t.content);
    }
    refreshLive();
  });

  // ZD2: the phone's "Jump to step" list
  $('v-intake').addEventListener('change', (e) => {
    if (e.target.id !== 'stepJump') return;
    const n = +e.target.value;
    if (!(n >= 0) || n === dr.step) return;
    dr.step = n;
    keptNote = false;
    save('dccgen-draft5', dr);
    renderIntake();
    focusStep();
  });

  const USEFUL = [
    'First Aid',
    'Perception',
    'Detect Trap',
    'Lockpicking',
    'Stealth',
    'Repair',
    'Survival',
    'Negotiation',
    'Investigation',
    'Persuasion',
  ];
  function renderParty() {
    if (!party.length) {
      html($('pbody'), '<p class="u-mut">No crawlers yet. Paste a code above.</p>');
      return;
    }
    const cs = party.map((p) => ({ p, st: stats(p), sk: skills(p), pr: problems(p) }));
    const smp = party.some((p) => p.smp);
    const rows = cs
      .map(({ p, st, pr }, i) => {
        const cb = p.cb || {};
        return `<tr><td data-l="Crawler">${esc(p.n)}<span class="tag">${p.an ? esc(p.sp || 'Animal') : 'Human'} · Level ${R.derived(p).level} · ${p.m === 'real' ? 'measures' : 'questions'}${pr.length ? ' · unfinished' : ''}</span></td>${ST.map((t) => `<td class="n" data-l="${t}">${st[t] === 6 ? `<span class="hi">6</span>` : st[t]}</td>`).join('')}<td class="n" data-l="Health">${R.derived(p).health}</td><td data-l="Extra combat">${esc(cb.n || '-')}<span class="tag">${cb.k === 'spell' ? 'Spell' : cb.k === 'fist' ? 'Unarmed style' : cb.k === 'nat' ? 'Natural weapon' : cb.k === 'weapon' ? 'Weapon' : ''}</span></td><td data-l=""><button class="x" data-sheet="${i}" aria-label="Download PDF sheet for ${esc(p.n)}">PDF</button> <button class="x" data-rm="${i}" aria-label="Remove ${esc(p.n)}">Remove</button></td></tr>`;
      })
      .join('');
    const codesHtml = cs.some(({ p }) => !p.smp)
      ? `<h3>Character codes</h3><p class="note">Each code brings that crawler into the builder's party tab or the tracker.</p>${cs
          .map(({ p }, i) =>
            p.smp
              ? ''
              : `<div class="fld codefld"><label for="cc-${i}">${esc(p.n)}</label><textarea id="cc-${i}" class="codebox" data-testid="crawler-code" data-name="${esc(p.n)}" readonly rows="3">${esc(safeCode(p))}</textarea><div class="row"><button class="btn" data-testid="crawler-code-copy" data-cc="${i}" aria-label="Copy code for ${esc(p.n)}">Copy code</button></div></div>`,
          )
          .join('')}`
      : '';
    const own = {};
    cs.forEach(({ p, sk }) =>
      sk.forEach((s) => {
        if (s.src === 'Everyone') return;
        const key = s.n.toLowerCase();
        (own[key] = own[key] || { n: s.n, st: s.st, who: [] }).who.push(`${p.n.replace(' (sample)', '')} ${s.rk}`);
      }),
    );
    const have = Object.values(own)
      .sort((x, y) => x.n.localeCompare(y.n))
      .map(
        (o) =>
          `<tr><td data-l="Skill">${esc(o.n)} <span class="tag">${esc(o.st)}</span></td><td data-l="Who">${esc(o.who.join(', '))}</td></tr>`,
      )
      .join('');
    const gaps = USEFUL.filter((n) => !own[n.toLowerCase()]);
    const sixes = {};
    cs.forEach(({ p, st }) =>
      ST.forEach((t) => {
        if (st[t] === 6) (sixes[t] = sixes[t] || []).push(p.n.replace(' (sample)', ''));
      }),
    );
    const casters = cs.filter((x) => (x.p.cb || {}).k === 'spell').length,
      animals = cs.filter((x) => x.p.an).length;
    html(
      $('pbody'),
      `${smp ? '<p class="note">These three are sample crawlers so you can see the view working. Adding or saving a real one clears them.</p>' : ''}
  <p><b>Balanced by the book: every crawler uses the 6-5-4-3-2 array and the same 11 skill ranks.</b> Gold marks each crawler's best stat. ${casters ? `${casters} starting spellcaster${casters > 1 ? 's' : ''}.` : 'No starting spellcasters.'}</p>${animals > 1 ? `<div class="warn">${animals} animal crawlers. The book allows only one per party.</div>` : ''}
  ${codesHtml}<div class="u-mb12 row"><button class="btn" id="dlAll">Download all sheets (one PDF)</button></div><div class="scroll" tabindex="0" role="region" aria-label="Party crawlers table"><table class="stack"><thead><tr><th>Crawler</th>${ST.map((t) => `<th class="n">${t}</th>`).join('')}<th class="n">Health</th><th>Extra combat</th><th><span class="u-vh">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>
  <div class="cols"><div><h3>Who covers what</h3><div class="scroll" tabindex="0" role="region" aria-label="Who covers what table"><table class="stack"><thead><tr><th>Skill</th><th>Who, and rank</th></tr></thead><tbody>${have}</tbody></table></div><p class="note">Unarmed Combat and Heal are left out, since everyone has them.</p></div>
  <div><h3>Party strengths</h3><p>${ST.map((t) => `<b>${SN[t]}:</b> ${sixes[t] ? esc(sixes[t].join(', ')) : '<span class="u-mut">nobody\'s best</span>'}`).join('<br>')}</p>
  <h3 class="u-mt18">Handy skills nobody has</h3><p>${gaps.length ? gaps.join(', ') : 'All covered.'}</p><p class="note">Anyone can try an untrained skill and start ranking it up through use.</p></div></div>`,
    );
  }
  $('addCode').addEventListener('click', () => {
    const bits = $('paste').value.split(/\s+/).filter(Boolean);
    let ok = 0,
      bad = 0,
      old = 0;
    bits.forEach((b) => {
      try {
        const o = dec(b);
        if (!ok) party = party.filter((p) => !p.smp);
        party.push(o);
        ok++;
      } catch (e) {
        e && e.message === 'old' ? old++ : bad++;
      }
    });
    save('dccgen-party5', party);
    renderParty();
    if (ok) $('paste').value = '';
    $('pmsg').textContent =
      (ok ? `Added ${ok} crawler${ok > 1 ? 's' : ''}. ` : '') +
      (old ? `${old} code${old > 1 ? 's are' : ' is'} from an older version of this page; ask for a new one. ` : '') +
      (bad ? `${bad} code${bad > 1 ? 's' : ''} couldn't be read; check it was copied whole.` : '');
  });
  $('clearParty').addEventListener('click', () => {
    party = [];
    save('dccgen-party5', party);
    renderParty();
    $('pmsg').textContent = 'Party cleared.';
  });
  $('pbody').addEventListener('click', (e) => {
    const s = e.target.closest('[data-sheet]');
    if (s) {
      saveSheets([party[+s.dataset.sheet]], $('pmsg'));
      return;
    }
    if (e.target.closest('#dlAll')) {
      saveSheets(party, $('pmsg'));
      return;
    }
    const cc = e.target.closest('[data-cc]');
    if (cc) {
      const ta = cc.closest('.codefld').querySelector('textarea');
      navigator.clipboard.writeText(ta.value).then(
        () => {
          $('pmsg').textContent = 'Character code copied. Send it to your DM.';
        },
        () => {
          ta.focus();
          ta.select();
          $('pmsg').textContent = 'Copying was blocked here. The code is selected; copy it yourself.';
        },
      );
      return;
    }
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    party.splice(+b.dataset.rm, 1);
    save('dccgen-party5', party);
    renderParty();
  });

  function renderRules() {
    html(
      $('mods'),
      `<table><thead><tr><th>Score</th><th class="n">Mod</th></tr></thead><tbody>${modRanges()
        .map(([r, m]) => `<tr><td>${r}</td><td class="n">+${m}</td></tr>`)
        .join('')}</tbody></table>`,
    );
    $('s-eff').checked = set.eff;
    $('untrRules').textContent = UNTR;
    const lifeRef = (QQ) =>
      QQ.map((q, i) =>
        q.a
          .map(
            (x, j) =>
              `<tr><td data-l="Question">${j ? '' : `<b>${i + 1}. ${q.g}</b><span class="tag">${q.q}</span>`}</td><td data-l="Answer">${x[0]}</td><td data-l="Leans" class="u-nw">${x[1]}</td></tr>`,
          )
          .join(''),
      ).join('');
    const life = lifeRef(Q),
      lifeA = lifeRef(R.ANIMAL_QUESTIONS);
    const lpRef = (E, T) =>
      E.map(
        (e, i) =>
          `<tr><td data-l="Stage"><b>${e.g}</b><span class="tag">${e.t} · rank ${e.rk}</span></td><td data-l="Backgrounds">${T[i].map(([n, sk]) => `<b>${esc(n)}:</b> ${sk.map(esc).join(', ')}`).join('<br>')}</td></tr>`,
      ).join('');
    const realRef = (MM) =>
      MM.map(
        (q, i) =>
          `<tr><td data-l="Measure"><b>${i + 1}.</b> ${q.q}</td><td data-l="Stat">${q.st}</td><td data-l="Answers">${q.a.join(' / ')}</td></tr>`,
      ).join('');
    const real = realRef(RQ),
      realA = realRef(R.ANIMAL_MEASURES);
    const skl = SKN.map((n) => {
      const d = SKD[n];
      return `<tr><td data-l="Skill">${esc(n)}</td><td data-l="Stat">${d[0]}</td><td data-l="Type">${d[1]}</td><td data-l="Check">${esc(d[2])}${d[3] ? ` · ${esc(d[3][0])} · ${d[3][1]}${d[3][3] ? ' + ' + d[3][3] : ''} ${d[3][2]}` : ''}</td></tr>`;
    }).join('');
    html(
      $('qref'),
      `<h3 class="sub3">Personality questions</h3><div class="scroll" tabindex="0" role="region" aria-label="Personality questions table"><table class="stack"><thead><tr><th>Question</th><th>Answer</th><th>Leans</th></tr></thead><tbody>${life}</tbody></table></div>
  <h3 class="sub3">Real life measures</h3><p class="u-mt0 note">Each answer counts 0, 1 or 2 toward its stat. Passing counts 1.</p><div class="scroll" tabindex="0" role="region" aria-label="Real life measures table"><table class="stack"><thead><tr><th>Measure</th><th>Stat</th><th>Answers, 0 to 2</th></tr></thead><tbody>${real}</tbody></table></div>
  <h3 class="sub3">Animal personality questions</h3><div class="scroll" tabindex="0" role="region" aria-label="Animal personality questions table"><table class="stack"><thead><tr><th>Question</th><th>Answer</th><th>Leans</th></tr></thead><tbody>${lifeA}</tbody></table></div>
  <h3 class="sub3">Animal real life measures</h3><p class="u-mt0 note">Measures of a real animal. Each answer counts 0, 1 or 2 toward its stat. Passing counts 1.</p><div class="scroll" tabindex="0" role="region" aria-label="Animal real life measures table"><table class="stack"><thead><tr><th>Measure</th><th>Stat</th><th>Answers, 0 to 2</th></tr></thead><tbody>${realA}</tbody></table></div>
  <h3 class="sub3">Life path backgrounds (pick two of three skills)</h3><div class="scroll" tabindex="0" role="region" aria-label="Life path backgrounds table"><table class="stack"><thead><tr><th>Stage</th><th>Backgrounds and their skills</th></tr></thead><tbody>${lpRef(ERAH, LPH)}</tbody></table></div>
  <h3 class="sub3">Animal life path</h3><div class="scroll" tabindex="0" role="region" aria-label="Animal life path table"><table class="stack"><thead><tr><th>Stage</th><th>Backgrounds and their skills</th></tr></thead><tbody>${lpRef(ERAA, LPA)}</tbody></table></div>
  <h3 class="sub3">Skills in the book</h3><p class="u-mt0 note">Attack damage also adds the rank die (Table 14): ${dieRanges()
    .map(([r, d]) => `${d} at rank${r.includes('\u2013') ? 's' : ''} ${r.replace('\u2013', ' to ')}`)
    .join(
      ', ',
    )}.</p><div class="scroll" tabindex="0" role="region" aria-label="Skills in the book table"><table class="stack"><thead><tr><th>Skill</th><th>Stat</th><th>Type</th><th>Check, and attack details</th></tr></thead><tbody>${skl}</tbody></table></div>`,
    );
  }
  function readSet() {
    set.eff = $('s-eff').checked;
    save('dccgen-set3', set);
    renderIntake();
    renderParty();
  }
  $('v-rules').addEventListener('change', (e) => {
    if (e.target.id === 's-eff') readSet();
  });
  $('s-save').addEventListener('click', () => {
    readSet();
    $('smsg').textContent = savedMsg(stored);
  });

  // ZA3-AC5: on the table the intake is the whole page (no Party or GM rules tab); the demo keeps both.
  // ZA1-AC2: the table's builder has Home and Log out in its header, like every table page.
  if (tableMode) {
    ['t-party', 't-rules', 'v-party', 'v-rules'].forEach((id) => {
      $(id).hidden = true;
    });
    // ZB5-AC4: a strip with one tab (t-intake alone) says nothing, so on the table it is not shown
    document.querySelector('header.top .tabs').hidden = true;
    if (typeof DCCLogout !== 'undefined') {
      DCCLogout.known(true);
      DCCLogout.place(document.querySelector('header.top'));
      // Home and Log out sit above the tab row, so the tab stays joined to the page below it
      const row = document.querySelector('header.top .dcc-acct'),
        nav = document.querySelector('header.top .tabs');
      if (row && nav) nav.parentNode.insertBefore(row, nav);
    }
  }
  function route() {
    const h = location.hash.slice(1),
      v = !tableMode && ['party', 'rules'].includes(h) ? h : 'intake';
    ['intake', 'party', 'rules'].forEach((x) => {
      $('v-' + x).classList.toggle('on', x === v);
      x === v ? $('t-' + x).setAttribute('aria-current', 'page') : $('t-' + x).removeAttribute('aria-current');
    });
  }
  addEventListener('hashchange', route);
  renderIntake();
  renderParty();
  renderRules();
  route();
  window.__dccBuilder = { draft: () => dr, party: () => party };
})();
