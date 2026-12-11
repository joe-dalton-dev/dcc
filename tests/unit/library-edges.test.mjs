// Edge cases for the library module DCCLibrary (SPEC "Workstream L", slice L1), added to reach the AC12 branch
// coverage gate. Each test still asserts spec behaviour: validators never throw and name the right path and code,
// views (atFloor, damageMob, encounterSummary, itemCard) are lenient and never throw, dice come only from the
// injected rng, and share codes stay within 8 KiB. Every record is invented; nothing comes from the game.
// Run: node --test tests/unit/library-edges.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '../..');
const L = require('../../src/library/library.js');

const norm = (p) => (Array.isArray(p) ? p.join('.') : String(p ?? '')).replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '');

/** The result refuses the record with an error at `field` (or under it) with `code`. */
function refuses(res, field, code) {
  assert.equal(res.ok, false, `should be refused, got ${JSON.stringify(res).slice(0, 300)}`);
  assert.ok(Array.isArray(res.errors) && res.errors.length > 0, 'errors must be a non-empty list');
  const hit = res.errors.some((e) => {
    const p = norm(e.path);
    return (p === field || p.startsWith(field + '.')) && e.code === code;
  });
  assert.ok(hit, `expected ${code} at ${field}, got ${JSON.stringify(res.errors)}`);
}
const monster = (extra = {}) => ({ name: 'Test Mob', kind: 'mob', ...extra });
const item = (extra = {}) => ({ name: 'Rust Lamp', kind: 'gear', tier: 'silver', ...extra });
const encounter = (extra = {}) => ({ name: 'Quiet Hall', floor: 1, threat: 'weak', ...extra });
const allStrings = (card) => {
  for (const k of ['title', 'tier', 'line1', 'line2', 'description']) {
    assert.equal(typeof card[k], 'string', k);
    assert.ok(!/undefined|null|NaN|\[object/.test(card[k]), `${k}: ${card[k]}`);
  }
  assert.ok(Array.isArray(card.reminders));
};

// ---------------------------------------------------------------- AC1

test('L1-AC1 the source file itself runs as a classic script in a page-like context with the rules globals', () => {
  const sandbox = { console, TextEncoder, TextDecoder, atob, btoa };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const rel of ['src/rules/rules.js', 'src/rules/play.js', 'src/library/library.js']) {
    const file = path.join(root, rel);
    vm.runInContext(readFileSync(file, 'utf8'), sandbox, { filename: file });
  }
  assert.equal(vm.runInContext('typeof DCCLibrary', sandbox), 'object');
  assert.equal(vm.runInContext('typeof module', sandbox), 'undefined');
  assert.equal(vm.runInContext('DCCLibrary.statMod(14) === DCCRules.modOf(14)', sandbox), true);
  assert.equal(vm.runInContext('DCCLibrary.damageMob({ dr: 1, slotValue: 2, slots: 9 }, 5, "").slots', sandbox), 2);
});

// ---------------------------------------------------------------- AC2: type codes on enums, dice and list entries

test('L1-AC2 an enum field given a non-string is refused with type', () => {
  refuses(L.validateMonster(monster({ kind: 5 })), 'kind', 'type');
  refuses(L.validateItem(item({ slot: true })), 'slot', 'type');
  refuses(L.validateEncounter(encounter({ threat: 2 })), 'threat', 'type');
});

test('L1-AC2 attack damage or a weapon die given a non-string is refused with type', () => {
  refuses(L.validateMonster(monster({ attacks: [{ name: 'Bite', dmg: 6 }] })), 'attacks.0.dmg', 'type');
  refuses(
    L.validateItem(item({ kind: 'weapon', tier: 'bronze', weapon: { stat: 'STR', die: 8 } })),
    'weapon.die',
    'type',
  );
});

