// SPEC workstream K, slice K1 ("Rules, ops and server checks"): src/rules/kit.js (DCCKit) and the K op types in
// DCCActions.applyOp. Written from docs/SPEC.md "Workstream K" (decisions, interfaces, the K op table, K1-AC1..AC9),
// "Workstream L" (item and loot-table records, validateItem, rollLoot, encode 'DIT1.') and "Workstream F" (the
// applyOp contract, the F2 lead readings). Every test name starts with the AC id it checks.
//
// Item, loot and crawler names here are invented for the tests ("Brass Ladle", "Tin Visor", "Copper Spoon", ...).
// Dice: ctx.rng is a fake (constant, a fixed sequence or seeded mulberry32), and a die shows 1 + floor(rng() * sides),
// the existing DCCPlay.rollDie convention, so every run is the same. No network.
//
// Readings (where the spec leaves a detail open; each is listed in the K1 test report for the lead):
//   Reading: crawler fixtures are passed through DCCPlay.sanitize (strict) before use, so a crafted `kit` is in the
//     canonical shape the builder's sanitize gives; a kit entry is { id, item, qty, at, note, left? } as in the spec.
//   Reading: every itemAdd (and lootRoll, and each give) makes a new kit entry; same-named items are not merged.
//   Reading: itemAdd with an item record carrying the library `id` / `owner` keys drops them (spec decisions: "id/owner
//     dropped") and stores DCCLibrary.validateItem(rest).value; itemAdd with neither `item` nor `code` is `invalid`.
//   Reading: a stored item is DCCLibrary.validateItem(...).value (normalised); a loot text entry becomes
//     validateItem({ name: text, kind: 'gear', tier }).value.
//   Reading: equipping a weapon sets rec.attacks[weapon.skill] = { die: weapon.die, stat: weapon.dmgStat } plus
//     range: 'Ranged' only when weapon.range is "Ranged" (any case), as customWeapon stores it; unequipping puts the
//     attacks entry back exactly (absent again when it was absent). Tested with an own (non-book) Attack skill only.
//   Reading: effects() strings are compared as a set (order not pinned); the weapon line is
//     "<skill>: die <old> → <new>, damage stat <STAT>" as in the spec example; the stat line "<STAT> enhanced a → b";
//     the DR line is the net change "DR a → b"; the move line "Moves <name> to the pack".
//   Reading: stats clamp to 0..999 and DR to 0..999 (DCCPlay.sanitize ranges); `applied` keeps what was actually
//     applied, so unequip gives back exactly that. A negative INT benefit may cut mana to the new max; giving that
//     mana back on unequip is not promised (applied has no mana field) and is not tested.
//   Reading: notes() gives one string per equipped item's non-number benefit or weapon reminder, and one per carried
//     benefit of any item (an equipped item's carried benefit counted once); each starts with the item name. `used`
//     benefits and percent-x stat benefits are not counted here.
//   Reading: a log entry's text ("Used <name>", "Cast <name> from a scroll (no mana)", "Loot: <text>") is the value of
//     one of the entry's string fields (the field name is not pinned); kinds are 'use', 'advance', 'loot', 'level'.
//     itemUse's `notes` is an array with one string per `used` benefit.
//   Reading: advance rolls[].rk is the rank the roll was compared against (the rank before the roll); a session check
//     leaves a ticked rank-5+ skill ticked (not rolled); a ticked Passive skill is never rolled.
//   Reading: an upgrade reminder shows up as a new state reminder, or as text in the result or the advance log entry,
//     naming the skill and the word "upgrade" (where it lives is not pinned).
//   Reading: levelUp dice are rolled one per crawler (the multiset of levels is checked, not their order);
//     levels is the number added before the 99 cap (only the final level is checked at the cap).
//   Reading: itemGive undo follows lead decision 5 of review-K1 (11 Dec 2026), which replaces the K1-build paired undo:
//     only the giver gets an undo step; undoing it restores the giver and takes the item back out of the receiver.
//     Changed for that spec change (not a weakening): the itemGive "both crawlers change" test now expects no undo step
//     on the receiver, and the "itemGive undo" test undoes once, from the giver, and expects both sides back.
//     More decision 5 tests are in tests/unit/kit-review.test.mjs.
//   Reading: hotlist() order is not pinned (compared as a set); kit.spells holds spell names.
//   Reading: itemUse of a non-consumable is allowed whether or not it is equipped (tested from the pack only).
// Run: node --test tests/unit/kit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const KIT_PATH = process.env.DCC_KIT_PATH
  ? path.resolve(process.cwd(), process.env.DCC_KIT_PATH)
  : '../../src/rules/kit.js';

const R = require('../../src/rules/rules.js');
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
const L = require('../../src/library/library.js');
const A = require('../../src/rules/actions.js');

let K0 = null,
  kitError = null;
try {
  K0 = require(KIT_PATH);
} catch (e) {
  kitError = e;
}
const K = () => {
  if (kitError) throw new Error(`cannot load ${KIT_PATH} (DCCKit, SPEC K interfaces): ${kitError.message}`);
  assert.ok(K0 && typeof K0 === 'object', 'src/rules/kit.js must export the DCCKit object (module.exports)');
  return K0;
};

