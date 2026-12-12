// SPEC W2-B ("One op for acting on targets (server)"), the reducer half, through DCCActions.applyOp: the crawler op `act`
// (attack, cast, item), Retrieve costs for stow and equip (AC3), and the crawler op `junkPull` (AC4). Written from
// docs/SPEC.md "W2" (Decisions 1-7, W2-A, W2-B) before the code. Monsters are invented (tests/support/combat-fixtures.mjs:
// "Test Mob", Evade 10+F = 11, DR 1+F = 2, slot value 2). Items are invented ("Salve Pot", "Spark Jar", "Glue Bomb").
// Dice: ctx.rng is a fake. rngOf(f) makes the FIRST die (the d20) show f and every later die show the middle face (0.5),
// so damage dice are the same face whatever their order. Expected damage and slots are worked out with the existing
// DCCPlay.damage, DCCLibrary.damageMob and DCCPlay.degree, never typed in.
//
// Crawlers: Dana (STR +3), own Attack skill "Ladle Swing" rank 2, die 1d6, STR: to hit d20 + 2 + 3 = +5, rank die 1d2.
// Marcus (INT +3): Fire Fingers rank 3 (3 mana, 1d4 Fire, no rank die below rank 5), Heal. Sam: plain.
//
// Readings (where the spec is open; assertions on these are kept loose):
//   W2-R1  The d20 is the first die the op takes (no Advantage or Disadvantage); damage dice follow.
//   W2-R2  Refusal codes: no action left is `no_actions`; not enough mana is `mana`; a Dying or dead actor is `dying`;
//          a thing not on the Hotlist, a bad target, a bad count, a missing item or spell is `invalid` or `not_found`.
//   W2-R3  `act` writes a `kind: 'd20'` entry (with `kept` = the natural die and `degree`) to the crawler's roll log, and
//          adds at least one entry to the fight log. Texts are not pinned.
//   W2-R4  Heal by an item: slots = floor(dice total / the target's slot value), at least 1; the dice used here make it exact.
//   W2-R5  A damaging item rolls to hit like an attack (decision 2). Its degree is not pinned here (the item has no rank),
//          so its damage is checked against the set of outcomes {miss, hit, hit + Floor, crit}.
//   W2-R6  Out of combat: a crawler is "In combat" when state.inCombat is true (the `round` op `combatOn` / `combatOff`).
//   W2-R7  Undo: a player's own `undo` after an `act` neither restores the crawler's mana or actions nor changes the mobs;
//          it may be refused or may undo an earlier step.
//   W2-R8  A weapon attack by a Hotlist weapon: act { what: 'attack', name: <the weapon's skill>, targets: [mob] }; the
//          server equips the weapon into a free hand first, free of any action cost.
// Every test name starts with its requirement id. Run: node --test tests/unit/w2-act.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import {
  A,
  P,
  L,
  R,
  S,
  TEST_MOB,
  BRASS_DRONE,
  NOW,
  DANA,
  MARCUS,
  SAM,
  clone,
  mk as mkBase,
  start,
  startOp,
} from '../support/combat-fixtures.mjs';

const require = createRequire(import.meta.url);
const E = require('../../src/rules/effects.js');

const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const PLAYER = { role: 'player', seat: 'seat-p1', label: 'Player 1' };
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
  // lead: the server's W2 codes (src/worker/party/object.js REJECTED)
  'targets',
  'not_hot',
  'no_junk',
];

// ---------------------------------------------------------------- fixtures
const LADLE = { n: 'Ladle Swing', rk: 2, st: 'STR', kind: 'Attack', ck: 'Evade', tick: false, src: '', bk: 0 };
const norm = (it) => {
  const v = L.validateItem(it);
  assert.ok(v.ok, `fixture ${it.name} must validate: ${JSON.stringify(v.errors)}`);
  return v.value;
};
let kseq = 0;
const ent = (it, o = {}) => {
  const e = { id: o.id || `kw2${++kseq}`, item: norm(it), qty: o.qty ?? 1, at: o.at || 'pack', note: '' };
  return e;
};
const HEAL_POT = { name: 'Salve Pot', kind: 'consumable', tier: 'bronze', use: { effect: 'heal', dice: '2d4+2' } };
const HEAL_ANY = {
  name: 'Wide Salve',
  kind: 'consumable',
  tier: 'bronze',
  use: { effect: 'heal', dice: '2d4+2', targets: 'any' },
};
const MANA_POT = { name: 'Spark Jar', kind: 'consumable', tier: 'bronze', use: { effect: 'mana', dice: '1d4' } };
const BURN_BOMB = {
  name: 'Glue Bomb',
  kind: 'consumable',
  tier: 'bronze',
  use: { effect: 'debuff', debuff: 'woozy', rounds: 3 },
};
const BURN_ANY = {
  name: 'Glue Mist',
  kind: 'consumable',
  tier: 'bronze',
  use: { effect: 'debuff', debuff: 'woozy', rounds: 3, targets: 'any' },
};
const BURN_AREA = {
  name: 'Glue Cloud',
  kind: 'consumable',
  tier: 'bronze',
  use: { effect: 'debuff', debuff: 'sore', area: true },
};
const FIRE_JAR = {
  name: 'Ember Jar',
  kind: 'consumable',
  tier: 'bronze',
  use: { effect: 'damage', dice: '1d4+1', damageType: 'Fire' },
};
const FIRE_CLOUD = {
  name: 'Ember Cloud',
  kind: 'consumable',
  tier: 'bronze',
  use: { effect: 'damage', dice: '1d4+1', damageType: 'Fire', area: true },
};
const SELF_ONLY = {
  name: 'Self Salve',
  kind: 'consumable',
  tier: 'bronze',
  use: { effect: 'heal', dice: '2d4+2', targets: 'self' },
};
const PLAIN = { name: 'Brass Ladle', kind: 'gear', tier: 'bronze' };
const SPOON = {
  name: 'Copper Spoon',
  kind: 'weapon',
  tier: 'bronze',
  slot: 'held1',
  weapon: { skill: 'Ladle Swing', stat: 'STR', dmgStat: 'STR', die: '1d8', type: 'Blunt', range: 'Melee' },
};
const SPOON2 = { ...SPOON, name: 'Tin Spoon', slot: 'held2' };

