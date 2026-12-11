// SPEC F3-AC11, AC12, AC13, AC14 (message size, codes per import): src/worker/schema.js (zod), from SPEC F
// "Interfaces", "Message protocol" (frames, opId, the op table), "Caps" and the F2 lead readings. Gate: 95%.
//   MAX_MESSAGE_BYTES; parseClientMessage(text), parseSessionBody(body), parseOp(obj), each -> { ok: true, value } or
//   { ok: false, code: 'invalid' | 'too_big' }; size checked before JSON.parse; strict objects (unknown keys refused).
// Readings (tests/support/f3-readings.mjs): frames R1, session body as text R5. Ranges the op table states are
// tested here; ranges it leaves to the reducer ("range-checked per field" for edit, skill names, log ids) are not,
// and are covered end to end by the Workers suite (rejected invalid, no change).
// Every test name starts with its AC id. Run: node --test tests/unit/f3-schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import {
  CRAWLER_OPS,
  DEGREE_IDS,
  OP_FIELDS,
  OP_TYPES,
  PARTY_OPS,
  makeOp,
  opFrame,
  resyncFrame,
  workerModule,
} from '../support/f3-readings.mjs';

const mod = await load(workerModule('schema.js'), import.meta.url);
const fn = (name) => need(mod, name, 'src/worker/schema.js');
const KiB = 1024;

function isResult(out, what) {
  assert.ok(out && typeof out === 'object', `${what}: returns an object`);
  assert.equal(typeof out.ok, 'boolean', `${what}: has ok`);
}
function ok(out, what) {
  isResult(out, what);
  assert.equal(out.ok, true, `${what}: should be accepted, got ${JSON.stringify(out).slice(0, 200)}`);
  assert.ok('value' in out, `${what}: an accepted result has value`);
}
function bad(out, code, what) {
  isResult(out, what);
  assert.equal(out.ok, false, `${what}: should be refused ${code}`);
  assert.equal(out.code, code, `${what}: code`);
}
const parseOp = (o) => fn('parseOp')(o);
const parseMsg = (t) => fn('parseClientMessage')(t);
const parseSession = (t) => fn('parseSessionBody')(t);
const op = (type, fields, o) => makeOp(type, fields === undefined ? OP_FIELDS[type] : fields, o);
const withField = (type, extra) => op(type, { ...OP_FIELDS[type], ...extra });
const without = (o, key) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

// ================================================================ module shape and size
test('F3-AC14 MAX_MESSAGE_BYTES is 128 KiB', () => {
  assert.ok(mod.mod, `cannot load src/worker/schema.js: ${mod.error && mod.error.message}`);
  assert.equal(mod.mod.MAX_MESSAGE_BYTES, 128 * KiB);
});

test('F3-AC14 parseClientMessage: over 128 KiB is too_big; exactly 128 KiB is parsed (invalid here, not too_big)', () => {
  const max = 128 * KiB;
  bad(parseMsg('x'.repeat(max + 1)), 'too_big', 'max + 1 bytes of junk');
  bad(parseMsg('x'.repeat(max)), 'invalid', 'exactly max bytes of junk');
  const padded = JSON.stringify(opFrame(op('reminderAdd', { text: 'y'.repeat(max), on: false })));
  bad(parseMsg(padded), 'too_big', 'a well-formed op over the cap');
});

test('F3-AC14 parseClientMessage: the cap counts UTF-8 bytes, not characters', () => {
  const max = 128 * KiB;
  const euros = '€'.repeat(Math.floor(max / 3) + 10); // ~43k characters, over 128 KiB as UTF-8
  assert.ok(euros.length < max && new TextEncoder().encode(euros).length > max);
  bad(parseMsg(euros), 'too_big', 'multi-byte text over the cap');
});

