// SPEC H2-AC6 and H "Interfaces" under Node: src/worker/party/authz.js (`assign` and the amended player `import`;
// gate 100% of branches, "every role x op, assign and player import added") and src/worker/schema.js (the `assign` op,
// parseMemberBody, parseCreateBody; gate 95%). Shapes as in tests/support/f3-readings.mjs (R3 roles, R4 the view,
// R5 bodies as text). Test writer's readings (listed in the H2 test report):
//   U1 `assign` is a crawler op: { opId, type: 'assign', cid, base, email }, email a string ('' unassigns, at most
//      254 characters); whether the email is a current member, and the table-only rule, are checked where the member
//      list and the app are known (the object; tests/workers/h2/play.test.mjs and tests/workers/h2-demo.test.mjs).
//      Here: a player is always refused `forbidden`; an unknown role too; the GM's answer is not pinned.
//   U2 Player `import` (amended): allowed for a player whose seat owns no crawler, with exactly one code and no
//      `replace`; refused (`forbidden`, or `invalid` for the shape) otherwise.
// Every test name starts with its AC id. Run: node --test tests/unit/h2-authz-schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, makeOp, opFrame, view, workerModule } from '../support/f3-readings.mjs';

const authzMod = await load(workerModule('party/authz.js'), import.meta.url);
const schemaMod = await load(workerModule('schema.js'), import.meta.url);
const authorize = (a, o, v) => need(authzMod, 'authorize', 'src/worker/party/authz.js')(a, o, v);
const fn = (name) => need(schemaMod, name, 'src/worker/schema.js');

const VIEW = view([
  { id: 'c1', owner: 'p1@example.test', name: 'Dana (sample)' },
  { id: 'c2', owner: '' },
]);
const GM = { role: ROLE.gm, seat: 'gm@example.test', label: 'GM' };
const P1 = { role: ROLE.player, seat: 'p1@example.test', label: 'Dana (sample)' };
const P9 = { role: ROLE.player, seat: 'p9@example.test', label: 'player' };
const CODE = 'DCC5.AAAA';
// integrator, wave 2: makeOp() adds cid and base only for CRAWLER_OPS, which does not list `assign`, so they are
// passed as fields here (the op is still { opId, type, cid, base, email }, as U1 reads it).
const assignOp = (fields = {}) => ({
  ...makeOp('assign', { cid: 'c2', base: 3, email: 'p9@example.test' }),
  ...fields,
});

