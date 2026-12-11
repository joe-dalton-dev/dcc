// SPEC workstream P ("Debuffs, roll feed and Popularity"), the `DCCEffects` interface: src/rules/effects.js.
// Written from docs/SPEC.md "## Workstream P" (Decisions, Interfaces: the catalogue table, add/remove/tick/endOn/
// penalty/forcesDis/noHeal/mobPenalty/clean/TABLE10/showDelta/AWARDS/LOSSES/cleanPop/feed) only. Gate: 95% lines and
// branches (test:unit:effects). Every test name starts with its requirement id ("P-IF" = the Interfaces section).
//
// Readings where the spec is open (assertions on these are kept loose):
//   R1  A list entry is `{ id, stacks, rounds, text? }`; an entry with no timer has `rounds` null (or absent).
//   R2  Dice are rolled with the injected rng as DCCPlay does: floor(rng() * sides) + 1. Tests only rely on rng 0
//       (every die 1), rng 0.999999 (every die its top face) and midpoints of faces.
//   R3  tick's hit `floor` is the Floor value or Floor x stacks; `die` is the catalogue die ('1d8', or 'd8').
//       `total` is the dice plus Floor once per stack.
//   R4  `opts.rounds` on a catalogue `rounds`/`hit` debuff sets its count. On a debuff with no timer it is not tested.
//   R5  A stackable debuff at 20 stacks: a further add either throws `invalid` or leaves it at 20.
//   R6  `clean(list, strict)` with too many entries: strict either throws `bad` or caps at 30; not strict caps at 30.
//       A missing list (undefined) is an empty list in both modes. A `reminder` id is not a valid stored entry.
//   R7  TABLE10 picks: `crit`/`amazing` offer `self` and `party`, `major`/`critfail` offer `two` and `one`; the
//       other degrees have no picks. showDelta(.., 'party') gives the roller delta +1 and a truthy `party`;
//       other picks give a falsy `party`. "Refused" means it throws.
//   R8  `feed(logs, crawlers, opts)` takes `crawlers` as the state's list ([{ rec, ver, ... }]); ties on `t` within
//       one crawler's log put the later entry first (newest first by position).
//   R9  In `mobPenalty`, `minus` is the size of the penalty as a positive number (Sore as Shit gives 1).
//   R10 `cleanPop`: an id repeated in `awards` (for a once-only award) or in `losses` is bad; ids from the
//       repeatable awards (`entertaining`, `event`) are not tested either way.
// Run: node --test tests/unit/p-effects.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let E0 = null,
  loadError = null;
try {
  E0 = require('../../src/rules/effects.js');
} catch (e) {
  loadError = e;
}
const E = () => {
  if (loadError)
    throw new Error(`cannot load src/rules/effects.js (DCCEffects, SPEC P Interfaces): ${loadError.message}`);
  assert.ok(E0 && typeof E0 === 'object', 'src/rules/effects.js must export the DCCEffects object (module.exports)');
  return E0;
};
const fn = (name) => {
  const f = E()[name];
  assert.equal(typeof f, 'function', `DCCEffects.${name} must be a function`);
  return f;
};

