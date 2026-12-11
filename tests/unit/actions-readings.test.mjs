// SPEC workstream F, slice F2: the "Lead readings from the F2 build" (docs/SPEC.md, F2, 11 Dec 2026), tested one by one
// against src/rules/actions.js (DCCActions). Written from docs/SPEC.md (F2 readings, op table, rejected codes),
// docs/TRACKER-UI.md (record shape, Heal cast, dup-replace, edit inputs, lead decisions), docs/RULES.md and DCCPlay
// (src/rules/play.js), which gives every expected number. Helpers follow tests/unit/actions.test.mjs.
//
// Readings tested here:
//   R1  `import` with optional `replace: cid`: exactly one code, keeps the id, one undo step (B1-AC4).
//   R2  `reroll` with optional `typed: { d20 }` for a typed attack (B8, B9-AC1).
//   R3  Casting Heal is a `roll` with kind `spell`, name `Heal`: no d20, no log entry, refused `mana` or `dying` (B5-AC5).
//   R4  `edit` fields: slotsLost (0..10), standing, standingNote, name, no, species, pronouns, statBase:<STAT>,
//       statEnh:<STAT>, skillRank:<name>, skillTick:<name> (B15). (level..mana and skillRank are in actions.test.mjs.)
//   R5  A result lists `dropped` log ids when a reroll or a miss removes a damage entry.
//   R6  In combat every roll spends a pip (B9-AC2).
//   R7  A trained Passive skill rolls without a tick; an untrained one (or rank 0) is refused invalid (B7).
//   Plus: prototype-pollution names refused, Object.prototype stays clean; determinism through ctx.rng / ctx.now.
// Readings of my own where the spec is still open (listed in the report):
//   - edit value types: numbers are whole numbers; text fields are strings with the DCCPlay.sanitize caps (40 for
//     name/no/species/pronouns, 400 for standingNote); skillTick takes a boolean.
//   - edit slotsLost behaves like DCCPlay.setSlots(rec, 10 - value) (TRACKER-UI: 0 slots starts Dying, > 0 ends it).
//   - edit statBase moves the enhanced score by the same amount (TRACKER-UI lead decision, fix round 1).
// Run: node --test tests/unit/actions-readings.test.mjs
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
const BAD_NAMES = ['__proto__', 'constructor', 'prototype'];

// ---------------------------------------------------------------- fixtures (as in actions.test.mjs)
const NOW_MS = Date.UTC(2026, 11, 10, 20, 0, 0);
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const clone = (o) => JSON.parse(JSON.stringify(o));
const face = (f, sides) => (f - 0.5) / sides;
const constRng = (v) => () => v;
const faceRng = (f) => constRng(face(f, 20));
const MAX_RNG = constRng(0.999999);
const MIN_RNG = constRng(0);
const NO_RNG = () => {
  throw new Error('ctx.rng was called, but this op rolls no app dice');
};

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
const ver = (state, cid) => find(state, cid).ver;
const logs = (state, cid) => (state.logs && state.logs[cid]) || [];
const undos = (state, cid) => (state.undo && state.undo[cid]) || [];
const entry = (state, cid, id) => logs(state, cid).find((e) => e.id === id);
const skillOf = (r, n) => r.skills.find((k) => k.n === n);
const statModOf = (r, stat) => P.derive(r).mods[stat] || 0;

let opSeq = 0;
function cop(state, type, cid, fields = {}, base) {
  const c = find(state, cid);
  return { opId: `op-${++opSeq}-rd`, type, cid, base: base !== undefined ? base : c ? c.ver : 0, ...fields };
}
const pop = (type, fields = {}) => ({ opId: `op-${++opSeq}-rd`, type, ...fields });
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
const dropped = (out) => (out.result && Array.isArray(out.result.dropped) ? out.result.dropped : []);

// ================================================================ R1 import with replace (B1-AC4)
test('F2-AC1 (reading) B1-AC4 import replace: a DCT1. code replaces the crawler in place, keeping its id', () => {
  const src = mk('dana', 'cdanasrc', (x) => {
    x.state.slotsLost = 3;
    x.state.mana = 2;
    x.identity.pronouns = 'she/her';
  });
  const st = party();
  const out = apply(st, pop('import', { codes: [P.exportCode(src)], replace: DANA }));
  assert.equal(out.state.crawlers.length, st.crawlers.length, 'replace adds no crawler');
  const r = rec(out.state, DANA);
  assert.equal(r.id, DANA, 'the id is kept');
  assert.equal(r.state.slotsLost, 3);
  assert.equal(r.state.mana, 2);
  assert.deepEqual(r.identity, src.identity);
  assert.ok(!out.state.crawlers.some((c) => c.rec.id === 'cdanasrc'), "the code's old id is not used");
  assert.deepEqual(out.changed, [DANA], 'only the replaced crawler changed');
  assert.equal(ver(out.state, DANA), out.state.version);
  assert.deepEqual(rec(out.state, MARCUS), rec(st, MARCUS), 'other crawlers untouched');
});

