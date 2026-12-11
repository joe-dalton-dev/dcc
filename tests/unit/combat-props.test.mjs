// SPEC workstream M, slice M1, AC10: property test. Over random seeded sequences of fight ops and crawler ops,
// applied through DCCActions.applyOp: slotsLost stays 0..slots, actionsLeft 0..actions, applied / log / undo stay
// within their caps, version only rises (by 1 per applied op, unchanged on a refusal), a refusal leaves the state
// unchanged and uses a known code, and the same seed gives the same state. Dice and op choices come from mulberry32.
// Monsters are invented ("Test Mob", "Brass Drone", "Cog Hound").
// Readings: as combat.test.mjs (ctx.now a function; refusal codes from the F2 `rejected` list). The op table lets the
// GM set a mob's actionsLeft up to 99 (mobEdit), which AC10's "actionsLeft 0..actions" would not hold for, so the
// random mobEdit of actionsLeft stays within 0..1 (every mob has at least 1 action).
// Run: node --test tests/unit/combat-props.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  A,
  LIMITS,
  REJECTED,
  TEST_MOB,
  BRASS_DRONE,
  COG_HOUND,
  NOW,
  clone,
  mk,
  DANA,
  MARCUS,
  REX,
  ALL,
  GM,
  mulberry32,
  logs,
  DAMAGE_TYPE as DT,
} from '../support/combat-fixtures.mjs';

const SEEDS = [11, 2026, 90210];
const STEPS_PER_RUN = 250;
const MONSTERS = [TEST_MOB, BRASS_DRONE, COG_HOUND];
const TYPES = ['', 'Blunt', 'Cold', 'Holy', 'Poison', 'Acid'];
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'Z'];

function run(seed) {
  const rand = mulberry32(seed);
  const dice = mulberry32(seed ^ 0x5eed);
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pickOne = (a) => a[Math.floor(rand() * a.length)];
  const recs = [mk('dana'), mk('marcus'), mk('sam'), mk('rex', REX, (x) => (x.state.slotsLost = 8))];
  let st = A.newState(recs, NOW);
  const trace = [];
  let n = 0;

  function makeOp() {
    const f = st.fight;
    const letter = f && f.mobs.length && rand() < 0.9 ? pickOne(f.mobs).letter : pickOne(LETTERS);
    const cid = pickOne(ALL);
    const c = st.crawlers.find((x) => x.rec.id === cid);
    const crawler = (type, fields) => ({ type, cid, base: rand() < 0.95 ? c.ver : c.ver - 1, ...fields });
    const r = rand();
    if (!f || r < 0.04)
      return {
        type: 'fightStart',
        name: 'Prop Fight',
        floor: int(0, 3),
        surprise: pickOne(['none', 'mobs', 'crawlers', 'ambush']),
        entries: Array.from({ length: int(1, 3) }, () => ({ monster: clone(pickOne(MONSTERS)), count: int(0, 6) })),
      };
    if (r < 0.2) return { type: 'fightStep', to: 'next' };
    if (r < 0.23) return { type: 'fightEnd' };
    if (r < 0.3) return { type: 'fightUndo' };
    if (r < 0.33) return { type: 'mobAdd', monster: clone(pickOne(MONSTERS)), count: int(0, 4) };
    if (r < 0.45) {
      const dmg = logs(st, cid).filter((e) => e.kind === 'damage');
      if (dmg.length && rand() < 0.6)
        return { type: 'mobDamage', letter, cid, logId: pickOne(dmg).id, [DT]: pickOne(TYPES) };
      const op = { type: 'mobDamage', letter, amount: int(0, 30), [DT]: pickOne(TYPES) };
      if (rand() < 0.2) op.mode = pickOne(['normal', 'resist', 'vuln', 'immune', 'acid']);
      return op;
    }
    if (r < 0.5) return { type: 'mobHeal', letter, slots: int(0, 5) };
    if (r < 0.56) {
      const field = pickOne(['slotsLost', 'evade', 'dr', 'actionsLeft', 'note', 'down', 'bogus']);
      // actionsLeft stays within 0..1 here: the GM may set it up to 99 (op table), which AC10's 0..actions excludes
      const hi = field === 'actionsLeft' ? 1 : 12;
      const value = field === 'note' ? 'n' + int(0, 9) : field === 'down' ? rand() < 0.5 : int(-1, hi);
      return { type: 'mobEdit', letter, field, value };
    }
    if (r < 0.66)
      return {
        type: 'mobDeclare',
        letter,
        attack: int(-1, 2),
        targets: Array.from({ length: int(0, 2) }, () => (rand() < 0.95 ? pickOne(ALL) : 'cnobody')),
        note: '',
      };
    if (r < 0.72) {
      const op = { type: 'mobRoll', letter, index: int(0, 2) };
      if (rand() < 0.3) op.typed = Array.from({ length: int(0, 2) }, () => int(0, 9));
      return op;
    }
    // crawler ops
    if (r < 0.8) {
      const name = pickOne(['Warhammer', 'Warhammer', 'Survival']);
      return crawler('roll', {
        kind: name === 'Warhammer' ? 'attack' : 'skill',
        name,
        untrained: false,
        adv: false,
        dis: false,
        mod: 0,
        target: null,
      });
    }
    if (r < 0.88) {
      const d20 = logs(st, cid).filter((e) => e.kind === 'd20');
      return crawler('degree', {
        logId: d20.length ? d20[d20.length - 1].id : 'l-none',
        degree: pickOne(['success', 'amazing', 'fail', 'near']),
      });
    }
    if (r < 0.92) return crawler('damage', { amount: int(0, 12), mode: 'normal' });
    if (r < 0.95) return crawler('heal', { slots: int(1, 3) });
    if (r < 0.97) return crawler('dyingTick', {});
    return crawler('round', { action: pickOne(['combatOn', 'combatOff', 'newRound']) });
  }

  for (let i = 0; i < STEPS_PER_RUN; i++) {
    const op = { opId: `op-${seed}-${++n}`, ...makeOp() };
    const before = clone(st);
    try {
      const out = A.applyOp(st, op, { rng: dice, now: () => NOW, actor: GM });
      assert.deepEqual(st, before, `${op.type} mutated its input`);
      assert.equal(out.state.version, st.version + 1, `${op.type}: version + 1`);
      st = out.state;
      trace.push(op.type);
    } catch (e) {
      if (e && e.code === 'ERR_ASSERTION') throw e;
      assert.ok(e instanceof Error, `${op.type} threw a non-Error`);
      assert.ok(REJECTED.includes(e.message), `${op.type} ${JSON.stringify(op).slice(0, 200)} threw "${e.message}"`);
      assert.deepEqual(st, before, `a refused ${op.type} left the state changed`);
      trace.push(op.type + ':' + e.message);
    }
    invariants(st, op);
  }
  return { st, trace };
}

