// SPEC Workstream ZD, ZD17 ("What you walked in with becomes Gear", GM 14 Dec 2026): DCCPlay.fromCode fills kit.items
// from the builder code's Combat pick (cb), Clothing (cl), Pocket items (pk) and Odd item (od). Written from docs/SPEC.md
// ZD17-AC1..AC4 and the rules modules as they were before the ZD17 build (commit a781879); nothing here reads the ZD17
// build. AC5 (the Gear tab after Bring) is in tests/e2e/table/test_zd_table.py. Every test name starts with its AC id.
//
// Codes are the golden crawlers' drafts (tests/golden/builder_golden.json) with cb, cl, pk and od set, made with
// DCCRules.encode. Names and texts are invented. No dice, no network.
//
// Readings (where the spec leaves a detail open):
//   ZD17-R1 the items are kit entries in the existing shape { id, item, qty, at, note } (DCCKit.sanitizeKit), with
//     `item` a DCCLibrary.validateItem record; the item's `slot` is not pinned (only that the weapon may sit in held1).
//   ZD17-R2 "no effects": item.benefits is [] and the item has no `use`; on the weapon item no `weapon` block changes the
//     sheet, checked as rec.attacks being what fromCode gave before ZD17 ({} for a book weapon, { die: '', stat: '' }
//     for an own weapon skill).
//   ZD17-R3 a name cut: when the text has a space before character 60, the name is the text up to the last such space
//     (trailing spaces dropped) plus "…"; the tests use texts whose last space before 60 is well clear of 59/60, so
//     whether the "…" counts toward 60 is not pinned beyond name.length <= 60. With no space: length <= 60, ends "…".
//   ZD17-R4 the note of a cut text is the whole text when it fits the 120-character note limit; a longer text gives a
//     note of at most 120 characters that starts with the text's first 100 (how it is cut is not pinned).
//   ZD17-R5 an uncut text has note '' (sanitize's default; AC3 needs the entry to pass sanitize unchanged).
//   ZD17-R6 the board's Paste character codes (DCCActions import with a DCC5 code) is a new record from a code, so it
//     gets the items (AC1); a DCT1 export code is "an import of an existing record" and adds nothing (AC4).
// Run: node --test tests/unit/zd17-starting-gear.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../../src/rules/rules.js');
const P = require('../../src/rules/play.js');
const L = require('../../src/library/library.js');
const A = require('../../src/rules/actions.js');
const GOLDEN = require('../golden/builder_golden.json').crawlers;

const NOW_MS = Date.UTC(2026, 11, 14, 20, 0, 0);
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const ID = /^k[a-z0-9-]{1,30}$/;
const NOTE_LIMIT = 120;
const clone = (o) => JSON.parse(JSON.stringify(o));

function draft(gid, patch = {}) {
  const d = clone(GOLDEN.find((c) => c.id === gid).draft);
  return Object.assign(d, patch);
}
const code = (gid, patch) => R.encode(draft(gid, patch));
const make = (gid, patch, id = 'czd17test01') => P.fromCode(code(gid, patch), { now: NOW_MS, id });
const items = (rec) => (rec.kit && rec.kit.items) || [];
function nth(rec, i) {
  const e = items(rec)[i];
  assert.ok(e && e.item, `kit.items[${i}] is there (kit: ${JSON.stringify(rec.kit)})`);
  return e;
}
const names = (rec) => items(rec).map((e) => e.item && e.item.name);
const NONE = { cl: '', pk: '', od: '' };
const WARHAMMER = { k: 'weapon', n: 'Warhammer', st: 'STR' };

// ---------------------------------------------------------------- AC1 the weapon
test('ZD17-AC1 a weapon Combat pick adds one weapon item, bronze, held in Hand 1 (held1)', () => {
  const rec = make(1, { cb: WARHAMMER, ...NONE });
  assert.equal(items(rec).length, 1, JSON.stringify(rec.kit));
  const e = nth(rec, 0);
  assert.equal(e.item.name, 'Warhammer');
  assert.equal(e.item.kind, 'weapon');
  assert.equal(e.item.tier, 'bronze');
  assert.equal(e.at, 'held1', 'the weapon is held in Hand 1');
  assert.equal(e.qty, 1);
});

test("ZD17-AC1 ZD17-R2 the weapon item has no effects and leaves the sheet's attacks as before", () => {
  const rec = make(1, { cb: WARHAMMER, ...NONE });
  const it = nth(rec, 0).item;
  assert.deepEqual(it.benefits, [], 'no benefits');
  assert.equal(it.use, undefined, 'no use effect');
  assert.equal(it.dr, 0, 'no DR');
  assert.deepEqual(rec.attacks, {}, 'a book weapon still has no attacks entry');
  const own = make(3, { cb: { k: 'weapon', n: 'Tuba Swing', st: 'STR', custom: 1 }, ...NONE });
  assert.deepEqual(names(own), ['Tuba Swing']);
  assert.deepEqual(own.attacks, { 'Tuba Swing': { die: '', stat: '' } }, 'an own weapon skill keeps its GM-sets entry');
});

