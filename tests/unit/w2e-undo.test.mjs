// SPEC W2-E ("Undo an act", GM 12 Dec 2026): an `act` pushes an ordinary undo step on the actor (AC1); `undo` puts back the
// actor's record, the fight (one step, as fightUndo) and each other crawler the act changed (a new ver, no undo step of its
// own), or is refused `undo_late` with nothing changed when the fight moved on, ended, or a touched crawler changed (AC2).
// Written from docs/SPEC.md "W2-E", "W2-B" and "W2-D" before the code. Items and crawlers are invented.
// Dice: rngOf(f) makes the FIRST die (the d20) show f and every later die the middle face. Dana (STR +3) has "Ladle Swing"
// rank 2 (to hit +5 against Test Mob Evade 11); Marcus has Fire Fingers (3 mana).
// Readings: after an undo, "the fight equals the fight before the act" is checked on mobs, round and step (the fight log keeps
// its entries as history); "the actor's record is back" means deep equality with the record before the act.
// Run: node --test tests/unit/w2e-undo.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, L, NOW, DANA, MARCUS, SAM, TEST_MOB, clone, mk as mkBase, start } from '../support/combat-fixtures.mjs';

const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const P1 = { role: 'player', seat: 'seat-p1', label: '' };
const P2 = { role: 'player', seat: 'seat-p2', label: '' };
const REJECTED = [
  'stale',
  'forbidden',
  'invalid',
  'too_big',
  'rate',
  'cap',
  'taken',
  'mana',
  'dying',
  'not_found',
  'busy',
  'no_actions',
  'targets',
  'not_hot',
  'no_junk',
  // W2-E: the new code for an undo that is too late
  'undo_late',
];

const LADLE = { n: 'Ladle Swing', rk: 2, st: 'STR', kind: 'Attack', ck: 'Evade', tick: false, src: '', bk: 0 };
const norm = (it) => {
  const v = L.validateItem(it);
  assert.ok(v.ok, `fixture ${it.name} must validate: ${JSON.stringify(v.errors)}`);
  return v.value;
};
let kseq = 0;
const ent = (it, qty = 1, at = 'hot') => ({ id: `kue${++kseq}`, item: norm(it), qty, at, note: '' });
const HEAL_POT = { name: 'Salve Pot', kind: 'consumable', tier: 'bronze', use: { effect: 'heal', dice: '2d4+2' } };
const FIRE_CLOUD = {
  name: 'Ember Cloud',
  kind: 'consumable',
  tier: 'bronze',
  use: { effect: 'damage', dice: '1d4+1', damageType: 'Fire', area: true },
};