const clean = (o) => JSON.parse(JSON.stringify(o));
function crawlers(mut = {}) {
  const dana = mkBase('dana', DANA, (r) => {
    r.skills.push(clean(LADLE));
    r.attacks['Ladle Swing'] = { die: '1d6', stat: 'STR' };
    if (mut.dana) mut.dana(r);
  });
  const marcus = mkBase('marcus', MARCUS, (r) => mut.marcus && mut.marcus(r));
  const sam = mkBase('sam', SAM, (r) => mut.sam && mut.sam(r));
  return [dana, marcus, sam];
}
const withKit =
  (items, extra = {}) =>
  (r) => {
    r.kit = { items, spells: [], gold: 0, junk: 0, ...extra };
  };
const find = (st, cid) => st.crawlers.find((c) => c.rec.id === cid);
const rec = (st, cid) => find(st, cid).rec;
const logs = (st, cid) => (st.logs && st.logs[cid]) || [];
const mobOf = (st, letter) => st.fight.mobs.find((m) => m.letter === letter);
const slotsNow = (st, cid) => 10 - rec(st, cid).state.slotsLost;
let seq = 0;
const cop = (st, type, cid, fields = {}) => ({
  opId: `w2-${++seq}-t`,
  type,
  cid,
  base: find(st, cid) ? find(st, cid).ver : 0,
  ...fields,
});
const face = (f, sides) => (f - 0.5) / sides;
/** First die shows f on a d20, every later die its middle face. */
const rngOf = (f) => {
  let i = 0;
  return () => (i++ === 0 ? face(f, 20) : 0.5);
};
const mid = () => 0.5;
const ctxOf = (o = {}) => ({ rng: o.rng || mid, now: () => NOW, actor: o.actor || GM });

