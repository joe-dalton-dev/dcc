// SPEC workstream M, slice M1 ("Fight rules and the reducer hook"): src/combat/combat.js (DCCCombat) and the ten
// fight ops of DCCActions.applyOp. Written from docs/SPEC.md (K Decisions, Interfaces, Fight state, Fight ops,
// M1-AC1..AC8) before the code exists. AC9 is in combat-edges.test.mjs, AC10 in combat-props.test.mjs, the build
// half of AC1 in combat-build.test.mjs. Every test name starts with the AC id it checks.
// Monsters are invented ("Test Mob", "Brass Drone", "Cog Hound"); crawlers are the original samples and goldens.
//
// Readings (where the spec is open; each assertion there is kept loose):
//   R1. DCCCombat.apply's ctx.now is a function returning epoch ms, as DCCActions' ctx.now (F2 lead reading). The
//       fixture builds it in one place (tests/support/combat-fixtures.mjs cctx) if the lead picks a number.
//   R2. fightUndo "restores the fight exactly": every field is compared deep-equal except `log`. "Every applied
//       fight op adds a fight log entry" and AC6's "exactly" pull apart here: the test asks only that the `undo`
//       entry is in DCCCombat.apply's returned log; fight.log may keep it or be restored as it was.
//   R3. Through applyOp, a fight op's `result` is DCCCombat.apply's result (the board's send(op) needs it).
//   R4. An entry that is not a damage entry, an unknown declaration index: refused `invalid` (the spec names
//       `not_found` only for unknown mob letters and damage entries); a non-damage entry also accepts `not_found`.
//   R5. Dice from rng: a die shows 1 at rng 0 and its top face at rng ~1 (as DCCPlay.rollDie); the exact mapping in
//       between is not pinned. A bare damage text ("3") rolls no dice.
//   R6. Clean Up gives a non-Dying crawler exactly one undo step; a Dying crawler one or two (newRound, dyingTick).
//       Its undo label is not checked; combatOn / combatOff carry the `round` op's labels "Combat on" / "Combat off".
//   R7. fightEnd's `rounds` is the fight's round when it ends.
//   R8. In the player view the band, size name, name and letter are found as values of the mob's object (their key
//       names are not pinned); declared actions are found in the view's JSON text.
//   R9. Fight log entry ids start with 'k' + base36(now) + '-'; uniqueness across ops is not pinned.
//   R10. A mob from fightStart is deep-equal to DCCCombat.newMob(validated monster, floor, index, partySize).
//   R11. mobEdit `actionsLeft` above the mob's actions: the op table allows 0–99 but AC10 keeps actionsLeft within
//        0..actions; a value above actions may be refused `invalid` or kept.
//   R12. The op table names mobDamage's damage type `type`, which clashes with the op's own `type`; the tests send it
//        as `damageType` (one constant, DAMAGE_TYPE in tests/support/combat-fixtures.mjs).
//   R13. (lead, spec amended) fightStart's `surprise?` defaults to `none`.
// Note for the lead: tests/unit/actions.test.mjs "F2-AC1 OPS lists exactly the op types in the spec op table" will
// fail once OPS gains the fight ops (spec K Interfaces); that line of the old test needs the ten names added.
// Run: node --test tests/unit/combat.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  ROOT,
  C,
  L,
  P,
  A,
  STEPS,
  LIMITS,
  FIGHT_OPS,
  LOG_KINDS,
  HIDDEN_KEYS,
  TEST_MOB,
  BRASS_DRONE,
  COG_HOUND,
  asKind,
  valid,
  NOW,
  NOW36,
  clone,
  mk,
  DANA,
  MARCUS,
  SAM,
  REX,
  ALL,
  party,
  MIN_RNG,
  MAX_RNG,
  mulberry32,
  rec,
  undos,
  find,
  mobOf,
  PLAYER,
  fop,
  cop,
  apply,
  refuse,
  startOp,
  start,
  step,
  stepTo,
  danaHit,
  cctx,
  deepFreeze,
  capply,
  walkKeys,
  sansLog,
  pick,
  DAMAGE_TYPE as DT,
} from '../support/combat-fixtures.mjs';

const OLD_OPS = [
  'roll',
  'degree',
  'damageTyped',
  'reroll',
  'evadeResult',
  'damage',
  'heal',
  'restoreMana',
  'rest',
  'dyingTick',
  'round',
  'adjust',
  'edit',
  'skillAdd',
  'skillRemove',
  'reminderAdd',
  'reminderToggle',
  'reminderClear',
  'customWeapon',
  'undo',
  'import',
  'remove',
  'release',
  'claim',
  'rename',
];
const M4_FIGHT_OPS = ['mobEffectAdd', 'mobEffectRemove', 'bossDone'];
const ATTACK_KEYS = ['name', 'hit', 'damage', 'type', 'shape', 'range', 'splash', 'debuff'];
const lastLog = (st) => st.fight.log[st.fight.log.length - 1];

// ================================================================ AC1: module shape and loading
test('M1-AC1 DCCCombat loads under Node require and exports STEPS, LIMITS, OPS and its functions', () => {
  const m = C();
  for (const f of ['actionsFor', 'band', 'apply', 'playerView', 'newMob'])
    assert.equal(typeof m[f], 'function', `DCCCombat.${f} must be a function`);
  assert.deepEqual(m.STEPS, STEPS);
  assert.deepEqual(m.LIMITS, LIMITS);
  // M4 appends mobEffectAdd and mobEffectRemove (and possibly bossDone, reading M4-R1 in combat-m4.test.mjs)
  assert.deepEqual([...m.OPS].slice(0, FIGHT_OPS.length), FIGHT_OPS);
  const more = [...m.OPS].slice(FIGHT_OPS.length);
  for (const o of ['mobEffectAdd', 'mobEffectRemove']) assert.ok(more.includes(o), `DCCCombat.OPS lists ${o}`);
  for (const o of more) assert.ok(M4_FIGHT_OPS.includes(o), `DCCCombat.OPS lists no other op (${o})`);
});

test('M1-AC1 combat.js runs as a classic script after DCCLibrary, and DCCActions reaches it in the page', () => {
  const sandbox = { console, TextEncoder, TextDecoder, atob, btoa };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const files = [
    'src/rules/rules.js',
    'src/rules/play.js',
    'src/rules/effects.js',
    'src/rules/samples.js',
    'src/rules/actions.js',
    'src/library/library.js',
    'src/combat/combat.js',
  ];
  for (const rel of files) {
    const file = path.join(ROOT, rel);
    vm.runInContext(readFileSync(file, 'utf8'), sandbox, { filename: file });
  }
  assert.equal(vm.runInContext('typeof module', sandbox), 'undefined', 'no module object in the page');
  for (const g of ['DCCRules', 'DCCPlay', 'DCCEffects', 'DCCSamples', 'DCCActions', 'DCCLibrary', 'DCCCombat'])
    assert.equal(vm.runInContext(`typeof ${g}`, sandbox), 'object', g);
  assert.equal(vm.runInContext('DCCCombat.actionsFor("boss", 3)', sandbox), 3);
  // actions.js loads before combat.js in the bundle, so it must find DCCCombat when an op runs, not when it loads
  // the monster is made inside the page's realm (a host object has another Object.prototype)
  sandbox.MONSTER_JSON = JSON.stringify(TEST_MOB);
  const v = vm.runInContext(
    `(function () {
       var st = DCCActions.newState([], 0), MONSTER = JSON.parse(MONSTER_JSON);
       var out = DCCActions.applyOp(st, { opId: 'op-vm-k1', type: 'fightStart', name: 'Test Fight', floor: 1,
         surprise: 'none', entries: [{ monster: MONSTER, count: 1 }] },
         { rng: function () { return 0.5; }, now: function () { return ${NOW}; },
           actor: { role: 'gm', seat: 'device', label: 'this device' } });
       return out.state.fight.mobs.map(function (m) { return m.letter + ':' + m.name; }).join();
     })()`,
    sandbox,
  );
  assert.equal(v, 'A:Test Mob');
});