test('F3-AC14 parseClientMessage: size is checked before JSON.parse (an oversized frame is never parsed)', (t) => {
  const real = JSON.parse;
  let calls = 0;
  JSON.parse = (...a) => {
    calls++;
    return real(...a);
  };
  t.after(() => {
    JSON.parse = real;
  });
  const out = parseMsg(JSON.stringify(resyncFrame()) + ' '.repeat(128 * KiB + 1));
  JSON.parse = real;
  bad(out, 'too_big', 'a resync padded over the cap');
  assert.equal(calls, 0, 'JSON.parse is not called on an oversized frame');
});

// ================================================================ client frames
test('F3-AC12 parseClientMessage: an op frame and a resync frame are accepted', () => {
  const o = op('damage');
  const out = parseMsg(JSON.stringify(opFrame(o)));
  ok(out, 'op frame');
  assert.deepEqual(out.value.op, o, 'the op comes back as sent');
  ok(parseMsg(JSON.stringify(resyncFrame())), 'resync frame');
});

test('F3-AC12 parseClientMessage: not JSON, not an object, or a binary frame is invalid', () => {
  for (const t of ['', 'ping-ish', '{', '{"type":"op",}', 'null', '42', '"op"', '[]', '[{"type":"resync"}]', 'true']) {
    bad(parseMsg(t), 'invalid', JSON.stringify(t));
  }
  bad(parseMsg(new ArrayBuffer(8)), 'invalid', 'binary frame');
  bad(parseMsg(undefined), 'invalid', 'undefined');
});

test('F3-AC12 parseClientMessage: unknown frame types, missing op and unknown keys are invalid', () => {
  const frames = [
    { type: 'snapshot' },
    { type: 'ack' },
    { type: 'nope' },
    {},
    { type: 'op' },
    { type: 'op', op: null },
    { type: 'op', op: 'damage' },
    { type: 'op', op: op('damage'), extra: 1 },
    { type: 'resync', version: 3 },
    { type: 'op', op: { ...op('damage'), extra: 1 } },
    { type: 'op', op: { ...op('damage'), amount: 10000 } },
  ];
  for (const f of frames) bad(parseMsg(JSON.stringify(f)), 'invalid', JSON.stringify(f).slice(0, 80));
});

test('F3-AC12 parseClientMessage: __proto__ and constructor keys are refused, and nothing is polluted', () => {
  const o = op('damage');
  const texts = [
    JSON.stringify(opFrame(o)).replace('"opId"', '"__proto__":{"admin":true},"opId"'),
    JSON.stringify(opFrame(o)).replace('{"type":"op"', '{"__proto__":{"admin":true},"type":"op"'),
    JSON.stringify(opFrame(o)).replace('"opId"', '"constructor":{"prototype":{"admin":true}},"opId"'),
  ];
  for (const t of texts) bad(parseMsg(t), 'invalid', t.slice(0, 80));
  assert.equal({}.admin, undefined, 'Object.prototype untouched');
});

// ================================================================ ops: every type
test('F3-AC12 parseOp: one well-formed example of every op type in the op table is accepted', () => {
  assert.deepEqual([...OP_TYPES].sort(), Object.keys(OP_FIELDS).sort());
  for (const type of OP_TYPES) {
    const o = op(type);
    const out = parseOp(o);
    ok(out, type);
    assert.deepEqual(out.value, o, `${type}: value is the op as sent`);
  }
});

test('F3-AC12 parseOp: an unknown op type is invalid', () => {
  for (const type of ['drinkPotion', 'replace', 'setRecord', '__proto__', 'constructor', '', 'ROLL', 'Roll']) {
    bad(parseOp(makeOp(type, { amount: 1 })), 'invalid', `type ${type}`);
  }
  bad(parseOp(without(op('damage'), 'type')), 'invalid', 'no type');
});

test('F3-AC12 parseOp: every op type refuses an unknown key (strict objects)', () => {
  for (const type of OP_TYPES) {
    for (const k of ['extra', 'role', 'seat', 'owner', 'by', 'version', 'rec']) {
      bad(parseOp({ ...op(type), [k]: 'x' }), 'invalid', `${type} with ${k}`);
    }
  }
});

