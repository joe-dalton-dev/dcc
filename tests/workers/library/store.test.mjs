// SPEC "Workstream L", L1-AC11 (and the store half of AC12): libraryStore(db, owner) from src/library/store.js,
// against a local D1 with migrations/ applied (tests/workers/library/setup.mjs), in the Workers runtime.
// Result shapes (the lead's reading of the spec, given to the builder too):
//   get, create, update -> { ok: true, value: { id, version, value: <record>, updated } }
//   list                -> { ok: true, value: { items: [<same shape>...], cursor: string | null } }
//   remove              -> { ok: true }
//   failures            -> { ok: false, code } with code invalid (+ errors), not_found, stale or limit.
// Every test uses its own owner (gm-<uuid>@example.test), so tests never see each other's rows. Rows to reach a
// per-owner cap are put in directly with one SQL statement. Records are invented ("Test Mob", "Rust Lamp").
// Every test name starts with its requirement id. Run: npx vitest run --project library
import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';
import { libraryStore } from '../../../src/library/store.js';

const DB = env.DB;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const newOwner = () => `gm-${crypto.randomUUID()}@example.test`;
const store = (owner = newOwner()) => libraryStore(DB, owner);
const first = (q, ...args) =>
  DB.prepare(q)
    .bind(...args)
    .first();

const monster = (over = {}) => ({
  v: 1,
  name: 'Test Mob',
  kind: 'elite',
  size: 5,
  level: 3,
  hb: { slots: 6, each: 2 },
  evade: { n: 12, f: true },
  resist: ['Fire'],
  attacks: [
    {
      name: 'Gear Bite',
      hit: { n: 4, f: true },
      dmg: '1d6+2',
      dmgF: true,
      type: 'Piercing',
      shape: 'single',
      range: '5 ft',
      splash: false,
      debuff: '',
    },
  ],
  ...over,
});
const item = (over = {}) => ({ v: 1, name: 'Rust Lamp', kind: 'gear', tier: 'silver', ...over });
const encounter = (over = {}) => ({
  v: 1,
  name: 'Gate Ambush',
  floor: 2,
  threat: 'weak',
  status: 'ready',
  entries: [{ monsterId: `m_${'a'.repeat(20)}`, count: 2 }],
  partyId: 'party-test-1',
  ...over,
});
const loot = (over = {}) => ({
  v: 1,
  name: 'Rust Drops',
  tier: '',
  entries: [{ text: 'A bent spoon', weight: 3 }],
  ...over,
});

// One row per store: its table, id prefix, a valid record, a bad one, the cap, and the columns besides the common ones.
const KINDS = [
  {
    key: 'monsters',
    table: 'monsters',
    prefix: 'm',
    make: monster,
    rename: (name) => monster({ name }),
    bad: () => monster({ kind: 'dragon' }),
    cap: 500,
    extra: { kind: "'mob'", level: '1' },
    minimal: { name: 'Brass Drone', kind: 'mob' },
  },
  {
    key: 'items',
    table: 'items',
    prefix: 'i',
    make: item,
    rename: (name) => item({ name }),
    bad: () => item({ tier: 'iron' }),
    cap: 1000,
    extra: { kind: "'gear'", tier: "'bronze'" },
    minimal: { name: 'Rust Lamp', kind: 'gear', tier: 'bronze' },
  },
  {
    key: 'encounters',
    table: 'encounters',
    prefix: 'e',
    make: encounter,
    rename: (name) => encounter({ name }),
    bad: () => encounter({ floor: 0 }),
    cap: 200,
    extra: { party_id: 'NULL', threat: "'weak'", status: "'ready'" },
    minimal: { name: 'Quiet Hall', floor: 1, threat: 'weak' },
  },
  {
    key: 'loot',
    table: 'loot_tables',
    prefix: 'l',
    make: loot,
    rename: (name) => loot({ name }),
    bad: () => loot({ entries: [{ text: 'Cog', weight: 0 }] }),
    cap: 100,
    extra: { tier: "''" },
    minimal: { name: 'Empty Pocket' },
  },
];

/** A successful get, create or update: returns { id, version, value, updated }. */
function okRecord(r, what = 'call') {
  expect(r && r.ok, `${what}: ${JSON.stringify(r).slice(0, 400)}`).toBe(true);
  expect(typeof r.value.id).toBe('string');
  expect(Number.isInteger(r.value.version)).toBe(true);
  expect(r.value.value && typeof r.value.value).toBe('object');
  expect(r.value).toHaveProperty('updated');
  return r.value;
}

