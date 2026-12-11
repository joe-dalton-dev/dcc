// SPEC D1-AC2: with REDIRECT_HOSTS unset (staging, like the demo) nothing changes: a request for the old table host
// name is handled like any other, and is never a 301. Run: npx vitest run --project staging (after node build.mjs)
import { SELF } from 'cloudflare:test';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { assertE1 } from '../../support/worker-fixtures.mjs';
import { env, stubCerts } from '../access.mjs';

beforeAll(() => stubCerts([]));
afterAll(() => vi.restoreAllMocks());

test('D1-AC2 REDIRECT_HOSTS is not set on staging', () => {
  expect(env.REDIRECT_HOSTS).toBeUndefined();
});

test('D1-AC2 unset REDIRECT_HOSTS: table.dcc.joedalton.us is not redirected (unsigned: 403)', async () => {
  for (const method of ['GET', 'POST']) {
    const r = await SELF.fetch('https://table.dcc.joedalton.us/x?q=1', { method, redirect: 'manual' });
    expect(r.status, method).toBe(403);
    expect(r.headers.get('Location'), method).toBeNull();
    assertE1(r, 'staging', method);
  }
});
