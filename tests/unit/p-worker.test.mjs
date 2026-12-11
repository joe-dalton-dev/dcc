// SPEC workstream P, "P coverage and tests": src/worker/schema.js parses the new and amended ops strictly, and
// src/worker/party/authz.js lets only the GM send popAward and popLoss (the other new ops: the crawler's owner or the
// GM). From the op table in docs/SPEC.md "## Workstream P"; every crawler op carries cid and base.
//
// Readings where the spec is open (assertions on these are kept loose):
//   R1  `effect` may be checked by schema.js against the catalogue ids or left to the reducer; only its type and a
//       missing value are tested here. `reasons` repeated (not distinct) may be refused by either layer, so it is
//       not tested here (p-actions.test.mjs tests the reducer refuses it).
//   R2  `reason` and `reasons` are the closed AWARDS / LOSSES id lists, so an unknown id is refused by schema.js.
// Run: node --test tests/unit/p-worker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, view, workerModule } from '../support/f3-readings.mjs';

const schema = await load(workerModule('schema.js'), import.meta.url);
const authz = await load(workerModule('party/authz.js'), import.meta.url);
const parseOp = (o) => need(schema, 'parseOp', 'src/worker/schema.js')(o);
const parseMsg = (t) => need(schema, 'parseClientMessage', 'src/worker/schema.js')(t);
const authorize = (a, o, v) => need(authz, 'authorize', 'src/worker/party/authz.js')(a, o, v);

let seq = 0;
const op = (type, fields = {}, { cid = 'c1', base = 3 } = {}) => ({
  opId: `p-op-${String(++seq).padStart(6, '0')}-t`,
  type,
  cid,
  base,
  ...fields,
});
function ok(o, what) {
  const out = parseOp(o);
  assert.equal(out.ok, true, `${what}: should be accepted, got ${JSON.stringify(out)}`);
  assert.deepEqual(out.value, o, `${what}: value is the op`);
}
function bad(o, what) {
  const out = parseOp(o);
  assert.equal(out.ok, false, `${what}: should be refused`);
  assert.equal(out.code, 'invalid', `${what}: code`);
}
const without = (o, key) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
const ROLL = { kind: 'skill', name: 'Survival', untrained: false, adv: false, dis: false, mod: 0, target: null };

// ================================================================ schema.js
test('P schema effectAdd: effect, rounds? 1..99, text? up to 40', () => {
  ok(op('effectAdd', { effect: 'poisoned' }), 'catalogue id');
  ok(op('effectAdd', { effect: 'fatigued' }), 'reminder id');
  ok(op('effectAdd', { effect: 'enraged', rounds: 1 }), 'rounds 1');
  ok(op('effectAdd', { effect: 'enraged', rounds: 99 }), 'rounds 99');
  ok(op('effectAdd', { effect: 'custom', text: 'x'.repeat(40), rounds: 3 }), 'custom with 40 characters');
  bad(op('effectAdd', {}), 'no effect');
  bad(op('effectAdd', { effect: 7 }), 'effect a number');
  bad(op('effectAdd', { effect: 'enraged', rounds: 0 }), 'rounds 0');
  bad(op('effectAdd', { effect: 'enraged', rounds: 100 }), 'rounds 100');
  bad(op('effectAdd', { effect: 'enraged', rounds: 1.5 }), 'rounds 1.5');
  bad(op('effectAdd', { effect: 'enraged', rounds: '2' }), 'rounds text');
  bad(op('effectAdd', { effect: 'custom', text: 'x'.repeat(41) }), 'text 41');
  bad(op('effectAdd', { effect: 'custom', text: 5 }), 'text a number');
  bad(op('effectAdd', { effect: 'poisoned', extra: 1 }), 'unknown key');
  bad(without(op('effectAdd', { effect: 'poisoned' }), 'base'), 'no base');
  bad(without(op('effectAdd', { effect: 'poisoned' }), 'cid'), 'no cid');
});

test('P schema effectRemove: index 0..29', () => {
  ok(op('effectRemove', { index: 0 }), 'index 0');
  ok(op('effectRemove', { index: 29 }), 'index 29');
  for (const index of [30, -1, 1.5, '0', undefined])
    bad(op('effectRemove', index === undefined ? {} : { index }), `index ${index}`);
  bad(op('effectRemove', { index: 0, effect: 'x' }), 'unknown key');
});

test('P schema cleanUp: no fields', () => {
  ok(op('cleanUp'), 'cleanUp');
  bad(op('cleanUp', { rounds: 1 }), 'unknown key');
  bad(without(op('cleanUp'), 'base'), 'no base');
});

test('P schema popAward: reason an AWARDS id, note? up to 60 (R2)', () => {
  for (const reason of ['weapon', 'charisma', 'entertaining', 'event']) ok(op('popAward', { reason }), reason);
  ok(op('popAward', { reason: 'event', note: 'n'.repeat(60) }), 'note 60');
  bad(op('popAward', { reason: 'event', note: 'n'.repeat(61) }), 'note 61');
  bad(op('popAward', { reason: 'nope' }), 'unknown reason');
  bad(op('popAward', { reason: 'boring' }), 'a loss id');
  bad(op('popAward', {}), 'no reason');
  bad(op('popAward', { reason: 'event', delta: 5 }), 'unknown key');
});