const clone = (o) => JSON.parse(JSON.stringify(o));
const isNull = (v) => v === null || v === undefined;
const face = (f, sides) => (f - 0.5) / sides;
const LOW = () => 0; // every die shows 1
const HIGH = () => 0.999999; // every die shows its top face
const queue = (values, rest = 0.5) => {
  let i = 0;
  return () => (i < values.length ? values[i++] : rest);
};
function throwsCode(f, code, what) {
  let threw = null;
  try {
    f();
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${what}: should throw Error('${code}')`);
  assert.ok(threw instanceof Error, `${what}: throws an Error`);
  assert.equal(threw.message, code, `${what}: error code`);
}
const add = (list, id, opts) => fn('add')(list, id, opts);
const entryOf = (list, id) => list.find((e) => e.id === id);

// ================================================================ the catalogue, word for word from the spec table
// [id, name, dmg, type, stack, until, rounds, pen, dis, noHeal, reminder, also]
const TABLE = [
  ['bleed', 'Blood Trail', '1d6', '', true, 'cure', null, 0, '', false, false, ''],
  ['burned', 'Burned', '1d10', 'Fire', false, 'combat', null, 0, '', false, false, ''],
  ['drowning', 'Drowning', '1d6', '', false, 'cure', null, 0, '', false, false, ''],
  ['enraged', 'Enraged', '', '', false, 'rounds', 2, 0, '', false, false, ''],
  ['fatigued', 'Fatigued', '', '', true, null, null, -1, '', false, true, ''],
  ['held', 'Held', '', '', false, 'cure', null, 0, '', false, false, ''],
  ['injMinor', 'Minor Injury', '', '', false, null, null, -2, '', false, true, ''],
  ['injMajor', 'Major Injury', '', '', false, null, null, -5, '', false, true, ''],
  ['injLongMinor', 'Long-Term Minor Injury', '', '', false, null, null, -2, '', false, true, ''],
  ['injLongMajor', 'Long-Term Major Injury', '', '', false, null, null, -5, '', false, true, ''],
  ['muted', 'Muted', '', '', false, 'combat', null, 0, '', false, false, ''],
  ['poisoned', 'Poisoned', '1d8', 'Poison', true, 'cure', null, 0, '', false, false, ''],
  ['paralyzed', 'Paralyzed', '', '', false, 'rounds', 2, 0, '', false, false, ''],
  ['queasy', 'Queasy', '', '', false, 'roll', null, 0, 'next', false, false, ''],
  ['sepsis', 'Sepsis', '1d10', 'Poison', false, 'heal', null, 0, '', false, false, 'staggered'],
  ['shitfaced', 'Shit-Faced', '', '', false, 'hour', null, 0, 'all', false, false, ''],
  ['shocked', 'Shocked', '', '', false, 'roll', null, 0, '', false, false, ''],
  ['sore', 'Sore as Shit', '', '', false, 'hour', null, -1, '', false, false, ''],
  ['staggered', 'Staggered', '', '', false, 'roll', null, 0, 'attack', false, false, ''],
  ['stifflegs', 'Stiff Legs', '', '', false, 'combat', null, 0, '', false, false, ''],
  ['stunned', 'Stunned', '', '', true, 'check', null, 0, 'next', false, false, ''],
  ['takedown', 'Take Down', '', '', false, 'cure', null, 0, '', false, false, ''],
  ['terrified', 'Terrified', '', '', false, 'hit', 2, 0, 'attack', false, false, ''],
  ['taint', 'The Taint', '', '', false, 'combat', null, 0, '', true, false, ''],
  ['woozy', 'Woozy', '', '', false, 'rounds', 2, 0, '', false, false, ''],
];
const UNTIL = ['cure', 'rounds', 'combat', 'roll', 'check', 'hour', 'hit', 'heal'];
const EFFECT_IDS = TABLE.filter((r) => !r[10]).map((r) => r[0]);

test('P-IF DCCEffects exports the interface', () => {
  const m = E();
  for (const f of [
    'find',
    'add',
    'remove',
    'tick',
    'endOn',
    'penalty',
    'forcesDis',
    'noHeal',
    'mobPenalty',
    'clean',
    'showDelta',
    'cleanPop',
    'feed',
  ])
    assert.equal(typeof m[f], 'function', `DCCEffects.${f}`);
  for (const k of ['CATALOGUE', 'TABLE10', 'AWARDS', 'LOSSES']) assert.ok(m[k], `DCCEffects.${k}`);
  assert.ok(Array.isArray(m.CATALOGUE), 'CATALOGUE is an array');
});

test('P-IF CATALOGUE holds exactly the 25 ids of the spec table, each once', () => {
  const ids = E().CATALOGUE.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'no id twice');
  assert.deepEqual([...ids].sort(), TABLE.map((r) => r[0]).sort());
});

for (const [id, name, dmg, type, stack, until, rounds, pen, dis, noHeal, reminder, also] of TABLE) {
  test(`P-IF CATALOGUE ${id}: ${name}, the table's values`, () => {
    const c = E().CATALOGUE.find((x) => x.id === id);
    assert.ok(c, `${id} is in the catalogue`);
    for (const k of ['id', 'name', 'text', 'dmg', 'type', 'stack', 'until', 'rounds', 'pen', 'dis', 'noHeal']) {
      assert.ok(k in c, `${id} has field ${k}`);
    }
    assert.equal(c.name, name);
    assert.equal(c.dmg, dmg, 'dmg');
    assert.equal(c.type, type, 'damage type');
    assert.equal(c.stack, stack, 'stack');
    if (until !== null) assert.equal(c.until, until, 'until');
    if (rounds === null) assert.ok(isNull(c.rounds), `rounds is null, got ${c.rounds}`);
    else assert.equal(c.rounds, rounds, 'rounds');
    assert.ok(c.pen === pen || (pen === 0 && c.pen === 0), `pen ${c.pen}, expected ${pen}`);
    assert.equal(c.dis, dis, 'dis');
    assert.equal(c.noHeal, noHeal, 'noHeal');
    assert.equal(!!c.reminder, reminder, 'reminder');
    assert.equal(c.also || '', also, 'also');
    assert.equal(typeof c.text, 'string');
    assert.ok(c.text.trim().length > 0 && c.text.length <= 160, `${id} text is one short line`);
    assert.ok(!/[\n\r]/.test(c.text), `${id} text is one line`);
  });
}

test('P-IF CATALOGUE every non-reminder `until` is one of the eight kinds', () => {
  for (const c of E().CATALOGUE) if (!c.reminder) assert.ok(UNTIL.includes(c.until), `${c.id} until ${c.until}`);
});

// ================================================================ find
test('P-IF find(id) gives the entry or undefined (own ids only)', () => {
  const find = fn('find');
  assert.equal(find('poisoned').name, 'Poisoned');
  assert.equal(find('taint').noHeal, true);
  for (const bad of ['nope', 'custom', '', '__proto__', 'constructor', 'toString', undefined, null, 3])
    assert.equal(find(bad), undefined, `find(${String(bad)})`);
});