// ---------------------------------------------------------------- the spec's names
const K_CRAWLER_OPS = [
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
];
const K_OPS = [...K_CRAWLER_OPS, 'levelUp', 'levelSpend']; // U6-AC3 adds levelSpend
const F_OPS = [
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
];
// K3 decision (2): the full slot lists (every old id stays).
const SINGLE = ['head', 'torso', 'arms', 'hands', 'held1', 'held2', 'legs', 'feet', 'back'];
const ACCESSORY = [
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
const REJECTED = [
  'stale',
  // W2-B and W2-D AC4: no action left In combat
  'no_actions',
  'forbidden',
  'invalid',
  'too_big',
  'rate',
  'cap',
  'taken',
  'mana',
  'dying',
  'not_found',
  'busy',
];
const ID_RE = /^k[a-z0-9-]{1,30}$/;

// ---------------------------------------------------------------- dice and time
const NOW_MS = Date.UTC(2026, 11, 11, 20, 0, 0);
const face = (f, sides) => (f - 0.5) / sides; // floor(face * sides) + 1 === f
const constRng = (v) => () => v;
const d20 = (f) => constRng(face(f, 20));
/** Cycles through the given rng values. */
const seqRng = (vals) => {
  let i = 0;
  return () => vals[i++ % vals.length];
};
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- invented items (workstream L item records)
const LADLE = { name: 'Brass Ladle', kind: 'gear', tier: 'bronze' };
const VISOR = {
  name: 'Tin Visor',
  kind: 'armour',
  tier: 'silver',
  slot: 'head',
  dr: 1,
  benefits: [{ kind: 'stat', stat: 'CON', x: 2, when: 'equipped' }],
};
const HELM = {
  name: 'Brass Helm',
  kind: 'armour',
  tier: 'silver',
  slot: 'head',
  dr: 2,
  benefits: [{ kind: 'stat', stat: 'STR', x: 1, when: 'equipped' }],
};
const PLAIN_CAP = { name: 'Felt Cap', kind: 'armour', tier: 'bronze', slot: 'head' };
const SPOON = {
  name: 'Copper Spoon',
  kind: 'weapon',
  tier: 'gold',
  slot: 'held1',
  weapon: {
    skill: 'Ladle Swing',
    stat: 'STR',
    dmgStat: 'STR',
    die: '1d8',
    type: 'Blunt',
    range: 'Melee',
    reminders: ['Rings when struck'],
  },
  benefits: [
    { kind: 'stat', stat: 'STR', x: 1, when: 'equipped' },
    { kind: 'buff', text: 'Shiny in torchlight', when: 'equipped' },
  ],
};
const SLING = {
  name: 'Rubber Band Sling',
  kind: 'weapon',
  tier: 'bronze',
  slot: 'held2',
  weapon: { skill: 'Band Snap', stat: 'DEX', dmgStat: 'DEX', die: '1d4', type: 'Pierce', range: 'Ranged' },
};
const BIG_SPOON = {
  name: 'Huge Spoon',
  kind: 'weapon',
  tier: 'bronze',
  slot: 'held2',
  weapon: { skill: 'Ladle Swing', stat: 'STR', dmgStat: 'STR', die: '2d6', type: 'Blunt', range: 'Melee' },
};
const STRAY_SPOON = {
  name: 'Stray Spoon',
  kind: 'weapon',
  tier: 'bronze',
  slot: 'held1',
  weapon: { skill: 'Spoon Fencing', stat: 'STR', dmgStat: 'STR', die: '1d6', type: 'Blunt', range: 'Melee' },
};
const DULL_CHARM = {
  name: 'Dull Charm',
  kind: 'accessory',
  tier: 'silver',
  slot: 'neck',
  benefits: [{ kind: 'stat', stat: 'CHA', x: -5, when: 'equipped' }],
};
const DENTED_PLATE = {
  name: 'Dented Plate',
  kind: 'armour',
  tier: 'silver',
  slot: 'torso',
  benefits: [{ kind: 'dr', x: -3, when: 'equipped' }],
};
const FOIL_VEST = {
  name: 'Foil Vest',
  kind: 'armour',
  tier: 'silver',
  slot: 'torso',
  benefits: [{ kind: 'dr', x: '10%', when: 'equipped' }],
};
const THINK_CAP = {
  name: 'Thinking Cap',
  kind: 'armour',
  tier: 'silver',
  slot: 'head',
  benefits: [{ kind: 'stat', stat: 'INT', x: 2, when: 'equipped' }],
};
const MITTENS = { name: 'Wool Mittens', kind: 'armour', tier: 'bronze', slot: 'hands' };
const LOZENGE = {
  name: 'Mint Lozenge',
  kind: 'consumable',
  tier: 'silver',
  benefits: [{ kind: 'buff', text: 'Fresh breath for an hour', when: 'used' }],
};
const SCROLL = { name: 'Spark Page', kind: 'scroll', tier: 'bronze' };
const LANTERN = { name: 'Brass Lantern', kind: 'gear', tier: 'bronze', uses: 3 };
const PEBBLE = { name: 'Smooth Pebble', kind: 'gear', tier: 'bronze', uses: 0 };
const POCKET_WATCH = {
  name: 'Pocket Watch',
  kind: 'gear',
  tier: 'gold',
  benefits: [
    { kind: 'buff', text: 'Always knows the hour', when: 'carried' },
    { kind: 'skill', skill: 'Tactics', x: 1, when: 'carried' },
  ],
};
const ring = (i) => ({ name: `Tin Ring ${i}`, kind: 'accessory', tier: 'bronze', slot: 'ring' });
const belt = (n) => ({ name: n, kind: 'accessory', tier: 'bronze', slot: 'waist' });
const pebble = (i) => ({ name: `Pebble ${i}`, kind: 'gear', tier: 'bronze' });
const ALL_ITEMS = [
  LADLE,
  VISOR,
  HELM,
  PLAIN_CAP,
  SPOON,
  SLING,
  BIG_SPOON,
  STRAY_SPOON,
  DULL_CHARM,
  DENTED_PLATE,
  FOIL_VEST,
  THINK_CAP,
  MITTENS,
  LOZENGE,
  SCROLL,
  LANTERN,
  PEBBLE,
  POCKET_WATCH,
  ring(1),
  belt('Rope Belt'),
];
const norm = (it) => {
  const v = L.validateItem(it);
  assert.ok(v.ok, `fixture ${it.name} must be a valid item record: ${JSON.stringify(v.errors)}`);
  return v.value;
};

// ---------------------------------------------------------------- crawlers
const clone = (o) => JSON.parse(JSON.stringify(o));
const SAMPLE_CODES = S.codes();
const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const CODE = { dana: SAMPLE_CODES[0], marcus: SAMPLE_CODES[1], sam: SAMPLE_CODES[2] };
const DANA = 'cdana',
  MARCUS = 'cmarcus',
  SAM = 'csam';
const LADLE_SWING = {
  n: 'Ladle Swing',
  rk: 2,
  st: 'STR',
  kind: 'Attack',
  ck: 'GM decides',
  tick: false,
  src: '',
  bk: 0,
};
const BAND_SNAP = { n: 'Band Snap', rk: 1, st: 'DEX', kind: 'Attack', ck: 'GM decides', tick: false, src: '', bk: 0 };
let kseq = 0;
/** A kit entry for a crafted record (pack unless `at` is given). */
function ent(it, o = {}) {
  const v = norm(it);
  const e = { id: o.id || `kfix${++kseq}`, item: v, qty: o.qty ?? 1, at: o.at || 'pack', note: o.note || '' };
  if (v.uses > 0 && v.kind !== 'consumable' && v.kind !== 'scroll') e.left = o.left ?? v.uses;
  return e;
}
const emptyKit = () => ({ items: [], spells: [], gold: 0, junk: 0 });
/** A crawler record from a sample code, with an own Attack skill "Ladle Swing" (custom die 1d6, STR) for Dana. */
function mk(key, id, mutate) {
  const r = P.fromCode(CODE[key], { now: NOW_MS, id });
  if (key === 'dana') {
    r.skills.push(clone(LADLE_SWING));
    r.attacks['Ladle Swing'] = { die: '1d6', stat: 'STR' };
  }
  if (key === 'sam') r.skills.push(clone(BAND_SNAP));
  r.kit = emptyKit();
  if (mutate) mutate(r);
  return P.sanitize(r);
}
function party(recs) {
  return A.newState(recs || [mk('dana', DANA), mk('marcus', MARCUS), mk('sam', SAM)], NOW_MS);
}
/** A party where Dana's pack holds these entries (plus kit extras). */
function partyWith(entries, extra = {}, danaMutate) {
  return party([
    mk('dana', DANA, (r) => {
      r.kit = { ...emptyKit(), items: entries, ...extra };
      if (danaMutate) danaMutate(r);
    }),
    mk('marcus', MARCUS),
    mk('sam', SAM),
  ]);
}

// ---------------------------------------------------------------- state access and op helpers
const find = (st, cid) => st.crawlers.find((c) => c.rec && c.rec.id === cid);
const rec = (st, cid) => {
  const c = find(st, cid);
  assert.ok(c, `crawler ${cid} is in the state`);
  return c.rec;
};
const kitOf = (st, cid) => rec(st, cid).kit;
const itemsOf = (st, cid) => kitOf(st, cid).items;
const byName = (st, cid, name) => itemsOf(st, cid).find((e) => e.item.name === name);
const byId = (st, cid, id) => itemsOf(st, cid).find((e) => e.id === id);
const logs = (st, cid) => (st.logs && st.logs[cid]) || [];
const undos = (st, cid) => (st.undo && st.undo[cid]) || [];
const skill = (r, n) => r.skills.find((k) => k.n === n);

const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const playerActor = (seat, label) => ({ role: 'player', seat, label });
let opSeq = 0;
function cop(st, type, cid, fields = {}, base) {
  const c = find(st, cid);
  return { opId: `kop-${++opSeq}-test`, type, cid, base: base !== undefined ? base : c ? c.ver : 0, ...fields };
}
const pop = (type, fields = {}) => ({ opId: `kop-${++opSeq}-test`, type, ...fields });
const ctxOf = (o = {}) => ({ rng: o.rng || constRng(0.5), now: () => NOW_MS, actor: o.actor || GM });

/** Apply an op that must succeed; checks purity, version, ver and changed (F2-AC1, F2-AC3). */
function apply(st, op, o = {}) {
  K(); // fail with a clear message while src/rules/kit.js is missing
  const before = clone(st);
  let out;
  try {
    out = A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    assert.fail(`${op.type} ${JSON.stringify(op).slice(0, 240)} was refused (${e && e.message}) but should apply`);
  }
  assert.deepEqual(st, before, `applyOp(${op.type}) must never mutate its input state`);
  assert.ok(out && out.state && Array.isArray(out.changed) && Array.isArray(out.log), 'applyOp result shape');
  assert.equal(out.state.version, st.version + 1, `an applied ${op.type} adds 1 to version`);
  for (const c of out.state.crawlers) {
    const old = find(st, c.rec.id);
    if (!old) continue;
    if (!isDeepStrictEqual(old.rec, c.rec)) {
      assert.ok(out.changed.includes(c.rec.id), `${op.type}: crawler ${c.rec.id} changed but is not in result.changed`);
      assert.equal(c.ver, out.state.version, `${op.type}: changed crawler ${c.rec.id} gets ver = the new version`);
    } else if (!out.changed.includes(c.rec.id)) assert.equal(c.ver, old.ver, `${op.type}: unchanged crawler keeps ver`);
    assert.doesNotThrow(() => P.sanitize(c.rec), `${op.type}: the record still passes DCCPlay.sanitize strictly`);
  }
  return out;
}
/** Apply an op that must be refused with one of `codes`; the input state must be untouched (F2-AC2). */
function refuse(st, op, codes, o = {}) {
  K();
  const want = [].concat(codes);
  const before = clone(st);
  let threw = null;
  try {
    A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} ${JSON.stringify(op).slice(0, 240)} should be refused (${want.join(' or ')})`);
  assert.ok(threw instanceof Error, 'a refusal is an Error');
  assert.ok(REJECTED.includes(threw.message), `refusal "${threw.message}" is not a rejected code`);
  assert.ok(want.includes(threw.message), `${op.type} refused "${threw.message}", expected ${want.join(' or ')}`);
  assert.deepEqual(st, before, `a refused ${op.type} must leave the state unchanged`);
  return threw.message;
}
const step = (st, type, cid, fields, o) => apply(st, cop(st, type, cid, fields), o);
/** Add an item to a crawler's pack; returns { st, id }. */
function add(st, cid, it, fields = {}, o) {
  const out = step(st, 'itemAdd', cid, { item: clone(it), ...fields }, o);
  assert.ok(out.result && ID_RE.test(out.result.itemId), `itemAdd result.itemId ${out.result && out.result.itemId}`);
  return { st: out.state, id: out.result.itemId, out };
}
const equip = (st, cid, id, slot, o) => step(st, 'equip', cid, { itemId: id, slot }, o);
const undoOp = (st, cid, o) => apply(st, cop(st, 'undo', cid), o);
/** The numbers equipping may change (K decisions, K1-AC4). */
const numbers = (r) => clone({ stats: r.stats, dr: r.state.dr, mana: r.state.mana, attacks: r.attacks });
const hasText = (e, s) => Object.values(e).some((v) => v === s);
const kindEntry = (out, kind) => out.log.find((e) => e.kind === kind);
const hotCount = (r) => r.kit.items.filter((e) => e.at === 'hot').length + r.kit.spells.length;
const accCount = (r) => r.kit.items.filter((e) => ACCESSORY.includes(e.at)).length;

// ================================================================ K1-AC1 module shape
test('K1-AC1 DCCKit loads under Node require with the spec constants', () => {
  const k = K();
  assert.deepEqual(k.SINGLE_SLOTS, SINGLE);
  assert.deepEqual(k.ACCESSORY_SLOTS, ACCESSORY);
  assert.deepEqual(k.LIMITS, {
    items: 100,
    hotlist: 10,
    accessories: 10,
    qty: 999,
    note: 120,
    gold: 999999999,
    junk: 99999,
  });
  assert.deepEqual(k.LEVEL_REASONS, ['hours', 'quest', 'boss', 'kill', 'grind', 'other']);
  assert.equal(k.BOSS_TIERS.length, 6);
  k.BOSS_TIERS.forEach((t, i) => assert.equal(t.n, i + 1, 'BOSS_TIERS n 1..6 in order'));
  assert.equal(k.BOSS_TIERS[0].name, 'Neighborhood');
  assert.equal(k.BOSS_TIERS[5].name, 'Floor');
  for (const f of ['empty', 'sanitizeKit', 'effects', 'notes', 'hotlist', 'apply'])
    assert.equal(typeof k[f], 'function', `DCCKit.${f} is a function`);
});

test('K1-AC1 DCCKit.OPS lists the K op types; DCCActions.OPS has them after the F op types', () => {
  assert.deepEqual([...K().OPS].sort(), [...K_OPS].sort());
  const ops = Array.isArray(A.OPS) ? A.OPS : Object.keys(A.OPS);
  for (const t of [...F_OPS, ...K_OPS]) assert.ok(ops.includes(t), `DCCActions.OPS includes ${t}`);
  assert.equal(new Set(ops).size, ops.length, 'no op type listed twice');
});

test('K1-AC1 empty() is a fresh empty kit each call', () => {
  const a = K().empty();
  assert.deepEqual(a, emptyKit());
  a.items.push(1);
  assert.deepEqual(K().empty(), emptyKit(), 'empty() returns a new object each time');
});

test('K1-AC9 every fixture item is a valid invented workstream L record', () => {
  for (const it of ALL_ITEMS) norm(it);
});

// ================================================================ K1-AC2 sanitize keeps kit
test('K1-AC2 DCCPlay.sanitize: an absent kit becomes empty()', () => {
  K();
  const r = P.fromCode(CODE.dana, { now: NOW_MS, id: DANA });
  delete r.kit;
  assert.deepEqual(P.sanitize(r).kit, emptyKit());
  assert.deepEqual(P.loadStored(r).rec.kit, emptyKit());
});

test('K1-AC2 DCCPlay.sanitize keeps a valid kit, checks each item with DCCLibrary.validateItem, and is stable', () => {
  K();
  const items = [
    ent(LADLE, { qty: 3, note: 'From the vending room' }),
    ent(VISOR, { at: 'hot' }),
    ent(LANTERN, { left: 2 }),
  ];
  const r = mk('dana', DANA, (x) => {
    x.kit = { items, spells: ['Heal'], gold: 12, junk: 40 };
  });
  assert.equal(r.kit.items.length, 3);
  assert.deepEqual(
    r.kit.items.map((e) => [e.id, e.item, e.qty, e.at]),
    items.map((e) => [e.id, e.item, e.qty, e.at]),
  );
  assert.equal(r.kit.items[0].note, 'From the vending room');
  assert.equal(r.kit.items[2].left, 2);
  assert.deepEqual(r.kit.spells, ['Heal']);
  assert.equal(r.kit.gold, 12);
  assert.equal(r.kit.junk, 40);
  assert.deepEqual(P.sanitize(clone(r)), r, 'sanitize is idempotent');
  // markup is data: kept as typed
  const odd = mk('dana', DANA, (x) => {
    x.kit = { ...emptyKit(), items: [ent({ ...LADLE, name: '<img src=x onerror=alert(1)>' })] };
  });
  assert.equal(odd.kit.items[0].item.name, '<img src=x onerror=alert(1)>');
});

test('K1-AC2 the DCT1. export carries the kit, and import gives it back', () => {
  K();
  const r = mk('dana', DANA, (x) => {
    x.kit = { items: [ent(LADLE, { qty: 2, note: 'dented' }), ent(VISOR)], spells: ['Heal'], gold: 7, junk: 3 };
  });
  const back = P.importExport(P.exportCode(r));
  assert.deepEqual(back.kit, r.kit);
});

/** Each broken kit: strict sanitize throws Error('bad'); trusted sanitize keeps the crawler, trims, and notes it. */
const BROKEN = [
  ['items not a list', () => ({ ...emptyKit(), items: 'lots' })],
  ['101 items', () => ({ ...emptyKit(), items: Array.from({ length: 101 }, (_, i) => ent(pebble(i))) })],
  [
    'an invalid item record',
    () => ({ ...emptyKit(), items: [{ ...ent(LADLE), item: { name: 'Odd Thing', kind: 'snack', tier: 'bronze' } }] }),
  ],
  [
    'an item with an unknown key',
    () => ({ ...emptyKit(), items: [{ ...ent(LADLE), item: { ...LADLE, colour: 'red' } }] }),
  ],
  ['qty 0', () => ({ ...emptyKit(), items: [ent(LADLE, { qty: 0 })] })],
  ['qty 1000', () => ({ ...emptyKit(), items: [ent(LADLE, { qty: 1000 })] })],
  ['qty not a whole number', () => ({ ...emptyKit(), items: [ent(LADLE, { qty: 1.5 })] })],
  ['an unknown place', () => ({ ...emptyKit(), items: [ent(LADLE, { at: 'shoulder' })] })],
  ['a bad entry id', () => ({ ...emptyKit(), items: [ent(LADLE, { id: 'x1' })] })],
  [
    'two items in one single slot',
    () => ({ ...emptyKit(), items: [ent(VISOR, { at: 'head' }), ent(HELM, { at: 'head' })] }),
  ],
  [
    '11 Hotlist items',
    () => ({ ...emptyKit(), items: Array.from({ length: 11 }, (_, i) => ent(pebble(i), { at: 'hot' })) }),
  ],
  [
    '10 Hotlist items and a spell',
    () => ({
      items: Array.from({ length: 10 }, (_, i) => ent(pebble(i), { at: 'hot' })),
      spells: ['Heal'],
      gold: 0,
      junk: 0,
    }),
  ],
  [
    '11 accessories',
    () => ({ ...emptyKit(), items: Array.from({ length: 11 }, (_, i) => ent(ring(i), { at: 'ring' })) }),
  ],
  [
    'two waist items',
    () => ({
      ...emptyKit(),
      items: [ent(belt('Rope Belt'), { at: 'waist' }), ent(belt('Cord Belt'), { at: 'waist' })],
    }),
  ],
  ['gold below 0', () => ({ ...emptyKit(), gold: -1 })],
  ['gold past the cap', () => ({ ...emptyKit(), gold: 1000000000 })],
  ['junk past the cap', () => ({ ...emptyKit(), junk: 100000 })],
  ['gold not a whole number', () => ({ ...emptyKit(), gold: 2.5 })],
];
for (const [what, make] of BROKEN) {
  test(`K1-AC2 sanitize strict refuses a kit with ${what}; trusted trims it with a load note`, () => {
    K();
    const r = mk('dana', DANA);
    r.kit = make();
    assert.throws(
      () => P.sanitize(clone(r)),
      (e) => e instanceof Error && e.message === 'bad',
      `strict: ${what}`,
    );
    let out;
    assert.doesNotThrow(() => {
      out = P.loadStored(clone(r));
    }, `trusted: ${what} must not throw`);
    assert.ok(out.notes.length > 0, `trusted: ${what} gives a load note`);
    const k = out.rec.kit;
    assert.ok(Array.isArray(k.items) && k.items.length <= 100, 'trusted: at most 100 items');
    assert.ok(hotCount(out.rec) <= 10, 'trusted: at most 10 Hotlist entries');
    assert.ok(accCount(out.rec) <= 10, 'trusted: at most 10 accessories');
    assert.ok(k.items.filter((e) => e.at === 'waist').length <= 1, 'trusted: one waist item');
    for (const s of SINGLE) assert.ok(k.items.filter((e) => e.at === s).length <= 1, `trusted: one item at ${s}`);
    for (const e of k.items) {
      assert.ok(Number.isInteger(e.qty) && e.qty >= 1 && e.qty <= 999, 'trusted: qty 1..999');
      assert.ok(L.validateItem(e.item).ok, 'trusted: every kept item validates');
      assert.match(e.id, ID_RE);
    }
    assert.ok(Number.isInteger(k.gold) && k.gold >= 0 && k.gold <= 999999999, 'trusted: gold in range');
    assert.ok(Number.isInteger(k.junk) && k.junk >= 0 && k.junk <= 99999, 'trusted: junk in range');
    assert.doesNotThrow(() => P.sanitize(out.rec), 'the trimmed record passes strict sanitize');
  });
}

test('K1-AC2 a DCT1. code with a broken kit is refused on import', () => {
  K();
  const r = mk('dana', DANA);
  r.kit = { ...emptyKit(), gold: -5 };
  const code = 'DCT1.' + Buffer.from(JSON.stringify(r), 'utf8').toString('base64');
  assert.throws(() => P.importExport(code), /bad/);
});

// Fingerprints of DCCPlay.fromCode for the 3 samples and the 5 golden crawlers, taken from the committed code before
// K (commit f31e366), as SHA-256 of key-sorted JSON. With the kit, the same codes must give the same records apart from
// an empty kit.
const canon = (v) =>
  Array.isArray(v)
    ? '[' + v.map(canon).join(',') + ']'
    : v && typeof v === 'object'
      ? '{' +
        Object.keys(v)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + canon(v[k]))
          .join(',') +
        '}'
      : JSON.stringify(v);
const PRE_K = [
  '4d9dae7cfbc3654de88726b4ac3bc59242b0c001329c095bf5fd1db8ff5e8db8',
  '3f1bcc067a1f756b87d7dde058f6443c746e458b9ec3762670a676179156a42e',
  '57c330ffbb861b5108065e9004b215ea891cfb765f3308efa9eae55fb4b5d13b',
  '87d99f02e6f00921aecfd89aea2948a5aae4b9005724f1a960f74d1aaa1b0c22',
  '88f2bfb31606fb627213da1986b11d9e4604068658ade2ee73e361e72fe74fec',
  '82104f70d6a837de12b1956e17ed41375a235b2dd532b425164285a80b803e58',
  'f67daff3e562e47deb3aa2630714a8d816217306ca8454bd23ecd04f580b8e03',
  '9af25066836c73ba04e050e10deee29cfea9e361a3298150942f87637c5cd655',
];
test('K1-AC2 ZD17 the three samples and the golden crawlers decode to the same crawlers (plus their starting kit)', () => {
  K();
  const codes = SAMPLE_CODES.concat(GOLDEN.map((c) => R.encode(clone(c.draft))));
  assert.equal(codes.length, PRE_K.length);
  codes.forEach((code, i) => {
    const r = P.fromCode(code, { now: Date.UTC(2026, 11, 10, 20), id: 'cfp' });
    const s = P.sanitize(r);
    // ZD17: fromCode starts the kit with what the crawler walked in with; sanitize keeps it as made
    assert.deepEqual(s.kit, r.kit, `crawler ${i}: sanitize keeps fromCode's starting kit`);
    assert.deepEqual({ ...s.kit, items: [] }, emptyKit(), `crawler ${i}: nothing but the starting items`);
    const bare = clone(s);
    delete bare.kit;
    // U6-AC1 (lead): sanitize now writes state.unspent (0 for these crawlers); the pre-K hashes leave it out.
    assert.equal(bare.state.unspent, 0, `crawler ${i}: unspent starts at 0`);
    delete bare.state.unspent;
    assert.equal(createHash('sha256').update(canon(bare)).digest('hex'), PRE_K[i], `crawler ${i} decodes as before K`);
    const back = P.importExport(P.exportCode(s));
    assert.deepEqual(back, s, `crawler ${i}: DCT1. round trip unchanged`);
  });
});

