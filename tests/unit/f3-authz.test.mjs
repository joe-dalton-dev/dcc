// SPEC F3-AC10: src/worker/party/authz.js, `authorize(actor, op, view)` -> { ok: true } or { ok: false, code }.
// Gate: 100% of branches (SPEC "F coverage and tests": table test, every role x every op type).
// From the op table's "Who" column: crawler ops (and undo) by the crawler's owner or the GM; import, remove,
// release and rename by the GM; claim by a player with no crawler, only an unclaimed crawler; the GM may do everything
// except claim. Role and seat come from `actor` (the Worker-checked cookie), never from the op.
// Readings (tests/support/f3-readings.mjs): roles 'gm' / 'player' (R3); `view` is the party state (R4). A player's
// claim of a taken crawler is refused `taken` (or `forbidden`); a crawler op naming no crawler is refused
// `forbidden` or `not_found` for a player and left to the reducer (`not_found`) for the GM.
// H2-AC6 (amended op table): a player who owns no crawler may `import` exactly one code; `assign` is in
// tests/unit/h2-authz-schema.test.mjs (it is not one of F's 25 op types).
// Every test name starts with its AC id. Run: node --test tests/unit/f3-authz.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { CRAWLER_OPS, OP_TYPES, PARTY_OPS, ROLE, makeOp, view, workerModule } from '../support/f3-readings.mjs';

const mod = await load(workerModule('party/authz.js'), import.meta.url);
const authorize = (actor, op, v) => need(mod, 'authorize', 'src/worker/party/authz.js')(actor, op, v);

// c1 is seat s1's, c2 is seat s2's, c3 is unclaimed. s9 is a player with no crawler.
const VIEW = view([
  { id: 'c1', owner: 's1', name: 'Dana (sample)' },
  { id: 'c2', owner: 's2', name: 'Marcus (sample)' },
  { id: 'c3', owner: '' },
]);
const GM = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const P1 = { role: ROLE.player, seat: 's1', label: 'Dana (sample)' };
const P9 = { role: ROLE.player, seat: 's9', label: 'player' };

