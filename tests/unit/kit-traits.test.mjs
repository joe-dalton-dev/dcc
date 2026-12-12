// SPEC K3b decision (3): DCCKit.traits(item) returns { effects: [words], bonus: n | null }.
// Typed items: a +N or -N in the name is the bonus, the words after " of " are the effect.
// Library items: a stat benefit's stat name is an effect word with bonus x; an item's dr is effect Protection with
// bonus dr; the biggest bonus wins. Only what the spec states is tested (no order of effect words, no percent x).
// Item names are invented for the tests.
// Run: node --test tests/unit/kit-traits.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const K = require('../../src/rules/kit.js');

const typed = (name) => ({ v: 1, name, kind: 'armour', tier: 'bronze', slot: 'back' });

test('K3b-AC3 traits is a function returning { effects: array, bonus }', () => {
  assert.equal(typeof K.traits, 'function');
  const t = K.traits(typed('Plain Rope'));
  assert.ok(Array.isArray(t.effects));
  assert.ok('bonus' in t);
});

test('K3b-AC3 "+3 Cloak of Protection": effect Protection, bonus 3', () => {
  const t = K.traits(typed('+3 Cloak of Protection'));
  assert.ok(t.effects.includes('Protection'), JSON.stringify(t));
  assert.equal(t.bonus, 3);
});

test('K3b-AC3 "-1 Hat": bonus -1 and no effect', () => {
  const t = K.traits(typed('-1 Hat'));
  assert.equal(t.bonus, -1);
  assert.deepEqual(t.effects, []);
});

test('K3b-AC3 "Plain Rope": no effects, bonus null', () => {
  assert.deepEqual(K.traits(typed('Plain Rope')), { effects: [], bonus: null });
});

test('K3b-AC3 a stat benefit gives the stat name as effect and x as bonus', () => {
  const t = K.traits({
    ...typed('Brass Helm'),
    tier: 'silver',
    benefits: [{ kind: 'stat', stat: 'STR', x: 2, when: 'equipped' }],
  });
  assert.ok(t.effects.includes('STR'), JSON.stringify(t));
  assert.equal(t.bonus, 2);
});

test('K3b-AC3 the biggest bonus wins and every stat is an effect', () => {
  const t = K.traits({
    ...typed('Twin Charm'),
    tier: 'gold',
    benefits: [
      { kind: 'stat', stat: 'CON', x: 1, when: 'equipped' },
      { kind: 'stat', stat: 'STR', x: 4, when: 'equipped' },
    ],
  });
  assert.ok(t.effects.includes('CON') && t.effects.includes('STR'), JSON.stringify(t));
  assert.equal(t.bonus, 4);
});

test('K3b-AC3 an item dr counts as effect Protection with bonus dr', () => {
  const t = K.traits({ ...typed('Felt Cap'), slot: 'head', dr: 2 });
  assert.ok(t.effects.includes('Protection'), JSON.stringify(t));
  assert.equal(t.bonus, 2);
});

test('K3b-AC3 dr and a stat benefit together: the larger number is the bonus', () => {
  const t = K.traits({
    ...typed('Tin Visor'),
    tier: 'silver',
    slot: 'head',
    dr: 1,
    benefits: [{ kind: 'stat', stat: 'INT', x: 3, when: 'equipped' }],
  });
  assert.ok(t.effects.includes('Protection') && t.effects.includes('INT'), JSON.stringify(t));
  assert.equal(t.bonus, 3);
});
