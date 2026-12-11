// SPEC workstream M, slice M4 ("Mob debuffs, Boss down and Start fight from the Library"), the rules half: AC1 (Clean
// Up ticks mob debuffs), AC2 (mobDeclare's hitBase / hit / penalty and the player view), the two new fight ops
// mobEffectAdd / mobEffectRemove and the Boss-down hand-off (fight.bossPending, bossDone), through DCCActions.applyOp
// and DCCCombat.apply (the M1 harness, tests/support/combat-fixtures.mjs). Written from docs/SPEC.md "M4" before the
// code. Every test name starts with the AC id it checks. Monsters are invented ("Test Mob" and variants named
// "Ember Mob", "Tinder Mob", "Slag Mob"; "Brass Drone"; "Cog Hound").
//
// Readings (where the spec is open; each assertion there is kept loose):
//   M4-R1. bossDone is a fight op like the other two (GM only, party op, routed to DCCCombat.apply). DCCActions.OPS
//          lists it; DCCCombat.OPS may or may not.
//   M4-R2. fight.bossPending is absent or [] while no Boss is waiting.
//   M4-R3. mobTicks lists every mob that ticked; a mob with no debuffs, or a down mob, is either left out or listed
//          with no hits, nothing ended and 0 slots. Each listed hit carries the DCCEffects.tick hit's name, rolls and
//          total (more fields are allowed).
//   M4-R4. Mob ticks take dice in mob order (A, B, …), each mob's list as DCCEffects.tick rolls it, and nothing else
//          in DCCCombat.apply's fightStep takes a die (crawler Clean Up is the reducer's, after).
//   M4-R5. mobEffectAdd / mobEffectRemove log text is not pinned beyond naming the mob's letter; the Clean Up hit line
//          starts "<letter>: <debuff name>" and carries the rolls in brackets and "→ N slot(s)" (spec example
//          "B: Burned 1d10 [7] + 1 Floor = 8 → 2 slots").
//   M4-R6. A mobEdit that sets a Boss down lists bossDown in its result (AC4: "a mobDamage, mobEdit or Clean Up result
//          lists bossDown").
//   M4-R7. With a constant rng of 0.5 a die shows floor(0.5 × sides) + 1 (DCCEffects.tick's own mapping): d10 → 6,
//          d8 → 5, d6 → 4.
// Run: node --test tests/unit/combat-m4.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  C,
  L,
  A,
  TEST_MOB,
  BRASS_DRONE,
  COG_HOUND,
  clone,
  valid,
  party,
  mobOf,
  PLAYER,
  GM,
  DANA,
  MARCUS,
  fop,
  apply,
  refuse,
  startOp,
  start,
  step,
  stepTo,
  cctx,
  deepFreeze,
  capply,
  constRng,
  mulberry32,
  walkKeys,
  sansLog,
  ctxOf,
  DAMAGE_TYPE as DT,
} from '../support/combat-fixtures.mjs';

const require = createRequire(import.meta.url);
const E = require('../../src/rules/effects.js');

const M4_OPS = ['mobEffectAdd', 'mobEffectRemove', 'bossDone'];
const PV_HIDDEN = ['hitBase', 'penalty', 'stacks', 'rounds', 'text'];

// Invented variants of Test Mob (10 slots of 2, DR 1 +F, immune Poison) with Fire handled each way
const named = (name, extra) => ({ ...clone(TEST_MOB), name, ...extra });
const EMBER = named('Ember Mob', { resist: ['Fire'] });
const TINDER = named('Tinder Mob', { vuln: ['Fire'] });
const SLAG = named('Slag Mob', { immune: ['Fire', 'Poison'] });
for (const m of [EMBER, TINDER, SLAG]) valid(m);