test('F2-AC1 (reading) B1-AC4 import replace: a DCC5. code rebuilds the crawler fresh (DCCPlay.fromCode), same id', () => {
  let st = party();
  st = apply(st, cop(st, 'damage', DANA, { amount: 8, mode: 'normal' })).state;
  assert.equal(rec(st, DANA).state.slotsLost, 4);
  const out = apply(st, pop('import', { codes: [CODE.dana], replace: DANA }));
  const r = rec(out.state, DANA);
  const want = P.fromCode(CODE.dana, { now: NOW_MS, id: DANA });
  for (const k of ['identity', 'stats', 'skills', 'attacks', 'state', 'origin']) assert.deepEqual(r[k], want[k]);
});

test('F2-AC1 (reading) B3-AC5 import replace is one undo step: one undo brings the old record back', () => {
  let st = party();
  st = apply(st, cop(st, 'damage', DANA, { amount: 4, mode: 'normal' })).state;
  const old = clone(rec(st, DANA));
  const nUndo = undos(st, DANA).length;
  st = apply(st, pop('import', { codes: [CODE.dana], replace: DANA })).state;
  assert.equal(undos(st, DANA).length, nUndo + 1, 'replace adds exactly one undo step');
  const out = apply(st, cop(st, 'undo', DANA, {}));
  assert.deepEqual(rec(out.state, DANA), old, 'undo restores the replaced record');
  assert.equal(undos(out.state, DANA).length, nUndo);
});

test('F2-AC1 (reading) import replace at the 12-crawler cap applies (it adds no crawler)', () => {
  const twelve = [];
  for (let i = 0; i < 12; i++) twelve.push(mk('dana', `cd${i}`, (x) => (x.identity.no = String(1000000 + i))));
  const st = party(twelve);
  const out = apply(st, pop('import', { codes: [CODE.rex], replace: 'cd5' }));
  assert.equal(out.state.crawlers.length, 12);
  assert.equal(rec(out.state, 'cd5').identity.name, 'Rex');
});

test('F2-AC2 (reading) import replace: two codes, no code, a bad code or a non-string id is refused invalid', () => {
  const st = party();
  for (const codes of [[CODE.dana, CODE.rex], [], ['not a crawler code'], ['DCT1.e30='], ['DCC5.' + 'A'.repeat(20001)]])
    refuse(st, pop('import', { codes, replace: DANA }), 'invalid');
  for (const replace of [7, null, { id: DANA }, [DANA], ''])
    refuse(st, pop('import', { codes: [CODE.dana], replace }), ['invalid', 'not_found']);
});

test('F2-AC2 (reading) import replace of a crawler not in the party is refused not_found (or invalid)', () => {
  const st = party();
  refuse(st, pop('import', { codes: [CODE.dana], replace: 'cnobody' }), ['not_found', 'invalid']);
  for (const name of BAD_NAMES)
    refuse(st, pop('import', { codes: [CODE.dana], replace: name }), ['not_found', 'invalid']);
});

// ================================================================ R2 reroll with typed d20 (B8, B9-AC1)
test('F2-AC1 (reading) B9-AC1 B8-AC1 reroll typed: the typed d20 replaces the roll, first keeps the old, no app dice', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', { typed: { d20: [5] } });
  const out = apply(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id, typed: { d20: [16] } }), { rng: NO_RNG });
  const e = entry(out.state, DANA, r1.id);
  assert.ok(e, 'the rerolled entry keeps its id');
  assert.deepEqual(e.dice, [16]);
  assert.equal(e.kept, 16);
  assert.equal(e.total, 16 + 3 + 3);
  assert.deepEqual(e.first, [5]);
  assert.equal(e.typed, true, 'B8-AC2 a typed reroll is logged typed');
  assert.ok(e.reroll, 'marked as an AI Favor reroll');
  assert.equal(rec(out.state, DANA).state.aiFavor, 0, 'the reroll spends 1 AI Favor');
});

test('F2-AC1 (reading) B9-AC1 reroll typed with Advantage takes two values and keeps the higher', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', { adv: true, typed: { d20: [3, 5] } });
  const out = apply(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id, typed: { d20: [9, 17] } }), {
    rng: NO_RNG,
  });
  const e = entry(out.state, DANA, r1.id);
  assert.equal(e.kept, 17);
  assert.equal(e.total, 17 + 6);
  assert.deepEqual(e.first, [3, 5]);
});

