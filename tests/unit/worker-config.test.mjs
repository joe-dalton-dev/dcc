// Unit tests for SPEC workstream E4 (config guard), AC1 to AC5: the three Wrangler configs in wrangler/ are read as
// data (JSON.parse) at run time and checked against the spec. Paths in a config (main, assets.directory) are resolved
// relative to the config file's own directory, as Wrangler does. AC6 (wrangler deploy --dry-run in CI) is not here.
// Every test name starts with the AC id it checks.
// Run: node --test tests/unit/worker-config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const DIR = path.join(ROOT, 'wrangler');

const SITES = {
  demo: { name: 'dcc-demo', host: null }, // U1-AC2: retired, no routes
  table: { name: 'dcc-table', host: 'dcc.joedalton.us' },
  staging: { name: 'dcc-staging', host: 'staging.dcc.joedalton.us' },
};
const TABLE_DB = { name: 'dcc-table', id: '8428a23e-cb8f-4076-942c-30c533a47a9c' };
const STAGING_DB = { name: 'dcc-staging', id: 'aa1f001e-b495-43ad-9dd1-5e881e1c1b42' };
const TEAM = 'little-flower-b346.cloudflareaccess.com';
const AUD = {
  table: 'e5561b155be14e542934c6de159821740365bd762f4ca140c6fca54c7a3808df',
  staging: '9e38f543c8e77683c37e3954e0f608fbf449ea4376e85e9dcf914f4a96ec7070',
};
// E4-AC3 as amended for F4 (11 Dec 2026): durable_objects is no longer forbidden outright on the demo; it may hold
// only the demo's own PARTY and USAGE (checked below). Everything else stays forbidden.
const FORBIDDEN_BINDINGS = [
  'd1_databases',
  'kv_namespaces',
  'r2_buckets',
  'services',
  'queues',
  'hyperdrive',
  'vectorize',
  'analytics_engine_datasets',
];

const file = (site) => path.join(DIR, `${site}.json`);
const text = (site) => readFileSync(file(site), 'utf8');
const conf = (site) => JSON.parse(text(site));
const resolved = (site, p) => path.resolve(path.dirname(file(site)), p);

/** Every [keyPath, value] in a JSON value, depth first. */
function* walk(v, at = []) {
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      yield [[...at, k], x];
      yield* walk(x, [...at, k]);
    }
  }
}

// ---------------------------------------------------------------- AC1
for (const [site, want] of Object.entries(SITES)) {
  test(`E4-AC1: wrangler/${site}.json is valid JSON`, () => {
    assert.doesNotThrow(() => JSON.parse(text(site)));
    assert.equal(typeof conf(site), 'object');
    assert.ok(conf(site) && !Array.isArray(conf(site)));
  });

  test(`E4-AC1: wrangler/${site}.json has name ${want.name}`, () => {
    assert.equal(conf(site).name, want.name);
  });

  test(`E4-AC1: wrangler/${site}.json main points to src/worker/index.js`, () => {
    const c = conf(site);
    assert.equal(typeof c.main, 'string');
    assert.equal(resolved(site, c.main), path.join(ROOT, 'src/worker/index.js'));
  });

  test(`E4-AC1: wrangler/${site}.json vars.SITE is ${site}`, () => {
    assert.equal(conf(site).vars?.SITE, site);
  });

  test(`E4-AC1: wrangler/${site}.json has workers_dev false and preview_urls false`, () => {
    assert.equal(conf(site).workers_dev, false);
    assert.equal(conf(site).preview_urls, false);
  });

  test(`E4-AC1 (U1-AC1 U1-AC2): wrangler/${site}.json routes ${site === 'demo' ? 'are none (retired)' : site === 'table' ? 'are the custom domains dcc., dm. and table.dcc.joedalton.us in order' : `are the custom domain "${want.host}"`}`, () => {
    if (site === 'demo') {
      assert.equal(conf(site).routes, undefined);
    } else {
      const routes = [{ pattern: want.host, custom_domain: true }];
      if (site === 'table') {
        routes.push({ pattern: 'dm.dcc.joedalton.us', custom_domain: true });
        routes.push({ pattern: 'table.dcc.joedalton.us', custom_domain: true });
      }
      assert.deepEqual(conf(site).routes, routes);
    }
    assert.equal(conf(site).route, undefined, 'no singular route key');
  });

  // ---------------------------------------------------------------- AC2
  test(`E4-AC2: wrangler/${site}.json assets: directory dist/site, binding ASSETS, run_worker_first true`, () => {
    const a = conf(site).assets;
    assert.ok(a && typeof a === 'object', 'assets is an object');
    assert.equal(typeof a.directory, 'string');
    assert.equal(resolved(site, a.directory), path.join(ROOT, 'dist/site'));
    assert.equal(a.binding, 'ASSETS');
    assert.equal(a.run_worker_first, true);
  });
}

