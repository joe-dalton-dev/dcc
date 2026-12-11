// SPEC "Workstream L", L1-AC10 in the Workers runtime: migrations/0001_baseline.sql then 0002_library.sql apply
// cleanly, in order, to an empty local D1 (tests/workers/library/setup.mjs applies them before this file), give the
// tables of the spec, keep party_state with its encounter_id foreign key, and 0001 is a no-op when run again.
// Every test name starts with its requirement id. Run: npx vitest run --project library
import { env } from 'cloudflare:workers';
import { describe, expect, test } from 'vitest';

const DB = env.DB;
const MIGRATIONS = env.TEST_MIGRATIONS || [];
const all = async (q, ...args) =>
  (
    await DB.prepare(q)
      .bind(...args)
      .all()
  ).results;
const columns = async (t) => all(`PRAGMA table_info(${t})`);
const names = async (t) => (await columns(t)).map((c) => c.name).sort();

const V2_TABLES = [
  'users',
  'parties',
  'party_members',
  'crawlers',
  'party_state',
  'roll_log',
  'audit_log',
  'schema_version',
];
const LIB_COLUMNS = {
  monsters: ['id', 'owner', 'name', 'kind', 'level', 'data', 'version', 'created_at', 'updated_at'],
  items: ['id', 'owner', 'name', 'kind', 'tier', 'data', 'version', 'created_at', 'updated_at'],
  encounters: ['id', 'owner', 'party_id', 'name', 'threat', 'status', 'data', 'version', 'created_at', 'updated_at'],
  loot_tables: ['id', 'owner', 'name', 'tier', 'data', 'version', 'created_at', 'updated_at'],
};