test('M1-AC1 M1-AC7 DCCActions.OPS keeps every crawler and party op and gains the ten fight ops', () => {
  const ops = Array.isArray(A.OPS) ? A.OPS : Object.keys(A.OPS);
  for (const o of OLD_OPS) assert.ok(ops.includes(o), `OPS still lists ${o}`);
  for (const o of FIGHT_OPS) assert.ok(ops.includes(o), `OPS lists the fight op ${o}`);
  // Workstream P (Phase 4a, merged first) adds its own five crawler ops; M adds exactly the ten fight ops
  const P_OPS = ['effectAdd', 'effectRemove', 'cleanUp', 'popAward', 'popLoss'];
  // Workstream K (Phase 4c, merged before M) adds its twelve gear, advancement and loot ops
  const K_OPS = [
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
    'lootRoll',
    'levelUp',
    'levelSpend', // U6-AC3
  ];
  for (const o of K_OPS) assert.ok(ops.includes(o), `OPS still lists the K op ${o}`);
  // M4 adds three fight ops: mobEffectAdd, mobEffectRemove and bossDone (SPEC M4)
  for (const o of M4_FIGHT_OPS) assert.ok(ops.includes(o), `OPS lists the M4 op ${o}`);
  // Workstream H8 (the party Floor, merged alongside M; integrator, final wave) adds one party op: floorSet
  const H8_OPS = ['floorSet'];
  for (const o of H8_OPS) assert.ok(ops.includes(o), `OPS lists the H8 op ${o}`);
  // Workstream W2-B adds two crawler ops: act and junkPull
  const W2_OPS = ['act', 'junkPull'];
  for (const o of W2_OPS) assert.ok(ops.includes(o), `OPS lists the W2 op ${o}`);
  // Workstream GC (the game clock) adds three party ops and two crawler ops
  const GC_OPS = ['clockMove', 'clockFlash', 'clockDays', 'restStart', 'restStop'];
  for (const o of GC_OPS) assert.ok(ops.includes(o), `OPS lists the GC op ${o}`);
  assert.equal(
    ops.length,
    OLD_OPS.length +
      P_OPS.length +
      K_OPS.length +
      FIGHT_OPS.length +
      M4_FIGHT_OPS.length +
      H8_OPS.length +
      W2_OPS.length +
      GC_OPS.length,
    'no other op types',
  );
});

test('M1-AC1 newState(...).fight is null', () => {
  assert.equal(party().fight, null);
  assert.equal(A.newState([], NOW).fight, null);
});

// ================================================================ AC2: fightStart, newMob, actionsFor
test('M1-AC2 actionsFor: 1 for mob, npc and rival; partySize (at least 1) for elite and boss', () => {
  const af = C().actionsFor;
  for (const k of ['mob', 'npc', 'rival']) {
    assert.equal(af(k, 1), 1);
    assert.equal(af(k, 6), 1);
  }
  for (const k of ['elite', 'boss']) {
    assert.equal(af(k, 4), 4);
    assert.equal(af(k, 12), 12);
    assert.equal(af(k, 1), 1);
    assert.equal(af(k, 0), 1, 'partySize at least 1');
  }
});

for (const floor of [1, 2]) {
  test(`M1-AC2 newMob at Floor ${floor}: every number from DCCLibrary.atFloor (+F and dmgF applied), fresh state`, () => {
    const m = valid(TEST_MOB);
    const before = clone(m);
    const v = L.atFloor(m, floor);
    const mob = C().newMob(m, floor, 0, 4);
    assert.deepEqual(m, before, 'newMob never changes the monster');
    assert.equal(mob.letter, 'A');
    for (const k of ['name', 'kind', 'level', 'size', 'sizeName', 'type', 'slots', 'slotValue', 'evade', 'dr'])
      assert.deepEqual(mob[k], v[k], k);
    for (const k of ['surprise', 'move', 'stats', 'mods', 'resist', 'vuln', 'immune', 'special', 'loot'])
      assert.deepEqual(mob[k], v[k], k);
    assert.deepEqual(
      mob.attacks.map((a) => pick(a, ATTACK_KEYS)),
      v.attacks.map((a) => pick(a, ATTACK_KEYS)),
    );
    // Hand-worked: Evade 10+F, DR 1+F, Slam hit 12+F, damage 1d6+1 with dmgF; Spark has no +F
    assert.equal(mob.evade, 10 + floor);
    assert.equal(mob.dr, 1 + floor);
    assert.equal(mob.surprise, 2);
    assert.equal(mob.attacks[0].hit, 12 + floor);
    assert.equal(mob.attacks[0].damage, `1d6+${1 + floor}`);
    assert.equal(mob.attacks[1].hit, 9);
    assert.equal(mob.attacks[1].damage, '2d4');
    assert.equal(mob.sizeName, 'Medium');
    assert.equal(mob.slotsLost, 0);
    assert.deepEqual(mob.debuffs, []);
    assert.equal(mob.note, '');
    assert.equal(mob.actions, 1);
    assert.equal(mob.actionsLeft, 1);
    assert.equal(mob.down, false);
    assert.equal(mob.downRound, null);
    assert.deepEqual(mob.declared, []);
  });
}

test('M1-AC2 newMob letters by index (A, Z, AA) and actions by kind and party size', () => {
  const n = C().newMob;
  assert.equal(n(valid(TEST_MOB), 1, 25, 4).letter, 'Z');
  assert.equal(n(valid(TEST_MOB), 1, 26, 4).letter, 'AA');
  const e = n(valid(BRASS_DRONE), 1, 1, 4);
  assert.equal(e.letter, 'B');
  assert.equal(e.actions, 4);
  assert.equal(e.actionsLeft, 4);
  assert.equal(n(valid(COG_HOUND), 1, 2, 3).actions, 3);
  assert.equal(n(valid(asKind(TEST_MOB, 'rival')), 1, 0, 5).actions, 1);
  assert.equal(n(valid(asKind(TEST_MOB, 'npc')), 1, 0, 5).actions, 1);
});

for (const floor of [1, 2]) {
  test(`M1-AC2 fightStart at Floor ${floor}: mobs lettered A, B, C across entries, the fight's fields set`, () => {
    const st0 = party();
    const op = startOp({
      name: 'Hall Brawl',
      floor,
      encounterId: 'e_test',
      entries: [
        { monster: clone(TEST_MOB), count: 2 },
        { monster: clone(BRASS_DRONE), count: 1 },
        { monster: clone(COG_HOUND), count: 1 },
      ],
    });
    const st = apply(st0, op).state;
    const f = st.fight;
    assert.ok(f, 'state.fight is set');
    assert.equal(f.v, 1);
    assert.equal(f.id, 'f' + NOW36);
    assert.equal(f.name, 'Hall Brawl');
    assert.equal(f.floor, floor);
    assert.equal(f.partySize, 4);
    assert.equal(f.encounterId, 'e_test');
    assert.equal(f.round, 1);
    assert.equal(f.step, 1);
    assert.equal(f.surprise, 'none');
    assert.equal(f.started, NOW);
    assert.deepEqual(
      f.mobs.map((m) => m.letter),
      ['A', 'B', 'C', 'D'],
    );
    assert.deepEqual(
      f.mobs.map((m) => m.name),
      ['Test Mob', 'Test Mob', 'Brass Drone', 'Cog Hound'],
    );
    assert.equal(f.next, 4);
    assert.deepEqual(f.applied, []);
    assert.deepEqual(f.undo, [], 'fightStart pushes no undo step');
    assert.ok(f.log.length >= 1 && f.log.some((e) => e.kind === 'start'), 'a start log entry');
    // R10: each mob is newMob of the validated monster at the fight's Floor
    const mons = [TEST_MOB, TEST_MOB, BRASS_DRONE, COG_HOUND];
    f.mobs.forEach((m, i) => assert.deepEqual(m, C().newMob(valid(mons[i]), floor, i, 4), `mob ${m.letter}`));
    assert.equal(mobOf(st, 'A').evade, 10 + floor);
    assert.equal(mobOf(st, 'A').attacks[0].damage, `1d6+${1 + floor}`);
    assert.equal(mobOf(st, 'D').attacks[0].damage, `1d8+${2 + floor}`);
    assert.equal(mobOf(st, 'D').evade, 13 + floor);
    assert.equal(mobOf(st, 'A').actions, 1, 'an ordinary mob has 1 action');
    assert.equal(mobOf(st, 'C').actions, 4, 'an Elite has one action per crawler');
    assert.equal(mobOf(st, 'D').actionsLeft, 4, 'a Boss has one action per crawler');
  });
}

test('M1-AC2 fightStart without encounterId stores encounterId ""', () => {
  assert.equal(start(party()).fight.encounterId, '');
});

test('M1-AC2 surprise: none and mobs start round 1 step 1; crawlers start round 0 step 4', () => {
  for (const [s, round, stp] of [
    ['none', 1, 1],
    ['mobs', 1, 1],
    ['crawlers', 0, 4],
  ]) {
    const f = start(party(), { surprise: s }).fight;
    assert.equal(f.surprise, s);
    assert.equal(f.round, round, `${s}: round`);
    assert.equal(f.step, stp, `${s}: step`);
  }
});

test('M1-AC2 fightStart turns combat on for every crawler: 2 actions, an undo step "Combat on", a new ver', () => {
  const st0 = party();
  const out = apply(st0, startOp());
  const st = out.state;
  assert.equal(st.version, st0.version + 1, 'one op, one version');
  assert.deepEqual([...out.changed].sort(), [...ALL].sort(), 'every crawler changed');
  for (const cid of ALL) {
    const s = rec(st, cid).state;
    assert.equal(s.inCombat, true, `${cid} in combat`);
    assert.equal(s.actions, 2, `${cid} has 2 actions`);
    assert.equal(find(st, cid).ver, st.version, `${cid} ver`);
    const u = undos(st, cid);
    assert.equal(u.length, undos(st0, cid).length + 1, `${cid} one undo step`);
    assert.equal(u[u.length - 1].label, 'Combat on');
    assert.deepEqual(u[u.length - 1].rec, rec(st0, cid), 'the undo step holds the record before');
  }
});

