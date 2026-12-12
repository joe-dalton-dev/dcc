// SPEC W2-A AC1 ("Items with a clear effect (data)"): the optional `use` object on library and carried item records,
// checked by DCCLibrary.validateItem: { effect, dice, damageType, targets, area, debuff, rounds }. Written from
// docs/SPEC.md "W2-A" before the code; invented items only ("Salve Pot", "Spark Jar", "Glue Bomb"). No dice, no network.
//
// Readings (where the spec is open; assertions on these are kept loose):
//   W2-R1  An error for a bad field has a path at or under `use.<field>` (dotted, bracketed or array, as the L1 tests read it).
//   W2-R2  Defaults ("default: heal and mana allies, damage and debuff enemies"; area false): the normalised value
//          either carries them or leaves the key out, so the tests read `use.targets ?? default` and `use.area ?? false`.
//   W2-R3  A field the effect does not use (damageType on heal, area on heal or mana, debuff or rounds off a debuff
//          effect, dice on a debuff) is refused, as weapon fields on a non-weapon are (L1-AC2). Kept in its own tests.
//   W2-R4  An absent `use` stays absent: an old record normalises exactly as before, and a `null` use reads as not set
//          like every other optional item field (K3c-AC2 reading for `weight`).
//   W2-R5  The dice text is the weapon die text: `2d4`, `1d6+2`; nonsense (`abc`, `2x4`, ``) is the `dice` code.
// Run: node --test tests/unit/w2-use.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../../src/library/library.js');

const clone = (o) => JSON.parse(JSON.stringify(o));
const CODES = ['required', 'type', 'range', 'length', 'enum', 'unknown', 'duplicate', 'dice', 'too_many'];
const norm = (p) => (Array.isArray(p) ? p.join('.') : String(p ?? '')).replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '');
const item = (use, over = {}) => ({ v: 1, name: 'Salve Pot', kind: 'consumable', tier: 'bronze', use, ...over });
const vItem = (o) => L.validateItem(o);

function accepts(res, what) {
  assert.ok(res && typeof res === 'object', `${what}: result must be an object`);
  assert.equal(res.ok, true, `${what} should be accepted, got ${JSON.stringify(res).slice(0, 400)}`);
  return res.value;
}
function refuses(res, field, codes = null) {
  assert.equal(res.ok, false, `expected a refusal at ${field}, got ${JSON.stringify(res).slice(0, 300)}`);
  assert.ok(Array.isArray(res.errors) && res.errors.length > 0, 'a refusal carries errors');
  for (const e of res.errors) assert.ok(CODES.includes(e.code), `error code ${JSON.stringify(e.code)} is not allowed`);
  const want = codes === null ? null : [].concat(codes);
  const hit = res.errors.some((e) => {
    const p = norm(e.path);
    return (p === field || p.startsWith(`${field}.`)) && (!want || want.includes(e.code));
  });
  assert.ok(
    hit,
    `expected an error at ${field}${want ? ` (${want.join('|')})` : ''}, got ${JSON.stringify(res.errors)}`,
  );
}
const ok = (use, what, over) => accepts(vItem(item(use, over)), what || JSON.stringify(use)).use;

// ---------------------------------------------------------------- valid shapes
test('W2-A AC1 heal and mana: effect and dice are enough; targets default to allies and area to false', () => {
  for (const effect of ['heal', 'mana']) {
    const u = ok({ effect, dice: '2d4' }, `${effect} minimal`);
    assert.equal(u.effect, effect);
    assert.equal(u.dice, '2d4');
    assert.equal(u.targets ?? 'allies', 'allies', `${effect}: default targets are allies`);
    assert.equal(u.area ?? false, false);
  }
  assert.equal(ok({ effect: 'heal', dice: '1d6+2' }).dice, '1d6+2');
});

test('W2-A AC1 damage: dice and damageType; targets default to enemies, area to false; area true is kept', () => {
  const u = ok({ effect: 'damage', dice: '1d4', damageType: 'piercing' });
  assert.equal(u.effect, 'damage');
  assert.equal(u.damageType, 'piercing');
  assert.equal(u.targets ?? 'enemies', 'enemies');
  assert.equal(u.area ?? false, false);
  const a = ok({ effect: 'damage', dice: '1d6+2', damageType: 'Fire', area: true });
  assert.equal(a.area, true);
  ok({ effect: 'damage', dice: '1d4' }, 'damage with no damageType (it is optional)');
  ok({ effect: 'damage', dice: '1d4', damageType: 'x'.repeat(40) }, 'damageType of 40 characters');
});