function apply(st, op, o = {}) {
  const before = clone(st);
  let out;
  try {
    out = A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    assert.fail(`${op.type} ${JSON.stringify(op).slice(0, 260)} was refused (${e && e.message}) but should apply`);
  }
  assert.deepEqual(st, before, 'applyOp never mutates its input');
  assert.equal(out.state.version, st.version + 1, `${op.type} adds 1 to version`);
  for (const c of out.state.crawlers) {
    const old = find(st, c.rec.id);
    if (old && !isDeepStrictEqual(old.rec, c.rec))
      assert.ok(out.changed.includes(c.rec.id), `${op.type}: ${c.rec.id} changed but is not in result.changed`);
    assert.doesNotThrow(() => P.sanitize(c.rec), `${op.type}: ${c.rec.id} passes DCCPlay.sanitize strictly`);
  }
  return out;
}
function refuse(st, op, codes, o = {}) {
  const want = [].concat(codes);
  const before = clone(st);
  let threw = null;
  try {
    A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} ${JSON.stringify(op).slice(0, 260)} should be refused (${want.join(' or ')})`);
  assert.ok(REJECTED.includes(threw.message), `"${threw.message}" is not a rejected code`);
  assert.ok(want.includes(threw.message), `${op.type} refused "${threw.message}", expected ${want.join(' or ')}`);
  assert.deepEqual(st, before, `a refused ${op.type} leaves the whole state unchanged`);
}
// lead: the server's own refusal codes for these cases are 'targets' (target count, group, down or no fight) and 'not_hot'
const BAD = ['invalid', 'not_found', 'targets', 'not_hot'];

/** A fight with `mobs` Test Mobs (A, B, C...) and three crawlers (all In combat, 2 actions). */
function fight(mut = {}, { mobs = 2, entries } = {}) {
  const st0 = A.newState(crawlers(mut), NOW);
  return start(st0, { entries: entries || [{ monster: clone(TEST_MOB), count: mobs }] });
}
const hot = (st, cid, name, on = true) => apply(st, cop(st, 'hotSpell', cid, { name, on })).state;
const act = (st, cid, what, fields) => cop(st, 'act', cid, { what, ...fields });
const mobT = (letter) => ({ kind: 'mob', letter });
const crawT = (id) => ({ kind: 'crawler', id });
const itemOf = (st, cid, name) => rec(st, cid).kit.items.find((e) => e.item.name === name);

/** What a hit by `info` deals with the middle die face, and the mob after it (oracle: DCCPlay.damage + DCCLibrary.damageMob). */
function hitOn(mob, o) {
  const dm = P.damage({
    baseDie: o.baseDie,
    rankDie: o.rankDie || '',
    statMod: o.statMod,
    floor: 1,
    crit: !!o.crit,
    amazing: !!o.amazing,
    rng: mid,
  });
  const r = L.damageMob(mob, dm.total, o.type || '');
  return { total: dm.total, slotsLost: r.mob.slotsLost, slots: r.slots };
}
const DANA_HIT = { baseDie: '1d6', rankDie: R.rankDie(2), statMod: 3 };
const FF_HIT = { baseDie: '1d4', rankDie: '', statMod: 3, type: 'Fire' };
const dana = (st) => rec(st, DANA);

// ---------------------------------------------------------------- the op list
test('W2-B AC1 DCCActions.OPS lists act and junkPull', () => {
  const ops = Array.isArray(A.OPS) ? A.OPS : Object.keys(A.OPS);
  assert.ok(ops.includes('act'), 'act');
  assert.ok(ops.includes('junkPull'), 'junkPull');
});

// ---------------------------------------------------------------- attack: hit and miss
// Evade 11; Dana's to hit is d20 + 5.
const DEGREES = [
  // [natural d20, expected degree, hits, label]
  [6, 'success', true, 'Standard Success (beat by 0)'],
  [16, 'amazing', true, 'Amazing Success (beat by 10)'],
  [20, 'crit', true, 'Natural 20'],
  [4, 'near', false, 'Near Miss'],
  [2, 'fail', false, 'Standard Fail'],
  [1, 'critfail', false, 'Natural 1'],
];
for (const [f, degree, hits, label] of DEGREES) {
  test(`W2-B AC1 Decision 2: an attack at ${label} (d20 ${f}) ${hits ? 'hits and damages the mob' : 'misses and changes no mob'}`, () => {
    const st = fight();
    const ev = mobOf(st, 'A').evade;
    assert.equal(P.degree(f + 5, ev, f), degree, 'fixture: the degree this test expects');
    const out = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(f) });
    const want = hits
      ? hitOn(mobOf(st, 'A'), { ...DANA_HIT, crit: degree === 'crit', amazing: degree === 'amazing' })
      : null;
    assert.equal(mobOf(out.state, 'A').slotsLost, want ? want.slotsLost : 0, 'mob A health');
    assert.equal(mobOf(out.state, 'B').slotsLost, 0, 'mob B is untouched');
    assert.equal(rec(out.state, DANA).state.actions, 1, 'an attack costs 1 action In combat');
    const d20 = logs(out.state, DANA).find((e) => e.kind === 'd20' && !logs(st, DANA).some((o) => o.id === e.id));
    assert.ok(d20, 'the roll log gains a d20 entry (W2-R3)');
    assert.equal(d20.kept, f);
    assert.equal(d20.degree, degree);
    assert.ok(out.state.fight.log.length > st.fight.log.length, 'the fight log gains an entry');
  });
}

test('W2-B AC1 Decision 2: a Major Fail (beat by -10 or worse) misses', () => {
  let st = fight();
  st = apply(st, { opId: 'w2-edit', type: 'mobEdit', letter: 'A', field: 'evade', value: 40 }).state;
  const out = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(8) });
  assert.equal(mobOf(out.state, 'A').slotsLost, 0);
  const d20 = logs(out.state, DANA)
    .filter((e) => e.kind === 'd20')
    .pop();
  assert.equal(d20.degree, 'major');
});

test('W2-B AC1 Decision 2: Natural 20 doubles the base dice only; Amazing Success adds the Floor (checked against the oracle)', () => {
  const st = fight();
  const mob = mobOf(st, 'A');
  const plain = hitOn(mob, DANA_HIT);
  const crit = hitOn(mob, { ...DANA_HIT, crit: true });
  const amaz = hitOn(mob, { ...DANA_HIT, amazing: true });
  assert.ok(crit.total > plain.total, 'fixture: a crit deals more with the middle face');
  assert.equal(amaz.total, plain.total + 1, 'fixture: Amazing adds Floor 1');
  // the real ops differ from each other the same way, through the whole total (before DR, in the log of the damage)
  const lost = (f) =>
    mobOf(
      apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(f) }).state,
      'A',
    ).slotsLost;
  assert.equal(lost(6), plain.slotsLost);
  assert.equal(lost(20), crit.slotsLost);
  assert.equal(lost(16), amaz.slotsLost);
});

test('W2-B AC1 Decision 2: the damage goes through the mob DR (the same path as mobDamage)', () => {
  const st = fight();
  const viaAct = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), {
    rng: rngOf(6),
  }).state;
  const total = hitOn(mobOf(st, 'A'), DANA_HIT).total;
  const viaOp = apply(st, { opId: 'w2-md', type: 'mobDamage', letter: 'A', amount: total, damageType: '' }).state;
  assert.equal(mobOf(viaAct, 'A').slotsLost, mobOf(viaOp, 'A').slotsLost);
  assert.equal(mobOf(viaAct, 'A').down, mobOf(viaOp, 'A').down);
});

test('W2-B AC1 the standing modifier is part of the to-hit number (the same numbers the Roll tab uses)', () => {
  // Evade 11: d20 6 + 5 = 11 hits; with standing -2 it is 9, a Near Miss
  const st = fight({ dana: (r) => (r.state.standing = { v: -2, note: 'test' }) });
  const out = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(6) });
  assert.equal(mobOf(out.state, 'A').slotsLost, 0);
  const d20 = logs(out.state, DANA)
    .filter((e) => e.kind === 'd20')
    .pop();
  assert.equal(d20.degree, 'near');
});

test('W2-B AC1 a hit that takes the last slot puts the mob down; a Boss down is listed in the result', () => {
  let st = fight();
  st = apply(st, { opId: 'w2-e1', type: 'mobEdit', letter: 'A', field: 'slotsLost', value: 9 }).state;
  const out = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(20) });
  assert.equal(mobOf(out.state, 'A').down, true, 'mob A is down');
  assert.equal(mobOf(out.state, 'A').slotsLost, mobOf(out.state, 'A').slots, 'slotsLost never goes past slots');
  const boss = start(A.newState(crawlers(), NOW), {
    entries: [{ monster: clone({ ...TEST_MOB, kind: 'boss', hb: { slots: 3, each: 3 } }), count: 1 }],
  });
  const b = apply(boss, { opId: 'w2-e2', type: 'mobEdit', letter: 'A', field: 'slotsLost', value: 2 }).state;
  const r = apply(b, act(b, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(20) });
  assert.equal(mobOf(r.state, 'A').down, true);
  assert.ok(JSON.stringify(r.result).includes('bossDown'), 'the result lists bossDown like a mobDamage result');
  assert.ok((r.state.fight.bossPending || []).includes('A'), 'the Boss waits in fight.bossPending as for mobDamage');
});

test('W2-B AC1 Decision 3: a weapon or unarmed attack targets exactly one enemy (two is refused)', () => {
  const st = fight();
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A'), mobT('B')] }), BAD);
  refuse(st, act(st, DANA, 'attack', { name: 'Unarmed Combat', targets: [mobT('A'), mobT('B')] }), BAD);
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [] }), BAD);
  const one = apply(st, act(st, DANA, 'attack', { name: 'Unarmed Combat', targets: [mobT('B')] }), { rng: rngOf(20) });
  assert.ok(mobOf(one.state, 'B').slotsLost > 0, 'unarmed attack, one target');
});

test('W2-B AC1 an attack on a crawler is refused: damage never targets a crawler', () => {
  const st = fight();
  for (const t of [crawT(SAM), crawT(DANA), crawT(MARCUS)])
    refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [t] }), BAD);
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A'), crawT(SAM)] }), BAD);
  const ps = hot(st, MARCUS, 'Fire Fingers');
  refuse(ps, act(ps, MARCUS, 'cast', { name: 'Fire Fingers', targets: [crawT(SAM)] }), BAD);
  refuse(ps, act(ps, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A'), crawT(SAM)] }), BAD);
});

test('W2-B AC1 Decision 7: with no fight running there are no enemy targets', () => {
  const st = A.newState(crawlers(), NOW);
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), BAD);
  const ps = hot(st, MARCUS, 'Fire Fingers');
  refuse(ps, act(ps, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), BAD);
  const s2 = A.newState(crawlers({ dana: withKit([ent(HEAL_ANY)]) }), NOW);
  const id = rec(s2, DANA).kit.items[0].id;
  refuse(s2, act(s2, DANA, 'item', { itemId: id, targets: [mobT('A')] }), BAD);
});

test('W2-B AC1 targets: a mob that does not exist, is down, or is named twice is refused; so is a crawler not in the party', () => {
  let st = fight();
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('Z')] }), BAD);
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [{ kind: 'mob' }] }), BAD);
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [{ kind: 'dragon', letter: 'A' }] }), BAD);
  st = apply(st, { opId: 'w2-d', type: 'mobEdit', letter: 'A', field: 'down', value: true }).state;
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), BAD);
  const ps = hot(fight(), MARCUS, 'Fire Fingers');
  refuse(ps, act(ps, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A'), mobT('A')] }), BAD);
  const many = Array.from({ length: 13 }, (_, i) => mobT(String.fromCharCode(65 + i)));
  refuse(ps, act(ps, MARCUS, 'cast', { name: 'Fire Fingers', targets: many }), BAD);
});

test('W2-B AC1 act fields are checked: what, name, itemId, a skill that is not an attack, an unknown skill', () => {
  const st = fight();
  refuse(st, act(st, DANA, 'dance', { name: 'Ladle Swing', targets: [mobT('A')] }), BAD);
  refuse(st, act(st, DANA, 'attack', { targets: [mobT('A')] }), BAD);
  refuse(st, act(st, DANA, 'attack', { name: 'Survival', targets: [mobT('A')] }), BAD);
  refuse(st, act(st, DANA, 'attack', { name: 'Nonesuch', targets: [mobT('A')] }), BAD);
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing' }), BAD);
  refuse(st, act(st, DANA, 'item', { itemId: 'nope', targets: [mobT('A')] }), BAD);
  refuse(st, act(st, DANA, 'cast', { name: 'Ladle Swing', targets: [mobT('A')] }), BAD);
  refuse(st, act(st, 'cnobody', 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), BAD.concat('stale'));
});

// ---------------------------------------------------------------- costs
test('W2-B AC1 Decision 5: an attack costs 1 action In combat; the third attack in a round is refused no_actions', () => {
  let st = fight();
  st = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(2) }).state;
  assert.equal(dana(st).state.actions, 1);
  st = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(2) }).state;
  assert.equal(dana(st).state.actions, 0);
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), 'no_actions');
});

test('W2-B AC1 Decision 5: out of combat an attack costs no action', () => {
  let st = fight();
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOff' })).state;
  assert.equal(dana(st).state.inCombat, false);
  const before = dana(st).state.actions;
  st = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(2) }).state;
  assert.equal(dana(st).state.actions, before);
});

test('W2-B AC1 a Dying crawler cannot act', () => {
  let st = fight();
  st = apply(st, cop(st, 'damage', DANA, { amount: 200, mode: 'normal' })).state;
  assert.ok(dana(st).state.dying || dana(st).state.slotsLost >= 10, 'fixture: Dana is Dying');
  refuse(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), ['dying', 'invalid']);
});

test('W2-B AC1 a refused act changes nothing: not the actions, mana, mobs, logs or version', () => {
  const st = hot(fight(), MARCUS, 'Fire Fingers');
  refuse(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A'), mobT('Z')] }), BAD);
  let s = apply(st, cop(st, 'adjust', MARCUS, { field: 'aiFavor', delta: 1 })).state;
  s = apply(s, cop(s, 'edit', MARCUS, { field: 'mana', value: 2 })).state;
  assert.equal(rec(s, MARCUS).state.mana, 2, 'fixture: Marcus has 2 mana');
  refuse(s, act(s, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), 'mana');
});

// ---------------------------------------------------------------- spells
test('W2-B AC1 a cast: Fire Fingers hits with the INT numbers, spends 3 mana and 1 action, and damages the mob with its Fire type', () => {
  const st = hot(fight(), MARCUS, 'Fire Fingers');
  const out = apply(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), { rng: rngOf(8) });
  const want = hitOn(mobOf(st, 'A'), FF_HIT);
  assert.equal(mobOf(out.state, 'A').slotsLost, want.slotsLost);
  assert.equal(rec(out.state, MARCUS).state.mana, rec(st, MARCUS).state.mana - 3);
  assert.equal(rec(out.state, MARCUS).state.actions, 1);
  const d20 = logs(out.state, MARCUS)
    .filter((e) => e.kind === 'd20')
    .pop();
  assert.equal(d20.kept, 8);
  assert.equal(d20.total, 8 + 3 + 3, 'd20 + rank 3 + INT mod 3');
});

test('W2-B AC1 a cast that misses still spends the mana and the action', () => {
  const st = hot(fight(), MARCUS, 'Fire Fingers');
  const out = apply(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), { rng: rngOf(2) });
  assert.equal(mobOf(out.state, 'A').slotsLost, 0);
  assert.equal(rec(out.state, MARCUS).state.mana, rec(st, MARCUS).state.mana - 3);
  assert.equal(rec(out.state, MARCUS).state.actions, 1);
});

test('W2-B AC1 Decision 3: an area spell makes one attack roll against the first target and one damage roll for every picked mob, each with its own DR', () => {
  let st = hot(fight({}, { mobs: 3 }), MARCUS, 'Fire Fingers');
  st = apply(st, { opId: 'w2-dr1', type: 'mobEdit', letter: 'B', field: 'dr', value: 0 }).state;
  st = apply(st, { opId: 'w2-dr2', type: 'mobEdit', letter: 'C', field: 'dr', value: 3 }).state;
  // B's Evade is out of reach, but the roll is only against the first picked (A, Evade 11)
  st = apply(st, { opId: 'w2-ev', type: 'mobEdit', letter: 'B', field: 'evade', value: 90 }).state;
  const out = apply(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A'), mobT('B'), mobT('C')] }), {
    rng: rngOf(8),
  });
  for (const l of ['A', 'B', 'C'])
    assert.equal(mobOf(out.state, l).slotsLost, hitOn(mobOf(st, l), FF_HIT).slotsLost, `mob ${l}`);
  assert.ok(
    mobOf(out.state, 'B').slotsLost > mobOf(out.state, 'C').slotsLost,
    'DR 0 loses more than DR 3: each mob has its own DR',
  );
  assert.equal(
    logs(out.state, MARCUS).filter((e) => e.kind === 'd20').length,
    logs(st, MARCUS).filter((e) => e.kind === 'd20').length + 1,
    'one attack roll',
  );
  assert.equal(rec(out.state, MARCUS).state.mana, rec(st, MARCUS).state.mana - 3, 'mana is spent once');
  assert.equal(rec(out.state, MARCUS).state.actions, 1, 'one action');
});

test('W2-B AC1 Decision 3: an area spell that misses the first target hurts none of the picked mobs', () => {
  const st = hot(fight({}, { mobs: 3 }), MARCUS, 'Fire Fingers');
  const out = apply(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('C'), mobT('A'), mobT('B')] }), {
    rng: rngOf(2),
  });
  for (const l of ['A', 'B', 'C']) assert.equal(mobOf(out.state, l).slotsLost, 0);
});

test('W2-B AC1 Decision 5: In combat a cast must be of a spell on the Hotlist; out of combat any spell works', () => {
  const st = fight();
  refuse(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), BAD);
  const off = apply(st, cop(st, 'round', MARCUS, { action: 'combatOff' })).state;
  const out = apply(off, act(off, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), { rng: rngOf(8) });
  assert.equal(rec(out.state, MARCUS).state.actions, rec(off, MARCUS).state.actions, 'no action out of combat');
  assert.equal(rec(out.state, MARCUS).state.mana, rec(off, MARCUS).state.mana - 3, 'but the mana is spent');
});

test('W2-B AC1 a cast needs the mana: with too little it is refused mana', () => {
  let st = hot(fight(), MARCUS, 'Fire Fingers');
  st = apply(st, cop(st, 'edit', MARCUS, { field: 'mana', value: 2 })).state;
  refuse(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), 'mana');
});

test('W2-B AC1 Decision 4: Heal is self only: it heals 2 slots and spends its mana and action; another crawler or a mob is refused', () => {
  let st = fight();
  st = apply(st, cop(st, 'damage', DANA, { amount: 8, mode: 'normal' })).state; // Dana's slot value is 2
  st = hot(st, DANA, 'Heal');
  assert.equal(slotsNow(st, DANA), 6, 'fixture');
  const out = apply(st, act(st, DANA, 'cast', { name: 'Heal', targets: [crawT(DANA)] }));
  assert.equal(slotsNow(out.state, DANA), 8, 'Heal heals 2 slots');
  assert.equal(dana(out.state).state.mana, dana(st).state.mana - 1, 'Heal costs 1 mana');
  assert.equal(dana(out.state).state.actions, 1);
  refuse(st, act(st, DANA, 'cast', { name: 'Heal', targets: [crawT(SAM)] }), BAD);
  refuse(st, act(st, DANA, 'cast', { name: 'Heal', targets: [mobT('A')] }), BAD);
  refuse(st, act(st, DANA, 'cast', { name: 'Heal', targets: [crawT(DANA), crawT(SAM)] }), BAD);
});

test('W2-B AC1 Heal never goes above 10 slots and ends Dying', () => {
  let st = fight();
  st = hot(st, DANA, 'Heal');
  const full = apply(st, act(st, DANA, 'cast', { name: 'Heal', targets: [crawT(DANA)] })).state;
  assert.equal(slotsNow(full, DANA), 10);
  let dy = apply(st, cop(st, 'damage', DANA, { amount: 20, mode: 'normal' })).state;
  assert.ok(dana(dy).state.dying, 'fixture: Dying at 0 slots');
  // lead: a Dying crawler can't act (docs/RULES.md), so it can't cast Heal on itself; an ally's healing ends Dying
  refuse(dy, act(dy, DANA, 'cast', { name: 'Heal', targets: [crawT(DANA)] }), ['dying'], { actor: GM });
  let al = fight({ sam: withKit([ent(HEAL_POT, { id: 'ks1', at: 'hot' })]) });
  al = apply(al, cop(al, 'damage', DANA, { amount: 20, mode: 'normal' })).state;
  assert.ok(dana(al).state.dying, 'fixture: Dying at 0 slots');
  al = apply(al, act(al, SAM, 'item', { itemId: 'ks1', targets: [crawT(DANA)] }), { actor: GM }).state;
  assert.ok(slotsNow(al, DANA) >= 1, 'healed to 1 slot or more');
  assert.ok(!dana(al).state.dying, 'healed to 1 slot or more ends Dying');
});

// ---------------------------------------------------------------- items
function itemFight(items, mut = {}, o = {}) {
  const st = fight({ dana: withKit(items.map((i) => ent(i, { at: 'hot' }))), ...mut }, o);
  return st;
}
const idOf = (st, cid, name) => itemOf(st, cid, name).id;

test('W2-B AC1 a heal item on the player and on another crawler: heals by the dice total (2d4+2 = 8, 4 slots at value 2), spends 1 qty and 1 action', () => {
  let st = itemFight([HEAL_POT]);
  st = apply(st, cop(st, 'damage', DANA, { amount: 12, mode: 'normal' })).state; // 6 slots
  st = apply(st, cop(st, 'damage', SAM, { amount: 6, mode: 'normal' })).state;
  const sam0 = slotsNow(st, SAM);
  const sv = P.derive(rec(st, SAM)).slotValue;
  const id = idOf(st, DANA, 'Salve Pot');
  const self = apply(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(DANA)] }));
  assert.equal(slotsNow(self.state, DANA), 4 + 4, 'Dana heals 4 slots (2d4+2 = 8 at the middle face, slot value 2)');
  assert.equal(dana(self.state).state.actions, 1);
  assert.equal(itemOf(self.state, DANA, 'Salve Pot'), undefined, 'the only potion is used up');
  const other = apply(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(SAM)] }));
  assert.equal(slotsNow(other.state, SAM), Math.min(10, sam0 + Math.max(1, Math.floor(8 / sv))), 'Sam heals');
  assert.equal(slotsNow(other.state, DANA), slotsNow(st, DANA), 'Dana is not healed');
});

test('W2-B AC1 a heal item with the default targets (allies) cannot be used on a mob; with targets any it can (mobHeal: amount / slot value)', () => {
  let st = itemFight([HEAL_POT, HEAL_ANY]);
  st = apply(st, { opId: 'w2-ml', type: 'mobEdit', letter: 'A', field: 'slotsLost', value: 8 }).state;
  refuse(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Salve Pot'), targets: [mobT('A')] }), BAD);
  const out = apply(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Wide Salve'), targets: [mobT('A')] }));
  assert.equal(
    mobOf(out.state, 'A').slotsLost,
    8 - Math.max(1, Math.floor(8 / mobOf(st, 'A').slotValue)),
    'mob A heals 4 slots',
  );
  assert.equal(mobOf(out.state, 'B').slotsLost, 0);
});

test('W2-B AC1 a self-only item targets only the user', () => {
  const st = itemFight([SELF_ONLY]);
  const id = idOf(st, DANA, 'Self Salve');
  apply(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(DANA)] }));
  refuse(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(SAM)] }), BAD);
  refuse(st, act(st, DANA, 'item', { itemId: id, targets: [mobT('A')] }), BAD);
});

test('W2-B AC1 a mana item restores mana to the crawler target (dice 1d4 = 3 on the middle face), capped at the maximum', () => {
  let st = itemFight([MANA_POT], { marcus: (r) => (r.state.mana = 1) });
  const id = idOf(st, DANA, 'Spark Jar');
  const out = apply(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(MARCUS)] }));
  assert.equal(rec(out.state, MARCUS).state.mana, 4);
  assert.equal(dana(out.state).state.actions, 1);
  const full = apply(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(SAM)] })); // Sam is at full mana
  assert.equal(rec(full.state, SAM).state.mana, rec(st, SAM).state.mana, 'never above max');
  refuse(st, act(st, DANA, 'item', { itemId: id, targets: [mobT('A')] }), BAD);
});

test('W2-B AC1 a debuff item adds its debuff with its rounds to the mob; on a crawler only when targets allow', () => {
  const st = itemFight([BURN_BOMB, BURN_ANY]);
  const out = apply(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Glue Bomb'), targets: [mobT('B')] }));
  const d = mobOf(out.state, 'B').debuffs.find((x) => x.id === 'woozy');
  assert.ok(d, 'mob B has Woozy');
  assert.equal(d.rounds, 3);
  assert.deepEqual(mobOf(out.state, 'A').debuffs, []);
  refuse(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Glue Bomb'), targets: [crawT(SAM)] }), BAD);
  const onCrawler = apply(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Glue Mist'), targets: [crawT(SAM)] }));
  const fx = rec(onCrawler.state, SAM).state.effects || [];
  const e = fx.find((x) => x.id === 'woozy');
  assert.ok(e, 'Sam has Woozy');
  assert.equal(e.rounds, 3);
  assert.ok(
    E.add([], 'woozy', { rounds: 3 })[0].id === 'woozy',
    'fixture: DCCEffects knows woozy (a timed debuff, so it keeps rounds)',
  );
});

test('W2-B AC1 Decision 3: an area debuff item may name several mobs; a non-area item only one', () => {
  const st = itemFight([BURN_AREA, BURN_BOMB]);
  const out = apply(
    st,
    act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Glue Cloud'), targets: [mobT('A'), mobT('B')] }),
  );
  assert.ok(mobOf(out.state, 'A').debuffs.some((x) => x.id === 'sore'));
  assert.ok(mobOf(out.state, 'B').debuffs.some((x) => x.id === 'sore'));
  refuse(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Glue Bomb'), targets: [mobT('A'), mobT('B')] }), BAD);
});

test('W2-B AC1 a damage item hurts a mob (W2-R5) and never a crawler; an area one applies to every picked mob', () => {
  const st = itemFight([FIRE_JAR, FIRE_CLOUD]);
  const mob = mobOf(st, 'A');
  const outcomes = new Set(
    [{}, { amazing: true }, { crit: true }].map(
      (o) => hitOn(mob, { baseDie: '1d4', statMod: 1, type: 'Fire', ...o }).slotsLost,
    ),
  );
  outcomes.add(0);
  // the dice text 1d4+1 is base die 1d4 and a flat 1: build the totals by hand with the oracle's dice
  const totals = [4, 5, 6, 7, 8, 9].map((t) => L.damageMob(mob, t, 'Fire').mob.slotsLost);
  const out = apply(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Ember Jar'), targets: [mobT('A')] }));
  assert.ok(
    totals.concat([...outcomes]).includes(mobOf(out.state, 'A').slotsLost),
    'mob A lost a plausible number of slots',
  );
  assert.equal(mobOf(out.state, 'B').slotsLost, 0);
  assert.equal(itemOf(out.state, DANA, 'Ember Jar'), undefined, 'the jar is used up');
  refuse(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Ember Jar'), targets: [crawT(SAM)] }), BAD);
  refuse(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Ember Jar'), targets: [mobT('A'), mobT('B')] }), BAD);
  const area = apply(
    st,
    act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Ember Cloud'), targets: [mobT('A'), mobT('B')] }),
    { rng: rngOf(20) },
  );
  assert.equal(
    mobOf(area.state, 'A').slotsLost,
    mobOf(area.state, 'B').slotsLost,
    'same damage roll for both mobs with the same DR',
  );
});

test('W2-B AC1 Decision 5: an item must be on the Hotlist In combat (a pack item is refused), and anywhere out of combat', () => {
  const st = fight({ dana: withKit([ent(HEAL_POT)]) });
  const id = idOf(st, DANA, 'Salve Pot');
  refuse(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(DANA)] }), BAD);
  const off = apply(st, cop(st, 'round', DANA, { action: 'combatOff' })).state;
  const out = apply(off, act(off, DANA, 'item', { itemId: id, targets: [crawT(DANA)] }));
  assert.equal(dana(out.state).state.actions, dana(off).state.actions, 'no action out of combat');
});

test('W2-B AC1 an item with a quantity of 3 loses 1 per use; one with uses loses 1 from left, as itemUse does', () => {
  const st = fight({ dana: withKit([ent(HEAL_POT, { at: 'hot', qty: 3 })]) });
  const id = idOf(st, DANA, 'Salve Pot');
  const out = apply(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(DANA)] }));
  assert.equal(itemOf(out.state, DANA, 'Salve Pot').qty, 2);
  const viaUse = apply(st, cop(st, 'itemUse', DANA, { itemId: id }));
  assert.equal(itemOf(viaUse.state, DANA, 'Salve Pot').qty, itemOf(out.state, DANA, 'Salve Pot').qty);
});

test('W2-B AC1 an item with no use cannot be sent with act (it has no effect)', () => {
  const st = fight({ dana: withKit([ent(PLAIN, { at: 'hot' })]) });
  refuse(st, act(st, DANA, 'item', { itemId: idOf(st, DANA, 'Brass Ladle'), targets: [crawT(DANA)] }), BAD);
});

test('W2-B AC1 a used item with 0 quantity left cannot be used again', () => {
  const st = fight({ dana: withKit([ent(HEAL_POT, { at: 'hot' })]) });
  const id = idOf(st, DANA, 'Salve Pot');
  const once = apply(st, act(st, DANA, 'item', { itemId: id, targets: [crawT(DANA)] })).state;
  refuse(once, act(once, DANA, 'item', { itemId: id, targets: [crawT(DANA)] }), BAD);
});

// ---------------------------------------------------------------- authorization inside the reducer
test('W2-B AC5 a player actor cannot use act to damage another crawler or edit a mob', () => {
  const st = hot(fight(), MARCUS, 'Fire Fingers');
  const o = { actor: PLAYER };
  refuse(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [crawT(DANA)] }), BAD, o);
  refuse(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A'), crawT(DANA)] }), BAD, o);
  const slots0 = slotsNow(st, DANA);
  const out = apply(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), {
    ...o,
    rng: rngOf(8),
  });
  assert.equal(slotsNow(out.state, DANA), slots0, 'no other crawler changes');
  for (const l of ['B']) assert.deepEqual(mobOf(out.state, l), mobOf(st, l), 'mob B is untouched');
  assert.equal(mobOf(out.state, 'A').note, mobOf(st, 'A').note, 'the mob is not edited, only hurt');
});

// ---------------------------------------------------------------- undo
test("W2-B AC1 Decision 6: a player's own undo after an act does not reverse it (W2-R7)", () => {
  const st = hot(fight(), MARCUS, 'Fire Fingers');
  const out = apply(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), {
    rng: rngOf(8),
  }).state;
  let after = out;
  try {
    after = A.applyOp(out, cop(out, 'undo', MARCUS), ctxOf({ actor: PLAYER })).state;
  } catch (e) {
    assert.ok(REJECTED.includes(e.message), `an undo refusal is a rejected code: ${e.message}`);
  }
  assert.equal(rec(after, MARCUS).state.mana, rec(out, MARCUS).state.mana, 'mana is not given back');
  assert.equal(rec(after, MARCUS).state.actions, rec(out, MARCUS).state.actions, 'the action is not given back');
  assert.deepEqual(mobOf(after, 'A'), mobOf(out, 'A'), 'the mob is not restored');
});

// ---------------------------------------------------------------- weapons from the Hotlist
test('W2-B AC3 W2-R8 an attack with a Hotlist weapon equips it into a free hand first, free of cost; it then uses the weapon die', () => {
  const st = fight({ dana: withKit([ent(SPOON, { at: 'hot', id: 'kspoon' })]) });
  const out = apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(20) });
  assert.ok(['held1', 'held2'].includes(itemOf(out.state, DANA, 'Copper Spoon').at), 'the spoon is in a hand');
  assert.equal(dana(out.state).state.actions, 1, 'only the attack costs an action, the swap is free');
  assert.deepEqual(dana(out.state).attacks['Ladle Swing'], { die: '1d8', stat: 'STR' });
  const want = hitOn(mobOf(st, 'A'), { baseDie: '1d8', rankDie: R.rankDie(2), statMod: 3, crit: true });
  assert.equal(mobOf(out.state, 'A').slotsLost, want.slotsLost);
});

test('W2-B AC3 a Hotlist weapon swap with both hands full takes a hand (Hand 1) rather than being refused', () => {
  const full = withKit([
    ent(SPOON, { at: 'held1', id: 'kh1' }),
    ent({ ...SPOON2, weapon: { ...SPOON2.weapon, skill: 'Survival' } }, { at: 'held2', id: 'kh2' }),
  ]);
  const st = fight({ dana: full });
  assert.equal(itemOf(st, DANA, 'Copper Spoon').at, 'held1', 'fixture');
  apply(st, act(st, DANA, 'attack', { name: 'Ladle Swing', targets: [mobT('A')] }), { rng: rngOf(6) });
});

// ---------------------------------------------------------------- Retrieve costs
const packKit = () => withKit([ent(PLAIN, { id: 'kp1' }), ent(HEAL_POT, { id: 'kp2' }), ent(SPOON, { id: 'kp3' })]);

test('W2-B AC3 stow from the pack to the Hotlist spends 1 action In combat; the third in a round is refused no_actions', () => {
  let st = fight({ dana: packKit() });
  st = apply(st, cop(st, 'stow', DANA, { itemId: 'kp1', to: 'hot' })).state;
  assert.equal(dana(st).state.actions, 1);
  assert.equal(itemOf(st, DANA, 'Brass Ladle').at, 'hot');
  st = apply(st, cop(st, 'stow', DANA, { itemId: 'kp2', to: 'hot' })).state;
  assert.equal(dana(st).state.actions, 0);
  refuse(st, cop(st, 'stow', DANA, { itemId: 'kp3', to: 'hot' }), 'no_actions');
});

test('W2-B AC3 equip from the pack into a held slot spends 1 action In combat; with none left it is refused no_actions', () => {
  let st = fight({ dana: packKit() });
  st = apply(st, cop(st, 'equip', DANA, { itemId: 'kp3', slot: 'held1' })).state;
  assert.equal(dana(st).state.actions, 1);
  assert.equal(itemOf(st, DANA, 'Copper Spoon').at, 'held1');
  st = apply(st, cop(st, 'stow', DANA, { itemId: 'kp1', to: 'hot' })).state;
  assert.equal(dana(st).state.actions, 0);
  refuse(st, cop(st, 'equip', DANA, { itemId: 'kp2', slot: 'held2' }), ['no_actions', 'invalid']);
});

test('W2-B AC3 out of combat, stow and equip are free', () => {
  let st = fight({ dana: packKit() });
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOff' })).state;
  const a0 = dana(st).state.actions;
  st = apply(st, cop(st, 'stow', DANA, { itemId: 'kp1', to: 'hot' })).state;
  st = apply(st, cop(st, 'equip', DANA, { itemId: 'kp3', slot: 'held1' })).state;
  assert.equal(dana(st).state.actions, a0);
});

test('W2-B AC3 a refused stow (Hotlist full) changes nothing and costs no action', () => {
  const items = Array.from({ length: 10 }, (_, i) =>
    ent({ ...PLAIN, name: `Brass Ladle ${i}` }, { at: 'hot', id: `kf${i}` }),
  );
  items.push(ent(PLAIN, { id: 'kpack' }));
  const st = fight({ dana: withKit(items) });
  refuse(st, cop(st, 'stow', DANA, { itemId: 'kpack', to: 'hot' }), ['cap', 'no_actions']);
});

// ---------------------------------------------------------------- junkPull
test('W2-B AC4 junkPull spends 1 junk and 1 action In combat and adds a Light, qty 1 gear item with that name', () => {
  const st = fight({ dana: withKit([], { junk: 5 }) });
  const out = apply(st, cop(st, 'junkPull', DANA, { name: 'Rusty Spoon' }));
  assert.equal(rec(out.state, DANA).kit.junk, 4);
  assert.equal(dana(out.state).state.actions, 1);
  const e = itemOf(out.state, DANA, 'Rusty Spoon');
  assert.ok(e, 'the item was added');
  assert.equal(e.qty, 1);
  assert.equal(e.item.kind, 'gear');
  assert.equal(e.item.weight, 'light');
  assert.equal(e.at, 'pack');
});

test('W2-B AC4 junkPull out of combat costs no action', () => {
  let st = fight({ dana: withKit([], { junk: 2 }) });
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOff' })).state;
  const a0 = dana(st).state.actions;
  const out = apply(st, cop(st, 'junkPull', DANA, { name: 'Bent Fork' }));
  assert.equal(dana(out.state).state.actions, a0);
  assert.equal(rec(out.state, DANA).kit.junk, 1);
});

test('W2-B AC4 junkPull with 0 junk is refused; so is a name of 0 or more than 60 characters, or no name', () => {
  const none = fight({ dana: withKit([], { junk: 0 }) });
  refuse(none, cop(none, 'junkPull', DANA, { name: 'Rusty Spoon' }), [...BAD, 'no_junk']);
  const st = fight({ dana: withKit([], { junk: 3 }) });
  refuse(st, cop(st, 'junkPull', DANA, { name: '' }), BAD);
  refuse(st, cop(st, 'junkPull', DANA, { name: 'x'.repeat(61) }), BAD);
  refuse(st, cop(st, 'junkPull', DANA, {}), BAD);
  refuse(st, cop(st, 'junkPull', DANA, { name: 5 }), BAD);
  apply(st, cop(st, 'junkPull', DANA, { name: 'x'.repeat(60) }));
});

test('W2-B AC4 junkPull with no action left is refused no_actions', () => {
  let st = fight({ dana: withKit([], { junk: 5 }) });
  st = apply(st, cop(st, 'junkPull', DANA, { name: 'One' })).state;
  st = apply(st, cop(st, 'junkPull', DANA, { name: 'Two' })).state;
  refuse(st, cop(st, 'junkPull', DANA, { name: 'Three' }), 'no_actions');
});

test('W2-B AC4 junkPull is a crawler op: it needs a crawler id; a pull when full of items (100) is refused cap', () => {
  const st = fight({ dana: withKit([], { junk: 3 }) });
  refuse(st, { opId: 'w2-nocid', type: 'junkPull', name: 'x' }, BAD.concat('stale'));
  const items = Array.from({ length: 100 }, (_, i) => ent({ ...PLAIN, name: `Brass Ladle ${i}` }, { id: `kk${i}` }));
  const full = fight({ dana: withKit(items, { junk: 3 }) });
  refuse(full, cop(full, 'junkPull', DANA, { name: 'Rusty Spoon' }), ['cap', 'invalid']);
});

test('W2-B a second fixture check: a Brass Drone elite is a fine target too (its slot value is 1)', () => {
  const st = hot(fight({}, { entries: [{ monster: clone(BRASS_DRONE), count: 1 }] }), MARCUS, 'Fire Fingers');
  const out = apply(st, act(st, MARCUS, 'cast', { name: 'Fire Fingers', targets: [mobT('A')] }), { rng: rngOf(10) });
  assert.equal(mobOf(out.state, 'A').slotsLost, hitOn(mobOf(st, 'A'), FF_HIT).slotsLost);
  assert.ok(startOp && S);
});
