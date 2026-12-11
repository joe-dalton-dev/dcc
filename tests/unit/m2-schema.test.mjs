// SPEC M2-AC1: src/worker/schema.js accepts each fight op with its fields and refuses unknown keys, wrong types and
// out-of-range values (`invalid`); a frame over 128 KiB is still `too_big`. From SPEC "Workstream M": "Fight ops"
// table, Interfaces (schema.js: one strict zod object per fight op; monster records inside ops are objects of at most
// 16 KiB of JSON each, validated by the reducer). Readings M2-R1..R5 are in tests/support/m2-readings.mjs.
// Every test name starts with its AC id. Run: node --test tests/unit/m2-schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { opFrame, workerModule } from '../support/f3-readings.mjs';
import {
  BRASS_DRONE,
  FIGHT_FIELDS,
  FIGHT_OPS,
  TEST_MOB,
  bigMonster,
  clone,
  fightOp,
  paddedMonster,
} from '../support/m2-readings.mjs';

const mod = await load(workerModule('schema.js'), import.meta.url);
const fn = (name) => need(mod, name, 'src/worker/schema.js');
const KiB = 1024;

function ok(out, what) {
  assert.ok(out && typeof out === 'object' && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, true, `${what}: should be accepted, got ${JSON.stringify(out).slice(0, 200)}`);
}
function bad(out, code, what) {
  assert.ok(out && typeof out === 'object' && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, false, `${what}: should be refused ${code}`);
  assert.equal(out.code, code, `${what}: code`);
}
const parseOp = (o) => fn('parseOp')(o);
const parseMsg = (t) => fn('parseClientMessage')(t);
const op = (type, fields) => fightOp(type, fields === undefined ? FIGHT_FIELDS[type] : fields);
const withField = (type, extra) => op(type, { ...FIGHT_FIELDS[type], ...extra });
const without = (o, key) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
const accept = (type, extra, what) => ok(parseOp(withField(type, extra)), what || `${type} ${JSON.stringify(extra)}`);
const refuse = (type, extra, what) =>
  bad(parseOp(withField(type, extra)), 'invalid', what || `${type} ${JSON.stringify(extra).slice(0, 80)}`);

// ================================================================ every fight op
test('M2-AC1 parseOp: one well-formed example of each of the ten fight ops is accepted as sent', () => {
  assert.ok(mod.mod, `cannot load src/worker/schema.js: ${mod.error && mod.error.message}`);
  assert.deepEqual(Object.keys(FIGHT_FIELDS).sort(), [...FIGHT_OPS].sort());
  for (const type of FIGHT_OPS) {
    const o = op(type);
    const out = parseOp(o);
    ok(out, type);
    assert.deepEqual(out.value, o, `${type}: value is the op as sent`);
  }
});

test('M2-AC1 parseClientMessage: a frame carrying each fight op is accepted', () => {
  for (const type of FIGHT_OPS) {
    const o = op(type);
    const out = parseMsg(JSON.stringify(opFrame(o)));
    ok(out, `${type} frame`);
    assert.deepEqual(out.value.op, o);
  }
});

test('M2-AC1 parseOp: optional fields may be left out', () => {
  ok(parseOp(op('fightStart', without(without(FIGHT_FIELDS.fightStart, 'surprise'), 'encounterId'))), 'fightStart');
  ok(parseOp(op('mobDamage', { letter: 'A', amount: 3 })), 'mobDamage: amount only');
  ok(parseOp(op('mobDamage', { letter: 'A', cid: 'c1', logId: 'l1-2-0' })), 'mobDamage: cid + logId');
  ok(parseOp(op('mobDeclare', { letter: 'A', attack: 0 })), 'mobDeclare: no targets, no note');
  ok(parseOp(op('mobRoll', { letter: 'A', index: 0 })), 'mobRoll: no typed dice');
});

test('M2-AC1 parseOp: every fight op refuses an unknown key (strict objects)', () => {
  for (const type of FIGHT_OPS) {
    for (const k of ['extra', 'role', 'seat', 'by', 'version', 'fight', 'rng', 'seed', 'dice', 'total']) {
      bad(parseOp({ ...op(type), [k]: 'x' }), 'invalid', `${type} with ${k}`);
    }
  }
  bad(parseOp(withField('mobDamage', { type2: 'Cold' })), 'invalid', 'mobDamage with a stray key');
});