test('ZD17-AC1 the weapon name is trimmed (and a 40-character name is kept whole)', () => {
  const rec = make(3, { cb: { k: 'weapon', n: '   Tuba Swing  ', st: 'STR', custom: 1 }, ...NONE });
  assert.deepEqual(names(rec), ['Tuba Swing']);
  const long = 'Very Long Brass Instrument Swing Attack!'; // 40 characters, the builder code's own limit
  assert.equal(long.length, 40);
  const rec2 = make(3, { cb: { k: 'weapon', n: long, st: 'STR', custom: 1 }, ...NONE });
  assert.deepEqual(names(rec2), [long]);
  assert.ok(names(rec2)[0].length <= 60);
});

test('ZD17-AC1 a weapon pick with a blank name adds no item', () => {
  for (const n of ['', '   ']) {
    const rec = make(1, { cb: { k: 'weapon', n, st: 'STR' }, ...NONE });
    assert.deepEqual(items(rec), [], JSON.stringify(n));
  }
});

for (const [what, gid, cb] of [
  ['a Magic pick (Fire Fingers)', 2, { k: 'spell', n: 'Fire Fingers', st: 'INT' }],
  ['a fighting style pick (Pugilism)', 5, { k: 'fist', n: 'Pugilism', st: 'STR' }],
  ['a natural weapon pick (Bite)', 4, { k: 'nat', n: 'Bite', st: 'STR' }],
]) {
  test(`ZD17-AC1 ${what} adds no item`, () => {
    const rec = make(gid, { cb, ...NONE });
    assert.deepEqual(items(rec), [], JSON.stringify(rec.kit));
  });
}

test('ZD17-AC1 a Magic pick still adds the Clothing, Pocket items and Odd item (only the weapon is left out)', () => {
  const rec = make(2, { cb: { k: 'spell', n: 'Fire Fingers', st: 'INT' }, cl: 'Lab coat', pk: 'Chalk', od: 'Kazoo' });
  assert.deepEqual(names(rec), ['Lab coat', 'Chalk', 'Kazoo']);
  assert.ok(items(rec).every((e) => e.item.kind === 'gear' && e.at === 'pack'));
});

// ---------------------------------------------------------------- AC2 the plain items
test('ZD17-AC2 golden 1: Warhammer, then Clothing, Pocket items, Odd item, in that order', () => {
  const rec = make(1); // cb Warhammer, cl "Work boots, overalls", pk "Lighter", od "Tape measure"
  assert.deepEqual(names(rec), ['Warhammer', 'Work boots, overalls', 'Lighter', 'Tape measure']);
  const plain = items(rec).slice(1);
  for (const e of plain) {
    assert.equal(e.item.kind, 'gear', e.item.name);
    assert.equal(e.item.tier, 'bronze', e.item.name);
    assert.equal(e.at, 'pack', `${e.item.name} is in the pack`);
    assert.equal(e.qty, 1, e.item.name);
    assert.deepEqual(e.item.benefits, [], `${e.item.name} has no effects`);
    assert.equal(e.note, '', `ZD17-R5 ${e.item.name}: a short text has no note`);
  }
});

test('ZD17-AC2 each text is trimmed; a blank or spaces-only text adds nothing', () => {
  const rec = make(1, { cb: WARHAMMER, cl: '   ', pk: '  Rubber band  ', od: '' });
  assert.deepEqual(names(rec), ['Warhammer', 'Rubber band']);
  const rec2 = make(1, { cb: WARHAMMER, cl: '', pk: '', od: '\tBottle cap\n' });
  assert.deepEqual(names(rec2), ['Warhammer', 'Bottle cap']);
});

test('ZD17-AC2 a 60-character text is the name whole, with no note', () => {
  const t = 'A' + ' bit of string'.repeat(4) + 'x'.repeat(3); // 60 characters
  assert.equal(t.length, 60);
  const rec = make(1, { cb: WARHAMMER, cl: t, pk: '', od: '' });
  const e = nth(rec, 1);
  assert.equal(e.item.name, t);
  assert.equal(e.note, '');
});

