// SPEC Workstream X, X3 ("Loot boxes", AC1-AC4): src/library/lootbox.js (DCCLootBox). Written from docs/SPEC.md
// "Workstream X" before the code. Dice come only from an injected rng (seeded mulberry32), so every run is the same.
// Custom packs are built as { ...DCCPack, items: [...] } so the pack's word lists, quips and generic lines (whose
// field names the spec does not give) come from the real pack. Every item made here is invented.
// Readings (where the spec is open; each is in the X test report):
//   X3-R1  The order of the rng calls is not pinned, so counts and gold are checked over many seeds: every result is
//          in range and every value the dice can give shows up.
//   X3-R2  The enchanted item counts as one of the box's items (the item count includes it). It is the one item whose
//          name is not a pack item name; its tier is the tier the box draws at (Boss: one higher).
//   X3-R3  The result's `type` and `tier` echo the request (a Boss box reports the tier asked for).
//   X3-R4  A Boss box's gold: the spec says it "draws as if one tier higher"; whether gold follows is open, so gold is
//          accepted from either tier's range. OPEN QUESTION for the lead.
//   X3-R5  When the box type has some eligible items but too few, all of them are used before `adventurer` fills in.
//   X3-R6  `TIERS` may be the tier ids or the library's tier objects; compared by id.
// Run: node --test tests/unit/x-lootbox.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const L = require('../../src/library/library.js');
const BOX_PATH = process.env.DCC_LOOTBOX_PATH
  ? path.resolve(process.cwd(), process.env.DCC_LOOTBOX_PATH)
  : '../../src/library/lootbox.js';
const PACK_PATH = process.env.DCC_PACK_PATH
  ? path.resolve(process.cwd(), process.env.DCC_PACK_PATH)
  : '../../src/library/pack.js';

const tryLoad = (p) => {
  try {
    return { mod: require(p), error: null };
  } catch (e) {
    return { mod: null, error: e };
  }
};
const box = tryLoad(BOX_PATH);
const pack = tryLoad(PACK_PATH);
const B = () => {
  if (box.error) throw new Error(`cannot load src/library/lootbox.js (DCCLootBox, SPEC X3): ${box.error.message}`);
  assert.ok(box.mod && typeof box.mod.open === 'function', 'DCCLootBox.open must be a function');
  return box.mod;
};
const PACK = () => {
  if (pack.error) throw new Error(`cannot load src/library/pack.js (DCCPack, SPEC X2): ${pack.error.message}`);
  return pack.mod;
};
const clone = (o) => JSON.parse(JSON.stringify(o));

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
const SEEDS = Array.from({ length: 300 }, (_, i) => 1000 + i * 7919);

const TYPES = [
  ['adventurer', 'Adventurer'],
  ['assassin', "Assassin's"],
  ['asshole', 'Asshole'],
  ['boss', 'Boss'],
  ['blast', 'Demolition'],
  ['looter', 'Looter'],
  ['longshot', 'Long Shot'],
  ['roughluck', 'Rough Luck'],
  ['mechanic', "Mechanic's"],
  ['pet', 'Pet'],
  ['quest', 'Quest'],
  ['savage', 'Savage'],
  ['survivor', "Survivor's"],
];
const TYPE_IDS = TYPES.map((t) => t[0]);
const TIER_IDS = L.TIERS.map((t) => t.id);
const rank = (t) => TIER_IDS.indexOf(t);
const up = (t) => TIER_IDS[Math.min(rank(t) + 1, TIER_IDS.length - 1)];
const GOLD = {
  bronze: { min: 1, max: 10, step: 1 },
  silver: { min: 100, max: 1000, step: 100 },
  gold: { min: 1000, max: 6000, step: 1000 },
  platinum: { min: 2000, max: 12000, step: 1000 },
  legendary: { min: 10000, max: 100000, step: 10000 },
  celestial: { min: 0, max: 0, step: 1 },
};
const COUNTS = {
  bronze: [2, 3, 4],
  silver: [2, 3, 4],
  gold: [3, 4],
  platinum: [3, 4],
  legendary: [3],
  celestial: [3],
};
const goldOk = (tier, g) => {
  const r = GOLD[tier];
  return Number.isInteger(g) && g >= r.min && g <= r.max && g % r.step === 0;
};

const open = (type, tier, seed, p, floor = 1) =>
  p === undefined
    ? B().open({ type, tier, floor }, mulberry32(seed))
    : B().open({ type, tier, floor }, mulberry32(seed), p);

/** The pack entry for an item name (null for the enchanted item). */
const entryFor = (p, name) => p.items.find((e) => e.value.name === name) || null;
const split = (res, p) => {
  const plain = [],
    made = [];
  for (const it of res.items) (entryFor(p, it.name) ? plain : made).push(it);
  return { plain, made };
};

