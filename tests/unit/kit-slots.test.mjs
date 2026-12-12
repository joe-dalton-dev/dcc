// SPEC K3 "Equipment slots: the paper doll", rules side: K3-AC1 (the exact slot lists, one cape, the K1 rules for the
// new slots) and K3-AC2 (a typed item may name its slot). Also the Worker op schema for the new slot ids.
// Item, crawler and note texts are invented for the tests. Dice are fixed (no random source is read).
// Reading: a refused op throws Error(code) from DCCActions.applyOp, as in kit.test.mjs.
// Reading: the "note" for an extra cape is a non-empty entry in loadStored(...).notes.
// Run: node --test tests/unit/kit-slots.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { load, need } from '../support/worker-fixtures.mjs';
import { newOpId, workerModule } from '../support/f3-readings.mjs';

const require = createRequire(import.meta.url);
const K = require('../../src/rules/kit.js');
const L = require('../../src/library/library.js');
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
const A = require('../../src/rules/actions.js');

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
const NEW_SINGLE = ['arms', 'back'];
const NEW_ACCESSORY = ['eyes', 'ears', 'cape', 'wrist', 'nipple', 'piercing', 'knees', 'tail'];
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const DANA = 'cdana';
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const clone = (o) => JSON.parse(JSON.stringify(o));
const emptyKit = () => ({ items: [], spells: [], gold: 0, junk: 0 });
const kindFor = (slot) => (ACCESSORY.includes(slot) ? 'accessory' : slot.startsWith('held') ? 'weapon' : 'armour');
const typed = (name, slot) => ({ v: 1, name, kind: kindFor(slot), tier: 'bronze', slot });
const norm = (it) => {
  const v = L.validateItem(it);
  assert.ok(v.ok, `fixture ${it.name} must be valid: ${JSON.stringify(v.errors)}`);
  return v.value;
};
let seq = 0;
const ent = (it, at = 'pack') => ({ id: `kslot${++seq}`, item: norm(it), qty: 1, at, note: '' });

function dana(entries = []) {
  const r = P.fromCode(S.codes()[0], { now: NOW, id: DANA });
  r.kit = { ...emptyKit(), items: entries };
  return P.sanitize(r);
}
const party = (entries) => A.newState([dana(entries)], NOW);
const find = (st) => st.crawlers.find((c) => c.rec.id === DANA);
const cop = (st, type, fields) => ({ opId: `kop-s${++seq}-test`, type, cid: DANA, base: find(st).ver, ...fields });
const ctx = () => ({ rng: () => 0.5, now: () => NOW, actor: GM });
const run = (st, type, fields) => A.applyOp(st, cop(st, type, fields), ctx());
const refuse = (st, type, fields, code) => {
  const before = clone(st);
  assert.throws(
    () => A.applyOp(st, cop(st, type, fields), ctx()),
    (e) => e instanceof Error && e.message === code,
    `${type} ${JSON.stringify(fields)} should be refused: ${code}`,
  );
  assert.deepEqual(st, before, 'a refused op leaves the state unchanged');
};
const items = (st) => find(st).rec.kit.items;
const at = (st, id) => items(st).find((e) => e.id === id).at;

// ---------------------------------------------------------------- K3-AC1 the lists
test('K3-AC1 DCCKit.SINGLE_SLOTS and ACCESSORY_SLOTS are exactly the K3 lists, in order', () => {
  assert.deepEqual(K.SINGLE_SLOTS, SINGLE);
  assert.deepEqual(K.ACCESSORY_SLOTS, ACCESSORY);
});

test('K3-AC1 every old slot id stays in the lists', () => {
  for (const s of ['head', 'torso', 'hands', 'held1', 'held2', 'legs', 'feet'])
    assert.ok(K.SINGLE_SLOTS.includes(s), s);
  for (const s of ['face', 'neck', 'waist', 'ring', 'other']) assert.ok(K.ACCESSORY_SLOTS.includes(s), s);
});

test('K3-AC1 DCCLibrary.SLOTS is none first, then the same ids', () => {
  assert.equal(L.SLOTS[0], 'none');
  assert.deepEqual(
    L.SLOTS.slice(1),
    [...SINGLE, ...ACCESSORY].filter((s, i, a) => a.indexOf(s) === i),
  );
  assert.deepEqual([...L.SLOTS.slice(1)].sort(), [...SINGLE, ...ACCESSORY].sort());
  assert.equal(new Set(L.SLOTS).size, L.SLOTS.length, 'no duplicates');
});

