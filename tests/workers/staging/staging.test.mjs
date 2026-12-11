// SPEC E1, E2, E3, F1-AC8 and the F3 HTTP routes' refusals in the Workers runtime on the staging configuration:
// SITE=staging, APP=demo (SPEC F "Decisions": staging runs the demo app in Phase 2), behind Access, with the party
// Durable Objects. Every request goes through the real Worker; the Access key set comes from a stub of the runtime's
// fetch (../access.mjs). Every response is checked for the staging E1 headers inside req().
// The tests marked "env:" call the real Worker's default export with this project's bindings plus one change
// (MAINTENANCE set as the secret would set it, an Access variable removed, SITE unknown, an assets binding that
// throws), because those are settings of a deployment, not of a request.
// Run: npx vitest run --project staging (after node build.mjs)
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { assertE1 } from '../../support/worker-fixtures.mjs';
import worker from '../entry.mjs';
import { ORIGIN_OF, bodyText, env, file, genKey, req, stubCerts, token } from '../access.mjs';

const AUD = '9e38f543c8e77683c37e3954e0f608fbf449ea4376e85e9dcf914f4a96ec7070';
const AUD_TABLE = 'e5561b155be14e542934c6de159821740365bd762f4ca140c6fca54c7a3808df';
const ORIGIN = ORIGIN_OF.staging;
const ID_RE = /^[0-9a-f]{64}$/;
let KEY, good;

beforeAll(async () => {
  KEY = await genKey('kid-staging');
  stubCerts([KEY]);
  good = await token(KEY, AUD);
});
afterAll(() => vi.restoreAllMocks());

const get = (path, opts = {}) => req('staging', 'GET', path, { jwt: good, ...opts });
/** An API call with a valid Access token, the staging Origin and a JSON content type unless overridden. */
const api = (method, path, { cookie, origin = ORIGIN, contentType = 'application/json', body, headers = {} } = {}) => {
  const h = { ...headers };
  if (origin !== null) h.Origin = origin;
  if (contentType !== null && method !== 'GET') h['Content-Type'] = contentType;
  if (cookie) h.Cookie = cookie;
  return req('staging', method, path, { jwt: good, headers: h, body });
};
const json = (r) => JSON.parse(r.text);

let addr = 0;
/** A different client per creation, each in its own IPv6 /64 (the F4-AC9 limit is keyed on the /64, SPEC "Lead
 * decisions from review-F4" 4), so the 10 per address per hour limit never refuses setup. */
async function createParty() {
  const r = await api('POST', '/api/parties', {
    headers: { 'CF-Connecting-IP': `2001:db8:5:${(++addr).toString(16)}::1` },
  });
  expect(r.status, r.text).toBe(201);
  const { partyId, gmSecret, inviteSecret } = json(r);
  expect(partyId).toMatch(ID_RE);
  const set = r.res.headers.getSetCookie().find((c) => c.startsWith(`__Host-dcc-${partyId}=`));
  expect(set, 'the creator receives the GM cookie').toBeTruthy();
  return { partyId, gmSecret, inviteSecret, gm: set.split(';')[0] };
}

/** The real Worker's default export, with this project's bindings changed by `over`; `jwt: null` sends no token. */
async function direct(path, over = {}, { method = 'GET', jwt = good } = {}) {
  const headers = new Headers();
  if (jwt !== null) headers.set('Cf-Access-Jwt-Assertion', jwt);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers }), { ...env, ...over }, ctx);
  await waitOnExecutionContext(ctx);
  return { res, status: res.status, text: await bodyText(res, method) };
}

test('the staging project runs with the staging bindings (SITE=staging, APP=demo, Access and PARTY set)', () => {
  expect(env.SITE).toBe('staging');
  expect(env.APP).toBe('demo');
  expect(env.ACCESS_AUD).toBe(AUD);
  expect(env.ORIGIN).toBe(ORIGIN);
  expect(env.PARTY).toBeTruthy();
});

