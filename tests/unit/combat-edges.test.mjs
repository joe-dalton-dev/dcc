// SPEC workstream M, slice M1, AC9 (hostile input) and the edges of DCCCombat.apply's contract: pure (never changes
// its input), never throws anything but Error('invalid') or Error('not_found'), markup kept as text, `__proto__` keys
// and 1 MB strings refused without polluting Object.prototype. Written from docs/SPEC.md before the code exists.
// Monsters are invented ("Test Mob", "Brass Drone", "Cog Hound").
//
// Readings (kept loose here):
//   R1. ctx.now for DCCCombat.apply is a function returning epoch ms (see combat.test.mjs R1).
//   R2. A hostile letter or field name (`__proto__`, `constructor`, an object) may be refused `invalid` or
//       `not_found`; either is fine as long as nothing else is thrown and nothing is polluted.
// Run: node --test tests/unit/combat-edges.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  C,
  TEST_MOB,
  BRASS_DRONE,
  COG_HOUND,
  clone,
  DANA,
  party,
  mobOf,
  fop,
  apply,
  refuse,
  startOp,
  start,
  cctx,
  deepFreeze,
  capply,
  constRng,
  A,
  ctxOf,
  DAMAGE_TYPE as DT,
} from '../support/combat-fixtures.mjs';

const MARKUP = '<img src=x onerror=alert(1)>';
const MB = 'x'.repeat(1024 * 1024);
const BOTH = ['invalid', 'not_found'];
const notPolluted = () => {
  assert.equal({}.polluted, undefined, 'Object.prototype was polluted');
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal({}.isAdmin, undefined);
};
const withProto = (extra) => JSON.parse(`{${extra}, ${JSON.stringify(clone(TEST_MOB)).slice(1)}`);

// ================================================================ markup is data
test('M1-AC9 a monster name with markup is kept exactly as text in the mob and the player view', () => {
  const m = { ...clone(TEST_MOB), name: `Test Mob ${MARKUP}`.slice(0, 60) };
  const st = start(party(), { entries: [{ monster: m, count: 1 }] });
  assert.equal(mobOf(st, 'A').name, m.name);
  assert.ok(Object.values(C().playerView(st.fight).mobs[0]).includes(m.name));
});

test('M1-AC9 notes, fight names and declaration notes with markup are kept as typed', () => {
  let st = start(party(), { name: `Brawl ${MARKUP}`.slice(0, 60) });
  assert.equal(st.fight.name, `Brawl ${MARKUP}`.slice(0, 60));
  st = apply(st, fop('mobEdit', { letter: 'A', field: 'note', value: MARKUP })).state;
  assert.equal(mobOf(st, 'A').note, MARKUP);
  st = apply(st, fop('mobDeclare', { letter: 'B', attack: -1, targets: [DANA], note: `"${MARKUP}"` })).state;
  assert.equal(mobOf(st, 'B').declared[0].note, `"${MARKUP}"`);
  const t = { ...clone(TEST_MOB), attacks: [{ ...clone(TEST_MOB.attacks[0]), name: '<b>Slam</b>' }] };
  const s2 = start(party(), { entries: [{ monster: t, count: 1 }] });
  const d = apply(s2, fop('mobDeclare', { letter: 'A', attack: 0, targets: [], note: '' })).state;
  assert.equal(mobOf(d, 'A').declared[0].name, '<b>Slam</b>');
});