test('M1-AC2 partySize is the number of crawlers, at least 1; Elites follow it', () => {
  const two = start(party([mk('dana'), mk('marcus')]), { entries: [{ monster: clone(BRASS_DRONE), count: 1 }] });
  assert.equal(two.fight.partySize, 2);
  assert.equal(mobOf(two, 'A').actions, 2);
  const none = apply(A.newState([], NOW), startOp({ entries: [{ monster: clone(COG_HOUND), count: 1 }] }));
  assert.equal(none.state.fight.partySize, 1);
  assert.equal(mobOf(none.state, 'A').actions, 1);
  assert.deepEqual(none.changed, []);
});

test('M1-AC2 DCCCombat.apply fightStart lists combatOn for every crawler, in crawler order, and changes no input', () => {
  const op = deepFreeze(startOp());
  const ctx = cctx({ crawlerIds: [SAM, DANA, REX], partySize: 3 });
  const out = C().apply(null, op, ctx);
  assert.ok(out && out.fight, 'apply returns { fight, crawlers, result, log }');
  assert.deepEqual(out.crawlers, [
    { cid: SAM, action: 'combatOn' },
    { cid: DANA, action: 'combatOn' },
    { cid: REX, action: 'combatOn' },
  ]);
  assert.ok(Array.isArray(out.log) && out.log.some((e) => e.kind === 'start'));
  assert.equal(out.fight.partySize, 3);
});

test('M1-AC2 fightStart is refused invalid while a fight runs, for a bad monster and past each cap', () => {
  const st0 = party();
  const st = start(st0);
  refuse(st, startOp(), 'invalid');
  const bad = [
    { entries: [{ monster: { name: 'Test Mob' }, count: 1 }] },
    { entries: [{ monster: { ...clone(TEST_MOB), kind: 'dragonish' }, count: 1 }] },
    { entries: [{ monster: { ...clone(TEST_MOB), attacks: [{ name: 'Slam', dmg: '1d7' }] }, count: 1 }] },
    { entries: [{ monster: { ...clone(TEST_MOB), extra: 1 }, count: 1 }] },
    { entries: [{ monster: 'Test Mob', count: 1 }] },
    { entries: [] },
    { entries: Array.from({ length: 13 }, () => ({ monster: clone(TEST_MOB), count: 1 })) },
    { entries: [{ monster: clone(TEST_MOB), count: 0 }] },
    { entries: [{ monster: clone(TEST_MOB), count: 21 }] },
    { entries: [{ monster: clone(TEST_MOB), count: 1.5 }] },
    {
      entries: [
        { monster: clone(TEST_MOB), count: 20 },
        { monster: clone(BRASS_DRONE), count: 20 },
        { monster: clone(COG_HOUND), count: 1 },
      ],
    },
    { entries: 'Test Mob' },
    { name: '' },
    { name: 'x'.repeat(61) },
    { name: 7 },
    { floor: 0 },
    { floor: 100 },
    { floor: 1.5 },
    { floor: '2' },
    { surprise: 'ambush' },
    { encounterId: 'e'.repeat(65) },
    { encounterId: 5 },
  ];
  for (const b of bad) refuse(st0, startOp(b), 'invalid');
});

test('M1-AC2 fightStart without `surprise` starts as surprise none (spec amended: surprise? defaults to none)', () => {
  const op = startOp();
  delete op.surprise;
  const st = apply(party(), op).state;
  assert.equal(st.fight.surprise, 'none');
  assert.equal(st.fight.round, 1);
  assert.equal(st.fight.step, 1);
});

test('M1-AC2 fightStart takes the caps exactly: 12 entries, 20 of one, 40 in all, a 60-character name', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => ({ monster: clone(TEST_MOB), count: i < 4 ? 4 : 3 }));
  const st = start(party(), { name: 'x'.repeat(60), floor: 99, entries: twelve });
  assert.equal(st.fight.mobs.length, 40);
  assert.equal(st.fight.mobs[26].letter, 'AA');
  assert.equal(st.fight.mobs[39].letter, 'AN');
  assert.equal(new Set(st.fight.mobs.map((m) => m.letter)).size, 40);
  assert.equal(start(party(), { entries: [{ monster: clone(TEST_MOB), count: 20 }] }).fight.mobs.length, 20);
});

test('M1-AC2 mobAdd: reinforcements get the next letters at the fight Floor; letters are never reused', () => {
  let st = start(party(), { floor: 2, entries: [{ monster: clone(TEST_MOB), count: 3 }] });
  st = apply(st, fop('mobAdd', { monster: clone(BRASS_DRONE), count: 2 })).state;
  assert.deepEqual(
    st.fight.mobs.map((m) => m.letter),
    ['A', 'B', 'C', 'D', 'E'],
  );
  assert.equal(st.fight.next, 5);
  assert.deepEqual(mobOf(st, 'D'), C().newMob(valid(BRASS_DRONE), 2, 3, 4));
  assert.equal(mobOf(st, 'E').actions, 4);
  assert.ok(lastLog(st).kind === 'add');
  st = apply(st, fop('mobAdd', { monster: clone(TEST_MOB), count: 1 })).state;
  assert.equal(st.fight.mobs[5].letter, 'F');
  assert.equal(mobOf(st, 'F').evade, 12);
});

test('M1-AC2 mobAdd is refused without a fight, past 40 mobs, for a bad count or monster', () => {
  refuse(party(), fop('mobAdd', { monster: clone(TEST_MOB), count: 1 }), 'invalid');
  const st = start(party(), {
    entries: [
      { monster: clone(TEST_MOB), count: 20 },
      { monster: clone(TEST_MOB), count: 19 },
    ],
  });
  apply(st, fop('mobAdd', { monster: clone(TEST_MOB), count: 1 }));
  refuse(st, fop('mobAdd', { monster: clone(TEST_MOB), count: 2 }), 'invalid');
  const s2 = start(party());
  for (const c of [0, 21, -1, 1.5, '1']) refuse(s2, fop('mobAdd', { monster: clone(TEST_MOB), count: c }), 'invalid');
  refuse(s2, fop('mobAdd', { monster: { name: 'Test Mob', kind: 'mob', size: 9 }, count: 1 }), 'invalid');
  refuse(s2, fop('mobAdd', { count: 1 }), 'invalid');
});

// ================================================================ AC3: fightStep and Clean Up
test('M1-AC3 fightStep walks 1→2→3→4→5 and 5→1 adds a round; each step is logged', () => {
  let st = start(party());
  const seen = [[st.fight.round, st.fight.step]];
  for (let i = 0; i < 10; i++) {
    st = step(st);
    seen.push([st.fight.round, st.fight.step]);
    assert.equal(lastLog(st).kind, 'step');
  }
  assert.deepEqual(seen, [
    [1, 1],
    [1, 2],
    [1, 3],
    [1, 4],
    [1, 5],
    [2, 1],
    [2, 2],
    [2, 3],
    [2, 4],
    [2, 5],
    [3, 1],
  ]);
});

test('M1-AC3 steps 1→4 and 5→1 change no crawler; fightStep is refused with no fight or a bad `to`', () => {
  let st = start(party());
  for (let i = 0; i < 3; i++) {
    const out = apply(st, fop('fightStep', { to: 'next' }));
    assert.deepEqual(out.changed, []);
    assert.deepEqual(out.state.crawlers, st.crawlers);
    st = out.state;
  }
  st = step(st); // 4 → 5, Clean Up
  const out = apply(st, fop('fightStep', { to: 'next' }));
  assert.deepEqual(out.changed, [], '5 → 1 runs no Clean Up');
  refuse(party(), fop('fightStep', { to: 'next' }), 'invalid');
  for (const to of ['back', 'cleanup', 3, undefined]) refuse(st, fop('fightStep', { to }), 'invalid');
});

