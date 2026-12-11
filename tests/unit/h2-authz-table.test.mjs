// integrator, wave 2. SPEC H2-AC6 under Node: src/worker/party/authz.js `assign` on a table view (`view.app` 'table'
// and `view.members`, the object's copy of the member list as a Set), so the gate's 100% of branches covers the GM's
// path too (tests/unit/h2-authz-schema.test.mjs reads views without `app`, where the GM is refused). Also the player
// `import` with a blank seat. Shapes as in tests/support/f3-readings.mjs.
// Run: node --test tests/unit/h2-authz-table.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, makeOp, view, workerModule } from '../support/f3-readings.mjs';

const authzMod = await load(workerModule('party/authz.js'), import.meta.url);
const authorize = (a, o, v) => need(authzMod, 'authorize', 'src/worker/party/authz.js')(a, o, v);

const GM = { role: ROLE.gm, seat: 'gm@example.test', label: 'GM' };
const MEMBER = 'p9@example.test';
const table = (...args) => ({
  ...view([
    { id: 'c1', owner: 'p1@example.test' },
    { id: 'c2', owner: '' },
  ]),
  app: 'table',
  members: args.length ? args[0] : new Set([MEMBER]),
});
const assign = (cid, email) => makeOp('assign', { cid, base: 3, email });

test('H2-AC6 (integrator) the GM on the table assigns a crawler to a current member', () => {
  assert.deepEqual(authorize(GM, assign('c2', MEMBER), table()), { ok: true });
});
test("H2-AC6 (integrator) the GM on the table unassigns with email ''", () => {
  assert.deepEqual(authorize(GM, assign('c1', ''), table()), { ok: true });
});
test('H2-AC6 (integrator) the GM on the table: an email that is not a member is refused invalid', () => {
  assert.deepEqual(authorize(GM, assign('c2', 'stranger@example.test'), table()), { ok: false, code: 'invalid' });
});
test('H2-AC6 (integrator) the GM on the table: with no member Set every email but "" is refused invalid', () => {
  for (const members of [undefined, null, [MEMBER], { [MEMBER]: true }]) {
    assert.deepEqual(authorize(GM, assign('c2', MEMBER), table(members)), { ok: false, code: 'invalid' });
  }
});
test('H2-AC6 (integrator) the GM on the table: an unknown crawler is refused not_found', () => {
  assert.deepEqual(authorize(GM, assign('cnobody', MEMBER), table()), { ok: false, code: 'not_found' });
  assert.deepEqual(authorize(GM, assign('cnobody', ''), table()), { ok: false, code: 'not_found' });
});
test('H2-AC6 (integrator) the GM on the demo (app "demo") may not assign (forbidden)', () => {
  assert.deepEqual(authorize(GM, assign('c2', MEMBER), { ...table(), app: 'demo' }), {
    ok: false,
    code: 'forbidden',
  });
});
test('H2-AC6 (integrator) a player with a blank seat may not import, even one code', () => {
  const blank = { role: ROLE.player, seat: '', label: 'x' };
  assert.deepEqual(authorize(blank, makeOp('import', { codes: ['DCC5.AAAA'] }), table()), {
    ok: false,
    code: 'forbidden',
  });
});
