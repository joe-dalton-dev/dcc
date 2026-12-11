// SPEC "Workstream L", L1-AC10 (static half) and L1-AC13: the D1 migrations in migrations/ (Wrangler D1 format).
// 0001_baseline.sql is schema v2 as on the live table and staging databases, written with IF NOT EXISTS so it is a
// no-op there; 0002_library.sql replaces monsters, items and encounters and adds loot_tables. No migration ships
// any row (no monsters, items, potions or loot). The runtime half of AC10 (applying both to an empty local D1) is
// in tests/workers/library/migrations.test.mjs.
// Every test name starts with the requirement id it checks. Run: node --test tests/unit/library-migrations.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(ROOT, 'migrations');
const BASE = path.join(DIR, '0001_baseline.sql');
const LIB = path.join(DIR, '0002_library.sql');
const V2_TABLES = [
  'users',
  'parties',
  'party_members',
  'crawlers',
  'monsters',
  'items',
  'encounters',
  'party_state',
  'roll_log',
  'audit_log',
  'schema_version',
];
const LIB_TABLES = ['monsters', 'items', 'encounters', 'loot_tables'];

const read = (f) => {
  assert.ok(existsSync(f), `${path.relative(ROOT, f)} does not exist yet`);
  return readFileSync(f, 'utf8');
};
/** SQL without comments, so a word in a comment never counts as a statement. */
const sql = (f) =>
  read(f)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
const id = (name) => `["\`]?${name}["\`]?`;
/** The body of `CREATE TABLE [IF NOT EXISTS] <name> ( ... );` */
function tableBody(text, name) {
  const m = new RegExp(
    `CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${id(name)}\\s*\\(([\\s\\S]*?)\\)\\s*(?:STRICT\\s*|WITHOUT\\s+ROWID\\s*|,\\s*)*;`,
    'i',
  ).exec(text);
  return m ? m[1] : null;
}

test('L1-AC10 migrations/0001_baseline.sql and migrations/0002_library.sql exist, in Wrangler D1 file naming', () => {
  assert.ok(existsSync(BASE), 'migrations/0001_baseline.sql');
  assert.ok(existsSync(LIB), 'migrations/0002_library.sql');
  for (const f of readdirSync(DIR).filter((n) => n.endsWith('.sql')))
    assert.match(f, /^\d{4}_[a-z0-9_]+\.sql$/, `${f} is named NNNN_name.sql`);
});

