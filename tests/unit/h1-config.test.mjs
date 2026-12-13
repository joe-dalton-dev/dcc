// SPEC H1-AC1 and H1-AC2 (E4 amended): the Wrangler configs for the table app, read as data (JSON.parse) at run
// time. Paths are resolved from the config file's own folder, as Wrangler does. H1-AC2's `wrangler deploy --dry-run`
// is E4-AC6 (CI step 3, `npm run check:wrangler`), not run here: unit tests need no network and run in under a minute.
// Test writer's readings (listed in the H1 test report):
//   R1 "staging keeps its v1 and adds what Wrangler needs to drop its USAGE binding": migrations[0] is exactly the
//      Phase 2 v1 entry, and a later entry deletes class Usage (`deleted_classes`); no entry deletes or renames Party.
//   R2 "the demo config is unchanged": equal to the Phase 2 file (wrangler/demo.json at 456835a) except for
//      compatibility_date, which a dependency update may move.
//   R3 "no demo origin" in table and staging: neither `https://dcc.joedalton.us` nor a route/ORIGIN of the bare demo
//      host appears.
//   R4 GM_EMAILS is a secret: no config in wrangler/ names it as a var or holds an e-mail address.
// Every test name starts with the AC id it checks. Run: node --test tests/unit/h1-config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(ROOT, 'wrangler');
const file = (site) => path.join(DIR, `${site}.json`);
const text = (site) => readFileSync(file(site), 'utf8');
const conf = (site) => JSON.parse(text(site));
const resolved = (site, p) => path.resolve(path.dirname(file(site)), p);

const ORIGIN = { table: 'https://dcc.joedalton.us', staging: 'https://staging.dcc.joedalton.us' };
const DB = {
  table: { name: 'dcc-table', id: '8428a23e-cb8f-4076-942c-30c533a47a9c' },
  staging: { name: 'dcc-staging', id: 'aa1f001e-b495-43ad-9dd1-5e881e1c1b42' },
};
const FORBIDDEN_VARS = ['USAGE', 'USAGE_LIMITS', 'BUSY_SHARE', 'SESSION_KEY', 'IDLE_MS'];

/** Every [keyPath, value] in a JSON value, depth first. */
function* walk(v, at = []) {
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      yield [[...at, k], x];
      yield* walk(x, [...at, k]);
    }
  }
}

// R2: wrangler/demo.json as Phase 2 left it (commit 456835a), compatibility_date aside; U1-AC2 removes its routes and
// moves ORIGIN to the placeholder https://demo.dcc.joedalton.us (the demo is retired, not deployed).
const DEMO = {
  name: 'dcc-demo',
  main: '../src/worker/index.js',
  workers_dev: false,
  preview_urls: false,
  assets: { directory: '../dist/site', binding: 'ASSETS', run_worker_first: true },
  vars: {
    SITE: 'demo',
    APP: 'demo',
    ORIGIN: 'https://demo.dcc.joedalton.us',
    USAGE_LIMITS: '{"workerRequests":100000,"doRequests":100000,"rowsWritten":100000,"rowsRead":5000000}',
    BUSY_SHARE: '0.8',
  },
  durable_objects: {
    bindings: [
      { name: 'PARTY', class_name: 'Party' },
      { name: 'USAGE', class_name: 'Usage' },
      { name: 'CODES', class_name: 'Codes' },
    ],
  },
  migrations: [
    { tag: 'v1', new_sqlite_classes: ['Party', 'Usage'] },
    { tag: 'v2', new_sqlite_classes: ['Codes'] },
  ],
  triggers: { crons: ['* * * * *'] },
  observability: { enabled: true, logs: { enabled: true, invocation_logs: false } },
};

// ================================================================ D1-AC1
test('D1-AC1 U1-AC1 wrangler/table.json sets REDIRECT_HOSTS to "dm.dcc.joedalton.us,table.dcc.joedalton.us"', () => {
  assert.equal(conf('table').vars?.REDIRECT_HOSTS, 'dm.dcc.joedalton.us,table.dcc.joedalton.us');
});

for (const site of ['demo', 'staging']) {
  test(`D1-AC2 wrangler/${site}.json sets no REDIRECT_HOSTS`, () => {
    assert.equal(conf(site).vars?.REDIRECT_HOSTS, undefined);
  });
}

