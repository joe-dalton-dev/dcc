// SPEC workstream F, slice F2: the "Lead decisions from review-F2" (docs/SPEC.md, F2, 11 Dec 2026) and the review's
// low findings the lead adopted (reports/review-F2.md L2, L5, L8), tested against src/rules/actions.js (DCCActions).
// Written from docs/SPEC.md (F2 decisions and readings, op table, rejected codes), reports/review-F2.md and
// docs/RULES.md. Helpers follow tests/unit/actions-readings.test.mjs.
//
// Tested here:
//   D1  AI Favor is raised by the GM only: a player's adjust +1 or upward edit is refused forbidden; the owner may
//       lower it; a player's undo of a step that spent AI Favor (reroll, extraAction) is refused invalid; the GM's
//       undo of a reroll restores the record and the log (old dice, and any damage entry the reroll dropped).
//   D2  evadeResult with a logId: the entry must be an Evade roll not used before (invalid), known (not_found), and
//       agree with a natural 20 or 1 (invalid); an applied Evade takes no degree or reroll (invalid).
//   D4  claim is refused taken when the seat already owns a crawler.  D5  standingNote at most 120 characters.
//   L5  reroll and damageTyped act only on the crawler's last d20 entry (B9-AC1 "rerolls the last d20"), else invalid.
//   L8  rename stores the trimmed name; skillAdd caps Heal at rank 1 whatever the letter case.
//   L2  applyOp never calls Date.now or Math.random (both stubbed to throw), across applied ops and refusals.
//   F2-AC2 every refusal leaves the state unchanged and the op unmutated (also on a deep-frozen copy).
// Spell damage (decision 3) is in actions.test.mjs, next to the other damage tests.
// Run: node --test tests/unit/actions-review.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ACTIONS_PATH = process.env.DCC_ACTIONS_PATH
  ? path.resolve(process.cwd(), process.env.DCC_ACTIONS_PATH)
  : '../../src/rules/actions.js';

const R = require('../../src/rules/rules.js');
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');

let A0 = null,
  loadError = null;