test('M2-AC1 parseOp: fight ops are party ops: no base, and no cid except mobDamage (reading M2-R2)', () => {
  for (const type of FIGHT_OPS) {
    bad(parseOp({ ...op(type), base: 3 }), 'invalid', `${type} with base`);
    if (type !== 'mobDamage') bad(parseOp({ ...op(type), cid: 'c1' }), 'invalid', `${type} with cid`);
  }
});

test('M2-AC1 parseOp: a fight op without its opId, or with a bad one, is invalid', () => {
  for (const type of FIGHT_OPS) {
    bad(parseOp(without(op(type), 'opId')), 'invalid', `${type} without opId`);
    bad(parseOp({ ...op(type), opId: 'short' }), 'invalid', `${type} short opId`);
  }
});

test('M2-AC1 parseOp: required fields missing are invalid', () => {
  const required = {
    fightStart: ['name', 'floor', 'entries'],
    fightStep: ['to'],
    mobAdd: ['monster', 'count'],
    mobDamage: ['letter'],
    mobHeal: ['letter', 'slots'],
    mobEdit: ['letter', 'field', 'value'],
    mobDeclare: ['letter', 'attack'],
    mobRoll: ['letter', 'index'],
  };
  for (const [type, keys] of Object.entries(required)) {
    for (const k of keys) bad(parseOp(op(type, without(FIGHT_FIELDS[type], k))), 'invalid', `${type} without ${k}`);
  }
  bad(parseOp(op('fightEnd', { to: 'next' })), 'invalid', 'fightEnd takes no fields');
  bad(parseOp(op('fightUndo', { steps: 2 })), 'invalid', 'fightUndo takes no fields');
});

// ================================================================ letters (reading M2-R3)
test('M2-AC1 parseOp: a mob letter is A..Z, AA, AB, ...; anything else is invalid', () => {
  const lettered = ['mobDamage', 'mobHeal', 'mobEdit', 'mobDeclare', 'mobRoll'];
  for (const type of lettered) {
    for (const letter of ['A', 'Z', 'AA', 'AN']) accept(type, { letter }, `${type} letter ${letter}`);
    for (const letter of ['', 'a', 'b', '1', 'A1', 'A-', 'A B', ' A', 'Ä', '<b>', 'A'.repeat(50), 1, null, ['A'], {}]) {
      refuse(type, { letter }, `${type} letter ${JSON.stringify(letter)}`);
    }
  }
});

// ================================================================ fightStart
test('M2-AC1 parseOp fightStart: name 1-60, floor 1-99, surprise, encounterId', () => {
  for (const name of ['N', 'x'.repeat(60), '<b>Fight</b>'])
    accept('fightStart', { name }, `name length ${name.length}`);
  for (const name of ['', 'x'.repeat(61), 42, null]) refuse('fightStart', { name });
  for (const floor of [1, 2, 99]) accept('fightStart', { floor });
  for (const floor of [0, 100, -1, 1.5, '1', null]) refuse('fightStart', { floor });
  for (const surprise of ['none', 'mobs', 'crawlers']) accept('fightStart', { surprise });
  for (const surprise of ['', 'None', 'gm', 'both', 1, null]) refuse('fightStart', { surprise });
  for (const encounterId of ['', 'e', 'x'.repeat(64)]) accept('fightStart', { encounterId });
  for (const encounterId of ['x'.repeat(65), 7, null]) refuse('fightStart', { encounterId });
});

test('M2-AC1 parseOp fightStart: entries 1-12, each { monster, count 1-20 } and nothing else', () => {
  const e = (count, monster = TEST_MOB) => ({ monster: clone(monster), count });
  accept('fightStart', { entries: [e(1)] }, '1 entry');
  accept('fightStart', { entries: [e(20)] }, 'count 20');
  accept('fightStart', { entries: Array.from({ length: 12 }, () => e(1, BRASS_DRONE)) }, '12 entries');
  refuse('fightStart', { entries: [] }, '0 entries');
  refuse('fightStart', { entries: Array.from({ length: 13 }, () => e(1)) }, '13 entries');
  for (const count of [0, 21, -1, 1.5, '2', null]) refuse('fightStart', { entries: [e(count)] }, `count ${count}`);
  refuse('fightStart', { entries: [{ monster: clone(TEST_MOB) }] }, 'entry without count');
  refuse('fightStart', { entries: [{ count: 1 }] }, 'entry without monster');
  refuse('fightStart', { entries: [{ ...e(1), extra: 1 }] }, 'entry with an unknown key');
  refuse('fightStart', { entries: e(1) }, 'entries not an array');
  for (const monster of ['Test Mob', 3, null, [], [clone(TEST_MOB)], true]) {
    refuse('fightStart', { entries: [{ monster, count: 1 }] }, `monster ${JSON.stringify(monster).slice(0, 30)}`);
  }
});

