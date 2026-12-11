// SPEC J1-AC5 (idle expiry unregisters the code) on the idle demo project (IDLE_MS one hour, tests/workers/idle/
// wrangler.test.json, CODES bound). Time is faked and the alarm run as in idle.test.mjs (readings I1, I2). A party
// used inside the window keeps its code; one idle for the window is deleted and its code (current and reset) is 404.
// Run: node build.mjs && npx vitest run --project idle tests/workers/idle/j1-idle.test.mjs
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SEC, advance, fakeDate, realDate } from '../f4-review.mjs';
import { api, createParty, env, ORIGIN, stubOf } from '../helpers.mjs';
import { CODE_RE, body } from '../j1-shared.mjs';

const IDLE = Number(env.IDLE_MS);
const MIN = 60 * SEC;
beforeAll(fakeDate);
afterAll(realDate);

let n = 0;
const joinBy = (code) =>
  api('POST', '/api/join', {
    body: body(code),
    headers: { 'CF-Connecting-IP': `2001:db8:${(++n).toString(16)}:1::1` },
    origin: ORIGIN,
  });

describe('J1-AC5 idle expiry', () => {
  test('J1-AC5 a code works while the party is inside its idle window', async () => {
    const p = await createParty();
    expect(p.r.json.partyCode).toMatch(CODE_RE);
    advance(IDLE - 10 * MIN);
    expect((await joinBy(p.r.json.partyCode)).status).toBe(200);
  });

  test('J1-AC5 when the idle job deletes the party, its code (and a reset one) answers 404 { error: "not_found" }', async () => {
    const p = await createParty();
    const reset = await api('POST', `/api/parties/${p.partyId}/code/reset`, {
      cookie: p.gm,
      origin: ORIGIN,
      body: '{}',
    });
    expect(reset.status, reset.text).toBe(200);
    const codes = [p.r.json.partyCode, reset.json.partyCode];
    expect((await joinBy(codes[1])).status).toBe(200);
    advance(IDLE + 2 * MIN + SEC);
    expect(await runDurableObjectAlarm(stubOf(p.partyId)), 'the idle job ran').toBe(true);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status, 'deleted').toBe(404);
    for (const c of codes) {
      const j = await joinBy(c);
      expect([j.status, j.json], c).toEqual([404, { error: 'not_found' }]);
    }
  });
});