test('M1-AC3 4→5 runs Clean Up once per crawler in combat: actions back to 2, Dying −1, one new ver each', () => {
  const rex = mk('rex', REX, (x) => {
    x.state.slotsLost = 10;
    x.state.dying = 3;
  });
  let st = start(party([mk('dana'), mk('marcus'), mk('sam'), rex]));
  // Dana spends both actions, Sam one (rolls in combat spend a pip); a crawler Clean Up would not change keeps its ver
  st = apply(
    st,
    cop(st, 'roll', SAM, { kind: 'stat', name: 'DEX', untrained: false, adv: false, dis: false, mod: 0, target: null }),
  ).state;
  for (let i = 0; i < 2; i++)
    st = apply(
      st,
      cop(st, 'roll', DANA, {
        kind: 'stat',
        name: 'STR',
        untrained: false,
        adv: false,
        dis: false,
        mod: 0,
        target: null,
      }),
    ).state;
  assert.equal(rec(st, DANA).state.actions, 0);
  // Marcus leaves combat: Clean Up skips him
  st = apply(st, cop(st, 'round', MARCUS, { action: 'combatOff' })).state;
  st = stepTo(st, 4);
  const before = clone(st);
  const out = apply(st, fop('fightStep', { to: 'next' }));
  const s = out.state;
  assert.equal(s.fight.step, 5);
  assert.equal(s.version, before.version + 1, 'Clean Up is one op: version + 1');
  assert.deepEqual([...out.changed].sort(), [DANA, SAM, REX].sort(), 'every crawler in combat, and only those');
  assert.equal(rec(s, DANA).state.actions, 2, 'actions back to 2');
  assert.equal(rec(s, SAM).state.actions, 2);
  assert.equal(rec(s, REX).state.dying, 2, 'Dying countdown −1, exactly once');
  assert.deepEqual(find(s, MARCUS), find(before, MARCUS), 'a crawler not in combat is untouched');
  assert.equal(undos(s, MARCUS).length, undos(before, MARCUS).length);
  for (const cid of [DANA, SAM, REX]) assert.equal(find(s, cid).ver, s.version, `${cid} new ver`);
  assert.equal(undos(s, DANA).length, undos(before, DANA).length + 1, 'one undo step for a crawler (R6)');
  assert.equal(undos(s, SAM).length, undos(before, SAM).length + 1);
  const rexSteps = undos(s, REX).length - undos(before, REX).length;
  assert.ok(rexSteps >= 1 && rexSteps <= 2, `a Dying crawler gets 1 or 2 undo steps (R6), got ${rexSteps}`);
});

test('M1-AC3 DCCCombat.apply 4→5 lists cleanUp for the crawlers, in crawler order; other steps list none', () => {
  const ctx = cctx({ crawlerIds: [REX, DANA], partySize: 2 });
  let f = C().apply(null, startOp(), ctx).fight;
  for (let i = 0; i < 3; i++) {
    const o = C().apply(f, fop('fightStep', { to: 'next' }), ctx);
    assert.deepEqual(o.crawlers, []);
    f = o.fight;
  }
  const o = C().apply(deepFreeze(f), fop('fightStep', { to: 'next' }), ctx);
  assert.deepEqual(o.crawlers, [
    { cid: REX, action: 'cleanUp' },
    { cid: DANA, action: 'cleanUp' },
  ]);
  assert.deepEqual(C().apply(o.fight, fop('fightStep', { to: 'next' }), ctx).crawlers, []);
});

test('M1-AC3 Clean Up resets every mob: actionsLeft = actions, declared = []', () => {
  let st = start(party(), {
    entries: [
      { monster: clone(TEST_MOB), count: 1 },
      { monster: clone(BRASS_DRONE), count: 1 },
    ],
  });
  st = apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' })).state;
  st = apply(st, fop('mobDeclare', { letter: 'B', attack: 0, targets: [MARCUS], note: '' })).state;
  st = apply(st, fop('mobDeclare', { letter: 'B', attack: -1, targets: [], note: 'hovers' })).state;
  assert.equal(mobOf(st, 'A').actionsLeft, 0);
  assert.equal(mobOf(st, 'B').actionsLeft, 2);
  st = stepTo(st, 4);
  assert.equal(mobOf(st, 'B').declared.length, 2, 'declarations stay until Clean Up');
  st = step(st);
  for (const m of st.fight.mobs) {
    assert.equal(m.actionsLeft, m.actions, `${m.letter} actions reset`);
    assert.deepEqual(m.declared, [], `${m.letter} declarations cleared`);
  }
});

test('M1-AC3 surprise round 0: step 4 → round 1 step 1 with no Clean Up', () => {
  let st = start(party(), { surprise: 'crawlers' });
  st = apply(
    st,
    cop(st, 'roll', DANA, {
      kind: 'stat',
      name: 'STR',
      untrained: false,
      adv: false,
      dis: false,
      mod: 0,
      target: null,
    }),
  ).state;
  assert.equal(rec(st, DANA).state.actions, 1);
  const out = apply(st, fop('fightStep', { to: 'next' }));
  assert.equal(out.state.fight.round, 1);
  assert.equal(out.state.fight.step, 1);
  assert.deepEqual(out.changed, [], 'no Clean Up after the surprise round');
  assert.equal(rec(out.state, DANA).state.actions, 1);
  const d = C().apply(clone(st.fight), fop('fightStep', { to: 'next' }), cctx());
  assert.deepEqual(d.crawlers, []);
});

// ================================================================ AC4: mobDamage, mobHeal, mobEdit
const TYPES = [
  ['Blunt', 'normal'],
  ['', 'normal'],
  ['Cold', 'resist'],
  ['cold', 'resist'],
  ['Holy', 'vuln'],
  ['Poison', 'immune'],
];
for (const [type, mode] of TYPES) {
  test(`M1-AC4 mobDamage typed amount, ${mode} type "${type}": same working and slots as DCCLibrary.damageMob`, () => {
    const st = start(party());
    const m0 = mobOf(st, 'A');
    const want = L.damageMob(m0, 9, type);
    const out = apply(st, fop('mobDamage', { letter: 'A', amount: 9, [DT]: type }));
    assert.equal(out.result.working, want.working, 'result.working (R3)');
    assert.equal(out.result.slots, want.slots);
    assert.equal(out.result.down, false);
    assert.equal(mobOf(out.state, 'A').slotsLost, want.mob.slotsLost);
    assert.equal(mobOf(out.state, 'B').slotsLost, 0, 'only the named mob');
    assert.deepEqual(out.changed, [], 'mob damage changes no crawler');
    assert.ok(['damage', 'down'].includes(lastLog(out.state).kind));
  });
}

test('M1-AC4 mobDamage hand-worked at Floor 1: 9 Holy on DR 2, vulnerable, slot value 2 → 7 slots', () => {
  const out = apply(start(party()), fop('mobDamage', { letter: 'A', amount: 9, [DT]: 'Holy' }));
  assert.equal(out.result.slots, 7);
  assert.equal(out.result.working, '9 − 2 DR = 7 × 2 = 14 → 7 slots');
});

for (const [type, forced] of [
  ['Holy', 'resist'],
  ['Poison', 'normal'],
  ['Blunt', 'vuln'],
  ['Cold', 'immune'],
]) {
  test(`M1-AC4 mobDamage with a forced mode ${forced} on "${type}" works as DCCPlay.applyDamage with that mode`, () => {
    const st = start(party());
    const m0 = mobOf(st, 'A');
    const want = P.applyDamage({ amount: 11, dr: m0.dr, slotValue: m0.slotValue, mode: forced });
    const out = apply(st, fop('mobDamage', { letter: 'A', amount: 11, [DT]: type, mode: forced }));
    assert.equal(out.result.working, want.working);
    assert.equal(out.result.slots, want.slots);
    assert.equal(mobOf(out.state, 'A').slotsLost, Math.min(m0.slots, want.slots));
  });
}

test("M1-AC4 mobDamage from a crawler's damage entry equals the typed amount, and the entry joins applied", () => {
  let st = start(party());
  const hit = danaHit(st);
  st = hit.state;
  const m0 = mobOf(st, 'A');
  const want = L.damageMob(m0, hit.total, 'Holy');
  const out = apply(st, fop('mobDamage', { letter: 'A', cid: DANA, logId: hit.dmgId, [DT]: 'Holy' }));
  assert.equal(out.result.working, want.working);
  assert.equal(out.result.slots, want.slots);
  assert.equal(mobOf(out.state, 'A').slotsLost, want.mob.slotsLost);
  assert.ok(out.state.fight.applied.includes(hit.dmgId), 'the log id joins applied');
  const typed = apply(st, fop('mobDamage', { letter: 'A', amount: hit.total, [DT]: 'Holy' }));
  assert.deepEqual(mobOf(typed.state, 'A'), mobOf(out.state, 'A'), 'same as the typed amount');
  // a second use, on any mob, is refused
  refuse(out.state, fop('mobDamage', { letter: 'A', cid: DANA, logId: hit.dmgId, [DT]: 'Holy' }), 'invalid');
  refuse(out.state, fop('mobDamage', { letter: 'B', cid: DANA, logId: hit.dmgId, [DT]: '' }), 'invalid');
});

test('M1-AC4 mobDamage refuses an entry that is not damage, an unknown entry or crawler (not_found)', () => {
  let st = start(party());
  const hit = danaHit(st);
  st = hit.state;
  refuse(st, fop('mobDamage', { letter: 'A', cid: DANA, logId: hit.d20Id, [DT]: '' }), ['invalid', 'not_found']);
  refuse(st, fop('mobDamage', { letter: 'A', cid: DANA, logId: 'l-nope', [DT]: '' }), 'not_found');
  refuse(st, fop('mobDamage', { letter: 'A', cid: MARCUS, logId: hit.dmgId, [DT]: '' }), 'not_found');
  refuse(st, fop('mobDamage', { letter: 'A', cid: 'cnobody', logId: hit.dmgId, [DT]: '' }), 'not_found');
});

