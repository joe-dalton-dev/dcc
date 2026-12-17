// SPEC workstream F, slice F2 ("Shared play actions"): src/rules/actions.js (DCCActions).
// Written from docs/SPEC.md (F decisions, "Interfaces", the op table, the `rejected` codes, the caps table, F2-AC1..AC7),
// the stage 1 ACs the op table names (B3..B20), docs/RULES.md, docs/TRACKER-UI.md (lead decisions on stage 1
// behaviour) and DCCPlay (src/rules/play.js), which is the reference for every number: applyOp must give what the
// stage 1 rules give. Every test name starts with the AC id it checks.
//
// Contract read from the spec:
//   applyOp(state, op, ctx) -> { state, changed: [cid], log: [entry], result }   or throws Error(code)
//   state = { version, crawlers: [{ rec, ver, owner }], logs: { cid: [entry] }, undo: { cid: [{ rec, label, by }] } }
//   ctx   = { rng, now, actor: { role, seat, label } }; OPS lists the op types; newState(records, now).
// Readings where the spec is open (each is listed in the F2 test report for the lead):
//   - ctx.now is a function returning epoch milliseconds (like ctx.rng, a function); a log entry's `t` is that time,
//     as the number or its ISO string.
//   - actor.role is 'gm' or 'player' (CONTRACT below), and the log entry's `by` is actor.label.
//   - a log entry carries an `id`; the roll op's result may also give it as result.logId. degree / reroll /
//     evadeResult / damageTyped name that id. The damage roll for a hit is a new entry (kind 'damage') added by the
//     `degree` op.
//   - the `edit` field names for the B15-AC1 numbers are the record's own state keys (CONTRACT.EDIT below);
//     stat and identity field names are not pinned by the spec and are not tested here.
// Dice: ctx.rng is a fake (constant, alternating or seeded), so every run is the same. No network.
// Run: node --test tests/unit/actions.test.mjs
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
  assert.ok(A0 && typeof A0 === 'object', 'src/rules/actions.js must export the DCCActions object (module.exports)');
  assert.equal(typeof A0.applyOp, 'function', 'DCCActions.applyOp must be a function');
  assert.equal(typeof A0.newState, 'function', 'DCCActions.newState must be a function');
  return A0;
};