// ================================================================ itemAdd
test('K1-AC3 itemAdd puts a validated item record in the pack, qty 1 by default, and returns its id', () => {
  const st = party();
  const { st: s2, id, out } = add(st, DANA, LADLE);
  const e = byId(s2, DANA, id);
  assert.ok(e, 'the new entry is in the kit');
  assert.match(e.id, ID_RE);
  assert.deepEqual(e.item, norm(LADLE));
  assert.equal(e.qty, 1);
  assert.equal(e.at, 'pack');
  assert.deepEqual(out.changed, [DANA]);
  assert.equal(undos(s2, DANA).length, 1, 'one undo step');
  const { st: s3, id: id2 } = add(s2, DANA, LADLE);
  assert.notEqual(id2, id, 'each add gets its own id');
  assert.equal(itemsOf(s3, DANA).length, 2);
});

test('K1-AC3 itemAdd takes a DIT1. share code, a qty and a note; an item with uses starts with left = uses', () => {
  const st = party();
  const code = L.encode('item', LANTERN);
  assert.ok(code && code.startsWith('DIT1.'));
  const out = step(st, 'itemAdd', DANA, { code, qty: 4, note: 'From the vending room' });
  const e = byId(out.state, DANA, out.result.itemId);
  assert.deepEqual(e.item, norm(LANTERN));
  assert.equal(e.qty, 4);
  assert.equal(e.note, 'From the vending room');
  assert.equal(e.left, 3);
  const c = add(st, DANA, LOZENGE, { qty: 2 });
  assert.equal(byId(c.st, DANA, c.id).left, undefined, 'a consumable has no left');
});

test('K1-AC3 itemAdd drops a library id and owner from the record', () => {
  const st = party();
  const { st: s2, id } = add(st, DANA, { ...VISOR, id: 'i_abcdefghijklmnopqrst', owner: 'gm@example.com' });
  assert.deepEqual(byId(s2, DANA, id).item, norm(VISOR));
});

test('K1-AC3 itemAdd refuses a bad record, a bad code, a bad qty or note, and neither item nor code (invalid)', () => {
  const st = party();
  const bad = [
    { item: { name: 'Odd Thing', kind: 'snack', tier: 'bronze' } },
    { item: { name: '', kind: 'gear', tier: 'bronze' } },
    { item: { ...LADLE, tier: 'bronze', benefits: [{ kind: 'buff', text: 'x' }] } }, // too many for bronze
    { item: 'Brass Ladle' },
    { code: 'DIT1.!!!not-base64' },
    { code: L.encode('monster', { name: 'Test Mob', kind: 'mob' }) },
    { code: 'DCT1.' },
    { item: clone(LADLE), qty: 0 },
    { item: clone(LADLE), qty: 1000 },
    { item: clone(LADLE), qty: 2.5 },
    { item: clone(LADLE), note: 'n'.repeat(121) },
    {},
  ];
  for (const f of bad) refuse(st, cop(st, 'itemAdd', DANA, f), 'invalid');
});

test('K1-AC3 itemAdd past 100 entries is refused cap', () => {
  const full = Array.from({ length: 100 }, (_, i) => ent(pebble(i)));
  const st = partyWith(full);
  assert.equal(itemsOf(st, DANA).length, 100);
  refuse(st, cop(st, 'itemAdd', DANA, { item: clone(LADLE) }), 'cap');
  const st99 = partyWith(full.slice(0, 99));
  assert.equal(itemsOf(add(st99, DANA, LADLE).st, DANA).length, 100, 'the 100th entry fits');
});

// ================================================================ itemEdit, itemRemove
test('K1-AC3 itemEdit changes qty and note; bad values invalid; unknown item not_found', () => {
  const e = ent(LADLE, { qty: 2 });
  const st = partyWith([e]);
  let out = step(st, 'itemEdit', DANA, { itemId: e.id, qty: 7 });
  assert.equal(byId(out.state, DANA, e.id).qty, 7);
  out = step(out.state, 'itemEdit', DANA, { itemId: e.id, note: 'Polished' });
  assert.equal(byId(out.state, DANA, e.id).note, 'Polished');
  assert.equal(byId(out.state, DANA, e.id).qty, 7, 'qty kept when only the note changes');
  for (const f of [{ qty: 0 }, { qty: 1000 }, { qty: -1 }, { note: 'n'.repeat(121) }])
    refuse(st, cop(st, 'itemEdit', DANA, { itemId: e.id, ...f }), 'invalid');
  refuse(st, cop(st, 'itemEdit', DANA, { itemId: 'knone', qty: 2 }), 'not_found');
});

test('K1-AC3 itemRemove drops some or all; an unknown item is not_found', () => {
  const e = ent(LADLE, { qty: 5 });
  const st = partyWith([e]);
  let out = step(st, 'itemRemove', DANA, { itemId: e.id, qty: 2 });
  assert.equal(byId(out.state, DANA, e.id).qty, 3);
  out = step(out.state, 'itemRemove', DANA, { itemId: e.id, qty: 3 });
  assert.equal(byId(out.state, DANA, e.id), undefined, 'removing the last ones removes the entry');
  out = step(st, 'itemRemove', DANA, { itemId: e.id });
  assert.equal(itemsOf(out.state, DANA).length, 0, 'no qty removes all');
  refuse(st, cop(st, 'itemRemove', DANA, { itemId: 'knone' }), 'not_found');
  refuse(st, cop(st, 'itemRemove', DANA, { itemId: e.id, qty: 0 }), 'invalid');
});

test('K1-AC3 K1-AC4 itemRemove of an equipped item unequips it first: the numbers go back exactly', () => {
  const e = ent(VISOR);
  const st = partyWith([e]);
  const before = numbers(rec(st, DANA));
  const eq = equip(st, DANA, e.id, 'head').state;
  assert.notDeepEqual(numbers(rec(eq, DANA)), before);
  const out = step(eq, 'itemRemove', DANA, { itemId: e.id });
  assert.deepEqual(numbers(rec(out.state, DANA)), before);
  assert.equal(itemsOf(out.state, DANA).length, 0);
});