test('M1-AC4 DCCCombat.apply reads the entry through ctx.damageEntry(cid, logId)', () => {
  const entry = { id: 'l-x-1', kind: 'damage', total: 9 };
  const calls = [];
  const ctx = cctx({
    damageEntry: (cid, logId) => {
      calls.push([cid, logId]);
      return cid === DANA && logId === 'l-x-1' ? entry : null;
    },
  });
  const f = C().apply(null, startOp(), ctx).fight;
  const out = C().apply(deepFreeze(f), fop('mobDamage', { letter: 'A', cid: DANA, logId: 'l-x-1', [DT]: 'Holy' }), ctx);
  assert.deepEqual(calls[calls.length - 1], [DANA, 'l-x-1']);
  assert.equal(out.result.working, L.damageMob(f.mobs[0], 9, 'Holy').working);
  assert.ok(out.fight.applied.includes('l-x-1'));
  assert.deepEqual(out.crawlers, []);
  capply(f, fop('mobDamage', { letter: 'A', cid: DANA, logId: 'l-zz', [DT]: '' }), ctx, 'not_found');
  const d20 = cctx({ damageEntry: () => ({ id: 'l-x-2', kind: 'd20', total: 15 }) });
  capply(f, fop('mobDamage', { letter: 'A', cid: DANA, logId: 'l-x-2', [DT]: '' }), d20, ['invalid', 'not_found']);
});

test('M1-AC4 mobDamage refuses both or neither of amount and logId, bad fields and an unknown mob', () => {
  let st = start(party());
  const hit = danaHit(st);
  st = hit.state;
  refuse(st, fop('mobDamage', { letter: 'A', amount: 4, cid: DANA, logId: hit.dmgId, [DT]: '' }), 'invalid');
  refuse(st, fop('mobDamage', { letter: 'A', [DT]: '' }), 'invalid');
  for (const amount of [-1, 10000, 1.5, '4', null])
    refuse(st, fop('mobDamage', { letter: 'A', amount, [DT]: '' }), 'invalid');
  refuse(st, fop('mobDamage', { letter: 'A', amount: 4, [DT]: 'x'.repeat(41) }), 'invalid');
  refuse(st, fop('mobDamage', { letter: 'A', amount: 4, [DT]: 3 }), 'invalid');
  refuse(st, fop('mobDamage', { letter: 'A', amount: 4, [DT]: '', mode: 'acid' }), 'invalid');
  refuse(st, fop('mobDamage', { letter: 'Q', amount: 4, [DT]: '' }), 'not_found');
  refuse(party(), fop('mobDamage', { letter: 'A', amount: 4, [DT]: '' }), 'invalid');
  apply(st, fop('mobDamage', { letter: 'A', amount: 0, [DT]: '' }));
  apply(st, fop('mobDamage', { letter: 'A', amount: 9999, [DT]: '' }));
});

test('M1-AC4 a mob reaching 0 slots is down with the round it fell; slots capped; a down mob refuses damage', () => {
  let st = start(party());
  st = stepTo(st, 2, 2);
  const out = apply(st, fop('mobDamage', { letter: 'B', amount: 500, [DT]: '' }));
  const b = mobOf(out.state, 'B');
  assert.equal(b.slotsLost, b.slots, 'slotsLost capped at slots');
  assert.equal(b.down, true);
  assert.equal(b.downRound, 2);
  assert.equal(out.result.down, true);
  assert.ok(!out.result.bossDown || out.result.bossDown.length === 0, 'no bossDown for an ordinary mob');
  refuse(out.state, fop('mobDamage', { letter: 'B', amount: 1, [DT]: '' }), 'invalid');
  // exactly to 0: 10 slots of 2, DR 2 → 22 damage = 10 slots
  const ex = apply(st, fop('mobDamage', { letter: 'A', amount: 22, [DT]: '' }));
  assert.equal(mobOf(ex.state, 'A').down, true);
  const one = apply(st, fop('mobDamage', { letter: 'A', amount: 21, [DT]: '' }));
  assert.equal(mobOf(one.state, 'A').down, false, '1 slot left is not down');
  assert.equal(mobOf(one.state, 'A').downRound, null);
});

test('M1-AC4 a Boss going down is listed in bossDown', () => {
  const st = start(party(), {
    entries: [
      { monster: clone(TEST_MOB), count: 1 },
      { monster: clone(COG_HOUND), count: 1 },
    ],
  });
  const hurt = apply(st, fop('mobDamage', { letter: 'B', amount: 5, [DT]: '' }));
  assert.ok(!hurt.result.bossDown || hurt.result.bossDown.length === 0, 'not down yet: no bossDown');
  const out = apply(st, fop('mobDamage', { letter: 'B', amount: 100, [DT]: '' }));
  assert.deepEqual(out.result.bossDown, ['B']);
  assert.equal(mobOf(out.state, 'B').down, true);
});

test('M1-AC4 mobHeal gives slots back (never below 0 lost) and clears down when any are left', () => {
  let st = start(party());
  st = apply(st, fop('mobDamage', { letter: 'A', amount: 100, [DT]: '' })).state;
  assert.equal(mobOf(st, 'A').down, true);
  const h = apply(st, fop('mobHeal', { letter: 'A', slots: 3 })).state;
  assert.equal(mobOf(h, 'A').slotsLost, 7);
  assert.equal(mobOf(h, 'A').down, false);
  assert.equal(lastLog(h).kind, 'heal');
  const full = apply(h, fop('mobHeal', { letter: 'A', slots: 40 })).state;
  assert.equal(mobOf(full, 'A').slotsLost, 0);
  for (const slots of [0, 41, -1, 1.5, '2']) refuse(st, fop('mobHeal', { letter: 'A', slots }), 'invalid');
  refuse(st, fop('mobHeal', { letter: 'Z', slots: 1 }), 'not_found');
  refuse(party(), fop('mobHeal', { letter: 'A', slots: 1 }), 'invalid');
});

test('M1-AC4 mobEdit sets each field as the GM override; slotsLost = slots sets down; bad values refused', () => {
  const st = start(party());
  const set = (field, value) => apply(st, fop('mobEdit', { letter: 'A', field, value })).state;
  assert.equal(mobOf(set('slotsLost', 4), 'A').slotsLost, 4);
  const downed = set('slotsLost', 10);
  assert.equal(mobOf(downed, 'A').down, true);
  assert.equal(mobOf(set('evade', 15), 'A').evade, 15);
  assert.equal(mobOf(set('dr', 0), 'A').dr, 0);
  assert.equal(mobOf(set('actionsLeft', 0), 'A').actionsLeft, 0);
  // R11: a value above the mob's actions (the op table allows 0-99; AC10 keeps 0..actions) may be refused or kept
  try {
    assert.equal(mobOf(set('actionsLeft', 3), 'A').actionsLeft, 3);
  } catch (e) {
    assert.match(String(e.message), /refused \(invalid\)/);
  }
  assert.equal(mobOf(set('note', 'limping'), 'A').note, 'limping');
  assert.equal(mobOf(set('down', true), 'A').down, true);
  assert.equal(lastLog(set('evade', 15)).kind, 'edit');
  const bad = [
    ['slotsLost', 11],
    ['slotsLost', -1],
    ['evade', 100],
    ['dr', -1],
    ['actionsLeft', 100],
    ['note', 'x'.repeat(201)],
    ['note', 5],
    ['down', 'yes'],
    ['evade', '12'],
    ['slots', 50],
    ['name', 'Other Mob'],
    ['__proto__', 1],
  ];
  for (const [field, value] of bad) refuse(st, fop('mobEdit', { letter: 'A', field, value }), 'invalid');
  refuse(st, fop('mobEdit', { letter: 'Z', field: 'evade', value: 1 }), 'not_found');
});

// ================================================================ AC5: mobDeclare and mobRoll
test('M1-AC5 mobDeclare: an Elite with 4 crawlers declares 4 times, the fifth is refused', () => {
  let st = start(party(), { entries: [{ monster: clone(BRASS_DRONE), count: 1 }] });
  for (let i = 0; i < 4; i++) {
    st = apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [ALL[i]], note: '' })).state;
    assert.equal(mobOf(st, 'A').actionsLeft, 3 - i);
    assert.equal(lastLog(st).kind, 'declare');
  }
  assert.equal(mobOf(st, 'A').declared.length, 4);
  refuse(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' }), 'invalid');
});

