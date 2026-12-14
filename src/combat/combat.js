/* global DCCLibrary, DCCPlay, DCCEffects, module, require */
/* DCC Crawler Tools: fight rules (DCCCombat), spec workstream M, slice M1.
   Plain script, no imports, like the rules modules: defines the global DCCCombat and also works under Node (require).
   Loaded after DCCLibrary (the sixth file of dist/site/js/dcc-rules.js). Uses DCCLibrary, DCCPlay and, for mob
   debuffs (M4), DCCEffects.
   apply(fight, op, ctx) -> { fight, crawlers: [{ cid, action }], result, log: [entry] } or throws Error(code) with
   code 'invalid' or 'not_found' and nothing else. Pure: it never changes its input; dice come only from ctx.rng and
   time only from ctx.now. No initiative: the board runs the five-step round (doc 03 §2). Mobs never roll to hit;
   crawlers Evade against a mob attack's hit number, and the GM rolls only mob damage. Every mob number is fixed at the
   fight's Floor when the mob is made (DCCLibrary.atFloor). Text is data: names and notes are kept exactly as typed. */
var DCCCombat = (function () {
  'use strict';
  var L = typeof DCCLibrary !== 'undefined' ? DCCLibrary : require('../library/library.js');
  var P = typeof DCCPlay !== 'undefined' ? DCCPlay : require('../rules/play.js');
  var E = typeof DCCEffects !== 'undefined' ? DCCEffects : require('../rules/effects.js');

  // ---------------------------------------------------------------- constants (spec K "Interfaces")
  var STEPS = [
    { n: 1, id: 'declare', name: 'Mob declaration' },
    { n: 2, id: 'react', name: 'Reactions' },
    { n: 3, id: 'resolve', name: 'Mobs resolve' },
    { n: 4, id: 'act', name: 'Crawler actions' },
    { n: 5, id: 'cleanup', name: 'Clean Up' },
  ];
  var LIMITS = { mobs: 40, entries: 12, perEntry: 20, targets: 12, undo: 20, log: 100, applied: 200 };
  var OPS = [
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
    'mobEffectAdd',
    'mobEffectRemove',
    'bossDone',
  ];
  var SURPRISE = ['none', 'mobs', 'crawlers'];
  var MODES = ['normal', 'resist', 'vuln', 'immune'];
  // Ops that are not undo steps of their own (spec K "Fight ops": every other applied op pushes the fight onto undo)
  var NO_UNDO = ['fightStart', 'fightEnd', 'fightUndo', 'bossDone'];
  var MINUS = '−';
  var HAS = Object.prototype.hasOwnProperty;

  // ---------------------------------------------------------------- helpers
  function fail(code) {
    throw new Error(code);
  }
  function check(ok) {
    if (!ok) fail('invalid');
  }
  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }
  function isInt(v, lo, hi) {
    return Number.isInteger(v) && v >= lo && v <= hi;
  }
  function oneOf(v, list) {
    return typeof v === 'string' && list.indexOf(v) >= 0;
  }
  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }
  function text(v, max) {
    return typeof v === 'string' && v.length <= max;
  }
  function plural(n, w) {
    return n + ' ' + w + (n === 1 ? '' : 's');
  }
  /** The letter of the i-th mob (0 -> A, 25 -> Z, 26 -> AA, 27 -> AB, ...). */
  function letterAt(i) {
    var s = '',
      n = i + 1;
    while (n > 0) {
      n--;
      s = String.fromCharCode(65 + (n % 26)) + s;
      n = Math.floor(n / 26);
    }
    return s;
  }
  function sizeOf(partySize) {
    var n = Math.floor(Number(partySize));
    return n >= 1 ? Math.min(n, 12) : 1;
  }

  /** Mob actions a round besides its Move: 1 for an ordinary mob, one per crawler for an Elite or Boss (doc 03 §2). */
  function actionsFor(kind, partySize) {
    return kind === 'elite' || kind === 'boss' ? sizeOf(partySize) : 1;
  }

  /** Health band: full (none lost), high (more than half left), low (1 or more left, at most half), down (none left). */
  function band(mob) {
    var slots = isObj(mob) && isInt(mob.slots, 1, 9999) ? mob.slots : 1;
    var lost = isObj(mob) && isInt(mob.slotsLost, 0, 9999) ? mob.slotsLost : 0;
    var left = slots - lost;
    if (left <= 0 || (isObj(mob) && mob.down === true)) return 'down';
    if (lost === 0) return 'full';
    return left * 2 > slots ? 'high' : 'low';
  }

  /** A mob from a validated monster record at a Floor: every +F number and dmgF damage fixed now (atFloor). */
  function newMob(monster, floor, index, partySize) {
    var v = L.atFloor(monster, floor);
    var actions = actionsFor(v.kind, partySize);
    return {
      letter: letterAt(index),
      name: v.name,
      kind: v.kind,
      level: v.level,
      size: v.size,
      sizeName: v.sizeName,
      type: v.type,
      slots: v.slots,
      slotValue: v.slotValue,
      slotsLost: 0,
      evade: v.evade,
      dr: v.dr,
      surprise: v.surprise,
      move: v.move,
      stats: v.stats,
      mods: v.mods,
      resist: v.resist,
      vuln: v.vuln,
      immune: v.immune,
      attacks: v.attacks.map(function (a) {
        return {
          name: a.name,
          hit: a.hit,
          damage: a.damage,
          type: a.type,
          shape: a.shape,
          range: a.range,
          splash: a.splash,
          debuff: a.debuff,
        };
      }),
      special: v.special,
      loot: v.loot,
      description: v.description,
      // X1-AC4: player-facing, unlike description ('' when the record has none)
      aiText: v.aiText,
      debuffs: [],
      note: '',
      actions: actions,
      actionsLeft: actions,
      down: false,
      downRound: null,
      declared: [],
    };
  }

  // A debuff's name: the catalogue name, or a custom debuff's own text
  function debuffName(e) {
    var c = E.find(e.id);
    return c ? c.name : String(e.text);
  }

  /** What a player may see: round, step and per mob its letter, name, size, health band and declared actions. */
  function playerView(fight) {
    if (!isObj(fight)) return null;
    return {
      round: fight.round,
      step: fight.step,
      mobs: (Array.isArray(fight.mobs) ? fight.mobs : []).map(function (m) {
        return {
          letter: m.letter,
          name: m.name,
          sizeName: m.sizeName,
          band: band(m),
          // X1-AC4: what the crawler's interface says about it ('' when none); never the GM's description
          aiText: typeof m.aiText === 'string' ? m.aiText : '',
          // Debuff names only: never stacks or rounds (M4-AC3)
          debuffs: (Array.isArray(m.debuffs) ? m.debuffs : []).map(debuffName),
          declared: (Array.isArray(m.declared) ? m.declared : []).map(function (d) {
            return { name: d.name, hit: d.hit, type: d.type, shape: d.shape, targets: d.targets.slice() };
          }),
        };
      }),
    };
  }

  // ---------------------------------------------------------------- the op being applied
  function nowOf(ctx) {
    var t = typeof ctx.now === 'function' ? ctx.now() : ctx.now;
    check(typeof t === 'number' && isFinite(t));
    return Math.floor(t);
  }
  // The next log number: one more than the last entry's (ids stay unique within the fight's log)
  function lastN(f) {
    var last = f && f.log.length ? f.log[f.log.length - 1] : null;
    var n = last ? Number(String(last.id).split('-').pop()) : -1;
    return isInt(n, 0, Number.MAX_SAFE_INTEGER) ? n + 1 : 0;
  }
  function addLog(x, kind, text) {
    var e = {
      id: 'k' + x.now.toString(36) + '-' + x.n++,
      t: x.now,
      round: x.f.round,
      step: x.f.step,
      text: text,
      kind: kind,
    };
    x.f.log = x.f.log.concat([e]).slice(-LIMITS.log);
    x.log.push(e);
    return e;
  }
  function findMob(x, letter) {
    check(typeof letter === 'string');
    for (var i = 0; i < x.f.mobs.length; i++) if (x.f.mobs[i].letter === letter) return x.f.mobs[i];
    return fail('not_found');
  }
  function effects(x, action) {
    x.crawlers = x.ids.map(function (cid) {
      return { cid: cid, action: action };
    });
  }
  function stepName(n) {
    return STEPS[n - 1].name;
  }
  // Validated monsters for a list of { monster, count } entries; refused whole if any fails
  function readEntries(entries) {
    check(Array.isArray(entries) && entries.length >= 1 && entries.length <= LIMITS.entries);
    return entries.map(function (e) {
      check(isObj(e) && isInt(e.count, 1, LIMITS.perEntry));
      var v = L.validateMonster(e.monster);
      check(v.ok);
      return { monster: v.value, count: e.count };
    });
  }
  function addMobs(x, list) {
    var total = list.reduce(function (s, e) {
      return s + e.count;
    }, 0);
    check(x.f.mobs.length + total <= LIMITS.mobs);
    var letters = [];
    list.forEach(function (e) {
      for (var k = 0; k < e.count; k++) {
        var m = newMob(e.monster, x.f.floor, x.f.next++, x.f.partySize);
        x.f.mobs.push(m);
        letters.push(m.letter);
      }
    });
    return letters;
  }

  // ---------------------------------------------------------------- fight ops (spec K "Fight ops")
  function fightStart(x, op) {
    check(x.f === null);
    check(typeof op.name === 'string');
    var name = op.name.trim();
    check(name.length >= 1 && name.length <= 60 && isInt(op.floor, 1, 99));
    var surprise = op.surprise === undefined ? 'none' : op.surprise;
    check(oneOf(surprise, SURPRISE));
    var enc = op.encounterId === undefined ? '' : op.encounterId;
    check(text(enc, 64));
    var list = readEntries(op.entries);
    var crawlersFirst = surprise === 'crawlers';
    x.f = {
      v: 1,
      id: 'f' + x.now.toString(36),
      name: name,
      floor: op.floor,
      partySize: sizeOf(x.partySize),
      encounterId: enc,
      round: crawlersFirst ? 0 : 1,
      step: crawlersFirst ? 4 : 1,
      surprise: surprise,
      started: x.now,
      mobs: [],
      next: 0,
      applied: [],
      log: [],
      undo: [],
      bossPending: [],
    };
    var letters = addMobs(x, list);
    addLog(
      x,
      'start',
      'Fight: ' + name + ', Floor ' + op.floor + ', ' + plural(letters.length, 'mob') + ' (' + letters.join(', ') + ')',
    );
    effects(x, 'combatOn');
    x.result = { id: x.f.id, letters: letters, round: x.f.round, step: x.f.step };
  }
  function fightStep(x, op) {
    check(op.to === 'next');
    var f = x.f,
      cleanUp = false,
      ticks = [];
    if (f.round === 0) {
      // Surprise round (crawlers first): straight on to round 1, step 1, with no Clean Up
      f.round = 1;
      f.step = 1;
    } else if (f.step === 5) {
      f.round = Math.min(999, f.round + 1);
      f.step = 1;
    } else {
      f.step++;
      if (f.step === 5) {
        cleanUp = true;
        f.mobs.forEach(function (m) {
          m.actionsLeft = m.actions;
          m.declared = [];
        });
        // Crawler Clean Up through the reducer (the 4a cleanUp op, or newRound and the Dying tick)
        effects(x, 'cleanUp');
      }
    }
    addLog(x, 'step', 'Round ' + f.round + ' · ' + stepName(f.step));
    x.result = { round: f.round, step: f.step, cleanUp: cleanUp };
    if (!cleanUp) return;
    // Mob debuffs (M4-AC1): every mob that is not down ticks once; ongoing damage ignores DR
    var bossDown = [];
    f.mobs.forEach(function (m) {
      if (m.down || !m.debuffs.length) return;
      ticks.push(tickMob(x, m, bossDown));
    });
    x.result.mobTicks = ticks;
    if (bossDown.length) x.result.bossDown = bossDown;
  }
  // One mob's Clean Up: each hit applied by its damage type at DR 0 until the mob is down, then the timers
  function tickMob(x, m, bossDown) {
    var t = E.tick(m.debuffs, { floor: x.f.floor, rng: x.rng });
    var lost = 0;
    t.hits.forEach(function (h) {
      if (m.down) return;
      var r = L.damageMob(Object.assign({}, m, { dr: 0 }), h.total, h.type);
      var prefix = h.total + ' ' + MINUS + ' 0 DR = ' + h.total;
      m.slotsLost = Math.min(m.slots, m.slotsLost + r.slots);
      lost += r.slots;
      addLog(
        x,
        'damage',
        m.letter +
          ': ' +
          h.name +
          ' ' +
          h.die +
          ' [' +
          h.rolls.join(', ') +
          '] + ' +
          h.floor * h.stacks +
          ' Floor = ' +
          h.total +
          r.working.slice(prefix.length),
      );
      if (m.slotsLost >= m.slots && markDown(x, m)) bossDown.push(m.letter);
    });
    m.debuffs = t.list;
    if (t.ended.length) addLog(x, 'edit', m.letter + ': ' + t.ended.join(', ') + ' ended');
    return { letter: m.letter, hits: t.hits, ended: t.ended, slots: lost };
  }
  // A mob falls: down this round (with a log line unless the GM set it by hand); a Boss waits for the GM's level-up
  // (M4-AC4). True for a Boss.
  function markDown(x, m, quiet) {
    m.down = true;
    m.downRound = x.f.round;
    if (!quiet) addLog(x, 'down', m.letter + ' (' + m.name + ') is down in round ' + x.f.round);
    if (m.kind !== 'boss') return false;
    if (x.f.bossPending.indexOf(m.letter) < 0) x.f.bossPending.push(m.letter);
    return true;
  }
  // A mob back on its feet no longer waits for a level-up
  function unpend(x, m) {
    x.f.bossPending = x.f.bossPending.filter(function (l) {
      return l !== m.letter;
    });
  }
  function fightEnd(x) {
    var f = x.f;
    var defeated = f.mobs
      .filter(function (m) {
        return m.down;
      })
      .map(function (m) {
        return { letter: m.letter, name: m.name, kind: m.kind, level: m.level, loot: m.loot };
      });
    addLog(x, 'end', 'Fight over after ' + plural(f.round, 'round') + ': ' + defeated.length + ' defeated');
    x.result = { defeated: defeated, rounds: f.round };
    effects(x, 'combatOff');
    x.f = null;
  }
  function fightUndo(x) {
    var stack = x.f.undo;
    check(stack.length > 0);
    var back = restore(x.f, stack[stack.length - 1]);
    back.undo = stack.slice(0, -1);
    x.f = back;
    // The fight comes back exactly as it was: the undo entry is returned, not kept in the fight's log
    x.log.push({
      id: 'k' + x.now.toString(36) + '-' + lastN(back),
      t: x.now,
      round: back.round,
      step: back.step,
      text: 'Undo',
      kind: 'undo',
    });
    x.result = { round: back.round, step: back.step };
  }
  function mobAdd(x, op) {
    var list = readEntries([{ monster: op.monster, count: op.count }]);
    var letters = addMobs(x, list);
    addLog(x, 'add', 'Reinforcements: ' + list[0].monster.name + ' (' + letters.join(', ') + ')');
    x.result = { letters: letters };
  }
  function mobDamage(x, op) {
    var m = findMob(x, op.letter);
    var hasAmount = op.amount !== undefined,
      hasEntry = op.logId !== undefined || op.cid !== undefined;
    check(hasAmount !== hasEntry);
    // The damage type travels as `damageType`: `type` is the op's own type ('mobDamage') in the message protocol
    var type = op.damageType === undefined ? '' : op.damageType;
    check(text(type, 40) && (op.mode === undefined || oneOf(op.mode, MODES)));
    check(!m.down);
    var amount,
      who = '';
    if (hasAmount) {
      check(isInt(op.amount, 0, 9999));
      amount = op.amount;
    } else {
      check(typeof op.cid === 'string' && typeof op.logId === 'string');
      var e = typeof x.damageEntry === 'function' ? x.damageEntry(op.cid, op.logId) : null;
      if (!isObj(e)) fail('not_found');
      check(e.kind === 'damage' && isInt(e.total, 0, 9999));
      check(x.f.applied.indexOf(op.logId) < 0);
      amount = e.total;
      who = typeof e.who === 'string' ? e.who : '';
      x.f.applied = x.f.applied.concat([op.logId]).slice(-LIMITS.applied);
    }
    var r =
      op.mode !== undefined
        ? P.applyDamage({ amount: amount, dr: m.dr, slotValue: m.slotValue, mode: op.mode })
        : L.damageMob(m, amount, type);
    m.slotsLost = Math.min(m.slots, m.slotsLost + r.slots);
    addLog(x, 'damage', m.letter + ': ' + r.working + (who ? ' (' + who + "'s hit)" : ''));
    x.result = { working: r.working, slots: r.slots, down: false };
    if (m.slotsLost >= m.slots) {
      x.result.down = true;
      if (markDown(x, m)) x.result.bossDown = [m.letter];
    }
  }
  function mobHeal(x, op) {
    var m = findMob(x, op.letter);
    check(isInt(op.slots, 1, 40));
    m.slotsLost = Math.max(0, m.slotsLost - op.slots);
    if (m.slotsLost < m.slots) {
      m.down = false;
      m.downRound = null;
      unpend(x, m);
    }
    addLog(x, 'heal', m.letter + ': ' + plural(op.slots, 'slot') + ' back');
    x.result = { slotsLost: m.slotsLost, down: m.down };
  }
  var EDITS = {
    slotsLost: function (m, v) {
      return isInt(v, 0, m.slots);
    },
    evade: function (m, v) {
      return isInt(v, 0, 99);
    },
    dr: function (m, v) {
      return isInt(v, 0, 99);
    },
    // At most the mob's own actions: actionsLeft stays 0..actions (M1-AC10)
    actionsLeft: function (m, v) {
      return isInt(v, 0, Math.min(99, m.actions));
    },
    note: function (m, v) {
      return text(v, 200);
    },
    down: function (m, v) {
      return typeof v === 'boolean';
    },
  };
  function mobEdit(x, op) {
    var m = findMob(x, op.letter);
    check(typeof op.field === 'string' && HAS.call(EDITS, op.field) && EDITS[op.field](m, op.value));
    var wasDown = m.down;
    m[op.field] = op.value;
    // The GM's override: all slots lost also sets down; a mob newly down fell this round
    if (op.field === 'slotsLost' && op.value === m.slots) m.down = true;
    addLog(x, 'edit', m.letter + ': ' + op.field + ' set by the DM');
    x.result = { field: op.field, value: op.value };
    if (!m.down) {
      m.downRound = null;
      unpend(x, m);
    } else if (!wasDown && markDown(x, m, true)) x.result.bossDown = [m.letter];
  }
  function mobDeclare(x, op) {
    var m = findMob(x, op.letter);
    check(Number.isInteger(op.attack) && (op.attack === -1 || (op.attack >= 0 && op.attack < m.attacks.length)));
    var targets = op.targets === undefined ? [] : op.targets;
    check(Array.isArray(targets) && targets.length <= LIMITS.targets);
    check(
      targets.every(function (t) {
        return typeof t === 'string' && x.ids.indexOf(t) >= 0;
      }),
    );
    var note = op.note === undefined ? '' : op.note;
    check(text(note, 120));
    check(!m.down && m.actionsLeft >= 1);
    var a = op.attack >= 0 ? m.attacks[op.attack] : null;
    // Debuffs on the mob lower its Difficulty (M4-AC2): Disadvantage −5, a −X penalty −X, fixed when declared
    var pen = E.mobPenalty(m.debuffs);
    var d = {
      attack: op.attack,
      name: a ? a.name : 'Other',
      hitBase: a ? a.hit : null,
      hit: a ? Math.max(0, a.hit - (pen.dis ? 5 : 0) - pen.minus) : null,
      penalty: { dis: pen.dis, minus: pen.minus },
      damage: a ? a.damage : '',
      type: a ? a.type : '',
      shape: a ? a.shape : '',
      targets: targets.slice(),
      note: note,
      rolled: null,
    };
    m.declared.push(d);
    m.actionsLeft--;
    addLog(
      x,
      'declare',
      m.letter + ': ' + d.name + (a ? ' · Evade vs ' + d.hit : '') + ' (' + plural(targets.length, 'target') + ')',
    );
    x.result = { index: m.declared.length - 1, actionsLeft: m.actionsLeft };
  }
  function mobRoll(x, op) {
    var m = findMob(x, op.letter);
    check(isInt(op.index, 0, m.declared.length - 1));
    var d = m.declared[op.index];
    check(d.attack >= 0);
    var p = L.parseDice(d.damage);
    check(p.ok);
    var dice;
    if (op.typed !== undefined) {
      check(Array.isArray(op.typed) && op.typed.length === p.count);
      check(
        op.typed.every(function (v) {
          return isInt(v, 1, p.die);
        }),
      );
      dice = op.typed.slice();
    } else {
      check(typeof x.rng === 'function');
      dice = [];
      for (var i = 0; i < p.count; i++) dice.push(1 + Math.floor(x.rng() * p.die));
    }
    var sum = dice.reduce(function (s, v) {
      return s + v;
    }, 0);
    var rolled = { dice: dice, bonus: p.bonus, total: Math.max(0, sum + p.bonus), typed: op.typed !== undefined };
    d.rolled = rolled;
    var b = p.bonus ? (p.bonus > 0 ? ' + ' + p.bonus : ' ' + MINUS + ' ' + -p.bonus) : '';
    addLog(x, 'roll', m.letter + ': ' + d.name + ' damage [' + dice.join(', ') + ']' + b + ' = ' + rolled.total);
    x.result = clone(rolled);
  }

  // ---------------------------------------------------------------- mob debuffs and Boss down (spec M4)
  function mobEffectAdd(x, op) {
    var m = findMob(x, op.letter);
    check(!m.down);
    m.debuffs = E.add(m.debuffs, op.effect, { rounds: op.rounds, text: op.text });
    var c = E.find(op.effect);
    addLog(x, 'edit', m.letter + ': ' + (c ? c.name : op.text.trim()) + ' added');
    x.result = { debuffs: clone(m.debuffs) };
  }
  function mobEffectRemove(x, op) {
    var m = findMob(x, op.letter);
    var name = isInt(op.index, 0, m.debuffs.length - 1) ? debuffName(m.debuffs[op.index]) : '';
    m.debuffs = E.remove(m.debuffs, op.index);
    addLog(x, 'edit', m.letter + ': ' + name + ' removed');
    x.result = { debuffs: clone(m.debuffs) };
  }
  // The GM sent or dismissed a Boss's level-up: no undo step of its own (M4-AC4)
  function bossDone(x, op) {
    var m = findMob(x, op.letter);
    check(x.f.bossPending.indexOf(m.letter) >= 0);
    unpend(x, m);
    addLog(x, 'edit', m.letter + ': Boss level-up closed');
    x.result = { bossPending: x.f.bossPending.slice() };
  }

  // ---------------------------------------------------------------- undo steps (review-M2 M1)
  // An undo step keeps only what an op can change: the fight's round, step, next letter, applied ids and log, the mob
  // count (ops only ever add mobs) and each mob's mutable fields. Everything else in a mob is fixed when it is made.
  var TOP = ['round', 'step', 'next', 'applied', 'log', 'bossPending'];
  var MOB = ['letter', 'slotsLost', 'actionsLeft', 'down', 'downRound', 'declared', 'debuffs', 'note', 'evade', 'dr'];
  function pick(o, keys) {
    var out = {};
    keys.forEach(function (k) {
      out[k] = o[k];
    });
    return out;
  }
  function snapshot(f) {
    var s = pick(f, TOP);
    s.mobs = f.mobs.map(function (m) {
      return pick(m, MOB);
    });
    return clone(s);
  }
  /** The fight as it was at an undo step: the current fight with the step's fields put back, and later mobs dropped. */
  function restore(f, step) {
    var s = clone(step);
    var back = clone(Object.assign({}, f, { undo: [] }));
    Object.assign(back, pick(s, TOP));
    back.mobs = back.mobs.slice(0, s.mobs.length).map(function (m, i) {
      return Object.assign(m, s.mobs[i]);
    });
    return back;
  }

  // ---------------------------------------------------------------- a crawler's act (spec W2-B AC1)
  // What DCCActions.applyOp's `act` does to the fight, already resolved there (dice rolled, targets checked):
  // { line, who, parts: [{ letter, damage?: { amount, type }, heal?: amount, debuff?: { effect, rounds } }], applied? }
  // `line` (the d20 and degree, or what was used) goes to the fight log first, then each mob's result. Damage goes
  // through DCCLibrary.damageMob as mobDamage does (DR, resistances, down, Boss down); a heal amount is turned into
  // slots by the mob's slot value (at least 1), as mobHeal; a debuff is added as mobEffectAdd. The result per mob
  // carries the numbers the GM sees; DCCActions gives a player only the letter, name, band and down.
  function actOn(x, op) {
    check(isObj(op) && Array.isArray(op.parts) && op.parts.length <= LIMITS.targets && text(op.line, 400));
    addLog(x, 'act', op.line);
    var mobs = [],
      bossDown = [];
    op.parts.forEach(function (p) {
      var m = findMob(x, p.letter);
      check(!m.down);
      var r = { letter: m.letter, name: m.name };
      if (p.damage) {
        var d = L.damageMob(m, p.damage.amount, p.damage.type);
        m.slotsLost = Math.min(m.slots, m.slotsLost + d.slots);
        addLog(x, 'damage', m.letter + ': ' + d.working + ' (' + op.who + ')');
        r.working = d.working;
        r.slots = d.slots;
        if (m.slotsLost >= m.slots && markDown(x, m)) bossDown.push(m.letter);
      }
      if (p.heal !== undefined) {
        var n = Math.min(40, Math.max(1, Math.floor(p.heal / m.slotValue)));
        m.slotsLost = Math.max(0, m.slotsLost - n);
        addLog(x, 'heal', m.letter + ': ' + plural(n, 'slot') + ' back (' + op.who + ')');
        r.healed = n;
      }
      if (p.debuff) {
        m.debuffs = E.add(m.debuffs, p.debuff.effect, { rounds: p.debuff.rounds });
        r.debuff = E.find(p.debuff.effect).name;
        addLog(x, 'edit', m.letter + ': ' + r.debuff + ' added (' + op.who + ')');
      }
      r.slotsLost = m.slotsLost;
      r.band = band(m);
      r.down = m.down;
      mobs.push(r);
    });
    if (typeof op.applied === 'string') x.f.applied = x.f.applied.concat([op.applied]).slice(-LIMITS.applied);
    x.result = { mobs: mobs };
    if (bossDown.length) x.result.bossDown = bossDown;
  }

  var APPLY = {
    fightStart: fightStart,
    fightStep: fightStep,
    fightEnd: fightEnd,
    fightUndo: fightUndo,
    mobAdd: mobAdd,
    mobDamage: mobDamage,
    mobHeal: mobHeal,
    mobEdit: mobEdit,
    mobDeclare: mobDeclare,
    mobRoll: mobRoll,
    mobEffectAdd: mobEffectAdd,
    mobEffectRemove: mobEffectRemove,
    bossDone: bossDone,
  };

  function run(fight, op, ctx, table) {
    check(isObj(op) && typeof op.type === 'string' && HAS.call(table, op.type));
    check(isObj(ctx));
    var t = op.type;
    var f = fight === null || fight === undefined ? null : clone(fight);
    check(t === 'fightStart' || (isObj(f) && Array.isArray(f.mobs)));
    // A fight saved before M4 has no bossPending: it starts empty
    if (f && !Array.isArray(f.bossPending)) f.bossPending = [];
    var ids = Array.isArray(ctx.crawlerIds) ? ctx.crawlerIds.slice() : [];
    var x = {
      f: f,
      now: nowOf(ctx),
      n: lastN(f),
      rng: ctx.rng,
      partySize: ctx.partySize === undefined ? ids.length : ctx.partySize,
      ids: ids,
      damageEntry: ctx.damageEntry,
      crawlers: [],
      log: [],
      result: {},
    };
    var before = f && NO_UNDO.indexOf(t) < 0 ? snapshot(f) : null;
    table[t](x, op);
    if (before) x.f.undo = f.undo.concat([before]).slice(-LIMITS.undo);
    return { fight: x.f, crawlers: x.crawlers, result: x.result, log: x.log };
  }

  /** Apply one fight op. Throws only Error('invalid') or Error('not_found'), whatever the input. */
  function apply(fight, op, ctx) {
    try {
      return run(fight, op, ctx, APPLY);
    } catch (e) {
      throw new Error(e && e.message === 'not_found' ? 'not_found' : 'invalid');
    }
  }
  /** Spec W2-B AC1: a crawler's act on the running fight (op as actOn above, type 'act'); an undo step for fightUndo
      like every applied fight op. Called only by DCCActions.applyOp, never as a client op. Same errors as apply. */
  function act(fight, op, ctx) {
    try {
      check(isObj(fight));
      return run(fight, op, ctx, { act: actOn });
    } catch (e) {
      throw new Error(e && e.message === 'not_found' ? 'not_found' : 'invalid');
    }
  }

  return {
    STEPS: STEPS,
    LIMITS: LIMITS,
    OPS: OPS,
    actionsFor: actionsFor,
    band: band,
    apply: apply,
    playerView: playerView,
    newMob: newMob,
    act: act,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCCombat;
