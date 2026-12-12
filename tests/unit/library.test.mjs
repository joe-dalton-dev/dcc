// Unit tests for the library module DCCLibrary (SPEC "Workstream L", slice L1: AC1 to AC9; coverage AC12).
// Written from the spec before the code: src/library/library.js is a plain script (global plus module.exports) that
// requires ../rules/rules.js and ../rules/play.js under Node. Every record here is invented ("Test Mob", "Brass
// Drone", "Rust Lamp"); nothing comes from the game. Dice come only from an injected rng (a fixed sequence).
// Readings of points the spec leaves open (also in the L1 test report):
// - an error `path` may be a dotted string (`attacks.0.dmg`), bracketed (`attacks[0].dmg`) or an array; all are
//   compared as `attacks.0.dmg`, and an error at a deeper path under the named field also counts;
// - a list over its cap may say `too_many` or `length` (the spec names `too_many` only for benefits);
// - share-code kinds are `monster`, `item`, `encounter`;
// - a monster's `loot` is text (the spec caps "loot text" at 500);
// - the letters after Z are only pinned at the 27th (`AA`), and all 40 must differ.
// Every test name starts with its requirement id. Run: node --test tests/unit/library.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const LIB_PATH = '../../src/library/library.js';

let L0 = null;
let loadError = null;
try {
  L0 = require(LIB_PATH);
} catch (e) {
  loadError = e;
}
const Rules = require('../../src/rules/rules.js');
const Play = require('../../src/rules/play.js');

const L = () => {
  if (loadError) throw new Error(`cannot load the library module ${LIB_PATH}: ${loadError.message}`);
  return L0;
};
const fn = (name) => {
  const f = L()[name];
  assert.equal(typeof f, 'function', `DCCLibrary.${name} must be a function`);
  return f;
};

// ---------------------------------------------------------------- helpers
const clone = (o) => JSON.parse(JSON.stringify(o));
const CODES = ['required', 'type', 'range', 'length', 'enum', 'unknown', 'duplicate', 'dice', 'too_many'];
const LIST_CAP = ['too_many', 'length'];
const norm = (p) => (Array.isArray(p) ? p.join('.') : String(p ?? '')).replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '');

/** The result accepts the record; returns the normalised value. */
function accepts(res, what = 'record') {
  assert.ok(res && typeof res === 'object', `${what}: result must be an object`);
  assert.equal(res.ok, true, `${what} should be accepted, got ${JSON.stringify(res).slice(0, 400)}`);
  assert.ok(res.value && typeof res.value === 'object', `${what}: value must be an object`);
  return res.value;
}

/** The result refuses the record with an error at `field` (or under it) whose code is one of `codes` (any if null). */
function refuses(res, field, codes = null) {
  assert.ok(res && typeof res === 'object', 'result must be an object');
  assert.equal(res.ok, false, `expected a refusal at ${field}, got ${JSON.stringify(res).slice(0, 300)}`);
  assert.ok(Array.isArray(res.errors) && res.errors.length > 0, 'a refusal carries errors');
  for (const e of res.errors) {
    assert.ok(CODES.includes(e.code), `error code ${JSON.stringify(e.code)} is not one the spec allows`);
    assert.ok('path' in e, 'each error has a path');
  }
  if (field === null) return;
  const want = codes === null ? null : [].concat(codes);
  const hit = res.errors.some((e) => {
    const p = norm(e.path);
    return (p === field || p.startsWith(`${field}.`)) && (!want || want.includes(e.code));
  });
  assert.ok(
    hit,
    `expected an error at ${field}${want ? ` with code ${want.join('|')}` : ''}, got ${JSON.stringify(res.errors).slice(0, 400)}`,
  );
}

/** An rng that returns the given values in turn (then repeats the last one). Counts its calls. */
function seq(values) {
  let i = 0;
  const r = () => {
    r.calls++;
    const v = values[Math.min(i, values.length - 1)];
    i++;
    return v;
  };
  r.calls = 0;
  return r;
}

/** Runs f with Math.random replaced by a function that fails the test, so only the injected rng can be used. */
function noMathRandom(f) {
  const orig = Math.random;
  Math.random = () => {
    throw new Error('Math.random must not be used: dice come only from the injected rng');
  };
  try {
    return f();
  } finally {
    Math.random = orig;
  }
}

const M_ID = `m_${'a'.repeat(20)}`;
const M_ID2 = `m_${'b'.repeat(20)}`;
const I_ID = `i_${'c'.repeat(20)}`;

function fullMonster(over = {}) {
  return {
    v: 1,
    name: 'Test Mob',
    where: 'Floor 2, the boiler room',
    kind: 'elite',
    size: 5,
    type: 'Construct',
    level: 3,
    hb: { slots: 6, each: 2 },
    dr: { n: 1, f: true },
    surprise: { n: 2, f: false },
    evade: { n: 12, f: true },
    move: { ft: 30, step: false, note: 'clanks loudly' },
    stats: { STR: 12, INT: 5, CON: 14, DEX: 9, CHA: 3 },
    resist: ['Fire'],
    vuln: ['Holy'],
    immune: ['Poison'],
    attacks: [
      {
        name: 'Gear Bite',
        hit: { n: 4, f: true },
        dmg: '1d6+2',
        dmgF: true,
        type: 'Piercing',
        shape: 'single',
        range: '5 ft',
        splash: false,
        debuff: '',
      },
      {
        name: 'Steam Puff',
        hit: { n: 3, f: false },
        dmg: '2d8',
        dmgF: false,
        type: 'Fire',
        shape: 'cone',
        range: '15 ft',
        splash: true,
        debuff: 'Blinded',
      },
      {
        name: 'Spark',
        hit: { n: 0, f: false },
        dmg: '1d4-1',
        dmgF: true,
        type: 'Lightning',
        shape: 'line',
        range: '30 ft',
        splash: false,
        debuff: '',
      },
      {
        name: 'Ember Flick',
        hit: { n: 1, f: true },
        dmg: '3',
        dmgF: true,
        type: 'Fire',
        shape: 'burst',
        range: '10 ft',
        splash: false,
        debuff: '',
      },
    ],
    special: [{ name: 'Rust Cloud', text: 'When it drops, the air turns orange for a round.' }],
    loot: 'A handful of brass cogs',
    ...over,
  };
}

function fullItem(over = {}) {
  return {
    v: 1,
    name: 'Brass Cutter',
    kind: 'weapon',
    tier: 'gold',
    slot: 'held1',
    weapon: {
      skill: 'Blades',
      stat: 'DEX',
      dmgStat: 'STR',
      die: '1d8',
      type: 'Slashing',
      range: 'Melee',
      reminders: ['Two hands', 'Loud'],
    },
    dr: 0,
    benefits: [
      { kind: 'stat', stat: 'STR', x: 2, when: 'equipped' },
      { kind: 'skill', skill: 'Blades', x: '10%', when: 'carried' },
    ],
    uses: 0,
    description: 'A heavy cutter with a brass grip.',
    ...over,
  };
}

function gearItem(over = {}) {
  return {
    v: 1,
    name: 'Rust Lamp',
    kind: 'gear',
    tier: 'silver',
    slot: 'none',
    dr: 0,
    benefits: [{ kind: 'buff', text: 'Lights a small room', when: 'used' }],
    uses: 3,
    description: 'It smells of oil.',
    ...over,
  };
}

function fullEncounter(over = {}) {
  return {
    v: 1,
    name: 'Gate Ambush',
    floor: 3,
    threat: 'strong',
    status: 'ready',
    entries: [
      { monsterId: M_ID, count: 3 },
      { monsterId: M_ID2, count: 1 },
    ],
    notes: 'They wait behind the second gate.',
    partyId: 'party-test-1',
    ...over,
  };
}

function fullLoot(over = {}) {
  return {
    v: 1,
    name: 'Rust Drops',
    tier: 'silver',
    entries: [
      { text: 'A bent spoon', weight: 3, itemId: I_ID },
      { text: 'Pocket lint', weight: 1 },
    ],
    ...over,
  };
}

const vMon = (o) => fn('validateMonster')(o);
const vItem = (o) => fn('validateItem')(o);
const vEnc = (o) => fn('validateEncounter')(o);
const vLoot = (o) => fn('validateLootTable')(o);
const monster = (over) => accepts(vMon(fullMonster(over)), 'monster');

// ---------------------------------------------------------------- AC1: loading

test('L1-AC1 the module loads under Node require and exports the spec functions and constants', () => {
  const lib = L();
  for (const name of [
    'validateMonster',
    'validateItem',
    'validateEncounter',
    'validateLootTable',
    'parseDice',
    'formatDice',
    'atFloor',
    'statMod',
    'mobFromMonster',
    'damageMob',
    'threatCount',
    'letters',
    'encounterSummary',
    'benefitCount',
    'rollBenefit',
    'rollLoot',
    'encode',
    'decode',
    'itemCard',
  ])
    assert.equal(typeof lib[name], 'function', `DCCLibrary.${name}`);
  for (const name of ['KINDS', 'SIZES', 'STATS', 'ITEM_KINDS', 'TIERS', 'THREATS', 'BENEFIT_TABLES', 'LIMITS'])
    assert.ok(lib[name] && typeof lib[name] === 'object', `DCCLibrary.${name}`);
});

test('L1-AC1 the source runs as a classic script after rules.js and play.js and defines the DCCLibrary global', () => {
  L();
  const read = (rel) => readFileSync(path.join(here, '../..', rel), 'utf8');
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const rel of ['src/rules/rules.js', 'src/rules/play.js', 'src/library/library.js'])
    vm.runInContext(read(rel), sandbox, { filename: rel });
  assert.equal(vm.runInContext('typeof DCCLibrary', sandbox), 'object');
  assert.equal(vm.runInContext('typeof DCCRules + "," + typeof DCCPlay', sandbox), 'object,object');
  assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(DCCLibrary.threatCount("weak", 4))', sandbox)), {
    count: 2,
    orMore: false,
  });
  const view = JSON.parse(
    vm.runInContext(
      'JSON.stringify(DCCLibrary.mobFromMonster(DCCLibrary.validateMonster({ name: "Brass Drone", kind: "mob" }).value, 1, "A"))',
      sandbox,
    ),
  );
  assert.equal(view.name, 'Brass Drone');
});

// ---------------------------------------------------------------- constants

test('L1-Interfaces KINDS, STATS, ITEM_KINDS and THREATS are the spec lists in order', () => {
  assert.deepEqual([...L().KINDS], ['mob', 'elite', 'boss', 'rival', 'npc']);
  assert.deepEqual([...L().STATS], ['STR', 'INT', 'CON', 'DEX', 'CHA']);
  assert.deepEqual([...L().ITEM_KINDS], ['weapon', 'armour', 'accessory', 'consumable', 'scroll', 'gear']);
  assert.deepEqual([...L().THREATS], ['weak', 'moderate', 'strong', 'overwhelming']);
});