// ================================================================ add
test('P-IF add: a catalogue debuff gives a new list with { id, stacks: 1, rounds } (R1); input untouched', () => {
  const list = [];
  const out = add(list, 'poisoned');
  assert.deepEqual(list, [], 'add never mutates its input');
  assert.notEqual(out, list, 'a new list');
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'poisoned');
  assert.equal(out[0].stacks, 1);
  assert.ok(isNull(out[0].rounds), 'no timer');
  const t = add(out, 'enraged');
  assert.equal(entryOf(t, 'enraged').rounds, 2, 'a rounds debuff takes its default count');
  assert.equal(entryOf(add([], 'terrified'), 'terrified').rounds, 2, 'a hit debuff takes its default count');
  assert.equal(out.length, 1, 'the earlier list is untouched');
});

test('P-IF add: every non-reminder catalogue id can be added', () => {
  for (const id of EFFECT_IDS) {
    const out = add([], id);
    assert.equal(out.length, 1, id);
    assert.equal(out[0].id, id);
  }
});

test('P-IF add: opts.rounds (1..99) sets the count of a timed debuff (R4)', () => {
  assert.equal(add([], 'enraged', { rounds: 5 })[0].rounds, 5);
  assert.equal(add([], 'woozy', { rounds: 1 })[0].rounds, 1);
  assert.equal(add([], 'terrified', { rounds: 99 })[0].rounds, 99);
  for (const r of [0, 100, -1, 1.5, '3', null, NaN])
    throwsCode(() => add([], 'enraged', { rounds: r }), 'invalid', `rounds ${String(r)}`);
});

test('P-IF add: a non-stackable debuff already on the list has its timer reset, no second entry', () => {
  let list = add([], 'enraged');
  list = list.map((e) => ({ ...e, rounds: 1 }));
  const out = add(list, 'enraged');
  assert.equal(out.length, 1);
  assert.equal(out[0].stacks, 1);
  assert.equal(out[0].rounds, 2, 'timer back to its default');
  const held = add(add([], 'held'), 'held');
  assert.equal(held.length, 1, 'Held twice is one entry');
  assert.equal(held[0].stacks, 1);
});

test('P-IF add: a stackable debuff gains a stack, at most 20 (R5)', () => {
  let list = add([], 'poisoned');
  list = add(list, 'poisoned');
  assert.equal(list.length, 1);
  assert.equal(list[0].stacks, 2);
  for (let i = 2; i < 20; i++) list = add(list, 'poisoned');
  assert.equal(list[0].stacks, 20);
  let after = list;
  try {
    after = add(list, 'poisoned');
  } catch (e) {
    assert.equal(e.message, 'invalid');
  }
  assert.equal(after[0].stacks, 20, 'never more than 20 stacks');
  assert.equal(add(add([], 'stunned'), 'stunned')[0].stacks, 2, 'Stunned stacks');
  assert.equal(add(add([], 'bleed'), 'bleed')[0].stacks, 2, 'Blood Trail stacks');
});

test('P-IF add: a custom entry is { id: custom, text (trimmed), stacks: 1, rounds }', () => {
  const a = add([], 'custom', { text: '  Glued to the floor  ' });
  assert.equal(a.length, 1);
  assert.equal(a[0].id, 'custom');
  assert.equal(a[0].text, 'Glued to the floor');
  assert.equal(a[0].stacks, 1);
  assert.ok(isNull(a[0].rounds), 'lasts until removed');
  const b = add([], 'custom', { text: 'Sticky', rounds: 3 });
  assert.equal(b[0].rounds, 3);
  assert.equal(add([], 'custom', { text: 'x'.repeat(40) })[0].text.length, 40, '40 characters is allowed');
  assert.equal(add([], 'custom', { text: ' ' + 'y'.repeat(40) + ' ' })[0].text, 'y'.repeat(40), 'trimmed first');
});

test('P-IF add: refused invalid for unknown ids, reminder ids, bad custom text, text on a catalogue id', () => {
  for (const id of ['nope', '', '__proto__', 'constructor', undefined, null, 7])
    throwsCode(() => add([], id), 'invalid', `id ${String(id)}`);
  for (const id of ['fatigued', 'injMinor', 'injMajor', 'injLongMinor', 'injLongMajor'])
    throwsCode(() => add([], id), 'invalid', `reminder id ${id}`);
  throwsCode(() => add([], 'custom'), 'invalid', 'custom without text');
  throwsCode(() => add([], 'custom', {}), 'invalid', 'custom with no text');
  throwsCode(() => add([], 'custom', { text: '   ' }), 'invalid', 'custom with blank text');
  throwsCode(() => add([], 'custom', { text: 'z'.repeat(41) }), 'invalid', 'custom text of 41');
  throwsCode(() => add([], 'custom', { text: 5 }), 'invalid', 'custom text not a string');
  throwsCode(() => add([], 'poisoned', { text: 'Extra' }), 'invalid', 'text on a catalogue id');
});

