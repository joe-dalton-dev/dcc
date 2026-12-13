// SPEC X5 "Extra Hotlist slots from worn gear", rules side: AC1 (the hotlist benefit), AC2 (DCCKit.hotlistCap and the ops
// that used the fixed 10), AC3 (taking off the giving item moves the overflow back to the pack, logged, undoable) and the
// sample pack's Expanding Cargo Pants (decision 5). Every item and crawler text is invented; dice are fixed.
// Readings (where the spec is open):
//   X5-R1  "Newest" Hotlist items are the ones latest in `rec.kit.items` (entries are appended as they are added).
//   X5-R2  A log entry "names" the moved items when some string field of an `out.log` entry holds `Pockets emptied:` and
//          each moved item's name.
//   X5-R3  A refusal is Error(code) thrown by DCCActions.applyOp, as in kit.test.mjs.
//   X5-R4  hotlistCap(rec) reads `rec.kit.items`; "worn" is an entry whose `at` is a slot id (not 'pack' or 'hot').
//   X5-R5  The itemCard line for a hotlist benefit without `text` reads `+4 Hotlist slots` (docs/SPEC.md AC1 names it so).
// Run: node --test tests/unit/x5-hotlist.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const K = require('../../src/rules/kit.js');
const L = require('../../src/library/library.js');
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
const A = require('../../src/rules/actions.js');
const PACK = JSON.parse(readFileSync(path.join(here, '../../src/library/pack-data.json'), 'utf8'));

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const DANA = 'cdana';
const MARCUS = 'cmarcus';
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const clone = (o) => JSON.parse(JSON.stringify(o));
const emptyKit = () => ({ items: [], spells: [], gold: 0, junk: 0 });
const norm = (it) => {
  const v = L.validateItem(it);
  assert.ok(v.ok, `fixture ${it.name} must be valid: ${JSON.stringify(v.errors)}`);
  return v.value;
};
const hot = (x, text) => ({ kind: 'hotlist', x, when: 'equipped', ...(text ? { text } : {}) });
const POCKETS = {
  name: 'Seam Pocket Trousers',
  kind: 'armour',
  tier: 'silver',
  slot: 'legs',
  benefits: [hot(4, 'Four deep pockets')],
};
const APRON = { name: 'Tool Apron', kind: 'accessory', tier: 'silver', slot: 'waist', benefits: [hot(3)] };
const SASH = { name: 'Wide Sash', kind: 'accessory', tier: 'gold', slot: 'other', benefits: [hot(10)] };
const BANDOLIER = { name: 'Deep Bandolier', kind: 'accessory', tier: 'gold', slot: 'wrist', benefits: [hot(10)] };
const pebble = (i) => ({ name: `Pebble ${i}`, kind: 'gear', tier: 'bronze' });
let seq = 0;
const ent = (it, o = {}) => ({ id: `kx5${++seq}`, item: norm(it), qty: 1, at: o.at || 'pack', note: '' });
const pebbles = (n) => Array.from({ length: n }, (_, i) => ent(pebble(i), { at: 'hot' }));

function mk(key, id, kit) {
  const r = P.fromCode(S.codes()[key], { now: NOW, id });
  r.kit = { ...emptyKit(), ...kit };
  return P.sanitize(r);
}
const world = (danaKit, marcusKit = {}) => A.newState([mk(0, DANA, danaKit), mk(1, MARCUS, marcusKit)], NOW);
const find = (st, cid) => st.crawlers.find((c) => c.rec.id === cid);
const rec = (st, cid = DANA) => find(st, cid).rec;
let opSeq = 0;
const cop = (st, type, cid, f = {}) => ({ opId: `kop-x5-${++opSeq}-test`, type, cid, base: find(st, cid).ver, ...f });
const ctx = () => ({ rng: () => 0.5, now: () => NOW, actor: GM });
const step = (st, type, cid, f) => A.applyOp(st, cop(st, type, cid, f), ctx());
const refuse = (st, type, cid, f, code) => {
  const before = clone(st);
  assert.throws(
    () => A.applyOp(st, cop(st, type, cid, f), ctx()),
    (e) => e instanceof Error && e.message === code,
    `${type} should be refused: ${code}`,
  );
  assert.deepEqual(st, before);
};
const at = (st, id, cid = DANA) => rec(st, cid).kit.items.find((e) => e.id === id).at;
const hotItems = (st, cid = DANA) => rec(st, cid).kit.items.filter((e) => e.at === 'hot');
const logText = (out) =>
  out.log
    .map((e) =>
      Object.values(e)
        .filter((v) => typeof v === 'string')
        .join(' | '),
    )
    .join('\n');
