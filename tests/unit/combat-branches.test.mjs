// SPEC workstream M, slice M1: edges of DCCCombat's contract that the other combat tests leave open (AC2, AC5,
// AC11). Each test pins behaviour the spec states:
//   - "time only from a passed `now`": a plain number works as well as a function returning one;
//   - "`partySize` = the number of crawlers (at least 1)": a ctx without partySize counts ctx.crawlerIds;
//   - "`mobRoll` ... adds the bonus": a negative bonus ("1d4-1") is added too.
// Monsters are invented ("Brass Drone", "Rust Nipper").
// Run: node --test tests/unit/combat-branches.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  C,
  BRASS_DRONE,
  COG_HOUND,
  TEST_MOB,
  NOW,
  NOW36,
  DANA,
  MARCUS,
  SAM,
  clone,
  valid,
  party,
  start,
  apply,
  mobOf,
  fop,
  startOp,
  cctx,
  constRng,
  MAX_RNG,
  MIN_RNG,
} from '../support/combat-fixtures.mjs';

// ================================================================ ctx.now as a number
test('M1-AC2 ctx.now may be a number: the fight id, start time and log ids come from it', () => {
  const op = startOp({ entries: [{ monster: clone(TEST_MOB), count: 2 }] });
  const asNumber = C().apply(null, op, { ...cctx(), now: NOW });
  const asFunction = C().apply(null, op, cctx());
  assert.equal(asNumber.fight.id, 'f' + NOW36);
  assert.equal(asNumber.fight.started, NOW);
  assert.ok(asNumber.log.length >= 1);
  for (const e of asNumber.log) {
    assert.equal(e.t, NOW);
    assert.ok(e.id.startsWith('k' + NOW36 + '-'), `log id ${e.id} is built from now`);
  }
  assert.deepEqual(asNumber, asFunction, 'a number and a function returning it give the same fight');
});

test('M1-AC9 a ctx.now that is not a finite number is refused invalid', () => {
  for (const now of [undefined, 'soon', NaN, Infinity, () => 'soon']) {
    assert.throws(
      () => C().apply(null, startOp(), { ...cctx(), now }),
      (e) => e instanceof Error && e.message === 'invalid',
    );
  }
});

// ================================================================ partySize from the crawler count
test('M1-AC2 without ctx.partySize, an Elite and a Boss get one action per crawler in ctx.crawlerIds', () => {
  const ctx = { ...cctx({ crawlerIds: [DANA, MARCUS, SAM] }), partySize: undefined };
  const op = startOp({
    entries: [
      { monster: clone(TEST_MOB), count: 1 },
      { monster: clone(BRASS_DRONE), count: 1 },
      { monster: clone(COG_HOUND), count: 1 },
    ],
  });
  const f = C().apply(null, op, ctx).fight;
  assert.equal(f.partySize, 3);
  const byLetter = Object.fromEntries(f.mobs.map((m) => [m.letter, m]));
  assert.equal(byLetter.A.actions, 1, 'an ordinary mob has 1 action');
  assert.equal(byLetter.B.actions, 3, 'the Elite has one per crawler');
  assert.equal(byLetter.B.actionsLeft, 3);
  assert.equal(byLetter.C.actions, 3, 'the Boss has one per crawler');
  // The same as passing partySize 3 explicitly
  assert.deepEqual(f, C().apply(null, op, cctx({ crawlerIds: [DANA, MARCUS, SAM], partySize: 3 })).fight);
});

test('M1-AC2 without ctx.partySize and with no crawlers, an Elite still gets at least 1 action', () => {
  const ctx = { ...cctx({ crawlerIds: [] }), partySize: undefined };
  const out = C().apply(null, startOp({ entries: [{ monster: clone(BRASS_DRONE), count: 1 }] }), ctx);
  assert.equal(out.fight.partySize, 1);
  assert.equal(out.fight.mobs[0].actions, 1);
  assert.deepEqual(out.crawlers, [], 'no crawlers, no combatOn effects');
});

// ================================================================ a negative damage bonus
const NIPPER = valid({
  ...clone(BRASS_DRONE),
  name: 'Rust Nipper',
  kind: 'mob',
  attacks: [
    {
      name: 'Nip',
      hit: { n: 9, f: false },
      dmg: '1d4-1',
      dmgF: false,
      type: 'Pierce',
      shape: 'single',
      range: '5 ft',
      splash: false,
      debuff: '',
    },
  ],
});
const declared = () => {
  const st = start(party(), { entries: [{ monster: clone(NIPPER), count: 1 }] });
  return apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' })).state;
};

test('M1-AC5 mobRoll adds a negative bonus: 1d4-1 rolling 4 totals 3', () => {
  const st = declared();
  const out = apply(st, fop('mobRoll', { letter: 'A', index: 0 }), { rng: MAX_RNG });
  assert.deepEqual(out.result, { dice: [4], bonus: -1, total: 3, typed: false });
  assert.deepEqual(mobOf(out.state, 'A').declared[0].rolled, { dice: [4], bonus: -1, total: 3, typed: false });
  const entry = out.state.fight.log.at(-1);
  assert.equal(entry.kind, 'roll');
  assert.ok(entry.text.includes('= 3'), `the roll log gives the total: ${entry.text}`);
  assert.ok(!/\+\s*-/.test(entry.text), `a negative bonus is not written as "+ -1": ${entry.text}`);
});

test('M1-AC5 mobRoll with a negative bonus: same seed, same dice; typed dice take the bonus too', () => {
  const st = declared();
  const a = apply(st, fop('mobRoll', { letter: 'A', index: 0 }), { rng: constRng(0.6) }).result;
  const b = apply(st, fop('mobRoll', { letter: 'A', index: 0 }), { rng: constRng(0.6) }).result;
  assert.deepEqual(a, b);
  assert.equal(a.total, a.dice[0] - 1);
  const typed = apply(st, fop('mobRoll', { letter: 'A', index: 0, typed: [2] }), { rng: MIN_RNG }).result;
  assert.deepEqual(typed, { dice: [2], bonus: -1, total: 1, typed: true });
});