test('F2-AC2 (reading) B8-AC2 reroll typed: a d20 out of 1..20, not whole, or the wrong count is refused invalid', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', { typed: { d20: [5] } });
  for (const d20 of [[0], [21], [2.5], [-1], [], [4, 6], ['7']])
    refuse(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id, typed: { d20 } }), 'invalid');
  for (const typed of [null, 5, { d20: 5 }])
    refuse(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id, typed }), 'invalid');
  // An extra `total` in typed: unknown keys are refused by schema.js (F3-AC12); applyOp may refuse it or ignore it,
  // but the total must come from the server (F2-AC4).
  try {
    const out = A().applyOp(
      r1.state,
      cop(r1.state, 'reroll', DANA, { logId: r1.id, typed: { d20: [5], total: 25 } }),
      ctxOf(),
    );
    assert.equal(entry(out.state, DANA, r1.id).total, 5 + 6, 'the total is computed, never read from the op');
  } catch (e) {
    assert.equal(e.message, 'invalid');
  }
  const adv = doRoll(party(), DANA, 'attack', 'Warhammer', { adv: true, typed: { d20: [3, 5] } });
  refuse(adv.state, cop(adv.state, 'reroll', DANA, { logId: adv.id, typed: { d20: [9] } }), 'invalid');
});

test('F2-AC2 (reading) B9-AC1 reroll typed is refused on a natural 1, at 0 AI Favor, a second time; unknown id not_found', () => {
  const nat1 = doRoll(party(), DANA, 'attack', 'Warhammer', { typed: { d20: [1] } });
  refuse(nat1.state, cop(nat1.state, 'reroll', DANA, { logId: nat1.id, typed: { d20: [12] } }), 'invalid');
  const zero = party([mk('dana', DANA, (x) => (x.state.aiFavor = 0))]);
  const z1 = doRoll(zero, DANA, 'attack', 'Warhammer', { typed: { d20: [5] } });
  refuse(z1.state, cop(z1.state, 'reroll', DANA, { logId: z1.id, typed: { d20: [12] } }), 'invalid');
  const rich = party([mk('dana', DANA, (x) => (x.state.aiFavor = 3))]);
  const r1 = doRoll(rich, DANA, 'attack', 'Warhammer', { typed: { d20: [5] } });
  const once = apply(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id, typed: { d20: [9] } })).state;
  assert.equal(rec(once, DANA).state.aiFavor, 2);
  refuse(once, cop(once, 'reroll', DANA, { logId: r1.id, typed: { d20: [14] } }), 'invalid');
  refuse(once, cop(once, 'reroll', DANA, { logId: 'no-such-entry', typed: { d20: [14] } }), 'not_found');
});

// ================================================================ R3 casting Heal (B5-AC5)
const castHeal = (st, cid, fields = {}) => rollOp(st, cid, 'spell', 'Heal', fields);

test('F2-AC1 (reading) B5-AC5 casting Heal: 1 mana, +2 slots, no d20, no log entry, no tick', () => {
  const st = party([mk('dana', DANA, (x) => (x.state.slotsLost = 4))]);
  const out = apply(st, castHeal(st, DANA), { rng: NO_RNG });
  const r = rec(out.state, DANA);
  assert.equal(r.state.slotsLost, 2, 'Heal restores 2 slots');
  assert.equal(r.state.mana, 4, 'Heal costs 1 mana');
  assert.equal(skillOf(r, 'Heal').tick, false, 'B7-AC1 Heal is never ticked');
  assert.deepEqual(out.log, [], 'casting Heal adds no log entry');
  assert.deepEqual(logs(out.state, DANA), logs(st, DANA));
  assert.deepEqual(out.changed, [DANA]);
});

test('F2-AC1 (reading) B4-AC1 casting Heal never goes above 10 slots', () => {
  const st = party([mk('dana', DANA, (x) => (x.state.slotsLost = 1))]);
  const r = rec(apply(st, castHeal(st, DANA), { rng: NO_RNG }).state, DANA);
  assert.equal(r.state.slotsLost, 0);
  assert.equal(r.state.mana, 4);
});

test('F2-AC1 (reading) B3-AC5 casting Heal is undone in one step', () => {
  let st = party([mk('dana', DANA, (x) => (x.state.slotsLost = 4))]);
  const old = clone(rec(st, DANA));
  st = apply(st, castHeal(st, DANA)).state;
  assert.deepEqual(rec(apply(st, cop(st, 'undo', DANA, {})).state, DANA), old);
});

test('F2-AC2 (reading) B5-AC4 casting Heal with 0 mana is refused mana, nothing changes', () => {
  const st = party([
    mk('dana', DANA, (x) => {
      x.state.slotsLost = 4;
      x.state.mana = 0;
    }),
  ]);
  refuse(st, castHeal(st, DANA), 'mana');
});

test('F2-AC2 (reading) B5-AC5 B3-AC4 a Dying crawler cannot cast Heal: refused dying', () => {
  const st = party([
    mk('dana', DANA, (x) => {
      x.state.slotsLost = 10;
      x.state.dying = 2;
    }),
  ]);
  refuse(st, castHeal(st, DANA), 'dying');
  const dead = party([
    mk('dana', DANA, (x) => {
      x.state.slotsLost = 10;
      x.state.dying = 0;
      x.state.dead = true;
    }),
  ]);
  refuse(dead, castHeal(dead, DANA), ['dying', 'invalid']);
});