// ---------------------------------------------------------------- the contract, where the spec leaves a name open
const CONTRACT = {
  GM_ROLE: 'gm',
  PLAYER_ROLE: 'player',
  // B15-AC1 numbers, by the record's state key (docs/TRACKER-UI.md "Record"), with their ranges (DCCPlay.sanitize)
  EDIT: {
    level: { lo: 1, hi: 99 },
    floor: { lo: 1, hi: 99 },
    dr: { lo: 0, hi: 999 },
    evadeBuff: { lo: -99, hi: 99 },
    aiFavor: { lo: 0, hi: 999 },
    popularity: { lo: 0, hi: 999999 },
  },
};
// damageTyped's dice. The op table names them `base: [ints]` and `rank: [ints]`, but every crawler op also carries
// `base` (the version it was made from), so the two clash. Reading chosen: the dice go in `typed: { base, rank }`,
// the shape of roll's `typed: { d20 }` and of DCCPlay.damage's `typed`. The lead must amend the op table; change
// this one line if the amendment picks another shape.
const TYPED_DMG = (base, rank) => ({ typed: { base, rank } });
// The op table, word for word (SPEC F "Message protocol"), plus workstream P's five ops (SPEC P "Ops")
const OP_TYPES = [
  'effectAdd',
  'effectRemove',
  'cleanUp',
  'popAward',
  'popLoss',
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
  // Workstream M (fight ops, GM only)
  'fightStart',
  'fightStep',
  'fightEnd',
  'fightUndo',
  'mobAdd',
  'mobDamage',
  'mobHeal',
  'mobEdit',
  'mobDeclare',
  'mobRoll',
  // Workstream M slice M4 (GM only)
  'mobEffectAdd',
  'mobEffectRemove',
  'bossDone',
];
const FIGHT_OPS = OP_TYPES.slice(OP_TYPES.indexOf('fightStart'));
// Fight ops (workstream M) are party ops too: no cid or base, checked on meaning; their tests are tests/unit/combat*.
const PARTY_OPS = ['import', 'remove', 'release', 'claim', 'rename', ...FIGHT_OPS];
// Workstream K appends its op types to the table (SPEC "Workstream K", op types); their tests are in kit*.test.mjs
const K_OP_TYPES = [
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
// H8 (party floor, GM 11 Dec 2026) adds the GM-only party op floorSet; its tests are in h8-floor.test.mjs
const H8_OP_TYPES = ['floorSet'];
// W2-B (the player's Fight tab) adds the crawler ops act and junkPull; their tests are tests/unit/w2-act.test.mjs
const W2_OP_TYPES = ['act', 'junkPull'];
// GC (the game clock) adds three party ops and two crawler ops; their tests are tests/unit/gc-clock.test.mjs
const GC_OP_TYPES = ['clockMove', 'clockFlash', 'clockDays', 'restStart', 'restStop'];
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
const DEGREE_IDS = P.DEGREES.map((d) => d.id);

// ---------------------------------------------------------------- fixtures
const NOW_MS = Date.UTC(2026, 11, 10, 20, 0, 0);
const NOW_ISO = new Date(NOW_MS).toISOString();
const GM = { role: CONTRACT.GM_ROLE, seat: 'seat-gm', label: 'GM' };
const playerActor = (seat, label) => ({ role: CONTRACT.PLAYER_ROLE, seat, label });
const clone = (o) => JSON.parse(JSON.stringify(o));
const face = (f, sides) => (f - 0.5) / sides; // the midpoint of a face: floor(r * sides) + 1 == f
const constRng = (v) => () => v;
const faceRng = (f) => constRng(face(f, 20)); // every die from this rng: d20 shows f
const MAX_RNG = constRng(0.999999); // every die shows its top face (natural 20)
const MIN_RNG = constRng(0); // every die shows 1 (natural 1)
/** Alternates between two d20 faces, so any two dice drawn in a row are one of each, whatever was drawn before. */
const altRng = (lo, hi) => {
  let i = 0;
  return () => face(i++ % 2 === 0 ? lo : hi, 20);
};

const SAMPLE_CODES = S.codes(); // Dana, Marcus, Sam (original sample crawlers, F1-AC9)
const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const goldCode = (id) => R.encode(clone(GOLDEN.find((c) => c.id === id).draft));
// Dana: STR 6 +3, INT 5 +2, CON 4 +2 (slot value 2), DEX 3 +2, mana 5, AI Favor 1; Warhammer rk 3 (1d10 + 1d2 + STR),
//       Unarmed Combat rk 3 (AI Favor 1 tag), Survival rk 3 CON, Heal.
// Marcus: INT 6 +3, CON 4 +2, mana 6; Fire Fingers rk 3 (3 mana, 1d4, INT), Aiming (Passive).
// Rex (golden 1): CON 6 +3 (slot value 3), STR 5 +2, Warhammer rk 3, mana 3.
// Gold Sam (golden 3): STR 6 +3, CON 2 +1, DEX 3 +2, Dodge 2 (Evade +4), Handgun rk 3 (no damage stat), Tuba Swing (custom).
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
  REX = 'crex',
  GSAM = 'cgsam';
function party(recs) {
  const st = A().newState(recs || [mk('dana'), mk('marcus'), mk('rex'), mk('gsam')], NOW_MS);
  assert.ok(st && Number.isInteger(st.version), 'newState returns a state with an integer version');
  assert.ok(Array.isArray(st.crawlers), 'state.crawlers is an array');
  return st;
}

// ---------------------------------------------------------------- state access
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

let opSeq = 0;
/** A crawler op: opId, type, cid, base (the crawler's ver unless given), then its fields. */
function cop(state, type, cid, fields = {}, base) {
  const c = find(state, cid);
  return { opId: `op-${++opSeq}-test`, type, cid, base: base !== undefined ? base : c ? c.ver : 0, ...fields };
}
/** A party op: opId, type, then its fields (no base: party ops are checked on meaning). */
const pop = (type, fields = {}) => ({ opId: `op-${++opSeq}-test`, type, ...fields });
const ctxOf = (o = {}) => ({ rng: o.rng || constRng(0.5), now: () => NOW_MS, actor: o.actor || GM });

/** Apply an op that must succeed; checks purity, version and ver on the way (F2-AC1, F2-AC3). */
function apply(state, op, o = {}) {
  const before = clone(state);
  let out;
  try {
    out = A().applyOp(state, op, ctxOf(o));
  } catch (e) {
    assert.fail(`${op.type} ${JSON.stringify(op).slice(0, 200)} was refused (${e && e.message}) but should apply`);
  }
  assert.deepEqual(state, before, `applyOp(${op.type}) must never mutate its input state`);
  assert.ok(out && typeof out === 'object' && out.state, 'applyOp returns { state, changed, log, result }');
  assert.ok(Array.isArray(out.changed), 'applyOp result.changed is an array of crawler ids');
  assert.ok(Array.isArray(out.log), 'applyOp result.log is an array of log entries');
  assert.equal(out.state.version, state.version + 1, `an applied ${op.type} adds 1 to version`);
  for (const cid of out.changed) {
    const c = find(out.state, cid);
    if (c) assert.equal(c.ver, out.state.version, `${op.type}: changed crawler ${cid} gets ver = the new version`);
  }
  for (const c of out.state.crawlers) {
    const old = find(state, c.rec.id);
    if (!old) {
      assert.equal(c.ver, out.state.version, `${op.type}: a new crawler gets ver = the new version`);
      continue;
    }
    if (!isDeepStrictEqual(old.rec, c.rec))
      assert.ok(out.changed.includes(c.rec.id), `${op.type}: crawler ${c.rec.id} changed but is not in result.changed`);
    if (!out.changed.includes(c.rec.id)) assert.equal(c.ver, old.ver, `${op.type}: an unchanged crawler keeps its ver`);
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
const d20Entry = (out) => {
  const e = out.log.find((x) => x.kind === 'd20');
  assert.ok(e, 'a roll adds one log entry of kind "d20"');
  return e;
};
const damageEntry = (out) => out.log.find((x) => x.kind === 'damage');
function logIdOf(out) {
  const e = d20Entry(out);
  assert.ok(e.id !== undefined && e.id !== null && e.id !== '', 'a log entry carries an id (degree/reroll name it)');
  if (out.result && out.result.logId !== undefined)
    assert.equal(out.result.logId, e.id, 'result.logId is the entry id');
  return e.id;
}
const ROLL_DEFAULTS = { untrained: false, adv: false, dis: false, mod: 0, target: null };
function rollOp(state, cid, kind, name, fields = {}) {
  return cop(state, 'roll', cid, { kind, name, ...ROLL_DEFAULTS, ...fields });
}
/** Roll and return { out, state, id, e }. */
function doRoll(state, cid, kind, name, fields = {}, o = {}) {
  const out = apply(state, rollOp(state, cid, kind, name, fields), o);
  return { out, state: out.state, id: logIdOf(out), e: d20Entry(out) };
}
const skillOf = (r, n) => r.skills.find((k) => k.n === n);
const statModOf = (r, stat) => P.derive(r).mods[stat] || 0;
/** What DCCPlay gives for the damage of a hit with `rng` (B5-AC2/AC3, B16-AC1). */
function expectedDamage(r, name, o) {
  const k = skillOf(r, name);
  const info = P.attackInfo(r, k);
  return P.damage({
    baseDie: info.baseDie,
    rankDie: R.rankDie(k.rk),
    statMod: info.dmgStat ? statModOf(r, info.dmgStat) : 0,
    crit: !!o.crit,
    amazing: !!o.amazing,
    floor: r.state.floor,
    rng: o.rng,
  }).total;
}
const tIsNow = (t) => t === NOW_MS || t === NOW_ISO;

// ================================================================ module shape
test('F2-AC1 DCCActions exports applyOp, newState and OPS', () => {
  const m = A();
  assert.equal(typeof m.applyOp, 'function');
  assert.equal(typeof m.newState, 'function');
  assert.ok(m.OPS, 'DCCActions.OPS lists the op types');
});

test('F2-AC1 OPS lists exactly the op types in the spec op table', () => {
  const ops = A().OPS;
  const list = Array.isArray(ops) ? ops : Object.keys(ops);
  assert.deepEqual(
    [...list].sort(),
    [...OP_TYPES, ...K_OP_TYPES, ...H8_OP_TYPES, ...W2_OP_TYPES, ...GC_OP_TYPES].sort(),
  );
});

test('F2-AC1 newState(records, now) holds each record once, version a whole number, logs and undo per crawler', () => {
  const recs = [mk('dana'), mk('marcus')];
  const before = clone(recs);
  const st = party(recs);
  assert.deepEqual(recs, before, 'newState must not mutate the records it is given');
  assert.deepEqual(
    st.crawlers.map((c) => c.rec.id),
    [DANA, MARCUS],
  );
  for (const c of st.crawlers) {
    assert.ok(Number.isInteger(c.ver) && c.ver <= st.version, 'each crawler has an integer ver no higher than version');
    assert.equal(c.owner, '', 'a crawler starts unclaimed (owner "")');
  }
  assert.deepEqual(rec(st, DANA).state, mk('dana').state);
  assert.ok(st.logs && typeof st.logs === 'object', 'state.logs is an object keyed by crawler id');
  assert.ok(st.undo && typeof st.undo === 'object', 'state.undo is an object keyed by crawler id');
  assert.equal(logs(st, DANA).length, 0);
  assert.equal(undos(st, DANA).length, 0);
});

test('F2-AC2 an unknown op type is refused invalid', () => {
  const st = party();
  refuse(st, cop(st, 'drinkPotion', DANA, {}), 'invalid');
  refuse(st, cop(st, '__proto__', DANA, {}), 'invalid');
  refuse(st, { opId: 'op-x-test' }, 'invalid');
});

test('F2-AC2 a crawler op for a crawler not in the party is refused not_found', () => {
  const st = party();
  refuse(st, cop(st, 'damage', 'cnobody', { amount: 4, mode: 'normal' }, 0), 'not_found');
  refuse(st, cop(st, 'heal', 'cnobody', { slots: 1 }, 0), 'not_found');
});

// ================================================================ roll (B5, B6, B7, B8, B13, B14)
test('B7-AC1 F2-AC1 roll skill: d20 + rank + stat mod, logged with the stage 1 shape plus by, and the skill ticks', () => {
  const st = party();
  const { out, e } = doRoll(st, DANA, 'skill', 'Survival', {}, { rng: faceRng(14) });
  const want = P.check({ rank: 3, statMod: 2, mod: 0, standing: 0, rng: faceRng(14) });
  assert.equal(e.total, want.total);
  assert.equal(e.total, 19);
  assert.deepEqual(e.dice, [14]);
  assert.equal(e.kept, 14);
  assert.equal(e.kind, 'd20');
  assert.equal(e.typed, false);
  for (const k of [
    't',
    'cid',
    'who',
    'what',
    'kind',
    'mode',
    'dice',
    'kept',
    'first',
    'terms',
    'total',
    'degree',
    'typed',
  ])
    assert.ok(k in e, `log entry has the stage 1 field ${k}`);
  assert.ok('reroll' in e, 'log entry has the stage 1 field reroll');
  assert.equal(e.by, 'GM', 'log entry by = the actor label (GM)');
  assert.equal(e.cid, DANA);
  assert.ok(tIsNow(e.t), `entry time comes from ctx.now (${e.t})`);
  assert.ok(String(e.what).includes('Survival'), `entry names what was rolled (${e.what})`);
  assert.ok(String(e.who).includes('Dana'), `entry names the crawler (${e.who})`);
  assert.equal(skillOf(rec(out.state, DANA), 'Survival').tick, true, 'B7-AC1 the skill ticks');
  assert.ok(out.changed.includes(DANA));
  assert.ok(
    logs(out.state, DANA).some((x) => x.id === e.id),
    'the entry is kept in state.logs[cid]',
  );
});

test('B6-AC3 roll without a target leaves the degree for the GM to call', () => {
  const { e } = doRoll(party(), DANA, 'skill', 'Survival', {}, { rng: faceRng(14) });
  assert.ok(!e.degree, `no degree until it is called (got ${e.degree})`);
});

for (const [f, target, want] of [
  [18, 10, 'amazing'],
  [10, 10, 'success'],
  [9, 14, 'near'],
  [7, 15, 'fail'],
  [2, 15, 'major'],
  [20, 40, 'crit'],
  [1, 0, 'critfail'],
]) {
  test(`B6-AC2 STR check d20 ${f} + 3 vs target ${target}: ${want} (DCCPlay.degree)`, () => {
    const { e } = doRoll(party(), DANA, 'stat', 'STR', { target }, { rng: faceRng(f) });
    assert.equal(e.total, f + 3);
    assert.equal(e.degree, P.degree(f + 3, target, f));
    assert.equal(e.degree, want);
  });
}

test('B7-AC4 roll stat: d20 + stat mod, no skill ticks', () => {
  const st = party();
  const { out, e } = doRoll(st, DANA, 'stat', 'STR', {}, { rng: faceRng(11) });
  assert.equal(e.total, 14);
  assert.deepEqual(
    rec(out.state, DANA).skills.map((k) => k.tick),
    rec(st, DANA).skills.map((k) => k.tick),
  );
});

test('B5-AC1 roll attack: d20 + rank + stat mod, ticks the attack skill', () => {
  const { out, e } = doRoll(party(), DANA, 'attack', 'Warhammer', {}, { rng: faceRng(12) });
  assert.equal(e.total, 12 + 3 + 3);
  assert.equal(skillOf(rec(out.state, DANA), 'Warhammer').tick, true);
});

test('B5-AC1 Advantage rolls 2 d20 and keeps the higher', () => {
  const { e } = doRoll(party(), DANA, 'attack', 'Warhammer', { adv: true }, { rng: altRng(3, 17) });
  assert.equal(e.dice.length, 2);
  assert.deepEqual(
    [...e.dice].sort((a, b) => a - b),
    [3, 17],
  );
  assert.equal(e.kept, 17);
  assert.equal(e.mode, 'adv');
  assert.equal(e.total, 17 + 6);
});

test('B5-AC1 Disadvantage keeps the lower', () => {
  const { e } = doRoll(party(), DANA, 'attack', 'Warhammer', { dis: true }, { rng: altRng(3, 17) });
  assert.equal(e.dice.length, 2);
  assert.equal(e.kept, 3);
  assert.equal(e.mode, 'dis');
  assert.equal(e.total, 3 + 6);
});

test('B5-AC1 Advantage and Disadvantage both on cancel out: one d20', () => {
  const { e } = doRoll(party(), DANA, 'attack', 'Warhammer', { adv: true, dis: true }, { rng: faceRng(9) });
  assert.equal(e.dice.length, 1);
  assert.equal(e.mode, 'normal');
  assert.equal(e.total, 9 + 6);
});

test('B14-AC1 the roll modifier is added to the total; mod outside -99..99 is refused invalid', () => {
  const st = party();
  assert.equal(doRoll(st, DANA, 'stat', 'STR', { mod: 4 }, { rng: faceRng(10) }).e.total, 17);
  assert.equal(doRoll(st, DANA, 'stat', 'STR', { mod: -99 }, { rng: faceRng(10) }).e.total, 13 - 99);
  refuse(st, rollOp(st, DANA, 'stat', 'STR', { mod: 100 }), 'invalid');
  refuse(st, rollOp(st, DANA, 'stat', 'STR', { mod: -100 }), 'invalid');
  refuse(st, rollOp(st, DANA, 'stat', 'STR', { mod: 1.5 }), 'invalid');
});

test('B6-AC2 a target outside 0..99 is refused invalid', () => {
  const st = party();
  refuse(st, rollOp(st, DANA, 'stat', 'STR', { target: 100 }), 'invalid');
  refuse(st, rollOp(st, DANA, 'stat', 'STR', { target: -1 }), 'invalid');
  apply(st, rollOp(st, DANA, 'stat', 'STR', { target: 0 }));
  apply(st, rollOp(st, DANA, 'stat', 'STR', { target: 99 }));
});

test('B14-AC2 the standing modifier and injuries switched on apply to every check (DCCPlay.derive standing)', () => {
  const r = mk('dana', DANA, (x) => {
    x.state.standing = { v: -1, note: 'hand-set' };
    x.state.reminders = [{ t: 'Minor Injury', pen: -2, on: true }];
  });
  const st = party([r]);
  const { e } = doRoll(st, DANA, 'skill', 'Survival', {}, { rng: faceRng(14) });
  assert.equal(P.derive(r).standing, -3);
  assert.equal(e.total, 14 + 3 + 2 - 3);
});

test('B7-AC2 an untrained skill rolls with Disadvantage, stat mod only, and joins "tried untrained" (no tick)', () => {
  const st = party();
  const stat = R.SKILLS.Stealth[0];
  const { out, e } = doRoll(st, DANA, 'skill', 'Stealth', { untrained: true }, { rng: altRng(15, 4) });
  assert.equal(e.dice.length, 2, 'untrained is a Disadvantage source: 2 d20');
  assert.equal(e.kept, 4);
  assert.equal(e.total, 4 + statModOf(rec(st, DANA), stat));
  const r = rec(out.state, DANA);
  assert.ok(r.state.untried.includes('Stealth'), 'Stealth joins tried untrained');
  assert.equal(skillOf(r, 'Stealth'), undefined, 'an untrained roll adds no skill');
});

test('B7-AC2 untrained with Advantage: the Disadvantage source cancels it (one d20, stat mod only)', () => {
  const { e } = doRoll(party(), DANA, 'skill', 'Stealth', { untrained: true, adv: true }, { rng: faceRng(13) });
  assert.equal(e.dice.length, 1);
  assert.equal(e.total, 13 + 2);
});

test('B7-AC3 spells and Passive skills cannot be rolled untrained: refused invalid', () => {
  const st = party();
  refuse(st, rollOp(st, DANA, 'spell', 'Frost Scar', { untrained: true }), 'invalid');
  refuse(st, rollOp(st, DANA, 'skill', 'Dodge', { untrained: true }), 'invalid');
});

test('B7-AC1 a trained roll of a skill not on the sheet is refused (invalid or not_found)', () => {
  const st = party();
  refuse(st, rollOp(st, DANA, 'skill', 'Stealth', { untrained: false }), ['invalid', 'not_found']);
  refuse(st, rollOp(st, DANA, 'attack', 'Nonesuch Blade', { untrained: false }), ['invalid', 'not_found']);
});

test('B7-AC1 a Passive skill is never ticked', () => {
  const st = party();
  let r;
  try {
    r = A().applyOp(st, rollOp(st, MARCUS, 'skill', 'Aiming'), ctxOf({ rng: faceRng(10) }));
  } catch (e) {
    assert.ok(REJECTED.includes(e.message), 'a refusal uses a rejected code');
    return;
  }
  assert.equal(skillOf(rec(r.state, MARCUS), 'Aiming').tick, false);
});

test('F2-AC2 a roll kind outside skill/attack/spell/stat/evade is refused invalid', () => {
  const st = party();
  refuse(st, rollOp(st, DANA, 'potion', 'STR'), 'invalid');
  refuse(st, rollOp(st, DANA, 'stat', 'LUCK'), ['invalid', 'not_found']);
});

test('B5-AC4 a spell spends its mana when cast (Fire Fingers: 3 of 6)', () => {
  const st = party();
  const { out, e } = doRoll(st, MARCUS, 'spell', 'Fire Fingers', {}, { rng: faceRng(10) });
  assert.equal(rec(out.state, MARCUS).state.mana, 3);
  assert.equal(e.total, 10 + 3 + 3);
  assert.equal(skillOf(rec(out.state, MARCUS), 'Fire Fingers').tick, true);
});

test('B5-AC4 a spell with short mana is refused mana, nothing spent', () => {
  const st = party([mk('marcus', MARCUS, (x) => (x.state.mana = 2))]);
  refuse(st, rollOp(st, MARCUS, 'spell', 'Fire Fingers'), 'mana');
});

test('B3-AC4 a Dying crawler cannot roll: refused dying', () => {
  const st = party([
    mk('dana', DANA, (x) => {
      x.state.slotsLost = 10;
      x.state.dying = 2;
    }),
  ]);
  for (const [kind, name] of [
    ['skill', 'Survival'],
    ['attack', 'Warhammer'],
    ['stat', 'STR'],
    ['evade', 'Evade'],
  ])
    refuse(st, rollOp(st, DANA, kind, name), 'dying');
});

test('B13-AC1 Evade rolls d20 + DEX mod + Dodge rank + buffs', () => {
  const st = party([mk('gsam', GSAM, (x) => (x.state.evadeBuff = 1))]);
  const { e } = doRoll(st, GSAM, 'evade', 'Evade', {}, { rng: faceRng(10) });
  assert.equal(e.total, 10 + 2 + 2 + 1);
});

test('B13-AC1 B9-AC2 in combat Evade uses one action pip and covers the round: a second Evade spends nothing', () => {
  let st = party();
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOn' })).state;
  assert.equal(rec(st, DANA).state.inCombat, true);
  st = doRoll(st, DANA, 'evade', 'Evade').state;
  assert.equal(rec(st, DANA).state.actions, 1);
  st = doRoll(st, DANA, 'evade', 'Evade').state;
  assert.equal(rec(st, DANA).state.actions, 1, 'a second Evade in the same round spends no pip');
  st = apply(st, cop(st, 'round', DANA, { action: 'newRound' })).state;
  st = doRoll(st, DANA, 'evade', 'Evade').state;
  assert.equal(rec(st, DANA).state.actions, 1, 'after New Round Evade spends a pip again');
});

test('B9-AC2 in combat a roll spends an action pip; out of combat it spends none; at 0 pips it is not blocked', () => {
  let st = party();
  st = doRoll(st, DANA, 'skill', 'Survival').state;
  assert.equal(rec(st, DANA).state.actions, 2, 'out of combat no pip is spent');
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOn' })).state;
  st = doRoll(st, DANA, 'skill', 'Survival').state;
  assert.equal(rec(st, DANA).state.actions, 1);
  st = doRoll(st, DANA, 'skill', 'Survival').state;
  assert.equal(rec(st, DANA).state.actions, 0);
  st = doRoll(st, DANA, 'skill', 'Survival').state; // B18-AC3: no roll is blocked for pips
  assert.equal(rec(st, DANA).state.actions, 0, 'actions never go below 0');
});

// ---------------------------------------------------------------- typed dice (B8)
test('B8-AC1 F2-AC4 a typed d20 is used as entered and logged typed: true', () => {
  const { e } = doRoll(party(), DANA, 'skill', 'Survival', { typed: { d20: [14] } }, { rng: MIN_RNG });
  assert.deepEqual(e.dice, [14]);
  assert.equal(e.total, 19);
  assert.equal(e.typed, true);
});

test('B8-AC1 typed d20 with Advantage takes two values and keeps the higher', () => {
  const { e } = doRoll(party(), DANA, 'skill', 'Survival', { adv: true, typed: { d20: [6, 15] } });
  assert.equal(e.kept, 15);
  assert.equal(e.total, 20);
});

test('B8-AC2 F2-AC4 a typed d20 out of 1..20, not whole, or of the wrong count is refused invalid', () => {
  const st = party();
  for (const d20 of [[0], [21], [1.5], [-3], [], [10, 12]])
    refuse(st, rollOp(st, DANA, 'skill', 'Survival', { typed: { d20 } }), 'invalid');
  refuse(st, rollOp(st, DANA, 'skill', 'Survival', { adv: true, typed: { d20: [10] } }), 'invalid');
  refuse(st, rollOp(st, DANA, 'skill', 'Survival', { adv: true, typed: { d20: [10, 21] } }), 'invalid');
});

test('F2-AC4 the total, kept die, natural and degree come from the server, never from the op', () => {
  const st = party();
  const op = rollOp(st, DANA, 'stat', 'STR', { target: 10 });
  Object.assign(op, { total: 99, kept: 20, natural: 20, degree: 'crit', dice: [20] });
  let out = null;
  try {
    out = A().applyOp(st, op, ctxOf({ rng: faceRng(3) }));
  } catch (e) {
    assert.ok(REJECTED.includes(e.message), 'an op carrying dice results may be refused (invalid)');
    return;
  }
  const e = d20Entry(out);
  assert.deepEqual(e.dice, [3]);
  assert.equal(e.total, 6);
  assert.equal(e.degree, 'fail');
});

// ================================================================ degree (B6-AC3, B5-AC2, B5-AC3, B16-AC1)
test('B6-AC3 B5-AC2 degree success on an attack: sets the degree and rolls damage on the server (1d10 + 1d2 + STR)', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', {}, { rng: faceRng(12) });
  const out = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'success' }), { rng: faceRng(14) });
  assert.equal(entry(out.state, DANA, r1.id).degree, 'success');
  const d = damageEntry(out);
  assert.ok(d, 'a hit adds a damage log entry');
  assert.equal(d.total, expectedDamage(rec(r1.state, DANA), 'Warhammer', { rng: faceRng(14) }));
  assert.equal(d.total, 7 + 2 + 3);
  assert.equal(d.typed, false);
  assert.equal(d.by, 'GM');
});