test('ZD17-AC2 ZD17-R3 ZD17-R4 a long text: name cut at the last space before 60 with "…", the whole text in the note', () => {
  // the last space before 60 is at index 56; the next one is at 68
  const head = "Grandmother's quilted winter coat with brass toggles and"; // 56 characters, a space after index 55
  const t = head + ' unravelling cuffs'; // 74 characters
  assert.equal(head.length, 56);
  assert.equal(t.lastIndexOf(' ', 59), 56);
  const rec = make(1, { cb: WARHAMMER, cl: t, pk: '', od: '' });
  const e = nth(rec, 1);
  assert.equal(e.item.name, head + '…');
  assert.ok(e.item.name.length <= 60, e.item.name.length);
  assert.equal(e.note, t, 'the whole text is the note');
  assert.equal(e.item.kind, 'gear');
  assert.equal(e.at, 'pack');
});

test('ZD17-AC2 ZD17-R3 a long text with no space: name at most 60, ends with "…", and the text is the note', () => {
  const t = 'z'.repeat(90);
  const rec = make(1, { cb: WARHAMMER, cl: '', pk: t, od: '' });
  const e = nth(rec, 1);
  assert.ok(e.item.name.length <= 60, e.item.name.length);
  assert.ok(e.item.name.endsWith('…'), e.item.name);
  assert.ok(t.startsWith(e.item.name.slice(0, -1)), "the name is the text's start");
  assert.ok(e.item.name.length >= 50, 'the name keeps most of 60 characters');
  assert.equal(e.note, t);
});

test('ZD17-AC2 ZD17-R4 a text longer than the note limit: the note is cut to the limit', () => {
  const t = ('Pocketful of mismatched buttons and receipts. ' + 'More lint. '.repeat(40)).slice(0, 380);
  const rec = make(1, { cb: WARHAMMER, cl: '', pk: '', od: t });
  const e = nth(rec, 1);
  assert.ok(e.item.name.endsWith('…'));
  assert.ok(e.note.length <= NOTE_LIMIT, e.note.length);
  assert.ok(e.note.startsWith(t.slice(0, 100)), e.note);
});

// ---------------------------------------------------------------- AC3 sanitize and the Background text
function checkSanitized(rec, label) {
  assert.ok(items(rec).length > 0, `${label}: has items`);
  const ids = items(rec).map((e) => e.id);
  assert.ok(
    ids.every((id) => typeof id === 'string' && ID.test(id)),
    `${label}: every id is valid ${ids}`,
  );
  assert.equal(new Set(ids).size, ids.length, `${label}: ids are unique`);
  assert.ok(
    items(rec).every((e) => e.qty === 1),
    `${label}: qty 1`,
  );
  for (const e of items(rec)) {
    const v = L.validateItem(e.item);
    assert.ok(v.ok, `${label}: ${e.item.name} is a valid item record ${JSON.stringify(v.errors || v)}`);
    assert.deepEqual(v.value, e.item, `${label}: ${e.item.name} is already in validateItem's shape`);
  }
  let out;
  assert.doesNotThrow(() => (out = P.sanitize(clone(rec))), `${label}: the record passes DCCPlay.sanitize strictly`);
  assert.deepEqual(out.kit, rec.kit, `${label}: sanitize leaves the kit unchanged`);
  const notes = [];
  const t = P.sanitize(clone(rec), { trusted: true, notes });
  assert.deepEqual(t.kit, rec.kit, `${label}: trusted sanitize too`);
  assert.deepEqual(notes, [], `${label}: with no fixes`);
}

test('ZD17-AC3 every added item passes sanitizeKit unchanged (valid id, qty 1)', () => {
  checkSanitized(make(1), 'golden 1');
  checkSanitized(
    make(1, { cl: "Grandmother's quilted winter coat with brass toggles and unravelling cuffs", pk: 'z'.repeat(90) }),
    'long texts',
  );
  checkSanitized(make(3, { cb: { k: 'weapon', n: 'Tuba Swing', st: 'STR', custom: 1 } }), 'own weapon');
  checkSanitized(make(4), 'golden 4 (animal, Bite, Collar, Bell)');
});

test('ZD17-AC3 golden 2 with every gear text blank and a Magic pick adds nothing (kit.items stays [])', () => {
  const rec = make(2, { cb: { k: 'spell', n: 'Fire Fingers', st: 'INT' }, ...NONE });
  assert.deepEqual(rec.kit, { items: [], spells: [], gold: 0, junk: 0 });
  const rec5 = make(5); // Pugilism, no clothing, pocket items or odd item
  assert.deepEqual(rec5.kit.items, []);
});

test('ZD17-AC3 the Background text (identity.gear) is kept as well', () => {
  const rec = make(1);
  assert.deepEqual(rec.identity.gear, { clothing: 'Work boots, overalls', pocket: 'Lighter', odd: 'Tape measure' });
  const long = "Grandmother's quilted winter coat with brass toggles and unravelling cuffs";
  const rec2 = make(1, { cl: long });
  assert.equal(rec2.identity.gear.clothing, long, 'the whole text, not the cut name');
});