const fx = (letter, effect, extra = {}) => fop('mobEffectAdd', { letter, effect, ...extra });
const addFx = (st, letter, effect, extra) => apply(st, fx(letter, effect, extra)).state;
const toCleanUp = (st, o) => {
  const s4 = stepTo(st, 4);
  return apply(s4, fop('fightStep', { to: 'next' }), o);
};
const tickOf = (result, letter) => (result.mobTicks || []).find((t) => t.letter === letter);
const noTick = (result, letter, what) => {
  const t = tickOf(result, letter);
  if (!t) return;
  assert.deepEqual(t.hits, [], `${what}: no hits (M4-R3)`);
  assert.deepEqual(t.ended, [], `${what}: nothing ended`);
  assert.equal(t.slots, 0, `${what}: 0 slots`);
};
const pending = (st) => (st.fight && st.fight.bossPending) || [];
const startWith = (monsters, o) =>
  start(party(), { entries: monsters.map((m) => ({ monster: clone(m), count: 1 })) }, o);

// ================================================================ op lists
test('M4-AC6 DCCActions.OPS gains mobEffectAdd, mobEffectRemove and bossDone; DCCCombat.OPS the two effect ops', () => {
  const ops = Array.isArray(A.OPS) ? A.OPS : Object.keys(A.OPS);
  for (const o of M4_OPS) assert.ok(ops.includes(o), `DCCActions.OPS lists ${o}`);
  const cops = [...C().OPS];
  for (const o of ['mobEffectAdd', 'mobEffectRemove']) assert.ok(cops.includes(o), `DCCCombat.OPS lists ${o}`);
});

// ================================================================ mobEffectAdd / mobEffectRemove
test('M4-AC3 mobEffectAdd adds a catalogue debuff as DCCEffects.add does: one undo step, one log line, version + 1', () => {
  const st = start(party());
  const out = apply(st, fx('B', 'burned'));
  const b = mobOf(out.state, 'B');
  assert.deepEqual(b.debuffs, E.add([], 'burned', {}));
  assert.deepEqual(mobOf(out.state, 'A').debuffs, [], 'only mob B changes');
  assert.deepEqual(out.changed, [], 'a mob debuff changes no crawler');
  assert.equal(out.state.fight.undo.length, st.fight.undo.length + 1, 'one fight undo step');
  assert.equal(out.state.fight.log.length, st.fight.log.length + 1, 'one fight log entry');
  const last = out.state.fight.log[out.state.fight.log.length - 1];
  assert.ok(String(last.text).includes('B'), `the log line names the mob (M4-R5): ${last.text}`);
  // undo puts the list back
  const back = apply(out.state, fop('fightUndo', {})).state;
  assert.deepEqual(sansLog(back.fight), sansLog(st.fight), 'fightUndo restores the fight before mobEffectAdd');
});

test('M4-AC3 mobEffectAdd: rounds, stacks, timer reset and a custom debuff, each as DCCEffects.add', () => {
  let st = start(party());
  let want = [];
  const steps = [
    ['enraged', {}],
    ['enraged', { rounds: 5 }],
    ['bleed', {}],
    ['bleed', {}],
    ['custom', { text: '  Glue Trap ', rounds: 3 }],
    ['custom', { text: 'Sparkle Dust' }],
    ['sore', {}],
  ];
  for (const [effect, opts] of steps) {
    st = addFx(st, 'A', effect, opts);
    want = E.add(want, effect, opts);
    assert.deepEqual(mobOf(st, 'A').debuffs, want, `after ${effect} ${JSON.stringify(opts)}`);
  }
  const bleed = mobOf(st, 'A').debuffs.find((d) => d.id === 'bleed');
  assert.equal(bleed.stacks, 2, 'a stackable debuff gains a stack');
  const enraged = mobOf(st, 'A').debuffs.filter((d) => d.id === 'enraged');
  assert.equal(enraged.length, 1, 'a non-stackable debuff is not added twice');
  assert.equal(enraged[0].rounds, 5, 'its timer is reset to the new rounds');
  assert.ok(
    mobOf(st, 'A').debuffs.some((d) => d.id === 'custom' && d.text === 'Glue Trap' && d.rounds === 3),
    'custom text trimmed',
  );
  // markup stays text
  const h = addFx(st, 'B', 'custom', { text: '<img src=x onerror=alert(1)>' });
  assert.equal(mobOf(h, 'B').debuffs[0].text, '<img src=x onerror=alert(1)>');
});