test('L1-AC2 list entries that are not objects are refused with type at the entry path', () => {
  refuses(L.validateItem(item({ benefits: ['shiny'] })), 'benefits.0', 'type');
  refuses(L.validateEncounter(encounter({ entries: [null] })), 'entries.0', 'type');
  refuses(L.validateEncounter(encounter({ entries: [{ monsterId: 'm_1', count: 2 }, 7] })), 'entries.1', 'type');
  refuses(L.validateLootTable({ name: 'Pocket Change', entries: [42] }), 'entries.0', 'type');
  refuses(L.validateMonster(monster({ attacks: ['Bite'] })), 'attacks.0', 'type');
  refuses(L.validateMonster(monster({ special: [[]] })), 'special.0', 'type');
});

test('L1-AC2 a benefit x may be a percent text; other text is refused with type', () => {
  const ok = L.validateItem(item({ benefits: [{ kind: 'buff', text: 'Quick feet', x: ' 10% ' }] }));
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.value.benefits[0].x, '10%');
  refuses(
    L.validateItem(item({ benefits: [{ kind: 'buff', text: 'Quick feet', x: 'lots' }] })),
    'benefits.0.x',
    'type',
  );
  refuses(L.validateItem(item({ benefits: [{ kind: 'buff', text: 'Quick feet', x: '5' }] })), 'benefits.0.x', 'type');
});

// ---------------------------------------------------------------- AC3: hostile objects

test('L1-AC3 a Proxy or a throwing getter is refused without throwing', () => {
  const trap = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('trap');
      },
    },
  );
  const getter = {
    kind: 'mob',
    get name() {
      throw new Error('getter');
    },
  };
  for (const validate of ['validateMonster', 'validateItem', 'validateEncounter', 'validateLootTable']) {
    for (const bad of [trap, getter]) {
      let res;
      assert.doesNotThrow(() => {
        res = L[validate](bad);
      }, validate);
      assert.equal(res.ok, false, validate);
      assert.ok(Array.isArray(res.errors) && res.errors.length > 0, validate);
      for (const e of res.errors) assert.equal(typeof e.code, 'string');
    }
  }
});

// ---------------------------------------------------------------- AC4: dice

test('L1-AC4 a bare negative number parses and round-trips', () => {
  const p = L.parseDice('-3');
  assert.equal(p.ok, true);
  assert.equal(p.bonus, -3);
  assert.equal(L.formatDice(p), '-3');
});

test('L1-AC4 formatDice gives canonical text for a parse without a bonus and never throws on junk', () => {
  assert.equal(L.formatDice({ ok: true, count: 2, die: 8 }), '2d8');
  for (const junk of [null, undefined, 5, true]) {
    let out;
    assert.doesNotThrow(() => {
      out = L.formatDice(junk);
    });
    assert.equal(typeof out, 'string');
  }
});

// ---------------------------------------------------------------- AC5: atFloor is a lenient view

test('L1-AC5 atFloor on a non-object gives a default view without throwing', () => {
  for (const junk of [null, undefined, 'Test Mob', [], 7]) {
    const v = L.atFloor(junk, 2);
    assert.equal(v.floor, 2);
    assert.equal(v.slots, 1);
    assert.equal(v.slotValue, 1);
    assert.equal(v.evade, 0);
    assert.deepEqual(v.attacks, []);
    assert.deepEqual(v.resist, []);
  }
});

test('L1-AC5 atFloor reads malformed lists as empty and keeps damage text that does not parse', () => {
  const rec = {
    name: 'Brass Drone',
    kind: 'mob',
    resist: 'Fire',
    vuln: { Holy: true },
    attacks: [{ name: 'Whirr', dmg: 'a lot', dmgF: true, hit: { n: 2, f: true } }],
  };
  const before = JSON.stringify(rec);
  const v = L.atFloor(rec, 3);
  assert.deepEqual(v.resist, []);
  assert.deepEqual(v.vuln, []);
  assert.equal(v.attacks[0].damage, 'a lot');
  assert.equal(v.attacks[0].hit, 5);
  assert.equal(v.attacks[0].shape, 'single', 'an attack without a shape is single (the validator default)');
  assert.equal(JSON.stringify(rec), before);
});

// ---------------------------------------------------------------- AC6: damageMob

