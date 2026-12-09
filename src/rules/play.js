/* DCC Crawler Tools: play rules (DCCPlay), workstream B.
   Plain ES2019 script, no imports. Pure functions: no DOM, no storage; dice only through an injected rng.
   Builds on DCCRules (creation rules). Sources: DCC RPG project docs 01-12 via docs/RULES.md,
   the GM rulings in docs/SPEC.md ("Decisions and GM rulings", "Decisions from the mockup review"). */
var DCCPlay = (function () {
  'use strict';
  var R = typeof DCCRules !== 'undefined' ? DCCRules : (typeof require === 'function' ? require('./rules.js') : null);

  var SCHEMA = 1;
  var STATS = R.STATS;
  var MINUS = '−';

  // ---------------------------------------------------------------- helpers
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function int(v, lo, hi, dflt) {
    var n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    if (!Number.isFinite(n)) return dflt;
    n = Math.trunc(n);
    return Math.max(lo, Math.min(hi, n));
  }
  function s(v, cap) { return (v === null || v === undefined ? '' : String(v)).slice(0, cap || 400); }
  function signed(n) { return n < 0 ? MINUS + ' ' + (-n) : '+ ' + n; }
  function pickRng(rng) { return typeof rng === 'function' ? rng : Math.random; }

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

  // A new record from a DCC5 code [SPEC B1; data model]. Values come from DCCRules exactly as the builder preview shows them.
  function fromCode(code, opts) {
    opts = opts || {};
    if (typeof code !== 'string' || code.length > 20000) throw new Error('bad');
    var p;
    try { p = R.decode(code); } catch (e) { throw new Error(e && e.message === 'old' ? 'old' : 'bad'); }
    var st = R.stats(p), sk = R.skills(p), dv = R.derived(p);
    var stats = {};
    STATS.forEach(function (t) { stats[t] = { base: st[t], enh: st[t] }; });
    var attacks = {};
    var skills = sk.map(function (x) {
      if (x.atk && x.atk[1] === 'GM sets') attacks[x.n] = { die: '', stat: '' };
      return { n: s(x.n, 60), rk: x.rk, st: x.st, kind: KINDS.indexOf(x.kind) >= 0 ? x.kind : 'Utility', ck: s(x.ck), tick: false, src: s(x.src), bk: x.bk || x.sp || x.n === 'Heal' ? 1 : 0 };
    });
    return {
      schema: SCHEMA, id: opts.id || newId(opts.rng), owner: '', origin: s(code, 8000).trim(),
      identity: { name: p.n, no: p.no, species: p.an ? p.sp : 'Human', size: dv.size, pronouns: p.pr, animal: !!p.an,
        baggage: { trauma: p.t, looseEnds: p.l, regrets: p.r }, gear: { clothing: p.cl, pocket: p.pk, odd: p.od } },
      stats: stats, skills: skills, attacks: attacks,
      state: { slotsLost: 0, mana: dv.maxMana, aiFavor: dv.aiFavor, popularity: 0, level: dv.level, floor: dv.floor, dr: dv.dr, evadeBuff: 0,
        standing: { v: 0, note: '' }, dying: null, dead: false, actions: 2, extraBought: false, evaded: false, inCombat: false,
        untried: [], reminders: [] },
      updated: { at: nowIso(opts.now), by: 'this device' }
    };
  }

  // A crawler's book attack data: {kind:'spell'|'weapon'|'custom', baseDie, dmgStat, range, dmgType, mana, ai, aiText}
  function attackInfo(rec, sk) {
    if (sk.kind === 'Spell' && R.SPELLS[sk.n]) {
      var sp = R.SPELLS[sk.n];
      return { kind: 'spell', baseDie: sp[2], dmgStat: 'INT', range: sp[1], dmgType: sp[3], mana: sp[0], ai: sp[4], aiText: sp[4] ? 'AI Favor ' + sp[4] : '' };
    }
    var b = R.SKILLS[sk.n];
    if (b && b[3]) {
      var a = b[3], ai = R.AI_FAVOR[sk.n];
      return { kind: 'weapon', baseDie: a[1], dmgStat: a[3], range: a[0], dmgType: a[2], mana: 0, ai: ai || 0,
        aiText: ai ? 'AI Favor ' + ai + (R.FISTS.indexOf(sk.n) >= 0 ? ' if no Damage Effect' : '') : '' };
    }
    if (sk.kind === 'Attack') {
      var c = (rec.attacks || {})[sk.n] || { die: '', stat: '' };
      return { kind: 'custom', baseDie: c.die || '', dmgStat: c.stat || '', range: 'Melee', dmgType: '', mana: 0, ai: 0, aiText: '', unset: !c.die };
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
    var standing = st.standing.v + pens.reduce(function (a, r) { return a + r.pen; }, 0);
    return {
      mods: mods, slotValue: sv, health: 10 * sv, slotsNow: slotsNow, healthNow: slotsNow * sv, pct: pct,
      band: st.dead ? 'dead' : pct >= 70 ? 'green' : pct >= 40 ? 'yellow' : 'red',
      maxMana: rec.stats.INT.enh, dexMod: mods.DEX, dodge: dodge, evadeBonus: mods.DEX + dodge + st.evadeBuff,
      standing: standing, standingParts: (st.standing.v ? [{ v: st.standing.v, t: st.standing.note || 'hand-set' }] : []).concat(pens.map(function (r) { return { v: r.pen, t: r.t }; }))
    };
  }

  function touch(r, now) { r.updated = { at: nowIso(now), by: 'this device' }; return r; }

  // Healing [04 §2]: in slots, never above 10; healing at least 1 slot ends Dying (and a countdown-over mark: the GM healed them)
  function heal(rec, slots) {
    var r = clone(rec), n = int(slots, 0, 10, 0);
    if (n < 1) return r;
    r.state.slotsLost = Math.max(0, r.state.slotsLost - n);
    r.state.dying = null; r.state.dead = false;
    return touch(r);
  }
  // Taking slots [04 §1]: at 0 slots -> Dying, countdown = CON mod; damage while Dying -> countdown -1 (0 -> dead)
  function takeSlots(rec, slots) {
    var r = clone(rec), n = int(slots, 0, 9999, 0);
    if (n < 1) return r;
    if (r.state.dying !== null && r.state.dying !== undefined) {
      r.state.dying = Math.max(0, r.state.dying - 1);
      if (r.state.dying === 0) r.state.dead = true;
      return touch(r);
    }
    r.state.slotsLost = Math.min(10, r.state.slotsLost + n);
    if (r.state.slotsLost >= 10) r.state.dying = Math.max(1, derive(r).mods.CON);
    return touch(r);
  }
  // Set slots directly (manual edit, B15): 0 starts Dying, more than 0 ends it
  function setSlots(rec, slotsNow) {
    var r = clone(rec), n = int(slotsNow, 0, 10, 10);
    r.state.slotsLost = 10 - n;
    if (n === 0) { if (r.state.dying === null) r.state.dying = Math.max(1, derive(r).mods.CON); }
    else { r.state.dying = null; r.state.dead = false; }
    return touch(r);
  }
  // Clean Up tick [04 §1]: countdown -1; at 0 the crawler is dead (lead decision; GM has the final word)
  function tickDying(rec) {
    var r = clone(rec);
    if (r.state.dying === null || r.state.dying === undefined) return r;
    r.state.dying = Math.max(0, r.state.dying - 1);
    if (r.state.dying === 0) r.state.dead = true;
    return touch(r);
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
  function rest(rec, kind) {
    var r = clone(rec), mx = r.stats.INT.enh;
    if (kind === 'hour') { r = heal(r, 1); r.state.mana += 5; }
    else if (kind === 'short') { r = heal(r, 5); r.state.mana += Math.floor(mx / 2); endReminder(r, 'Minor Injury'); }
    else if (kind === 'long' || kind === 'day') {
      r = heal(r, 10); r.state.mana = mx;
      endReminder(r, 'Minor Injury'); endReminder(r, 'Major Injury'); endReminder(r, 'Long-Term Minor Injury'); endReminder(r, 'Fatigued', true);
      if (kind === 'day') endReminder(r, 'Long-Term Major Injury');
    } else throw new Error('kind');
    return touch(capMana(r));
  }
  // Spells spend mana when cast [02 §4]; short mana blocks (SPEC B5-AC4)
  function spendMana(rec, n) {
    var k = int(n, 0, 9999, 0);
    if (rec.state.mana < k) throw new Error('mana');
    var r = clone(rec); r.state.mana -= k;
    return touch(r);
  }
  // Restore mana (potions, SPEC B20-AC2): an amount or 'full'; never above max (INT) [04 §3]
  function restoreMana(rec, n) {
    var r = clone(rec);
    r.state.mana = n === 'full' ? r.stats.INT.enh : r.state.mana + int(n, 0, 9999, 0);
    return touch(capMana(r));
  }

  // Heal Severe Injury potion, doc 11 §7: heals 9 slots and mends all injuries (lead fix round 1)
  var INJURY_NAMES = ['Minor Injury', 'Major Injury', 'Long-Term Minor Injury', 'Long-Term Major Injury'];
  function mendInjuries(rec) {
    var r = clone(rec);
    r.state.reminders = r.state.reminders.filter(function (x) { return INJURY_NAMES.indexOf(x.t) < 0; });
    return touch(r);
  }

  // ---------------------------------------------------------------- export / import [SPEC B11-AC3, data model]

  function b64enc(str) {
    var u = unescape(encodeURIComponent(str));
    return typeof btoa === 'function' ? btoa(u) : Buffer.from(u, 'binary').toString('base64');
  }
  function b64dec(str) {
    var u = typeof atob === 'function' ? atob(str) : Buffer.from(str, 'base64').toString('binary');
    return decodeURIComponent(escape(u));
  }
  function exportCode(rec) { return 'DCT1.' + b64enc(JSON.stringify(sanitize(rec))); }

  function obj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : null; }
  // Strict field checks for imported records (SPEC data model, N4; lead fix round 1):
  // a field of the wrong type or out of range THROWS Error('bad'); a missing optional field takes its default; strings are capped.
  function bad() { return new Error('bad'); }
  function reqInt(v, lo, hi) { if (!Number.isInteger(v) || v < lo || v > hi) throw bad(); return v; }
  function optInt(v, lo, hi, d) { return v === undefined ? d : reqInt(v, lo, hi); }
  function optStr(v, cap) { if (v === undefined || v === null) return ''; if (typeof v !== 'string') throw bad(); return v.slice(0, cap || 400); }
  function optBool(v) { if (v === undefined) return false; if (typeof v !== 'boolean') throw bad(); return v; }
  function optObj(v) { if (v === undefined || v === null) return {}; var o = obj(v); if (!o) throw bad(); return o; }
  function optArr(v, max) { if (v === undefined || v === null) return []; if (!Array.isArray(v) || v.length > max) throw bad(); return v; }
  function oneOf(v, list, d) { if (v === undefined) return d; if (list.indexOf(v) < 0) throw bad(); return v; }
  function sanitize(raw) {
    var o = obj(raw); if (!o) throw bad();
    var id = optStr(o.id, 41);
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw bad();
    var idn = optObj(o.identity), bg = optObj(idn.baggage), gr = optObj(idn.gear);
    var ss = obj(o.stats); if (!ss) throw bad();
    var stats = {};
    STATS.forEach(function (t) {
      var x = obj(ss[t]); if (!x) throw bad();
      stats[t] = { base: reqInt(x.base, 0, 999), enh: reqInt(x.enh, 0, 999) };
    });
    if (!Array.isArray(o.skills) || o.skills.length > 100) throw bad();
    var skills = o.skills.map(function (k) {
      k = obj(k); if (!k) throw bad();
      var n = optStr(k.n, 60).trim(); if (!n) throw bad();
      var bk = k.bk === undefined ? 0 : k.bk === 1 || k.bk === true ? 1 : k.bk === 0 || k.bk === false ? 0 : null;
      if (bk === null) throw bad();
      return { n: n, rk: reqInt(k.rk, 0, 15), st: oneOf(k.st, STATS.concat(['—', '?']), '?'),
        kind: oneOf(k.kind, KINDS, 'Utility'), ck: optStr(k.ck), tick: optBool(k.tick), src: optStr(k.src), bk: bk };
    });
    var attacks = {}, ao = optObj(o.attacks), ak = Object.keys(ao);
    if (ak.length > 20) throw bad();
    ak.forEach(function (k) {
      var a = obj(ao[k]); if (!a) throw bad();
      attacks[k.slice(0, 60)] = { die: oneOf(a.die, [''].concat(DICE_CHOICES), ''), stat: oneOf(a.stat, [''].concat(STATS), '') };
    });
    var st = optObj(o.state), sd = optObj(st.standing);
    var state = {
      slotsLost: optInt(st.slotsLost, 0, 10, 0), mana: optInt(st.mana, 0, stats.INT.enh, stats.INT.enh), aiFavor: optInt(st.aiFavor, 0, 999, 0),
      popularity: optInt(st.popularity, 0, 999999, 0), level: optInt(st.level, 1, 99, 1), floor: optInt(st.floor, 1, 99, 1), dr: optInt(st.dr, 0, 999, 0),
      evadeBuff: optInt(st.evadeBuff, -99, 99, 0), standing: { v: optInt(sd.v, -99, 99, 0), note: optStr(sd.note) },
      dying: st.dying === null || st.dying === undefined ? null : reqInt(st.dying, 0, 99), dead: optBool(st.dead),
      actions: optInt(st.actions, 0, 9, 2), extraBought: optBool(st.extraBought), evaded: optBool(st.evaded), inCombat: optBool(st.inCombat),
      untried: optArr(st.untried, 60).map(function (x) { var v = optStr(x, 60); if (!v) throw bad(); return v; }),
      reminders: optArr(st.reminders, 40).map(function (x) {
        x = obj(x); if (!x) throw bad();
        var t = optStr(x.t, 120); if (!t) throw bad();
        return { t: t, pen: INJURIES[t] || 0, on: optBool(x.on) };
      })
    };
    var up = optObj(o.updated);
    var origin = optStr(o.origin, 8000);
    if (origin && !/^DCC5\.[A-Za-z0-9+/=]*$/.test(origin)) throw bad();
    return {
      schema: SCHEMA, id: id, owner: optStr(o.owner, 80), origin: origin,
      identity: { name: optStr(idn.name, 40) || 'Unnamed', no: optStr(idn.no, 40), species: optStr(idn.species, 40), size: optStr(idn.size, 20), pronouns: optStr(idn.pronouns, 40), animal: optBool(idn.animal),
        baggage: { trauma: optStr(bg.trauma), looseEnds: optStr(bg.looseEnds), regrets: optStr(bg.regrets) },
        gear: { clothing: optStr(gr.clothing), pocket: optStr(gr.pocket), odd: optStr(gr.odd) } },
      stats: stats, skills: skills, attacks: attacks, state: state,
      updated: { at: optStr(up.at, 40), by: optStr(up.by, 40) }
    };
  }
  // A record from a DCT1 export code; every field checked and capped. Throws Error('old') / Error('bad') / Error('schema').
  function importExport(code) {
    if (typeof code !== 'string' || code.length > 20000) throw new Error('bad');
    var t = code.trim();
    if (t.indexOf('DCT1.') !== 0) throw new Error(/^DC[CT]\d+\./.test(t) ? 'old' : 'bad');
    var raw;
    try { raw = JSON.parse(b64dec(t.slice(5))); } catch (e) { throw new Error('bad'); }
    return upgrade(raw);
  }
  // Schema upgrades (SPEC data model): older records are upgraded in place; unknown versions throw Error('schema').
  var UPGRADES = {}; // { fromVersion: function (raw) { return rawAtNextVersion; } } - none yet
  function upgrade(raw) {
    var o = obj(raw); if (!o) throw new Error('bad');
    var v = o.schema;
    if (!Number.isInteger(v) || v < 1 || v > SCHEMA) throw new Error('schema');
    while (v < SCHEMA) { if (!UPGRADES[v]) throw new Error('schema'); o = UPGRADES[v](o); v++; }
    return sanitize(o);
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
    rest: rest, mendInjuries: mendInjuries, INJURY_NAMES: INJURY_NAMES, spendMana: spendMana, restoreMana: restoreMana,
    exportCode: exportCode, importExport: importExport, upgrade: upgrade, sanitize: sanitize, sameCrawler: sameCrawler, newId: newId
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCPlay;
