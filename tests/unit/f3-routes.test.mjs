// SPEC F3-AC2, AC3, AC5, AC10 (and E1 on the new routes): the Worker's party routes in src/worker/index.js, run in
// Node through `createHandler(deps)` with a recording fake `env.PARTY` namespace, so the checks the Worker makes
// before any party lookup are seen directly (which namespace methods were called, what reached the object).
// Spec: "HTTP routes" (Origin exactly ORIGIN and Content-Type application/json on every non-GET route, else 403 or
// 415; bodies over 4 KiB 413; error bodies {"error":"<code>"}; OPTIONS 405; no Access-Control-*), F3-AC2 (the id is
// checked against ^[0-9a-f]{64}$ before idFromString), F3-AC3, F3-AC5, and "Interfaces" (the Worker passes the
// checked identity in X-DCC-Role, X-DCC-Seat, X-DCC-Epoch; the object never sees a cookie).
// This file also keeps src/worker/index.js's Node coverage gate (95%, scripts/coverage.mjs) meaningful for F3.
// Readings: tests/support/f3-readings.mjs (R3 roles, R6 body-less routes). A bad id shape answers 404 or 400.
// Every test name starts with its AC id. Run: node --test tests/unit/f3-routes.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { assertE1, ctx, fileBody, load, need, siteAssets } from '../support/worker-fixtures.mjs';
import { ROLE, workerModule } from '../support/f3-readings.mjs';

const indexMod = await load(workerModule('index.js'), import.meta.url);
const tokensMod = await load(workerModule('tokens.js'), import.meta.url);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);
const tok = (name) => need(tokensMod, name, 'src/worker/tokens.js');

const ORIGIN = 'https://dcc.joedalton.us';
const SESSION_KEY = randomBytes(32).toString('base64url');
const OTHER_KEY = randomBytes(32).toString('base64url');
const ID = '0123456789abcdef'.repeat(4);
const ID2 = 'fedcba9876543210'.repeat(4);
const NOW = Date.UTC(2031, 0, 1, 12);
const DAY = 86400000;
let KEY;
before(async () => {
  if (tokensMod.mod) KEY = await tok('importSessionKey')(SESSION_KEY);
});