try {
  A0 = require(ACTIONS_PATH);
} catch (e) {
  loadError = e;
}
const A = () => {
  if (loadError) throw new Error(`cannot load ${ACTIONS_PATH} (DCCActions, SPEC F2 interface): ${loadError.message}`);
  assert.equal(typeof A0.applyOp, 'function', 'DCCActions.applyOp must be a function');
  return A0;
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

// ---------------------------------------------------------------- fixtures (as in actions.test.mjs)
const NOW_MS = Date.UTC(2026, 11, 10, 20, 0, 0);
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const clone = (o) => JSON.parse(JSON.stringify(o));
const face = (f, sides) => (f - 0.5) / sides;
const constRng = (v) => () => v;
const faceRng = (f) => constRng(face(f, 20));
const MAX_RNG = constRng(0.999999);
const MIN_RNG = constRng(0);

const SAMPLE_CODES = S.codes();
const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const goldCode = (id) => R.encode(clone(GOLDEN.find((c) => c.id === id).draft));
// Dana: STR 6 +3, INT 5 +2 (mana 5), CON 4 +2 (slot value 2), AI Favor 1; Warhammer rk 3, Survival rk 3 CON, Heal rk 1.
// Marcus: INT 6 +3, mana 6; Fire Fingers rk 3 (3 mana), Aiming rk 2 (Passive, no stat), Heal rk 1.
// Gold Sam (golden 3): Dodge rk 2 (Passive). Rex (golden 1): CON 6 +3 (slot value 3).
const CODE = {
  dana: SAMPLE_CODES[0],
  marcus: SAMPLE_CODES[1],
  sam: SAMPLE_CODES[2],
  rex: goldCode(1),
  gsam: goldCode(3),
};
function mk(key, id, mutate) {
  const r = P.fromCode(CODE[key], { now: NOW_MS, id: id || 'c' + key });
  if (mutate) mutate(r);
  return r;
}
const DANA = 'cdana',
  MARCUS = 'cmarcus',
  GSAM = 'cgsam';
const party = (recs) => A().newState(recs || [mk('dana'), mk('marcus'), mk('rex'), mk('gsam')], NOW_MS);

const find = (state, cid) => state.crawlers.find((c) => c.rec && c.rec.id === cid);
const rec = (state, cid) => {
  const c = find(state, cid);
  assert.ok(c, `crawler ${cid} is in the state`);
  return c.rec;
};
const logs = (state, cid) => (state.logs && state.logs[cid]) || [];
const entry = (state, cid, id) => logs(state, cid).find((e) => e.id === id);
const skillOf = (r, n) => r.skills.find((k) => k.n === n);

let opSeq = 0;
function cop(state, type, cid, fields = {}, base) {
  const c = find(state, cid);
  return { opId: `op-${++opSeq}-rv`, type, cid, base: base !== undefined ? base : c ? c.ver : 0, ...fields };
}
const pop = (type, fields = {}) => ({ opId: `op-${++opSeq}-rv`, type, ...fields });
const ctxOf = (o = {}) => ({ rng: o.rng || constRng(0.5), now: o.now || (() => NOW_MS), actor: o.actor || GM });

/** Apply an op that must succeed; checks purity (also on a deep-frozen copy), version and ver (F2-AC1, F2-AC3). */
function apply(state, op, o = {}) {
  const before = clone(state);
  let out;
  try {
    out = A().applyOp(state, op, ctxOf(o));
  } catch (e) {
    assert.fail(`${op.type} ${JSON.stringify(op).slice(0, 200)} was refused (${e && e.message}) but should apply`);
  }
  assert.deepEqual(state, before, `applyOp(${op.type}) must never mutate its input state`);
  assert.ok(out && out.state && Array.isArray(out.changed) && Array.isArray(out.log), 'applyOp result shape');
  assert.equal(out.state.version, state.version + 1, `an applied ${op.type} adds 1 to version`);
  for (const cid of out.changed) {
    const c = find(out.state, cid);
    if (c) assert.equal(c.ver, out.state.version, `${op.type}: changed crawler ${cid} gets ver = the new version`);
  }
  for (const c of out.state.crawlers) {
    const old = find(state, c.rec.id);
    if (old && !isDeepStrictEqual(old.rec, c.rec))
      assert.ok(out.changed.includes(c.rec.id), `${op.type}: crawler ${c.rec.id} changed but is not in result.changed`);
    if (old && !out.changed.includes(c.rec.id)) assert.equal(c.ver, old.ver, `${op.type}: unchanged crawler keeps ver`);
  }
  return out;
}
/** Apply an op that must be refused with one of `codes`; the input state must be untouched (F2-AC2). */
function refuse(state, op, codes, o = {}) {
  const want = [].concat(codes);
  const before = clone(state);
  let threw = null;
  try {
    A().applyOp(state, op, ctxOf(o));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} ${JSON.stringify(op).slice(0, 200)} should be refused (${want.join(' or ')})`);
  assert.ok(threw instanceof Error, 'a refusal is an Error');
  assert.ok(REJECTED.includes(threw.message), `refusal code "${threw.message}" is not one of the rejected codes`);
  assert.ok(want.includes(threw.message), `${op.type} refused "${threw.message}", expected ${want.join(' or ')}`);
  assert.deepEqual(state, before, `a refused ${op.type} must leave the state unchanged`);
  return threw.message;
}
const ROLL_DEFAULTS = { untrained: false, adv: false, dis: false, mod: 0, target: null };
const rollOp = (state, cid, kind, name, fields = {}) =>
  cop(state, 'roll', cid, { kind, name, ...ROLL_DEFAULTS, ...fields });
function doRoll(state, cid, kind, name, fields = {}, o = {}) {
  const out = apply(state, rollOp(state, cid, kind, name, fields), o);
  const e = out.log.find((x) => x.kind === 'd20');
  assert.ok(e, 'a roll adds one log entry of kind "d20"');
  assert.ok(e.id !== undefined && e.id !== null && e.id !== '', 'a log entry carries an id');
  return { out, state: out.state, id: e.id, e };
}
const damageEntries = (state, cid) => logs(state, cid).filter((e) => e.kind === 'damage');
const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

const REX = 'crex';
const p1 = { role: 'player', seat: 'seat-p1', label: 'Dana (sample)' };
const p2 = { role: 'player', seat: 'seat-p2', label: '' };
/** A party where seat-p1 owns Dana (the realistic case for a player's crawler ops). */
function owned(recs) {
  const st = party(recs);
  return apply(st, pop('claim', { cid: DANA }), { actor: { ...p1, label: '' } }).state;
}
/** refuse(), plus: the op is not mutated, and the same op on a deep-frozen copy gives the same code (F2-AC2). */
function refuseAll(state, op, codes, o = {}) {
  const opBefore = clone(op);
  const code = refuse(state, op, codes, o);
  assert.deepEqual(op, opBefore, `a refused ${op.type} must not mutate the op`);
  const frozen = deepFreeze(clone(state));
  let again = null;
  try {
    A().applyOp(frozen, deepFreeze(clone(op)), ctxOf(o));
  } catch (e) {
    again = e && e.message;
  }
  assert.equal(again, code, `${op.type} on a deep-frozen state must be refused the same way`);
  return code;
}

// ================================================================ decision 1: AI Favor is raised by the GM only
test('F2-AC1 (review-F2 decision 1) B19-AC1 a player may not raise AI Favor: adjust +1 is refused forbidden', () => {
  const st = owned();
  refuseAll(st, cop(st, 'adjust', DANA, { field: 'aiFavor', delta: 1 }), 'forbidden', { actor: p1 });
  refuseAll(st, cop(st, 'adjust', DANA, { field: 'aiFavor', delta: 1 }), 'forbidden', { actor: p2 });
});

test('F2-AC1 (review-F2 decision 1) B15-AC1 a player may not raise AI Favor by edit: refused forbidden', () => {
  const st = owned([mk('dana', DANA, (x) => (x.state.aiFavor = 2))]);
  for (const value of [3, 4, 999])
    refuseAll(st, cop(st, 'edit', DANA, { field: 'aiFavor', value }), 'forbidden', { actor: p1 });
});

test('F2-AC1 (review-F2 decision 1) the GM may raise AI Favor by adjust and by edit', () => {
  let st = owned();
  st = apply(st, cop(st, 'adjust', DANA, { field: 'aiFavor', delta: 1 }), { actor: GM }).state;
  assert.equal(rec(st, DANA).state.aiFavor, 2);
  st = apply(st, cop(st, 'edit', DANA, { field: 'aiFavor', value: 5 }), { actor: GM }).state;
  assert.equal(rec(st, DANA).state.aiFavor, 5);
});

test('F2-AC1 (review-F2 decision 1) the owner may lower AI Favor by adjust -1 and by edit', () => {
  let st = owned([mk('dana', DANA, (x) => (x.state.aiFavor = 3))]);
  st = apply(st, cop(st, 'adjust', DANA, { field: 'aiFavor', delta: -1 }), { actor: p1 }).state;
  assert.equal(rec(st, DANA).state.aiFavor, 2);
  st = apply(st, cop(st, 'edit', DANA, { field: 'aiFavor', value: 0 }), { actor: p1 }).state;
  assert.equal(rec(st, DANA).state.aiFavor, 0);
});

test("F2-AC5 (review-F2 decision 1) B9-AC1 a player's undo of their own reroll is refused invalid: the Favor stays spent", () => {
  let st = owned([mk('dana', DANA, (x) => (x.state.aiFavor = 2))]);
  const r1 = doRoll(st, DANA, 'skill', 'Survival', {}, { rng: faceRng(5), actor: p1 });
  st = apply(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id }), { rng: faceRng(16), actor: p1 }).state;
  assert.equal(rec(st, DANA).state.aiFavor, 1);
  refuseAll(st, cop(st, 'undo', DANA, {}), 'invalid', { actor: p1 });
  // a later ordinary step of the player's own can be undone; the reroll under it still can't
  st = apply(st, cop(st, 'damage', DANA, { amount: 4, mode: 'normal' }), { actor: p1 }).state;
  st = apply(st, cop(st, 'undo', DANA, {}), { actor: p1 }).state;
  assert.equal(rec(st, DANA).state.slotsLost, 0);
  refuseAll(st, cop(st, 'undo', DANA, {}), 'invalid', { actor: p1 });
  assert.equal(rec(st, DANA).state.aiFavor, 1);
  assert.deepEqual(entry(st, DANA, r1.id).dice, [16], 'the rerolled die stands');
});

test("F2-AC5 (review-F2 decision 1) B9-AC3 a player's undo of their own extra action is refused invalid", () => {
  let st = owned([mk('dana', DANA, (x) => (x.state.aiFavor = 1))]);
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOn' }), { actor: p1 }).state;
  st = apply(st, cop(st, 'round', DANA, { action: 'extraAction' }), { actor: p1 }).state;
  assert.equal(rec(st, DANA).state.aiFavor, 0);
  assert.equal(rec(st, DANA).state.actions, 3);
  refuseAll(st, cop(st, 'undo', DANA, {}), 'invalid', { actor: p1 });
});

test('F2-AC5 (review-F2 decision 1) the GM may undo an extra action: Favor and actions come back', () => {
  let st = owned([mk('dana', DANA, (x) => (x.state.aiFavor = 1))]);
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOn' }), { actor: p1 }).state;
  const before = clone(rec(st, DANA));
  st = apply(st, cop(st, 'round', DANA, { action: 'extraAction' }), { actor: p1 }).state;
  st = apply(st, cop(st, 'undo', DANA, {}), { actor: GM }).state;
  assert.deepEqual(rec(st, DANA), before);
});

test('F2-AC5 (review-F2 decision 1) B9-AC1 the GM undoes a reroll: the record and the log entry come back as before', () => {
  let st = owned([mk('dana', DANA, (x) => (x.state.aiFavor = 2))]);
  const r1 = doRoll(st, DANA, 'skill', 'Survival', {}, { rng: faceRng(5), actor: p1 });
  st = r1.state;
  const recBefore = clone(rec(st, DANA));
  const logBefore = clone(logs(st, DANA));
  st = apply(st, cop(st, 'reroll', DANA, { logId: r1.id }), { rng: faceRng(16), actor: p1 }).state;
  const out = apply(st, cop(st, 'undo', DANA, {}), { actor: GM });
  assert.deepEqual(rec(out.state, DANA), recBefore, 'the record (AI Favor included) is as before the reroll');
  const e = entry(out.state, DANA, r1.id);
  assert.ok(e, 'the entry keeps its id');
  assert.deepEqual(e.dice, [5], 'the old die is back');
  assert.equal(e.total, 5 + 3 + 2);
  assert.ok(!e.reroll, 'no longer marked as rerolled');
  assert.deepEqual(logs(out.state, DANA), logBefore, 'the log is as before the reroll');
});

test('F2-AC5 (review-F2 decision 1) B9-AC1 the GM undoes a reroll that dropped a damage entry: the damage entry comes back', () => {
  // Target 10: d20 12 + 6 = 18 hits (damage rolled); the reroll shows 3: 9, a Near Miss, which drops the damage.
  let st = party();
  const r1 = doRoll(st, DANA, 'attack', 'Warhammer', { target: 10 }, { rng: faceRng(12) });
  st = r1.state;
  if (damageEntries(st, DANA).length === 0)
    st = apply(st, cop(st, 'degree', DANA, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG }).state;
  const [dmg] = damageEntries(st, DANA);
  assert.ok(dmg, 'the hit has a damage entry');
  const recBefore = clone(rec(st, DANA));
  const logBefore = clone(logs(st, DANA));
  const rr = apply(st, cop(st, 'reroll', DANA, { logId: r1.id }), { rng: faceRng(3) });
  assert.equal(entry(rr.state, DANA, dmg.id), undefined, 'the reroll dropped the damage entry');
  const out = apply(rr.state, cop(rr.state, 'undo', DANA, {}), { actor: GM });
  assert.deepEqual(rec(out.state, DANA), recBefore);
  assert.deepEqual(entry(out.state, DANA, dmg.id), dmg, 'the dropped damage entry is back, unchanged');
  assert.equal(entry(out.state, DANA, r1.id).degree, 'success');
  assert.deepEqual(entry(out.state, DANA, r1.id).dice, [12]);
  assert.deepEqual(logs(out.state, DANA), logBefore, 'the log is as before the reroll');
});

// ================================================================ decision 2: evadeResult with a logId
const EV = { area: false, mode: 'normal', amount: 6 };
test('F2-AC2 (review-F2 decision 2) B13 evadeResult naming a roll that is not an Evade is refused invalid', () => {
  const st = party([mk('rex', REX)]);
  const sk = doRoll(st, REX, 'stat', 'STR', {}, { rng: faceRng(10) });
  refuseAll(sk.state, cop(sk.state, 'evadeResult', REX, { logId: sk.id, degree: 'success', ...EV }), 'invalid');
  const at = doRoll(st, REX, 'attack', 'Warhammer', {}, { rng: faceRng(10) });
  refuseAll(at.state, cop(at.state, 'evadeResult', REX, { logId: at.id, degree: 'fail', ...EV }), 'invalid');
});

test('F2-AC2 (review-F2 decision 2) evadeResult naming an unknown entry is refused not_found', () => {
  const st = doRoll(party([mk('rex', REX)]), REX, 'evade', 'Evade').state;
  refuseAll(st, cop(st, 'evadeResult', REX, { logId: 'no-such-entry', degree: 'fail', ...EV }), 'not_found');
});

test('F2-AC2 (review-F2 decision 2) B13-AC1 an Evade roll applies to one attack only: a second use is refused invalid', () => {
  const r1 = doRoll(party([mk('rex', REX)]), REX, 'evade', 'Evade', {}, { rng: faceRng(10) });
  const once = apply(r1.state, cop(r1.state, 'evadeResult', REX, { logId: r1.id, degree: 'fail', ...EV })).state;
  refuseAll(once, cop(once, 'evadeResult', REX, { logId: r1.id, degree: 'fail', ...EV }), 'invalid');
  refuseAll(once, cop(once, 'evadeResult', REX, { logId: r1.id, degree: 'success', ...EV }), 'invalid');
});

test('F2-AC2 (review-F2 decision 2) B6-AC2 evadeResult must agree with a natural 20 or 1, as degree does', () => {
  const st = party([mk('rex', REX)]);
  const n20 = doRoll(st, REX, 'evade', 'Evade', {}, { rng: MAX_RNG });
  assert.deepEqual(n20.e.dice, [20]);
  for (const degree of ['fail', 'near', 'major', 'critfail', 'success', 'amazing'])
    refuseAll(n20.state, cop(n20.state, 'evadeResult', REX, { logId: n20.id, degree, ...EV }), 'invalid');
  const c = apply(n20.state, cop(n20.state, 'evadeResult', REX, { logId: n20.id, degree: 'crit', ...EV }));
  assert.equal(rec(c.state, REX).state.slotsLost, 0, 'a Critical Success avoids the damage');
  const n1 = doRoll(st, REX, 'evade', 'Evade', {}, { rng: MIN_RNG });
  assert.deepEqual(n1.e.dice, [1]);
  for (const degree of ['crit', 'success', 'amazing', 'fail', 'near', 'major'])
    refuseAll(n1.state, cop(n1.state, 'evadeResult', REX, { logId: n1.id, degree, ...EV }), 'invalid');
  const f = apply(n1.state, cop(n1.state, 'evadeResult', REX, { logId: n1.id, degree: 'critfail', ...EV }));
  assert.ok(rec(f.state, REX).state.reminders.some((x) => x.t === 'Major Injury'));
  const n10 = doRoll(st, REX, 'evade', 'Evade', {}, { rng: faceRng(10) });
  for (const degree of ['crit', 'critfail'])
    refuseAll(n10.state, cop(n10.state, 'evadeResult', REX, { logId: n10.id, degree, ...EV }), 'invalid');
});

test('F2-AC2 (review-F2 decision 2) an applied Evade entry takes no degree and no reroll (invalid)', () => {
  const rich = party([mk('rex', REX, (x) => (x.state.aiFavor = 3))]);
  const r1 = doRoll(rich, REX, 'evade', 'Evade', {}, { rng: faceRng(10) });
  // before it is applied, the same Evade could be rerolled (control)
  apply(r1.state, cop(r1.state, 'reroll', REX, { logId: r1.id }), { rng: faceRng(15) });
  const st = apply(r1.state, cop(r1.state, 'evadeResult', REX, { logId: r1.id, degree: 'fail', ...EV })).state;
  for (const degree of ['success', 'fail']) refuseAll(st, cop(st, 'degree', REX, { logId: r1.id, degree }), 'invalid');
  refuseAll(st, cop(st, 'reroll', REX, { logId: r1.id }), 'invalid', { rng: faceRng(15) });
});

test('F2-AC1 (review-F2 decision 2) B13 without a logId the GM or the owner applies a chip outcome', () => {
  const st = owned([mk('dana', DANA)]);
  for (const actor of [GM, p1]) {
    const out = apply(st, cop(st, 'evadeResult', DANA, { degree: 'crit', ...EV }), { actor });
    assert.equal(rec(out.state, DANA).state.slotsLost, 0);
  }
});

// ================================================================ decision 4: one crawler per seat
test('F2-AC1 (review-F2 decision 4) claim is refused taken when the seat already owns a crawler', () => {
  let st = party();
  st = apply(st, pop('claim', { cid: DANA }), { actor: p2 }).state;
  refuseAll(st, pop('claim', { cid: MARCUS }), 'taken', { actor: p2 });
  refuseAll(st, pop('claim', { cid: DANA }), 'taken', { actor: p2 });
  st = apply(st, pop('release', { cid: DANA }), { actor: GM }).state;
  const out = apply(st, pop('claim', { cid: MARCUS }), { actor: p2 });
  assert.equal(find(out.state, MARCUS).owner, p2.seat);
});

// ================================================================ decision 5: standingNote at most 120 characters
test('F2-AC2 (review-F2 decision 5) B14-AC2 edit standingNote: 120 characters apply, 121 is refused invalid', () => {
  const st = party();
  const out = apply(st, cop(st, 'edit', DANA, { field: 'standingNote', value: 'n'.repeat(120) }));
  assert.equal(rec(out.state, DANA).state.standing.note, 'n'.repeat(120));
  refuseAll(st, cop(st, 'edit', DANA, { field: 'standingNote', value: 'n'.repeat(121) }), 'invalid');
});

// ================================================================ review-F2 L5: reroll and damageTyped act on the last d20
test("F2-AC2 (review-F2 L5) B9-AC1 reroll of a d20 entry that is not the crawler's last is refused invalid", () => {
  let st = party([mk('dana', DANA, (x) => (x.state.aiFavor = 3)), mk('rex', REX)]);
  const r1 = doRoll(st, DANA, 'skill', 'Survival', {}, { rng: faceRng(5) });
  const r2 = doRoll(r1.state, DANA, 'stat', 'STR', {}, { rng: faceRng(6) });
  st = doRoll(r2.state, REX, 'stat', 'STR').state; // another crawler's roll does not change Dana's last
  refuseAll(st, cop(st, 'reroll', DANA, { logId: r1.id }), 'invalid', { rng: faceRng(15) });
  refuseAll(st, cop(st, 'reroll', DANA, { logId: r1.id, typed: { d20: [15] } }), 'invalid');
  apply(st, cop(st, 'reroll', DANA, { logId: r2.id }), { rng: faceRng(15) });
});

test("F2-AC2 (review-F2 L5) B8-AC1 damageTyped for a d20 entry that is not the crawler's last is refused invalid", () => {
  const t1 = doRoll(party(), DANA, 'attack', 'Warhammer', { typed: { d20: [12] } });
  const hit = apply(t1.state, cop(t1.state, 'degree', DANA, { logId: t1.id, degree: 'success' })).state;
  apply(hit, cop(hit, 'damageTyped', DANA, { logId: t1.id, typed: { base: [5], rank: [1] } }));
  const later = doRoll(hit, DANA, 'skill', 'Survival', {}, { rng: faceRng(8) }).state;
  refuseAll(later, cop(later, 'damageTyped', DANA, { logId: t1.id, typed: { base: [5], rank: [1] } }), 'invalid');
});

// ================================================================ review-F2 L8: rename trims, Heal capped at rank 1
test('F2-AC1 (review-F2 L8) rename stores the name trimmed; a name of spaces is refused invalid', () => {
  const st = party();
  assert.equal(apply(st, pop('rename', { name: '  Night Shift  ' })).state.name, 'Night Shift');
  assert.equal(apply(st, pop('rename', { name: ` ${'x'.repeat(40)} ` })).state.name, 'x'.repeat(40));
  refuseAll(st, pop('rename', { name: '   ' }), 'invalid');
});

test('F2-AC2 (review-F2 L8) B15-AC2 skillAdd Heal above rank 1 is refused invalid, in any letter case', () => {
  let st = party();
  st = apply(st, cop(st, 'skillRemove', DANA, { name: 'Heal' })).state;
  for (const name of ['Heal', 'heal', 'HEAL', 'hEaL'])
    for (const rank of [2, 5, 15]) refuseAll(st, cop(st, 'skillAdd', DANA, { name, stat: 'INT', rank }), 'invalid');
  const out = apply(st, cop(st, 'skillAdd', DANA, { name: 'Heal', stat: 'INT', rank: 1 }));
  assert.equal(skillOf(rec(out.state, DANA), 'Heal').rk, 1);
});

// ================================================================ review-F2 L2: no clock or Math.random inside applyOp
/** Run fn with Date.now and Math.random throwing, so any call from applyOp fails the test (F2-AC1). */
function withoutGlobals(fn) {
  const [mr, dn] = [Math.random, Date.now];
  Math.random = () => {
    throw new Error('applyOp called Math.random (dice only from ctx.rng)');
  };
  Date.now = () => {
    throw new Error('applyOp called Date.now (time only from ctx.now)');
  };
  try {
    return fn();
  } finally {
    Math.random = mr;
    Date.now = dn;
  }
}

test('F2-AC1 (review-F2 L2) applyOp never calls Date.now or Math.random across a varied op sequence', () => {
  const recs = [
    mk('dana', DANA, (x) => (x.state.aiFavor = 3)),
    mk('marcus', MARCUS, (x) => (x.state.slotsLost = 3)),
    mk('rex', REX, (x) => {
      x.state.slotsLost = 9;
    }),
    mk('gsam', GSAM),
  ];
  const st0 = party(recs);
  const extraCode = S.codes()[2];
  withoutGlobals(() => {
    let st = st0;
    const step = (op, o) => (st = apply(st, op, o).state);
    const roll = (cid, kind, name, fields = {}, rng = faceRng(12)) => {
      const r = doRoll(st, cid, kind, name, fields, { rng });
      st = r.state;
      return r.id;
    };
    step(cop(st, 'round', DANA, { action: 'combatOn' }));
    const a = roll(DANA, 'attack', 'Warhammer', { target: 10 });
    step(cop(st, 'degree', DANA, { logId: a, degree: 'success' }), { rng: MAX_RNG });
    step(cop(st, 'reroll', DANA, { logId: a }), { rng: faceRng(3) });
    step(cop(st, 'undo', DANA, {}));
    step(cop(st, 'round', DANA, { action: 'extraAction' }));
    step(cop(st, 'round', DANA, { action: 'newRound' }));
    const ev = roll(DANA, 'evade', 'Evade', {}, faceRng(10));
    step(cop(st, 'evadeResult', DANA, { logId: ev, degree: 'major', amount: 9, area: false, mode: 'normal' }));
    step(cop(st, 'evadeResult', DANA, { degree: 'fail', amount: 5, area: false, mode: 'resist', dr: 1 }));
    step(cop(st, 'damage', DANA, { amount: 7, mode: 'normal' }));
    step(cop(st, 'heal', DANA, { slots: 2 }));
    const f = roll(MARCUS, 'spell', 'Fire Fingers');
    step(cop(st, 'degree', MARCUS, { logId: f, degree: 'success' }), { rng: MAX_RNG });
    step(rollOp(st, MARCUS, 'spell', 'Heal'));
    step(cop(st, 'restoreMana', MARCUS, { amount: 'full' }));
    step(cop(st, 'rest', MARCUS, { kind: 'short' }));
    step(cop(st, 'rest', MARCUS, { kind: 'long' }));
    roll(MARCUS, 'skill', 'Stealth', { untrained: true });
    roll(MARCUS, 'stat', 'DEX', { adv: true, mod: 2 });
    const t = roll(DANA, 'attack', 'Warhammer', { typed: { d20: [14] } });
    step(cop(st, 'degree', DANA, { logId: t, degree: 'success' }));
    step(cop(st, 'damageTyped', DANA, { logId: t, typed: { base: [6], rank: [2] } }));
    step(cop(st, 'damage', REX, { amount: 20, mode: 'normal' }));
    step(cop(st, 'dyingTick', REX, {}));
    step(cop(st, 'heal', REX, { slots: 1 }));
    step(cop(st, 'adjust', DANA, { field: 'popularity', delta: 1 }));
    step(cop(st, 'adjust', DANA, { field: 'aiFavor', delta: 1 }));
    step(cop(st, 'edit', DANA, { field: 'level', value: 2 }));
    step(cop(st, 'edit', DANA, { field: 'standingNote', value: 'Fans love the hammer' }));
    step(cop(st, 'edit', DANA, { field: 'slotsLost', value: 10 }));
    step(cop(st, 'edit', DANA, { field: 'slotsLost', value: 2 }));
    step(cop(st, 'skillAdd', DANA, { name: 'Knitting', stat: 'DEX', rank: 1 }));
    step(cop(st, 'skillRemove', DANA, { name: 'Knitting' }));
    step(cop(st, 'reminderAdd', DANA, { text: 'Minor Injury', on: false }));
    step(cop(st, 'reminderToggle', DANA, { index: 0, on: true }));
    step(cop(st, 'reminderClear', DANA, { index: 0 }));
    step(cop(st, 'customWeapon', GSAM, { name: 'Tuba Swing', die: '1d6', stat: 'STR', range: 'Melee' }));
    step(pop('import', { codes: [extraCode] }));
    const newId = st.crawlers[st.crawlers.length - 1].rec.id;
    step(pop('claim', { cid: newId }), { actor: p2 });
    step(pop('release', { cid: newId }));
    step(pop('remove', { cid: newId }));
    step(pop('rename', { name: 'Night Shift' }));
    // refusals too: they must not reach for the clock or Math.random either
    refuse(st, cop(st, 'adjust', DANA, { field: 'aiFavor', delta: 1 }), 'forbidden', { actor: p1 });
    refuse(st, cop(st, 'damage', DANA, { amount: 4, mode: 'normal' }, -1), 'stale');
    refuse(st, pop('import', { codes: ['not a crawler code'] }), 'invalid');
  });
});

/** A small seeded generator (mulberry32), so the random part below is repeatable. */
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

test('F2-AC2 F2-AC1 (review-F2) every refusal leaves state unchanged and the op unmutated, with no clock or Math.random', () => {
  // Ops chosen to be refused for each new rule, plus random ones from a fixed seed: each refusal is checked by
  // refuseAll (state, op and a deep-frozen copy), each applied op by apply (purity, version, ver).
  const rand = mulberry32(20261211);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  let st = owned([mk('dana', DANA, (x) => (x.state.aiFavor = 2)), mk('marcus', MARCUS), mk('rex', REX)]);
  withoutGlobals(() => {
    let refused = 0;
    for (let i = 0; i < 200; i++) {
      const cid = pick([DANA, MARCUS, REX]);
      const actor = pick([GM, p1, p1, p2]);
      const L = logs(st, cid);
      const logId = L.length ? pick(L).id : 'no-such-entry';
      const op = pick([
        () => cop(st, 'adjust', cid, { field: 'aiFavor', delta: pick([1, -1]) }),
        () => cop(st, 'edit', cid, { field: 'aiFavor', value: Math.floor(rand() * 6) }),
        () => cop(st, 'undo', cid, {}),
        () => cop(st, 'reroll', cid, { logId }),
        () => cop(st, 'damageTyped', cid, { logId, typed: { base: [5], rank: [1] } }),
        () => cop(st, 'degree', cid, { logId, degree: pick(['crit', 'success', 'fail', 'critfail']) }),
        () => cop(st, 'evadeResult', cid, { logId, degree: pick(['crit', 'fail', 'critfail']), ...EV }),
        () => rollOp(st, cid, pick(['evade', 'stat', 'skill']), pick(['Evade', 'STR', 'Survival'])),
        () => cop(st, 'round', cid, { action: pick(['combatOn', 'newRound', 'extraAction']) }),
        () => pop('claim', { cid }),
        () => pop('rename', { name: pick(['  ', ' Tuesday ', 'x'.repeat(41)]) }),
        () => cop(st, 'skillAdd', cid, { name: pick(['heal', 'Heal']), stat: 'INT', rank: pick([1, 2]) }),
        () => cop(st, 'edit', cid, { field: 'standingNote', value: 'n'.repeat(pick([10, 121])) }),
      ])();
      let code = null;
      try {
        A().applyOp(clone(st), clone(op), ctxOf({ actor, rng: mulberry32(i) }));
      } catch (e) {
        code = e.message;
      }
      assert.ok(code === null || REJECTED.includes(code), `step ${i} ${op.type}: "${code}" is a rejected code`);
      if (code) {
        refuseAll(st, op, code, { actor, rng: mulberry32(i) });
        refused++;
      } else st = apply(st, op, { actor, rng: mulberry32(i) }).state;
      for (const c of st.crawlers) assert.ok(c.rec.state.aiFavor >= 0);
    }
    assert.ok(refused > 20, `the sequence exercised refusals (${refused})`);
  });
});
