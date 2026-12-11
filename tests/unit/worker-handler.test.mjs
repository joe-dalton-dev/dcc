// Unit tests for SPEC workstream E2 (requests the Worker accepts) and the handler side of E3 (Access on table and
// staging), through `createHandler(deps)` and the default export of src/worker/index.js. env.ASSETS is a fake that
// records its calls; deps.fetch is a fake Access certs endpoint; deps.now is fixed. No network.
// Every test name starts with the AC id it checks.
// Run: node --test tests/unit/worker-handler.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEAM,
  AUD_TABLE,
  AUD_STAGING,
  NOW,
  HOLDING_BODY,
  MAINT_BODY,
  assertE1,
  assets,
  certs,
  ctx,
  genKey,
  load,
  need,
  token,
} from '../support/worker-fixtures.mjs';

const indexMod = await load('../../src/worker/index.js', import.meta.url);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);

let KEY;
before(async () => {
  KEY = await genKey('kid-handler');
});

const AUD = { table: AUD_TABLE, staging: AUD_STAGING };
function setup(site, more = {}) {
  const c = certs(TEAM, [KEY]);
  const handler = createHandler({ fetch: c.fetch, now: () => NOW });
  // APP (F1-AC8): the E tests run the demo app, which serves every path through ASSETS unchanged
  const env = { SITE: site, APP: 'demo', ASSETS: assets() };
  if (site === 'table' || site === 'staging') {
    env.ACCESS_TEAM_DOMAIN = TEAM;
    env.ACCESS_AUD = AUD[site];
  }
  Object.assign(env, more);
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  return { handler, env, certs: c };
}
const good = (site) => token(KEY, {}, {}, { aud: AUD[site] || AUD_TABLE });
const req = (path = '/', init = {}) => new Request(`https://example.test${path}`, init);
const body = async (res) => (await res.text()).trim();
const PRIVATE = ['table', 'staging'];

// ---------------------------------------------------------------- E2-AC1 order of checks
for (const site of PRIVATE) {
  test(`E2-AC1: ${site} checks Access before the method (POST without a token is 403, not 405)`, async () => {
    const { handler, env } = setup(site);
    const res = await handler(req('/', { method: 'POST' }), env, ctx());
    assert.equal(res.status, 403);
    assert.equal(await body(res), 'Forbidden');
    assert.equal(res.headers.get('Allow'), null, 'no Allow header on the 403');
    assert.equal(env.ASSETS.calls.length, 0, 'no asset fetched');
  });

  test(`E2-AC1: ${site} checks Access before maintenance (no token with MAINTENANCE on is 403)`, async () => {
    const { handler, env } = setup(site, { MAINTENANCE: 'on' });
    const res = await handler(req('/'), env, ctx());
    assert.equal(res.status, 403);
    assert.equal(await body(res), 'Forbidden');
    assert.equal(res.headers.get('Retry-After'), null);
    assert.equal(env.ASSETS.calls.length, 0, 'the maintenance page is not served without Access');
  });

  test(`E2-AC1: ${site} with a valid token checks the method next (POST is 405)`, async () => {
    const { handler, env } = setup(site);
    const res = await handler(
      req('/', { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': await good(site) } }),
      env,
      ctx(),
    );
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('Allow'), 'GET, HEAD');
    assert.equal(env.ASSETS.calls.length, 0);
  });

  test(`E2-AC1: ${site} with a valid token checks the method before maintenance (POST is 405 with MAINTENANCE on)`, async () => {
    const { handler, env } = setup(site, { MAINTENANCE: 'on' });
    const res = await handler(
      req('/', { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': await good(site) } }),
      env,
      ctx(),
    );
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('Allow'), 'GET, HEAD');
  });

  test(`E2-AC1 E2-AC3: ${site} with a valid token and MAINTENANCE on gets 503`, async () => {
    const { handler, env } = setup(site, { MAINTENANCE: 'on' });
    const res = await handler(req('/', { headers: { 'Cf-Access-Jwt-Assertion': await good(site) } }), env, ctx());
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('Retry-After'), '3600');
    assert.equal((await res.text()).trim(), MAINT_BODY);
    assertE1(res, site);
  });

  test(`E2-AC1: ${site} serves the static asset last, once Access, method and maintenance pass`, async () => {
    const { handler, env } = setup(site);
    const res = await handler(req('/', { headers: { 'Cf-Access-Jwt-Assertion': await good(site) } }), env, ctx());
    assert.equal(res.status, 200);
    assert.equal(await res.text(), HOLDING_BODY);
    assert.equal(env.ASSETS.calls.length, 1);
    assert.equal(env.ASSETS.calls[0].pathname, '/');
    assert.equal(env.ASSETS.calls[0].method, 'GET');
  });
}

test('E2-AC1: demo checks the method before maintenance (POST is 405 with MAINTENANCE on)', async () => {
  const { handler, env } = setup('demo', { MAINTENANCE: 'on' });
  const res = await handler(req('/', { method: 'POST' }), env, ctx());
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, HEAD');
  assert.equal(res.headers.get('Retry-After'), null);
});

// ---------------------------------------------------------------- E2-AC2 methods
for (const site of ['demo', 'table', 'staging']) {
  test(`E2-AC2: ${site} answers POST, PUT, PATCH, DELETE and OPTIONS with 405, Allow: GET, HEAD and no asset`, async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const { handler, env } = setup(site);
      const headers = site === 'demo' ? {} : { 'Cf-Access-Jwt-Assertion': await good(site) };
      const res = await handler(req('/', { method, headers }), env, ctx());
      assert.equal(res.status, 405, method);
      assert.equal(res.headers.get('Allow'), 'GET, HEAD', method);
      assert.equal(await body(res), 'Method not allowed', method);
      assert.equal(env.ASSETS.calls.length, 0, `${method}: no asset fetched`);
      assertE1(res, site, method);
    }
  });

  test(`E2-AC2: ${site} serves GET and HEAD`, async () => {
    for (const method of ['GET', 'HEAD']) {
      const { handler, env } = setup(site);
      const headers = site === 'demo' ? {} : { 'Cf-Access-Jwt-Assertion': await good(site) };
      const res = await handler(req('/site.css', { method, headers }), env, ctx());
      assert.equal(res.status, 200, method);
      assert.equal(env.ASSETS.calls.length, 1, `${method}: asset fetched once`);
      assert.equal(env.ASSETS.calls[0].pathname, '/site.css');
    }
  });
}