/** Dana wearing the pockets (via the equip op) with n pebbles on the Hotlist after them. */
function wearing(n, extra = {}) {
  const p = ent(POCKETS);
  let st = world({ items: [p], ...extra });
  st = step(st, 'equip', DANA, { itemId: p.id, slot: 'legs' }).state;
  const k = rec(st).kit;
  k.items.push(...pebbles(n));
  return { st: A.newState([P.sanitize(clone(rec(st))), rec(st, MARCUS)], NOW), p };
}

// ---------------------------------------------------------------- AC1
test('X5-AC1 validateItem accepts a hotlist benefit with integer x 1 to 10 on armour, accessory and gear', () => {
  for (const x of [1, 4, 10]) {
    for (const [kind, slot] of [
      ['armour', 'legs'],
      ['accessory', 'waist'],
      ['gear', 'none'],
    ]) {
      const v = L.validateItem({ v: 1, name: 'Deep Thing', kind, tier: 'silver', slot, benefits: [hot(x, 'Roomy')] });
      assert.ok(v.ok, `${kind} x ${x}: ${JSON.stringify(v.errors)}`);
      assert.equal(v.value.benefits[0].kind, 'hotlist');
      assert.equal(v.value.benefits[0].x, x);
      assert.equal(v.value.benefits[0].when, 'equipped');
    }
  }
  assert.ok(
    L.validateItem({ name: 'Plain Sash', kind: 'accessory', tier: 'silver', benefits: [hot(2)] }).ok,
    'no text',
  );
});

test('X5-AC1 validateItem refuses a hotlist benefit with x 0, 11, a string or a percentage, at benefits.0.x', () => {
  for (const x of [0, 11, -1, 2.5, '4', '10%', 'four']) {
    const v = L.validateItem({ name: 'Deep Thing', kind: 'armour', tier: 'silver', slot: 'legs', benefits: [hot(x)] });
    assert.equal(v.ok, false, `x ${JSON.stringify(x)} must be refused`);
    assert.ok(
      v.errors.some(
        (e) =>
          String(e.path)
            .replace(/\[(\d+)\]/g, '.$1')
            .endsWith('benefits.0.x') && ['range', 'type'].includes(e.code),
      ),
      `x ${JSON.stringify(x)}: error at benefits.0.x with range or type, got ${JSON.stringify(v.errors)}`,
    );
  }
});

test('X5-AC1 a record without a hotlist benefit is unchanged, and the benefit is on no d6 benefit table', () => {
  const v = L.validateItem({ name: 'Rope', kind: 'gear', tier: 'bronze' });
  assert.ok(v.ok);
  assert.deepEqual(v.value.benefits, []);
  for (const [kind, table] of Object.entries(L.BENEFIT_TABLES))
    assert.ok(!table.some((b) => b.id === 'hotlist'), `${kind} d6 table must not hold hotlist`);
  for (let roll = 1; roll <= 6; roll++)
    for (const kind of ['armour', 'accessory', 'gear', 'weapon'])
      assert.notEqual(L.rollBenefit(kind, () => (roll - 0.5) / 6, 1)?.kind, 'hotlist', `${kind} d6 ${roll}`);
});

test('X5-AC1 DCCLibrary names the benefit "+X Hotlist slots" on the item card', () => {
  const card = L.itemCard(
    norm({ name: 'Deep Thing', kind: 'armour', tier: 'silver', slot: 'legs', benefits: [hot(4)] }),
  );
  assert.ok(card.line2.includes('+4 Hotlist slots'), `line2: ${card.line2}`);
});

// ---------------------------------------------------------------- pack, decision 5
test('X5-pack the Expanding Cargo Pants carry a hotlist benefit x 4 with the new text; description and ability follow', () => {
  const item = PACK.items.find((i) => i.key === 'i-c-expanding-cargo-pants');
  assert.ok(item, 'the pants are in the pack');
  assert.deepEqual(item.value.benefits, [
    {
      kind: 'hotlist',
      x: 4,
      text: 'Ability Bottomless Pockets: four deep pockets, four more Hotlist slots for pocket-sized things.',
      when: 'equipped',
    },
  ]);
  assert.ok(L.validateItem(item.value).ok, 'the pants still validate');
  assert.match(item.value.description, /Hotlist/);
  assert.doesNotMatch(item.value.description, /extra small items|takes no action/);
  const ab = PACK.abilities.find((a) => a.key === 'a-bottomless-pockets');
  assert.ok(ab, 'the ability stays');
  assert.match(ab.effect, /Hotlist/);
  assert.doesNotMatch(ab.effect, /extra small items|takes no action/);
  assert.equal(ab.item, 'i-c-expanding-cargo-pants');
});

