// SPEC J1-AC4 guess limits on the demo: the per-client hour (an hour later the client may try again) and the global cap
// of 1000 failed lookups per hour per Worker (then even a correct code is 429 { error: "rate" } and the invite link
// still works). One file, so the global counter starts empty (storage is isolated per test file).
// Time is injected by faking `Date` (tests/workers/f4-review.mjs), as the other time-based suites do (reading I1).
// Run: node build.mjs && npx vitest run --project demo tests/workers/j1-demo-limits.test.mjs
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SEC, advance, fakeDate, realDate } from './f4-review.mjs';
import { api, createParty, exchange, nextAddress, ORIGIN } from './helpers.mjs';
import { body, unknownCode } from './j1-shared.mjs';

beforeAll(fakeDate);
afterAll(realDate);

const join = (b, ip) => api('POST', '/api/join', { body: b, headers: { 'CF-Connecting-IP': ip }, origin: ORIGIN });

describe('J1-AC4 the per-client limit lasts an hour', () => {
  test('J1-AC4 after 10 misses the client is limited; an hour and a minute later the correct code joins again', async () => {
    const p = await createParty();
    const code = p.r.json.partyCode;
    const ip = nextAddress();
    for (let i = 0; i < 10; i++) expect((await join(body(unknownCode()), ip)).status).toBe(404);
    expect((await join(body(code), ip)).status).toBe(429);
    advance(30 * 60 * SEC);
    expect((await join(body(code), ip)).status, 'still inside the hour').toBe(429);
    advance(31 * 60 * SEC);
    const again = await join(body(code), ip);
    expect(again.status, again.text).toBe(200);
  });
});

describe('J1-AC4 the global cap', () => {
  test('J1-AC4 1000 failed lookups across clients in an hour make every code join 429 { error: "rate" }; the invite link still works', async () => {
    advance(2 * 60 * 60 * SEC); // a new hour: the first test's misses no longer count
    const p = await createParty();
    const code = p.r.json.partyCode;
    // 100 clients with 10 misses each = 1000 failed lookups, none of them over its own limit
    const ips = Array.from({ length: 100 }, () => nextAddress());
    for (let k = 0; k < 10; k++) {
      const rs = await Promise.all(ips.map((ip) => join(body(unknownCode()), ip)));
      for (const r of rs) expect(r.status, r.text).toBe(404);
    }
    const fresh = nextAddress();
    const blocked = await join(body(code), fresh);
    expect([blocked.status, blocked.json]).toEqual([429, { error: 'rate' }]);
    const inv = await exchange(p.partyId, 'join', p.inviteSecret, { headers: { 'CF-Connecting-IP': fresh } });
    expect(inv.status, 'the invite link is not behind the cap').toBe(200);
    // the cap is per hour: later it lifts
    advance(61 * 60 * SEC);
    const ok = await join(body(code), nextAddress());
    expect(ok.status, ok.text).toBe(200);
  }, 120000);
});