test('F3-AC12 parseOp: not an object is invalid', () => {
  for (const v of [null, undefined, 'roll', 3, [], [op('damage')], true]) bad(parseOp(v), 'invalid', String(v));
});

// ================================================================ opId, cid, base
test('F3-AC12 parseOp: opId is 8-40 characters of [A-Za-z0-9_-]', () => {
  for (const id of ['abcdefgh', 'A'.repeat(40), 'a_b-C_9-', '12345678'])
    ok(parseOp(op('damage', undefined, { opId: id })), id);
  for (const id of ['abcdefg', 'A'.repeat(41), 'abc defg', 'abcd.efg', 'abcdéfgh', 'abcd/efg', '', 12345678, null]) {
    bad(parseOp(op('damage', undefined, { opId: id })), 'invalid', `opId ${JSON.stringify(id)}`);
  }
  bad(parseOp(without(op('damage'), 'opId')), 'invalid', 'no opId');
  bad(parseOp(without(op('rename'), 'opId')), 'invalid', 'party op with no opId');
});

test('F3-AC12 parseOp: every crawler op needs cid and base; base is a whole number from 0', () => {
  for (const type of CRAWLER_OPS) {
    bad(parseOp(without(op(type), 'cid')), 'invalid', `${type} without cid`);
    bad(parseOp(without(op(type), 'base')), 'invalid', `${type} without base`);
    for (const b of [-1, 1.5, '3', null, true])
      bad(parseOp(op(type, undefined, { base: b })), 'invalid', `${type} base ${b}`);
    for (const c of [3, null, {}]) bad(parseOp(op(type, undefined, { cid: c })), 'invalid', `${type} cid ${c}`);
    ok(parseOp(op(type, undefined, { base: 0 })), `${type} base 0`);
  }
});

test('F3-AC12 parseOp: party ops carry no base (checked on meaning, not version)', () => {
  for (const type of PARTY_OPS) bad(parseOp({ ...op(type), base: 3 }), 'invalid', `${type} with base`);
  for (const type of ['import', 'rename']) bad(parseOp({ ...op(type), cid: 'c1' }), 'invalid', `${type} with cid`);
  for (const type of ['remove', 'release', 'claim']) {
    bad(parseOp(without(op(type), 'cid')), 'invalid', `${type} without cid`);
    bad(parseOp(op(type, { cid: 7 })), 'invalid', `${type} cid number`);
  }
});

// ================================================================ roll and AC11
test('F3-AC11 parseOp: a roll carrying dice, a total, a kept die, a natural or a degree is invalid', () => {
  const extras = [
    { dice: [20] },
    { total: 30 },
    { kept: 20 },
    { natural: 20 },
    { nat: 20 },
    { degree: 'crit' },
    { result: 20 },
    { seed: 1 },
    { rng: 0.5 },
  ];
  for (const x of extras) bad(parseOp(withField('roll', x)), 'invalid', `roll with ${JSON.stringify(x)}`);
  for (const t of ['reroll', 'degree']) {
    bad(parseOp(withField(t, { dice: [20] })), 'invalid', `${t} with dice`);
    bad(parseOp(withField(t, { total: 9 })), 'invalid', `${t} with total`);
  }
  bad(parseOp(withField('damage', { dice: [3] })), 'invalid', 'damage with dice');
  bad(parseOp(withField('roll', { typed: { d20: [12], total: 30 } })), 'invalid', 'typed with a total');
});

