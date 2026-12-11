// Test-only fixtures for SPEC "Workstream K", slice M1 (src/combat/combat.js, DCCCombat, and the fight ops of
// DCCActions.applyOp). Shared by tests/unit/combat*.test.mjs. Written from the spec before the code.
// Every monster here is invented ("Test Mob", "Brass Drone", "Cog Hound"); nothing comes from the game.
// Crawlers are the original samples and golden crawlers, built the way tests/unit/actions.test.mjs builds them.
// Dice come only from an injected rng (constant or mulberry32); time only from a fixed `now`.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '../..');
export const COMBAT_PATH = '../../src/combat/combat.js';

export const R = require('../../src/rules/rules.js');
export const P = require('../../src/rules/play.js');
export const S = require('../../src/rules/samples.js');
export const L = require('../../src/library/library.js');
export const A = require('../../src/rules/actions.js');

let C0 = null,
  loadError = null;
try {
  C0 = require(COMBAT_PATH);
} catch (e) {
  loadError = e;
}
/** DCCCombat, or a clear failure while src/combat/combat.js does not exist yet. */
export const C = () => {
  if (loadError) throw new Error(`cannot load src/combat/combat.js (DCCCombat, SPEC K interface): ${loadError.message}`);
  assert.ok(C0 && typeof C0 === 'object', 'src/combat/combat.js must export the DCCCombat object (module.exports)');
  return C0;
};