test('P-IF add: at most 30 entries', () => {
  let list = [];
  for (let i = 0; i < 30; i++) list = add(list, 'custom', { text: 'Note ' + i });
  assert.equal(list.length, 30);
  throwsCode(() => add(list, 'custom', { text: 'One more' }), 'invalid', '31st custom');
  throwsCode(() => add(list, 'held'), 'invalid', '31st catalogue entry');
});

// ================================================================ remove
test('P-IF remove(list, index): a new list without that entry; a bad index is invalid', () => {
  const remove = fn('remove');
  const list = add(add(add([], 'poisoned'), 'enraged'), 'held');
  const before = clone(list);
  const out = remove(list, 1);
  assert.deepEqual(list, before, 'input untouched');
  assert.deepEqual(
    out.map((e) => e.id),
    ['poisoned', 'held'],
  );
  assert.deepEqual(
    remove(list, 0).map((e) => e.id),
    ['enraged', 'held'],
  );
  assert.deepEqual(
    remove(list, 2).map((e) => e.id),
    ['poisoned', 'enraged'],
  );
  for (const i of [-1, 3, 1.5, '0', undefined, null, NaN]) throwsCode(() => remove(list, i), 'invalid', `index ${i}`);
  throwsCode(() => remove([], 0), 'invalid', 'empty list');
});

// ================================================================ tick
test('P-IF tick: each damage entry rolls its die once per stack and adds Floor once per stack (R2, R3)', () => {
  const tick = fn('tick');
  let list = add(add([], 'poisoned'), 'poisoned'); // 2 stacks of 1d8
  const before = clone(list);
  const out = tick(list, { floor: 3, rng: HIGH });
  assert.deepEqual(list, before, 'tick is pure on the list');
  assert.equal(out.hits.length, 1);
  const h = out.hits[0];
  assert.equal(h.index, 0);
  assert.equal(h.id, 'poisoned');
  assert.equal(h.name, 'Poisoned');
  assert.match(String(h.die), /^1?d8$/);
  assert.deepEqual(h.rolls, [8, 8]);
  assert.equal(h.stacks, 2);
  assert.ok([3, 6].includes(h.floor), `floor ${h.floor}`);
  assert.equal(h.total, 8 + 8 + 3 + 3);
  assert.equal(h.type, 'Poison');
  assert.deepEqual(out.ended, []);
  assert.deepEqual(out.list, list, 'a cure debuff stays');
  const low = tick(list, { floor: 1, rng: LOW }).hits[0];
  assert.deepEqual(low.rolls, [1, 1]);
  assert.equal(low.total, 4);
});

test('P-IF tick: hits come in list order, each die from the rng in turn', () => {
  const tick = fn('tick');
  let list = add([], 'held');
  list = add(list, 'bleed'); // 1d6
  list = add(list, 'burned'); // 1d10, Fire
  list = add(list, 'drowning'); // 1d6
  const out = tick(list, { floor: 2, rng: queue([face(4, 6), face(9, 10), face(2, 6)]) });
  assert.deepEqual(
    out.hits.map((h) => [h.index, h.id, h.rolls, h.total]),
    [
      [1, 'bleed', [4], 6],
      [2, 'burned', [9], 11],
      [3, 'drowning', [2], 4],
    ],
  );
  assert.equal(out.hits[1].type, 'Fire');
  assert.equal(out.hits[0].type, '');
  assert.equal(out.list.length, 4, 'none of these has a timer');
});

test('P-IF tick: Sepsis rolls 1d10 Poison', () => {
  const h = fn('tick')(add([], 'sepsis'), { floor: 1, rng: HIGH }).hits.find((x) => x.id === 'sepsis');
  assert.ok(h, 'Sepsis hits');
  assert.deepEqual(h.rolls, [10]);
  assert.equal(h.total, 11);
  assert.equal(h.type, 'Poison');
});

test('P-IF tick: rounds and hit entries (and a custom with rounds) count down by 1 and end at 0', () => {
  const tick = fn('tick');
  let list = add([], 'enraged'); // 2
  list = add(list, 'terrified'); // 2, hit
  list = add(list, 'woozy', { rounds: 1 });
  list = add(list, 'custom', { text: 'Spinning', rounds: 1 });
  list = add(list, 'custom', { text: 'Forever' });
  list = add(list, 'burned'); // combat: no countdown
  const a = tick(list, { floor: 1, rng: LOW });
  assert.equal(entryOf(a.list, 'enraged').rounds, 1);
  assert.equal(entryOf(a.list, 'terrified').rounds, 1);
  assert.equal(entryOf(a.list, 'woozy'), undefined, 'Woozy ended');
  assert.deepEqual(
    a.list.filter((e) => e.id === 'custom').map((e) => e.text),
    ['Forever'],
    'the timed custom ended; the untimed stays',
  );
  assert.ok(isNull(entryOf(a.list, 'burned').rounds), 'Burned has no countdown');
  assert.ok(a.ended.includes('Woozy'), `ended names Woozy: ${JSON.stringify(a.ended)}`);
  assert.equal(a.ended.length, 2, 'two entries ended');
  const b = tick(a.list, { floor: 1, rng: LOW });
  assert.equal(entryOf(b.list, 'enraged'), undefined);
  assert.equal(entryOf(b.list, 'terrified'), undefined);
  assert.ok(b.ended.includes('Enraged') && b.ended.includes('Terrified'));
  assert.equal(b.hits.length, 1, 'Burned still hits');
});