test('M4-AC3 mobEffectAdd is refused invalid for an unknown id, a reminder, bad text or rounds, a down mob, a full list', () => {
  const st = start(party());
  const bad = [
    { effect: 'nosuch' },
    { effect: '' },
    { effect: 'fatigued' },
    { effect: 'injMinor' },
    { effect: 'injLongMajor' },
    { effect: 'burned', text: 'x' },
    { effect: 'custom' },
    { effect: 'custom', text: '' },
    { effect: 'custom', text: '   ' },
    { effect: 'custom', text: 'x'.repeat(41) },
    { effect: 'burned', rounds: 0 },
    { effect: 'enraged', rounds: 100 },
    { effect: 'enraged', rounds: 1.5 },
    { effect: 'enraged', rounds: '2' },
    { effect: 7 },
    { effect: null },
  ];
  for (const f of bad) refuse(st, fop('mobEffectAdd', { letter: 'A', ...f }), 'invalid');
  refuse(st, fx('Q', 'burned'), ['not_found', 'invalid']);
  // the longest custom text is fine
  apply(st, fx('A', 'custom', { text: 'x'.repeat(40) }));
  // a down mob
  const down = apply(st, fop('mobDamage', { letter: 'A', amount: 500, [DT]: '' })).state;
  assert.equal(mobOf(down, 'A').down, true);
  refuse(down, fx('A', 'burned'), 'invalid');
  // a full list (30 entries)
  let full = st;
  for (let i = 0; i < 30; i++) full = addFx(full, 'B', 'custom', { text: `Trap ${i}` });
  assert.equal(mobOf(full, 'B').debuffs.length, 30);
  refuse(full, fx('B', 'custom', { text: 'Trap 30' }), 'invalid');
  refuse(full, fx('B', 'burned'), 'invalid');
  // no fight
  refuse(party(), fx('A', 'burned'), 'invalid');
});

test('M4-AC3 mobEffectRemove removes one entry by index (undoable, logged); a bad index is refused', () => {
  let st = start(party());
  st = addFx(st, 'A', 'burned');
  st = addFx(st, 'A', 'enraged');
  st = addFx(st, 'A', 'bleed');
  const before = st;
  const out = apply(st, fop('mobEffectRemove', { letter: 'A', index: 1 }));
  assert.deepEqual(mobOf(out.state, 'A').debuffs, E.remove(mobOf(before, 'A').debuffs, 1));
  assert.deepEqual(
    mobOf(out.state, 'A').debuffs.map((d) => d.id),
    ['burned', 'bleed'],
  );
  assert.deepEqual(out.changed, []);
  assert.equal(out.state.fight.undo.length, before.fight.undo.length + 1, 'one fight undo step');
  assert.equal(out.state.fight.log.length, before.fight.log.length + 1, 'one fight log entry');
  const back = apply(out.state, fop('fightUndo', {})).state;
  assert.deepEqual(sansLog(back.fight), sansLog(before.fight), 'fightUndo puts the debuff back');
  for (const index of [-1, 3, 30, 1.5, '0', null])
    refuse(st, fop('mobEffectRemove', { letter: 'A', index }), 'invalid');
  refuse(st, fop('mobEffectRemove', { letter: 'B', index: 0 }), 'invalid');
  refuse(st, fop('mobEffectRemove', { letter: 'Q', index: 0 }), ['not_found', 'invalid']);
  refuse(party(), fop('mobEffectRemove', { letter: 'A', index: 0 }), 'invalid');
});

test('M4-AC6 DCCCombat.apply mobEffectAdd / mobEffectRemove never change their input and list no crawler effect', () => {
  const ctx = cctx();
  const f0 = deepFreeze(C().apply(null, startOp(), ctx).fight);
  const a = C().apply(f0, fx('A', 'poisoned'), ctx);
  assert.deepEqual(a.crawlers, []);
  assert.deepEqual(a.fight.mobs[0].debuffs, E.add([], 'poisoned', {}));
  assert.ok(a.log.length >= 1, 'a fight log entry is returned');
  const r = C().apply(deepFreeze(a.fight), fop('mobEffectRemove', { letter: 'A', index: 0 }), ctx);
  assert.deepEqual(r.fight.mobs[0].debuffs, []);
  capply(f0, fx('A', 'fatigued'), ctx, 'invalid');
  capply(f0, fop('mobEffectRemove', { letter: 'A', index: 0 }), ctx, 'invalid');
});