// ================================================================ E3 Access on staging
describe('E3 Access on staging', () => {
  test('E3-AC1 no token, an empty token or a malformed token: 403 Forbidden, static files and the API included', async () => {
    for (const jwt of [undefined, '', 'a.b.c']) {
      for (const path of ['/', '/builder/', '/tracker/tracker.js', '/site.css', '/api/parties/x']) {
        const r = await req('staging', 'GET', path, { jwt });
        expect(r.status, `${path} ${jwt}`).toBe(403);
        expect(r.text).toBe('Forbidden');
      }
    }
  });

  test('E3-AC2 the table audience is refused on staging', async () => {
    const r = await get('/', { jwt: await token(KEY, AUD_TABLE) });
    expect(r.status).toBe(403);
  });

  test('E2-AC1, E3 Access comes first: an unsigned POST /api/parties is 403 Forbidden and creates nothing', async () => {
    const r = await req('staging', 'POST', '/api/parties', {
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    });
    expect(r.status).toBe(403);
    expect(r.text).toBe('Forbidden');
    expect(r.res.headers.getSetCookie()).toEqual([]);
  });

  test('E3-AC4 env: ACCESS_AUD or ACCESS_TEAM_DOMAIN missing or empty means 403 even with a valid token', async () => {
    for (const over of [{ ACCESS_AUD: '' }, { ACCESS_AUD: undefined }, { ACCESS_TEAM_DOMAIN: '' }]) {
      const r = await direct('/', over);
      expect(r.status, JSON.stringify(over)).toBe(403);
      expect(r.text).toBe('Forbidden');
      assertE1(r.res, 'staging', JSON.stringify(over));
    }
  });
});

// ================================================================ F1-AC8 APP=demo behind Access
describe('F1-AC8 APP=demo on staging', () => {
  test('F1-AC8 /, /builder/, /tracker/ and their files are served with a valid token', async () => {
    for (const path of ['/', '/builder/', '/tracker/', '/builder/builder.js', '/tracker/tracker.css', '/js/dom.js']) {
      const r = await get(path);
      expect(r.status, path).toBe(200);
    }
    expect((await get('/')).text).toBe((await file('/')).text);
  });

  test('F1-AC8, F3 GET /p/<id> is the tracker page with no party lookup', async () => {
    const r = await get(`/p/${'0'.repeat(64)}`);
    expect(r.status).toBe(200);
    expect(r.text).toBe((await file('/tracker/')).text);
  });

  test('F1-AC8 an unknown path is a 404 from the assets binding, still with the E1 headers', async () => {
    expect((await get('/nothing-here.html')).status).toBe(404);
  });
});

