// SPEC F1-AC8: routing by env.APP through `createHandler(deps)` (src/worker/index.js), with a fake env.ASSETS holding
// dist/site (tests/support/worker-fixtures.mjs `siteAssets`, every file answers `FILE:<path>`).
// - APP=demo serves `/` (the home page), `/builder/`, `/tracker/` and their files through ASSETS.
// - APP=holding serves holding.html at `/` plus site.css, favicon.svg, /fonts/* and the maintenance page; 404 otherwise.
// - E1 (headers), E2-AC3 (maintenance) and E3 (Access on table and staging) apply on every route.
// Test writer's reading (open question in the F1 test report): APP missing or not exactly `demo` fails safe, as
// `holding`; at the least it never serves the tools.
// Every test name starts with the AC id it checks. Run: node --test tests/unit/worker-routing.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEAM,
  AUD_TABLE,
  AUD_STAGING,
  NOW,
  assertE1,
  certs,
  ctx,
  fileBody,
  genKey,
  load,
  need,
  siteAssets,
  token,
} from '../support/worker-fixtures.mjs';

const indexMod = await load('../../src/worker/index.js', import.meta.url);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);

let KEY;
before(async () => {
  KEY = await genKey('kid-routing');
});
const AUD = { table: AUD_TABLE, staging: AUD_STAGING };
const PRIVATE = (site) => site === 'table' || site === 'staging';

function setup(site, app, more = {}) {
  const c = certs(TEAM, [KEY]);
  const handler = createHandler({ fetch: c.fetch, now: () => NOW });
  const env = { SITE: site, ASSETS: siteAssets() };
  if (app !== undefined) env.APP = app;
  if (PRIVATE(site)) {
    env.ACCESS_TEAM_DOMAIN = TEAM;
    env.ACCESS_AUD = AUD[site];
  }
  Object.assign(env, more);
  return { handler, env };
}
async function get(site, app, path, { more, method = 'GET', signed = true } = {}) {
  const { handler, env } = setup(site, app, more);
  const headers =
    PRIVATE(site) && signed ? { 'Cf-Access-Jwt-Assertion': await token(KEY, {}, {}, { aud: AUD[site] }) } : {};
  const res = await handler(new Request(`https://example.test${path}`, { method, headers }), env, ctx());
  return { res, env, text: method === 'HEAD' ? '' : await res.text() };
}

// The demo app's pages and files: request path -> the file it serves
const DEMO_ROUTES = {
  '/': '/index.html',
  '/builder/': '/builder/index.html',
  '/tracker/': '/tracker/index.html',
  '/builder/builder.js': '/builder/builder.js',
  '/builder/builder.css': '/builder/builder.css',
  '/builder/pdf.css': '/builder/pdf.css',
  '/tracker/tracker.js': '/tracker/tracker.js',
  '/tracker/tracker.css': '/tracker/tracker.css',
  '/js/dcc-rules.js': '/js/dcc-rules.js',
  '/js/dom.js': '/js/dom.js',
  '/vendor/html2canvas.min.js': '/vendor/html2canvas.min.js',
  '/vendor/jspdf.umd.min.js': '/vendor/jspdf.umd.min.js',
  '/site.css': '/site.css',
  '/favicon.svg': '/favicon.svg',
  '/fonts/bungee-latin-400-normal.woff2': '/fonts/bungee-latin-400-normal.woff2',
  '/maintenance.html': '/maintenance.html',
};
// What the holding app still serves
const HOLDING_ROUTES = {
  '/': '/holding.html',
  '/site.css': '/site.css',
  '/favicon.svg': '/favicon.svg',
  '/fonts/bungee-latin-400-normal.woff2': '/fonts/bungee-latin-400-normal.woff2',
  '/fonts/barlow-latin-400-normal.woff2': '/fonts/barlow-latin-400-normal.woff2',
  '/maintenance.html': '/maintenance.html',
};
// Everything the holding app refuses (404), the tools above all
const HOLDING_404 = [
  '/index.html',
  '/builder/',
  '/builder/index.html',
  '/builder/builder.js',
  '/builder/builder.css',
  '/builder/pdf.css',
  '/tracker/',
  '/tracker/index.html',
  '/tracker/tracker.js',
  '/tracker/tracker.css',
  '/js/dcc-rules.js',
  '/js/dom.js',
  '/vendor/jspdf.umd.min.js',
  '/vendor/html2canvas.min.js',
  '/holding.html',
  '/missing',
  '/p/' + 'a'.repeat(64),
];

// ---------------------------------------------------------------- APP=demo
for (const site of ['demo', 'staging']) {
  for (const [path, file] of Object.entries(DEMO_ROUTES)) {
    test(`F1-AC8 ${site} APP=demo serves ${path} (${file}) through ASSETS with the E1 headers`, async () => {
      const { res, env, text } = await get(site, 'demo', path);
      assert.equal(res.status, 200, path);
      assert.equal(text, fileBody(file), `${path} served the wrong file`);
      assert.ok(env.ASSETS.calls.length >= 1, 'served through ASSETS');
      assertE1(res, site, path);
    });
  }
}

test('F1-AC8 demo APP=demo: / is the home page, not the holding page', async () => {
  const { text } = await get('demo', 'demo', '/');
  assert.equal(text, fileBody('/index.html'));
  assert.notEqual(text, fileBody('/holding.html'));
});