// ================================================================ H1-AC1
for (const site of ['table', 'staging']) {
  test(`H1-AC1 wrangler/${site}.json sets APP "table"`, () => {
    assert.equal(conf(site).vars?.APP, 'table');
  });

  test(`H1-AC1 wrangler/${site}.json sets ORIGIN to its own origin ${ORIGIN[site]}`, () => {
    assert.equal(conf(site).vars?.ORIGIN, ORIGIN[site]);
  });

  test(`H1-AC1 wrangler/${site}.json durable_objects.bindings is exactly [{ PARTY, class Party }, { CODES, class Codes }]`, () => {
    assert.deepEqual(conf(site).durable_objects, {
      bindings: [
        { name: 'PARTY', class_name: 'Party' },
        { name: 'CODES', class_name: 'Codes' },
      ],
    });
  });

  test(`H1-AC1 wrangler/${site}.json binds no other Worker's objects (no script_name anywhere)`, () => {
    const found = [...walk(conf(site))].filter(([p]) => p[p.length - 1] === 'script_name').map(([p]) => p.join('.'));
    assert.deepEqual(found, []);
  });

  test(`H1-AC1 wrangler/${site}.json d1_databases: DB -> ${DB[site].name} (E4-AC4) with migrations_dir ../migrations`, () => {
    const d1 = conf(site).d1_databases;
    assert.ok(Array.isArray(d1) && d1.length === 1, 'exactly one D1 binding');
    assert.equal(d1[0].binding, 'DB');
    assert.equal(d1[0].database_name, DB[site].name);
    assert.equal(d1[0].database_id, DB[site].id);
    assert.equal(d1[0].migrations_dir, '../migrations');
    assert.equal(resolved(site, d1[0].migrations_dir), path.join(ROOT, 'migrations'));
  });

  test(`H1-AC1 wrangler/${site}.json has no USAGE, USAGE_LIMITS, BUSY_SHARE, SESSION_KEY or IDLE_MS, at any depth`, () => {
    const keys = [...walk(conf(site))]
      .filter(([p]) => FORBIDDEN_VARS.includes(p[p.length - 1]))
      .map(([p]) => p.join('.'));
    assert.deepEqual(keys, []);
    const usage = [...walk(conf(site))].filter(([p, v]) => p[p.length - 1] === 'name' && v === 'USAGE');
    assert.deepEqual(usage, [], 'no binding named USAGE');
    for (const name of ['USAGE_LIMITS', 'BUSY_SHARE', 'SESSION_KEY', 'IDLE_MS']) {
      assert.ok(!text(site).includes(name), `${site} mentions ${name}`);
    }
  });

  test(`H1-AC1 wrangler/${site}.json sets GM_EMAILS only as a secret: no var, no e-mail address in the file (R4)`, () => {
    assert.equal(conf(site).vars?.GM_EMAILS, undefined);
    assert.ok(!text(site).includes('GM_EMAILS'), 'GM_EMAILS is not named in the file');
    assert.ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text(site)), 'no e-mail address');
  });

  test(`H1-AC1 wrangler/${site}.json keeps E4: Access vars, assets with run_worker_first, workers_dev and preview_urls off`, () => {
    const c = conf(site);
    assert.equal(c.vars?.SITE, site);
    assert.equal(c.vars?.ACCESS_TEAM_DOMAIN, 'little-flower-b346.cloudflareaccess.com');
    assert.ok(c.vars?.ACCESS_AUD);
    assert.equal(c.assets?.run_worker_first, true);
    assert.equal(c.workers_dev, false);
    assert.equal(c.preview_urls, false);
  });
}

test('H1-AC1 wrangler/table.json migrations is exactly v1 [Party] then v2 [Codes] (J)', () => {
  assert.deepEqual(conf('table').migrations, [
    { tag: 'v1', new_sqlite_classes: ['Party'] },
    { tag: 'v2', new_sqlite_classes: ['Codes'] },
  ]);
});