test('L1-Interfaces SIZES runs 1 Tiny to 8 Gargantuan', () => {
  assert.deepEqual(clone(L().SIZES), [
    { n: 1, name: 'Tiny' },
    { n: 2, name: 'Small' },
    { n: 3, name: 'Petite' },
    { n: 4, name: 'Medium' },
    { n: 5, name: 'Large' },
    { n: 6, name: 'Huge' },
    { n: 7, name: 'Colossal' },
    { n: 8, name: 'Gargantuan' },
  ]);
});

test('L1-Interfaces TIERS are bronze 0 to celestial 5 benefits, each with a name', () => {
  const tiers = L().TIERS;
  assert.deepEqual(
    tiers.map((t) => [t.id, t.benefits]),
    [
      ['bronze', 0],
      ['silver', 1],
      ['gold', 2],
      ['platinum', 3],
      ['legendary', 4],
      ['celestial', 5],
    ],
  );
  for (const t of tiers) assert.ok(typeof t.name === 'string' && t.name.length > 0, `tier ${t.id} has a name`);
});

test('L1-Interfaces BENEFIT_TABLES name every benefit kind of the spec table', () => {
  const text = JSON.stringify(L().BENEFIT_TABLES);
  for (const id of ['stat', 'skill', 'buff', 'passive', 'spell', 'unique', 'resist', 'dr', 'recovery'])
    assert.ok(text.includes(`"${id}"`), `BENEFIT_TABLES names ${id}`);
});

test('L1-Interfaces LIMITS holds the record caps (names 60, short text 40, long text 500, notes 1000)', () => {
  const text = JSON.stringify(L().LIMITS);
  for (const n of [60, 40, 500, 1000]) assert.ok(new RegExp(`\\b${n}\\b`).test(text), `LIMITS mentions ${n}`);
});

// ---------------------------------------------------------------- AC2: validators, monsters

test('L1-AC2 validateMonster accepts a full valid record and returns a normalised copy', () => {
  const input = fullMonster();
  const before = clone(input);
  const v = accepts(vMon(input));
  assert.notEqual(v, input, 'a copy, not the input');
  assert.deepEqual(input, before, 'the input is not changed');
  assert.equal(v.name, 'Test Mob');
  assert.equal(v.kind, 'elite');
  assert.equal(v.size, 5);
  assert.equal(v.level, 3);
  assert.deepEqual(clone(v.hb), { slots: 6, each: 2 });
  assert.deepEqual(clone(v.evade), { n: 12, f: true });
  assert.deepEqual(clone(v.stats), { STR: 12, INT: 5, CON: 14, DEX: 9, CHA: 3 });
  assert.deepEqual([...v.resist], ['Fire']);
  assert.equal(v.attacks.length, 4);
  assert.equal(v.attacks[0].dmg, '1d6+2');
  assert.equal(v.special[0].text, 'When it drops, the air turns orange for a round.');
  v.hb.slots = 40;
  assert.equal(input.hb.slots, 6, 'changing the copy does not change the input');
});

test('L1-AC2 validateMonster trims strings', () => {
  const v = accepts(
    vMon(fullMonster({ name: '  Test Mob  ', where: ' the vents ', type: ' Construct ', resist: [' Fire '] })),
  );
  assert.equal(v.name, 'Test Mob');
  assert.equal(v.where, 'the vents');
  assert.equal(v.type, 'Construct');
  assert.deepEqual([...v.resist], ['Fire']);
});

test('L1-AC2 validateMonster accepts the minimal record (name and kind) and fills the defaults', () => {
  const v = accepts(vMon({ name: 'Brass Drone', kind: 'mob' }));
  assert.equal(v.name, 'Brass Drone');
  assert.equal(v.kind, 'mob');
  assert.equal(v.size, 4);
  assert.equal(v.level, 1);
  assert.deepEqual(clone(v.hb), { slots: 1, each: 1 });
  for (const k of ['dr', 'surprise', 'evade']) assert.deepEqual(clone(v[k]), { n: 0, f: false }, k);
  assert.equal(v.move.ft, 30);
  assert.deepEqual(clone(v.stats), { STR: 1, INT: 1, CON: 1, DEX: 1, CHA: 1 });
});

test('L1-AC2 validateMonster accepts every kind and size 1 to 8, and the edges of each range', () => {
  for (const kind of ['mob', 'elite', 'boss', 'rival', 'npc']) accepts(vMon({ name: 'Brass Drone', kind }), kind);
  for (let size = 1; size <= 8; size++) accepts(vMon(fullMonster({ size })), `size ${size}`);
  accepts(vMon(fullMonster({ level: 0 })), 'level 0');
  accepts(vMon(fullMonster({ level: 50 })), 'level 50');
  accepts(vMon(fullMonster({ hb: { slots: 40, each: 20 } })), 'hb max');
  accepts(vMon(fullMonster({ hb: { slots: 1, each: 1 } })), 'hb min');
  accepts(vMon(fullMonster({ evade: { n: 40, f: false }, dr: { n: 0, f: true } })), 'n 0 and 40');
  accepts(vMon(fullMonster({ move: { ft: 300, step: true, note: '' } })), 'move 300');
  accepts(vMon(fullMonster({ move: { ft: 0, step: false, note: '' } })), 'move 0');
  accepts(vMon(fullMonster({ stats: { STR: 20, INT: 1, CON: 20, DEX: 1, CHA: 20 } })), 'stats edges');
  accepts(vMon(fullMonster({ name: 'x'.repeat(60) })), 'name 60');
  accepts(vMon(fullMonster({ name: 'x' })), 'name 1');
  accepts(vMon(fullMonster({ where: 'w'.repeat(40), type: 't'.repeat(40) })), 'short text 40');
  accepts(vMon(fullMonster({ loot: 'l'.repeat(500) })), 'loot 500');
  for (const shape of ['single', 'cone', 'line', 'burst', 'aura']) {
    const m = fullMonster();
    m.attacks[0].shape = shape;
    accepts(vMon(m), `shape ${shape}`);
  }
  const eight = fullMonster({
    resist: Array.from({ length: 8 }, (_, i) => `R${i}`),
    vuln: Array.from({ length: 8 }, (_, i) => `V${i}`),
    immune: Array.from({ length: 8 }, (_, i) => `I${i}`),
    special: Array.from({ length: 8 }, (_, i) => ({ name: `Rule ${i}`, text: 's'.repeat(500) })),
  });
  eight.attacks = Array.from({ length: 8 }, (_, i) => ({ ...fullMonster().attacks[0], name: `Bite ${i}` }));
  accepts(vMon(eight), 'eight of each list');
});

test('L1-AC2 validateMonster refuses a missing name or kind (required)', () => {
  refuses(vMon({ kind: 'mob' }), 'name', 'required');
  refuses(vMon({ name: 'Brass Drone' }), 'kind', 'required');
  refuses(vMon({}), 'name', 'required');
  refuses(vMon({ name: '   ', kind: 'mob' }), 'name', ['required', 'length']);
  refuses(vMon({ name: '', kind: 'mob' }), 'name', ['required', 'length']);
});

test('L1-AC2 validateMonster refuses text over its cap (length)', () => {
  refuses(vMon(fullMonster({ name: 'x'.repeat(61) })), 'name', 'length');
  refuses(vMon(fullMonster({ where: 'w'.repeat(41) })), 'where', 'length');
  refuses(vMon(fullMonster({ type: 't'.repeat(41) })), 'type', 'length');
  refuses(vMon(fullMonster({ loot: 'l'.repeat(501) })), 'loot', 'length');
  refuses(vMon(fullMonster({ resist: ['d'.repeat(41)] })), 'resist', 'length');
  const a = fullMonster();
  a.attacks[0].name = 'a'.repeat(61);
  refuses(vMon(a), 'attacks.0.name', 'length');
  const b = fullMonster();
  b.attacks[1].type = 't'.repeat(41);
  refuses(vMon(b), 'attacks.1.type', 'length');
  const c = fullMonster();
  c.attacks[0].range = 'r'.repeat(41);
  refuses(vMon(c), 'attacks.0.range', 'length');
  const d = fullMonster();
  d.attacks[0].debuff = 'd'.repeat(41);
  refuses(vMon(d), 'attacks.0.debuff', 'length');
  refuses(vMon(fullMonster({ special: [{ name: 'Rust Cloud', text: 's'.repeat(501) }] })), 'special.0.text', 'length');
  refuses(vMon(fullMonster({ special: [{ name: 'n'.repeat(61), text: 'ok' }] })), 'special.0.name', 'length');
});

test('L1-AC2 validateMonster refuses values outside the enums (enum)', () => {
  refuses(vMon(fullMonster({ kind: 'dragon' })), 'kind', 'enum');
  const m = fullMonster();
  m.attacks[0].shape = 'cube';
  refuses(vMon(m), 'attacks.0.shape', 'enum');
});

test('L1-AC2 validateMonster refuses numbers out of range (range)', () => {
  refuses(vMon(fullMonster({ size: 0 })), 'size', 'range');
  refuses(vMon(fullMonster({ size: 9 })), 'size', 'range');
  refuses(vMon(fullMonster({ level: -1 })), 'level', 'range');
  refuses(vMon(fullMonster({ level: 51 })), 'level', 'range');
  refuses(vMon(fullMonster({ hb: { slots: 0, each: 1 } })), 'hb.slots', 'range');
  refuses(vMon(fullMonster({ hb: { slots: 41, each: 1 } })), 'hb.slots', 'range');
  refuses(vMon(fullMonster({ hb: { slots: 1, each: 0 } })), 'hb.each', 'range');
  refuses(vMon(fullMonster({ hb: { slots: 1, each: 21 } })), 'hb.each', 'range');
  refuses(vMon(fullMonster({ dr: { n: 41, f: false } })), 'dr.n', 'range');
  refuses(vMon(fullMonster({ surprise: { n: -1, f: false } })), 'surprise.n', 'range');
  refuses(vMon(fullMonster({ evade: { n: 41, f: true } })), 'evade.n', 'range');
  refuses(vMon(fullMonster({ move: { ft: 301, step: false, note: '' } })), 'move.ft', 'range');
  refuses(vMon(fullMonster({ move: { ft: -5, step: false, note: '' } })), 'move.ft', 'range');
  refuses(vMon(fullMonster({ stats: { STR: 21, INT: 5, CON: 5, DEX: 5, CHA: 5 } })), 'stats.STR', 'range');
  refuses(vMon(fullMonster({ stats: { STR: 5, INT: 0, CON: 5, DEX: 5, CHA: 5 } })), 'stats.INT', 'range');
  const m = fullMonster();
  m.attacks[0].hit = { n: 41, f: false };
  refuses(vMon(m), 'attacks.0.hit.n', 'range');
});