test('K3-AC1 validateItem accepts every slot id and refuses an unknown one', () => {
  for (const s of [...SINGLE, ...ACCESSORY, 'none']) assert.ok(L.validateItem(typed('Plain Thing', s)).ok, s);
  assert.equal(L.validateItem({ ...typed('Plain Thing', 'head'), slot: 'shoulder' }).ok, false);
});

test('K3-AC1 the second cape slot id is cap-able: `cap` is the refusal code, not a slot named cap', () => {
  assert.ok(!K.ACCESSORY_SLOTS.includes('cap') && !K.SINGLE_SLOTS.includes('cap'));
});

// ---------------------------------------------------------------- K3-AC1 K1 rules for the new slots
for (const slot of [...NEW_SINGLE, ...NEW_ACCESSORY]) {
  test(`K3-AC1 an item with slot ${slot} equips into ${slot} and only there`, () => {
    const it = ent(typed('Test Piece', slot));
    const st = party([it]);
    const out = run(st, 'equip', { itemId: it.id, slot });
    assert.equal(at(out.state, it.id), slot);
    const others = [...SINGLE, ...ACCESSORY].filter((s) => s !== slot && !(s.startsWith('held') && false));
    for (const o of others) refuse(st, 'equip', { itemId: it.id, slot: o }, 'invalid');
    const off = run(out.state, 'stow', { itemId: it.id, to: 'pack' });
    assert.equal(at(off.state, it.id), 'pack');
  });
}

for (const slot of NEW_SINGLE) {
  test(`K3-AC1 a full ${slot} slot sends its old item to the pack`, () => {
    const a = ent(typed('First Piece', slot));
    const b = ent(typed('Second Piece', slot));
    let st = party([a, b]);
    st = run(st, 'equip', { itemId: a.id, slot }).state;
    st = run(st, 'equip', { itemId: b.id, slot }).state;
    assert.equal(at(st, a.id), 'pack');
    assert.equal(at(st, b.id), slot);
    assert.equal(items(st).filter((e) => e.at === slot).length, 1);
  });
}

test('K3-AC1 a second cape is refused with cap; stowing the first makes room', () => {
  const a = ent(typed('Plain Cape', 'cape'));
  const b = ent(typed('Spare Cape', 'cape'));
  let st = party([a, b]);
  st = run(st, 'equip', { itemId: a.id, slot: 'cape' }).state;
  refuse(st, 'equip', { itemId: b.id, slot: 'cape' }, 'cap');
  st = run(st, 'stow', { itemId: a.id, to: 'pack' }).state;
  st = run(st, 'equip', { itemId: b.id, slot: 'cape' }).state;
  assert.equal(at(st, b.id), 'cape');
});

test('K3-AC1 a cape and a belt together are fine (one of each)', () => {
  const c = ent(typed('Plain Cape', 'cape'));
  const w = ent(typed('Rope Belt', 'waist'));
  let st = party([c, w]);
  st = run(st, 'equip', { itemId: c.id, slot: 'cape' }).state;
  st = run(st, 'equip', { itemId: w.id, slot: 'waist' }).state;
  assert.equal(at(st, c.id), 'cape');
  assert.equal(at(st, w.id), 'waist');
});

test('K3-AC1 the 10-accessory cap counts the new accessory slots', () => {
  const slots = ['eyes', 'ears', 'cape', 'wrist', 'nipple', 'piercing', 'knees', 'tail', 'neck', 'ring'];
  const worn = slots.map((s) => ent(typed(`Worn ${s}`, s)));
  const extra = ent(typed('Eleventh Ring', 'ring'));
  let st = party([...worn, extra]);
  for (const w of worn) st = run(st, 'equip', { itemId: w.id, slot: w.item.slot }).state;
  assert.equal(items(st).filter((e) => ACCESSORY.includes(e.at)).length, 10);
  refuse(st, 'equip', { itemId: extra.id, slot: 'ring' }, 'cap');
});

test('K3-AC1 sanitizeKit (load) moves an extra cape to the pack with a note', () => {
  const r = dana();
  r.kit.items = [ent(typed('Plain Cape', 'cape'), 'cape'), ent(typed('Spare Cape', 'cape'), 'cape')];
  assert.throws(() => P.sanitize(clone(r)), /bad/, 'strict refuses two capes');
  const out = P.loadStored(clone(r));
  assert.ok(out.notes.length > 0, 'a note says what happened');
  assert.equal(out.rec.kit.items.filter((e) => e.at === 'cape').length, 1);
  assert.equal(out.rec.kit.items.filter((e) => e.at === 'pack').length, 1, 'the extra cape is in the pack');
  assert.equal(out.rec.kit.items.length, 2, 'nothing is lost');
  assert.doesNotThrow(() => P.sanitize(out.rec));
});