test('M1-AC5 mobDeclare copies the attack (name, hit, damage, type, shape), targets and note; rolled null', () => {
  const st = apply(
    start(party(), { floor: 2 }),
    fop('mobDeclare', { letter: 'B', attack: 0, targets: [DANA, SAM], note: 'charges' }),
  ).state;
  const d = mobOf(st, 'B').declared[0];
  const a = mobOf(st, 'B').attacks[0];
  assert.equal(d.attack, 0);
  assert.equal(d.name, a.name);
  assert.equal(d.hit, a.hit);
  assert.equal(d.hit, 14);
  assert.equal(d.damage, '1d6+3');
  assert.equal(d.type, 'Blunt');
  assert.equal(d.shape, 'single');
  assert.deepEqual(d.targets, [DANA, SAM]);
  assert.equal(d.note, 'charges');
  assert.equal(d.rolled, null);
  const other = apply(start(party()), fop('mobDeclare', { letter: 'A', attack: -1, targets: [], note: 'runs' })).state;
  assert.equal(mobOf(other, 'A').declared[0].attack, -1);
  assert.equal(mobOf(other, 'A').actionsLeft, 0, 'another action spends 1 too');
});

test('M1-AC5 mobDeclare refuses unknown targets and attacks, a down mob, no actions left and bad fields', () => {
  const st = start(party());
  const d = (f) => fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '', ...f });
  refuse(st, d({ targets: ['cnobody'] }), 'invalid');
  refuse(st, d({ targets: [DANA, '__proto__'] }), 'invalid');
  refuse(st, d({ targets: Array.from({ length: 13 }, () => DANA) }), 'invalid');
  refuse(st, d({ targets: DANA }), 'invalid');
  refuse(st, d({ attack: 2 }), 'invalid');
  refuse(st, d({ attack: -2 }), 'invalid');
  refuse(st, d({ attack: 0.5 }), 'invalid');
  refuse(st, d({ attack: '0' }), 'invalid');
  refuse(st, d({ note: 'x'.repeat(121) }), 'invalid');
  refuse(st, d({ letter: 'Z' }), 'not_found');
  refuse(party(), d({}), 'invalid');
  const spent = apply(st, d({})).state;
  refuse(spent, d({}), 'invalid');
  const down = apply(st, fop('mobDamage', { letter: 'A', amount: 999, [DT]: '' })).state;
  refuse(down, d({}), 'invalid');
  apply(st, d({ note: 'x'.repeat(120), targets: [] }));
});

test('M1-AC5 Clean Up clears the declarations and the mob can declare again', () => {
  let st = start(party());
  st = apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' })).state;
  st = stepTo(st, 5);
  assert.deepEqual(mobOf(st, 'A').declared, []);
  st = step(st);
  apply(st, fop('mobDeclare', { letter: 'A', attack: 1, targets: [REX], note: '' }));
});

/** A fight at Floor 2 with Test Mob A having declared Slam (1d6+3) and B Spark (2d4); Cog Hound C Howl ("3"). */
function declared() {
  let st = start(party(), {
    floor: 2,
    entries: [
      { monster: clone(TEST_MOB), count: 2 },
      { monster: clone(COG_HOUND), count: 1 },
    ],
  });
  st = apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' })).state;
  st = apply(st, fop('mobDeclare', { letter: 'B', attack: 1, targets: [DANA, MARCUS], note: '' })).state;
  st = apply(st, fop('mobDeclare', { letter: 'C', attack: 1, targets: [SAM], note: '' })).state;
  return apply(st, fop('mobDeclare', { letter: 'C', attack: -1, targets: [], note: 'sniffs' })).state;
}

test('M1-AC5 mobRoll rolls the declared damage from ctx.rng and adds the bonus (R5)', () => {
  const st = declared();
  const lo = apply(st, fop('mobRoll', { letter: 'A', index: 0 }), { rng: MIN_RNG });
  assert.deepEqual(pick(lo.result, ['dice', 'bonus', 'total', 'typed']), {
    dice: [1],
    bonus: 3,
    total: 4,
    typed: false,
  });
  assert.deepEqual(mobOf(lo.state, 'A').declared[0].rolled, { dice: [1], bonus: 3, total: 4, typed: false });
  assert.equal(lastLog(lo.state).kind, 'roll');
  assert.deepEqual(lo.changed, [], 'rolling mob damage changes no crawler');
  const hi = apply(st, fop('mobRoll', { letter: 'B', index: 0 }), { rng: MAX_RNG });
  assert.deepEqual(pick(hi.result, ['dice', 'bonus', 'total']), { dice: [4, 4], bonus: 0, total: 8 });
  const flat = apply(st, fop('mobRoll', { letter: 'C', index: 0 }), {
    rng: () => assert.fail('a bare damage number rolls no dice'),
  });
  assert.deepEqual(pick(flat.result, ['dice', 'bonus', 'total']), { dice: [], bonus: 3, total: 3 });
});

test('M1-AC5 mobRoll: the same seed gives the same dice; dice in range; never Math.random', () => {
  const st = declared();
  const real = Math.random;
  Math.random = () => assert.fail('mobRoll must use ctx.rng, never Math.random');
  try {
    for (const seed of [1, 7, 42, 2026]) {
      const a = apply(st, fop('mobRoll', { letter: 'B', index: 0 }), { rng: mulberry32(seed) });
      const b = apply(st, fop('mobRoll', { letter: 'B', index: 0 }), { rng: mulberry32(seed) });
      assert.deepEqual(a.result, b.result);
      assert.deepEqual(a.state.fight, b.state.fight);
      assert.equal(a.result.dice.length, 2);
      for (const d of a.result.dice) assert.ok(Number.isInteger(d) && d >= 1 && d <= 4);
      assert.equal(a.result.total, a.result.dice[0] + a.result.dice[1]);
    }
    const direct = (seed) =>
      C().apply(clone(st.fight), fop('mobRoll', { letter: 'A', index: 0 }), cctx({ rng: mulberry32(seed) }));
    assert.deepEqual(direct(9).result, direct(9).result);
  } finally {
    Math.random = real;
  }
});

test('M1-AC5 mobRoll takes typed dice in range (one per die) and refuses others', () => {
  const st = declared();
  const t = apply(st, fop('mobRoll', { letter: 'A', index: 0, typed: [5] }), {
    rng: () => assert.fail('typed: no rng'),
  });
  assert.deepEqual(pick(t.result, ['dice', 'bonus', 'total', 'typed']), { dice: [5], bonus: 3, total: 8, typed: true });
  assert.deepEqual(mobOf(t.state, 'A').declared[0].rolled, { dice: [5], bonus: 3, total: 8, typed: true });
  const two = apply(st, fop('mobRoll', { letter: 'B', index: 0, typed: [1, 4] }));
  assert.equal(two.result.total, 5);
  for (const typed of [[7], [0], [-1], [1.5], ['3'], [], [2, 2], 'x'])
    refuse(st, fop('mobRoll', { letter: 'A', index: 0, typed }), 'invalid');
  refuse(st, fop('mobRoll', { letter: 'B', index: 0, typed: [4] }), 'invalid');
  refuse(st, fop('mobRoll', { letter: 'B', index: 0, typed: [4, 5] }), 'invalid');
});

test('M1-AC5 mobRoll refuses a declaration with no damage (−1), an unknown index, no fight, an unknown mob', () => {
  const st = declared();
  refuse(st, fop('mobRoll', { letter: 'C', index: 1 }), 'invalid');
  refuse(st, fop('mobRoll', { letter: 'A', index: 1 }), 'invalid');
  refuse(st, fop('mobRoll', { letter: 'A', index: -1 }), 'invalid');
  refuse(st, fop('mobRoll', { letter: 'A', index: '0' }), 'invalid');
  refuse(st, fop('mobRoll', { letter: 'Q', index: 0 }), 'not_found');
  refuse(party(), fop('mobRoll', { letter: 'A', index: 0 }), 'invalid');
});

// ================================================================ AC6: fightUndo and fightEnd
test('M1-AC6 fightUndo restores the fight as before each kind of fight op (R2)', () => {
  let st = declared();
  const hit = danaHit(st);
  st = hit.state;
  const ops = [
    fop('mobDamage', { letter: 'A', amount: 9, [DT]: 'Holy' }),
    fop('mobDamage', { letter: 'A', cid: DANA, logId: hit.dmgId, [DT]: '' }),
    fop('mobDamage', { letter: 'C', amount: 999, [DT]: '' }),
    fop('mobHeal', { letter: 'A', slots: 1 }),
    fop('mobEdit', { letter: 'B', field: 'evade', value: 3 }),
    fop('mobDeclare', { letter: 'C', attack: 0, targets: [REX], note: '' }),
    fop('mobRoll', { letter: 'A', index: 0 }),
    fop('mobAdd', { monster: clone(BRASS_DRONE), count: 2 }),
    fop('fightStep', { to: 'next' }),
  ];
  for (const op of ops) {
    const after = apply(st, op, { rng: mulberry32(3) }).state;
    assert.notDeepEqual(sansLog(after.fight), sansLog(st.fight), `${op.type} changed the fight`);
    assert.equal(after.fight.undo.length, st.fight.undo.length + 1, `${op.type} pushes one undo step`);
    const back = apply(after, fop('fightUndo'));
    assert.deepEqual(sansLog(back.state.fight), sansLog(st.fight), `fightUndo after ${op.type}`);
    assert.deepEqual(back.changed, [], 'fightUndo changes no crawler');
    assert.deepEqual(back.state.crawlers, after.crawlers);
    // R2: the `undo` entry is in the op's log; fight.log may hold it or be restored as it was
    const direct = C().apply(clone(after.fight), fop('fightUndo'), cctx());
    assert.ok(
      direct.log.some((e) => e.kind === 'undo'),
      'fightUndo logs an undo entry',
    );
  }
  // the damage entry can be applied again after undoing its use
  const used = apply(st, fop('mobDamage', { letter: 'A', cid: DANA, logId: hit.dmgId, [DT]: '' })).state;
  const undone = apply(used, fop('fightUndo')).state;
  assert.ok(!undone.fight.applied.includes(hit.dmgId));
  apply(undone, fop('mobDamage', { letter: 'B', cid: DANA, logId: hit.dmgId, [DT]: '' }));
});