// ================================================================ AC1: Clean Up ticks mob debuffs
test('M4-AC1 Clean Up applies each hit at DR 0 by damage type: normal, resist, vulnerable, immune (rng 0.5)', () => {
  // A Ember (resist Fire), B Tinder (vulnerable), C Slag (immune), D Test Mob (normal); Burned 1d10 [6] + 1 Floor = 7
  let st = startWith([EMBER, TINDER, SLAG, TEST_MOB]);
  for (const l of ['A', 'B', 'C', 'D']) st = addFx(st, l, 'burned');
  const before = stepTo(st, 4);
  const out = apply(before, fop('fightStep', { to: 'next' }), { rng: constRng(0.5) });
  assert.equal(out.state.fight.step, 5);
  const want = { A: 1, B: 7, C: 0, D: 3 }; // 7 ÷ 2 = 3 → 1; 7 × 2 = 14 → 7; 0; 7 → 3 (slot value 2, no DR)
  for (const [l, slots] of Object.entries(want)) {
    const m0 = mobOf(before, l);
    const ref = L.damageMob({ ...m0, dr: 0 }, 7, 'Fire');
    assert.equal(ref.slots, slots, `${l}: hand-worked slots agree with DCCLibrary.damageMob at DR 0`);
    assert.equal(mobOf(out.state, l).slotsLost, slots, `${l} (${m0.name}): ${slots} slots lost, DR ignored`);
    const t = tickOf(out.result, l);
    assert.ok(t, `mobTicks lists ${l}`);
    assert.equal(t.hits.length, 1, `${l}: one hit`);
    assert.equal(t.hits[0].name, 'Burned');
    assert.deepEqual(t.hits[0].rolls, [6], 'd10 at rng 0.5 shows 6 (M4-R7)');
    assert.equal(t.hits[0].total, 7, '6 + 1 Floor');
    assert.equal(t.slots, slots, `${l}: mobTicks slots`);
    assert.deepEqual(t.ended, []);
    assert.deepEqual(mobOf(out.state, l).debuffs, mobOf(before, l).debuffs, 'Burned (until combat) stays on');
  }
  // one log line per hit (M4-R5)
  const lines = out.state.fight.log.slice(before.fight.log.length).map((e) => String(e.text));
  for (const [l, slots] of Object.entries(want)) {
    const line = lines.find((t) => t.startsWith(`${l}: Burned`));
    assert.ok(line, `a log line for ${l}'s Burned hit: ${JSON.stringify(lines)}`);
    assert.ok(line.includes('[6]'), `the rolls in brackets: ${line}`);
    assert.match(line, new RegExp(`→ ${slots} slots?`), `the slots: ${line}`);
  }
});

test('M4-AC1 stacks roll once each, Floor once per stack; Poison on a Poison-immune mob does nothing', () => {
  // Floor 2: Test Mob slot value 2; Blood Trail ×2: 4 + 4 + 2 + 2 = 12 → 6 slots; Poisoned 5 + 2 = 7 immune → 0
  let st = start(party(), { floor: 2, entries: [{ monster: clone(TEST_MOB), count: 1 }] });
  st = addFx(st, 'A', 'bleed');
  st = addFx(st, 'A', 'bleed');
  st = addFx(st, 'A', 'poisoned');
  const out = toCleanUp(st, { rng: constRng(0.5) });
  const t = tickOf(out.result, 'A');
  assert.equal(t.hits.length, 2, 'one hit per damage debuff (stacks inside it)');
  const [bleed, poison] = t.hits;
  assert.equal(bleed.name, 'Blood Trail');
  assert.deepEqual(bleed.rolls, [4, 4]);
  assert.equal(bleed.total, 12);
  assert.equal(poison.name, 'Poisoned');
  assert.equal(poison.total, 7);
  assert.equal(mobOf(out.state, 'A').slotsLost, 6, 'Poison immune: only the Blood Trail lands');
  assert.equal(t.slots, 6);
});