test('L1-AC2 validateMonster refuses wrong types (type), including non-integers', () => {
  refuses(vMon(fullMonster({ name: 42 })), 'name', 'type');
  refuses(vMon(fullMonster({ size: '4' })), 'size', 'type');
  refuses(vMon(fullMonster({ level: true })), 'level', 'type');
  refuses(vMon(fullMonster({ level: 2.5 })), 'level', ['type', 'range']);
  refuses(vMon(fullMonster({ hb: [] })), 'hb', 'type');
  refuses(vMon(fullMonster({ hb: { slots: '3', each: 1 } })), 'hb.slots', 'type');
  refuses(vMon(fullMonster({ dr: { n: 1, f: 'yes' } })), 'dr.f', 'type');
  refuses(vMon(fullMonster({ evade: 12 })), 'evade', 'type');
  refuses(vMon(fullMonster({ stats: 'high' })), 'stats', 'type');
  refuses(vMon(fullMonster({ resist: 'Fire' })), 'resist', 'type');
  refuses(vMon(fullMonster({ vuln: [7] })), 'vuln', 'type');
  refuses(vMon(fullMonster({ attacks: {} })), 'attacks', 'type');
  refuses(vMon(fullMonster({ attacks: ['bite'] })), 'attacks.0', 'type');
  refuses(vMon(fullMonster({ special: [null] })), 'special.0', 'type');
  refuses(vMon(fullMonster({ move: { ft: 30, step: 'no', note: '' } })), 'move.step', 'type');
  const m = fullMonster();
  m.attacks[0].dmgF = 1;
  refuses(vMon(m), 'attacks.0.dmgF', 'type');
  const s = fullMonster();
  s.attacks[0].splash = 'false';
  refuses(vMon(s), 'attacks.0.splash', 'type');
});

test('L1-AC2 validateMonster refuses a v other than 1', () => {
  refuses(vMon(fullMonster({ v: 2 })), 'v');
  refuses(vMon(fullMonster({ v: '1' })), 'v');
});

test('L1-AC2 validateMonster refuses unknown keys at any level (unknown)', () => {
  refuses(vMon(fullMonster({ colour: 'red' })), 'colour', 'unknown');
  refuses(vMon(fullMonster({ id: 'm_x' })), 'id', 'unknown');
  refuses(vMon(fullMonster({ hb: { slots: 2, each: 2, extra: 1 } })), 'hb.extra', 'unknown');
  refuses(vMon(fullMonster({ stats: { STR: 5, INT: 5, CON: 5, DEX: 5, CHA: 5, LUK: 5 } })), 'stats.LUK', 'unknown');
  refuses(vMon(fullMonster({ evade: { n: 3, f: false, bonus: 1 } })), 'evade.bonus', 'unknown');
  const m = fullMonster();
  m.attacks[0].reach = 10;
  refuses(vMon(m), 'attacks.0.reach', 'unknown');
  refuses(vMon(fullMonster({ special: [{ name: 'Rust Cloud', text: 'x', cost: 1 }] })), 'special.0.cost', 'unknown');
});

test('L1-AC2 validateMonster refuses attack damage that is not dice (dice)', () => {
  for (const bad of ['d6', 'abc', '', '1d7', '2d6+', '1d6 +x']) {
    const m = fullMonster();
    m.attacks[0].dmg = bad;
    refuses(vMon(m), 'attacks.0.dmg', bad === '' ? ['dice', 'required', 'length'] : 'dice');
  }
});

test('L1-AC2 validateMonster refuses lists over their caps', () => {
  const nine = (p) => Array.from({ length: 9 }, (_, i) => `${p}${i}`);
  refuses(vMon(fullMonster({ resist: nine('R'), vuln: [], immune: [] })), 'resist', LIST_CAP);
  refuses(vMon(fullMonster({ resist: [], vuln: nine('V'), immune: [] })), 'vuln', LIST_CAP);
  refuses(vMon(fullMonster({ resist: [], vuln: [], immune: nine('I') })), 'immune', LIST_CAP);
  const m = fullMonster();
  m.attacks = Array.from({ length: 9 }, (_, i) => ({ ...fullMonster().attacks[0], name: `Bite ${i}` }));
  refuses(vMon(m), 'attacks', LIST_CAP);
  refuses(
    vMon(fullMonster({ special: Array.from({ length: 9 }, (_, i) => ({ name: `Rule ${i}`, text: 't' })) })),
    'special',
    LIST_CAP,
  );
});

test('L1-AC2 validateMonster refuses a damage type repeated within or across resist, vuln and immune (duplicate)', () => {
  const dup = (r) => {
    assert.equal(r.ok, false, 'a repeated damage type is refused');
    assert.ok(
      r.errors.some((e) => e.code === 'duplicate' && /^(resist|vuln|immune)/.test(norm(e.path))),
      `duplicate under resist, vuln or immune, got ${JSON.stringify(r.errors)}`,
    );
  };
  dup(vMon(fullMonster({ resist: ['Fire', 'Fire'], vuln: [], immune: [] })));
  dup(vMon(fullMonster({ resist: ['Fire'], vuln: ['Fire'], immune: [] })));
  dup(vMon(fullMonster({ resist: [], vuln: ['Holy'], immune: ['Holy'] })));
  dup(vMon(fullMonster({ resist: ['Cold'], vuln: [], immune: ['Cold'] })));
});

// ---------------------------------------------------------------- AC2: validators, items

test('L1-AC2 validateItem accepts a full weapon and a full non-weapon', () => {
  const input = fullItem();
  const before = clone(input);
  const v = accepts(vItem(input));
  assert.deepEqual(input, before, 'the input is not changed');
  assert.equal(v.name, 'Brass Cutter');
  assert.equal(v.weapon.stat, 'DEX');
  assert.equal(v.weapon.die, '1d8');
  assert.deepEqual([...v.weapon.reminders], ['Two hands', 'Loud']);
  assert.equal(v.benefits.length, 2);
  assert.equal(v.benefits[1].x, '10%');
  const g = accepts(vItem(gearItem()));
  assert.equal(g.kind, 'gear');
  assert.equal(g.weapon, undefined, 'no weapon section on a non-weapon');
  accepts(vItem(fullItem({ weapon: { ...fullItem().weapon, dmgStat: '' } })), "dmgStat ''");
});

test('L1-AC2 validateItem accepts the minimal record (name, kind, tier) for every kind and tier', () => {
  const v = accepts(vItem({ name: 'Rust Lamp', kind: 'gear', tier: 'bronze' }));
  assert.equal(v.name, 'Rust Lamp');
  for (const kind of ['armour', 'accessory', 'consumable', 'scroll', 'gear'])
    accepts(vItem({ name: 'Rust Lamp', kind, tier: 'bronze' }), kind);
  for (const tier of ['bronze', 'silver', 'gold', 'platinum', 'legendary', 'celestial'])
    accepts(vItem({ name: 'Rust Lamp', kind: 'gear', tier }), tier);
  for (const slot of [
    'none',
    'head',
    'face',
    'neck',
    'torso',
    'hands',
    'held1',
    'held2',
    'waist',
    'legs',
    'feet',
    'ring',
    'other',
    'arms',
    'back',
    'eyes',
    'ears',
    'cape',
    'wrist',
    'nipple',
    'piercing',
    'knees',
    'tail',
  ])
    accepts(vItem(gearItem({ slot })), slot);
});

test('L1-AC2 validateItem refuses missing required fields', () => {
  refuses(vItem({ kind: 'gear', tier: 'bronze' }), 'name', 'required');
  refuses(vItem({ name: 'Rust Lamp', tier: 'bronze' }), 'kind', 'required');
  refuses(vItem({ name: 'Rust Lamp', kind: 'gear' }), 'tier', 'required');
});

test('L1-AC2 validateItem refuses enum, range, length and type violations', () => {
  refuses(vItem(gearItem({ kind: 'robot' })), 'kind', 'enum');
  refuses(vItem(gearItem({ tier: 'iron' })), 'tier', 'enum');
  refuses(vItem(gearItem({ slot: 'shoulder' })), 'slot', 'enum');
  refuses(vItem(gearItem({ dr: 21 })), 'dr', 'range');
  refuses(vItem(gearItem({ dr: -1 })), 'dr', 'range');
  refuses(vItem(gearItem({ dr: '1' })), 'dr', 'type');
  refuses(vItem(gearItem({ uses: 100 })), 'uses', 'range');
  refuses(vItem(gearItem({ uses: -1 })), 'uses', 'range');
  refuses(vItem(gearItem({ description: 'd'.repeat(501) })), 'description', 'length');
  accepts(vItem(gearItem({ description: 'd'.repeat(500), dr: 20, uses: 99 })), 'edges');
  refuses(vItem(gearItem({ name: 'n'.repeat(61) })), 'name', 'length');
  refuses(vItem(gearItem({ benefits: [{ kind: 'laser', text: 'x', when: 'used' }] })), 'benefits.0.kind', 'enum');
  refuses(vItem(gearItem({ benefits: [{ kind: 'buff', text: 'x', when: 'sometimes' }] })), 'benefits.0.when', 'enum');
  refuses(vItem(gearItem({ benefits: [{ kind: 'stat', stat: 'STR', x: 100, when: 'equipped' }] })), 'benefits.0.x');
  refuses(vItem(gearItem({ benefits: [{ kind: 'stat', stat: 'STR', x: -100, when: 'equipped' }] })), 'benefits.0.x');
  refuses(
    vItem(gearItem({ benefits: [{ kind: 'stat', stat: 's'.repeat(41), x: 1, when: 'equipped' }] })),
    'benefits.0.stat',
    'length',
  );
  refuses(
    vItem(gearItem({ benefits: [{ kind: 'buff', text: 'x', when: 'used', glow: 1 }] })),
    'benefits.0.glow',
    'unknown',
  );
  refuses(vItem(gearItem({ benefits: {} })), 'benefits', 'type');
  accepts(vItem(gearItem({ benefits: [{ kind: 'stat', stat: 'STR', x: -99, when: 'equipped' }] })), 'x -99');
  accepts(vItem(gearItem({ benefits: [{ kind: 'stat', stat: 'STR', x: 99, when: 'carried' }] })), 'x 99');
});

test('L1-AC2 validateItem refuses more benefits than the tier allows (too_many)', () => {
  refuses(
    vItem(gearItem({ tier: 'bronze', benefits: [{ kind: 'buff', text: 'x', when: 'used' }] })),
    'benefits',
    'too_many',
  );
  const b = (n) => Array.from({ length: n }, (_, i) => ({ kind: 'buff', text: `Glow ${i}`, when: 'used' }));
  const tiers = { bronze: 0, silver: 1, gold: 2, platinum: 3, legendary: 4, celestial: 5 };
  for (const [tier, n] of Object.entries(tiers)) {
    accepts(vItem(gearItem({ tier, benefits: b(n) })), `${tier} with ${n}`);
    refuses(vItem(gearItem({ tier, benefits: b(n + 1) })), 'benefits', 'too_many');
  }
});