test('M1-AC6 fightUndo walks back exactly through 20 steps and refuses a 21st', () => {
  let st = start(party());
  const snaps = [];
  for (let i = 1; i <= 20; i++) {
    snaps.push(sansLog(st.fight));
    st = apply(st, fop('mobEdit', { letter: 'A', field: 'note', value: `n${i}` })).state;
  }
  assert.equal(st.fight.undo.length, 20);
  for (let i = 0; i < 20; i++) {
    st = apply(st, fop('fightUndo')).state;
    assert.deepEqual(sansLog(st.fight), snaps[snaps.length - 1 - i], `undo ${i + 1}`);
  }
  assert.equal(mobOf(st, 'A').note, '');
  refuse(st, fop('fightUndo'), 'invalid');
});

test('M1-AC6 the undo stack keeps the last 20 steps: past 20 ops, 20 undos then a refusal', () => {
  let st = start(party());
  const snaps = [];
  for (let i = 1; i <= 25; i++) {
    snaps.push(sansLog(st.fight, ['undo']));
    st = apply(st, fop('mobEdit', { letter: 'A', field: 'note', value: `n${i}` })).state;
    assert.ok(st.fight.undo.length <= LIMITS.undo);
  }
  assert.equal(st.fight.undo.length, 20);
  for (let i = 0; i < 20; i++) {
    st = apply(st, fop('fightUndo')).state;
    assert.deepEqual(sansLog(st.fight, ['undo']), snaps[snaps.length - 1 - i], `undo ${i + 1}`);
  }
  assert.equal(mobOf(st, 'A').note, 'n5');
  refuse(st, fop('fightUndo'), 'invalid');
});

test('M1-AC6 fightUndo refuses with no fight and with an empty stack; fightStart is not undoable', () => {
  refuse(party(), fop('fightUndo'), 'invalid');
  const st = start(party());
  refuse(st, fop('fightUndo'), 'invalid');
  // an undo is not itself undone by the next undo
  let s = apply(st, fop('mobEdit', { letter: 'A', field: 'evade', value: 1 })).state;
  s = apply(s, fop('mobEdit', { letter: 'A', field: 'evade', value: 2 })).state;
  s = apply(s, fop('fightUndo')).state;
  s = apply(s, fop('fightUndo')).state;
  assert.equal(mobOf(s, 'A').evade, mobOf(st, 'A').evade);
  refuse(s, fop('fightUndo'), 'invalid');
});

test('M1-AC6 fightEnd clears the fight, turns combat off for every crawler and lists the defeated mobs', () => {
  let st = start(party(), {
    entries: [
      { monster: clone(TEST_MOB), count: 2 },
      { monster: clone(COG_HOUND), count: 1 },
    ],
  });
  st = apply(st, fop('mobDamage', { letter: 'B', amount: 999, [DT]: '' })).state;
  st = apply(st, fop('mobDamage', { letter: 'C', amount: 999, [DT]: '' })).state;
  st = stepTo(st, 2, 3);
  const before = clone(st);
  const out = apply(st, fop('fightEnd'));
  assert.equal(out.state.fight, null);
  assert.deepEqual(out.result.defeated, [
    { letter: 'B', name: 'Test Mob', kind: 'mob', level: 2, loot: 'A bent cog' },
    { letter: 'C', name: 'Cog Hound', kind: 'boss', level: 6, loot: 'A brass collar' },
  ]);
  assert.equal(out.result.rounds, 3, 'R7');
  assert.deepEqual([...out.changed].sort(), [...ALL].sort());
  for (const cid of ALL) {
    assert.equal(rec(out.state, cid).state.inCombat, false);
    assert.equal(find(out.state, cid).ver, out.state.version);
    const u = undos(out.state, cid);
    assert.equal(u.length, undos(before, cid).length + 1);
    assert.equal(u[u.length - 1].label, 'Combat off');
  }
  refuse(out.state, fop('fightEnd'), 'invalid');
  refuse(out.state, fop('fightStep', { to: 'next' }), 'invalid');
  apply(out.state, startOp());
});

test('M1-AC6 DCCCombat.apply fightEnd: fight null, combatOff for every crawler, an end log entry', () => {
  const ctx = cctx({ crawlerIds: [MARCUS, DANA], partySize: 2 });
  const f = C().apply(null, startOp(), ctx).fight;
  const out = C().apply(deepFreeze(f), fop('fightEnd'), ctx);
  assert.equal(out.fight, null);
  assert.deepEqual(out.crawlers, [
    { cid: MARCUS, action: 'combatOff' },
    { cid: DANA, action: 'combatOff' },
  ]);
  assert.deepEqual(out.result.defeated, []);
  assert.equal(out.result.rounds, 1);
  assert.ok(out.log.some((e) => e.kind === 'end'));
  capply(null, fop('fightEnd'), ctx, 'invalid');
});

// ================================================================ AC7: GM only, refusals, versions
function fightOpsFor(st) {
  return [
    startOp(),
    fop('fightStep', { to: 'next' }),
    fop('fightEnd'),
    fop('fightUndo'),
    fop('mobAdd', { monster: clone(TEST_MOB), count: 1 }),
    fop('mobDamage', { letter: 'A', amount: 4, [DT]: '' }),
    fop('mobHeal', { letter: 'A', slots: 1 }),
    fop('mobEdit', { letter: 'A', field: 'evade', value: 5 }),
    fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' }),
    fop('mobRoll', { letter: 'A', index: 0 }),
  ];
}

test('M1-AC7 every fight op from a player is refused forbidden and changes nothing', () => {
  const none = party();
  refuse(none, startOp(), 'forbidden', { actor: PLAYER });
  let st = start(party());
  st = apply(st, fop('mobDeclare', { letter: 'B', attack: 0, targets: [DANA], note: '' })).state;
  st = apply(st, fop('mobEdit', { letter: 'A', field: 'note', value: 'x' })).state;
  const ops = fightOpsFor(st);
  assert.deepEqual(
    ops.map((o) => o.type),
    FIGHT_OPS,
  );
  for (const op of ops.slice(1)) refuse(st, op, 'forbidden', { actor: PLAYER });
  refuse(st, fop('mobRoll', { letter: 'B', index: 0 }), 'forbidden', { actor: { ...PLAYER, role: 'guest' } });
});

test('M1-AC7 version rises by exactly 1 per applied fight op, whatever the crawler effects', () => {
  let st = party();
  const v0 = st.version;
  st = start(st);
  st = apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' })).state;
  st = apply(st, fop('mobRoll', { letter: 'A', index: 0 })).state;
  st = stepTo(st, 5);
  st = apply(st, fop('fightEnd')).state;
  // start, declare, roll, 4 steps, end
  assert.equal(st.version, v0 + 8);
});

test('M1-AC7 crawler ops still work in a fight and on a state with no `fight` key; fight ops treat it as null', () => {
  const legacy = party();
  delete legacy.fight;
  const r = apply(legacy, cop(legacy, 'heal', DANA, { slots: 1 }));
  assert.ok(!r.state.fight, 'a crawler op leaves the fight absent or null');
  refuse(legacy, fop('fightStep', { to: 'next' }), 'invalid');
  const st = apply(legacy, startOp()).state;
  assert.equal(st.fight.mobs.length, 2);
  const d = apply(st, cop(st, 'damage', DANA, { amount: 4, mode: 'normal' }));
  assert.deepEqual(d.state.fight, st.fight, 'a crawler op leaves the fight as it is');
  // mob damage reaches a crawler through the existing crawler ops (evadeResult / damage)
  const e = apply(st, cop(st, 'evadeResult', DANA, { degree: 'fail', amount: 8, mode: 'normal', area: false }));
  assert.ok(rec(e.state, DANA).state.slotsLost > rec(st, DANA).state.slotsLost);
});

