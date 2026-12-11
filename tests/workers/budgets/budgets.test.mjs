// SPEC F4 "Lead decisions from review-F4" (11 Dec 2026), decisions 2 (M1, budgets) and 4 (M3, the HMAC key), in the
// Workers runtime on a demo configuration with the Free-plan-sized usage limits far away
// (tests/workers/budgets/wrangler.test.json), so nothing here turns the site busy.
//   2. Each party applies at most 2,000 ops per UTC day (then `rejected` `rate` until 00:00 UTC); each socket at most 5
//      messages a second with a burst of 20 (then `rejected` `rate`; 3 strikes close 1008); at most 300 parties are
//      created site-wide per UTC day (`POST /api/parties` 503 `busy` beyond).
//   4. The creation-limit key is an HMAC (keyed by SESSION_KEY) of the IPv4 address or of the IPv6 /64 prefix; the
//      same HMAC replaces the plain SHA-256 for the F3 per-client lockout key.
// Readings for this file (listed in the test report):
//   B1 The per-socket bucket and the daily budgets read time through `Date` (U3), so with `Date` faked and not moved,
//      no token comes back: exactly 20 frames sent at one instant are accepted. One second gives back 5 tokens.
//   B2 "3 strikes": the third `rejected rate` on a socket closes it 1008; two or three `rejected rate` frames may
//      arrive before the close. A party's daily budget refusals are answered on a fresh socket each time here, so
//      the test does not depend on whether they count as strikes.
//   B3 The daily op budget counts applied ops (acks that are not dups); a party op (`rename`) counts like any other.
//   B4 "Not the plain SHA-256": no stored row holds the address in clear, or the SHA-256 (hex, base64, base64url) of
//      the address, of its /64 prefix in any usual spelling, of `dcc-create|<address>`, or of `<address>|<partyId>`
//      (or `<partyId>|<address>`), the F3 and early-F4 keys.
//   B5 Two IPv6 addresses share a /64 when their first four hextets match after `::` is expanded (2001:db8::7 and
//      2001:db8:0:0:1::7 do). An IPv4 address is keyed on its full address, so 203.0.113.10 and .11 don't share.
// Every test name starts with its AC id and "(review-F4)". Run: npx vitest run --project budgets (after node build.mjs)
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { opFrame } from '../../support/f3-readings.mjs';
import {
  DAY,
  SEC,
  advance,
  create,
  exchangeFrom,
  fakeDate,
  gmCookie,
  newDay,
  prefixForms,
  realDate,
  setNow,
  sha256Forms,
  storedText,
  stubOf,
  usageStub,
} from '../f4-review.mjs';
import { closeAll, connect, env, needExports, pop, sleep } from '../helpers.mjs';

beforeAll(fakeDate);
afterAll(realDate);

let net = 0;
/** A client address in a /64 of its own (2001:db8:f4:<n>::1), so the per-address creation limit never interferes. */
const fresh64 = () => `2001:db8:f4${(++net >> 16).toString(16)}:${(net & 0xffff).toString(16)}::1`;

/** A new party and its GM cookie, created from an address of its own. */
async function party() {
  const r = await create(fresh64());
  expect(r.status, `create: ${r.text}`).toBe(201);
  return { ...r.json, gm: gmCookie(r, r.json.partyId) };
}
/** Every ack or rejected frame a client has received so far. */
const outcomes = (c) => c.all.filter((m) => m && (m.type === 'ack' || m.type === 'rejected'));
/** Wait until the client has `n` outcomes, or its socket closed. */
async function outcomesOrClose(c, n, ms = 5000) {
  // Date is faked and still, so count polls (timers are real)
  for (let i = 0; i < ms / 20 && outcomes(c).length < n && !c.closeInfo; i++) await sleep(20);
  return outcomes(c);
}

test('F4-AC9 (review-F4) the budgets project runs the demo Worker with far-away usage limits', () => {
  needExports();
  expect(env.USAGE).toBeTruthy();
  expect(env.PARTY).toBeTruthy();
  expect(JSON.parse(env.USAGE_LIMITS).rowsWritten).toBeGreaterThanOrEqual(10000000);
});