/** A recording stand-in for the PARTY Durable Object namespace. */
function fakeParty(respond) {
  const calls = { idFromString: [], newUniqueId: 0, idFromName: [], get: [], fetch: [] };
  const id = (s) => ({ toString: () => s, name: undefined, equals: (o) => String(o) === s });
  const ns = {
    calls,
    idFromString(s) {
      calls.idFromString.push(s);
      if (!/^[0-9a-f]{64}$/.test(s)) throw new TypeError('Invalid Durable Object ID');
      return id(s);
    },
    newUniqueId() {
      calls.newUniqueId++;
      return id(randomBytes(32).toString('hex'));
    },
    idFromName(n) {
      calls.idFromName.push(n);
      return id(randomBytes(32).toString('hex'));
    },
    get(i) {
      calls.get.push(String(i));
      return {
        id: i,
        fetch: async (input, init) => {
          const req = input instanceof Request ? new Request(input, init) : new Request(input, init);
          calls.fetch.push({ url: req.url, method: req.method, headers: Object.fromEntries(req.headers) });
          return respond
            ? respond(req)
            : new Response(JSON.stringify({ role: 'gm', crawlerId: null, name: 'Party' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
              });
        },
      };
    },
  };
  return ns;
}
const lookedUp = (p) =>
  p.calls.idFromString.length + p.calls.newUniqueId + p.calls.idFromName.length + p.calls.get.length;

function setup({ now = NOW, respond, more = {} } = {}) {
  const PARTY = fakeParty(respond);
  const env = { SITE: 'demo', APP: 'demo', ORIGIN, SESSION_KEY, ASSETS: siteAssets(), PARTY, ...more };
  return { handler: createHandler({ now: () => now }), env, PARTY };
}
async function call(s, method, path, { headers = {}, body } = {}) {
  const res = await s.handler(new Request(`${ORIGIN}${path}`, { method, headers, body }), s.env, ctx());
  const text = method === 'HEAD' ? '' : await res.text();
  return { res, text };
}
const cookieFor = async (o = {}, key = KEY) =>
  tok('signSession')({ partyId: ID, role: ROLE.gm, seat: 'seatG', epoch: 1, ...o }, key);
const cookieHeader = (value, partyId = ID) => `__Host-dcc-${partyId}=${value}`;
const JSON_CT = { 'Content-Type': 'application/json' };
const good = (extra = {}) => ({ Origin: ORIGIN, ...JSON_CT, ...extra });

function errorBody(r, status, label) {
  assert.equal(r.res.status, status, `${label}: status`);
  assertE1(r.res, 'demo', label, { api: true });
  let j;
  assert.doesNotThrow(
    () => {
      j = JSON.parse(r.text);
    },
    `${label}: error body is JSON (${r.text.slice(0, 60)})`,
  );
  assert.deepEqual(Object.keys(j), ['error'], `${label}: body is {"error":"<code>"}`);
  assert.equal(typeof j.error, 'string');
  return j.error;
}

// The state-changing routes and their small valid bodies (R6: body-less routes have none).
const SESSION_BODY = JSON.stringify({ kind: 'gm', secret: 'Zm9vYmFyYmF6cXV4cXV1eA' });
const ROUTES = [
  ['POST', '/api/parties', undefined],
  ['POST', `/api/parties/${ID}/session`, SESSION_BODY],
  ['POST', `/api/parties/${ID}/links/gm`, undefined],
  ['POST', `/api/parties/${ID}/links/invite`, undefined],
  ['DELETE', `/api/parties/${ID}`, undefined],
];
const WS = `/api/parties/${ID}/ws`;
const BAD_ORIGINS = [
  undefined,
  'null',
  'https://evil.example',
  'http://dcc.joedalton.us',
  'https://dcc.joedalton.us.evil.example',
  'https://evil.dcc.joedalton.us',
  'https://dcc.joedalton.us:8443',
  'https://dcc.joedalton.us/',
  'HTTPS://DCC.JOEDALTON.US',
  `${ORIGIN}, https://evil.example`,
];

// ================================================================ AC3: origin, content type, size, before lookup
for (const [method, path, body] of ROUTES) {
  test(`F3-AC3 ${method} ${path.replace(ID, '<id>')}: a missing or wrong Origin is 403 before any party lookup`, async () => {
    for (const origin of BAD_ORIGINS) {
      const s = setup();
      const headers = { ...JSON_CT, Cookie: cookieHeader(await cookieFor()) };
      if (origin !== undefined) headers.Origin = origin;
      const r = await call(s, method, path, { headers, body });
      errorBody(r, 403, `Origin ${origin}`);
      assert.equal(lookedUp(s.PARTY), 0, `Origin ${origin}: no party lookup`);
      assert.equal(r.res.headers.get('Set-Cookie'), null, 'no cookie set');
    }
  });

  test(`F3-AC3 ${method} ${path.replace(ID, '<id>')}: a missing or non-JSON Content-Type is 415 before any lookup`, async () => {
    for (const ct of [
      undefined,
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data',
      'text/json',
    ]) {
      const s = setup();
      const headers = { Origin: ORIGIN, Cookie: cookieHeader(await cookieFor()) };
      if (ct) headers['Content-Type'] = ct;
      const r = await call(s, method, path, { headers, body: body ?? (method === 'POST' ? '' : undefined) });
      errorBody(r, 415, `Content-Type ${ct}`);
      assert.equal(lookedUp(s.PARTY), 0, `Content-Type ${ct}: no party lookup`);
    }
  });

  test(`F3-AC3 ${method} ${path.replace(ID, '<id>')}: a body over 4 KiB is 413 before any lookup`, async () => {
    for (const size of [4097, 20000, 200000]) {
      const s = setup();
      const big = JSON.stringify({ kind: 'gm', secret: 'x'.repeat(size) });
      const r = await call(s, method, path, { headers: good({ Cookie: cookieHeader(await cookieFor()) }), body: big });
      errorBody(r, 413, `body ${big.length} bytes`);
      assert.equal(lookedUp(s.PARTY), 0, `body ${big.length}: no party lookup`);
    }
  });
}

test('F3-AC3 a WebSocket upgrade with a missing or wrong Origin is 403 before any party lookup', async () => {
  for (const origin of BAD_ORIGINS) {
    const s = setup();
    const headers = { Upgrade: 'websocket', Connection: 'Upgrade', Cookie: cookieHeader(await cookieFor()) };
    if (origin !== undefined) headers.Origin = origin;
    const r = await call(s, 'GET', WS, { headers });
    errorBody(r, 403, `upgrade Origin ${origin}`);
    assert.equal(lookedUp(s.PARTY), 0, `upgrade Origin ${origin}: no party lookup`);
  }
});

test('F3-AC3 control: a well-formed exchange and upgrade do reach the party object', async () => {
  let s = setup();
  await call(s, 'POST', `/api/parties/${ID}/session`, { headers: good(), body: SESSION_BODY });
  assert.deepEqual(s.PARTY.calls.idFromString, [ID], 'the exchange looks the party up by id');
  assert.equal(s.PARTY.calls.fetch.length, 1, 'and calls the object');
  s = setup({ respond: () => new Response(null, { status: 200 }) });
  const headers = {
    Origin: ORIGIN,
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    Cookie: cookieHeader(await cookieFor()),
  };
  await call(s, 'GET', WS, { headers });
  assert.equal(s.PARTY.calls.fetch.length, 1, 'the upgrade reaches the object');
});

test('F3-AC3 OPTIONS is 405 on every API route, with no Access-Control-* header', async () => {
  for (const path of [
    '/api/parties',
    `/api/parties/${ID}/session`,
    `/api/parties/${ID}`,
    `/api/parties/${ID}/me`,
    WS,
  ]) {
    const s = setup();
    const r = await call(s, 'OPTIONS', path, {
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(r.res.status, 405, `OPTIONS ${path}`);
    assertE1(r.res, 'demo', `OPTIONS ${path}`);
    assert.equal(lookedUp(s.PARTY), 0);
  }
});

// ================================================================ AC2: the id shape before idFromString
const BAD_IDS = [
  ID.toUpperCase(),
  ID.slice(1),
  ID + '0',
  'g' + ID.slice(1),
  'party',
  '..%2F' + ID.slice(5),
  ID.slice(0, 63) + '%00',
  ' ' + ID.slice(1),
];
test('F3-AC2 a party id not matching ^[0-9a-f]{64}$ is refused before idFromString (session, me, ws, links, delete)', async () => {
  for (const bad of BAD_IDS) {
    const cases = [
      ['POST', `/api/parties/${bad}/session`, { headers: good(), body: SESSION_BODY }],
      ['GET', `/api/parties/${bad}/me`, { headers: { Cookie: cookieHeader(await cookieFor(), bad) } }],
      ['GET', `/api/parties/${bad}/ws`, { headers: { Origin: ORIGIN, Upgrade: 'websocket' } }],
      ['POST', `/api/parties/${bad}/links/gm`, { headers: good() }],
      ['DELETE', `/api/parties/${bad}`, { headers: good() }],
    ];
    for (const [method, path, opts] of cases) {
      const s = setup();
      const r = await call(s, method, path, opts);
      assert.ok([400, 401, 404].includes(r.res.status), `${method} ${path}: status ${r.res.status}`);
      assertE1(r.res, 'demo', path);
      assert.equal(s.PARTY.calls.idFromString.length, 0, `${method} ${path}: idFromString never called`);
      assert.equal(s.PARTY.calls.get.length, 0, `${method} ${path}: no object reached`);
    }
  }
});

test('F3-AC2 an exchange for a bad id shape is 404 (or 400), never 403, and sets no cookie', async () => {
  for (const bad of BAD_IDS.slice(0, 5)) {
    const s = setup();
    const r = await call(s, 'POST', `/api/parties/${bad}/session`, { headers: good(), body: SESSION_BODY });
    assert.ok([400, 404].includes(r.res.status), `${bad}: ${r.res.status}`);
    assert.equal(r.res.headers.get('Set-Cookie'), null);
  }
});

// ================================================================ AC5, AC10: the cookie, and identity to the object
async function me(s, cookie, extra = {}) {
  return call(s, 'GET', `/api/parties/${ID}/me`, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...extra } });
}

test('F3-AC5 /me with no cookie is 401 and nothing reaches the object', async () => {
  const s = setup();
  const r = await me(s, null);
  errorBody(r, 401, 'no cookie');
  assert.equal(s.PARTY.calls.fetch.length, 0);
});

test('F3-AC5 /me: bad signature, another party, another key or an unknown role is 401; the object never sees it', async () => {
  const good1 = await cookieFor();
  const [v, r, seat, epoch, sig] = good1.split('.');
  const flip = (x, i) => x.slice(0, i) + (x[i] === 'A' ? 'B' : 'A') + x.slice(i + 1);
  const otherKey = await tok('importSessionKey')(OTHER_KEY);
  const cases = {
    'bad signature': cookieHeader([v, r, seat, epoch, flip(sig, 7)].join('.')),
    'role swapped': cookieHeader([v, 'p', seat, epoch, sig].join('.')),
    'unknown role': cookieHeader([v, 'x', seat, epoch, sig].join('.')),
    'another party': cookieHeader(await tok('signSession')({ partyId: ID2, role: ROLE.gm, seat, epoch: 1 }, KEY)),
    'another key': cookieHeader(await cookieFor({}, otherKey)),
    "another party's cookie name": cookieHeader(good1, ID2),
    garbage: cookieHeader('nonsense'),
    empty: cookieHeader(''),
  };
  for (const [why, cookie] of Object.entries(cases)) {
    const s = setup();
    const res = await me(s, cookie);
    errorBody(res, 401, why);
    assert.equal(s.PARTY.calls.fetch.length, 0, `${why}: nothing reaches the object`);
  }
});

test('F3-AC5 F3-AC10 a valid cookie reaches the object as X-DCC-Role, X-DCC-Seat and X-DCC-Epoch, never as a cookie', async () => {
  for (const role of [ROLE.gm, ROLE.player]) {
    const s = setup();
    const value = await cookieFor({ role, seat: `seat${role}`, epoch: 3 });
    const r = await me(s, `other=1; ${cookieHeader(value)}; __Host-dcc-${ID2}=junk`);
    assert.equal(r.res.status, 200, `${role}: forwarded answer passes through`);
    assertE1(r.res, 'demo', `${role} /me`, { api: true });
    assert.equal(s.PARTY.calls.fetch.length, 1);
    const h = s.PARTY.calls.fetch[0].headers;
    assert.equal(h['x-dcc-role'], role);
    assert.equal(h['x-dcc-seat'], `seat${role}`);
    assert.equal(h['x-dcc-epoch'], '3');
    assert.equal(h.cookie, undefined, 'the object never sees a cookie');
    assert.deepEqual(s.PARTY.calls.idFromString, [ID]);
  }
});

test('F3-AC10 X-DCC-* headers sent by the client are never trusted', async () => {
  const forged = { 'X-DCC-Role': ROLE.gm, 'X-DCC-Seat': 'seatG', 'X-DCC-Epoch': '99' };
  // A player cookie plus forged GM headers: the object sees the player.
  let s = setup();
  await me(s, cookieHeader(await cookieFor({ role: ROLE.player, seat: 'seatP', epoch: 2 })), forged);
  const h = s.PARTY.calls.fetch[0].headers;
  assert.deepEqual([h['x-dcc-role'], h['x-dcc-seat'], h['x-dcc-epoch']], [ROLE.player, 'seatP', '2']);
  // No cookie plus forged headers: refused, nothing forwarded.
  s = setup();
  errorBody(await me(s, null, forged), 401, 'forged headers only');
  assert.equal(s.PARTY.calls.fetch.length, 0);
  // An exchange (no session yet) never carries the client's X-DCC-Role to the object.
  s = setup();
  await call(s, 'POST', `/api/parties/${ID}/session`, { headers: good(forged), body: SESSION_BODY });
  for (const c of s.PARTY.calls.fetch) {
    assert.notEqual(c.headers['x-dcc-role'], ROLE.gm, 'forged role not passed on');
    assert.notEqual(c.headers['x-dcc-seat'], 'seatG', 'forged seat not passed on');
  }
  // An upgrade with a player cookie and forged GM headers reaches the object as the player.
  s = setup({ respond: () => new Response(null, { status: 200 }) });
  const value = await cookieFor({ role: ROLE.player, seat: 'seatP', epoch: 2 });
  await call(s, 'GET', WS, {
    headers: { Origin: ORIGIN, Upgrade: 'websocket', Cookie: cookieHeader(value), ...forged },
  });
  const w = s.PARTY.calls.fetch[0].headers;
  assert.deepEqual([w['x-dcc-role'], w['x-dcc-seat'], w['x-dcc-epoch']], [ROLE.player, 'seatP', '2']);
  assert.equal(w.cookie, undefined);
});

test('F3-AC5 a cookie is still valid 7 days later (injected clock); the object decides on the epoch', async () => {
  const value = await cookieFor({ epoch: 1 });
  for (const later of [0, 7 * DAY, 7 * DAY + 1, 300 * DAY]) {
    const s = setup({ now: NOW + later });
    const r = await me(s, cookieHeader(value));
    assert.equal(r.res.status, 200, `${later / DAY} days later`);
    assert.equal(s.PARTY.calls.fetch.length, 1);
  }
});

test('F3-AC4 GM-only routes with a player cookie never reach the object as a GM', async () => {
  const value = await cookieFor({ role: ROLE.player, seat: 'seatP' });
  for (const [method, path] of [
    ['POST', `/api/parties/${ID}/links/gm`],
    ['POST', `/api/parties/${ID}/links/invite`],
    ['DELETE', `/api/parties/${ID}`],
  ]) {
    const s = setup({ respond: () => new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }) });
    const r = await call(s, method, path, { headers: good({ Cookie: cookieHeader(value) }) });
    assert.ok([401, 403].includes(r.res.status), `${method} ${path}: ${r.res.status}`);
    for (const c of s.PARTY.calls.fetch) assert.equal(c.headers['x-dcc-role'], ROLE.player);
  }
});