test('P-IF tick: an empty list gives no hits and nothing ended', () => {
  const out = fn('tick')([], { floor: 1, rng: LOW });
  assert.deepEqual(out.list, []);
  assert.deepEqual(out.hits, []);
  assert.deepEqual(out.ended, []);
});

// ================================================================ endOn
function ids(list) {
  return list.map((e) => e.id);
}
function full() {
  let l = [];
  for (const id of EFFECT_IDS) l = add(l, id);
  return add(add(l, 'stunned'), 'custom', { text: 'Mine' }); // Stunned at 2 stacks
}

test('P-IF endOn combat: combat debuffs end', () => {
  const list = full();
  const before = clone(list);
  const out = fn('endOn')(list, 'combat');
  assert.deepEqual(list, before, 'pure');
  for (const id of ['burned', 'muted', 'stifflegs', 'taint']) assert.ok(!ids(out.list).includes(id), `${id} ends`);
  assert.equal(out.list.length, list.length - 4);
  assert.deepEqual([...out.ended].sort(), ['Burned', 'Muted', 'Stiff Legs', 'The Taint']);
});

test('P-IF endOn rest: hour and combat debuffs end', () => {
  const out = fn('endOn')(full(), 'rest');
  assert.deepEqual([...out.ended].sort(), ['Burned', 'Muted', 'Shit-Faced', 'Sore as Shit', 'Stiff Legs', 'The Taint']);
  assert.equal(out.list.length, full().length - 6);
});

for (const ev of ['roll', 'rollAttack']) {
  test(`P-IF endOn ${ev}: roll debuffs end and each check debuff loses one stack`, () => {
    const out = fn('endOn')(full(), ev);
    for (const id of ['queasy', 'shocked', 'staggered']) assert.ok(!ids(out.list).includes(id), `${id} ends`);
    assert.equal(entryOf(out.list, 'stunned').stacks, 1, 'Stunned 2 -> 1');
    assert.equal(out.list.length, full().length - 3);
    assert.deepEqual([...out.ended].sort(), ['Queasy', 'Shocked', 'Staggered']);
    const again = fn('endOn')(out.list, ev);
    assert.equal(entryOf(again.list, 'stunned'), undefined, 'the last stack ends it');
    assert.ok(again.ended.includes('Stunned'));
  });
}

test('P-IF endOn slot: hit debuffs end (Terrified)', () => {
  const out = fn('endOn')(full(), 'slot');
  assert.deepEqual(out.ended, ['Terrified']);
  assert.equal(out.list.length, full().length - 1);
});

test('P-IF endOn healed: heal debuffs end (Sepsis)', () => {
  const out = fn('endOn')(full(), 'healed');
  assert.deepEqual(out.ended, ['Sepsis']);
  assert.equal(out.list.length, full().length - 1);
});

test('P-IF endOn: cure and rounds debuffs and customs never end on an event', () => {
  for (const ev of ['combat', 'rest', 'roll', 'rollAttack', 'slot', 'healed']) {
    const out = fn('endOn')(full(), ev);
    for (const id of ['bleed', 'drowning', 'held', 'poisoned', 'takedown', 'enraged', 'paralyzed', 'woozy', 'custom'])
      assert.ok(ids(out.list).includes(id), `${id} stays on ${ev}`);
  }
  assert.deepEqual(fn('endOn')([], 'roll'), { list: [], ended: [] });
});

// ================================================================ penalty, forcesDis, noHeal, mobPenalty
test('P-IF penalty: pen x stacks summed, with parts by name (Sore as Shit -1)', () => {
  const penalty = fn('penalty');
  const none = penalty([]);
  assert.ok(none.v == 0, 'no penalty');
  assert.deepEqual(none.parts, []);
  const p = penalty(add(add([], 'sore'), 'poisoned'));
  assert.equal(p.v, -1);
  assert.deepEqual(p.parts, [{ v: -1, t: 'Sore as Shit' }]);
  assert.ok(penalty(add([], 'custom', { text: 'Itchy' })).v == 0, 'customs carry no penalty');
});

test('P-IF forcesDis: next and all on any d20 roll; attack only on attack and spell rolls', () => {
  const fd = fn('forcesDis');
  assert.deepEqual(fd([], false), []);
  assert.deepEqual(fd([], true), []);
  assert.deepEqual(fd(add([], 'queasy'), false), ['Queasy']);
  assert.deepEqual(fd(add([], 'queasy'), true), ['Queasy']);
  assert.deepEqual(fd(add([], 'shitfaced'), false), ['Shit-Faced']);
  assert.deepEqual(fd(add([], 'stunned'), false), ['Stunned']);
  assert.deepEqual(fd(add([], 'staggered'), false), []);
  assert.deepEqual(fd(add([], 'staggered'), true), ['Staggered']);
  assert.deepEqual(fd(add([], 'terrified'), false), []);
  assert.deepEqual(fd(add([], 'terrified'), true), ['Terrified']);
  const many = add(add(add(add([], 'burned'), 'queasy'), 'terrified'), 'custom', { text: 'Odd' });
  assert.deepEqual(fd(many, true), ['Queasy', 'Terrified'], 'names in list order');
  assert.deepEqual(fd(many, false), ['Queasy']);
});