test('L1-AC2 validateItem refuses weapon fields on a non-weapon and checks the weapon section', () => {
  refuses(vItem(gearItem({ weapon: fullItem().weapon })), 'weapon');
  refuses(vItem({ ...fullItem(), kind: 'armour', benefits: [] }), 'weapon');
  const w = (over) => fullItem({ weapon: { ...fullItem().weapon, ...over } });
  refuses(vItem(w({ stat: 'LUK' })), 'weapon.stat', 'enum');
  refuses(vItem(w({ dmgStat: 'LUK' })), 'weapon.dmgStat', 'enum');
  refuses(vItem(w({ die: 'abc' })), 'weapon.die', 'dice');
  refuses(vItem(w({ die: '1d7' })), 'weapon.die', 'dice');
  refuses(vItem(w({ skill: 's'.repeat(41) })), 'weapon.skill', 'length');
  refuses(vItem(w({ type: 't'.repeat(41) })), 'weapon.type', 'length');
  refuses(vItem(w({ range: 'r'.repeat(41) })), 'weapon.range', 'length');
  refuses(vItem(w({ reminders: Array.from({ length: 9 }, (_, i) => `R${i}`) })), 'weapon.reminders', LIST_CAP);
  refuses(vItem(w({ reminders: ['r'.repeat(41)] })), 'weapon.reminders', 'length');
  refuses(vItem(w({ hands: 2 })), 'weapon.hands', 'unknown');
  refuses(vItem(fullItem({ weapon: 'sword' })), 'weapon', 'type');
  accepts(vItem(w({ reminders: Array.from({ length: 8 }, (_, i) => `R${i}`) })), 'eight reminders');
});

test('L1-AC2 validateItem refuses unknown keys (unknown)', () => {
  refuses(vItem(gearItem({ price: 5 })), 'price', 'unknown');
  refuses(vItem(gearItem({ owner: 'gm@example.test' })), 'owner', 'unknown');
});

// ---------------------------------------------------------------- AC2: validators, encounters

test('L1-AC2 validateEncounter accepts a full record and the minimal one (name, floor, threat)', () => {
  const input = fullEncounter();
  const before = clone(input);
  const v = accepts(vEnc(input));
  assert.deepEqual(input, before);
  assert.equal(v.name, 'Gate Ambush');
  assert.equal(v.floor, 3);
  assert.equal(v.partyId, 'party-test-1');
  assert.deepEqual(clone(v.entries), input.entries);
  const m = accepts(vEnc({ name: 'Quiet Hall', floor: 1, threat: 'weak' }));
  assert.equal(m.name, 'Quiet Hall');
  for (const threat of ['weak', 'moderate', 'strong', 'overwhelming']) accepts(vEnc(fullEncounter({ threat })), threat);
  for (const status of ['ready', 'in_play', 'done']) accepts(vEnc(fullEncounter({ status })), status);
  accepts(vEnc(fullEncounter({ floor: 99, notes: 'n'.repeat(1000), partyId: 'p'.repeat(64) })), 'edges');
  const { partyId, ...noParty } = fullEncounter();
  assert.ok(partyId);
  accepts(vEnc(noParty), 'no partyId');
});

test('L1-AC2 validateEncounter refuses missing, enum, range, length, type and unknown violations', () => {
  refuses(vEnc({ floor: 1, threat: 'weak' }), 'name', 'required');
  refuses(vEnc({ name: 'Quiet Hall', threat: 'weak' }), 'floor', 'required');
  refuses(vEnc({ name: 'Quiet Hall', floor: 1 }), 'threat', 'required');
  refuses(vEnc(fullEncounter({ threat: 'deadly' })), 'threat', 'enum');
  refuses(vEnc(fullEncounter({ status: 'paused' })), 'status', 'enum');
  refuses(vEnc(fullEncounter({ floor: 0 })), 'floor', 'range');
  refuses(vEnc(fullEncounter({ floor: 100 })), 'floor', 'range');
  refuses(vEnc(fullEncounter({ floor: '3' })), 'floor', 'type');
  refuses(vEnc(fullEncounter({ notes: 'n'.repeat(1001) })), 'notes', 'length');
  refuses(vEnc(fullEncounter({ partyId: '' })), 'partyId', ['length', 'required']);
  refuses(vEnc(fullEncounter({ partyId: 'p'.repeat(65) })), 'partyId', 'length');
  refuses(vEnc(fullEncounter({ entries: [{ monsterId: M_ID, count: 0 }] })), 'entries.0.count', 'range');
  refuses(vEnc(fullEncounter({ entries: [{ monsterId: M_ID, count: 21 }] })), 'entries.0.count', 'range');
  refuses(vEnc(fullEncounter({ entries: [{ count: 2 }] })), 'entries.0.monsterId', 'required');
  refuses(vEnc(fullEncounter({ entries: [{ monsterId: M_ID, count: 2, side: 'left' }] })), 'entries.0.side', 'unknown');
  refuses(vEnc(fullEncounter({ entries: 'two' })), 'entries', 'type');
  refuses(vEnc(fullEncounter({ map: 'x' })), 'map', 'unknown');
});

test('L1-AC2 validateEncounter caps entries at 12 and the total count at 40', () => {
  const e = (n, count) =>
    Array.from({ length: n }, (_, i) => ({ monsterId: `m_${String(i).padStart(20, 'a')}`, count }));
  accepts(vEnc(fullEncounter({ entries: e(12, 1) })), '12 entries');
  refuses(vEnc(fullEncounter({ entries: e(13, 1) })), 'entries', LIST_CAP);
  accepts(vEnc(fullEncounter({ entries: e(2, 20) })), 'total 40');
  refuses(vEnc(fullEncounter({ entries: [...e(2, 20), { monsterId: M_ID, count: 1 }] })), 'entries');
});

// ---------------------------------------------------------------- AC2: validators, loot tables

test('L1-AC2 validateLootTable accepts a full record and the minimal one (name)', () => {
  const v = accepts(vLoot(fullLoot()));
  assert.equal(v.entries.length, 2);
  assert.equal(v.entries[0].itemId, I_ID);
  accepts(vLoot({ name: 'Empty Pocket' }), 'minimal');
  accepts(vLoot(fullLoot({ tier: '' })), "tier ''");
  for (const tier of ['bronze', 'silver', 'gold', 'platinum', 'legendary', 'celestial'])
    accepts(vLoot(fullLoot({ tier })));
  accepts(
    vLoot(fullLoot({ entries: Array.from({ length: 50 }, (_, i) => ({ text: `Cog ${i}`, weight: 100 })) })),
    '50 entries, weight 100',
  );
  accepts(vLoot(fullLoot({ entries: [{ text: 't'.repeat(500), weight: 1 }] })), 'text 500');
});

test('L1-AC2 validateLootTable refuses missing, enum, range, length, type and unknown violations', () => {
  refuses(vLoot({}), 'name', 'required');
  refuses(vLoot(fullLoot({ tier: 'iron' })), 'tier', 'enum');
  refuses(vLoot(fullLoot({ entries: [{ text: 'Cog', weight: 0 }] })), 'entries.0.weight', 'range');
  refuses(vLoot(fullLoot({ entries: [{ text: 'Cog', weight: 101 }] })), 'entries.0.weight', 'range');
  refuses(vLoot(fullLoot({ entries: [{ text: 'Cog', weight: '2' }] })), 'entries.0.weight', 'type');
  refuses(vLoot(fullLoot({ entries: [{ text: 't'.repeat(501), weight: 1 }] })), 'entries.0.text', 'length');
  refuses(vLoot(fullLoot({ entries: [{ weight: 1 }] })), 'entries.0.text', 'required');
  refuses(vLoot(fullLoot({ entries: [{ text: 'Cog', weight: 1, rare: true }] })), 'entries.0.rare', 'unknown');
  refuses(
    vLoot(fullLoot({ entries: Array.from({ length: 51 }, (_, i) => ({ text: `Cog ${i}`, weight: 1 })) })),
    'entries',
    LIST_CAP,
  );
  refuses(vLoot(fullLoot({ dice: '1d6' })), 'dice', 'unknown');
  refuses(vLoot(fullLoot({ name: 'n'.repeat(61) })), 'name', 'length');
});

// ---------------------------------------------------------------- AC3: hostile input

const VALIDATORS = [
  ['validateMonster', () => fullMonster()],
  ['validateItem', () => fullItem()],
  ['validateEncounter', () => fullEncounter()],
  ['validateLootTable', () => fullLoot()],
];

function deep(levels) {
  let o = { leaf: 1 };
  for (let i = 0; i < levels; i++) o = { a: o };
  return o;
}

function noPollution() {
  assert.equal({}.polluted, undefined, 'Object.prototype is not polluted');
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted'), false);
  assert.equal({}.STR, undefined, 'Object.prototype has no STR');
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'name'), false);
}

test('L1-AC3 every validator refuses non-object input without throwing', () => {
  for (const [name] of VALIDATORS) {
    for (const bad of [null, undefined, 'Test Mob', '', 42, 0, NaN, Infinity, true, [], [{ name: 'x' }], () => 1]) {
      let r;
      assert.doesNotThrow(
        () => {
          r = fn(name)(bad);
        },
        `${name}(${String(bad)})`,
      );
      assert.equal(r.ok, false, `${name} refuses ${String(bad)}`);
      assert.ok(Array.isArray(r.errors) && r.errors.length > 0);
    }
  }
});

test('L1-AC3 numbers as strings, NaN and Infinity are refused where a number is wanted', () => {
  for (const bad of ['4', NaN, Infinity, -Infinity, {}, [4], true]) {
    refuses(vMon(fullMonster({ size: bad })), 'size');
    refuses(vMon(fullMonster({ hb: { slots: bad, each: 1 } })), 'hb.slots');
    refuses(vItem(gearItem({ uses: bad })), 'uses');
    refuses(vEnc(fullEncounter({ floor: bad })), 'floor');
    refuses(vLoot(fullLoot({ entries: [{ text: 'Cog', weight: bad }] })), 'entries.0.weight');
  }
});

