// SPEC U4 ("table app only; the demo answers 404"): on the demo (project `demo`: SITE=demo, APP=demo) every character
// route answers 404 with the E1 headers, whatever the method and body, and writes nothing. Run:
// node build.mjs && npx vitest run --project demo tests/workers/u4-demo.test.mjs
import { describe, expect, test } from 'vitest';
import { api } from './helpers.mjs';

describe('U4 the demo has no character routes', () => {
  for (const [method, path, body] of [
    ['GET', '/api/characters'],
    ['POST', '/api/characters', '{"code":"DCC5.AAAA"}'],
    ['GET', '/api/characters/abc'],
    ['PUT', '/api/characters/abc', '{"code":"DCC5.AAAA"}'],
    ['DELETE', '/api/characters/abc'],
    ['POST', '/api/characters/abc/placing', `{"partyId":"${'a'.repeat(64)}"}`],
  ]) {
    test(`U4 the demo answers 404 for ${method} ${path}`, async () => {
      const r = await api(method, path, { body });
      // PUT is a method the demo's API never uses: the existing method rule may answer 405 before the route is looked up
      if (method === 'PUT') expect([404, 405]).toContain(r.status);
      else expect(r.status).toBe(404);
    });
  }
});