test('W2-A AC1 debuff: a DCCEffects id and rounds 0..99; targets default to enemies', () => {
  const u = ok({ effect: 'debuff', debuff: 'burned', rounds: 3 });
  assert.equal(u.debuff, 'burned');
  assert.equal(u.rounds, 3);
  assert.equal(u.targets ?? 'enemies', 'enemies');
  assert.equal(u.area ?? false, false);
  assert.equal(ok({ effect: 'debuff', debuff: 'bleed', rounds: 0 }).rounds, 0, 'rounds 0 is allowed (not timed)');
  assert.equal(ok({ effect: 'debuff', debuff: 'bleed', rounds: 99 }).rounds, 99);
  assert.equal(ok({ effect: 'debuff', debuff: 'sore', area: true }).area, true, 'area is for damage and debuff');
  ok({ effect: 'debuff', debuff: 'sore' }, 'rounds is optional');
});

test('W2-A AC1 every targets word is accepted: self, allies, enemies, any', () => {
  for (const targets of ['self', 'allies', 'any']) {
    assert.equal(ok({ effect: 'heal', dice: '2d4', targets }).targets, targets, `heal ${targets}`);
    assert.equal(ok({ effect: 'mana', dice: '1d4', targets }).targets, targets, `mana ${targets}`);
  }
  for (const targets of ['enemies', 'any']) {
    assert.equal(ok({ effect: 'damage', dice: '1d4', targets }).targets, targets, `damage ${targets}`);
    assert.equal(ok({ effect: 'debuff', debuff: 'sore', targets }).targets, targets, `debuff ${targets}`);
  }
});

test('W2-A AC1 any item kind may carry a use (gear, consumable, scroll, weapon, accessory)', () => {
  for (const kind of ['gear', 'consumable', 'scroll', 'accessory', 'armour'])
    ok({ effect: 'heal', dice: '2d4' }, `kind ${kind}`, { kind });
});

test('W2-A AC1 an absent use stays absent, so an old record normalises exactly as before (W2-R4)', () => {
  const old = { v: 1, name: 'Rust Lamp', kind: 'gear', tier: 'bronze' };
  const v = accepts(vItem(old), 'old record');
  assert.equal('use' in v, false);
  const n = accepts(vItem({ ...old, use: null }), 'null use');
  assert.equal('use' in n && n.use !== undefined && n.use !== null, false, 'a null use reads as not set');
});

test('W2-A AC1 validateItem does not change its input and the value is a normalised copy', () => {
  const input = item({ effect: 'damage', dice: '1d4', damageType: 'Fire', area: true });
  const before = clone(input);
  const v = accepts(vItem(input), 'copy');
  assert.deepEqual(input, before);
  assert.notEqual(v.use, input.use);
});

test('W2-A AC1 item share codes carry the use (DIT1. encode then decode round-trips it)', () => {
  const rec = accepts(vItem(item({ effect: 'damage', dice: '1d6+2', damageType: 'Fire', area: true })), 'rec');
  const code = L.encode('item', rec);
  assert.ok(code.startsWith('DIT1.'));
  const json = JSON.parse(Buffer.from(code.slice(5), 'base64url').toString('utf8'));
  assert.deepEqual(clone(json.use), clone(rec.use), 'the code carries the use object');
  const d = L.decode(code);
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 300));
  assert.deepEqual(clone(d.value), clone(rec));
  const bad = `DIT1.${Buffer.from(JSON.stringify({ ...rec, use: { effect: 'heal' } })).toString('base64url')}`;
  assert.equal(L.decode(bad).ok, false, 'a code whose use is invalid is refused on decode');
});

// ---------------------------------------------------------------- refusals
test('W2-A AC1 use must be an object with a known effect (required)', () => {
  for (const bad of ['heal', 5, true, [], [{ effect: 'heal', dice: '2d4' }]])
    refuses(vItem(item(bad)), 'use', ['type']);
  refuses(vItem(item({})), 'use.effect', 'required');
  refuses(vItem(item({ dice: '2d4' })), 'use.effect', 'required');
  for (const effect of ['smash', 'Heal', '', 'potion'])
    refuses(vItem(item({ effect, dice: '2d4' })), 'use.effect', 'enum');
  refuses(vItem(item({ effect: 5, dice: '2d4' })), 'use.effect', ['type', 'enum']);
});