// ================================================================ E2 methods, F3 HTTP routes' refusals
describe('E2 and F3 refusals on staging', () => {
  test('E2-AC2 a non-GET outside /api/ gets 405 Allow: GET, HEAD', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const r = await req('staging', method, '/builder/', { jwt: good });
      expect(r.status, method).toBe(405);
      expect(r.res.headers.get('Allow')).toBe('GET, HEAD');
      expect(r.text).toBe('Method not allowed');
    }
  });

  test('F3 "HTTP routes" OPTIONS, PUT and PATCH on /api/ get 405 {"error":"method"}, no CORS header', async () => {
    for (const method of ['OPTIONS', 'PUT', 'PATCH']) {
      const r = await api(method, '/api/parties', { headers: { 'Access-Control-Request-Method': 'POST' } });
      expect(r.status, method).toBe(405);
      expect(json(r)).toEqual({ error: 'method' });
    }
  });

  test('F3 an unknown API path or a malformed id is 404 {"error":"not_found"}', async () => {
    for (const [method, path] of [
      ['GET', '/api/nothing'],
      ['GET', '/api/parties'],
      ['GET', `/api/parties/${'A'.repeat(64)}/me`],
      ['GET', `/api/parties/${'a'.repeat(63)}/me`],
      ['POST', `/api/parties/${'a'.repeat(64)}/links/other`],
      ['GET', `/api/parties/${'a'.repeat(64)}/ws`],
    ]) {
      const r = await api(method, path);
      expect(r.status, `${method} ${path}`).toBe(404);
      expect(json(r)).toEqual({ error: 'not_found' });
    }
  });

  test('F3-AC3 POST without the exact staging Origin is 403 {"error":"origin"}; the demo origin is refused', async () => {
    for (const origin of [null, 'https://dcc.joedalton.us', 'https://table.dcc.joedalton.us', `${ORIGIN}/`]) {
      const r = await api('POST', '/api/parties', { origin });
      expect(r.status, String(origin)).toBe(403);
      expect(json(r)).toEqual({ error: 'origin' });
    }
  });

  test('F3-AC3 env: with no ORIGIN binding every POST is refused 403', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${ORIGIN}/api/parties`, {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': good, Origin: ORIGIN, 'Content-Type': 'application/json' },
      }),
      { ...env, ORIGIN: undefined },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'origin' });
  });

  test('F3-AC3 a POST that is not application/json is 415; a body over 4 KiB is 413', async () => {
    for (const contentType of [null, 'text/plain', 'application/x-www-form-urlencoded']) {
      const r = await api('POST', '/api/parties', { contentType, body: '{}' });
      expect(r.status, String(contentType)).toBe(415);
      expect(json(r)).toEqual({ error: 'content_type' });
    }
    const bare = await api('POST', '/api/parties', { contentType: null });
    expect(bare.status, 'no body and no Content-Type').toBe(415);
    const big = await api('POST', '/api/parties', { body: JSON.stringify({ pad: 'x'.repeat(5000) }) });
    expect(big.status).toBe(413);
    expect(json(big)).toEqual({ error: 'too_big' });
  });

  test('F3 a party is created on staging with a valid token, and its cookie works for /me', async () => {
    const p = await createParty();
    const me = await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm });
    expect(me.status).toBe(200);
    expect(json(me).role).toBe('gm');
  });

  test('F3-AC2 a bad session body is 400; a wrong secret is 403', async () => {
    const p = await createParty();
    const path = `/api/parties/${p.partyId}/session`;
    const bad = await api('POST', path, { body: '{"kind":"nope"}' });
    expect(bad.status).toBe(400);
    const miss = await api('POST', path, { body: JSON.stringify({ kind: 'gm', secret: p.inviteSecret }) });
    expect(miss.status).toBe(403);
    const hit = await api('POST', path, { body: JSON.stringify({ kind: 'join', secret: p.inviteSecret }) });
    expect(hit.status).toBe(200);
  });

  test('F3-AC5 a cookie route without a valid cookie is 401; a player on a GM route is 403', async () => {
    const p = await createParty();
    const me = `/api/parties/${p.partyId}/me`;
    expect((await api('GET', me)).status).toBe(401);
    expect((await api('GET', me, { cookie: `__Host-dcc-${p.partyId}=1.g.x.0.forged` })).status).toBe(401);
    const other = await createParty();
    const swapped = `__Host-dcc-${p.partyId}=${other.gm.split('=')[1]}`;
    expect((await api('GET', me, { cookie: swapped })).status, "another party's cookie").toBe(401);
    const hit = await api('POST', `/api/parties/${p.partyId}/session`, {
      body: JSON.stringify({ kind: 'join', secret: p.inviteSecret }),
    });
    const player = hit.res.headers
      .getSetCookie()
      .find((c) => c.startsWith(`__Host-dcc-${p.partyId}=`))
      .split(';')[0];
    const reset = await api('POST', `/api/parties/${p.partyId}/links/invite`, { cookie: player });
    expect(reset.status).toBe(403);
    expect(json(reset)).toEqual({ error: 'forbidden' });
    expect((await api('POST', `/api/parties/${p.partyId}/links/invite`, { cookie: p.gm })).status).toBe(200);
  });

  test('F3 a well-shaped id this namespace never issued is 404 before any lookup', async () => {
    const r = await api('POST', `/api/parties/${'f'.repeat(64)}/session`, {
      body: JSON.stringify({ kind: 'gm', secret: 'x'.repeat(22) }),
    });
    expect(r.status).toBe(404);
    expect(json(r)).toEqual({ error: 'not_found' });
  });

  test('F3 the WebSocket upgrade needs the exact Origin (403) and a cookie (401)', async () => {
    const p = await createParty();
    const ws = `/api/parties/${p.partyId}/ws`;
    const up = { Upgrade: 'websocket', Connection: 'Upgrade' };
    expect((await api('GET', ws, { headers: up, origin: 'https://dcc.joedalton.us', cookie: p.gm })).status).toBe(403);
    expect((await api('GET', ws, { headers: up })).status).toBe(401);
    const ok = await api('GET', ws, { headers: up, cookie: p.gm });
    expect(ok.status).toBe(101);
    ok.res.webSocket.accept();
    ok.res.webSocket.close(1000, 'done');
  });

  test('F3-AC15 the GM deletes the party on staging; the cookie is cleared', async () => {
    const p = await createParty();
    const r = await api('DELETE', `/api/parties/${p.partyId}`, { cookie: p.gm });
    expect([200, 204]).toContain(r.status);
    const cleared = r.res.headers.getSetCookie().find((c) => c.startsWith(`__Host-dcc-${p.partyId}=`));
    expect(cleared.split(';')[0]).toBe(`__Host-dcc-${p.partyId}=`);
  });
});

// ================================================================ E2-AC3 maintenance
describe('E2-AC3 maintenance (env: MAINTENANCE as the secret sets it)', () => {
  test('E2-AC3 MAINTENANCE=on: 503, Retry-After: 3600 and the maintenance page, on pages and on the API', async () => {
    const page = (await file('/maintenance')).text;
    for (const [method, path] of [
      ['GET', '/'],
      ['GET', '/builder/'],
      ['HEAD', '/tracker/'],
      ['GET', '/api/parties/x'],
      ['GET', `/p/${'0'.repeat(64)}`],
      ['GET', '/fonts/'],
    ]) {
      const r = await direct(path, { MAINTENANCE: 'on' }, { method });
      expect(r.status, path).toBe(503);
      expect(r.res.headers.get('Retry-After'), path).toBe('3600');
      if (method === 'GET') expect(r.text, path).toBe(page);
      assertE1(r.res, 'staging', path);
    }
  });

  test("E2-AC3 MAINTENANCE=on: the page's own files (site.css, favicon.svg, /fonts/*) are still served", async () => {
    for (const path of ['/site.css', '/favicon.svg', '/fonts/OFL.txt', '/fonts/barlow-latin-400-normal.woff2']) {
      const r = await direct(path, { MAINTENANCE: 'on' });
      expect(r.status, path).toBe(200);
      expect(r.res.headers.get('Retry-After'), path).toBeNull();
      assertE1(r.res, 'staging', path);
    }
  });

  test('E2-AC1 order: with maintenance on, Access still comes first (403) and the method next (405)', async () => {
    expect((await direct('/', { MAINTENANCE: 'on' }, { jwt: null })).status).toBe(403);
    const r = await direct('/', { MAINTENANCE: 'on' }, { method: 'PUT' });
    expect(r.status).toBe(405);
    expect(r.res.headers.get('Allow')).toBe('GET, HEAD');
  });

  test('E2-AC3 any value but "on" means off', async () => {
    for (const value of ['ON', 'true', '1', '', 'off']) {
      expect((await direct('/', { MAINTENANCE: value })).status, value).toBe(200);
    }
  });
});

// ================================================================ E2-AC4, AC6 failures
describe('E2-AC4, AC6 the Worker fails closed with the E1 headers', () => {
  test('E2-AC4 env: an unknown or missing SITE gets 500 Server error and no asset is served', async () => {
    for (const SITE of ['production', '', undefined, 'DEMO']) {
      const assets = { calls: 0, fetch: () => ((assets.calls += 1), new Response('ASSET')) };
      const r = await direct('/', { SITE, ASSETS: assets });
      expect(r.status, String(SITE)).toBe(500);
      expect(r.text).toBe('Server error');
      expect(assets.calls).toBe(0);
      assertE1(r.res, 'demo', `SITE=${SITE}`);
    }
  });

  test('E2-AC6 env: an assets binding that throws gives 500 Server error with the staging headers', async () => {
    const r = await direct('/builder/', {
      ASSETS: {
        fetch() {
          throw new Error('assets down: secret-detail');
        },
      },
    });
    expect(r.status).toBe(500);
    expect(r.text).toBe('Server error');
    assertE1(r.res, 'staging', 'throwing assets');
  });

  test('E2-AC6 env: a Worker called with no env at all answers 500 Server error with E1 headers', async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${ORIGIN}/`), undefined, ctx);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('Server error');
    assertE1(res, 'demo', 'no env');
  });
});

