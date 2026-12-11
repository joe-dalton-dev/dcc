/* DCC Crawler Tools: debuffs, Clean Up, Table 10, Popularity and the roll feed (DCCEffects), spec workstream P.
   Plain script, no imports, like play.js: defines the global DCCEffects and also works under Node (require).
   Pure: no DOM, no storage, no other module; dice only from the rng passed in. The catalogue's text is our own words
   (project doc 04, Table 8, summarised); the mob board (Phase 4b) can use it for mobs too. */
var DCCEffects = (function () {
  'use strict';

  var MAX_LIST = 30;
  var MAX_STACKS = 20;
  var MAX_ROUNDS = 99;
  var MAX_TEXT = 40;
  var HAS = Object.prototype.hasOwnProperty;
  var TIMED = ['rounds', 'hit'];

  // One catalogue entry with its defaults filled in
  function E(id, name, text, o) {
    return Object.assign(
      {
        id: id,
        name: name,
        text: text,
        dmg: '',
        type: '',
        stack: false,
        until: 'cure',
        rounds: null,
        pen: 0,
        dis: '',
        noHeal: false,
        reminder: false,
        also: '',
      },
      o,
    );
  }
  function reminder(id, name, text, pen, stack) {
    return E(id, name, text, { until: 'reminder', pen: pen, reminder: true, stack: stack });
  }

  // Table 8 (doc 04), in our own words. Fatigued and the four injuries stay stage 1 reminders.
  var CATALOGUE = [
    E('bleed', 'Blood Trail', 'Takes the die + Floor each Clean Up, per stack; lasts until treated.', {
      dmg: '1d6',
      stack: true,
    }),
    E('burned', 'Burned', 'Takes Fire damage each Clean Up; ends when combat ends or at a rest.', {
      dmg: '1d10',
      type: 'Fire',
      until: 'combat',
    }),
    E('drowning', 'Drowning', 'Takes damage each Clean Up until they reach air.', { dmg: '1d6' }),
    E('enraged', 'Enraged', 'Only attacks and moves; wears off after 2 rounds.', { until: 'rounds', rounds: 2 }),
    reminder('fatigued', 'Fatigued', '−1 on every check and half Move, per stack; a long rest clears it.', -1, true),
    E('held', 'Held', 'Cannot move but can still Evade; attackers get Advantage. Lasts until freed.', {}),
    reminder('injMinor', 'Minor Injury', '−2 on every check; a short rest mends it.', -2, false),
    reminder('injMajor', 'Major Injury', '−5 on every check; a long rest mends it.', -5, false),
    reminder('injLongMinor', 'Long-Term Minor Injury', '−2 on every check; a long rest mends it.', -2, false),
    reminder('injLongMajor', 'Long-Term Major Injury', '−5 on every check; a full day of rest mends it.', -5, false),
    E('muted', 'Muted', 'No talking and no spells; ends when combat ends or at a rest.', { until: 'combat' }),
    E('poisoned', 'Poisoned', 'Takes Poison damage each Clean Up, per stack; lasts until cured.', {
      dmg: '1d8',
      type: 'Poison',
      stack: true,
    }),
    E('paralyzed', 'Paralyzed', 'No actions at all; wears off after 2 rounds.', { until: 'rounds', rounds: 2 }),
    E('queasy', 'Queasy', 'The next roll has Disadvantage; then it passes.', { until: 'roll', dis: 'next' }),
    E('sepsis', 'Sepsis', 'Poison damage each Clean Up, with Staggered; healing a slot ends it.', {
      dmg: '1d10',
      type: 'Poison',
      until: 'heal',
      also: 'staggered',
    }),
    E('shitfaced', 'Shit-Faced', 'Every roll has Disadvantage; a rest sobers them up.', { until: 'hour', dis: 'all' }),
    E('shocked', 'Shocked', 'Loses the next action; ends after the next roll.', { until: 'roll' }),
    E('sore', 'Sore as Shit', '−1 on every roll; a rest ends it.', { until: 'hour', pen: -1 }),
    E(
      'staggered',
      'Staggered',
      'Next action is no Move or Step; an attack has Disadvantage. Ends after the next roll.',
      {
        until: 'roll',
        dis: 'attack',
      },
    ),
    E('stifflegs', 'Stiff Legs', 'No 10 ft Steps; ends when combat ends or at a rest.', { until: 'combat' }),
    E('stunned', 'Stunned', 'The next roll has Disadvantage; each roll uses up one stack.', {
      stack: true,
      until: 'check',
      dis: 'next',
    }),
    E('takedown', 'Take Down', 'Knocked prone; attackers get Advantage. Ends on standing up.', {}),
    E('terrified', 'Terrified', 'No moving and attacks have Disadvantage; ends after 2 rounds or on losing a slot.', {
      until: 'hit',
      rounds: 2,
      dis: 'attack',
    }),
    E('taint', 'The Taint', 'Healing does nothing; ends when combat ends or at a rest.', {
      until: 'combat',
      noHeal: true,
    }),
    E('woozy', 'Woozy', 'No DEX mod on attacks or Evade; wears off after 2 rounds.', { until: 'rounds', rounds: 2 }),
  ];

  // ---------------------------------------------------------------- helpers
  function fail() {
    throw new Error('invalid');
  }
  function isInt(v, lo, hi) {
    return Number.isInteger(v) && v >= lo && v <= hi;
  }
  function obj(v) {
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  }
  function find(id) {
    return CATALOGUE.filter(function (e) {
      return e.id === id;
    })[0];
  }
  function copy(list) {
    return list.map(function (e) {
      return Object.assign({}, e);
    });
  }
  // The catalogue entry behind a list entry; a custom entry has the plain defaults
  function def(e) {
    return find(e.id) || E('custom', e.text, '', {});
  }
  function nameOf(e) {
    return def(e).name;
  }
  // Counts down in Clean Up: a `rounds` or `hit` debuff, or a custom entry given rounds
  function timed(e) {
    return e.id === 'custom' ? e.rounds !== null : TIMED.indexOf(def(e).until) >= 0;
  }

  // ---------------------------------------------------------------- the list on a crawler
  /** A new list with the debuff added (or its timer reset, or one more stack). Throws Error('invalid'). */
  function add(list, id, opts) {
    var o = opts || {},
      out = copy(list);
    if (o.rounds !== undefined && !isInt(o.rounds, 1, MAX_ROUNDS)) fail();
    var c = id === 'custom' ? null : find(id);
    if (id !== 'custom' && (!c || c.reminder || o.text !== undefined)) fail();
    var text = id === 'custom' && typeof o.text === 'string' ? o.text.trim() : '';
    if (id === 'custom' && (!text || text.length > MAX_TEXT)) fail();
    var rounds = c ? (TIMED.indexOf(c.until) >= 0 ? o.rounds || c.rounds : null) : o.rounds || null;
    var at = out.filter(function (e) {
      return e.id === id && (!c ? e.text === text : true);
    })[0];
    if (at && c && c.stack) at.stacks = Math.min(MAX_STACKS, at.stacks + 1);
    else if (at) at.rounds = rounds;
    else {
      if (out.length >= MAX_LIST) fail();
      var n = { id: id, stacks: 1, rounds: rounds };
      if (!c) n.text = text;
      out.push(n);
    }
    return out;
  }
  /** A new list without entry `index`. */
  function remove(list, index) {
    if (!isInt(index, 0, list.length - 1)) fail();
    return copy(list).filter(function (e, i) {
      return i !== index;
    });
  }
  function rollDie(sides, rng) {
    return Math.max(1, Math.min(sides, Math.floor(rng() * sides) + 1));
  }
  /** One Clean Up: damage rolled per stack (die + Floor each), then timers count down. Applies no damage. */
  function tick(list, o) {
    var floor = o.floor,
      hits = [],
      ended = [],
      out = [];
    list.forEach(function (e, index) {
      var c = def(e);
      if (!c.dmg) return;
      var sides = Number(c.dmg.slice(2)),
        rolls = [];
      for (var k = 0; k < e.stacks; k++) rolls.push(rollDie(sides, o.rng));
      var sum = rolls.reduce(function (a, v) {
        return a + v;
      }, 0);
      hits.push({
        index: index,
        id: e.id,
        name: c.name,
        die: c.dmg,
        rolls: rolls,
        floor: floor,
        stacks: e.stacks,
        total: sum + floor * e.stacks,
        type: c.type,
      });
    });
    copy(list).forEach(function (e) {
      if (timed(e)) e.rounds--;
      if (e.rounds === 0) ended.push(nameOf(e));
      else out.push(e);
    });
    return { list: out, hits: hits, ended: ended };
  }
  var EVENTS = {
    combat: ['combat'],
    rest: ['hour', 'combat'],
    roll: ['roll'],
    rollAttack: ['roll'],
    slot: ['hit'],
    healed: ['heal'],
  };
  /** The list after an event: { list, ended: [names] }. A roll also takes one stack off each `check` debuff. */
  function endOn(list, event) {
    if (typeof event !== 'string' || !HAS.call(EVENTS, event)) fail();
    var kinds = EVENTS[event],
      roll = kinds[0] === 'roll',
      ended = [],
      out = [];
    copy(list).forEach(function (e) {
      var u = def(e).until;
      if (roll && u === 'check') e.stacks--;
      if (kinds.indexOf(u) >= 0 || e.stacks === 0) ended.push(nameOf(e));
      else out.push(e);
    });
    return { list: out, ended: ended };
  }
  /** The check penalty from debuffs: { v, parts: [{ v, t }] }. */
  function penalty(list) {
    var parts = [];
    list.forEach(function (e) {
      var c = def(e);
      if (c.pen) parts.push({ v: c.pen * e.stacks, t: c.name });
    });
    return {
      v: parts.reduce(function (a, p) {
        return a + p.v;
      }, 0),
      parts: parts,
    };
  }
  /** Names of the debuffs forcing Disadvantage on this d20 roll (attack: an attack or spell roll). */
  function forcesDis(list, attack) {
    return list
      .filter(function (e) {
        var d = def(e).dis;
        return d === 'all' || d === 'next' || (d === 'attack' && !!attack);
      })
      .map(nameOf);
  }
  function noHeal(list) {
    return list.some(function (e) {
      return def(e).noHeal;
    });
  }
  /** For the mob board: Disadvantage from any debuff that gives it, and the penalty as a positive number. */
  function mobPenalty(list) {
    return {
      dis: list.some(function (e) {
        return !!def(e).dis;
      }),
      minus: 0 - penalty(list).v, // never -0
    };
  }

  // ---------------------------------------------------------------- stored lists (DCCPlay.sanitize)
  function bad(strict) {
    if (strict) throw new Error('bad');
    return null;
  }
  // One stored entry checked field by field, or null (dropped) / Error('bad') when strict
  function cleanOne(x, strict, seen) {
    var e = obj(x);
    if (!e || typeof e.id !== 'string') return bad(strict);
    var custom = e.id === 'custom',
      c = custom ? null : find(e.id);
    if (!custom && (!c || c.reminder || e.text !== undefined)) return bad(strict);
    var stackMax = c && c.stack ? MAX_STACKS : 1;
    if (!isInt(e.stacks, 1, stackMax)) return bad(strict);
    var counts = custom || TIMED.indexOf(c.until) >= 0;
    var rounds = e.rounds === undefined ? null : e.rounds;
    if (rounds !== null && (!counts || !isInt(rounds, 1, MAX_ROUNDS))) return bad(strict);
    if (c && counts && rounds === null) rounds = c.rounds;
    var text = custom && typeof e.text === 'string' ? e.text.trim() : '';
    if (custom && (!text || text.length > MAX_TEXT)) return bad(strict);
    var key = custom ? 'custom:' + text : e.id;
    if (seen.indexOf(key) >= 0) return bad(strict);
    seen.push(key);
    var out = { id: e.id, stacks: e.stacks, rounds: rounds };
    if (custom) out.text = text;
    return out;
  }
  /** A stored debuff list checked (bad entries dropped, or Error('bad') when strict), at most 30 entries. */
  function clean(list, strict) {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list)) return bad(strict) || [];
    if (list.length > MAX_LIST && strict) throw new Error('bad');
    var seen = [],
      out = [];
    list.forEach(function (x) {
      var e = cleanOne(x, strict, seen);
      if (e) out.push(e);
    });
    return out.slice(0, MAX_LIST);
  }

  // ---------------------------------------------------------------- Popularity (Table 10, doc 11, doc 12)
  // Table 10 (doc 06): the change for each degree; the four big degrees need a pick, each with its own change
  var TABLE10 = {
    crit: { delta: null, picks: ['self', 'party'] },
    amazing: { delta: null, picks: ['self', 'party'] },
    success: { delta: 1 },
    near: { delta: 0 },
    fail: { delta: -1 },
    major: { delta: null, picks: ['two', 'one'] },
    critfail: { delta: null, picks: ['two', 'one'] },
  };
  var PICK_DELTA = { self: 2, party: 1, two: -2, one: -1 };
  var PICK_NOTES = {
    self: ', the host likes you',
    party: ' for the whole party',
    two: '',
    one: ', the host is annoyed',
  };
  var DEGREE_NAMES = {
    crit: 'Critical Hit',
    amazing: 'Amazing Success',
    success: 'Success',
    near: 'Near Miss',
    fail: 'Fail',
    major: 'Major Fail',
    critfail: 'Critical Fail',
  };
  function signed(n) {
    return n > 0 ? '+' + n : n < 0 ? '−' + -n : '0';
  }
  /** A show check's Popularity change: { delta, party, note }. Throws Error('invalid') for a missing or wrong pick. */
  function showDelta(degree, pick) {
    if (typeof degree !== 'string' || !HAS.call(TABLE10, degree)) fail();
    var row = TABLE10[degree];
    if (!row.picks) {
      if (pick !== undefined) fail();
      return { delta: row.delta, party: false, note: DEGREE_NAMES[degree] + ': ' + signed(row.delta) + ' Popularity' };
    }
    if (row.picks.indexOf(pick) < 0) fail();
    var d = PICK_DELTA[pick];
    return {
      delta: d,
      party: pick === 'party',
      note: DEGREE_NAMES[degree] + ': ' + signed(d) + ' Popularity' + PICK_NOTES[pick],
    };
  }
  var AWARDS = [
    { id: 'weapon', once: true, short: 'unusual weapon', label: 'Fights with an odd or unusual weapon' },
    {
      id: 'charisma',
      once: true,
      short: 'Charisma 10 or more',
      needs: { stat: 'CHA', min: 10 },
      label: 'Charisma of 10 or more',
    },
    {
      id: 'entertaining',
      once: false,
      short: 'entertaining solution',
      label: 'Solved a problem in an entertaining way',
    },
    { id: 'event', once: false, short: 'bold or wild moment', label: 'Another bold, brave or wild moment' },
  ];
  var LOSSES = [
    { id: 'plainWeapon', short: 'plain weapon', label: 'Kept to one big, plain weapon most of the floor' },
    { id: 'lowCharisma', short: 'Charisma 5 or less', needs: { stat: 'CHA', max: 5 }, label: 'Charisma of 5 or less' },
    { id: 'boring', short: 'boring', label: 'Dodged hard fights and played it dull for over 30 hours' },
    { id: 'earlyStairs', short: 'early to the stairs', label: 'Went down the stairs more than 30 hours early' },
    { id: 'grinding', short: 'too much grinding', label: 'Grinding for over 15 of the last 30 hours' },
  ];
  function ids(list) {
    return list.map(function (a) {
      return a.id;
    });
  }
  function idList(v, allowed, strict) {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) return bad(strict) || [];
    var out = [];
    v.forEach(function (k) {
      if (allowed.indexOf(k) < 0 || out.indexOf(k) >= 0) bad(strict);
      else out.push(k);
    });
    return out;
  }
  /** A stored Popularity record checked: { awards: [ids], losses: [ids] }. */
  function cleanPop(o, strict) {
    if (o === undefined || o === null) return { awards: [], losses: [] };
    var p = obj(o) || bad(strict) || {};
    return { awards: idList(p.awards, ids(AWARDS), strict), losses: idList(p.losses, ids(LOSSES), strict) };
  }

  // ---------------------------------------------------------------- the roll feed (P3)
  /** Every crawler's log entries, newest first, at most opts.n (50), each marked app or typed with the crawler's name. */
  function feed(logs, crawlers, opts) {
    var o = opts || {},
      n = isInt(o.n, 1, 10000) ? o.n : 50,
      all = [];
    (crawlers || []).forEach(function (c) {
      var id = c.rec.id,
        log = logs && HAS.call(logs, id) && Array.isArray(logs[id]) ? logs[id] : [];
      if (o.cid !== undefined && o.cid !== id) return;
      log.forEach(function (e, pos) {
        var row = Object.assign({}, e, { source: e.typed === true ? 'typed' : 'app', name: c.rec.identity.name });
        all.push({ row: row, t: Number(e.t) || 0, pos: pos });
      });
    });
    all.sort(function (a, b) {
      return b.t - a.t || b.pos - a.pos;
    });
    return all.slice(0, n).map(function (a) {
      return a.row;
    });
  }

  return {
    CATALOGUE: CATALOGUE,
    MAX: { list: MAX_LIST, stacks: MAX_STACKS, rounds: MAX_ROUNDS, text: MAX_TEXT },
    find: find,
    add: add,
    remove: remove,
    tick: tick,
    endOn: endOn,
    penalty: penalty,
    forcesDis: forcesDis,
    noHeal: noHeal,
    mobPenalty: mobPenalty,
    clean: clean,
    TABLE10: TABLE10,
    showDelta: showDelta,
    AWARDS: AWARDS,
    LOSSES: LOSSES,
    cleanPop: cleanPop,
    feed: feed,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCEffects;
