// SPEC Z2-AC6 (amends H8 `remove` and its F op-table row): `remove` is allowed for the GM on any crawler, or for a
// player or GM whose seat owns the named crawler; anyone else `forbidden`. `authorize` keeps 100% branches (the
// F3 gate in package.json, test:unit:f3). Views are the table's ones as in tests/unit/u8-authz-schema.test.mjs.
// Readings:
//   ZA1 A player's `remove` naming no crawler (or an unclaimed one, or another's) is `forbidden`; a GM's `remove`
//       naming no crawler is left to the reducer (`not_found`) as today (authorize answers ok).
// Every test name starts with its AC id. Run: node --test tests/unit/z2-authz.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, makeOp, view, workerModule } from '../support/f3-readings.mjs';

const authz = await load(workerModule('party/authz.js'), import.meta.url);
const authorize = (a, o, v) => need(authz, 'authorize', 'src/worker/party/authz.js')(a, o, v);

const GM_EMAIL = 'gm@example.test';
const P1_EMAIL = 'p1@example.test';
const P2_EMAIL = 'p2@example.test';
const P9_EMAIL = 'p9@example.test';
const GM = { role: ROLE.gm, seat: GM_EMAIL, label: 'GM' };
const P1 = { role: ROLE.player, seat: P1_EMAIL, label: 'player one' };
const P9 = { role: ROLE.player, seat: P9_EMAIL, label: 'player with no crawler' };
const NO_SEAT = { role: ROLE.player, seat: '', label: 'player' };

// p1c is P1's, p2c P2's, g1 the GM's own crawler (U8), u1 unclaimed.
const VIEW = () => ({
  ...view([
    { id: 'p1c', owner: P1_EMAIL },
    { id: 'p2c', owner: P2_EMAIL },
    { id: 'g1', owner: GM_EMAIL },
    { id: 'u1', owner: '' },
  ]),
  app: 'table',
  members: new Set([GM_EMAIL, P1_EMAIL, P2_EMAIL, P9_EMAIL]),
});
// The demo: seats are opaque ids, no members list.
const DEMO = () =>
  view([
    { id: 'c1', owner: 's1' },
    { id: 'c2', owner: 's2' },
    { id: 'c3', owner: '' },
  ]);

const remove = (cid) => makeOp('remove', { cid });
function decide(actor, op, v) {
  const a = structuredClone(actor);
  const o = structuredClone(op);
  const out = authorize(actor, op, v);
  assert.ok(out && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  assert.deepEqual(actor, a, 'authorize never changes the actor');
  assert.deepEqual(op, o, 'authorize never changes the op');
  return out;
}
const allow = (actor, op, v, why) => assert.deepEqual(decide(actor, op, v), { ok: true }, why);
const deny = (actor, op, v, why) => assert.deepEqual(decide(actor, op, v), { ok: false, code: 'forbidden' }, why);

test('Z2-AC6 authz.js loads and exports authorize', () => {
  assert.ok(authz.mod, `cannot load authz.js: ${authz.error && authz.error.message}`);
  assert.equal(typeof authz.mod.authorize, 'function');
});

test('Z2-AC6 a player may remove their own crawler (table)', () => {
  allow(P1, remove('p1c'), VIEW(), 'player removes own crawler');
});

test("Z2-AC6 a player may not remove another player's crawler, the GM's, or an unclaimed one (forbidden)", () => {
  for (const cid of ['p2c', 'g1', 'u1']) deny(P1, remove(cid), VIEW(), `player removes ${cid}`);
});

test('Z2-AC6 a player who owns no crawler may remove none (forbidden, ZA1)', () => {
  for (const cid of ['p1c', 'p2c', 'g1', 'u1', 'nobody']) deny(P9, remove(cid), VIEW(), `p9 removes ${cid}`);
  deny(P1, remove('nobody'), VIEW(), 'player removes a crawler that is not there');
});

test('Z2-AC6 a player with no seat may remove nothing, not even an unclaimed crawler (owner "")', () => {
  for (const cid of ['u1', 'p1c']) deny(NO_SEAT, remove(cid), VIEW(), `no seat removes ${cid}`);
});

test('Z2-AC6 the GM may still remove any crawler: their own, a player’s, an unclaimed one', () => {
  for (const cid of ['g1', 'p1c', 'p2c', 'u1']) allow(GM, remove(cid), VIEW(), `GM removes ${cid}`);
});

test('Z2-AC6 a GM’s remove naming no crawler is left to the reducer (ZA1)', () => {
  allow(GM, remove('nobody'), VIEW(), 'GM removes nobody');
});

test('Z2-AC6 the demo: a player seat removes its own crawler, not another’s or an unclaimed one', () => {
  const P = { role: ROLE.player, seat: 's1', label: 'Dana' };
  allow(P, remove('c1'), DEMO(), 'demo player removes own');
  deny(P, remove('c2'), DEMO(), "demo player removes another's");
  deny(P, remove('c3'), DEMO(), 'demo player removes unclaimed');
});

test('Z2-AC6 release and rename stay the GM’s alone, even for the owner', () => {
  deny(P1, makeOp('release', { cid: 'p1c' }), VIEW(), 'player releases own crawler');
  deny(P1, makeOp('rename', { name: 'Mine' }), VIEW(), 'player renames the party');
  allow(GM, makeOp('release', { cid: 'p1c' }), VIEW(), 'GM releases');
});

test('Z2-AC6 an unknown role may not remove (forbidden)', () => {
  deny({ role: 'watcher', seat: P1_EMAIL }, remove('p1c'), VIEW(), 'unknown role');
});
