/* global DCCRules, DCCPlay, DCCLibrary */
/* DCC Crawler Tools: gear, advancement and loot in play (DCCKit), spec workstream K, slice K1.
   Plain script, no imports, like the other rules modules: defines the global DCCKit and also works under Node
   (require). The sixth file of dist/site/js/dcc-rules.js. DCCRules, DCCPlay and DCCLibrary are found when first
   needed (the global first, else require), so the load order inside the bundle and play.js loading this file from
   its sanitize() don't matter. Pure: dice only from the injected rng; no time, no I/O.
   The crawler record's `kit`: { items: [{ id, item, qty, at, note, left?, applied? }], spells, gold, junk }. Items
   are workstream L item records. Only equipped gear changes numbers, and `applied` keeps exactly what equipping
   changed (after clamping), so unequipping takes back exactly that. apply() is the reducer half for the K ops,
   called by DCCActions.applyOp with its working object and helpers, so undo, ver, the log and the stamp work as
   for every other op. No item, loot or monster names live here. */
var DCCKit = (function () {
  'use strict';

  // The other rules modules, found once, when first needed (spec K "Interfaces")
  var M = null;
  function mods() {
    if (!M) {
      M =
        typeof DCCLibrary !== 'undefined'
          ? { R: DCCRules, P: DCCPlay, L: DCCLibrary }
          : { R: require('./rules.js'), P: require('./play.js'), L: require('../library/library.js') };
    }
    return M;
  }

  // ---------------------------------------------------------------- constants (spec K "Interfaces")
  var SINGLE_SLOTS = ['head', 'torso', 'arms', 'hands', 'held1', 'held2', 'legs', 'feet', 'back'];
  var ACCESSORY_SLOTS = [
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
  // Accessory slots that hold one item at most (doc 05: one belt and one cape; spec K3 decision (1))
  var ONE_ONLY = ['waist', 'cape'];
  var SLOTS = SINGLE_SLOTS.concat(ACCESSORY_SLOTS);
  var HELD = ['held1', 'held2'];
  var LIMITS = { items: 100, hotlist: 10, accessories: 10, qty: 999, note: 120, gold: 999999999, junk: 99999 };
  // Spec X5 decision (2): worn gear's hotlist benefits add slots, up to this many in all
  var HOTLIST_MAX = 20;
  // Boss tiers 1-6 (doc 06 section 8): the spec names the first and the last; the middle names are placeholders
  var BOSS_TIERS = [
    { n: 1, name: 'Neighborhood' },
    { n: 2, name: 'Borough' },
    { n: 3, name: 'City' },
    { n: 4, name: 'Province' },
    { n: 5, name: 'Country' },
    { n: 6, name: 'Floor' },
  ];
  var LEVEL_REASONS = ['hours', 'quest', 'boss', 'kill', 'grind', 'other'];
  var REASON_TEXT = {
    hours: 'hours played',
    quest: 'quest',
    boss: 'boss',
    kill: 'kill',
    grind: 'grind',
    other: 'other',
  };
  var OPS = [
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
    'levelSpend',
  ];
  // A crawler record's JSON stays at most this long, so its DCT1 code stays under DCCPlay.MAX_DCT1 (lead decision,
  // review-K1 (1))
  var MAX_RECORD = 42000;
  var ID = /^k[a-z0-9-]{1,30}$/;
  var BAD_KEYS = ['__proto__', 'constructor', 'prototype'];
  var HAS = Object.prototype.hasOwnProperty;
  // Upgrade reminders (doc 02 section 8): rank 5 on any Floor; 10 and 15 from Floor 3
  var UPGRADE_AT = [5, 10, 15];
  // A learned skill that isn't a book skill: stat to be set, like an own skill added in the tracker
  var NOT_BOOK = ['?', 'Utility', 'GM decides'];
  // A learned spell keeps its Spell kind, like skillAdd's (lead decision, review-K1 (7))
  var SPELL = ['INT', 'Spell', 'Evade'];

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
  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }
  function isInt(v, lo, hi) {
    return Number.isInteger(v) && v >= lo && v <= hi;
  }
  function own(o, k) {
    return HAS.call(o, k) ? o[k] : undefined;
  }
  function put(o, k, v) {
    Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  }
  function low(s) {
    return String(s).toLowerCase();
  }
  function byName(list, n) {
    return list.filter(function (k) {
      return low(k) === low(n);
    })[0];
  }
  /** An optional integer field: absent gives the default, anything else must be in range. */
  function opt(v, lo, hi, dflt) {
    if (v === undefined) return dflt;
    check(isInt(v, lo, hi));
    return v;
  }
  function optNote(v, dflt) {
    if (v === undefined) return dflt;
    check(typeof v === 'string' && v.length <= LIMITS.note);
    return v;
  }
  function empty() {
    return { items: [], spells: [], gold: 0, junk: 0 };
  }
  // A record from before workstream K has no kit: it reads as empty
  function kitView(r) {
    return r.kit || empty();
  }
  function kitOf(r) {
    r.kit = kitView(r);
    return r.kit;
  }
  function isSlot(at) {
    return SLOTS.indexOf(at) >= 0;
  }
  // An item may go in the slot its record names; held1 and held2 take any held item; slot none never
  function fits(item, slot) {
    return isSlot(slot) && (item.slot === slot || (HELD.indexOf(item.slot) >= 0 && HELD.indexOf(slot) >= 0));
  }
  // Uses left are kept for items with uses that aren't used up whole (consumables and scrolls lose quantity)
  function counted(item) {
    return item.uses > 0 && item.kind !== 'consumable' && item.kind !== 'scroll';
  }
  /** An item record checked by DCCLibrary.validateItem, without the library's id and owner; invalid otherwise. */
  function itemRecord(o) {
    return recordOf(mods().L.validateItem, o);
  }
  function recordOf(validate, o) {
    var src = o;
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      src = Object.create(null);
      Object.keys(o).forEach(function (k) {
        if (k !== 'id' && k !== 'owner') src[k] = o[k];
      });
    }
    var v = validate(src);
    return v.ok ? v.value : null;
  }
  function find(r, id) {
    var e = kitOf(r).items.filter(function (i) {
      return i.id === id;
    })[0];
    if (!e) fail('not_found');
    return e;
  }
  // Item ids are made here, from the party version and a counter shared by the op's working objects
  function newId(x, r) {
    var id;
    do {
      id = 'k' + x.s.version.toString(36) + '-' + (++x.ids.n).toString(36);
    } while (
      r.kit.items.some(function (i) {
        return i.id === id;
      })
    );
    return id;
  }
  function room(r) {
    if (kitOf(r).items.length >= LIMITS.items) fail('cap');
  }
  function size(r) {
    return JSON.stringify(r).length;
  }
  // A record past MAX_RECORD is refused `cap` (lead decision, review-K1 (1))
  function roomBytes(r) {
    if (size(r) > MAX_RECORD) fail('cap');
  }
  function newEntry(x, r, item, qty, note) {
    room(r);
    var e = { id: newId(x, r), item: item, qty: qty, at: 'pack', note: note };
    if (counted(item)) e.left = item.uses;
    r.kit.items.push(e);
    return e;
  }
  function hotCount(r) {
    var k = kitOf(r);
    return (
      k.spells.length +
      k.items.filter(function (i) {
        return i.at === 'hot';
      }).length
    );
  }
  // Spec X5 decision (1): the slots one benefit gives, when it is a hotlist benefit with a whole x of 1-10
  function pocketX(b) {
    return b.kind === 'hotlist' && b.when === 'equipped' && isInt(b.x, 1, 10) ? b.x : 0;
  }
  /** Spec X5-AC4: each worn item that gives Hotlist slots, in kit order: { id, name, x } with x the slots it adds
      (what is left under HOTLIST_MAX; an item past the cap adds 0 and is still listed). */
  function hotSources(r) {
    var left = HOTLIST_MAX - LIMITS.hotlist,
      out = [];
    kitView(r).items.forEach(function (e) {
      if (!isSlot(e.at)) return;
      var x = e.item.benefits.reduce(function (n, b) {
        return n + pocketX(b);
      }, 0);
      if (!x) return;
      var got = Math.min(x, left);
      left -= got;
      out.push({ id: e.id, name: e.item.name, x: got });
    });
    return out;
  }
  /** Spec X5-AC2: the crawler's Hotlist size: 10, plus the x of every hotlist benefit on an equipped item, at most
      20. */
  function hotlistCap(r) {
    return hotSources(r).reduce(function (n, s) {
      return n + s.x;
    }, LIMITS.hotlist);
  }
  function spellSkill(r, name) {
    return r.skills.filter(function (s) {
      return s.kind === 'Spell' && low(s.n) === low(name);
    })[0];
  }
  // A benefit's stat text ('STR' or 'Strength', any case) as a stat id, or ''
  function statKey(s) {
    var R = mods().R,
      t = low(String(s).trim());
    return R.STATS.filter(function (k) {
      return low(k) === t || low(R.STAT_NAMES[k]) === t;
    })[0];
  }
  // Only these change numbers: an equipped stat benefit with a whole x, and an equipped dr benefit (spec K decisions)
  function counts(b) {
    return (
      b.when === 'equipped' && (b.kind === 'dr' || (b.kind === 'stat' && Number.isInteger(b.x) && !!statKey(b.stat)))
    );
  }
  // The Attack skill on the sheet a weapon sets, when its die is one the tracker's custom weapons offer and no other
  // equipped weapon already sets that skill (the first one equipped keeps it, so each takes back exactly its own)
  function weaponSkill(r, item) {
    var w = item.weapon;
    if (!w || mods().P.DICE_CHOICES.indexOf(w.die) < 0) return '';
    var sk = r.skills.filter(function (s) {
      return s.kind === 'Attack' && low(s.n) === low(w.skill) && BAD_KEYS.indexOf(s.n) < 0;
    })[0];
    var taken = r.kit.items
      .map(function (i) {
        return (i.applied || {}).attack;
      })
      .filter(Boolean);
    return sk && !taken.some((a) => a.skill === sk.n) ? sk.n : '';
  }
  function attackOf(item) {
    var w = item.weapon,
      e = { die: w.die, stat: w.dmgStat };
    if (/ranged/i.test(w.range)) e.range = 'Ranged';
    return e;
  }

  // ---------------------------------------------------------------- equipping (spec K decisions, K1-AC4)
  /** Apply an item's equipped benefits to r; returns what actually changed, after clamping. */
  function putOn(r, item) {
    var R = mods().R,
      add = {},
      dr = item.dr,
      ap = { stats: {}, dr: 0, attack: null };
    R.STATS.forEach(function (k) {
      add[k] = 0;
    });
    item.benefits.filter(counts).forEach(function (b) {
      if (b.kind === 'dr') dr += Number.isInteger(b.x) && b.x !== 0 ? b.x : 1;
      else add[statKey(b.stat)] += b.x;
    });
    R.STATS.forEach(function (k) {
      var s = r.stats[k],
        was = s.enh;
      s.enh = clamp(was + add[k], 0, 999);
      if (s.enh !== was) ap.stats[k] = s.enh - was;
    });
    var d0 = r.state.dr,
      m0 = r.state.mana;
    r.state.dr = clamp(d0 + dr, 0, 999);
    ap.dr = r.state.dr - d0;
    // Max mana is the enhanced INT: mana above a lowered max is cut, and given back on unequip
    r.state.mana = Math.min(m0, r.stats.INT.enh);
    ap.mana = r.state.mana - m0;
    var sk = weaponSkill(r, item);
    if (sk) {
      var prev = own(r.attacks, sk);
      ap.attack = { skill: sk, prev: prev ? clone(prev) : null };
      r.attacks[sk] = attackOf(item);
    }
    return ap;
  }
  /** Take back exactly what equipping changed, and leave the entry unequipped (still in its place). */
  function takeOff(r, e) {
    var ap = e.applied;
    Object.keys(ap.stats).forEach(function (k) {
      r.stats[k].enh = clamp(r.stats[k].enh - ap.stats[k], 0, 999);
    });
    r.state.dr = clamp(r.state.dr - ap.dr, 0, 999);
    r.state.mana = clamp(r.state.mana - ap.mana, 0, r.stats.INT.enh);
    var a = ap.attack;
    if (a && a.prev) r.attacks[a.skill] = a.prev;
    else if (a) delete r.attacks[a.skill];
    delete e.applied;
  }
  function unequip(r, e) {
    if (e.applied) takeOff(r, e);
    if (isSlot(e.at)) e.at = 'pack';
  }
  function dropEntry(r, e) {
    unequip(r, e);
    r.kit.items = r.kit.items.filter(function (i) {
      return i !== e;
    });
  }
  /** Equip one of entry e into slot (checked by the caller): caps first, a full single slot's item to the pack. */
  function wear(x, r, e, slot) {
    var items = r.kit.items;
    if (ACCESSORY_SLOTS.indexOf(slot) >= 0) {
      var acc = items.filter(function (i) {
        return i !== e && ACCESSORY_SLOTS.indexOf(i.at) >= 0;
      });
      var twice =
        ONE_ONLY.indexOf(slot) >= 0 &&
        acc.some(function (i) {
          return i.at === slot;
        });
      if (acc.length >= LIMITS.accessories || twice) fail('cap');
    }
    unequip(r, e);
    var split = e.qty > 1;
    if (split) {
      // One of a stack is equipped; the rest stay where the stack was
      var rest = newEntry(x, r, clone(e.item), e.qty - 1, e.note);
      rest.at = e.at;
      e.qty = 1;
    }
    var old = items.filter(function (i) {
      return i !== e && i.at === slot && SINGLE_SLOTS.indexOf(slot) >= 0;
    })[0];
    if (old) {
      unequip(r, old);
      x.result.moved = old.id;
    }
    e.at = slot;
    e.applied = putOn(r, e.item);
    if (split) roomBytes(r);
  }

  // ---------------------------------------------------------------- the record field (spec K1-AC2)
  /** A clean `kit` for DCCPlay.sanitize, with its checker c: strict throws on a broken entry, trusted trims it. */
  function sanitizeKit(raw, rec, c) {
    if (raw === undefined || raw === null) return empty();
    var k = c.obj(raw, 'gear'),
      list = c.arr(k.items, 'gear');
    if (list.length > LIMITS.items) list = c.fail('more than 100 items (trimmed)', list.slice(0, LIMITS.items));
    var kit = {
      items: [],
      spells: [],
      gold: c.int(k.gold, 0, LIMITS.gold, 0, 'gold'),
      junk: c.int(k.junk, 0, LIMITS.junk, 0, 'junk'),
    };
    rec.kit = kit;
    list.forEach(function (raw) {
      var e = cleanEntry(raw, rec, c);
      if (e) kit.items.push(e);
    });
    // One item per single slot, at most 10 accessories and one waist and one cape item: extra ones go to the pack
    var taken = {},
      acc = 0;
    kit.items.forEach(function (e) {
      if (!isSlot(e.at)) return;
      var isAcc = ACCESSORY_SLOTS.indexOf(e.at) >= 0,
        over = isAcc
          ? acc >= LIMITS.accessories || (ONE_ONLY.indexOf(e.at) >= 0 && own(taken, e.at))
          : own(taken, e.at);
      if (over) {
        c.fail(e.item.name + ': slot already taken (moved to the pack)');
        unequip(rec, e);
        return;
      }
      taken[e.at] = 1;
      if (isAcc) acc++;
    });
    c.arr(k.spells, 'hotlist spells').forEach(function (n) {
      var sk = spellSkill(rec, c.str(n, 60, 'hotlist spell'));
      if (sk && kit.spells.indexOf(sk.n) < 0) kit.spells.push(sk.n);
      else c.fail('a hotlist spell is not a Spell skill on the sheet (dropped)');
    });
    // Past the crawler's own cap (X5-AC2): the newest items go back to the pack first, then the newest spells
    var cap = hotlistCap(rec);
    while (hotCount(rec) > cap) {
      c.fail('more than ' + cap + ' on the Hotlist (trimmed)');
      var hot = kit.items.filter(function (i) {
        return i.at === 'hot';
      });
      if (hot.length) hot[hot.length - 1].at = 'pack';
      else kit.spells.pop();
    }
    // Past MAX_RECORD: strict refuses, trusted drops the newest items (lead decision, review-K1 (1))
    while (size(rec) > MAX_RECORD && kit.items.length) {
      c.fail('the record is too big (dropped the newest gear)');
      dropEntry(rec, kit.items[kit.items.length - 1]);
    }
    return kit;
  }
  function cleanEntry(raw, rec, c) {
    var kit = rec.kit,
      o = c.obj(raw, 'gear entry'),
      id = o.id,
      item = itemRecord(o.item);
    var ok =
      typeof id === 'string' &&
      ID.test(id) &&
      item &&
      !kit.items.some(function (i) {
        return i.id === id;
      });
    if (!ok) return c.fail('a gear entry was unreadable (dropped)', null);
    var n = item.name,
      e = {
        id: id,
        item: item,
        qty: c.int(o.qty, 1, LIMITS.qty, 1, n + ' quantity'),
        at: c.one(
          o.at,
          ['pack', 'hot'].concat(
            SLOTS.filter(function (sl) {
              return fits(item, sl);
            }),
          ),
          'pack',
          n + ' place',
        ),
        note: c.str(o.note, LIMITS.note, n + ' note'),
      };
    if (counted(item)) e.left = c.int(o.left, 1, item.uses, item.uses, n + ' uses left');
    if (isSlot(e.at)) {
      // An equipped item's applied must be what equipping it could produce (lead decision, review-K1 (2)): strict
      // refuses anything else, trusted moves the item to the pack with applied dropped
      var ap = cleanApplied(o.applied, item, rec, c, n + ' gear changes');
      if (ap) e.applied = ap;
      else e.at = c.fail(n + ': gear changes do not match the item (moved to the pack)', 'pack');
    }
    return e;
  }
  // The most equipping item can change: each stat's and the DR's summed bonus (putOn's sums, before clamping)
  function bounds(item) {
    var b = { stats: {}, dr: item.dr };
    mods().R.STATS.forEach(function (k) {
      b.stats[k] = 0;
    });
    item.benefits.filter(counts).forEach(function (x) {
      if (x.kind === 'dr') b.dr += Number.isInteger(x.x) && x.x !== 0 ? x.x : 1;
      else b.stats[statKey(x.stat)] += x.x;
    });
    return b;
  }
  // v has the sign of bound and is no larger than it (only 0 when the bound is 0)
  function within(v, bound) {
    return bound < 0 ? v >= bound && v <= 0 : v >= 0 && v <= bound;
  }
  // name is the Attack skill on the sheet that the item's own weapon names, and not a reserved key
  function ownWeaponSkill(rec, item, name) {
    var w = item.weapon;
    return (
      !!w &&
      typeof name === 'string' &&
      BAD_KEYS.indexOf(name) < 0 &&
      low(name) === low(w.skill) &&
      rec.skills.some(function (s) {
        return s.kind === 'Attack' && s.n === name;
      })
    );
  }
  /** A clean `applied` for item on rec, or null when it isn't what equipping the item could produce. */
  function cleanApplied(a, item, rec, c, what) {
    var R = mods().R,
      P = mods().P,
      lim = bounds(item),
      o = c.obj(a, what),
      st = c.obj(o.stats, what),
      ok = true,
      out = { stats: {}, dr: c.int(o.dr, -999, 999, 0, what), attack: null };
    Object.keys(st).forEach(function (k) {
      var n = c.int(st[k], -999, 999, 0, what);
      if (R.STATS.indexOf(k) < 0) ok = false;
      else if (n) {
        ok = ok && within(n, lim.stats[k]);
        out.stats[k] = n;
      }
    });
    out.mana = c.int(o.mana, -999, 0, 0, what);
    ok = ok && within(out.dr, lim.dr) && out.mana >= -Math.abs(lim.stats.INT);
    if (o.attack) {
      var t = c.obj(o.attack, what),
        p = t.prev ? c.obj(t.prev, what) : null;
      ok = ok && ownWeaponSkill(rec, item, t.skill);
      out.attack = { skill: t.skill, prev: null };
      if (p) {
        out.attack.prev = {
          die: c.one(p.die, [''].concat(P.DICE_CHOICES), '', what),
          stat: c.one(p.stat, [''].concat(R.STATS), '', what),
        };
        if (p.range === 'Ranged') out.attack.prev.range = 'Ranged';
      }
    }
    return ok ? out : null;
  }

  // ---------------------------------------------------------------- views (spec K "Interfaces")
  // A skill's damage die and stat as the sheet shows them: its custom weapon, else the book's
  function dieOf(rec, n) {
    var sk = rec.skills.filter(function (s) {
        return s.n === n;
      })[0],
      info = mods().P.attackInfo(rec, sk || { n: n, kind: 'Attack' }),
      c = own(rec.attacks, n) || { die: info.baseDie, stat: info.dmgStat };
    return { die: c.die || 'not set', stat: c.stat || 'none' };
  }
  /** The sheet changes equipping item itemId into slot would make, as plain strings; [] when nothing changes. */
  function effects(rec, itemId, slot) {
    var x = { r: clone(rec), s: { version: 0 }, ids: { n: 0 }, result: {} };
    // A preview of what the gear changes: a Retrieve's action cost (W2-B AC3) doesn't hide it
    x.r.state.inCombat = false;
    try {
      equip(x, { itemId: itemId, slot: slot });
    } catch (e) {
      return [];
    }
    var r = x.r,
      out = [];
    mods().R.STATS.forEach(function (k) {
      if (rec.stats[k].enh !== r.stats[k].enh) out.push(k + ' enhanced ' + rec.stats[k].enh + ' → ' + r.stats[k].enh);
    });
    if (rec.state.dr !== r.state.dr) out.push('DR ' + rec.state.dr + ' → ' + r.state.dr);
    if (rec.state.mana !== r.state.mana) out.push('Mana ' + rec.state.mana + ' → ' + r.state.mana);
    Object.keys(Object.assign({}, rec.attacks, r.attacks)).forEach(function (n) {
      if (JSON.stringify(own(rec.attacks, n)) === JSON.stringify(own(r.attacks, n))) return;
      var a = dieOf(rec, n),
        b = dieOf(r, n);
      out.push(n + ': die ' + a.die + ' → ' + b.die + ', damage stat ' + b.stat);
    });
    if (x.result.moved) out.push('Moves ' + find(r, x.result.moved).item.name + ' to the pack');
    return out;
  }
  // '+2 STR', '+1 Dodge', '-10%', 'A buff: Glows', 'Resistance to one damage type: Fire', '+4 Hotlist slots'
  function benefitText(b) {
    if (b.kind === 'hotlist') return ['+' + b.x + ' Hotlist slots', b.text].filter(Boolean).join(': ');
    var x = String(b.x).replace(/^(\d)/, '+$1').replace(/^\+0$/, ''),
      head = [x, b.stat, b.skill].filter(Boolean).join(' ');
    return [/^(stat|skill)$/.test(b.kind) ? head : kindName(b.kind), b.text].filter(Boolean).join(': ');
  }
  function kindName(id) {
    var T = mods().L.BENEFIT_TABLES,
      all = [];
    Object.keys(T).forEach(function (k) {
      all = all.concat(T[k]);
    });
    return all.filter(function (b) {
      return b.id === id;
    })[0].name;
  }
  // K3b decision (3): an item's effect words and bonus, for sorting the Carried list and its muted line. From each
  // benefit (its stat, skill or text; a dr benefit is Protection) with its whole x, the item's dr (Protection, bonus
  // dr) and its name: a +N or -N there is a bonus, the words after " of " an effect ("+3 Cloak of Protection").
  // Effect words are kept once each (any case), in that order; the bonus is the biggest whole one found, else null.
  function traits(item) {
    var it = item || {},
      name = String(it.name || ''),
      out = { effects: [], bonus: null };
    function add(word, x) {
      var w = String(word || '').trim();
      if (w && out.effects.map(low).indexOf(low(w)) < 0) out.effects.push(w);
      if (Number.isInteger(x) && x !== 0 && (out.bonus === null || x > out.bonus)) out.bonus = x;
    }
    (Array.isArray(it.benefits) ? it.benefits : []).forEach(function (b) {
      if (b.kind === 'dr') add('Protection', Number.isInteger(b.x) && b.x !== 0 ? b.x : 1);
      // X5: a hotlist benefit's x is slots, not a bonus
      else if (b.kind === 'hotlist') add('Hotlist slots');
      else add(b.stat || b.skill || b.text, b.x);
    });
    if (it.dr > 0) add('Protection', it.dr);
    var n = /(?:^|\s)([+\-\u2212]\d+)(?=\s|$)/.exec(name),
      of = / of (.+)$/i.exec(name);
    if (n) add('', Number(n[1].replace('\u2212', '-')));
    if (of) add(of[1].replace(/\s+[+\-\u2212]\d+$/, ''));
    return out;
  }

  /** Gear notes: each equipped item's benefits that change no number and its weapon reminders, and every item's
      carried benefits, each prefixed by the item name. */
  function notes(rec) {
    var out = [];
    kitView(rec).items.forEach(function (e) {
      var on = isSlot(e.at),
        it = e.item,
        lines = [];
      it.benefits.forEach(function (b) {
        if (b.when === 'carried' || (on && b.when === 'equipped' && !counts(b))) lines.push(benefitText(b));
      });
      if (on && it.weapon) lines = lines.concat(it.weapon.reminders);
      lines.forEach(function (t) {
        out.push(it.name + ': ' + t);
      });
    });
    return out;
  }
  /** The Hotlist: items on it, then Spell skills on it; at most the crawler's cap (hotlistCap). */
  function hotlist(rec) {
    var k = kitView(rec),
      out = [];
    k.items.forEach(function (e) {
      if (e.at === 'hot') out.push({ type: 'item', id: e.id, name: e.item.name });
    });
    k.spells.forEach(function (n) {
      out.push({ type: 'spell', name: n });
    });
    return out.slice(0, hotlistCap(rec));
  }
  /** Spec X5-AC4, AC5: the Hotlist as slots, hotlistCap(rec) of them: the 10 base slots, then each giving item's
      pocket slots. Each is { index, source: 'base' or the giving item's entry id, from: '' or that item's name,
      entry: the hotlist() entry in it or null }; entries fill the slots in hotlist() order. */
  function hotSlots(rec) {
    var list = hotlist(rec),
      out = [];
    function slot(source, from) {
      var i = out.length;
      out.push({ index: i, source: source, from: from, entry: list[i] || null });
    }
    for (var i = 0; i < LIMITS.hotlist; i++) slot('base', '');
    hotSources(rec).forEach(function (s) {
      for (var j = 0; j < s.x; j++) slot(s.id, s.name);
    });
    return out;
  }

  // ---------------------------------------------------------------- crawler ops (spec K "Op types")
  // A log entry in the stage 1 shape (no dice), plus what the op adds
  function entry(who, what, kind, extra) {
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
  function qtyName(n, item) {
    return (n > 1 ? n + ' × ' : '') + item.name;
  }

  function itemAdd(x, op) {
    check((op.item === undefined) !== (op.code === undefined));
    var item;
    if (op.code !== undefined) {
      var d = mods().L.decode(op.code);
      check(d.ok && d.kind === 'item');
      item = d.value;
    } else item = itemRecord(op.item);
    check(item);
    var e = newEntry(x, x.r, item, opt(op.qty, 1, LIMITS.qty, 1), optNote(op.note, ''));
    roomBytes(x.r);
    x.label = 'Add ' + qtyName(e.qty, item);
    x.result.itemId = e.id;
  }
  function itemEdit(x, op) {
    var e = find(x.r, op.itemId);
    check(op.qty !== undefined || op.note !== undefined);
    e.qty = opt(op.qty, 1, LIMITS.qty, e.qty);
    e.note = optNote(op.note, e.note);
    roomBytes(x.r);
    x.label = 'Edit ' + e.item.name;
  }
  function itemRemove(x, op) {
    var e = find(x.r, op.itemId),
      n = opt(op.qty, 1, LIMITS.qty, e.qty);
    check(n <= e.qty);
    if (n === e.qty) dropEntry(x.r, e);
    else e.qty -= n;
    x.label = 'Drop ' + qtyName(n, e.item);
  }
  // Give (spec K op table, lead decision review-K1 (5)): both crawlers change and get ver and a log line; only the
  // giver gets an undo step, carrying { cid, itemId, qty }, so undoing it takes the gift back out of the receiver's kit
  // (DCCActions' undo) and the receiver's own undo is untouched
  function itemGive(x, op, h) {
    var e = find(x.r, op.itemId),
      n = opt(op.qty, 1, LIMITS.qty, e.qty);
    check(n <= e.qty && op.to !== x.cid);
    var y = h.open(x, op.to),
      to = y.r,
      all = n === e.qty;
    var got = newEntry(x, to, clone(e.item), n, e.note);
    if (all && counted(e.item)) got.left = e.left;
    if (all) dropEntry(x.r, e);
    else e.qty -= n;
    if (
      !to.kit.items.some(function (i) {
        return i !== got && i.id === e.id;
      })
    )
      got.id = e.id;
    roomBytes(to);
    var what = qtyName(n, e.item);
    x.label = 'Give ' + what + ' to ' + to.identity.name;
    y.label = 'Get ' + what + ' from ' + x.r.identity.name;
    x.pair = { cid: y.cid, itemId: got.id, qty: n };
    y.noUndo = true;
    h.addEntry(x, entry(x.r.identity.name, 'Gave ' + what + ' to ' + to.identity.name, 'give'));
    h.addEntry(y, entry(to.identity.name, 'Got ' + what + ' from ' + x.r.identity.name, 'give'));
    h.close(y);
    x.result.itemId = got.id;
  }
  /** Undo of a gift (lead decision, review-K1 (5)): take qty of itemId back out of the receiver's record r (unequipped
      first when it all goes); false, changing nothing, when r no longer holds that many. */
  function takeBack(r, itemId, qty) {
    var e = kitView(r).items.filter(function (i) {
      return i.id === itemId;
    })[0];
    if (!e || e.qty < qty) return false;
    if (e.qty === qty) dropEntry(r, e);
    else e.qty -= qty;
    return true;
  }
  /** Spec W2-B AC3, decision (5): 1 action while In combat (a Retrieve, a junk pull-out, an act); refused
      `no_actions` when none are left. Out of combat nothing is spent. Returns the actions spent (0 or 1). */
  function spendAction(r) {
    if (!r.state.inCombat) return 0;
    if (!(r.state.actions > 0)) fail('no_actions');
    r.state.actions--;
    return 1;
  }
  function equip(x, op) {
    var e = find(x.r, op.itemId);
    check(fits(e.item, op.slot) && e.at !== op.slot);
    // Retrieve (W2-B AC3): from the pack into a held slot costs 1 action In combat
    var retrieve = e.at === 'pack' && HELD.indexOf(op.slot) >= 0;
    if (retrieve) spendAction(x.r);
    wear(x, x.r, e, op.slot);
    x.label = 'Equip ' + e.item.name;
  }
  function stow(x, op) {
    var e = find(x.r, op.itemId),
      to = op.to;
    check((to === 'pack' || to === 'hot') && e.at !== to);
    if (to === 'hot' && hotCount(x.r) >= hotlistCap(x.r)) fail('cap');
    // Retrieve (W2-B AC3): from the pack to the Hotlist costs 1 action In combat
    if (e.at === 'pack' && to === 'hot') spendAction(x.r);
    unequip(x.r, e);
    e.at = to;
    x.label = (to === 'hot' ? 'Hotlist ' : 'Pack ') + e.item.name;
  }
  /** Spec W2-B AC3: a Hotlist weapon for an act attack with skill n moves into a held slot, free. Nothing moves when
      a held weapon already names that skill or no Hotlist weapon does. Returns the entry id moved, or ''. */
  function readyWeapon(x, r, n) {
    var items = kitOf(r).items,
      named = function (i) {
        return i.item.weapon && low(i.item.weapon.skill) === low(n);
      };
    if (
      items.some(function (i) {
        return HELD.indexOf(i.at) >= 0 && named(i);
      })
    )
      return '';
    var e = items.filter(function (i) {
      return i.at === 'hot' && named(i) && HELD.indexOf(i.item.slot) >= 0;
    })[0];
    if (!e) return '';
    // Its own held slot when free, else the other hand when free, else its own (what was there goes to the pack)
    var other = e.item.slot === 'held1' ? 'held2' : 'held1',
      busy = function (sl) {
        return items.some(function (i) {
          return i.at === sl;
        });
      };
    var slot = !busy(e.item.slot) || busy(other) ? e.item.slot : other;
    wear(x, r, e, slot);
    return e.id;
  }
  /** Spec W2-B AC1: an item an act uses: on the Hotlist when In combat (`not_hot`), with a `use`, used up as itemUse
      does (consumables and scrolls lose 1 from qty, other items with uses 1 from left). Returns { item, whole }. */
  function spendItem(r, itemId) {
    var e = find(r, itemId),
      it = e.item,
      whole = it.kind === 'scroll' || it.kind === 'consumable';
    check(!!it.use && (whole || it.uses > 0));
    if (r.state.inCombat && e.at !== 'hot') fail('not_hot');
    if (whole) e.qty--;
    else if (--e.left === 0) {
      e.left = it.uses;
      e.qty--;
    }
    if (e.qty === 0) dropEntry(r, e);
    return { item: clone(it), scroll: it.kind === 'scroll' };
  }
  // Spec W2-B AC4: 1 junk point and, In combat, 1 action; a Light gear item with that name joins the pack
  function junkPull(x, op, h) {
    check(typeof op.name === 'string');
    var n = op.name.trim(),
      k = kitOf(x.r);
    check(n.length >= 1 && n.length <= 60);
    if (!(k.junk > 0)) fail('no_junk');
    spendAction(x.r);
    k.junk--;
    var item = itemRecord({ name: n, kind: 'gear', tier: 'bronze', weight: 'light' });
    var e = newEntry(x, x.r, item, 1, '');
    roomBytes(x.r);
    x.label = 'Pull out ' + n;
    h.addEntry(x, entry(x.r.identity.name, 'Pulled ' + n + ' out of the junk', 'use', { notes: [] }));
    x.result.itemId = e.id;
    x.result.junk = k.junk;
  }
  function hotSpell(x, op) {
    check(typeof op.name === 'string' && typeof op.on === 'boolean');
    var sk = spellSkill(x.r, op.name),
      k = kitOf(x.r);
    check(sk && k.spells.indexOf(sk.n) >= 0 !== op.on);
    if (op.on && hotCount(x.r) >= hotlistCap(x.r)) fail('cap');
    k.spells = op.on
      ? k.spells.concat([sk.n])
      : k.spells.filter(function (n) {
          return n !== sk.n;
        });
    x.label = (op.on ? 'Hotlist ' : 'Off the Hotlist: ') + sk.n;
  }
  // Use (spec K op table): consumables and scrolls lose 1 from qty; other items with uses lose 1 from left
  function itemUse(x, op, h) {
    var r = x.r,
      e = find(r, op.itemId),
      it = e.item,
      scroll = it.kind === 'scroll',
      whole = scroll || it.kind === 'consumable';
    check(whole || it.uses > 0);
    // W2-D AC4: one action In combat, refused no_actions at 0 like every other combat cost
    spendAction(r);
    if (whole) e.qty--;
    else if (--e.left === 0) {
      e.left = it.uses;
      e.qty--;
    }
    if (e.qty === 0) dropEntry(r, e);
    var what = scroll ? 'Cast ' + it.name + ' from a scroll (no mana)' : 'Used ' + it.name;
    var used = it.benefits
      .filter(function (b) {
        return b.when === 'used';
      })
      .map(benefitText);
    h.addEntry(x, entry(r.identity.name, what, 'use', { notes: used }));
    x.label = what;
  }
  function wealth(x, op) {
    var f = op.field,
      k = kitOf(x.r);
    check((f === 'gold' || f === 'junk') && isInt(op.delta, -LIMITS.gold, LIMITS.gold) && op.delta !== 0);
    var v = k[f] + op.delta;
    check(v >= 0 && v <= LIMITS[f]);
    x.label = (f === 'gold' ? 'Gold ' : 'Junk ') + k[f] + ' → ' + v;
    k[f] = v;
  }

  // ---------------------------------------------------------------- advancement (spec K decisions, doc 02 section 8)
  function advance(x, op, h) {
    var R = mods().R,
      P = mods().P,
      r = x.r,
      floor = r.state.floor,
      session = op.when === 'session';
    check(session || op.when === 'floor');
    var typed = op.typed === undefined ? {} : op.typed;
    check(typed && typeof typed === 'object' && !Array.isArray(typed));
    var ticked = r.skills.filter(function (s) {
      return s.tick && s.kind !== 'Passive' && (!session || s.rk <= 4);
    });
    // A skill at its own maximum rank (15, Heal 1) loses its tick without a roll (lead decision, review-K1 (7))
    var rolled = ticked.filter(function (s) {
      return s.rk < h.maxRank(s.n);
    });
    Object.keys(typed).forEach(function (n) {
      check(
        rolled.some(function (s) {
          return s.n === n;
        }) && isInt(typed[n], 1, 20),
      );
    });
    var upgrades = [];
    var rolls = rolled.map(function (s) {
      var t = own(typed, s.n),
        roll = t === undefined ? P.rollDie(20, x.rng) : t,
        rk = s.rk,
        up = roll >= rk;
      if (up) s.rk = rk + 1;
      if (up && (s.rk === 5 || (floor >= 3 && UPGRADE_AT.indexOf(s.rk) >= 0))) {
        upgrades.push(s.n + ' reached rank ' + s.rk + ': choose its upgrade');
      }
      return { n: s.n, rk: rk, roll: roll, up: up, typed: t !== undefined };
    });
    // Every skill rolled loses its tick; a ticked skill at 15 loses it without a roll
    var done = ticked.map(function (s) {
      return s.n;
    });
    r.skills.forEach(function (s) {
      if (done.indexOf(s.n) >= 0) s.tick = false;
    });
    var learned = null;
    if (op.learn !== undefined) {
      var n = String(op.learn).trim();
      var name = r.state.untried.filter(function (u) {
        return low(u) === low(n);
      })[0];
      check(session && floor <= 2 && name && !r.skills.some((s) => low(s.n) === low(name)));
      if (r.skills.length >= P.LIMITS.skills) fail('cap');
      // A book skill or spell by its book name, whatever the case, with its book stat and kind (review-K1 (7))
      var bookN = byName(R.SKILL_NAMES, name),
        spellN = byName(R.SPELL_NAMES, name),
        b = bookN ? own(R.SKILLS, bookN) : spellN ? SPELL : NOT_BOOK;
      name = bookN || spellN || name;
      check(BAD_KEYS.indexOf(name) < 0);
      r.skills.push({
        n: name,
        rk: 1,
        st: b[0],
        kind: b[1],
        ck: b[2],
        tick: false,
        src: 'Learned in play',
        bk: +!!(bookN || spellN),
      });
      r.state.untried = [];
      learned = name;
    }
    check(ticked.length || learned);
    // Upgrade reminders use the stage 1 reminder shape and cap (DCCPlay.addReminder)
    upgrades.forEach(function (t) {
      r = P.addReminder(r, t, false, x.now);
    });
    x.r = r;
    var what = session ? 'Session check' : 'Floor check';
    h.addEntry(
      x,
      entry(r.identity.name, what, 'advance', { rolls: rolls, learned: learned, typed: rolls.some((o) => o.typed) }),
    );
    x.label = what;
    x.dice = true;
    x.result.rolls = rolls;
    x.result.learned = learned;
  }

  // ---------------------------------------------------------------- loot (GM, spec K decisions)
  function lootRoll(x, op, h) {
    var L = mods().L,
      t = recordOf(L.validateLootTable, op.table);
    check(t && t.entries.length);
    var items = op.items === undefined ? [] : op.items;
    check(Array.isArray(items) && items.length <= 50);
    var byId = items.map(function (o) {
      var it = itemRecord(o);
      check(it && typeof o.id === 'string');
      return { id: o.id, item: it };
    });
    var pick = L.rollLoot(t, x.rng),
      linked = byId.filter(function (i) {
        return pick.itemId !== undefined && i.id === pick.itemId;
      })[0];
    // A linked entry gives its item; a text-only entry (or one whose item wasn't sent) a plain gear item named by it
    var item = linked
      ? linked.item
      : itemRecord({ name: pick.text.slice(0, 60), kind: 'gear', tier: t.tier || 'bronze' });
    x.result.pick = pick.itemId === undefined ? { text: pick.text } : { text: pick.text, itemId: pick.itemId };
    // Spec X1-AC5: the entry's "System AI says" text goes onto an item that has none (the item's own wins), and
    // into the result's pick
    if (pick.aiText !== undefined) {
      item = Object.assign({ aiText: pick.aiText }, item);
      x.result.pick.aiText = pick.aiText;
    }
    var e = newEntry(x, x.r, item, 1, '');
    roomBytes(x.r);
    h.addEntry(x, entry(x.r.identity.name, 'Loot: ' + pick.text, 'loot'));
    x.label = 'Loot: ' + item.name;
    x.dice = true;
    x.result.itemId = e.id;
  }
  // ---------------------------------------------------------------- levels (party op, GM, spec K decisions)
  function levelUp(x, op, h) {
    var P = mods().P,
      why = op.reason,
      cids = op.cids;
    check(LEVEL_REASONS.indexOf(why) >= 0);
    var nMax = { quest: 15, other: 15, boss: 6 }[why];
    check(nMax ? isInt(op.n, 1, nMax) : op.n === undefined);
    check(why === 'kill' ? op.adjust === undefined || isInt(op.adjust, -15, 15) : op.adjust === undefined);
    check(why === 'grind' ? op.d2 === undefined || typeof op.d2 === 'boolean' : op.d2 === undefined);
    check(Array.isArray(cids) && cids.length >= 1 && cids.length <= 12);
    check(
      cids.every(function (c, i) {
        return typeof c === 'string' && cids.indexOf(c) === i;
      }),
    );
    check(
      x.s.crawlers.some(function (c) {
        return cids.indexOf(c.rec.id) >= 0 && c.rec.state.level < 99;
      }),
    );
    var lowest = Math.min.apply(
      null,
      x.s.crawlers.map(function (c) {
        return c.rec.state.level;
      }),
    );
    var levels = {},
      level = {};
    cids.forEach(function (cid) {
      var y = h.open(x, cid),
        st = y.r.state,
        from = st.level,
        dice = [],
        gain = nMax ? op.n : 1;
      if (why === 'kill') {
        dice.push(P.rollDie(6, x.rng));
        gain = clamp(dice[0] + (op.adjust || 0), 0, 15);
      }
      if (why === 'grind' && op.d2 && from === lowest) {
        dice.push(P.rollDie(2, x.rng));
        gain = dice[0];
      }
      st.level = Math.min(99, from + gain);
      if (st.level > from) st.unspent = Math.min(98, (st.unspent || 0) + st.level - from);
      put(levels, cid, st.level - from);
      put(level, cid, st.level);
      if (st.level === from) return;
      var what =
        'Level ' + from + ' → ' + st.level + ' (' + REASON_TEXT[why] + (why === 'boss' ? ' tier ' + op.n : '') + ')';
      y.label = what;
      y.dice = true;
      h.addEntry(y, entry(y.r.identity.name, what, 'level', { dice: dice, reason: why }));
      h.close(y);
    });
    x.result.levels = levels;
    x.result.level = level;
  }

  // ---------------------------------------------------------------- spending levels (spec U6-AC3, owner or GM)
  function levelSpend(x, op, h) {
    var st = x.r.state,
      n = st.unspent || 0;
    check(n > 0);
    st.unspent = 0;
    var what = 'Spent ' + n + ' ' + (n === 1 ? 'level' : 'levels');
    x.label = what;
    h.addEntry(x, entry(x.r.identity.name, what, 'level'));
  }

  var APPLY = {
    itemAdd: itemAdd,
    itemEdit: itemEdit,
    itemRemove: itemRemove,
    itemGive: itemGive,
    equip: equip,
    stow: stow,
    hotSpell: hotSpell,
    itemUse: itemUse,
    wealth: wealth,
    advance: advance,
    lootRoll: lootRoll,
    levelUp: levelUp,
    levelSpend: levelSpend,
    junkPull: junkPull,
  };
  // Spec K3c: the weight bands, lightest first; max is the band's top in pounds (none: over 300). A crawler lifts
  // enhanced STR x 15 pounds.
  var WEIGHTS = [
    { id: 'light', name: 'Light', max: 15 },
    { id: 'medium', name: 'Medium', max: 45 },
    { id: 'heavy', name: 'Heavy', max: 90 },
    { id: 'veryheavy', name: 'Very heavy', max: 150 },
    { id: 'massive', name: 'Massive', max: 225 },
    { id: 'colossal', name: 'Colossal', max: 300 },
    { id: 'unliftable', name: 'Unliftable' },
  ];
  function band(item) {
    var id = item && item.weight;
    return WEIGHTS.filter(function (b) {
      return b.id === id;
    })[0];
  }
  /** The Strength an item's band top needs (ceil(max / 15)), or null for no weight or unliftable. */
  function liftNeed(item) {
    var b = band(item);
    return b && b.max !== undefined ? Math.ceil(b.max / 15) : null;
  }
  /** True when the item has no weight, or its band's top is within the crawler's enhanced STR x 15. */
  function liftOk(rec, item) {
    var b = band(item);
    if (!b) return true;
    return b.max !== undefined && b.max <= rec.stats.STR.enh * 15;
  }

  /** The reducer half for the K ops: x is DCCActions' working object (x.r the crawler's record copy for crawler
      ops), h its helpers { addEntry, open, close }. Throws Error(code) to refuse. */
  function apply(x, op, h) {
    x.ids = x.ids || { n: 0 };
    if (x.r) kitOf(x.r);
    APPLY[op.type](x, op, h);
    if (x.r) emptyPockets(x, h);
  }
  /** Spec X5 decision (3), AC3: when the Hotlist is past the crawler's cap (the item giving the slots came off, was
      dropped or given away), the newest Hotlist items past the cap go back to the pack, logged. Spells stay. Undo
      is DCCActions' own: it puts the whole record back. */
  function emptyPockets(x, h) {
    var r = x.r,
      over = hotCount(r) - hotlistCap(r),
      hot = r.kit.items.filter(function (i) {
        return i.at === 'hot';
      });
    if (over <= 0 || !hot.length) return;
    var moved = hot.slice(Math.max(0, hot.length - over));
    moved.forEach(function (e) {
      e.at = 'pack';
    });
    var names = moved.map(function (e) {
      return qtyName(e.qty, e.item);
    });
    h.addEntry(x, entry(r.identity.name, 'Pockets emptied: ' + names.join(', '), 'use', { notes: [] }));
    x.result.emptied = moved.map(function (e) {
      return e.id;
    });
  }

  return {
    SINGLE_SLOTS: SINGLE_SLOTS,
    ACCESSORY_SLOTS: ACCESSORY_SLOTS,
    LIMITS: LIMITS,
    BOSS_TIERS: BOSS_TIERS,
    LEVEL_REASONS: LEVEL_REASONS,
    OPS: OPS,
    empty: empty,
    sanitizeKit: sanitizeKit,
    effects: effects,
    notes: notes,
    hotlist: hotlist,
    hotlistCap: hotlistCap,
    hotSources: hotSources,
    hotSlots: hotSlots,
    HOTLIST_MAX: HOTLIST_MAX,
    traits: traits,
    WEIGHTS: WEIGHTS,
    liftOk: liftOk,
    liftNeed: liftNeed,
    apply: apply,
    takeBack: takeBack,
    MAX_RECORD: MAX_RECORD,
    spendAction: spendAction,
    readyWeapon: readyWeapon,
    spendItem: spendItem,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCKit;