test('F3-AC4 GM-only routes with no cookie are refused (401 or 403) and set no cookie', async () => {
  for (const [method, path] of [
    ['POST', `/api/parties/${ID}/links/gm`],
    ['POST', `/api/parties/${ID}/links/invite`],
    ['DELETE', `/api/parties/${ID}`],
    ['GET', WS],
  ]) {
    const s = setup();
    const headers = method === 'GET' ? { Origin: ORIGIN, Upgrade: 'websocket' } : good();
    const r = await call(s, method, path, { headers });
    assert.ok([401, 403].includes(r.res.status), `${method} ${path}: ${r.res.status}`);
    assertE1(r.res, 'demo', path);
    assert.equal(r.res.headers.get('Set-Cookie'), null);
    assert.equal(s.PARTY.calls.fetch.length, 0, `${method} ${path}: nothing reaches the object`);
  }
});

// ================================================================ the page route, and E1 on what the object answers
test('F3 GET /p/<id> serves the tracker page with no party lookup (SPEC "HTTP routes")', async () => {
  for (const id of [ID, ID2]) {
    const s = setup();
    const r = await call(s, 'GET', `/p/${id}`);
    assert.equal(r.res.status, 200);
    assert.equal(r.text, fileBody('/tracker/index.html'));
    assertE1(r.res, 'demo', '/p/<id>');
    assert.equal(lookedUp(s.PARTY), 0, 'no party lookup');
  }
});

