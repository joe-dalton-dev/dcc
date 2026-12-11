// Unit tests for SPEC workstream E1 (security headers): `securityHeaders(site)` from src/worker/headers.js, and the
// headers on every response of the Worker handler (src/worker/index.js `createHandler(deps)`), whatever its status.
// Expected values are copied from docs/SPEC.md "E1. Security headers". Every test name starts with the AC id it checks.
// Run: node --test tests/unit/worker-headers.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_HEADERS,
  PRIVATE_EXTRA,
  DEMO_EXTRA,
  TEAM,
  AUD_TABLE,
  AUD_STAGING,
  NOW,
  assertE1,
  assertNoCors,
  assets,
  certs,
  ctx,
  genKey,
  load,
  need,
  token,
} from '../support/worker-fixtures.mjs';

const headersMod = await load('../../src/worker/headers.js', import.meta.url);
const indexMod = await load('../../src/worker/index.js', import.meta.url);
const securityHeaders = (site) => need(headersMod, 'securityHeaders', 'src/worker/headers.js')(site);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);

let KEY;
before(async () => {
  KEY = await genKey('kid-headers');
});

/** A handler with a fake certs endpoint for the given site, and an env for it. */
function setup(site, { maintenance, extra } = {}) {
  const c = certs(TEAM, [KEY]);
  const handler = createHandler({ fetch: c.fetch, now: () => NOW });
  // APP (F1-AC8): the E tests run the demo app, which serves every path through ASSETS unchanged
  const env = { SITE: site, APP: 'demo', ASSETS: assets(extra) };
  if (site === 'table' || site === 'staging') {
    env.ACCESS_TEAM_DOMAIN = TEAM;
    env.ACCESS_AUD = site === 'table' ? AUD_TABLE : AUD_STAGING;
  }
  if (maintenance) env.MAINTENANCE = maintenance;
  return { handler, env };
}
async function authed(site, init = {}) {
  if (site !== 'table' && site !== 'staging') return init.headers || {};
  const t = await token(KEY, {}, {}, { aud: site === 'table' ? AUD_TABLE : AUD_STAGING });
  return { ...(init.headers || {}), 'Cf-Access-Jwt-Assertion': t };
}
async function call(site, path, init = {}, opts = {}) {
  const { handler, env } = setup(site, opts);
  const headers = init.noToken ? init.headers || {} : await authed(site, init);
  const res = await handler(
    new Request(`https://example.test${path}`, { method: init.method || 'GET', headers }),
    env,
    ctx(),
  );
  return { res, env };
}

// ---------------------------------------------------------------- securityHeaders(site)
test('E1-AC1 E1-AC5: securityHeaders("demo") is exactly the eight E1 headers plus the demo Cache-Control', () => {
  assert.deepEqual({ ...securityHeaders('demo') }, { ...BASE_HEADERS, ...DEMO_EXTRA });
});

for (const site of ['table', 'staging']) {
  test(`E1-AC2: securityHeaders("${site}") is the eight E1 headers plus Cache-Control no-store and X-Robots-Tag`, () => {
    assert.deepEqual({ ...securityHeaders(site) }, { ...BASE_HEADERS, ...PRIVATE_EXTRA });
  });
}

test('E1-AC1: securityHeaders returns a plain object of string values', () => {
  for (const site of ['demo', 'table', 'staging']) {
    const h = securityHeaders(site);
    assert.equal(Object.getPrototypeOf(h), Object.prototype, `${site}: plain object`);
    for (const [k, v] of Object.entries(h)) assert.equal(typeof v, 'string', `${site}: ${k} is a string`);
  }
});

test('E1-AC2: the demo headers carry no X-Robots-Tag', () => {
  const names = Object.keys(securityHeaders('demo')).map((k) => k.toLowerCase());
  assert.ok(!names.includes('x-robots-tag'));
});

test("E1-AC5: every site's Cache-Control includes no-transform", () => {
  for (const site of ['demo', 'table', 'staging', undefined]) {
    const cc = securityHeaders(site)['Cache-Control'] ?? '';
    assert.ok(
      cc
        .split(',')
        .map((x) => x.trim())
        .includes('no-transform'),
      `${site}: ${cc}`,
    );
  }
});

test("E1-AC5: on the demo the assets binding's Cache-Control is replaced by the no-transform value", async () => {
  const { res } = await call('demo', '/');
  assert.equal(res.headers.get('Cache-Control'), DEMO_EXTRA['Cache-Control']);
});

