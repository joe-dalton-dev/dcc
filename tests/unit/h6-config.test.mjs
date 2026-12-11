// SPEC H6 and Workstream H "Interfaces": "The demo adds IDLE_MS only in test configs (never in wrangler/*.json; E4
// guard)". The three production Wrangler configs are read as text and as data; the Workers test configs that exercise
// H6 are checked to carry it, so the idle suites really run with a short window.
// Run: node --test tests/unit/h6-config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WRANGLER = path.join(ROOT, 'wrangler');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

const prodConfigs = readdirSync(WRANGLER).filter((f) => /\.(json|jsonc|toml)$/.test(f));

test('H6-AC2 the production configs are wrangler/demo.json, table.json and staging.json', () => {
  for (const f of ['demo.json', 'table.json', 'staging.json']) assert.ok(prodConfigs.includes(f), f);
});

for (const f of prodConfigs) {
  test(`H6-AC2 wrangler/${f} never sets IDLE_MS (in vars, any env, or anywhere in the file)`, () => {
    assert.ok(!/IDLE_MS/.test(read(`wrangler/${f}`)), `IDLE_MS found in wrangler/${f}`);
  });
}

test('H6-AC2 the idle test config sets IDLE_MS (one hour) on the demo app', () => {
  const c = JSON.parse(read('tests/workers/idle/wrangler.test.json'));
  assert.equal(c.vars.APP, 'demo');
  assert.equal(c.vars.IDLE_MS, '3600000');
});

for (const site of ['table', 'staging']) {
  test(`H6-AC2 the idle-${site} test config runs APP=table with IDLE_MS set, so the table must ignore it`, () => {
    const c = JSON.parse(read(`tests/workers/idle-${site}/wrangler.test.json`));
    assert.equal(c.vars.APP, 'table');
    assert.equal(c.vars.SITE, site);
    assert.equal(c.vars.IDLE_MS, '3600000');
  });
}

test('H6-AC1 the demo Workers test config has no IDLE_MS, so the 90-day default is what it runs', () => {
  const c = JSON.parse(read('tests/workers/wrangler.test.json'));
  assert.equal(c.vars.IDLE_MS, undefined);
});
