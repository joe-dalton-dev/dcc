// SPEC M4 (slice 4) on the Worker's message schema: src/worker/schema.js accepts the three new GM fight ops
// (mobEffectAdd, mobEffectRemove, bossDone) "as the other fight ops" (strict objects, party ops: no base, no cid) and
// refuses unknown keys, wrong types and out-of-range values (`invalid`). From SPEC "M4" (the op table and AC4's
// bossDone { letter }) and M2-AC1. Every test name starts with its AC id. Invented names only.
// Readings: M4S-R1 the schema checks the ranges the M4 op table states (rounds 1–99, text 1–40, index 0–29) and the
// letter shape of M2-R3; whether `effect` is a known DCCEffects id is left to the reducer (an unknown id may be
// refused here or there), so only shapes are pinned here.
// Run: node --test tests/unit/m4-schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { opFrame, workerModule } from '../support/f3-readings.mjs';
import { fightOp } from '../support/m2-readings.mjs';

const mod = await load(workerModule('schema.js'), import.meta.url);
const parseOp = (o) => need(mod, 'parseOp', 'src/worker/schema.js')(o);
const parseMsg = (t) => need(mod, 'parseClientMessage', 'src/worker/schema.js')(t);

const FIELDS = {
  mobEffectAdd: { letter: 'A', effect: 'burned', rounds: 3 },
  mobEffectRemove: { letter: 'B', index: 0 },
  bossDone: { letter: 'C' },
};
const M4 = Object.keys(FIELDS);
const op = (type, fields = FIELDS[type]) => fightOp(type, fields);
const without = (o, key) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

function ok(out, what) {
  assert.ok(out && typeof out === 'object' && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, true, `${what}: should be accepted, got ${JSON.stringify(out).slice(0, 200)}`);
}
function bad(out, what) {
  assert.ok(out && typeof out === 'object' && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, false, `${what}: should be refused`);
  assert.equal(out.code, 'invalid', `${what}: code`);
}

test('M4-AC6 parseOp accepts a well-formed example of each new op as sent, and in a frame', () => {
  assert.ok(mod.mod, `cannot load src/worker/schema.js: ${mod.error && mod.error.message}`);
  for (const type of M4) {
    const o = op(type);
    const out = parseOp(o);
    ok(out, type);
    assert.deepEqual(out.value, o, `${type}: value is the op as sent`);
    const f = parseMsg(JSON.stringify(opFrame(o)));
    ok(f, `${type} frame`);
    assert.deepEqual(f.value.op, o);
  }
});

test('M4-AC6 mobEffectAdd: catalogue ids, custom with text, rounds optional, every range edge', () => {
  for (const effect of ['burned', 'bleed', 'enraged', 'sore', 'staggered', 'takedown', 'woozy'])
    ok(parseOp(op('mobEffectAdd', { letter: 'A', effect })), `effect ${effect}`);
  ok(parseOp(op('mobEffectAdd', { letter: 'A', effect: 'custom', text: 'Glue Trap' })), 'custom');
  ok(parseOp(op('mobEffectAdd', { letter: 'AB', effect: 'custom', text: 'x'.repeat(40), rounds: 99 })), 'edges');
  ok(parseOp(op('mobEffectAdd', { letter: 'Z', effect: 'enraged', rounds: 1 })), 'rounds 1');
  ok(
    parseOp(op('mobEffectAdd', { letter: 'A', effect: 'custom', text: '<img src=x onerror=alert(1)>' })),
    'markup is text',
  );
  const refuse = (f, what) => bad(parseOp(op('mobEffectAdd', f)), `mobEffectAdd ${what}`);
  refuse({ letter: 'A' }, 'without effect');
  refuse({ effect: 'burned' }, 'without letter');
  for (const rounds of [0, 100, -1, 1.5, '3', null, true])
    refuse({ letter: 'A', effect: 'enraged', rounds }, `rounds ${rounds}`);
  refuse({ letter: 'A', effect: 'custom', text: 'x'.repeat(41) }, 'text 41');
  for (const text of [7, null, ['x'], {}])
    refuse({ letter: 'A', effect: 'custom', text }, `text ${JSON.stringify(text)}`);
  for (const effect of [7, null, ['burned'], {}, true, 'x'.repeat(200)])
    refuse({ letter: 'A', effect }, `effect ${JSON.stringify(effect).slice(0, 20)}`);
  for (const letter of ['', 'a', '1', 'A1', '<b>', 'A'.repeat(50), 1, null, ['A']])
    refuse({ letter, effect: 'burned' }, `letter ${JSON.stringify(letter)}`);
});

test('M4-AC6 mobEffectRemove: index 0..29 only', () => {
  ok(parseOp(op('mobEffectRemove', { letter: 'A', index: 29 })), 'index 29');
  for (const index of [-1, 30, 1.5, '0', null, true, undefined])
    bad(
      parseOp(op('mobEffectRemove', index === undefined ? { letter: 'A' } : { letter: 'A', index })),
      `index ${index}`,
    );
  bad(parseOp(op('mobEffectRemove', { index: 0 })), 'without letter');
});

test('M4-AC6 bossDone: a letter and nothing else', () => {
  ok(parseOp(op('bossDone', { letter: 'AA' })), 'letter AA');
  bad(parseOp(op('bossDone', {})), 'without letter');
  for (const letter of ['', 'a', '1', 1, null]) bad(parseOp(op('bossDone', { letter })), `letter ${letter}`);
  bad(parseOp(op('bossDone', { letter: 'A', cids: ['c1'] })), 'bossDone does not level anyone (no cids)');
  bad(parseOp(op('bossDone', { letter: 'A', n: 1 })), 'no tier');
});

test('M4-AC6 the new ops are strict party ops: unknown keys, base, cid and a missing opId are invalid', () => {
  for (const type of M4) {
    for (const k of ['extra', 'role', 'seat', 'by', 'version', 'fight', 'rng', 'dice', 'stacks', 'hitBase', 'penalty'])
      bad(parseOp({ ...op(type), [k]: 'x' }), `${type} with ${k}`);
    bad(parseOp({ ...op(type), base: 3 }), `${type} with base`);
    bad(parseOp({ ...op(type), cid: 'c1' }), `${type} with cid`);
    bad(parseOp(without(op(type), 'opId')), `${type} without opId`);
  }
});