test('E1-AC3: securityHeaders never lists an Access-Control-* header', () => {
  for (const site of ['demo', 'table', 'staging']) {
    const cors = Object.keys(securityHeaders(site)).filter((k) => k.toLowerCase().startsWith('access-control-'));
    assert.deepEqual(cors, [], site);
  }
});

// ---------------------------------------------------------------- every response from the handler
const CASES = [
  ['200 GET', '/', {}, {}, 200],
  ['200 HEAD', '/', { method: 'HEAD' }, {}, 200],
  ['200 css', '/site.css', {}, {}, 200],
  ['304', '/cached', {}, {}, 304],
  ['404', '/nope', {}, {}, 404],
  ['405 POST', '/', { method: 'POST' }, {}, 405],
  ['405 OPTIONS', '/', { method: 'OPTIONS' }, {}, 405],
  ['503 maintenance', '/', {}, { maintenance: 'on' }, 503],
];

for (const site of ['demo', 'table', 'staging']) {
  for (const [label, path, init, opts, status] of CASES) {
    test(`E1-AC1 E1-AC2: ${site} ${label} carries every E1 header${site === 'demo' ? '' : ' and the private extras'}`, async () => {
      const { res } = await call(site, path, init, opts);
      assert.equal(res.status, status, `${site} ${label} status`);
      assertE1(res, site, `${site} ${label}`);
    });
  }
}

for (const site of ['table', 'staging']) {
  test(`E1-AC1 E1-AC2: ${site} 403 (no Access token) carries every E1 header and the private extras`, async () => {
    const { res } = await call(site, '/', { noToken: true });
    assert.equal(res.status, 403);
    assertE1(res, site, `${site} 403`);
  });
  test(`E1-AC1 E1-AC2: ${site} 403 for a forged token carries every E1 header and the private extras`, async () => {
    const { res } = await call(site, '/', { noToken: true, headers: { 'Cf-Access-Jwt-Assertion': 'a.b.c' } });
    assert.equal(res.status, 403);
    assertE1(res, site, `${site} 403 forged`);
  });
}

test('E1-AC1: a 500 for an unknown SITE carries every E1 header', async () => {
  for (const SITE of [undefined, 'production']) {
    const handler = createHandler({ fetch: certs(TEAM, []).fetch, now: () => NOW });
    const env = { ASSETS: assets() };
    if (SITE !== undefined) env.SITE = SITE;
    const res = await handler(new Request('https://example.test/'), env, ctx());
    assert.equal(res.status, 500, `SITE=${SITE}`);
    for (const [name, value] of Object.entries(BASE_HEADERS)) assert.equal(res.headers.get(name), value, name);
    assertNoCors(res, `SITE=${SITE}`);
  }
});

// ---------------------------------------------------------------- values from the assets binding are replaced
for (const site of ['table', 'staging']) {
  test(`E1-AC2: on ${site} the assets binding's Cache-Control and X-Robots-Tag are replaced, not added to`, async () => {
    const { res } = await call(site, '/');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store, no-transform');
    assert.equal(res.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  });
}

test('E1-AC1: weaker security headers from the assets binding are replaced by the E1 values', async () => {
  const weak = {
    'Content-Security-Policy': 'default-src *',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'unsafe-url',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };
  for (const site of ['demo', 'table']) {
    const { res } = await call(site, '/', {}, { extra: weak });
    assert.equal(res.status, 200);
    assertE1(res, site, `${site} with weak asset headers`);
  }
});

// ---------------------------------------------------------------- no CORS
for (const site of ['demo', 'table', 'staging']) {
  test(`E1-AC3: ${site} sends no Access-Control-* header when the request carries Origin`, async () => {
    const origin = { Origin: 'https://evil.example' };
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST']) {
      const { res } = await call(site, '/', {
        method,
        headers: { ...origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'x-a' },
      });
      assertNoCors(res, `${site} ${method}`);
    }
    const { res } = await call(site, '/', { noToken: true, headers: origin });
    assertNoCors(res, `${site} no token`);
  });
}

test('E1-AC3: an Access-Control-Allow-Origin header from the assets binding never reaches the response', async () => {
  for (const site of ['demo', 'table']) {
    const { res } = await call(
      site,
      '/',
      { headers: { Origin: 'https://evil.example' } },
      { extra: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Credentials': 'true' } },
    );
    assert.equal(res.status, 200);
    assertNoCors(res, site);
  }
});