test('B5-AC3 B6-AC3 Amazing Success (tapped) adds the Floor to damage', () => {
  const r0 = party([mk('dana', DANA, (x) => (x.state.floor = 2))]);
  const r1 = doRoll(r0, DANA, 'attack', 'Warhammer', {}, { rng: faceRng(12) });
  const out = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'amazing' }), { rng: MIN_RNG });
  assert.equal(damageEntry(out).total, 1 + 1 + 3 + 2);
});

test('B5-AC3 natural 20: Critical Hit; damage doubles only the base die (2d10 + 1d2 + STR, no Floor)', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', {}, { rng: MAX_RNG });
  assert.equal(r1.e.degree, 'crit', 'B6-AC2 a natural 20 is a Critical Hit');
  const out = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'crit' }), { rng: MAX_RNG });
  const d = damageEntry(out);
  assert.equal(d.total, expectedDamage(rec(r1.state, DANA), 'Warhammer', { crit: true, rng: MAX_RNG }));
  assert.equal(d.total, 10 + 10 + 2 + 3);
});

test('B6-AC2 a natural 20 or natural 1 always wins: another degree is refused invalid', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', {}, { rng: MAX_RNG });
  refuse(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'fail' }), 'invalid');
  const r2 = doRoll(r1.state, DANA, 'attack', 'Warhammer', {}, { rng: MIN_RNG });
  assert.equal(r2.e.degree, 'critfail');
  refuse(r2.state, cop(r2.state, 'degree', DANA, { logId: r2.id, degree: 'success' }), 'invalid');
  const r3 = doRoll(r2.state, DANA, 'attack', 'Warhammer', {}, { rng: faceRng(12) });
  refuse(r3.state, cop(r3.state, 'degree', DANA, { logId: r3.id, degree: 'crit' }), 'invalid');
  refuse(r3.state, cop(r3.state, 'degree', DANA, { logId: r3.id, degree: 'critfail' }), 'invalid');
});

test('B6-AC3 a miss (fail) sets the degree and rolls no damage', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', {}, { rng: faceRng(5) });
  const out = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'fail' }));
  assert.equal(entry(out.state, DANA, r1.id).degree, 'fail');
  assert.equal(damageEntry(out), undefined);
});

test('B6-AC3 degree on a skill check sets the degree, no damage', () => {
  const r1 = doRoll(party(), DANA, 'skill', 'Survival', {}, { rng: faceRng(5) });
  const out = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'success' }));
  assert.equal(entry(out.state, DANA, r1.id).degree, 'success');
  assert.equal(damageEntry(out), undefined);
});

test('F2-AC2 degree: an unknown degree id is refused invalid; an unknown logId not_found', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', {}, { rng: faceRng(12) });
  refuse(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'great' }), 'invalid');
  refuse(r1.state, cop(r1.state, 'degree', DANA, { logId: 'no-such-entry', degree: 'success' }), 'not_found');
});

test('B16-AC1 an untrained attack hit deals 1 + STR mod, no die (Amazing adds the Floor)', () => {
  const st = party();
  const r1 = doRoll(st, DANA, 'attack', 'Longsword', { untrained: true }, { rng: faceRng(12) });
  assert.equal(r1.e.dice.length, 2, 'untrained attack rolls with Disadvantage');
  assert.equal(r1.e.total, 12 + 3, 'untrained: stat mod only, no ranks');
  let out = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG });
  assert.equal(damageEntry(out).total, 1 + 3);
  const r2 = doRoll(out.state, DANA, 'attack', 'Longsword', { untrained: true }, { rng: faceRng(12) });
  out = apply(r2.state, cop(r2.state, 'degree', DANA, { logId: r2.id, degree: 'amazing' }), { rng: MAX_RNG });
  assert.equal(damageEntry(out).total, 1 + 3 + 1);
});

test('B5-AC2 Handgun has no damage stat: 1d8 + 1d2 only', () => {
  const r1 = doRoll(party(), GSAM, 'attack', 'Handgun', {}, { rng: faceRng(12) });
  const out = apply(r1.state, cop(r1.state, 'degree', GSAM, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG });
  assert.equal(damageEntry(out).total, 8 + 2);
});

// Lead decision 3 from review-F2 (doc 12, 10 Dec; doc 02 spell table): spell damage is the spell's base damage + INT
// mod at ranks 1 to 4; from rank 5 to 9 the spell's own rank 5 upgrade die is added. No Table 14 rank die for spells.
test('B5-AC2 spell damage at ranks 1-4: base die + INT mod, no rank die (Fire Fingers rank 3: 1d4 + 3)', () => {
  const r1 = doRoll(party(), MARCUS, 'spell', 'Fire Fingers', {}, { rng: faceRng(12) });
  const out = apply(r1.state, cop(r1.state, 'degree', MARCUS, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG });
  assert.equal(damageEntry(out).total, 4 + 3, 'no Table 14 rank die for a spell below rank 5');
  const r2 = doRoll(out.state, MARCUS, 'spell', 'Fire Fingers', {}, { rng: faceRng(12) });
  const out2 = apply(r2.state, cop(r2.state, 'degree', MARCUS, { logId: r2.id, degree: 'success' }), { rng: MIN_RNG });
  assert.equal(damageEntry(out2).total, 1 + 3);
});

test('B5-AC2 spell damage at rank 4 still has no upgrade die; at ranks 5 and 9 it adds the rank 5 upgrade (Fire Fingers +1d4)', () => {
  for (const [rank, maxWant, minWant] of [
    [4, 4 + 3, 1 + 3],
    [5, 4 + 4 + 3, 1 + 1 + 3],
    [9, 4 + 4 + 3, 1 + 1 + 3],
  ]) {
    let st = party([mk('marcus', MARCUS)]);
    st = apply(st, cop(st, 'edit', MARCUS, { field: 'skillRank:Fire Fingers', value: rank })).state;
    const r1 = doRoll(st, MARCUS, 'spell', 'Fire Fingers', {}, { rng: faceRng(12) });
    const hi = apply(r1.state, cop(r1.state, 'degree', MARCUS, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG });
    assert.equal(damageEntry(hi).total, maxWant, `Fire Fingers rank ${rank}, every die on its top face`);
    const lo = apply(r1.state, cop(r1.state, 'degree', MARCUS, { logId: r1.id, degree: 'success' }), { rng: MIN_RNG });
    assert.equal(damageEntry(lo).total, minWant, `Fire Fingers rank ${rank}, every die on 1`);
  }
});