// ================================================================ itemGive
// Changed for review-K1 lead decision 5: the receiver gets ver and a log line but no undo step (was: an undo step each).
test('K1-AC3 itemGive moves some of a stack to the receiver pack: both crawlers change and get ver and a log line; only the giver gets an undo step', () => {
  const e = ent(LADLE, { qty: 3, note: 'dented' });
  const st = partyWith([e]);
  const out = step(st, 'itemGive', DANA, { itemId: e.id, to: MARCUS, qty: 1 });
  assert.equal(byId(out.state, DANA, e.id).qty, 2);
  const got = byName(out.state, MARCUS, 'Brass Ladle');
  assert.ok(got, 'Marcus has the ladle');
  assert.equal(got.qty, 1);
  assert.equal(got.at, 'pack');
  assert.deepEqual(got.item, norm(LADLE));
  assert.deepEqual([...out.changed].sort(), [DANA, MARCUS].sort());
  assert.equal(find(out.state, DANA).ver, out.state.version);
  assert.equal(find(out.state, MARCUS).ver, out.state.version);
  assert.equal(undos(out.state, DANA).length, 1);
  assert.equal(undos(out.state, MARCUS).length, 0, 'the receiver gets no undo step (review-K1 decision 5)');
  assert.equal(logs(out.state, DANA).length, 1, 'the giver gets a log line');
  assert.equal(logs(out.state, MARCUS).length, 1, 'the receiver gets a log line');
  assert.equal(find(out.state, SAM).ver, find(st, SAM).ver, 'a third crawler is untouched');
  const all = step(st, 'itemGive', DANA, { itemId: e.id, to: MARCUS });
  assert.equal(byId(all.state, DANA, e.id), undefined, 'no qty gives the whole stack');
  assert.equal(byName(all.state, MARCUS, 'Brass Ladle').qty, 3);
});

test('K1-AC3 K1-AC4 itemGive of an equipped item unequips it: the giver numbers go back, the receiver gets it in the pack', () => {
  const e = ent(VISOR);
  const st = partyWith([e]);
  const before = numbers(rec(st, DANA));
  const marcusBefore = numbers(rec(st, MARCUS));
  const eq = equip(st, DANA, e.id, 'head').state;
  const out = step(eq, 'itemGive', DANA, { itemId: e.id, to: MARCUS });
  assert.deepEqual(numbers(rec(out.state, DANA)), before);
  const got = byName(out.state, MARCUS, 'Tin Visor');
  assert.equal(got.at, 'pack');
  assert.equal(got.applied, undefined, 'nothing applied on the receiver');
  assert.deepEqual(numbers(rec(out.state, MARCUS)), marcusBefore);
});

test('K1-AC3 itemGive refusals: unknown receiver not_found, a full receiver cap, unknown item not_found, self', () => {
  const e = ent(LADLE);
  const full = Array.from({ length: 100 }, (_, i) => ent(pebble(i)));
  const st = party([
    mk('dana', DANA, (r) => {
      r.kit.items = [e];
    }),
    mk('marcus', MARCUS, (r) => {
      r.kit.items = full;
    }),
    mk('sam', SAM),
  ]);
  refuse(st, cop(st, 'itemGive', DANA, { itemId: e.id, to: 'cnobody' }), 'not_found');
  refuse(st, cop(st, 'itemGive', DANA, { itemId: e.id, to: MARCUS }), 'cap');
  refuse(st, cop(st, 'itemGive', DANA, { itemId: 'knone', to: SAM }), 'not_found');
  refuse(st, cop(st, 'itemGive', DANA, { itemId: e.id, to: DANA }), ['invalid', 'not_found']);
  refuse(st, cop(st, 'itemGive', DANA, { itemId: e.id, to: SAM, qty: 2 }), 'invalid');
});

// Changed for review-K1 lead decision 5: one undo, from the giver, reverts both sides (was: each crawler undoes its
// own side). The receiver's `updated` stamp is not compared, since the receiver is not restored from a snapshot.
test('K1-AC5 itemGive undo: one undo on the giver restores the giver exactly and takes the item back from the receiver', () => {
  const e = ent(VISOR);
  let st = partyWith([e]);
  st = equip(st, DANA, e.id, 'head').state;
  const dana0 = clone(rec(st, DANA));
  const marcus0 = clone(rec(st, MARCUS));
  st = step(st, 'itemGive', DANA, { itemId: e.id, to: MARCUS }).state;
  st = undoOp(st, DANA).state;
  assert.deepEqual(rec(st, DANA), dana0, 'undo on the giver restores the giver');
  const bare = (r) => {
    const c = clone(r);
    delete c.updated;
    return c;
  };
  assert.deepEqual(bare(rec(st, MARCUS)), bare(marcus0), 'the receiver is restored too, in the same undo');
});

// ================================================================ equip
test('K1-AC3 K1-AC4 equip applies +X stat to enhanced and the item DR; unequip (stow) takes back exactly', () => {
  const e = ent(VISOR);
  const st = partyWith([e]);
  const r0 = rec(st, DANA);
  const before = numbers(r0);
  const out = equip(st, DANA, e.id, 'head');
  const r1 = rec(out.state, DANA);
  assert.equal(r1.stats.CON.enh, r0.stats.CON.enh + 2);
  assert.equal(r1.stats.CON.base, r0.stats.CON.base, 'base score untouched');
  assert.equal(r1.state.dr, r0.state.dr + 1);
  const en = byId(out.state, DANA, e.id);
  assert.equal(en.at, 'head');
  assert.equal(en.applied.stats.CON, 2);
  assert.equal(en.applied.dr, 1);
  const back = step(out.state, 'stow', DANA, { itemId: e.id, to: 'pack' });
  assert.deepEqual(numbers(rec(back.state, DANA)), before);
  const b = byId(back.state, DANA, e.id);
  assert.equal(b.at, 'pack');
  assert.equal(b.applied, undefined, 'applied only while equipped');
});

test('K1-AC4 a dr benefit adds its integer x, or 1 when x is not an integer', () => {
  const a = ent(FOIL_VEST);
  const st = partyWith([a]);
  const out = equip(st, DANA, a.id, 'torso');
  assert.equal(rec(out.state, DANA).state.dr, rec(st, DANA).state.dr + 1, 'a percent x counts as +1 DR');
  const two = ent({ ...FOIL_VEST, name: 'Foil Vest Mk II', benefits: [{ kind: 'dr', x: 2, when: 'equipped' }] });
  const st2 = partyWith([two]);
  assert.equal(rec(equip(st2, DANA, two.id, 'torso').state, DANA).state.dr, rec(st2, DANA).state.dr + 2);
});

test('K1-AC4 clamping: a stat near 0 with a negative benefit, and DR cut at 0, both come back exactly', () => {
  const c = ent(DULL_CHARM); // CHA -5 on Dana's CHA 2: clamps at 0, applies -2
  const p = ent(DENTED_PLATE); // DR -3 on DR 1: clamps at 0, applies -1
  const st = partyWith([c, p], {}, (r) => {
    r.state.dr = 1;
  });
  const before = numbers(rec(st, DANA));
  assert.equal(rec(st, DANA).stats.CHA.enh, 2);
  let s = equip(st, DANA, c.id, 'neck').state;
  assert.equal(rec(s, DANA).stats.CHA.enh, 0, 'CHA clamps at 0');
  assert.equal(byId(s, DANA, c.id).applied.stats.CHA, -2, 'applied keeps what was actually applied');
  s = equip(s, DANA, p.id, 'torso').state;
  assert.equal(rec(s, DANA).state.dr, 0, 'DR clamps at 0');
  assert.equal(byId(s, DANA, p.id).applied.dr, -1);
  s = step(s, 'stow', DANA, { itemId: c.id, to: 'pack' }).state;
  s = step(s, 'itemRemove', DANA, { itemId: p.id }).state;
  assert.deepEqual(numbers(rec(s, DANA)), before);
});

test('K1-AC4 equip and unequip of an INT benefit keep mana within the new max and give the same mana back', () => {
  const t = ent(THINK_CAP);
  const st = partyWith([t]);
  const before = numbers(rec(st, DANA));
  const s = equip(st, DANA, t.id, 'head').state;
  assert.equal(rec(s, DANA).stats.INT.enh, before.stats.INT.enh + 2);
  assert.equal(rec(s, DANA).state.mana, before.mana, 'mana itself is not raised by a bigger max');
  const back = step(s, 'stow', DANA, { itemId: t.id, to: 'hot' }).state;
  assert.deepEqual(numbers(rec(back, DANA)), before);
  assert.equal(byId(back, DANA, t.id).at, 'hot');
});

test('K1-AC3 K1-AC4 equip a weapon sets its skill custom weapon; unequip puts the old line back exactly', () => {
  const w = ent(SPOON);
  const st = partyWith([w]);
  const r0 = rec(st, DANA);
  assert.deepEqual(r0.attacks['Ladle Swing'], { die: '1d6', stat: 'STR' });
  const before = numbers(r0);
  const s = equip(st, DANA, w.id, 'held1').state;
  const r1 = rec(s, DANA);
  assert.deepEqual(r1.attacks['Ladle Swing'], { die: '1d8', stat: 'STR' });
  assert.equal(r1.stats.STR.enh, r0.stats.STR.enh + 1);
  const info = P.attackInfo(r1, skill(r1, 'Ladle Swing'));
  assert.equal(info.baseDie, '1d8', 'the attack line now uses the weapon die');
  const ap = byId(s, DANA, w.id).applied.attack;
  assert.equal(ap.skill, 'Ladle Swing');
  assert.deepEqual(ap.prev, { die: '1d6', stat: 'STR' });
  const back = step(s, 'stow', DANA, { itemId: w.id, to: 'pack' }).state;
  assert.deepEqual(numbers(rec(back, DANA)), before);
});

test('K1-AC4 a ranged weapon with no earlier line: Ranged is set, and unequip leaves no custom weapon behind', () => {
  const w = ent(SLING);
  const st = party([
    mk('dana', DANA),
    mk('marcus', MARCUS),
    mk('sam', SAM, (r) => {
      r.kit.items = [w];
    }),
  ]);
  const before = numbers(rec(st, SAM));
  assert.equal(rec(st, SAM).attacks['Band Snap'], undefined);
  const s = equip(st, SAM, w.id, 'held2').state;
  assert.deepEqual(rec(s, SAM).attacks['Band Snap'], { die: '1d4', stat: 'DEX', range: 'Ranged' });
  assert.equal(byId(s, SAM, w.id).applied.attack.prev, null);
  const back = step(s, 'itemRemove', SAM, { itemId: w.id }).state;
  assert.deepEqual(numbers(rec(back, SAM)), before);
});

test('K1-AC4 a weapon whose skill is not on the sheet, or whose die is not a DICE_CHOICES die, changes no attack', () => {
  const stray = ent(STRAY_SPOON);
  const big = ent(BIG_SPOON);
  const st = partyWith([stray, big]);
  const s1 = equip(st, DANA, stray.id, 'held1').state;
  assert.deepEqual(rec(s1, DANA).attacks, rec(st, DANA).attacks);
  const s2 = equip(s1, DANA, big.id, 'held2').state;
  assert.deepEqual(rec(s2, DANA).attacks, rec(st, DANA).attacks);
  assert.deepEqual(K().effects(rec(st, DANA), big.id, 'held2'), []);
});

test('K1-AC3 equip: the slot must fit the item (invalid); held1 and held2 take any held item', () => {
  const v = ent(VISOR);
  const l = ent(LADLE); // slot none
  const s1 = ent(SPOON); // held1
  const s2 = ent(BIG_SPOON); // held2
  const st = partyWith([v, l, s1, s2]);
  for (const slot of ['feet', 'held1', 'ring', 'pack', 'hot', 'none', 'shoulder', ''])
    refuse(st, cop(st, 'equip', DANA, { itemId: v.id, slot }), 'invalid');
  for (const slot of ['head', 'held1', 'none', 'other'])
    refuse(st, cop(st, 'equip', DANA, { itemId: l.id, slot }), 'invalid');
  refuse(st, cop(st, 'equip', DANA, { itemId: 'knone', slot: 'head' }), 'not_found');
  assert.equal(byId(equip(st, DANA, s1.id, 'held2').state, DANA, s1.id).at, 'held2');
  assert.equal(byId(equip(st, DANA, s2.id, 'held1').state, DANA, s2.id).at, 'held1');
  refuse(st, cop(st, 'equip', DANA, { itemId: s1.id, slot: 'hands' }), 'invalid');
});

