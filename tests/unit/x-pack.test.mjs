// SPEC Workstream X, X2 ("The sample pack", AC1-AC5): src/library/pack.js (DCCPack), with its data in
// src/library/pack-data.json. Written from docs/SPEC.md "Workstream X" before the code. The pack's size will change
// as the lead drops in the real content: no exact count is asserted, only the spec's minimums (AC2, AC3), so the
// minimum-count tests fail until the real pack is in. Every record made in this file is invented.
// Readings (where the spec is open; each is in the X test report):
//   X2-R1  A pack key is a lowercase slug: `m-`, `i-`, `e-` or `l-` then [a-z0-9-] (e.g. `m-grout-crab`).
//   X2-R2  Encounter entries name a monster by `monsterKey` (or, if the builder keeps the record field, by
//          `monsterId` holding the monster's pack key); loot entries name an item by `itemKey` (or `itemId` holding
//          the key). AC1 says the value passes its validator "unchanged" while AC1 also says entries use
//          `monsterKey` / `itemKey`, which DCCLibrary refuses as unknown keys; so the validator check here renames
//          `monsterKey` -> `monsterId` and `itemKey` -> `itemId` (what the import fills in) and otherwise compares the
//          value unchanged. OPEN QUESTION for the lead.
//   X2-R3  `boxes` and `significant` sit on the pack item entry ({ key, value, boxes, significant? }), not in the
//          value (the item validator refuses unknown keys).
//   X2-R4  "Floors 1 and 2" is read from encounters (`floor` 1 and 2 both present). "One loot table per Floor" has
//          no floor field in a loot table record: a pack loot entry's `floor`, or "Floor 1" / "Floor 2" in its name,
//          counts. OPEN QUESTION for the lead.
//   X2-R5  "8 original spells": the distinct names of scrolls with a `use` plus the texts (or item names) of
//          `spell` benefits.
//   X2-R6  addTo's `skipped` counts every skipped record of any kind; the fake store pages its list (limit <= 100,
//          cursor) exactly as src/library/stores.js does, so addTo must read every page to find existing names.
// Run: node --test tests/unit/x-pack.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
// DCC_PACK_PATH / DCC_PACK_DATA point the suite at another copy (as DCC_KIT_PATH in kit.test.mjs)
const PACK_JS = process.env.DCC_PACK_PATH
  ? path.resolve(process.cwd(), process.env.DCC_PACK_PATH)
  : path.join(ROOT, 'src/library/pack.js');
const PACK_DATA = process.env.DCC_PACK_DATA
  ? path.resolve(process.cwd(), process.env.DCC_PACK_DATA)
  : path.join(ROOT, 'src/library/pack-data.json');
const L = require('../../src/library/library.js');
const Stores = require('../../src/library/stores.js');

let P0 = null,
  loadError = null;
try {
  P0 = require(PACK_JS);
} catch (e) {
  loadError = e;
}
const Pack = () => {
  if (loadError) throw new Error(`cannot load src/library/pack.js (DCCPack, SPEC X2-AC1): ${loadError.message}`);
  assert.ok(P0 && typeof P0 === 'object', 'src/library/pack.js must export the DCCPack object (module.exports)');
  return P0;
};
const clone = (o) => JSON.parse(JSON.stringify(o));

const BOX_IDS = [
  'adventurer',
  'assassin',
  'asshole',
  'boss',
  'blast',
  'looter',
  'longshot',
  'roughluck',
  'mechanic',
  'pet',
  'quest',
  'savage',
  'survivor',
];
const TIER_IDS = L.TIERS.map((t) => t.id);
const KINDS = { monsters: 'm', items: 'i', encounters: 'e', loot: 'l' };
const VALIDATE = {
  monsters: L.validateMonster,
  items: L.validateItem,
  encounters: L.validateEncounter,
  loot: L.validateLootTable,
};
const LISTS = Object.keys(KINDS);

/** X2-R2: the value as the import would store it, references still holding pack keys. */
function asRecord(list, value) {
  const v = clone(value);
  if (list === 'encounters' && Array.isArray(v.entries)) {
    v.entries = v.entries.map(({ monsterKey, ...e }) =>
      monsterKey === undefined ? e : { ...e, monsterId: monsterKey },
    );
  }
  if (list === 'loot' && Array.isArray(v.entries)) {
    v.entries = v.entries.map(({ itemKey, ...e }) => (itemKey === undefined ? e : { ...e, itemId: itemKey }));
  }
  return v;
}
const refOf = (e, a, b) => (e[a] !== undefined ? e[a] : e[b]);

