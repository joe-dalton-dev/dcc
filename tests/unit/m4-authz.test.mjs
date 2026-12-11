// SPEC M4 on src/worker/party/authz.js: the three new ops (mobEffectAdd, mobEffectRemove, bossDone) are GM only,
// as the other fight ops (M2-AC2): `forbidden` for every player, whatever crawler it owns, and for an unknown role.
// Every test name starts with its AC id. Run: node --test tests/unit/m4-authz.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, view, workerModule } from '../support/f3-readings.mjs';
import { fightOp } from '../support/m2-readings.mjs';

const mod = await load(workerModule('party/authz.js'), import.meta.url);
const authorize = (actor, op, v) => need(mod, 'authorize', 'src/worker/party/authz.js')(actor, op, v);

const VIEW = view([
  { id: 'c1', owner: 's1', name: 'Dana (sample)' },
  { id: 'c2', owner: 's2', name: 'Marcus (sample)' },
  { id: 'c3', owner: '' },
]);
const WITH_FIGHT = {
  ...structuredClone(VIEW),
  fight: {
    v: 1,
    round: 1,
    step: 1,
    mobs: [{ letter: 'A', debuffs: [{ id: 'burned', stacks: 1, rounds: null }] }],
    bossPending: ['A'],
  },
};
const VIEWS = [
  ['no fight key', VIEW],
  ['fight null', { ...structuredClone(VIEW), fight: null }],
  ['a fight', WITH_FIGHT],
];
const OPS = [
  fightOp('mobEffectAdd', { letter: 'A', effect: 'burned' }),
  fightOp('mobEffectAdd', { letter: 'A', effect: 'custom', text: 'Glue Trap', rounds: 2 }),
  fightOp('mobEffectRemove', { letter: 'A', index: 0 }),
  fightOp('bossDone', { letter: 'A' }),
];
const GM = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const PLAYERS = [
  ['owner of c1', { role: ROLE.player, seat: 's1', label: 'Dana (sample)' }],
  ['owner of c2', { role: ROLE.player, seat: 's2', label: 'Marcus (sample)' }],
  ['no crawler', { role: ROLE.player, seat: 's9', label: 'player' }],
];

function decide(actor, op, v) {
  const before = [structuredClone(actor), structuredClone(op), structuredClone(v)];
  const out = authorize(actor, op, v);
  assert.ok(out && typeof out === 'object' && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  assert.deepEqual([actor, op, v], before, 'authorize changes none of its inputs');
  return out;
}

test('M4-AC6 the GM may send mobEffectAdd, mobEffectRemove and bossDone, with or without a fight', () => {
  assert.ok(mod.mod, `cannot load src/worker/party/authz.js: ${mod.error && mod.error.message}`);
  for (const op of OPS)
    for (const [what, v] of VIEWS) assert.deepEqual(decide(GM, op, v), { ok: true }, `GM ${op.type} (${what})`);
});

test('M4-AC6 a player may not send them (forbidden), whatever crawler it owns', () => {
  for (const op of OPS)
    for (const [who, actor] of PLAYERS)
      for (const [what, v] of VIEWS) {
        const out = decide(actor, op, v);
        assert.equal(out.ok, false, `player (${who}) ${op.type} (${what})`);
        assert.equal(out.code, 'forbidden');
      }
});

test('M4-AC6 a role smuggled into the op, or an unknown role, is still forbidden', () => {
  const p = PLAYERS[0][1];
  for (const op of OPS) {
    for (const extra of [{ role: ROLE.gm }, { seat: 'sg' }, { actor: GM }, { cid: 'c1' }]) {
      const out = decide(p, { ...op, ...extra }, WITH_FIGHT);
      assert.equal(out.code, 'forbidden', `${op.type} with ${Object.keys(extra)}`);
    }
    for (const role of ['admin', 'GM', '', undefined, null, 1])
      assert.equal(
        decide({ role, seat: 'sg', label: 'x' }, op, WITH_FIGHT).code,
        'forbidden',
        `role ${role} ${op.type}`,
      );
  }
});
