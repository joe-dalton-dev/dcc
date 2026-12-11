// SPEC workstream K, "Lead decisions from review-K1 (11 Dec 2026)" (decisions 1 to 7), plus review-K1 N2 (equipping
// one of a stack splits it; lead decision 5 of the K1 build). Each test name starts with "K1-RK<n>" for review
// decision n (K1-RN2 for the N2 note) and the K1 AC it refines. Written from docs/SPEC.md and reports/review-K1.md
// only, without reading the fix.
//
// Item and crawler names are invented for the tests ("Quilted Bundle", "Dunce Cap", "Tin Visor", ...).
// Dice: ctx.rng is a fake constant (a die shows 1 + floor(rng() * sides)), so every run is the same. No network.
//
// Readings (where the decisions leave a detail open; each is listed in the test report for the lead):
//   Reading (1): "a crawler record's JSON" is JSON.stringify of the crawler's `rec` in the party state; a change that
//     would take it past 42,000 characters is refused `cap`, and one that keeps it at or under is applied. The tests
//     keep 10+ characters away from the boundary, so where exactly 42,000 falls is not pinned.
//   Reading (1): an equip of a single item (no split) is not refused for size; it is only tested well under the limit.
//   Reading (1): "trims the newest items" means the items at the end of `kit.items` go first; the kept items are a
//     prefix of the stored list, in order.
//   Reading (1): exportCode of an oversized record either throws Error('too_big') or gives a code of at most 60,000
//     characters that importExport accepts (exportCode reads through the trusted sanitize, which trims).
//   Reading (2): a stat or DR value of the right sign and a smaller size (what clamping leaves) is accepted.
//   Reading (4): a lootRoll or levelUp step can only carry a player's seat if something other than the party server
//     made it; the tests set the step's `by` to the player's seat to check the reducer's own rule.
//   Reading (5): `pair.itemId` is the receiver's kit entry id (itemGive's result.itemId). After the giver's undo, the
//     receiver's record is as before the gift apart from its `updated` stamp (not pinned).
//   Reading (5): when the receiving player undoes a change of their own that came before a gift, what happens to the
//     gifted item is not pinned (the undo step is a snapshot from before the gift); only the undone change is checked.
//   Reading (7): a learned book skill takes the book's name, stat and kind (as skillAdd does); a learned spell is
//     kind 'Spell'; '__proto__', 'constructor' and 'prototype' are refused `invalid`.
// Run: node --test tests/unit/kit-review.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';

const require = createRequire(import.meta.url);
const R = require('../../src/rules/rules.js');
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
const L = require('../../src/library/library.js');
const A = require('../../src/rules/actions.js');
require('../../src/rules/kit.js');