test('P-IF noHeal: true only while The Taint is on the list', () => {
  const nh = fn('noHeal');
  assert.equal(nh([]), false);
  assert.equal(nh(add([], 'burned')), false);
  assert.equal(nh(add(add([], 'burned'), 'taint')), true);
});

test('P-IF mobPenalty: Disadvantage from any dis entry; minus = -penalty (R9)', () => {
  const mp = fn('mobPenalty');
  const a = mp([]);
  assert.equal(a.dis, false);
  assert.ok(a.minus == 0);
  const b = mp(add([], 'sore'));
  assert.equal(b.dis, false);
  assert.equal(b.minus, 1);
  for (const id of ['queasy', 'shitfaced', 'staggered', 'stunned', 'terrified']) {
    const c = mp(add([], id));
    assert.equal(c.dis, true, id);
    assert.ok(c.minus == 0, id);
  }
  const d = mp(add(add([], 'staggered'), 'sore'));
  assert.deepEqual([d.dis, d.minus], [true, 1]);
});

// ================================================================ clean
test('P-IF clean: a good list passes unchanged, strictly and not', () => {
  const clean = fn('clean');
  let list = add([], 'poisoned');
  list = add(list, 'poisoned');
  list = add(list, 'enraged');
  list = add(list, 'custom', { text: 'Sticky', rounds: 4 });
  list = add(list, 'custom', { text: 'Loud' });
  assert.deepEqual(clean(clone(list), true), list);
  assert.deepEqual(clean(clone(list), false), list);
  assert.deepEqual(clean([], true), []);
  assert.deepEqual(clean(undefined, true), [], 'missing means empty (R6)');
  assert.deepEqual(clean(undefined, false), []);
  for (const id of EFFECT_IDS) assert.deepEqual(clean(add([], id), true), add([], id), id);
});

const BAD_ENTRIES = [
  ['unknown id', { id: 'nope', stacks: 1, rounds: null }],
  ['a reminder id', { id: 'fatigued', stacks: 1, rounds: null }],
  ['a reserved id', { id: '__proto__', stacks: 1, rounds: null }],
  ['no id', { stacks: 1, rounds: null }],
  ['stacks 0', { id: 'poisoned', stacks: 0, rounds: null }],
  ['stacks 21', { id: 'poisoned', stacks: 21, rounds: null }],
  ['stacks 1.5', { id: 'poisoned', stacks: 1.5, rounds: null }],
  ['stacks text', { id: 'poisoned', stacks: '2', rounds: null }],
  ['rounds 100', { id: 'enraged', stacks: 1, rounds: 100 }],
  ['rounds -1', { id: 'enraged', stacks: 1, rounds: -1 }],
  ['rounds text', { id: 'enraged', stacks: 1, rounds: '2' }],
  ['custom without text', { id: 'custom', stacks: 1, rounds: null }],
  ['custom with blank text', { id: 'custom', text: '  ', stacks: 1, rounds: null }],
  ['custom text 41', { id: 'custom', text: 'q'.repeat(41), stacks: 1, rounds: null }],
  ['custom text not a string', { id: 'custom', text: 9, stacks: 1, rounds: null }],
  ['text on a catalogue id', { id: 'poisoned', text: 'Hi', stacks: 1, rounds: null }],
  ['not an object', 'poisoned'],
  ['null', null],
];
for (const [what, bad] of BAD_ENTRIES) {
  test(`P-IF P1-AC6 clean: ${what} is dropped, or Error('bad') when strict`, () => {
    const clean = fn('clean');
    const good = add([], 'held');
    const list = [bad, good[0]];
    throwsCode(() => clean(clone(list), true), 'bad', `strict ${what}`);
    assert.deepEqual(clean(clone(list), false), good, `not strict: ${what} dropped`);
  });
}

test('P-IF P1-AC6 clean: not a list is bad when strict, empty when not', () => {
  const clean = fn('clean');
  for (const v of [{}, 'x', 3, true]) {
    throwsCode(() => clean(v, true), 'bad', `strict ${JSON.stringify(v)}`);
    assert.deepEqual(clean(v, false), [], `not strict ${JSON.stringify(v)}`);
  }
});

test('P-IF clean: capped at 30 entries (R6)', () => {
  const clean = fn('clean');
  const list = Array.from({ length: 35 }, (_, i) => ({ id: 'custom', text: 'N' + i, stacks: 1, rounds: null }));
  const loose = clean(clone(list), false);
  assert.equal(loose.length, 30);
  let strict = null;
  try {
    strict = clean(clone(list), true);
  } catch (e) {
    assert.equal(e.message, 'bad');
  }
  if (strict) assert.ok(strict.length <= 30);
});

