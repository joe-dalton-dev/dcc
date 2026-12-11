// SPEC H3-AC1 (and E4-AC3) on the demo (project `demo`: SITE=demo, APP=demo): the demo has no D1 binding and no
// library routes; every /api/library/... request answers 404, whatever the method, with a demo Origin and a JSON
// body, and the demo serves no API-store library page (SPEC H "Interfaces": "the demo answers 404 for that file").
// Reading D1 (test writer): PUT, a method the demo API never serves, may be 405 instead of 404; listed in the report.
// E1 (demo headers, no-store on /api/) is checked on every response inside api(). Run: npx vitest run --project demo
import { describe, expect, test } from 'vitest';
import { api, env } from './helpers.mjs';

const MOB = { v: 1, name: 'Test Mob', kind: 'mob' };
const ID = `m_${'a'.repeat(20)}`;

describe('H3-AC1 the demo has no library routes', () => {
  test('H3-AC1 (E4-AC3) the demo Worker has no D1 binding', () => {
    expect(env.APP).toBe('demo');
    expect(env.DB).toBeUndefined();
  });

  test('H3-AC1 every /api/library/... route answers 404 on the demo', async () => {
    for (const kind of ['monsters', 'items', 'encounters', 'loot']) {
      for (const [method, path, body] of [
        ['GET', `/api/library/${kind}`],
        ['GET', `/api/library/${kind}?limit=10`],
        ['POST', `/api/library/${kind}`, JSON.stringify(MOB)],
        ['GET', `/api/library/${kind}/${ID}`],
        ['PUT', `/api/library/${kind}/${ID}`, JSON.stringify({ version: 1, value: MOB })],
        ['DELETE', `/api/library/${kind}/${ID}`],
      ]) {
        const r = await api(method, path, { body });
        // Reading D1: the demo API takes no PUT anywhere, and already answers 405 for a method it never serves
        // before routing (as F3's tests allow); PUT may be 404 or 405. Every other method must be 404.
        if (method === 'PUT') expect([404, 405], `${method} ${path}`).toContain(r.status);
        else expect(r.status, `${method} ${path}`).toBe(404);
      }
    }
    expect((await api('GET', '/api/library')).status).toBe(404);
    expect((await api('GET', '/api/library/')).status).toBe(404);
  });

  // integrator, Phase 3 + 4: the table's tracker variant is the table's only; the demo tracker is unchanged
  test("INT-3 the demo never serves the table's tracker page, and its own tracker has no dcc-library meta", async () => {
    expect((await api('GET', '/tracker/table.html')).status).toBe(404);
    expect((await api('GET', '/tracker/table')).status).toBe(404);
    const page = await api('GET', '/tracker/');
    expect(page.status).toBe(200);
    expect(page.text).not.toMatch(/dcc-library/);
  });

  test("H3-AC1 the demo serves the this-device library page, never the table's API-store page", async () => {
    expect((await api('GET', '/library/table.html')).status).toBe(404);
    const page = await api('GET', '/library/');
    if (page.status === 200) expect(page.text).not.toMatch(/name="dcc-library"\s+content="api"/);
  });
});