// ---------------------------------------------------------------- AC3 demo isolation
test('E4-AC3: the demo config has none of the forbidden binding kinds, at any depth', () => {
  const found = [...walk(conf('demo'))]
    .filter(([p]) => FORBIDDEN_BINDINGS.includes(p[p.length - 1]))
    .map(([p]) => p.join('.'));
  assert.deepEqual(found, []);
});

test('E4-AC3: the demo config has no ACCESS_* vars', () => {
  const found = [...walk(conf('demo'))].filter(([p]) => /^ACCESS_/i.test(p[p.length - 1])).map(([p]) => p.join('.'));
  assert.deepEqual(found, []);
});

for (const s of [TABLE_DB.id, STAGING_DB.id, 'dcc-table', 'dcc-staging']) {
  test(`E4-AC3: the demo config does not contain "${s}" anywhere`, () => {
    assert.ok(!text('demo').toLowerCase().includes(s.toLowerCase()));
  });
}

// ---------------------------------------------------------------- AC4 databases
for (const [site, db, other] of [
  ['table', TABLE_DB, STAGING_DB],
  ['staging', STAGING_DB, TABLE_DB],
]) {
  test(`E4-AC4: ${site} binds D1 DB to ${db.name} (${db.id}) only`, () => {
    const d1 = conf(site).d1_databases;
    assert.ok(Array.isArray(d1), 'd1_databases is an array');
    assert.equal(d1.length, 1, 'exactly one D1 binding');
    assert.equal(d1[0].binding, 'DB');
    assert.equal(d1[0].database_name, db.name);
    assert.equal(d1[0].database_id, db.id);
  });

  test(`E4-AC4: ${site} does not contain the ${other.name} database id`, () => {
    assert.ok(!text(site).toLowerCase().includes(other.id));
  });
}

// ---------------------------------------------------------------- AC5 Access vars
for (const site of ['table', 'staging']) {
  test(`E4-AC5: ${site} sets ACCESS_TEAM_DOMAIN to ${TEAM}`, () => {
    assert.equal(conf(site).vars?.ACCESS_TEAM_DOMAIN, TEAM);
  });
  test(`E4-AC5: ${site} sets ACCESS_AUD to its audience tag`, () => {
    assert.equal(conf(site).vars?.ACCESS_AUD, AUD[site]);
  });
}

test('E4-AC5: table and staging audience tags are not swapped', () => {
  assert.ok(!text('table').includes(AUD.staging));
  assert.ok(!text('staging').includes(AUD.table));
});

test('E4-AC1 U1-AC1: the three configs are the only Worker names; the demo has no host, the table and staging lead with theirs', () => {
  const names = ['demo', 'table', 'staging'].map((s) => conf(s).name);
  assert.deepEqual(names, ['dcc-demo', 'dcc-table', 'dcc-staging']);
  const hosts = ['demo', 'table', 'staging'].map((s) => conf(s).routes?.[0]?.pattern);
  assert.deepEqual(hosts, [undefined, 'dcc.joedalton.us', 'staging.dcc.joedalton.us']);
});