// ================================================================ decision 2: per-socket messages
describe('F3-AC14 (review-F4) messages per socket: 5 a second with a burst of 20', () => {
  test('F3-AC14 (review-F4) 30 frames at one instant: the first 20 apply, then rejected rate, and the third strike closes 1008', async () => {
    newDay(1);
    const p = await party();
    const { c, snap } = await connect(p.partyId, p.gm);
    const ops = Array.from({ length: 30 }, (_, i) => pop('rename', { name: `Burst ${i}` }));
    for (const op of ops) c.send(opFrame(op));
    let code = null;
    try {
      code = await c.closedCode(5000);
    } catch {}
    expect(code, `frames: ${JSON.stringify(outcomes(c)).slice(0, 600)}`).toBe(1008);
    const outs = outcomes(c);
    const acks = outs.filter((m) => m.type === 'ack');
    const rated = outs.filter((m) => m.type === 'rejected');
    expect(
      acks.map((a) => a.opId),
      'exactly the first 20 apply',
    ).toEqual(ops.slice(0, 20).map((o) => o.opId));
    expect(rated.length, JSON.stringify(rated)).toBeGreaterThanOrEqual(2);
    expect(rated.length, JSON.stringify(rated)).toBeLessThanOrEqual(3);
    expect(rated.every((r) => r.code === 'rate')).toBe(true);
    expect(rated.map((r) => r.opId)).toEqual(ops.slice(20, 20 + rated.length).map((o) => o.opId));
    // nothing past the 20th was applied
    const again = await connect(p.partyId, p.gm);
    expect(again.snap.version).toBe(snap.version + 20);
    closeAll(again.c);
  });

  test('F3-AC14 (review-F4) the bucket refills at 5 a second: after a full burst, one second later 5 more apply and the 6th is rejected rate', async () => {
    advance(60 * SEC);
    const p = await party();
    const { c } = await connect(p.partyId, p.gm);
    const burst = Array.from({ length: 20 }, (_, i) => pop('rename', { name: `Full ${i}` }));
    for (const op of burst) c.send(opFrame(op));
    let outs = await outcomesOrClose(c, 20);
    expect(outs.map((o) => o.type)).toEqual(Array(20).fill('ack'));
    advance(1 * SEC);
    const more = Array.from({ length: 6 }, (_, i) => pop('rename', { name: `More ${i}` }));
    for (const op of more) c.send(opFrame(op));
    outs = (await outcomesOrClose(c, 26)).slice(20);
    expect(outs.map((o) => [o.opId, o.type, o.code || null])).toEqual([
      ...more.slice(0, 5).map((o) => [o.opId, 'ack', null]),
      [more[5].opId, 'rejected', 'rate'],
    ]);
    expect(c.closeInfo, 'one strike does not close the socket').toBeNull();
    closeAll(c);
  });

  test('F3-AC14 (review-F4) a steady 5 messages a second never runs out (100 ops, 200 ms apart)', async () => {
    advance(60 * SEC);
    const p = await party();
    const { c } = await connect(p.partyId, p.gm);
    for (let i = 0; i < 100; i++) {
      if (i) advance(200);
      const a = await c.op(pop('rename', { name: `Steady ${i % 2}` }));
      expect(a.type, `op ${i}: ${JSON.stringify(a)}`).toBe('ack');
    }
    expect(c.closeInfo).toBeNull();
    closeAll(c);
  });

  test('F3-AC14 (review-F4) the burst is per socket: two sockets of one seat each get 20 at one instant', async () => {
    advance(60 * SEC);
    const p = await party();
    const one = await connect(p.partyId, p.gm);
    const two = await connect(p.partyId, p.gm);
    const a = Array.from({ length: 20 }, (_, i) => pop('rename', { name: `One ${i}` }));
    const b = Array.from({ length: 20 }, (_, i) => pop('rename', { name: `Two ${i}` }));
    for (const op of a) one.c.send(opFrame(op));
    for (const op of b) two.c.send(opFrame(op));
    const oa = await outcomesOrClose(one.c, 20);
    const ob = await outcomesOrClose(two.c, 20);
    expect(oa.map((o) => o.type)).toEqual(Array(20).fill('ack'));
    expect(ob.map((o) => o.type)).toEqual(Array(20).fill('ack'));
    closeAll(one.c, two.c);
  });
});