test('L1-AC3 objects nested 50 levels deep are refused without throwing', () => {
  const d = deep(50);
  const cases = [
    [vMon, fullMonster({ hb: d })],
    [vMon, fullMonster({ stats: d })],
    [vMon, fullMonster({ attacks: [d] })],
    [vMon, fullMonster({ nest: d })],
    [vMon, fullMonster({ name: d })],
    [vItem, fullItem({ weapon: d })],
    [vItem, gearItem({ benefits: [d] })],
    [vEnc, fullEncounter({ entries: [d] })],
    [vEnc, fullEncounter({ notes: d })],
    [vLoot, fullLoot({ entries: [d] })],
  ];
  for (const [v, input] of cases) {
    let r;
    assert.doesNotThrow(() => {
      r = v(input);
    });
    assert.equal(r.ok, false);
  }
  for (const [name] of VALIDATORS) assert.doesNotThrow(() => assert.equal(fn(name)(d).ok, false));
});

test('L1-AC3 __proto__ and constructor keys are refused and never pollute Object.prototype', () => {
  const payloads = [
    '{"name":"Test Mob","kind":"mob","__proto__":{"polluted":"yes"}}',
    '{"name":"Test Mob","kind":"mob","stats":{"__proto__":{"polluted":"yes","STR":5}}}',
    '{"name":"Test Mob","kind":"mob","hb":{"__proto__":{"polluted":"yes"},"slots":1,"each":1}}',
    '{"name":"Test Mob","kind":"mob","attacks":[{"__proto__":{"polluted":"yes"}}]}',
    '{"name":"Test Mob","kind":"mob","constructor":{"prototype":{"polluted":"yes"}}}',
    '{"name":"Test Mob","kind":"mob","stats":{"constructor":{"prototype":{"polluted":"yes"}}}}',
  ];
  for (const p of payloads) {
    let r;
    assert.doesNotThrow(() => {
      r = vMon(JSON.parse(p));
    }, p);
    assert.equal(r.ok, false, `refused: ${p}`);
    assert.ok(
      r.errors.some((e) => e.code === 'unknown' || e.code === 'type'),
      `unknown or type: ${p}`,
    );
    noPollution();
  }
  for (const [name, make] of VALIDATORS) {
    const proto = JSON.parse(JSON.stringify(make()).replace(/^\{/, '{"__proto__":{"polluted":"yes"},'));
    refuses(fn(name)(proto), '__proto__', 'unknown');
    refuses(fn(name)({ ...make(), constructor: { prototype: { polluted: 'yes' } } }), 'constructor', 'unknown');
    noPollution();
  }
  const encP = JSON.parse('{"name":"Quiet Hall","floor":1,"threat":"weak","entries":[{"__proto__":{"polluted":1}}]}');
  assert.equal(vEnc(encP).ok, false);
  const itemP = JSON.parse(
    '{"name":"Rust Lamp","kind":"gear","tier":"silver","benefits":[{"kind":"buff","text":"x","when":"used","__proto__":{"polluted":1}}]}',
  );
  assert.equal(vItem(itemP).ok, false);
  noPollution();
});

test('L1-AC3 a 1 MB string is refused (length) without throwing', () => {
  const big = 'x'.repeat(1 << 20);
  refuses(vMon(fullMonster({ name: big })), 'name', 'length');
  refuses(vMon(fullMonster({ special: [{ name: 'Rust Cloud', text: big }] })), 'special.0.text', 'length');
  refuses(vItem(gearItem({ description: big })), 'description', 'length');
  refuses(vEnc(fullEncounter({ notes: big })), 'notes', 'length');
  refuses(vLoot(fullLoot({ entries: [{ text: big, weight: 1 }] })), 'entries.0.text', 'length');
  const m = fullMonster();
  m.attacks[0].dmg = `1d6+${'1'.repeat(1 << 20)}`;
  assert.doesNotThrow(() => assert.equal(vMon(m).ok, false));
});

test('L1-AC3 text with markup is kept exactly as typed', () => {
  const img = '<img src=x onerror=alert(1)>';
  const scr = '<script>alert("x")</script> & "quotes" \'single\'';
  const m = accepts(
    vMon(fullMonster({ name: img, where: '<b>bold</b>', special: [{ name: '<i>R</i>', text: scr }], loot: scr })),
  );
  assert.equal(m.name, img);
  assert.equal(m.where, '<b>bold</b>');
  assert.equal(m.special[0].name, '<i>R</i>');
  assert.equal(m.special[0].text, scr);
  assert.equal(m.loot, scr);
  const i = accepts(vItem(gearItem({ name: img, description: scr })));
  assert.equal(i.name, img);
  assert.equal(i.description, scr);
  const e = accepts(vEnc(fullEncounter({ name: img, notes: scr })));
  assert.equal(e.name, img);
  assert.equal(e.notes, scr);
  const l = accepts(vLoot(fullLoot({ name: img, entries: [{ text: scr, weight: 1 }] })));
  assert.equal(l.entries[0].text, scr);
});

// ---------------------------------------------------------------- AC4: dice

test('L1-AC4 parseDice reads NdM, NdM+K, NdM-K and a bare K', () => {
  const p = fn('parseDice');
  const pick = (r) => ({ ok: r.ok, count: r.count, die: r.die, bonus: r.bonus });
  assert.deepEqual(pick(p('1d6')), { ok: true, count: 1, die: 6, bonus: 0 });
  assert.deepEqual(pick(p('2d8+3')), { ok: true, count: 2, die: 8, bonus: 3 });
  assert.deepEqual(pick(p('1d20-1')), { ok: true, count: 1, die: 20, bonus: -1 });
  assert.deepEqual(pick(p('20d100+99')), { ok: true, count: 20, die: 100, bonus: 99 });
  assert.deepEqual(pick(p('1d4-99')), { ok: true, count: 1, die: 4, bonus: -99 });
  const bare = p('3');
  assert.equal(bare.ok, true);
  assert.equal(bare.bonus, 3);
  for (const die of [2, 4, 6, 8, 10, 12, 20, 100]) assert.equal(p(`1d${die}`).die, die, `d${die}`);
  for (let n = 1; n <= 20; n++) assert.equal(p(`${n}d6`).count, n, `${n}d6`);
});

test('L1-AC4 parseDice allows spaces and any case', () => {
  const p = fn('parseDice');
  const pick = (r) => ({ ok: r.ok, count: r.count, die: r.die, bonus: r.bonus });
  assert.deepEqual(pick(p('1D6+2')), { ok: true, count: 1, die: 6, bonus: 2 });
  assert.deepEqual(pick(p(' 2d8 + 3 ')), { ok: true, count: 2, die: 8, bonus: 3 });
  assert.deepEqual(pick(p('1 d 10 - 2')), { ok: true, count: 1, die: 10, bonus: -2 });
  assert.equal(p(' 7 ').bonus, 7);
});

test('L1-AC4 parseDice refuses d6, 0d6, 21d6, 1d7, 1d6+100, 1d6++2, abc and empty', () => {
  const p = fn('parseDice');
  for (const bad of [
    'd6',
    '0d6',
    '21d6',
    '1d7',
    '1d6+100',
    '1d6-100',
    '1d6++2',
    'abc',
    '',
    '   ',
    '1d',
    '1d6+',
    '1d6 2',
    '1d0',
    '1d1',
    '2d6+1d4',
    '100',
    '1.5d6',
    '1d6+1.5',
  ])
    assert.equal(p(bad).ok, false, `refuses ${JSON.stringify(bad)}`);
  for (const bad of [null, undefined, 42, {}, [], NaN]) {
    let r;
    assert.doesNotThrow(() => {
      r = p(bad);
    });
    assert.equal(r.ok, false, `refuses ${String(bad)}`);
  }
});

test('L1-AC4 formatDice gives canonical text and round-trips every valid form', () => {
  const p = fn('parseDice');
  const f = fn('formatDice');
  assert.equal(f({ count: 1, die: 6, bonus: 2 }), '1d6+2');
  assert.equal(f({ count: 2, die: 8, bonus: 0 }), '2d8');
  assert.equal(f({ count: 1, die: 20, bonus: -3 }), '1d20-3');
  assert.equal(f(p('3')), '3');
  const canon = {
    '1d6': '1d6',
    '1d6+0': '1d6',
    '2d8+3': '2d8+3',
    '1d20-1': '1d20-1',
    '1D6 + 2': '1d6+2',
    ' 4d4 - 2 ': '4d4-2',
    '20d100+99': '20d100+99',
    3: '3',
    ' 12 ': '12',
  };
  for (const [text, want] of Object.entries(canon)) {
    const parsed = p(text);
    assert.equal(parsed.ok, true, text);
    const out = f(parsed);
    assert.equal(out, want, `${JSON.stringify(text)} formats as ${want}`);
    const again = p(out);
    assert.deepEqual(
      [again.count, again.die, again.bonus],
      [parsed.count, parsed.die, parsed.bonus],
      `${want} parses back to the same dice`,
    );
  }
  for (const die of [2, 4, 6, 8, 10, 12, 20, 100])
    for (const bonus of [-99, -1, 0, 1, 99]) {
      const t = f({ count: 3, die, bonus });
      const r = p(t);
      assert.deepEqual([r.ok, r.count, r.die, r.bonus], [true, 3, die, bonus], t);
    }
});

// ---------------------------------------------------------------- AC5: atFloor

test('L1-AC5 atFloor on Floor 1 adds 1 only to the numbers flagged f', () => {
  const m = monster();
  const before = clone(m);
  const v = fn('atFloor')(m, 1);
  assert.equal(v.evade, 13, 'evade 12 +F');
  assert.equal(v.dr, 2, 'dr 1 +F');
  assert.equal(v.surprise, 2, 'surprise 2, no F');
  assert.equal(v.slots, 6);
  assert.equal(v.slotValue, 2);
  assert.ok(v.move !== undefined, 'the view carries move');
  assert.equal(v.attacks.length, 4);
  assert.equal(v.attacks[0].name, 'Gear Bite');
  assert.equal(v.attacks[0].hit, 5, 'hit 4 +F');
  assert.equal(v.attacks[0].damage, '1d6+3', 'dmgF adds the Floor to the bonus');
  assert.equal(v.attacks[1].hit, 3, 'hit 3, no F');
  assert.equal(v.attacks[1].damage, '2d8', 'no dmgF');
  assert.equal(v.attacks[2].hit, 0);
  assert.equal(v.attacks[2].damage, '1d4', '1d4-1 +1');
  assert.equal(v.attacks[3].hit, 2);
  assert.equal(v.attacks[3].damage, '4', 'bare 3 +1');
  assert.deepEqual(m, before, 'the record is not changed');
});

test('L1-AC5 atFloor on Floor 2 adds 2 only to the numbers flagged f', () => {
  const m = monster();
  const before = clone(m);
  const v = fn('atFloor')(m, 2);
  assert.equal(v.evade, 14);
  assert.equal(v.dr, 3);
  assert.equal(v.surprise, 2);
  assert.equal(v.attacks[0].hit, 6);
  assert.equal(v.attacks[0].damage, '1d6+4');
  assert.equal(v.attacks[1].hit, 3);
  assert.equal(v.attacks[1].damage, '2d8');
  assert.equal(v.attacks[2].damage, '1d4+1');
  assert.equal(v.attacks[3].hit, 3);
  assert.equal(v.attacks[3].damage, '5');
  assert.deepEqual(m, before, 'the record is not changed');
});

test('L1-AC5 atFloor adds the Floor to a surprise flagged f and leaves an unflagged evade alone', () => {
  const m = monster({ surprise: { n: 2, f: true }, evade: { n: 12, f: false }, dr: { n: 0, f: false } });
  const v = fn('atFloor')(m, 2);
  assert.equal(v.surprise, 4);
  assert.equal(v.evade, 12);
  assert.equal(v.dr, 0);
  const plain = fn('atFloor')(monster({ attacks: [] }), 2);
  assert.deepEqual([...plain.attacks], []);
});

test('L1-AC5 atFloor treats a Floor outside 1 to 99 as Floor 1', () => {
  const at = fn('atFloor');
  const m = monster();
  assert.equal(at(m, 99).evade, 111, 'Floor 99 is allowed');
  for (const bad of [0, -1, 100, NaN, undefined, null, 'x', Infinity]) {
    const v = at(m, bad);
    assert.equal(v.evade, 13, `Floor ${String(bad)} as 1`);
    assert.equal(v.attacks[0].damage, '1d6+3', `Floor ${String(bad)} as 1`);
  }
});

// ---------------------------------------------------------------- statMod

test('L1-Interfaces statMod is DCCRules.modOf', () => {
  const s = fn('statMod');
  for (let n = 1; n <= 20; n++) assert.equal(s(n), Rules.modOf(n), `score ${n}`);
  for (const odd of [undefined, 'x', NaN, 0, 25]) assert.equal(s(odd), Rules.modOf(odd), String(odd));
});

// ---------------------------------------------------------------- mobFromMonster and AC6 damageMob

test('L1-Interfaces mobFromMonster builds a combat-board mob at the Floor', () => {
  const m = monster();
  const before = clone(m);
  const mob = fn('mobFromMonster')(m, 2, 'C');
  assert.equal(mob.letter, 'C');
  assert.equal(mob.name, 'Test Mob');
  assert.equal(mob.slots, 6);
  assert.equal(mob.slotValue, 2);
  assert.equal(mob.slotsLost, 0);
  assert.equal(mob.evade, 14);
  assert.equal(mob.dr, 3);
  assert.deepEqual([...mob.resist], ['Fire']);
  assert.deepEqual([...mob.vuln], ['Holy']);
  assert.deepEqual([...mob.immune], ['Poison']);
  assert.deepEqual([...mob.debuffs], []);
  assert.deepEqual(m, before, 'the record is not changed');
  const min = fn('mobFromMonster')(accepts(vMon({ name: 'Brass Drone', kind: 'mob' })), 1, 'A');
  assert.equal(min.slots, 1);
  assert.equal(min.slotValue, 1);
  assert.equal(min.evade, 0);
  assert.deepEqual([...min.resist], []);
});

const mobOf = (over = {}) => ({
  letter: 'A',
  name: 'Test Mob',
  slots: 20,
  slotValue: 2,
  slotsLost: 0,
  evade: 10,
  dr: 1,
  resist: ['Fire'],
  vuln: ['Holy'],
  immune: ['Poison'],
  debuffs: [],
  ...over,
});

test('L1-AC6 damageMob: the mockup example, 9 Holy on DR 1, vulnerable, slot value 2, takes 8 slots', () => {
  const mob = mobOf();
  const before = clone(mob);
  const r = fn('damageMob')(mob, 9, 'Holy');
  const want = Play.applyDamage({ amount: 9, dr: 1, slotValue: 2, mode: 'vuln' });
  assert.equal(r.working, want.working, 'the same working as DCCPlay.applyDamage');
  assert.equal(r.slots, 8);
  assert.equal(want.slots, 8);
  assert.match(r.working, /9/);
  assert.match(r.working, /16/);
  assert.match(r.working, /8 slots/);
  assert.equal(r.mob.slotsLost, 8);
  assert.deepEqual(mob, before, 'the input mob is not changed');
  assert.notEqual(r.mob, mob);
});

test('L1-AC6 damageMob matches DCCPlay.applyDamage for normal, resist, vulnerable and immune types', () => {
  const dm = fn('damageMob');
  const cases = [
    ['Slashing', 'normal'],
    ['Fire', 'resist'],
    ['Holy', 'vuln'],
    ['Poison', 'immune'],
    ['', 'normal'],
    [undefined, 'normal'],
  ];
  for (const amount of [0, 1, 2, 7, 13, 40]) {
    for (const [type, mode] of cases) {
      const r = dm(mobOf(), amount, type);
      const want = Play.applyDamage({ amount, dr: 1, slotValue: 2, mode });
      assert.equal(r.working, want.working, `${amount} ${type}`);
      assert.equal(r.slots, want.slots, `${amount} ${type}`);
      assert.equal(r.mob.slotsLost, Math.min(20, want.slots));
    }
  }
});

test('L1-AC6 damageMob matches damage types without regard to case', () => {
  const dm = fn('damageMob');
  assert.equal(
    dm(mobOf(), 9, 'HOLY').working,
    Play.applyDamage({ amount: 9, dr: 1, slotValue: 2, mode: 'vuln' }).working,
  );
  assert.equal(
    dm(mobOf(), 9, 'fire').working,
    Play.applyDamage({ amount: 9, dr: 1, slotValue: 2, mode: 'resist' }).working,
  );
  assert.equal(dm(mobOf({ immune: ['pOiSoN'] }), 9, 'Poison').slots, 0);
});

test('L1-AC6 damageMob picks immune over vulnerable over resist', () => {
  const dm = fn('damageMob');
  const all = mobOf({ resist: ['Acid'], vuln: ['Acid'], immune: ['Acid'] });
  assert.equal(
    dm(all, 9, 'Acid').working,
    Play.applyDamage({ amount: 9, dr: 1, slotValue: 2, mode: 'immune' }).working,
  );
  assert.equal(dm(all, 9, 'Acid').slots, 0);
  const iv = mobOf({ resist: [], vuln: ['Acid'], immune: ['Acid'] });
  assert.equal(dm(iv, 9, 'Acid').slots, 0);
  const vr = mobOf({ resist: ['Acid'], vuln: ['Acid'], immune: [] });
  assert.equal(dm(vr, 9, 'Acid').working, Play.applyDamage({ amount: 9, dr: 1, slotValue: 2, mode: 'vuln' }).working);
  const ir = mobOf({ resist: ['Acid'], vuln: [], immune: ['Acid'] });
  assert.equal(dm(ir, 9, 'Acid').slots, 0);
});

test('L1-AC6 damageMob adds to slots already lost and caps slotsLost at the slots', () => {
  const dm = fn('damageMob');
  const a = dm(mobOf({ slots: 10, slotsLost: 2 }), 7, 'Slashing');
  assert.equal(a.slots, 3);
  assert.equal(a.mob.slotsLost, 5);
  const b = dm(mobOf({ slots: 3, slotsLost: 2 }), 9, 'Holy');
  assert.equal(b.slots, 8, 'slots is what the hit is worth');
  assert.equal(b.mob.slotsLost, 3, 'slotsLost stops at the slots');
  const c = dm(mobOf({ slots: 3, slotsLost: 3 }), 40, 'Slashing');
  assert.equal(c.mob.slotsLost, 3);
  const mob = mobOf({ slots: 3, slotsLost: 2 });
  const before = clone(mob);
  dm(mob, 40, 'Holy');
  assert.deepEqual(mob, before, 'the input is not changed');
});

test('L1-AC6 damageMob on a mob made by mobFromMonster uses its Floor DR and slot value', () => {
  const m = monster({ dr: { n: 1, f: false }, hb: { slots: 10, each: 2 } });
  const mob = fn('mobFromMonster')(m, 1, 'A');
  const r = fn('damageMob')(mob, 9, 'Holy');
  assert.equal(r.working, Play.applyDamage({ amount: 9, dr: 1, slotValue: 2, mode: 'vuln' }).working);
  assert.equal(r.mob.slotsLost, 8);
  assert.equal(mob.slotsLost, 0);
});

// ---------------------------------------------------------------- AC7: threat, letters, summary

const TABLE = {
  weak: [1, 2, 2, 3, 3, 4],
  moderate: [2, 3, 4, 5, 6, 7],
  strong: [3, 5, 6, 8, 9, 11],
  overwhelming: [4, 6, 8, 10, 12, 14],
};

test('L1-AC7 threatCount matches every cell of the mobs-per-party table', () => {
  const tc = fn('threatCount');
  for (const [threat, counts] of Object.entries(TABLE))
    counts.forEach((count, i) => {
      const size = i + 2;
      assert.deepEqual(
        clone(tc(threat, size)),
        { count, orMore: threat === 'overwhelming' },
        `${threat} party ${size}`,
      );
    });
});

test('L1-AC7 threatCount clamps party sizes below 2 to 2 and above 7 to 7', () => {
  const tc = fn('threatCount');
  for (const [threat, counts] of Object.entries(TABLE)) {
    for (const small of [1, 0, -3]) assert.equal(tc(threat, small).count, counts[0], `${threat} party ${small}`);
    for (const big of [8, 12, 100]) assert.equal(tc(threat, big).count, counts[5], `${threat} party ${big}`);
  }
});

test('L1-AC7 letters gives each entry its mobs in order', () => {
  const lt = fn('letters');
  assert.deepEqual(clone(lt([])), []);
  assert.deepEqual(
    clone(
      lt([
        { monsterId: M_ID, count: 2 },
        { monsterId: M_ID2, count: 2 },
      ]),
    ),
    [
      ['A', 'B'],
      ['C', 'D'],
    ],
  );
  assert.deepEqual(
    clone(
      lt([
        { monsterId: M_ID, count: 1 },
        { monsterId: M_ID2, count: 3 },
        { monsterId: M_ID, count: 1 },
      ]),
    ),
    [['A'], ['B', 'C', 'D'], ['E']],
  );
});

test('L1-AC7 letters runs A to Z then AA, and 40 mobs all get different letters', () => {
  const lt = fn('letters');
  const out = lt([
    { monsterId: M_ID, count: 20 },
    { monsterId: M_ID2, count: 20 },
  ]);
  const flat = [...out[0], ...out[1]];
  assert.equal(out[0].length, 20);
  assert.equal(out[1].length, 20);
  assert.deepEqual(flat.slice(0, 26), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''));
  assert.equal(flat[26], 'AA');
  assert.equal(new Set(flat).size, 40);
  for (const l of flat) assert.match(l, /^[A-Z]+$/);
});