// ================================================================ __proto__ and 1 MB strings
test('M1-AC9 a monster with __proto__ or constructor keys is refused invalid, Object.prototype untouched', () => {
  const evil = [
    withProto('"__proto__": { "polluted": "yes", "isAdmin": true }'),
    withProto('"constructor": { "prototype": { "polluted": "yes" } }'),
    { ...clone(TEST_MOB), hb: JSON.parse('{ "slots": 2, "each": 1, "__proto__": { "polluted": "yes" } }') },
    { ...clone(TEST_MOB), attacks: [JSON.parse('{ "name": "Slam", "dmg": "1d4", "__proto__": { "polluted": 1 } }')] },
  ];
  const st = start(party());
  for (const m of evil) {
    refuse(party(), startOp({ entries: [{ monster: m, count: 1 }] }), 'invalid');
    refuse(st, fop('mobAdd', { monster: m, count: 1 }), 'invalid');
    capply(null, startOp({ entries: [{ monster: m, count: 1 }] }), cctx(), 'invalid');
    notPolluted();
  }
  // A __proto__ key on the entry (not the monster): the spec pins only the monster; refused or ignored, never polluting
  const entry = JSON.parse(`{ "monster": ${JSON.stringify(TEST_MOB)}, "count": 1, "__proto__": { "polluted": 1 } }`);
  try {
    A.applyOp(party(), startOp({ entries: [entry] }), ctxOf());
  } catch (e) {
    assert.ok(['invalid'].includes(e.message), `only invalid, got ${e.message}`);
  }
  notPolluted();
});

test('M1-AC9 an op with __proto__ keys is refused or ignored without pollution', () => {
  const st = start(party());
  const ops = [
    JSON.parse(
      '{ "opId": "op-proto-1", "type": "mobEdit", "letter": "A", "field": "__proto__", "value": { "polluted": 1 } }',
    ),
    JSON.parse('{ "opId": "op-proto-2", "type": "mobEdit", "letter": "__proto__", "field": "note", "value": "x" }'),
    JSON.parse('{ "opId": "op-proto-3", "type": "mobEdit", "letter": "constructor", "field": "note", "value": "x" }'),
    JSON.parse('{ "opId": "op-proto-4", "type": "mobHeal", "letter": { "__proto__": { "polluted": 1 } }, "slots": 1 }'),
    JSON.parse(
      '{ "opId": "op-proto-5", "type": "mobDeclare", "letter": "A", "attack": 0, "targets": ["__proto__"], "note": "" }',
    ),
    JSON.parse('{ "opId": "op-proto-6", "type": "fightStep", "to": "__proto__" }'),
  ];
  for (const op of ops) {
    refuse(st, op, BOTH);
    capply(clone(st.fight), op, cctx(), BOTH);
    notPolluted();
  }
});

test('M1-AC9 1 MB strings in a monster or an op are refused invalid without throwing anything else', () => {
  const big = [
    { ...clone(TEST_MOB), name: MB },
    { ...clone(TEST_MOB), where: MB },
    { ...clone(TEST_MOB), loot: MB },
    { ...clone(TEST_MOB), attacks: [{ ...clone(TEST_MOB.attacks[0]), dmg: MB }] },
    { ...clone(TEST_MOB), special: [{ name: 'Hum', text: MB }] },
  ];
  for (const m of big) {
    refuse(party(), startOp({ entries: [{ monster: m, count: 1 }] }), 'invalid');
    capply(null, startOp({ entries: [{ monster: m, count: 1 }] }), cctx(), 'invalid');
  }
  const st = start(party());
  refuse(party(), startOp({ name: MB }), 'invalid');
  refuse(party(), startOp({ encounterId: MB }), 'invalid');
  refuse(st, fop('mobEdit', { letter: 'A', field: 'note', value: MB }), 'invalid');
  refuse(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [], note: MB }), 'invalid');
  refuse(st, fop('mobDamage', { letter: 'A', amount: 1, [DT]: MB }), 'invalid');
  refuse(st, fop('mobDamage', { letter: MB, amount: 1, [DT]: '' }), BOTH);
});

