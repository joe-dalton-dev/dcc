// SPEC K1-AC7 (parseOp part): src/worker/schema.js accepts each K op shape from the K op table and refuses unknown
// keys, wrong types and item or loot-table records over 16 KiB of JSON. Records are only checked here as plain
// objects of at most 16 KiB (the reducer validates them with DCCLibrary), so a record the library would refuse may
// still pass parseOp. Crawler K ops carry opId, type, cid and base; levelUp is a party op (no cid, no base).
// Reading: a record over 16 KiB is refused `invalid` or `too_big` (either code is accepted here).
// Reading: itemId and `to` follow the existing crawler/log id shape ([A-Za-z0-9_-], 1..64), so 'k1' is well formed;
//   the reducer checks they exist.
// Reading: `n` is checked against 1..15 here (quest and other 1..15; the boss 1..6 limit is the reducer's).
// Every test name starts with its AC id. Run: node --test tests/unit/kit-schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { newOpId, opFrame, workerModule } from '../support/f3-readings.mjs';

const mod = await load(workerModule('schema.js'), import.meta.url);
const fn = (name) => need(mod, name, 'src/worker/schema.js');
const parseOp = (o) => fn('parseOp')(o);
const parseMsg = (t) => fn('parseClientMessage')(t);
const KiB = 1024;

function ok(out, what) {
  assert.ok(out && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, true, `${what}: should be accepted, got ${JSON.stringify(out).slice(0, 200)}`);
}
function bad(out, what, codes = ['invalid']) {
  assert.ok(out && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, false, `${what}: should be refused`);
  assert.ok(codes.includes(out.code), `${what}: code ${out.code}, expected ${codes.join(' or ')}`);
}

const ITEM = { v: 1, name: 'Tin Visor', kind: 'armour', tier: 'silver', slot: 'head', dr: 1 };
const TABLE = {
  v: 1,
  name: 'Junk Drawer',
  tier: 'silver',
  entries: [
    { text: 'A bent fork', weight: 1 },
    { text: 'Tin Visor', weight: 3, itemId: 'i_visor' },
  ],
};
const CODE = 'DIT1.eyJuYW1lIjoiQnJhc3MgTGFkbGUiLCJraW5kIjoiZ2VhciIsInRpZXIiOiJicm9uemUifQ';

// Each K op: a minimal and a full valid field set
const SHAPES = {
  itemAdd: [{ item: ITEM }, { item: ITEM, qty: 999, note: 'From the vending room' }, { code: CODE, qty: 1 }],
  itemEdit: [{ itemId: 'k1' }, { itemId: 'k1', qty: 3, note: 'Polished' }],
  itemRemove: [{ itemId: 'k1' }, { itemId: 'k1', qty: 2 }],
  itemGive: [
    { itemId: 'k1', to: 'c2' },
    { itemId: 'k1', to: 'c2', qty: 1 },
  ],
  equip: [
    { itemId: 'k1', slot: 'head' },
    { itemId: 'k1', slot: 'held2' },
    { itemId: 'k1', slot: 'eyes' },
    { itemId: 'k1', slot: 'back' },
  ],
  stow: [
    { itemId: 'k1', to: 'pack' },
    { itemId: 'k1', to: 'hot' },
  ],
  hotSpell: [
    { name: 'Heal', on: true },
    { name: 'Fire Fingers', on: false },
  ],
  itemUse: [{ itemId: 'k1' }],
  wealth: [
    { field: 'gold', delta: 5 },
    { field: 'junk', delta: -999999999 },
    { field: 'gold', delta: 999999999 },
  ],
  advance: [
    { when: 'session' },
    { when: 'session', learn: 'Swimming', typed: { Survival: 20, Climbing: 1 } },
    { when: 'floor' },
  ],
  lootRoll: [{ table: TABLE }, { table: TABLE, items: [{ id: 'i_visor', ...ITEM }] }],
};
const LEVEL_SHAPES = [
  { cids: ['c1'], reason: 'hours' },
  { cids: ['c1', 'c2'], reason: 'quest', n: 15 },
  { cids: ['c1'], reason: 'boss', n: 6 },
  { cids: ['c1'], reason: 'kill', adjust: -15 },
  { cids: ['c1'], reason: 'kill', adjust: 15 },
  { cids: ['c1'], reason: 'grind', d2: true },
  { cids: ['c1'], reason: 'other', n: 1 },
  { cids: Array.from({ length: 12 }, (_, i) => `c${i}`), reason: 'hours' },
];
const cop = (type, fields) => ({ opId: newOpId(type.slice(0, 6)), type, cid: 'c1', base: 3, ...fields });
const lvl = (fields) => ({ opId: newOpId('lvl'), type: 'levelUp', ...fields });