// ================================================================ F3-AC16 the admin delete (cron)
describe('F3-AC16 admin delete through the cron trigger (docs/RUNBOOK.md)', () => {
  const runCron = async (over) => {
    const ctx = createExecutionContext();
    worker.scheduled(createScheduledController({ cron: '* * * * *' }), { ...env, ...over }, ctx);
    await waitOnExecutionContext(ctx);
  };

  test('F3-AC16 with ADMIN_DELETE_PARTY set to a party id, the next cron run deletes that party', async () => {
    const p = await createParty();
    const keep = await createParty();
    await runCron({ ADMIN_DELETE_PARTY: p.partyId });
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status).toBe(404);
    expect((await api('GET', `/api/parties/${keep.partyId}/me`, { cookie: keep.gm })).status).toBe(200);
  });

  test('F3-AC16 without the secret, with a bad id or with an id of no party, the cron run deletes nothing', async () => {
    const p = await createParty();
    const unused = env.PARTY.newUniqueId().toString();
    for (const ADMIN_DELETE_PARTY of [undefined, '', 'not-an-id', 'f'.repeat(64), p.partyId.toUpperCase(), unused]) {
      await runCron({ ADMIN_DELETE_PARTY });
      expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status).toBe(200);
    }
  });
});

// ================================================================ lead decisions from review-F3 on staging
describe('F3 (review-F3) staging', () => {
  test('F3-AC3 (review-F3) every /api/ answer on staging carries Cache-Control no-store, no-transform', async () => {
    const p = await createParty();
    const id = p.partyId;
    const answers = [
      await api('POST', '/api/parties'),
      await api('POST', `/api/parties/${id}/session`, {
        body: JSON.stringify({ kind: 'join', secret: p.inviteSecret }),
      }),
      await api('POST', `/api/parties/${id}/session`, {
        body: JSON.stringify({ kind: 'join', secret: 'x'.repeat(22) }),
      }),
      await api('GET', `/api/parties/${id}/me`, { cookie: p.gm }),
      await api('GET', `/api/parties/${id}/me`),
      await api('OPTIONS', '/api/parties'),
      await api('GET', '/api/nothing'),
      await api('POST', `/api/parties/${id}/links/invite`, { cookie: p.gm }),
      await api('DELETE', `/api/parties/${id}`, { cookie: p.gm }),
    ];
    for (const a of answers)
      expect(a.res.headers.get('Cache-Control'), `${a.status} ${a.text}`).toBe('no-store, no-transform');
  });

  test('F3-AC2 (review-F3) on staging the miss window is per client (CF-Connecting-IP)', async () => {
    const p = await createParty();
    const ex = (secret, ip) =>
      api('POST', `/api/parties/${p.partyId}/session`, {
        body: JSON.stringify({ kind: 'gm', secret }),
        headers: { 'CF-Connecting-IP': ip },
      });
    for (let i = 0; i < 20; i++)
      expect((await ex(`wrong-secret-${String(i).padStart(9, '0')}`, '203.0.113.5')).status).toBe(403);
    expect((await ex(p.gmSecret, '203.0.113.5')).status).toBe(429);
    expect((await ex(p.gmSecret, '203.0.113.6')).status).toBe(200);
  });

  test('F3-AC5 (review-F3) env: a SESSION_KEY under 32 bytes gives 500 config on /api/ and no cookie', async () => {
    const short = btoa('sixteen-byte-key').replace(/=+$/, '');
    for (const [method, path] of [
      ['POST', '/api/parties'],
      ['GET', `/api/parties/${'a'.repeat(64)}/me`],
    ]) {
      const headers = new Headers({ 'Cf-Access-Jwt-Assertion': good, Origin: ORIGIN });
      if (method === 'POST') headers.set('Content-Type', 'application/json');
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request(`${ORIGIN}${path}`, { method, headers }),
        { ...env, SESSION_KEY: short },
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(res.status, path).toBe(500);
      expect(await res.json()).toEqual({ error: 'config' });
      expect(res.headers.getSetCookie()).toEqual([]);
      assertE1(res, 'staging', `${method} ${path}`);
    }
  });
});