test('L1-AC6 damageMob on a non-object does not throw and loses no slots it does not have', () => {
  for (const junk of [null, 'mob', 3]) {
    let r;
    assert.doesNotThrow(() => {
      r = L.damageMob(junk, 5, 'fire');
    });
    assert.equal(typeof r.slots, 'number');
    assert.equal(typeof r.working, 'string');
    assert.equal(r.mob.slotsLost, 0);
  }
});

// ---------------------------------------------------------------- AC7: threats and summaries

test('L1-AC7 threatCount gives null for an unknown threat and counts a missing party size as 2', () => {
  assert.equal(L.threatCount('apocalyptic', 4), null);
  assert.equal(L.threatCount(undefined, 4), null);
  assert.equal(L.threatCount('constructor', 4), null);
  assert.deepEqual(L.threatCount('moderate', undefined), { count: 2, orMore: false });
  assert.deepEqual(L.threatCount('strong', NaN), { count: 3, orMore: false });
});

test('L1-AC7 encounterSummary takes monsters from a Map', () => {
  const mobs = new Map([
    ['m_a', { name: 'Test Mob', kind: 'mob', evade: { n: 1, f: false } }],
    ['m_b', { name: 'Brass Drone', kind: 'elite', evade: { n: 4, f: false } }],
  ]);
  const enc = encounter({
    entries: [
      { monsterId: 'm_a', count: 3 },
      { monsterId: 'm_b', count: 1 },
      { monsterId: 'm_gone', count: 2 },
    ],
  });
  const s = L.encounterSummary(enc, mobs, 1, 4);
  assert.equal(s.mobs, 4);
  assert.equal(s.attacksPerRound, 3 + 4);
  assert.deepEqual(s.evadeRange, [1, 4]);
  assert.deepEqual(s.missing, ['m_gone']);
});

test('L1-AC7 encounterSummary with no monster lookup lists every entry as missing', () => {
  const enc = encounter({ entries: [{ monsterId: 'm_a', count: 2 }, { count: 1 }] });
  const s = L.encounterSummary(enc, null, 1, 3);
  assert.equal(s.mobs, 0);
  assert.equal(s.attacksPerRound, 0);
  assert.equal(s.evadeRange, null);
  assert.equal(s.missing.length, 2);
  assert.ok(s.missing.includes('m_a'));
});

test('L1-AC7 encounterSummary on a non-object is an empty summary, and uses the encounter Floor when none is given', () => {
  const empty = L.encounterSummary(null, {}, 1, 4);
  assert.equal(empty.mobs, 0);
  assert.equal(empty.attacksPerRound, 0);
  assert.equal(empty.evadeRange, null);
  assert.deepEqual(empty.missing, []);

  const byId = { m_a: { name: 'Test Mob', kind: 'mob', evade: { n: 2, f: true } } };
  const s = L.encounterSummary(encounter({ floor: 3, entries: [{ monsterId: 'm_a', count: 1 }] }), byId, undefined, 4);
  assert.deepEqual(s.evadeRange, [5, 5]);
});

// ---------------------------------------------------------------- AC8: dice only from the injected rng

test('L1-AC8 rollBenefit gives null for an unknown item kind', () => {
  assert.equal(
    L.rollBenefit('potion', () => 0.5),
    null,
  );
  assert.equal(
    L.rollBenefit('constructor', () => 0.5),
    null,
  );
});

test('L1-AC8 rollBenefit and rollLoot never fall back to Math.random without an rng', () => {
  const real = Math.random;
  let calls = 0;
  Math.random = () => {
    calls++;
    return 0.5;
  };
  try {
    const table = { name: 'Pocket Change', entries: [{ text: 'A brass button', weight: 1 }] };
    for (const call of [() => L.rollBenefit('weapon'), () => L.rollLoot(table), () => L.rollLoot(table, 'dice')]) {
      let out;
      try {
        out = call();
      } catch {
        out = undefined;
      }
      assert.ok(out === undefined || out === null, `no result without an rng, got ${JSON.stringify(out)}`);
    }
  } finally {
    Math.random = real;
  }
  assert.equal(calls, 0);
});

// ---------------------------------------------------------------- AC9: share codes