test('F2-AC2 (reading) B7-AC3 Heal untrained, or by a crawler without Heal, is refused (invalid or not_found)', () => {
  const st = party([mk('dana', DANA, (x) => (x.skills = x.skills.filter((k) => k.n !== 'Heal')))]);
  refuse(st, castHeal(st, DANA), ['invalid', 'not_found']);
  refuse(st, castHeal(st, DANA, { untrained: true }), 'invalid');
  const st2 = party();
  refuse(st2, castHeal(st2, DANA, { untrained: true }), 'invalid');
});

// ================================================================ R4 edit fields (B15)
const editOp = (st, cid, field, value) => cop(st, 'edit', cid, { field, value });

test('F2-AC1 (reading) B15-AC1 edit slotsLost 0..10 matches DCCPlay.setSlots (10 starts Dying, less ends it)', () => {
  const st = party();
  for (const v of [0, 4, 10]) {
    const r = rec(apply(st, editOp(st, DANA, 'slotsLost', v)).state, DANA);
    const want = P.setSlots(rec(st, DANA), 10 - v);
    assert.equal(r.state.slotsLost, v);
    assert.equal(r.state.dying, want.state.dying, `slotsLost ${v}: dying as DCCPlay.setSlots`);
  }
  const dying = party([
    mk('dana', DANA, (x) => {
      x.state.slotsLost = 10;
      x.state.dying = 2;
    }),
  ]);
  assert.equal(rec(apply(dying, editOp(dying, DANA, 'slotsLost', 7)).state, DANA).state.dying, null);
  for (const bad of [-1, 11, 2.5, '4', null, true]) refuse(st, editOp(st, DANA, 'slotsLost', bad), 'invalid');
});

test('F2-AC1 (reading) B14-AC2 edit standing -99..99 sets the standing modifier, which every check then uses', () => {
  const st = party();
  const s1 = apply(st, editOp(st, DANA, 'standing', -2)).state;
  assert.equal(rec(s1, DANA).state.standing.v, -2);
  const { e } = doRoll(s1, DANA, 'stat', 'STR', {}, { rng: faceRng(10) });
  assert.equal(e.total, 10 + 3 - 2);
  apply(st, editOp(st, DANA, 'standing', 99));
  apply(st, editOp(st, DANA, 'standing', -99));
  for (const bad of [-100, 100, 0.5, '-2', null]) refuse(st, editOp(st, DANA, 'standing', bad), 'invalid');
});

// The spec gives no cap for standingNote. DCCPlay.sanitize allows 400; a reminder text is capped at 120. Tested:
// 120 applies, over 400 is refused. The 121..400 band is an open question for the lead (see the report).
test('F2-AC1 (reading) B14-AC2 edit standingNote sets the note (text of 120 applies, over 400 refused), keeping the value', () => {
  let st = party();
  st = apply(st, editOp(st, DANA, 'standing', -2)).state;
  const r = rec(apply(st, editOp(st, DANA, 'standingNote', 'Bad knee')).state, DANA);
  assert.deepEqual(r.state.standing, { v: -2, note: 'Bad knee' });
  apply(st, editOp(st, DANA, 'standingNote', 'x'.repeat(120)));
  for (const bad of ['x'.repeat(401), 5, null, ['a']]) refuse(st, editOp(st, DANA, 'standingNote', bad), 'invalid');
});

for (const [field, value] of [
  ['name', 'Dana Prime'],
  ['no', '2041188'],
  ['species', 'Half-orc'],
  ['pronouns', 'they/them'],
]) {
  test(`F2-AC1 (reading) B15-AC1 edit ${field}: sets identity.${field} (text up to 40); longer or not text is refused invalid`, () => {
    const st = party();
    const out = apply(st, editOp(st, DANA, field, value));
    assert.equal(rec(out.state, DANA).identity[field], value);
    apply(st, editOp(st, DANA, field, 'y'.repeat(40)));
    for (const bad of ['y'.repeat(41), 7, null, { v: value }, [value]])
      refuse(st, editOp(st, DANA, field, bad), 'invalid');
  });
}

test('F2-AC1 (reading) B3-AC5 an identity edit is one undo step', () => {
  let st = party();
  const old = clone(rec(st, DANA));
  st = apply(st, editOp(st, DANA, 'name', 'Dana Prime')).state;
  assert.deepEqual(rec(apply(st, cop(st, 'undo', DANA, {})).state, DANA), old);
});