test('M1-AC9 deeply nested and odd values in a monster are refused invalid', () => {
  let deep = {};
  const root = deep;
  for (let i = 0; i < 50; i++) deep = deep.x = {};
  const odd = [
    null,
    [],
    42,
    'Test Mob',
    { ...clone(TEST_MOB), move: root },
    { ...clone(TEST_MOB), hb: { slots: NaN, each: 1 } },
    { ...clone(TEST_MOB), hb: { slots: Infinity, each: 1 } },
    { ...clone(TEST_MOB), hb: { slots: '4', each: 1 } },
    { ...clone(TEST_MOB), level: -1 },
    { ...clone(TEST_MOB), attacks: Array.from({ length: 9 }, () => clone(TEST_MOB.attacks[0])) },
  ];
  for (const m of odd) {
    refuse(party(), startOp({ entries: [{ monster: m, count: 1 }] }), 'invalid');
    capply(null, startOp({ entries: [{ monster: m, count: 1 }] }), cctx(), 'invalid');
  }
});

// ================================================================ DCCCombat.apply: only Error(code), never mutates
test('M1-AC9 DCCCombat.apply throws only Error(invalid) for ops that are not op objects or not fight ops', () => {
  for (const op of [
    null,
    undefined,
    42,
    'fightStart',
    [],
    {},
    { type: 'roll' },
    { type: '__proto__' },
    { type: 'toString' },
  ])
    capply(null, op, cctx(), 'invalid');
  const f = C().apply(null, startOp(), cctx()).fight;
  for (const op of [
    null,
    [],
    { type: 'fightStart' },
    { type: 'mobHeal' },
    { type: 'mobRoll', letter: 'A', index: null },
  ])
    capply(f, op, cctx(), BOTH);
  notPolluted();
});

test('M1-AC9 DCCCombat.apply never mutates the fight, the op or the monster records (frozen inputs)', () => {
  const ctx = cctx({ rng: constRng(0.3) });
  const op0 = deepFreeze(
    startOp({
      entries: [
        { monster: clone(TEST_MOB), count: 2 },
        { monster: clone(BRASS_DRONE), count: 1 },
        { monster: clone(COG_HOUND), count: 1 },
      ],
    }),
  );
  let f = C().apply(null, op0, ctx).fight;
  const ops = [
    fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' }),
    fop('mobRoll', { letter: 'A', index: 0 }),
    fop('mobDamage', { letter: 'B', amount: 9, [DT]: 'Holy' }),
    fop('mobHeal', { letter: 'B', slots: 1 }),
    fop('mobEdit', { letter: 'C', field: 'dr', value: 4 }),
    fop('mobAdd', { monster: clone(TEST_MOB), count: 1 }),
    fop('fightStep', { to: 'next' }),
    fop('fightStep', { to: 'next' }),
    fop('fightStep', { to: 'next' }),
    fop('fightStep', { to: 'next' }),
    fop('fightUndo'),
    fop('mobDamage', { letter: 'D', amount: 999, [DT]: '' }),
    fop('fightEnd'),
  ];
  for (const op of ops) {
    const before = clone(f);
    deepFreeze(f);
    deepFreeze(op);
    const out = C().apply(f, op, ctx);
    assert.deepEqual(f, before, `${op.type} changed its input`);
    assert.ok(Array.isArray(out.crawlers) && Array.isArray(out.log) && out.result && typeof out.result === 'object');
    f = out.fight;
  }
  assert.equal(f, null);
});

test('M1-AC9 a refused applyOp of a hostile op leaves the whole state unchanged', () => {
  const st = start(party());
  refuse(
    st,
    { opId: 'op-h-1', type: 'mobDamage', letter: 'A', amount: 1, [DT]: 'x', mode: { toString: 1 } },
    'invalid',
  );
  refuse(st, { opId: 'op-h-2', type: 'mobDeclare', letter: 'A', attack: 0, targets: [{}], note: '' }, 'invalid');
  refuse(st, { opId: 'op-h-3', type: 'mobRoll', letter: 'A', index: 0, typed: [{ valueOf: 3 }] }, 'invalid');
  notPolluted();
});
