// SPEC M2-AC2: src/worker/party/authz.js, `authorize(actor, op, view)`: the ten fight ops are GM-only (`forbidden`
// for a player, whatever crawler it owns). SPEC "Workstream M" Interfaces (authz.js) and "Fight ops" (GM only).
// The view is the party state in DCCActions' shape (reading R4 of tests/support/f3-readings.mjs), here with a fight.
// Every test name starts with its AC id. Run: node --test tests/unit/m2-authz.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { OP_TYPES, ROLE, makeOp, view, workerModule } from '../support/f3-readings.mjs';
import { FIGHT_FIELDS, FIGHT_OPS, fightOp } from '../support/m2-readings.mjs';

const mod = await load(workerModule('party/authz.js'), import.meta.url);
const authorize = (actor, op, v) => need(mod, 'authorize', 'src/worker/party/authz.js')(actor, op, v);

// c1 is seat s1's, c2 is seat s2's, c3 is unclaimed; s9 is a player with no crawler.
const VIEW = view([
  { id: 'c1', owner: 's1', name: 'Dana (sample)' },
  { id: 'c2', owner: 's2', name: 'Marcus (sample)' },
  { id: 'c3', owner: '' },
]);
const WITH_FIGHT = { ...structuredClone(VIEW), fight: { v: 1, round: 1, step: 1, mobs: [] } };
const NO_FIGHT = { ...structuredClone(VIEW), fight: null };
const VIEWS = [
  ['no fight key', VIEW],
  ['fight null', NO_FIGHT],
  ['a fight', WITH_FIGHT],
];

const GM = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const PLAYERS = [
  ['owner of c1', { role: ROLE.player, seat: 's1', label: 'Dana (sample)' }],
  ['owner of c2', { role: ROLE.player, seat: 's2', label: 'Marcus (sample)' }],
  ['no crawler', { role: ROLE.player, seat: 's9', label: 'player' }],
];

function decide(actor, op, v) {
  const a = structuredClone(actor);
  const o = structuredClone(op);
  const before = structuredClone(v);
  const out = authorize(actor, op, v);
  assert.ok(out && typeof out === 'object' && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  assert.deepEqual(actor, a, 'authorize never changes the actor');
  assert.deepEqual(op, o, 'authorize never changes the op');
  assert.deepEqual(v, before, 'authorize never changes the view');
  return out;
}

/** The fight ops a client could send, including mobDamage naming each player's own crawler's damage entry. */
function opsOf(type) {
  const out = [fightOp(type)];
  if (type === 'mobDamage') {
    for (const cid of ['c1', 'c2', 'c3']) out.push(fightOp(type, { letter: 'A', cid, logId: 'l1-2-0' }));
  }
  if (type === 'mobDeclare') out.push(fightOp(type, { ...FIGHT_FIELDS.mobDeclare, targets: ['c1'] }));
  return out;
}

test('M2-AC2 authorize is exported; the crawler and party op table is unchanged', () => {
  assert.ok(mod.mod, `cannot load src/worker/party/authz.js: ${mod.error && mod.error.message}`);
  assert.equal(OP_TYPES.length, 25);
  assert.equal(FIGHT_OPS.length, 10);
});

for (const type of FIGHT_OPS) {
  test(`M2-AC2 the GM may ${type}, with or without a fight`, () => {
    for (const [what, v] of VIEWS) {
      for (const op of opsOf(type)) assert.deepEqual(decide(GM, op, v), { ok: true }, `GM ${type} (${what})`);
    }
  });

  test(`M2-AC2 a player may not ${type} (forbidden), whatever crawler it owns`, () => {
    for (const [who, actor] of PLAYERS) {
      for (const [what, v] of VIEWS) {
        for (const op of opsOf(type)) {
          const out = decide(actor, op, v);
          assert.equal(out.ok, false, `player (${who}) ${type} ${op.cid || ''} (${what}): refused`);
          assert.equal(out.code, 'forbidden', `player (${who}) ${type} (${what}): code`);
        }
      }
    }
  });
}

test('M2-AC2 a fight op carrying a role, seat or actor in the op is still refused for a player', () => {
  const p = PLAYERS[0][1];
  for (const type of FIGHT_OPS) {
    for (const extra of [{ role: ROLE.gm }, { seat: 'sg' }, { actor: GM }, { owner: 's1' }]) {
      const out = decide(p, { ...fightOp(type), ...extra }, WITH_FIGHT);
      assert.equal(out.ok, false, `${type} with ${Object.keys(extra)}`);
      assert.equal(out.code, 'forbidden');
    }
  }
});

test('M2-AC2 an unknown or missing role is refused every fight op', () => {
  for (const role of ['admin', 'GM', 'g', 'p', '', undefined, null, 1]) {
    for (const type of FIGHT_OPS) {
      const out = decide({ role, seat: 'sg', label: 'x' }, fightOp(type), WITH_FIGHT);
      assert.equal(out.ok, false, `role ${role} ${type}`);
      assert.equal(out.code, 'forbidden', `role ${role} ${type}: code`);
    }
  }
});

test('M2-AC2 crawler and party ops keep their answers when the view holds a fight', () => {
  const p1 = PLAYERS[0][1];
  assert.deepEqual(decide(p1, makeOp('damage', undefined, { cid: 'c1' }), WITH_FIGHT), { ok: true });
  assert.equal(decide(p1, makeOp('damage', undefined, { cid: 'c2' }), WITH_FIGHT).code, 'forbidden');
  assert.deepEqual(decide(GM, makeOp('rename'), WITH_FIGHT), { ok: true });
  assert.equal(decide(p1, makeOp('rename'), WITH_FIGHT).code, 'forbidden');
});
