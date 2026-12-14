/* global DCCEffects */
/* DCC Crawler Tools: play rules (DCCPlay), workstream B.
   Plain ES2019 script, no imports. Pure functions: no DOM, no storage; dice only through an injected rng.
   Builds on DCCRules (creation rules). Sources: DCC RPG project docs 01-12 via docs/RULES.md,
   the GM rulings in docs/SPEC.md ("Decisions and GM rulings", "Decisions from the mockup review"). */
/* global DCCKit */
var DCCPlay = (function () {
  'use strict';
  var R = typeof DCCRules !== 'undefined' ? DCCRules : (typeof require === 'function' ? require('./rules.js') : null);

  var SCHEMA = 1;
  var STATS = R.STATS;
  var MINUS = '−';

  // ---------------------------------------------------------------- helpers
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  // Own-property lookup: names like "constructor" or "__proto__" never match inherited members (review R-B5)
  var HAS = Object.prototype.hasOwnProperty;
  function own(o, k) { return o && typeof k === 'string' && HAS.call(o, k) ? o[k] : undefined; }
  function int(v, lo, hi, dflt) {
    var n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    if (!Number.isFinite(n)) return dflt;
    n = Math.trunc(n);
    return Math.max(lo, Math.min(hi, n));
  }
  function s(v, cap) { return (v === null || v === undefined ? '' : String(v)).slice(0, cap || 400); }
  function pickRng(rng) { return typeof rng === 'function' ? rng : Math.random; }
  // DCCEffects (debuffs, Popularity) loads after this module, so it is looked up when needed (workstream P)
  function FX() { return typeof DCCEffects !== 'undefined' ? DCCEffects : require('./effects.js'); }

  // ---------------------------------------------------------------- dice [01 §2]

  // Die string -> {n, sides} ; a flat number ('1', Table 14 rank 1) -> {n:0, sides:0, flat}
  function parseDie(str) {
    var t = String(str || '').trim().toLowerCase();
    var m = /^(\d*)d(\d+)$/.exec(t);
    if (m) return { n: m[1] === '' ? 1 : +m[1], sides: +m[2] };
    if (/^\d+$/.test(t)) return { n: 0, sides: 0, flat: +t };
    return { n: 0, sides: 0, flat: 0 };
  }
  // One die, 1..sides [01 §2]
  function rollDie(sides, rng) {
    var r = pickRng(rng)();
    var v = Math.floor(r * sides) + 1;
    return Math.max(1, Math.min(sides, v));
  }
  // Typed dice: every value an integer 1..sides (spec B8-AC1)
  function validateTyped(values, sides) {
    if (!Array.isArray(values) || !values.length) return false;
    return values.every(function (v) { return Number.isInteger(v) && v >= 1 && v <= sides; });
  }
  // d20 with Advantage / Disadvantage [01 §5]: 2 dice keep higher / lower; one of each cancels; multiples don't stack
  function d20(o) {
    o = o || {};
    var mode = o.adv && !o.dis ? 'adv' : (o.dis && !o.adv ? 'dis' : 'normal');
    var count = mode === 'normal' ? 1 : 2, dice;
    if (o.typed !== undefined && o.typed !== null) {
      var t = (Array.isArray(o.typed) ? o.typed : [o.typed]).map(function (v) { return typeof v === 'string' && v.trim() !== '' ? Number(v) : v; });
      if (t.length !== count || !validateTyped(t, 20)) throw new Error('typed');
      dice = t;
    } else {
      dice = [];
      for (var i = 0; i < count; i++) dice.push(rollDie(20, o.rng));
    }
    var kept = mode === 'adv' ? Math.max.apply(null, dice) : mode === 'dis' ? Math.min.apply(null, dice) : dice[0];
    return { dice: dice, kept: kept, mode: mode, typed: !!(o.typed !== undefined && o.typed !== null) };
  }

  // ---------------------------------------------------------------- checks and degrees [01 §3-5]

  // Difficulty [01 §4]: stat check 10 + F; unopposed skill 10 + 2F; opposed 10 + opponent's mod + F
  function difficulty(kind, floor, mod) {
    var F = int(floor, 0, 999, 1), m = int(mod, -999, 999, 0);
    if (kind === 'stat') return 10 + F;
    if (kind === 'unopposed') return 10 + 2 * F;
    if (kind === 'opposed') return 10 + m + F;
    throw new Error('kind');
  }
  // Degrees of success [01 §5], best first
  var DEGREES = [
    { id: 'crit', label: 'Critical Hit' }, { id: 'amazing', label: 'Amazing Success' }, { id: 'success', label: 'Success' },
    { id: 'near', label: 'Near Miss' }, { id: 'fail', label: 'Fail' }, { id: 'major', label: 'Major Fail' }, { id: 'critfail', label: 'Critical Fail' }
  ];
  function degreeLabel(id) { var d = DEGREES.filter(function (x) { return x.id === id; })[0]; return d ? d.label : ''; }
  // [01 §5]: natural 20 / 1 always win; beat by 10+ Amazing; 0-9 Success; miss 1-2 Near Miss; 3-9 Fail; 10+ Major Fail
  function degree(total, target, natural) {
    if (natural === 20) return 'crit';
    if (natural === 1) return 'critfail';
    var d = total - target;
    if (d >= 10) return 'amazing';
    if (d >= 0) return 'success';
    if (d >= -2) return 'near';
    if (d >= -9) return 'fail';
    return 'major';
  }
  function isHit(id) { return id === 'crit' || id === 'amazing' || id === 'success'; }
  // Check = d20 + rank + stat mod [01 §3] + this roll's modifier and the standing modifier (spec B14).
  // Untrained [01 §3, 02 §6]: a Disadvantage source, no ranks.
  function check(o) {
    o = o || {};
    var untrained = !!o.untrained;
    var roll = d20({ adv: o.adv, dis: o.dis || untrained, rng: o.rng, typed: o.typed });
    var rank = untrained ? 0 : int(o.rank, 0, 99, 0);
    var total = roll.kept + rank + int(o.statMod, -99, 99, 0) + int(o.mod, -999, 999, 0) + int(o.standing, -999, 999, 0);
    return { roll: roll, natural: roll.kept, total: total, untrained: untrained, rank: rank };
  }

  // ---------------------------------------------------------------- damage rolls [02 §4, §6; 03 §3; 12]

  function rollSet(spec, count, typed, rng) {
    if (typed !== undefined && typed !== null) {
      var t = typed.map(function (v) { return typeof v === 'string' && v.trim() !== '' ? Number(v) : v; });
      if (t.length !== count || !validateTyped(t, spec.sides)) throw new Error('typed');
      return t;
    }
    var out = [];
    for (var i = 0; i < count; i++) out.push(rollDie(spec.sides, rng));
    return out;
  }
  // Damage = base die + rank die (Table 14) + damage stat mod [02 §6, 03 §3].
  // Natural 20 [12]: only the base die count doubles; rank die and stat mod once; no Floor (lead decision: one degree applies).
  // Amazing Success [03 §3]: + Floor. Untrained hit [12]: 1 + STR mod, no die (+ Floor on Amazing, lead decision).
  function damage(o) {
    o = o || {};
    var statMod = int(o.statMod, -99, 99, 0), floor = int(o.floor, 0, 999, 1);
    var addFloor = !!o.amazing && !o.crit;
    if (o.untrained) {
      var tot = 1 + statMod + (addFloor ? floor : 0);
      return { parts: [], flat: tot, total: tot, floorAdded: addFloor ? floor : 0, untrained: true };
    }
    var parts = [], typed = o.typed || {};
    var b = parseDie(o.baseDie);
    if (b.sides) {
      var n = b.n * (o.crit ? 2 : 1);
      var br = rollSet(b, n, typed.base, o.rng);
      parts.push({ label: 'base', die: n + 'd' + b.sides, rolls: br, sum: br.reduce(function (a, x) { return a + x; }, 0) });
    } else if (b.flat) {
      var bf = b.flat * (o.crit ? 2 : 1);
      parts.push({ label: 'base', die: String(bf), rolls: [], sum: bf });
    }
    var r = parseDie(o.rankDie);
    if (r.sides) {
      var rr = rollSet(r, r.n, typed.rank, o.rng);
      parts.push({ label: 'rank', die: r.n + 'd' + r.sides, rolls: rr, sum: rr.reduce(function (a, x) { return a + x; }, 0) });
    } else if (r.flat) {
      parts.push({ label: 'rank', die: String(r.flat), rolls: [], sum: r.flat });
    }
    var flat = statMod + (addFloor ? floor : 0);
    var total = parts.reduce(function (a, p) { return a + p.sum; }, 0) + flat;
    return { parts: parts, flat: flat, total: Math.max(0, total), floorAdded: addFloor ? floor : 0, untrained: false };
  }

  // ---------------------------------------------------------------- taking damage [04 §1; 12]

  // [04 §1]: 1 subtract DR; 2 resistance half / vulnerability double / immunity none; 3 whole slots, remainder ignored, round down
  function applyDamage(o) {
    o = o || {};
    var amount = int(o.amount, 0, 99999, 0), dr = int(o.dr, 0, 9999, 0), sv = int(o.slotValue, 1, 9999, 1);
    var mode = ['normal', 'resist', 'vuln', 'immune'].indexOf(o.mode) >= 0 ? o.mode : 'normal';
    var afterDR = Math.max(0, amount - dr);
    var afterMode = mode === 'resist' ? Math.floor(afterDR / 2) : mode === 'vuln' ? afterDR * 2 : mode === 'immune' ? 0 : afterDR;
    var slots = Math.floor(afterMode / sv);
    var w = amount + ' ' + MINUS + ' ' + dr + ' DR = ' + afterDR;
    if (mode === 'resist') w += ' ÷ 2 = ' + afterMode;
    if (mode === 'vuln') w += ' × 2 = ' + afterMode;
    if (mode === 'immune') w += ', immune = 0';
    w += ' → ' + slots + ' slot' + (slots === 1 ? '' : 's');
    return { afterDR: afterDR, afterMode: afterMode, slots: slots, remainder: afterMode - slots * sv, working: w };
  }
  // Evade outcome on incoming damage [03 §2-3], applied BEFORE DR (GM ruling, mockup review).
  // Area attack: a successful Evade halves the damage instead of avoiding it [03 §3].
  function evadeDamage(o) {
    o = o || {};
    var amount = int(o.amount, 0, 99999, 0), floor = int(o.floor, 0, 999, 1), d = o.degree;
    var out = { amount: amount, avoided: false, injury: null, advantageNext: false, working: '' };
    if (d === 'crit' || d === 'amazing' || d === 'success') {
      if (d !== 'success') out.advantageNext = true;
      if (o.area) { out.amount = Math.floor(amount / 2); out.working = amount + ' ÷ 2 = ' + out.amount; }
      else { out.amount = 0; out.avoided = true; out.working = 'Evaded'; }
    } else if (d === 'major') {
      out.amount = amount + floor; out.injury = 'Minor Injury'; out.working = amount + ' + ' + floor + ' Floor = ' + out.amount;
    } else if (d === 'critfail') {
      out.amount = amount * 2; out.injury = 'Major Injury'; out.working = amount + ' × 2 = ' + out.amount;
    }
    return out;
  }

  // ---------------------------------------------------------------- records [SPEC data model]

  // Injury penalties on checks [04 §2]
  var INJURIES = { 'Minor Injury': -2, 'Major Injury': -5, 'Long-Term Minor Injury': -2, 'Long-Term Major Injury': -5, 'Fatigued': -1 };
  var DICE_CHOICES = ['1d2', '1d4', '1d6', '1d8', '1d10', '1d12'];
  var KINDS = ['Attack', 'Utility', 'Passive', 'Spell'];

  function newId(rng) {
    var r = pickRng(rng), out = 'c';
    for (var i = 0; i < 10; i++) out += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(r() * 36)];
    return out;
  }
  function nowIso(now) { var d = now instanceof Date ? now : new Date(typeof now === 'number' ? now : Date.now()); return d.toISOString(); }

  // Spec ZD17: what the crawler walked in with, as Gear. Item records as DCCLibrary.validateItem gives them back (no
  // effects), so DCCKit.sanitizeKit keeps them unchanged; ids 'ks-1', 'ks-2'... match DCCKit's item id pattern.
  var NOTE_MAX = 120; // DCCKit's note limit
  function startItem(name, kind, slot) {
    return { v: 1, name: name, kind: kind, tier: 'bronze', slot: slot, dr: 0, benefits: [], uses: 0, description: '' };
  }
  // ZD17-AC2: at most 60 characters, cut at the last space before 60 when there is one, with "…"
  function gearName(t) {
    return t.length > 60 ? t.slice(0, 60).replace(/\s+\S*$/, '').slice(0, 59) + '…' : t;
  }
  function startKit(p) {
    var items = [], cb = p.cb, w = cb.n.trim(); // decode always gives cb, its name at most 40 characters
    // Each entry's keys in sanitizeKit's order: id, item, qty, at, note (then applied)
    function add(item, at, note) {
      var e = { id: 'ks-' + (items.length + 1), item: item, qty: 1, at: at, note: note };
      items.push(e);
      return e;
    }
    // ZD17-AC1: a weapon pick is held in Hand 1, with what equipping an item without effects changes (nothing)
    if (cb.k === 'weapon' && w) add(startItem(w, 'weapon', 'held1'), 'held1', '').applied = { stats: {}, dr: 0, attack: null, mana: 0 };
    // ZD17-AC2: clothing, pocket items and the odd item, in that order, in the pack; a cut name keeps the text as the note
    [p.cl, p.pk, p.od].forEach(function (v) {
      var t = s(v).trim(), n = gearName(t);
      if (t) add(startItem(n, 'gear', 'none'), 'pack', t.length > n.length ? t.slice(0, NOTE_MAX) : '');
    });
    return items;
  }

  // A new record from a DCC5 code [SPEC B1; data model]. Values come from DCCRules exactly as the builder preview shows them.
  function fromCode(code, opts) {
    opts = opts || {};
    if (typeof code !== 'string' || code.length > MAX_DCC5) throw new Error('bad');
    var p;
    try { p = R.decode(code); } catch (e) { throw new Error(e && e.message === 'old' ? 'old' : 'bad'); }
    var st = R.stats(p), sk = R.skills(p), dv = R.derived(p);
    var stats = {};
    STATS.forEach(function (t) { stats[t] = { base: st[t], enh: st[t] }; });
    var attacks = {};
    var skills = sk.map(function (x) {
      if (x.atk && x.atk[1] === 'GM sets' && BAD_KEYS.indexOf(x.n) < 0) attacks[x.n] = { die: '', stat: '' };
      return { n: s(x.n, 60), rk: x.rk, st: x.st, kind: KINDS.indexOf(x.kind) >= 0 ? x.kind : 'Utility', ck: s(x.ck), tick: false, src: s(x.src), bk: x.bk || x.sp || x.n === 'Heal' ? 1 : 0 };
    });
    return {
      schema: SCHEMA, id: opts.id || newId(opts.rng), owner: '', origin: s(code, 8000).trim(),
      identity: { name: p.n, no: p.no, species: p.an ? p.sp : 'Human', size: dv.size, pronouns: p.pr, animal: !!p.an,
        baggage: { trauma: p.t, looseEnds: p.l, regrets: p.r }, gear: { clothing: p.cl, pocket: p.pk, odd: p.od } },
      stats: stats, skills: skills, attacks: attacks,
      state: { slotsLost: 0, mana: dv.maxMana, aiFavor: dv.aiFavor, popularity: 0, level: dv.level, floor: dv.floor, dr: dv.dr, evadeBuff: 0,
        standing: { v: 0, note: '' }, dying: null, dead: false, actions: 2, extraBought: false, evaded: false, inCombat: false,
        untried: [], reminders: [], unspent: 0 },
      updated: { at: nowIso(opts.now), by: 'this device' },
      kit: { items: startKit(p), spells: [], gold: 0, junk: 0 } // gear (spec K; ZD17), as sanitize keeps it, so a record loads unchanged
    };
  }

  // A crawler's book attack data: {kind:'spell'|'weapon'|'custom', baseDie, dmgStat, range, dmgType, mana, ai, aiText}
  function attackInfo(rec, sk) {
    var sp = own(R.SPELLS, sk.n);
    if (sk.kind === 'Spell' && sp) {
      return { kind: 'spell', baseDie: sp[2], dmgStat: 'INT', range: sp[1], dmgType: sp[3], mana: sp[0], ai: sp[4], aiText: sp[4] ? 'AI Favor ' + sp[4] : '' };
    }
    var b = own(R.SKILLS, sk.n);
    if (b && b[3]) {
      var a = b[3], ai = own(R.AI_FAVOR, sk.n);
      return { kind: 'weapon', baseDie: a[1], dmgStat: a[3], range: a[0], dmgType: a[2], mana: 0, ai: ai || 0,
        aiText: ai ? 'AI Favor ' + ai + (R.FISTS.indexOf(sk.n) >= 0 ? ' if no Damage Effect' : '') : '' };
    }
    if (sk.kind === 'Attack') {
      var c = own(rec.attacks, sk.n) || { die: '', stat: '' };
      return { kind: 'custom', baseDie: c.die || '', dmgStat: c.stat || '', range: c.range === 'Ranged' ? 'Ranged' : 'Melee', dmgType: '', mana: 0, ai: 0, aiText: '', unset: !c.die };
    }
    return null;
  }

  // Derived values from the ENHANCED stats [02 §2, §5; SPEC B20-AC1]; Dodge +1 Evade per rank [12];
  // Health Bar band by current health (lead decision): >=70% green, 40-60% yellow, 10-30% red, 0 red unless dead.
  function derive(rec) {
    var mods = {};
    STATS.forEach(function (t) { mods[t] = R.modOf(rec.stats[t].enh); });
    var sv = mods.CON, st = rec.state;
    var slotsNow = 10 - st.slotsLost, pct = slotsNow * 10;
    var dodge = R.dodgeRank(rec.skills);
    var pens = (st.reminders || []).filter(function (r) { return r.on && r.pen; });
    var fx = FX().penalty(st.effects || []);
    var standing = st.standing.v + pens.reduce(function (a, r) { return a + r.pen; }, 0) + fx.v;
    return {
      mods: mods, slotValue: sv, health: 10 * sv, slotsNow: slotsNow, healthNow: slotsNow * sv, pct: pct,
      band: st.dead ? 'dead' : pct >= 70 ? 'green' : pct >= 40 ? 'yellow' : 'red',
      maxMana: rec.stats.INT.enh, dexMod: mods.DEX, dodge: dodge, evadeBonus: mods.DEX + dodge + st.evadeBuff,
      standing: standing, standingParts: (st.standing.v ? [{ v: st.standing.v, t: st.standing.note || 'hand-set' }] : []).concat(pens.map(function (r) { return { v: r.pen, t: r.t }; })).concat(fx.parts)
    };
  }

  // `now` (epoch ms) from the caller; DCCActions always passes ctx.now, so applyOp never reads the clock (F2-AC1)
  function touch(r, now) { r.updated = { at: nowIso(now), by: 'this device' }; return r; }

  // Healing [04 §2]: in slots, never above 10; healing at least 1 slot ends Dying (and a countdown-over mark: the GM healed them)
  function heal(rec, slots, now) {
    var r = clone(rec), n = int(slots, 0, 10, 0);
    if (n < 1) return r;
    r.state.slotsLost = Math.max(0, r.state.slotsLost - n);
    r.state.dying = null; r.state.dead = false;
    return touch(r, now);
  }
  // Taking slots [04 §1]: at 0 slots -> Dying, countdown = CON mod; damage while Dying -> countdown -1 (0 -> dead)
  function takeSlots(rec, slots, now) {
    var r = clone(rec), n = int(slots, 0, 9999, 0);
    if (n < 1) return r;
    if (r.state.dying !== null && r.state.dying !== undefined) {
      r.state.dying = Math.max(0, r.state.dying - 1);
      if (r.state.dying === 0) r.state.dead = true;
      return touch(r, now);
    }
    r.state.slotsLost = Math.min(10, r.state.slotsLost + n);
    if (r.state.slotsLost >= 10) r.state.dying = Math.max(1, derive(r).mods.CON);
    return touch(r, now);
  }
  // Set slots directly (manual edit, B15): 0 starts Dying, more than 0 ends it
  function setSlots(rec, slotsNow, now) {
    var r = clone(rec), n = int(slotsNow, 0, 10, 10);
    r.state.slotsLost = 10 - n;
    if (n === 0) { if (r.state.dying === null) r.state.dying = Math.max(1, derive(r).mods.CON); }
    else { r.state.dying = null; r.state.dead = false; }
    return touch(r, now);
  }
  // Clean Up tick [04 §1]: countdown -1; at 0 the crawler is dead (lead decision; GM has the final word)
  function tickDying(rec, now) {
    var r = clone(rec);
    if (r.state.dying === null || r.state.dying === undefined) return r;
    r.state.dying = Math.max(0, r.state.dying - 1);
    if (r.state.dying === 0) r.state.dead = true;
    return touch(r, now);
  }
  function capMana(r) { var mx = r.stats.INT.enh; r.state.mana = Math.max(0, Math.min(mx, r.state.mana)); return r; }
  // Remove the first reminder named t (or all of them)
  function endReminder(r, t, all) {
    var done = false;
    r.state.reminders = r.state.reminders.filter(function (x) {
      if (x.t !== t || (done && !all)) return true;
      done = true; return false;
    });
  }
  // Rest [04 §3]: calm hour +1 slot +5 mana; short +5 slots + half max mana (down), ends a Minor Injury;
  // long: full, ends Fatigued, a Major Injury and a Long-Term Minor Injury; full day: full, ends a Long-Term Major Injury.
  // Rests clear the injuries they end automatically (GM ruling, mockup review). Longer rests include what shorter ones end.
  function rest(rec, kind, now) {
    var r = clone(rec), mx = r.stats.INT.enh;
    if (kind === 'hour') { r = heal(r, 1, now); r.state.mana += 5; }
    else if (kind === 'short') { r = heal(r, 5, now); r.state.mana += Math.floor(mx / 2); endReminder(r, 'Minor Injury'); }
    else if (kind === 'long' || kind === 'day') {
      r = heal(r, 10, now); r.state.mana = mx;
      endReminder(r, 'Minor Injury'); endReminder(r, 'Major Injury'); endReminder(r, 'Long-Term Minor Injury'); endReminder(r, 'Fatigued', true);
      if (kind === 'day') endReminder(r, 'Long-Term Major Injury');
    } else throw new Error('kind');
    return touch(capMana(r), now);
  }
  // Spells spend mana when cast [02 §4]; short mana blocks (SPEC B5-AC4)
  function spendMana(rec, n, now) {
    var k = int(n, 0, 9999, 0);
    if (rec.state.mana < k) throw new Error('mana');
    var r = clone(rec); r.state.mana -= k;
    return touch(r, now);
  }
  // Restore mana (SPEC B20-AC2, C1-AC2): an amount or 'full'; never above max (INT) [04 §3]
  function restoreMana(rec, n, now) {
    var r = clone(rec);
    r.state.mana = n === 'full' ? r.stats.INT.enh : r.state.mana + int(n, 0, 9999, 0);
    return touch(capMana(r), now);
  }

  // Injury reminder names (Minor, Major and the two Long-Term ones) [04 §2]
  var INJURY_NAMES = ['Minor Injury', 'Major Injury', 'Long-Term Minor Injury', 'Long-Term Major Injury'];

  // ---------------------------------------------------------------- export / import [SPEC B11-AC3, data model]

  function b64enc(str) {
    var u = unescape(encodeURIComponent(str));
    return typeof btoa === 'function' ? btoa(u) : Buffer.from(u, 'binary').toString('base64');
  }
  function b64dec(str) {
    var u = typeof atob === 'function' ? atob(str) : Buffer.from(str, 'base64').toString('binary');
    return decodeURIComponent(escape(u));
  }
  // The check text a skill has unless something set another (book skill, spell, Heal or own skill)
  function ckDefault(n) {
    var b = own(R.SKILLS, n); if (b) return b[2];
    if (own(R.SPELLS, n)) return 'Evade';
    return n === 'Heal' ? 'Passive, Interrupt' : 'GM decides';
  }
  // Export code [SPEC B11-AC3]: 'DCT1.' + base64 JSON of the record (no log). Fields the import rebuilds exactly
  // (default check text, tick false, own-skill flag 0, Utility kind, reminder penalties) are left out to keep the code short.
  var MAX_DCT1 = 60000, MAX_DCC5 = 20000;
  function exportCode(rec) {
    var r = sanitize(rec, { trusted: true });
    r.skills = r.skills.map(function (k) {
      var o = { n: k.n, rk: k.rk, st: k.st };
      if (k.kind !== 'Utility') o.kind = k.kind;
      if (k.ck !== ckDefault(k.n)) o.ck = k.ck;
      if (k.tick) o.tick = true;
      if (k.src) o.src = k.src;
      if (k.bk) o.bk = 1;
      return o;
    });
    r.state.reminders = r.state.reminders.map(function (x) { return x.on ? { t: x.t, on: true } : { t: x.t }; });
    // Never a code no import takes (lead decision, review-K1 (1))
    var code = 'DCT1.' + b64enc(JSON.stringify(r));
    if (code.length > MAX_DCT1) throw new Error('too_big');
    return code;
  }

  function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : null; }
  // Field checks (SPEC data model, N4).
  // strict (imports from outside, DCT1): a field of the wrong type or out of range THROWS Error('bad') (lead fix round 1).
  // trusted (this device's own storage): never discard the crawler; clamp, default or trim and report each fix in notes (review R-B1).
  var LIMITS = { skills: 100, reminders: 40, untried: 60, attacks: 20 };
  var BAD_KEYS = ['__proto__', 'constructor', 'prototype'];
  function checker(strict, notes) {
    function fail(what, fix) { if (strict) throw new Error('bad'); notes.push(what); return fix; }
    var c = {
      int: function (v, lo, hi, d, what) {
        if (v === undefined) return d;
        if (Number.isInteger(v)) { if (v >= lo && v <= hi) return v; return fail(what + ' out of range', Math.max(lo, Math.min(hi, v))); }
        return fail(what + ' not a whole number', d);
      },
      str: function (v, cap, what) {
        if (v === undefined || v === null) return '';
        if (typeof v !== 'string') return fail(what + ' not text', '');
        return v.slice(0, cap || 400);
      },
      bool: function (v, what) { if (v === undefined) return false; if (typeof v === 'boolean') return v; return fail(what + ' not true/false', !!v); },
      obj: function (v, what) { if (v === undefined || v === null) return {}; var o = obj(v); return o || fail(what + ' not a group', {}); },
      arr: function (v, what) { if (v === undefined || v === null) return []; return Array.isArray(v) ? v : fail(what + ' not a list', []); },
      one: function (v, list, d, what) { if (v === undefined) return d; return list.indexOf(v) >= 0 ? v : fail(what + ' not allowed', d); },
      fail: fail
    };
    return c;
  }
  function sanitize(raw, opts) {
    var strict = !(opts && opts.trusted), notes = (opts && opts.notes) || [], c = checker(strict, notes);
    var o = obj(raw); if (!o) throw new Error('bad');
    var id = typeof o.id === 'string' ? o.id : '';
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Error('bad');
    var idn = c.obj(o.identity, 'identity'), bg = c.obj(idn.baggage, 'baggage'), gr = c.obj(idn.gear, 'gear');
    var ss = obj(o.stats); if (!ss) throw new Error('bad');
    var stats = {};
    STATS.forEach(function (t) {
      var x = obj(own(ss, t)); if (!x) throw new Error('bad');
      if (!Number.isInteger(x.base) || !Number.isInteger(x.enh)) throw new Error('bad'); // a stat can't be guessed
      stats[t] = { base: c.int(x.base, 0, 999, 0, t), enh: c.int(x.enh, 0, 999, 0, t) };
    });
    var sk = c.arr(o.skills, 'skills');
    if (o.skills === undefined && strict) throw new Error('bad');
    if (sk.length > LIMITS.skills) sk = c.fail('more than ' + LIMITS.skills + ' skills (trimmed)', sk.slice(0, LIMITS.skills));
    var seen = Object.create(null);
    var skills = [];
    sk.forEach(function (k) {
      k = obj(k); if (!k) { c.fail('a skill entry was unreadable (dropped)'); return; }
      var n = c.str(k.n, 60, 'skill name').trim();
      if (!n) { c.fail('a skill had no name (dropped)'); return; }
      if (seen[n.toLowerCase()]) { c.fail(n + ' appeared twice (kept one)'); return; }
      seen[n.toLowerCase()] = 1;
      var bk = k.bk === undefined ? 0 : k.bk === 1 || k.bk === true ? 1 : k.bk === 0 || k.bk === false ? 0 : c.fail(n + ' book flag', 0);
      skills.push({ n: n, rk: c.int(k.rk, 0, 15, 0, n + ' rank'), st: c.one(k.st, STATS.concat(['—', '?']), '?', n + ' stat'),
        kind: c.one(k.kind, KINDS, 'Utility', n + ' kind'), ck: k.ck === undefined ? ckDefault(n) : c.str(k.ck, 400, n), tick: c.bool(k.tick, n + ' tick'), src: c.str(k.src, 400, n), bk: bk });
    });
    var attacks = {}, ao = c.obj(o.attacks, 'attacks'), ak = Object.keys(ao);
    if (ak.length > LIMITS.attacks) ak = c.fail('too many custom weapons (trimmed)', ak.slice(0, LIMITS.attacks));
    ak.forEach(function (k) {
      if (BAD_KEYS.indexOf(k) >= 0) { c.fail('a custom weapon had a reserved name (dropped)'); return; }
      var a = obj(ao[k]); if (!a) { c.fail('custom weapon ' + k + ' unreadable (dropped)'); return; }
      var e = { die: c.one(a.die, [''].concat(DICE_CHOICES), '', k + ' die'), stat: c.one(a.stat, [''].concat(STATS), '', k + ' stat') };
      if (c.one(a.range, ['Melee', 'Ranged'], 'Melee', k + ' range') === 'Ranged') e.range = 'Ranged';
      attacks[k.slice(0, 60)] = e;
    });
    var st = c.obj(o.state, 'state'), sd = c.obj(st.standing, 'standing');
    var untried = [];
    c.arr(st.untried, 'tried untrained').forEach(function (x) {
      var v = c.str(x, 60, 'tried untrained').trim();
      if (!v) return;
      if (untried.some(function (u) { return u.toLowerCase() === v.toLowerCase(); })) { if (strict) throw new Error('bad'); return; }
      untried.push(v);
    });
    if (untried.length > LIMITS.untried) untried = c.fail('tried-untrained list too long (kept the newest ' + LIMITS.untried + ')', untried.slice(-LIMITS.untried));
    var rem = [], dup = 0;
    c.arr(st.reminders, 'reminders').forEach(function (x) {
      x = obj(x); if (!x) { c.fail('a reminder was unreadable (dropped)'); return; }
      var t = c.str(x.t, 120, 'reminder').trim(); if (!t) { c.fail('an empty reminder (dropped)'); return; }
      var pen = own(INJURIES, t) || 0;
      if (!pen && rem.some(function (y) { return y.t === t; })) { if (!strict) dup++; return; }
      rem.push({ t: t, pen: pen, on: c.bool(x.on, 'reminder') && !!pen });
    });
    if (dup) notes.push(dup + ' repeated reminder' + (dup === 1 ? '' : 's') + ' merged');
    if (rem.length > LIMITS.reminders) { if (strict) throw new Error('bad'); rem = capReminders(rem); notes.push('more than ' + LIMITS.reminders + ' reminders (dropped the oldest notes)'); }
    var mx = stats.INT.enh;
    var dy = st.dying === null || st.dying === undefined ? null : c.int(st.dying, 0, 99, null, 'Dying countdown');
    var state = {
      slotsLost: c.int(st.slotsLost, 0, 10, 0, 'slots lost'), mana: c.int(st.mana, 0, mx, mx, 'mana'), aiFavor: c.int(st.aiFavor, 0, 999, 0, 'AI Favor'),
      popularity: c.int(st.popularity, 0, 999999, 0, 'Popularity'), level: c.int(st.level, 1, 99, 1, 'Level'), floor: c.int(st.floor, 1, 99, 1, 'Floor'), dr: c.int(st.dr, 0, 999, 0, 'DR'),
      evadeBuff: c.int(st.evadeBuff, -99, 99, 0, 'Evade buffs'), standing: { v: c.int(sd.v, -99, 99, 0, 'standing'), note: c.str(sd.note, 400, 'standing note') },
      dying: dy, dead: c.bool(st.dead, 'dead'),
      actions: c.int(st.actions, 0, 9, 2, 'actions'), extraBought: c.bool(st.extraBought, 'extra action'), evaded: c.bool(st.evaded, 'evaded'), inCombat: c.bool(st.inCombat, 'in combat'),
      untried: untried, reminders: rem
    };
    // Debuffs and Popularity awards (workstream P): optional, missing means empty, so older records stay byte-identical
    var fx = FX().clean(st.effects, strict), pop = FX().cleanPop(st.pop, strict);
    if (fx.length) state.effects = fx;
    if (pop.awards.length || pop.losses.length) state.pop = pop;
    // Levels granted and not yet spent (spec U6-AC1): always an integer 0..98, 0 included
    state.unspent = c.int(st.unspent, 0, 98, 0, 'unspent levels');
    var up = c.obj(o.updated, 'updated');
    var origin = c.str(o.origin, 8000, 'origin');
    if (origin && !/^DCC5\.[A-Za-z0-9+/=]*$/.test(origin)) origin = c.fail('origin code damaged (cleared)', '');
    var out = {
      schema: SCHEMA, id: id, owner: c.str(o.owner, 80, 'owner'), origin: origin,
      identity: { name: c.str(idn.name, 40, 'name') || 'Unnamed', no: c.str(idn.no, 40, 'number'), species: c.str(idn.species, 40, 'species'), size: c.str(idn.size, 20, 'size'), pronouns: c.str(idn.pronouns, 40, 'pronouns'), animal: c.bool(idn.animal, 'animal'),
        baggage: { trauma: c.str(bg.trauma, 400, 'trauma'), looseEnds: c.str(bg.looseEnds, 400, 'loose ends'), regrets: c.str(bg.regrets, 400, 'regrets') },
        gear: { clothing: c.str(gr.clothing, 400, 'clothing'), pocket: c.str(gr.pocket, 400, 'pocket'), odd: c.str(gr.odd, 400, 'odd item') } },
      stats: stats, skills: skills, attacks: attacks, state: state,
      updated: { at: c.str(up.at, 40, 'updated'), by: c.str(up.by, 40, 'updated by') }
    };
    // Gear (spec K1-AC2): DCCKit checks the kit field with this checker; no kit gives an empty one
    out.kit = (typeof DCCKit !== 'undefined' ? DCCKit : require('./kit.js')).sanitizeKit(o.kit, out, c);
    // Spec ZC4-AC1: the sample mark is kept as it is when it is a boolean (an import then sets it false)
    if (typeof o.sample === 'boolean') out.sample = o.sample;
    return out;
  }
  // Keep at most LIMITS.reminders: drop the oldest reminders that carry no penalty first, then the oldest of the rest
  function capReminders(list) {
    var out = list.slice();
    while (out.length > LIMITS.reminders) {
      var i = -1;
      for (var j = 0; j < out.length; j++) if (!out[j].pen) { i = j; break; }
      out.splice(i < 0 ? 0 : i, 1);
    }
    return out;
  }
  // Add a reminder (review R-B1): a note without a penalty is kept once per text; injuries may stack (Fatigued stacks); list capped
  function addReminder(rec, t, on, now) {
    var r = clone(rec), text = String(t || '').trim().slice(0, 120);
    if (!text) return r;
    var pen = own(INJURIES, text) || 0;
    if (!pen && r.state.reminders.some(function (x) { return x.t === text; })) return r;
    r.state.reminders.push({ t: text, pen: pen, on: !!on && !!pen });
    r.state.reminders = capReminders(r.state.reminders);
    return touch(r, now);
  }
  // Tried untrained [01 §3]: a de-duplicated set, newest kept when over the cap (review R-B1)
  function addUntried(rec, name, now) {
    var r = clone(rec), n = String(name || '').trim().slice(0, 60);
    if (!n || r.state.untried.some(function (u) { return u.toLowerCase() === n.toLowerCase(); })) return r;
    r.state.untried.push(n);
    if (r.state.untried.length > LIMITS.untried) r.state.untried = r.state.untried.slice(-LIMITS.untried);
    return touch(r, now);
  }
  // A record from this device's own storage (review R-B1): never discarded for breaking a limit; returns {rec, notes}
  function loadStored(raw) {
    var notes = [];
    var rec = upgrade(raw, { trusted: true, notes: notes });
    return { rec: rec, notes: notes };
  }
  // A record from a DCT1 export code; every field checked and capped. Throws Error('old') / Error('bad') / Error('schema').
  function importExport(code) {
    if (typeof code !== 'string' || code.length > MAX_DCT1) throw new Error('bad');
    var t = code.trim();
    if (t.indexOf('DCT1.') !== 0) throw new Error(/^DC[CT]\d+\./.test(t) ? 'old' : 'bad');
    var raw;
    try { raw = JSON.parse(b64dec(t.slice(5))); } catch (e) { throw new Error('bad'); }
    return upgrade(raw);
  }
  // Schema upgrades (SPEC data model): older records are upgraded in place; unknown versions throw Error('schema').
  var UPGRADES = {}; // { fromVersion: function (raw) { return rawAtNextVersion; } } - none yet
  function upgrade(raw, opts) {
    var o = obj(raw); if (!o) throw new Error('bad');
    var v = o.schema;
    if (!Number.isInteger(v) || v < 1 || v > SCHEMA) throw new Error('schema');
    while (v < SCHEMA) { if (!UPGRADES[v]) throw new Error('schema'); o = UPGRADES[v](o); v++; }
    return sanitize(o, opts);
  }
  // Same crawler = same name and crawler number (lead decision, mockup review)
  function sameCrawler(a, b) {
    if (!a || !b || !a.identity || !b.identity) return false;
    var n = function (x) { return String(x || '').trim().toLowerCase(); };
    return n(a.identity.name) === n(b.identity.name) && n(a.identity.no) === n(b.identity.no);
  }

  return {
    SCHEMA: SCHEMA, DEGREES: DEGREES, INJURIES: INJURIES, DICE_CHOICES: DICE_CHOICES,
    parseDie: parseDie, rollDie: rollDie, d20: d20, validateTyped: validateTyped,
    difficulty: difficulty, degree: degree, degreeLabel: degreeLabel, isHit: isHit, check: check,
    damage: damage, applyDamage: applyDamage, evadeDamage: evadeDamage,
    fromCode: fromCode, derive: derive, attackInfo: attackInfo, heal: heal, takeSlots: takeSlots, setSlots: setSlots, tickDying: tickDying,
    rest: rest, addReminder: addReminder, addUntried: addUntried, loadStored: loadStored, LIMITS: LIMITS, own: own, MAX_DCT1: MAX_DCT1, MAX_DCC5: MAX_DCC5, INJURY_NAMES: INJURY_NAMES, spendMana: spendMana, restoreMana: restoreMana,
    exportCode: exportCode, importExport: importExport, upgrade: upgrade, sanitize: sanitize, sameCrawler: sameCrawler, newId: newId
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCPlay;
