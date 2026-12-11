// SPEC workstream P ("Debuffs, roll feed and Popularity"): the reducer (DCCActions.applyOp) for the new and amended
// ops, and the record additions in DCCPlay (sanitize, DCT1 export, derive().standing). Written from docs/SPEC.md
// "## Workstream P" (Decisions, Interfaces, the op table, P1, P4, P5, "P coverage and tests") and the stage 1 /
// F2 contract the existing tests use (tests/unit/actions.test.mjs): applyOp(state, op, ctx) -> { state, changed,
// log, result } or throws Error(code); ctx = { rng, now, actor: { role, seat, label } }. Every test name starts
// with its requirement id.
//
// Readings where the spec is open (assertions on these are kept loose):
//   R1  The debuff list is `rec.state.effects` and Popularity's once-only record `rec.state.pop`; a record made
//       before workstream P (no such fields) reads as empty.
//   R2  A reminder debuff added by `effectAdd` is the stage 1 reminder with the catalogue name as its text
//       (`Fatigued`, `Minor Injury`, ...), its penalty, and `on: true`.
//   R3  A refusal for an index that names no entry (`effectRemove`) is `invalid` or `not_found`.
//   R4  Clean Up rolls every debuff die first (DCCEffects.tick), then the brink d20 for a hit that would take the
//       last slot. A brink success logs the hit with no slots lost; a failure leaves the debuff on.
//   R5  An `effect` entry's `dice` are the hit's rolls; its `slots` the slots it took (0 or absent when saved).
//   R6  A roll with forced Disadvantage lists the debuffs in `fx` (names); a roll with none has no `fx` or `fx: []`.
//   R7  The show check's `pop.party` is truthy for the party pick only; `pop.delta` is the roller's change.
//       The other crawlers' +1 is not tested for a `pop` log entry.
//   R8  An unmet need (CHA) or a once-only award or loss given again is refused `invalid`.
//   R9  Healing that heals 0 slots (already full, or stopped by The Taint) does not end Sepsis.
// Run: node --test tests/unit/p-actions.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';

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
const NOW_MS = Date.UTC(2026, 11, 11, 20, 0, 0);
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const P1 = { role: 'player', seat: 'seat-p1', label: 'Dana (sample)' };
const clone = (o) => JSON.parse(JSON.stringify(o));
const face = (f, sides) => (f - 0.5) / sides;
const constRng = (v) => () => v;
const faceRng = (f) => constRng(face(f, 20));
const HIGH = constRng(0.999999);
const LOW = constRng(0);
const queue = (values, rest = 0.5) => {
  let i = 0;
  return () => (i < values.length ? values[i++] : rest);
};

const CODES = S.codes(); // Dana, Marcus, Sam
// Dana: STR 6 +3, CON 4 +2 (slot value 2), CHA 2, mana 5, AI Favor 1, Floor 1; Warhammer (Attack), Survival, Heal.
const DANA = 'cdana',
  MARCUS = 'cmarcus',
  SAM = 'csam';
const mk = (i, id) => P.fromCode(CODES[i], { now: NOW_MS, id });
const party = () => A().newState([mk(0, DANA), mk(1, MARCUS), mk(2, SAM)], NOW_MS);

const find = (st, cid) => st.crawlers.find((c) => c.rec.id === cid);
const rec = (st, cid) => find(st, cid).rec;
const fx = (st, cid) => rec(st, cid).state.effects || [];
const fxIds = (st, cid) => fx(st, cid).map((e) => e.id);
const pop = (st, cid) => rec(st, cid).state.pop || { awards: [], losses: [] };
const logs = (st, cid) => (st.logs && st.logs[cid]) || [];
const undos = (st, cid) => (st.undo && st.undo[cid]) || [];
const popularity = (st, cid) => rec(st, cid).state.popularity;

let seq = 0;
function cop(st, type, cid, fields = {}, base) {
  const c = find(st, cid);
  return { opId: `p-op-${++seq}-t`, type, cid, base: base !== undefined ? base : c ? c.ver : 0, ...fields };
}
const ctxOf = (o = {}) => ({ rng: o.rng || constRng(0.5), now: () => NOW_MS, actor: o.actor || GM });

