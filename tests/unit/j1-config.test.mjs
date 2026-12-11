// SPEC J1 "Lookup index": a Durable Object class `Codes` (one instance, SQLite) on demo, table and staging, with
// wrangler migration tag `v2` and `new_sqlite_classes: ["Codes"]`; v1 stays as shipped (Party, Usage on demo; Party on
// table and staging). The binding's name is not in the spec (reading: any binding whose class_name is Codes).
// Run: node --test tests/unit/j1-config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cfg = (f) => JSON.parse(readFileSync(path.join(ROOT, f), 'utf8'));

for (const site of ['demo', 'table', 'staging']) {
  const f = `wrangler/${site}.json`;
  test(`J1 ${f} binds a Durable Object of class Codes`, () => {
    const b = cfg(f).durable_objects.bindings;
    assert.ok(
      b.some((x) => x.class_name === 'Codes'),
      JSON.stringify(b),
    );
    assert.ok(b.some((x) => x.class_name === 'Party'));
  });
  test(`J1 ${f} has migration v2 creating Codes as a SQLite class, and v1 is not rewritten`, () => {
    const m = cfg(f).migrations;
    const v2 = m.find((x) => x.tag === 'v2');
    assert.deepEqual(v2 && v2.new_sqlite_classes, ['Codes']);
    const v1 = m.find((x) => x.tag === 'v1');
    assert.ok(v1 && v1.new_sqlite_classes.includes('Party'));
    assert.ok(!v1.new_sqlite_classes.includes('Codes'), 'Codes belongs to v2, not the shipped v1');
    assert.deepEqual(
      m.map((x) => x.tag),
      ['v1', 'v2'],
    );
  });
}

test('J1 the Workers test configs the J1 suites run on bind CODES and migrate v2', () => {
  for (const f of [
    'tests/workers/wrangler.test.json',
    'tests/workers/h2/wrangler.test.json',
    'tests/workers/idle/wrangler.test.json',
  ]) {
    const c = cfg(f);
    assert.ok(
      c.durable_objects.bindings.some((x) => x.class_name === 'Codes'),
      f,
    );
    assert.ok(
      c.migrations.some((x) => x.tag === 'v2' && x.new_sqlite_classes.includes('Codes')),
      f,
    );
  }
});