function bestiary() {
  const mk = (name, kind, evade) => accepts(vMon({ name, kind, evade }), name);
  return {
    [M_ID]: mk('Brass Drone', 'mob', { n: 10, f: true }),
    [M_ID2]: mk('Cog Knight', 'elite', { n: 14, f: false }),
    m_boss: mk('Boiler Lord', 'boss', { n: 8, f: true }),
    m_rival: mk('Rival Tinker', 'rival', { n: 11, f: false }),
    m_npc: mk('Lost Clerk', 'npc', { n: 5, f: false }),
  };
}

test('L1-AC7 encounterSummary: mobs, attacks per round (elites one per crawler), evade range and suggested count', () => {
  const s = fn('encounterSummary')(accepts(vEnc(fullEncounter({ floor: 2, threat: 'moderate' }))), bestiary(), 2, 4);
  assert.equal(s.mobs, 4, '3 drones + 1 knight');
  assert.equal(s.attacksPerRound, 7, '3 x 1 + 1 x 4 crawlers');
  assert.deepEqual([...s.evadeRange], [12, 14], 'drone 10 +F2 = 12, knight 14');
  assert.equal(s.threat, 'moderate');
  assert.deepEqual(clone(s.suggested), { count: 4, orMore: false });
  assert.ok(!s.missing || s.missing.length === 0, 'nothing missing');
});

