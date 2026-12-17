/* global DCCRules, DCCPlay, DCCEffects, DCCKit, DCCCombat, DCCLibrary, DCCClock */
/* DCC Crawler Tools: shared play actions (DCCActions), spec workstream F2.
   Plain script, no imports, like rules.js and play.js: defines the global DCCActions and also works under Node (require).
   One reducer for both tracker modes: the party server applies client ops with it, and this-device mode runs the same
   code with a local random source. applyOp(state, op, ctx) -> { state, changed, log, result } or throws Error(code).
   Pure: it never changes its input; dice come only from ctx.rng and time only from ctx.now. It does no authorisation
   (the Worker's authorize() does), except that a player's undo reverts only that seat's own last change (F2-AC5).
   Every number comes from DCCPlay / DCCRules (the stage 1 rules, workstream B) on the stored record, never from the op. */
var DCCActions = (function () {
  'use strict';
  var R = typeof DCCRules !== 'undefined' ? DCCRules : require('./rules.js');
  var P = typeof DCCPlay !== 'undefined' ? DCCPlay : require('./play.js');
  var FX = typeof DCCEffects !== 'undefined' ? DCCEffects : require('./effects.js');

  // The op table (SPEC F "Message protocol")
  var OPS = [
    'roll',
    'degree',
    'damageTyped',
    'reroll',
    'evadeResult',
    'damage',
    'heal',
    'restoreMana',
    'rest',
    'dyingTick',
    'round',
    'adjust',
    'edit',
    'skillAdd',
    'skillRemove',
    'reminderAdd',
    'reminderToggle',
    'reminderClear',
    'customWeapon',
    'undo',
    'import',
    'remove',
    'release',
    'claim',
    'rename',
    'effectAdd',
    'effectRemove',
    'cleanUp',
    'popAward',
    'popLoss',
    // Gear, advancement and loot (SPEC K "Op types"), applied by DCCKit.apply
    'itemAdd',
    'itemEdit',
    'itemRemove',
    'itemGive',
    'equip',
    'stow',
    'hotSpell',
    'itemUse',
    'wealth',
    'advance',
    'lootRoll',
    'levelUp',
    // Spending the granted levels (spec U6-AC3): the owner or the GM
    'levelSpend',
    // The player's Fight tab (spec W2-B): act on targets, and pull a junk item out of the inventory
    'act',
    'junkPull',
    // The party Floor (SPEC H8): the GM sets every crawler's Floor in one step
    'floorSet',
    // The game clock (spec GC): the DM moves it; a crawler's owner starts and stops its rests. Before the fight ops,
    // which are the end of this list (FIGHT_OPS)
    'clockMove',
    'clockFlash',
    'clockDays',
    'restStart',
    'restStop',
    // Fight ops (spec M, M1): GM only, applied by DCCCombat
    'fightStart',
    'fightStep',
    'fightEnd',
    'fightUndo',
    'mobAdd',
    'mobDamage',
    'mobHeal',
    'mobEdit',
    'mobDeclare',
    'mobRoll',
    // Mob debuffs and Boss down (spec M4)
    'mobEffectAdd',
    'mobEffectRemove',
    'bossDone',
  ];
  // Caps (SPEC F "Caps"): crawlers per party, codes per import, log entries and undo steps per crawler
  var CAPS = { crawlers: 12, codes: 4, log: 50, undo: 20 };
  var DEGREE_IDS = P.DEGREES.map(function (d) {
    return d.id;
  });
  var MODES = ['normal', 'resist', 'vuln', 'immune'];
  var ROLL_KINDS = { skill: ['Utility', 'Passive'], attack: ['Attack'], spell: ['Spell'], stat: [], evade: [] };
  var RESTS = { hour: 'Calm hour', short: 'Short rest', long: 'Long rest', day: 'Full day' };
  var ROUND = {
    combatOn: 'Combat on',
    combatOff: 'Combat off',
    newRound: 'New round',
    extraAction: '+1 action for 1 AI Favor',
  };
  var BAD_KEYS = ['__proto__', 'constructor', 'prototype'];
  var ADV_NOTE = 'Advantage on next attack vs that mob';
  var MINUS = '−';
  var MAX_RANK = { Heal: 1 };
  // Each starting spell's rank 5 upgrade die (doc 02 spell table; RULES.md). Spell damage is the base die + INT mod
  // at ranks 1 to 4, plus this die from rank 5; spells never take the Table 14 rank die (lead decision, review-F2 (3)).
  var SPELL_UPGRADE = {
    'Dirt Clod': '2d2',
    'Fire Fingers': '1d4',
    'Frost Scar': '1d4',
    'Shock Treatment': '1d2',
    'Soul Collector': '1d4',
  };
  // A hit with no damage entry yet: dice are rolled (or typed), not kept
  var NO_DAMAGE = { rolls: undefined, typed: false };
  var HAS = Object.prototype.hasOwnProperty;

  // ---------------------------------------------------------------- helpers
  function fail(code) {
    throw new Error(code);
  }
  function check(ok) {
    if (!ok) fail('invalid');
  }
  // `GM` is the log's label for the GM, so no crawler may carry it as a name, in any case (lead decision, review-F3 5)
  function gmName(n) {
    return String(n).trim().toLowerCase() === 'gm';
  }
  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }
  function isInt(v, lo, hi) {
    return Number.isInteger(v) && v >= lo && v <= hi;
  }
  function flag(v) {
    return v === undefined || typeof v === 'boolean';
  }
  function oneOf(v, list) {
    return typeof v === 'string' && list.indexOf(v) >= 0;
  }
  function ints(a) {
    return Array.isArray(a) && a.every(Number.isInteger);
  }
  // Own keys only, set without ever touching a prototype (a crawler id may be any [A-Za-z0-9_-] string)
  function put(o, k, v) {
    Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  }
  function copyMap(m) {
    var out = {};
    Object.keys(m).forEach(function (k) {
      put(out, k, m[k]);
    });
    return out;
  }
  // A DCCPlay rule that throws (typed dice out of range, a code that can't be read) refuses the op as invalid
  function rules(fn) {
    try {
      return fn();
    } catch (e) {
      return fail('invalid');
    }
  }
  function sgs(n) {
    return n < 0 ? MINUS + ' ' + -n : '+ ' + n;
  }
  function plural(n, w) {
    return n + ' ' + w + (n === 1 ? '' : 's');
  }
  function dying(r) {
    return r.state.dying !== null || r.state.dead;
  }
  function findIndex(state, cid) {
    return state.crawlers
      .map(function (c) {
        return c.rec.id;
      })
      .indexOf(cid);
  }
  function findSkill(r, n) {
    return r.skills.filter(function (s) {
      return s.n === n;
    })[0];
  }
  function hasSkill(r, n) {
    var low = String(n).toLowerCase();
    return r.skills.some(function (s) {
      return s.n.toLowerCase() === low;
    });
  }
  function statMod(r, st) {
    return R.STATS.indexOf(st) >= 0 ? P.derive(r).mods[st] : 0;
  }
  // The record without its `updated` stamp: DCCPlay stamps every write, so "changed" compares everything else
  function same(a, b) {
    var x = Object.assign({}, a),
      y = Object.assign({}, b);
    delete x.updated;
    delete y.updated;
    return JSON.stringify(x) === JSON.stringify(y);
  }
  // Roll working text, as stage 1 shows it: "+ 3 rank + 2 CON − 1 mod"
  function termText(terms, mod, standing) {
    var t = terms
      .filter(function (p) {
        return p[0];
      })
      .map(function (p) {
        return (sgs(p[0]) + ' ' + p[1]).trim();
      });
    if (mod) t.push(sgs(mod) + ' mod');
    if (standing) t.push(sgs(standing) + ' standing');
    return t.join(' ');
  }

  // ---------------------------------------------------------------- debuffs and Popularity on the record (workstream P)
  // Both fields are optional on the record (missing means empty), as DCCPlay.sanitize stores them
  function effectsOf(r) {
    return r.state.effects || [];
  }
  function setEffects(x, list) {
    if (list.length) x.r.state.effects = list;
    else delete x.r.state.effects;
  }
  function popOf(r) {
    return clone(r.state.pop || { awards: [], losses: [] });
  }
  function setPop(x, p) {
    if (p.awards.length || p.losses.length) x.r.state.pop = p;
    else delete x.r.state.pop;
  }
  // A debuff-ending event (DCCEffects.endOn); the names ended go to result.ended for the page's toast
  function endFx(x, event) {
    var o = FX.endOn(effectsOf(x.r), event);
    if (!o.ended.length) return;
    setEffects(x, o.list);
    x.result.ended = (x.result.ended || []).concat(o.ended);
  }
  // Slots lost or healed since `was` (slots lost before the op): losing one ends Terrified, healing one ends Sepsis (P1-AC5)
  function slotEvents(x, was) {
    var now = x.r.state.slotsLost;
    if (now > was) endFx(x, 'slot');
    if (now < was) endFx(x, 'healed');
  }
  // The Taint (P1-AC5): healing leaves slots lost (and Dying) as they were
  function tainted(x) {
    if (!FX.noHeal(effectsOf(x.r))) return false;
    x.result.note = 'The Taint stopped the healing.';
    return true;
  }
  function bumpPop(x, delta) {
    var s = x.r.state,
      was = s.popularity;
    s.popularity = Math.max(0, Math.min(999999, was + delta));
    return was;
  }

  // ---------------------------------------------------------------- the op being applied
  function begin(state, ctx) {
    var now = Math.floor(ctx.now());
    var s = copyMap(state);
    s.crawlers = state.crawlers.slice();
    s.logs = copyMap(state.logs);
    s.undo = copyMap(state.undo);
    s.version = state.version + 1;
    return {
      s: s,
      now: now,
      iso: new Date(now).toISOString(),
      rng: function () {
        return ctx.rng();
      },
      actor: ctx.actor,
      by: String(ctx.actor.label || '').slice(0, 40),
      seq: { n: 0 },
      prev: [],
      changed: [],
      log: [],
      result: {},
    };
  }
  function openCrawler(x, op) {
    var i = findIndex(x.s, op.cid);
    if (i < 0) fail('not_found');
    var c = x.s.crawlers[i];
    if (op.base !== c.ver) fail('stale');
    x.i = i;
    x.c = c;
    x.cid = c.rec.id;
    x.r = clone(c.rec);
    x.L = P.own(x.s.logs, x.cid).slice();
    x.label = '';
  }
  function pushUndo(x, rec, label) {
    var step = { rec: rec, label: label, by: x.actor.seat };
    // Log entries this step changed or dropped (a reroll, an Evade roll used): undo puts them back too
    if (x.prev && x.prev.length) step.log = x.prev;
    // A gift names the receiver and what it got: undo takes it back out (lead decision, review-K1 (5))
    if (x.pair) step.pair = x.pair;
    // A step from the server's dice (advance, lootRoll, levelUp): no player may undo it (lead decision, review-K1 (4))
    if (x.dice) step.dice = true;
    if (x.actStep) step.act = x.actStep;
    put(x.s.undo, rec.id, P.own(x.s.undo, rec.id).concat([step]).slice(-CAPS.undo));
  }
  // The record changed: stamp it, keep the old one for undo (F2-AC5), set ver (F2-AC3)
  function closeCrawler(x) {
    var old = x.c.rec,
      stack = P.own(x.s.undo, x.cid);
    if (x.undoing || !same(old, x.r)) {
      // undo puts the record back exactly as it was, stamp included (B3-AC5)
      if (!x.undoing) x.r.updated = { at: x.iso, by: x.by };
      if (x.undoing) put(x.s.undo, x.cid, stack.slice(0, -1));
      else if (!x.noUndo) pushUndo(x, old, x.label);
      x.s.crawlers[x.i] = { rec: x.r, ver: x.s.version, owner: x.c.owner };
      x.changed.push(x.cid);
    }
    if (x.logged) put(x.s.logs, x.cid, x.L.slice(-CAPS.log));
  }

  // ---------------------------------------------------------------- roll log (stage 1 entry shape plus by, F2-AC5)
  function addEntry(x, e) {
    e = Object.assign(
      { id: 'l' + x.now.toString(36) + '-' + x.s.version.toString(36) + '-' + x.seq.n++, t: x.now, cid: x.cid },
      e,
    );
    e.by = x.by;
    x.L.push(e);
    x.log.push(e);
    x.logged = true;
    return e;
  }
  function entryIndex(x, id) {
    var i = x.L.map(function (e) {
      return e.id;
    }).indexOf(id);
    if (i < 0) fail('not_found');
    return i;
  }
  // The entry as it was before this op first changed it, for undo
  function remember(x, e) {
    if (
      !x.prev.some(function (p) {
        return p.id === e.id;
      })
    )
      x.prev.push(clone(e));
  }
  function updEntry(x, i, patch) {
    remember(x, x.L[i]);
    var e = Object.assign(clone(x.L[i]), patch);
    x.L[i] = e;
    x.log.push(e);
    x.logged = true;
    return e;
  }
  function damageIndex(x, id) {
    return x.L.map(function (e) {
      return e.of;
    }).indexOf(id);
  }
  // A roll that is no longer a hit loses its damage entry (stage 1 behaviour)
  function dropDamage(x, id) {
    var j = damageIndex(x, id);
    if (j < 0) return;
    remember(x, x.L[j]);
    x.result.dropped = (x.result.dropped || []).concat([x.L[j].id]);
    x.L.splice(j, 1);
    x.logged = true;
  }
  // Degree from the natural die and the target (B6-AC2): a natural 20 or 1 always wins; no target leaves it to the GM
  function autoDegree(kept, total, target) {
    if (kept === 20) return 'crit';
    if (kept === 1) return 'critfail';
    return target === null ? '' : P.degree(total, target, kept);
  }
  function d20Typed(t) {
    if (t === undefined) return null;
    check(t && typeof t === 'object' && ints(t.d20));
    return t.d20.slice();
  }
  // In combat a roll spends an action pip (B9-AC2); 0 pips never blocks (B18-AC3)
  function spendPip(x) {
    var s = x.r.state;
    if (!s.inCombat) return;
    if (s.actions > 0) s.actions--;
    else x.result.note = 'No actions left this round (not blocked).';
  }

  // ---------------------------------------------------------------- roll (B5, B6, B7, B8, B13, B14, B16)
  // The thing rolled, with every number the roll needs (stage 1 subject())
  function subject(r, op) {
    var k = op.kind,
      n = op.name,
      d = P.derive(r);
    if (k === 'stat') {
      check(R.STATS.indexOf(n) >= 0 && !op.untrained);
      return { title: R.STAT_NAMES[n] + ' check', rank: 0, statMod: d.mods[n], terms: [[d.mods[n], n]] };
    }
    if (k === 'evade') {
      check(n === 'Evade' && !op.untrained);
      var terms = [
        [d.dexMod, 'DEX'],
        [d.dodge, 'Dodge'],
        [r.state.evadeBuff, 'buffs'],
      ];
      return { title: 'Evade', rank: 0, statMod: d.evadeBonus, terms: terms, evade: true };
    }
    if (op.untrained) {
      // Untrained [01 §3]: a book Attack or Utility skill not on the sheet; never a spell or a Passive skill (B7-AC3)
      var b = typeof n === 'string' ? P.own(R.SKILLS, n) : undefined;
      check(k !== 'spell' && b && b[1] !== 'Passive' && b[0] !== '—' && !!b[3] === (k === 'attack'));
      check(!hasSkill(r, n) && (r.identity.animal || R.ANIMAL_ONLY.indexOf(n) < 0));
      var um = d.mods[b[0]];
      return {
        title: n + ' (untrained)',
        untrained: true,
        untried: n,
        rank: 0,
        statMod: um,
        terms: [[um, b[0]]],
        attack: k === 'attack',
      };
    }
    var sk = findSkill(r, n);
    if (!sk) fail('not_found');
    check(ROLL_KINDS[k].indexOf(sk.kind) >= 0);
    if (sk.n === 'Heal') return { heal: true };
    var stKey = sk.kind === 'Spell' ? 'INT' : sk.st,
      sm = statMod(r, stKey),
      r0 = sk.rk === 0;
    // Rank 0 is untrained (review R-B6): Disadvantage, stat mod only, no tick; never a spell or a Passive skill
    check(!r0 || (sk.kind !== 'Spell' && sk.kind !== 'Passive' && R.STATS.indexOf(stKey) >= 0));
    return {
      title: sk.n + (r0 ? ' (untrained, rank 0)' : ''),
      untrained: r0,
      tick: r0 || sk.kind === 'Passive' ? null : sk.n,
      rank: sk.rk,
      statMod: sm,
      terms: [
        [sk.rk, 'rank'],
        [sm, R.STATS.indexOf(stKey) >= 0 ? stKey : ''],
      ],
      attack: k !== 'skill',
      mana: k === 'spell' ? (P.attackInfo(r, sk) || { mana: 0 }).mana : 0,
    };
  }
  // Heal [02 §4, B5-AC5]: the `roll` op for the spell Heal casts it: 1 mana, +2 slots, self only, no d20, no tick
  function castHeal(x) {
    if (x.r.state.mana < 1) fail('mana');
    var was = x.r.state.slotsLost;
    x.r = P.spendMana(x.r, 1, x.now);
    if (!tainted(x)) x.r = P.heal(x.r, 2, x.now);
    slotEvents(x, was);
    spendPip(x);
    x.label = 'Cast Heal: −1 mana, +2 slots';
    x.result.cast = 'Heal';
  }
  function roll(x, op) {
    check(oneOf(op.kind, Object.keys(ROLL_KINDS)) && flag(op.untrained) && flag(op.adv) && flag(op.dis));
    check(isInt(op.mod, -99, 99) && (op.target === null || isInt(op.target, 0, 99)));
    // A show check (Table 10) is a skill or stat check only (P4-AC1)
    check(flag(op.show) && (!op.show || op.kind === 'skill' || op.kind === 'stat'));
    var sj = subject(x.r, op);
    if (dying(x.r)) fail('dying');
    if (sj.heal) return castHeal(x);
    if (x.r.state.mana < sj.mana) fail('mana');
    var typed = d20Typed(op.typed),
      d = P.derive(x.r),
      fx = FX.forcesDis(effectsOf(x.r), !!sj.attack);
    var chk = rules(function () {
      return P.check({
        rank: sj.rank,
        statMod: sj.statMod,
        mod: op.mod,
        standing: d.standing,
        adv: !!op.adv,
        // Debuffs that force Disadvantage (P1-AC3); with Advantage chosen they cancel out (B5-AC1)
        dis: !!op.dis || fx.length > 0,
        untrained: !!sj.untrained,
        rng: x.rng,
        typed: typed,
      });
    });
    x.label = 'Roll: ' + sj.title;
    if (sj.mana) {
      x.r = P.spendMana(x.r, sj.mana, x.now);
      x.label = 'Cast ' + sj.title + ': −' + sj.mana + ' mana';
    }
    // Evade covers every attack that round: only the first Evade spends a pip (B13-AC1)
    if (!sj.evade || !x.r.state.evaded) spendPip(x);
    if (sj.evade && x.r.state.inCombat) x.r.state.evaded = true;
    // Advancement tick (B7-AC1): a skill on the sheet, never Passive or Heal; untrained use joins Tried untrained (B7-AC2)
    if (sj.tick) findSkill(x.r, sj.tick).tick = true;
    if (sj.untried) x.r = P.addUntried(x.r, sj.untried, x.now);
    var e = addEntry(x, {
      who: x.r.identity.name,
      what: sj.title,
      kind: 'd20',
      mode: chk.roll.mode,
      dice: chk.roll.dice,
      kept: chk.roll.kept,
      first: null,
      firstKept: null,
      terms: termText(sj.terms, op.mod, d.standing),
      total: chk.total,
      degree: autoDegree(chk.roll.kept, chk.total, op.target),
      typed: !!typed,
      reroll: false,
      mod: op.mod,
      roll: { kind: op.kind, name: op.name, untrained: !!sj.untrained, attack: !!sj.attack, target: op.target },
    });
    if (fx.length) e.fx = fx;
    if (op.show) e.roll.show = true;
    endFx(x, sj.attack ? 'rollAttack' : 'roll');
    x.result.logId = e.id;
    x.result.ticked = sj.tick || null;
    x.result.untried = sj.untried || null;
  }

  // ---------------------------------------------------------------- damage rolls (B5-AC2, B5-AC3, B16)
  // The die added to a hit's base die: a spell's own rank 5 upgrade die from rank 5 (none below), else Table 14
  function rankDieOf(sk) {
    if (sk.kind === 'Spell') return sk.rk >= 5 ? P.own(SPELL_UPGRADE, sk.n) || '' : '';
    return R.rankDie(sk.rk);
  }
  // What a hit deals, from the record as it is now (stage 1 dmgSpec)
  function dmgSpec(r, roll) {
    if (roll.untrained) return { untrained: true, statMod: statMod(r, 'STR'), label: 'STR' };
    var sk = findSkill(r, roll.name),
      info = sk && P.attackInfo(r, sk);
    if (!info || info.unset) return null;
    return {
      baseDie: info.baseDie,
      rankDie: rankDieOf(sk),
      statMod: statMod(r, info.dmgStat),
      label: info.dmgStat || '',
    };
  }
  function dmgTerms(dm, sp) {
    var fl = dm.floorAdded ? ' + ' + dm.floorAdded + ' Floor' : '';
    if (dm.untrained) return 'untrained: 1 ' + sgs(sp.statMod) + ' STR' + fl + ', no die';
    var t = dm.parts
      .map(function (p) {
        return p.rolls.length ? p.die.replace(/^1d/, 'd') + ' [' + p.rolls.join(', ') + ']' : p.die + ' ' + p.label;
      })
      .join(' + ');
    return t + (sp.label ? ' ' + sgs(sp.statMod) + ' ' + sp.label : '') + fl;
  }
  function rollsOf(dm) {
    var out = { base: [], rank: [] };
    dm.parts.forEach(function (p) {
      out[p.label] = p.rolls;
    });
    return out;
  }
  // Roll (or recompute, or take typed) damage for the d20 entry at index i, and write its damage entry
  function writeDamage(x, i, typed) {
    var e = x.L[i],
      j = damageIndex(x, e.id),
      old = x.L[j] || NO_DAMAGE;
    var sp = dmgSpec(x.r, e.roll);
    if (!sp) return (x.result.unset = true);
    // A typed roll waits for typed damage dice (B8-AC1); an untrained hit needs no die
    if (!typed && j < 0 && e.typed && !sp.untrained) return (x.result.pending = true);
    var dm = rules(function () {
      var o = { crit: e.degree === 'crit', amazing: e.degree === 'amazing', floor: x.r.state.floor, rng: x.rng };
      o.typed = typed || old.rolls;
      return P.damage(Object.assign(o, sp));
    });
    var de = {
      who: e.who,
      what: e.what.replace(/ \(untrained.*\)$/, '') + ' damage',
      kind: 'damage',
      mode: '',
      dice: [],
      kept: null,
      first: null,
      firstKept: null,
      terms: dmgTerms(dm, sp),
      total: dm.total,
      degree: '',
      typed: !!typed || old.typed,
      reroll: false,
      mod: 0,
      of: e.id,
      rolls: rollsOf(dm),
    };
    de = j < 0 ? addEntry(x, de) : updEntry(x, j, de);
    x.result.damageLogId = de.id;
    x.result.damage = {
      parts: dm.parts,
      flat: dm.flat,
      total: dm.total,
      floorAdded: dm.floorAdded,
      untrained: dm.untrained,
      typed: de.typed,
      isNew: j < 0,
    };
  }
  // A degree must agree with a natural 20 (crit only) or 1 (critfail only) (lead reading)
  function natOk(e, g) {
    return e.kept === 20 ? g === 'crit' : e.kept === 1 ? g === 'critfail' : g !== 'crit' && g !== 'critfail';
  }
  // The crawler's last check: reroll and typed damage act only on it (B9-AC1 "the last d20", review-F2 L5)
  function lastCheck(x, i) {
    for (var j = x.L.length - 1; j >= 0; j--) if (x.L[j].kind === 'd20') return check(j === i);
    check(false);
  }
  // The degree the GM calls (B6-AC3): a hit rolls damage on the server unless the roll was typed; a miss drops it
  function degree(x, op) {
    check(oneOf(op.degree, DEGREE_IDS));
    var i = entryIndex(x, op.logId),
      e = x.L[i],
      g = op.degree;
    check(e.roll && !e.applied);
    check(natOk(e, g));
    // A pick only on a show check (DCCEffects.showDelta checks it); Table 10 applies once per roll (P4-AC2)
    check(op.pick === undefined || e.roll.show);
    var patch = { degree: g };
    if (e.roll.show) patch.pop = showPop(x, e, g, op.pick);
    updEntry(x, i, patch);
    x.result.logId = e.id;
    if (!e.roll.attack) return;
    if (P.isHit(g)) writeDamage(x, i, null);
    else dropDamage(x, e.id);
  }
  // Table 10 on a show check (P4-AC2): the roller's Popularity now; +1 for each other crawler after this one closes
  function showPop(x, e, g, pick) {
    check(!e.pop);
    var p = FX.showDelta(g, pick);
    bumpPop(x, p.delta);
    x.label = 'Show: ' + p.note;
    x.result.pop = p;
    if (p.party) x.after = [partyPlusOne.bind(null, x)];
    return p;
  }
  // The party +1 (P4-AC3): each other crawler gains 1 Popularity as its own undo step
  function partyPlusOne(x) {
    x.s.crawlers.forEach(function (c, i) {
      if (c.rec.id === x.cid) return;
      var rec = clone(c.rec);
      rec.state.popularity = Math.min(999999, rec.state.popularity + 1);
      rec.updated = { at: x.iso, by: x.by };
      var step = { rec: c.rec, label: 'Show: +1 for the party', by: x.actor.seat };
      put(x.s.undo, rec.id, P.own(x.s.undo, rec.id).concat([step]).slice(-CAPS.undo));
      x.s.crawlers[i] = { rec: rec, ver: x.s.version, owner: c.owner };
      x.changed.push(rec.id);
    });
  }
  // Typed damage dice (B8): counts and ranges checked by DCCPlay.damage against the weapon's dice
  function damageTyped(x, op) {
    var t = op.typed;
    check(t && typeof t === 'object' && ints(t.base) && ints(t.rank));
    var i = entryIndex(x, op.logId),
      e = x.L[i];
    // An act's roll (W2-B) was applied to the fight at once: its damage is never typed again
    check(e.roll && e.roll.attack && P.isHit(e.degree) && !e.roll.untrained && !e.applied);
    lastCheck(x, i);
    writeDamage(x, i, { base: t.base.slice(), rank: t.rank.slice() });
    check(x.result.damage);
  }
  // AI Favor reroll (B9-AC1): once per check, not on a natural 1, costs 1 AI Favor; Adv/Dis rerolls both dice
  function reroll(x, op) {
    var i = entryIndex(x, op.logId),
      e = x.L[i];
    check(e.roll && !e.reroll && !e.applied && e.kept !== 1 && x.r.state.aiFavor >= 1);
    lastCheck(x, i);
    if (dying(x.r)) fail('dying');
    var typed = d20Typed(op.typed),
      fx = FX.forcesDis(effectsOf(x.r), !!e.roll.attack);
    // The roll's own mode, plus Disadvantage from debuffs on the crawler now (P1-AC3)
    var d = rules(function () {
      return P.d20({ adv: e.mode === 'adv', dis: e.mode === 'dis' || fx.length > 0, rng: x.rng, typed: typed });
    });
    var total = d.kept + (e.total - e.kept);
    x.r.state.aiFavor--;
    x.label = 'AI Favor reroll';
    var g = autoDegree(d.kept, total, e.roll.target);
    updEntry(x, i, {
      first: e.dice,
      firstKept: e.kept,
      dice: d.dice,
      kept: d.kept,
      total: total,
      reroll: true,
      typed: e.typed || !!typed,
      degree: g,
      mode: d.mode,
    });
    if (fx.length) x.L[i].fx = fx;
    endFx(x, e.roll.attack ? 'rollAttack' : 'roll');
    dropDamage(x, e.id);
    x.result.logId = e.id;
  }

  // ---------------------------------------------------------------- taking damage (B3, B13)
  // [04 §1]: DR (this hit's, or the crawler's), then resist / vulnerable / immune, then whole slots. While Dying, any
  // damage that gets through lowers the countdown by 1 (B3-AC4).
  function hurt(x, amount, mode, dr) {
    var r = x.r,
      a = P.applyDamage({
        amount: amount,
        dr: dr === undefined ? r.state.dr : dr,
        slotValue: P.derive(r).slotValue,
        mode: mode,
      });
    if (!dying(r)) x.r = P.takeSlots(r, a.slots, x.now);
    else if (a.afterMode > 0) x.r = P.takeSlots(r, Math.max(1, a.slots), x.now);
    slotEvents(x, r.state.slotsLost);
    x.label = 'Take ' + plural(a.slots, 'slot') + ' (' + amount + ')';
    x.result.slots = a.slots;
    x.result.working = a.working;
  }
  function damageFields(op) {
    check(isInt(op.amount, 0, 9999) && oneOf(op.mode, MODES) && (op.dr === undefined || isInt(op.dr, 0, 99)));
  }
  function damage(x, op) {
    damageFields(op);
    hurt(x, op.amount, op.mode, op.dr);
  }
  // Evade outcome (B13-AC2..AC4), applied before DR (GM ruling). The damage sheet's Evade chips send it without logId.
  function evadeResult(x, op) {
    damageFields(op);
    check(oneOf(op.degree, DEGREE_IDS) && flag(op.area));
    // A named Evade roll binds the outcome: an Evade entry, used once, the degree agreeing with its natural die and
    // with a degree already called (lead decision, review-F2 (2)); without logId the chips apply an outcome as given
    if (op.logId !== undefined) {
      var i = entryIndex(x, op.logId),
        le = x.L[i];
      check(le.roll && le.roll.kind === 'evade' && !le.applied && natOk(le, op.degree));
      check(!le.degree || le.degree === op.degree);
      updEntry(x, i, { degree: op.degree, applied: true });
    }
    var e = P.evadeDamage({ degree: op.degree, amount: op.amount, floor: x.r.state.floor, area: !!op.area });
    x.result.avoided = e.avoided;
    if (!e.avoided) hurt(x, e.amount, op.mode, op.dr);
    if (e.injury) x.r = P.addReminder(x.r, e.injury, false, x.now);
    if (e.advantageNext) {
      x.r = P.addReminder(x.r, ADV_NOTE, false, x.now);
      x.result.advantageNext = true;
    }
    if (e.avoided) x.label = 'Evade: Advantage reminder';
  }

  // ---------------------------------------------------------------- heal, rest, dying, rounds (B3-AC4, B4, B9, B20-AC2)
  function heal(x, op) {
    check(isInt(op.slots, 1, 10));
    var was = x.r.state.slotsLost;
    if (!tainted(x)) x.r = P.heal(x.r, op.slots, x.now);
    slotEvents(x, was);
    x.label = 'Heal ' + op.slots;
  }
  function restoreMana(x, op) {
    check(op.amount === 'full' || isInt(op.amount, 1, 999));
    x.r = P.restoreMana(x.r, op.amount, x.now);
    x.label = op.amount === 'full' ? 'Restore mana to full' : 'Restore ' + op.amount + ' mana';
  }
  function rest(x, op) {
    check(typeof op.kind === 'string' && HAS.call(RESTS, op.kind));
    var s = x.r.state,
      taint = tainted(x);
    x.r = P.rest(x.r, op.kind, x.now);
    // The Taint: mana and the injuries a rest ends still go, but no slot comes back and Dying stays (P1-AC5)
    if (taint) Object.assign(x.r.state, { slotsLost: s.slotsLost, dying: s.dying, dead: s.dead });
    slotEvents(x, s.slotsLost);
    endFx(x, 'rest');
    x.label = RESTS[op.kind];
  }
  function dyingTick(x) {
    check(x.r.state.dying !== null);
    x.r = P.tickDying(x.r, x.now);
    x.label = 'Clean Up tick';
  }
  function round(x, op) {
    var a = op.action,
      s = x.r.state;
    check(typeof a === 'string' && HAS.call(ROUND, a));
    x.label = ROUND[a];
    if (a === 'combatOff') {
      s.inCombat = false;
      endFx(x, 'combat');
    } else if (a === 'extraAction') {
      // One extra non-attack action per round for 1 AI Favor (B9-AC3)
      if (dying(x.r)) fail('dying');
      check(s.aiFavor >= 1 && !s.extraBought);
      s.aiFavor--;
      s.actions++;
      s.extraBought = true;
    } else {
      if (a === 'combatOn') s.inCombat = true;
      s.actions = 2;
      s.extraBought = false;
      s.evaded = false;
    }
  }
  // AI Favor is awarded only by the GM (doc 12, lead decision review-F2 (1)): any raise by anyone else is forbidden
  function favorRaise(x, was, v) {
    if (v > was && x.actor.role !== 'gm') fail('forbidden');
  }
  // AI Favor and Popularity by hand (B19-AC1, B20-AC4): never below 0 (doc 12)
  function adjust(x, op) {
    var f = op.field,
      s = x.r.state;
    check(oneOf(f, ['aiFavor', 'popularity']) && (op.delta === 1 || op.delta === -1));
    var v = s[f] + op.delta;
    check(v >= 0 && v <= (f === 'aiFavor' ? 999 : 999999));
    if (f === 'aiFavor') favorRaise(x, s.aiFavor, v);
    x.label = (f === 'aiFavor' ? 'AI Favor ' : 'Popularity ') + s[f] + ' → ' + v;
    s[f] = v;
  }

  // A skill's highest rank: 15, or its own cap (Heal 1) whatever the letter case (review-F2 L8)
  function maxRank(n) {
    var low = String(n).toLowerCase(),
      k = Object.keys(MAX_RANK).filter(function (m) {
        return m.toLowerCase() === low;
      })[0];
    return k ? MAX_RANK[k] : 15;
  }
  // ---------------------------------------------------------------- manual edits (B15, B20-AC1), a closed list of fields
  function numEdit(key, lo, hi, name) {
    return function (x, v) {
      check(isInt(v, lo, hi));
      var was = x.r.state[key];
      x.r.state[key] = v;
      return name + ' ' + was + ' → ' + v;
    };
  }
  function textEdit(key, cap, name) {
    return function (x, v) {
      check(typeof v === 'string' && v.trim().length <= cap && (key !== 'name' || (v.trim() && !gmName(v))));
      x.r.identity[key] = v.trim();
      return name;
    };
  }
  function bgEdit(group, labels) {
    return function (x, v, k) {
      var label = P.own(labels, k);
      check(label && typeof v === 'string' && v.trim().length <= 400);
      x.r.identity[group][k] = v.trim();
      return label;
    };
  }
  function statEdit(which) {
    return function (x, v, t) {
      check(R.STATS.indexOf(t) >= 0 && isInt(v, 0, 999));
      var s = x.r.stats[t],
        was = s[which];
      // Changing the unenhanced score moves the enhanced one by the same amount (TRACKER-UI decision)
      if (which === 'base') s.enh = Math.max(0, Math.min(999, s.enh + (v - s.base)));
      s[which] = v;
      x.r.state.mana = Math.min(x.r.state.mana, x.r.stats.INT.enh);
      return t + (which === 'base' ? ' unenhanced ' : ' enhanced ') + was + ' → ' + v;
    };
  }
  function skillEdit(x, n) {
    var sk = findSkill(x.r, n);
    if (!sk) fail('not_found');
    return sk;
  }
  var EDITS = {
    // Levels are raised only by the GM (lead decision, review-K1 (3)), as for AI Favor
    level: function (x, v) {
      check(isInt(v, 1, 99));
      if (v > x.r.state.level && x.actor.role !== 'gm') fail('forbidden');
      return numEdit('level', 1, 99, 'Level')(x, v);
    },
    floor: numEdit('floor', 1, 99, 'Floor'),
    dr: numEdit('dr', 0, 999, 'DR'),
    evadeBuff: numEdit('evadeBuff', -99, 99, 'Evade buffs'),
    aiFavor: function (x, v) {
      check(isInt(v, 0, 999));
      favorRaise(x, x.r.state.aiFavor, v);
      return numEdit('aiFavor', 0, 999, 'AI Favor')(x, v);
    },
    popularity: numEdit('popularity', 0, 999999, 'Popularity'),
    mana: function (x, v) {
      return numEdit('mana', 0, x.r.stats.INT.enh, 'Mana')(x, v);
    },
    // Health in slots lost (0..10): 10 starts Dying, less ends it (DCCPlay.setSlots)
    slotsLost: function (x, v) {
      check(isInt(v, 0, 10));
      var lost = x.r.state.slotsLost,
        was = 10 - lost;
      x.r = P.setSlots(x.r, 10 - v, x.now);
      slotEvents(x, lost);
      return 'Health ' + was + ' → ' + (10 - v) + ' slots';
    },
    standing: function (x, v) {
      check(isInt(v, -99, 99));
      x.r.state.standing.v = v;
      return 'Standing modifier';
    },
    standingNote: function (x, v) {
      check(typeof v === 'string' && v.length <= 120);
      x.r.state.standing.note = v;
      return 'Standing note';
    },
    name: textEdit('name', 40, 'Name'),
    no: textEdit('no', 40, 'Crawler number'),
    species: textEdit('species', 40, 'Species'),
    pronouns: textEdit('pronouns', 40, 'Pronouns'),
    // ZD4: the Background section of the Sheet (identity.baggage and identity.gear), plain text up to 400 characters
    'baggage:': bgEdit('baggage', { trauma: 'Past trauma', looseEnds: 'Loose ends', regrets: 'Regrets' }),
    'gear:': bgEdit('gear', { clothing: 'Clothing', pocket: 'Pocket items', odd: 'Odd item' }),
    'statBase:': statEdit('base'),
    'statEnh:': statEdit('enh'),
    'skillRank:': function (x, v, n) {
      var sk = skillEdit(x, n);
      check(isInt(v, 0, maxRank(n)));
      var was = sk.rk;
      sk.rk = v;
      return n + ' rank ' + was + ' → ' + v;
    },
    'skillTick:': function (x, v, n) {
      var sk = skillEdit(x, n);
      check(typeof v === 'boolean' && sk.kind !== 'Passive' && n !== 'Heal');
      sk.tick = v;
      return n + ' tick';
    },
  };
  function edit(x, op) {
    var f = String(op.field),
      cut = f.indexOf(':');
    var fn = P.own(EDITS, cut < 0 ? f : f.slice(0, cut + 1));
    check(fn);
    x.label = fn(x, op.value, f.slice(cut + 1));
  }
  // Add a skill (B15-AC2): a book skill or spell takes its book stat and kind; an own skill takes the stat given
  function skillAdd(x, op) {
    check(typeof op.name === 'string');
    var raw = op.name.trim(),
      low = raw.toLowerCase();
    var find = function (list) {
      return list.filter(function (k) {
        return k.toLowerCase() === low;
      })[0];
    };
    var bookN = find(R.SKILL_NAMES),
      spellN = find(R.SPELL_NAMES),
      n = bookN || spellN || raw;
    check(raw && raw.length <= 60 && BAD_KEYS.indexOf(n) < 0 && !hasSkill(x.r, n));
    check(oneOf(op.stat, R.STATS.concat(['?'])) && isInt(op.rank, 0, maxRank(n)));
    if (x.r.skills.length >= P.LIMITS.skills) fail('cap');
    var b = bookN ? P.own(R.SKILLS, bookN) : spellN ? ['INT', 'Spell', 'Evade'] : [op.stat, 'Utility', 'GM decides'];
    x.r.skills.push({
      n: n,
      rk: op.rank,
      st: b[0],
      kind: b[1],
      ck: b[2],
      tick: false,
      src: 'Added in tracker',
      bk: bookN || spellN ? 1 : 0,
    });
    x.r.state.untried = x.r.state.untried.filter(function (u) {
      return u.toLowerCase() !== n.toLowerCase();
    });
    x.label = 'Add ' + n + ' at Rank ' + op.rank;
  }
  function skillRemove(x, op) {
    var sk = skillEdit(x, op.name);
    x.r.skills = x.r.skills.filter(function (s) {
      return s !== sk;
    });
    delete x.r.attacks[sk.n];
    releaseAttack(x.r, sk.n);
    // A Spell skill on the Hotlist leaves it with the skill (SPEC K: a Hotlist spell is a Spell skill on the sheet)
    if (x.r.kit) {
      x.r.kit.spells = x.r.kit.spells.filter(function (n) {
        return n !== sk.n;
      });
    }
    x.label = 'Remove ' + sk.n;
  }
  // Reminders (B18, B14-AC2): notes once per text, injuries with their penalty (DCCPlay.addReminder)
  function reminderAdd(x, op) {
    check(typeof op.text === 'string');
    var t = op.text.trim();
    check(t && t.length <= 120 && flag(op.on));
    x.r = P.addReminder(x.r, t, !!op.on, x.now);
    x.label = 'Reminder: ' + t;
  }
  function reminderAt(x, op) {
    check(Number.isInteger(op.index));
    var it = x.r.state.reminders[op.index];
    if (!it) fail('not_found');
    return it;
  }
  function reminderToggle(x, op) {
    var it = reminderAt(x, op);
    check(typeof op.on === 'boolean' && it.pen);
    it.on = op.on;
    x.label = (op.on ? 'Start ' : 'Pause ') + it.t;
  }
  function reminderClear(x, op) {
    var it = reminderAt(x, op);
    x.r.state.reminders.splice(op.index, 1);
    x.label = 'Clear ' + it.t;
  }
  // A weapon whose damage the GM sets (B16-AC2): die, damage stat and range
  function customWeapon(x, op) {
    var n = op.name;
    check(typeof n === 'string' && BAD_KEYS.indexOf(n) < 0);
    check(
      oneOf(op.die, [''].concat(P.DICE_CHOICES)) &&
        oneOf(op.stat, [''].concat(R.STATS)) &&
        oneOf(op.range, ['Melee', 'Ranged']),
    );
    var sk = skillEdit(x, n),
      info = P.attackInfo(x.r, sk);
    check(info && info.kind === 'custom');
    var e = { die: op.die, stat: op.stat };
    if (op.range === 'Ranged') e.range = 'Ranged';
    x.r.attacks[n] = e;
    releaseAttack(x.r, sk.n);
    x.label = n + ' damage';
  }
  // An equipped weapon that set skill n's custom weapon no longer does once the skill is removed or given another
  // custom weapon: unequipping it then leaves the skill alone (lead decision, review-K1 (6))
  function releaseAttack(r, n) {
    (r.kit ? r.kit.items : []).forEach(function (e) {
      if (e.applied && e.applied.attack && e.applied.attack.skill === n) e.applied.attack = null;
    });
  }
  // Undo (B3-AC5, F2-AC5): the last change to this crawler; a player only its own seat's last change
  function undo(x) {
    var stack = P.own(x.s.undo, x.cid),
      top = stack[stack.length - 1];
    check(top);
    if (x.actor.role !== 'gm') {
      // No rerolling the server's dice by undoing them (lead decision, review-K1 (4))
      check(!top.dice);
      if (top.by !== x.actor.seat) fail('forbidden');
      // A player can't win back AI Favor spent (a reroll, an extra action) by undoing it (lead decision, review-F2 (1))
      check(top.rec.state.aiFavor <= x.r.state.aiFavor);
    }
    x.r = clone(top.rec);
    x.undoing = true;
    x.result.undone = top.label;
    if (top.log) restoreLog(x, top.log);
    if (top.pair && typeof top.pair.itemId === 'string') undoGift(x, top.pair);
    if (top.act) undoAct(x, top.act);
  }
  // Undoing a gift (lead decision, review-K1 (5)): take qty of itemId back out of the receiver's kit, with ver and no
  // undo step; `stale` when it no longer holds that many. A removed receiver is skipped. A pair without an itemId
  // (from before that decision) reverts only this crawler.
  function undoGift(x, pair) {
    if (findIndex(x.s, pair.cid) < 0) return;
    var y = openOther(x, pair.cid);
    if (!kitMod().takeBack(y.r, pair.itemId, pair.qty)) fail('stale');
    y.noUndo = true;
    closeCrawler(y);
  }
  // Put back the log entries an undone step changed: checks first (their damage as it is now goes), then the damage
  // entries they had. Entries since trimmed from the 50-entry log stay gone.
  function restoreLog(x, saved) {
    var at = function (id) {
      return x.L.map(function (e) {
        return e.id;
      }).indexOf(id);
    };
    saved.forEach(function (old) {
      if (old.kind === 'damage') return;
      var i = at(old.id);
      if (i < 0) return;
      x.L[i] = clone(old);
      x.log.push(x.L[i]);
      x.logged = true;
      dropDamage(x, old.id);
    });
    saved.forEach(function (old) {
      if (old.kind !== 'damage') return;
      var p = at(old.of);
      if (p < 0) return;
      var e = clone(old);
      x.L.splice(p + 1, 0, e);
      x.log.push(e);
      x.logged = true;
      x.result.dropped = (x.result.dropped || []).filter(function (d) {
        return d !== e.id;
      });
    });
  }

  // ---------------------------------------------------------------- debuffs, Clean Up, Popularity (workstream P)
  // Add a debuff (P1-AC1): Fatigued and the injuries are stage 1 reminders with their penalty on; Sepsis adds Staggered
  function effectAdd(x, op) {
    var c = FX.find(op.effect);
    if (c && c.reminder) {
      check(op.rounds === undefined && op.text === undefined);
      x.r = P.addReminder(x.r, c.name, true, x.now);
      x.label = 'Debuff: ' + c.name;
      return;
    }
    var list = FX.add(effectsOf(x.r), op.effect, { rounds: op.rounds, text: op.text });
    if (c && c.also) list = FX.add(list, c.also, {});
    setEffects(x, list);
    x.label = 'Debuff: ' + (c ? c.name : op.text.trim());
  }
  function effectRemove(x, op) {
    var list = effectsOf(x.r),
      out = FX.remove(list, op.index),
      e = list[op.index];
    setEffects(x, out);
    x.label = 'Remove ' + (e.text || FX.find(e.id).name);
  }
  // Saved from the brink (doc 04; P1-AC4): a free CON stat check, d20 + CON mod against 10 + Floor, app dice
  function brink(x) {
    var d = P.d20({ rng: x.rng }),
      total = d.kept + P.derive(x.r).mods.CON,
      target = 10 + x.r.state.floor;
    return { dice: d.dice, total: total, target: target, saved: d.kept === 20 || (d.kept !== 1 && total >= target) };
  }
  // One debuff hit in Clean Up: damage that ignores DR (mode normal, the type only shown), or the Dying countdown
  function fxHit(x, h, list) {
    var r = x.r,
      e = {
        who: r.identity.name,
        what: h.name + ' damage',
        kind: 'effect',
        mode: '',
        dice: h.rolls,
        kept: null,
        first: null,
        firstKept: null,
        terms: h.die.replace(/^1d/, 'd') + ' [' + h.rolls.join(', ') + '] + ' + h.floor * h.stacks + ' Floor',
        total: h.total,
        degree: '',
        typed: false,
        reroll: false,
        mod: 0,
        slots: 0,
      };
    if (h.type) e.type = h.type;
    var a = P.applyDamage({ amount: h.total, dr: 0, slotValue: P.derive(r).slotValue, mode: 'normal' });
    if (!dying(r) && a.slots > 0 && r.state.slotsLost + a.slots >= 10) {
      e.brink = brink(x);
      if (e.brink.saved) {
        list = list.filter(function (f) {
          return f.id !== h.id;
        });
        x.result.saved = (x.result.saved || []).concat([h.name]);
      }
    }
    if (!e.brink || !e.brink.saved) {
      x.r = P.takeSlots(r, dying(r) ? 1 : a.slots, x.now);
      e.slots = x.r.state.slotsLost - r.state.slotsLost;
    }
    addEntry(x, e);
    x.result.hits.push({
      name: h.name,
      total: h.total,
      slots: e.slots,
      saved: !!e.brink && e.brink.saved,
      slotsNow: 10 - x.r.state.slotsLost,
    });
    return list;
  }
  // Clean Up for one crawler (P1-AC4), on a crawler already opened (the combat module calls it per crawler too):
  // Dying −1, then each debuff hit, then the timers, then in combat a new round's actions. One undo step.
  function cleanUp(x) {
    var was = x.r.state.slotsLost,
      t = FX.tick(effectsOf(x.r), { floor: x.r.state.floor, rng: x.rng }),
      list = t.list;
    x.label = 'Clean Up';
    x.result.hits = [];
    x.r = P.tickDying(x.r, x.now);
    t.hits.forEach(function (h) {
      list = fxHit(x, h, list);
    });
    setEffects(x, list);
    x.result.ended = (x.result.ended || []).concat(t.ended);
    slotEvents(x, was);
    var s = x.r.state;
    if (s.inCombat) Object.assign(s, { actions: 2, extraBought: false, evaded: false });
  }
  // Popularity awards and losses (doc 11; P5): the GM only, checked here as well as by authorize
  function gmOnly(x) {
    if (x.actor.role !== 'gm') fail('forbidden');
  }
  function popEntry(x, what, was, note) {
    var e = {
      who: x.r.identity.name,
      what: what,
      kind: 'pop',
      mode: '',
      dice: [],
      kept: null,
      first: null,
      firstKept: null,
      terms: 'Popularity ' + was + ' → ' + x.r.state.popularity,
      total: x.r.state.popularity,
      degree: '',
      typed: false,
      reroll: false,
      mod: 0,
      delta: x.r.state.popularity - was,
    };
    if (note) e.note = note;
    addEntry(x, e);
    x.label = what;
  }
  function popAward(x, op) {
    gmOnly(x);
    var a = FX.AWARDS.filter(function (w) {
        return w.id === op.reason;
      })[0],
      p = popOf(x.r),
      cha = x.r.stats.CHA.enh;
    check(a && (op.note === undefined || (typeof op.note === 'string' && op.note.length <= 60)));
    check(!a.once || p.awards.indexOf(a.id) < 0);
    check(!a.needs || cha >= a.needs.min);
    if (a.once) p.awards.push(a.id);
    setPop(x, p);
    popEntry(x, 'Popularity +1: ' + a.short, bumpPop(x, 1), op.note ? op.note.trim() : '');
  }
  function popLoss(x, op) {
    gmOnly(x);
    var r = op.reasons,
      p = popOf(x.r),
      cha = x.r.stats.CHA.enh,
      ids = FX.LOSSES.map(function (l) {
        return l.id;
      });
    check(Array.isArray(r) && r.length >= 1);
    var picked = r.map(function (id, n) {
      check(oneOf(id, ids) && r.indexOf(id) === n && p.losses.indexOf(id) < 0);
      var l = FX.LOSSES[ids.indexOf(id)];
      check(!l.needs || cha <= l.needs.max);
      return l;
    });
    p.losses = p.losses.concat(r);
    setPop(x, p);
    var what = picked.map(function (l) {
      return l.short;
    });
    popEntry(x, 'Popularity ' + MINUS + r.length + ': ' + what.join(', '), bumpPop(x, -r.length));
  }

  // ---------------------------------------------------------------- party ops (checked on meaning, no base)
  function readCode(x, code, id) {
    var t = code.trim(),
      rec = rules(function () {
        if (t.indexOf('DCT1.') === 0) return P.importExport(code);
        check(t.indexOf('DCC5.') === 0);
        return P.fromCode(code, { now: x.now, id: id });
      });
    check(!gmName(rec.identity.name));
    rec.id = id;
    rec.owner = '';
    rec.updated = { at: x.iso, by: x.by };
    rec.sample = false; // ZC4-AC1: an imported crawler is never a sample, whatever its code or number says
    return rec;
  }
  // Import (B1): 1 to 4 DCC5. or DCT1. codes, all or nothing, at most 12 crawlers. `replace` (this-device mode's
  // "Replace" answer, B1-AC4) puts one code over an existing crawler, keeping its id, as an undoable change.
  function importOp(x, op) {
    var codes = op.codes,
      list = x.s.crawlers;
    check(Array.isArray(codes) && codes.length >= 1 && codes.length <= CAPS.codes);
    check(
      codes.every(function (c) {
        return typeof c === 'string';
      }),
    );
    if (op.replace !== undefined) return replaceCrawler(x, op);
    if (list.length + codes.length > CAPS.crawlers) fail('cap');
    var base = 'c' + x.now.toString(36) + x.s.version.toString(36);
    var recs = codes.map(function (code, n) {
      return readCode(x, code, base + 'n' + n);
    });
    x.result.ids = [];
    recs.forEach(function (r) {
      list.push({ rec: r, ver: x.s.version, owner: '' });
      put(x.s.logs, r.id, []);
      put(x.s.undo, r.id, []);
      x.changed.push(r.id);
      x.result.ids.push(r.id);
    });
  }
  // One code over an existing crawler, keeping its id, owner and log; the old record is an undo step
  function replaceCrawler(x, op) {
    var at = findIndex(x.s, op.replace);
    if (at < 0) fail('not_found');
    check(op.codes.length === 1);
    var old = x.s.crawlers[at],
      rec = readCode(x, op.codes[0], old.rec.id);
    pushUndo(x, old.rec, 'Replace from code');
    x.s.crawlers[at] = { rec: rec, ver: x.s.version, owner: old.owner };
    x.changed.push(rec.id);
    x.result.ids = [rec.id];
  }
  function partyIndex(x, op) {
    var i = findIndex(x.s, op.cid);
    if (i < 0) fail('not_found');
    return i;
  }
  function setOwner(x, i, owner) {
    var c = x.s.crawlers[i];
    x.s.crawlers[i] = { rec: c.rec, ver: x.s.version, owner: owner };
    x.changed.push(c.rec.id);
  }
  function remove(x, op) {
    var c = x.s.crawlers.splice(partyIndex(x, op), 1)[0];
    delete x.s.logs[c.rec.id];
    delete x.s.undo[c.rec.id];
    x.result.removed = [c.rec.id];
  }
  function release(x, op) {
    setOwner(x, partyIndex(x, op), '');
  }
  function claim(x, op) {
    var i = partyIndex(x, op);
    if (x.s.crawlers[i].owner) fail('taken');
    // A seat holds at most one crawler (lead decision, review-F2 (4))
    if (
      x.s.crawlers.some(function (c) {
        return c.owner === x.actor.seat;
      })
    )
      fail('taken');
    setOwner(x, i, x.actor.seat);
  }
  function rename(x, op) {
    check(typeof op.name === 'string');
    var n = op.name.trim();
    check(n && n.length <= 40);
    x.s.name = n;
  }

  // The party Floor (SPEC H8-AC1, GM only, checked here as well as by authorize): every crawler's state.floor in one
  // op, one log entry per crawler (kind 'edit', field 'floor', was and value) and one undo step on each crawler that
  // moved (per crawler, not one party-wide undo). A crawler already on that Floor gets no log entry and no undo step
  // and keeps its record and ver.
  function floorSet(x, op) {
    gmOnly(x);
    var v = op.floor;
    check(isInt(v, 1, 99));
    x.result.floor = v;
    x.s.crawlers.slice().forEach(function (c) {
      // A crawler already on that floor gets no log entry and no undo step (lead decision, H8)
      if (c.rec.state.floor === v) return;
      var y = openOther(x, c.rec.id),
        was = y.r.state.floor;
      y.r.state.floor = v;
      y.label = 'Floor ' + was + ' → ' + v;
      addEntry(y, {
        who: y.r.identity.name,
        what: 'Floor',
        kind: 'edit',
        field: 'floor',
        was: was,
        value: v,
        mode: '',
        dice: [],
        kept: null,
        first: null,
        firstKept: null,
        terms: 'Floor ' + was + ' → ' + v,
        total: v,
        degree: '',
        typed: false,
        reroll: false,
        mod: 0,
      });
      closeCrawler(y);
    });
    // Spec GC: a new floor starts its own clock (collapse timer)
    if (x.s.clock && x.s.clock.floor !== v) x.s.clock = clockMod().newFloor(x.s.clock, v);
  }

  var CRAWLER = {
    roll: roll,
    degree: degree,
    damageTyped: damageTyped,
    reroll: reroll,
    evadeResult: evadeResult,
    damage: damage,
    heal: heal,
    restoreMana: restoreMana,
    rest: rest,
    dyingTick: dyingTick,
    round: round,
    adjust: adjust,
    edit: edit,
    skillAdd: skillAdd,
    skillRemove: skillRemove,
    reminderAdd: reminderAdd,
    reminderToggle: reminderToggle,
    reminderClear: reminderClear,
    customWeapon: customWeapon,
    undo: undo,
    effectAdd: effectAdd,
    effectRemove: effectRemove,
    cleanUp: cleanUp,
    popAward: popAward,
    popLoss: popLoss,
  };
  // ---------------------------------------------------------------- gear, advancement and loot (SPEC K)
  // Another crawler changed by the same op (itemGive's receiver, levelUp's crawlers): no base check, its own undo
  // step, ver and log through closeCrawler, like the crawler an op names.
  function openOther(x, cid) {
    var i = findIndex(x.s, cid);
    if (i < 0) fail('not_found');
    var y = Object.assign({}, x, {
      prev: [],
      logged: false,
      undoing: false,
      pair: undefined,
      dice: false,
      noUndo: false,
    });
    y.i = i;
    y.c = x.s.crawlers[i];
    y.cid = cid;
    y.r = clone(y.c.rec);
    y.L = P.own(x.s.logs, cid).slice();
    y.label = '';
    return y;
  }
  var KIT_HELPERS = { addEntry: addEntry, open: openOther, close: closeCrawler, maxRank: maxRank };
  function kitMod() {
    return typeof DCCKit !== 'undefined' ? DCCKit : require('./kit.js');
  }
  function kit(x, op) {
    kitMod().apply(x, op, KIT_HELPERS);
  }
  [
    'itemAdd',
    'itemEdit',
    'itemRemove',
    'itemGive',
    'equip',
    'stow',
    'hotSpell',
    'itemUse',
    'wealth',
    'advance',
    'lootRoll',
    'junkPull',
    'levelSpend',
  ].forEach(function (t) {
    CRAWLER[t] = kit;
  });
  CRAWLER.act = act;
  var PARTY = {
    import: importOp,
    remove: remove,
    release: release,
    claim: claim,
    rename: rename,
    levelUp: kit,
    floorSet: floorSet,
  };

  // ---------------------------------------------------------------- the game clock (spec GC): DCCClock
  function clockMod() {
    return typeof DCCClock !== 'undefined' ? DCCClock : require('./clock.js');
  }
  // A clock log entry (rests, and the 2-hour levels), shaped as the kit's entries: no total, no degree
  function clockEntry(who, what, kind, extra) {
    return Object.assign(
      {
        who: who,
        what: what,
        kind: kind,
        mode: '',
        dice: [],
        kept: null,
        first: null,
        firstKept: null,
        terms: '',
        total: null,
        degree: '',
        typed: false,
        reroll: false,
        mod: 0,
      },
      extra,
    );
  }
  var CLOCK_HELPERS = {
    open: openOther,
    close: closeCrawler,
    addEntry: addEntry,
    entry: clockEntry,
    // A rest the clock ends (or an instant one): the same as the rest op, injuries, The Taint and debuffs included
    rest: function (y, kind) {
      rest(y, { kind: kind });
    },
  };
  function clockOp(x, op) {
    clockMod().apply(x, op, CLOCK_HELPERS);
  }
  CRAWLER.restStart = clockOp;
  CRAWLER.restStop = clockOp;
  PARTY.clockMove = clockOp;
  PARTY.clockFlash = clockOp;
  PARTY.clockDays = clockOp;

  // ---------------------------------------------------------------- the fight (spec M, M1): DCCCombat and its effects
  var FIGHT_OPS = OPS.slice(OPS.indexOf('fightStart'));
  // Looked up when used: in dcc-rules.js DCCCombat is defined after this module
  function combat() {
    return typeof DCCCombat !== 'undefined' ? DCCCombat : require('../combat/combat.js');
  }
  // One crawler effect of a fight op, as a normal crawler change (ver, undo step, changed); no base check
  function crawlerEffect(x, cid, action) {
    var i = findIndex(x.s, cid);
    if (i < 0) return;
    openCrawler(x, { cid: cid, base: x.s.crawlers[i].ver });
    x.prev = [];
    x.logged = false;
    if (action !== 'cleanUp') round(x, { action: action });
    else if (!x.r.state.inCombat) return;
    else if (CRAWLER.cleanUp) CRAWLER.cleanUp(x, { type: 'cleanUp', cid: cid });
    else {
      round(x, { action: 'newRound' });
      if (x.r.state.dying !== null) dyingTick(x);
      x.label = 'Clean Up';
    }
    closeCrawler(x);
  }
  // Fight ops are the GM's alone; the fight's own result, then each crawler effect in crawler order
  function fightOp(x, op) {
    if (x.actor.role !== 'gm') fail('forbidden');
    var ids = x.s.crawlers.map(function (c) {
      return c.rec.id;
    });
    var logs = x.s.logs;
    var out = combat().apply(x.s.fight === undefined ? null : x.s.fight, op, {
      rng: x.rng,
      now: function () {
        return x.now;
      },
      partySize: Math.max(1, ids.length),
      crawlerIds: ids,
      damageEntry: function (cid, logId) {
        var e = P.own(logs, cid);
        var hit = (Array.isArray(e) ? e : []).filter(function (l) {
          return l.id === logId;
        })[0];
        return hit ? clone(hit) : null;
      },
    });
    x.s.fight = out.fight;
    out.crawlers.forEach(function (c) {
      crawlerEffect(x, c.cid, c.action);
    });
    x.result = out.result;
    x.fightLog = out.log;
  }

  // ---------------------------------------------------------------- act: one op for acting on targets (spec W2-B)
  // Decisions (1)-(7) of spec W2: applied at once; to hit as the Roll tab (d20 + rank + stat mod + standing, debuffs'
  // Disadvantage) against the first mob picked, whose Evade only the server knows; damage once, through
  // DCCCombat.act (DCCLibrary.damageMob, as mobDamage); heals by health amount; costs as the rules state. A player's
  // result and every log entry carry no mob Evade, DR or slot numbers (W2-B AC2): bands only. The GM's result adds
  // them. The act's undo step is marked as the server's dice, so no player undoes it (decision (6)); the GM fixes
  // mistakes with the fight tools.
  var ACT_WHAT = ['attack', 'cast', 'item'];
  function libMod() {
    return typeof DCCLibrary !== 'undefined' ? DCCLibrary : require('../library/library.js');
  }
  function targetsOf(op) {
    var t = op.targets;
    check(Array.isArray(t) && t.length >= 1 && t.length <= 12);
    var keys = t.map(function (g) {
      check(g && typeof g === 'object' && !Array.isArray(g));
      if (g.kind === 'mob') {
        check(typeof g.letter === 'string' && g.id === undefined);
        return 'mob:' + g.letter;
      }
      check(g.kind === 'crawler' && typeof g.id === 'string' && g.letter === undefined);
      return 'crawler:' + g.id;
    });
    check(
      keys.every(function (k, i) {
        return keys.indexOf(k) === i;
      }),
    );
    return t;
  }
  // The targets as found: mobs in the running fight and not down (decision (7): no fight, no enemy targets), crawlers
  // in the party
  function findTargets(x, list) {
    var fight = x.s.fight;
    return list.map(function (g) {
      if (g.kind === 'crawler') {
        var i = findIndex(x.s, g.id);
        if (i < 0) fail('not_found');
        return { kind: 'crawler', id: g.id, name: x.s.crawlers[i].rec.identity.name, self: g.id === x.cid };
      }
      if (!fight || !Array.isArray(fight.mobs)) fail('targets');
      var m = fight.mobs.filter(function (mb) {
        return mb.letter === g.letter;
      })[0];
      if (!m) fail('not_found');
      if (m.down) fail('targets');
      return { kind: 'mob', letter: m.letter, name: m.name, mob: m };
    });
  }
  function kinds(ts, k) {
    return ts.filter(function (t) {
      return t.kind === k;
    });
  }
  // The counts and groups a thing allows (decisions (3), (4)); anything else is refused `targets`
  function allow(ok) {
    if (!ok) fail('targets');
  }
  // Dice text (DCCLibrary dice) rolled with the server's dice; a Natural 20 doubles the dice count (decision (2))
  function rollText(x, text, crit) {
    var d = libMod().parseDice(text);
    check(d.ok);
    var n = d.count * (crit ? 2 : 1),
      rolls = [];
    for (var i = 0; i < n; i++) rolls.push(P.rollDie(d.die, x.rng));
    var sum = rolls.reduce(function (a, v) {
      return a + v;
    }, d.bonus);
    var die = n ? n + 'd' + d.die : '';
    var t = (die ? die.replace(/^1d/, 'd') + ' [' + rolls.join(', ') + ']' : '') + (d.bonus ? ' ' + sgs(d.bonus) : '');
    return { rolls: rolls, bonus: d.bonus, total: Math.max(0, sum), terms: t.trim() || String(d.bonus) };
  }
  function names(ts) {
    return ts
      .map(function (t) {
        return t.kind === 'mob' ? t.letter + ' ' + t.name : t.name;
      })
      .join(', ');
  }
  // The to-hit roll (decision (2)): one d20 against the first mob picked; degree from the margin
  function toHit(x, sj, against) {
    var d = P.derive(x.r),
      fx = FX.forcesDis(effectsOf(x.r), true);
    var chk = P.check({
      rank: sj.rank,
      statMod: sj.statMod,
      mod: 0,
      standing: d.standing,
      dis: fx.length > 0,
      untrained: !!sj.untrained,
      rng: x.rng,
    });
    return {
      chk: chk,
      fx: fx,
      degree: autoDegree(chk.roll.kept, chk.total, against),
      terms: termText(sj.terms, 0, d.standing),
    };
  }
  // The plan for an attack (weapon or unarmed skill): exactly one enemy; a Hotlist weapon for that skill goes into a
  // hand first, free (W2-B AC3)
  function planAttack(x, op, ts) {
    check(typeof op.name === 'string' && op.itemId === undefined);
    var sk = findSkill(x.r, op.name);
    if (!sk) fail('not_found');
    check(sk.kind === 'Attack');
    allow(ts.length === 1 && ts[0].kind === 'mob');
    var equipped = kitMod().readyWeapon(x, x.r, sk.n);
    var sj = subject(x.r, { kind: 'attack', name: sk.n });
    var sp = dmgSpec(x.r, { name: sk.n, untrained: sj.untrained });
    check(sp);
    var info = P.attackInfo(x.r, sk);
    return {
      title: sj.title,
      sj: sj,
      kind: 'attack',
      effect: 'damage',
      equipped: equipped,
      damage: function (g) {
        return P.damage(
          Object.assign({ crit: g === 'crit', amazing: g === 'amazing', floor: x.r.state.floor, rng: x.rng }, sp),
        );
      },
      sp: sp,
      type: info.dmgType || weaponType(x.r, sk.n),
    };
  }
  // The damage type a held weapon for skill n names, when the book gives none
  function weaponType(r, n) {
    var e = (r.kit ? r.kit.items : []).filter(function (i) {
      return /^held/.test(i.at) && i.item.weapon && i.item.weapon.skill.toLowerCase() === n.toLowerCase();
    })[0];
    return e ? e.item.weapon.type : '';
  }
  // The plan for a cast: on the Hotlist In combat; Heal is self only (decision (4)); an attack spell hits one or more
  // enemies (decision (3))
  function planCast(x, op, ts) {
    check(typeof op.name === 'string' && op.itemId === undefined);
    var sk = findSkill(x.r, op.name);
    if (!sk) fail('not_found');
    check(sk.kind === 'Spell');
    if (x.r.state.inCombat && (x.r.kit ? x.r.kit.spells : []).indexOf(sk.n) < 0) fail('not_hot');
    if (sk.n === 'Heal') {
      allow(ts.length === 1 && ts[0].kind === 'crawler' && ts[0].self);
      return { title: 'Heal', kind: 'spell', effect: 'heal', heal: true, mana: 1 };
    }
    allow(kinds(ts, 'crawler').length === 0);
    var sj = subject(x.r, { kind: 'spell', name: sk.n });
    var sp = dmgSpec(x.r, { name: sk.n });
    check(sp);
    return {
      title: sj.title,
      sj: sj,
      kind: 'spell',
      effect: 'damage',
      mana: sj.mana,
      damage: function (g) {
        return P.damage(
          Object.assign({ crit: g === 'crit', amazing: g === 'amazing', floor: x.r.state.floor, rng: x.rng }, sp),
        );
      },
      sp: sp,
      type: P.attackInfo(x.r, sk).dmgType,
    };
  }
  // The plan for an item with a `use` (W2-A): its own targets and area (decisions (3), (4)); damage never on a crawler,
  // mana never on a mob. A damaging item rolls to hit like an attack: d20 + DEX mod (a scroll: INT) + standing.
  function planItem(x, op, ts) {
    check(typeof op.itemId === 'string' && op.name === undefined);
    var e = (x.r.kit ? x.r.kit.items : []).filter(function (i) {
      return i.id === op.itemId;
    })[0];
    if (!e) fail('not_found');
    var u = e.item.use;
    check(u);
    var mobs = kinds(ts, 'mob').length,
      crs = kinds(ts, 'crawler');
    var group = {
      self:
        !mobs &&
        crs.every(function (t) {
          return t.self;
        }),
      allies: !mobs,
      enemies: !crs.length,
      any: true,
    }[u.effect === 'damage' && u.area ? 'any' : u.targets]; // W2-D AC3: an area blast hits friend or foe
    allow(group && (u.area ? true : ts.length === 1));
    // W2-D AC3: area damage hits friend or foe, but the one roll needs a mob to be made against
    allow(u.effect !== 'damage' || (u.area ? mobs > 0 : !crs.length));
    allow(u.effect !== 'mana' || !mobs);
    var fxc = u.effect === 'debuff' ? FX.find(u.debuff) : null;
    allow(!fxc || !fxc.reminder || !mobs);
    var plan = { title: e.item.name, kind: 'item', effect: u.effect, item: e.item, use: u };
    if (u.effect === 'damage') plan.sj = itemSubject(x.r, e.item);
    if (u.effect === 'damage') {
      plan.damage = function (g) {
        var r = rollText(x, u.dice, g === 'crit'),
          fl = g === 'amazing' ? x.r.state.floor : 0;
        return {
          total: r.total + fl,
          terms: r.terms + (fl ? ' + ' + fl + ' Floor' : ''),
          rolls: { base: r.rolls, rank: [] },
          floorAdded: fl,
        };
      };
      plan.type = u.damageType || '';
    }
    return plan;
  }
  // W2-D AC1, AC2 (GM 12 Dec 2026): a scroll casts at the rank written on it (d20 + use.rank + INT, rank 1 when
  // absent); any other damaging item is thrown: d20 + Throwing rank + Throwing's stat (STR), untrained without it
  function itemSubject(r, it) {
    if (it.kind === 'scroll') {
      var rk = isInt(it.use.rank, 1, 15) ? it.use.rank : 1,
        im = statMod(r, 'INT');
      return {
        title: it.name,
        rank: rk,
        statMod: im,
        terms: [
          [rk, 'scroll rank'],
          [im, 'INT'],
        ],
      };
    }
    var b = P.own(R.SKILLS, 'Throwing'),
      st = b ? b[0] : 'STR',
      sm = statMod(r, st),
      sk = findSkill(r, 'Throwing'),
      rank = sk ? sk.rk : 0;
    return {
      title: it.name + ' (Throwing' + (rank ? '' : ', untrained') + ')',
      untrained: !rank,
      tick: rank ? 'Throwing' : null,
      rank: rank,
      statMod: sm,
      terms: [
        [rank, 'Throwing'],
        [sm, st],
      ],
    };
  }
  // A crawler target's change: the actor's own record (x) or another crawler's (its own ver and log, no undo step,
  // like a gift's receiver)
  function onCrawler(x, t, fn) {
    if (t.self) return fn(x);
    var y = openOther(x, t.id);
    y.noUndo = true;
    var was = y.c.rec;
    var out = fn(y);
    y.label = 'Act by ' + x.r.identity.name + ': ' + y.label;
    closeCrawler(y);
    var now = x.s.crawlers[y.i];
    if (x.actStep && now.rec !== was) x.actStep.others.push({ cid: t.id, rec: was, ver: now.ver });
    return out;
  }
  function lastFightLog(f) {
    var L = f && Array.isArray(f.log) ? f.log : [];
    return L.length ? L[L.length - 1].id : null;
  }
  // Undoing an act (GM 12 Dec 2026): only while nothing it touched has changed since, else `stale`. The fight goes back
  // one undo step (the act's own, as fightUndo), the other crawlers to their records before it (new ver, no undo step)
  function undoAct(x, a) {
    if (a.fightLog) {
      if (lastFightLog(x.s.fight) !== a.fightLog) fail('undo_late');
      var fo = combat().apply(x.s.fight, { type: 'fightUndo' }, fightCtx(x));
      x.s.fight = fo.fight;
      x.fightLog = fo.log;
    }
    (Array.isArray(a.others) ? a.others : []).forEach(function (o) {
      var i = findIndex(x.s, o.cid);
      if (i < 0) return;
      if (x.s.crawlers[i].ver !== o.ver) fail('undo_late');
    });
    (Array.isArray(a.others) ? a.others : []).forEach(function (o) {
      if (findIndex(x.s, o.cid) < 0) return;
      var y = openOther(x, o.cid);
      y.noUndo = true;
      y.r = clone(o.rec);
      closeCrawler(y);
    });
  }
  function healCrawler(y, amount, slotsFixed) {
    var sv = P.derive(y.r).slotValue,
      slots = slotsFixed || (amount > 0 ? Math.min(10, Math.max(1, Math.floor(amount / sv))) : 0),
      was = y.r.state.slotsLost;
    if (slots && !tainted(y)) y.r = P.heal(y.r, slots, y.now);
    slotEvents(y, was);
    y.label = 'Heal ' + slots;
    return { healed: was - y.r.state.slotsLost, slotsNow: 10 - y.r.state.slotsLost };
  }
  function act(x, op) {
    check(oneOf(op.what, ACT_WHAT));
    var ts = findTargets(x, targetsOf(op));
    if (dying(x.r)) fail('dying');
    x.ids = x.ids || { n: 0 };
    var K = kitMod(),
      gm = x.actor.role === 'gm';
    var plan =
      op.what === 'attack' ? planAttack(x, op, ts) : op.what === 'cast' ? planCast(x, op, ts) : planItem(x, op, ts);
    if (plan.mana && x.r.state.mana < plan.mana) fail('mana');
    var spent = { actions: K.spendAction(x.r), mana: plan.mana || 0, item: false };
    if (plan.kind === 'item') {
      K.spendItem(x.r, op.itemId);
      spent.item = true;
    }
    if (plan.mana) x.r = P.spendMana(x.r, plan.mana, x.now);
    var who = x.r.identity.name,
      verb = plan.kind === 'item' ? 'Use ' : plan.kind === 'spell' ? 'Cast ' : 'Attack: ';
    x.label = verb + plan.title + ' on ' + names(ts);
    // GM 12 Dec 2026: a player may undo their own last act. The step keeps what else it changed: the other crawlers'
    // records as they were (and their ver after the act) and the fight log entry the act added (undoAct)
    x.actStep = { others: [], fightLog: null };
    var res = (x.result = {
      what: op.what,
      name: plan.title,
      effect: plan.effect,
      spent: spent,
      equipped: plan.equipped || null,
      roll: null,
      hit: null,
      amount: null,
      terms: '',
      type: plan.type || '',
      targets: [],
    });
    var parts = [],
      line,
      mobs = kinds(ts, 'mob'),
      out = {};
    if (plan.sj) out = rolled(x, plan, ts, mobs, parts, gm);
    else out = applied(x, plan, ts, parts);
    line = out.line;
    var mobOut = {};
    if (mobs.length) {
      var fo = combat().act(
        x.s.fight,
        { type: 'act', line: line.slice(0, 400), who: who, parts: parts, applied: out.applied },
        fightCtx(x),
      );
      x.s.fight = fo.fight;
      x.fightLog = fo.log;
      x.actStep.fightLog = lastFightLog(x.s.fight);
      fo.result.mobs.forEach(function (m) {
        put(mobOut, m.letter, m);
      });
      if (fo.result.bossDown) res.bossDown = fo.result.bossDown;
    }
    res.targets = ts.map(function (t) {
      if (t.kind === 'crawler') return Object.assign({ kind: 'crawler', id: t.id, name: t.name }, out.crawlers[t.id]);
      var m = mobOut[t.letter],
        o = { kind: 'mob', letter: t.letter, name: t.name, band: m.band, down: m.down };
      if (res.hit !== null) o.hit = res.hit;
      if (m.debuff) o.debuff = m.debuff;
      if (m.healed) o.healed = true;
      // The GM sees the numbers (W2-B AC2): the working, slots lost by this act, slots lost now, Evade and DR
      if (gm)
        Object.assign(o, {
          working: m.working || '',
          slots: m.slots || 0,
          slotsLost: m.slotsLost,
          healedSlots: m.healed || 0,
          evade: t.mob.evade,
          dr: t.mob.dr,
        });
      return o;
    });
    // Each target's result in the log entries (bands only, so the feed shows it to everyone)
    out.entries.forEach(function (e) {
      e.act = {
        what: op.what,
        targets: res.targets.map(function (t) {
          return t.kind === 'mob'
            ? { kind: 'mob', letter: t.letter, name: t.name, band: t.band, down: t.down }
            : { kind: 'crawler', id: t.id, name: t.name };
        }),
      };
    });
    var mobText = res.targets
      .filter(function (t) {
        return t.kind === 'mob' && (res.hit || plan.effect !== 'damage');
      })
      .map(function (t) {
        return t.letter + ' ' + t.name + ': ' + (t.down ? 'down' : t.band);
      });
    if (!mobText.length) return;
    if (out.last.kind === 'use') out.last.notes = out.last.notes.concat(mobText);
    else out.last.terms = out.last.terms + ' → ' + mobText.join(', ');
  }
  function fightCtx(x) {
    var ids = x.s.crawlers.map(function (c) {
      return c.rec.id;
    });
    return {
      rng: x.rng,
      now: function () {
        return x.now;
      },
      partySize: Math.max(1, ids.length),
      crawlerIds: ids,
    };
  }
  // An attack, a damaging cast or a damaging item: the d20 entry, and on a hit one damage roll for every mob picked
  function rolled(x, plan, ts, mobs, parts, gm) {
    var res = x.result,
      first = mobs[0].mob,
      h = toHit(x, plan.sj, first.evade),
      chk = h.chk;
    if (plan.sj.tick) findSkill(x.r, plan.sj.tick).tick = true;
    endFx(x, 'rollAttack');
    var hit = P.isHit(h.degree);
    var e = addEntry(x, {
      who: x.r.identity.name,
      what: (plan.sj.title || plan.title) + ' → ' + names(ts),
      kind: 'd20',
      mode: chk.roll.mode,
      dice: chk.roll.dice,
      kept: chk.roll.kept,
      first: null,
      firstKept: null,
      terms: h.terms,
      total: chk.total,
      degree: h.degree,
      typed: false,
      reroll: false,
      mod: 0,
      applied: true,
      roll: {
        kind: plan.kind === 'spell' ? 'spell' : 'attack',
        name: plan.title,
        untrained: !!plan.sj.untrained,
        attack: true,
        target: null,
      },
    });
    if (h.fx.length) e.fx = h.fx;
    res.logId = e.id;
    res.hit = hit;
    res.roll = {
      dice: chk.roll.dice,
      kept: chk.roll.kept,
      mode: chk.roll.mode,
      total: chk.total,
      terms: h.terms,
      degree: h.degree,
      label: P.degreeLabel(h.degree),
    };
    if (h.fx.length) res.roll.fx = h.fx;
    if (gm) res.roll.against = first.evade;
    var line =
      x.r.identity.name +
      ': ' +
      plan.title +
      ' vs ' +
      mobs[0].letter +
      ' · d20 ' +
      chk.roll.kept +
      ' = ' +
      chk.total +
      ', ' +
      P.degreeLabel(h.degree);
    var out = { line: line, entries: [e], last: e, crawlers: {} };
    if (!hit) {
      // Natural 1 and Major Fail: a miss with a consequence the GM calls; the log says which degree it was
      mobs.forEach(function (t) {
        parts.push({ letter: t.letter });
      });
      return out;
    }
    var dm = plan.damage(h.degree);
    var terms = dm.parts ? dmgTerms(dm, plan.sp) : dm.terms;
    var de = addEntry(x, {
      who: x.r.identity.name,
      what: plan.title + ' damage',
      kind: 'damage',
      mode: '',
      dice: [],
      kept: null,
      first: null,
      firstKept: null,
      terms: terms + (plan.type ? ' ' + plan.type : ''),
      total: dm.total,
      degree: '',
      typed: false,
      reroll: false,
      mod: 0,
      of: e.id,
      rolls: dm.parts ? rollsOf(dm) : dm.rolls,
      applied: true,
    });
    res.damageLogId = de.id;
    res.amount = dm.total;
    res.terms = terms;
    mobs.forEach(function (t) {
      parts.push({ letter: t.letter, damage: { amount: dm.total, type: plan.type || '' } });
    });
    // W2-D AC3: crawlers in an area take the same roll through their own DR (the damage op's path)
    kinds(ts, 'crawler').forEach(function (t) {
      var got = onCrawler(x, t, function (y) {
        var keep = y.result,
          lbl = y.label;
        y.result = {};
        hurt(y, dm.total, 'normal');
        var r = { damage: dm.total, slots: y.result.slots, slotsNow: 10 - y.r.state.slotsLost };
        y.result = keep;
        if (y === x) y.label = lbl;
        return r;
      });
      put(out.crawlers, t.id, got);
    });
    out.entries.push(de);
    out.last = de;
    out.applied = de.id;
    return out;
  }
  // No roll to hit: the Heal spell, and heal, mana and debuff items. One `use` entry says what was applied.
  function applied(x, plan, ts, parts) {
    var res = x.result,
      u = plan.use || {},
      roll = null,
      notes = [],
      crawlers = {};
    if (plan.heal) res.amount = null;
    else if (u.dice) {
      roll = rollText(x, u.dice, false);
      res.amount = roll.total;
      res.terms = roll.terms;
      notes.push(plan.effect + ' ' + roll.terms + ' = ' + roll.total);
    }
    var rounds = u.rounds ? u.rounds : undefined;
    ts.forEach(function (t) {
      if (t.kind === 'mob') {
        var p = { letter: t.letter };
        if (plan.effect === 'heal') p.heal = roll.total;
        else p.debuff = { effect: u.debuff, rounds: rounds };
        parts.push(p);
        return;
      }
      var r = onCrawler(x, t, function (y) {
        if (plan.heal) return healCrawler(y, 0, 2);
        if (plan.effect === 'heal') return healCrawler(y, roll.total);
        if (plan.effect === 'mana') {
          var was = y.r.state.mana;
          y.r = P.restoreMana(y.r, roll.total, y.now);
          y.label = 'Restore ' + roll.total + ' mana';
          return { mana: y.r.state.mana - was, manaNow: y.r.state.mana };
        }
        var c = FX.find(u.debuff);
        effectAdd(y, { effect: u.debuff, rounds: c.reminder ? undefined : rounds });
        return { debuff: c.name };
      });
      put(crawlers, t.id, r);
      notes.push(
        t.name +
          ': ' +
          (r.debuff ? r.debuff : r.mana !== undefined ? '+' + r.mana + ' mana' : '+' + plural(r.healed, 'slot')),
      );
    });
    if (plan.heal) {
      res.amount = 2;
      res.terms = '2 slots';
    }
    var what = (plan.kind === 'spell' ? 'Cast ' : 'Used ') + plan.title + ' on ' + names(ts);
    var e = addEntry(x, kitEntry(x.r.identity.name, what, notes, res.amount));
    res.logId = e.id;
    return { line: x.r.identity.name + ': ' + what, entries: [e], last: e, crawlers: crawlers };
  }
  function kitEntry(who, what, notes, total) {
    return {
      who: who,
      what: what,
      kind: 'use',
      mode: '',
      dice: [],
      kept: null,
      first: null,
      firstKept: null,
      terms: '',
      total: total === null || total === undefined ? null : total,
      degree: '',
      typed: false,
      reroll: false,
      mod: 0,
      notes: notes,
    };
  }

  /** Apply one op. Returns { state, changed: [cid], log: [entry], result } or throws Error(code) with no change. */
  function applyOp(state, op, ctx) {
    check(op && typeof op === 'object');
    var t = op.type,
      crawlerOp = typeof t === 'string' && HAS.call(CRAWLER, t);
    var fight = typeof t === 'string' && FIGHT_OPS.indexOf(t) >= 0;
    check(crawlerOp || fight || (typeof t === 'string' && HAS.call(PARTY, t)));
    var x = begin(state, ctx);
    if (fight) {
      var was = x.s.fight === undefined ? null : x.s.fight;
      fightOp(x, op);
      // Spec GC: each round moves the game clock 10 seconds
      if (x.s.clock) clockMod().fightClock(x, was, x.s.fight, CLOCK_HELPERS);
      return { state: x.s, changed: x.changed, log: x.log, result: x.result, fightLog: x.fightLog };
    }
    if (crawlerOp) {
      openCrawler(x, op);
      CRAWLER[t](x, op);
      closeCrawler(x);
      // Changes to other crawlers that follow from this op (a show check's party +1), each its own undo step
      if (x.after)
        x.after.forEach(function (f) {
          f();
        });
    } else PARTY[t](x, op);
    var done = { state: x.s, changed: x.changed, log: x.log, result: x.result };
    // An act on the fight (W2-B) returns the fight log lines it added, as fight ops do
    if (x.fightLog) done.fightLog = x.fightLog;
    return done;
  }

  /** A party state holding these records, each once, unclaimed, with an empty log and undo. */
  function newState(records, now) {
    var s = { version: 0, crawlers: [], logs: {}, undo: {}, fight: null };
    records.forEach(function (r) {
      s.crawlers.push({ rec: clone(r), ver: 0, owner: '' });
      put(s.logs, r.id, []);
      put(s.undo, r.id, []);
    });
    return s;
  }

  return {
    OPS: OPS,
    CAPS: CAPS,
    SPELL_UPGRADE: SPELL_UPGRADE,
    applyOp: applyOp,
    newState: newState,
    rankDieOf: rankDieOf,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCActions;