// ================================================================ AC1 TYPES and TIERS
test('X3-AC1 DCCLootBox.TYPES lists the 13 box types in order, with our labels and what earns each', () => {
  const t = B().TYPES;
  assert.ok(Array.isArray(t), 'TYPES is a list');
  assert.deepEqual(
    t.map((x) => [x.id, x.label]),
    TYPES,
  );
  for (const x of t) {
    assert.ok(typeof x.for === 'string' && x.for.trim().length > 0, `${x.id}: "for" says what earns it`);
  }
});

test('X3-AC1 X3-R6 DCCLootBox.TIERS are the library tier ids', () => {
  const t = B().TIERS;
  assert.ok(Array.isArray(t), 'TIERS is a list');
  assert.deepEqual(
    t.map((x) => (typeof x === 'string' ? x : x.id)),
    TIER_IDS,
  );
});

// ================================================================ AC2 open: shape, determinism, gold, quip
test('X3-AC2 open returns { type, tier, quip, gold, items } (X3-R3 type and tier echo the request)', () => {
  const r = open('adventurer', 'silver', 1);
  assert.ok(r && typeof r === 'object', 'a result');
  assert.deepEqual(Object.keys(r).sort(), ['gold', 'items', 'quip', 'tier', 'type']);
  assert.equal(r.type, 'adventurer');
  assert.equal(r.tier, 'silver');
  assert.ok(Array.isArray(r.items));
});

test('X3-AC2 open is deterministic for a given rng; another seed can differ', () => {
  for (const type of TYPE_IDS) {
    for (const tier of TIER_IDS) {
      assert.deepEqual(open(type, tier, 42), open(type, tier, 42), `${type} ${tier}`);
    }
  }
  const seen = new Set(SEEDS.slice(0, 40).map((s) => JSON.stringify(open('adventurer', 'gold', s))));
  assert.ok(seen.size > 1, 'different seeds give different boxes');
});

test('X3-AC2 the pack defaults to DCCPack', () => {
  assert.deepEqual(open('looter', 'gold', 7), open('looter', 'gold', 7, PACK()));
});

test('X3-AC2 quip: an opening line for every box type (text, not empty)', () => {
  const quips = new Set();
  for (const type of TYPE_IDS) {
    const r = open(type, 'bronze', 3);
    assert.ok(typeof r.quip === 'string' && r.quip.trim() !== '' && r.quip.length <= 500, `${type} quip`);
    quips.add(r.quip);
  }
  assert.ok(quips.size > 1, 'the quips are not all the same line');
});

for (const tier of TIER_IDS) {
  test(`X3-AC2 X3-R1 gold for a ${tier} box is ${tier === 'celestial' ? '0' : 'in its dice range'}`, () => {
    const seen = new Set();
    for (const s of SEEDS) {
      const g = open('adventurer', tier, s).gold;
      assert.ok(goldOk(tier, g), `${tier} gold ${g}`);
      seen.add(g);
    }
    const r = GOLD[tier];
    if (tier === 'platinum') {
      for (let n = 2; n <= 12; n++) assert.ok(seen.has(n * 1000), `2d6 x 1,000 shows ${n * 1000}`);
    } else {
      for (let g = r.min; g <= r.max; g += r.step) assert.ok(seen.has(g), `${tier} gold ${g} shows up`);
    }
  });
}

test('X3-AC2 platinum gold is 2d6 (7,000 most often, 2,000 and 12,000 rarest)', () => {
  const n = {};
  for (let s = 0; s < 3000; s++) {
    const g = open('adventurer', 'platinum', s).gold;
    n[g] = (n[g] || 0) + 1;
  }
  assert.ok(n[7000] > n[2000] * 3 && n[7000] > n[12000] * 3, JSON.stringify(n));
});

test('X3-AC2 items are valid item records, each with aiText', () => {
  for (const type of TYPE_IDS) {
    for (const tier of TIER_IDS) {
      for (const s of SEEDS.slice(0, 15)) {
        for (const it of open(type, tier, s).items) {
          const v = L.validateItem(clone(it));
          assert.equal(v.ok, true, `${type} ${tier} ${it.name}: ${String(JSON.stringify(v.errors)).slice(0, 200)}`);
          assert.deepEqual(v.value, it, `${it.name} is a normalised record`);
          assert.ok(typeof it.aiText === 'string' && it.aiText.trim() !== '', `${it.name} aiText`);
        }
      }
    }
  }
});