test('K1-AC3 K1-AC4 equipping into a full single slot moves the old item to the pack, taking it off exactly', () => {
  const v = ent(VISOR); // CON +2, DR 1
  const h = ent(HELM); // STR +1, DR 2
  const st = partyWith([v, h]);
  const r0 = rec(st, DANA);
  const before = numbers(r0);
  let s = equip(st, DANA, v.id, 'head').state;
  s = equip(s, DANA, h.id, 'head').state;
  const r = rec(s, DANA);
  assert.equal(byId(s, DANA, v.id).at, 'pack');
  assert.equal(byId(s, DANA, v.id).applied, undefined);
  assert.equal(byId(s, DANA, h.id).at, 'head');
  assert.equal(r.stats.CON.enh, r0.stats.CON.enh, 'the visor CON bonus is gone');
  assert.equal(r.stats.STR.enh, r0.stats.STR.enh + 1);
  assert.equal(r.state.dr, r0.state.dr + 2);
  s = step(s, 'stow', DANA, { itemId: h.id, to: 'pack' }).state;
  assert.deepEqual(numbers(rec(s, DANA)), before);
});

test('K1-AC3 accessories: at most 10 together (cap); at most one waist item (cap)', () => {
  const rings = Array.from({ length: 11 }, (_, i) => ent(ring(i)));
  let st = partyWith(rings);
  for (let i = 0; i < 10; i++) st = equip(st, DANA, rings[i].id, 'ring').state;
  assert.equal(accCount(rec(st, DANA)), 10);
  refuse(st, cop(st, 'equip', DANA, { itemId: rings[10].id, slot: 'ring' }), 'cap');
  const b1 = ent(belt('Rope Belt'));
  const b2 = ent(belt('Cord Belt'));
  let s2 = partyWith([b1, b2]);
  s2 = equip(s2, DANA, b1.id, 'waist').state;
  refuse(s2, cop(s2, 'equip', DANA, { itemId: b2.id, slot: 'waist' }), 'cap');
  refuse(s2, cop(s2, 'equip', DANA, { itemId: b2.id, slot: 'ring' }), 'invalid');
});

// ================================================================ effects()
test('K1-AC4 effects() lists the spec strings for a stat, DR, a weapon line and a displaced item', () => {
  const v = ent(VISOR);
  const w = ent(SPOON);
  const cap = ent(PLAIN_CAP);
  const st = partyWith([v, w, cap]);
  const r = rec(st, DANA);
  assert.equal(r.stats.CON.enh, 4);
  assert.deepEqual([...K().effects(r, v.id, 'head')].sort(), ['CON enhanced 4 → 6', 'DR 0 → 1'].sort());
  assert.deepEqual(
    [...K().effects(r, w.id, 'held1')].sort(),
    ['Ladle Swing: die 1d6 → 1d8, damage stat STR', 'STR enhanced 6 → 7'].sort(),
  );
  assert.deepEqual(K().effects(r, cap.id, 'head'), [], 'nothing changes: []');
  const s = equip(st, DANA, cap.id, 'head').state;
  assert.deepEqual(
    [...K().effects(rec(s, DANA), v.id, 'head')].sort(),
    ['CON enhanced 4 → 6', 'DR 0 → 1', 'Moves Felt Cap to the pack'].sort(),
  );
});

test('K1-AC4 effects() lists exactly the stat and DR changes equip then makes (several items and slots)', () => {
  const list = [
    ent(VISOR),
    ent(HELM),
    ent(THINK_CAP),
    ent(DULL_CHARM),
    ent(DENTED_PLATE),
    ent(FOIL_VEST),
    ent(MITTENS),
  ];
  const slots = ['head', 'head', 'head', 'neck', 'torso', 'torso', 'hands'];
  let st = partyWith(list, {}, (r) => {
    r.state.dr = 1;
  });
  list.forEach((e, i) => {
    const r = rec(st, DANA);
    const eff = K().effects(r, e.id, slots[i]);
    assert.ok(Array.isArray(eff) && eff.every((x) => typeof x === 'string'), 'effects are plain strings');
    const displaced = r.kit.items.find((x) => x.at === slots[i]);
    st = equip(st, DANA, e.id, slots[i]).state;
    const r2 = rec(st, DANA);
    const want = [];
    for (const s of R.STATS)
      if (r.stats[s].enh !== r2.stats[s].enh) want.push(`${s} enhanced ${r.stats[s].enh} → ${r2.stats[s].enh}`);
    if (r.state.dr !== r2.state.dr) want.push(`DR ${r.state.dr} → ${r2.state.dr}`);
    if (displaced) want.push(`Moves ${displaced.item.name} to the pack`);
    assert.deepEqual([...eff].sort(), want.sort(), `effects of ${e.item.name} in ${slots[i]}`);
  });
});

test('K1-AC4 effects() never changes the record', () => {
  const v = ent(VISOR);
  const st = partyWith([v]);
  const r = rec(st, DANA);
  const before = clone(r);
  K().effects(r, v.id, 'head');
  assert.deepEqual(r, before);
});

// ================================================================ notes(), hotlist()
test('K1-AC3 notes(): each equipped non-number benefit and reminder, and each carried benefit, prefixed by the name', () => {
  const w = ent(SPOON); // equipped: buff (note), STR +1 (number), reminder (note)
  const pw = ent(POCKET_WATCH); // pack: two carried benefits (notes)
  const vs = ent(VISOR); // pack, not equipped: no notes
  let st = partyWith([w, pw, vs]);
  st = equip(st, DANA, w.id, 'held1').state;
  const n = K().notes(rec(st, DANA));
  assert.ok(Array.isArray(n) && n.every((x) => typeof x === 'string'), 'notes are plain strings');
  assert.equal(n.length, 4, `four notes: ${JSON.stringify(n)}`);
  assert.equal(n.filter((x) => x.startsWith('Copper Spoon')).length, 2);
  assert.equal(n.filter((x) => x.startsWith('Pocket Watch')).length, 2);
  assert.ok(n.some((x) => x.includes('Shiny in torchlight')));
  assert.ok(n.some((x) => x.includes('Rings when struck')));
  assert.ok(n.some((x) => x.includes('Always knows the hour')));
  assert.ok(n.some((x) => x.startsWith('Pocket Watch') && x.includes('Tactics')));
  assert.ok(!n.some((x) => x.startsWith('Tin Visor')), 'an item in the pack gives no equipped notes');
  assert.deepEqual(K().notes(rec(party(), DANA)), []);
});

test('K1-AC3 hotlist(): Hotlist items and spells, at most 10', () => {
  const a = ent(LADLE, { at: 'hot' });
  const b = ent(LOZENGE, { at: 'hot' });
  const c = ent(VISOR);
  const st = partyWith([a, b, c], { spells: ['Heal'] });
  const h = K().hotlist(rec(st, DANA));
  const key = (x) => `${x.type}|${x.id || ''}|${x.name}`;
  assert.deepEqual(h.map(key).sort(), [`item|${a.id}|Brass Ladle`, `item|${b.id}|Mint Lozenge`, 'spell||Heal'].sort());
  const ten = partyWith(
    Array.from({ length: 9 }, (_, i) => ent(pebble(i), { at: 'hot' })),
    { spells: ['Heal'] },
  );
  assert.equal(K().hotlist(rec(ten, DANA)).length, 10);
});

// ================================================================ stow, hotSpell
test('K1-AC3 stow: to hot and back; an equipped item is unequipped first; Hotlist full (counting spells) is cap', () => {
  const v = ent(VISOR);
  let st = partyWith([v]);
  const before = numbers(rec(st, DANA));
  st = equip(st, DANA, v.id, 'head').state;
  st = step(st, 'stow', DANA, { itemId: v.id, to: 'hot' }).state;
  assert.equal(byId(st, DANA, v.id).at, 'hot');
  assert.deepEqual(numbers(rec(st, DANA)), before, 'unequipped on the way to the Hotlist');
  st = step(st, 'stow', DANA, { itemId: v.id, to: 'pack' }).state;
  assert.equal(byId(st, DANA, v.id).at, 'pack');
  const x = ent(LADLE);
  const full = partyWith([...Array.from({ length: 9 }, (_, i) => ent(pebble(i), { at: 'hot' })), x], {
    spells: ['Heal'],
  });
  refuse(full, cop(full, 'stow', DANA, { itemId: x.id, to: 'hot' }), 'cap');
  refuse(full, cop(full, 'stow', DANA, { itemId: x.id, to: 'head' }), 'invalid');
  refuse(full, cop(full, 'stow', DANA, { itemId: 'knone', to: 'pack' }), 'not_found');
});

test('K1-AC3 hotSpell: a Spell skill on the sheet goes on and off; anything else invalid; full is cap', () => {
  let st = party();
  st = step(st, 'hotSpell', MARCUS, { name: 'Fire Fingers', on: true }).state;
  assert.deepEqual(kitOf(st, MARCUS).spells, ['Fire Fingers']);
  st = step(st, 'hotSpell', MARCUS, { name: 'Heal', on: true }).state;
  assert.equal(kitOf(st, MARCUS).spells.length, 2);
  st = step(st, 'hotSpell', MARCUS, { name: 'Fire Fingers', on: false }).state;
  assert.deepEqual(kitOf(st, MARCUS).spells, ['Heal']);
  refuse(st, cop(st, 'hotSpell', MARCUS, { name: 'Perception', on: true }), 'invalid'); // a Utility skill
  refuse(st, cop(st, 'hotSpell', MARCUS, { name: 'Frost Scar', on: true }), 'invalid'); // not on the sheet
  refuse(st, cop(st, 'hotSpell', DANA, { name: 'Fire Fingers', on: true }), 'invalid');
  const full = party([
    mk('dana', DANA),
    mk('marcus', MARCUS, (r) => {
      r.kit.items = Array.from({ length: 10 }, (_, i) => ent(pebble(i), { at: 'hot' }));
    }),
  ]);
  refuse(full, cop(full, 'hotSpell', MARCUS, { name: 'Fire Fingers', on: true }), 'cap');
});

// ================================================================ itemUse
test('K1-AC3 itemUse: a consumable loses 1 from qty and goes at 0; logs "Used <name>" with its used benefits as notes', () => {
  const e = ent(LOZENGE, { qty: 2 });
  let out = step(partyWith([e]), 'itemUse', DANA, { itemId: e.id });
  assert.equal(byId(out.state, DANA, e.id).qty, 1);
  const le = kindEntry(out, 'use');
  assert.ok(le, 'a use log entry');
  assert.ok(hasText(le, 'Used Mint Lozenge'), `log text: ${JSON.stringify(le)}`);
  assert.ok(Array.isArray(le.notes) && le.notes.length === 1 && le.notes[0].includes('Fresh breath for an hour'));
  out = step(out.state, 'itemUse', DANA, { itemId: e.id });
  assert.equal(byId(out.state, DANA, e.id), undefined, 'the entry goes at 0');
});

test('K1-AC3 itemUse: a scroll is cast with no mana and logged "Cast <name> from a scroll (no mana)"', () => {
  const e = ent(SCROLL);
  const st = partyWith([e]);
  const out = step(st, 'itemUse', DANA, { itemId: e.id });
  assert.ok(hasText(kindEntry(out, 'use'), 'Cast Spark Page from a scroll (no mana)'));
  assert.equal(rec(out.state, DANA).state.mana, rec(st, DANA).state.mana, 'no mana spent');
  assert.equal(itemsOf(out.state, DANA).length, 0);
});

test('K1-AC3 itemUse: an item with uses loses 1 from left; at 0 left goes back to uses and qty loses 1', () => {
  const e = ent(LANTERN, { qty: 2 });
  let st = partyWith([e]);
  const seen = [];
  for (let i = 0; i < 6; i++) {
    const out = step(st, 'itemUse', DANA, { itemId: e.id });
    assert.ok(hasText(kindEntry(out, 'use'), 'Used Brass Lantern'));
    st = out.state;
    const x = byId(st, DANA, e.id);
    seen.push(x ? [x.qty, x.left] : null);
  }
  assert.deepEqual(seen, [[2, 2], [2, 1], [1, 3], [1, 2], [1, 1], null]);
});