test('F3-AC11 parseOp: typed d20 dice are accepted, 1 or 2 values from 1 to 20', () => {
  ok(parseOp(withField('roll', { typed: { d20: [1] } })), 'd20 [1]');
  ok(parseOp(withField('roll', { typed: { d20: [20] } })), 'd20 [20]');
  ok(parseOp(withField('roll', { adv: true, typed: { d20: [3, 17] } })), 'd20 two values');
  ok(parseOp(withField('reroll', { typed: { d20: [9] } })), 'reroll typed (F2 lead reading)');
  for (const d20 of [[], [0], [21], [1, 2, 3], [1.5], ['5'], [-3], 12]) {
    bad(parseOp(withField('roll', { typed: { d20 } })), 'invalid', `d20 ${JSON.stringify(d20)}`);
  }
  bad(parseOp(withField('roll', { typed: {} })), 'invalid', 'typed without d20');
  bad(parseOp(withField('roll', { typed: [12] })), 'invalid', 'typed not an object');
});

test('F3-AC12 parseOp roll: kind, mod -99..99, target 0..99 or null, booleans', () => {
  for (const kind of ['skill', 'attack', 'spell', 'stat', 'evade']) ok(parseOp(withField('roll', { kind })), kind);
  for (const kind of ['luck', '', 'Skill', 3]) bad(parseOp(withField('roll', { kind })), 'invalid', `kind ${kind}`);
  for (const mod of [-99, 0, 99]) ok(parseOp(withField('roll', { mod })), `mod ${mod}`);
  for (const mod of [-100, 100, 1.5, '1', null]) bad(parseOp(withField('roll', { mod })), 'invalid', `mod ${mod}`);
  for (const target of [0, 15, 99, null]) ok(parseOp(withField('roll', { target })), `target ${target}`);
  for (const target of [-1, 100, 2.5, '12']) bad(parseOp(withField('roll', { target })), 'invalid', `target ${target}`);
  for (const k of ['untrained', 'adv', 'dis']) {
    ok(parseOp(withField('roll', { [k]: true })), `${k} true`);
    for (const v of ['true', 1, null]) bad(parseOp(withField('roll', { [k]: v })), 'invalid', `${k} ${v}`);
  }
  for (const name of [3, null, {}]) bad(parseOp(withField('roll', { name })), 'invalid', `name ${name}`);
});

// ================================================================ the other crawler ops
test('F3-AC12 parseOp degree: a DEGREES id', () => {
  for (const degree of DEGREE_IDS) ok(parseOp(withField('degree', { degree })), degree);
  for (const degree of ['great', '', 'CRIT', 3]) bad(parseOp(withField('degree', { degree })), 'invalid', degree);
  bad(parseOp(op('degree', { degree: 'success' })), 'invalid', 'no logId');
});

test('F3-AC12 parseOp damageTyped: typed { base: [ints], rank: [ints] }', () => {
  ok(parseOp(withField('damageTyped', { typed: { base: [5, 6], rank: [2] } })), 'two base dice');
  for (const typed of [
    { base: 5, rank: [1] },
    { base: [5], rank: 'x' },
    { base: ['5'], rank: [1] },
    { base: [1.5], rank: [1] },
    { base: [5] },
    { base: [5], rank: [1], extra: 1 },
    null,
  ]) {
    bad(parseOp(withField('damageTyped', { typed })), 'invalid', JSON.stringify(typed));
  }
});

test('F3-AC12 parseOp damage and evadeResult: amount 0..9999, mode, optional dr 0..99', () => {
  for (const t of ['damage', 'evadeResult']) {
    for (const amount of [0, 9999]) ok(parseOp(withField(t, { amount })), `${t} amount ${amount}`);
    for (const amount of [-1, 10000, 2.5, '4'])
      bad(parseOp(withField(t, { amount })), 'invalid', `${t} amount ${amount}`);
    for (const mode of ['normal', 'resist', 'vuln', 'immune']) ok(parseOp(withField(t, { mode })), `${t} ${mode}`);
    for (const mode of ['acid', '', 'Normal']) bad(parseOp(withField(t, { mode })), 'invalid', `${t} mode ${mode}`);
    for (const dr of [0, 99]) ok(parseOp(withField(t, { dr })), `${t} dr ${dr}`);
    for (const dr of [-1, 100, 1.5]) bad(parseOp(withField(t, { dr })), 'invalid', `${t} dr ${dr}`);
  }
  ok(parseOp(op('evadeResult', without(OP_FIELDS.evadeResult, 'logId'))), 'evadeResult without logId (Evade chips)');
  bad(parseOp(withField('evadeResult', { degree: 'meh' })), 'invalid', 'evadeResult degree');
  bad(parseOp(withField('evadeResult', { area: 'yes' })), 'invalid', 'evadeResult area');
});

