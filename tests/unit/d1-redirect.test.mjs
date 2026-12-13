// SPEC D1-AC2 on the handler: a host listed in REDIRECT_HOSTS gets 301 to ORIGIN + path + query for every method,
// with the E1 headers, before any Access check, routing or storage access; unlisted hosts and an empty or unset
// REDIRECT_HOSTS change nothing. Run: node --test tests/unit/d1-redirect.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUD_TABLE, TEAM, assertE1, load, need } from '../support/worker-fixtures.mjs';

const indexMod = await load('../../src/worker/index.js', import.meta.url);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);

const NEW = 'https://dcc.joedalton.us';
const boom = (what) => () => {
  throw new Error(`${what} used`);
};
const ctx = { waitUntil() {}, passThroughOnException() {} };

function setup(over = {}) {
  const fetched = [];
  const handler = createHandler({
    fetch: async (u) => {
      fetched.push(String(u));
      throw new Error('network used');
    },
    now: () => Date.UTC(2031, 0, 1),
  });
  const env = {
    SITE: 'table',
    APP: 'table',
    ORIGIN: NEW,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD_TABLE,
    ASSETS: { fetch: boom('ASSETS') },
    DB: { prepare: boom('DB'), batch: boom('DB') },
    PARTY: { idFromName: boom('PARTY'), get: boom('PARTY') },
    REDIRECT_HOSTS: 'dm.dcc.joedalton.us,table.dcc.joedalton.us',
    ...over,
  };
  return { handler, env, fetched };
}

test('U1-AC3 D1-AC2 each old host gets 301 to ORIGIN + path + query, for every method, with E1 headers', async () => {
  for (const host of ['dm.dcc.joedalton.us', 'table.dcc.joedalton.us'])
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const s = setup();
      const res = await s.handler(new Request(`https://${host}/api/parties?a=1&b=%20x`, { method }), s.env, ctx);
      assert.equal(res.status, 301, method);
      assert.equal(res.headers.get('Location'), `${NEW}/api/parties?a=1&b=%20x`, method);
      assertE1(res, 'table', `${method} redirect`);
      assert.deepEqual(s.fetched, [], `${method}: no Access certs fetched`);
    }
});

test('D1-AC2 the bare path redirects to ORIGIN/', async () => {
  for (const host of ['dm.dcc.joedalton.us', 'table.dcc.joedalton.us']) {
    const s = setup();
    const res = await s.handler(new Request(`https://${host}/`), s.env, ctx);
    assert.equal(res.status, 301, host);
    assert.equal(res.headers.get('Location'), `${NEW}/`, host);
  }
});

test('D1-AC2 a WebSocket upgrade request on the listed host is redirected too, before any routing', async () => {
  const s = setup();
  const res = await s.handler(
    new Request('https://table.dcc.joedalton.us/api/parties/x/ws', {
      headers: { Upgrade: 'websocket', Connection: 'Upgrade', Origin: 'https://table.dcc.joedalton.us' },
    }),
    s.env,
    ctx,
  );
  assert.equal(res.status, 301);
});

test('D1-AC2 U1 the new origin host is not redirected (unsigned request: 403)', async () => {
  const s = setup();
  const res = await s.handler(new Request(`${NEW}/x`), s.env, ctx);
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('Location'), null);
});

for (const [label, value] of [
  ['unset', undefined],
  ['empty', ''],
  ['blank', '  '],
]) {
  test(`D1-AC2 REDIRECT_HOSTS ${label} changes nothing: the old host is not redirected`, async () => {
    const over = value === undefined ? {} : { REDIRECT_HOSTS: value };
    const s = setup(over);
    if (value === undefined) delete s.env.REDIRECT_HOSTS;
    const res = await s.handler(new Request('https://table.dcc.joedalton.us/x'), s.env, ctx);
    assert.notEqual(res.status, 301);
    assert.equal(res.headers.get('Location'), null);
  });
}
