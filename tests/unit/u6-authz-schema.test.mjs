// SPEC U6-AC3 (the wire and authority half): op `levelSpend` is a crawler op { opId, type, cid, base } with no other
// field. src/worker/schema.js (parseOp, parseClientMessage) accepts it as sent and refuses unknown keys and wrong types
// (`invalid`); src/worker/party/authz.js allows the GM on any crawler and a player only on the crawler they own, and
// refuses any other player, an unclaimed crawler and a player with no crawler (`forbidden`). "invalid at 0" is the
// reducer's check (DCCActions, test writer T2's file), not this one's. Fixtures are the F3 ones.
// Every test name starts with its AC id. Run: node --test tests/unit/u6-authz-schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, newOpId, opFrame, view, workerModule } from '../support/f3-readings.mjs';

const schema = await load(workerModule('schema.js'), import.meta.url);
const authz = await load(workerModule('party/authz.js'), import.meta.url);
const parseOp = (o) => need(schema, 'parseOp', 'src/worker/schema.js')(o);
const parseMsg = (t) => need(schema, 'parseClientMessage', 'src/worker/schema.js')(t);
const authorize = (a, o, v) => need(authz, 'authorize', 'src/worker/party/authz.js')(a, o, v);

const op = (extra = {}) => ({ opId: newOpId('lvls'), type: 'levelSpend', cid: 'c1', base: 3, ...extra });
const VIEW = view([
  { id: 'c1', owner: 's1', name: 'Dana (sample)' },
  { id: 'c2', owner: 's2', name: 'Marcus (sample)' },
  { id: 'c3', owner: '' },
]);
const GM = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const P1 = { role: ROLE.player, seat: 's1', label: 'Dana (sample)' };
const P2 = { role: ROLE.player, seat: 's2', label: 'Marcus (sample)' };
const P9 = { role: ROLE.player, seat: 's9', label: 'player' };

// ---------------------------------------------------------------- schema
test('U6-AC3 schema: levelSpend with cid and base is accepted as sent', () => {
  assert.ok(schema.mod, `cannot load schema.js: ${schema.error && schema.error.message}`);
  const o = op();
  const out = parseOp(o);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.value, o);
});

test('U6-AC3 schema: a client frame carrying levelSpend is accepted', () => {
  const o = op();
  const out = parseMsg(JSON.stringify(opFrame(o)));
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.value.op, o);
});

const BAD = {
  'an extra key': { amount: 2 },
  'a count of levels to spend': { levels: 1 },
  'a non-string cid': { cid: 5 },
  'an empty cid': { cid: '' },
  'a non-integer base': { base: 1.5 },
  'a negative base': { base: -1 },
  'a string base': { base: '3' },
  'a bad opId': { opId: 'x' },
};
for (const [label, extra] of Object.entries(BAD)) {
  test(`U6-AC3 schema: levelSpend with ${label} is invalid`, () => {
    const out = parseOp(op(extra));
    assert.equal(out.ok, false, JSON.stringify(out));
    assert.equal(out.code, 'invalid');
  });
}

for (const key of ['cid', 'base', 'opId']) {
  test(`U6-AC3 schema: levelSpend without ${key} is invalid`, () => {
    const o = op();
    delete o[key];
    const out = parseOp(o);
    assert.equal(out.ok, false);
    assert.equal(out.code, 'invalid');
  });
}

// ---------------------------------------------------------------- authority
function decide(actor, o) {
  const out = authorize(structuredClone(actor), structuredClone(o), structuredClone(VIEW));
  assert.ok(out && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  return out;
}

test('U6-AC3 authz: the GM may spend on any crawler, claimed or not', () => {
  for (const cid of ['c1', 'c2', 'c3']) assert.deepEqual(decide(GM, op({ cid })), { ok: true }, cid);
});

test('U6-AC3 authz: a player may spend on the crawler they own', () => {
  assert.deepEqual(decide(P1, op({ cid: 'c1' })), { ok: true });
  assert.deepEqual(decide(P2, op({ cid: 'c2' })), { ok: true });
});

test("U6-AC3 authz: a player may not spend on another player's crawler (forbidden)", () => {
  const out = decide(P1, op({ cid: 'c2' }));
  assert.deepEqual([out.ok, out.code], [false, 'forbidden']);
  const back = decide(P2, op({ cid: 'c1' }));
  assert.deepEqual([back.ok, back.code], [false, 'forbidden']);
});

test('U6-AC3 authz: a player may not spend on an unclaimed crawler, and a player with no crawler may not spend at all', () => {
  assert.deepEqual([decide(P1, op({ cid: 'c3' })).ok, decide(P1, op({ cid: 'c3' })).code], [false, 'forbidden']);
  assert.deepEqual([decide(P9, op({ cid: 'c1' })).ok, decide(P9, op({ cid: 'c1' })).code], [false, 'forbidden']);
});

test('U6-AC3 authz: a crawler id that is not in the party is refused for a player', () => {
  const out = decide(P1, op({ cid: 'nope' }));
  assert.equal(out.ok, false);
  assert.ok(['forbidden', 'not_found'].includes(out.code), out.code);
});
