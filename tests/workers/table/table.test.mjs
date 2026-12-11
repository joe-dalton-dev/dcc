// SPEC E1, E2, E3 and F1-AC8 in the Workers runtime on the table configuration: SITE=table, APP=holding, behind
// Access (ACCESS_TEAM_DOMAIN and ACCESS_AUD as wrangler/table.json sets them, E4-AC5), no Durable Objects. Every
// request goes through the real Worker; the Access key set comes from a stub of the runtime's fetch (../access.mjs).
// Every response is checked for the table's E1 headers (E1-AC1, AC2, AC3, AC5) inside req().
// Run: npx vitest run --project table (after node build.mjs)
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { CERTS_URL, env, file, genKey, req, stubCerts, token } from '../access.mjs';

const AUD = 'e5561b155be14e542934c6de159821740365bd762f4ca140c6fca54c7a3808df';
const AUD_STAGING = '9e38f543c8e77683c37e3954e0f608fbf449ea4376e85e9dcf914f4a96ec7070';
let KEY, OTHER, calls, good;

beforeAll(async () => {
  [KEY, OTHER] = await Promise.all([genKey('kid-table'), genKey('kid-table')]);
  calls = stubCerts([KEY]);
  good = await token(KEY, AUD);
});
afterAll(() => vi.restoreAllMocks());

const get = (path, opts) => req('table', 'GET', path, opts);

test('the table project runs with the table bindings (SITE=table, APP=holding, Access set)', () => {
  expect(env.SITE).toBe('table');
  expect(env.APP).toBe('holding');
  expect(env.ACCESS_AUD).toBe(AUD);
  expect(env.PARTY).toBeUndefined();
});

// ================================================================ E3 Access token check
describe('E3 Access on the table', () => {
  test('E3-AC1 no Cf-Access-Jwt-Assertion header: 403 Forbidden, on a page and on a static file', async () => {
    for (const path of ['/', '/site.css', '/fonts/OFL.txt', '/maintenance.html', '/nothing-here']) {
      const r = await get(path);
      expect(r.status, path).toBe(403);
      expect(r.text, path).toBe('Forbidden');
    }
  });

  test('E3-AC1 an empty token: 403 Forbidden', async () => {
    const r = await get('/', { jwt: '' });
    expect(r.status).toBe(403);
    expect(r.text).toBe('Forbidden');
  });

  test('E3-AC1, AC2 invalid tokens are refused with 403 and a generic body that never echoes the token', async () => {
    const sec = Math.floor(Date.now() / 1000);
    const bad = {
      garbage: 'not-a-jwt',
      'two parts': good.split('.').slice(0, 2).join('.'),
      'bad signature': `${good.split('.').slice(0, 2).join('.')}.${good.split('.')[2].slice(0, -4)}AAAA`,
      'signed by another key with the same kid': await token(OTHER, AUD),
      'unknown kid': await token(KEY, AUD, {}, { kid: 'kid-nobody' }),
      'alg HS256': await token(KEY, AUD, {}, { alg: 'HS256' }),
      'wrong audience (staging)': await token(KEY, AUD_STAGING),
      'wrong issuer': await token(KEY, AUD, { iss: 'https://evil.cloudflareaccess.com' }),
      expired: await token(KEY, AUD, { exp: sec - 10 }),
      'nbf too far ahead': await token(KEY, AUD, { nbf: sec + 3600 }),
    };
    for (const [label, jwt] of Object.entries(bad)) {
      const r = await get('/', { jwt });
      expect(r.status, label).toBe(403);
      expect(r.text, label).toBe('Forbidden');
      expect(r.text, label).not.toContain(jwt.slice(0, 20));
    }
  });

  test('E3-AC1 a token in a cookie or Authorization header instead of Cf-Access-Jwt-Assertion is refused', async () => {
    for (const headers of [{ Cookie: `CF_Authorization=${good}` }, { Authorization: `Bearer ${good}` }]) {
      const r = await get('/', { headers });
      expect(r.status).toBe(403);
    }
  });

  test('E3-AC2, AC3 a valid token is accepted; the key set comes from the team certs URL only', async () => {
    const r = await get('/', { jwt: good });
    expect(r.status).toBe(200);
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls)).toEqual(new Set([CERTS_URL]));
  });

  test('E3-AC2 aud given as a plain string is accepted', async () => {
    const r = await get('/', { jwt: await token(KEY, AUD, { aud: AUD }) });
    expect(r.status).toBe(200);
  });

  test('E3 the check runs on every request: a valid token once does not let a later unsigned request in', async () => {
    expect((await get('/', { jwt: good })).status).toBe(200);
    expect((await get('/')).status).toBe(403);
  });
});

// ================================================================ E2 order and methods
describe('E2 requests the table accepts', () => {
  test('E2-AC1 Access comes before the method: an unsigned POST gets 403, not 405', async () => {
    const r = await req('table', 'POST', '/', { body: 'x' });
    expect(r.status).toBe(403);
    expect(r.text).toBe('Forbidden');
  });

  test('E2-AC2 with a valid token, every method but GET and HEAD gets 405 with Allow: GET, HEAD', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const r = await req('table', method, '/', { jwt: good, body: method === 'OPTIONS' ? undefined : '{}' });
      expect(r.status, method).toBe(405);
      expect(r.res.headers.get('Allow'), method).toBe('GET, HEAD');
      expect(r.text, method).toBe('Method not allowed');
    }
  });

  test('E2-AC2 on the holding app, /api/ is not an API: POST /api/parties gets 405 Allow: GET, HEAD', async () => {
    const r = await req('table', 'POST', '/api/parties', {
      jwt: good,
      headers: { Origin: 'https://table.dcc.joedalton.us', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(r.status).toBe(405);
    expect(r.res.headers.get('Allow')).toBe('GET, HEAD');
  });

  test('E2-AC2 HEAD is served', async () => {
    const r = await req('table', 'HEAD', '/', { jwt: good });
    expect(r.status).toBe(200);
  });
});

// ================================================================ F1-AC8 the holding app
describe('F1-AC8 APP=holding on the table', () => {
  test('F1-AC8 / serves holding.html', async () => {
    const r = await get('/', { jwt: good });
    expect(r.status).toBe(200);
    expect(r.res.headers.get('Content-Type')).toMatch(/^text\/html/);
    const want = await file('/holding');
    expect(want.status).toBe(200);
    expect(r.text).toBe(want.text);
  });

  test('F1-AC8 the maintenance page, site.css, favicon.svg and /fonts/* are served', async () => {
    const m = await get('/maintenance.html', { jwt: good });
    expect(m.status).toBe(200);
    expect(m.text).toBe((await file('/maintenance')).text);
    for (const path of ['/site.css', '/favicon.svg', '/fonts/OFL.txt', '/fonts/bungee-latin-400-normal.woff2']) {
      const r = await get(path, { jwt: good });
      expect(r.status, path).toBe(200);
    }
  });

  test('F1-AC8 everything else is 404: the demo pages, the party page, the API and unknown paths', async () => {
    const paths = [
      '/index.html',
      '/holding.html',
      '/builder/',
      '/builder/index.html',
      '/builder/builder.js',
      '/tracker/',
      '/tracker/tracker.js',
      '/js/dcc-rules.js',
      '/js/dom.js',
      '/vendor/jspdf.umd.min.js',
      `/p/${'a'.repeat(64)}`,
      '/api/parties',
      '/fonts/',
      '/fonts/a/b.woff2',
      '/nothing-here',
    ];
    for (const path of paths) {
      const r = await get(path, { jwt: good });
      expect(r.status, path).toBe(404);
    }
  });
});