function apply(st, op, o = {}) {
  const before = clone(st);
  let out;
  try {
    out = A().applyOp(st, op, ctxOf(o));
  } catch (e) {
    assert.fail(`${op.type} ${JSON.stringify(op).slice(0, 200)} was refused (${e && e.message}) but should apply`);
  }
  assert.deepEqual(st, before, `applyOp(${op.type}) must never mutate its input`);
  assert.equal(out.state.version, st.version + 1, `${op.type} adds 1 to version`);
  for (const cid of out.changed) {
    const c = find(out.state, cid);
    if (c) assert.equal(c.ver, out.state.version, `${op.type}: changed crawler ${cid} gets ver = version`);
  }
  for (const c of out.state.crawlers) {
    const old = find(st, c.rec.id);
    if (old && !isDeepStrictEqual(old.rec, c.rec))
      assert.ok(out.changed.includes(c.rec.id), `${op.type}: ${c.rec.id} changed but is not in result.changed`);
    if (old && !out.changed.includes(c.rec.id)) assert.equal(c.ver, old.ver, `${op.type}: unchanged keeps ver`);
    if (c.rec.state.effects !== undefined)
      assert.doesNotThrow(() => E().clean(c.rec.state.effects, true), `${op.type}: stored list passes clean strictly`);
    assert.doesNotThrow(() => P.sanitize(c.rec), `${op.type}: record passes DCCPlay.sanitize strictly`);
  }
  return out;
}
function refuse(st, op, codes, o = {}) {
  const want = [].concat(codes);
  const before = clone(st);
  let threw = null;
  try {
    A().applyOp(st, op, ctxOf(o));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} ${JSON.stringify(op).slice(0, 200)} should be refused (${want.join(' or ')})`);
  assert.ok(REJECTED.includes(threw.message), `refusal "${threw.message}" is a rejected code`);
  assert.ok(want.includes(threw.message), `${op.type} refused "${threw.message}", expected ${want.join(' or ')}`);
  assert.deepEqual(st, before, `a refused ${op.type} leaves the state unchanged`);
}
/** Apply a chain of [type, cid, fields, opts] and return the final state. */
function run(st, steps) {
  for (const [type, cid, fields, o] of steps) st = apply(st, cop(st, type, cid, fields), o).state;
  return st;
}
const addFx = (st, cid, effect, extra = {}) => apply(st, cop(st, 'effectAdd', cid, { effect, ...extra })).state;
const edit = (st, cid, field, value) => apply(st, cop(st, 'edit', cid, { field, value })).state;
const ROLL = { untrained: false, adv: false, dis: false, mod: 0, target: null };
const rollOp = (st, cid, kind, name, f = {}) => cop(st, 'roll', cid, { kind, name, ...ROLL, ...f });
const d20Of = (out) => out.log.find((e) => e.kind === 'd20');

// ================================================================ op table
test('P op table: DCCActions.OPS includes the five new ops', () => {
  const ops = A().OPS;
  const list = Array.isArray(ops) ? ops : Object.keys(ops);
  for (const t of ['effectAdd', 'effectRemove', 'cleanUp', 'popAward', 'popLoss']) assert.ok(list.includes(t), t);
});

// ================================================================ P1-AC1 effectAdd
test('P1-AC1 effectAdd adds a catalogue debuff as DCCEffects.add says; one undo step; version and ver', () => {
  let st = party();
  const out = apply(st, cop(st, 'effectAdd', DANA, { effect: 'poisoned' }));
  assert.deepEqual(out.changed, [DANA]);
  assert.deepEqual(fx(out.state, DANA), E().add([], 'poisoned'));
  assert.equal(undos(out.state, DANA).length, 1, 'one undo step');
  st = addFx(out.state, DANA, 'poisoned');
  assert.equal(fx(st, DANA)[0].stacks, 2, 'a stackable debuff gains a stack');
  st = addFx(st, DANA, 'enraged', { rounds: 4 });
  assert.equal(fx(st, DANA).find((e) => e.id === 'enraged').rounds, 4, 'rounds sets the timer');
  assert.deepEqual(fx(st, MARCUS), [], 'other crawlers untouched');
});

test('P1-AC1 effectAdd custom: { id: custom, text, stacks: 1, rounds }', () => {
  let st = addFx(party(), DANA, 'custom', { text: '  Glued  ', rounds: 3 });
  const e = fx(st, DANA)[0];
  assert.equal(e.id, 'custom');
  assert.equal(e.text, 'Glued');
  assert.equal(e.stacks, 1);
  assert.equal(e.rounds, 3);
  st = addFx(st, DANA, 'custom', { text: 'Loud' });
  assert.equal(fx(st, DANA).length, 2);
});

test('P1-AC1 effectAdd Sepsis also adds Staggered', () => {
  const st = addFx(party(), DANA, 'sepsis');
  assert.ok(fxIds(st, DANA).includes('sepsis'));
  assert.ok(fxIds(st, DANA).includes('staggered'));
});

const REMINDER_IDS = [
  ['fatigued', 'Fatigued', -1],
  ['injMinor', 'Minor Injury', -2],
  ['injMajor', 'Major Injury', -5],
  ['injLongMinor', 'Long-Term Minor Injury', -2],
  ['injLongMajor', 'Long-Term Major Injury', -5],
];
for (const [id, text, pen] of REMINDER_IDS) {
  test(`P1-AC1 effectAdd ${id} adds the stage 1 reminder "${text}" with its penalty on (R2)`, () => {
    const st = addFx(party(), DANA, id);
    const r = rec(st, DANA);
    const rem = r.state.reminders.filter((x) => x.t === text);
    assert.equal(rem.length, 1, `one ${text} reminder`);
    assert.equal(rem[0].pen, pen);
    assert.equal(rem[0].on, true, 'penalty on');
    assert.deepEqual(fx(st, DANA), [], 'not stored as an effect');
    assert.equal(P.derive(r).standing, pen, 'the penalty counts in standing');
  });
}

test('P1-AC1 effectAdd fatigued twice stacks as before (two reminders, -2)', () => {
  let st = addFx(party(), DANA, 'fatigued');
  st = addFx(st, DANA, 'fatigued');
  const r = rec(st, DANA);
  assert.equal(r.state.reminders.filter((x) => x.t === 'Fatigued').length, 2);
  assert.equal(P.derive(r).standing, -2);
});

test('P1-AC1 effectAdd is undoable (effects and reminders)', () => {
  const st0 = party();
  let st = addFx(st0, DANA, 'sepsis');
  st = apply(st, cop(st, 'undo', DANA)).state;
  assert.deepEqual(fx(st, DANA), fx(st0, DANA));
  st = addFx(st, DANA, 'injMajor');
  st = apply(st, cop(st, 'undo', DANA)).state;
  assert.deepEqual(rec(st, DANA).state.reminders, rec(st0, DANA).state.reminders);
});

test('P1-AC1 effectAdd refused invalid: unknown id, text on a catalogue id, bad custom text or rounds, a full list', () => {
  let st = party();
  for (const f of [
    { effect: 'nope' },
    { effect: '__proto__' },
    { effect: 'constructor' },
    { effect: 7 },
    {},
    { effect: 'poisoned', text: 'Extra' },
    { effect: 'fatigued', text: 'Extra' },
    { effect: 'custom' },
    { effect: 'custom', text: '   ' },
    { effect: 'custom', text: 'x'.repeat(41) },
    { effect: 'enraged', rounds: 0 },
    { effect: 'enraged', rounds: 100 },
    { effect: 'enraged', rounds: 2.5 },
  ])
    refuse(st, cop(st, 'effectAdd', DANA, f), 'invalid');
  for (let i = 0; i < 30; i++) st = addFx(st, DANA, 'custom', { text: 'N' + i });
  assert.equal(fx(st, DANA).length, 30);
  refuse(st, cop(st, 'effectAdd', DANA, { effect: 'custom', text: 'one more' }), 'invalid');
  refuse(st, cop(st, 'effectAdd', DANA, { effect: 'held' }), 'invalid');
});

test('P1-AC1 new ops: stale base refused stale; an unknown crawler not_found; nothing changes', () => {
  const st = party();
  const v = find(st, DANA).ver;
  for (const [type, f] of [
    ['effectAdd', { effect: 'held' }],
    ['effectRemove', { index: 0 }],
    ['cleanUp', {}],
    ['popAward', { reason: 'entertaining' }],
    ['popLoss', { reasons: ['boring'] }],
  ]) {
    refuse(st, cop(st, type, DANA, f, v + 1), 'stale');
    refuse(st, cop(st, type, 'cnobody', f, 0), 'not_found');
  }
});

// ================================================================ P1-AC2 effectRemove
test('P1-AC2 effectRemove removes one entry by index; undoable; a bad index is refused (R3)', () => {
  let st = addFx(party(), DANA, 'poisoned');
  st = addFx(st, DANA, 'enraged');
  st = addFx(st, DANA, 'held');
  const before = fx(st, DANA);
  const out = apply(st, cop(st, 'effectRemove', DANA, { index: 1 }));
  assert.deepEqual(fxIds(out.state, DANA), ['poisoned', 'held']);
  const back = apply(out.state, cop(out.state, 'undo', DANA)).state;
  assert.deepEqual(fx(back, DANA), before);
  for (const index of [3, 29, -1, 1.5, '0', undefined])
    refuse(st, cop(st, 'effectRemove', DANA, { index }), ['invalid', 'not_found']);
});

// ================================================================ P1-AC3 forced Disadvantage
test('P1-AC3 Queasy forces Disadvantage on the next d20 roll, listed in fx, then ends (R6)', () => {
  let st = addFx(party(), DANA, 'queasy');
  const out = apply(st, rollOp(st, DANA, 'stat', 'STR'), { rng: faceRng(12) });
  const e = d20Of(out);
  assert.equal(e.mode, 'dis');
  assert.equal(e.dice.length, 2);
  assert.ok(Array.isArray(e.fx) && e.fx.includes('Queasy'), `fx ${JSON.stringify(e.fx)}`);
  assert.ok(!fxIds(out.state, DANA).includes('queasy'), 'Queasy ends after the roll');
  st = out.state;
  const next = d20Of(apply(st, rollOp(st, DANA, 'stat', 'STR'), { rng: faceRng(12) }));
  assert.equal(next.mode, 'normal');
  assert.ok(!next.fx || next.fx.length === 0);
});

test('P1-AC3 Disadvantage chosen with Advantage cancels out (B5-AC1)', () => {
  const st = addFx(party(), DANA, 'shitfaced');
  const e = d20Of(apply(st, rollOp(st, DANA, 'stat', 'STR', { adv: true }), { rng: faceRng(12) }));
  assert.equal(e.mode, 'normal');
  assert.ok(e.fx.includes('Shit-Faced'));
});

test('P1-AC3 Shit-Faced forces Disadvantage on every roll and stays', () => {
  let st = addFx(party(), DANA, 'shitfaced');
  for (let i = 0; i < 2; i++) {
    const out = apply(st, rollOp(st, DANA, 'skill', 'Survival'), { rng: faceRng(9) });
    assert.equal(d20Of(out).mode, 'dis');
    st = out.state;
  }
  assert.ok(fxIds(st, DANA).includes('shitfaced'));
});

test('P1-AC3 Staggered forces Disadvantage on attacks only, and ends after any roll', () => {
  let st = addFx(party(), DANA, 'staggered');
  const skill = apply(st, rollOp(st, DANA, 'skill', 'Survival'), { rng: faceRng(9) });
  assert.equal(d20Of(skill).mode, 'normal', 'not on a skill roll');
  assert.ok(!fxIds(skill.state, DANA).includes('staggered'), 'ends after the roll');
  st = addFx(st, DANA, 'terrified');
  const atk = apply(st, rollOp(st, DANA, 'attack', 'Warhammer'), { rng: faceRng(9) });
  const e = d20Of(atk);
  assert.equal(e.mode, 'dis');
  assert.deepEqual([...e.fx].sort(), ['Staggered', 'Terrified']);
  assert.ok(!fxIds(atk.state, DANA).includes('staggered'));
  assert.ok(fxIds(atk.state, DANA).includes('terrified'), 'Terrified does not end on a roll');
});

test('P1-AC3 Shocked ends after the roll; Stunned loses one stack per roll', () => {
  let st = addFx(party(), DANA, 'shocked');
  st = addFx(st, DANA, 'stunned');
  st = addFx(st, DANA, 'stunned');
  const out = apply(st, rollOp(st, DANA, 'stat', 'DEX'), { rng: faceRng(9) });
  assert.equal(d20Of(out).mode, 'dis');
  assert.ok(!fxIds(out.state, DANA).includes('shocked'));
  assert.equal(fx(out.state, DANA).find((e) => e.id === 'stunned').stacks, 1);
  st = out.state;
  st = apply(st, rollOp(st, DANA, 'evade', 'Evade'), { rng: faceRng(9) }).state;
  assert.ok(!fxIds(st, DANA).includes('stunned'), 'an Evade roll is a d20 roll too');
});

test('P1-AC3 reroll keeps the roll mode (Disadvantage forced by a debuff that has since ended)', () => {
  let st = addFx(party(), DANA, 'queasy');
  const out = apply(st, rollOp(st, DANA, 'stat', 'STR'), { rng: faceRng(9) });
  const id = d20Of(out).id;
  st = out.state;
  const rr = apply(st, cop(st, 'reroll', DANA, { logId: id }), { rng: faceRng(14) });
  const e = rr.log.find((x) => x.id === id);
  assert.equal(e.mode, 'dis');
  assert.equal(e.dice.length, 2);
});

test('P1-AC3 terms show the debuff penalty as part of standing; the total includes it', () => {
  const st = addFx(party(), DANA, 'sore');
  const e = d20Of(apply(st, rollOp(st, DANA, 'stat', 'STR'), { rng: faceRng(10) }));
  assert.equal(e.total, 10 + 3 - 1, 'd20 10 + STR 3 - 1 Sore as Shit');
  assert.match(e.terms, /standing/);
  assert.match(e.terms, /1 standing/);
});

// ================================================================ P1-AC4 cleanUp
test('P1-AC4 cleanUp: a hit ignores DR, logs one effect entry, one undo step labelled Clean Up', () => {
  let st = addFx(party(), DANA, 'poisoned');
  st = edit(st, DANA, 'dr', 5);
  const steps = undos(st, DANA).length;
  const out = apply(st, cop(st, 'cleanUp', DANA), { rng: HIGH }); // d8 8 + 1 Floor = 9 -> 4 slots (slot value 2)
  assert.equal(rec(out.state, DANA).state.slotsLost, 4, 'DR 5 ignored');
  const eff = out.log.filter((e) => e.kind === 'effect');
  assert.equal(eff.length, 1);
  const e = eff[0];
  assert.equal(e.what, 'Poisoned damage');
  assert.deepEqual(e.dice, [8]);
  assert.equal(e.total, 9);
  assert.equal(e.slots, 4);
  assert.match(e.terms, /d8 \[8\]/);
  assert.match(e.terms, /1 Floor/);
  assert.equal(e.brink, undefined, 'no brink check when the last slot is not at stake');
  assert.ok(
    logs(out.state, DANA).some((x) => x.id === e.id),
    'kept in the crawler log',
  );
  assert.equal(undos(out.state, DANA).length, steps + 1, 'one undo step');
  assert.equal(undos(out.state, DANA).at(-1).label, 'Clean Up');
  const back = apply(out.state, cop(out.state, 'undo', DANA)).state;
  assert.equal(rec(back, DANA).state.slotsLost, 0);
  assert.deepEqual(fx(back, DANA), fx(st, DANA));
});

test('P1-AC4 cleanUp: one entry per hit, in list order; stacks roll once each', () => {
  let st = addFx(party(), DANA, 'bleed');
  st = addFx(st, DANA, 'poisoned');
  st = addFx(st, DANA, 'poisoned');
  st = edit(st, DANA, 'floor', 2);
  const out = apply(st, cop(st, 'cleanUp', DANA), { rng: LOW }); // bleed 1+2 = 3; poisoned 1+1+2+2 = 6
  const eff = out.log.filter((e) => e.kind === 'effect');
  assert.deepEqual(
    eff.map((e) => [e.what, e.total]),
    [
      ['Blood Trail damage', 3],
      ['Poisoned damage', 6],
    ],
  );
  assert.deepEqual(eff[1].dice, [1, 1]);
  assert.equal(rec(out.state, DANA).state.slotsLost, 1 + 3, '3 -> 1 slot, 6 -> 3 slots');
});

test('P1-AC4 cleanUp: timers count down and end', () => {
  let st = addFx(party(), DANA, 'enraged');
  st = addFx(st, DANA, 'custom', { text: 'Dizzy', rounds: 1 });
  st = apply(st, cop(st, 'cleanUp', DANA)).state;
  assert.equal(fx(st, DANA).find((e) => e.id === 'enraged').rounds, 1);
  assert.ok(!fxIds(st, DANA).includes('custom'));
  st = apply(st, cop(st, 'cleanUp', DANA)).state;
  assert.deepEqual(fx(st, DANA), []);
});

test('P1-AC4 cleanUp: in combat, actions back to 2 and the Evade and extra-action marks clear', () => {
  let st = run(party(), [['round', DANA, { action: 'combatOn' }]]);
  st = apply(st, rollOp(st, DANA, 'evade', 'Evade'), { rng: faceRng(9) }).state;
  st = run(st, [['round', DANA, { action: 'extraAction' }]]);
  let s = rec(st, DANA).state;
  assert.ok(s.evaded && s.extraBought);
  st = apply(st, rollOp(st, DANA, 'stat', 'STR'), { rng: faceRng(9) }).state;
  st = apply(st, cop(st, 'cleanUp', DANA)).state;
  s = rec(st, DANA).state;
  assert.equal(s.actions, 2);
  assert.equal(s.evaded, false);
  assert.equal(s.extraBought, false);
  assert.equal(s.inCombat, true);
});

test('P1-AC4 cleanUp: Dying ticks down first; a hit while Dying lowers the countdown by 1 (B3-AC4)', () => {
  let st = edit(party(), DANA, 'slotsLost', 10);
  assert.equal(rec(st, DANA).state.dying, 2);
  st = apply(st, cop(st, 'cleanUp', DANA)).state;
  assert.equal(rec(st, DANA).state.dying, 1, 'Dying -1');
  let st2 = edit(party(), DANA, 'slotsLost', 10);
  st2 = addFx(st2, DANA, 'poisoned');
  const out = apply(st2, cop(st2, 'cleanUp', DANA), { rng: HIGH });
  const s = rec(out.state, DANA).state;
  assert.equal(s.dying, 0, '2 - 1 (tick) - 1 (hit)');
  assert.equal(s.dead, true);
  const e = out.log.find((x) => x.kind === 'effect');
  assert.ok(e, 'the hit is logged');
  assert.equal(e.brink, undefined, 'no brink check while already Dying');
});

// Brink: Dana CON +2, slots lost 9, Floor 1: target 11
function brinkSetup(effect = 'poisoned', stacks = 1) {
  let st = edit(party(), DANA, 'slotsLost', 9);
  for (let i = 0; i < stacks; i++) st = addFx(st, DANA, effect);
  return st;
}
test('P1-AC4 saved from the brink: success ends the debuff and skips its damage (R4, R5)', () => {
  const st = brinkSetup();
  const out = apply(st, cop(st, 'cleanUp', DANA), { rng: queue([face(8, 8), face(15, 20)]) });
  const s = rec(out.state, DANA).state;
  assert.equal(s.slotsLost, 9, 'damage skipped');
  assert.equal(s.dying, null);
  assert.ok(!fxIds(out.state, DANA).includes('poisoned'), 'Poisoned ends');
  const e = out.log.find((x) => x.kind === 'effect');
  assert.ok(e && e.brink, 'the entry carries brink');
  assert.deepEqual(e.brink.dice, [15]);
  assert.equal(e.brink.total, 17);
  assert.equal(e.brink.target, 11);
  assert.equal(e.brink.saved, true);
  assert.ok(!e.slots, 'no slots lost');
});

test('P1-AC4 saved from the brink: failure takes the damage; the crawler is Dying (tick came first)', () => {
  const st = brinkSetup();
  const out = apply(st, cop(st, 'cleanUp', DANA), { rng: queue([face(8, 8), face(5, 20)]) });
  const s = rec(out.state, DANA).state;
  assert.equal(s.slotsLost, 10);
  assert.equal(s.dying, 2, 'Dying at CON mod, not ticked in the same Clean Up');
  assert.ok(fxIds(out.state, DANA).includes('poisoned'), 'the debuff stays on a failed check');
  const e = out.log.find((x) => x.kind === 'effect');
  assert.deepEqual(e.brink.dice, [5]);
  assert.equal(e.brink.total, 7);
  assert.equal(e.brink.target, 11);
  assert.equal(e.brink.saved, false);
});

test('P1-AC4 saved from the brink: a natural 20 always succeeds (Floor 20: 20 + 2 < 30)', () => {
  let st = brinkSetup();
  st = edit(st, DANA, 'floor', 20);
  const out = apply(st, cop(st, 'cleanUp', DANA), { rng: HIGH });
  const e = out.log.find((x) => x.kind === 'effect');
  assert.equal(e.brink.target, 30);
  assert.equal(e.brink.saved, true);
  assert.equal(rec(out.state, DANA).state.slotsLost, 9);
});

test('P1-AC4 saved from the brink: a natural 1 always fails (CON 999 +10: 1 + 10 = 11 would meet 11)', () => {
  let st = brinkSetup('poisoned', 5); // 5 stacks: 5 x (1 + 1) = 10 -> 1 slot of 10
  st = edit(st, DANA, 'statEnh:CON', 999);
  const out = apply(st, cop(st, 'cleanUp', DANA), { rng: LOW });
  const e = out.log.find((x) => x.kind === 'effect');
  assert.ok(e && e.brink, 'brink rolled');
  assert.deepEqual(e.brink.dice, [1]);
  assert.equal(e.brink.target, 11);
  assert.equal(e.brink.saved, false);
  assert.equal(rec(out.state, DANA).state.slotsLost, 10);
});

test('P1-AC4 saved from the brink rolls with the seeded rng: the same seed gives the same Clean Up', () => {
  const st = brinkSetup('bleed', 3);
  const a = A().applyOp(st, cop(st, 'cleanUp', DANA), ctxOf({ rng: mulberry32(5) }));
  const b = A().applyOp(st, cop(st, 'cleanUp', DANA), ctxOf({ rng: mulberry32(5) }));
  assert.deepEqual(a.state, b.state);
});

// ================================================================ P1-AC5 ending events, The Taint
test('P1-AC5 round combatOff ends combat debuffs, others stay', () => {
  let st = run(party(), [['round', DANA, { action: 'combatOn' }]]);
  for (const id of ['burned', 'muted', 'stifflegs', 'taint', 'poisoned', 'sore']) st = addFx(st, DANA, id);
  st = run(st, [['round', DANA, { action: 'combatOff' }]]);
  assert.deepEqual(fxIds(st, DANA).sort(), ['poisoned', 'sore']);
});

for (const kind of ['hour', 'short', 'long', 'day']) {
  test(`P1-AC5 rest ${kind} ends hour and combat debuffs`, () => {
    let st = party();
    for (const id of ['burned', 'shitfaced', 'sore', 'poisoned', 'enraged']) st = addFx(st, DANA, id);
    st = run(st, [['rest', DANA, { kind }]]);
    assert.deepEqual(fxIds(st, DANA).sort(), ['enraged', 'poisoned']);
  });
}

test('P1-AC5 losing at least one slot ends Terrified (damage op); 0 slots does not', () => {
  let st = addFx(party(), DANA, 'terrified');
  st = run(st, [['damage', DANA, { amount: 1, mode: 'normal' }]]); // 1 < slot value 2: 0 slots
  assert.ok(fxIds(st, DANA).includes('terrified'));
  st = run(st, [['damage', DANA, { amount: 2, mode: 'normal' }]]);
  assert.ok(!fxIds(st, DANA).includes('terrified'));
});

test('P1-AC5 losing a slot in Clean Up ends Terrified too', () => {
  let st = addFx(party(), DANA, 'terrified');
  st = addFx(st, DANA, 'poisoned');
  st = apply(st, cop(st, 'cleanUp', DANA), { rng: HIGH }).state;
  assert.ok(!fxIds(st, DANA).includes('terrified'));
});

test('P1-AC5 healing at least one slot ends Sepsis; healing none does not (R9)', () => {
  let st = addFx(party(), DANA, 'sepsis');
  st = run(st, [['heal', DANA, { slots: 1 }]]); // already full
  assert.ok(fxIds(st, DANA).includes('sepsis'));
  st = run(st, [
    ['damage', DANA, { amount: 4, mode: 'normal' }],
    ['heal', DANA, { slots: 1 }],
  ]);
  assert.ok(!fxIds(st, DANA).includes('sepsis'));
  assert.ok(fxIds(st, DANA).includes('staggered'), 'Staggered ends on a roll, not on healing');
});

test('P1-AC5 The Taint: heal leaves slots lost unchanged, with a note; Sepsis stays', () => {
  let st = run(party(), [['damage', DANA, { amount: 6, mode: 'normal' }]]);
  st = addFx(st, DANA, 'taint');
  st = addFx(st, DANA, 'sepsis');
  const out = apply(st, cop(st, 'heal', DANA, { slots: 2 }));
  assert.equal(rec(out.state, DANA).state.slotsLost, 3);
  assert.match(String(out.result.note), /Taint/);
  assert.ok(fxIds(out.state, DANA).includes('sepsis'));
});

test('P1-AC5 The Taint: casting Heal spends mana but heals nothing, with a note', () => {
  let st = run(party(), [['damage', DANA, { amount: 6, mode: 'normal' }]]);
  st = addFx(st, DANA, 'taint');
  const mana = rec(st, DANA).state.mana;
  const out = apply(st, rollOp(st, DANA, 'spell', 'Heal'));
  const s = rec(out.state, DANA).state;
  assert.equal(s.slotsLost, 3);
  assert.equal(s.mana, mana - 1);
  assert.match(String(out.result.note), /Taint/);
});

test('P1-AC5 The Taint: a rest restores mana but no slots, then The Taint ends', () => {
  let st = run(party(), [['damage', DANA, { amount: 6, mode: 'normal' }]]);
  st = apply(st, rollOp(st, DANA, 'spell', 'Heal')).state; // heal 2 -> 1 lost, mana 4
  st = run(st, [['damage', DANA, { amount: 6, mode: 'normal' }]]);
  st = addFx(st, DANA, 'taint');
  const lost = rec(st, DANA).state.slotsLost;
  const out = apply(st, cop(st, 'rest', DANA, { kind: 'long' }));
  const s = rec(out.state, DANA).state;
  assert.equal(s.slotsLost, lost);
  assert.equal(s.mana, rec(st, DANA).stats.INT.enh, 'mana still restored');
  assert.match(String(out.result.note), /Taint/);
  assert.ok(!fxIds(out.state, DANA).includes('taint'), 'any rest ends a combat debuff');
});

test('P1-AC5 The Taint: healing a Dying crawler does not end Dying', () => {
  let st = edit(party(), DANA, 'slotsLost', 10);
  st = addFx(st, DANA, 'taint');
  const out = apply(st, cop(st, 'heal', DANA, { slots: 3 }));
  const s = rec(out.state, DANA).state;
  assert.equal(s.slotsLost, 10);
  assert.equal(s.dying, 2);
});

// ================================================================ P1-AC6 record additions in DCCPlay
function withFx(r) {
  let list = E().add([], 'poisoned');
  list = E().add(list, 'poisoned');
  list = E().add(list, 'enraged');
  list = E().add(list, 'custom', { text: 'Sticky', rounds: 3 });
  list = E().add(list, 'sore');
  r.state.effects = list;
  r.state.pop = { awards: ['weapon'], losses: ['boring', 'grinding'] };
  return r;
}
test('P1-AC6 DCCPlay.sanitize keeps state.effects and state.pop', () => {
  const r = withFx(mk(0, DANA));
  const out = P.sanitize(clone(r));
  assert.deepEqual(out.state.effects, r.state.effects);
  assert.deepEqual(out.state.pop, r.state.pop);
});

test('P1-AC6 DCCPlay.sanitize: missing effects and pop read as empty (R1)', () => {
  const r = mk(0, DANA);
  delete r.state.effects;
  delete r.state.pop;
  const out = P.sanitize(clone(r));
  assert.deepEqual(out.state.effects || [], []);
  const p = out.state.pop || { awards: [], losses: [] };
  assert.deepEqual([p.awards || [], p.losses || []], [[], []]);
});

for (const [what, mutate] of [
  ['an unknown debuff id', (r) => r.state.effects.push({ id: 'nope', stacks: 1, rounds: null })],
  ['bad stacks', (r) => (r.state.effects[0].stacks = 0)],
  ['custom text too long', (r) => (r.state.effects[3].text = 'x'.repeat(41))],
  ['effects not a list', (r) => (r.state.effects = { id: 'poisoned' })],
  ['an unknown award', (r) => r.state.pop.awards.push('nope')],
  ['an unknown loss', (r) => r.state.pop.losses.push('nope')],
  ['pop not an object', (r) => (r.state.pop = 'lots')],
]) {
  test(`P1-AC6 DCCPlay.sanitize strictly refuses a record with ${what}; trusted storage drops it`, () => {
    const r = withFx(mk(0, DANA));
    mutate(r);
    assert.throws(() => P.sanitize(clone(r)), /bad/);
    const notes = [];
    const out = P.sanitize(clone(r), { trusted: true, notes });
    assert.doesNotThrow(() => E().clean(out.state.effects || [], true));
    assert.doesNotThrow(() => E().cleanPop(out.state.pop || {}, true));
  });
}

test('P1-AC6 the DCT1 export code carries effects and pop', () => {
  const r = withFx(mk(0, DANA));
  const back = P.importExport(P.exportCode(r));
  assert.deepEqual(back.state.effects, r.state.effects);
  assert.deepEqual(back.state.pop, r.state.pop);
  const st = A().newState([mk(1, MARCUS)], NOW_MS);
  const out = apply(st, { opId: 'p-import-1-t', type: 'import', codes: [P.exportCode(r)] });
  const added = out.state.crawlers.find((c) => c.rec.id !== MARCUS).rec;
  assert.deepEqual(added.state.effects, r.state.effects, 'an imported DCT1 code keeps its debuffs');
});

test('P1-AC3 DCCPlay.derive: standing adds the debuff penalty; standingParts lists it by name', () => {
  const r = mk(0, DANA);
  r.state.standing = { v: 2, note: 'blessed' };
  r.state.effects = E().add([], 'sore');
  const d = P.derive(r);
  assert.equal(d.standing, 1);
  assert.ok(
    d.standingParts.some((p) => p.v === -1 && p.t === 'Sore as Shit'),
    JSON.stringify(d.standingParts),
  );
  const r2 = mk(0, DANA);
  delete r2.state.effects;
  assert.equal(P.derive(r2).standing, 0, 'no effects field: no penalty');
});

// ================================================================ P4 show checks
function floor2() {
  let st = party();
  for (const cid of [DANA, MARCUS, SAM]) st = edit(st, cid, 'floor', 2);
  return st;
}
function showRoll(st, cid, rng = faceRng(10), f = {}) {
  const out = apply(st, rollOp(st, cid, 'stat', 'CHA', { show: true, ...f }), { rng });
  const e = d20Of(out);
  assert.ok(e.roll && e.roll.show === true, 'a show check entry carries roll.show: true');
  return { st: out.state, id: e.id };
}
const degreeOp = (st, cid, logId, degree, pick) =>
  cop(st, 'degree', cid, pick === undefined ? { logId, degree } : { logId, degree, pick });
const entry = (st, cid, id) => logs(st, cid).find((e) => e.id === id);

test('P4-AC1 show: true is accepted on skill and stat rolls, refused invalid on attack, spell and Evade', () => {
  const st = floor2();
  showRoll(st, DANA);
  const sk = apply(st, rollOp(st, DANA, 'skill', 'Survival', { show: true }), { rng: faceRng(10) });
  assert.equal(d20Of(sk).roll.show, true);
  refuse(st, rollOp(st, DANA, 'attack', 'Warhammer', { show: true }), 'invalid');
  refuse(st, rollOp(st, MARCUS, 'spell', 'Fire Fingers', { show: true }), 'invalid');
  refuse(st, rollOp(st, DANA, 'evade', 'Evade', { show: true }), 'invalid');
  refuse(st, rollOp(st, DANA, 'stat', 'CHA', { show: 'yes' }), 'invalid');
  const plain = d20Of(apply(st, rollOp(st, DANA, 'stat', 'CHA'), { rng: faceRng(10) }));
  assert.ok(!plain.roll.show, 'a plain roll is not a show check');
});

for (const [degree, delta] of [
  ['success', 1],
  ['near', 0],
  ['fail', -1],
]) {
  test(`P4-AC2 degree ${degree} on a show entry: Popularity ${delta >= 0 ? '+' : ''}${delta}, entry records pop`, () => {
    let st = edit(floor2(), DANA, 'popularity', 3);
    const r = showRoll(st, DANA);
    const out = apply(r.st, degreeOp(r.st, DANA, r.id, degree));
    assert.equal(popularity(out.state, DANA), 3 + delta);
    const e = entry(out.state, DANA, r.id);
    assert.ok(e.pop, 'entry records pop');
    assert.ok(e.pop.delta === delta || (delta === 0 && e.pop.delta == 0));
    assert.ok(!e.pop.party);
    assert.equal(e.degree, degree);
    assert.equal(popularity(out.state, MARCUS), 0, 'no one else changes');
    refuse(out.state, degreeOp(out.state, DANA, r.id, degree), 'invalid');
    refuse(out.state, degreeOp(out.state, DANA, r.id, 'fail'), 'invalid');
  });
}

test('P4-AC2 Popularity never below 0', () => {
  const st = floor2();
  const r = showRoll(st, DANA);
  const out = apply(r.st, degreeOp(r.st, DANA, r.id, 'fail'));
  assert.equal(popularity(out.state, DANA), 0);
  const r2 = showRoll(edit(st, DANA, 'popularity', 1), DANA);
  const out2 = apply(r2.st, degreeOp(r2.st, DANA, r2.id, 'major', 'two'));
  assert.equal(popularity(out2.state, DANA), 0);
});

test('P4-AC2 Amazing Success / Critical Hit need pick self (+2) or party; a missing or wrong pick is invalid', () => {
  const st = floor2();
  const r = showRoll(st, DANA);
  for (const pick of [undefined, 'two', 'one', 'everyone'])
    refuse(r.st, degreeOp(r.st, DANA, r.id, 'amazing', pick), 'invalid');
  const out = apply(r.st, degreeOp(r.st, DANA, r.id, 'amazing', 'self'));
  assert.equal(popularity(out.state, DANA), 2);
  assert.equal(entry(out.state, DANA, r.id).pop.delta, 2);
  const c = showRoll(st, DANA, HIGH); // natural 20
  refuse(c.st, degreeOp(c.st, DANA, c.id, 'crit'), 'invalid');
  const co = apply(c.st, degreeOp(c.st, DANA, c.id, 'crit', 'self'));
  assert.equal(popularity(co.state, DANA), 2);
});

test('P4-AC2 Major / Critical Fail need pick two (-2) or one (-1, host annoyed)', () => {
  const st = edit(floor2(), DANA, 'popularity', 5);
  const r = showRoll(st, DANA);
  for (const pick of [undefined, 'self', 'party']) refuse(r.st, degreeOp(r.st, DANA, r.id, 'major', pick), 'invalid');
  assert.equal(popularity(apply(r.st, degreeOp(r.st, DANA, r.id, 'major', 'two')).state, DANA), 3);
  const one = apply(r.st, degreeOp(r.st, DANA, r.id, 'major', 'one'));
  assert.equal(popularity(one.state, DANA), 4);
  assert.match(String(entry(one.state, DANA, r.id).pop.note), /annoy/i);
  const c = showRoll(st, DANA, LOW); // natural 1
  refuse(c.st, degreeOp(c.st, DANA, c.id, 'critfail'), 'invalid');
  assert.equal(popularity(apply(c.st, degreeOp(c.st, DANA, c.id, 'critfail', 'two')).state, DANA), 3);
});

test('P4-AC2 P4-AC3 pick party: +1 to every crawler in the party, each other crawler its own undo step', () => {
  const st = floor2();
  const r = showRoll(st, DANA);
  const steps = Object.fromEntries([MARCUS, SAM].map((c) => [c, undos(r.st, c).length]));
  const out = apply(r.st, degreeOp(r.st, DANA, r.id, 'amazing', 'party'));
  for (const cid of [DANA, MARCUS, SAM]) assert.equal(popularity(out.state, cid), 1, cid);
  for (const cid of [MARCUS, SAM]) {
    assert.ok(out.changed.includes(cid), `${cid} in changed`);
    assert.equal(undos(out.state, cid).length, steps[cid] + 1, `${cid}: one undo step`);
    assert.equal(undos(out.state, cid).at(-1).label, 'Show: +1 for the party');
  }
  const e = entry(out.state, DANA, r.id);
  assert.ok(e.pop.party, 'pop.party set');
  // Undo of another crawler's +1 is its own step
  const m = apply(out.state, cop(out.state, 'undo', MARCUS));
  assert.equal(popularity(m.state, MARCUS), 0);
  assert.equal(popularity(m.state, DANA), 1);
  assert.equal(popularity(m.state, SAM), 1);
});

test('P4-AC3 undo of the roller step restores Popularity and the entry; the degree can then be called again', () => {
  const st = edit(floor2(), DANA, 'popularity', 4);
  const r = showRoll(st, DANA);
  const before = entry(r.st, DANA, r.id);
  const out = apply(r.st, degreeOp(r.st, DANA, r.id, 'amazing', 'party'));
  const back = apply(out.state, cop(out.state, 'undo', DANA)).state;
  assert.equal(popularity(back, DANA), 4);
  assert.deepEqual(entry(back, DANA, r.id), before, 'the entry as it was');
  assert.equal(popularity(back, MARCUS), 1, "the others' +1 stays until undone on its own");
  const again = apply(back, degreeOp(back, DANA, r.id, 'success'));
  assert.equal(popularity(again.state, DANA), 5);
});

test('P4-AC2 a player who owns the crawler can call a show degree; the reducer refuses nothing for it', () => {
  let st = floor2();
  st = apply(st, { opId: 'p-claim-1-t', type: 'claim', cid: DANA }, { actor: P1 }).state;
  const out = apply(st, rollOp(st, DANA, 'stat', 'CHA', { show: true }), { actor: P1, rng: faceRng(10) });
  const id = d20Of(out).id;
  const d = apply(out.state, degreeOp(out.state, DANA, id, 'success'), { actor: P1 });
  assert.equal(popularity(d.state, DANA), 1);
});

// ================================================================ P5 awards and losses
const award = (st, cid, reason, extra = {}, o) => apply(st, cop(st, 'popAward', cid, { reason, ...extra }), o);
test('P5-AC1 popAward: +1 Popularity with a pop log entry; activity awards repeat', () => {
  let st = floor2();
  const out = award(st, DANA, 'entertaining', { note: 'the rope trick' });
  assert.equal(popularity(out.state, DANA), 1);
  const e = out.log.find((x) => x.kind === 'pop');
  assert.ok(e, 'a pop log entry');
  assert.match(e.what, /^Popularity \+1/);
  assert.equal(e.total, 1);
  assert.equal(e.delta, 1);
  assert.ok(logs(out.state, DANA).some((x) => x.id === e.id));
  st = award(out.state, DANA, 'entertaining').state;
  st = award(st, DANA, 'event').state;
  st = award(st, DANA, 'event').state;
  assert.equal(popularity(st, DANA), 4);
});

test('P5-AC1 popAward weapon is once per crawler (state.pop.awards) (R8)', () => {
  let st = award(floor2(), DANA, 'weapon').state;
  assert.ok(pop(st, DANA).awards.includes('weapon'));
  assert.equal(popularity(st, DANA), 1);
  refuse(st, cop(st, 'popAward', DANA, { reason: 'weapon' }), 'invalid');
  st = award(st, MARCUS, 'weapon').state;
  assert.equal(popularity(st, MARCUS), 1, 'once per crawler, not per party');
});

test('P5-AC1 popAward charisma needs enhanced CHA >= 10, once (R8)', () => {
  let st = edit(floor2(), DANA, 'statEnh:CHA', 9);
  refuse(st, cop(st, 'popAward', DANA, { reason: 'charisma' }), 'invalid');
  st = edit(st, DANA, 'statEnh:CHA', 10);
  st = award(st, DANA, 'charisma').state;
  assert.ok(pop(st, DANA).awards.includes('charisma'));
  refuse(st, cop(st, 'popAward', DANA, { reason: 'charisma' }), 'invalid');
});

test('P5-AC1 popAward: GM only in the reducer (forbidden for a player, even the owner)', () => {
  let st = apply(floor2(), { opId: 'p-claim-2-t', type: 'claim', cid: DANA }, { actor: P1 }).state;
  refuse(st, cop(st, 'popAward', DANA, { reason: 'entertaining' }), 'forbidden', { actor: P1 });
  refuse(st, cop(st, 'popLoss', DANA, { reasons: ['boring'] }), 'forbidden', { actor: P1 });
});

test('P5-AC1 popAward refused invalid: unknown reason, note over 60 or not text', () => {
  const st = floor2();
  for (const f of [
    { reason: 'nope' },
    { reason: '__proto__' },
    {},
    { reason: 'entertaining', note: 'n'.repeat(61) },
    { reason: 'entertaining', note: 5 },
  ])
    refuse(st, cop(st, 'popAward', DANA, f), 'invalid');
  award(st, DANA, 'entertaining', { note: 'n'.repeat(60) });
});

test('P5-AC1 popAward is undoable', () => {
  const st = floor2();
  const out = award(st, DANA, 'weapon');
  const back = apply(out.state, cop(out.state, 'undo', DANA)).state;
  assert.equal(popularity(back, DANA), 0);
  assert.ok(!pop(back, DANA).awards.includes('weapon'));
});

const loss = (st, cid, reasons) => apply(st, cop(st, 'popLoss', cid, { reasons }));
test('P5-AC2 popLoss: -1 per reason, each once per crawler, recorded in state.pop.losses', () => {
  let st = edit(floor2(), DANA, 'popularity', 5);
  const out = loss(st, DANA, ['boring', 'grinding']);
  assert.equal(popularity(out.state, DANA), 3);
  assert.deepEqual([...pop(out.state, DANA).losses].sort(), ['boring', 'grinding']);
  assert.ok(
    out.log.some((x) => x.kind === 'pop'),
    'a pop log entry',
  );
  st = out.state;
  refuse(st, cop(st, 'popLoss', DANA, { reasons: ['boring'] }), 'invalid');
  refuse(st, cop(st, 'popLoss', DANA, { reasons: ['plainWeapon', 'grinding'] }), 'invalid');
  st = loss(st, DANA, ['plainWeapon', 'earlyStairs']).state;
  assert.equal(popularity(st, DANA), 1);
});

test('P5-AC2 popLoss: floor 0', () => {
  const out = loss(floor2(), DANA, ['boring', 'grinding', 'earlyStairs']);
  assert.equal(popularity(out.state, DANA), 0);
  assert.equal(pop(out.state, DANA).losses.length, 3, 'still taken');
});

test('P5-AC2 popLoss lowCharisma needs enhanced CHA <= 5', () => {
  let st = edit(floor2(), DANA, 'popularity', 2);
  st = edit(st, DANA, 'statEnh:CHA', 6);
  refuse(st, cop(st, 'popLoss', DANA, { reasons: ['lowCharisma'] }), 'invalid');
  st = edit(st, DANA, 'statEnh:CHA', 5);
  st = loss(st, DANA, ['lowCharisma']).state;
  assert.equal(popularity(st, DANA), 1);
});

test('P5-AC2 popLoss refused invalid: none, more than 5, unknown, repeated reasons', () => {
  const st = edit(floor2(), DANA, 'popularity', 9);
  for (const reasons of [
    [],
    ['boring', 'boring'],
    ['nope'],
    'boring',
    undefined,
    ['plainWeapon', 'lowCharisma', 'boring', 'earlyStairs', 'grinding', 'boring'],
  ])
    refuse(st, cop(st, 'popLoss', DANA, { reasons }), 'invalid');
});

test('P5-AC2 popLoss is undoable', () => {
  const st = edit(floor2(), DANA, 'popularity', 2);
  const out = loss(st, DANA, ['boring']);
  const back = apply(out.state, cop(out.state, 'undo', DANA)).state;
  assert.equal(popularity(back, DANA), 2);
  assert.deepEqual(pop(back, DANA).losses, []);
});

// ---------------------------------------------------------------- seeded rng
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
