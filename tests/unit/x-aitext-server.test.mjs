// SPEC Workstream X, X1-AC6: the server's item and monster checks accept `aiText` wherever they accept an item or a
// monster record: src/worker/schema.js parseOp (itemAdd, lootRoll, fightStart, mobAdd) and the party ops that
// validate the records with DCCLibrary (DCCActions.applyOp: itemAdd by record and by DIT1. code, lootRoll, fightStart,
// mobAdd), plus DCCPlay.sanitize of a crawler record whose kit holds such an item (import, party state).
// Written from docs/SPEC.md "Workstream X" before the code, in the style of tests/unit/kit-schema.test.mjs and
// tests/unit/m2-schema.test.mjs. Every record is invented.
// Reading X6-R1: the schema already passes records through as plain objects of at most 16 KiB (spec K, M), so its
//   tests here may pass before the workstream; the reducer tests fail until DCCLibrary accepts aiText.
// Run: node --test tests/unit/x-aitext-server.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { newOpId, workerModule } from '../support/f3-readings.mjs';
import {
  P,
  L,
  DANA,
  mk,
  party,
  clone,
  apply,
  cop,
  fop,
  startOp,
  mobOf,
  TEST_MOB,
  constRng,
} from '../support/combat-fixtures.mjs';

const mod = await load(workerModule('schema.js'), import.meta.url);
const parseOp = (o) => need(mod, 'parseOp', 'src/worker/schema.js')(o);
const ok = (out, what) => {
  assert.ok(out && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, true, `${what}: should be accepted, got ${JSON.stringify(out).slice(0, 200)}`);
};

const SAYS = 'The system notes you picked this up. The system is not impressed.';
const ITEM = { v: 1, name: 'Grout Trowel', kind: 'gear', tier: 'bronze', aiText: SAYS };
const MONSTER = { ...clone(TEST_MOB), aiText: 'It looks back at you. It has done this before.' };
const TABLE = {
  v: 1,
  name: 'Grout Bucket',
  tier: 'bronze',
  entries: [
    { text: 'Grout Trowel', weight: 1, itemId: 'i_trowel', aiText: 'A trowel. For troweling.' },
    { text: 'A damp rag', weight: 1, aiText: 'It is damp. It is a rag.' },
  ],
};
const ccop = (type, fields) => ({ opId: newOpId(type.slice(0, 6)), type, cid: 'c1', base: 3, ...fields });
const pop = (type, fields) => ({ opId: newOpId(type.slice(0, 6)), type, ...fields });

// ================================================================ worker schema
test('X1-AC6 schema: parseOp accepts itemAdd with an item carrying aiText', () => {
  assert.ok(mod.mod, `cannot load src/worker/schema.js: ${mod.error && mod.error.message}`);
  ok(parseOp(ccop('itemAdd', { item: ITEM })), 'itemAdd');
  ok(parseOp(ccop('itemAdd', { item: ITEM, qty: 2, note: 'From a box' })), 'itemAdd with qty');
});

test('X1-AC6 schema: parseOp accepts lootRoll with entry aiText and items carrying aiText', () => {
  ok(parseOp(ccop('lootRoll', { table: TABLE })), 'lootRoll');
  ok(parseOp(ccop('lootRoll', { table: TABLE, items: [{ id: 'i_trowel', ...ITEM }] })), 'lootRoll with items');
});

test('X1-AC6 schema: parseOp accepts fightStart and mobAdd with a monster carrying aiText', () => {
  ok(
    parseOp(pop('fightStart', { name: 'Grout Fight', floor: 1, entries: [{ monster: MONSTER, count: 2 }] })),
    'fightStart',
  );
  ok(parseOp(pop('mobAdd', { monster: MONSTER, count: 1 })), 'mobAdd');
});

// ================================================================ party ops (DCCActions.applyOp)
const withKit = () => {
  const r = mk('dana');
  r.kit = { items: [], spells: [], gold: 0, junk: 0 };
  return party([P.sanitize(r), mk('marcus')]);
};
const entryOf = (st, id) => st.crawlers.find((c) => c.rec.id === DANA).rec.kit.items.find((e) => e.id === id);

test('X1-AC6 itemAdd: an item record with aiText is added and keeps it', () => {
  const st = withKit();
  const out = apply(st, cop(st, 'itemAdd', DANA, { item: clone(ITEM) }));
  const e = entryOf(out.state, out.result.itemId);
  assert.ok(e, 'the new kit entry');
  assert.equal(e.item.aiText, SAYS);
});

test('X1-AC6 itemAdd: a DIT1. code carrying aiText is added and keeps it', () => {
  const code = L.encode('item', ITEM);
  assert.ok(code, 'DCCLibrary.encode makes a code for an item with aiText');
  const st = withKit();
  const out = apply(st, cop(st, 'itemAdd', DANA, { code }));
  assert.equal(entryOf(out.state, out.result.itemId).item.aiText, SAYS);
});

test('X1-AC6 lootRoll: a table with entry aiText and items with aiText is rolled', () => {
  const st = withKit();
  const out = apply(
    st,
    cop(st, 'lootRoll', DANA, { table: clone(TABLE), items: [{ id: 'i_trowel', ...clone(ITEM) }] }),
    {
      rng: constRng(0.1),
    },
  );
  const e = entryOf(out.state, out.result.itemId);
  assert.equal(e.item.name, 'Grout Trowel');
  assert.equal(e.item.aiText, SAYS, 'the item keeps its own aiText');
});

test('X1-AC6 fightStart and mobAdd: monsters with aiText are taken and the mobs carry it', () => {
  let st = apply(party(), startOp({ entries: [{ monster: clone(MONSTER), count: 1 }] })).state;
  assert.equal(mobOf(st, 'A').aiText, MONSTER.aiText);
  st = apply(st, fop('mobAdd', { monster: clone(MONSTER), count: 1 })).state;
  assert.equal(mobOf(st, 'B').aiText, MONSTER.aiText);
});

test('X1-AC6 DCCPlay.sanitize (strict) keeps a kit item aiText', () => {
  const r = mk('dana');
  const item = L.validateItem(clone(ITEM));
  assert.equal(item.ok, true, 'the item validates');
  r.kit = { items: [{ id: 'kaitext1', item: item.value, qty: 1, at: 'pack', note: '' }], spells: [], gold: 0, junk: 0 };
  const clean = P.sanitize(r);
  assert.equal(clean.kit.items.length, 1, 'the entry is kept');
  assert.equal(clean.kit.items[0].item.aiText, SAYS);
});
