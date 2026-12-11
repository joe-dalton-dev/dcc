// SPEC K1-AC7 (authorize part): src/worker/party/authz.js gives every role x every K op type its "Who" from the K op
// table (100% branches): itemAdd, itemEdit, itemRemove, itemGive, equip, stow, hotSpell, itemUse, wealth and advance
// by the crawler's owner or the GM; lootRoll by the GM only (a crawler op); levelUp by the GM only (a party op, no cid).
// itemGive is checked on the source crawler (`cid`): its owner may give to any crawler; owning the receiver is not
// enough. Fixtures and the actor/view shapes are the F3 ones (tests/support/f3-readings.mjs).
// Reading: levelUp naming a crawler that is not in the party is left to the reducer (not_found) for the GM; it is
//   only checked here that a player is refused whatever the cids.
// Reading: a GM lootRoll on any crawler (claimed or not) is allowed; a player lootRoll even on their own is forbidden.
// Every test name starts with its AC id. Run: node --test tests/unit/kit-authz.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, newOpId, view, workerModule } from '../support/f3-readings.mjs';

const mod = await load(workerModule('party/authz.js'), import.meta.url);
const authorize = (actor, op, v) => need(mod, 'authorize', 'src/worker/party/authz.js')(actor, op, v);

const OWNER_OPS = [
  'itemAdd',
  'itemEdit',
  'itemRemove',
  'itemGive',
  'equip',
  'stow',
  'hotSpell',
  'itemUse',
  'wealth',
  'advance',
];
const K_OPS = [...OWNER_OPS, 'lootRoll', 'levelUp'];

const ITEM = { name: 'Brass Ladle', kind: 'gear', tier: 'bronze' };
const TABLE = { name: 'Junk Drawer', tier: '', entries: [{ text: 'A bent fork', weight: 1 }] };
const FIELDS = {
  itemAdd: { item: ITEM, qty: 1 },
  itemEdit: { itemId: 'k1', qty: 2 },
  itemRemove: { itemId: 'k1' },
  itemGive: { itemId: 'k1', to: 'c2' },
  equip: { itemId: 'k1', slot: 'head' },
  stow: { itemId: 'k1', to: 'hot' },
  hotSpell: { name: 'Heal', on: true },
  itemUse: { itemId: 'k1' },
  wealth: { field: 'gold', delta: 5 },
  advance: { when: 'session' },
  lootRoll: { table: TABLE },
};

// c1 is seat s1's, c2 is seat s2's, c3 is unclaimed. s9 is a player with no crawler.
const VIEW = view([
  { id: 'c1', owner: 's1', name: 'Dana (sample)' },
  { id: 'c2', owner: 's2', name: 'Marcus (sample)' },
  { id: 'c3', owner: '' },
]);
const GM = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const P1 = { role: ROLE.player, seat: 's1', label: 'Dana (sample)' };
const P2 = { role: ROLE.player, seat: 's2', label: 'Marcus (sample)' };
const P9 = { role: ROLE.player, seat: 's9', label: 'player' };

/** A K op as a client sends it: crawler ops carry cid and base; levelUp carries cids. */
function kop(type, cid = 'c1', extra = {}) {
  if (type === 'levelUp') return { opId: newOpId('lvl'), type, cids: [cid], reason: 'hours', ...extra };
  return { opId: newOpId(type.slice(0, 6)), type, cid, base: 3, ...FIELDS[type], ...extra };
}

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
const allow = (actor, op, why) => assert.deepEqual(decide(actor, op), { ok: true }, why);
function deny(actor, op, codes, why) {
  const out = decide(actor, op);
  assert.equal(out.ok, false, `${why}: refused`);
  assert.ok([].concat(codes).includes(out.code), `${why}: code ${out.code}, expected ${[].concat(codes).join(' or ')}`);
}

test('K1-AC7 authorize loads', () => {
  assert.ok(mod.mod, `cannot load src/worker/party/authz.js: ${mod.error && mod.error.message}`);
});

// ================================================================ owner and GM ops
for (const type of OWNER_OPS) {
  test(`K1-AC7 GM may ${type} on any crawler`, () => {
    for (const cid of ['c1', 'c2', 'c3']) allow(GM, kop(type, cid), `GM ${type} on ${cid}`);
  });
  test(`K1-AC7 a player may ${type} only on their own crawler`, () => {
    allow(P1, kop(type, 'c1'), `owner ${type} on c1`);
    deny(P1, kop(type, 'c2'), 'forbidden', `${type} on another player's crawler`);
    deny(P1, kop(type, 'c3'), 'forbidden', `${type} on an unclaimed crawler`);
    deny(P1, kop(type, 'cnobody'), ['forbidden', 'not_found'], `${type} on no crawler`);
  });
  test(`K1-AC7 a player with no crawler may not ${type}`, () => {
    for (const cid of ['c1', 'c2', 'c3']) deny(P9, kop(type, cid), 'forbidden', `${type} on ${cid}`);
  });
}