/** A successful list: returns { items, cursor }. */
function okList(r) {
  expect(r && r.ok, JSON.stringify(r).slice(0, 400)).toBe(true);
  expect(Array.isArray(r.value.items)).toBe(true);
  expect(r.value.cursor === null || typeof r.value.cursor === 'string').toBe(true);
  for (const it of r.value.items) {
    expect(typeof it.id).toBe('string');
    expect(Number.isInteger(it.version)).toBe(true);
    expect(it.value && typeof it.value).toBe('object');
    expect(it).toHaveProperty('updated');
  }
  return r.value;
}

const failed = (r, code) => {
  expect(r && r.ok, JSON.stringify(r).slice(0, 400)).toBe(false);
  expect(r.code).toBe(code);
};

const countRows = async (table, owner) => (await first(`SELECT COUNT(*) AS n FROM ${table} WHERE owner = ?`, owner)).n;

/** Puts `n` valid rows for `owner` straight into the table with one statement. */
async function fill(k, owner, n) {
  const info = (await DB.prepare(`PRAGMA table_info(${k.table})`).all()).results;
  const typeOf = (c) => String(info.find((x) => x.name === c)?.type || '').toUpperCase();
  const stamp = (c) =>
    typeOf(c).includes('INT') ? '(1000000 + i)' : "printf('2020-01-01T00:00:%02d.%03dZ', i / 1000, i % 1000)";
  const extraCols = Object.keys(k.extra);
  const sql =
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) ` +
    `INSERT INTO ${k.table} (id, owner, name, ${extraCols.join(', ')}, data, version, created_at, updated_at) ` +
    `SELECT ?2 || i, ?3, 'Filler ' || i, ${extraCols.map((c) => k.extra[c]).join(', ')}, ?4, 1, ${stamp('created_at')}, ${stamp('updated_at')} FROM n`;
  await DB.prepare(sql)
    .bind(n, `${k.prefix}_fill_${crypto.randomUUID().slice(0, 8)}_`, owner, JSON.stringify({ v: 1, ...k.minimal }))
    .run();
  expect(await countRows(k.table, owner)).toBe(n);
}

describe('L1-AC11 owner', () => {
  test('L1-AC11 a missing, empty, non-string or over-long owner throws Error("owner")', async () => {
    for (const bad of [undefined, null, '', 5, {}, 'x'.repeat(255)]) {
      await expect(
        (async () => {
          const s = libraryStore(DB, bad);
          return s.monsters.list({});
        })(),
        `owner ${JSON.stringify(bad)?.slice(0, 20)}`,
      ).rejects.toThrow('owner');
    }
  });

  test('L1-AC11 an owner of 254 characters is accepted', async () => {
    const s = libraryStore(DB, `gm-${'x'.repeat(240)}@example.test`.slice(0, 254));
    okRecord(await s.monsters.create(monster()), 'create');
  });

  test('L1-AC11 the store has monsters, items, encounters and loot, each with list, get, create, update and remove', () => {
    const s = store();
    for (const k of ['monsters', 'items', 'encounters', 'loot'])
      for (const f of ['list', 'get', 'create', 'update', 'remove'])
        expect(typeof s[k][f], `${k}.${f}`).toBe('function');
  });
});

for (const k of KINDS) {
  describe(`L1-AC11 ${k.key}`, () => {
    test(`L1-AC11 ${k.key}: create returns version 1 and a store-made id ${k.prefix}_ plus 20 base32 characters`, async () => {
      const s = store();
      const re = new RegExp(`^${k.prefix}_[a-z2-7]{20}$`);
      const ids = new Set();
      for (let i = 0; i < 5; i++) {
        const c = okRecord(await s[k.key].create(k.rename(`Test Record ${i}`)), 'create');
        expect(c.id).toMatch(re);
        expect(c.version).toBe(1);
        expect(c.value.name).toBe(`Test Record ${i}`);
        ids.add(c.id);
      }
      expect(ids.size).toBe(5);
    });

    test(`L1-AC11 ${k.key}: get returns what create stored, and the row carries the owner`, async () => {
      const owner = newOwner();
      const s = store(owner);
      const c = okRecord(await s[k.key].create(k.make()), 'create');
      const g = okRecord(await s[k.key].get(c.id), 'get');
      expect(g.id).toBe(c.id);
      expect(g.version).toBe(1);
      expect(g.value).toMatchObject(k.make());
      expect(g.value).toEqual(c.value);
      const row = await first(`SELECT * FROM ${k.table} WHERE id = ?`, c.id);
      expect(row.owner).toBe(owner);
      expect(row.name).toBe(k.make().name);
      expect(row.version).toBe(1);
      expect(JSON.parse(row.data).name).toBe(k.make().name);
      expect('owner' in JSON.parse(row.data)).toBe(false);
    });

    test(`L1-AC11 ${k.key}: the minimal record is stored with its defaults filled`, async () => {
      const s = store();
      const c = okRecord(await s[k.key].create(k.minimal), 'create');
      expect(c.value).toMatchObject(k.minimal);
      expect(okRecord(await s[k.key].get(c.id)).value).toEqual(c.value);
    });

    test(`L1-AC11 ${k.key}: an invalid record is refused before any write`, async () => {
      const owner = newOwner();
      const s = store(owner);
      const r = await s[k.key].create(k.bad());
      failed(r, 'invalid');
      expect(Array.isArray(r.errors) && r.errors.length > 0, 'invalid carries errors').toBe(true);
      for (const bad of [null, 'Test Mob', [], { ...k.make(), extra: 1 }])
        failed(await s[k.key].create(bad), 'invalid');
      expect(await countRows(k.table, owner)).toBe(0);
      const c = okRecord(await s[k.key].create(k.make()));
      const u = await s[k.key].update(c.id, k.bad(), 1);
      failed(u, 'invalid');
      const g = okRecord(await s[k.key].get(c.id));
      expect(g.version).toBe(1);
      expect(g.value).toEqual(c.value);
    });

    test(`L1-AC11 ${k.key}: a client id is never used`, async () => {
      const s = store();
      const r = await s[k.key].create({ ...k.make(), id: `${k.prefix}_${'z'.repeat(20)}` });
      if (r.ok) expect(r.value.id).not.toBe(`${k.prefix}_${'z'.repeat(20)}`);
      else expect(r.code).toBe('invalid');
    });

    test(`L1-AC11 ${k.key}: update with the right version stores the record as version + 1`, async () => {
      const s = store();
      const c = okRecord(await s[k.key].create(k.make()));
      const u = okRecord(await s[k.key].update(c.id, k.rename('Renamed Thing'), 1), 'update');
      expect(u.id).toBe(c.id);
      expect(u.version).toBe(2);
      expect(u.value.name).toBe('Renamed Thing');
      const g = okRecord(await s[k.key].get(c.id));
      expect(g.version).toBe(2);
      expect(g.value.name).toBe('Renamed Thing');
      const row = await first(`SELECT name, version, data FROM ${k.table} WHERE id = ?`, c.id);
      expect(row.name).toBe('Renamed Thing');
      expect(row.version).toBe(2);
      expect(JSON.parse(row.data).name).toBe('Renamed Thing');
      const u3 = okRecord(await s[k.key].update(c.id, k.rename('Third Name'), 2));
      expect(u3.version).toBe(3);
    });

    test(`L1-AC11 ${k.key}: update with a stale version is refused (stale) and changes nothing`, async () => {
      const s = store();
      const c = okRecord(await s[k.key].create(k.make()));
      okRecord(await s[k.key].update(c.id, k.rename('Second Name'), 1));
      failed(await s[k.key].update(c.id, k.rename('Lost Write'), 1), 'stale');
      failed(await s[k.key].update(c.id, k.rename('Future Write'), 7), 'stale');
      const g = okRecord(await s[k.key].get(c.id));
      expect(g.version).toBe(2);
      expect(g.value.name).toBe('Second Name');
    });

    test(`L1-AC11 ${k.key}: get, update and remove of an id that does not exist give not_found`, async () => {
      const s = store();
      const missing = `${k.prefix}_${'q'.repeat(20)}`;
      failed(await s[k.key].get(missing), 'not_found');
      failed(await s[k.key].get('nonsense'), 'not_found');
      failed(await s[k.key].update(missing, k.make(), 1), 'not_found');
      failed(await s[k.key].remove(missing), 'not_found');
    });

    test(`L1-AC11 ${k.key}: remove deletes the row; a second remove gives not_found`, async () => {
      const owner = newOwner();
      const s = store(owner);
      const c = okRecord(await s[k.key].create(k.make()));
      const r = await s[k.key].remove(c.id);
      expect(r).toEqual({ ok: true });
      failed(await s[k.key].get(c.id), 'not_found');
      failed(await s[k.key].remove(c.id), 'not_found');
      expect(await countRows(k.table, owner)).toBe(0);
    });

    test(`L1-AC11 ${k.key}: one owner can't get, list, update or remove another owner's row`, async () => {
      const a = store();
      const b = store();
      const c = okRecord(await a[k.key].create(k.make()));
      okRecord(await b[k.key].create(k.rename('Other Thing')));
      failed(await b[k.key].get(c.id), 'not_found');
      const listed = okList(await b[k.key].list({}));
      expect(listed.items.map((i) => i.id)).not.toContain(c.id);
      expect(listed.items).toHaveLength(1);
      failed(await b[k.key].update(c.id, k.rename('Hijacked'), 1), 'not_found');
      failed(await b[k.key].remove(c.id), 'not_found');
      const g = okRecord(await a[k.key].get(c.id));
      expect(g.version).toBe(1);
      expect(g.value.name).toBe(k.make().name);
    });

    test(`L1-AC11 ${k.key}: list is newest first (by last update)`, async () => {
      const s = store();
      const made = [];
      for (const name of ['First Thing', 'Second Thing', 'Third Thing']) {
        made.push(okRecord(await s[k.key].create(k.rename(name))));
        await sleep(25);
      }
      let l = okList(await s[k.key].list({}));
      expect(l.items.map((i) => i.value.name)).toEqual(['Third Thing', 'Second Thing', 'First Thing']);
      expect(l.cursor).toBe(null);
      okRecord(await s[k.key].update(made[0].id, k.rename('First Again'), 1));
      l = okList(await s[k.key].list({}));
      expect(l.items.map((i) => i.value.name)).toEqual(['First Again', 'Third Thing', 'Second Thing']);
      expect(l.items[0].version).toBe(2);
    });

    test(`L1-AC11 ${k.key}: list pages with an opaque cursor, without losing or repeating a row`, async () => {
      const s = store();
      const ids = [];
      for (let i = 0; i < 7; i++) ids.push(okRecord(await s[k.key].create(k.rename(`Page Thing ${i}`))).id);
      const seen = [];
      let cursor;
      let pages = 0;
      do {
        const l = okList(await s[k.key].list(cursor ? { limit: 3, cursor } : { limit: 3 }));
        expect(l.items.length).toBeLessThanOrEqual(3);
        seen.push(...l.items.map((i) => i.id));
        cursor = l.cursor;
        pages++;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(new Set(seen).size).toBe(seen.length);
      expect([...seen].sort()).toEqual([...ids].sort());
    });

    test(`L1-AC11 ${k.key}: limit defaults to 50 and is at most 100`, async () => {
      const owner = newOwner();
      const s = store(owner);
      await fill(k, owner, 120);
      const d = okList(await s[k.key].list({}));
      expect(d.items).toHaveLength(50);
      expect(typeof d.cursor).toBe('string');
      const one = okList(await s[k.key].list({ limit: 1 }));
      expect(one.items).toHaveLength(1);
      const hundred = okList(await s[k.key].list({ limit: 100 }));
      expect(hundred.items).toHaveLength(100);
      expect(typeof hundred.cursor).toBe('string');
      const rest = okList(await s[k.key].list({ limit: 100, cursor: hundred.cursor }));
      expect(rest.items).toHaveLength(20);
      expect(rest.cursor).toBe(null);
      expect(new Set([...hundred.items, ...rest.items].map((i) => i.id)).size).toBe(120);
      for (const odd of [1000, 101, 0, -5, 'x', 2.5]) {
        const r = await s[k.key].list({ limit: odd });
        if (r.ok) {
          expect(r.value.items.length).toBeGreaterThanOrEqual(1);
          expect(r.value.items.length).toBeLessThanOrEqual(100);
        } else expect(r.code).toBe('invalid');
      }
    });

    test(`L1-AC11 ${k.key}: one owner's cursor never shows another owner's rows`, async () => {
      const ownerA = newOwner();
      const a = store(ownerA);
      await fill(k, ownerA, 5);
      const page = okList(await a[k.key].list({ limit: 2 }));
      expect(typeof page.cursor).toBe('string');
      const b = store();
      const r = await b[k.key].list({ limit: 2, cursor: page.cursor });
      if (r.ok) expect(r.value.items).toEqual([]);
      for (const junk of ["' OR 1=1 --", 'not-a-cursor', '']) {
        const j = await b[k.key].list({ cursor: junk });
        if (j.ok) expect(j.value.items).toEqual([]);
        else expect(['invalid', 'not_found']).toContain(j.code);
      }
    });

    test(`L1-AC11 ${k.key}: an owner may keep at most ${k.cap}; past that create gives limit`, async () => {
      const owner = newOwner();
      const s = store(owner);
      await fill(k, owner, k.cap - 1);
      okRecord(await s[k.key].create(k.make()), `create number ${k.cap}`);
      failed(await s[k.key].create(k.make()), 'limit');
      expect(await countRows(k.table, owner)).toBe(k.cap);
      // The cap is per owner: another GM can still create.
      okRecord(await store()[k.key].create(k.make()), 'another owner');
      // Making room lets the owner create again.
      const l = okList(await s[k.key].list({ limit: 1 }));
      expect(await s[k.key].remove(l.items[0].id)).toEqual({ ok: true });
      okRecord(await s[k.key].create(k.make()), 'after a remove');
    });

    test(`L1-AC11 ${k.key}: SQL in a name is stored as text (bound parameters)`, async () => {
      const s = store();
      const evil = "x'); DROP TABLE monsters; --";
      const c = okRecord(await s[k.key].create(k.rename(evil)));
      expect(c.value.name).toBe(evil);
      expect(okRecord(await s[k.key].get(c.id)).value.name).toBe(evil);
      expect((await first(`SELECT name FROM ${k.table} WHERE id = ?`, c.id)).name).toBe(evil);
      expect(await first("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'monsters'")).toBeTruthy();
      const u = okRecord(await s[k.key].update(c.id, k.rename('"; DELETE FROM items; --'), 1));
      expect(u.value.name).toBe('"; DELETE FROM items; --');
    });

    test(`L1-AC11 ${k.key}: SQL in the owner or the id is bound too`, async () => {
      const victim = store();
      okRecord(await victim[k.key].create(k.make()));
      const sly = libraryStore(DB, "gm-x' OR '1'='1");
      const mine = okRecord(await sly[k.key].create(k.rename('Sly Thing')));
      const l = okList(await sly[k.key].list({}));
      expect(l.items.map((i) => i.id)).toEqual([mine.id]);
      failed(await sly[k.key].get("x' OR '1'='1"), 'not_found');
      failed(await sly[k.key].remove("x' OR '1'='1"), 'not_found');
      expect(await first("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", k.table)).toBeTruthy();
    });
  });
}

describe('L1-AC11 record columns', () => {
  test('L1-AC11 monsters: kind and level columns follow the record', async () => {
    const s = store();
    const c = okRecord(await s.monsters.create(monster({ kind: 'boss', level: 7 })));
    const row = await first('SELECT kind, level FROM monsters WHERE id = ?', c.id);
    expect(row).toEqual({ kind: 'boss', level: 7 });
    okRecord(await s.monsters.update(c.id, monster({ kind: 'npc', level: 2 }), 1));
    expect(await first('SELECT kind, level FROM monsters WHERE id = ?', c.id)).toEqual({ kind: 'npc', level: 2 });
  });

  test('L1-AC11 items: kind and tier columns follow the record', async () => {
    const s = store();
    const c = okRecord(await s.items.create(item({ kind: 'scroll', tier: 'gold' })));
    expect(await first('SELECT kind, tier FROM items WHERE id = ?', c.id)).toEqual({ kind: 'scroll', tier: 'gold' });
  });

  test('L1-AC11 encounters: party_id, threat and status follow the record; no partyId stores NULL', async () => {
    const s = store();
    const c = okRecord(await s.encounters.create(encounter({ threat: 'strong', status: 'in_play' })));
    expect(await first('SELECT party_id, threat, status FROM encounters WHERE id = ?', c.id)).toEqual({
      party_id: 'party-test-1',
      threat: 'strong',
      status: 'in_play',
    });
    const { partyId, ...noParty } = encounter();
    expect(partyId).toBe('party-test-1');
    okRecord(await s.encounters.update(c.id, noParty, 1));
    expect((await first('SELECT party_id FROM encounters WHERE id = ?', c.id)).party_id).toBe(null);
  });

  test('L1-AC11 loot: name and tier columns follow the record', async () => {
    const s = store();
    const c = okRecord(await s.loot.create(loot({ name: 'Shelf Scraps', tier: 'platinum' })));
    expect(await first('SELECT name, tier FROM loot_tables WHERE id = ?', c.id)).toEqual({
      name: 'Shelf Scraps',
      tier: 'platinum',
    });
  });

  test('L1-AC11 an id from one store is not found in another', async () => {
    const s = store();
    const m = okRecord(await s.monsters.create(monster()));
    failed(await s.items.get(m.id), 'not_found');
    failed(await s.loot.remove(m.id), 'not_found');
    okRecord(await s.monsters.get(m.id));
  });

  test('L1-AC11 markup in text is stored and returned exactly as typed', async () => {
    const s = store();
    const img = '<img src=x onerror=alert(1)>';
    const c = okRecord(await s.items.create(item({ name: img, description: '<script>x</script>' })));
    const g = okRecord(await s.items.get(c.id));
    expect(g.value.name).toBe(img);
    expect(g.value.description).toBe('<script>x</script>');
  });
});