test('M4-AC1 timers count down at each Clean Up and end; mobTicks lists what ended', () => {
  let st = start(party());
  st = addFx(st, 'A', 'enraged'); // rounds 2
  st = addFx(st, 'A', 'custom', { text: 'Glue Trap', rounds: 1 });
  st = addFx(st, 'A', 'held'); // until cured
  const one = toCleanUp(st);
  const a1 = mobOf(one.state, 'A').debuffs;
  assert.deepEqual(
    a1.map((d) => [d.id, d.rounds]),
    [
      ['enraged', 1],
      ['held', null],
    ],
    'Enraged 2 → 1; Glue Trap 1 → ends; Held stays',
  );
  assert.deepEqual(tickOf(one.result, 'A').ended, ['Glue Trap']);
  assert.equal(mobOf(one.state, 'A').slotsLost, 0, 'no damage debuff, no damage');
  const two = toCleanUp(step(one.state));
  assert.deepEqual(
    mobOf(two.state, 'A').debuffs.map((d) => d.id),
    ['held'],
  );
  assert.deepEqual(tickOf(two.result, 'A').ended, ['Enraged']);
  noTick(two.result, 'B', 'B has no debuffs');
});

test('M4-AC1 a tick that takes the last slot puts the mob down (downRound), and a Boss is listed in bossDown', () => {
  // B Cog Hound (Boss, 3 slots of 3, DR 2): 5 typed → 3 after DR → 1 slot; Burned 7 at DR 0 → 2 slots → down
  let st = startWith([TEST_MOB, COG_HOUND]);
  st = apply(st, fop('mobDamage', { letter: 'B', amount: 5, [DT]: '' })).state;
  assert.equal(mobOf(st, 'B').slotsLost, 1);
  st = addFx(st, 'B', 'burned');
  st = addFx(st, 'A', 'custom', { text: 'Glue Trap' });
  const out = toCleanUp(st, { rng: constRng(0.5) });
  const b = mobOf(out.state, 'B');
  assert.equal(b.slotsLost, 3);
  assert.equal(b.down, true);
  assert.equal(b.downRound, out.state.fight.round);
  assert.deepEqual(out.result.bossDown, ['B'], "fightStep's result lists the Boss");
  assert.deepEqual(pending(out.state), ['B'], 'fight.bossPending keeps it for the board');
  // an ordinary mob going down by a tick is down but not a Boss
  let s2 = start(party(), { entries: [{ monster: clone(TEST_MOB), count: 1 }] });
  s2 = apply(s2, fop('mobDamage', { letter: 'A', amount: 18, [DT]: '' })).state; // 18 − 2 = 16 → 8 slots
  s2 = addFx(s2, 'A', 'burned');
  const o2 = toCleanUp(s2, { rng: constRng(0.5) });
  assert.equal(mobOf(o2.state, 'A').down, true);
  assert.equal(mobOf(o2.state, 'A').slotsLost, 10, 'slots capped');
  assert.ok(!o2.result.bossDown || o2.result.bossDown.length === 0);
  assert.deepEqual(pending(o2.state), [], 'no Boss pending (M4-R2)');
});

test('M4-AC1 a down mob neither ticks nor counts down', () => {
  let st = start(party());
  st = addFx(st, 'A', 'burned');
  st = addFx(st, 'A', 'enraged');
  st = apply(st, fop('mobEdit', { letter: 'A', field: 'down', value: true })).state;
  const before = mobOf(stepTo(st, 4), 'A');
  const out = toCleanUp(st, { rng: constRng(0.5) });
  const a = mobOf(out.state, 'A');
  assert.equal(a.slotsLost, before.slotsLost, 'no damage');
  assert.deepEqual(a.debuffs, before.debuffs, 'timers unchanged');
  noTick(out.result, 'A', 'a down mob');
});