test('K1-AC7 itemGive is decided on the source crawler: its owner may give to anyone, the receiver owner may not take', () => {
  allow(P1, kop('itemGive', 'c1', { to: 'c2' }), 's1 gives from c1 to c2');
  allow(P1, kop('itemGive', 'c1', { to: 'c3' }), 's1 gives from c1 to an unclaimed crawler');
  deny(P1, kop('itemGive', 'c2', { to: 'c1' }), 'forbidden', 's1 takes from c2');
  allow(P2, kop('itemGive', 'c2', { to: 'c1' }), 's2 gives from c2 to c1');
  deny(P2, kop('itemGive', 'c3', { to: 'c2' }), 'forbidden', 's2 takes from an unclaimed crawler');
  allow(GM, kop('itemGive', 'c3', { to: 'c1' }), 'GM moves from c3 to c1');
});

// ================================================================ GM-only
test('K1-AC7 lootRoll: the GM on any crawler; never a player, not even on their own', () => {
  for (const cid of ['c1', 'c2', 'c3']) allow(GM, kop('lootRoll', cid), `GM lootRoll on ${cid}`);
  deny(P1, kop('lootRoll', 'c1'), 'forbidden', 'owner lootRoll');
  deny(P1, kop('lootRoll', 'c2'), 'forbidden', 'player lootRoll on another crawler');
  deny(P9, kop('lootRoll', 'c3'), 'forbidden', 'player with no crawler lootRoll');
});

test('K1-AC7 levelUp: the GM only, for one or many crawlers', () => {
  allow(GM, kop('levelUp', 'c1'), 'GM levelUp c1');
  allow(GM, { ...kop('levelUp', 'c1'), cids: ['c1', 'c2', 'c3'], reason: 'quest', n: 2 }, 'GM levelUp everyone');
  for (const actor of [P1, P2, P9]) {
    deny(actor, kop('levelUp', 'c1'), 'forbidden', `${actor.seat} levelUp c1`);
    deny(
      actor,
      { ...kop('levelUp', 'c1'), cids: [actor.seat === 's1' ? 'c1' : 'c2'] },
      'forbidden',
      `${actor.seat} levelUp own`,
    );
  }
});

// ================================================================ identity only from the actor; unknown roles
test('K1-AC7 role and seat come from the actor, never from the op', () => {
  for (const extra of [{ role: ROLE.gm }, { seat: 's1' }, { owner: 's9' }, { actor: GM }]) {
    deny(P9, kop('equip', 'c1', extra), 'forbidden', `equip with ${Object.keys(extra)}`);
    deny(P1, kop('lootRoll', 'c1', extra), 'forbidden', `lootRoll with ${Object.keys(extra)}`);
    deny(P1, kop('levelUp', 'c1', extra), 'forbidden', `levelUp with ${Object.keys(extra)}`);
  }
});

test('K1-AC7 an unknown or missing role is refused for every K op type', () => {
  for (const role of ['admin', 'GM', 'g', 'p', 'owner', '', undefined, null, 1]) {
    for (const type of K_OPS)
      deny({ role, seat: 's1', label: 'x' }, kop(type, 'c1'), 'forbidden', `role ${role} ${type}`);
  }
});

test('K1-AC7 an empty seat never owns an unclaimed crawler for a K op', () => {
  const blank = { role: ROLE.player, seat: '', label: 'x' };
  for (const type of OWNER_OPS) deny(blank, kop(type, 'c3'), 'forbidden', `empty seat ${type} on c3`);
});

test('K1-AC7 table: every role x every K op type gives the K op table answer', () => {
  const rows = [];
  const want = [];
  for (const type of K_OPS) {
    for (const [who, actor] of [
      ['gm', GM],
      ['owner', P1],
      ['other-player', P2],
      ['player-none', P9],
    ]) {
      const out = decide(actor, kop(type, 'c1'));
      rows.push(`${type}/${who}:${out.ok ? 'ok' : out.code}`);
      const gmOnly = type === 'lootRoll' || type === 'levelUp';
      const ok = who === 'gm' || (who === 'owner' && !gmOnly);
      want.push(`${type}/${who}:${ok ? 'ok' : 'forbidden'}`);
    }
  }
  assert.deepEqual(rows, want);
});