// ================================================================ TABLE10, showDelta
test('P-IF TABLE10: Success +1, Near Miss 0, Fail -1; the four big degrees need a pick (R7)', () => {
  const T = E().TABLE10;
  assert.deepEqual(Object.keys(T).sort(), ['amazing', 'crit', 'critfail', 'fail', 'major', 'near', 'success']);
  assert.equal(T.success.delta, 1);
  assert.ok(T.near.delta == 0);
  assert.equal(T.fail.delta, -1);
  for (const d of ['success', 'near', 'fail']) assert.ok(!T[d].picks || T[d].picks.length === 0, `${d}: no picks`);
  for (const d of ['crit', 'amazing']) assert.deepEqual([...T[d].picks].sort(), ['party', 'self'], d);
  for (const d of ['major', 'critfail']) assert.deepEqual([...T[d].picks].sort(), ['one', 'two'], d);
});

test('P-IF showDelta: the deltas of Table 10, party and note (R7)', () => {
  const sd = fn('showDelta');
  const shape = (o, delta, party) => {
    assert.ok(o && typeof o === 'object');
    assert.ok(o.delta === delta || (delta === 0 && o.delta == 0), `delta ${o.delta}, expected ${delta}`);
    assert.equal(!!o.party, party, 'party');
    assert.equal(typeof o.note, 'string', 'note is text');
  };
  shape(sd('success'), 1, false);
  shape(sd('near'), 0, false);
  shape(sd('fail'), -1, false);
  for (const d of ['crit', 'amazing']) {
    shape(sd(d, 'self'), 2, false);
    shape(sd(d, 'party'), 1, true);
  }
  for (const d of ['major', 'critfail']) {
    shape(sd(d, 'two'), -2, false);
    const one = sd(d, 'one');
    shape(one, -1, false);
    assert.match(one.note, /annoy/i, 'the -1 pick notes the host is annoyed');
  }
});

test('P-IF showDelta: a missing or wrong pick, or an unknown degree, is refused', () => {
  const sd = fn('showDelta');
  const refused = (f, what) => assert.throws(f, Error, what);
  for (const d of ['crit', 'amazing']) {
    refused(() => sd(d), `${d} with no pick`);
    refused(() => sd(d, 'two'), `${d} with two`);
    refused(() => sd(d, 'one'), `${d} with one`);
    refused(() => sd(d, 'everyone'), `${d} with a made-up pick`);
  }
  for (const d of ['major', 'critfail']) {
    refused(() => sd(d), `${d} with no pick`);
    refused(() => sd(d, 'self'), `${d} with self`);
    refused(() => sd(d, 'party'), `${d} with party`);
  }
  for (const d of ['meh', '', undefined, '__proto__', 'constructor']) refused(() => sd(d, 'self'), `degree ${d}`);
});

// ================================================================ AWARDS, LOSSES, cleanPop
test('P-IF AWARDS: weapon and charisma once only (charisma needs CHA >= 10), entertaining and event repeat', () => {
  const A = E().AWARDS;
  assert.deepEqual(
    A.map((a) => a.id),
    ['weapon', 'charisma', 'entertaining', 'event'],
  );
  for (const a of A) assert.ok(typeof a.label === 'string' && a.label.trim(), `${a.id} has a label`);
  assert.equal(A[0].once, true);
  assert.equal(A[1].once, true);
  assert.ok(!A[2].once && !A[3].once, 'the activity awards repeat');
  assert.ok(A[1].needs !== undefined && A[1].needs !== null && A[1].needs !== '', 'charisma has a need');
  assert.ok(!A[0].needs, 'weapon has no need');
});

test('P-IF LOSSES: the five end-of-Floor-2 losses, lowCharisma needs CHA <= 5', () => {
  const L = E().LOSSES;
  assert.deepEqual(
    L.map((a) => a.id),
    ['plainWeapon', 'lowCharisma', 'boring', 'earlyStairs', 'grinding'],
  );
  for (const a of L) assert.ok(typeof a.label === 'string' && a.label.trim(), `${a.id} has a label`);
  assert.ok(L[1].needs !== undefined && L[1].needs !== null && L[1].needs !== '', 'lowCharisma has a need');
  for (const i of [0, 2, 3, 4]) assert.ok(!L[i].needs, `${L[i].id} has no need`);
});

test('P-IF cleanPop: a good value passes; missing means empty', () => {
  const cp = fn('cleanPop');
  const good = { awards: ['weapon', 'charisma'], losses: ['boring', 'lowCharisma', 'grinding'] };
  assert.deepEqual(cp(clone(good), true), good);
  assert.deepEqual(cp(clone(good), false), good);
  assert.deepEqual(cp(undefined, true), { awards: [], losses: [] });
  assert.deepEqual(cp({}, true), { awards: [], losses: [] });
  assert.deepEqual(cp({ awards: [], losses: [] }, false), { awards: [], losses: [] });
  const all = {
    awards: ['weapon', 'charisma'],
    losses: ['plainWeapon', 'lowCharisma', 'boring', 'earlyStairs', 'grinding'],
  };
  assert.deepEqual(cp(clone(all), true), all);
});