test('F1-AC8 E1 demo APP=demo: an unknown path is 404 with the E1 headers', async () => {
  const { res } = await get('demo', 'demo', '/nothing-here.js');
  assert.equal(res.status, 404);
  assertE1(res, 'demo');
});

test('F1-AC8 E2-AC2 demo APP=demo: POST /builder/ is 405 with Allow: GET, HEAD and no asset', async () => {
  const { res, env } = await get('demo', 'demo', '/builder/', { method: 'POST' });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
  assert.equal(env.ASSETS.calls.length, 0);
  assertE1(res, 'demo');
});

test('F1-AC8 demo APP=demo: HEAD /tracker/ is served', async () => {
  const { res } = await get('demo', 'demo', '/tracker/', { method: 'HEAD' });
  assert.equal(res.status, 200);
  assertE1(res, 'demo');
});

test('F1-AC8 E2-AC3 demo APP=demo with MAINTENANCE on: /builder/ and /tracker/ give 503 and the maintenance page', async () => {
  for (const path of ['/', '/builder/', '/tracker/', '/builder/builder.js', '/js/dcc-rules.js']) {
    const { res, text } = await get('demo', 'demo', path, { more: { MAINTENANCE: 'on' } });
    assert.equal(res.status, 503, path);
    assert.equal(res.headers.get('Retry-After'), '3600', path);
    assert.equal(text, fileBody('/maintenance.html'), path);
    assertE1(res, 'demo', path);
  }
});

test("F1-AC8 E2-AC3 demo APP=demo with MAINTENANCE on still serves the maintenance page's own files", async () => {
  for (const path of ['/site.css', '/favicon.svg', '/fonts/bungee-latin-400-normal.woff2']) {
    const { res, text } = await get('demo', 'demo', path, { more: { MAINTENANCE: 'on' } });
    assert.equal(res.status, 200, path);
    assert.equal(text, fileBody(path), path);
  }
});

test('F1-AC8 E3 staging APP=demo: without an Access token every route is 403 and no asset is fetched', async () => {
  for (const path of ['/', '/builder/', '/tracker/', '/js/dcc-rules.js']) {
    const { res, env } = await get('staging', 'demo', path, { signed: false });
    assert.equal(res.status, 403, path);
    assert.equal(env.ASSETS.calls.length, 0, path);
    assertE1(res, 'staging', path);
  }
});

// ---------------------------------------------------------------- APP=holding
for (const site of ['demo', 'table']) {
  for (const [path, file] of Object.entries(HOLDING_ROUTES)) {
    test(`F1-AC8 ${site} APP=holding serves ${path} (${file}) with the E1 headers`, async () => {
      const { res, text } = await get(site, 'holding', path);
      assert.equal(res.status, 200, path);
      assert.equal(text, fileBody(file), `${path} served the wrong file`);
      assertE1(res, site, path);
    });
  }
  test(`F1-AC8 ${site} APP=holding: every other path is 404 with the E1 headers (the tools are not served)`, async () => {
    for (const path of HOLDING_404) {
      const { res, text } = await get(site, 'holding', path);
      assert.equal(res.status, 404, `${path} must be 404 on the holding app, got ${res.status}`);
      assert.ok(!text.startsWith('FILE:'), `${path}: no file body on a 404 (${text.slice(0, 40)})`);
      assertE1(res, site, path);
    }
  });
}

test('F1-AC8 E3 table APP=holding: without an Access token / is 403 and no asset is fetched', async () => {
  const { res, env } = await get('table', 'holding', '/', { signed: false });
  assert.equal(res.status, 403);
  assert.equal(env.ASSETS.calls.length, 0);
  assertE1(res, 'table');
});

test('F1-AC8 E2-AC3 APP=holding with MAINTENANCE on: / gives 503 and the maintenance page', async () => {
  const { res, text } = await get('demo', 'holding', '/', { more: { MAINTENANCE: 'on' } });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('Retry-After'), '3600');
  assert.equal(text, fileBody('/maintenance.html'));
  assertE1(res, 'demo');
});

test('F1-AC8 E2-AC2 APP=holding: POST / is 405', async () => {
  const { res } = await get('demo', 'holding', '/', { method: 'POST' });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
});

// ---------------------------------------------------------------- APP missing or unknown: fail safe
test('F1-AC8 (reading) APP missing is treated as holding: / is the holding page, the tools are 404', async () => {
  const home = await get('demo', undefined, '/');
  assert.equal(home.res.status, 200);
  assert.equal(home.text, fileBody('/holding.html'));
  assertE1(home.res, 'demo');
  for (const path of ['/builder/', '/tracker/', '/js/dcc-rules.js', '/index.html']) {
    const { res } = await get('demo', undefined, path);
    assert.equal(res.status, 404, path);
    assertE1(res, 'demo', path);
  }
});

for (const app of ['', 'Demo', 'DEMO', 'demo ', 'table', 'production', 'tools']) {
  test(`F1-AC8 (reading) APP=${JSON.stringify(app)} never serves the tools or the home page`, async () => {
    for (const path of ['/', '/builder/', '/tracker/', '/js/dcc-rules.js', '/builder/builder.js']) {
      const { res, text } = await get('demo', app, path);
      assert.ok(
        text !== fileBody('/index.html') && !text.startsWith('FILE:/builder/') && !text.startsWith('FILE:/tracker/'),
        `${path} served ${text.slice(0, 40)}`,
      );
      assert.notEqual(text, fileBody('/js/dcc-rules.js'), path);
      assertE1(res, 'demo', path);
    }
  });
}