const clone = (o) => structuredClone(o);
function decide(actor, op, v = VIEW) {
  const a = clone(actor);
  const o = clone(op);
  const before = clone(v);
  const out = authorize(actor, op, v);
  assert.ok(out && typeof out === 'object' && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  assert.deepEqual(actor, a, 'authorize never changes the actor');
  assert.deepEqual(op, o, 'authorize never changes the op');
  assert.deepEqual(v, before, 'authorize never changes the view');
  return out;
}
const allow = (actor, op, v, why) => assert.deepEqual(decide(actor, op, v), { ok: true }, why);
function deny(actor, op, codes, v, why) {
  const out = decide(actor, op, v);
  assert.equal(out.ok, false, `${why}: refused`);
  assert.ok([].concat(codes).includes(out.code), `${why}: code ${out.code}, expected ${[].concat(codes).join(' or ')}`);
}
/** The op a client would send: crawler ops name a crawler; remove/release/claim name a crawler; others none. */
const opFor = (type, cid) =>
  CRAWLER_OPS.includes(type)
    ? makeOp(type, undefined, { cid })
    : ['remove', 'release', 'claim'].includes(type)
      ? makeOp(type, { cid })
      : makeOp(type);

test('F3-AC10 authorize is exported and the op table here matches the spec (25 types)', () => {
  assert.ok(mod.mod, `cannot load src/worker/party/authz.js: ${mod.error && mod.error.message}`);
  assert.equal(OP_TYPES.length, 25);
});

// ================================================================ GM
for (const type of CRAWLER_OPS) {
  test(`F3-AC10 GM may ${type} on any crawler: their own, a player's, an unclaimed one`, () => {
    for (const cid of ['c1', 'c2', 'c3']) allow(GM, opFor(type, cid), VIEW, `GM ${type} on ${cid}`);
  });
}
for (const type of ['import', 'remove', 'release', 'rename']) {
  test(`F3-AC10 GM may ${type}`, () => {
    for (const cid of ['c1', 'c3']) allow(GM, opFor(type, cid), VIEW, `GM ${type} ${cid}`);
  });
}
test('F3-AC10 GM may not claim (forbidden), claimed or unclaimed', () => {
  for (const cid of ['c1', 'c3']) deny(GM, opFor('claim', cid), 'forbidden', VIEW, `GM claim ${cid}`);
});

// ================================================================ a player who owns c1
for (const type of CRAWLER_OPS) {
  test(`F3-AC10 player may ${type} only on their own crawler`, () => {
    allow(P1, opFor(type, 'c1'), VIEW, `owner ${type} on c1`);
    deny(P1, opFor(type, 'c2'), 'forbidden', VIEW, `${type} on another player's crawler`);
    deny(P1, opFor(type, 'c3'), 'forbidden', VIEW, `${type} on an unclaimed crawler`);
    deny(P1, opFor(type, 'cnobody'), ['forbidden', 'not_found'], VIEW, `${type} on no crawler`);
  });
}
for (const type of ['import', 'remove', 'release', 'rename']) {
  test(`F3-AC10 player may not ${type} (GM only)`, () => {
    // Z2-AC6 amends `remove`: the owner may remove their own crawler (c1 is P1's; tests/unit/z2-authz.test.mjs).
    for (const cid of type === 'remove' ? ['c2', 'c3'] : ['c1', 'c2', 'c3'])
      deny(P1, opFor(type, cid), 'forbidden', VIEW, `player ${type} ${cid}`);
    // H2-AC6 amends `import`: a player who owns no crawler may import one code (tests/unit/h2-authz-schema.test.mjs).
    if (type === 'import') return;
    for (const cid of ['c1', 'c3']) deny(P9, opFor(type, cid), 'forbidden', VIEW, `player (no crawler) ${type} ${cid}`);
  });
}
test('F3-AC10 a player who has a crawler may not claim another', () => {
  deny(P1, opFor('claim', 'c3'), 'forbidden', VIEW, 'second claim');
  deny(P1, opFor('claim', 'c1'), ['forbidden', 'taken'], VIEW, 'claim own again');
});

// ================================================================ a player with no crawler
test('F3-AC10 a player with no crawler may claim an unclaimed crawler', () => {
  allow(P9, opFor('claim', 'c3'), VIEW, 'claim c3');
});
test('F3-AC10 a player with no crawler may not claim a taken crawler (taken)', () => {
  deny(P9, opFor('claim', 'c1'), ['taken', 'forbidden'], VIEW, 'claim c1');
  deny(P9, opFor('claim', 'c2'), ['taken', 'forbidden'], VIEW, 'claim c2');
});
test('F3-AC10 a claim naming no crawler is never allowed as anything but a not_found for the reducer', () => {
  const out = decide(P9, opFor('claim', 'cnobody'));
  if (!out.ok) assert.ok(['not_found', 'forbidden'].includes(out.code), `code ${out.code}`);
});
for (const type of CRAWLER_OPS) {
  test(`F3-AC10 a player with no crawler may not ${type}`, () => {
    for (const cid of ['c1', 'c2', 'c3']) deny(P9, opFor(type, cid), 'forbidden', VIEW, `${type} on ${cid}`);
  });
}

// ================================================================ identity only from the actor
test('F3-AC10 role and seat come from the actor, never from the op', () => {
  for (const extra of [{ role: ROLE.gm }, { seat: 's2' }, { owner: 's9' }, { actor: GM }]) {
    deny(P9, { ...opFor('damage', 'c2'), ...extra }, 'forbidden', VIEW, `op with ${Object.keys(extra)}`);
    deny(P1, { ...opFor('rename'), ...extra }, 'forbidden', VIEW, `rename with ${Object.keys(extra)}`);
  }
});
test('F3-AC10 the same op is allowed or refused by the actor: s2 owns c2, s1 does not', () => {
  const o = opFor('heal', 'c2');
  allow({ role: ROLE.player, seat: 's2', label: 'x' }, o, VIEW, 's2 heals c2');
  deny(P1, o, 'forbidden', VIEW, 's1 heals c2');
});
test('F3-AC10 ownership is read from the view: after a release, the old owner is refused', () => {
  const released = view([
    { id: 'c1', owner: '' },
    { id: 'c2', owner: 's2' },
  ]);
  deny(P1, opFor('damage', 'c1'), 'forbidden', released, 'released crawler');
  allow(P1, opFor('claim', 'c1'), released, 'may claim again after a release');
});
test('F3-AC10 an empty seat never owns an unclaimed crawler', () => {
  const blank = { role: ROLE.player, seat: '', label: 'x' };
  deny(blank, opFor('damage', 'c3'), 'forbidden', VIEW, 'empty seat on unclaimed crawler');
});

// ================================================================ unknown roles and ops
test('F3-AC10 an unknown or missing role is refused for every op type', () => {
  const roles = ['admin', 'GM', 'g', 'p', 'owner', '', undefined, null, 1];
  for (const role of roles) {
    for (const type of OP_TYPES) {
      deny({ role, seat: 's1', label: 'x' }, opFor(type, 'c1'), 'forbidden', VIEW, `role ${role} ${type}`);
    }
  }
});
test('F3-AC10 a missing actor or op is refused, never thrown', () => {
  for (const [a, o] of [
    [null, opFor('damage', 'c1')],
    [undefined, opFor('damage', 'c1')],
    [GM, null],
    [GM, undefined],
  ]) {
    let out;
    assert.doesNotThrow(() => {
      out = authorize(a, o, VIEW);
    });
    assert.equal(out && out.ok, false, `actor ${a}, op ${o}`);
  }
});
test('F3-AC10 an unknown op type is refused for every role', () => {
  for (const actor of [GM, P1, P9]) {
    for (const type of ['drinkPotion', 'setRecord', '__proto__', 'constructor', 'toString', '']) {
      const out = decide(actor, makeOp(type, {}, {}));
      assert.equal(out.ok, false, `${actor.role} ${type}`);
      assert.ok(['forbidden', 'invalid'].includes(out.code), `${type}: code ${out.code}`);
    }
  }
});

test('F3-AC10 table: every role x every op type gives the op table answer', () => {
  const rows = [];
  for (const type of OP_TYPES) {
    for (const [who, actor] of [
      ['gm', GM],
      ['owner', P1],
      ['player-none', P9],
    ]) {
      const cid = type === 'claim' ? 'c3' : 'c1';
      const out = decide(actor, opFor(type, cid));
      rows.push(`${type}/${who}:${out.ok ? 'ok' : out.code}`);
    }
  }
  const want = [];
  for (const type of OP_TYPES) {
    const crawler = CRAWLER_OPS.includes(type);
    const gmOnly = PARTY_OPS.includes(type) && type !== 'claim';
    want.push(`${type}/gm:${type === 'claim' ? 'forbidden' : 'ok'}`);
    // Z2-AC6: the owner may remove their own crawler.
    want.push(`${type}/owner:${crawler || type === 'remove' ? 'ok' : 'forbidden'}`);
    // H2-AC6: a player with no crawler may import (exactly one code; makeOp's import carries one).
    const playerNone = type === 'claim' || type === 'import' ? 'ok' : crawler || gmOnly ? 'forbidden' : '?';
    want.push(`${type}/player-none:${playerNone}`);
  }
  assert.deepEqual(rows, want);
});