// ================================================================ AC1 shape
test('X2-AC1 DCCPack loads under Node require with { version, monsters, items, encounters, loot, boxes }', () => {
  const p = Pack();
  for (const k of ['version', 'monsters', 'items', 'encounters', 'loot', 'boxes']) {
    assert.ok(Object.hasOwn(p, k), `DCCPack.${k}`);
  }
  assert.ok(
    (typeof p.version === 'string' && p.version !== '') || Number.isInteger(p.version),
    'version is a string or integer',
  );
  for (const list of LISTS) assert.ok(Array.isArray(p[list]), `DCCPack.${list} is a list`);
  assert.ok(p.boxes && typeof p.boxes === 'object', 'DCCPack.boxes is an object or list');
});

test('X2-AC1 pack.js is a plain script defining the global DCCPack (as the other library modules)', () => {
  const src = readFileSync(PACK_JS, 'utf8');
  assert.match(src, /\bDCCPack\b/, 'names the global DCCPack');
  assert.match(src, /module\.exports/, 'also exports under Node');
  assert.ok(existsSync(PACK_DATA), 'src/library/pack-data.json holds the data');
  JSON.parse(readFileSync(PACK_DATA, 'utf8'));
});

test('X2-AC1 every entry is { key, value } with a stable slug key (m-, i-, e-, l-), unique across the pack', () => {
  const p = Pack();
  const seen = new Set();
  for (const list of LISTS) {
    const re = new RegExp(`^${KINDS[list]}-[a-z0-9][a-z0-9-]*$`);
    for (const e of p[list]) {
      assert.ok(e && typeof e === 'object' && e.value && typeof e.value === 'object', `${list}: { key, value }`);
      assert.match(String(e.key), re, `${list} key ${e.key} (X2-R1)`);
      assert.ok(!seen.has(e.key), `key ${e.key} is unique across the pack`);
      seen.add(e.key);
    }
  }
});

test('X2-AC1 X2-AC5 every pack record passes its DCCLibrary validator unchanged', () => {
  const p = Pack();
  for (const list of LISTS) {
    for (const e of p[list]) {
      const rec = asRecord(list, e.value);
      const r = VALIDATE[list](rec);
      assert.equal(r.ok, true, `${list} ${e.key} must validate: ${String(JSON.stringify(r.errors)).slice(0, 300)}`);
      // unchanged: no top-level text or number the pack wrote is rewritten (trimming), and the value is stable
      const again = VALIDATE[list](clone(r.value));
      assert.deepEqual(again.value, r.value, `${list} ${e.key} is stable`);
      for (const [k, v] of Object.entries(rec)) {
        if (v === null || typeof v !== 'object') {
          assert.deepEqual(r.value[k], v, `${list} ${e.key}: field ${k} is kept as written`);
        }
      }
    }
  }
});

test('X2-AC1 encounters name pack monsters by key and loot entries name pack items by key', () => {
  const p = Pack();
  const mons = new Set(p.monsters.map((e) => e.key));
  const items = new Set(p.items.map((e) => e.key));
  for (const e of p.encounters) {
    assert.ok(e.value.entries.length > 0, `${e.key} has entries`);
    for (const x of e.value.entries) {
      const ref = refOf(x, 'monsterKey', 'monsterId');
      assert.ok(mons.has(ref), `${e.key} names a pack monster key (got ${ref})`);
    }
  }
  for (const t of p.loot) {
    for (const x of t.value.entries) {
      const ref = refOf(x, 'itemKey', 'itemId');
      if (ref !== undefined) assert.ok(items.has(ref), `${t.key} names a pack item key (got ${ref})`);
    }
  }
});

// ================================================================ AC2 content
test('X2-AC2 every monster and item has aiText; every monster also has a GM description', () => {
  const p = Pack();
  for (const e of p.monsters) {
    assert.ok(typeof e.value.aiText === 'string' && e.value.aiText.trim() !== '', `${e.key} aiText`);
    assert.ok(typeof e.value.description === 'string' && e.value.description.trim() !== '', `${e.key} description`);
  }
  for (const e of p.items) assert.ok(typeof e.value.aiText === 'string' && e.value.aiText.trim() !== '', `${e.key}`);
});

