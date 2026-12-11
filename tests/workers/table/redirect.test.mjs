// SPEC D1-AC2 in the Workers runtime on the table project (REDIRECT_HOSTS = table.dcc.joedalton.us, ORIGIN =
// https://dm.dcc.joedalton.us, Access configured). A listed host gets 301 to ORIGIN + path + query for every
// method, with the table's E1 headers, before any Access check (no token, and the Access certs are never fetched).
// An unlisted host is unaffected (still Access-checked). Unset REDIRECT_HOSTS is checked on the staging project in
// ../staging/redirect-unset.test.mjs. Run: npx vitest run --project table (after node build.mjs)
import { SELF } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { assertE1 } from '../../support/worker-fixtures.mjs';
import { env, stubCerts } from '../access.mjs';

const OLD = 'https://table.dcc.joedalton.us';
const NEW = 'https://dm.dcc.joedalton.us';
let calls;
beforeAll(() => {
  calls = stubCerts([]);
});
afterAll(() => vi.restoreAllMocks());

const hit = (url, method = 'GET', init = {}) => SELF.fetch(url, { method, redirect: 'manual', ...init });

test('D1-AC2 the project has REDIRECT_HOSTS and ORIGIN as wrangler/table.json sets them', () => {
  expect(env.REDIRECT_HOSTS).toBe('table.dcc.joedalton.us');
  expect(env.ORIGIN).toBe(NEW);
});

describe('D1-AC2 a listed host redirects', () => {
  test('GET / is a 301 to ORIGIN/ with no Access token', async () => {
    const r = await hit(`${OLD}/`);
    expect(r.status).toBe(301);
    expect(r.headers.get('Location')).toBe(`${NEW}/`);
    assertE1(r, 'table', 'GET /');
  });

  test('path and query are kept', async () => {
    const r = await hit(`${OLD}/p/abc/def?x=1&y=two%20words`);
    expect(r.status).toBe(301);
    expect(r.headers.get('Location')).toBe(`${NEW}/p/abc/def?x=1&y=two%20words`);
    assertE1(r, 'table', 'GET path');
  });

  test('every method is redirected, with E1 headers', async () => {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const body = ['POST', 'PUT', 'PATCH'].includes(method) ? '{}' : undefined;
      const r = await hit(`${OLD}/api/parties?q=1`, method, { body });
      expect(r.status, method).toBe(301);
      expect(r.headers.get('Location'), method).toBe(`${NEW}/api/parties?q=1`);
      assertE1(r, 'table', `${method} /api/parties`);
    }
  });

  test('no Access check: an invalid token still gets the 301, and the Access certs are never fetched', async () => {
    const r = await hit(`${OLD}/x`, 'GET', { headers: { 'Cf-Access-Jwt-Assertion': 'garbage' } });
    expect(r.status).toBe(301);
    expect(calls).toEqual([]);
  });

  test('the host match ignores letter case', async () => {
    const r = await hit(`https://TABLE.dcc.joedalton.us/z`);
    expect(r.status).toBe(301);
    expect(r.headers.get('Location')).toBe(`${NEW}/z`);
  });
});

describe('D1-AC2 an unlisted host is unaffected', () => {
  test('the new host without a token is still 403 Forbidden, not a redirect', async () => {
    const r = await hit(`${NEW}/`);
    expect(r.status).toBe(403);
    expect(await r.text()).toBe('Forbidden');
    assertE1(r, 'table', 'GET dm /');
  });

  test('another host without a token is 403, not a redirect', async () => {
    const r = await hit('https://other.example.test/');
    expect(r.status).toBe(403);
  });
});