// ---------------------------------------------------------------- AC2
test('X5-AC2 hotlistCap: 10 with nothing worn, 14 wearing the 4, carried or on the Hotlist gives nothing', () => {
  assert.equal(typeof K.hotlistCap, 'function');
  assert.equal(K.hotlistCap(mk(0, DANA, {})), 10);
  const carried = mk(0, DANA, { items: [ent(POCKETS)] });
  assert.equal(K.hotlistCap(carried), 10, 'carried, not worn');
  assert.equal(K.hotlistCap(mk(0, DANA, { items: [ent(POCKETS, { at: 'hot' })] })), 10, 'on the Hotlist, not worn');
  const { st } = wearing(0);
  assert.equal(K.hotlistCap(rec(st)), 14);
});

test('X5-AC2 hotlistCap adds every worn hotlist benefit and stops at 20', () => {
  const a = ent(APRON);
  const p = ent(POCKETS);
  let st = world({ items: [a, p] });
  st = step(st, 'equip', DANA, { itemId: a.id, slot: 'waist' }).state;
  assert.equal(K.hotlistCap(rec(st)), 13);
  st = step(st, 'equip', DANA, { itemId: p.id, slot: 'legs' }).state;
  assert.equal(K.hotlistCap(rec(st)), 17);
  const s = ent(SASH);
  const b = ent(BANDOLIER);
  let big = world({ items: [s, b, p] });
  big = step(big, 'equip', DANA, { itemId: s.id, slot: 'other' }).state;
  assert.equal(K.hotlistCap(rec(big)), 20);
  big = step(big, 'equip', DANA, { itemId: b.id, slot: 'wrist' }).state;
  assert.equal(K.hotlistCap(rec(big)), 20, '10 + 10 + 10 is capped at 20');
});

test('X5-AC2 stow to the Hotlist is refused cap only at the new cap (14 with the pockets worn, 10 without)', () => {
  const { st, p } = wearing(13);
  const x = ent(pebble(99));
  const k = rec(st).kit;
  k.items.push(x);
  const st13 = A.newState([P.sanitize(clone(rec(st))), rec(st, MARCUS)], NOW);
  const ok = step(st13, 'stow', DANA, { itemId: x.id, to: 'hot' }).state;
  assert.equal(at(ok, x.id), 'hot');
  assert.equal(hotItems(ok).length, 14);
  const y = ent(pebble(100));
  rec(ok).kit.items.push(y);
  const st14 = A.newState([P.sanitize(clone(rec(ok))), rec(ok, MARCUS)], NOW);
  refuse(st14, 'stow', DANA, { itemId: y.id, to: 'hot' }, 'cap');
  assert.equal(at(st14, p.id), 'legs');
  // carried, not worn: the old 10
  const q = ent(POCKETS);
  const z = ent(pebble(101));
  const base = world({ items: [q, z, ...pebbles(10)] });
  refuse(base, 'stow', DANA, { itemId: z.id, to: 'hot' }, 'cap');
});

test('X5-AC2 hotSpell on is refused cap only at the new cap, and spells count toward it', () => {
  const p = ent(POCKETS);
  const mk2 = (n, spells) => {
    // 10 on the Hotlist to start (valid without the pockets), the rest stowed there once they are worn
    const extra = Array.from({ length: n - 10 }, (_, i) => ent(pebble(200 + i)));
    let st = world({}, { items: [p, ...pebbles(10), ...extra], spells });
    st = step(st, 'equip', MARCUS, { itemId: p.id, slot: 'legs' }).state;
    for (const e of extra) st = step(st, 'stow', MARCUS, { itemId: e.id, to: 'hot' }).state;
    return st;
  };
  const room = mk2(13, []);
  assert.equal(K.hotlistCap(rec(room, MARCUS)), 14);
  const ok = step(room, 'hotSpell', MARCUS, { name: 'Fire Fingers', on: true }).state;
  assert.deepEqual(rec(ok, MARCUS).kit.spells, ['Fire Fingers']);
  refuse(ok, 'hotSpell', MARCUS, { name: 'Heal', on: true }, 'cap');
  const noPockets = world({}, { items: [ent(POCKETS), ...pebbles(10)] });
  refuse(noPockets, 'hotSpell', MARCUS, { name: 'Fire Fingers', on: true }, 'cap');
});