test('F3-AC12 parseOp heal, restoreMana, rest, dyingTick', () => {
  for (const slots of [1, 10]) ok(parseOp(op('heal', { slots })), `slots ${slots}`);
  for (const slots of [0, 11, 1.5, '1']) bad(parseOp(op('heal', { slots })), 'invalid', `slots ${slots}`);
  for (const amount of [1, 999, 'full']) ok(parseOp(op('restoreMana', { amount })), `amount ${amount}`);
  for (const amount of [0, 1000, 'half', 2.5, null])
    bad(parseOp(op('restoreMana', { amount })), 'invalid', `${amount}`);
  for (const kind of ['hour', 'short', 'long', 'day']) ok(parseOp(op('rest', { kind })), kind);
  for (const kind of ['nap', '', 'Long']) bad(parseOp(op('rest', { kind })), 'invalid', `rest ${kind}`);
  bad(parseOp(op('dyingTick', { slots: 1 })), 'invalid', 'dyingTick takes no fields');
});

test('F3-AC12 parseOp round and adjust', () => {
  for (const action of ['combatOn', 'combatOff', 'newRound', 'extraAction'])
    ok(parseOp(op('round', { action })), action);
  for (const action of ['pause', '', 3]) bad(parseOp(op('round', { action })), 'invalid', `round ${action}`);
  for (const field of ['aiFavor', 'popularity']) {
    for (const delta of [1, -1]) ok(parseOp(op('adjust', { field, delta })), `${field} ${delta}`);
    for (const delta of [0, 2, -2, 0.5, '1']) bad(parseOp(op('adjust', { field, delta })), 'invalid', `delta ${delta}`);
  }
  for (const field of ['level', 'mana', '', 'aifavor'])
    bad(parseOp(op('adjust', { field, delta: 1 })), 'invalid', field);
});

test('F3-AC12 parseOp edit, skills, reminders, customWeapon, undo', () => {
  ok(parseOp(op('edit', { field: 'name', value: 'Dana' })), 'edit text value');
  ok(parseOp(op('edit', { field: 'skillRank:Survival', value: 4 })), 'edit skillRank');
  for (const value of [{}, [], null]) bad(parseOp(op('edit', { field: 'level', value })), 'invalid', `edit ${value}`);
  bad(parseOp(op('edit', { field: 3, value: 2 })), 'invalid', 'edit field number');
  bad(parseOp(op('skillAdd', { name: 'Knitting', stat: 'DEX' })), 'invalid', 'skillAdd without rank');
  bad(parseOp(op('skillAdd', { name: 'Knitting', stat: 'DEX', rank: '1' })), 'invalid', 'skillAdd rank string');
  bad(parseOp(op('skillRemove', {})), 'invalid', 'skillRemove without name');
  bad(parseOp(op('reminderAdd', { text: 'Held' })), 'invalid', 'reminderAdd without on');
  bad(parseOp(op('reminderAdd', { text: 3, on: true })), 'invalid', 'reminderAdd text number');
  bad(parseOp(op('reminderToggle', { index: 1.5, on: true })), 'invalid', 'reminderToggle index 1.5');
  bad(parseOp(op('reminderClear', { index: '0' })), 'invalid', 'reminderClear index string');
  ok(parseOp(op('customWeapon', { name: 'Tuba Swing', die: '1d8', stat: '', range: 'Ranged' })), 'no damage stat');
  bad(parseOp(op('customWeapon', { name: 'Tuba Swing', die: 8, stat: 'STR', range: 'Melee' })), 'invalid', 'die 8');
  bad(parseOp(op('undo', { steps: 2 })), 'invalid', 'undo takes cid and base only');
});

