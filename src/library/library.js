/* global DCCRules, DCCPlay, DCCEffects, TextEncoder, TextDecoder, atob, btoa, module, require */
/* DCC Crawler Tools: the GM's monster, item, encounter and loot library (DCCLibrary), spec workstream L, slice L1.
   Plain script, no imports, like the rules modules: defines the global DCCLibrary and also works under Node (require).
   Loaded after rules.js and play.js (the fifth file of dist/site/js/dcc-rules.js). Uses DCCPlay.applyDamage and
   DCCRules.modOf only. Pure: dice only from an injected rng (returns [0, 1)), no time, no I/O.
   Records are plain data: every text field is a capped string kept exactly as typed (trimmed), every number an
   integer in a range, unknown keys refused. The validators never throw and never write to a prototype: output is
   built from plain literals and only known keys are copied. The library ships empty: no records live here. */
var DCCLibrary = (function () {
  'use strict';
  var R = typeof DCCRules !== 'undefined' ? DCCRules : require('../rules/rules.js');
  var P = typeof DCCPlay !== 'undefined' ? DCCPlay : require('../rules/play.js');
  // DCCEffects loads before this file in dcc-rules.js; looked up when needed (W2-A AC1: a `use` debuff id)
  function FX() {
    return typeof DCCEffects !== 'undefined' ? DCCEffects : require('../rules/effects.js');
  }

  // ---------------------------------------------------------------- constants (spec L "Interfaces", "Records")

  var KINDS = ['mob', 'elite', 'boss', 'rival', 'npc'];
  var SIZES = [
    { n: 1, name: 'Tiny' },
    { n: 2, name: 'Small' },
    { n: 3, name: 'Petite' },
    { n: 4, name: 'Medium' },
    { n: 5, name: 'Large' },
    { n: 6, name: 'Huge' },
    { n: 7, name: 'Colossal' },
    { n: 8, name: 'Gargantuan' },
  ];
  var STATS = ['STR', 'INT', 'CON', 'DEX', 'CHA'];
  var ITEM_KINDS = ['weapon', 'armour', 'accessory', 'consumable', 'scroll', 'gear'];
  var TIERS = [
    { id: 'bronze', name: 'Bronze', benefits: 0 },
    { id: 'silver', name: 'Silver', benefits: 1 },
    { id: 'gold', name: 'Gold', benefits: 2 },
    { id: 'platinum', name: 'Platinum', benefits: 3 },
    { id: 'legendary', name: 'Legendary', benefits: 4 },
    { id: 'celestial', name: 'Celestial', benefits: 5 },
  ];
  var THREATS = ['weak', 'moderate', 'strong', 'overwhelming'];
  var SHAPES = ['single', 'cone', 'line', 'burst', 'aura'];
  var SLOTS = [
    'none',
    'head',
    'torso',
    'arms',
    'hands',
    'held1',
    'held2',
    'legs',
    'feet',
    'back',
    'face',
    'eyes',
    'ears',
    'neck',
    'cape',
    'wrist',
    'ring',
    'nipple',
    'piercing',
    'waist',
    'knees',
    'tail',
    'other',
  ];
  var STATUSES = ['ready', 'in_play', 'done'];
  var WHENS = ['equipped', 'carried', 'used'];
  var DICE = [2, 4, 6, 8, 10, 12, 20, 100];

  // The benefit kinds per item type (d6 results 1-6), in our own words (spec L "BENEFIT_TABLES").
  var B = {
    stat: { id: 'stat', name: '+X Stat' },
    skill: { id: 'skill', name: '+X Skill ranks' },
    buff: { id: 'buff', name: 'A buff' },
    passive: { id: 'passive', name: 'A passive skill at Floor rank' },
    spell: { id: 'spell', name: 'A built-in spell with a cooldown' },
    unique: { id: 'unique', name: 'Something unique' },
    resist: { id: 'resist', name: 'Resistance to one damage type' },
    dr: { id: 'dr', name: '+1 DR' },
    recovery: { id: 'recovery', name: 'Full Health or Mana once per Floor' },
    // Spec X5 decision (1): extra Hotlist slots while worn; on no d6 table, the GM picks it in the item form
    hotlist: { id: 'hotlist', name: '+X Hotlist slots' },
  };
  var GENERAL = [B.stat, B.skill, B.buff, B.passive, B.spell, B.unique];
  var BENEFIT_TABLES = {
    weapon: GENERAL,
    gear: GENERAL,
    consumable: GENERAL,
    scroll: GENERAL,
    armour: [B.stat, B.skill, B.buff, B.resist, B.dr, B.unique],
    accessory: [B.stat, B.skill, B.buff, B.recovery, B.spell, B.unique],
  };
  var BENEFIT_KINDS = Object.keys(B);
  // Spec X5-AC6: the kinds the item form offers per item type: the d6 table, plus the ones on no table
  var BENEFIT_PICKS = {};
  Object.keys(BENEFIT_TABLES).forEach(function (k) {
    BENEFIT_PICKS[k] = BENEFIT_TABLES[k].concat(['armour', 'accessory', 'gear'].indexOf(k) >= 0 ? [B.hotlist] : []);
  });
  // Every benefit kind's name, by id ('+X Hotlist slots' for hotlist)
  var BENEFIT_NAMES = {};
  BENEFIT_KINDS.forEach(function (k) {
    BENEFIT_NAMES[k] = B[k].name;
  });
  // Spec X5 decision (1): a hotlist benefit's x, a whole number of slots
  var HOTLIST_X = { min: 1, max: 10 };

  // Caps (spec L "Records (v 1)", "Share codes")
  var LIMITS = {
    name: 60,
    short: 40,
    text: 500,
    notes: 1000,
    description: 2000,
    damageTypes: 8,
    attacks: 8,
    special: 8,
    reminders: 8,
    entries: 12,
    encounterCount: 40,
    lootEntries: 50,
    id: 64,
    code: 8192,
  };

  // Mobs per party size 2-7 (spec L "threatCount")
  var THREAT_TABLE = {
    weak: [1, 2, 2, 3, 3, 4],
    moderate: [2, 3, 4, 5, 6, 7],
    strong: [3, 5, 6, 8, 9, 11],
    overwhelming: [4, 6, 8, 10, 12, 14],
  };
  var CODE_PREFIX = { monster: 'DMN1.', item: 'DIT1.', encounter: 'DEN1.' };
  var MAX_ERRORS = 50;

  // ---------------------------------------------------------------- helpers

  var HAS = Object.prototype.hasOwnProperty;
  /** Own property only: inherited names ("constructor", "__proto__") never match. */
  function own(o, k) {
    return o !== null && typeof o === 'object' && HAS.call(o, k) ? o[k] : undefined;
  }
  /** A plain object (literal or null prototype), not an array, Date, Map or other instance. */
  function isPlain(v) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    var proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  }
  function isInt(v) {
    return typeof v === 'number' && Number.isInteger(v);
  }
  function join(path, key) {
    return path === '' ? String(key) : path + '.' + key;
  }
  /** An integer in lo..hi from a number, else dflt (lenient reads for views, never for validation). */
  function num(v, lo, hi, dflt) {
    return isInt(v) && v >= lo && v <= hi ? v : dflt;
  }
  function str(v) {
    return typeof v === 'string' ? v : '';
  }
  function arr(v) {
    return Array.isArray(v) ? v : [];
  }
  function tierOf(id) {
    for (var i = 0; i < TIERS.length; i++) if (TIERS[i].id === id) return TIERS[i];
    return null;
  }

  // ---------------------------------------------------------------- validation core (AC2, AC3)
  // Each checker reads one own key of `o`, records { path, code } on a failure and returns the normalised value
  // (or the default when the key is absent). A missing key is `undefined` or `null`.

  function Ctx() {
    this.errors = [];
  }
  Ctx.prototype.err = function (path, code) {
    if (this.errors.length < MAX_ERRORS) this.errors.push({ path: path, code: code });
  };

  /** `v` is a plain object with only `known` keys; unknown keys are each refused (`unknown`). */
  function shape(v, path, known, c) {
    if (!isPlain(v)) {
      c.err(path, 'type');
      return false;
    }
    var keys = Object.keys(v);
    for (var i = 0; i < keys.length && c.errors.length < MAX_ERRORS; i++) {
      if (known.indexOf(keys[i]) < 0) c.err(join(path, keys[i]), 'unknown');
    }
    return true;
  }
  function absent(v) {
    return v === undefined || v === null;
  }
  /** Text of min..max chars after trimming; required text may not be empty. */
  function text(o, key, path, max, req, c) {
    var v = own(o, key),
      p = join(path, key);
    if (absent(v)) {
      if (req) c.err(p, 'required');
      return '';
    }
    return textValue(v, p, max, req, c);
  }
  function textValue(v, p, max, req, c) {
    if (typeof v !== 'string') {
      c.err(p, 'type');
      return '';
    }
    // Size first: a huge string is refused without being walked or copied
    if (v.length > max * 4 + 64) {
      c.err(p, 'length');
      return '';
    }
    var t = v.trim();
    if (req && t === '') c.err(p, 'required');
    else if (t.length > max) c.err(p, 'length');
    return t;
  }
  /** An integer in lo..hi. Numbers as strings, NaN, Infinity and fractions are `type`. */
  function int(o, key, path, lo, hi, req, dflt, c) {
    var v = own(o, key),
      p = join(path, key);
    if (absent(v)) {
      if (req) c.err(p, 'required');
      return dflt;
    }
    if (!isInt(v)) {
      c.err(p, 'type');
      return dflt;
    }
    if (v < lo || v > hi) {
      c.err(p, 'range');
      return dflt;
    }
    return v;
  }
  function bool(o, key, path, c) {
    var v = own(o, key);
    if (absent(v)) return false;
    if (typeof v !== 'boolean') {
      c.err(join(path, key), 'type');
      return false;
    }
    return v;
  }
  /** One of `list` (exact match). */
  function oneOf(o, key, path, list, req, dflt, c) {
    var v = own(o, key),
      p = join(path, key);
    if (absent(v)) {
      if (req) c.err(p, 'required');
      return dflt;
    }
    if (typeof v !== 'string') {
      c.err(p, 'type');
      return dflt;
    }
    if (list.indexOf(v) < 0) {
      c.err(p, 'enum');
      return dflt;
    }
    return v;
  }
  /** A list of at most `max` items, each checked by `each(item, path)`. Over the cap is `too_many`. */
  function list(o, key, path, max, each, c) {
    var v = own(o, key),
      p = join(path, key);
    if (absent(v)) return [];
    if (!Array.isArray(v)) {
      c.err(p, 'type');
      return [];
    }
    if (v.length > max) {
      c.err(p, 'too_many');
      return [];
    }
    var out = [];
    for (var i = 0; i < v.length; i++) out.push(each(v[i], join(p, i)));
    return out;
  }
  /** A sub-object with only `known` keys; `fill(sub, path)` reads its fields ({} when absent, so defaults fill). */
  function sub(o, key, path, known, fill, c) {
    var v = own(o, key),
      p = join(path, key);
    if (absent(v)) return fill({}, p);
    if (!shape(v, p, known, c)) return fill({}, p);
    return fill(v, p);
  }
  /** `v`: absent fills 1; anything else must be the number 1. */
  function version(o, c) {
    var v = own(o, 'v');
    if (absent(v)) return 1;
    if (!isInt(v)) c.err('v', 'type');
    else if (v !== 1) c.err('v', 'range');
    return 1;
  }
  /** Dice text that parses (AC4); stored in canonical form. */
  function diceText(o, key, path, req, c) {
    var v = own(o, key),
      p = join(path, key);
    if (absent(v)) {
      if (req) c.err(p, 'required');
      return '';
    }
    if (typeof v !== 'string') {
      c.err(p, 'type');
      return '';
    }
    var d = v.length <= 64 ? parseDice(v) : { ok: false };
    if (!d.ok) {
      c.err(p, 'dice');
      return '';
    }
    return formatDice(d);
  }
  /** An optional id-like text of 1-64 chars (absent stays absent: returns undefined). */
  function optId(o, key, path, c) {
    var v = own(o, key);
    if (absent(v)) return undefined;
    var t = textValue(v, join(path, key), LIMITS.id, true, c);
    return t;
  }
  function run(input, check) {
    var c = new Ctx();
    try {
      var value = check(input, c);
      return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, value: value };
    } catch (e) {
      // A safety net for inputs no check foresaw (a throwing getter or Proxy): refused, never thrown.
      return { ok: false, errors: c.errors.length ? c.errors : [{ path: '', code: 'type' }] };
    }
  }

  // ---------------------------------------------------------------- monster (AC2, AC3)

  var MONSTER_KEYS = [
    'v',
    'name',
    'where',
    'kind',
    'size',
    'type',
    'level',
    'hb',
    'dr',
    'surprise',
    'evade',
    'move',
    'stats',
    'resist',
    'vuln',
    'immune',
    'attacks',
    'special',
    'loot',
    'description',
    'aiText',
  ];
  var ATTACK_KEYS = ['name', 'hit', 'dmg', 'dmgF', 'type', 'shape', 'range', 'splash', 'debuff'];

  /** A { n, f } number: n 0-40, f a boolean (the Floor is added when shown or used). */
  function floorNum(o, key, path, c) {
    return sub(
      o,
      key,
      path,
      ['n', 'f'],
      function (s, p) {
        return { n: int(s, 'n', p, 0, 40, false, 0, c), f: bool(s, 'f', p, c) };
      },
      c,
    );
  }

  function checkMonster(o, c) {
    if (!shape(o, '', MONSTER_KEYS, c)) return null;
    var out = {
      v: version(o, c),
      name: text(o, 'name', '', LIMITS.name, true, c),
      where: text(o, 'where', '', LIMITS.short, false, c),
      kind: oneOf(o, 'kind', '', KINDS, true, '', c),
      size: int(o, 'size', '', 1, 8, false, 4, c),
      type: text(o, 'type', '', LIMITS.short, false, c),
      level: int(o, 'level', '', 0, 50, false, 1, c),
      hb: sub(
        o,
        'hb',
        '',
        ['slots', 'each'],
        function (s, p) {
          return { slots: int(s, 'slots', p, 1, 40, false, 1, c), each: int(s, 'each', p, 1, 20, false, 1, c) };
        },
        c,
      ),
      dr: floorNum(o, 'dr', '', c),
      surprise: floorNum(o, 'surprise', '', c),
      evade: floorNum(o, 'evade', '', c),
      move: sub(
        o,
        'move',
        '',
        ['ft', 'step', 'note'],
        function (s, p) {
          return {
            ft: int(s, 'ft', p, 0, 300, false, 30, c),
            step: bool(s, 'step', p, c),
            note: text(s, 'note', p, LIMITS.short, false, c),
          };
        },
        c,
      ),
      stats: sub(
        o,
        'stats',
        '',
        STATS,
        function (s, p) {
          var st = {};
          STATS.forEach(function (k) {
            st[k] = int(s, k, p, 1, 20, false, 1, c);
          });
          return st;
        },
        c,
      ),
      resist: [],
      vuln: [],
      immune: [],
      attacks: [],
      special: [],
      loot: '',
      description: '',
    };
    // Damage types: none repeated within or across the three lists (case-insensitive)
    var seen = [];
    ['resist', 'vuln', 'immune'].forEach(function (k) {
      out[k] = list(
        o,
        k,
        '',
        LIMITS.damageTypes,
        function (v, p) {
          var t = textValue(v, p, LIMITS.short, true, c);
          var low = t.toLowerCase();
          if (t !== '' && seen.indexOf(low) >= 0) c.err(p, 'duplicate');
          else seen.push(low);
          return t;
        },
        c,
      );
    });
    out.attacks = list(
      o,
      'attacks',
      '',
      LIMITS.attacks,
      function (a, p) {
        if (!shape(a, p, ATTACK_KEYS, c)) return null;
        return {
          name: text(a, 'name', p, LIMITS.name, true, c),
          hit: floorNum(a, 'hit', p, c),
          dmg: diceText(a, 'dmg', p, true, c),
          dmgF: bool(a, 'dmgF', p, c),
          type: text(a, 'type', p, LIMITS.short, false, c),
          shape: oneOf(a, 'shape', p, SHAPES, false, 'single', c),
          range: text(a, 'range', p, LIMITS.short, false, c),
          splash: bool(a, 'splash', p, c),
          debuff: text(a, 'debuff', p, LIMITS.short, false, c),
        };
      },
      c,
    );
    out.special = list(
      o,
      'special',
      '',
      LIMITS.special,
      function (s, p) {
        if (!shape(s, p, ['name', 'text'], c)) return null;
        return { name: text(s, 'name', p, LIMITS.name, true, c), text: text(s, 'text', p, LIMITS.text, false, c) };
      },
      c,
    );
    out.loot = text(o, 'loot', '', LIMITS.text, false, c);
    // Q1: the GM's own description, GM-only (never in DCCCombat.playerView)
    out.description = text(o, 'description', '', LIMITS.description, false, c);
    aiText(o, '', out, c);
    return out;
  }
  /** Spec X1-AC1: the optional player-facing "System AI says" text, at most 500 characters after trimming. Left out
      of `out` when absent or blank, so records without it (and their share codes) are unchanged. */
  function aiText(o, path, out, c) {
    if (absent(own(o, 'aiText'))) return;
    var t = text(o, 'aiText', path, LIMITS.text, false, c);
    if (t !== '') out.aiText = t;
  }
  /** AC2, AC3: a monster record -> { ok, value } or { ok: false, errors }. Required: name, kind. */
  function validateMonster(obj) {
    return run(obj, checkMonster);
  }

  // ---------------------------------------------------------------- item (AC2, AC3)

  var ITEM_KEYS = [
    'v',
    'name',
    'kind',
    'tier',
    'slot',
    'weapon',
    'dr',
    'benefits',
    'uses',
    'description',
    'weight',
    'use',
    'aiText',
    'rest',
  ];
  // Spec GC: an item's Rest effect. Each rest's time is one of these (seconds: the normal time, shorter, or 0 for
  // instant); `when` it works and `who` it helps. The same steps as DCCClock.REST_STEPS (clock.js loads after this).
  var REST_KEYS = ['short', 'long', 'day', 'when', 'who'];
  var REST_STEPS = { short: [7200, 3600, 1800, 0], long: [28800, 14400, 7200, 0], day: [108000, 54000, 0] };
  // Spec W2-A AC1: what an item does when used. effect is required; dice for heal, mana and damage; damageType for
  // damage; area, debuff and rounds for damage and debuff (debuff and rounds: debuff only)
  // W2-D AC2: rank, a damage scroll's cast rank (1..15)
  var USE_KEYS = ['effect', 'dice', 'damageType', 'targets', 'area', 'debuff', 'rounds', 'rank'];
  var USE_EFFECTS = ['heal', 'mana', 'damage', 'debuff'];
  var USE_TARGETS = ['self', 'allies', 'enemies', 'any'];
  // Spec K3c: the weight band ids, in the order of DCCKit.WEIGHTS (kit.js loads after this file)
  var WEIGHT_IDS = ['light', 'medium', 'heavy', 'veryheavy', 'massive', 'colossal', 'unliftable'];
  var WEAPON_KEYS = ['skill', 'stat', 'dmgStat', 'die', 'type', 'range', 'reminders'];
  var BENEFIT_KEYS = ['kind', 'stat', 'skill', 'text', 'x', 'when'];
  var PERCENT = /^[+-]?\d{1,3}%$/;

  function checkItem(o, c) {
    if (!shape(o, '', ITEM_KEYS, c)) return null;
    var out = {
      v: version(o, c),
      name: text(o, 'name', '', LIMITS.name, true, c),
      kind: oneOf(o, 'kind', '', ITEM_KINDS, true, '', c),
      tier: oneOf(o, 'tier', '', TIERS.map(idOf), true, '', c),
      slot: oneOf(o, 'slot', '', SLOTS, false, 'none', c),
    };
    var w = own(o, 'weapon');
    if (!absent(w)) {
      // Weapon fields only on a weapon (AC2)
      if (out.kind !== 'weapon') c.err('weapon', 'unknown');
      else if (shape(w, 'weapon', WEAPON_KEYS, c)) {
        out.weapon = {
          skill: text(w, 'skill', 'weapon', LIMITS.short, false, c),
          stat: oneOf(w, 'stat', 'weapon', STATS, true, '', c),
          dmgStat: oneOf(w, 'dmgStat', 'weapon', STATS.concat(['']), false, '', c),
          die: diceText(w, 'die', 'weapon', true, c),
          type: text(w, 'type', 'weapon', LIMITS.short, false, c),
          range: text(w, 'range', 'weapon', LIMITS.short, false, c),
          reminders: list(
            w,
            'reminders',
            'weapon',
            LIMITS.reminders,
            function (v, p) {
              return textValue(v, p, LIMITS.short, true, c);
            },
            c,
          ),
        };
      }
    }
    out.dr = int(o, 'dr', '', 0, 20, false, 0, c);
    var tier = tierOf(out.tier);
    var max = tier ? tier.benefits : LIMITS.reminders;
    var bs = own(o, 'benefits');
    if (Array.isArray(bs) && bs.length > max && bs.length <= LIMITS.reminders) {
      // More benefits than the tier allows (AC2): reported here, the entries still checked
      c.err('benefits', 'too_many');
    }
    out.benefits = list(
      o,
      'benefits',
      '',
      LIMITS.reminders,
      function (b, p) {
        if (!shape(b, p, BENEFIT_KEYS, c)) return null;
        var r = { kind: oneOf(b, 'kind', p, BENEFIT_KINDS, true, '', c) };
        if (!absent(own(b, 'stat'))) r.stat = text(b, 'stat', p, LIMITS.short, true, c);
        if (!absent(own(b, 'skill'))) r.skill = text(b, 'skill', p, LIMITS.short, true, c);
        if (!absent(own(b, 'text'))) r.text = text(b, 'text', p, LIMITS.text, true, c);
        var x = own(b, 'x');
        if (r.kind === 'hotlist') {
          // Spec X5-AC1: a whole number of slots, 1-10 (a percentage or a string is `type`), only when equipped
          r.x = int(b, 'x', p, HOTLIST_X.min, HOTLIST_X.max, true, HOTLIST_X.min, c);
          r.when = oneOf(b, 'when', p, ['equipped'], false, 'equipped', c);
          return r;
        }
        if (absent(x)) r.x = 0;
        else if (typeof x === 'string') {
          var t = x.trim();
          if (PERCENT.test(t)) r.x = t;
          else c.err(join(p, 'x'), 'type');
        } else r.x = int(b, 'x', p, -99, 99, false, 0, c);
        r.when = oneOf(b, 'when', p, WHENS, false, 'equipped', c);
        return r;
      },
      c,
    );
    out.uses = int(o, 'uses', '', 0, 99, false, 0, c);
    out.description = text(o, 'description', '', LIMITS.text, false, c);
    // Spec K3c: optional, left out when absent so existing records and codes are unchanged
    if (!absent(own(o, 'weight'))) out.weight = oneOf(o, 'weight', '', WEIGHT_IDS, false, '', c);
    // Spec W2-A AC1: optional, left out when absent so existing records and codes are unchanged
    if (!absent(own(o, 'use')) && shape(own(o, 'use'), 'use', USE_KEYS, c))
      out.use = checkUse(own(o, 'use'), c, out.kind);
    aiText(o, '', out, c);
    // Spec GC: optional, left out when absent (and when it changes no rest) so existing records are unchanged
    if (!absent(own(o, 'rest')) && shape(own(o, 'rest'), 'rest', REST_KEYS, c)) {
      var rest = checkRest(own(o, 'rest'), c);
      if (rest) out.rest = rest;
    }
    return out;
  }
  /** Spec GC: an item's Rest effect, normalised: the rests it shortens, when it works and who it helps; null if none. */
  function checkRest(r, c) {
    var out = {},
      any = false;
    Object.keys(REST_STEPS).forEach(function (k) {
      if (absent(own(r, k))) return;
      var v = own(r, k);
      if (REST_STEPS[k].indexOf(v) < 0) return c.err(join('rest', k), 'range');
      if (v !== REST_STEPS[k][0]) {
        out[k] = v;
        any = true;
      }
    });
    out.when = oneOf(r, 'when', 'rest', ['carried', 'equipped'], false, 'carried', c);
    out.who = oneOf(r, 'who', 'rest', ['owner', 'party'], false, 'owner', c);
    return any ? out : null;
  }
  // A field the effect does not use is refused `unknown`, like weapon fields on an item that is not a weapon
  function notFor(u, key, ok, c) {
    if (!ok && !absent(own(u, key))) c.err(join('use', key), 'unknown');
    return ok;
  }
  /** Spec W2-A AC1: an item's `use`, normalised: effect, targets (default by effect) and only the fields it uses. */
  function checkUse(u, c, kind) {
    var effect = oneOf(u, 'effect', 'use', USE_EFFECTS, true, '', c),
      out = { effect: effect },
      dmg = effect === 'damage',
      deb = effect === 'debuff';
    // Without a known effect the other fields can't be judged: only the effect's own error is reported
    if (!effect) return out;
    if (notFor(u, 'dice', !deb, c)) out.dice = diceText(u, 'dice', 'use', true, c);
    if (notFor(u, 'damageType', dmg, c) && !absent(own(u, 'damageType'))) {
      out.damageType = text(u, 'damageType', 'use', LIMITS.short, false, c);
    }
    out.targets = oneOf(u, 'targets', 'use', USE_TARGETS, false, dmg || deb ? 'enemies' : 'allies', c);
    if (notFor(u, 'area', dmg || deb, c)) out.area = bool(u, 'area', 'use', c);
    if (notFor(u, 'debuff', deb, c)) out.debuff = oneOf(u, 'debuff', 'use', debuffIds(), true, '', c);
    if (notFor(u, 'rounds', deb, c)) out.rounds = int(u, 'rounds', 'use', 0, 99, false, 0, c);
    // W2-D AC2: left out when absent (the server reads rank 1)
    if (notFor(u, 'rank', dmg && kind === 'scroll', c) && !absent(own(u, 'rank'))) {
      out.rank = int(u, 'rank', 'use', 1, 15, true, 1, c);
    }
    return out;
  }
  function debuffIds() {
    return FX().CATALOGUE.map(idOf);
  }
  function idOf(t) {
    return t.id;
  }
  /** AC2, AC3: an item record. Required: name, kind, tier. At most the tier's benefits (`too_many`). */
  function validateItem(obj) {
    return run(obj, checkItem);
  }

  // ---------------------------------------------------------------- encounter and loot table (AC2, AC3)

  var ENCOUNTER_KEYS = ['v', 'name', 'floor', 'threat', 'status', 'entries', 'notes', 'partyId'];

  function checkEncounter(o, c) {
    if (!shape(o, '', ENCOUNTER_KEYS, c)) return null;
    var out = {
      v: version(o, c),
      name: text(o, 'name', '', LIMITS.name, true, c),
      floor: int(o, 'floor', '', 1, 99, true, 1, c),
      threat: oneOf(o, 'threat', '', THREATS, true, '', c),
      status: oneOf(o, 'status', '', STATUSES, false, 'ready', c),
    };
    out.entries = list(
      o,
      'entries',
      '',
      LIMITS.entries,
      function (e, p) {
        if (!shape(e, p, ['monsterId', 'count'], c)) return null;
        return {
          monsterId: text(e, 'monsterId', p, LIMITS.id, true, c),
          count: int(e, 'count', p, 1, 20, false, 1, c),
        };
      },
      c,
    );
    var total = 0;
    out.entries.forEach(function (e) {
      total += e ? e.count : 0;
    });
    if (total > LIMITS.encounterCount) c.err('entries', 'too_many');
    out.notes = text(o, 'notes', '', LIMITS.notes, false, c);
    var party = optId(o, 'partyId', '', c);
    if (party !== undefined) out.partyId = party;
    return out;
  }
  /** AC2, AC3: an encounter record. Required: name, floor, threat. At most 12 entries and 40 mobs. */
  function validateEncounter(obj) {
    return run(obj, checkEncounter);
  }

  function checkLoot(o, c) {
    if (!shape(o, '', ['v', 'name', 'tier', 'entries'], c)) return null;
    var out = {
      v: version(o, c),
      name: text(o, 'name', '', LIMITS.name, true, c),
      tier: oneOf(o, 'tier', '', TIERS.map(idOf).concat(['']), false, '', c),
    };
    out.entries = list(
      o,
      'entries',
      '',
      LIMITS.lootEntries,
      function (e, p) {
        if (!shape(e, p, ['text', 'weight', 'itemId', 'aiText'], c)) return null;
        var r = { text: text(e, 'text', p, LIMITS.text, true, c), weight: int(e, 'weight', p, 1, 100, false, 1, c) };
        var item = optId(e, 'itemId', p, c);
        if (item !== undefined) r.itemId = item;
        // Spec X1-AC2: an entry's own "System AI says" text, as on items
        aiText(e, p, r, c);
        return r;
      },
      c,
    );
    return out;
  }
  /** AC2, AC3: a loot table record. Required: name. At most 50 entries. */
  function validateLootTable(obj) {
    return run(obj, checkLoot);
  }

  // ---------------------------------------------------------------- dice text (AC4)

  var DICE_RE = /^(\d{1,2})d(\d{1,3})(?:([+-])(\d{1,2}))?$/;
  var BARE_RE = /^([+-]?)(\d{1,2})$/;
  /** AC4: 'NdM', 'NdM+K', 'NdM-K' or a bare 'K' -> { ok: true, count, die, bonus } (a bare K has count 0, die 0). */
  function parseDice(text) {
    if (typeof text !== 'string' || text.length > 64) return { ok: false };
    var t = text.replace(/\s+/g, '').replace(/−/g, '-').toLowerCase();
    var m = DICE_RE.exec(t);
    if (m) {
      var count = Number(m[1]),
        die = Number(m[2]),
        bonus = m[3] ? Number(m[4]) * (m[3] === '-' ? -1 : 1) : 0;
      if (count < 1 || count > 20 || DICE.indexOf(die) < 0) return { ok: false };
      return { ok: true, count: count, die: die, bonus: bonus };
    }
    m = BARE_RE.exec(t);
    if (m) return { ok: true, count: 0, die: 0, bonus: Number(m[2]) * (m[1] === '-' ? -1 : 1) };
    return { ok: false };
  }
  /** AC4: canonical text: '1d6+2', '2d8', '1d4-1', '3'. Takes a parsed object (or dice text). */
  function formatDice(p) {
    if (typeof p === 'string') p = parseDice(p);
    if (!p || typeof p !== 'object') return '';
    var bonus = isInt(p.bonus) ? p.bonus : 0;
    if (!(isInt(p.count) && p.count > 0 && isInt(p.die) && p.die > 0)) return String(bonus);
    return p.count + 'd' + p.die + (bonus > 0 ? '+' + bonus : bonus < 0 ? '-' + -bonus : '');
  }

  // ---------------------------------------------------------------- views and play (AC5, AC6)

  function floorOf(floor) {
    return num(floor, 1, 99, 1);
  }
  function plusF(v, floor) {
    return num(own(v, 'n'), 0, 9999, 0) + (own(v, 'f') === true ? floor : 0);
  }
  /** Damage text with the Floor added to its bonus (text that does not parse is kept as it is). */
  function damageAt(dmg, floor) {
    var d = parseDice(dmg);
    if (!d.ok) return str(dmg);
    d.bonus += floor;
    return formatDice(d);
  }
  function strList(v) {
    return arr(v).filter(function (x) {
      return typeof x === 'string';
    });
  }
  /** AC5: the monster's numbers at a Floor: each { n, f } -> n + (f ? floor : 0); damage + Floor when dmgF.
      Floor 1-99, else 1. Reads the record without changing it. */
  function atFloor(monster, floor) {
    var m = isPlain(monster) ? monster : {};
    var fl = floorOf(floor);
    var hb = own(m, 'hb'),
      mv = own(m, 'move'),
      st = own(m, 'stats');
    var size = num(own(m, 'size'), 1, 8, 4);
    var stats = {},
      mods = {};
    STATS.forEach(function (k) {
      stats[k] = num(own(st, k), 1, 20, 1);
      mods[k] = statMod(stats[k]);
    });
    return {
      name: str(own(m, 'name')),
      kind: str(own(m, 'kind')),
      floor: fl,
      size: size,
      sizeName: SIZES[size - 1].name,
      type: str(own(m, 'type')),
      level: num(own(m, 'level'), 0, 50, 1),
      slots: num(own(hb, 'slots'), 1, 40, 1),
      slotValue: num(own(hb, 'each'), 1, 20, 1),
      evade: plusF(own(m, 'evade'), fl),
      dr: plusF(own(m, 'dr'), fl),
      surprise: plusF(own(m, 'surprise'), fl),
      move: { ft: num(own(mv, 'ft'), 0, 300, 30), step: own(mv, 'step') === true, note: str(own(mv, 'note')) },
      stats: stats,
      mods: mods,
      resist: strList(own(m, 'resist')),
      vuln: strList(own(m, 'vuln')),
      immune: strList(own(m, 'immune')),
      attacks: arr(own(m, 'attacks')).map(function (a) {
        var dmg = str(own(a, 'dmg'));
        return {
          name: str(own(a, 'name')),
          hit: plusF(own(a, 'hit'), fl),
          damage: own(a, 'dmgF') === true ? damageAt(dmg, fl) : dmg,
          dmg: dmg,
          dmgF: own(a, 'dmgF') === true,
          type: str(own(a, 'type')),
          shape: str(own(a, 'shape')) || 'single',
          range: str(own(a, 'range')),
          splash: own(a, 'splash') === true,
          debuff: str(own(a, 'debuff')),
        };
      }),
      special: arr(own(m, 'special')).map(function (s) {
        return { name: str(own(s, 'name')), text: str(own(s, 'text')) };
      }),
      loot: str(own(m, 'loot')),
      description: str(own(m, 'description')),
      // Spec X1-AC4: the player-facing text ('' when absent)
      aiText: str(own(m, 'aiText')),
    };
  }

  /** Spec L "statMod": DCCRules.modOf. */
  function statMod(score) {
    return R.modOf(score);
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

  /** AC6: a combat-board mob from a monster at a Floor. `letter` is the mob's letter (or its 0-based index). */
  function mobFromMonster(monster, floor, letter) {
    var v = atFloor(monster, floor);
    return {
      letter: isInt(letter) && letter >= 0 ? letterAt(letter) : str(letter),
      name: v.name,
      slots: v.slots,
      slotValue: v.slotValue,
      slotsLost: 0,
      evade: v.evade,
      dr: v.dr,
      resist: v.resist.slice(),
      vuln: v.vuln.slice(),
      immune: v.immune.slice(),
      debuffs: [],
    };
  }

  function hasType(list, type) {
    return arr(list).some(function (t) {
      return typeof t === 'string' && t.trim().toLowerCase() === type;
    });
  }
  /** AC6: damage on a mob: mode from its lists by type (immune > vulnerable > resist, case-insensitive), then
      DCCPlay.applyDamage. slotsLost capped at slots; the input mob is not changed. -> { mob, working, slots } */
  function damageMob(mob, amount, type) {
    var m = isPlain(mob) ? mob : {};
    var t = str(type).trim().toLowerCase();
    var mode = 'normal';
    if (t !== '') {
      if (hasType(own(m, 'immune'), t)) mode = 'immune';
      else if (hasType(own(m, 'vuln'), t)) mode = 'vuln';
      else if (hasType(own(m, 'resist'), t)) mode = 'resist';
    }
    var r = P.applyDamage({ amount: amount, dr: own(m, 'dr'), slotValue: own(m, 'slotValue'), mode: mode });
    var copy = JSON.parse(JSON.stringify(m));
    var slots = num(own(m, 'slots'), 0, 9999, 0);
    copy.slotsLost = Math.min(slots, num(own(m, 'slotsLost'), 0, 9999, 0) + r.slots);
    return { mob: copy, working: r.working, slots: r.slots };
  }

  // ---------------------------------------------------------------- encounters (AC7)

  /** AC7: mobs for a threat and party size (2-7; below counts as 2, above as 7) -> { count, orMore } or null. */
  function threatCount(threat, partySize) {
    if (typeof threat !== 'string' || !HAS.call(THREAT_TABLE, threat)) return null;
    var size = typeof partySize === 'number' && !isNaN(partySize) ? Math.floor(partySize) : 2;
    size = Math.max(2, Math.min(7, size));
    return { count: THREAT_TABLE[threat][size - 2], orMore: threat === 'overwhelming' };
  }

  function entryCount(e) {
    return num(own(e, 'count'), 0, 20, 0);
  }
  /** AC7: the letters each entry's mobs get, in order: [{count 2}, {count 2}] -> [['A','B'], ['C','D']]. */
  function letters(entries) {
    var next = 0;
    return arr(entries).map(function (e) {
      var out = [];
      for (var i = entryCount(e); i > 0; i--) out.push(letterAt(next++));
      return out;
    });
  }

  function lookup(byId, id) {
    if (typeof id !== 'string' || byId === null || typeof byId !== 'object') return undefined;
    if (typeof byId.get === 'function' && typeof byId.has === 'function') return byId.get(id);
    return own(byId, id);
  }
  /** AC7: what the party faces: { mobs, attacksPerRound, evadeRange, threat, suggested, missing }. Elites and
      bosses act once per crawler; entries naming an unknown monster are skipped and listed under `missing`. */
  function encounterSummary(encounter, monstersById, floor, partySize) {
    var enc = isPlain(encounter) ? encounter : {};
    var fl = floorOf(floor === undefined ? own(enc, 'floor') : floor);
    var size = num(partySize, 1, 99, 1);
    var out = { mobs: 0, attacksPerRound: 0, evadeRange: null, threat: str(own(enc, 'threat')), suggested: null };
    var missing = [];
    arr(own(enc, 'entries')).forEach(function (e) {
      var m = lookup(monstersById, own(e, 'monsterId'));
      var n = entryCount(e);
      if (!isPlain(m)) {
        missing.push(str(own(e, 'monsterId')));
        return;
      }
      var kind = own(m, 'kind');
      out.mobs += n;
      out.attacksPerRound += n * (kind === 'elite' || kind === 'boss' ? size : 1);
      var ev = atFloor(m, fl).evade;
      if (!out.evadeRange) out.evadeRange = [ev, ev];
      else out.evadeRange = [Math.min(out.evadeRange[0], ev), Math.max(out.evadeRange[1], ev)];
    });
    out.suggested = threatCount(out.threat, partySize);
    out.missing = missing;
    return out;
  }

  // ---------------------------------------------------------------- items and loot (AC8)

  /** AC8: the number of benefits a tier allows (0-5; unknown tier 0). */
  function benefitCount(tier) {
    var t = tierOf(tier);
    return t ? t.benefits : 0;
  }
  function needRng(rng) {
    if (typeof rng !== 'function') throw new Error('rng');
    return rng;
  }
  /** AC8: a d6 on the item kind's benefit table: roll = 1 + floor(rng() * 6) -> { roll, benefit } (null for an
      unknown kind). */
  function rollBenefit(itemKind, rng) {
    needRng(rng);
    if (typeof itemKind !== 'string' || !HAS.call(BENEFIT_TABLES, itemKind)) return null;
    var roll = Math.max(1, Math.min(6, 1 + Math.floor(rng() * 6)));
    return { roll: roll, benefit: BENEFIT_TABLES[itemKind][roll - 1] };
  }
  /** AC8: one entry of a loot table, picked by weight with one rng() call; null for an empty table. */
  function rollLoot(table, rng) {
    needRng(rng);
    var entries = arr(own(table, 'entries'));
    var total = 0;
    entries.forEach(function (e) {
      total += num(own(e, 'weight'), 1, 100, 0);
    });
    if (total === 0) return null;
    var r = Math.max(0, Math.min(total - 1, Math.floor(rng() * total)));
    for (var i = 0; i < entries.length; i++) {
      var w = num(own(entries[i], 'weight'), 1, 100, 0);
      if (r < w) return entries[i];
      r -= w;
    }
    return null; // not reached: r < total
  }

  // ---------------------------------------------------------------- share codes (AC9)

  function toBase64url(s) {
    var bytes = new TextEncoder().encode(s);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromBase64url(s) {
    if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error('invalid');
    var bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '===='.slice(0, (4 - (s.length % 4)) % 4));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  var VALIDATORS = { monster: validateMonster, item: validateItem, encounter: validateEncounter };
  /** A copy of a plain record without `id` and `owner` (codes never carry them). */
  function withoutIds(rec) {
    if (!isPlain(rec)) return rec;
    // A null-prototype copy keeps an own "__proto__" key as data, so the validator refuses it as unknown (AC3).
    var out = Object.create(null);
    Object.keys(rec).forEach(function (k) {
      if (k !== 'id' && k !== 'owner') out[k] = rec[k];
    });
    return out;
  }
  /** AC9: kind 'monster' | 'item' | 'encounter' -> 'DMN1.' / 'DIT1.' / 'DEN1.' + base64url of the validated
      record's JSON (no id or owner). null for an unknown kind, an invalid record or a code over 8 KiB. */
  function encode(kind, record) {
    if (typeof kind !== 'string' || !HAS.call(CODE_PREFIX, kind)) return null;
    var v = VALIDATORS[kind](withoutIds(record));
    if (!v.ok) return null;
    var code = CODE_PREFIX[kind] + toBase64url(JSON.stringify(v.value));
    return code.length > LIMITS.code ? null : code;
  }
  /** AC9: a share code -> { ok: true, kind, value } (validated, id and owner dropped) or
      { ok: false, code: 'prefix' | 'too_big' | 'invalid' }. */
  function decode(code) {
    if (typeof code !== 'string') return { ok: false, code: 'prefix' };
    var kind = null;
    Object.keys(CODE_PREFIX).forEach(function (k) {
      if (code.slice(0, 5) === CODE_PREFIX[k]) kind = k;
    });
    if (!kind) return { ok: false, code: 'prefix' };
    if (code.length > LIMITS.code) return { ok: false, code: 'too_big' };
    var raw;
    try {
      raw = JSON.parse(fromBase64url(code.slice(5).trim()));
    } catch (e) {
      return { ok: false, code: 'invalid' };
    }
    var v = VALIDATORS[kind](withoutIds(raw));
    return v.ok ? { ok: true, kind: kind, value: v.value } : { ok: false, code: 'invalid' };
  }

  // ---------------------------------------------------------------- item card (spec L "itemCard")

  var ITEM_KIND_NAMES = {
    weapon: 'Weapon',
    armour: 'Armour',
    accessory: 'Accessory',
    consumable: 'Consumable',
    scroll: 'Scroll',
    gear: 'Gear',
  };
  var SLOT_NAMES = {
    none: '',
    head: 'Head',
    torso: 'Torso',
    arms: 'Arms',
    hands: 'Hands',
    held1: 'One hand',
    held2: 'Two hands',
    legs: 'Legs',
    feet: 'Feet',
    back: 'Back',
    face: 'Face',
    eyes: 'Eyes',
    ears: 'Ears',
    neck: 'Neck',
    cape: 'Cape',
    wrist: 'Wrists',
    ring: 'Ring',
    nipple: 'Nipple rings',
    piercing: 'Piercings',
    waist: 'Waist',
    knees: 'Knees',
    tail: 'Tail',
    other: 'Other',
  };
  function signed(x) {
    return typeof x === 'number' ? (x >= 0 ? '+' + x : '-' + -x) : str(x);
  }
  /** A benefit kind's name ('+X Hotlist slots'), or '' for an unknown kind. */
  function benefitName(id) {
    var k = own(B, str(id));
    return k ? k.name : '';
  }
  /** A benefit as one line ('+2 DEX', '+4 Hotlist slots: four deep pockets', 'Glows (when carried)'). */
  function benefitLine(b) {
    var kind = own(B, str(own(b, 'kind')));
    var name = kind ? kind.name : '';
    var x = own(b, 'x');
    var line = '';
    if (kind === B.hotlist) line = signed(x) + ' Hotlist slots';
    else if (own(b, 'stat')) line = signed(x) + ' ' + own(b, 'stat');
    else if (own(b, 'skill')) line = signed(x) + ' ' + own(b, 'skill');
    if (own(b, 'text')) line = line ? line + ': ' + own(b, 'text') : own(b, 'text');
    if (!line) line = name;
    var when = str(own(b, 'when'));
    return when && when !== 'equipped' ? line + ' (when ' + when + ')' : line;
  }
  var USE_DEFAULT_TARGETS = { heal: 'allies', mana: 'allies', damage: 'enemies', debuff: 'enemies' };
  /** Spec W2-A AC2: an item's `use` as one short line ('heal 2d4', '1d4 piercing · area', 'Burned 2 rounds'); ''
      when the item has no valid `use`. A target group other than the effect's default is named at the end. */
  function useText(item) {
    var v = validateItem(item);
    var u = v.ok ? v.value.use : undefined;
    if (!u) return '';
    var head;
    if (u.effect === 'heal' || u.effect === 'mana') head = u.effect + ' ' + u.dice;
    else if (u.effect === 'damage') head = [u.dice, u.damageType].filter(Boolean).join(' ');
    else head = FX().find(u.debuff).name + (u.rounds ? ' ' + u.rounds + (u.rounds === 1 ? ' round' : ' rounds') : '');
    var parts = [head];
    if (u.area) parts.push('area');
    if (u.targets !== USE_DEFAULT_TARGETS[u.effect]) parts.push(u.targets);
    if (u.rank) parts.push('rank ' + u.rank);
    return parts.join(' · ');
  }
  /** Spec L "itemCard": plain strings for the item card preview (shown as text, never markup). */
  function itemCard(item) {
    var v = validateItem(item);
    var it = v.ok ? v.value : isPlain(item) ? item : {};
    var tier = tierOf(own(it, 'tier'));
    var w = own(it, 'weapon');
    var dr = num(own(it, 'dr'), 0, 20, 0),
      uses = num(own(it, 'uses'), 0, 99, 0);
    var line1 = [
      own(ITEM_KIND_NAMES, str(own(it, 'kind'))) || '',
      own(SLOT_NAMES, str(own(it, 'slot'))) || '',
      dr ? 'DR ' + dr : '',
      uses ? uses + (uses === 1 ? ' use' : ' uses') : '',
    ].filter(Boolean);
    var line2 = '';
    if (isPlain(w)) {
      var hit = [str(own(w, 'skill')), str(own(w, 'stat'))].filter(Boolean).join(' + ');
      var dmg = str(own(w, 'die')) + (own(w, 'dmgStat') ? ' + ' + own(w, 'dmgStat') : '');
      line2 = ['Hit: d20' + (hit ? ' + ' + hit : ''), 'Damage: ' + dmg + (own(w, 'type') ? ' ' + own(w, 'type') : '')]
        .concat(own(w, 'range') ? ['Range: ' + own(w, 'range')] : [])
        .join(' · ');
    } else {
      line2 = arr(own(it, 'benefits')).map(benefitLine).filter(Boolean).join(' · ');
    }
    var card = {
      title: str(own(it, 'name')),
      tier: tier ? tier.name : '',
      line1: line1.join(' · '),
      line2: line2,
      reminders: isPlain(w) ? strList(own(w, 'reminders')) : [],
      description: str(own(it, 'description')),
    };
    // W2-A AC2: "When used", only on an item that has a `use`
    var ut = useText(item);
    if (ut) card.use = ut;
    // X1: the player-facing "System AI says" text, only when the item has one
    var ai = str(own(it, 'aiText'));
    if (ai) card.aiText = ai;
    return card;
  }

  return {
    KINDS: KINDS,
    SIZES: SIZES,
    STATS: STATS,
    ITEM_KINDS: ITEM_KINDS,
    TIERS: TIERS,
    THREATS: THREATS,
    SHAPES: SHAPES,
    SLOTS: SLOTS,
    WEIGHT_IDS: WEIGHT_IDS,
    STATUSES: STATUSES,
    BENEFIT_TABLES: BENEFIT_TABLES,
    BENEFIT_KINDS: BENEFIT_KINDS,
    BENEFIT_NAMES: BENEFIT_NAMES,
    BENEFIT_PICKS: BENEFIT_PICKS,
    HOTLIST_X: HOTLIST_X,
    benefitName: benefitName,
    LIMITS: LIMITS,
    validateMonster: validateMonster,
    validateItem: validateItem,
    validateEncounter: validateEncounter,
    validateLootTable: validateLootTable,
    parseDice: parseDice,
    formatDice: formatDice,
    atFloor: atFloor,
    statMod: statMod,
    mobFromMonster: mobFromMonster,
    damageMob: damageMob,
    threatCount: threatCount,
    letters: letters,
    encounterSummary: encounterSummary,
    benefitCount: benefitCount,
    rollBenefit: rollBenefit,
    rollLoot: rollLoot,
    encode: encode,
    decode: decode,
    itemCard: itemCard,
    useText: useText,
    USE_EFFECTS: USE_EFFECTS,
    USE_TARGETS: USE_TARGETS,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCLibrary;