function decide(actor, op, v = VIEW) {
  const before = structuredClone([actor, op, v]);
  const out = authorize(actor, op, v);
  assert.ok(out && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  assert.deepEqual([actor, op, v], before, 'authorize changes nothing');
  return out;
}
function denied(out, codes, why) {
  assert.equal(out.ok, false, `${why}: refused`);
  assert.ok([].concat(codes).includes(out.code), `${why}: code ${out.code}`);
}

// ================================================================ authz: assign
test('H2-AC6 U1 a player may not assign, on any crawler, to anyone (forbidden)', () => {
  for (const actor of [P1, P9]) {
    for (const cid of ['c1', 'c2']) {
      for (const email of ['', actor.seat, 'other@example.test']) {
        denied(decide(actor, assignOp({ cid, email })), 'forbidden', `${actor.seat} assign ${cid} to "${email}"`);
      }
    }
  }
});
test('H2-AC6 U1 an unknown or missing role may not assign', () => {
  for (const role of ['admin', 'GM', '', undefined, null]) {
    denied(decide({ role, seat: 'x', label: 'x' }, assignOp()), 'forbidden', `role ${role}`);
  }
});
test("H2-AC6 U1 the GM: authorize answers (the table-only and member checks are the object's), never throws", () => {
  for (const cid of ['c1', 'c2', 'cnobody']) {
    for (const email of ['', 'p1@example.test', 'p9@example.test']) {
      const out = decide(GM, assignOp({ cid, email }));
      if (!out.ok) assert.ok(['forbidden', 'invalid', 'not_found'].includes(out.code), `code ${out.code}`);
    }
  }
});

// ================================================================ authz: import (amended)
test('H2-AC6 U2 a player who owns no crawler may import exactly one code', () => {
  assert.deepEqual(decide(P9, makeOp('import', { codes: [CODE] })), { ok: true });
});
test('H2-AC6 U2 ... but not two or more codes, and not a replace', () => {
  for (const n of [2, 3, 4])
    denied(decide(P9, makeOp('import', { codes: Array(n).fill(CODE) })), ['forbidden', 'invalid'], `${n} codes`);
  denied(decide(P9, makeOp('import', { codes: [CODE], replace: 'c2' })), ['forbidden', 'invalid'], 'replace');
  denied(decide(P9, makeOp('import', { codes: [] })), ['forbidden', 'invalid'], 'no code');
  denied(decide(P9, makeOp('import', {})), ['forbidden', 'invalid'], 'no codes field');
});
test('H2-AC6 U2 a player who owns a crawler may not import (forbidden)', () => {
  denied(decide(P1, makeOp('import', { codes: [CODE] })), 'forbidden', 'owner imports');
});
test('H2-AC6 U2 the owner is read from the view: after a release the player may import again', () => {
  const released = view([{ id: 'c1', owner: '' }]);
  assert.deepEqual(decide(P1, makeOp('import', { codes: [CODE] }), released), { ok: true });
});
test('H2-AC6 U2 the GM still imports up to 4 codes and may replace', () => {
  assert.deepEqual(decide(GM, makeOp('import', { codes: Array(4).fill(CODE) })), { ok: true });
  assert.deepEqual(decide(GM, makeOp('import', { codes: [CODE], replace: 'c1' })), { ok: true });
});
test('H2-AC6 U2 an empty seat counts as owning nothing only through the view, never as owning an unclaimed crawler', () => {
  const blank = { role: ROLE.player, seat: '', label: 'x' };
  denied(
    decide(blank, makeOp('damage', { amount: 1, mode: 'normal' }, { cid: 'c2' })),
    'forbidden',
    'blank seat on c2',
  );
});

// ================================================================ schema: assign
function ok(out, what) {
  assert.ok(out && out.ok === true, `${what}: accepted, got ${JSON.stringify(out).slice(0, 200)}`);
}
function bad(out, code, what) {
  assert.ok(out && out.ok === false, `${what}: refused`);
  assert.equal(out.code, code, `${what}: code`);
}
const parseOp = (o) => fn('parseOp')(o);

test('H2-AC6 schema: assign { cid, base, email } is accepted, email "" included; also inside a frame', () => {
  ok(parseOp(assignOp()), 'assign to a member');
  ok(parseOp(assignOp({ email: '' })), 'unassign');
  ok(fn('parseClientMessage')(JSON.stringify(opFrame(assignOp()))), 'assign frame');
  const v = parseOp(assignOp()).value;
  assert.equal(v.type, 'assign');
  assert.equal(v.email, 'p9@example.test');
});
test('H2-AC6 H7-AC3 schema: assign is strict (missing or wrong fields, unknown keys, over 254 characters)', () => {
  const { email, ...noEmail } = assignOp();
  assert.ok(email);
  const { cid, ...noCid } = assignOp();
  assert.ok(cid);
  const { base, ...noBase } = assignOp();
  assert.equal(base, 3);
  for (const [o, what] of [
    [noEmail, 'no email'],
    [noCid, 'no cid'],
    [noBase, 'no base'],
    [assignOp({ email: 7 }), 'email a number'],
    [assignOp({ email: null }), 'email null'],
    [assignOp({ email: ['a@b.test'] }), 'email an array'],
    [assignOp({ email: `${'a'.repeat(250)}@b.test` }), 'email over 254'],
    [assignOp({ role: 'gm' }), 'unknown key'],
    [assignOp({ base: -1 }), 'negative base'],
  ]) {
    bad(parseOp(o), 'invalid', what);
  }
});

// ================================================================ schema: bodies
const member = (t) => fn('parseMemberBody')(t);
const create = (t) => fn('parseCreateBody')(t);

test('H2-AC5 schema: parseMemberBody takes the body as text: { email } only', () => {
  ok(member(JSON.stringify({ email: 'a@example.test' })), 'an email');
  assert.equal(
    member(JSON.stringify({ email: 'a@example.test' }))
      .value.email.trim()
      .toLowerCase(),
    'a@example.test',
  );
  for (const [t, what] of [
    [JSON.stringify({ email: 'a@example.test', role: 'gm' }), 'unknown key'],
    [JSON.stringify({}), 'no email'],
    [JSON.stringify({ email: 7 }), 'number'],
    [JSON.stringify([{ email: 'a@example.test' }]), 'array'],
    ['not json', 'not JSON'],
    ['', 'empty'],
    ['{"email":"a@example.test","constructor":1}', 'constructor key'],
    ['{"__proto__":{"email":"x"},"email":"a@example.test"}', '__proto__ key'],
  ]) {
    bad(member(t), 'invalid', what);
  }
  bad(member(JSON.stringify({ email: `${'a'.repeat(5000)}@b.test` })), 'too_big', 'over 4 KiB');
  bad(member({ email: 'a@example.test' }), 'invalid', 'an object, not text');
});

test('H2-AC1 schema: parseCreateBody takes { name? }, 1 to 40 characters once trimmed', () => {
  ok(create('{}'), 'no name');
  ok(create(JSON.stringify({ name: 'Thursday Crawl' })), 'a name');
  ok(create(JSON.stringify({ name: 'x'.repeat(40) })), '40 characters');
  ok(create(JSON.stringify({ name: "x'); DROP TABLE users; --" })), 'SQL text is just text');
  for (const [t, what] of [
    [JSON.stringify({ name: '' }), 'empty name'],
    [JSON.stringify({ name: '   ' }), 'blank name'],
    [JSON.stringify({ name: 'x'.repeat(41) }), '41 characters'],
    [JSON.stringify({ name: 7 }), 'number'],
    [JSON.stringify({ name: 'a', owner: 'b' }), 'unknown key'],
    ['[]', 'array'],
  ]) {
    bad(create(t), 'invalid', what);
  }
});