test('K1-AC7 schema.js loads', () => {
  assert.ok(mod.mod, `cannot load src/worker/schema.js: ${mod.error && mod.error.message}`);
});

for (const [type, shapes] of Object.entries(SHAPES)) {
  test(`K1-AC7 parseOp accepts each ${type} shape`, () => {
    shapes.forEach((f, i) => ok(parseOp(cop(type, f)), `${type} shape ${i}`));
  });
  test(`K1-AC7 parseOp refuses ${type} with an unknown key, or without cid or base`, () => {
    const o = cop(type, shapes[0]);
    bad(parseOp({ ...o, extra: 1 }), `${type} + extra`);
    bad(parseOp({ ...o, total: 12 }), `${type} + total`);
    const { cid, ...noCid } = o;
    bad(parseOp(noCid), `${type} without cid (${cid})`);
    const { base, ...noBase } = o;
    bad(parseOp(noBase), `${type} without base (${base})`);
    bad(parseOp({ ...o, base: '3' }), `${type} base as a string`);
  });
}

test('K1-AC7 parseOp accepts each levelUp shape (a party op: no cid, no base)', () => {
  LEVEL_SHAPES.forEach((f, i) => ok(parseOp(lvl(f)), `levelUp shape ${i}`));
});

test('K1-AC7 parseOp refuses wrong types and out-of-range values in the K ops', () => {
  const cases = [
    ['itemAdd', { item: 'Tin Visor' }],
    ['itemAdd', { item: [ITEM] }],
    ['itemAdd', { item: null }],
    ['itemAdd', { code: 42 }],
    ['itemAdd', { item: ITEM, qty: 0 }],
    ['itemAdd', { item: ITEM, qty: 1000 }],
    ['itemAdd', { item: ITEM, qty: 1.5 }],
    ['itemAdd', { item: ITEM, qty: '2' }],
    ['itemAdd', { item: ITEM, note: 7 }],
    ['itemEdit', { itemId: 5 }],
    ['itemEdit', { itemId: 'k1', qty: 0 }],
    ['itemEdit', { itemId: 'k1', note: false }],
    ['itemRemove', {}],
    ['itemRemove', { itemId: 'k1', qty: -1 }],
    ['itemGive', { itemId: 'k1' }],
    ['itemGive', { itemId: 'k1', to: 7 }],
    ['itemGive', { itemId: 'k1', to: 'c 2' }],
    ['equip', { itemId: 'k1' }],
    ['equip', { itemId: 'k1', slot: 5 }],
    ['stow', { itemId: 'k1', to: 'head' }],
    ['stow', { itemId: 'k1' }],
    ['hotSpell', { name: 'Heal' }],
    ['hotSpell', { name: 'Heal', on: 'yes' }],
    ['hotSpell', { name: 5, on: true }],
    ['itemUse', { itemId: ['k1'] }],
    ['wealth', { field: 'silver', delta: 1 }],
    ['wealth', { field: 'gold', delta: 1.5 }],
    ['wealth', { field: 'gold', delta: '5' }],
    ['wealth', { field: 'gold', delta: 1000000000 }],
    ['wealth', { field: 'junk', delta: -1000000000 }],
    ['wealth', { field: 'gold' }],
    ['advance', { when: 'nap' }],
    ['advance', {}],
    ['advance', { when: 'session', learn: 5 }],
    ['advance', { when: 'session', typed: { Survival: 0 } }],
    ['advance', { when: 'session', typed: { Survival: 21 } }],
    ['advance', { when: 'session', typed: { Survival: '5' } }],
    ['advance', { when: 'session', typed: { Survival: 2.5 } }],
    ['advance', { when: 'session', typed: [5] }],
    ['lootRoll', {}],
    ['lootRoll', { table: 'Junk Drawer' }],
    ['lootRoll', { table: [TABLE] }],
    ['lootRoll', { table: TABLE, items: ITEM }],
    ['lootRoll', { table: TABLE, items: ['Tin Visor'] }],
    ['lootRoll', { table: TABLE, items: Array.from({ length: 51 }, () => ITEM) }],
  ];
  for (const [type, f] of cases) bad(parseOp(cop(type, f)), `${type} ${JSON.stringify(f).slice(0, 80)}`);
});