test('F3-AC3 E1 headers on what the object answers; its Access-Control-* headers are dropped', async () => {
  const s = setup({
    respond: () =>
      new Response('{"error":"not_found"}', {
        status: 404,
        headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Credentials': 'true' },
      }),
  });
  const r = await me(s, cookieHeader(await cookieFor()), { Origin: 'https://evil.example' });
  assert.equal(r.res.status, 404);
  assertE1(r.res, 'demo', 'forwarded 404', { api: true });
});

test('F3-AC3 E1 headers and no Access-Control-* on every refusal, even with Origin set', async () => {
  const s = setup();
  const r = await call(s, 'POST', '/api/parties', { headers: { Origin: 'https://evil.example', ...JSON_CT } });
  assertE1(r.res, 'demo', 'refused create', { api: true });
  for (const name of r.res.headers.keys()) assert.ok(!name.startsWith('access-control-'), name);
});

// ================================================================ lead decisions from review-F3 (SPEC F3, 11 Dec 2026)
// Decision 3: every /api/ response carries Cache-Control: no-store (with E1-AC5's no-transform), on every site.
// Decision 6: SESSION_KEY must decode to at least 32 bytes; otherwise every /api/ route answers 500 `config` and no
// cookie is set or read.
const API_ROUTES = async () => {
  const cookie = cookieHeader(await cookieFor());
  return [
    ['POST', '/api/parties', { headers: good() }],
    ['POST', `/api/parties/${ID}/session`, { headers: good(), body: SESSION_BODY }],
    ['GET', `/api/parties/${ID}/me`, { headers: { Cookie: cookie } }],
    ['POST', `/api/parties/${ID}/links/gm`, { headers: good({ Cookie: cookie }) }],
    ['POST', `/api/parties/${ID}/links/invite`, { headers: good({ Cookie: cookie }) }],
    ['DELETE', `/api/parties/${ID}`, { headers: good({ Cookie: cookie }) }],
    ['GET', WS, { headers: { Origin: ORIGIN, Upgrade: 'websocket', Connection: 'Upgrade', Cookie: cookie } }],
  ];
};