// ================================================================ AC3 counts, pool, enchanted, boss, significance
for (const tier of TIER_IDS) {
  test(`X3-AC3 X3-R1 a ${tier} box holds ${COUNTS[tier].join(' or ')} items, with no repeats`, () => {
    const seen = new Set();
    for (const type of TYPE_IDS.filter((t) => t !== 'boss')) {
      for (const s of SEEDS.slice(0, 60)) {
        const r = open(type, tier, s);
        assert.ok(COUNTS[tier].includes(r.items.length), `${type} ${tier}: ${r.items.length} items`);
        const names = r.items.map((i) => i.name);
        assert.equal(new Set(names).size, names.length, `${type} ${tier} no repeats: ${names.join(', ')}`);
        seen.add(r.items.length);
      }
    }
    for (const n of COUNTS[tier]) assert.ok(seen.has(n), `${tier}: ${n} items shows up`);
  });
}

test('X3-AC3 pack items come from the box type (or adventurer) at or below the box tier', () => {
  const p = PACK();
  for (const type of TYPE_IDS) {
    for (const tier of TIER_IDS) {
      const at = type === 'boss' ? up(tier) : tier;
      for (const s of SEEDS.slice(0, 25)) {
        for (const it of split(open(type, tier, s), p).plain) {
          const e = entryFor(p, it.name);
          assert.ok(rank(e.value.tier) <= rank(at), `${type} ${tier}: ${it.name} (${e.value.tier}) above ${at}`);
          assert.ok(e.boxes.includes(type) || e.boxes.includes('adventurer'), `${type}: ${it.name} boxes ${e.boxes}`);
        }
      }
    }
  }
});

test('X3-AC3 a Bronze box has no enchanted item (every item is a pack item)', () => {
  const p = PACK();
  for (const type of TYPE_IDS.filter((t) => t !== 'boss')) {
    for (const s of SEEDS.slice(0, 40)) assert.deepEqual(split(open(type, 'bronze', s), p).made, [], `${type}`);
  }
});

test('X3-AC3 X3-R2 from Silver up one item is enchanted: "The [base] of the [maker]", tier benefits, aiText', () => {
  const p = PACK();
  const names = new Set();
  for (const tier of TIER_IDS.slice(1)) {
    for (const type of TYPE_IDS) {
      const at = type === 'boss' ? up(tier) : tier;
      for (const s of SEEDS.slice(0, 20)) {
        const { made } = split(open(type, tier, s), p);
        assert.equal(made.length, 1, `${type} ${tier}: one enchanted item, got ${made.map((m) => m.name)}`);
        const it = made[0];
        assert.match(it.name, /^The \S.* of the \S.*$/, `${it.name}`);
        assert.equal(it.tier, at, `${it.name} tier`);
        assert.equal(it.benefits.length, L.benefitCount(at), `${it.name}: ${at} allows ${L.benefitCount(at)}`);
        const kinds = L.BENEFIT_TABLES[it.kind].map((b) => b.id);
        for (const b of it.benefits)
          assert.ok(kinds.includes(b.kind), `${it.name}: ${b.kind} is on the ${it.kind} table`);
        assert.ok(typeof it.aiText === 'string' && it.aiText.trim() !== '', `${it.name} aiText`);
        names.add(it.name);
      }
    }
  }
  assert.ok(names.size > 5, `enchanted names vary: ${[...names].slice(0, 8).join('; ')}`);
});

test('X3-AC3 a Boss box draws one tier higher: a Bronze Boss box has a Silver enchanted item', () => {
  const p = PACK();
  for (const s of SEEDS.slice(0, 40)) {
    const r = open('boss', 'bronze', s);
    const { made } = split(r, p);
    assert.equal(made.length, 1, 'one enchanted item (as Silver)');
    assert.equal(made[0].tier, 'silver');
    assert.equal(made[0].benefits.length, 1);
    assert.ok(COUNTS.silver.includes(r.items.length));
    assert.ok(goldOk('bronze', r.gold) || goldOk('silver', r.gold), `X3-R4 boss gold ${r.gold}`);
  }
});

test('X3-AC3 a Boss box at Gold draws as Platinum, and at Celestial stays Celestial', () => {
  const p = PACK();
  for (const s of SEEDS.slice(0, 30)) {
    const g = open('boss', 'gold', s);
    assert.ok(COUNTS.platinum.includes(g.items.length));
    assert.equal(split(g, p).made[0].benefits.length, 3, 'platinum: 3 benefits');
    assert.ok(goldOk('gold', g.gold) || goldOk('platinum', g.gold), `X3-R4 boss gold ${g.gold}`);
    const c = open('boss', 'celestial', s);
    assert.equal(c.items.length, 3);
    assert.equal(split(c, p).made[0].benefits.length, 5, 'celestial: 5 benefits');
    assert.equal(c.gold, 0);
  }
});