test('K1-AC3 itemUse: anything else is invalid; an unknown item not_found', () => {
  const p = ent(PEBBLE);
  const v = ent(VISOR);
  const st = partyWith([p, v]);
  refuse(st, cop(st, 'itemUse', DANA, { itemId: p.id }), 'invalid');
  refuse(st, cop(st, 'itemUse', DANA, { itemId: v.id }), 'invalid');
  refuse(st, cop(st, 'itemUse', DANA, { itemId: 'knone' }), 'not_found');
});

// Lead: W2-D AC4 (GM 12 Dec 2026) makes itemUse's refusal at 0 actions `no_actions`, like every other combat cost
test('K1-AC3 W2-D AC4 itemUse in combat spends an action; with no actions left it is refused no_actions', () => {
  const e = ent(LOZENGE, { qty: 3 });
  const st = partyWith([e], {}, (r) => {
    r.state.inCombat = true;
    r.state.actions = 1;
  });
  const out = step(st, 'itemUse', DANA, { itemId: e.id });
  assert.equal(rec(out.state, DANA).state.actions, 0);
  refuse(out.state, cop(out.state, 'itemUse', DANA, { itemId: e.id }), 'no_actions');
  const calm = partyWith([e], {}, (r) => {
    r.state.inCombat = false;
    r.state.actions = 0;
  });
  assert.equal(
    rec(step(calm, 'itemUse', DANA, { itemId: e.id }).state, DANA).state.actions,
    0,
    'out of combat: no pip',
  );
});

// ================================================================ wealth
test('K1-AC3 wealth: gold and junk move by delta, never below 0 or past the cap (invalid)', () => {
  let st = party();
  st = step(st, 'wealth', DANA, { field: 'gold', delta: 25 }).state;
  st = step(st, 'wealth', DANA, { field: 'junk', delta: 7 }).state;
  assert.equal(kitOf(st, DANA).gold, 25);
  assert.equal(kitOf(st, DANA).junk, 7);
  st = step(st, 'wealth', DANA, { field: 'gold', delta: -25 }).state;
  assert.equal(kitOf(st, DANA).gold, 0);
  refuse(st, cop(st, 'wealth', DANA, { field: 'gold', delta: -1 }), 'invalid');
  refuse(st, cop(st, 'wealth', DANA, { field: 'junk', delta: -8 }), 'invalid');
  refuse(st, cop(st, 'wealth', DANA, { field: 'junk', delta: 99999 }), 'invalid'); // 7 + 99999 > 99999
  st = step(st, 'wealth', DANA, { field: 'junk', delta: 99992 }).state;
  assert.equal(kitOf(st, DANA).junk, 99999);
  st = step(st, 'wealth', DANA, { field: 'gold', delta: 999999999 }).state;
  assert.equal(kitOf(st, DANA).gold, 999999999);
  refuse(st, cop(st, 'wealth', DANA, { field: 'gold', delta: 1 }), 'invalid');
  for (const f of [
    { field: 'silver', delta: 1 },
    { field: 'gold', delta: 1.5 },
    { field: 'gold', delta: '5' },
  ])
    refuse(st, cop(st, 'wealth', DANA, f), 'invalid');
});