test('F2-AC1 (reading) B20-AC1 edit statBase:<STAT> sets the base and moves the enhanced score by the same amount', () => {
  const st = party(); // Dana STR 6/6
  const r = rec(apply(st, editOp(st, DANA, 'statBase:STR', 8)).state, DANA);
  assert.equal(r.stats.STR.base, 8);
  assert.equal(r.stats.STR.enh, 8, 'TRACKER-UI lead decision: the enhanced score moves by the same amount');
  const gear = party([mk('dana', DANA, (x) => (x.stats.STR.enh = 9))]); // 6 base, 9 with gear
  const r2 = rec(apply(gear, editOp(gear, DANA, 'statBase:STR', 7)).state, DANA);
  assert.deepEqual(r2.stats.STR, { base: 7, enh: 10 });
});

test('F2-AC1 (reading) B15-AC3 B20-AC1 edit statEnh:<STAT> drives the mod, slot value and Evade', () => {
  let st = party([mk('dana', DANA)]);
  st = apply(st, editOp(st, DANA, 'statEnh:CON', 6)).state; // CON mod +3, slot value 3
  const r = rec(st, DANA);
  assert.equal(r.stats.CON.enh, 6);
  assert.equal(r.stats.CON.base, 4, 'the base score is left alone');
  assert.equal(P.derive(r).slotValue, 3);
  const hit = apply(st, cop(st, 'damage', DANA, { amount: 9, mode: 'normal' })).state;
  assert.equal(rec(hit, DANA).state.slotsLost, 3, '9 damage at slot value 3: 3 slots');
  st = apply(st, editOp(st, DANA, 'statEnh:DEX', 10)).state; // DEX mod +4
  const { e } = doRoll(st, DANA, 'evade', 'Evade', {}, { rng: faceRng(10) });
  assert.equal(e.total, 10 + 4);
});

test('F2-AC1 (reading) B4-AC3 B15-AC3 lowering INT keeps mana within the new max', () => {
  const st = party([mk('dana', DANA)]); // INT 5, mana 5
  const r = rec(apply(st, editOp(st, DANA, 'statEnh:INT', 2)).state, DANA);
  assert.equal(P.derive(r).maxMana, 2);
  assert.ok(r.state.mana >= 0 && r.state.mana <= 2, `mana ${r.state.mana} stays within 0..2`);
});

test('F2-AC2 (reading) B15-AC1 edit statBase / statEnh: outside 0..999, not whole, or an unknown stat is refused invalid', () => {
  const st = party();
  for (const field of ['statBase:STR', 'statEnh:STR'])
    for (const bad of [-1, 1000, 2.5, '6', null]) refuse(st, editOp(st, DANA, field, bad), 'invalid');
  for (const field of ['statBase:LUCK', 'statEnh:str', 'statBase:', 'statEnh', 'statBase:STR:x'])
    refuse(st, editOp(st, DANA, field, 5), 'invalid');
});

test('F2-AC1 (reading) B7-AC1 edit skillTick:<name> sets and clears the advancement tick', () => {
  let st = party();
  st = apply(st, editOp(st, DANA, 'skillTick:Survival', true)).state;
  assert.equal(skillOf(rec(st, DANA), 'Survival').tick, true);
  st = apply(st, editOp(st, DANA, 'skillTick:Survival', false)).state;
  assert.equal(skillOf(rec(st, DANA), 'Survival').tick, false);
});

test('F2-AC2 (reading) edit skillTick: a non-boolean value is refused invalid; a skill not on the sheet is refused', () => {
  const st = party();
  for (const bad of ['yes', null, 2, {}]) refuse(st, editOp(st, DANA, 'skillTick:Survival', bad), 'invalid');
  refuse(st, editOp(st, DANA, 'skillTick:Stealth', true), ['invalid', 'not_found']);
  refuse(st, editOp(st, DANA, 'skillTick:', true), ['invalid', 'not_found']);
});

// ================================================================ R5 dropped damage entries
test('F2-AC1 (reading) B6-AC3 a miss called after a hit drops the damage entry; result.dropped lists its id', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', {}, { rng: faceRng(12) });
  const hit = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG });
  const dmg = hit.log.find((x) => x.kind === 'damage');
  assert.ok(dmg && dmg.id !== undefined, 'the hit added a damage entry with an id');
  const miss = apply(hit.state, cop(hit.state, 'degree', DANA, { logId: r1.id, degree: 'fail' }));
  assert.equal(entry(miss.state, DANA, r1.id).degree, 'fail');
  assert.equal(entry(miss.state, DANA, dmg.id), undefined, 'the damage entry is gone from the log');
  assert.ok(dropped(miss).includes(dmg.id), `result.dropped lists ${dmg.id} (got ${JSON.stringify(miss.result)})`);
  assert.deepEqual(damageEntries(miss.state, DANA), []);
});