function invariants(st, op) {
  const f = st.fight;
  if (f === null || f === undefined) return;
  const at = `after ${op.type}`;
  assert.ok(f.mobs.length <= LIMITS.mobs, `${at}: mobs ≤ 40`);
  assert.ok(f.applied.length <= LIMITS.applied, `${at}: applied ≤ 200`);
  assert.ok(f.log.length <= LIMITS.log, `${at}: log ≤ 100`);
  assert.ok(f.undo.length <= LIMITS.undo, `${at}: undo ≤ 20`);
  assert.ok(Number.isInteger(f.round) && f.round >= 0 && f.round <= 999, `${at}: round`);
  assert.ok([1, 2, 3, 4, 5].includes(f.step), `${at}: step`);
  assert.equal(new Set(f.mobs.map((m) => m.letter)).size, f.mobs.length, `${at}: letters unique`);
  for (const m of f.mobs) {
    assert.ok(
      Number.isInteger(m.slotsLost) && m.slotsLost >= 0 && m.slotsLost <= m.slots,
      `${at}: ${m.letter} slotsLost`,
    );
    assert.ok(
      Number.isInteger(m.actionsLeft) && m.actionsLeft >= 0 && m.actionsLeft <= m.actions,
      `${at}: ${m.letter} actionsLeft ${m.actionsLeft} of ${m.actions}`,
    );
  }
  for (const u of f.undo) assert.ok(!('undo' in u) || u.undo.length === 0, 'undo steps hold the fight without undo');
}

for (const seed of SEEDS) {
  test(`M1-AC10 seed ${seed}: invariants hold over ${STEPS_PER_RUN} random fight and crawler ops`, () => {
    const { st, trace } = run(seed);
    assert.ok(trace.length === STEPS_PER_RUN);
    assert.ok(
      trace.some((t) => t === 'mobDamage') && trace.some((t) => t === 'fightStep'),
      'the run applied fight ops',
    );
    assert.ok(st.version > 0);
  });

  test(`M1-AC10 seed ${seed}: the same seed gives the same state`, () => {
    const a = run(seed);
    const b = run(seed);
    assert.deepEqual(a.trace, b.trace);
    assert.deepEqual(a.st, b.st);
  });
}

test('M1-AC10 version only rises across a run', () => {
  const rand = mulberry32(5);
  let st = A.newState([mk('dana'), mk('marcus')], NOW);
  let last = st.version;
  const ops = [
    {
      type: 'fightStart',
      name: 'Prop Fight',
      floor: 1,
      surprise: 'none',
      entries: [{ monster: clone(TEST_MOB), count: 2 }],
    },
    { type: 'mobDamage', letter: 'A', amount: 5, [DT]: '' },
    { type: 'fightUndo' },
    { type: 'fightUndo' },
    { type: 'fightStep', to: 'next' },
    { type: 'fightEnd' },
    { type: 'fightEnd' },
  ];
  ops.forEach((op, i) => {
    try {
      st = A.applyOp(st, { opId: `op-v-${i}`, ...op }, { rng: rand, now: () => NOW, actor: GM }).state;
    } catch (e) {
      assert.ok(REJECTED.includes(e.message));
    }
    assert.ok(st.version >= last);
    last = st.version;
  });
  assert.equal(st.version, 5, 'start, damage, undo, step, end applied; the second undo and end refused');
  assert.equal(st.fight, null);
  for (const cid of [DANA, MARCUS]) assert.equal(st.crawlers.find((c) => c.rec.id === cid).rec.state.inCombat, false);
});
