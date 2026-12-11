// SPEC workstream P, "P coverage and tests": the property test over random op sequences (F2-AC7) with the new ops
// (effectAdd, effectRemove, cleanUp, popAward, popLoss, roll with show, degree with pick) mixed among the stage 1 ops.
// For every step: a refusal is a rejected code and leaves the state unchanged; applyOp never mutates its input; a
// stale op never applies; and every record keeps slots 0..10, mana 0..max, Popularity >= 0, a debuff list that
// passes DCCEffects.clean(list, true), a pop record that passes DCCEffects.cleanPop(pop, true), and passes
// DCCPlay.sanitize strictly. popAward / popLoss by a player never apply. The same seed gives the same result.
// Reading: a record with no `effects` / `pop` field reads as empty.
// Run: node --test tests/unit/p-property.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
function load(path) {
  try {
    return { mod: require(path), error: null };
  } catch (e) {
    return { mod: null, error: e };
  }
}
const ACT = load('../../src/rules/actions.js');
const EFF = load('../../src/rules/effects.js');
const A = () => {
  if (ACT.error) throw new Error(`cannot load src/rules/actions.js: ${ACT.error.message}`);
  return ACT.mod;
};
const E = () => {
  if (EFF.error) throw new Error(`cannot load src/rules/effects.js: ${EFF.error.message}`);
  return EFF.mod;
};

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
];
const NOW_MS = Date.UTC(2026, 11, 11, 21, 0, 0);
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const clone = (o) => JSON.parse(JSON.stringify(o));
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EFFECTS = [
  'bleed',
  'burned',
  'drowning',
  'enraged',
  'fatigued',
  'held',
  'injMinor',
  'injMajor',
  'injLongMinor',
  'injLongMajor',
  'muted',
  'poisoned',
  'paralyzed',
  'queasy',
  'sepsis',
  'shitfaced',
  'shocked',
  'sore',
  'staggered',
  'stifflegs',
  'stunned',
  'takedown',
  'terrified',
  'taint',
  'woozy',
  'custom',
  'nope',
];
const AWARD_IDS = ['weapon', 'charisma', 'entertaining', 'event', 'nope'];
const LOSS_IDS = ['plainWeapon', 'lowCharisma', 'boring', 'earlyStairs', 'grinding', 'nope'];
const DEGREES = ['crit', 'amazing', 'success', 'near', 'fail', 'major', 'critfail'];
const PICKS = ['self', 'party', 'two', 'one', undefined, undefined];
// Weighted toward the new ops; the stage 1 ops that interact with debuffs are mixed in
const TYPES = [
  ...Array(4).fill('effectAdd'),
  'effectRemove',
  ...Array(3).fill('cleanUp'),
  'popAward',
  'popLoss',
  ...Array(3).fill('roll'),
  ...Array(3).fill('degree'),
  'reroll',
  'damage',
  'heal',
  'rest',
  'round',
  'edit',
  'undo',
  'claim',
  'release',
];

let seq = 0;
function randomOp(rand, st) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const type = pick(TYPES);
  const c = pick(st.crawlers);
  const cid = rand() > 0.03 ? c.rec.id : 'cnobody';
  const L = (st.logs && st.logs[cid]) || [];
  const logId = L.length && rand() > 0.05 ? pick(L).id : 'no-such-entry';
  const opId = `prop-${++seq}-t`;
  if (type === 'claim' || type === 'release') return { op: { opId, type, cid }, stale: false };
  let f = {};
  switch (type) {
    case 'effectAdd': {
      f.effect = pick(EFFECTS);
      if (rand() < 0.3) f.rounds = int(0, 100);
      if (f.effect === 'custom' || rand() < 0.05) f.text = rand() < 0.1 ? 'x'.repeat(41) : 'Note ' + int(0, 9);
      break;
    }
    case 'effectRemove':
      f.index = int(-1, 4);
      break;
    case 'popAward':
      f.reason = pick(AWARD_IDS);
      if (rand() < 0.2) f.note = rand() < 0.2 ? 'n'.repeat(61) : 'nice';
      break;
    case 'popLoss':
      f.reasons = Array.from({ length: int(0, 3) }, () => pick(LOSS_IDS));
      break;
    case 'roll': {
      const kind = pick(['skill', 'stat', 'stat', 'attack', 'evade', 'spell']);
      const name =
        kind === 'stat' ? pick(['STR', 'CHA', 'DEX']) : kind === 'evade' ? 'Evade' : pick(c.rec.skills.map((k) => k.n));
      f = { kind, name, untrained: false, adv: rand() < 0.2, dis: rand() < 0.2, mod: int(-2, 2), target: null };
      if (rand() < 0.5) f.show = rand() < 0.9;
      if (rand() < 0.3) f.target = int(5, 25);
      break;
    }
    case 'degree':
      f = { logId, degree: pick(DEGREES) };
      if (rand() < 0.7) {
        const p = pick(PICKS);
        if (p) f.pick = p;
      }
      break;
    case 'reroll':
      f = { logId };
      break;
    case 'damage':
      f = { amount: int(0, 20), mode: 'normal' };
      break;
    case 'heal':
      f = { slots: int(1, 4) };
      break;
    case 'rest':
      f = { kind: pick(['hour', 'short', 'long', 'day']) };
      break;
    case 'round':
      f = { action: pick(['combatOn', 'combatOff', 'newRound', 'extraAction']) };
      break;
    case 'edit':
      f = pick([
        { field: 'floor', value: int(1, 3) },
        { field: 'popularity', value: int(0, 4) },
        { field: 'slotsLost', value: int(7, 10) },
        { field: 'statEnh:CHA', value: pick([2, 5, 10, 12]) },
      ]);
      break;
  }
  const v = cid === 'cnobody' ? 0 : c.ver;
  const stale = cid !== 'cnobody' && rand() < 0.1;
  return { op: { opId, type, cid, base: stale ? v + pick([-1, 1, 2]) : v, ...f }, stale };
}