test('L1-AC7 encounterSummary: a boss acts once per crawler; rival and npc once; a missing monster is skipped and listed', () => {
  const enc = accepts(
    vEnc({
      name: 'Boiler Room',
      floor: 1,
      threat: 'overwhelming',
      entries: [
        { monsterId: 'm_boss', count: 1 },
        { monsterId: 'm_rival', count: 2 },
        { monsterId: 'm_npc', count: 1 },
        { monsterId: 'm_gone', count: 5 },
      ],
    }),
  );
  const s = fn('encounterSummary')(enc, bestiary(), 1, 3);
  assert.equal(s.mobs, 4, 'the missing entry is skipped');
  assert.equal(s.attacksPerRound, 6, 'boss 1 x 3 + rival 2 x 1 + npc 1 x 1');
  assert.deepEqual([...s.evadeRange], [5, 11], 'npc 5 .. rival 11 (boss 8 +F1 = 9)');
  assert.deepEqual(clone(s.suggested), { count: 6, orMore: true });
  assert.ok(Array.isArray(s.missing) && s.missing.length === 1, 'one missing entry');
  assert.ok(JSON.stringify(s.missing).includes('m_gone'), 'names the missing monster');
});

test('L1-AC7 encounterSummary of an empty encounter has no evade range', () => {
  const s = fn('encounterSummary')(accepts(vEnc({ name: 'Quiet Hall', floor: 1, threat: 'weak' })), {}, 1, 2);
  assert.equal(s.mobs, 0);
  assert.equal(s.attacksPerRound, 0);
  assert.equal(s.evadeRange, null);
  assert.deepEqual(clone(s.suggested), { count: 1, orMore: false });
  const allGone = fn('encounterSummary')(accepts(vEnc(fullEncounter())), {}, 3, 4);
  assert.equal(allGone.mobs, 0);
  assert.equal(allGone.evadeRange, null);
  assert.equal(allGone.missing.length, 2);
});

test('L1-AC7 encounterSummary clamps the party size as threatCount does', () => {
  const enc = accepts(
    vEnc({ name: 'Boss Room', floor: 1, threat: 'strong', entries: [{ monsterId: 'm_boss', count: 1 }] }),
  );
  const s = fn('encounterSummary')(enc, bestiary(), 1, 9);
  assert.deepEqual(clone(s.suggested), { count: 11, orMore: false });
});

// ---------------------------------------------------------------- AC8: benefits and loot

const bid = (b) => (typeof b === 'string' ? b : b && (b.id ?? b.kind));
const FACES = {
  weapon: ['stat', 'skill', 'buff', 'passive', 'spell', 'unique'],
  gear: ['stat', 'skill', 'buff', 'passive', 'spell', 'unique'],
  consumable: ['stat', 'skill', 'buff', 'passive', 'spell', 'unique'],
  scroll: ['stat', 'skill', 'buff', 'passive', 'spell', 'unique'],
  armour: ['stat', 'skill', 'buff', 'resist', 'dr', 'unique'],
  accessory: ['stat', 'skill', 'buff', 'recovery', 'spell', 'unique'],
};

test('L1-AC8 benefitCount gives 0 to 5 by tier', () => {
  const bc = fn('benefitCount');
  assert.deepEqual(['bronze', 'silver', 'gold', 'platinum', 'legendary', 'celestial'].map(bc), [0, 1, 2, 3, 4, 5]);
  for (const odd of ['iron', '', undefined, null]) {
    const n = bc(odd);
    assert.ok(Number.isInteger(n) && n >= 0 && n <= 5, `benefitCount(${String(odd)}) is 0 to 5`);
  }
});

test('L1-AC8 rollBenefit covers each d6 face of each item kind with 1 + floor(rng() * 6)', () => {
  const rb = fn('rollBenefit');
  for (const [kind, faces] of Object.entries(FACES)) {
    for (let face = 1; face <= 6; face++) {
      for (const at of [(face - 1) / 6, (face - 1) / 6 + 0.08, face / 6 - 1e-9]) {
        const r = noMathRandom(() => rb(kind, seq([at])));
        assert.equal(r.roll, face, `${kind} rng ${at}`);
        assert.equal(bid(r.benefit), faces[face - 1], `${kind} face ${face}`);
      }
    }
  }
});

test('L1-AC8 rollBenefit uses only the injected rng: the same rng gives the same result', () => {
  const rb = fn('rollBenefit');
  const values = [0.31, 0.77, 0.02, 0.95, 0.5];
  const a = values.map((v) => noMathRandom(() => rb('armour', seq([v]))));
  const b = values.map((v) => noMathRandom(() => rb('armour', seq([v]))));
  assert.deepEqual(clone(a), clone(b));
  const r = seq([0.5]);
  noMathRandom(() => rb('weapon', r));
  assert.equal(r.calls, 1, 'one d6, one rng call');
});

test('L1-AC8 rollLoot picks a weight-3 entry for 3 of 4 rng quarter values against a weight-1 entry', () => {
  const rl = fn('rollLoot');
  for (const entries of [
    [
      { text: 'Pocket lint', weight: 1 },
      { text: 'A bent spoon', weight: 3 },
    ],
    [
      { text: 'A bent spoon', weight: 3 },
      { text: 'Pocket lint', weight: 1 },
    ],
  ]) {
    const table = accepts(vLoot({ name: 'Rust Drops', entries }));
    const picks = [0.125, 0.375, 0.625, 0.875].map((q) => noMathRandom(() => rl(table, seq([q]))));
    for (const p of picks) assert.ok(p && typeof p.text === 'string', 'an entry of the table');
    assert.equal(picks.filter((p) => p.text === 'A bent spoon').length, 3);
    assert.equal(picks.filter((p) => p.text === 'Pocket lint').length, 1);
  }
});

test('L1-AC8 rollLoot is deterministic, stays in the table at the edges and returns null for an empty table', () => {
  const rl = fn('rollLoot');
  const table = accepts(vLoot(fullLoot()));
  for (const v of [0, 0.3, 0.74, 0.76, 0.999999999]) {
    const a = noMathRandom(() => rl(table, seq([v])));
    const b = noMathRandom(() => rl(table, seq([v])));
    assert.deepEqual(clone(a), clone(b));
    assert.ok(['A bent spoon', 'Pocket lint'].includes(a.text));
  }
  const one = accepts(vLoot({ name: 'Single', entries: [{ text: 'Only cog', weight: 7 }] }));
  assert.equal(noMathRandom(() => rl(one, seq([0.999]))).text, 'Only cog');
  assert.equal(
    noMathRandom(() => rl(accepts(vLoot({ name: 'Empty Pocket', entries: [] })), seq([0.5]))),
    null,
  );
  assert.equal(
    noMathRandom(() => rl(accepts(vLoot({ name: 'Empty Pocket' })), seq([0.5]))),
    null,
  );
});

test('L1-AC8 rollLoot follows the weights across a table of several entries', () => {
  const rl = fn('rollLoot');
  const table = accepts(
    vLoot({
      name: 'Workshop Floor',
      entries: [
        { text: 'Cog', weight: 1 },
        { text: 'Spring', weight: 2 },
        { text: 'Gear', weight: 5 },
      ],
    }),
  );
  const tally = {};
  for (let i = 0; i < 8; i++) {
    const p = noMathRandom(() => rl(table, seq([(i + 0.5) / 8])));
    tally[p.text] = (tally[p.text] || 0) + 1;
  }
  assert.deepEqual(tally, { Cog: 1, Spring: 2, Gear: 5 });
});

// ---------------------------------------------------------------- AC9: share codes

const PREFIX = { monster: 'DMN1.', item: 'DIT1.', encounter: 'DEN1.' };
const b64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');

test('L1-AC9 encode makes DMN1., DIT1. and DEN1. codes of base64url JSON and decode round-trips them', () => {
  const recs = {
    monster: monster({ name: '<img src=x onerror=alert(1)>' }),
    item: accepts(vItem(fullItem())),
    encounter: accepts(vEnc(fullEncounter())),
  };
  for (const [kind, rec] of Object.entries(recs)) {
    const code = fn('encode')(kind, rec);
    assert.equal(typeof code, 'string');
    assert.ok(code.startsWith(PREFIX[kind]), `${kind} code starts ${PREFIX[kind]}`);
    const body = code.slice(PREFIX[kind].length);
    assert.match(body, /^[A-Za-z0-9_-]+$/, 'base64url');
    const json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    assert.equal(json.name, rec.name);
    const d = fn('decode')(code);
    assert.equal(d.ok, true, `${kind} decodes: ${JSON.stringify(d).slice(0, 300)}`);
    assert.equal(d.kind, kind);
    assert.deepEqual(clone(d.value), clone(rec), `${kind} round-trips`);
  }
});

test('L1-AC9 codes never carry an id or owner: encode leaves them out and decode drops them', () => {
  const rec = monster();
  const code = fn('encode')('monster', { ...rec, id: 'm_abcdefghijklmnopqrst', owner: 'gm@example.test' });
  const json = JSON.parse(Buffer.from(code.slice(5), 'base64url').toString('utf8'));
  assert.equal('id' in json, false);
  assert.equal('owner' in json, false);
  const hand = `DIT1.${b64({ ...accepts(vItem(gearItem())), id: 'i_abcdefghijklmnopqrst', owner: 'gm@example.test' })}`;
  const d = fn('decode')(hand);
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 300));
  assert.equal(d.kind, 'item');
  assert.equal('id' in d.value, false);
  assert.equal('owner' in d.value, false);
  assert.equal(d.value.name, 'Rust Lamp');
  const enc = fn('decode')(`DEN1.${b64({ ...fullEncounter(), id: 'e_x', owner: 'someone' })}`);
  assert.equal(enc.ok, true);
  assert.equal('owner' in enc.value, false);
});