test('F2-AC1 (reading) B9-AC1 a reroll that turns a hit into a miss drops the damage entry; result.dropped lists it', () => {
  // Target 10: d20 12 + 6 = 18 hits; the reroll shows 3: 3 + 6 = 9, a Near Miss, so no damage may stand.
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', { target: 10 }, { rng: faceRng(12) });
  assert.equal(r1.e.degree, 'success');
  let st = r1.state;
  if (damageEntries(st, DANA).length === 0)
    st = apply(st, cop(st, 'degree', DANA, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG }).state;
  const dmg = damageEntries(st, DANA);
  assert.equal(dmg.length, 1, 'the hit has one damage entry');
  const out = apply(st, cop(st, 'reroll', DANA, { logId: r1.id }), { rng: faceRng(3) });
  const e = entry(out.state, DANA, r1.id);
  assert.equal(e.total, 9);
  assert.equal(e.degree, 'near', 'with a target the degree is recomputed (DCCPlay.degree)');
  assert.equal(entry(out.state, DANA, dmg[0].id), undefined, 'the damage entry is gone');
  assert.ok(dropped(out).includes(dmg[0].id), `result.dropped lists ${dmg[0].id} (got ${JSON.stringify(out.result)})`);
});

test('F2-AC1 (reading) result.dropped is empty or absent when nothing is removed, and only names removed entries', () => {
  const r1 = doRoll(party(), DANA, 'skill', 'Survival', {}, { rng: faceRng(5) });
  assert.deepEqual(dropped(r1.out), []);
  const out = apply(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id }), { rng: faceRng(15) });
  assert.deepEqual(dropped(out), [], 'a reroll with no damage entry drops nothing');
  for (const id of dropped(out)) assert.ok(entry(r1.state, DANA, id) && !entry(out.state, DANA, id));
});

// ================================================================ R6 pips on every roll in combat (B9-AC2)
for (const [label, cid, kind, name, fields] of [
  ['attack', DANA, 'attack', 'Warhammer', {}],
  ['spell', MARCUS, 'spell', 'Fire Fingers', {}],
  ['stat check', DANA, 'stat', 'STR', {}],
  ['trained skill', DANA, 'skill', 'Survival', {}],
  ['untrained skill', DANA, 'skill', 'Stealth', { untrained: true }],
  ['trained Passive skill', MARCUS, 'skill', 'Aiming', {}],
  ['typed roll', DANA, 'skill', 'Survival', { typed: { d20: [11] } }],
]) {
  test(`F2-AC1 (reading) B9-AC2 in combat a ${label} roll spends one pip; out of combat none`, () => {
    let st = party();
    const out0 = apply(st, rollOp(st, cid, kind, name, fields), { rng: faceRng(10) });
    assert.equal(rec(out0.state, cid).state.actions, 2, 'out of combat no pip is spent');
    st = apply(st, cop(st, 'round', cid, { action: 'combatOn' })).state;
    const out1 = apply(st, rollOp(st, cid, kind, name, fields), { rng: faceRng(10) });
    assert.equal(rec(out1.state, cid).state.actions, 1);
  });
}

test('F2-AC1 (reading) B9-AC2 casting Heal in combat spends one pip; out of combat none', () => {
  let st = party([mk('dana', DANA, (x) => (x.state.slotsLost = 4))]);
  assert.equal(rec(apply(st, castHeal(st, DANA)).state, DANA).state.actions, 2);
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOn' })).state;
  assert.equal(rec(apply(st, castHeal(st, DANA)).state, DANA).state.actions, 1);
});

// ================================================================ R7 trained Passive skill (B7)
test('F2-AC1 (reading) B7-AC1 a trained Passive skill rolls d20 + rank + stat mod and is not ticked', () => {
  const st = party();
  const k = skillOf(rec(st, MARCUS), 'Aiming');
  const { out, e } = doRoll(st, MARCUS, 'skill', 'Aiming', {}, { rng: faceRng(11) });
  assert.equal(e.total, 11 + k.rk + statModOf(rec(st, MARCUS), k.st));
  assert.equal(e.total, 11 + 2, 'Aiming rank 2, no stat');
  assert.equal(skillOf(rec(out.state, MARCUS), 'Aiming').tick, false, 'a Passive skill gets no tick');
  const g = doRoll(party(), GSAM, 'skill', 'Dodge', {}, { rng: faceRng(9) });
  assert.equal(g.e.total, 9 + 2);
  assert.equal(skillOf(rec(g.state, GSAM), 'Dodge').tick, false);
});

test('F2-AC2 (reading) B7-AC3 an untrained Passive skill, or one at rank 0, is refused invalid', () => {
  const st = party();
  refuse(st, rollOp(st, MARCUS, 'skill', 'Aiming', { untrained: true }), 'invalid');
  refuse(st, rollOp(st, DANA, 'skill', 'Aiming', { untrained: true }), 'invalid');
  const zero = party([mk('marcus', MARCUS, (x) => (skillOf(x, 'Aiming').rk = 0))]);
  refuse(zero, rollOp(zero, MARCUS, 'skill', 'Aiming'), 'invalid');
});