const REJECTED = [
  'stale',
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
const MAX_REC = 42000;
const MAX_CODE = 60000;
const NOW_MS = Date.UTC(2026, 11, 11, 21, 0, 0);
const face = (f, sides) => (f - 0.5) / sides;
const constRng = (v) => () => v;
const d20 = (f) => constRng(face(f, 20));
const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------------------------------------------------------------- invented items
const LADLE = { name: 'Brass Ladle', kind: 'gear', tier: 'bronze' };
const VISOR = {
  name: 'Tin Visor',
  kind: 'armour',
  tier: 'silver',
  slot: 'head',
  dr: 1,
  benefits: [{ kind: 'stat', stat: 'CON', x: 2, when: 'equipped' }],
};
const THINK_CAP = {
  name: 'Thinking Cap',
  kind: 'armour',
  tier: 'silver',
  slot: 'head',
  benefits: [{ kind: 'stat', stat: 'INT', x: 2, when: 'equipped' }],
};
const DUNCE_CAP = {
  name: 'Dunce Cap',
  kind: 'armour',
  tier: 'silver',
  slot: 'head',
  benefits: [{ kind: 'stat', stat: 'INT', x: -3, when: 'equipped' }],
};
const DULL_CHARM = {
  name: 'Dull Charm',
  kind: 'accessory',
  tier: 'silver',
  slot: 'neck',
  benefits: [{ kind: 'stat', stat: 'CHA', x: -5, when: 'equipped' }],
};
const SPOON = {
  name: 'Copper Spoon',
  kind: 'weapon',
  tier: 'gold',
  slot: 'held1',
  weapon: { skill: 'Ladle Swing', stat: 'STR', dmgStat: 'STR', die: '1d8', type: 'Blunt', range: 'Melee' },
  benefits: [{ kind: 'stat', stat: 'STR', x: 1, when: 'equipped' }],
};
const BRONZE_RING = { name: 'Bronze Band', kind: 'accessory', tier: 'bronze', slot: 'ring' };
const pebble = (i) => ({ name: `Pebble ${i}`, kind: 'gear', tier: 'bronze' });
/** About 1.7 KB of item JSON: a 500-character description and two 500-character carried buffs. */
const bundle = (i) => ({
  name: `Quilted Bundle ${i}`,
  kind: 'armour',
  tier: 'gold',
  slot: 'head',
  description: 'd'.repeat(500),
  benefits: [0, 1].map(() => ({ kind: 'buff', text: 't'.repeat(500), when: 'carried' })),
});
/** An item whose size is tuned one character at a time (description and up to 5 carried buffs). */
const tuner = (desc, texts) => ({
  name: 'Padded Tuner',
  kind: 'gear',
  tier: 'celestial',
  description: 'x'.repeat(desc),
  benefits: texts.map((n) => ({ kind: 'buff', text: 'a'.repeat(n), when: 'carried' })),
});
const TABLE = { name: 'Junk Drawer', tier: 'silver', entries: [{ text: 'A bent fork', weight: 1 }] };

const norm = (it) => {
  const v = L.validateItem(it);
  assert.ok(v.ok, `fixture ${it.name} must be a valid item record: ${JSON.stringify(v.errors)}`);
  return v.value;
};

// ---------------------------------------------------------------- crawlers and party
const CODE = S.codes();
const DANA = 'cdana',
  MARCUS = 'cmarcus',
  SAM = 'csam';
const emptyKit = () => ({ items: [], spells: [], gold: 0, junk: 0 });
let kseq = 0;
function ent(it, o = {}) {
  const v = norm(it);
  const e = { id: o.id || `krev${++kseq}`, item: v, qty: o.qty ?? 1, at: o.at || 'pack', note: o.note || '' };
  if (o.applied !== undefined) e.applied = o.applied;
  return e;
}
/** A raw (unsanitised) crawler record from a sample code; Dana gets an own Attack skill "Ladle Swing" (1d6, STR). */
function raw(i, id, mutate) {
  const r = P.fromCode(CODE[i], { now: NOW_MS, id });
  if (i === 0) {
    r.skills.push({
      n: 'Ladle Swing',
      rk: 2,
      st: 'STR',
      kind: 'Attack',
      ck: 'GM decides',
      tick: false,
      src: '',
      bk: 0,
    });
    r.attacks['Ladle Swing'] = { die: '1d6', stat: 'STR' };
  }
  r.kit = emptyKit();
  if (mutate) mutate(r);
  return r;
}
const mk = (i, id, mutate) => P.sanitize(raw(i, id, mutate));
function party(danaMutate, marcusMutate) {
  const st = A.newState([mk(0, DANA, danaMutate), mk(1, MARCUS, marcusMutate), mk(2, SAM)], NOW_MS);
  find(st, DANA).owner = 's1';
  find(st, MARCUS).owner = 's2';
  return st;
}
const find = (st, cid) => st.crawlers.find((c) => c.rec && c.rec.id === cid);
const rec = (st, cid) => find(st, cid).rec;
const items = (st, cid) => rec(st, cid).kit.items;
const byId = (st, cid, id) => items(st, cid).find((e) => e.id === id);
const byName = (st, cid, name) => items(st, cid).filter((e) => e.item.name === name);
const undos = (st, cid) => (st.undo && st.undo[cid]) || [];
const logs = (st, cid) => (st.logs && st.logs[cid]) || [];
const skill = (r, n) => r.skills.find((k) => k.n === n);
const size = (st, cid) => JSON.stringify(rec(st, cid)).length;
const noStamp = (r) => {
  const c = clone(r);
  delete c.updated;
  return c;
};

const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const P1 = { role: 'player', seat: 's1', label: 'Dana player' };
const P2 = { role: 'player', seat: 's2', label: 'Marcus player' };
let opSeq = 0;
function cop(st, type, cid, fields = {}) {
  const c = find(st, cid);
  return { opId: `krev-${++opSeq}-test`, type, cid, base: c ? c.ver : 0, ...fields };
}
const pop = (type, fields = {}) => ({ opId: `krev-${++opSeq}-test`, type, ...fields });
const ctxOf = (o = {}) => ({ rng: o.rng || constRng(0.5), now: () => NOW_MS, actor: o.actor || GM });

/** Apply an op that must succeed; the input is never mutated, version rises by 1. */
function apply(st, op, o = {}) {
  const before = clone(st);
  let out;
  try {
    out = A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    assert.fail(`${op.type} ${JSON.stringify(op).slice(0, 200)} was refused (${e && e.message}) but should apply`);
  }
  assert.deepEqual(st, before, `applyOp(${op.type}) must never mutate its input state`);
  assert.equal(out.state.version, st.version + 1, `an applied ${op.type} adds 1 to version`);
  return out;
}
/** Apply an op that must be refused with one of `codes`; the input state is untouched. */
function refuse(st, op, codes, o = {}) {
  const want = [].concat(codes);
  const before = clone(st);
  let threw = null;
  try {
    A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} ${JSON.stringify(op).slice(0, 200)} should be refused (${want.join(' or ')})`);
  assert.ok(REJECTED.includes(threw.message), `refusal "${threw.message}" is not a rejected code`);
  assert.ok(want.includes(threw.message), `${op.type} refused "${threw.message}", expected ${want.join(' or ')}`);
  assert.deepEqual(st, before, `a refused ${op.type} must leave the state unchanged`);
  return threw.message;
}
const step = (st, type, cid, fields, o) => apply(st, cop(st, type, cid, fields), o);
const add = (st, cid, it, fields = {}, o) => {
  const out = step(st, 'itemAdd', cid, { item: clone(it), ...fields }, o);
  return { st: out.state, id: out.result.itemId };
};
const undoOp = (st, cid, o) => apply(st, cop(st, 'undo', cid), o);

// ---------------------------------------------------------------- size helpers (decision 1)
/** Fill crawler cid's record with items added by the GM until its JSON is exactly `target` characters. */
function fillTo(st, cid, target) {
  let i = 0;
  while (target - size(st, cid) > 2000) st = add(st, cid, bundle(++i)).st;
  const rest = target - size(st, cid);
  for (let m = 5; m >= 0; m--) {
    const base = add(st, cid, tuner(1, Array(m).fill(1))).st;
    let left = target - size(base, cid);
    if (left < 0) continue;
    const desc = 1 + Math.min(left, 499);
    left -= desc - 1;
    const texts = Array(m).fill(1);
    for (let j = 0; j < m && left > 0; j++) {
      const more = Math.min(left, 499);
      texts[j] += more;
      left -= more;
    }
    assert.equal(left, 0, `fillTo: cannot tune ${rest} characters`);
    const out = add(st, cid, tuner(desc, texts)).st;
    assert.equal(size(out, cid), target, 'fillTo lands on the target size');
    return out;
  }
  assert.fail(`fillTo: ${rest} characters left is too few to tune`);
}
/** A record that holds n bundles (crafted, not through ops). */
const bundles = (n) => Array.from({ length: n }, (_, i) => ent(bundle(i + 1)));

// ================================================================ decision 1: record size
test('K1-RK1 K1-AC3 itemAdd, itemEdit and lootRoll that take the record past 42,000 characters are refused cap', () => {
  let st = party();
  st = add(st, DANA, LADLE).st; // the GM stamp first, so later ops don't change the stamp's size
  const ladle = items(st, DANA)[0].id;
  st = fillTo(st, DANA, MAX_REC - 10);
  refuse(st, cop(st, 'itemAdd', DANA, { item: clone(pebble(1)) }), 'cap');
  refuse(st, cop(st, 'itemAdd', DANA, { code: L.encode('item', pebble(2)) }), 'cap');
  refuse(st, cop(st, 'itemEdit', DANA, { itemId: ladle, note: 'n'.repeat(30) }), 'cap');
  refuse(st, cop(st, 'lootRoll', DANA, { table: clone(TABLE) }), 'cap');
  const ok = step(st, 'itemEdit', DANA, { itemId: ladle, note: 'n'.repeat(5) });
  assert.ok(size(ok.state, DANA) <= MAX_REC, 'a change that stays under the limit applies');
  assert.equal(byId(ok.state, DANA, ladle).note, 'nnnnn');
});

test('K1-RK1 K1-AC3 under the limit the same ops still apply', () => {
  let st = party();
  st = add(st, DANA, LADLE).st;
  st = fillTo(st, DANA, MAX_REC - 1200);
  st = add(st, DANA, pebble(1)).st;
  st = step(st, 'lootRoll', DANA, { table: clone(TABLE) }).state;
  assert.ok(size(st, DANA) <= MAX_REC);
});

test('K1-RK1 K1-AC3 itemGive is refused cap when the receiver would pass 42,000 characters', () => {
  let st = party();
  st = add(st, MARCUS, LADLE).st;
  st = fillTo(st, MARCUS, MAX_REC - 10);
  const g = add(st, DANA, pebble(7));
  st = g.st;
  refuse(st, cop(st, 'itemGive', DANA, { itemId: g.id, to: MARCUS }), 'cap');
  const out = step(st, 'itemGive', DANA, { itemId: g.id, to: SAM });
  assert.equal(byName(out.state, SAM, 'Pebble 7').length, 1, 'a receiver with room still gets it');
});

test('K1-RK1 K1-AC3 an equip that splits a stack is refused cap past 42,000 characters', () => {
  let st = party();
  const stack = add(st, DANA, bundle(90), { qty: 2 });
  st = stack.st;
  const single = add(st, DANA, VISOR);
  st = fillTo(single.st, DANA, MAX_REC - 600);
  refuse(st, cop(st, 'equip', DANA, { itemId: stack.id, slot: 'head' }), 'cap');
  const ok = step(st, 'equip', DANA, { itemId: single.id, slot: 'head' });
  assert.equal(byId(ok.state, DANA, single.id).at, 'head', 'equipping a single item (no split) still applies');
});

test('K1-RK1 K1-AC2 sanitize: strict refuses a record over 42,000 characters; trusted trims the newest items', () => {
  const r = raw(0, DANA, (x) => {
    x.kit.items = bundles(26);
  });
  assert.ok(JSON.stringify(r).length > MAX_REC + 2000, 'fixture is over the limit');
  assert.throws(
    () => P.sanitize(clone(r)),
    (e) => e instanceof Error && e.message === 'bad',
    'strict sanitize refuses an oversized record',
  );
  const out = P.loadStored(clone(r));
  assert.ok(out.notes.length > 0, 'trusted gives a load note');
  assert.ok(JSON.stringify(out.rec).length <= MAX_REC, 'trusted trims the record to the limit');
  const ids = out.rec.kit.items.map((e) => e.id);
  assert.ok(ids.length > 0 && ids.length < 26, 'some items kept, some dropped');
  assert.deepEqual(
    ids,
    r.kit.items.slice(0, ids.length).map((e) => e.id),
    'the newest (last) items go first',
  );
  assert.doesNotThrow(() => P.sanitize(out.rec), 'the trimmed record passes strict sanitize');
});

test('K1-RK1 a DCT1. code under 60,000 characters whose record is over 42,000 is refused on import', () => {
  const r = raw(0, DANA, (x) => {
    x.kit.items = bundles(23);
  });
  const json = JSON.stringify(r);
  assert.ok(json.length > MAX_REC, 'fixture record is over 42,000');
  const code = 'DCT1.' + Buffer.from(json, 'utf8').toString('base64');
  assert.ok(code.length <= MAX_CODE, `fixture code (${code.length}) is within MAX_DCT1`);
  assert.throws(() => P.importExport(code), /bad/);
});

test('K1-RK1 exportCode never yields a code over 60,000 characters (throws too_big or trims)', () => {
  const r = raw(0, DANA, (x) => {
    x.kit.items = bundles(30);
  });
  let code = null;
  try {
    code = P.exportCode(clone(r));
  } catch (e) {
    assert.equal(e.message, 'too_big', 'exportCode refuses with Error("too_big")');
    return;
  }
  assert.ok(code.length <= MAX_CODE, `exportCode gave a code of ${code.length} characters`);
  assert.doesNotThrow(() => P.importExport(code), 'the exported code imports');
});

test('K1-RK1 a record just under 42,000 characters exports to a code that imports', () => {
  let st = party();
  st = add(st, DANA, LADLE).st;
  st = fillTo(st, DANA, MAX_REC - 10);
  const code = P.exportCode(rec(st, DANA));
  assert.ok(code.length <= MAX_CODE);
  assert.deepEqual(P.importExport(code).kit, rec(st, DANA).kit);
});

// ================================================================ decision 2: `applied` checked on import
const ap = (o) => ({ stats: {}, dr: 0, mana: 0, attack: null, ...o });
/** [what, crawler index, entry]: each `applied` that equipping that item could not produce. */
const BAD_APPLIED = [
  ['a stat bigger than the item gives', 0, () => ent(VISOR, { at: 'head', applied: ap({ stats: { CON: 3 }, dr: 1 }) })],
  ['a stat of the wrong sign', 0, () => ent(VISOR, { at: 'head', applied: ap({ stats: { CON: -1 }, dr: 1 }) })],
  ['a stat the item does not give', 0, () => ent(VISOR, { at: 'head', applied: ap({ stats: { STR: 1 }, dr: 1 }) })],
  ['DR bigger than the item gives', 0, () => ent(VISOR, { at: 'head', applied: ap({ stats: { CON: 2 }, dr: 5 }) })],
  ['DR of the wrong sign', 0, () => ent(VISOR, { at: 'head', applied: ap({ stats: { CON: 2 }, dr: -1 }) })],
  ['mana cut with no INT bonus', 0, () => ent(VISOR, { at: 'head', applied: ap({ stats: { CON: 2 }, mana: -3 }) })],
  [
    'mana cut past the INT bonus',
    0,
    () => ent(DUNCE_CAP, { at: 'head', applied: ap({ stats: { INT: -3 }, mana: -4 }) }),
  ],
  [
    'the review repro (STR -900, INT -900, DR -500, mana -999 on a plain ring)',
    0,
    () =>
      ent(BRONZE_RING, {
        at: 'ring',
        applied: ap({ stats: { STR: -900, INT: -900 }, dr: -500, mana: -999 }),
      }),
  ],
  [
    'an attack on an item that is not a weapon',
    0,
    () => ent(BRONZE_RING, { at: 'ring', applied: ap({ attack: { skill: 'Ladle Swing', prev: null } }) }),
  ],
  [
    'an attack.skill of __proto__',
    0,
    () => ent(SPOON, { at: 'held1', applied: ap({ stats: { STR: 1 }, attack: { skill: '__proto__', prev: null } }) }),
  ],
  [
    'an attack.skill of constructor',
    0,
    () => ent(SPOON, { at: 'held1', applied: ap({ stats: { STR: 1 }, attack: { skill: 'constructor', prev: null } }) }),
  ],
  [
    "an attack.skill that is not the weapon's skill",
    0,
    () =>
      ent(SPOON, { at: 'held1', applied: ap({ stats: { STR: 1 }, attack: { skill: 'Unarmed Combat', prev: null } }) }),
  ],
  [
    'an attack.skill not on the sheet',
    1,
    () => ent(SPOON, { at: 'held1', applied: ap({ stats: { STR: 1 }, attack: { skill: 'Ladle Swing', prev: null } }) }),
  ],
];
for (const [what, who, make] of BAD_APPLIED) {
  test(`K1-RK2 K1-AC2 an equipped item with ${what}: strict refuses; trusted moves it to the pack without applied`, () => {
    const e = make();
    const r = raw(who, who ? MARCUS : DANA, (x) => {
      x.kit.items = [e];
    });
    assert.throws(
      () => P.sanitize(clone(r)),
      (err) => err instanceof Error && err.message === 'bad',
      `strict: ${what}`,
    );
    const code = 'DCT1.' + Buffer.from(JSON.stringify(r), 'utf8').toString('base64');
    assert.throws(() => P.importExport(code), /bad/, `a DCT1. code with ${what} is refused`);
    const out = P.loadStored(clone(r));
    assert.ok(out.notes.length > 0, 'trusted gives a load note');
    const kept = out.rec.kit.items.find((x) => x.id === e.id);
    assert.ok(kept, 'trusted keeps the item');
    assert.equal(kept.at, 'pack', 'trusted moves it to the pack');
    assert.equal(kept.applied, undefined, 'trusted drops its applied');
    assert.deepEqual(out.rec.stats, P.sanitize(raw(who, 'cx')).stats, 'the stats are left as stored');
    assert.equal(Object.getPrototypeOf(out.rec.attacks), Object.getPrototypeOf({}), 'attacks keeps a plain prototype');
  });
}

test('K1-RK2 K1-AC2 an applied that equipping the item could produce is kept (clamped sizes too)', () => {
  const good = [
    ent(VISOR, { at: 'head', applied: ap({ stats: { CON: 2 }, dr: 1 }) }),
    ent(DULL_CHARM, { at: 'neck', applied: ap({ stats: { CHA: -3 } }) }),
    ent(SPOON, {
      at: 'held1',
      applied: ap({ stats: { STR: 1 }, attack: { skill: 'Ladle Swing', prev: { die: '1d6', stat: 'STR' } } }),
    }),
    ent(BRONZE_RING, { at: 'ring', applied: ap({}) }),
  ];
  const r = raw(0, DANA, (x) => {
    x.kit.items = good;
  });
  const s = P.sanitize(clone(r));
  for (const e of good) {
    const k = s.kit.items.find((x) => x.id === e.id);
    assert.equal(k.at, e.at, `${e.item.name} stays equipped`);
    assert.ok(k.applied, `${e.item.name} keeps its applied`);
  }
  const cap = raw(0, DANA, (x) => {
    x.kit.items = [ent(DUNCE_CAP, { at: 'head', applied: ap({ stats: { INT: -3 }, mana: -2 }) })];
  });
  assert.doesNotThrow(() => P.sanitize(clone(cap)), 'a mana cut within the INT bonus is kept');
  const think = raw(0, DANA, (x) => {
    x.kit.items = [ent(THINK_CAP, { at: 'head', applied: ap({ stats: { INT: 2 } }) })];
  });
  assert.doesNotThrow(() => P.sanitize(clone(think)));
});

test('K1-RK2 K1-AC2 what equip writes always passes the strict check (equip, export, import)', () => {
  let st = party();
  const v = add(st, DANA, VISOR);
  const s = add(v.st, DANA, SPOON);
  const d = add(s.st, DANA, DUNCE_CAP);
  st = step(d.st, 'equip', DANA, { itemId: s.id, slot: 'held1' }).state;
  st = step(st, 'equip', DANA, { itemId: d.id, slot: 'head' }).state;
  st = step(st, 'equip', DANA, { itemId: v.id, slot: 'head' }).state;
  const r = rec(st, DANA);
  assert.doesNotThrow(() => P.sanitize(clone(r)));
  assert.deepEqual(P.importExport(P.exportCode(r)).kit, r.kit);
});

// ================================================================ decision 3: players can't raise their own level
test('K1-RK3 a player edit of level upward is forbidden; downward applies; the GM may raise it', () => {
  let st = party();
  const l0 = rec(st, DANA).state.level;
  refuse(st, cop(st, 'edit', DANA, { field: 'level', value: l0 + 1 }), 'forbidden', { actor: P1 });
  refuse(st, cop(st, 'edit', DANA, { field: 'level', value: 99 }), 'forbidden', { actor: P1 });
  st = step(st, 'edit', DANA, { field: 'level', value: l0 + 3 }, { actor: GM }).state;
  assert.equal(rec(st, DANA).state.level, l0 + 3);
  st = step(st, 'edit', DANA, { field: 'level', value: l0 + 1 }, { actor: P1 }).state;
  assert.equal(rec(st, DANA).state.level, l0 + 1, 'a player may lower it');
});

// ================================================================ decision 4: no rerolling the server's dice
const asPlayerStep = (st, cid, seat) => {
  const s = clone(st);
  s.undo[cid][s.undo[cid].length - 1].by = seat;
  return s;
};

test('K1-RK4 K1-AC5 a player undo of their own advance step is invalid; the GM may undo it', () => {
  const st = party((r) => {
    skill(r, 'Survival').tick = true;
  });
  const out = step(st, 'advance', DANA, { when: 'session' }, { actor: P1, rng: d20(2) });
  assert.equal(skill(rec(out.state, DANA), 'Survival').rk, 3, 'fixture: a failed check');
  refuse(out.state, cop(out.state, 'undo', DANA), 'invalid', { actor: P1 });
  const back = undoOp(out.state, DANA, { actor: GM }).state;
  assert.deepEqual(rec(back, DANA), rec(st, DANA), 'the GM undo restores the record');
});

test('K1-RK4 K1-AC5 a player undo of a lootRoll or levelUp step is invalid; the GM may undo them', () => {
  const st = party();
  const loot = asPlayerStep(step(st, 'lootRoll', DANA, { table: clone(TABLE) }).state, DANA, 's1');
  refuse(loot, cop(loot, 'undo', DANA), 'invalid', { actor: P1 });
  assert.deepEqual(rec(undoOp(loot, DANA, { actor: GM }).state, DANA), rec(st, DANA));
  const lv = asPlayerStep(apply(st, pop('levelUp', { cids: [DANA], reason: 'hours' })).state, DANA, 's1');
  refuse(lv, cop(lv, 'undo', DANA), 'invalid', { actor: P1 });
  assert.deepEqual(rec(undoOp(lv, DANA, { actor: GM }).state, DANA), rec(st, DANA));
});

test('K1-RK4 K1-AC5 a player still undoes their own non-dice K op (itemUse, wealth)', () => {
  let st = party();
  st = step(st, 'wealth', DANA, { field: 'gold', delta: 4 }, { actor: P1 }).state;
  const back = undoOp(st, DANA, { actor: P1 }).state;
  assert.equal(rec(back, DANA).kit.gold, 0);
});

// ================================================================ decision 5: gifts
/** Dana (seat s1) holds 3 Brass Ladles; Marcus (seat s2) has one change of his own (+5 gold) on his undo stack. */
function giftParty() {
  let st = party((r) => {
    r.kit.items = [ent(LADLE, { id: 'kladle', qty: 3, note: 'dented' })];
  });
  st = step(st, 'wealth', MARCUS, { field: 'gold', delta: 5 }, { actor: P2 }).state;
  return st;
}

test('K1-RK5 K1-AC3 itemGive: only the giver gets an undo step, carrying pair { cid, itemId, qty }', () => {
  const st = giftParty();
  const out = step(st, 'itemGive', DANA, { itemId: 'kladle', to: MARCUS, qty: 2 }, { actor: P1 });
  assert.equal(undos(out.state, DANA).length, undos(st, DANA).length + 1, 'the giver gets one undo step');
  const pair = undos(out.state, DANA).at(-1).pair;
  assert.ok(pair, 'the giver step carries pair');
  assert.equal(pair.cid, MARCUS);
  assert.equal(pair.itemId, out.result.itemId);
  assert.equal(pair.qty, 2);
  assert.ok(byId(out.state, MARCUS, out.result.itemId), 'result.itemId is the receiver entry');
  assert.deepEqual(undos(out.state, MARCUS), undos(st, MARCUS), "the receiver's undo stack is untouched");
  assert.equal(find(out.state, MARCUS).ver, out.state.version, 'the receiver gets ver');
  assert.equal(logs(out.state, MARCUS).length, logs(st, MARCUS).length + 1, 'the receiver gets a log line');
  assert.deepEqual([...out.changed].sort(), [DANA, MARCUS].sort());
});

test('K1-RK5 K1-AC5 after being given something, the receiving player can still undo their own earlier change', () => {
  const st = giftParty();
  const given = step(st, 'itemGive', DANA, { itemId: 'kladle', to: MARCUS, qty: 2 }, { actor: P1 }).state;
  const back = undoOp(given, MARCUS, { actor: P2 }).state;
  assert.equal(rec(back, MARCUS).kit.gold, 0, "Marcus's +5 gold is undone");
});

for (const [who, actor] of [
  ['the giving player', P1],
  ['the GM', GM],
]) {
  test(`K1-RK5 K1-AC5 undo of a gift by ${who}: the giver is restored and the receiver loses the item`, () => {
    const st = giftParty();
    const dana0 = clone(rec(st, DANA));
    const marcus0 = clone(rec(st, MARCUS));
    const given = step(st, 'itemGive', DANA, { itemId: 'kladle', to: MARCUS, qty: 2 }, { actor: P1 }).state;
    const out = undoOp(given, DANA, { actor });
    assert.deepEqual(rec(out.state, DANA), dana0, 'the giver record is restored exactly');
    assert.deepEqual(rec(out.state, MARCUS).kit, marcus0.kit, 'the receiver kit is as before the gift');
    assert.deepEqual(noStamp(rec(out.state, MARCUS)), noStamp(marcus0), 'nothing else of the receiver changes');
    assert.ok(out.changed.includes(MARCUS), 'the receiver is in changed');
    assert.equal(find(out.state, MARCUS).ver, out.state.version, 'the receiver gets ver');
  });
}

test('K1-RK5 K1-AC5 the gift undo works after the receiver changed something else, if they still hold the item', () => {
  const st = giftParty();
  let s = step(st, 'itemGive', DANA, { itemId: 'kladle', to: MARCUS, qty: 2 }, { actor: P1 }).state;
  const gotId = items(s, MARCUS)[0].id;
  s = step(s, 'wealth', MARCUS, { field: 'gold', delta: 7 }, { actor: P2 }).state;
  const out = undoOp(s, DANA, { actor: P1 });
  assert.equal(byId(out.state, DANA, 'kladle').qty, 3, 'the giver has all 3 back');
  assert.equal(byId(out.state, MARCUS, gotId), undefined, 'the receiver no longer has the ladles');
  assert.equal(rec(out.state, MARCUS).kit.gold, 12, "the receiver's later change stays");
});

test('K1-RK5 K1-AC5 the gift undo takes only qty back when the receiver holds more of that entry', () => {
  const st = giftParty();
  let s = step(st, 'itemGive', DANA, { itemId: 'kladle', to: MARCUS, qty: 2 }, { actor: P1 }).state;
  const gotId = items(s, MARCUS)[0].id;
  s = step(s, 'itemEdit', MARCUS, { itemId: gotId, qty: 5 }, { actor: P2 }).state;
  const out = undoOp(s, DANA, { actor: P1 });
  assert.equal(byId(out.state, MARCUS, gotId).qty, 3, '5 - 2 = 3 left with the receiver');
  assert.equal(byId(out.state, DANA, 'kladle').qty, 3);
});

test('K1-RK5 K1-AC5 the gift undo is stale when the receiver no longer holds that many', () => {
  const st = giftParty();
  const given = step(st, 'itemGive', DANA, { itemId: 'kladle', to: MARCUS, qty: 2 }, { actor: P1 }).state;
  const gotId = items(given, MARCUS)[0].id;
  const dropped = step(given, 'itemRemove', MARCUS, { itemId: gotId, qty: 1 }, { actor: P2 }).state;
  refuse(dropped, cop(dropped, 'undo', DANA), 'stale', { actor: P1 });
  refuse(dropped, cop(dropped, 'undo', DANA), 'stale', { actor: GM });
  const onward = step(given, 'itemGive', MARCUS, { itemId: gotId, to: SAM }, { actor: P2 }).state;
  refuse(onward, cop(onward, 'undo', DANA), 'stale', { actor: P1 });
});

test('K1-RK5 K1-AC5 a removed receiver is skipped: the gift undo restores the giver alone', () => {
  const st = giftParty();
  const dana0 = clone(rec(st, DANA));
  let s = step(st, 'itemGive', DANA, { itemId: 'kladle', to: MARCUS, qty: 2 }, { actor: P1 }).state;
  s = apply(s, pop('remove', { cid: MARCUS })).state;
  const out = undoOp(s, DANA, { actor: P1 });
  assert.deepEqual(rec(out.state, DANA), dana0);
  assert.equal(find(out.state, MARCUS), undefined);
});

test('K1-RK5 K1-AC5 the receiving player cannot undo the gift from their side', () => {
  const st = party((r) => {
    r.kit.items = [ent(LADLE, { id: 'kladle', qty: 3 })];
  });
  const given = step(st, 'itemGive', DANA, { itemId: 'kladle', to: MARCUS }, { actor: P1 }).state;
  // Marcus has no undo step of his own: nothing to undo (invalid), and never the gift
  refuse(given, cop(given, 'undo', MARCUS), ['invalid', 'forbidden'], { actor: P2 });
});

// ================================================================ decision 6: skillRemove / customWeapon vs applied.attack
function spoonParty() {
  const st = party();
  const s = add(st, DANA, SPOON);
  const eq = step(s.st, 'equip', DANA, { itemId: s.id, slot: 'held1' }).state;
  assert.deepEqual(rec(eq, DANA).attacks['Ladle Swing'], { die: '1d8', stat: 'STR' }, 'fixture: the spoon sets it');
  return { st: eq, id: s.id };
}

test('K1-RK6 K1-AC4 skillRemove on a skill an equipped weapon sets clears applied.attack; unequip writes nothing back', () => {
  const { st, id } = spoonParty();
  const rm = step(st, 'skillRemove', DANA, { name: 'Ladle Swing' }).state;
  assert.ok(!byId(rm, DANA, id).applied.attack, 'applied.attack is cleared');
  assert.doesNotThrow(() => P.sanitize(clone(rec(rm, DANA))), 'the record still passes strict sanitize');
  const off = step(rm, 'stow', DANA, { itemId: id, to: 'pack' }).state;
  assert.equal(Object.hasOwn(rec(off, DANA).attacks, 'Ladle Swing'), false, 'no orphan custom weapon');
  assert.equal(skill(rec(off, DANA), 'Ladle Swing'), undefined);
});

test('K1-RK6 K1-AC4 customWeapon on a skill an equipped weapon sets clears applied.attack; unequip keeps the GM line', () => {
  const { st, id } = spoonParty();
  const cw = step(st, 'customWeapon', DANA, { name: 'Ladle Swing', die: '1d10', stat: 'DEX', range: 'Melee' }).state;
  assert.ok(!byId(cw, DANA, id).applied.attack, 'applied.attack is cleared');
  const off = step(cw, 'stow', DANA, { itemId: id, to: 'pack' }).state;
  assert.deepEqual(rec(off, DANA).attacks['Ladle Swing'], { die: '1d10', stat: 'DEX' }, 'the custom weapon stays');
  assert.equal(rec(off, DANA).stats.STR.enh, rec(party(), DANA).stats.STR.enh, 'the stat bonus still comes off');
});

// ================================================================ decision 7: advancement max rank, learn
test('K1-RK7 K1-AC3 advancement respects a skill maximum rank: a ticked Heal (max 1) stays at 1', () => {
  const st = party((r) => {
    skill(r, 'Heal').tick = true;
  });
  for (const when of ['floor', 'session']) {
    let out = null;
    try {
      out = A.applyOp(st, cop(st, 'advance', DANA, { when }), ctxOf({ rng: d20(20) }));
    } catch (e) {
      assert.equal(e.message, 'invalid', `${when}: refused only as invalid (nothing to roll)`);
      continue;
    }
    assert.equal(skill(rec(out.state, DANA), 'Heal').rk, 1, `${when}: Heal stays at rank 1`);
    assert.ok(!out.result.rolls.some((x) => x.n === 'Heal' && x.up), `${when}: no rank gained for Heal`);
  }
});

test('K1-RK7 K1-AC3 learn matches a book skill case-insensitively and takes its book stat and kind', () => {
  const st = party((r) => {
    r.state.untried = ['swimming'];
  });
  const out = step(st, 'advance', DANA, { when: 'session', learn: 'swimming' });
  const got = rec(out.state, DANA).skills.find((s) => s.n.toLowerCase() === 'swimming');
  assert.ok(got, 'the skill is learned');
  const book = R.SKILLS.Swimming;
  assert.equal(got.n, 'Swimming', 'the book name');
  assert.equal(got.st, book[0]);
  assert.equal(got.kind, book[1]);
  assert.equal(got.rk, 1);
  assert.equal(got.bk, 1, 'a book skill');
});

test('K1-RK7 K1-AC3 learn keeps a spell as a Spell skill', () => {
  const spell = R.SPELL_NAMES.find((n) => !rec(party(), DANA).skills.some((s) => s.n === n));
  const st = party((r) => {
    r.state.untried = [spell.toLowerCase()];
  });
  const out = step(st, 'advance', DANA, { when: 'session', learn: spell.toLowerCase() });
  const got = rec(out.state, DANA).skills.find((s) => s.n.toLowerCase() === spell.toLowerCase());
  assert.ok(got, `${spell} is learned`);
  assert.equal(got.kind, 'Spell');
});

for (const bad of ['__proto__', 'constructor', 'prototype']) {
  test(`K1-RK7 K1-AC3 learn refuses the reserved name ${bad} (invalid)`, () => {
    const st = party();
    const s = clone(st);
    rec(s, DANA).state.untried = [bad];
    refuse(s, cop(s, 'advance', DANA, { when: 'session', learn: bad }), 'invalid');
  });
}

// ================================================================ review N2: equipping one of a stack splits it
test('K1-RN2 K1-AC3 equip one of a pack stack: one is equipped (benefits once), the rest stay in the pack', () => {
  const st = party((r) => {
    r.kit.items = [ent(VISOR, { id: 'kvisors', qty: 3, note: 'spares' })];
  });
  const con0 = rec(st, DANA).stats.CON.enh;
  const out = step(st, 'equip', DANA, { itemId: 'kvisors', slot: 'head' });
  const all = byName(out.state, DANA, 'Tin Visor');
  assert.equal(all.length, 2, 'the stack is split in two entries');
  const on = all.find((e) => e.at === 'head');
  const rest = all.find((e) => e.at !== 'head');
  assert.equal(on.qty, 1);
  assert.equal(rest.qty, 2);
  assert.equal(rest.at, 'pack');
  assert.equal(rest.note, 'spares');
  assert.equal(rest.applied, undefined);
  assert.equal(rec(out.state, DANA).stats.CON.enh, con0 + 2, 'the benefit is applied once');
  assert.doesNotThrow(() => P.sanitize(clone(rec(out.state, DANA))));
  const back = undoOp(out.state, DANA).state;
  assert.deepEqual(rec(back, DANA), rec(st, DANA), 'undo puts the stack back');
});

test('K1-RN2 K1-AC3 equip one of a Hotlist stack: the rest stay on the Hotlist', () => {
  const st = party((r) => {
    r.kit.items = [ent(BRONZE_RING, { id: 'krings', qty: 4, at: 'hot' })];
  });
  const out = step(st, 'equip', DANA, { itemId: 'krings', slot: 'ring' });
  const all = byName(out.state, DANA, 'Bronze Band');
  assert.deepEqual(all.map((e) => [e.at, e.qty]).sort(), [
    ['hot', 3],
    ['ring', 1],
  ]);
});

test('K1-RN2 K1-AC3 equip that splits a stack with 100 entries is refused cap; a single item still equips', () => {
  const st = party((r) => {
    r.kit.items = [
      ent(BRONZE_RING, { id: 'krings', qty: 2 }),
      ent(VISOR, { id: 'kvisor' }),
      ...Array.from({ length: 98 }, (_, i) => ent(pebble(i))),
    ];
  });
  assert.equal(items(st, DANA).length, 100);
  refuse(st, cop(st, 'equip', DANA, { itemId: 'krings', slot: 'ring' }), 'cap');
  const out = step(st, 'equip', DANA, { itemId: 'kvisor', slot: 'head' });
  assert.equal(byId(out.state, DANA, 'kvisor').at, 'head');
  assert.ok(!isDeepStrictEqual(rec(out.state, DANA), rec(st, DANA)));
});
