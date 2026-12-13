// SPEC U4-AC1 (the migration) and U5-AC5 (the builder page for the table), read from the repository's migrations and
// from a build in a temporary copy (tests/support/build-temp.mjs, as kit-build does; lead: CI's unit job has no dist/).
// Every test name starts with its AC id. Run: node build.mjs && node --test tests/unit/u4-build.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createD1 } from '../support/d1-sqlite.mjs';
import { buildTemp } from '../support/build-temp.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel) => readFileSync(`${ROOT}${rel}`, 'utf8');
const DIST = () => {
  const b = buildTemp();
  assert.equal(b.status, 0, `node build.mjs failed:\n${b.output.slice(-1500)}`);
  return `${b.dist}/`;
};

test('U4-AC1 migrations/0005_characters.sql exists and is additive (no DROP, RENAME or ALTER ... DROP)', () => {
  assert.ok(existsSync(`${ROOT}migrations/0005_characters.sql`), 'migrations/0005_characters.sql');
  const sql = read('migrations/0005_characters.sql').replace(/--.*$/gm, '');
  assert.doesNotMatch(sql, /\bDROP\b/i);
  assert.doesNotMatch(sql, /\bRENAME\b/i);
});

test('U4-AC1 the characters table has the named columns, an owner foreign key that cascades, and an owner index', () => {
  const db = createD1();
  const cols = db.rows('SELECT name, "notnull" AS nn, pk FROM pragma_table_info(\'characters\')');
  const by = Object.fromEntries(cols.map((c) => [c.name, c]));
  for (const c of ['id', 'owner_email', 'name', 'code', 'placing', 'created_at', 'updated_at']) assert.ok(by[c], c);
  assert.equal(by.id.pk, 1);
  for (const c of ['owner_email', 'name', 'code']) assert.equal(by[c].nn, 1, `${c} NOT NULL`);
  assert.equal(by.placing.nn, 0, 'placing is nullable');
  const fk = db.rows('SELECT "table" AS t, "from" AS f, on_delete AS d FROM pragma_foreign_key_list(\'characters\')');
  assert.deepEqual(fk, [{ t: 'users', f: 'owner_email', d: 'CASCADE' }]);
  const idx = db.rows("SELECT name FROM pragma_index_list('characters')");
  const onOwner = idx.filter((i) =>
    db.rows(`SELECT name FROM pragma_index_info('${i.name}')`).some((c) => c.name === 'owner_email'),
  );
  assert.ok(onOwner.length >= 1, 'an index on owner_email');
  db.put('INSERT INTO users (email) VALUES (?)', 'a@example.test');
  db.put("INSERT INTO characters (id, owner_email, name, code) VALUES ('x', 'a@example.test', 'N', 'DCC5.x')");
  db.put("DELETE FROM users WHERE email = 'a@example.test'");
  assert.deepEqual(db.rows('SELECT id FROM characters'), []);
  assert.throws(() =>
    db.put("INSERT INTO characters (id, owner_email, name, code) VALUES ('y', 'nobody@example.test', 'N', 'c')"),
  );
});

test('U5-AC5 the build has dist/site/builder/table.html with <meta name="dcc-characters" content="api">', () => {
  const f = `${DIST()}site/builder/table.html`;
  assert.ok(existsSync(f), 'dist/site/builder/table.html (run node build.mjs)');
  const html = readFileSync(f, 'utf8');
  assert.match(html, /<meta\s+name="dcc-characters"\s+content="api"\s*\/?>/);
  assert.match(html, /save-character/, 'the save control is in the page');
});

test('U5-AC5 the demo builder (dist/site/builder/index.html) does not carry the meta and has no save control', () => {
  const html = readFileSync(`${DIST()}site/builder/index.html`, 'utf8');
  assert.doesNotMatch(html, /dcc-characters/);
  assert.doesNotMatch(html, /data-testid="save-character"/);
});

test('U5-AC5 the table builder loads the same scripts and styles as the demo builder', () => {
  const t = readFileSync(`${DIST()}site/builder/table.html`, 'utf8');
  for (const f of ['builder.js', 'builder.css']) assert.match(t, new RegExp(f.replace('.', '\\.')), f);
});