test('M4-AC1 dice only from ctx.rng: a seeded rng gives DCCEffects.tick’s rolls in mob order; same seed, same fight', () => {
  const ctx0 = cctx();
  let f = C().apply(null, startOp(), ctx0).fight;
  for (const [l, e] of [
    ['A', 'bleed'],
    ['A', 'bleed'],
    ['A', 'burned'],
    ['B', 'drowning'],
    ['B', 'poisoned'],
  ])
    f = C().apply(f, fx(l, e), ctx0).fight;
  for (let i = 0; i < 3; i++) f = C().apply(f, fop('fightStep', { to: 'next' }), ctx0).fight;
  assert.equal(f.step, 4);
  const frozen = deepFreeze(clone(f));
  const run = (seed) => C().apply(frozen, fop('fightStep', { to: 'next' }), cctx({ rng: mulberry32(seed) }));
  const out = run(99);
  assert.deepEqual(out, run(99), 'same seed, same result');
  // expected (M4-R4): tick A then B from one stream
  const rng = mulberry32(99);
  const ta = E.tick(f.mobs[0].debuffs, { floor: 1, rng });
  const tb = E.tick(f.mobs[1].debuffs, { floor: 1, rng });
  for (const [l, t, m0] of [
    ['A', ta, f.mobs[0]],
    ['B', tb, f.mobs[1]],
  ]) {
    const got = tickOf(out.result, l);
    assert.deepEqual(
      got.hits.map((h) => [h.name, h.rolls, h.total]),
      t.hits.map((h) => [h.name, h.rolls, h.total]),
      `${l}: the hits DCCEffects.tick rolls`,
    );
    let lost = m0.slotsLost;
    for (const h of t.hits)
      lost = Math.min(m0.slots, lost + L.damageMob({ ...m0, dr: 0, slotsLost: 0 }, h.total, h.type).slots);
    const m1 = out.fight.mobs.find((m) => m.letter === l);
    assert.equal(m1.slotsLost, lost, `${l}: each hit applied by type at DR 0`);
  }
  assert.notDeepEqual(run(1).result.mobTicks, run(2).result.mobTicks, 'different seeds roll differently');
  // never Math.random
  const real = Math.random;
  Math.random = () => {
    throw new Error('Math.random used');
  };
  try {
    run(5);
  } finally {
    Math.random = real;
  }
});

test('M4-AC1 the crawlers still get their Clean Up in the same op (one version), mob ticks beside it', () => {
  let st = start(party());
  st = addFx(st, 'A', 'burned');
  const s4 = stepTo(st, 4);
  const out = apply(s4, fop('fightStep', { to: 'next' }), { rng: constRng(0.5) });
  assert.equal(out.state.version, s4.version + 1);
  assert.equal(out.result.cleanUp, true);
  assert.ok(mobOf(out.state, 'A').slotsLost > 0);
  for (const m of out.state.fight.mobs) assert.equal(m.actionsLeft, m.actions, 'mob actions reset as before');
});