test('X3-AC3 items of significance never come from a Bronze or Silver box other than Boss or Quest', () => {
  const p = PACK();
  for (const type of TYPE_IDS.filter((t) => t !== 'boss' && t !== 'quest')) {
    for (const tier of ['bronze', 'silver']) {
      for (const s of SEEDS.slice(0, 40)) {
        for (const it of split(open(type, tier, s), p).plain) {
          assert.notEqual(entryFor(p, it.name).significant, true, `${type} ${tier}: ${it.name} is significant`);
        }
      }
    }
  }
});

// ---------------------------------------------------------------- custom packs
const item = (name, tier, boxes, extra = {}) => ({
  key: `i-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  value: { v: 1, name, kind: 'gear', tier, aiText: `${name}: the system shrugs.` },
  boxes,
  ...extra,
});
const fillers = (n, tier = 'bronze') =>
  Array.from({ length: n }, (_, i) => item(`Spare Cog ${i + 1}`, tier, ['adventurer']));
const withItems = (items) => ({ ...PACK(), items });

test('X3-AC3 X3-R5 a type with too few items is topped up from adventurer', () => {
  const p = withItems([item('Pet Brush', 'bronze', ['pet']), ...fillers(8)]);
  let four = 0;
  for (const s of SEEDS) {
    const r = open('pet', 'bronze', s, p);
    const names = r.items.map((i) => i.name);
    assert.ok(names.includes('Pet Brush'), `the one pet item is used first: ${names}`);
    for (const n of names) assert.ok(n === 'Pet Brush' || n.startsWith('Spare Cog'), `${n} from pet or adventurer`);
    assert.equal(new Set(names).size, names.length);
    if (names.length === 4) four++;
  }
  assert.ok(four > 0, 'a box of 4 shows up (1 pet item + 3 from adventurer)');
});

test('X3-AC3 an item above the box tier never comes out', () => {
  const p = withItems([item('Gilded Leash', 'gold', ['pet']), item('Pet Brush', 'bronze', ['pet']), ...fillers(8)]);
  for (const s of SEEDS.slice(0, 100)) {
    for (const it of open('pet', 'silver', s, p).items) assert.notEqual(it.name, 'Gilded Leash');
  }
  assert.ok(
    SEEDS.slice(0, 100).some((s) => open('pet', 'gold', s, p).items.some((i) => i.name === 'Gilded Leash')),
    'it can come out of a Gold box',
  );
});

test('X3-AC3 items of significance: never below Gold in other boxes; from Gold up, or Boss and Quest at any tier', () => {
  const sig = (name, boxes, tier = 'bronze') => item(name, tier, boxes, { significant: true });
  const p = withItems([
    sig('Crown of Grout', ['adventurer', 'quest', 'boss', 'looter']),
    sig('Floor Key', ['adventurer', 'quest', 'boss', 'looter']),
    ...fillers(8),
    item('Lockpick Roll', 'bronze', ['looter']),
  ]);
  const isSig = (n) => n === 'Crown of Grout' || n === 'Floor Key';
  for (const type of ['adventurer', 'looter']) {
    for (const tier of ['bronze', 'silver']) {
      for (const s of SEEDS) {
        for (const it of open(type, tier, s, p).items) assert.ok(!isSig(it.name), `${type} ${tier}: ${it.name}`);
      }
    }
  }
  for (const [type, tier] of [
    ['quest', 'bronze'],
    ['boss', 'bronze'],
    ['adventurer', 'gold'],
    ['looter', 'platinum'],
  ]) {
    assert.ok(
      SEEDS.some((s) => open(type, tier, s, p).items.some((i) => isSig(i.name))),
      `a significant item can come out of a ${tier} ${type} box`,
    );
  }
});

// ================================================================ AC4 unknown type or tier
test('X3-AC4 an unknown type or tier returns null', () => {
  const rng = mulberry32(5);
  for (const req of [
    { type: 'treasure', tier: 'bronze', floor: 1 },
    { type: 'Adventurer', tier: 'bronze', floor: 1 },
    { type: '', tier: 'bronze', floor: 1 },
    { type: 'adventurer', tier: 'copper', floor: 1 },
    { type: 'adventurer', tier: 'Bronze', floor: 1 },
    { type: 'adventurer', floor: 1 },
    { tier: 'bronze', floor: 1 },
    { type: 'constructor', tier: 'bronze', floor: 1 },
    { type: '__proto__', tier: 'gold', floor: 1 },
  ]) {
    assert.equal(B().open(req, rng), null, JSON.stringify(req));
  }
});