// ================================================================ prototype pollution
const protoSnapshot = () => ({
  obj: Object.getOwnPropertyNames(Object.prototype).sort(),
  arr: Object.getOwnPropertyNames(Array.prototype).sort(),
  fn: Object.getOwnPropertyNames(Function.prototype).sort(),
});
function assertClean(before) {
  assert.deepEqual(protoSnapshot(), before, 'Object/Array/Function prototypes gained or lost a property');
  const probe = {};
  for (const k of ['polluted', 'tick', 'rk', 'v', 'base', 'enh', 'x'])
    assert.equal(probe[k], undefined, `Object.prototype.${k} was set`);
}

test('F2-AC2 (reading) skill names __proto__, constructor, prototype are refused for roll, skillAdd and skillRemove', () => {
  const before = protoSnapshot();
  const st = party();
  for (const name of BAD_NAMES) {
    for (const kind of ['skill', 'attack', 'spell'])
      for (const untrained of [false, true])
        refuse(st, rollOp(st, DANA, kind, name, { untrained }), ['invalid', 'not_found']);
    refuse(st, cop(st, 'skillAdd', DANA, { name, stat: 'STR', rank: 1 }), 'invalid');
    refuse(st, cop(st, 'skillRemove', DANA, { name }), ['invalid', 'not_found']);
    refuse(st, cop(st, 'customWeapon', GSAM, { name, die: '1d6', stat: 'STR', range: 'Melee' }), [
      'invalid',
      'not_found',
    ]);
  }
  assertClean(before);
});

test('F2-AC2 (reading) edit fields naming __proto__, constructor, prototype are refused and pollute nothing', () => {
  const before = protoSnapshot();
  const st = party();
  const fields = [];
  for (const name of BAD_NAMES)
    fields.push(name, `skillRank:${name}`, `skillTick:${name}`, `statBase:${name}`, `statEnh:${name}`);
  for (const field of fields) {
    for (const value of [1, true, { polluted: true, tick: true }])
      refuse(st, editOp(st, DANA, field, value), ['invalid', 'not_found']);
  }
  for (const field of ['statBase:toString', 'statEnh:hasOwnProperty', 'skillRank:toString', 'skillTick:valueOf'])
    refuse(st, editOp(st, DANA, field, 1), ['invalid', 'not_found']);
  assertClean(before);
});

test('F2-AC2 (reading) ops parsed from JSON with own "__proto__" keys are refused and pollute nothing', () => {
  const before = protoSnapshot();
  const st = party();
  const b = ver(st, DANA);
  const texts = [
    `{"opId":"op-pp1-rd","type":"edit","cid":"${DANA}","base":${b},"field":"__proto__","value":{"polluted":true}}`,
    `{"opId":"op-pp2-rd","type":"skillAdd","cid":"${DANA}","base":${b},"name":"__proto__","stat":"STR","rank":1}`,
    `{"opId":"op-pp3-rd","type":"roll","cid":"${DANA}","base":${b},"kind":"skill","name":"__proto__",` +
      `"untrained":true,"adv":false,"dis":false,"mod":0,"target":null}`,
    `{"opId":"op-pp4-rd","type":"import","codes":["${CODE.dana}"],"replace":"__proto__"}`,
    `{"opId":"op-pp5-rd","type":"__proto__","cid":"${DANA}","base":${b}}`,
  ];
  for (const t of texts) refuse(st, JSON.parse(t), ['invalid', 'not_found']);
  // An op that does apply, carrying an extra own __proto__ key, must still leave the prototypes clean.
  const op = JSON.parse(
    `{"opId":"op-pp6-rd","type":"edit","cid":"${DANA}","base":${b},"field":"level","value":2,"__proto__":{"polluted":1}}`,
  );
  try {
    A().applyOp(st, op, ctxOf());
  } catch (e) {
    assert.ok(REJECTED.includes(e.message));
  }
  assertClean(before);
});