// ================================================================ advance
const ticked = (names, extra) => (r) => {
  for (const n of names) skill(r, n).tick = true;
  if (extra) extra(r);
};
const advParty = (mutate) => party([mk('dana', DANA, mutate), mk('marcus', MARCUS), mk('sam', SAM)]);
const rollFor = (out, n) => out.result.rolls.find((x) => x.n === n);
const reminded = (st0, out, n) => {
  const old = new Set(rec(st0, DANA).state.reminders.map((x) => x.t));
  const texts = rec(out.state, DANA)
    .state.reminders.filter((x) => !old.has(x.t))
    .map((x) => x.t);
  const e = kindEntry(out, 'advance');
  const strs = [];
  const walk = (v) => {
    if (typeof v === 'string') strs.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(out.result);
  walk(e);
  return texts.concat(strs).some((t) => t.includes(n) && /upgrade/i.test(t));
};

test('K1-AC3 advance session: ticked non-Passive skills at rank 4 or lower roll 1d20; >= rank adds 1; ties succeed', () => {
  const st = advParty(
    ticked(['Survival', 'Climbing', 'Escape Artist'], (r) => {
      skill(r, 'Tactics').rk = 5;
      skill(r, 'Tactics').tick = true;
    }),
  );
  const out = step(st, 'advance', DANA, { when: 'session' }, { rng: d20(3) });
  const r = rec(out.state, DANA);
  assert.equal(out.result.rolls.length, 3, 'Tactics (rank 5) is not rolled in a session check');
  assert.deepEqual(rollFor(out, 'Survival'), { n: 'Survival', rk: 3, roll: 3, up: true, typed: false }, 'tie succeeds');
  assert.equal(rollFor(out, 'Climbing').up, true);
  assert.equal(rollFor(out, 'Escape Artist').up, true);
  assert.equal(skill(r, 'Survival').rk, 4);
  assert.equal(skill(r, 'Climbing').rk, 3);
  assert.equal(skill(r, 'Escape Artist').rk, 2);
  for (const n of ['Survival', 'Climbing', 'Escape Artist'])
    assert.equal(skill(r, n).tick, false, `${n} loses its tick`);
  assert.equal(skill(r, 'Tactics').tick, true, 'a skill not rolled keeps its tick');
  assert.equal(skill(r, 'Tactics').rk, 5);
  const e = kindEntry(out, 'advance');
  assert.ok(e, 'one advance log entry');
  assert.deepEqual(e.rolls, out.result.rolls);
  assert.equal(out.log.filter((x) => x.kind === 'advance').length, 1);
  assert.equal(out.result.learned ?? null, null);
});

test('K1-AC3 advance: a roll below the rank adds nothing but still clears the tick', () => {
  const st = advParty(ticked(['Survival']));
  const out = step(st, 'advance', DANA, { when: 'session' }, { rng: d20(2) });
  assert.deepEqual(rollFor(out, 'Survival'), { n: 'Survival', rk: 3, roll: 2, up: false, typed: false });
  assert.equal(skill(rec(out.state, DANA), 'Survival').rk, 3);
  assert.equal(skill(rec(out.state, DANA), 'Survival').tick, false);
});

test('K1-AC3 advance floor: every ticked non-Passive skill rolls; Passive skipped; max 15; a ticked 15 just loses its tick', () => {
  const st = party([
    mk('dana', DANA),
    mk('marcus', MARCUS, (r) => {
      skill(r, 'Detect Lies').rk = 9;
      skill(r, 'First Aid').rk = 14;
      skill(r, 'Perception').rk = 15;
      for (const n of ['Detect Lies', 'First Aid', 'Perception', 'Aiming']) skill(r, n).tick = true;
    }),
  ]);
  const out = step(st, 'advance', MARCUS, { when: 'floor' }, { rng: d20(20) });
  const r = rec(out.state, MARCUS);
  assert.equal(skill(r, 'Detect Lies').rk, 10);
  assert.equal(skill(r, 'First Aid').rk, 15);
  assert.equal(skill(r, 'Perception').rk, 15, 'never past 15');
  assert.equal(skill(r, 'Perception').tick, false, 'a ticked 15 loses its tick');
  assert.ok(!out.result.rolls.some((x) => x.n === 'Perception' && x.up), 'no rank gained at 15');
  assert.ok(!out.result.rolls.some((x) => x.n === 'Aiming'), 'a Passive skill is never rolled');
  assert.equal(skill(r, 'Aiming').rk, 2);
  for (const n of ['Detect Lies', 'First Aid']) assert.equal(skill(r, n).tick, false);
});

test('K1-AC3 advance: learn one skill from Tried untrained at rank 1 on Floors 1-2 (session only); the list clears', () => {
  const st = advParty((r) => {
    r.state.untried = ['Swimming', 'Juggling'];
  });
  const out = step(st, 'advance', DANA, { when: 'session', learn: 'Swimming' });
  const r = rec(out.state, DANA);
  assert.equal(skill(r, 'Swimming').rk, 1);
  assert.deepEqual(r.state.untried, [], 'learning clears Tried untrained');
  assert.equal(out.result.learned, 'Swimming');
  assert.equal(kindEntry(out, 'advance').learned, 'Swimming');
  assert.deepEqual(out.result.rolls, []);
  const f2 = advParty((r) => {
    r.state.untried = ['Swimming'];
    r.state.floor = 2;
  });
  assert.equal(
    skill(rec(step(f2, 'advance', DANA, { when: 'session', learn: 'Swimming' }).state, DANA), 'Swimming').rk,
    1,
  );
});

test('K1-AC3 advance: learn refused on Floor 3, on a floor check, or for a name not in Tried untrained (invalid)', () => {
  const f3 = advParty((r) => {
    r.state.untried = ['Swimming'];
    r.state.floor = 3;
  });
  refuse(f3, cop(f3, 'advance', DANA, { when: 'session', learn: 'Swimming' }), 'invalid');
  const f1 = advParty((r) => {
    r.state.untried = ['Swimming'];
    skill(r, 'Survival').tick = true;
  });
  refuse(f1, cop(f1, 'advance', DANA, { when: 'floor', learn: 'Swimming' }), 'invalid');
  refuse(f1, cop(f1, 'advance', DANA, { when: 'session', learn: 'Juggling' }), 'invalid');
  refuse(f1, cop(f1, 'advance', DANA, { when: 'nap' }), 'invalid');
});

test('K1-AC3 advance with nothing ticked and nothing learned is invalid', () => {
  const st = party();
  refuse(st, cop(st, 'advance', DANA, { when: 'session' }), 'invalid');
  refuse(st, cop(st, 'advance', DANA, { when: 'floor' }), 'invalid');
  const high = advParty(
    ticked([], (r) => {
      skill(r, 'Survival').rk = 6;
      skill(r, 'Survival').tick = true;
    }),
  );
  refuse(high, cop(high, 'advance', DANA, { when: 'session' }), 'invalid');
});

test('K1-AC6 advance: a typed d20 per skill replaces the app die, logged typed: true; out of range is invalid', () => {
  const st = advParty(ticked(['Survival', 'Climbing']));
  const out = step(st, 'advance', DANA, { when: 'session', typed: { Survival: 20 } }, { rng: d20(1) });
  assert.deepEqual(rollFor(out, 'Survival'), { n: 'Survival', rk: 3, roll: 20, up: true, typed: true });
  assert.deepEqual(rollFor(out, 'Climbing'), { n: 'Climbing', rk: 2, roll: 1, up: false, typed: false });
  for (const v of [0, 21, 2.5, '5', null, -1])
    refuse(st, cop(st, 'advance', DANA, { when: 'session', typed: { Survival: v } }), 'invalid');
});

test('K1-AC3 advance: reaching rank 5 (any Floor) reminds to choose the upgrade', () => {
  const st = advParty(
    ticked(['Survival'], (r) => {
      skill(r, 'Survival').rk = 4;
    }),
  );
  const out = step(st, 'advance', DANA, { when: 'session' }, { rng: d20(10) });
  assert.equal(skill(rec(out.state, DANA), 'Survival').rk, 5);
  assert.ok(reminded(st, out, 'Survival'), 'an upgrade reminder for Survival at rank 5');
  const noUp = step(st, 'advance', DANA, { when: 'session' }, { rng: d20(2) });
  assert.ok(!reminded(st, noUp, 'Survival'), 'no reminder without reaching 5');
});

test('K1-AC3 advance: reaching rank 10 or 15 reminds only from Floor 3', () => {
  for (const [from, floor, want] of [
    [9, 3, true],
    [9, 2, false],
    [14, 3, true],
    [14, 1, false],
  ]) {
    const st = advParty(
      ticked(['Tactics'], (r) => {
        skill(r, 'Tactics').rk = from;
        r.state.floor = floor;
      }),
    );
    const out = step(st, 'advance', DANA, { when: 'floor' }, { rng: d20(20) });
    assert.equal(skill(rec(out.state, DANA), 'Tactics').rk, from + 1);
    assert.equal(reminded(st, out, 'Tactics'), want, `rank ${from + 1} on Floor ${floor}`);
  }
});

// ================================================================ lootRoll
const TABLE = {
  name: 'Junk Drawer',
  tier: 'silver',
  entries: [
    { text: 'A bent fork', weight: 1 },
    { text: 'Tin Visor', weight: 3, itemId: 'i_visor' },
  ],
};
const TABLE_ITEMS = [{ id: 'i_visor', ...VISOR }];

test('K1-AC3 lootRoll: a linked entry gives that library item to this crawler pack; logs "Loot: <text>"', () => {
  const st = party();
  const out = step(st, 'lootRoll', DANA, { table: clone(TABLE), items: clone(TABLE_ITEMS) }, { rng: constRng(0.6) });
  assert.deepEqual(out.result.pick, { text: 'Tin Visor', itemId: 'i_visor' });
  const e = byId(out.state, DANA, out.result.itemId);
  assert.ok(e, 'result.itemId names the new kit entry');
  assert.deepEqual(e.item, norm(VISOR));
  assert.equal(e.at, 'pack');
  assert.equal(e.qty, 1);
  assert.ok(hasText(kindEntry(out, 'loot'), 'Loot: Tin Visor'));
  assert.deepEqual(out.changed, [DANA]);
});

test('K1-AC3 lootRoll: a text entry gives a plain gear item at the table tier, or bronze when the table has none', () => {
  const st = party();
  const out = step(st, 'lootRoll', DANA, { table: clone(TABLE), items: clone(TABLE_ITEMS) }, { rng: constRng(0.1) });
  assert.deepEqual(out.result.pick, { text: 'A bent fork' });
  assert.deepEqual(
    byId(out.state, DANA, out.result.itemId).item,
    norm({ name: 'A bent fork', kind: 'gear', tier: 'silver' }),
  );
  assert.ok(hasText(kindEntry(out, 'loot'), 'Loot: A bent fork'));
  const plain = { name: 'Lint Pile', entries: [{ text: 'Pocket lint', weight: 5 }] };
  const o2 = step(st, 'lootRoll', DANA, { table: plain }, { rng: constRng(0.99) });
  assert.deepEqual(
    byId(o2.state, DANA, o2.result.itemId).item,
    norm({ name: 'Pocket lint', kind: 'gear', tier: 'bronze' }),
  );
});

test('K1-AC3 K1-AC6 lootRoll picks by weight with the injected rng exactly as DCCLibrary.rollLoot', () => {
  const st = party();
  for (const v of [0, 0.2, 0.25, 0.3, 0.5, 0.74, 0.75, 0.99]) {
    const want = L.rollLoot(L.validateLootTable(TABLE).value, constRng(v));
    const out = step(st, 'lootRoll', DANA, { table: clone(TABLE), items: clone(TABLE_ITEMS) }, { rng: constRng(v) });
    assert.equal(out.result.pick.text, want.text, `rng ${v}`);
  }
});

test('K1-AC3 lootRoll refuses an empty or bad table (invalid) and a full pack (cap)', () => {
  const st = party();
  for (const table of [
    { name: 'Empty Drawer', entries: [] },
    { name: 'Empty Drawer' },
    { name: '', entries: [{ text: 'x', weight: 1 }] },
    { name: 'Odd Drawer', entries: [{ text: 'x', weight: 0 }] },
    { name: 'Odd Drawer', entries: [{ text: 'x', weight: 1 }], colour: 'red' },
    'Junk Drawer',
  ])
    refuse(st, cop(st, 'lootRoll', DANA, { table }), 'invalid');
  const full = partyWith(Array.from({ length: 100 }, (_, i) => ent(pebble(i))));
  refuse(full, cop(full, 'lootRoll', DANA, { table: clone(TABLE), items: clone(TABLE_ITEMS) }), 'cap');
});

// ================================================================ levelUp (party op)
const lvl = (st, cid) => rec(st, cid).state.level;
const levelUp = (st, fields, o) => apply(st, pop('levelUp', fields), o);

test('K1-AC3 levelUp hours +1, quest +N, other +N, boss +tier, for each named crawler', () => {
  const st = party();
  const l0 = lvl(st, DANA);
  let out = levelUp(st, { cids: [DANA, MARCUS], reason: 'hours' });
  assert.equal(lvl(out.state, DANA), l0 + 1);
  assert.equal(lvl(out.state, MARCUS), lvl(st, MARCUS) + 1);
  assert.equal(lvl(out.state, SAM), lvl(st, SAM), 'a crawler not named is untouched');
  assert.deepEqual(out.result.levels, { [DANA]: 1, [MARCUS]: 1 });
  assert.deepEqual(out.result.level, { [DANA]: l0 + 1, [MARCUS]: lvl(st, MARCUS) + 1 });
  assert.deepEqual([...out.changed].sort(), [DANA, MARCUS].sort());
  out = levelUp(st, { cids: [DANA], reason: 'quest', n: 15 });
  assert.equal(lvl(out.state, DANA), l0 + 15);
  out = levelUp(st, { cids: [DANA], reason: 'other', n: 3 });
  assert.equal(lvl(out.state, DANA), l0 + 3);
  for (let t = 1; t <= 6; t++)
    assert.equal(lvl(levelUp(st, { cids: [DANA], reason: 'boss', n: t }).state, DANA), l0 + t);
});

test('K1-AC3 K1-AC6 levelUp kill: 1d6 plus the adjustment, kept to 0..15', () => {
  const st = party();
  const l0 = lvl(st, DANA);
  const d6 = (f) => constRng(face(f, 6));
  assert.equal(lvl(levelUp(st, { cids: [DANA], reason: 'kill' }, { rng: d6(4) }).state, DANA), l0 + 4);
  assert.equal(lvl(levelUp(st, { cids: [DANA], reason: 'kill', adjust: -1 }, { rng: d6(4) }).state, DANA), l0 + 3);
  const top = levelUp(st, { cids: [DANA], reason: 'kill', adjust: 15 }, { rng: d6(6) });
  assert.equal(lvl(top.state, DANA), l0 + 15, '6 + 15 kept to 15');
  assert.equal(top.result.levels[DANA], 15);
  const none = A.applyOp(st, pop('levelUp', { cids: [DANA], reason: 'kill', adjust: -15 }), ctxOf({ rng: d6(1) }));
  assert.equal(lvl(none.state, DANA), l0, '1 - 15 kept to 0');
  assert.equal(none.result.levels[DANA], 0);
});

test('K1-AC3 K1-AC6 levelUp grind: +1, or 1d2 when ticked; dice rolled per crawler', () => {
  const st = party();
  const l0 = lvl(st, DANA);
  assert.equal(lvl(levelUp(st, { cids: [DANA], reason: 'grind' }, { rng: constRng(0.99) }).state, DANA), l0 + 1);
  assert.equal(
    lvl(levelUp(st, { cids: [DANA], reason: 'grind', d2: true }, { rng: constRng(0.99) }).state, DANA),
    l0 + 2,
  );
  assert.equal(
    lvl(levelUp(st, { cids: [DANA], reason: 'grind', d2: true }, { rng: constRng(0.1) }).state, DANA),
    l0 + 1,
  );
  const two = levelUp(st, { cids: [DANA, MARCUS], reason: 'kill' }, { rng: seqRng([face(2, 6), face(5, 6)]) });
  assert.deepEqual(Object.values(two.result.levels).sort(), [2, 5], 'one d6 per crawler');
});

test('K1-AC3 levelUp: level stays at most 99; each changed crawler gets ver, an undo step and a level log entry', () => {
  const st = party([
    mk('dana', DANA, (r) => {
      r.state.level = 97;
    }),
    mk('marcus', MARCUS),
  ]);
  const out = levelUp(st, { cids: [DANA, MARCUS], reason: 'quest', n: 5 });
  assert.equal(lvl(out.state, DANA), 99);
  assert.equal(out.result.level[DANA], 99);
  for (const cid of [DANA, MARCUS]) {
    assert.equal(find(out.state, cid).ver, out.state.version);
    assert.equal(undos(out.state, cid).length, 1, `${cid}: one undo step`);
    assert.ok(
      logs(out.state, cid).some((e) => e.kind === 'level'),
      `${cid}: a level log entry`,
    );
  }
  assert.ok(out.log.filter((e) => e.kind === 'level').length >= 2);
});

test('K1-AC3 levelUp refusals: unknown crawler not_found; bad reason, n, adjust or cids invalid', () => {
  const st = party();
  refuse(st, pop('levelUp', { cids: [DANA, 'cnobody'], reason: 'hours' }), 'not_found');
  for (const f of [
    { cids: [], reason: 'hours' },
    { cids: [DANA], reason: 'nap' },
    { cids: [DANA], reason: 'quest' },
    { cids: [DANA], reason: 'quest', n: 0 },
    { cids: [DANA], reason: 'quest', n: 16 },
    { cids: [DANA], reason: 'boss', n: 7 },
    { cids: [DANA], reason: 'kill', adjust: 16 },
    { cids: [DANA], reason: 'kill', adjust: -16 },
    { cids: [DANA], reason: 'other', n: 1.5 },
    { cids: DANA, reason: 'hours' },
    { cids: Array.from({ length: 13 }, () => DANA), reason: 'hours' },
  ])
    refuse(st, pop('levelUp', f), 'invalid');
});

test('K1-AC5 levelUp undo: each crawler undoes its own step', () => {
  let st = party();
  const d0 = clone(rec(st, DANA));
  const m0 = clone(rec(st, MARCUS));
  st = levelUp(st, { cids: [DANA, MARCUS], reason: 'quest', n: 2 }).state;
  st = undoOp(st, DANA).state;
  assert.deepEqual(rec(st, DANA), d0);
  assert.equal(lvl(st, MARCUS), m0.state.level + 2, 'undo of one crawler leaves the other');
  st = undoOp(st, MARCUS).state;
  assert.deepEqual(rec(st, MARCUS), m0);
});

// ================================================================ undo, stale, ownership (K1-AC5, F2-AC3)
/** One applied example of each K crawler op on a prepared party. */
function examples() {
  const v = ent(VISOR);
  const l = ent(LADLE, { qty: 3 });
  const z = ent(LOZENGE, { qty: 2 });
  const st = partyWith([v, l, z], {}, (r) => {
    skill(r, 'Survival').tick = true;
  });
  return {
    st,
    ops: {
      itemAdd: { item: clone(LANTERN) },
      itemEdit: { itemId: l.id, qty: 1, note: 'kept one' },
      itemRemove: { itemId: l.id, qty: 1 },
      itemGive: { itemId: l.id, to: MARCUS, qty: 2 },
      equip: { itemId: v.id, slot: 'head' },
      stow: { itemId: l.id, to: 'hot' },
      hotSpell: { name: 'Heal', on: true },
      itemUse: { itemId: z.id },
      wealth: { field: 'gold', delta: 9 },
      advance: { when: 'session' },
      lootRoll: { table: clone(TABLE), items: clone(TABLE_ITEMS) },
    },
  };
}

for (const type of K_CRAWLER_OPS) {
  test(`K1-AC5 undo reverts ${type} in one step`, () => {
    const { st, ops } = examples();
    const out = step(st, type, DANA, ops[type], { rng: d20(15) });
    assert.equal(undos(out.state, DANA).length, 1, `${type} adds one undo step`);
    const back = undoOp(out.state, DANA).state;
    assert.deepEqual(rec(back, DANA), rec(st, DANA), `undo after ${type} restores the record exactly`);
  });
  test(`K1-AC3 F2-AC3 ${type} with a stale base is refused stale`, () => {
    const { st, ops } = examples();
    const c = find(st, DANA);
    refuse(st, cop(st, type, DANA, ops[type], c.ver + 1), 'stale');
  });
  test(`K1-AC3 ${type} for a crawler not in the party is refused not_found`, () => {
    const { st, ops } = examples();
    refuse(st, cop(st, type, 'cnobody', ops[type], 0), 'not_found');
  });
}

test('K1-AC5 a player may undo only their own seat K change', () => {
  const { st: st0, ops } = examples();
  const st = clone(st0);
  find(st, DANA).owner = 's1';
  const p1 = playerActor('s1', 'Dana (sample)');
  const byGm = step(st, 'itemAdd', DANA, ops.itemAdd, { actor: GM });
  refuse(byGm.state, cop(byGm.state, 'undo', DANA), 'forbidden', { actor: p1 });
  const mine = step(st, 'itemAdd', DANA, ops.itemAdd, { actor: p1 });
  const back = apply(mine.state, cop(mine.state, 'undo', DANA), { actor: p1 }).state;
  assert.deepEqual(rec(back, DANA), rec(st, DANA));
});

test('K1-AC3 an applied K op adds 1 to version and log entries carry by', () => {
  const st = advParty(ticked(['Survival']));
  const out = step(st, 'advance', DANA, { when: 'session' }, { actor: { role: 'gm', seat: 'g1', label: 'GM' } });
  assert.equal(out.state.version, st.version + 1);
  assert.equal(kindEntry(out, 'advance').by, 'GM');
});

// ================================================================ dice and determinism (K1-AC6)
function kSequence(seed) {
  const rng = mulberry32(seed);
  let st = advParty(ticked(['Survival', 'Climbing', 'Tactics', 'Endurance']));
  st = step(st, 'advance', DANA, { when: 'floor' }, { rng }).state;
  st = step(st, 'lootRoll', DANA, { table: clone(TABLE), items: clone(TABLE_ITEMS) }, { rng }).state;
  st = step(st, 'lootRoll', MARCUS, { table: clone(TABLE), items: clone(TABLE_ITEMS) }, { rng }).state;
  st = apply(st, pop('levelUp', { cids: [DANA, MARCUS, SAM], reason: 'kill', adjust: 2 }), { rng }).state;
  st = apply(st, pop('levelUp', { cids: [DANA, SAM], reason: 'grind', d2: true }), { rng }).state;
  return st;
}
function withLeakyGlobals(value, fn) {
  const [mr, dn] = [Math.random, Date.now];
  Math.random = () => value;
  Date.now = () => Math.floor(value * 1e12);
  try {
    return fn();
  } finally {
    Math.random = mr;
    Date.now = dn;
  }
}
test('K1-AC6 advance, lootRoll and levelUp use only ctx.rng: the same seed gives the same state', () => {
  const a = withLeakyGlobals(0.11, () => kSequence(2026));
  const b = withLeakyGlobals(0.87, () => kSequence(2026));
  assert.deepEqual(a, b, 'Math.random or Date.now leaked into the state');
  const seeds = [1, 2, 3, 4, 5, 6].map((s) => JSON.stringify(kSequence(s).crawlers.map((c) => c.rec.state.level)));
  assert.ok(new Set(seeds).size > 1, 'different seeds give different dice');
});

test('K1-AC3 applyOp does not mutate a deep-frozen input state for any K op', () => {
  const deepFreeze = (o) => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      for (const x of Object.values(o)) deepFreeze(x);
    }
    return o;
  };
  const { st, ops } = examples();
  deepFreeze(st);
  for (const [type, f] of Object.entries(ops)) {
    try {
      A.applyOp(st, cop(st, type, DANA, f), ctxOf());
    } catch (e) {
      assert.fail(`${type} on a frozen state threw ${e && e.message} (mutation?)`);
    }
  }
  try {
    A.applyOp(st, pop('levelUp', { cids: [DANA], reason: 'hours' }), ctxOf());
  } catch (e) {
    assert.fail(`levelUp on a frozen state threw ${e && e.message}`);
  }
});