test('X5-AC2 sanitizeKit: strict refuses past the new cap, trusted load trims to it with a note', () => {
  const { st } = wearing(14);
  assert.doesNotThrow(() => P.sanitize(clone(rec(st))), '14 on the Hotlist with the pockets worn is valid');
  const over = clone(rec(st));
  over.kit.items.push(...pebbles(1));
  assert.throws(
    () => P.sanitize(clone(over)),
    (e) => e instanceof Error && e.message === 'bad',
  );
  const out = P.loadStored(clone(over));
  assert.equal(out.rec.kit.items.filter((e) => e.at === 'hot').length, 14);
  assert.ok(out.notes.length > 0, 'a load note');
  assert.doesNotThrow(() => P.sanitize(clone(out.rec)));
  // pockets carried only: 11 is over the old 10
  const carried = mk(0, DANA, {});
  carried.kit.items = [ent(POCKETS), ...pebbles(11)];
  assert.throws(
    () => P.sanitize(clone(carried)),
    (e) => e instanceof Error && e.message === 'bad',
  );
  const t = P.loadStored(clone(carried));
  assert.equal(t.rec.kit.items.filter((e) => e.at === 'hot').length, 10);
});

// ---------------------------------------------------------------- AC3
const ways = [
  ['stow to the pack', (st, p) => step(st, 'stow', DANA, { itemId: p.id, to: 'pack' })],
  ['itemRemove', (st, p) => step(st, 'itemRemove', DANA, { itemId: p.id })],
  ['itemGive', (st, p) => step(st, 'itemGive', DANA, { itemId: p.id, to: MARCUS })],
];
for (const [what, run] of ways) {
  test(`X5-AC3 ${what} of the pockets moves the newest Hotlist items past 10 to the pack, logged; undo puts it all back`, () => {
    const { st, p } = wearing(14);
    const before = clone(rec(st));
    const names = hotItems(st).map((e) => e.item.name);
    const out = run(st, p);
    const hotNow = hotItems(out.state);
    assert.equal(hotNow.length, 10, 'down to the old cap');
    assert.deepEqual(
      hotNow.map((e) => e.item.name),
      names.slice(0, 10),
      'the oldest ten stay',
    );
    for (const n of names.slice(10)) {
      const e = rec(out.state).kit.items.find((i) => i.item.name === n);
      assert.equal(e.at, 'pack', `${n} went back to the pack`);
    }
    const text = logText(out);
    assert.ok(text.includes('Pockets emptied:'), `log: ${text}`);
    for (const n of names.slice(10)) assert.ok(text.includes(n), `the log names ${n}`);
    assert.doesNotThrow(() => P.sanitize(clone(rec(out.state))));
    const back = step(out.state, 'undo', DANA, {}).state;
    assert.deepEqual(rec(back), before, 'undo restores the crawler exactly');
  });
}

test('X5-AC3 spells on the Hotlist are never moved: items go first', () => {
  let w = world({}, { items: [ent(POCKETS)] });
  const pid = rec(w, MARCUS).kit.items[0].id;
  w = step(w, 'equip', MARCUS, { itemId: pid, slot: 'legs' }).state;
  w = step(w, 'hotSpell', MARCUS, { name: 'Fire Fingers', on: true }).state;
  w = step(w, 'hotSpell', MARCUS, { name: 'Heal', on: true }).state;
  rec(w, MARCUS).kit.items.push(...pebbles(12));
  w = A.newState([rec(w, DANA), P.sanitize(clone(rec(w, MARCUS)))], NOW);
  assert.equal(rec(w, MARCUS).kit.items.filter((e) => e.at === 'hot').length + 2, 14);
  const out = step(w, 'stow', MARCUS, { itemId: pid, to: 'pack' });
  const r = rec(out.state, MARCUS);
  assert.deepEqual([...r.kit.spells].sort(), ['Fire Fingers', 'Heal'], 'both spells stay');
  assert.equal(r.kit.items.filter((e) => e.at === 'hot').length, 8, '8 items + 2 spells = 10');
});

test('X5-AC3 nothing moves when the Hotlist already fits, or when another item comes off', () => {
  const { st, p } = wearing(8);
  const out = step(st, 'stow', DANA, { itemId: p.id, to: 'pack' });
  assert.equal(hotItems(out.state).length, 8);
  assert.ok(!logText(out).includes('Pockets emptied'), 'no log line when nothing moved');
  const { st: full } = wearing(14);
  const other = ent({ name: 'Felt Cap', kind: 'armour', tier: 'bronze', slot: 'head' });
  rec(full).kit.items.push(other);
  const s2 = A.newState([P.sanitize(clone(rec(full))), rec(full, MARCUS)], NOW);
  step(s2, 'equip', DANA, { itemId: other.id, slot: 'head' });
  const off = step(step(s2, 'equip', DANA, { itemId: other.id, slot: 'head' }).state, 'stow', DANA, {
    itemId: other.id,
    to: 'pack',
  });
  assert.equal(hotItems(off.state).length, 14);
  assert.ok(!logText(off).includes('Pockets emptied'));
});