test('L1-AC9 decode refuses a wrong prefix', () => {
  const dec = fn('decode');
  const body = b64(monster());
  for (const bad of [`DXX1.${body}`, `dmn1.${body}`, `DMN2.${body}`, `DLT1.${body}`, body, '', 'DMN1', `DMN1${body}`])
    assert.deepEqual(clone(dec(bad)), { ok: false, code: 'prefix' }, JSON.stringify(bad.slice(0, 12)));
  for (const bad of [null, undefined, 42, {}, []]) {
    let r;
    assert.doesNotThrow(() => {
      r = dec(bad);
    });
    assert.equal(r.ok, false);
  }
});

test('L1-AC9 decode refuses a code over 8 KiB', () => {
  const dec = fn('decode');
  const big = `DMN1.${b64(monster({ loot: 'l'.repeat(500) }))}${'A'.repeat(9000)}`;
  assert.deepEqual(clone(dec(big)), { ok: false, code: 'too_big' });
  assert.deepEqual(clone(dec(`DMN1.${'A'.repeat(1 << 20)}`)), { ok: false, code: 'too_big' });
});

test('L1-AC9 decode refuses a code whose JSON fails validation or does not parse', () => {
  const dec = fn('decode');
  const bad = [
    `DMN1.${b64({ kind: 'mob' })}`,
    `DMN1.${b64({ name: 'Brass Drone', kind: 'dragon' })}`,
    `DMN1.${b64({ name: 'Brass Drone', kind: 'mob', extra: 1 })}`,
    `DIT1.${b64(monster())}`,
    `DEN1.${b64(accepts(vItem(gearItem())))}`,
    `DMN1.${b64([1, 2])}`,
    `DMN1.${b64(null)}`,
    `DMN1.${b64('Brass Drone')}`,
    `DMN1.${Buffer.from('{not json', 'utf8').toString('base64url')}`,
    'DMN1.!!!***',
    'DMN1.',
    `DMN1.${Buffer.from('{"name":"Test Mob","kind":"mob","__proto__":{"polluted":1}}').toString('base64url')}`,
  ];
  for (const code of bad) {
    let r;
    assert.doesNotThrow(
      () => {
        r = dec(code);
      },
      code.slice(0, 40),
    );
    assert.deepEqual(clone(r), { ok: false, code: 'invalid' }, code.slice(0, 40));
  }
  noPollution();
});

test('L1-AC9 a decoded code is validated: defaults are filled, as by the validator', () => {
  const d = fn('decode')(`DMN1.${b64({ name: 'Brass Drone', kind: 'mob' })}`);
  assert.equal(d.ok, true);
  assert.deepEqual(clone(d.value), clone(accepts(vMon({ name: 'Brass Drone', kind: 'mob' }))));
});

// ---------------------------------------------------------------- itemCard

test('L1-Interfaces itemCard gives plain strings for the item card preview', () => {
  const ic = fn('itemCard');
  const item = accepts(vItem(fullItem({ name: '<b>Brass Cutter</b>' })));
  const c = ic(item);
  for (const k of ['title', 'tier', 'line1', 'line2', 'description'])
    assert.equal(typeof c[k], 'string', `itemCard.${k} is a string`);
  assert.ok(Array.isArray(c.reminders));
  for (const r of c.reminders) assert.equal(typeof r, 'string');
  assert.ok(c.title.includes('<b>Brass Cutter</b>'), 'the name, as typed');
  assert.match(c.tier, /gold/i);
  assert.ok(c.reminders.includes('Two hands') && c.reminders.includes('Loud'));
  assert.equal(c.description, 'A heavy cutter with a brass grip.');
  const g = ic(accepts(vItem({ name: 'Rust Lamp', kind: 'gear', tier: 'bronze' })));
  for (const k of ['title', 'tier', 'line1', 'line2', 'description']) assert.equal(typeof g[k], 'string');
  assert.ok(Array.isArray(g.reminders));
  assert.ok(g.title.includes('Rust Lamp'));
  const a = ic(accepts(vItem(gearItem({ kind: 'armour', slot: 'torso', dr: 2, tier: 'celestial', uses: 0 }))));
  assert.match(a.tier, /celestial/i);
});

// ---------------------------------------------------------------- Workstream Q, Q1: monster descriptions (GM only)
// Written from docs/SPEC.md "Workstream Q" before the code. The description text is invented, never from any book.
// Readings: a description that is only spaces trims to ''; atFloor keeps the record's text as it is (no re-trim).

const DESC = 'Rattles when it walks.\nHides in the vents on Floor 2.\n\nWeak to a firm kick.';
const DESC_MARKUP = '<img src=x onerror=alert(1)>\n<script>alert("x")</script> & "quotes" \'single\'';

test('Q1-AC1 LIMITS.description is 2,000', () => {
  assert.equal(L().LIMITS.description, 2000);
});

test('Q1-AC1 validateMonster accepts a monster without description and gives description ""', () => {
  const full = fullMonster();
  assert.equal('description' in full, false, 'the fixture has no description');
  assert.equal(accepts(vMon(full)).description, '');
  assert.equal(accepts(vMon({ name: 'Brass Drone', kind: 'mob' })).description, '', 'the minimal record too');
  assert.equal(accepts(vMon(fullMonster({ description: '' }))).description, '');
});

test('Q1-AC1 validateMonster keeps a description and trims it, line breaks inside kept', () => {
  assert.equal(accepts(vMon(fullMonster({ description: DESC }))).description, DESC);
  assert.equal(accepts(vMon(fullMonster({ description: `  \n ${DESC} \n\t ` }))).description, DESC);
  assert.equal(accepts(vMon(fullMonster({ description: '   ' }))).description, '', 'only spaces trims to ""');
  const input = fullMonster({ description: ` ${DESC} ` });
  const before = clone(input);
  vMon(input);
  assert.deepEqual(input, before, 'the input is not changed');
});

test('Q1-AC1 validateMonster accepts a description of exactly 2,000 characters and refuses 2,001 (length)', () => {
  const at = 'd'.repeat(1999) + '!';
  assert.equal(at.length, 2000);
  assert.equal(accepts(vMon(fullMonster({ description: at }))).description, at);
  const lines = ('Brass Drone notes.\n'.repeat(105) + 'x'.repeat(5)).slice(0, 2000);
  assert.equal(lines.length, 2000);
  assert.equal(accepts(vMon(fullMonster({ description: lines }))).description, lines.trim());
  refuses(vMon(fullMonster({ description: 'd'.repeat(2001) })), 'description', 'length');
  refuses(vMon(fullMonster({ description: 'x'.repeat(1 << 20) })), 'description', 'length');
});

test('Q1-AC1 validateMonster refuses a description that is not a string (type)', () => {
  for (const bad of [5, 0, true, false, ['Rattles'], { text: 'Rattles' }])
    refuses(vMon(fullMonster({ description: bad })), 'description', 'type');
});

test('Q1-AC1 a description with markup is kept exactly as typed', () => {
  assert.equal(accepts(vMon(fullMonster({ description: DESC_MARKUP }))).description, DESC_MARKUP);
});

test('Q1-AC1 description is a monster key only: unknown keys are still refused beside it', () => {
  refuses(vMon(fullMonster({ description: DESC, colour: 'red' })), 'colour', 'unknown');
  refuses(vMon(fullMonster({ notes: DESC })), 'notes', 'unknown');
});

test('Q1-AC2 atFloor(monster, floor).description is the record description at every Floor', () => {
  const at = fn('atFloor');
  const m = monster({ description: DESC });
  const before = clone(m);
  for (const floor of [1, 2, 99, 0]) assert.equal(at(m, floor).description, DESC, `Floor ${floor}`);
  assert.deepEqual(m, before, 'the record is not changed');
  assert.equal(at(monster({ description: DESC_MARKUP }), 1).description, DESC_MARKUP, 'markup as typed');
});

test('Q1-AC2 atFloor gives description "" when the record has none or it is not a string', () => {
  const at = fn('atFloor');
  assert.equal(at(monster(), 1).description, '', 'a validated monster without one');
  const raw = fullMonster();
  assert.equal(at(raw, 2).description, '', 'a raw record with no description key');
  for (const bad of [5, null, true, ['Rattles'], { text: 'Rattles' }])
    assert.equal(at(fullMonster({ description: bad }), 1).description, '', `description ${JSON.stringify(bad)}`);
  for (const junk of [null, undefined, 7, 'Brass Drone', []])
    assert.equal(at(junk, 1).description, '', `atFloor(${JSON.stringify(junk)})`);
});

test('Q1-AC3 a monster share code carries the description and decode round-trips it', () => {
  for (const d of [DESC, DESC_MARKUP, 'One line.']) {
    const rec = monster({ description: d });
    const code = fn('encode')('monster', rec);
    assert.equal(typeof code, 'string', 'a code is made');
    assert.ok(code.startsWith('DMN1.'));
    const json = JSON.parse(Buffer.from(code.slice(5), 'base64url').toString('utf8'));
    assert.equal(json.description, d, 'the code JSON holds the description');
    const back = fn('decode')(code);
    assert.equal(back.ok, true, JSON.stringify(back).slice(0, 300));
    assert.equal(back.value.description, d);
    assert.deepEqual(clone(back.value), clone(rec), 'the whole record round-trips');
  }
});

test('Q1-AC3 an old code without description decodes with description ""; a bad description is refused', () => {
  const old = fn('decode')(`DMN1.${b64({ name: 'Brass Drone', kind: 'mob' })}`);
  assert.equal(old.ok, true);
  assert.equal(old.value.description, '');
  const bad = fn('decode')(`DMN1.${b64({ name: 'Brass Drone', kind: 'mob', description: 42 })}`);
  assert.deepEqual(clone(bad), { ok: false, code: 'invalid' });
  const long = fn('decode')(`DMN1.${b64({ name: 'Brass Drone', kind: 'mob', description: 'd'.repeat(2001) })}`);
  assert.deepEqual(clone(long), { ok: false, code: 'invalid' });
});

test('Q1-AC3 a monster whose code would pass 8 KiB has no code (encode gives null)', () => {
  const rec = monster({ description: '€'.repeat(2000) });
  assert.equal(rec.description.length, 2000, 'the record itself is valid');
  assert.equal(fn('encode')('monster', rec), null);
  const ok = monster({ description: 'd'.repeat(2000) });
  const code = fn('encode')('monster', ok);
  assert.ok(
    typeof code === 'string' && code.length <= 8192,
    `a 2,000-character ASCII description fits: ${code?.length}`,
  );
  assert.equal(fn('decode')(code).value.description, ok.description);
});