// ---------------------------------------------------------------- the spec's tables, word for word
export const STEPS = [
  { n: 1, id: 'declare', name: 'Mob declaration' },
  { n: 2, id: 'react', name: 'Reactions' },
  { n: 3, id: 'resolve', name: 'Mobs resolve' },
  { n: 4, id: 'act', name: 'Crawler actions' },
  { n: 5, id: 'cleanup', name: 'Clean Up' },
];
export const LIMITS = { mobs: 40, entries: 12, perEntry: 20, targets: 12, undo: 20, log: 100, applied: 200 };
export const FIGHT_OPS = [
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
];
export const LOG_KINDS = ['start', 'step', 'damage', 'heal', 'declare', 'roll', 'edit', 'down', 'add', 'end', 'undo'];
export const REJECTED = [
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
// Keys a player's view must never carry (M1-AC8)
export const HIDDEN_KEYS = [
  'slots',
  'slotsLost',
  'slotValue',
  'dr',
  'evade',
  'stats',
  'mods',
  'resist',
  'vuln',
  'immune',
  'damage',
  'note',
  'loot',
  'special',
  'rolled',
  'undo',
  'applied',
  'log',
];

// mobDamage's damage type. The op table names the field `type`, but every op's `type` is its op type ('mobDamage'),
// so the two clash. Reading chosen: the damage type goes in `damageType`. The lead must amend the op table; change
// this one line if the amendment picks another name.
export const DAMAGE_TYPE = 'damageType';

// ---------------------------------------------------------------- invented monsters (valid L records)
const stats = (STR, INT, CON, DEX, CHA) => ({ STR, INT, CON, DEX, CHA });
const attack = (name, hitN, hitF, dmg, dmgF, type, shape, range) => ({
  name,
  hit: { n: hitN, f: hitF },
  dmg,
  dmgF,
  type,
  shape,
  range,
  splash: false,
  debuff: '',
});
/** An ordinary mob: 10 slots of 2, DR 1+F, Evade 10+F; resists Cold, vulnerable to Holy, immune to Poison. */
export const TEST_MOB = Object.freeze({
  v: 1,
  name: 'Test Mob',
  where: 'Test Hall',
  kind: 'mob',
  size: 4,
  type: 'Construct',
  level: 2,
  hb: { slots: 10, each: 2 },
  dr: { n: 1, f: true },
  surprise: { n: 2, f: false },
  evade: { n: 10, f: true },
  move: { ft: 30, step: false, note: 'clanks' },
  stats: stats(12, 8, 12, 10, 6),
  resist: ['Cold'],
  vuln: ['Holy'],
  immune: ['Poison'],
  attacks: [
    attack('Slam', 12, true, '1d6+1', true, 'Blunt', 'single', '5 ft'),
    attack('Spark', 9, false, '2d4', false, 'Shock', 'cone', '15 ft'),
  ],
  special: [{ name: 'Hum', text: 'It hums before it moves.' }],
  loot: 'A bent cog',
});
/** An Elite: one action per crawler. 6 slots of 1, no DR. */
export const BRASS_DRONE = Object.freeze({
  v: 1,
  name: 'Brass Drone',
  kind: 'elite',
  size: 2,
  type: 'Construct',
  level: 4,
  hb: { slots: 6, each: 1 },
  dr: { n: 0, f: false },
  surprise: { n: 0, f: false },
  evade: { n: 8, f: false },
  move: { ft: 40, step: true, note: '' },
  stats: stats(8, 10, 8, 16, 4),
  resist: [],
  vuln: [],
  immune: [],
  attacks: [attack('Sting', 11, false, '1d4', false, 'Acid', 'line', '20 ft')],
  special: [],
  loot: 'A brass wing',
});
/** A Boss: 3 slots of 3, DR 2; a bite with +F damage and a flat "3" howl. */
export const COG_HOUND = Object.freeze({
  v: 1,
  name: 'Cog Hound',
  kind: 'boss',
  size: 5,
  type: 'Beast',
  level: 6,
  hb: { slots: 3, each: 3 },
  dr: { n: 2, f: false },
  surprise: { n: 1, f: true },
  evade: { n: 13, f: true },
  move: { ft: 50, step: false, note: '' },
  stats: stats(16, 6, 14, 12, 8),
  resist: [],
  vuln: [],
  immune: [],
  attacks: [
    attack('Bite', 13, true, '1d8+2', true, 'Pierce', 'single', '5 ft'),
    attack('Howl', 0, false, '3', false, 'Sonic', 'burst', '30 ft'),
  ],
  special: [{ name: 'Loud', text: 'Everyone hears it.' }],
  loot: 'A brass collar',
});
export const asKind = (m, kind) => ({ ...clone(m), kind });
export const valid = (m) => {
  const r = L.validateMonster(m);
  assert.equal(r.ok, true, `fixture monster ${m && m.name} must validate: ${JSON.stringify(r.errors)}`);
  return r.value;
};

// ---------------------------------------------------------------- crawlers (as in tests/unit/actions.test.mjs)
export const NOW = Date.UTC(2026, 11, 11, 20, 0, 0);
export const NOW36 = NOW.toString(36);
export const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const GOLDEN = JSON.parse(readFileSync(path.join(ROOT, 'tests/golden/builder_golden.json'), 'utf8')).crawlers;
const goldCode = (id) => R.encode(clone(GOLDEN.find((c) => c.id === id).draft));
const SAMPLE_CODES = S.codes();
const CODE = { dana: SAMPLE_CODES[0], marcus: SAMPLE_CODES[1], sam: SAMPLE_CODES[2], rex: goldCode(1) };
export function mk(key, id, mutate) {
  const r = P.fromCode(CODE[key], { now: NOW, id: id || 'c' + key });
  if (mutate) mutate(r);
  return r;
}
export const DANA = 'cdana',
  MARCUS = 'cmarcus',
  SAM = 'csam',
  REX = 'crex';
export const ALL = [DANA, MARCUS, SAM, REX];
/** Four crawlers (Dana, Marcus, Sam, Rex) unless records are given. */
export function party(recs) {
  const st = A.newState(recs || [mk('dana'), mk('marcus'), mk('sam'), mk('rex')], NOW);
  assert.ok(st && Number.isInteger(st.version), 'newState returns a state with an integer version');
  return st;
}

// ---------------------------------------------------------------- rng
export const constRng = (v) => () => v;
export const MIN_RNG = constRng(0);
export const MAX_RNG = constRng(0.999999);
export const face = (f, sides) => (f - 0.5) / sides;
export const faceRng = (f) => constRng(face(f, 20));
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- state access
export const find = (state, cid) => state.crawlers.find((c) => c.rec && c.rec.id === cid);
export const rec = (state, cid) => {
  const c = find(state, cid);
  assert.ok(c, `crawler ${cid} is in the state`);
  return c.rec;
};
export const logs = (state, cid) => (state.logs && state.logs[cid]) || [];
export const undos = (state, cid) => (state.undo && state.undo[cid]) || [];
export const mobOf = (state, letter) => {
  assert.ok(state.fight, 'a fight runs');
  const m = state.fight.mobs.find((x) => x.letter === letter);
  assert.ok(m, `mob ${letter} is in the fight`);
  return m;
};

// ---------------------------------------------------------------- ops and the reducer
export const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
export const PLAYER = { role: 'player', seat: 'seat-p1', label: 'Player 1' };
let opSeq = 0;
/** A fight op (party op: no cid, no base). */
export const fop = (type, fields = {}) => ({ opId: `op-${++opSeq}-k1`, type, ...fields });
/** A crawler op with base = the crawler's ver. */
export function cop(state, type, cid, fields = {}) {
  const c = find(state, cid);
  return { opId: `op-${++opSeq}-k1`, type, cid, base: c ? c.ver : 0, ...fields };
}
export const ctxOf = (o = {}) => ({ rng: o.rng || constRng(0.5), now: () => NOW, actor: o.actor || GM });

/** applyOp must succeed: no mutation of the input, version + 1, changed crawlers get the new ver (M1-AC7). */
export function apply(state, op, o = {}) {
  const before = clone(state);
  let out;
  try {
    out = A.applyOp(state, op, ctxOf(o));
  } catch (e) {
    assert.fail(`${op && op.type} ${JSON.stringify(op).slice(0, 300)} was refused (${e && e.message}) but should apply`);
  }
  assert.deepEqual(state, before, `applyOp(${op.type}) must never mutate its input state`);
  assert.ok(out && typeof out === 'object' && out.state, 'applyOp returns { state, changed, log, result }');
  assert.ok(Array.isArray(out.changed), 'applyOp result.changed is an array of crawler ids');
  assert.equal(out.state.version, state.version + 1, `an applied ${op.type} adds exactly 1 to version`);
  for (const cid of out.changed) {
    const c = find(out.state, cid);
    if (c) assert.equal(c.ver, out.state.version, `${op.type}: changed crawler ${cid} gets ver = the new version`);
  }
  for (const c of out.state.crawlers) {
    const old = find(state, c.rec.id);
    if (!old) continue;
    if (!isDeepStrictEqual(old.rec, c.rec))
      assert.ok(out.changed.includes(c.rec.id), `${op.type}: crawler ${c.rec.id} changed but is not in result.changed`);
    if (!out.changed.includes(c.rec.id)) assert.equal(c.ver, old.ver, `${op.type}: an unchanged crawler keeps its ver`);
  }
  return out;
}
/** applyOp must refuse with one of `codes` and leave the whole state deep-equal (M1-AC7). */
export function refuse(state, op, codes, o = {}) {
  const want = [].concat(codes);
  const before = clone(state);
  let threw = null;
  try {
    A.applyOp(state, op, ctxOf(o));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op && op.type} ${JSON.stringify(op).slice(0, 300)} should be refused (${want.join(' or ')})`);
  assert.ok(threw instanceof Error, 'a refusal is an Error');
  assert.ok(REJECTED.includes(threw.message), `refusal code "${threw.message}" is not one of the rejected codes`);
  assert.ok(want.includes(threw.message), `${op && op.type} refused "${threw.message}", expected ${want.join(' or ')}`);
  assert.deepEqual(state, before, `a refused ${op && op.type} must leave the whole state unchanged`);
  return threw.message;
}

/** fightStart with defaults (Floor 1, no surprise, 2 × Test Mob) and any fields given. */
export function startOp(fields = {}) {
  return fop('fightStart', {
    name: 'Test Fight',
    floor: 1,
    surprise: 'none',
    entries: [{ monster: clone(TEST_MOB), count: 2 }],
    ...fields,
  });
}
export const start = (state, fields, o) => apply(state || party(), startOp(fields), o).state;
export const step = (state, o) => apply(state, fop('fightStep', { to: 'next' }), o).state;
/** Step until the fight is at `stepN` (and, if given, `round`). */
export function stepTo(state, stepN, round) {
  let st = state;
  for (let i = 0; i < 20 && !(st.fight.step === stepN && (round === undefined || st.fight.round === round)); i++)
    st = step(st);
  assert.equal(st.fight.step, stepN);
  return st;
}

const ROLL_DEFAULTS = { untrained: false, adv: false, dis: false, mod: 0, target: null };
/** Dana hits with her Warhammer: returns { state, d20Id, dmgId, total } (a `kind: 'damage'` entry in her log). */
export function danaHit(state, o = {}) {
  const r = apply(
    state,
    cop(state, 'roll', DANA, { kind: 'attack', name: 'Warhammer', ...ROLL_DEFAULTS }),
    { rng: o.d20 || faceRng(12) },
  );
  const d20 = r.log.find((e) => e.kind === 'd20');
  assert.ok(d20 && d20.id, 'an attack roll adds a d20 entry with an id');
  const g = apply(r.state, cop(r.state, 'degree', DANA, { logId: d20.id, degree: 'success' }), {
    rng: o.dmg || faceRng(14),
  });
  const de = logs(g.state, DANA).find((e) => e.kind === 'damage' && e.of === d20.id);
  assert.ok(de && de.id, 'a hit adds a damage entry with an id');
  return { state: g.state, d20Id: d20.id, dmgId: de.id, total: de.total };
}

// ---------------------------------------------------------------- direct DCCCombat.apply
/** A DCCCombat ctx: rng, now, partySize, crawlerIds, damageEntry(cid, logId) -> entry | null. */
export function cctx(o = {}) {
  return {
    rng: o.rng || constRng(0.5),
    now: () => NOW,
    partySize: o.partySize === undefined ? 4 : o.partySize,
    crawlerIds: o.crawlerIds || ALL.slice(),
    damageEntry: o.damageEntry || (() => null),
  };
}
/** Freeze an object graph, so any mutation by the code under test throws in strict mode. */
export function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}
/** Call DCCCombat.apply expecting a refusal: only Error('invalid') or Error('not_found') may come out. */
export function capply(fight, op, ctx, codes) {
  const want = [].concat(codes);
  let threw = null;
  try {
    C().apply(fight, op, ctx);
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `DCCCombat.apply(${String(JSON.stringify(op)).slice(0, 200)}) should throw ${want.join(' or ')}`);
  assert.ok(threw instanceof Error, 'DCCCombat.apply throws only Error(code)');
  assert.ok(['invalid', 'not_found'].includes(threw.message), `apply threw "${threw.message}" (only invalid, not_found)`);
  assert.ok(want.includes(threw.message), `apply threw "${threw.message}", expected ${want.join(' or ')}`);
  return threw.message;
}

/** Every key path in a value (for the player-view walk). */
export function walkKeys(v, visit, at = '$') {
  if (Array.isArray(v)) v.forEach((x, i) => walkKeys(x, visit, `${at}[${i}]`));
  else if (v && typeof v === 'object')
    for (const k of Object.keys(v)) {
      visit(k, `${at}.${k}`);
      walkKeys(v[k], visit, `${at}.${k}`);
    }
}
/** The fight without its log (fightUndo restores everything else exactly; see the Readings), or without more keys. */
export const sansLog = (f, more = []) => {
  if (!f) return f;
  const c = clone(f);
  for (const k of ['log', ...more]) delete c[k];
  return c;
};
export const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