// The rank 5 upgrade die of each starting spell (doc 02 spell table), read as the difference between the damage at
// rank 5 and at rank 4 with every die on its top face, and on 1: so the spell's base damage is not needed here.
for (const [spell, top, one] of [
  ['Dirt Clod', 4, 2], // +2d2
  ['Fire Fingers', 4, 1], // +1d4
  ['Frost Scar', 4, 1], // +1d4
  ['Shock Treatment', 2, 1], // +1d2
  ['Soul Collector', 4, 1], // +1d4
]) {
  test(`B5-AC2 ${spell}: from rank 5 the damage adds its own upgrade die (top face +${top}, all ones +${one})`, () => {
    const hitAt = (rank, rng) => {
      let st = party([mk('marcus', MARCUS)]);
      st = apply(st, cop(st, 'edit', MARCUS, { field: 'statBase:INT', value: 20 })).state;
      st = apply(st, cop(st, 'restoreMana', MARCUS, { amount: 'full' })).state;
      if (skillOf(rec(st, MARCUS), spell))
        st = apply(st, cop(st, 'edit', MARCUS, { field: 'skillRank:' + spell, value: rank })).state;
      else st = apply(st, cop(st, 'skillAdd', MARCUS, { name: spell, stat: 'INT', rank })).state;
      const r1 = doRoll(st, MARCUS, 'spell', spell, {}, { rng: faceRng(12) });
      const out = apply(r1.state, cop(r1.state, 'degree', MARCUS, { logId: r1.id, degree: 'success' }), { rng });
      const d = damageEntry(out);
      assert.ok(d, `${spell} rank ${rank}: a hit rolls damage`);
      return d.total;
    };
    assert.equal(hitAt(5, MAX_RNG) - hitAt(4, MAX_RNG), top);
    assert.equal(hitAt(5, MIN_RNG) - hitAt(4, MIN_RNG), one);
    assert.equal(hitAt(1, MAX_RNG), hitAt(4, MAX_RNG), 'ranks 1 to 4 deal the same damage');
    assert.equal(hitAt(9, MAX_RNG), hitAt(5, MAX_RNG), 'ranks 5 to 9 deal the same damage');
  });
}

test('B19-AC2 doc 12: an attack with an AI Favor tag awards no AI Favor, even on a Critical Hit', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Unarmed Combat', {}, { rng: MAX_RNG });
  const out = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'crit' }), { rng: MAX_RNG });
  assert.equal(rec(out.state, DANA).state.aiFavor, 1);
  const r2 = doRoll(party(), MARCUS, 'spell', 'Fire Fingers', {}, { rng: MAX_RNG });
  const out2 = apply(r2.state, cop(r2.state, 'degree', MARCUS, { logId: r2.id, degree: 'crit' }), { rng: MAX_RNG });
  assert.equal(rec(out2.state, MARCUS).state.aiFavor, 1);
});

// ================================================================ damageTyped (B8)
test('B8-AC1 a typed roll that hits rolls no damage; damageTyped uses the typed dice and logs typed: true', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', { typed: { d20: [12] } });
  const o1 = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG });
  assert.equal(damageEntry(o1), undefined, 'a typed roll waits for typed damage dice');
  const o2 = apply(o1.state, cop(o1.state, 'damageTyped', DANA, { logId: r1.id, ...TYPED_DMG([7], [1]) }));
  const d = damageEntry(o2);
  assert.ok(d, 'damageTyped adds a damage entry');
  assert.equal(d.total, 7 + 1 + 3);
  assert.equal(d.typed, true);
});

test('B8-AC2 typed damage dice out of range or of the wrong count are refused invalid', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', { typed: { d20: [12] } });
  const st = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'success' })).state;
  for (const [base, rank] of [
    [[11], [1]],
    [[0], [1]],
    [[5], [3]],
    [[5, 5], [1]],
    [[5], []],
    [[5.5], [1]],
  ])
    refuse(st, cop(st, 'damageTyped', DANA, { logId: r1.id, ...TYPED_DMG(base, rank) }), 'invalid');
  refuse(st, cop(st, 'damageTyped', DANA, { logId: 'no-such-entry', ...TYPED_DMG([5], [1]) }), 'not_found');
});

test('B8-AC1 B5-AC3 typed damage on a Critical Hit takes two base dice (2d10 + 1d2 + STR)', () => {
  const r1 = doRoll(party(), DANA, 'attack', 'Warhammer', { typed: { d20: [20] } });
  const st = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'crit' })).state;
  refuse(st, cop(st, 'damageTyped', DANA, { logId: r1.id, ...TYPED_DMG([5], [1]) }), 'invalid');
  const out = apply(st, cop(st, 'damageTyped', DANA, { logId: r1.id, ...TYPED_DMG([5, 6], [2]) }));
  assert.equal(damageEntry(out).total, 5 + 6 + 2 + 3);
});

// ================================================================ reroll (B9-AC1)
test('B9-AC1 reroll spends 1 AI Favor, rerolls the d20 once and keeps the new result; first holds the old dice', () => {
  const r1 = doRoll(party(), DANA, 'skill', 'Survival', {}, { rng: faceRng(5) });
  const out = apply(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id }), { rng: faceRng(16) });
  const e = entry(out.state, DANA, r1.id) || d20Entry(out);
  assert.deepEqual(e.dice, [16]);
  assert.equal(e.total, 16 + 3 + 2);
  assert.deepEqual(e.first, [5]);
  assert.ok(e.reroll, 'the entry is marked as an AI Favor reroll');
  assert.equal(rec(out.state, DANA).state.aiFavor, 0);
});

test('B9-AC1 reroll with Advantage rerolls both dice', () => {
  const r1 = doRoll(party(), DANA, 'skill', 'Survival', { adv: true }, { rng: faceRng(5) });
  const out = apply(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id }), { rng: altRng(8, 18) });
  const e = entry(out.state, DANA, r1.id) || d20Entry(out);
  assert.equal(e.dice.length, 2);
  assert.equal(e.kept, 18);
  assert.deepEqual(e.first, [5, 5]);
});

test('B9-AC1 reroll is refused on a natural 1, at 0 AI Favor and a second time (invalid); unknown logId not_found', () => {
  const nat1 = doRoll(party(), DANA, 'skill', 'Survival', {}, { rng: MIN_RNG });
  refuse(nat1.state, cop(nat1.state, 'reroll', DANA, { logId: nat1.id }), 'invalid');
  const zero = party([mk('dana', DANA, (x) => (x.state.aiFavor = 0))]);
  const z1 = doRoll(zero, DANA, 'skill', 'Survival', {}, { rng: faceRng(5) });
  refuse(z1.state, cop(z1.state, 'reroll', DANA, { logId: z1.id }), 'invalid');
  const rich = party([mk('dana', DANA, (x) => (x.state.aiFavor = 3))]);
  const r1 = doRoll(rich, DANA, 'skill', 'Survival', {}, { rng: faceRng(5) });
  const once = apply(r1.state, cop(r1.state, 'reroll', DANA, { logId: r1.id }), { rng: faceRng(9) }).state;
  refuse(once, cop(once, 'reroll', DANA, { logId: r1.id }), 'invalid');
  refuse(once, cop(once, 'reroll', DANA, { logId: 'no-such-entry' }), 'not_found');
});

// ================================================================ evadeResult (B13)
// Lead decision 2 from review-F2: an evadeResult naming a roll must agree with its natural 20 or 1, so a Critical
// Success uses an Evade that rolled a natural 20, a Critical Failure one that rolled a natural 1, anything else a 10.
const EVADE_RNG = { crit: MAX_RNG, critfail: MIN_RNG };
function evadeThen(st, cid, fields) {
  const r1 = doRoll(st, cid, 'evade', 'Evade', {}, { rng: EVADE_RNG[fields.degree] || faceRng(10) });
  if (EVADE_RNG[fields.degree]) assert.deepEqual(r1.e.dice, [fields.degree === 'crit' ? 20 : 1]);
  const op = cop(r1.state, 'evadeResult', cid, { logId: r1.id, area: false, mode: 'normal', ...fields });
  return { r1, out: apply(r1.state, op) };
}
/** What stage 1 does with an Evade outcome: evadeDamage before DR, then applyDamage, then takeSlots. */
function evadeExpected(r, degree, amount, area, mode) {
  const ev = P.evadeDamage({ degree, amount, floor: r.state.floor, area });
  const ad = P.applyDamage({ amount: ev.amount, slotValue: P.derive(r).slotValue, dr: r.state.dr, mode });
  return { ev, slotsLost: Math.min(10, r.state.slotsLost + ad.slots) };
}
for (const [degree, area, want] of [
  ['fail', false, 4],
  ['near', false, 4],
  ['major', false, 5],
  ['critfail', false, 9],
  ['success', false, 0],
  ['amazing', false, 0],
  ['success', true, 2],
  ['amazing', true, 2],
]) {
  test(`B13-AC2 B13-AC4 Evade ${degree}${area ? ' (area)' : ''}, 14 damage, Rex slot value 3, DR 0: ${want} slots`, () => {
    const st = party([mk('rex', REX)]);
    const { out } = evadeThen(st, REX, { degree, amount: 14, area });
    const r = rec(out.state, REX);
    assert.equal(r.state.slotsLost, evadeExpected(rec(st, REX), degree, 14, area, 'normal').slotsLost);
    assert.equal(r.state.slotsLost, want);
  });
}

test('B13-AC2 Evade Major Fail notes a Minor Injury, a natural 1 a Major Injury (penalty starts off: after combat)', () => {
  const st = party([mk('rex', REX)]);
  let r = rec(evadeThen(st, REX, { degree: 'major', amount: 3 }).out.state, REX);
  let inj = r.state.reminders.find((x) => x.t === 'Minor Injury');
  assert.ok(inj, 'Minor Injury noted');
  assert.equal(inj.on, false);
  r = rec(evadeThen(st, REX, { degree: 'critfail', amount: 3 }).out.state, REX);
  inj = r.state.reminders.find((x) => x.t === 'Major Injury');
  assert.ok(inj, 'Major Injury noted (an Evade that rolled a natural 1)');
  assert.equal(inj.on, false);
  // the sheet's chip: no logId, the GM applies a Critical Failure outcome without a roll
  const chip = apply(st, cop(st, 'evadeResult', REX, { degree: 'critfail', amount: 3, area: false, mode: 'normal' }));
  inj = rec(chip.state, REX).state.reminders.find((x) => x.t === 'Major Injury');
  assert.ok(inj, 'Major Injury noted (chip outcome, no logId)');
  assert.equal(inj.on, false);
});

test('B13-AC2 B3-AC1 Evade before DR and the damage mode (Rex DR 2, Fail, 14 resist: 12 / 2 = 6, 2 slots)', () => {
  const st = party([mk('rex', REX, (x) => (x.state.dr = 2))]);
  const { out } = evadeThen(st, REX, { degree: 'fail', amount: 14, mode: 'resist' });
  assert.equal(rec(out.state, REX).state.slotsLost, 2);
  const m = evadeThen(st, REX, { degree: 'major', amount: 14, mode: 'normal' }).out;
  assert.equal(rec(m.state, REX).state.slotsLost, Math.floor((14 + 1 - 2) / 3));
});

test('F2-AC2 evadeResult: amount outside 0..9999, an unknown degree or mode is refused invalid; unknown logId not_found', () => {
  const st = party([mk('rex', REX)]);
  const r1 = doRoll(st, REX, 'evade', 'Evade');
  const base = { logId: r1.id, degree: 'fail', amount: 5, area: false, mode: 'normal' };
  for (const bad of [{ amount: 10000 }, { amount: -1 }, { amount: 2.5 }, { degree: 'meh' }, { mode: 'acid' }])
    refuse(r1.state, cop(r1.state, 'evadeResult', REX, { ...base, ...bad }), 'invalid');
  refuse(r1.state, cop(r1.state, 'evadeResult', REX, { ...base, logId: 'no-such-entry' }), 'not_found');
});

// ================================================================ damage (B3)
function damageExpected(r, amount, mode) {
  const ad = P.applyDamage({ amount, slotValue: P.derive(r).slotValue, dr: r.state.dr, mode });
  return P.takeSlots(r, ad.slots).state.slotsLost;
}
for (const [key, dr, amount, mode, want] of [
  ['rex', 0, 14, 'normal', 4],
  ['rex', 2, 14, 'normal', 4],
  ['dana', 0, 1, 'normal', 0],
  ['dana', 2, 14, 'resist', 3],
  ['dana', 2, 14, 'vuln', 10],
  ['dana', 2, 14, 'immune', 0],
  ['dana', 2, 1, 'normal', 0],
  ['dana', 0, 7, 'normal', 3],
  ['dana', 0, 0, 'normal', 0],
]) {
  test(`B3-AC1 B3-AC2 damage ${amount} ${mode}, DR ${dr}, ${key} (slot value ${key === 'rex' ? 3 : 2}): ${want} slots lost`, () => {
    const r0 = mk(key, 'c' + key, (x) => (x.state.dr = dr));
    const st = party([r0]);
    const out = apply(st, cop(st, 'damage', 'c' + key, { amount, mode }));
    const got = rec(out.state, 'c' + key).state.slotsLost;
    assert.equal(got, damageExpected(r0, amount, mode));
    assert.equal(got, want);
  });
}