test('K3-AC1 sanitizeKit: two items in a new single slot is refused strictly; load keeps one and packs the other', () => {
  for (const slot of NEW_SINGLE) {
    const r = dana();
    r.kit.items = [ent(typed('First Piece', slot), slot), ent(typed('Second Piece', slot), slot)];
    assert.throws(() => P.sanitize(clone(r)), /bad/, slot);
    const out = P.loadStored(clone(r));
    assert.equal(out.rec.kit.items.filter((e) => e.at === slot).length, 1, slot);
    assert.equal(out.rec.kit.items.length, 2, slot);
  }
});

test('K3-AC1 sanitizeKit: 11 accessories over the new slots are trimmed to 10 with a note', () => {
  const r = dana();
  const slots = ['eyes', 'ears', 'wrist', 'nipple', 'piercing', 'knees', 'tail', 'neck', 'ring', 'ring', 'ring'];
  r.kit.items = slots.map((s, i) => ent(typed(`Worn ${i}`, s), s));
  assert.throws(() => P.sanitize(clone(r)), /bad/);
  const out = P.loadStored(clone(r));
  assert.ok(out.notes.length > 0);
  assert.ok(out.rec.kit.items.filter((e) => ACCESSORY.includes(e.at)).length <= 10);
  assert.equal(out.rec.kit.items.length, 11, 'the extra goes to the pack, not away');
});

test('K3-AC1 a record with the old slot ids only still loads and passes strict sanitize', () => {
  const r = dana();
  r.kit.items = [ent(typed('Plain Cap', 'head'), 'head'), ent(typed('Tin Ring', 'ring'), 'ring')];
  assert.doesNotThrow(() => P.sanitize(clone(r)));
});

// ---------------------------------------------------------------- K3-AC2 typed item with a slot
for (const slot of [...SINGLE, ...ACCESSORY]) {
  test(`K3-AC2 itemAdd with a typed item naming slot ${slot} keeps it, then equip into ${slot} works`, () => {
    const st = party([]);
    const out = run(st, 'itemAdd', { item: typed('Typed Thing', slot) });
    const id = out.result.itemId;
    const e = items(out.state).find((x) => x.id === id);
    assert.equal(e.item.slot, slot);
    assert.equal(e.item.tier, 'bronze');
    assert.equal(e.at, 'pack');
    const worn = run(out.state, 'equip', { itemId: id, slot });
    assert.equal(at(worn.state, id), slot);
  });
}

test('K3-AC2 a typed item has no numbers (no dr, benefits or weapon die)', () => {
  const out = run(party([]), 'itemAdd', { item: typed('Typed Sunglasses', 'eyes') });
  const it = items(out.state)[0].item;
  assert.ok(!it.dr && !it.die && !(it.benefits && it.benefits.length), JSON.stringify(it));
});

// ---------------------------------------------------------------- Worker schema (K3-AC1: the slot enum)
const mod = await load(workerModule('schema.js'), import.meta.url);
const parseOp = (o) => need(mod, 'parseOp', 'src/worker/schema.js')(o);
const wop = (type, fields) => ({ opId: newOpId(type.slice(0, 6)), type, cid: 'c1', base: 3, ...fields });

for (const slot of [...SINGLE, ...ACCESSORY]) {
  test(`K3-AC1 parseOp accepts equip into ${slot}`, () => {
    const out = parseOp(wop('equip', { itemId: 'k1', slot }));
    assert.equal(out.ok, true, JSON.stringify(out));
  });
}

test('K3-AC1 parseOp refuses equip into an unknown slot (none, pack, hot and shoulder included)', () => {
  for (const slot of ['shoulder', 'none', 'pack', 'hot', '', 'HEAD', 'cap']) {
    const out = parseOp(wop('equip', { itemId: 'k1', slot }));
    assert.equal(out.ok, false, `slot "${slot}" should be refused`);
  }
});

test('K3-AC2 parseOp accepts itemAdd of a typed item that names each slot', () => {
  for (const slot of [...SINGLE, ...ACCESSORY]) {
    const out = parseOp(wop('itemAdd', { item: typed('Typed Thing', slot) }));
    assert.equal(out.ok, true, `${slot}: ${JSON.stringify(out)}`);
  }
});