test('E2-AC2: a 404 from the assets binding is passed through', async () => {
  const { handler, env } = setup('demo');
  const res = await handler(req('/missing.html'), env, ctx());
  assert.equal(res.status, 404);
  assertE1(res, 'demo');
});

// ---------------------------------------------------------------- E2-AC3 maintenance
test('E2-AC3: MAINTENANCE=on gives 503, Retry-After: 3600 and the body of /maintenance.html for every other path', async () => {
  for (const path of [
    '/',
    '/index.html',
    '/missing',
    '/maintenance.html',
    '/site.css.map',
    '/fonts/',
    '/fonts/a/b.woff2',
    '/x/site.css',
  ]) {
    const { handler, env } = setup('demo', { MAINTENANCE: 'on' });
    const res = await handler(req(path), env, ctx());
    assert.equal(res.status, 503, path);
    assert.equal(res.headers.get('Retry-After'), '3600', path);
    assert.equal((await res.text()).trim(), MAINT_BODY, path);
    assertE1(res, 'demo', path);
  }
});

test("E2-AC3: MAINTENANCE=on still serves the page's own files (/site.css, /favicon.svg, /fonts/*)", async () => {
  for (const path of ['/site.css', '/favicon.svg', '/fonts/bungee-latin-400-normal.woff2']) {
    const { handler, env } = setup('demo', { MAINTENANCE: 'on' });
    const res = await handler(req(path), env, ctx());
    assert.notEqual(res.status, 503, path); // whatever the assets binding answers
    assert.equal(res.headers.get('Retry-After'), null, path);
    assert.equal(env.ASSETS.calls.length, 1, path);
    assert.equal(env.ASSETS.calls[0].pathname, path);
    assertE1(res, 'demo', path);
  }
});

test('E2-AC3: MAINTENANCE=on also answers HEAD with 503 and Retry-After', async () => {
  const { handler, env } = setup('demo', { MAINTENANCE: 'on' });
  const res = await handler(req('/', { method: 'HEAD' }), env, ctx());
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('Retry-After'), '3600');
});

for (const value of [undefined, '', 'off', 'ON', 'On', ' on', 'on ', 'true', '1', 'yes', 'maintenance']) {
  test(`E2-AC3: MAINTENANCE=${JSON.stringify(value)} means off (the page is served)`, async () => {
    const { handler, env } = setup('demo', { MAINTENANCE: value });
    const res = await handler(req('/'), env, ctx());
    assert.equal(res.status, 200);
    assert.equal(await res.text(), HOLDING_BODY);
    assert.equal(res.headers.get('Retry-After'), null);
  });
}

// ---------------------------------------------------------------- E2-AC4 unknown SITE
for (const SITE of [undefined, '', 'production', 'Demo', 'TABLE', 'demo ', 'staging2']) {
  test(`E2-AC4: SITE=${JSON.stringify(SITE)} gets 500 "Server error" and no asset is fetched`, async () => {
    const { handler, env } = setup('demo', { SITE });
    const res = await handler(req('/'), env, ctx());
    assert.equal(res.status, 500);
    assert.equal(await body(res), 'Server error');
    assert.equal(env.ASSETS.calls.length, 0);
  });
}