test('W2-A AC1 dice are required for heal, mana and damage', () => {
  for (const effect of ['heal', 'mana', 'damage']) refuses(vItem(item({ effect })), 'use.dice', 'required');
});

test('W2-A AC1 dice must be dice text (W2-R5)', () => {
  for (const dice of ['abc', '2x4', '', '2d', 'd', '1d0', '1d4+', '++']) {
    for (const effect of ['heal', 'mana', 'damage'])
      refuses(vItem(item({ effect, dice })), 'use.dice', ['dice', 'required', 'length']);
  }
  refuses(vItem(item({ effect: 'heal', dice: 4 })), 'use.dice', ['type', 'dice']);
});

test('W2-A AC1 targets must be one of self, allies, enemies, any; area must be a boolean', () => {
  for (const targets of ['everyone', 'ally', 'Self', '', 3])
    refuses(vItem(item({ effect: 'heal', dice: '2d4', targets })), 'use.targets', ['enum', 'type']);
  // lead: DCCLibrary treats null as absent everywhere (absent()), so null reads as the default
  for (const area of ['yes', 1, 0, []])
    refuses(vItem(item({ effect: 'damage', dice: '1d4', area })), 'use.area', ['type']);
});

test('W2-A AC1 damageType is text of at most 40 characters', () => {
  refuses(vItem(item({ effect: 'damage', dice: '1d4', damageType: 'x'.repeat(41) })), 'use.damageType', 'length');
  refuses(vItem(item({ effect: 'damage', dice: '1d4', damageType: 5 })), 'use.damageType', 'type');
});

test('W2-A AC1 a debuff effect needs a debuff id that DCCEffects knows', () => {
  refuses(vItem(item({ effect: 'debuff' })), 'use.debuff', 'required');
  for (const debuff of ['nonsense', 'Burned', '', 'burned ']) {
    refuses(vItem(item({ effect: 'debuff', debuff })), 'use.debuff', ['enum', 'required']);
  }
  refuses(vItem(item({ effect: 'debuff', debuff: 5 })), 'use.debuff', ['type', 'enum']);
});

test('W2-A AC1 rounds is a whole number 0..99', () => {
  for (const rounds of [-1, 100, 1000])
    refuses(vItem(item({ effect: 'debuff', debuff: 'sore', rounds })), 'use.rounds', 'range');
  // lead: null reads as absent (the default 0), as for every DCCLibrary field
  for (const rounds of ['3', 1.5, []])
    refuses(vItem(item({ effect: 'debuff', debuff: 'sore', rounds })), 'use.rounds', ['type', 'range']);
});

test('W2-A AC1 use takes no other keys', () => {
  refuses(vItem(item({ effect: 'heal', dice: '2d4', power: 9 })), 'use.power', 'unknown');
  refuses(vItem(item({ effect: 'heal', dice: '2d4', owner: 'x' })), 'use.owner', 'unknown');
});

test('W2-A AC1 W2-R3 a field the effect does not use is refused', () => {
  refuses(vItem(item({ effect: 'heal', dice: '2d4', damageType: 'Fire' })), 'use.damageType');
  refuses(vItem(item({ effect: 'mana', dice: '2d4', damageType: 'Fire' })), 'use.damageType');
  refuses(vItem(item({ effect: 'debuff', debuff: 'sore', damageType: 'Fire' })), 'use.damageType');
  refuses(vItem(item({ effect: 'heal', dice: '2d4', area: true })), 'use.area');
  refuses(vItem(item({ effect: 'mana', dice: '2d4', area: true })), 'use.area');
  refuses(vItem(item({ effect: 'heal', dice: '2d4', debuff: 'sore' })), 'use.debuff');
  refuses(vItem(item({ effect: 'damage', dice: '1d4', debuff: 'sore' })), 'use.debuff');
  refuses(vItem(item({ effect: 'heal', dice: '2d4', rounds: 2 })), 'use.rounds');
  refuses(vItem(item({ effect: 'damage', dice: '1d4', rounds: 2 })), 'use.rounds');
  refuses(vItem(item({ effect: 'debuff', debuff: 'sore', dice: '1d4' })), 'use.dice');
});

test('W2-A AC1 a use on an invalid item still fails for the item, and other field errors are kept', () => {
  const r = vItem(item({ effect: 'heal', dice: '2d4' }, { kind: 'robot' }));
  refuses(r, 'kind', 'enum');
});