// ================================================================ decision 2: the party's daily op budget
describe('F3-AC14 (review-F4) each party applies at most 2,000 ops per UTC day', () => {
  let p;
  test('F3-AC14 (review-F4) 2,000 ops apply; the 2,001st is rejected rate with no change', async () => {
    newDay(3, 1);
    p = await party();
    let s = await connect(p.partyId, p.gm);
    const v0 = s.snap.version;
    let acked = 0;
    for (let i = 0; i < 2000; i++) {
      // a fresh socket every 400 ops and 5 s every 20, so the per-socket limit is never what refuses
      if (i && i % 400 === 0) {
        closeAll(s.c);
        s = await connect(p.partyId, p.gm);
      }
      if (i && i % 20 === 0) advance(5 * SEC);
      const a = await s.c.op(pop('rename', { name: `Day ${i % 2}` }));
      if (a.type === 'ack' && !a.dup) acked++;
      else expect(a.type, `op ${i + 1}: ${JSON.stringify(a)}`).toBe('ack');
      if (i % 50 === 0) s.c.drain();
    }
    expect(acked).toBe(2000);
    advance(10 * SEC);
    const over = await s.c.op(pop('rename', { name: 'Over' }));
    expect(over.type, JSON.stringify(over)).toBe('rejected');
    expect(over.code).toBe('rate');
    closeAll(s.c);
    advance(10 * SEC);
    const check = await connect(p.partyId, p.gm);
    expect(check.snap.version, 'nothing past the 2,000th op was applied').toBe(v0 + 2000);
    expect(check.snap.party.name).not.toBe('Over');
    closeAll(check.c);
  }, 180000);

  test('F3-AC14 (review-F4) ... the budget holds for the rest of the UTC day, on any socket and for crawler ops too', async () => {
    setNow(DAY(3, 23, 59, 0));
    const s = await connect(p.partyId, p.gm);
    const dana = s.snap.crawlers.find((x) => x.rec.identity.name.startsWith('Dana'));
    const a = await s.c.op({
      opId: `late-${Date.now()}`,
      type: 'adjust',
      cid: dana.rec.id,
      base: dana.ver,
      field: 'aiFavor',
      delta: 1,
    });
    expect(a.type, JSON.stringify(a)).toBe('rejected');
    expect(a.code).toBe('rate');
    closeAll(s.c);
  });

  test('F3-AC14 (review-F4) ... another party is not held by it', async () => {
    const other = await party();
    const s = await connect(other.partyId, other.gm);
    expect((await s.c.op(pop('rename', { name: 'Other' }))).type).toBe('ack');
    closeAll(s.c);
  });

  test('F3-AC14 (review-F4) ... and it resets at 00:00 UTC', async () => {
    setNow(DAY(4, 0, 0, 1));
    const s = await connect(p.partyId, p.gm);
    const a = await s.c.op(pop('rename', { name: 'Next day' }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    closeAll(s.c);
  });
});

// ================================================================ decision 2: 300 creations site-wide per UTC day
describe('F4-AC9 (review-F4) at most 300 parties are created site-wide per UTC day', () => {
  test('F4-AC9 (review-F4) 300 creations from 300 addresses succeed; the 301st answers 503 busy with no cookie', async () => {
    newDay(6);
    const statuses = [];
    for (let i = 0; i < 300; i++) {
      if (i && i % 20 === 0) advance(SEC);
      const r = await create(fresh64());
      statuses.push(r.status);
      if (r.status !== 201) expect(r.status, `creation ${i + 1}: ${r.text}`).toBe(201);
    }
    expect(statuses.filter((s) => s === 201).length).toBe(300);
    for (const ip of [fresh64(), '198.51.100.201']) {
      const r = await create(ip);
      expect(r.status, `creation 301 from ${ip}: ${r.text}`).toBe(503);
      expect(r.json).toEqual({ error: 'busy' });
      expect(r.res.headers.getSetCookie ? r.res.headers.getSetCookie() : []).toEqual([]);
    }
  }, 180000);

  test('F4-AC9 (review-F4) ... the next UTC day creations work again', async () => {
    newDay(7);
    const r = await create(fresh64());
    expect(r.status, r.text).toBe(201);
  });
});

// ================================================================ decision 4: the creation-limit key
describe('F4-AC9 (review-F4) the creation limit is keyed on an HMAC of the IPv4 address or the IPv6 /64', () => {
  const A1 = '2001:db8:bb:1::1';
  const A2 = '2001:db8:bb:1:abcd:ef01:2345:6789';
  const B1 = '2001:db8:bb:2::1';
  test('F4-AC9 (review-F4) two IPv6 addresses in one /64 share the 10-an-hour limit; another /64 does not', async () => {
    newDay(9);
    for (let i = 0; i < 10; i++) {
      const r = await create(i % 2 ? A2 : A1);
      expect(r.status, `creation ${i + 1}: ${r.text}`).toBe(201);
      advance(60 * SEC);
    }
    for (const ip of [A1, A2, '2001:db8:bb:1:ffff:ffff:ffff:fffe']) {
      const r = await create(ip);
      expect(r.status, `${ip}: ${r.text}`).toBe(429);
      expect(r.json).toEqual({ error: 'rate' });
    }
    expect((await create(B1)).status, 'another /64').toBe(201);
  });

  test('F4-AC9 (review-F4) "::" is expanded: 2001:db8:cc:: and 2001:db8:cc:0:1::7 are one /64', async () => {
    advance(2 * 3600 * SEC);
    for (let i = 0; i < 10; i++) {
      const r = await create(i % 2 ? '2001:db8:cc::' + (i + 1).toString(16) : '2001:db8:cc:0:1::7');
      expect(r.status, `creation ${i + 1}: ${r.text}`).toBe(201);
    }
    expect((await create('2001:db8:cc:0:ffff::1')).status).toBe(429);
    expect((await create('2001:db8:cc:1::1')).status).toBe(201);
  });

  test('F4-AC9 (review-F4) IPv4 is keyed on the full address: 203.0.113.10 and 203.0.113.11 do not share', async () => {
    advance(2 * 3600 * SEC);
    for (let i = 0; i < 10; i++) expect((await create('203.0.113.10')).status).toBe(201);
    expect((await create('203.0.113.10')).status).toBe(429);
    expect((await create('203.0.113.11')).status).toBe(201);
  });

  test('F4-AC9 (review-F4) Usage stores neither the address nor its plain SHA-256 (B4)', async () => {
    const text = await storedText(usageStub());
    const bad = [];
    for (const ip of [A1, A2, B1, '203.0.113.10', '203.0.113.11']) {
      if (text.includes(ip)) bad.push(`${ip} in clear`);
      const forms = [ip, `dcc-create|${ip}`];
      if (ip.includes(':')) {
        const p4 = ip === B1 ? '2001:db8:bb:2' : '2001:db8:bb:1';
        for (const f of prefixForms(p4)) forms.push(f, `dcc-create|${f}`);
      }
      for (const f of forms) for (const h of await sha256Forms(f)) if (text.includes(h)) bad.push(`SHA-256 of ${f}`);
    }
    expect(bad).toEqual([]);
    expect(text.includes('2001:db8:bb'), 'no /64 prefix in clear').toBe(false);
  });
});

// ================================================================ decision 4: the F3 lockout key
describe('F3-AC2 (review-F4) the per-client lockout is keyed on the same HMAC (IPv6 /64 shared)', () => {
  const miss = (i) => `wrong-secret-${String(i).padStart(9, '0')}`;
  test('F3-AC2 (review-F4) misses from two addresses in one /64 add up: 20 between them lock out the whole /64', async () => {
    newDay(11);
    const p = await party();
    const X1 = '2001:db8:dd:1::5';
    const X2 = '2001:db8:dd:1:8000::9';
    for (let i = 1; i <= 20; i++) {
      const r = await exchangeFrom(p.partyId, 'join', miss(i), i % 2 ? X1 : X2);
      expect(r.status, `miss ${i}`).toBe(403);
    }
    for (const ip of [X1, X2, '2001:db8:dd:1:ffff:ffff:ffff:ffff']) {
      const r = await exchangeFrom(p.partyId, 'gm', p.gmSecret, ip);
      expect(r.status, `${ip}: ${r.text}`).toBe(429);
      expect(r.json).toEqual({ error: 'rate' });
    }
    const other = await exchangeFrom(p.partyId, 'gm', p.gmSecret, '2001:db8:dd:2::5');
    expect(other.status, `another /64: ${other.text}`).toBe(200);
    const v4 = await exchangeFrom(p.partyId, 'join', p.inviteSecret, '203.0.113.77');
    expect(v4.status, v4.text).toBe(200);

    // B4: the party's storage holds neither the address nor the F3 key, SHA-256(<address>|<partyId>)
    const text = await storedText(stubOf(p.partyId));
    const bad = [];
    for (const ip of [X1, X2]) {
      if (text.includes(ip)) bad.push(`${ip} in clear`);
      const forms = [ip, `${ip}|${p.partyId}`, `${p.partyId}|${ip}`];
      for (const f of prefixForms('2001:db8:dd:1')) forms.push(f, `${f}|${p.partyId}`, `${p.partyId}|${f}`);
      for (const f of forms) for (const h of await sha256Forms(f)) if (text.includes(h)) bad.push(`SHA-256 of ${f}`);
    }
    expect(bad).toEqual([]);
    expect(text.includes('2001:db8:dd'), 'no /64 prefix in clear').toBe(false);
  });

  test('F3-AC2 (review-F4) IPv4 lockout stays per address, and its key is not SHA-256(<address>|<partyId>)', async () => {
    const p = await party();
    const ip = '203.0.113.90';
    for (let i = 1; i <= 20; i++) expect((await exchangeFrom(p.partyId, 'join', miss(i), ip)).status).toBe(403);
    expect((await exchangeFrom(p.partyId, 'gm', p.gmSecret, ip)).status).toBe(429);
    expect((await exchangeFrom(p.partyId, 'gm', p.gmSecret, '203.0.113.91')).status).toBe(200);
    const text = await storedText(stubOf(p.partyId));
    const bad = [];
    if (text.includes(ip)) bad.push('address in clear');
    for (const f of [ip, `${ip}|${p.partyId}`, `${p.partyId}|${ip}`])
      for (const h of await sha256Forms(f)) if (text.includes(h)) bad.push(`SHA-256 of ${f}`);
    expect(bad).toEqual([]);
  });
});