// ================================================================ AC2: mobDeclare against a debuffed mob
test('M4-AC2 mobDeclare stores hitBase, hit lowered by Disadvantage (−5) and −X, and penalty, at the time of declaring', () => {
  // Test Mob's Slam at Floor 1: hit 12 + F = 13; Spark hit 9. One action each, so one mob per case.
  let st = startWith([TEST_MOB, TEST_MOB, TEST_MOB, TEST_MOB]);
  st = apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA] })).state;
  let d = mobOf(st, 'A').declared[0];
  assert.equal(d.hitBase, 13);
  assert.equal(d.hit, 13, 'no debuff: hit = hitBase');
  assert.equal(d.penalty.dis, false);
  assert.ok(d.penalty.minus === 0, 'minus 0');
  st = addFx(st, 'B', 'sore'); // −1
  st = apply(st, fop('mobDeclare', { letter: 'B', attack: 0, targets: [DANA] })).state;
  d = mobOf(st, 'B').declared[0];
  assert.deepEqual([d.hitBase, d.hit], [13, 12]);
  assert.deepEqual(d.penalty, { dis: false, minus: 1 });
  st = addFx(st, 'C', 'staggered'); // Disadvantage
  st = apply(st, fop('mobDeclare', { letter: 'C', attack: 1, targets: [MARCUS] })).state;
  d = mobOf(st, 'C').declared[0];
  assert.deepEqual([d.hitBase, d.hit], [9, 4]);
  assert.deepEqual(d.penalty, { dis: true, minus: 0 });
  // both
  st = addFx(st, 'D', 'staggered');
  st = addFx(st, 'D', 'sore');
  st = apply(st, fop('mobDeclare', { letter: 'D', attack: 0 })).state;
  d = mobOf(st, 'D').declared[0];
  assert.deepEqual([d.hitBase, d.hit, d.penalty], [13, 7, { dis: true, minus: 1 }]);
  // fixed at the time of declaring: removing the debuffs later leaves the declaration as it was
  const kept = clone(mobOf(st, 'D').declared);
  st = apply(st, fop('mobEffectRemove', { letter: 'D', index: 0 })).state;
  assert.deepEqual(mobOf(st, 'D').declared, kept);
  // and a debuff added after declaring does not lower it either
  st = addFx(st, 'A', 'staggered');
  assert.equal(mobOf(st, 'A').declared[0].hit, 13);
});

test('M4-AC2 the lowered hit never goes below 0; every dis kind counts as Disadvantage', () => {
  // Cog Hound's Howl has hit 0
  let st = startWith([COG_HOUND, BRASS_DRONE, TEST_MOB, TEST_MOB]);
  st = addFx(st, 'A', 'shitfaced');
  st = apply(st, fop('mobDeclare', { letter: 'A', attack: 1 })).state;
  const d = mobOf(st, 'A').declared[0];
  assert.deepEqual([d.hitBase, d.hit], [0, 0]);
  for (const [l, e] of [
    ['B', 'queasy'],
    ['C', 'stunned'],
    ['D', 'terrified'],
  ]) {
    st = addFx(st, l, e);
    st = apply(st, fop('mobDeclare', { letter: l, attack: 0 })).state;
    const x = mobOf(st, l).declared[0];
    assert.equal(x.penalty.dis, true, `${e} gives Disadvantage`);
    assert.equal(x.hit, Math.max(0, x.hitBase - 5), `${e}: −5`);
  }
});

test('M4-AC2 M4-AC3 playerView shows the lowered hit and debuff names only: no hitBase, penalty, stacks or rounds', () => {
  let st = start(party());
  st = addFx(st, 'A', 'sore');
  st = addFx(st, 'A', 'staggered');
  st = addFx(st, 'A', 'bleed');
  st = addFx(st, 'A', 'bleed');
  st = addFx(st, 'A', 'enraged');
  st = addFx(st, 'A', 'custom', { text: 'Glue Trap', rounds: 4 });
  st = apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA] })).state;
  const pv = C().playerView(st.fight);
  const a = pv.mobs.find((m) => m.letter === 'A');
  assert.deepEqual(a.debuffs, ['Sore as Shit', 'Staggered', 'Blood Trail', 'Enraged', 'Glue Trap']);
  assert.deepEqual(pv.mobs.find((m) => m.letter === 'B').debuffs, [], 'a mob with none has an empty list');
  assert.equal(a.declared[0].hit, 7, 'players Evade against the lowered number (13 − 5 − 1)');
  const found = [];
  walkKeys(pv, (k, p) => {
    if (PV_HIDDEN.includes(k)) found.push(p);
  });
  assert.deepEqual(found, [], 'no hitBase, penalty, stacks, rounds or text in the player view');
  assert.ok(!/hitBase|penalty/.test(JSON.stringify(pv)), 'no hitBase or penalty anywhere in the view');
});