describe('L1-AC10 migrations on an empty local D1', () => {
  test('L1-AC10 both migration files were read, in order, and applied', async () => {
    const files = MIGRATIONS.map((m) => m.name);
    expect(files.slice(0, 2), 'migrations/ must hold 0001_baseline.sql then 0002_library.sql').toEqual([
      '0001_baseline.sql',
      '0002_library.sql',
    ]);
    const applied = (await all('SELECT name FROM d1_migrations ORDER BY id')).map((r) => r.name);
    expect(applied.slice(0, 2)).toEqual(['0001_baseline.sql', '0002_library.sql']);
  });

  test('L1-AC10 every v2 table outside the library still exists', async () => {
    const tables = (await all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
    for (const t of V2_TABLES) expect(tables, t).toContain(t);
    for (const t of Object.keys(LIB_COLUMNS)) expect(tables, t).toContain(t);
  });

  test('L1-AC10 the v2 indexes outside the library exist', async () => {
    const idx = (await all("SELECT name FROM sqlite_master WHERE type = 'index'")).map((r) => r.name);
    for (const i of ['crawlers_party', 'roll_log_party_at', 'audit_party_at']) expect(idx, i).toContain(i);
  });

  test('L1-AC10 the library tables have exactly the spec columns', async () => {
    for (const [t, cols] of Object.entries(LIB_COLUMNS)) expect(await names(t), t).toEqual([...cols].sort());
  });

  test('L1-AC10 id is the primary key; owner, name and data are NOT NULL; version defaults to 1', async () => {
    for (const t of Object.keys(LIB_COLUMNS)) {
      const cols = Object.fromEntries((await columns(t)).map((c) => [c.name, c]));
      expect(cols.id.pk, `${t}.id`).toBe(1);
      expect(cols.id.type.toUpperCase(), `${t}.id`).toBe('TEXT');
      for (const c of ['owner', 'name', 'data', 'version']) expect(cols[c].notnull, `${t}.${c}`).toBe(1);
      expect(cols.owner.type.toUpperCase(), `${t}.owner`).toBe('TEXT');
      expect(String(cols.version.dflt_value), `${t}.version`).toBe('1');
    }
    const enc = Object.fromEntries((await columns('encounters')).map((c) => [c.name, c]));
    expect(enc.party_id.notnull, 'encounters.party_id is nullable').toBe(0);
    expect(await all('PRAGMA foreign_key_list(encounters)'), 'encounters has no foreign key').toEqual([]);
  });

  test('L1-AC10 each library table has an index on (owner, updated_at)', async () => {
    for (const t of Object.keys(LIB_COLUMNS)) {
      const list = await all(`PRAGMA index_list(${t})`);
      let found = false;
      for (const ix of list) {
        const cols = (await all(`PRAGMA index_info("${ix.name}")`))
          .sort((a, b) => a.seqno - b.seqno)
          .map((c) => c.name);
        if (cols.join() === 'owner,updated_at') found = true;
      }
      expect(found, `index on ${t}(owner, updated_at)`).toBe(true);
    }
  });

  test('L1-AC10 party_state still exists with encounter_id referencing encounters(id) ON DELETE SET NULL', async () => {
    const cols = await names('party_state');
    for (const c of ['party_id', 'version', 'in_combat', 'round', 'step', 'encounter_id', 'state', 'updated_at'])
      expect(cols, c).toContain(c);
    const fks = await all('PRAGMA foreign_key_list(party_state)');
    const fk = fks.find((f) => f.from === 'encounter_id');
    expect(fk, 'party_state.encounter_id has a foreign key').toBeTruthy();
    expect(fk.table).toBe('encounters');
    expect(fk.to).toBe('id');
    expect(fk.on_delete.toUpperCase()).toBe('SET NULL');
  });

  test('L1-AC10 the CHECK constraints refuse a bad kind and data that is not JSON', async () => {
    const ins = (t, extraCols, extraVals, data) =>
      DB.prepare(
        `INSERT INTO ${t} (id, owner, name, ${extraCols}, data, version, created_at, updated_at) VALUES (?, ?, ?, ${extraVals}, ?, 1, 1, 1)`,
      )
        .bind(`chk_${crypto.randomUUID()}`, 'check-owner@example.test', 'Brass Drone', data)
        .run();
    await expect(ins('monsters', 'kind, level', "'dragon', 1", '{}')).rejects.toThrow();
    await expect(ins('monsters', 'kind, level', "'mob', 1", 'not json')).rejects.toThrow();
    await expect(ins('items', 'kind, tier', "'robot', 'bronze'", '{}')).rejects.toThrow();
    await expect(ins('items', 'kind, tier', "'gear', 'bronze'", 'not json')).rejects.toThrow();
    // The same rows with good values go in, so the refusals above were the checks.
    await ins('monsters', 'kind, level', "'mob', 1", '{}');
    await ins('items', 'kind, tier', "'gear', 'bronze'", '{}');
    await DB.prepare("DELETE FROM monsters WHERE owner = 'check-owner@example.test'").run();
    await DB.prepare("DELETE FROM items WHERE owner = 'check-owner@example.test'").run();
  });

  test('L1-AC10 the library ships empty: no rows in any library table after the migrations', async () => {
    for (const t of Object.keys(LIB_COLUMNS)) {
      const r = await DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE owner NOT LIKE 'gm-%'`).first();
      expect(r.n, t).toBe(0);
    }
  });

  test('L1-AC10 running 0001 again changes nothing (it is a no-op on schema v2)', async () => {
    const base = MIGRATIONS.find((m) => m.name === '0001_baseline.sql');
    expect(base, '0001_baseline.sql').toBeTruthy();
    const keep = (rows) =>
      rows.filter(
        (r) =>
          // 0002 replaced the library tables; 0001's own indexes on them may come back, so only tables count there.
          !(r.type === 'index' && ['monsters', 'items', 'encounters'].includes(r.tbl_name)),
      );
    const snapshot = async () =>
      keep(await all("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'd1_%' ORDER BY name"));
    const before = await snapshot();
    await DB.batch(base.queries.map((q) => DB.prepare(q)));
    expect(await snapshot()).toEqual(before);
  });
});

// Review-L1 S2: the real starting state. dcc-table and dcc-staging hold schema v2 made by hand (no d1_migrations
// table). LIVE_DB gets that schema (0001's statements without IF NOT EXISTS, which the review found textually
// identical to the live DDL) plus a party with a party_state row, then both migrations, as the deploy step runs them.
describe('L1-AC10 migrations on a database shaped like the live ones', () => {
  test('L1-AC10 0001 and 0002 apply over the hand-made schema v2, keep party_state and its foreign key', async () => {
    const LIVE = env.LIVE_DB;
    const base = MIGRATIONS.find((m) => m.name === '0001_baseline.sql');
    expect(base, '0001_baseline.sql was read').toBeTruthy();
    for (const q of base.queries) await LIVE.prepare(q.replace(/\s+IF NOT EXISTS/gi, '')).run();
    await LIVE.prepare("INSERT INTO parties (id, name) VALUES ('p1', 'Test Party')").run();
    await LIVE.prepare("INSERT INTO party_state (party_id, state) VALUES ('p1', '{}')").run();

    const { applyD1Migrations } = await import('cloudflare:test');
    await applyD1Migrations(LIVE, MIGRATIONS);

    const q = async (sql) => (await LIVE.prepare(sql).all()).results;
    expect((await q('SELECT name FROM d1_migrations ORDER BY id')).map((r) => r.name).slice(0, 2)).toEqual([
      '0001_baseline.sql',
      '0002_library.sql',
    ]);
    expect(await q('SELECT party_id, state FROM party_state')).toEqual([{ party_id: 'p1', state: '{}' }]);
    const fk = await q('PRAGMA foreign_key_list(party_state)');
    expect(fk.some((f) => f.table === 'encounters' && f.from === 'encounter_id')).toBe(true);
    expect(await q('PRAGMA foreign_key_check')).toEqual([]);
    for (const [t, cols] of Object.entries(LIB_COLUMNS)) {
      const have = (await q(`PRAGMA table_info(${t})`)).map((c) => c.name).sort();
      expect(have, t).toEqual([...cols].sort());
    }
  });
});