test('X2-AC2 at least 16 monsters: mobs, elites and bosses', () => {
  const p = Pack();
  assert.ok(p.monsters.length >= 16, `monsters: ${p.monsters.length} (at least 16)`);
  const kinds = new Set(p.monsters.map((e) => e.value.kind));
  for (const k of ['mob', 'elite', 'boss']) assert.ok(kinds.has(k), `a ${k} in the pack`);
});

test('X2-AC2 at least 8 encounters, across Floors 1 and 2 (X2-R4)', () => {
  const p = Pack();
  assert.ok(p.encounters.length >= 8, `encounters: ${p.encounters.length} (at least 8)`);
  const floors = new Set(p.encounters.map((e) => e.value.floor));
  assert.ok(floors.has(1) && floors.has(2), `encounter floors ${[...floors]}`);
});

test('X2-AC2 at least 60 items: gear, consumables, weapons, armour, scrolls and magic items', () => {
  const p = Pack();
  const items = p.items.map((e) => e.value);
  assert.ok(items.length >= 60, `items: ${items.length} (at least 60)`);
  const kinds = new Set(items.map((i) => i.kind));
  for (const k of ['gear', 'consumable', 'weapon', 'armour', 'scroll']) assert.ok(kinds.has(k), `a ${k} item`);
  assert.ok(
    items.some((i) => (i.benefits || []).length > 0),
    'magic items (with benefits)',
  );
});

test('X2-AC2 at least 8 original spells in scrolls and tomes (X2-R5)', () => {
  const items = Pack().items.map((e) => e.value);
  const spells = new Set();
  for (const i of items) {
    if (i.kind === 'scroll' && i.use) spells.add(i.name.toLowerCase());
    for (const b of i.benefits || []) if (b.kind === 'spell') spells.add(String(b.text || i.name).toLowerCase());
  }
  assert.ok(spells.size >= 8, `spells: ${spells.size} (at least 8): ${[...spells].join(', ')}`);
  assert.ok(
    items.some((i) => (i.benefits || []).some((b) => b.kind === 'spell')),
    'at least one tome (a spell benefit)',
  );
});

test('X2-AC2 original abilities (unique, buff or passive benefits) and skills (skill benefits naming a skill)', () => {
  const items = Pack().items.map((e) => e.value);
  const bs = items.flatMap((i) => i.benefits || []);
  assert.ok(
    bs.some((b) => ['unique', 'buff', 'passive'].includes(b.kind)),
    'an ability benefit',
  );
  assert.ok(
    bs.some((b) => b.kind === 'skill' && typeof b.skill === 'string' && b.skill.trim() !== ''),
    'a skill benefit with the skill name',
  );
});

test('X2-AC2 X2-R3 at least 6 items of significance, marked significant: true on the pack entry', () => {
  const p = Pack();
  const sig = p.items.filter((e) => e.significant === true);
  assert.ok(sig.length >= 6, `significant items: ${sig.length} (at least 6)`);
  for (const e of p.items) {
    assert.ok(e.significant === undefined || typeof e.significant === 'boolean', `${e.key} significant is a boolean`);
  }
});

test('X2-AC2 at least one loot table per Floor (X2-R4)', () => {
  const p = Pack();
  const floors = new Set();
  for (const t of p.loot) {
    if (Number.isInteger(t.floor)) floors.add(t.floor);
    for (const m of String(t.value.name).matchAll(/floor\s*(\d+)/gi)) floors.add(Number(m[1]));
  }
  assert.ok(floors.has(1) && floors.has(2), `loot floors ${[...floors]}`);
});

// ================================================================ AC3 boxes per item
test('X2-AC3 every pack item lists boxes: at least one known box type id', () => {
  for (const e of Pack().items) {
    assert.ok(Array.isArray(e.boxes) && e.boxes.length >= 1, `${e.key} boxes`);
    for (const b of e.boxes) assert.ok(BOX_IDS.includes(b), `${e.key} box ${b} is a box type id`);
    assert.equal(new Set(e.boxes).size, e.boxes.length, `${e.key} boxes has no repeats`);
  }
});

test('X2-AC3 every box type has at least 6 items that can come out of it at Bronze or Silver', () => {
  const items = Pack().items;
  const low = ['bronze', 'silver'];
  for (const id of BOX_IDS) {
    const n = items.filter((e) => (e.boxes || []).includes(id) && low.includes(e.value.tier)).length;
    assert.ok(n >= 6, `box ${id}: ${n} bronze or silver items (at least 6)`);
  }
  assert.ok(TIER_IDS.length === 6, 'six library tiers');
});