// E4-AC3 (amended for F4, 11 Dec 2026): the demo's only Durable Objects are its own PARTY (class Party) and USAGE
// (class Usage), on its own script (no script_name), with migration v1; no other binding kind, no table or staging id.
test('E4-AC3 (F4) the demo binds only its own PARTY (Party) and USAGE (Usage), with no script_name', () => {
  assert.deepEqual(conf('demo').durable_objects, {
    bindings: [
      { name: 'PARTY', class_name: 'Party' },
      { name: 'USAGE', class_name: 'Usage' },
      { name: 'CODES', class_name: 'Codes' },
    ],
  });
  const scripts = [...walk(conf('demo'))].filter(([p]) => p[p.length - 1] === 'script_name').map(([p]) => p.join('.'));
  assert.deepEqual(scripts, [], "no script_name anywhere (another Worker's objects)");
});

test('E4-AC3 (F4) the demo has migrations v1 [Party, Usage] then v2 [Codes] (J)', () => {
  assert.deepEqual(conf('demo').migrations, [
    { tag: 'v1', new_sqlite_classes: ['Party', 'Usage'] },
    { tag: 'v2', new_sqlite_classes: ['Codes'] },
  ]);
});

// H1-AC1 (Phase 3) supersedes "the table still has none": table and staging now bind their own PARTY (class Party)
// and nothing else; tests/unit/h1-config.test.mjs checks them. What stays here: no other config holds USAGE.
test('E4-AC3 (H1) only the demo binds USAGE: table and staging have no USAGE binding', () => {
  for (const site of ['table', 'staging']) {
    const names = (conf(site).durable_objects?.bindings || []).map((b) => b.name);
    assert.ok(!names.includes('USAGE'), `${site}: ${names}`);
  }
});

// F4 lead decisions (11 Dec 2026), replacing F1-AC11's holding demo: the demo serves the app with its own origin,
// usage limits and the admin cron. H1-AC1 (Phase 3) moves the table off the holding page and staging off the demo
// app: both run APP=table (the F4 rows "table holding" and "staging demo" are superseded by the spec).
for (const [site, app] of [
  ['demo', 'demo'],
  ['table', 'table'],
  ['staging', 'table'],
]) {
  test(`F4 F1-AC11 H1-AC1: wrangler/${site}.json sets vars.APP to "${app}"`, () => {
    assert.equal(conf(site).vars?.APP, app);
  });
}

test('F4 U1-AC2 the demo sets ORIGIN to the placeholder https://demo.dcc.joedalton.us (retired, no route)', () => {
  assert.equal(conf('demo').vars?.ORIGIN, 'https://demo.dcc.joedalton.us');
});

test('F4 the demo sets SESSION_KEY only as a secret, never as a var', () => {
  assert.equal(conf('demo').vars?.SESSION_KEY, undefined);
  assert.ok(!/SESSION_KEY"\s*:/.test(text('demo')), 'no SESSION_KEY value in the file');
});

test('F4 the demo sets USAGE_LIMITS to the Workers Free daily limits and BUSY_SHARE to 0.8', () => {
  const v = conf('demo').vars || {};
  const limits = typeof v.USAGE_LIMITS === 'string' ? JSON.parse(v.USAGE_LIMITS) : v.USAGE_LIMITS;
  assert.deepEqual(limits, { workerRequests: 100000, doRequests: 100000, rowsWritten: 100000, rowsRead: 5000000 });
  assert.equal(Number(v.BUSY_SHARE), 0.8);
});

test('F4 the demo runs the admin delete cron every minute, as staging does', () => {
  assert.deepEqual(conf('demo').triggers?.crons, ['* * * * *']);
  assert.deepEqual(conf('demo').triggers?.crons, conf('staging').triggers?.crons);
});
