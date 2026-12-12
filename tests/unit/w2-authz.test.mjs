// SPEC W2-B AC5: src/worker/party/authz.js decides `act` and `junkPull` like the other owner ops: a crawler op, allowed
// to the GM on any crawler and to a player only on the crawler they own (cid), whatever the targets. A player acting on
// a crawler they do not own, on an unclaimed one, or with no crawler, is refused `forbidden`. Targets do not widen the
// right: an owner's act that names another crawler as a target is the reducer's to judge (decisions 3 and 4), not
// authorize's, so authorize allows it. Fixtures and actor shapes are the F3 ones (tests/support/f3-readings.mjs).
// Every test name starts with its AC id. Run: node --test tests/unit/w2-authz.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, newOpId, view, workerModule } from '../support/f3-readings.mjs';

const mod = await load(workerModule('party/authz.js'), import.meta.url);
const authorize = (actor, op, v) => need(mod, 'authorize', 'src/worker/party/authz.js')(actor, op, v);

const W2_OPS = ['act', 'junkPull'];
const FIELDS = {
  act: { what: 'attack', name: 'Ladle Swing', targets: [{ kind: 'mob', letter: 'A' }] },
  junkPull: { name: 'Rusty Spoon' },
};
const VIEW = view([
  { id: 'c1', owner: 's1', name: 'Dana (sample)' },
  { id: 'c2', owner: 's2', name: 'Marcus (sample)' },
  { id: 'c3', owner: '' },
]);
const GM = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const P1 = { role: ROLE.player, seat: 's1', label: 'Dana (sample)' };
const P2 = { role: ROLE.player, seat: 's2', label: 'Marcus (sample)' };
const P9 = { role: ROLE.player, seat: 's9', label: 'player' };
const wop = (type, cid = 'c1', extra = {}) => ({
  opId: newOpId(type.slice(0, 6)),
  type,
  cid,
  base: 3,
  ...FIELDS[type],
  ...extra,
});
const clone = (o) => structuredClone(o);

function decide(actor, op) {
  const a = clone(actor);
  const o = clone(op);
  const before = clone(VIEW);
  const out = authorize(actor, op, VIEW);
  assert.ok(out && typeof out === 'object' && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  assert.deepEqual(actor, a);
  assert.deepEqual(op, o);
  assert.deepEqual(VIEW, before);
  return out;
}
const allow = (actor, op, why) => assert.deepEqual(decide(actor, op), { ok: true }, why);
function deny(actor, op, codes, why) {
  const out = decide(actor, op);
  assert.equal(out.ok, false, `${why}: refused`);
  assert.ok([].concat(codes).includes(out.code), `${why}: code ${out.code}`);
}

for (const type of W2_OPS) {
  test(`W2-B AC5 GM may ${type} on any crawler`, () => {
    for (const cid of ['c1', 'c2', 'c3']) allow(GM, wop(type, cid), `GM ${type} on ${cid}`);
  });
  test(`W2-B AC5 a player may ${type} only on their own crawler`, () => {
    allow(P1, wop(type, 'c1'), `owner ${type}`);
    allow(P2, wop(type, 'c2'), `owner 2 ${type}`);
    deny(P1, wop(type, 'c2'), 'forbidden', `${type} on another player's crawler`);
    deny(P2, wop(type, 'c1'), 'forbidden', `${type} by the other player on c1`);
    deny(P1, wop(type, 'c3'), 'forbidden', `${type} on an unclaimed crawler`);
    deny(P1, wop(type, 'cnobody'), ['forbidden', 'not_found'], `${type} on no crawler`);
  });
  test(`W2-B AC5 a player with no crawler may not ${type}`, () => {
    for (const cid of ['c1', 'c2', 'c3']) deny(P9, wop(type, cid), 'forbidden', `${type} on ${cid}`);
  });
  test(`W2-B AC5 an unknown or missing role, and an empty seat, are refused ${type}`, () => {
    for (const role of ['admin', 'GM', 'g', 'p', '', undefined, null, 1])
      deny({ role, seat: 's1', label: 'x' }, wop(type, 'c1'), 'forbidden', `role ${role}`);
    deny(
      { role: ROLE.player, seat: '', label: 'x' },
      wop(type, 'c3'),
      'forbidden',
      'empty seat on an unclaimed crawler',
    );
  });
  test(`W2-B AC5 role and seat come from the actor, never from the op (${type})`, () => {
    for (const extra of [{ role: ROLE.gm }, { seat: 's1' }, { owner: 's9' }, { actor: GM }])
      deny(P9, wop(type, 'c1', extra), 'forbidden', `${type} with ${Object.keys(extra)}`);
  });
}

test("W2-B AC5 an act whose targets name another player's crawler is decided on cid alone (the reducer judges the targets)", () => {
  const heal = wop('act', 'c1', { what: 'item', itemId: 'k1', targets: [{ kind: 'crawler', id: 'c2' }] });
  allow(P1, heal, 'the owner of c1 may send a heal that names c2');
  deny(P2, heal, 'forbidden', 'the owner of c2 may not act as c1');
});