// ================================================================ AC4 addTo(store)
let idSeq = 0;
/** An in-memory store with the stores.js shape and results (validates with DCCLibrary, pages its list). */
function memStore(seed = {}) {
  const calls = [];
  const kind = (name, prefix, validate) => {
    const rows = [];
    const k = {
      rows,
      list: async (opts = {}) => {
        const limit = Math.min(Number.isInteger(opts.limit) ? opts.limit : 50, 100);
        const start = opts.cursor ? Number(opts.cursor) : 0;
        const page = rows.slice(start, start + limit);
        const next = start + limit < rows.length ? String(start + limit) : null;
        return { ok: true, value: { items: clone(page), cursor: next } };
      },
      get: async (id) => {
        const r = rows.find((x) => x.id === id);
        return r ? { ok: true, value: clone(r) } : { ok: false, code: 'not_found' };
      },
      create: async (value) => {
        calls.push(name);
        const v = validate(value);
        if (!v.ok) return { ok: false, code: 'invalid', errors: v.errors };
        const row = { id: `${prefix}${String(++idSeq).padStart(20, 'a')}`, version: 1, value: v.value, updated: '' };
        rows.push(row);
        return { ok: true, value: clone(row) };
      },
      update: async () => ({ ok: false, code: 'stale' }),
      remove: async () => ({ ok: false, code: 'not_found' }),
    };
    for (const v of seed[name] || []) {
      const r = validate(v);
      assert.ok(r.ok, `seed ${v.name}`);
      rows.push({ id: `${prefix}seed${String(++idSeq).padStart(16, 'a')}`, version: 1, value: r.value, updated: '' });
    }
    return k;
  };
  return {
    calls,
    monsters: kind('monsters', 'm_', L.validateMonster),
    items: kind('items', 'i_', L.validateItem),
    encounters: kind('encounters', 'e_', L.validateEncounter),
    loot: kind('loot', 'l_', L.validateLootTable),
  };
}
const counts = (p) => Object.fromEntries(LISTS.map((l) => [l, p[l].length]));
const total = (p) => LISTS.reduce((n, l) => n + p[l].length, 0);
const byName = (rows, name) => rows.find((r) => r.value.name.toLowerCase() === name.toLowerCase());

test('X2-AC4 addTo(store) on an empty store adds the whole pack and reports the counts', async () => {
  const p = Pack();
  const store = memStore();
  const out = await p.addTo(store);
  assert.deepEqual(out, { added: counts(p), skipped: 0 });
  for (const l of LISTS) assert.equal(store[l].rows.length, p[l].length, `${l} in the store`);
});

test('X2-AC4 monsters and items are added first, then encounters and loot', async () => {
  const store = memStore();
  await Pack().addTo(store);
  const firstLate = store.calls.findIndex((c) => c === 'encounters' || c === 'loot');
  const lastEarly = store.calls.map((c) => c === 'monsters' || c === 'items').lastIndexOf(true);
  assert.ok(firstLate === -1 || lastEarly < firstLate, `order of creates: ${store.calls.join(',').slice(0, 300)}`);
});

test('X2-AC4 encounter and loot references become the new store ids of the named records', async () => {
  const p = Pack();
  const store = memStore();
  await p.addTo(store);
  const keyName = (list) => Object.fromEntries(p[list].map((e) => [e.key, e.value.name]));
  const monName = keyName('monsters'),
    itemName = keyName('items');
  for (const e of p.encounters) {
    const row = byName(store.encounters.rows, e.value.name);
    assert.ok(row, `encounter ${e.value.name} stored`);
    e.value.entries.forEach((x, i) => {
      const want = byName(store.monsters.rows, monName[refOf(x, 'monsterKey', 'monsterId')]);
      assert.equal(row.value.entries[i].monsterId, want.id, `${e.key} entry ${i} -> store id`);
      assert.equal(row.value.entries[i].count, x.count ?? 1);
    });
  }
  for (const t of p.loot) {
    const row = byName(store.loot.rows, t.value.name);
    assert.ok(row, `loot ${t.value.name} stored`);
    t.value.entries.forEach((x, i) => {
      const ref = refOf(x, 'itemKey', 'itemId');
      if (ref === undefined) assert.equal(row.value.entries[i].itemId, undefined);
      else assert.equal(row.value.entries[i].itemId, byName(store.items.rows, itemName[ref]).id, `${t.key} entry ${i}`);
    });
  }
});