// lead decision 11 Dec: staging drops its USAGE binding WITHOUT a deleted_classes migration. The shared Worker code
// still exports Usage for the demo, and Wrangler refuses to deploy a script that deletes a class it still exports, so
// staging keeps v1 as it is and the Usage class simply goes unbound. Anything a later migration does must still leave
// Party alone (its parties stay, H1-AC7) and must not bring Usage back as a new class.
test('H1-AC1 wrangler/staging.json keeps its v1 migration and drops the Usage binding without deleting the class (R1)', () => {
  const m = conf('staging').migrations;
  assert.ok(Array.isArray(m) && m.length >= 1, 'v1 is kept');
  assert.deepEqual(m[0], { tag: 'v1', new_sqlite_classes: ['Party', 'Usage'] }, 'v1 unchanged');
  const tags = m.map((x) => x.tag);
  assert.equal(new Set(tags).size, tags.length, 'tags are unique');
  const later = m.slice(1);
  assert.ok(
    !later.some((x) => (x.deleted_classes || []).includes('Usage')),
    'no deleted_classes ["Usage"] while the code still exports Usage (lead decision 11 Dec)',
  );
  const bound = (conf('staging').durable_objects?.bindings || []).map((b) => b.class_name);
  assert.ok(!bound.includes('Usage'), 'the Usage class is not bound on staging');
  for (const x of later) {
    assert.ok(!(x.deleted_classes || []).includes('Party'), 'Party is never deleted (its parties stay, H1-AC7)');
    assert.equal(x.renamed_classes, undefined, 'nothing renamed');
    assert.equal(x.transferred_classes, undefined, 'nothing transferred');
    for (const k of ['new_classes', 'new_sqlite_classes']) assert.ok(!(x[k] || []).includes('Usage'), `${k} Usage`);
  }
});

// ================================================================ H1-AC2 (E4 amended)
test('H1-AC2 U1-AC2 the demo config is unchanged from Phase 2 except it has no routes and a placeholder ORIGIN (R2; compatibility_date aside)', () => {
  const c = conf('demo');
  assert.equal(typeof c.compatibility_date, 'string');
  const rest = { ...c };
  delete rest.compatibility_date;
  assert.deepEqual(rest, DEMO);
});

test('H1-AC2 the demo config has no D1, no R2, no GM_EMAILS and no IDLE_MS', () => {
  const keys = [...walk(conf('demo'))].map(([p]) => p[p.length - 1]);
  for (const k of ['d1_databases', 'r2_buckets', 'GM_EMAILS', 'IDLE_MS', 'migrations_dir']) {
    assert.ok(!keys.includes(k), `demo has ${k}`);
  }
});

for (const s of [
  DB.table.id,
  DB.staging.id,
  'dcc-table',
  'dcc-staging',
  'table.dcc.joedalton.us',
  'dm.dcc.joedalton.us',
  'staging.dcc',
]) {
  test(`H1-AC2 the demo config does not contain "${s}" (no table or staging id or name)`, () => {
    assert.ok(!text('demo').toLowerCase().includes(s.toLowerCase()));
  });
}

test('U1-AC2 the demo config has no routes and workers_dev false', () => {
  assert.equal(conf('demo').routes, undefined);
  assert.equal(conf('demo').route, undefined);
  assert.equal(conf('demo').workers_dev, false);
});

for (const site of ['table', 'staging']) {
  test(`H1-AC2 U1-AC4 wrangler/${site}.json carries no demo name, id or origin (R3)`, () => {
    // A regex, not includes(): this checks a config file's text, it is not URL sanitising (CodeQL js/incomplete-url-substring-sanitization).
    assert.ok(!/demo\.dcc\.joedalton\.us/.test(text(site)), 'no demo origin');
    assert.ok(!text(site).includes('dcc-demo'), 'no demo Worker name');
  });
}

test("H1-AC2 staging's file holds no table database id or name, the table's no staging one", () => {
  assert.ok(!text('staging').includes(DB.table.id));
  assert.ok(!text('table').includes(DB.staging.id));
  assert.ok(!text('staging').includes('"dcc-table"'));
  assert.ok(!text('table').includes('"dcc-staging"'));
});

test('H1-AC2 CI step 3 still runs wrangler deploy --dry-run for all three configs (E4-AC6)', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const cmd = pkg.scripts?.['check:wrangler'] || '';
  for (const site of ['demo', 'table', 'staging']) {
    assert.match(cmd, new RegExp(`wrangler deploy --dry-run -c wrangler/${site}\\.json`), site);
  }
  const ci = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /npm run check:wrangler/);
});

test('H1 the test Access setup and GM list live only in test configs: no wrangler/*.json names a test key or IDLE_MS', () => {
  for (const site of ['demo', 'table', 'staging']) {
    const t = text(site);
    for (const word of ['IDLE_MS', 'GM_EMAILS', 'localhost', '127.0.0.1', 'example.test']) {
      assert.ok(!t.includes(word), `wrangler/${site}.json contains ${word}`);
    }
  }
});