test('P schema popLoss: reasons 1..5 LOSSES ids (R2)', () => {
  ok(op('popLoss', { reasons: ['boring'] }), 'one');
  ok(op('popLoss', { reasons: ['plainWeapon', 'lowCharisma', 'boring', 'earlyStairs', 'grinding'] }), 'all five');
  bad(op('popLoss', { reasons: [] }), 'none');
  bad(op('popLoss', { reasons: ['plainWeapon', 'lowCharisma', 'boring', 'earlyStairs', 'grinding', 'boring'] }), 'six');
  bad(op('popLoss', { reasons: ['nope'] }), 'unknown');
  bad(op('popLoss', { reasons: ['weapon'] }), 'an award id');
  bad(op('popLoss', { reasons: 'boring' }), 'not a list');
  bad(op('popLoss', {}), 'missing');
  bad(op('popLoss', { reasons: ['boring'], note: 'x' }), 'unknown key');
});

test('P schema roll: show? a boolean', () => {
  ok(op('roll', { ...ROLL, show: true }), 'show true');
  ok(op('roll', { ...ROLL, show: false }), 'show false');
  ok(op('roll', ROLL), 'no show');
  bad(op('roll', { ...ROLL, show: 'yes' }), 'show text');
  bad(op('roll', { ...ROLL, show: 1 }), 'show 1');
});

test('P schema degree: pick? self, party, two or one', () => {
  for (const pick of ['self', 'party', 'two', 'one']) ok(op('degree', { logId: 'l1-2-0', degree: 'crit', pick }), pick);
  ok(op('degree', { logId: 'l1-2-0', degree: 'success' }), 'no pick');
  bad(op('degree', { logId: 'l1-2-0', degree: 'crit', pick: 'mine' }), 'unknown pick');
  bad(op('degree', { logId: 'l1-2-0', degree: 'crit', pick: 2 }), 'pick a number');
});

test('P schema the new ops arrive in an op frame', () => {
  const out = parseMsg(JSON.stringify({ type: 'op', op: op('cleanUp') }));
  assert.equal(out.ok, true, JSON.stringify(out));
  const out2 = parseMsg(JSON.stringify({ type: 'op', op: op('popLoss', { reasons: ['boring'] }) }));
  assert.equal(out2.ok, true, JSON.stringify(out2));
});

// ================================================================ authz.js
const VIEW = view([
  { id: 'c1', owner: 's1' },
  { id: 'c2', owner: 's2' },
  { id: 'c3', owner: '' },
]);
const GM = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const P1 = { role: ROLE.player, seat: 's1', label: 'one' };
const P9 = { role: ROLE.player, seat: 's9', label: 'nine' };
const SAMPLE = {
  effectAdd: { effect: 'poisoned' },
  effectRemove: { index: 0 },
  cleanUp: {},
  popAward: { reason: 'entertaining' },
  popLoss: { reasons: ['boring'] },
};
const decide = (actor, o) => {
  const before = structuredClone(VIEW);
  const out = authorize(actor, o, VIEW);
  assert.deepEqual(VIEW, before, 'authorize never changes the view');
  return out;
};

for (const type of ['popAward', 'popLoss']) {
  test(`P5-AC1 P5-AC2 authz ${type}: GM only`, () => {
    for (const cid of ['c1', 'c2', 'c3'])
      assert.deepEqual(decide(GM, op(type, SAMPLE[type], { cid })), { ok: true }, cid);
    for (const cid of ['c1', 'c2', 'c3']) {
      const out = decide(P1, op(type, SAMPLE[type], { cid }));
      assert.equal(out.ok, false, `player on ${cid}`);
      assert.equal(out.code, 'forbidden', `player on ${cid}`);
    }
    assert.equal(decide(P9, op(type, SAMPLE[type], { cid: 'c3' })).code, 'forbidden');
  });
}

for (const type of ['effectAdd', 'effectRemove', 'cleanUp']) {
  test(`P1 authz ${type}: the owner or the GM`, () => {
    for (const cid of ['c1', 'c2', 'c3'])
      assert.deepEqual(decide(GM, op(type, SAMPLE[type], { cid })), { ok: true }, cid);
    assert.deepEqual(decide(P1, op(type, SAMPLE[type], { cid: 'c1' })), { ok: true }, 'owner');
    for (const cid of ['c2', 'c3']) assert.equal(decide(P1, op(type, SAMPLE[type], { cid })).code, 'forbidden', cid);
    assert.equal(decide(P9, op(type, SAMPLE[type], { cid: 'c1' })).code, 'forbidden', 'a player with no crawler');
  });
}

test('P4 authz roll with show and degree with pick: the owner or the GM, as before', () => {
  assert.deepEqual(decide(P1, op('roll', { ...ROLL, show: true }, { cid: 'c1' })), { ok: true });
  assert.deepEqual(decide(P1, op('degree', { logId: 'l1', degree: 'crit', pick: 'party' }, { cid: 'c1' })), {
    ok: true,
  });
  assert.equal(
    decide(P1, op('degree', { logId: 'l1', degree: 'crit', pick: 'party' }, { cid: 'c2' })).code,
    'forbidden',
  );
});