test('M1-AC7 fight ops with a malformed shape are refused invalid and change nothing', () => {
  const st = start(party());
  refuse(st, fop('fightStart'), 'invalid');
  refuse(st, fop('mobHeal', { slots: 1 }), ['invalid', 'not_found']);
  refuse(st, fop('mobEdit', { letter: 'A' }), 'invalid');
  refuse(st, fop('mobDeclare', { letter: 'A' }), 'invalid');
  refuse(st, fop('mobRoll', { letter: 'A' }), 'invalid');
});

// ================================================================ AC8: playerView and band
test('M1-AC8 band: full, high (more than half), low (half to 1 slot), down (none)', () => {
  const band = C().band;
  const m = (slots, slotsLost) => deepFreeze({ ...C().newMob(valid(TEST_MOB), 1, 0, 4), slots, slotsLost });
  assert.equal(band(m(10, 0)), 'full');
  assert.equal(band(m(10, 1)), 'high');
  assert.equal(band(m(10, 4)), 'high');
  assert.equal(band(m(10, 5)), 'low', 'exactly half is low');
  assert.equal(band(m(10, 9)), 'low', 'one slot is low');
  assert.equal(band(m(10, 10)), 'down');
  assert.equal(band(m(3, 1)), 'high');
  assert.equal(band(m(3, 2)), 'low');
  assert.equal(band(m(2, 1)), 'low');
  assert.equal(band(m(1, 0)), 'full');
  assert.equal(band(m(1, 1)), 'down');
});

function busyFight() {
  let st = declared();
  const hit = danaHit(st);
  st = hit.state;
  st = apply(st, fop('mobDamage', { letter: 'A', cid: DANA, logId: hit.dmgId, [DT]: '' })).state;
  st = apply(st, fop('mobDamage', { letter: 'B', amount: 12, [DT]: 'Holy' })).state; // 12 − 3 = 9 × 2 = 18 → 9: 1 left
  st = apply(st, fop('mobRoll', { letter: 'A', index: 0 }), { rng: MIN_RNG }).state;
  st = apply(st, fop('mobEdit', { letter: 'A', field: 'note', value: 'secret plan' })).state;
  return st;
}

test('M1-AC8 playerView never carries hidden keys (walked) nor any damage dice text', () => {
  const st = busyFight();
  const f = deepFreeze(clone(st.fight));
  const v = C().playerView(f);
  assert.ok(v && typeof v === 'object');
  const bad = [];
  walkKeys(v, (k, at) => {
    if (HIDDEN_KEYS.includes(k)) bad.push(at);
  });
  assert.deepEqual(bad, [], 'hidden keys in the player view');
  const text = JSON.stringify(v);
  for (const dice of ['1d6+3', '2d4', '1d8+4', 'secret plan', 'A bent cog', 'It hums'])
    assert.ok(!text.includes(dice), `"${dice}" leaked`);
  assert.equal(C().playerView(null), null);
});

test('M1-AC8 playerView gives round, step and per mob letter, name, size name, band and declared actions (R8)', () => {
  const st = busyFight();
  const v = C().playerView(st.fight);
  assert.equal(v.round, st.fight.round);
  assert.equal(v.step, st.fight.step);
  assert.ok(Array.isArray(v.mobs) && v.mobs.length === st.fight.mobs.length);
  st.fight.mobs.forEach((m, i) => {
    const pv = v.mobs[i];
    const vals = Object.values(pv);
    assert.ok(vals.includes(m.letter), `${m.letter}: letter`);
    assert.ok(vals.includes(m.name), `${m.letter}: name`);
    assert.ok(vals.includes(m.sizeName), `${m.letter}: size name`);
    assert.ok(vals.includes(C().band(m)), `${m.letter}: band ${C().band(m)}`);
  });
  assert.ok(Object.values(v.mobs[1]).includes('low'), 'B has 1 slot of 10 left');
  assert.ok(Object.values(v.mobs[2]).includes('full'));
  const b = JSON.stringify(v.mobs[1]);
  for (const s of ['Spark', 'Shock', 'cone', DANA, MARCUS]) assert.ok(b.includes(s), `B's declared action shows ${s}`);
  assert.ok(/\b9\b/.test(b), "B's declared action shows its Evade number (9)");
  assert.ok(JSON.stringify(v.mobs[0]).includes('Slam') && /\b14\b/.test(JSON.stringify(v.mobs[0])));
});

test('M1-AC8 playerView of a downed mob gives band down', () => {
  const st = apply(start(party()), fop('mobDamage', { letter: 'A', amount: 999, [DT]: '' })).state;
  assert.ok(Object.values(C().playerView(st.fight).mobs[0]).includes('down'));
});

// ================================================================ fight log (every applied fight op logs)
test('M1-AC2 M1-AC4 fight log entries: id, t, round, step, text, kind, at most 100 kept (R9)', () => {
  let st = start(party());
  for (let i = 0; i < 110; i++) st = apply(st, fop('mobEdit', { letter: 'A', field: 'evade', value: i % 50 })).state;
  const log = st.fight.log;
  assert.equal(log.length, LIMITS.log, 'oldest dropped');
  assert.ok(!log.some((e) => e.kind === 'start'), 'the start entry was the oldest');
  for (const e of log) {
    assert.ok(typeof e.id === 'string' && e.id.startsWith('k' + NOW36 + '-'), `id ${e.id}`);
    assert.equal(e.t, NOW);
    assert.ok(Number.isInteger(e.round) && Number.isInteger(e.step));
    assert.equal(typeof e.text, 'string');
    assert.ok(e.text.length > 0);
    assert.ok(LOG_KINDS.includes(e.kind), e.kind);
  }
});

test('M1-AC4 applied keeps at most 200 log ids, oldest dropped', () => {
  let st = start(party());
  const ids = [];
  for (let i = 0; i < 203; i++) {
    const hit = danaHit(st);
    ids.push(hit.dmgId);
    st = apply(hit.state, fop('mobDamage', { letter: 'A', cid: DANA, logId: hit.dmgId, [DT]: 'Poison' })).state;
  }
  assert.equal(st.fight.applied.length, LIMITS.applied);
  assert.deepEqual(st.fight.applied, ids.slice(-200));
  assert.equal(mobOf(st, 'A').slotsLost, 0, 'immune: no slots');
});

// ================================================================ Workstream Q, Q1-AC4: descriptions stay with the GM
// Written from docs/SPEC.md "Workstream Q" before the code. Invented text; a marker word makes a leak easy to find.
const Q_DESC = 'Zentrovar marker: rattles when it walks.\nHides in the vents.';
const Q_MARK = 'Zentrovar';
const described = (m, d = Q_DESC) => ({ ...clone(m), description: d });

test('Q1-AC4 newMob copies the monster description onto the mob (GM state), at any Floor and index', () => {
  for (const floor of [1, 3]) {
    const m = valid(described(TEST_MOB));
    const before = clone(m);
    const mob = C().newMob(m, floor, 2, 4);
    assert.equal(mob.description, Q_DESC, `Floor ${floor}`);
    assert.equal(mob.description, L.atFloor(m, floor).description);
    assert.deepEqual(m, before, 'newMob never changes the monster');
  }
  assert.equal(C().newMob(valid(TEST_MOB), 1, 0, 4).description, '', 'no description: ""');
});

test('Q1-AC4 fightStart and mobAdd mobs carry the description in the fight state', () => {
  let st = start(party(), {
    entries: [
      { monster: described(TEST_MOB), count: 2 },
      { monster: clone(BRASS_DRONE), count: 1 },
    ],
  });
  assert.deepEqual(
    st.fight.mobs.map((m) => m.description),
    [Q_DESC, Q_DESC, ''],
  );
  st = apply(st, fop('mobAdd', { monster: described(COG_HOUND, 'Loud.\nVery loud.'), count: 1 })).state;
  assert.equal(mobOf(st, 'D').description, 'Loud.\nVery loud.');
});

test('Q1-AC4 playerView has no description key at any level and no description text', () => {
  let st = start(party(), {
    entries: [
      { monster: described(TEST_MOB), count: 2 },
      { monster: described(COG_HOUND, `${Q_MARK} boss lore <img src=x onerror=alert(1)>`), count: 1 },
    ],
  });
  st = apply(st, fop('mobDeclare', { letter: 'A', attack: 0, targets: [DANA], note: '' })).state;
  st = apply(st, fop('mobDamage', { letter: 'B', amount: 999, [DT]: '' })).state;
  assert.ok(st.fight.mobs.every((m) => typeof m.description === 'string' && m.description.includes(Q_MARK)));
  const v = C().playerView(deepFreeze(clone(st.fight)));
  assert.ok(v && Array.isArray(v.mobs) && v.mobs.length === 3);
  const keys = [];
  walkKeys(v, (k, at) => {
    if (k === 'description') keys.push(at);
  });
  assert.deepEqual(keys, [], 'no description key in the player view');
  const text = JSON.stringify(v);
  for (const s of [Q_MARK, 'rattles when it walks', 'Hides in the vents', 'boss lore', 'onerror'])
    assert.ok(!text.includes(s), `"${s}" leaked into the player view`);
});