test('E2-AC4: an unknown SITE fails closed even with MAINTENANCE on, valid Access vars or a non-GET method', async () => {
  for (const [more, init] of [
    [{ MAINTENANCE: 'on' }, {}],
    [
      { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD_TABLE },
      { headers: { 'Cf-Access-Jwt-Assertion': await good('table') } },
    ],
    [{}, { method: 'POST' }],
  ]) {
    const { handler, env } = setup('demo', { SITE: 'prod', ...more });
    const res = await handler(req('/', init), env, ctx());
    assert.equal(res.status, 500, JSON.stringify(more));
    assert.equal(env.ASSETS.calls.length, 0, JSON.stringify(more));
  }
});

// ---------------------------------------------------------------- E2-AC5 generic bodies
test('E2-AC5: error bodies are the generic text and never echo the request, the token or a reason', async () => {
  const marker = 'zzqMARKERqzz';
  const path = `/${marker}?q=<script>${marker}</script>`;
  const forged = `eyJhbGciOiJub25lIn0.eyJlbWFpbCI6IiR7bWFya2VyfSJ9.${marker}sig`;
  const valid = await good('table');
  const cases = [
    ['table', { headers: { 'Cf-Access-Jwt-Assertion': forged, 'X-Probe': marker } }, 403, 'Forbidden', forged],
    [
      'table',
      { method: 'DELETE', headers: { 'Cf-Access-Jwt-Assertion': valid, 'X-Probe': marker } },
      405,
      'Method not allowed',
      valid,
    ],
    ['demo', { method: 'PUT', headers: { 'X-Probe': marker } }, 405, 'Method not allowed', null],
    ['nope', { headers: { 'X-Probe': marker } }, 500, 'Server error', null],
  ];
  for (const [site, init, status, text, tok] of cases) {
    const { handler, env } = setup(site === 'nope' ? 'demo' : site, site === 'nope' ? { SITE: 'nope' } : {});
    const res = await handler(req(path, init), env, ctx());
    assert.equal(res.status, status, `${site} ${status}`);
    const b = await res.text();
    assert.equal(b.trim(), text, `${site} ${status} body`);
    assert.ok(!b.includes(marker), `${site} ${status}: body echoes the request`);
    const headerText = [...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n');
    assert.ok(!headerText.includes(marker), `${site} ${status}: a header echoes the request`);
    if (tok) {
      assert.ok(!b.includes(tok) && !headerText.includes(tok), `${site} ${status}: the token is echoed`);
      assert.ok(!b.includes(tok.split('.')[2]), `${site} ${status}: the signature is echoed`);
    }
  }
});

// ---------------------------------------------------------------- E3 through the handler
for (const site of PRIVATE) {
  test(`E3-AC1: ${site} reads the token only from Cf-Access-Jwt-Assertion`, async () => {
    const t = await good(site);
    for (const headers of [
      { Cookie: `CF_Authorization=${t}` },
      { Authorization: `Bearer ${t}` },
      { 'Cf-Access-Token': t },
      { 'X-Cf-Access-Jwt-Assertion': t },
    ]) {
      const { handler, env } = setup(site);
      const res = await handler(req('/', { headers }), env, ctx());
      assert.equal(res.status, 403, Object.keys(headers)[0]);
      assert.equal(env.ASSETS.calls.length, 0, Object.keys(headers)[0]);
    }
    const { handler, env } = setup(site);
    const ok = await handler(req('/', { headers: { 'cf-access-jwt-assertion': t } }), env, ctx());
    assert.equal(ok.status, 200, 'the header name is case-insensitive');
  });

  test(`E3-AC1: ${site} refuses a missing, empty or forged token with 403 Forbidden and no asset`, async () => {
    for (const headers of [{}, { 'Cf-Access-Jwt-Assertion': '' }, { 'Cf-Access-Jwt-Assertion': 'forged' }]) {
      const { handler, env } = setup(site);
      const res = await handler(req('/index.html', { headers }), env, ctx());
      assert.equal(res.status, 403, JSON.stringify(headers));
      assert.equal(await body(res), 'Forbidden');
      assert.equal(env.ASSETS.calls.length, 0);
      assertE1(res, site);
    }
  });

  test(`E3-AC1: ${site} checks Access on static files too (site.css without a token is 403)`, async () => {
    const { handler, env } = setup(site);
    const res = await handler(req('/site.css'), env, ctx());
    assert.equal(res.status, 403);
    assert.equal(env.ASSETS.calls.length, 0);
  });

  test(`E3-AC4: ${site} with ACCESS_TEAM_DOMAIN or ACCESS_AUD missing or empty answers every request 403`, async () => {
    const t = await good(site);
    for (const more of [
      { ACCESS_TEAM_DOMAIN: undefined },
      { ACCESS_TEAM_DOMAIN: '' },
      { ACCESS_AUD: undefined },
      { ACCESS_AUD: '' },
      { ACCESS_TEAM_DOMAIN: undefined, ACCESS_AUD: undefined },
    ]) {
      for (const init of [{}, { headers: { 'Cf-Access-Jwt-Assertion': t } }, { method: 'POST' }]) {
        const { handler, env } = setup(site, more);
        const res = await handler(req('/', init), env, ctx());
        assert.equal(res.status, 403, `${JSON.stringify(more)} ${JSON.stringify(init)}`);
        assert.equal(env.ASSETS.calls.length, 0);
        assertE1(res, site);
      }
    }
  });
}

test('E3-AC2: a table token is refused on staging and a staging token on table (audience)', async () => {
  for (const [site, other] of [
    ['staging', 'table'],
    ['table', 'staging'],
  ]) {
    const { handler, env } = setup(site);
    const res = await handler(req('/', { headers: { 'Cf-Access-Jwt-Assertion': await good(other) } }), env, ctx());
    assert.equal(res.status, 403, `${other} token on ${site}`);
  }
});

test('E3-AC5: the demo runs no Access check and ignores the Access variables', async () => {
  const { handler, env, certs: c } = setup('demo', { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD_TABLE });
  const res = await handler(req('/'), env, ctx());
  assert.equal(res.status, 200);
  assert.equal(await res.text(), HOLDING_BODY);
  const forged = await handler(req('/', { headers: { 'Cf-Access-Jwt-Assertion': 'forged' } }), env, ctx());
  assert.equal(forged.status, 200, 'a token header changes nothing on the demo');
  assert.equal(c.state.calls.length, 0, 'the Access key set is never fetched on the demo');
  assertE1(res, 'demo');
});

test('E3-AC5: the demo with empty Access variables still serves', async () => {
  const { handler, env } = setup('demo', { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' });
  const res = await handler(req('/'), env, ctx());
  assert.equal(res.status, 200);
});

// ---------------------------------------------------------------- default export
test('E2-AC2: the default export has fetch(request, env, ctx) and serves the demo', async () => {
  if (indexMod.error) throw new Error(`cannot load src/worker/index.js: ${indexMod.error.message}`);
  const worker = indexMod.mod.default;
  assert.equal(typeof worker?.fetch, 'function', 'export default { fetch }');
  const env = { SITE: 'demo', APP: 'demo', ASSETS: assets() };
  const res = await worker.fetch(req('/'), env, ctx());
  assert.equal(res.status, 200);
  assertE1(res, 'demo');
  const res405 = await worker.fetch(req('/', { method: 'POST' }), env, ctx());
  assert.equal(res405.status, 405);
});

test('E2-AC4: the default export fails closed for an unknown SITE', async () => {
  if (indexMod.error) throw new Error(`cannot load src/worker/index.js: ${indexMod.error.message}`);
  const env = { SITE: 'x', ASSETS: assets() };
  const res = await indexMod.mod.default.fetch(req('/'), env, ctx());
  assert.equal(res.status, 500);
  assert.equal(env.ASSETS.calls.length, 0);
});

test('E3-AC1: the default export refuses table requests without a token (no network needed)', async () => {
  if (indexMod.error) throw new Error(`cannot load src/worker/index.js: ${indexMod.error.message}`);
  const env = { SITE: 'table', ASSETS: assets(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD_TABLE };
  const res = await indexMod.mod.default.fetch(req('/'), env, ctx());
  assert.equal(res.status, 403);
  assert.equal(env.ASSETS.calls.length, 0);
});

// ---------------------------------------------------------------- E2-AC6 (review finding M1, added by the lead)
for (const site of ['demo', 'table', 'staging']) {
  test(`E2-AC6: ${site} answers 500 with every header when the assets binding throws or is missing`, async () => {
    for (const assets of [
      { fetch: () => Promise.reject(new Error('boom')) },
      {
        fetch: () => {
          throw new Error('boom');
        },
      },
      undefined,
    ]) {
      const { handler, env } = setup(site);
      env.ASSETS = assets;
      const headers = site === 'demo' ? {} : { 'Cf-Access-Jwt-Assertion': await good(site) };
      const res = await handler(req('/', { headers }), env, ctx());
      assert.equal(res.status, 500);
      assert.equal(await body(res), 'Server error');
      assertE1(res, site);
    }
  });
}