// ================================================================ monsters inside ops (reading M2-R5)
test('M2-AC1 parseOp: a monster of 17 KiB of JSON is invalid (fightStart and mobAdd)', () => {
  const big = paddedMonster(17 * KiB);
  assert.ok(JSON.stringify(big).length >= 17 * KiB);
  refuse('fightStart', { entries: [{ monster: big, count: 1 }] }, 'fightStart with a 17 KiB monster');
  refuse('mobAdd', { monster: big }, 'mobAdd with a 17 KiB monster');
  // one oversized monster among good ones still refuses the op
  refuse(
    'fightStart',
    {
      entries: [
        { monster: clone(TEST_MOB), count: 1 },
        { monster: big, count: 1 },
      ],
    },
    'second entry 17 KiB',
  );
});

test('M2-AC1 parseOp: the largest monster the library allows is accepted, also twelve of them in one fightStart', () => {
  const m = bigMonster('q');
  assert.ok(JSON.stringify(m).length > 4 * KiB && JSON.stringify(m).length < 16 * KiB);
  accept('mobAdd', { monster: m }, 'mobAdd big monster');
  const entries = Array.from({ length: 12 }, (_, i) => ({
    monster: bigMonster(String.fromCharCode(97 + i)),
    count: 1,
  }));
  const o = op('fightStart', { ...FIGHT_FIELDS.fightStart, entries });
  ok(parseOp(o), 'fightStart with 12 big monsters');
  const text = JSON.stringify(opFrame(o));
  assert.ok(text.length < 128 * KiB, 'the frame is under the 128 KiB cap');
  ok(parseMsg(text), 'the frame parses');
});

test('M2-AC1 parseOp mobAdd: count 1-20', () => {
  for (const count of [1, 20]) accept('mobAdd', { count });
  for (const count of [0, 21, 1.5, '1', null]) refuse('mobAdd', { count });
  for (const monster of ['x', null, [], 5]) refuse('mobAdd', { monster });
});

test('M2-AC1 parseClientMessage: a fight frame over 128 KiB is too_big, even when every monster is under 16 KiB', () => {
  const entries = Array.from({ length: 12 }, () => ({ monster: paddedMonster(11 * KiB), count: 1 }));
  const o = op('fightStart', { ...FIGHT_FIELDS.fightStart, entries });
  const text = JSON.stringify(opFrame(o));
  assert.ok(new TextEncoder().encode(text).length > 128 * KiB);
  bad(parseMsg(text), 'too_big', 'fightStart frame of 12 x 11 KiB monsters');
  const add = JSON.stringify(opFrame(op('mobAdd', { monster: paddedMonster(130 * KiB), count: 1 })));
  bad(parseMsg(add), 'too_big', 'mobAdd frame over the cap');
});

// ================================================================ fightStep
test('M2-AC1 parseOp fightStep: to is "next"', () => {
  for (const to of ['prev', 'Next', '', 5, 'cleanup', null]) refuse('fightStep', { to });
});

// ================================================================ mobDamage
test('M2-AC1 parseOp mobDamage: amount 0-9999 or cid + logId; damageType up to 40; mode', () => {
  for (const amount of [0, 1, 9999]) accept('mobDamage', { amount });
  for (const amount of [-1, 10000, 2.5, '4', null]) refuse('mobDamage', { amount });
  for (const damageType of ['', 'Cold', 'x'.repeat(40)]) accept('mobDamage', { damageType });
  for (const damageType of ['x'.repeat(41), 3, null, ['Cold']]) refuse('mobDamage', { damageType });
  for (const mode of ['normal', 'resist', 'vuln', 'immune']) accept('mobDamage', { mode });
  for (const mode of ['', 'Normal', 'acid', 'vulnerable', 1]) refuse('mobDamage', { mode });
  const entry = { letter: 'A', cid: 'c1', logId: 'l1-2-0' };
  for (const cid of [3, null, {}]) bad(parseOp(op('mobDamage', { ...entry, cid })), 'invalid', `cid ${cid}`);
  for (const logId of [3, null, {}]) bad(parseOp(op('mobDamage', { ...entry, logId })), 'invalid', `logId ${logId}`);
});