function randomActor(rand, st) {
  if (rand() < 0.75) return GM;
  const seat = rand() < 0.5 ? 'seat-p1' : 'seat-p2';
  return { role: 'player', seat, label: seat };
}

function checkInvariants(st, prev, op, actor, label) {
  for (const c of st.crawlers) {
    const s = c.rec.state;
    assert.ok(s.slotsLost >= 0 && s.slotsLost <= 10, `${label}: slots lost ${s.slotsLost}`);
    assert.ok(s.mana >= 0 && s.mana <= c.rec.stats.INT.enh, `${label}: mana ${s.mana}`);
    assert.ok(Number.isInteger(s.popularity) && s.popularity >= 0, `${label}: Popularity ${s.popularity} >= 0`);
    assert.doesNotThrow(() => E().clean(s.effects || [], true), `${label}: the debuff list passes clean strictly`);
    assert.ok((s.effects || []).length <= 30, `${label}: at most 30 debuffs`);
    assert.doesNotThrow(() => E().cleanPop(s.pop || {}, true), `${label}: pop passes cleanPop strictly`);
    assert.doesNotThrow(() => P.sanitize(c.rec), `${label}: record passes DCCPlay.sanitize strictly`);
    assert.ok(((st.logs && st.logs[c.rec.id]) || []).length <= 50, `${label}: at most 50 log entries`);
    const old = prev.crawlers.find((x) => x.rec.id === c.rec.id);
    if (old && actor.role !== 'gm' && (op.type === 'popAward' || op.type === 'popLoss'))
      assert.deepEqual(c.rec, old.rec, `${label}: a player's ${op.type} never applies`);
  }
}

function runSequence(seed, steps) {
  const rand = mulberry32(seed);
  const dice = mulberry32(seed ^ 0x5eed);
  const recs = S.codes().map((code, i) => P.fromCode(code, { now: NOW_MS, id: 'cp' + i }));
  let st = A().newState(recs, NOW_MS);
  const trace = [];
  for (let i = 0; i < steps; i++) {
    const { op, stale } = randomOp(rand, st);
    const actor = randomActor(rand, st);
    const label = `seed ${seed} step ${i} ${op.type}`;
    const before = clone(st);
    let out = null,
      code = null;
    try {
      out = A().applyOp(st, op, { rng: dice, now: () => NOW_MS + i * 1000, actor });
    } catch (e) {
      code = e && e.message;
      assert.ok(e instanceof Error, `${label}: a refusal is an Error`);
      assert.ok(REJECTED.includes(code), `${label}: refusal "${code}" is a rejected code (${e && e.stack})`);
    }
    assert.deepEqual(st, before, `${label}: applyOp never mutates its input`);
    if (stale) assert.ok(code !== null, `${label}: a stale op must be refused`);
    if (out) {
      assert.equal(out.state.version, st.version + 1, `${label}: version rises by 1`);
      checkInvariants(out.state, st, op, actor, label);
      st = out.state;
    }
    trace.push(op.type + ':' + (code || 'ok'));
  }
  return { trace, state: st };
}

const SEEDS = [20261211, 11, 31337];
const STEPS = 300;
for (const seed of SEEDS) {
  test(`F2-AC7 P property, seed ${seed}: the new ops keep every invariant; refusals change nothing`, () => {
    const { trace } = runSequence(seed, STEPS);
    const applied = (t) => trace.filter((x) => x === t + ':ok').length;
    assert.ok(applied('effectAdd') > 0, 'some effectAdd applied');
    assert.ok(applied('cleanUp') > 0, 'some cleanUp applied');
    assert.ok(
      trace.some((x) => x.endsWith(':stale')),
      'stale ops were exercised',
    );
    assert.ok(
      trace.some((x) => x.endsWith(':invalid')),
      'invalid ops were exercised',
    );
  });
}

test('F2-AC7 F2-AC1 P property: the same seed gives the same trace and state', () => {
  const a = runSequence(4242, 200);
  const b = runSequence(4242, 200);
  assert.deepEqual(a.trace, b.trace);
  assert.deepEqual(a.state, b.state);
});