// ================================================================ property test: the F2 one extended with K ops (K1-AC3)
const POOL_ITEMS = [
  LADLE,
  VISOR,
  HELM,
  PLAIN_CAP,
  SPOON,
  BIG_SPOON,
  DULL_CHARM,
  DENTED_PLATE,
  FOIL_VEST,
  THINK_CAP,
  MITTENS,
  LOZENGE,
  SCROLL,
  LANTERN,
  PEBBLE,
  POCKET_WATCH,
  ring(1),
  ring(2),
  belt('Rope Belt'),
  belt('Cord Belt'),
  SLING,
];
const BAD_ITEMS = [
  { name: 'Odd Thing', kind: 'snack', tier: 'bronze' },
  { name: '', kind: 'gear', tier: 'bronze' },
];
const ALL_SLOTS = [...SINGLE, ...ACCESSORY, 'none', 'shoulder'];
const PROP_TYPES = [
  ...K_CRAWLER_OPS,
  ...K_CRAWLER_OPS,
  'levelUp',
  'undo',
  'damage',
  'edit',
  'restoreMana',
  'skillRemove',
];

function randomOp(rand, st) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const type = pick(PROP_TYPES);
  const c = pick(st.crawlers);
  const cid = rand() > 0.03 ? c.rec.id : 'cnobody';
  const kit = c.rec.kit || emptyKit();
  const itemId = kit.items.length && rand() > 0.07 ? pick(kit.items).id : 'knone';
  let f;
  switch (type) {
    case 'itemAdd':
      f = rand() < 0.15 ? { item: clone(pick(BAD_ITEMS)) } : { item: clone(pick(POOL_ITEMS)) };
      if (rand() < 0.3) f.qty = pick([0, 1, 2, 5, 1000]);
      if (rand() < 0.2) f = { code: L.encode('item', pick(POOL_ITEMS)) };
      break;
    case 'itemEdit':
      f = { itemId, qty: int(0, 6) };
      if (rand() < 0.3) f.note = 'n'.repeat(int(0, 130));
      break;
    case 'itemRemove':
      f = { itemId };
      if (rand() < 0.5) f.qty = int(0, 4);
      break;
    case 'itemGive':
      f = { itemId, to: rand() < 0.1 ? 'cnobody' : pick(st.crawlers).rec.id };
      if (rand() < 0.4) f.qty = int(0, 3);
      break;
    case 'equip':
      f = { itemId, slot: pick(ALL_SLOTS) };
      break;
    case 'stow':
      f = { itemId, to: pick(['pack', 'hot', 'hot', 'head']) };
      break;
    case 'hotSpell':
      f = { name: pick(['Heal', 'Fire Fingers', 'Survival', 'Frost Scar']), on: rand() < 0.7 };
      break;
    case 'itemUse':
      f = { itemId };
      break;
    case 'wealth':
      f = { field: pick(['gold', 'junk', 'gold', 'silver']), delta: rand() < 0.05 ? 1e9 : int(-60, 60) };
      break;
    case 'advance':
      f = { when: pick(['session', 'floor']) };
      if (rand() < 0.2) f.learn = pick(['Swimming', 'Juggling']);
      if (rand() < 0.2) f.typed = { [pick(c.rec.skills).n]: int(0, 21) };
      break;
    case 'lootRoll':
      f =
        rand() < 0.15
          ? { table: { name: 'Empty Drawer', entries: [] } }
          : { table: clone(TABLE), items: clone(TABLE_ITEMS) };
      break;
    case 'levelUp': {
      const reason = pick(['hours', 'quest', 'boss', 'kill', 'grind', 'other', 'nap']);
      f = { cids: st.crawlers.filter(() => rand() < 0.6).map((x) => x.rec.id), reason };
      if (rand() < 0.7) f.n = int(0, 16);
      if (reason === 'kill' && rand() < 0.5) f.adjust = int(-16, 16);
      if (reason === 'grind' && rand() < 0.5) f.d2 = true;
      return { op: pop('levelUp', f), stale: false };
    }
    case 'undo':
      f = {};
      break;
    case 'damage':
      f = { amount: int(0, 30), mode: 'normal' };
      break;
    case 'edit':
      f = {
        field: pick(['statEnh:STR', 'statEnh:INT', 'dr', 'floor', 'skillTick:Survival', 'skillTick:Climbing']),
        value: rand() < 0.3 ? true : int(0, 20),
      };
      if (f.field.startsWith('skillTick')) f.value = rand() < 0.8;
      break;
    case 'restoreMana':
      f = { amount: 'full' };
      break;
    case 'skillRemove':
      f = { name: pick(['Heal', 'Fire Fingers', 'Ladle Swing', 'Nonesuch']) };
      break;
  }
  const stale = cid !== 'cnobody' && rand() < 0.1;
  return { op: cop(st, type, cid, f, stale ? c.ver + pick([-1, 1, 2]) : c.ver), stale };
}

function checkKit(st, label) {
  for (const c of st.crawlers) {
    const r = c.rec;
    const k = r.kit;
    assert.ok(k && Array.isArray(k.items) && Array.isArray(k.spells), `${label}: ${r.id} has a kit`);
    assert.ok(k.items.length <= 100, `${label}: at most 100 items`);
    assert.ok(hotCount(r) <= 10, `${label}: Hotlist at most 10 (items and spells)`);
    assert.ok(accCount(r) <= 10, `${label}: at most 10 accessories`);
    assert.ok(k.items.filter((e) => e.at === 'waist').length <= 1, `${label}: one waist item`);
    for (const s of SINGLE) assert.ok(k.items.filter((e) => e.at === s).length <= 1, `${label}: one item at ${s}`);
    for (const e of k.items) {
      assert.ok(e.qty >= 1 && e.qty <= 999, `${label}: qty ${e.qty}`);
      assert.match(e.id, ID_RE);
      assert.equal(new Set(k.items.map((x) => x.id)).size, k.items.length, `${label}: item ids unique per crawler`);
    }
    assert.ok(k.gold >= 0 && k.gold <= 999999999 && k.junk >= 0 && k.junk <= 99999, `${label}: wealth in range`);
    assert.ok(r.state.level >= 1 && r.state.level <= 99, `${label}: level 1..99`);
    assert.ok(
      r.skills.every((s) => s.rk <= 15),
      `${label}: ranks at most 15`,
    );
    assert.ok(r.state.mana >= 0 && r.state.mana <= r.stats.INT.enh, `${label}: mana 0..max`);
    assert.ok(r.state.dr >= 0, `${label}: DR never below 0`);
    for (const s of R.STATS) assert.ok(r.stats[s].enh >= 0, `${label}: ${s} never below 0`);
    assert.doesNotThrow(() => P.sanitize(r), `${label}: record still passes DCCPlay.sanitize strictly`);
  }
}

function runSequence(seed, steps) {
  const rand = mulberry32(seed);
  const dice = mulberry32(seed ^ 0x5eed);
  let st = party([
    mk('dana', DANA, (r) => {
      r.state.untried = ['Swimming'];
      skill(r, 'Survival').tick = true;
    }),
    mk('marcus', MARCUS),
    mk('sam', SAM),
  ]);
  st.crawlers[0].owner = 'seat-p1';
  st.crawlers[1].owner = 'seat-p2';
  const trace = [];
  for (let i = 0; i < steps; i++) {
    const { op, stale } = randomOp(rand, st);
    const actor = rand() < 0.75 ? GM : playerActor(rand() < 0.5 ? 'seat-p1' : 'seat-p2', 'player');
    const label = `seed ${seed} step ${i} ${op.type}`;
    const before = clone(st);
    let out = null,
      code = null;
    try {
      out = A.applyOp(st, op, { rng: dice, now: () => NOW_MS + i * 1000, actor });
    } catch (e) {
      code = e && e.message;
      assert.ok(e instanceof Error, `${label}: a refusal is an Error`);
      assert.ok(REJECTED.includes(code), `${label}: refusal "${code}" is a rejected code`);
    }
    assert.deepEqual(st, before, `${label}: applyOp never mutates its input`);
    if (stale) assert.ok(code !== null, `${label}: a stale op must be refused`);
    if (out) {
      assert.equal(out.state.version, st.version + 1, `${label}: version rises by 1`);
      checkKit(out.state, label);
      st = out.state;
    }
    trace.push(code || 'ok');
  }
  return { trace, state: st };
}

const PROP_SEEDS = [20261211, 11, 4242];
const PROP_STEPS = 250;
for (const seed of PROP_SEEDS) {
  test(`K1-AC3 F2-AC2 property, seed ${seed}: K ops mixed with F ops; refusals leave state unchanged; kit caps hold`, () => {
    K();
    const { trace } = runSequence(seed, PROP_STEPS);
    const applied = trace.filter((t) => t === 'ok').length;
    assert.ok(applied >= PROP_STEPS / 5, `the sequence should apply a fair share of ops (applied ${applied})`);
    assert.ok(trace.includes('stale'), 'the sequence exercised stale ops');
    assert.ok(trace.includes('invalid'), 'the sequence exercised invalid ops');
  });
}

test('K1-AC6 F2-AC7 the same seeded K op sequence gives the same state', () => {
  K();
  const a = withLeakyGlobals(0.21, () => runSequence(77, 150));
  const b = withLeakyGlobals(0.63, () => runSequence(77, 150));
  assert.deepEqual(a.trace, b.trace);
  assert.deepEqual(a.state, b.state);
});