test('F3-AC3 (review-F3) every /api/ answer on the demo carries Cache-Control no-store: forwarded, refused, 405', async () => {
  const answers = [
    () => new Response(JSON.stringify({ role: 'gm', crawlerId: null, name: 'P' }), { status: 200 }),
    () =>
      new Response(JSON.stringify({ role: 'gm' }), {
        status: 200,
        headers: { 'Cache-Control': 'public, max-age=86400', 'Content-Type': 'application/json' },
      }),
    () => new Response('{"error":"not_found"}', { status: 404, headers: { 'Cache-Control': 'max-age=600' } }),
  ];
  for (const respond of answers) {
    for (const [method, path, opts] of await API_ROUTES()) {
      if (path === WS) continue; // a forwarded 200 to an upgrade is not a WebSocket answer
      const s = setup({ respond });
      const r = await call(s, method, path, opts);
      assert.equal(r.res.headers.get('Cache-Control'), 'no-store, no-transform', `${method} ${path}: ${r.res.status}`);
      assertE1(r.res, 'demo', `${method} ${path}`, { api: true });
    }
  }
  // refusals before the object: bad Origin, no cookie, OPTIONS, an unknown /api/ path
  const s = setup();
  for (const [method, path, headers] of [
    ['POST', '/api/parties', { Origin: 'https://evil.example', ...JSON_CT }],
    ['GET', `/api/parties/${ID}/me`, {}],
    ['OPTIONS', '/api/parties', {}],
    ['GET', '/api/nothing-here', {}],
    ['GET', `/api/parties/${ID.toUpperCase()}/me`, {}],
  ]) {
    const r = await call(s, method, path, { headers });
    assert.ok(r.res.status >= 400, `${method} ${path}: ${r.res.status}`);
    assert.equal(r.res.headers.get('Cache-Control'), 'no-store, no-transform', `${method} ${path}`);
  }
});