test('B3-AC4 at 0 slots the crawler is Dying with a countdown of its CON mod (Rex: 3)', () => {
  const st = party([mk('rex', REX)]);
  const out = apply(st, cop(st, 'damage', REX, { amount: 30, mode: 'normal' }));
  const r = rec(out.state, REX);
  assert.equal(r.state.slotsLost, 10);
  assert.equal(r.state.dying, 3);
});

test('B3-AC4 damage while Dying lowers the countdown by 1, even when it marks no slot; immune damage does not', () => {
  const st = party([
    mk('rex', REX, (x) => {
      x.state.slotsLost = 10;
      x.state.dying = 3;
    }),
  ]);
  const a = apply(st, cop(st, 'damage', REX, { amount: 1, mode: 'normal' })).state;
  assert.equal(rec(a, REX).state.dying, 2);
  const b = apply(a, cop(a, 'damage', REX, { amount: 9, mode: 'normal' })).state;
  assert.equal(rec(b, REX).state.dying, 1);
  const c = apply(b, cop(b, 'damage', REX, { amount: 9, mode: 'immune' })).state;
  assert.equal(rec(c, REX).state.dying, 1);
});

test('F2-AC2 damage: amount outside 0..9999 or not whole, or an unknown mode, is refused invalid', () => {
  const st = party();
  for (const f of [
    { amount: 10000, mode: 'normal' },
    { amount: -1, mode: 'normal' },
    { amount: 3.5, mode: 'normal' },
    { amount: '4', mode: 'normal' },
    { amount: 4, mode: 'acid' },
  ])
    refuse(st, cop(st, 'damage', DANA, f), 'invalid');
  apply(st, cop(st, 'damage', DANA, { amount: 9999, mode: 'normal' }));
});

// ================================================================ heal, restoreMana, rest, dyingTick (B4, B20-AC2, B3-AC4)
test('B4-AC1 heal N slots: never above 10 (DCCPlay.heal); at least 1 slot ends Dying', () => {
  const st = party([
    mk('dana', DANA, (x) => (x.state.slotsLost = 6)),
    mk('rex', REX, (x) => {
      x.state.slotsLost = 10;
      x.state.dying = 2;
    }),
  ]);
  const a = apply(st, cop(st, 'heal', DANA, { slots: 2 })).state;
  assert.equal(rec(a, DANA).state.slotsLost, P.heal(rec(st, DANA), 2).state.slotsLost);
  assert.equal(rec(a, DANA).state.slotsLost, 4);
  const b = apply(a, cop(a, 'heal', DANA, { slots: 10 })).state;
  assert.equal(rec(b, DANA).state.slotsLost, 0);
  const c = apply(b, cop(b, 'heal', REX, { slots: 1 })).state;
  assert.equal(rec(c, REX).state.slotsLost, 9);
  assert.equal(rec(c, REX).state.dying, null);
});

test('F2-AC2 heal: slots outside 1..10 or not whole is refused invalid', () => {
  const st = party();
  for (const slots of [0, 11, -1, 1.5, '2']) refuse(st, cop(st, 'heal', DANA, { slots }), 'invalid');
});

test('B20-AC2 B4-AC3 restoreMana by an amount or full, never above max (DCCPlay.restoreMana)', () => {
  const st = party([mk('marcus', MARCUS, (x) => (x.state.mana = 1))]);
  const a = apply(st, cop(st, 'restoreMana', MARCUS, { amount: 2 })).state;
  assert.equal(rec(a, MARCUS).state.mana, 3);
  const b = apply(a, cop(a, 'restoreMana', MARCUS, { amount: 999 })).state;
  assert.equal(rec(b, MARCUS).state.mana, 6);
  const c = apply(st, cop(st, 'restoreMana', MARCUS, { amount: 'full' })).state;
  assert.equal(rec(c, MARCUS).state.mana, P.restoreMana(rec(st, MARCUS), 'full').state.mana);
  assert.equal(rec(c, MARCUS).state.mana, 6);
});

test('F2-AC2 restoreMana: amount outside 1..999, or a word other than full, is refused invalid', () => {
  const st = party();
  for (const amount of [0, 1000, -2, 2.5, 'half', 'FULL'])
    refuse(st, cop(st, 'restoreMana', DANA, { amount }), 'invalid');
});

for (const kind of ['hour', 'short', 'long', 'day']) {
  test(`B4-AC2 rest ${kind} matches DCCPlay.rest (health, mana, injuries cleared)`, () => {
    const r0 = mk('marcus', MARCUS, (x) => {
      x.state.slotsLost = 8;
      x.state.mana = 0;
      x.state.reminders = [
        { t: 'Minor Injury', pen: -2, on: true },
        { t: 'Major Injury', pen: -5, on: true },
        { t: 'Long-Term Major Injury', pen: -5, on: true },
        { t: 'Fatigued', pen: -1, on: true },
        { t: 'Held', pen: 0, on: false },
      ];
    });
    const st = party([r0]);
    const got = rec(apply(st, cop(st, 'rest', MARCUS, { kind })).state, MARCUS).state;
    const want = P.rest(r0, kind).state;
    assert.equal(got.slotsLost, want.slotsLost);
    assert.equal(got.mana, want.mana);
    assert.deepEqual(got.reminders, want.reminders);
  });
}

test('F2-AC2 rest: an unknown kind is refused invalid', () => {
  const st = party();
  refuse(st, cop(st, 'rest', DANA, { kind: 'nap' }), 'invalid');
});

test('B3-AC4 dyingTick lowers the countdown by 1; at 0 the crawler is marked dead (DCCPlay.tickDying)', () => {
  const r0 = mk('rex', REX, (x) => {
    x.state.slotsLost = 10;
    x.state.dying = 2;
  });
  const st = party([r0]);
  const a = apply(st, cop(st, 'dyingTick', REX, {})).state;
  assert.equal(rec(a, REX).state.dying, 1);
  assert.deepEqual(rec(a, REX).state.dead, P.tickDying(r0).state.dead);
  const b = apply(a, cop(a, 'dyingTick', REX, {})).state;
  assert.equal(rec(b, REX).state.dying, 0);
  assert.equal(rec(b, REX).state.dead, true);
});

// ================================================================ round (B9-AC2, B9-AC3)
test('B9-AC2 round: combatOn / combatOff switch In combat; newRound refills to 2 and clears the round marks', () => {
  let st = party();
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOn' })).state;
  assert.equal(rec(st, DANA).state.inCombat, true);
  st = doRoll(st, DANA, 'skill', 'Survival').state;
  st = doRoll(st, DANA, 'evade', 'Evade').state;
  assert.equal(rec(st, DANA).state.actions, 0);
  st = apply(st, cop(st, 'round', DANA, { action: 'newRound' })).state;
  const s = rec(st, DANA).state;
  assert.equal(s.actions, 2);
  assert.equal(s.extraBought, false);
  assert.equal(s.evaded, false);
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOff' })).state;
  assert.equal(rec(st, DANA).state.inCombat, false);
});

test('B9-AC3 round extraAction: 1 AI Favor buys one extra action, once per round', () => {
  let st = party([mk('dana', DANA, (x) => (x.state.aiFavor = 2))]);
  st = apply(st, cop(st, 'round', DANA, { action: 'combatOn' })).state;
  st = apply(st, cop(st, 'round', DANA, { action: 'extraAction' })).state;
  const s = rec(st, DANA).state;
  assert.equal(s.aiFavor, 1);
  assert.equal(s.actions, 3);
  assert.equal(s.extraBought, true);
  refuse(st, cop(st, 'round', DANA, { action: 'extraAction' }), 'invalid');
  st = apply(st, cop(st, 'round', DANA, { action: 'newRound' })).state;
  apply(st, cop(st, 'round', DANA, { action: 'extraAction' }));
});

test('B9-AC3 extraAction is refused at 0 AI Favor (invalid) and while Dying (dying)', () => {
  const st = party([
    mk('dana', DANA, (x) => {
      x.state.aiFavor = 0;
      x.state.inCombat = true;
    }),
    mk('rex', REX, (x) => {
      x.state.slotsLost = 10;
      x.state.dying = 2;
      x.state.inCombat = true;
    }),
  ]);
  refuse(st, cop(st, 'round', DANA, { action: 'extraAction' }), 'invalid');
  refuse(st, cop(st, 'round', REX, { action: 'extraAction' }), 'dying');
});

test('F2-AC2 round: an unknown action is refused invalid', () => {
  const st = party();
  refuse(st, cop(st, 'round', DANA, { action: 'pause' }), 'invalid');
});

// ================================================================ adjust (B19-AC1, B20-AC4, doc 12)
test('B19-AC1 adjust aiFavor +1 / -1', () => {
  let st = party();
  st = apply(st, cop(st, 'adjust', DANA, { field: 'aiFavor', delta: 1 })).state;
  assert.equal(rec(st, DANA).state.aiFavor, 2);
  st = apply(st, cop(st, 'adjust', DANA, { field: 'aiFavor', delta: -1 })).state;
  assert.equal(rec(st, DANA).state.aiFavor, 1);
});

test('B20-AC4 adjust popularity +1 / -1', () => {
  let st = party();
  st = apply(st, cop(st, 'adjust', DANA, { field: 'popularity', delta: 1 })).state;
  st = apply(st, cop(st, 'adjust', DANA, { field: 'popularity', delta: 1 })).state;
  assert.equal(rec(st, DANA).state.popularity, 2);
  st = apply(st, cop(st, 'adjust', DANA, { field: 'popularity', delta: -1 })).state;
  assert.equal(rec(st, DANA).state.popularity, 1);
});

for (const field of ['aiFavor', 'popularity']) {
  test(`B19-AC1 B20-AC4 doc 12: ${field} never goes below 0 (refused, or left at 0)`, () => {
    const st = party([
      mk('dana', DANA, (x) => {
        x.state.aiFavor = 0;
        x.state.popularity = 0;
      }),
    ]);
    let out = null;
    try {
      out = A().applyOp(st, cop(st, 'adjust', DANA, { field, delta: -1 }), ctxOf());
    } catch (e) {
      assert.ok(REJECTED.includes(e.message), `refusal code ${e.message} is a rejected code`);
      return;
    }
    assert.equal(rec(out.state, DANA).state[field], 0);
  });
}

test('F2-AC2 adjust: a delta other than +1/-1 or another field is refused invalid', () => {
  const st = party();
  for (const f of [
    { field: 'aiFavor', delta: 2 },
    { field: 'aiFavor', delta: 0 },
    { field: 'popularity', delta: -5 },
    { field: 'level', delta: 1 },
    { field: 'mana', delta: 1 },
  ])
    refuse(st, cop(st, 'adjust', DANA, f), 'invalid');
});

// ================================================================ edit (B15)
for (const [field, { lo, hi }] of Object.entries(CONTRACT.EDIT)) {
  test(`B15-AC1 edit ${field}: sets the value; outside ${lo}..${hi} or not whole is refused invalid`, () => {
    const st = party();
    const v = Math.min(hi, lo + 2);
    const out = apply(st, cop(st, 'edit', DANA, { field, value: v }));
    assert.equal(rec(out.state, DANA).state[field], v);
    for (const bad of [lo - 1, hi + 1, lo + 0.5, String(v)])
      refuse(st, cop(st, 'edit', DANA, { field, value: bad }), 'invalid');
  });
}

test('B15-AC1 B4-AC3 edit mana: 0..max (INT score); above max or below 0 is refused invalid', () => {
  const st = party();
  const out = apply(st, cop(st, 'edit', DANA, { field: 'mana', value: 2 }));
  assert.equal(rec(out.state, DANA).state.mana, 2);
  apply(st, cop(st, 'edit', DANA, { field: 'mana', value: 0 }));
  apply(st, cop(st, 'edit', DANA, { field: 'mana', value: 5 }));
  refuse(st, cop(st, 'edit', DANA, { field: 'mana', value: 6 }), 'invalid');
  refuse(st, cop(st, 'edit', DANA, { field: 'mana', value: -1 }), 'invalid');
});