test('K1-AC7 parseOp refuses bad levelUp shapes', () => {
  const cases = [
    { cids: [], reason: 'hours' },
    { cids: Array.from({ length: 13 }, (_, i) => `c${i}`), reason: 'hours' },
    { cids: 'c1', reason: 'hours' },
    { cids: [5], reason: 'hours' },
    { cids: ['c1'], reason: 'nap' },
    { cids: ['c1'] },
    { cids: ['c1'], reason: 'quest', n: 0 },
    { cids: ['c1'], reason: 'quest', n: 16 },
    { cids: ['c1'], reason: 'quest', n: 1.5 },
    { cids: ['c1'], reason: 'kill', adjust: 16 },
    { cids: ['c1'], reason: 'kill', adjust: -16 },
    { cids: ['c1'], reason: 'grind', d2: 'yes' },
    { cids: ['c1'], reason: 'hours', extra: 1 },
    { cids: ['c1'], reason: 'hours', cid: 'c1', base: 3 },
    { cids: ['c1'], reason: 'hours', levels: 5 },
  ];
  for (const f of cases) bad(parseOp(lvl(f)), `levelUp ${JSON.stringify(f).slice(0, 80)}`);
});

test('K1-AC7 parseOp refuses item and loot-table records over 16 KiB; just under is accepted', () => {
  const big = (n) => ({ ...ITEM, description: 'x'.repeat(n) });
  ok(parseOp(cop('itemAdd', { item: big(15 * KiB) })), 'an item of about 15 KiB');
  bad(parseOp(cop('itemAdd', { item: big(17 * KiB) })), 'an item over 16 KiB', ['invalid', 'too_big']);
  const bigTable = (n) => ({
    ...TABLE,
    entries: Array.from({ length: n }, (_, i) => ({ text: `Entry ${i} ` + 'y'.repeat(300), weight: 1 })),
  });
  ok(parseOp(cop('lootRoll', { table: bigTable(45) })), 'a table of about 14 KiB');
  bad(parseOp(cop('lootRoll', { table: bigTable(56) })), 'a table over 16 KiB', ['invalid', 'too_big']);
  bad(parseOp(cop('lootRoll', { table: TABLE, items: [big(17 * KiB)] })), 'a library item over 16 KiB', [
    'invalid',
    'too_big',
  ]);
});

test('K1-AC7 parseOp refuses a __proto__ key inside a record (through the frame parser)', () => {
  const text = JSON.stringify(opFrame(cop('itemAdd', { item: ITEM }))).replace(
    '"name":"Tin Visor"',
    '"__proto__":{"x":1},"name":"Tin Visor"',
  );
  assert.ok(text.includes('__proto__'));
  bad(parseMsg(text), 'item with __proto__');
});

test('K1-AC7 parseClientMessage accepts a K op frame and a levelUp frame', () => {
  ok(parseMsg(JSON.stringify(opFrame(cop('equip', { itemId: 'k1', slot: 'head' })))), 'equip frame');
  ok(parseMsg(JSON.stringify(opFrame(lvl({ cids: ['c1'], reason: 'kill', adjust: 2 })))), 'levelUp frame');
  ok(parseMsg(JSON.stringify(opFrame(cop('lootRoll', { table: TABLE })))), 'lootRoll frame');
});

test('K1-AC7 parseOp still refuses an op that carries dice values for an app roll', () => {
  bad(parseOp(cop('advance', { when: 'session', rolls: [{ n: 'Survival', roll: 20 }] })), 'advance with rolls');
  bad(parseOp(lvl({ cids: ['c1'], reason: 'kill', roll: 6 })), 'levelUp with a roll');
  bad(parseOp(cop('lootRoll', { table: TABLE, pick: 1 })), 'lootRoll with a pick');
});