const BAD_POP = [
  ['an unknown award', { awards: ['weapon', 'nope'], losses: [] }, { awards: ['weapon'], losses: [] }],
  ['an unknown loss', { awards: [], losses: ['boring', 'nope'] }, { awards: [], losses: ['boring'] }],
  ['a loss id among awards', { awards: ['boring'], losses: [] }, { awards: [], losses: [] }],
  ['a weapon award twice (R10)', { awards: ['weapon', 'weapon'], losses: [] }, { awards: ['weapon'], losses: [] }],
  ['a loss twice (R10)', { awards: [], losses: ['boring', 'boring'] }, { awards: [], losses: ['boring'] }],
  ['a non-string id', { awards: [3], losses: [] }, { awards: [], losses: [] }],
  ['awards not a list', { awards: 'weapon', losses: [] }, { awards: [], losses: [] }],
];
for (const [what, bad, fixed] of BAD_POP) {
  test(`P-IF cleanPop: ${what} is dropped, or Error('bad') when strict`, () => {
    const cp = fn('cleanPop');
    throwsCode(() => cp(clone(bad), true), 'bad', `strict ${what}`);
    assert.deepEqual(cp(clone(bad), false), fixed);
  });
}

test('P-IF cleanPop: not an object is bad when strict', () => {
  const cp = fn('cleanPop');
  for (const v of [[], 'x', 3]) {
    throwsCode(() => cp(v, true), 'bad', JSON.stringify(v));
    assert.deepEqual(cp(v, false), { awards: [], losses: [] });
  }
});

// ================================================================ feed
const crawlerList = (...recs) => recs.map((r) => ({ rec: r, ver: 1, owner: '' }));
const recOf = (id, name) => ({ id, identity: { name } });
const ent = (id, t, extra = {}) => ({ id, t, kind: 'd20', who: 'old name', what: 'Roll', total: 1, ...extra });

test('P3-AC1 P-IF feed: every crawler, newest first by t, marked app or typed, with the current name', () => {
  const feed = fn('feed');
  const logs = {
    ca: [ent('a1', 100), ent('a2', 300, { typed: true }), ent('a3', 500, { kind: 'effect' })],
    cb: [ent('b1', 200, { kind: 'pop' }), ent('b2', 400, { kind: 'damage', typed: false })],
  };
  const crawlers = crawlerList(recOf('ca', 'Ana'), recOf('cb', 'Bo'));
  const before = clone(logs);
  const out = feed(logs, crawlers, {});
  assert.deepEqual(logs, before, 'feed never mutates the logs');
  assert.deepEqual(
    out.map((e) => e.id),
    ['a3', 'b2', 'a2', 'b1', 'a1'],
  );
  assert.deepEqual(
    out.map((e) => e.source),
    ['app', 'app', 'typed', 'app', 'app'],
  );
  assert.deepEqual(
    out.map((e) => e.name),
    ['Ana', 'Bo', 'Ana', 'Bo', 'Ana'],
  );
  assert.deepEqual(
    out.map((e) => e.kind),
    ['effect', 'damage', 'd20', 'pop', 'd20'],
    'every entry kind',
  );
  out[0].total = 999;
  assert.equal(logs.ca[2].total, 1, 'entries are copies');
  assert.equal(out[0].who, 'old name', 'the entry keeps its own fields');
});

test('P3-AC1 P-IF feed: ties on t, newer position first (R8)', () => {
  const out = fn('feed')({ ca: [ent('x1', 100), ent('x2', 100), ent('x3', 100)] }, crawlerList(recOf('ca', 'Ana')));
  assert.deepEqual(
    out.map((e) => e.id),
    ['x3', 'x2', 'x1'],
  );
});

test('P3-AC1 P-IF feed: at most 50 by default, opts.n, and opts.cid', () => {
  const feed = fn('feed');
  const logs = {
    ca: Array.from({ length: 40 }, (_, i) => ent('a' + i, 1000 + 2 * i)),
    cb: Array.from({ length: 40 }, (_, i) => ent('b' + i, 1001 + 2 * i)),
  };
  const crawlers = crawlerList(recOf('ca', 'Ana'), recOf('cb', 'Bo'));
  const all = feed(logs, crawlers);
  assert.equal(all.length, 50, 'default 50');
  assert.equal(all[0].id, 'b39');
  assert.equal(all[1].id, 'a39');
  assert.equal(feed(logs, crawlers, { n: 3 }).length, 3);
  assert.deepEqual(
    feed(logs, crawlers, { n: 3 }).map((e) => e.id),
    ['b39', 'a39', 'b38'],
  );
  const onlyA = feed(logs, crawlers, { cid: 'ca' });
  assert.equal(onlyA.length, 40);
  assert.ok(onlyA.every((e) => e.name === 'Ana'));
  assert.deepEqual(feed(logs, crawlers, { cid: 'nobody' }), []);
  assert.deepEqual(feed({}, [], {}), []);
});