test('B15-AC1 B15-AC3 edit skillRank:<name> sets the rank (0..15) and the damage rank die follows (Table 14)', () => {
  const st = party();
  const out = apply(st, cop(st, 'edit', DANA, { field: 'skillRank:Warhammer', value: 4 }));
  assert.equal(skillOf(rec(out.state, DANA), 'Warhammer').rk, 4);
  const r1 = doRoll(out.state, DANA, 'attack', 'Warhammer', {}, { rng: faceRng(10) });
  assert.equal(r1.e.total, 10 + 4 + 3);
  const o2 = apply(r1.state, cop(r1.state, 'degree', DANA, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG });
  assert.equal(damageEntry(o2).total, 10 + 4 + 3, '1d10 + 1d4 (rank 4) + STR at max');
  refuse(st, cop(st, 'edit', DANA, { field: 'skillRank:Warhammer', value: 16 }), 'invalid');
  refuse(st, cop(st, 'edit', DANA, { field: 'skillRank:Warhammer', value: -1 }), 'invalid');
  refuse(st, cop(st, 'edit', DANA, { field: 'skillRank:Nonesuch', value: 2 }), ['invalid', 'not_found']);
});

test('B15-AC1 F2-AC2 edit: a field outside the closed list is refused invalid', () => {
  const st = party();
  for (const field of ['slotsLostX', '__proto__', 'constructor', 'state', 'id', 'owner', 'origin', 'dead', ''])
    refuse(st, cop(st, 'edit', DANA, { field, value: 1 }), 'invalid');
});

test('B15-AC3 edit dr: later damage uses the new DR', () => {
  const st = party([mk('rex', REX)]);
  const a = apply(st, cop(st, 'edit', REX, { field: 'dr', value: 2 })).state;
  const b = apply(a, cop(a, 'damage', REX, { amount: 8, mode: 'normal' })).state;
  assert.equal(rec(b, REX).state.slotsLost, 2, '8 - 2 DR = 6 -> 2 slots at slot value 3');
});

// ================================================================ skillAdd, skillRemove (B15-AC2)
test('B15-AC2 skillAdd: a book skill takes its book stat and kind, and leaves Tried untrained', () => {
  let st = party();
  st = doRoll(st, DANA, 'skill', 'Stealth', { untrained: true }).state;
  assert.ok(rec(st, DANA).state.untried.includes('Stealth'));
  st = apply(st, cop(st, 'skillAdd', DANA, { name: 'Stealth', stat: 'CHA', rank: 1 })).state;
  const k = skillOf(rec(st, DANA), 'Stealth');
  assert.ok(k, 'Stealth is on the sheet');
  assert.equal(k.rk, 1);
  assert.equal(k.st, R.SKILLS.Stealth[0], 'a book skill takes its book stat');
  assert.equal(k.kind, R.SKILLS.Stealth[1], 'a book skill takes its book kind');
  assert.ok(!rec(st, DANA).state.untried.includes('Stealth'), 'adding removes it from Tried untrained');
  const r = doRoll(st, DANA, 'skill', 'Stealth', {}, { rng: faceRng(10) });
  assert.equal(r.e.total, 10 + 1 + 2);
});

test('B15-AC2 skillAdd: an own skill takes the stat given', () => {
  const st = party();
  const out = apply(st, cop(st, 'skillAdd', DANA, { name: 'Knitting', stat: 'DEX', rank: 2 }));
  const k = skillOf(rec(out.state, DANA), 'Knitting');
  assert.ok(k);
  assert.equal(k.st, 'DEX');
  assert.equal(k.rk, 2);
});

test('B15-AC2 skillAdd: a skill already on the sheet, an empty name, a bad stat or a rank outside 0..15 is refused invalid', () => {
  const st = party();
  for (const f of [
    { name: 'Warhammer', stat: 'STR', rank: 1 },
    { name: 'warhammer', stat: 'STR', rank: 1 },
    { name: '', stat: 'STR', rank: 1 },
    { name: 'Knitting', stat: 'LUCK', rank: 1 },
    { name: 'Knitting', stat: 'DEX', rank: 16 },
    { name: 'Knitting', stat: 'DEX', rank: -1 },
    { name: '__proto__', stat: 'DEX', rank: 1 },
  ])
    refuse(st, cop(st, 'skillAdd', DANA, f), 'invalid');
});

test('B15-AC2 skillAdd: at the 100-skill limit a new skill is refused (cap or invalid)', () => {
  const r0 = mk('dana', DANA, (x) => {
    for (let i = x.skills.length; i < P.LIMITS.skills; i++)
      x.skills.push({
        n: `Own Skill ${i}`,
        rk: 1,
        st: 'DEX',
        kind: 'Utility',
        ck: 'GM decides',
        tick: false,
        src: '',
        bk: 0,
      });
  });
  const st = party([r0]);
  refuse(st, cop(st, 'skillAdd', DANA, { name: 'Knitting', stat: 'DEX', rank: 1 }), ['cap', 'invalid']);
});

test('B15-AC2 skillRemove removes a skill; a name not on the sheet is refused (not_found or invalid)', () => {
  const st = party();
  const out = apply(st, cop(st, 'skillRemove', DANA, { name: 'Survival' }));
  assert.equal(skillOf(rec(out.state, DANA), 'Survival'), undefined);
  refuse(st, cop(st, 'skillRemove', DANA, { name: 'Nonesuch' }), ['not_found', 'invalid']);
});

// ================================================================ reminders (B18, B14-AC2)
test('B18-AC1 reminderAdd matches DCCPlay.addReminder (notes once per text, injuries with their penalty)', () => {
  let st = party();
  const r0 = rec(st, DANA);
  st = apply(st, cop(st, 'reminderAdd', DANA, { text: 'Held', on: false })).state;
  st = apply(st, cop(st, 'reminderAdd', DANA, { text: 'Minor Injury', on: true })).state;
  const want = P.addReminder(P.addReminder(r0, 'Held', false), 'Minor Injury', true).state.reminders;
  assert.deepEqual(rec(st, DANA).state.reminders, want);
  const r1 = doRoll(st, DANA, 'skill', 'Survival', {}, { rng: faceRng(10) });
  assert.equal(r1.e.total, 10 + 3 + 2 - 2, 'B14-AC2 an injury switched on applies to the next check');
});

test('B18-AC1 reminderAdd: empty text is refused invalid', () => {
  const st = party();
  refuse(st, cop(st, 'reminderAdd', DANA, { text: '', on: false }), 'invalid');
  refuse(st, cop(st, 'reminderAdd', DANA, { text: '   ', on: false }), 'invalid');
});

test('B18-AC1 B14-AC2 reminderToggle switches an injury penalty; reminderClear removes the reminder', () => {
  let st = party([mk('dana', DANA, (x) => (x.state.reminders = [{ t: 'Minor Injury', pen: -2, on: false }]))]);
  st = apply(st, cop(st, 'reminderToggle', DANA, { index: 0, on: true })).state;
  assert.equal(rec(st, DANA).state.reminders[0].on, true);
  assert.equal(P.derive(rec(st, DANA)).standing, -2);
  st = apply(st, cop(st, 'reminderToggle', DANA, { index: 0, on: false })).state;
  assert.equal(rec(st, DANA).state.reminders[0].on, false);
  st = apply(st, cop(st, 'reminderClear', DANA, { index: 0 })).state;
  assert.equal(rec(st, DANA).state.reminders.length, 0);
});

test('F2-AC2 reminderToggle / reminderClear: an index with no reminder is refused (not_found or invalid)', () => {
  const st = party();
  refuse(st, cop(st, 'reminderToggle', DANA, { index: 0, on: true }), ['not_found', 'invalid']);
  refuse(st, cop(st, 'reminderClear', DANA, { index: 3 }), ['not_found', 'invalid']);
  refuse(st, cop(st, 'reminderClear', DANA, { index: -1 }), ['not_found', 'invalid']);
});

// ================================================================ customWeapon (B16-AC2)
test('B16-AC2 customWeapon sets the die, damage stat and range; the attack then rolls like any other', () => {
  const st = party([mk('gsam', GSAM)]);
  const out = apply(st, cop(st, 'customWeapon', GSAM, { name: 'Tuba Swing', die: '1d6', stat: 'STR', range: 'Melee' }));
  const a = rec(out.state, GSAM).attacks['Tuba Swing'];
  assert.equal(a.die, '1d6');
  assert.equal(a.stat, 'STR');
  assert.notEqual(a.range, 'Ranged');
  const r1 = doRoll(out.state, GSAM, 'attack', 'Tuba Swing', {}, { rng: faceRng(10) });
  assert.equal(r1.e.total, 10 + 3 + 3);
  const o2 = apply(r1.state, cop(r1.state, 'degree', GSAM, { logId: r1.id, degree: 'success' }), { rng: MAX_RNG });
  assert.equal(damageEntry(o2).total, 6 + 2 + 3);
  const rng = apply(st, cop(st, 'customWeapon', GSAM, { name: 'Tuba Swing', die: '1d8', stat: '', range: 'Ranged' }));
  assert.equal(rec(rng.state, GSAM).attacks['Tuba Swing'].range, 'Ranged');
});

test('B16-AC2 customWeapon: a die outside the choices, an unknown stat or range, or a reserved name is refused invalid', () => {
  const st = party([mk('gsam', GSAM)]);
  const ok = { name: 'Tuba Swing', die: '1d6', stat: 'STR', range: 'Melee' };
  for (const bad of [
    { die: '1d20' },
    { die: '3d6' },
    { stat: 'LUCK' },
    { range: 'Far' },
    { name: '__proto__' },
    { name: 'constructor' },
  ])
    refuse(st, cop(st, 'customWeapon', GSAM, { ...ok, ...bad }), 'invalid');
});

// ================================================================ undo (B3-AC5, B15-AC3, F2-AC5)
test('B3-AC5 undo reverses the last change: the record is as it was', () => {
  let st = party([mk('rex', REX)]);
  const before = clone(rec(st, REX));
  st = apply(st, cop(st, 'damage', REX, { amount: 14, mode: 'normal' })).state;
  assert.equal(rec(st, REX).state.slotsLost, 4);
  const out = apply(st, cop(st, 'undo', REX, {}));
  assert.deepEqual(rec(out.state, REX), before);
  assert.ok(out.changed.includes(REX));
});

test('B15-AC3 undo covers edits and mana', () => {
  let st = party();
  const before = clone(rec(st, MARCUS));
  st = apply(st, cop(st, 'edit', MARCUS, { field: 'level', value: 3 })).state;
  st = doRoll(st, MARCUS, 'spell', 'Fire Fingers').state;
  st = apply(st, cop(st, 'undo', MARCUS, {})).state;
  assert.equal(rec(st, MARCUS).state.mana, 6, 'undo gives the mana back');
  assert.equal(rec(st, MARCUS).state.level, 3);
  st = apply(st, cop(st, 'undo', MARCUS, {})).state;
  assert.deepEqual(rec(st, MARCUS), before);
});

test('B3-AC5 undo with nothing to undo is refused (invalid or not_found)', () => {
  const st = party();
  refuse(st, cop(st, 'undo', DANA, {}), ['invalid', 'not_found']);
});

test('F2-AC5 undo keeps 20 steps per crawler: 20 undos apply, the 21st is refused', () => {
  let st = party([mk('dana', DANA)]);
  for (let i = 0; i < 25; i++) st = apply(st, cop(st, 'adjust', DANA, { field: 'popularity', delta: 1 })).state;
  assert.ok(undos(st, DANA).length <= 20, `undo holds at most 20 (has ${undos(st, DANA).length})`);
  for (let i = 0; i < 20; i++) st = apply(st, cop(st, 'undo', DANA, {})).state;
  assert.equal(rec(st, DANA).state.popularity, 5, 'the 20 newest changes were undone');
  refuse(st, cop(st, 'undo', DANA, {}), ['invalid', 'not_found']);
});