// ================================================================ purity and determinism over the readings
/** A sequence using every reading; returns the final state and each outcome. */
function readingsSequence(seed, nowBase) {
  let a = seed >>> 0;
  const rng = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let n = 0;
  let st = party([
    mk('dana', DANA, (x) => {
      x.state.aiFavor = 5;
      x.state.slotsLost = 3;
    }),
    mk('marcus', MARCUS),
  ]);
  const trace = [];
  const step = (make) => {
    const op = { opId: `op-${n}-seq`, ...make(st) };
    const frozen = deepFreeze(clone(st));
    try {
      const out = A().applyOp(frozen, op, { rng, now: () => nowBase + n * 1000, actor: GM });
      st = out.state;
      trace.push({ ok: true, changed: out.changed, log: out.log, result: out.result });
    } catch (e) {
      trace.push({ ok: false, code: e && e.message });
    }
    n++;
  };
  const lastD20 = (s, cid) => {
    const d = logs(s, cid).filter((e) => e.kind === 'd20');
    return d.length ? d[d.length - 1].id : 'none';
  };
  step((s) => cop(s, 'round', DANA, { action: 'combatOn' }));
  step((s) => rollOp(s, DANA, 'attack', 'Warhammer', { target: 12 }));
  step((s) => cop(s, 'degree', DANA, { logId: lastD20(s, DANA), degree: 'success' }));
  step((s) => cop(s, 'reroll', DANA, { logId: lastD20(s, DANA) }));
  step((s) => rollOp(s, DANA, 'attack', 'Warhammer', { typed: { d20: [4] } }));
  step((s) => cop(s, 'reroll', DANA, { logId: lastD20(s, DANA), typed: { d20: [18] } }));
  step((s) => castHeal(s, DANA));
  step((s) => cop(s, 'edit', DANA, { field: 'statEnh:CON', value: 7 }));
  step((s) => cop(s, 'edit', DANA, { field: 'standing', value: -1 }));
  step((s) => cop(s, 'edit', DANA, { field: 'skillTick:Survival', value: true }));
  step((s) => rollOp(s, MARCUS, 'skill', 'Aiming'));
  step(() => pop('import', { codes: [CODE.dana], replace: MARCUS }));
  step((s) => cop(s, 'undo', MARCUS, {}));
  step((s) => cop(s, 'edit', DANA, { field: '__proto__', value: { polluted: true } }));
  return { state: st, trace };
}
function withLeakyGlobals(value, fn) {
  const [mr, dn] = [Math.random, Date.now];
  Math.random = () => value;
  Date.now = () => Math.floor(value * 1e12);
  try {
    return fn();
  } finally {
    Math.random = mr;
    Date.now = dn;
  }
}

test('F2-AC1 (reading) F2-AC7 the readings sequence is deterministic: dice only from ctx.rng, time only from ctx.now', () => {
  const before = protoSnapshot();
  const a = withLeakyGlobals(0.13, () => readingsSequence(4242, NOW_MS));
  const b = withLeakyGlobals(0.91, () => readingsSequence(4242, NOW_MS));
  assert.deepEqual(a.trace, b.trace);
  assert.deepEqual(a.state, b.state, 'Math.random or Date.now leaked into the state');
  assert.ok(
    a.trace.slice(0, 13).every((t) => t.ok),
    `every reading op in the sequence applies: ${JSON.stringify(a.trace.map((t) => t.code || 'ok'))}`,
  );
  assert.equal(a.trace[13].ok, false, 'the __proto__ edit is refused');
  assert.equal(a.state.version, party().version + 13);
  const c = readingsSequence(4242, NOW_MS + 5_000_000);
  const tA = logs(a.state, DANA).map((e) => e.t);
  const tC = logs(c.state, DANA).map((e) => e.t);
  assert.ok(tA.length > 0);
  assert.ok(
    tA.every((t, i) => t !== tC[i]),
    'log times come from ctx.now',
  );
  assert.ok(
    logs(a.state, DANA).every((e) => typeof e.t === 'number' && e.t >= NOW_MS && e.t < NOW_MS + 20000),
    'log t stores ctx.now() epoch ms (F2 reading)',
  );
  assertClean(before);
});

test('F2-AC1 (reading) a heal cast, a typed reroll and an import replace never mutate a deep-frozen state', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', { typed: { d20: [5] } });
  const st = deepFreeze(clone({ ...r1.state }));
  st.crawlers.forEach((c) => assert.ok(Object.isFrozen(c.rec)));
  const ops = [
    castHeal(st, DANA),
    cop(st, 'reroll', DANA, { logId: r1.id, typed: { d20: [12] } }),
    pop('import', { codes: [CODE.dana], replace: DANA }),
    cop(st, 'edit', DANA, { field: 'statBase:STR', value: 9 }),
    cop(st, 'edit', DANA, { field: 'skillTick:Warhammer', value: false }),
  ];
  for (const op of ops) {
    try {
      A().applyOp(st, op, ctxOf());
    } catch (e) {
      assert.fail(`${op.type} on a frozen state threw ${e && e.message} (mutation?)`);
    }
  }
});

test('F2-AC2 (reading) refusals of the new fields do not depend on the actor seat or the clock', () => {
  const st = party();
  const p1 = { role: 'player', seat: 'seat-p1', label: 'Dana (sample)' };
  refuse(st, editOp(st, DANA, 'slotsLost', 11), 'invalid', { actor: p1, now: () => 0 });
  refuse(st, cop(st, 'reroll', DANA, { logId: 'nope', typed: { d20: [3] } }), 'not_found', { actor: p1 });
  refuse(st, castHeal(st, DANA, { untrained: true }), 'invalid', { actor: p1, rng: MIN_RNG });
});