test('F3-AC3 (review-F3) only /api/ is no-store: the demo page route keeps E1-AC5 public Cache-Control', async () => {
  const s = setup();
  const page = await call(s, 'GET', `/p/${ID}`);
  assert.equal(page.res.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate, no-transform');
});

for (const [why, bad] of [
  ['16 bytes', randomBytes(16).toString('base64url')],
  ['31 bytes', randomBytes(31).toString('base64url')],
  ['empty', ''],
  ['missing', undefined],
]) {
  test(`F3-AC5 (review-F3) SESSION_KEY ${why}: every /api/ route answers 500 config, sets no cookie, reaches no party`, async () => {
    for (const [method, path, opts] of await API_ROUTES()) {
      const s = setup({ more: { SESSION_KEY: bad } });
      const r = await call(s, method, path, opts);
      const code = errorBody(r, 500, `${why}: ${method} ${path}`);
      assert.equal(code, 'config', `${why}: ${method} ${path}`);
      assert.equal(r.res.headers.get('Set-Cookie'), null, `${why}: ${method} ${path}: no cookie`);
      assert.equal(lookedUp(s.PARTY), 0, `${why}: ${method} ${path}: no party lookup`);
      assert.equal(s.PARTY.calls.fetch.length, 0, `${why}: ${method} ${path}: nothing reaches a party`);
    }
  });
}

test('F3-AC5 (review-F3) a cookie signed with a short SESSION_KEY is never read: /me answers 500 config', async () => {
  const short = randomBytes(16).toString('base64url');
  const hmacB64 = (text) => createHmac('sha256', Buffer.from(short, 'base64url')).update(text).digest('base64url');
  for (const macRole of ['g', 'gm']) {
    const value = `1.g.seatG.1.${hmacB64(`1|${ID}|${macRole}|seatG|1`)}`;
    const s = setup({ more: { SESSION_KEY: short } });
    const r = await me(s, cookieHeader(value));
    assert.equal(errorBody(r, 500, `short-key cookie (${macRole})`), 'config');
    assert.equal(s.PARTY.calls.fetch.length, 0, 'nothing reaches the object');
  }
});

test('F3-AC5 (review-F3) a SESSION_KEY of 32 bytes or more works; pages are served whatever the key', async () => {
  for (const n of [32, 48, 64]) {
    const b64 = randomBytes(n).toString('base64url');
    const s = setup({ more: { SESSION_KEY: b64 } });
    const value = await cookieFor({}, await tok('importSessionKey')(b64));
    const r = await me(s, cookieHeader(value));
    assert.equal(r.res.status, 200, `${n} bytes: ${r.res.status} ${r.text.slice(0, 60)}`);
    assert.equal(s.PARTY.calls.fetch.length, 1, `${n} bytes: the cookie is read and the object called`);
  }
  const s = setup({ more: { SESSION_KEY: randomBytes(8).toString('base64url') } });
  const page = await call(s, 'GET', `/p/${ID}`);
  assert.equal(page.res.status, 200, 'the page route is not an /api/ route');
  assert.equal(page.text, fileBody('/tracker/index.html'));
});