test('F2-AC5 undo entries hold { rec, label, by }', () => {
  const st = apply(party(), cop(party(), 'damage', DANA, { amount: 4, mode: 'normal' })).state;
  const u = undos(st, DANA);
  assert.equal(u.length, 1);
  assert.ok(u[0].rec && u[0].rec.id === DANA, 'undo entry keeps the previous record');
  assert.equal(typeof u[0].label, 'string');
  assert.ok(u[0].label.length > 0, 'undo entry has a label');
  assert.ok('by' in u[0], 'undo entry says who made the change');
  assert.equal(u[0].rec.state.slotsLost, 0);
});

test("F2-AC5 a player's undo reverts that player's own last change", () => {
  const p1 = playerActor('seat-p1', 'Dana (sample)');
  let st = party();
  st = apply(st, cop(st, 'damage', DANA, { amount: 8, mode: 'normal' }), { actor: p1 }).state;
  assert.equal(rec(st, DANA).state.slotsLost, 4);
  st = apply(st, cop(st, 'undo', DANA, {}), { actor: p1 }).state;
  assert.equal(rec(st, DANA).state.slotsLost, 0);
});

test("F2-AC5 a player's undo never reverts the GM's change", () => {
  const p1 = playerActor('seat-p1', 'Dana (sample)');
  let st = party();
  st = apply(st, cop(st, 'damage', DANA, { amount: 8, mode: 'normal' }), { actor: p1 }).state;
  st = apply(st, cop(st, 'adjust', DANA, { field: 'aiFavor', delta: 1 }), { actor: GM }).state;
  assert.equal(rec(st, DANA).state.aiFavor, 2);
  let out = null;
  try {
    out = A().applyOp(st, cop(st, 'undo', DANA, {}), ctxOf({ actor: p1 }));
  } catch (e) {
    assert.ok(REJECTED.includes(e.message), `refusal code ${e.message} is a rejected code`);
    return;
  }
  assert.equal(rec(out.state, DANA).state.aiFavor, 2, "the GM's AI Favor change must survive the player's undo");
});

test('F2-AC5 the GM may undo any change', () => {
  const p1 = playerActor('seat-p1', 'Dana (sample)');
  let st = party();
  st = apply(st, cop(st, 'damage', DANA, { amount: 8, mode: 'normal' }), { actor: p1 }).state;
  st = apply(st, cop(st, 'undo', DANA, {}), { actor: GM }).state;
  assert.equal(rec(st, DANA).state.slotsLost, 0);
});

// ================================================================ log cap and by (F2-AC5, B10-AC1)
test('F2-AC5 B10-AC1 the roll log keeps at most 50 entries per crawler, dropping the oldest', () => {
  let st = party([mk('dana', DANA), mk('rex', REX)]);
  const ids = [];
  for (let i = 0; i < 60; i++) {
    const r = doRoll(st, DANA, 'stat', 'STR', {}, { rng: faceRng((i % 20) + 1) });
    ids.push(r.id);
    st = r.state;
  }
  st = doRoll(st, REX, 'stat', 'STR').state;
  const L = logs(st, DANA);
  assert.equal(L.length, 50);
  const kept = new Set(L.map((e) => e.id));
  for (const id of ids.slice(-50)) assert.ok(kept.has(id), 'the newest 50 are kept');
  for (const id of ids.slice(0, 10)) assert.ok(!kept.has(id), 'the oldest are dropped');
  assert.equal(logs(st, REX).length, 1, 'the cap is per crawler');
});

test("F2-AC5 a player's roll is logged with by = the acting crawler's name", () => {
  const p1 = playerActor('seat-p1', 'Dana (sample)');
  const { e } = doRoll(party(), DANA, 'skill', 'Survival', {}, { actor: p1 });
  assert.equal(e.by, 'Dana (sample)');
});

// ================================================================ party ops: import, remove, release, claim, rename
test('B1-AC1 import a DCC5. code adds a crawler built by DCCPlay.fromCode with a new id', () => {
  const st = party([mk('dana', DANA)]);
  const out = apply(st, pop('import', { codes: [CODE.rex] }));
  assert.equal(out.state.crawlers.length, 2);
  const added = out.state.crawlers.find((c) => c.rec.id !== DANA);
  const want = P.fromCode(CODE.rex, { now: NOW_MS, id: added.rec.id });
  for (const k of ['identity', 'stats', 'skills', 'attacks', 'state', 'origin'])
    assert.deepEqual(added.rec[k], want[k]);
  assert.ok(out.changed.includes(added.rec.id));
  assert.equal(added.owner, '');
});

test('B11-AC3 B1 import a DCT1. code restores the exported record with a new id', () => {
  const src = mk('rex', 'crexsrc', (x) => {
    x.state.slotsLost = 3;
    x.state.mana = 1;
  });
  const st = party([mk('dana', DANA)]);
  const out = apply(st, pop('import', { codes: [P.exportCode(src)] }));
  const added = out.state.crawlers.find((c) => c.rec.id !== DANA);
  assert.notEqual(added.rec.id, 'crexsrc', 'the import gets a new id');
  assert.equal(added.rec.state.slotsLost, 3);
  assert.equal(added.rec.state.mana, 1);
  assert.deepEqual(added.rec.identity, src.identity);
});

test('B1 import adds up to 4 codes at once, each with its own id', () => {
  const st = party([mk('dana', DANA)]);
  const out = apply(st, pop('import', { codes: [CODE.rex, CODE.gsam, CODE.marcus, CODE.sam] }));
  assert.equal(out.state.crawlers.length, 5);
  assert.equal(new Set(out.state.crawlers.map((c) => c.rec.id)).size, 5);
});

test('B1-AC2 import: 0 or 5 codes, a bad, old or oversized code is refused invalid and nothing is added', () => {
  const st = party([mk('dana', DANA)]);
  const old = 'DCC3.' + Buffer.from(JSON.stringify({ n: 'Rosa', no: '7710244' })).toString('base64');
  for (const codes of [
    [],
    [CODE.rex, CODE.gsam, CODE.marcus, CODE.sam, CODE.dana],
    [CODE.rex, 'not a crawler code'],
    [old],
    ['DCC5.' + 'A'.repeat(20001)],
    ['DCT1.' + 'A'.repeat(60001)],
    [CODE.rex, 'DCT1.e30='],
  ])
    refuse(st, pop('import', { codes }), 'invalid');
});

test('F2-AC1 B1 F caps: import past 12 crawlers is refused cap and nothing is added', () => {
  const twelve = [];
  for (let i = 0; i < 12; i++) twelve.push(mk('dana', `cd${i}`, (x) => (x.identity.no = String(1000000 + i))));
  refuse(party(twelve), pop('import', { codes: [CODE.rex] }), 'cap');
  const eleven = twelve.slice(0, 11);
  refuse(party(eleven), pop('import', { codes: [CODE.rex, CODE.gsam] }), 'cap');
  apply(party(eleven), pop('import', { codes: [CODE.rex] }));
});

test('F2-AC1 remove takes the crawler, its log and its undo out of the party', () => {
  let st = party([mk('dana', DANA), mk('rex', REX)]);
  st = doRoll(st, DANA, 'stat', 'STR').state;
  st = apply(st, cop(st, 'damage', DANA, { amount: 4, mode: 'normal' })).state;
  const out = apply(st, pop('remove', { cid: DANA }));
  assert.equal(find(out.state, DANA), undefined);
  assert.equal(logs(out.state, DANA).length, 0);
  assert.equal(undos(out.state, DANA).length, 0);
  assert.ok(find(out.state, REX));
  refuse(out.state, pop('remove', { cid: DANA }), 'not_found');
});

test('F2-AC1 claim sets the owner to the acting seat; a claimed crawler is refused taken', () => {
  const st = party();
  const out = apply(st, pop('claim', { cid: DANA }), { actor: playerActor('seat-p1', '') });
  assert.equal(find(out.state, DANA).owner, 'seat-p1');
  refuse(out.state, pop('claim', { cid: DANA }), 'taken', { actor: playerActor('seat-p2', '') });
  refuse(st, pop('claim', { cid: 'cnobody' }), 'not_found', { actor: playerActor('seat-p1', '') });
});

test('F2-AC1 release clears the owner', () => {
  let st = party();
  st = apply(st, pop('claim', { cid: DANA }), { actor: playerActor('seat-p1', '') }).state;
  const out = apply(st, pop('release', { cid: DANA }));
  assert.equal(find(out.state, DANA).owner, '');
  refuse(st, pop('release', { cid: 'cnobody' }), 'not_found');
});

test('F2-AC1 rename takes a name of 1 to 40 characters; empty or longer is refused invalid', () => {
  const st = party();
  const out = apply(st, pop('rename', { name: 'Tuesday Group' }));
  if ('name' in out.state) assert.equal(out.state.name, 'Tuesday Group');
  apply(st, pop('rename', { name: 'x'.repeat(40) }));
  refuse(st, pop('rename', { name: '' }), 'invalid');
  refuse(st, pop('rename', { name: 'x'.repeat(41) }), 'invalid');
  refuse(st, pop('rename', { name: 42 }), 'invalid');
});

// ================================================================ versions and stale (F2-AC3)
/** A state with one of everything the crawler ops need, and a valid example of each crawler op. */
function staleFixture() {
  let st = party([
    mk('dana', DANA, (x) => {
      x.state.aiFavor = 3;
      x.state.reminders = [{ t: 'Minor Injury', pen: -2, on: false }];
      x.state.effects = [{ id: 'held', stacks: 1, rounds: null }]; // something for effectRemove (SPEC P)
    }),
    mk('gsam', GSAM),
    mk('rex', REX, (x) => {
      x.state.slotsLost = 10;
      x.state.dying = 3;
    }),
  ]);
  // reroll and damageTyped act only on the crawler's last d20 entry (B9-AC1 "rerolls the last d20"): Dana's last
  // d20 entry is the Survival check, Gold Sam's the typed Handgun hit.
  const atk = doRoll(st, DANA, 'attack', 'Warhammer', {}, { rng: faceRng(12) });
  st = atk.state;
  const ev = doRoll(st, DANA, 'evade', 'Evade', {}, { rng: faceRng(8) });
  st = ev.state;
  const sk = doRoll(st, DANA, 'skill', 'Survival', {}, { rng: faceRng(8) });
  st = sk.state;
  const typed = doRoll(st, GSAM, 'attack', 'Handgun', { typed: { d20: [12] } });
  st = apply(typed.state, cop(typed.state, 'degree', GSAM, { logId: typed.id, degree: 'success' })).state;
  st = apply(st, cop(st, 'damage', DANA, { amount: 2, mode: 'normal' })).state; // something to undo
  const examples = {
    roll: [DANA, { kind: 'skill', name: 'Survival', ...ROLL_DEFAULTS }],
    degree: [DANA, { logId: atk.id, degree: 'success' }],
    damageTyped: [GSAM, { logId: typed.id, ...TYPED_DMG([5], [1]) }],
    reroll: [DANA, { logId: sk.id }],
    evadeResult: [DANA, { logId: ev.id, degree: 'fail', amount: 4, area: false, mode: 'normal' }],
    damage: [DANA, { amount: 4, mode: 'normal' }],
    heal: [DANA, { slots: 1 }],
    restoreMana: [DANA, { amount: 1 }],
    rest: [DANA, { kind: 'hour' }],
    dyingTick: [REX, {}],
    round: [DANA, { action: 'combatOn' }],
    adjust: [DANA, { field: 'popularity', delta: 1 }],
    edit: [DANA, { field: 'level', value: 2 }],
    skillAdd: [DANA, { name: 'Knitting', stat: 'DEX', rank: 1 }],
    skillRemove: [DANA, { name: 'Survival' }],
    reminderAdd: [DANA, { text: 'Held', on: false }],
    reminderToggle: [DANA, { index: 0, on: true }],
    reminderClear: [DANA, { index: 0 }],
    customWeapon: [GSAM, { name: 'Tuba Swing', die: '1d6', stat: 'STR', range: 'Melee' }],
    undo: [DANA, {}],
    effectAdd: [DANA, { effect: 'poisoned' }],
    effectRemove: [DANA, { index: 0 }],
    cleanUp: [DANA, {}],
    popAward: [DANA, { reason: 'event' }],
    popLoss: [DANA, { reasons: ['boring'] }],
  };
  return { st, examples };
}