test('L1-AC10 0001 creates every v2 table with CREATE TABLE IF NOT EXISTS', () => {
  const text = sql(BASE);
  for (const t of V2_TABLES)
    assert.match(text, new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${id(t)}\\s*\\(`, 'i'), t);
});

test('L1-AC10 0001 uses IF NOT EXISTS on every CREATE, so it is a no-op on a database that has schema v2', () => {
  const text = sql(BASE);
  const creates = text.match(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|VIEW|TRIGGER)\b[^(;]*/gi) || [];
  assert.ok(creates.length >= V2_TABLES.length, 'has the CREATE statements');
  for (const c of creates) assert.match(c, /IF\s+NOT\s+EXISTS/i, `not idempotent: ${c.trim()}`);
  assert.doesNotMatch(text, /(^|;)\s*DROP\b/i, '0001 drops nothing');
  assert.doesNotMatch(text, /(^|;)\s*ALTER\b/i, '0001 alters nothing');
  assert.doesNotMatch(text, /(^|;)\s*(DELETE|UPDATE)\b/i, '0001 changes no rows');
});

test('L1-AC10 0001 has the v2 indexes with CREATE INDEX IF NOT EXISTS', () => {
  const text = sql(BASE);
  for (const [name, table] of [
    ['crawlers_party', 'crawlers'],
    ['encounters_party', 'encounters'],
    ['roll_log_party_at', 'roll_log'],
    ['audit_party_at', 'audit_log'],
  ])
    assert.match(
      text,
      new RegExp(
        `CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+${id(name)}\\s+ON\\s+${id(table)}\\s*\\(`,
        'i',
      ),
      name,
    );
});

test('L1-AC10 0001 party_state has encounter_id referencing encounters(id) ON DELETE SET NULL', () => {
  const body = tableBody(sql(BASE), 'party_state');
  assert.ok(body, 'party_state table');
  for (const col of ['party_id', 'version', 'in_combat', 'round', 'step', 'encounter_id', 'state', 'updated_at'])
    assert.match(body, new RegExp(`(^|[,(\\s])${id(col)}\\s+\\w`, 'i'), `party_state.${col}`);
  assert.match(
    body,
    /\bparty_id\b[^,]*PRIMARY\s+KEY|PRIMARY\s+KEY\s*\(\s*["`]?party_id["`]?\s*\)/i,
    'party_id is the key',
  );
  assert.match(
    body,
    /encounter_id[^,]*REFERENCES\s+["`]?encounters["`]?\s*\(\s*["`]?id["`]?\s*\)\s*ON\s+DELETE\s+SET\s+NULL/i,
  );
});

test('L1-AC10 0002 drops and recreates monsters, items and encounters with foreign keys deferred', () => {
  const text = sql(LIB);
  assert.match(text, /PRAGMA\s+defer_foreign_keys\s*=\s*(on|true|1)\b/i);
  for (const t of ['monsters', 'items', 'encounters'])
    assert.match(text, new RegExp(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${id(t)}\\s*;`, 'i'), `drops ${t}`);
});

test('L1-AC10 0002 defines monsters, items, encounters and loot_tables with an owner column and the spec columns', () => {
  const text = sql(LIB);
  const cols = {
    monsters: ['id', 'owner', 'name', 'kind', 'level', 'data', 'version', 'created_at', 'updated_at'],
    items: ['id', 'owner', 'name', 'kind', 'tier', 'data', 'version', 'created_at', 'updated_at'],
    encounters: ['id', 'owner', 'party_id', 'name', 'threat', 'status', 'data', 'version', 'created_at', 'updated_at'],
    loot_tables: ['id', 'owner', 'name', 'tier', 'data', 'version', 'created_at', 'updated_at'],
  };
  for (const t of LIB_TABLES) {
    const body = tableBody(text, t);
    assert.ok(body, `CREATE TABLE ${t}`);
    for (const c of cols[t]) assert.match(body, new RegExp(`(^|[,(\\s])${id(c)}\\s+\\w`, 'i'), `${t}.${c}`);
    assert.match(body, /\bowner\s+TEXT\s+NOT\s+NULL\b/i, `${t}.owner TEXT NOT NULL`);
    assert.match(body, /\bid\s+TEXT\s+PRIMARY\s+KEY\b/i, `${t}.id TEXT PRIMARY KEY`);
    assert.match(body, /\bdata\s+TEXT\s+NOT\s+NULL\b/i, `${t}.data TEXT NOT NULL`);
    assert.match(body, /\bversion\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+1\b/i, `${t}.version`);
  }
  assert.match(tableBody(text, 'monsters'), /json_valid\s*\(\s*data\s*\)/i, 'monsters data CHECK (json_valid(data))');
  assert.match(tableBody(text, 'monsters'), /kind\s+IN\s*\(/i, 'monsters kind CHECK');
  assert.match(tableBody(text, 'items'), /kind\s+IN\s*\(/i, 'items kind CHECK');
  const enc = tableBody(text, 'encounters');
  assert.doesNotMatch(enc, /party_id[^,]*REFERENCES/i, 'encounters.party_id has no foreign key');
  assert.doesNotMatch(enc, /party_id\s+TEXT\s+NOT\s+NULL/i, 'encounters.party_id is nullable');
});

test('L1-AC10 0002 indexes each library table on (owner, updated_at)', () => {
  const text = sql(LIB);
  for (const t of LIB_TABLES)
    assert.match(
      text,
      new RegExp(
        `CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?\\S+\\s+ON\\s+${id(t)}\\s*\\(\\s*${id('owner')}\\s*,\\s*${id('updated_at')}(\\s+(ASC|DESC))?\\s*\\)`,
        'i',
      ),
      `index on ${t}(owner, updated_at)`,
    );
});

test("L1-AC10 0002 has no 'book' anywhere", () => {
  assert.doesNotMatch(read(LIB), /book/i);
});

test('L1-AC13 no migration inserts a row (no monsters, items, potions or loot ship)', () => {
  assert.ok(existsSync(DIR), 'migrations/ does not exist yet');
  const files = readdirSync(DIR).filter((n) => n.endsWith('.sql'));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const text = sql(path.join(DIR, f));
    assert.doesNotMatch(text, /\bINSERT\b/i, `${f} inserts rows`);
    assert.doesNotMatch(text, /\bREPLACE\s+INTO\b/i, `${f} inserts rows`);
  }
});

test('L1-AC13 the content check passes on migrations/ and src/library/', () => {
  assert.ok(existsSync(DIR), 'migrations/ does not exist yet');
  assert.ok(existsSync(path.join(ROOT, 'src/library')), 'src/library/ does not exist yet');
  const r = spawnSync(process.execPath, ['scripts/check-content.mjs', 'migrations', 'src/library'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});