test('M2-AC1 parseOp mobDamage: the damage type is `damageType`, never a second `type` (reading M2-R1)', () => {
  const o = { opId: 'mobDamage-typ-1', type: 'mobDamage', letter: 'A', amount: 3, damageType: 'Holy' };
  ok(parseOp(o), 'damageType');
  bad(parseOp({ ...o, type: 'Holy' }), 'invalid', 'a damage type in `type` is not an op type');
  bad(parseOp({ ...without(o, 'damageType'), dtype: 'Holy' }), 'invalid', 'another key name');
});

// ================================================================ mobHeal, mobEdit
test('M2-AC1 parseOp mobHeal: slots 1-40', () => {
  for (const slots of [1, 40]) accept('mobHeal', { slots });
  for (const slots of [0, 41, -1, 1.5, '2', null]) refuse('mobHeal', { slots });
});

test('M2-AC1 parseOp mobEdit: field from the closed list, value range-checked per field', () => {
  const cases = {
    slotsLost: { good: [0, 1, 10], bad: [-1, 1.5, '1', null, true] },
    evade: { good: [0, 99], bad: [-1, 100, 1.5, '12', null] },
    dr: { good: [0, 99], bad: [-1, 100, 2.5, '1'] },
    actionsLeft: { good: [0, 99], bad: [-1, 100, 0.5, '2'] },
    note: { good: ['', 'Watch the door', 'x'.repeat(200), '<img src=x onerror=1>'], bad: ['x'.repeat(201), 5, null] },
    down: { good: [true, false], bad: ['true', 1, 0, null] },
  };
  for (const [field, { good, bad: no }] of Object.entries(cases)) {
    for (const value of good) accept('mobEdit', { field, value }, `${field} = ${JSON.stringify(value).slice(0, 20)}`);
    for (const value of no) refuse('mobEdit', { field, value }, `${field} = ${JSON.stringify(value).slice(0, 20)}`);
  }
  for (const field of ['slots', 'slotValue', 'name', 'stats', 'kind', 'letter', 'Evade', '', 3, null]) {
    refuse('mobEdit', { field, value: 1 }, `field ${JSON.stringify(field)}`);
  }
});

// ================================================================ mobDeclare, mobRoll
test('M2-AC1 parseOp mobDeclare: attack index or -1, targets 0-12 crawler ids, note up to 120', () => {
  for (const attack of [-1, 0, 7]) accept('mobDeclare', { attack });
  for (const attack of [-2, 1.5, '0', null]) refuse('mobDeclare', { attack });
  for (const n of [0, 1, 12]) accept('mobDeclare', { targets: Array.from({ length: n }, (_, i) => `c${i}`) }, `${n}`);
  refuse('mobDeclare', { targets: Array.from({ length: 13 }, (_, i) => `c${i}`) }, '13 targets');
  for (const targets of ['c1', [3], [null], [{}], null]) refuse('mobDeclare', { targets });
  for (const note of ['', 'x'.repeat(120)]) accept('mobDeclare', { note });
  for (const note of ['x'.repeat(121), 3, null]) refuse('mobDeclare', { note });
});

test('M2-AC1 parseOp mobRoll: index a whole number from 0; typed dice whole numbers from 1', () => {
  for (const index of [0, 11]) accept('mobRoll', { index });
  for (const index of [-1, 1.5, '0', null]) refuse('mobRoll', { index });
  for (const typed of [[1], [3, 4], [20]]) accept('mobRoll', { typed });
  for (const typed of [[0], [-2], [1.5], ['3'], [null], 3, '3', { d: [3] }]) refuse('mobRoll', { typed });
});

test('M2-AC1 parseOp: a mob roll or damage carrying dice, a total or a seed is invalid (server dice)', () => {
  for (const x of [{ dice: [3] }, { total: 9 }, { rolled: { total: 9 } }, { seed: 1 }]) {
    refuse('mobRoll', x, `mobRoll with ${Object.keys(x)}`);
    refuse('mobDamage', x, `mobDamage with ${Object.keys(x)}`);
  }
});

test('M2-AC1 parseClientMessage: __proto__ in a fight op is refused, and nothing is polluted', () => {
  const text = JSON.stringify(opFrame(op('mobHeal'))).replace('"letter"', '"__proto__":{"admin":true},"letter"');
  bad(parseMsg(text), 'invalid', '__proto__ key');
  assert.equal({}.admin, undefined, 'Object.prototype untouched');
});