// ================================================================ AC4: Boss down, bossPending, bossDone
test('M4-AC4 a Boss downed by mobDamage is kept in fight.bossPending; bossDone clears it with no undo step', () => {
  let st = startWith([TEST_MOB, COG_HOUND, COG_HOUND]);
  assert.deepEqual(pending(st), [], 'nothing pending at the start (M4-R2)');
  let out = apply(st, fop('mobDamage', { letter: 'B', amount: 100, [DT]: '' }));
  assert.deepEqual(out.result.bossDown, ['B']);
  assert.deepEqual(pending(out.state), ['B']);
  out = apply(out.state, fop('mobDamage', { letter: 'C', amount: 100, [DT]: '' }));
  assert.deepEqual(pending(out.state), ['B', 'C']);
  st = apply(out.state, fop('mobDamage', { letter: 'A', amount: 100, [DT]: '' })).state;
  assert.deepEqual(pending(st), ['B', 'C'], 'an ordinary mob is not pending');
  const done = apply(st, fop('bossDone', { letter: 'B' }));
  assert.deepEqual(pending(done.state), ['C']);
  assert.equal(done.state.fight.undo.length, st.fight.undo.length, 'bossDone pushes no fight undo step');
  assert.deepEqual(done.changed, [], 'bossDone changes no crawler (nothing is levelled)');
  for (const c of done.state.crawlers)
    assert.equal(c.rec.state.level, st.crawlers.find((x) => x.rec.id === c.rec.id).rec.state.level);
  assert.deepEqual(
    sansLog(done.state.fight, ['bossPending']),
    sansLog(st.fight, ['bossPending']),
    'bossDone changes nothing else in the fight',
  );
  const both = apply(done.state, fop('bossDone', { letter: 'C' })).state;
  assert.deepEqual(pending(both), []);
});

test('M4-AC4 a Boss set down by mobEdit is listed in bossDown and kept pending (M4-R6)', () => {
  const st = startWith([COG_HOUND, TEST_MOB]);
  const e1 = apply(st, fop('mobEdit', { letter: 'A', field: 'down', value: true }));
  assert.deepEqual(e1.result.bossDown, ['A']);
  assert.deepEqual(pending(e1.state), ['A']);
  const e2 = apply(st, fop('mobEdit', { letter: 'A', field: 'slotsLost', value: 3 }));
  assert.deepEqual(e2.result.bossDown, ['A']);
  assert.deepEqual(pending(e2.state), ['A']);
  const e3 = apply(st, fop('mobEdit', { letter: 'B', field: 'down', value: true }));
  assert.ok(!e3.result.bossDown || e3.result.bossDown.length === 0, 'not a Boss');
  assert.deepEqual(pending(e3.state), []);
});

test('M4-AC4 bossPending survives other fight ops and steps until bossDone', () => {
  let st = startWith([COG_HOUND, TEST_MOB]);
  st = apply(st, fop('mobDamage', { letter: 'A', amount: 100, [DT]: '' })).state;
  st = addFx(st, 'B', 'burned');
  st = apply(st, fop('mobDeclare', { letter: 'B', attack: 0 })).state;
  st = toCleanUp(st).state;
  st = step(st);
  assert.deepEqual(pending(st), ['A']);
  st = apply(st, fop('bossDone', { letter: 'A' })).state;
  assert.deepEqual(pending(st), []);
});

// ================================================================ GM only
test('M4-AC6 mobEffectAdd, mobEffectRemove and bossDone from a player are refused forbidden and change nothing', () => {
  let st = startWith([COG_HOUND, TEST_MOB]);
  st = addFx(st, 'B', 'burned');
  st = apply(st, fop('mobDamage', { letter: 'A', amount: 100, [DT]: '' })).state;
  const ops = [fx('B', 'enraged'), fop('mobEffectRemove', { letter: 'B', index: 0 }), fop('bossDone', { letter: 'A' })];
  for (const op of ops) {
    refuse(st, op, 'forbidden', { actor: PLAYER });
    refuse(st, op, 'forbidden', { actor: { ...PLAYER, role: 'guest' } });
    apply(st, op, { actor: GM });
  }
  // and straight through DCCActions with a player's ctx
  assert.throws(() => A.applyOp(st, fx('B', 'held'), ctxOf({ actor: PLAYER })), /forbidden/);
});