const find = (st, cid) => st.crawlers.find((c) => c.rec.id === cid);
const rec = (st, cid) => find(st, cid).rec;
// the `updated` stamp names who touched a record last, so it is left out when comparing another crawler's record
const bare = (r) => ({ ...clone(r), updated: undefined });
const mobOf = (st, letter) => st.fight.mobs.find((m) => m.letter === letter);
const slotsNow = (st, cid) => 10 - rec(st, cid).state.slotsLost;
const face = (f, sides) => (f - 0.5) / sides;
const rngOf = (f) => {
  let i = 0;
  return () => (i++ === 0 ? face(f, 20) : 0.5);
};
const mid = () => 0.5;
let seq = 0;
const cop = (st, type, cid, fields = {}) => ({
  opId: `w2e-${++seq}-t`,
  type,
  cid,
  base: find(st, cid) ? find(st, cid).ver : 0,
  ...fields,
});
const fop = (type, fields = {}) => ({ opId: `w2e-${++seq}-f`, type, ...fields });
const mobT = (letter) => ({ kind: 'mob', letter });
const crawT = (id) => ({ kind: 'crawler', id });
const ctxOf = (o = {}) => ({ rng: o.rng || mid, now: () => NOW, actor: o.actor || GM });
const run = (st, op, o = {}) => {
  const before = clone(st);
  const out = A.applyOp(st, op, ctxOf(o));
  assert.deepEqual(st, before, 'applyOp never mutates its input');
  return out;
};
function refuse(st, op, code, o = {}) {
  const before = clone(st);
  let threw = null;
  try {
    A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} should be refused ${code} but applied`);
  assert.ok(REJECTED.includes(threw.message), `"${threw.message}" is not a rejected code`);
  assert.ok([].concat(code).includes(threw.message), `refused "${threw.message}", expected ${code}`);
  assert.deepEqual(st, before, 'a refused op leaves the state unchanged');
}

/** Fight with 2 Test Mobs; seat-p1 owns Dana, seat-p2 owns Marcus. Sam is unowned. */
function setup() {
  const dana = mkBase('dana', DANA, (r) => {
    r.skills.push(clone(LADLE));
    r.attacks['Ladle Swing'] = { die: '1d6', stat: 'STR' };
    r.kit = { items: [ent(FIRE_CLOUD, 2), ent(HEAL_POT, 2)], spells: [], gold: 0, junk: 0 };
  });
  const marcus = mkBase('marcus', MARCUS, (r) => {
    r.kit = { items: [ent(HEAL_POT, 1)], spells: [], gold: 0, junk: 0 };
  });
  const sam = mkBase('sam', SAM);
  let st = A.newState([dana, marcus, sam], NOW);
  st = A.applyOp(st, { opId: `w2e-${++seq}-c1`, type: 'claim', cid: DANA }, ctxOf({ actor: P1 })).state;
  st = A.applyOp(st, { opId: `w2e-${++seq}-c2`, type: 'claim', cid: MARCUS }, ctxOf({ actor: P2 })).state;
  st = start(st, { entries: [{ monster: clone(TEST_MOB), count: 2 }] });
  return st;
}
const itemId = (st, cid, name) => rec(st, cid).kit.items.find((e) => e.item.name === name).id;
const fightShape = (st) => ({ mobs: st.fight.mobs, round: st.fight.round, step: st.fight.step });
const actOp = (st, cid, what, fields) => cop(st, 'act', cid, { what, ...fields });
const undoOp = (st, cid) => cop(st, 'undo', cid, {});
const atk = (st) => actOp(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] });

// ---------------------------------------------------------------- AC1/AC2: undo takes the act back
test('W2-E AC1 AC2 the player undoes their attack: actions back, mobs and round/step as before, result.undone set', () => {
  const st = setup();
  const act = run(st, atk(st), { rng: rngOf(20), actor: P1 });
  assert.ok(mobOf(act.state, 'A').slotsLost > 0, 'fixture: the attack hurt the mob');
  assert.ok(rec(act.state, DANA).state.actions < rec(st, DANA).state.actions);
  const out = run(act.state, undoOp(act.state, DANA), { actor: P1 });
  assert.ok(out.result && out.result.undone, 'result.undone is set');
  assert.equal(rec(out.state, DANA).state.actions, rec(st, DANA).state.actions);
  assert.deepEqual(rec(out.state, DANA), rec(st, DANA), "the actor's record is as before the act");
  assert.deepEqual(fightShape(out.state), fightShape(st), 'the fight is as before the act');
});

test('W2-E AC1 AC2 the player undoes a damaging cast: mana and mob health come back', () => {
  let st = setup();
  st = A.applyOp(st, cop(st, 'hotSpell', MARCUS, { name: 'Fire Fingers', on: true }), ctxOf()).state;
  const act = run(st, actOp(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), {
    rng: rngOf(20),
    actor: P2,
  });
  assert.ok(rec(act.state, MARCUS).state.mana < rec(st, MARCUS).state.mana, 'fixture: mana spent');
  const out = run(act.state, undoOp(act.state, MARCUS), { actor: P2 });
  assert.equal(rec(out.state, MARCUS).state.mana, rec(st, MARCUS).state.mana);
  assert.equal(rec(out.state, MARCUS).state.actions, rec(st, MARCUS).state.actions);
  assert.deepEqual(fightShape(out.state), fightShape(st));
});

test('W2-E AC1 AC2 the player undoes an item use: the item quantity comes back', () => {
  const st = setup();
  const id = itemId(st, DANA, 'Ember Cloud');
  const act = run(st, actOp(st, DANA, 'item', { itemId: id, targets: [mobT('A')] }), { rng: rngOf(20), actor: P1 });
  const q = (s) => (rec(s, DANA).kit.items.find((e) => e.id === id) || { qty: 0 }).qty;
  assert.equal(q(act.state), 1, 'fixture: one used');
  const out = run(act.state, undoOp(act.state, DANA), { actor: P1 });
  assert.equal(q(out.state), 2);
  assert.deepEqual(rec(out.state, DANA), rec(st, DANA));
  assert.deepEqual(fightShape(out.state), fightShape(st));
});

test('W2-E AC2 an area item that hurt Sam and the thrower: undo puts both records back, with new vers and no undo step of their own', () => {
  const st = setup();
  const id = itemId(st, DANA, 'Ember Cloud');
  const act = run(st, actOp(st, DANA, 'item', { itemId: id, targets: [mobT('A'), crawT(SAM), crawT(DANA)] }), {
    rng: rngOf(20),
    actor: P1,
  });
  assert.ok(slotsNow(act.state, SAM) < 10, 'fixture: Sam was hurt');
  const out = run(act.state, undoOp(act.state, DANA), { actor: P1 });
  assert.equal(slotsNow(out.state, SAM), 10, "Sam's slots are back");
  assert.deepEqual(bare(rec(out.state, SAM)), bare(rec(st, SAM)));
  assert.deepEqual(rec(out.state, DANA), rec(st, DANA));
  assert.notEqual(find(out.state, SAM).ver, find(act.state, SAM).ver, "Sam's ver moved on");
  assert.ok(out.changed.includes(SAM));
  const nUndo = (s, cid) => ((s.undo && s.undo[cid]) || []).length;
  assert.equal(nUndo(out.state, SAM), nUndo(act.state, SAM), 'no undo step of its own for Sam');
  assert.deepEqual(fightShape(out.state), fightShape(st));
});

test('W2-E AC2 a heal item on another crawler: undo takes the slots back', () => {
  let st = setup();
  st = A.applyOp(st, cop(st, 'damage', SAM, { amount: 6, mode: 'normal' }), ctxOf()).state;
  const hurt = slotsNow(st, SAM);
  assert.ok(hurt < 10, 'fixture: Sam is hurt');
  const id = itemId(st, DANA, 'Salve Pot');
  const act = run(st, actOp(st, DANA, 'item', { itemId: id, targets: [crawT(SAM)] }), { actor: P1 });
  assert.ok(slotsNow(act.state, SAM) > hurt, 'fixture: Sam was healed');
  const out = run(act.state, undoOp(act.state, DANA), { actor: P1 });
  assert.equal(slotsNow(out.state, SAM), hurt);
  assert.deepEqual(bare(rec(out.state, SAM)), bare(rec(st, SAM)));
  assert.deepEqual(rec(out.state, DANA), rec(st, DANA));
});

test('W2-E AC1 an act that touched only crawlers (heal item on self, no fight) undoes too', () => {
  let st = A.newState(
    [
      mkBase('dana', DANA, (r) => {
        r.kit = { items: [ent(HEAL_POT, 2)], spells: [], gold: 0, junk: 0 };
      }),
    ],
    NOW,
  );
  st = A.applyOp(st, { opId: `w2e-${++seq}-c`, type: 'claim', cid: DANA }, ctxOf({ actor: P1 })).state;
  st = A.applyOp(st, cop(st, 'damage', DANA, { amount: 6, mode: 'normal' }), ctxOf()).state;
  const act = run(st, actOp(st, DANA, 'item', { itemId: itemId(st, DANA, 'Salve Pot'), targets: [crawT(DANA)] }), {
    actor: P1,
  });
  assert.ok(slotsNow(act.state, DANA) > slotsNow(st, DANA), 'fixture: healed');
  const out = run(act.state, undoOp(act.state, DANA), { actor: P1 });
  assert.deepEqual(rec(out.state, DANA), rec(st, DANA));
});

test('W2-E AC1 the GM can undo a player act too', () => {
  const st = setup();
  const act = run(st, atk(st), { rng: rngOf(20), actor: P1 });
  const out = run(act.state, undoOp(act.state, DANA), { actor: GM });
  assert.deepEqual(rec(out.state, DANA), rec(st, DANA));
  assert.deepEqual(fightShape(out.state), fightShape(st));
});

test("W2-E AC1 a different player's seat cannot undo it: forbidden", () => {
  const st = setup();
  const act = run(st, atk(st), { rng: rngOf(20), actor: P1 });
  refuse(act.state, undoOp(act.state, DANA), 'forbidden', { actor: P2 });
});

// ---------------------------------------------------------------- AC2: too late
test('W2-E AC2 a GM fight step after the act makes the undo undo_late, nothing changes', () => {
  const st = setup();
  const act = run(st, atk(st), { rng: rngOf(20), actor: P1 });
  const later = run(act.state, fop('fightStep', { to: 'next' })).state;
  refuse(later, undoOp(later, DANA), 'undo_late', { actor: P1 });
});

test('W2-E AC2 a GM mobDamage after the act makes the undo undo_late', () => {
  const st = setup();
  const act = run(st, atk(st), { rng: rngOf(20), actor: P1 });
  const later = run(act.state, fop('mobDamage', { letter: 'B', amount: 1 })).state;
  refuse(later, undoOp(later, DANA), 'undo_late', { actor: P1 });
});

test('W2-E AC2 the fight ending after the act makes the undo undo_late', () => {
  const st = setup();
  const act = run(st, atk(st), { rng: rngOf(20), actor: P1 });
  const later = run(act.state, fop('fightEnd')).state;
  // Lead: fightEnd turns In combat off on every crawler (an undo step by the GM), so the act is no longer Dana's last
  // change: the player's undo is refused (`forbidden`, not their step) and nothing changes
  refuse(later, undoOp(later, DANA), ['undo_late', 'forbidden'], { actor: P1 });
});

// Lead: the GM's later damage must take a slot (6), or Sam's record (and ver) doesn't change at all
test('W2-E AC2 another crawler the act touched changing afterwards makes the undo undo_late', () => {
  const st = setup();
  const id = itemId(st, DANA, 'Ember Cloud');
  const act = run(st, actOp(st, DANA, 'item', { itemId: id, targets: [mobT('A'), crawT(SAM)] }), {
    rng: rngOf(20),
    actor: P1,
  });
  assert.ok(slotsNow(act.state, SAM) < 10, 'fixture: Sam was hurt');
  const later = run(act.state, cop(act.state, 'damage', SAM, { amount: 6, mode: 'normal' })).state;
  refuse(later, undoOp(later, DANA), 'undo_late', { actor: P1 });
});

test('W2-E AC2 a heal on Sam that Sam then changes (no fight change) makes the undo undo_late', () => {
  let st = setup();
  st = A.applyOp(st, cop(st, 'damage', SAM, { amount: 6, mode: 'normal' }), ctxOf()).state;
  const act = run(st, actOp(st, DANA, 'item', { itemId: itemId(st, DANA, 'Salve Pot'), targets: [crawT(SAM)] }), {
    actor: P1,
  });
  const later = run(act.state, cop(act.state, 'damage', SAM, { amount: 6, mode: 'normal' })).state;
  refuse(later, undoOp(later, DANA), 'undo_late', { actor: P1 });
});