// ================================================================ party ops, import and AC13
test('F3-AC12 parseOp rename: name of 1-40 characters', () => {
  for (const name of ['N', 'x'.repeat(40), '<b>Party</b>'])
    ok(parseOp(op('rename', { name })), `name length ${name.length}`);
  for (const name of ['', 'x'.repeat(41), 42, null]) bad(parseOp(op('rename', { name })), 'invalid', `name ${name}`);
});

test('F3-AC14 parseOp import: 1 to 4 codes, each a string', () => {
  const c = 'DCC5.AAAA';
  for (const n of [1, 4]) ok(parseOp(op('import', { codes: Array(n).fill(c) })), `${n} codes`);
  bad(parseOp(op('import', { codes: [] })), 'invalid', '0 codes');
  bad(parseOp(op('import', { codes: Array(5).fill(c) })), 'invalid', '5 codes');
  for (const codes of [c, [3], [null], [c, {}]])
    bad(parseOp(op('import', { codes })), 'invalid', JSON.stringify(codes));
  ok(parseOp(op('import', { codes: [c], replace: 'c1' })), 'replace (F2 lead reading)');
  bad(parseOp(op('import', { codes: [c], replace: 7 })), 'invalid', 'replace number');
});

test('F3-AC13 F3-AC14 parseOp import: DCC5. codes up to 20,000 characters, DCT1. up to 60,000', () => {
  ok(parseOp(op('import', { codes: ['DCC5.' + 'A'.repeat(19990)] })), 'DCC5 just under');
  bad(parseOp(op('import', { codes: ['DCC5.' + 'A'.repeat(20000)] })), 'invalid', 'DCC5 over 20,000');
  ok(parseOp(op('import', { codes: ['DCT1.' + 'A'.repeat(59990)] })), 'DCT1 just under');
  bad(parseOp(op('import', { codes: ['DCT1.' + 'A'.repeat(60000)] })), 'invalid', 'DCT1 over 60,000');
  bad(parseOp(op('import', { codes: ['XYZ9.' + 'A'.repeat(60000)] })), 'invalid', 'other prefix, oversized');
});

// ================================================================ session body
test('F3-AC2 parseSessionBody: { kind: gm | join, secret } as JSON text', () => {
  const s = 'Zm9vYmFyYmF6cXV4cXV1eA';
  for (const kind of ['gm', 'join']) {
    const out = parseSession(JSON.stringify({ kind, secret: s }));
    ok(out, kind);
    assert.deepEqual(out.value, { kind, secret: s });
  }
});

test('F3-AC2 F3-AC12 parseSessionBody: anything else is invalid', () => {
  const s = 'Zm9vYmFyYmF6cXV4cXV1eA';
  const bodies = [
    '',
    'gm',
    '{',
    'null',
    '[]',
    JSON.stringify({ kind: 'admin', secret: s }),
    JSON.stringify({ kind: 'player', secret: s }),
    JSON.stringify({ kind: 'GM', secret: s }),
    JSON.stringify({ kind: 'gm' }),
    JSON.stringify({ secret: s }),
    JSON.stringify({ kind: 'gm', secret: 12345 }),
    JSON.stringify({ kind: 'gm', secret: null }),
    JSON.stringify({ kind: 'gm', secret: s, role: 'gm' }),
    JSON.stringify({ kind: 'join', secret: s, seat: 'x' }),
  ];
  for (const b of bodies) bad(parseSession(b), 'invalid', b.slice(0, 60));
});