test('L1-AC9 encode makes no code for an unknown kind or an invalid record', () => {
  assert.equal(L.encode('spell', monster()), null);
  assert.equal(L.encode('constructor', monster()), null);
  assert.equal(L.encode('monster', { name: '', kind: 'mob' }), null);
  assert.equal(L.encode('item', item({ tier: 'tin' })), null);
});

test('L1-AC9 encode never makes a code over 8 KiB', () => {
  const long = '€'.repeat(500);
  const big = monster({
    loot: long,
    special: Array.from({ length: 8 }, (_, i) => ({ name: `Odd Habit ${i}`, text: long })),
  });
  assert.equal(L.validateMonster(big).ok, true, 'the record itself is valid');
  const code = L.encode('monster', big);
  assert.ok(code === null || (typeof code === 'string' && code.length <= 8192), `code length ${code?.length}`);
});

// ---------------------------------------------------------------- itemCard (spec L "itemCard")

test('L1-itemCard benefits show their stat or skill with x, their text, and when they apply', () => {
  const card = L.itemCard(
    item({
      tier: 'legendary',
      benefits: [
        { kind: 'stat', stat: 'DEX', x: 2 },
        { kind: 'skill', skill: 'Lockpicking', x: -1, when: 'carried' },
        { kind: 'buff', text: 'Glows softly' },
        { kind: 'stat', stat: 'CHA', x: 1, text: 'at night' },
      ],
    }),
  );
  allStrings(card);
  assert.equal(card.tier, 'Legendary');
  assert.match(card.line2, /\+2 DEX/);
  assert.match(card.line2, /[-−]1 Lockpicking/);
  assert.match(card.line2, /carried/);
  assert.match(card.line2, /Glows softly/);
  assert.match(card.line2, /\+1 CHA/);
  assert.match(card.line2, /at night/);
});

test('L1-itemCard a benefit with only a kind shows the kind name from BENEFIT_TABLES', () => {
  const card = L.itemCard(item({ kind: 'accessory', benefits: [{ kind: 'recovery' }] }));
  allStrings(card);
  const recovery = L.BENEFIT_TABLES.accessory.find((b) => b.id === 'recovery');
  assert.ok(card.line2.includes(recovery.name), card.line2);
});

test('L1-itemCard a weapon shows its die, damage stat, type, range, uses and DR, and reminders', () => {
  const card = L.itemCard({
    name: 'Brass Cleaver',
    kind: 'weapon',
    tier: 'bronze',
    slot: 'held1',
    dr: 2,
    uses: 1,
    weapon: {
      skill: 'Blades',
      stat: 'STR',
      dmgStat: 'DEX',
      die: '1d8',
      type: 'Slashing',
      range: 'Melee',
      reminders: ['Keep it oiled'],
    },
  });
  allStrings(card);
  assert.equal(card.title, 'Brass Cleaver');
  for (const want of ['Blades', 'STR', '1d8', 'DEX', 'Slashing', 'Melee']) assert.ok(card.line2.includes(want), want);
  assert.match(card.line1, /DR 2/);
  assert.match(card.line1, /\b1 use\b/);
  assert.deepEqual(card.reminders, ['Keep it oiled']);

  const plain = L.itemCard({
    name: 'Tin Spoon',
    kind: 'weapon',
    tier: 'bronze',
    uses: 3,
    weapon: { stat: 'STR', die: '1d4' },
  });
  allStrings(plain);
  assert.ok(plain.line2.includes('1d4'), plain.line2);
  assert.ok(!/Range/.test(plain.line2), plain.line2);
  assert.match(plain.line1, /\b3 uses\b/);
});

test('L1-itemCard an invalid or non-object item still gives plain strings (a lenient preview)', () => {
  for (const junk of [null, 'Rust Lamp', [], 5]) allStrings(L.itemCard(junk));
  const draft = L.itemCard({ name: 'Odd Thing', kind: 'trinket', tier: 'tin', benefits: [{ kind: 'mystery' }] });
  allStrings(draft);
  assert.equal(draft.title, 'Odd Thing');
  assert.equal(draft.tier, '');
});
