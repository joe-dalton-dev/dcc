// SPEC G1-AC6: the guided tour through `createHandler(deps)` (src/worker/index.js) with a fake env.ASSETS.
// - APP=demo: `/tour/` and `/tour/tour.css` (and the tour's images) are served through ASSETS with the E1 headers.
// - APP=holding: `/tour/` answers 404 (the holding app keeps refusing everything but its own files).
// The shared fake (tests/support/worker-fixtures.mjs `siteAssets`) holds a fixed list of dist/site files without the
// tour, so this file builds its own fake with the same behaviour over SITE_FILES plus the tour's files; the shared
// fixture is not changed. Every file answers `FILE:<path>`.
// Every test name starts with the AC id it checks. Run: node --test tests/unit/g1-routing.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEAM,
  AUD_TABLE,
  AUD_STAGING,
  NOW,
  SITE_FILES,
  assertE1,
  certs,
  ctx,
  fileBody,
  genKey,
  load,
  need,
  token,
} from '../support/worker-fixtures.mjs';

const indexMod = await load('../../src/worker/index.js', import.meta.url);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);

// The image name is the fake's own: the routing does not depend on it.
const TOUR_FILES = ['/tour/index.html', '/tour/tour.css', '/tour/img/step-1.png'];

/** Like `siteAssets()` (Cloudflare static assets, auto-trailing-slash), over dist/site with the tour in it. */
function tourAssets() {
  const calls = [];
  const files = new Set([...SITE_FILES, ...TOUR_FILES]);
  const dirs = new Set([...files].map((f) => f.slice(0, f.lastIndexOf('/') + 1)));
  const base = { 'Cache-Control': 'public, max-age=3600', ETag: '"v1"' };
  const type = (p) =>
    p.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : p.endsWith('.css')
        ? 'text/css'
        : p.endsWith('.png')
          ? 'image/png'
          : 'application/octet-stream';
  return {
    calls,
    async fetch(input, init) {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const pathname = new URL(req.url).pathname;
      calls.push({ url: req.url, method: req.method, pathname });
      const file = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
      if (!files.has(file) && dirs.has(`${pathname}/`) && files.has(`${pathname}/index.html`)) {
        return new Response(null, { status: 307, headers: { ...base, Location: `${pathname}/` } });
      }
      if (!files.has(file)) {
        return new Response('Not found', { status: 404, headers: { ...base, 'Content-Type': 'text/plain' } });
      }
      return new Response(req.method === 'HEAD' ? null : fileBody(file), {
        status: 200,
        headers: { ...base, 'Content-Type': type(file) },
      });
    },
  };
}

let KEY;
before(async () => {
  KEY = await genKey('kid-g1-routing');
});
const AUD = { table: AUD_TABLE, staging: AUD_STAGING };
const PRIVATE = (site) => site === 'table' || site === 'staging';

async function get(site, app, path, { more = {}, method = 'GET', signed = true } = {}) {
  const c = certs(TEAM, [KEY]);
  const handler = createHandler({ fetch: c.fetch, now: () => NOW });
  const env = { SITE: site, APP: app, ASSETS: tourAssets(), ...more };
  if (PRIVATE(site)) {
    env.ACCESS_TEAM_DOMAIN = TEAM;
    env.ACCESS_AUD = AUD[site];
  }
  const headers =
    PRIVATE(site) && signed ? { 'Cf-Access-Jwt-Assertion': await token(KEY, {}, {}, { aud: AUD[site] }) } : {};
  const res = await handler(new Request(`https://example.test${path}`, { method, headers }), env, ctx());
  return { res, env, text: method === 'HEAD' ? '' : await res.text() };
}

const DEMO_ROUTES = {
  '/tour/': '/tour/index.html',
  '/tour/tour.css': '/tour/tour.css',
  '/tour/img/step-1.png': '/tour/img/step-1.png',
};

// ---------------------------------------------------------------- APP=demo (the demo, and staging which runs it)
for (const site of ['demo', 'staging']) {
  for (const [path, file] of Object.entries(DEMO_ROUTES)) {
    test(`G1-AC6 ${site} APP=demo serves ${path} (${file}) through ASSETS with the E1 headers`, async () => {
      const { res, env, text } = await get(site, 'demo', path);
      assert.equal(res.status, 200, path);
      assert.equal(text, fileBody(file), `${path} served the wrong file`);
      assert.ok(
        env.ASSETS.calls.some((c) => c.pathname === path || c.pathname === file),
        'served through ASSETS',
      );
      assertE1(res, site, path);
    });
  }
}

test('G1-AC6 demo APP=demo: HEAD /tour/ is served with the E1 headers', async () => {
  const { res } = await get('demo', 'demo', '/tour/', { method: 'HEAD' });
  assert.equal(res.status, 200);
  assertE1(res, 'demo', '/tour/');
});

test('G1-AC6 E2-AC2 demo APP=demo: POST /tour/ is 405 with Allow: GET, HEAD and no asset fetched', async () => {
  const { res, env } = await get('demo', 'demo', '/tour/', { method: 'POST' });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
  assert.equal(env.ASSETS.calls.length, 0);
  assertE1(res, 'demo', '/tour/');
});

test('G1-AC6 E2-AC3 demo APP=demo with MAINTENANCE on: /tour/ gives 503 and the maintenance page', async () => {
  const { res, text } = await get('demo', 'demo', '/tour/', { more: { MAINTENANCE: 'on' } });
  assert.equal(res.status, 503);
  assert.equal(text, fileBody('/maintenance.html'));
  assertE1(res, 'demo', '/tour/');
});

test('G1-AC6 E3 staging APP=demo: /tour/ without an Access token is 403 and no asset is fetched', async () => {
  const { res, env } = await get('staging', 'demo', '/tour/', { signed: false });
  assert.equal(res.status, 403);
  assert.equal(env.ASSETS.calls.length, 0);
  assertE1(res, 'staging', '/tour/');
});

// ---------------------------------------------------------------- APP=holding: the tour is refused
for (const site of ['demo', 'table']) {
  test(`G1-AC6 ${site} APP=holding: /tour/ and its files are 404 with the E1 headers`, async () => {
    for (const path of ['/tour/', '/tour', '/tour/index.html', '/tour/tour.css', '/tour/img/step-1.png']) {
      const { res, text } = await get(site, 'holding', path);
      assert.equal(res.status, 404, `${path} must be 404 on the holding app, got ${res.status}`);
      assert.ok(!text.startsWith('FILE:'), `${path}: no file body on a 404 (${text.slice(0, 40)})`);
      assertE1(res, site, path);
    }
  });
}