test('F2-AC3 every crawler op type in the op table has a stale-check example here', () => {
  const { examples } = staleFixture();
  assert.deepEqual(Object.keys(examples).sort(), OP_TYPES.filter((t) => !PARTY_OPS.includes(t)).sort());
});

for (const type of OP_TYPES.filter((t) => !PARTY_OPS.includes(t))) {
  test(`F2-AC3 ${type}: with the crawler's ver as base it applies; any other base is refused stale with no change`, () => {
    const { st, examples } = staleFixture();
    const [cid, fields] = examples[type];
    const v = ver(st, cid);
    apply(st, cop(st, type, cid, fields, v));
    for (const base of [v - 1, v + 1, st.version + 5, -1]) refuse(st, cop(st, type, cid, fields, base), 'stale');
  });
}

test('F2-AC3 an op on one crawler leaves the other crawlers ver alone, and a stale base on another crawler stays stale', () => {
  let st = party();
  const vMarcus = ver(st, MARCUS);
  st = apply(st, cop(st, 'damage', DANA, { amount: 4, mode: 'normal' })).state;
  assert.equal(ver(st, MARCUS), vMarcus);
  assert.equal(ver(st, DANA), st.version);
  const oldBase = ver(st, DANA) - 1;
  refuse(st, cop(st, 'heal', DANA, { slots: 1 }, oldBase), 'stale');
  apply(st, cop(st, 'heal', MARCUS, { slots: 1 }, vMarcus));
});

test('F2-AC3 party ops carry no base and apply on meaning', () => {
  let st = party();
  st = apply(st, cop(st, 'damage', DANA, { amount: 4, mode: 'normal' })).state;
  const out = apply(st, pop('rename', { name: 'Night Shift' }));
  assert.equal(out.state.version, st.version + 1);
});

// ================================================================ purity and determinism (F2-AC1, F2-AC7)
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
const BOOK_SKILLS = Object.keys(R.SKILLS);
const POOL = [CODE.dana, CODE.marcus, CODE.sam, CODE.rex, CODE.gsam];

/** One random op for the current state: mostly well formed, some out of range, some stale, some for no crawler. */
function randomOp(rand, st) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const type = pick(OP_TYPES);
  const c = st.crawlers.length ? pick(st.crawlers) : null;
  const cid = c && rand() > 0.03 ? c.rec.id : 'cnobody';
  const r = c ? c.rec : null;
  const L = logs(st, cid);
  const logId = L.length && rand() > 0.05 ? pick(L).id : 'no-such-entry';
  const skills = r ? r.skills.map((k) => k.n) : ['Survival'];
  let fields;
  switch (type) {
    case 'roll': {
      const kind = pick(['skill', 'attack', 'spell', 'stat', 'evade']);
      let name, untrained;
      if (kind === 'stat') [name, untrained] = [pick(R.STATS), false];
      else if (kind === 'evade') [name, untrained] = ['Evade', false];
      else if (rand() < 0.7) [name, untrained] = [pick(skills), false];
      else [name, untrained] = [pick(BOOK_SKILLS.concat(Object.keys(R.SPELLS))), true];
      const adv = rand() < 0.2,
        dis = rand() < 0.2;
      fields = {
        kind,
        name,
        untrained,
        adv,
        dis,
        mod: rand() < 0.05 ? 150 : int(-3, 3),
        target: rand() < 0.5 ? null : int(5, 30),
      };
      if (rand() < 0.2) fields.typed = { d20: adv !== dis ? [int(0, 21), int(1, 20)] : [int(0, 21)] };
      break;
    }
    case 'degree':
      fields = { logId, degree: pick(DEGREE_IDS.concat(['meh'])) };
      break;
    case 'damageTyped':
      fields = { logId, ...TYPED_DMG([int(0, 11)], [int(1, 2)]) };
      break;
    case 'reroll':
      fields = { logId };
      break;
    case 'evadeResult':
      fields = {
        logId,
        degree: pick(DEGREE_IDS),
        amount: int(0, 40),
        area: rand() < 0.3,
        mode: pick(['normal', 'resist', 'vuln', 'immune']),
      };
      break;
    case 'damage':
      fields = {
        amount: rand() < 0.03 ? 10000 : int(0, 40),
        mode: pick(['normal', 'resist', 'vuln', 'immune', 'acid']),
      };
      break;
    case 'heal':
      fields = { slots: int(0, 11) };
      break;
    case 'restoreMana':
      fields = { amount: rand() < 0.3 ? 'full' : int(0, 12) };
      break;
    case 'rest':
      fields = { kind: pick(['hour', 'short', 'long', 'day', 'nap']) };
      break;
    case 'dyingTick':
      fields = {};
      break;
    case 'round':
      fields = { action: pick(['combatOn', 'combatOff', 'newRound', 'extraAction', 'pause']) };
      break;
    case 'adjust':
      fields = {
        field: pick(['aiFavor', 'popularity', 'aiFavor', 'popularity', 'level']),
        delta: pick([1, -1, -1, 2]),
      };
      break;
    case 'edit': {
      const field = pick(Object.keys(CONTRACT.EDIT).concat(['mana', 'skillRank:' + pick(skills), 'bogus']));
      fields = { field, value: int(-2, 20) };
      break;
    }
    case 'skillAdd':
      fields = {
        name: pick(BOOK_SKILLS.concat(['Knitting', 'Juggling', ''])),
        stat: pick(R.STATS.concat(['LUCK'])),
        rank: int(0, 16),
      };
      break;
    case 'skillRemove':
      fields = { name: rand() < 0.8 ? pick(skills) : 'Nonesuch' };
      break;
    case 'reminderAdd':
      fields = {
        text: pick(['Held', 'Minor Injury', 'Fatigued', 'Major Injury', 'Watch the door', '']),
        on: rand() < 0.5,
      };
      break;
    case 'reminderToggle':
      fields = { index: int(0, 3), on: rand() < 0.5 };
      break;
    case 'reminderClear':
      fields = { index: int(-1, 3) };
      break;
    case 'customWeapon':
      fields = {
        name: rand() < 0.8 ? 'Tuba Swing' : '__proto__',
        die: pick(P.DICE_CHOICES.concat(['1d20'])),
        stat: pick(R.STATS.concat(['', 'LUCK'])),
        range: pick(['Melee', 'Ranged', 'Far']),
      };
      break;
    case 'undo':
      fields = {};
      break;
    case 'import':
      fields = {
        codes:
          rand() < 0.1
            ? ['not a crawler code']
            : Array.from({ length: int(1, rand() < 0.05 ? 5 : 2) }, () => pick(POOL)),
      };
      break;
    case 'remove':
    case 'release':
    case 'claim':
      fields = { cid: st.crawlers.length > 2 || type !== 'remove' ? cid : 'cnobody' };
      break;
    case 'rename':
      fields = { name: 'x'.repeat(int(0, 45)) };
      break;
  }
  if (PARTY_OPS.includes(type)) return { op: pop(type, fields), stale: false };
  const v = c && cid !== 'cnobody' ? c.ver : 0;
  const stale = cid !== 'cnobody' && rand() < 0.12;
  return { op: cop(st, type, cid, fields, stale ? v + pick([-1, 1, 3]) : v), stale };
}

function randomActor(rand, st) {
  if (rand() < 0.8) return GM;
  const seat = rand() < 0.5 ? 'seat-p1' : 'seat-p2';
  const mine = st.crawlers.find((c) => c.owner === seat);
  return playerActor(seat, mine ? mine.rec.identity.name : '');
}

function checkInvariants(st, prev, op, label, actor) {
  assert.ok(Number.isInteger(st.version), `${label}: version is a whole number`);
  assert.ok(st.crawlers.length <= 12, `${label}: at most 12 crawlers`);
  for (const c of st.crawlers) {
    const s = c.rec.state;
    assert.ok(Number.isInteger(c.ver) && c.ver <= st.version, `${label}: ver ${c.ver} <= version ${st.version}`);
    assert.ok(s.slotsLost >= 0 && s.slotsLost <= 10, `${label}: slots lost ${s.slotsLost} stays 0..10`);
    assert.ok(s.mana >= 0 && s.mana <= c.rec.stats.INT.enh, `${label}: mana ${s.mana} stays 0..max`);
    assert.ok(s.aiFavor >= 0, `${label}: AI Favor never below 0`);
    assert.ok(s.popularity >= 0, `${label}: Popularity never below 0 (GM ruling)`);
    assert.ok(logs(st, c.rec.id).length <= 50, `${label}: at most 50 log entries per crawler`);
    assert.ok(undos(st, c.rec.id).length <= 20, `${label}: at most 20 undo steps per crawler`);
    assert.doesNotThrow(() => P.sanitize(c.rec), `${label}: record still passes DCCPlay.sanitize strictly`);
    const old = find(prev, c.rec.id);
    if (old && !['adjust', 'edit', 'undo'].includes(op.type))
      assert.ok(
        s.aiFavor <= old.rec.state.aiFavor,
        `${label}: AI Favor is never awarded by ${op.type} (doc 12: the GM decides, by adjust or edit)`,
      );
    if (old && actor.role !== CONTRACT.GM_ROLE && ['adjust', 'edit'].includes(op.type))
      assert.ok(
        s.aiFavor <= old.rec.state.aiFavor,
        `${label}: a player's ${op.type} never raises AI Favor (review-F2 decision 1: GM only)`,
      );
  }
}

/** Run `steps` random ops from `seed`; returns the trace of outcomes and the final state. */
function runSequence(seed, steps) {
  const rand = mulberry32(seed);
  const dice = mulberry32(seed ^ 0x5eed);
  let st = party([mk('dana', DANA), mk('marcus', MARCUS), mk('rex', REX), mk('gsam', GSAM)]);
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
      assert.ok(REJECTED.includes(code), `${label}: refusal "${code}" is a rejected code`);
    }
    assert.deepEqual(st, before, `${label}: applyOp never mutates its input`);
    if (stale) assert.ok(code !== null, `${label}: a stale op must be refused (F2-AC3), it applied`);
    if (out) {
      assert.equal(out.state.version, st.version + 1, `${label}: version rises by 1`);
      checkInvariants(out.state, st, op, label, actor);
      st = out.state;
    }
    trace.push(code || 'ok');
  }
  return { trace, state: st };
}

const PROP_SEEDS = [20261210, 7, 424242];
const PROP_STEPS = 300;
console.log(`# actions.test.mjs property seeds ${PROP_SEEDS.join(', ')} (${PROP_STEPS} ops each)`);

for (const seed of PROP_SEEDS) {
  test(`F2-AC2 F2-AC7 property, seed ${seed}: refusals leave state unchanged; slots 0..10, mana 0..max, version only rises, stale never applies`, () => {
    const { trace, state } = runSequence(seed, PROP_STEPS);
    const applied = trace.filter((t) => t === 'ok').length;
    assert.ok(applied >= PROP_STEPS / 5, `the sequence should apply a fair share of ops (applied ${applied})`);
    assert.ok(trace.includes('stale'), 'the sequence exercised stale ops');
    assert.ok(state.version >= applied, 'version counts every applied op');
  });
}

/** Run fn with Math.random and Date.now replaced, so a leak of either changes the result. */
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

test('F2-AC7 F2-AC1 the same seeded op sequence gives the same state; dice only from ctx.rng, time only from ctx.now', () => {
  const a = withLeakyGlobals(0.11, () => runSequence(99, 200));
  const b = withLeakyGlobals(0.87, () => runSequence(99, 200));
  assert.deepEqual(a.trace, b.trace);
  assert.deepEqual(a.state, b.state, 'Math.random or Date.now leaked into the state');
});

test('F2-AC1 applyOp does not mutate a deep-frozen input state', () => {
  const deepFreeze = (o) => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      for (const v of Object.values(o)) deepFreeze(v);
    }
    return o;
  };
  const { st, examples } = staleFixture();
  deepFreeze(st);
  for (const [type, [cid, fields]] of Object.entries(examples)) {
    try {
      A().applyOp(st, cop(st, type, cid, fields), ctxOf());
    } catch (e) {
      assert.ok(REJECTED.includes(e.message), `${type} on a frozen state threw ${e && e.message} (mutation?)`);
    }
  }
});