// ---------------------------------------------------------------- AC1 / AC4 the other ways a record is made
const ctx = () => ({ rng: () => 0.5, now: () => NOW_MS, actor: GM });
let seq = 0;
function apply(st, op) {
  return A.applyOp(st, { opId: `zd17-op-${++seq}-t`, ...op }, ctx()).state;
}
const recOf = (st, cid) => st.crawlers.find((c) => c.rec.id === cid).rec;

test("ZD17-AC1 ZD17-R6 the board's Paste character codes (import of a DCC5 code) gets the items", () => {
  const st0 = A.newState([], NOW_MS);
  const st = apply(st0, { type: 'import', codes: [code(1, { n: 'Juniper', no: '7317001' })] });
  const added = st.crawlers[0].rec;
  assert.deepEqual(names(added), ['Warhammer', 'Work boots, overalls', 'Lighter', 'Tape measure']);
  assert.equal(items(added)[0].at, 'held1');
  assert.doesNotThrow(() => P.sanitize(clone(added)));
});

// A record made before ZD17: fromCode's record with the kit it had then (no items)
function oldRecord(id) {
  const r = make(1, {}, id);
  r.kit = { items: [], spells: [], gold: 0, junk: 0 };
  return r;
}

test('ZD17-AC4 a record made before ZD17 is not given the items by sanitize, loadStored or upgrade (reload)', () => {
  const r = oldRecord('czd17old001');
  assert.deepEqual(P.sanitize(clone(r)).kit.items, [], 'sanitize (strict)');
  assert.deepEqual(P.sanitize(clone(r), { trusted: true, notes: [] }).kit.items, [], 'sanitize (trusted)');
  assert.deepEqual(P.loadStored(clone(r)).rec.kit.items, [], 'loadStored');
  assert.deepEqual(P.upgrade(clone(r), { trusted: true, notes: [] }).kit.items, [], 'upgrade');
  const noKit = clone(r);
  delete noKit.kit;
  assert.deepEqual(P.sanitize(noKit).kit.items, [], 'a record with no kit at all');
});

test('ZD17-AC4 an edit (Background Clothing, name, floor) never adds the items', () => {
  const cid = 'czd17old002';
  let st = A.newState([oldRecord(cid)], NOW_MS);
  const base = () => st.crawlers.find((c) => c.rec.id === cid).ver;
  st = apply(st, { type: 'edit', cid, base: base(), field: 'gear:clothing', value: 'Rain poncho' });
  st = apply(st, { type: 'edit', cid, base: base(), field: 'name', value: 'Juniper' });
  st = apply(st, { type: 'edit', cid, base: base(), field: 'floor', value: 2 });
  assert.equal(recOf(st, cid).identity.gear.clothing, 'Rain poncho');
  assert.deepEqual(recOf(st, cid).kit.items, [], 'a pre-ZD17 record stays without items');
  // a ZD17 record keeps exactly the four it was made with
  const nid = 'czd17new001';
  let st2 = A.newState([make(1, {}, nid)], NOW_MS);
  const before = clone(recOf(st2, nid).kit);
  const ver = () => st2.crawlers.find((c) => c.rec.id === nid).ver;
  st2 = apply(st2, { type: 'edit', cid: nid, base: ver(), field: 'gear:pocket', value: 'Spare key' });
  st2 = apply(st2, { type: 'edit', cid: nid, base: ver(), field: 'gear:odd', value: 'Snow globe' });
  assert.deepEqual(recOf(st2, nid).kit, before, 'editing the Background text adds no item and changes none');
});

test('ZD17-AC4 importing an existing record (a DCT1 export code) never adds the items again', () => {
  const old = oldRecord('czd17old003');
  const back = P.importExport(P.exportCode(old));
  assert.deepEqual(back.kit.items, [], 'importExport of a pre-ZD17 record');
  const fresh = make(1, {}, 'czd17new002');
  const back2 = P.importExport(P.exportCode(fresh));
  assert.deepEqual(back2.kit, fresh.kit, 'importExport of a ZD17 record keeps its four items, not eight');
  const st = apply(A.newState([], NOW_MS), { type: 'import', codes: [P.exportCode(old), P.exportCode(fresh)] });
  const [a, b] = st.crawlers.map((c) => c.rec);
  assert.deepEqual(a.kit.items, [], 'import op, DCT1 of a pre-ZD17 record');
  assert.deepEqual(
    names(b),
    ['Warhammer', 'Work boots, overalls', 'Lighter', 'Tape measure'],
    'import op, DCT1 of a ZD17 record',
  );
});

test('ZD17-AC4 a fromCode record taken through sanitize, export and import stays at its own items', () => {
  const rec = make(1, {}, 'czd17new003');
  let r = rec;
  for (let i = 0; i < 3; i++) r = P.importExport(P.exportCode(P.sanitize(clone(r))));
  assert.deepEqual(r.kit, rec.kit);
});