test('X2-AC4 stored records are the pack records (aiText included)', async () => {
  const p = Pack();
  const store = memStore();
  await p.addTo(store);
  for (const list of ['monsters', 'items']) {
    for (const e of p[list]) {
      const row = byName(store[list].rows, e.value.name);
      assert.ok(row, `${e.key} stored`);
      assert.deepEqual(row.value, VALIDATE[list](clone(e.value)).value, `${e.key} stored as validated`);
    }
  }
});

test('X2-AC4 a record whose kind and name (any case) is already in the store is skipped; references use its id', async () => {
  const p = Pack();
  const mon = p.monsters.find((m) =>
    p.encounters.some((e) => e.value.entries.some((x) => refOf(x, 'monsterKey', 'monsterId') === m.key)),
  );
  assert.ok(mon, 'a pack monster used by an encounter');
  const mine = { name: mon.value.name.toUpperCase(), kind: 'mob', description: 'My own version.' };
  const item = p.items[0];
  const store = memStore({
    monsters: [mine],
    items: [{ name: ` ${item.value.name.toLowerCase()} `, kind: 'gear', tier: 'bronze' }],
  });
  const existing = store.monsters.rows[0].id;
  const out = await p.addTo(store);
  assert.equal(out.skipped, 2, 'the monster and the item are skipped');
  assert.equal(out.added.monsters, p.monsters.length - 1);
  assert.equal(out.added.items, p.items.length - 1);
  assert.equal(
    store.monsters.rows.filter((r) => r.value.name.toLowerCase() === mon.value.name.toLowerCase()).length,
    1,
  );
  assert.equal(store.monsters.rows[0].value.description, 'My own version.', 'the GM record is untouched');
  const uses = p.encounters.filter((e) => e.value.entries.some((x) => refOf(x, 'monsterKey', 'monsterId') === mon.key));
  for (const e of uses) {
    const row = byName(store.encounters.rows, e.value.name);
    e.value.entries.forEach((x, i) => {
      if (refOf(x, 'monsterKey', 'monsterId') === mon.key) assert.equal(row.value.entries[i].monsterId, existing);
    });
  }
});

test('X2-AC4 the same name in another kind is not a clash', async () => {
  const p = Pack();
  const store = memStore({ items: [{ name: p.monsters[0].value.name, kind: 'gear', tier: 'bronze' }] });
  const out = await p.addTo(store);
  assert.equal(out.added.monsters, p.monsters.length);
});

test('X2-AC4 calling addTo twice adds nothing the second time', async () => {
  const p = Pack();
  const store = memStore();
  await p.addTo(store);
  const second = await p.addTo(store);
  assert.deepEqual(second, { added: { monsters: 0, items: 0, encounters: 0, loot: 0 }, skipped: total(p) });
  for (const l of LISTS) assert.equal(store[l].rows.length, p[l].length, `${l} unchanged`);
});

test('X2-AC4 addTo works with the real stores.js localStore over an in-memory localStorage', async () => {
  const p = Pack();
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const store = Stores.localStore(storage);
  const out = await p.addTo(store);
  assert.deepEqual(out.added, counts(p));
  const again = await p.addTo(store);
  assert.equal(again.skipped, total(p));
  assert.deepEqual(again.added, { monsters: 0, items: 0, encounters: 0, loot: 0 });
});

test('X2-AC4 addTo returns a Promise', () => {
  const r = Pack().addTo(memStore());
  assert.ok(r && typeof r.then === 'function', 'a Promise');
  return r;
});

// ================================================================ AC5 content check
test('X2-AC5 the pack passes the content check (scripts/check-content.mjs)', () => {
  assert.ok(existsSync(PACK_DATA), 'src/library/pack-data.json exists');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-content.mjs'), PACK_DATA, PACK_JS], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `content check: ${(r.stdout + r.stderr).slice(0, 800)}`);
});

test('X2-AC5 the pack never holds the refused word for a drink (it says tonic, draught, flask, vial)', () => {
  // the word is spelled out by its letters so this file never holds it
  const refused = new RegExp(['p', 'o', 't', 'i', 'o', 'n'].join(''), 'i');
  assert.equal(refused.test(readFileSync(PACK_DATA, 'utf8')), false, 'pack-data.json');
  assert.equal(refused.test(readFileSync(PACK_JS, 'utf8')), false, 'pack.js');
});
