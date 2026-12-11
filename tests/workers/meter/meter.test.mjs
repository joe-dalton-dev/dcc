// SPEC F4 "Lead decisions from review-F4" (11 Dec 2026), decisions 3 (M2, what Usage counts) and 8 (the lows on the
// busy flag), in the Workers runtime on a demo configuration whose only low limit is rows written
// (tests/workers/meter/wrangler.test.json: rowsWritten 1,000, BUSY_SHARE 0.5, so busy at 500 rows in a UTC day).
//   3. Usage counts its own rows read and written, alarm invocations and cron runs; pings answered by the
//      auto-response cost nothing and are not counted.
//   8. A daily-limit error from a Durable Object call makes the isolate busy (not fail open); a Party keeps the busy
//      flag in storage across hibernation.
// Readings for this file (listed in the test report):
//   M1 Static files touch no Party, so after page requests alone every row Usage has read or written is its own; with
//      decision 3 the day's rowsWritten and rowsRead are then above 0 (they were 0 before it).
//   M2 A cron run is a Worker invocation: it counts as one `workerRequests` and reaches Usage with the isolate's next
//      flush (50 counts or 30 s, U4).
//   M3 An alarm invocation of a Party counts as one `doRequests`; the Party flushes it like its other counts (at most
//      every 30 s, from a message or its alarm, U4). The test sets the alarm itself (storage.setAlarm) and runs it
//      with runDurableObjectAlarm, which is how the runtime invokes it.
//   M4 Usage's daily-limit error is the U7 message (tests/support/f4-readings.mjs). Usage unreachable for another
//      reason still fails open (the review's L4 accepts that on the Free plan).
//   M5 "Keeps the busy flag across hibernation": a Party that learned the site is busy, then was evicted, still refuses
//      within the flag's 60 s cache even when Usage would now answer "not busy" (Usage is emptied for the check). A
//      refusal is any of: upgrade 503 busy, the socket closed 4029, or the op answered `rejected busy`.
// Every test name starts with its AC id and "(review-F4)". Run: npx vitest run --project meter (after node build.mjs)
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { DAILY_LIMIT_ERROR, OTHER_ERROR } from '../../support/f4-readings.mjs';
import {
  SEC,
  advance,
  alarm,
  clearUsage,
  cron,
  fakeDate,
  gmSocket,
  metric,
  newDay,
  page,
  realDate,
  stubOf,
  tick,
  ticks,
} from '../f4-review.mjs';
import { closeAll, cop, env, needExports, upgrade } from '../helpers.mjs';

beforeAll(fakeDate);
afterAll(realDate);

let net = 0;
const fresh64 = () => `2001:db8:e4:${(++net).toString(16)}::1`;

/** Make the isolate flush: 31 s on, then one page request. */
async function flushIsolate() {
  advance(31 * SEC);
  const r = await page('/site.css');
  expect(r.status).toBe(200);
}

test('F4-AC9 (review-F4) the meter project runs with one low limit (busy at 500 rows written a day)', () => {
  needExports();
  const limits = JSON.parse(env.USAGE_LIMITS);
  expect(Number(env.BUSY_SHARE) * limits.rowsWritten).toBe(500);
  expect(limits.workerRequests).toBeGreaterThanOrEqual(10000000);
});

// ================================================================ decision 3: what Usage counts
describe('F4-AC9 (review-F4) Usage counts its own rows, alarm invocations and cron runs', () => {
  test('F4-AC9 (review-F4) Usage counts the rows it reads and writes itself (page requests alone, M1)', async () => {
    newDay(1);
    for (let i = 0; i < 150; i++) expect((await page('/site.css')).status).toBe(200);
    await flushIsolate();
    advance(61 * SEC);
    await flushIsolate();
    const written = await metric('rowsWritten');
    const read = await metric('rowsRead');
    const requests = await metric('workerRequests');
    expect(requests, 'the requests reached Usage').toBeGreaterThanOrEqual(150);
    expect(written, `rows written today with no party: ${written} (Usage's own upserts)`).toBeGreaterThan(0);
    expect(read, `rows read today with no party: ${read} (Usage's own reads)`).toBeGreaterThan(0);
  });

  test('F4-AC9 (review-F4) each cron run counts as a Worker request (M2)', async () => {
    newDay(2);
    await flushIsolate();
    const before = await metric('workerRequests');
    for (let i = 0; i < 10; i++) await cron();
    await flushIsolate();
    const after = await metric('workerRequests');
    expect(after - before, `10 cron runs and 1 page: ${before} -> ${after}`).toBeGreaterThanOrEqual(10);
  });

  test('F4-AC9 (review-F4) each alarm invocation of a Party counts as a Durable Object request (M3)', async () => {
    newDay(3);
    const g = await gmSocket(fresh64());
    await ticks(g, 3);
    // let the Party flush what it has (31 s on, one message, its alarm if set)
    advance(31 * SEC);
    await tick(g);
    await alarm(g.p.partyId);
    closeAll(g.c);
    await flushIsolate();
    advance(31 * SEC);
    const before = await metric('doRequests');
    const stub = stubOf(g.p.partyId);
    const runs = [];
    const fire = async () => {
      await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now()));
      runs.push(await alarm(g.p.partyId));
    };
    for (let i = 0; i < 6; i++) await fire();
    advance(31 * SEC);
    await fire();
    advance(31 * SEC);
    await fire();
    const ran = runs.filter(Boolean).length;
    expect(ran, `alarms that ran: ${JSON.stringify(runs)}`).toBe(8);
    const after = await metric('doRequests');
    expect(
      after - before,
      `8 alarm invocations and no message: doRequests ${before} -> ${after}`,
    ).toBeGreaterThanOrEqual(8);
  });
});

// ================================================================ decision 8: the Party keeps its busy flag
describe('F4-AC10 (review-F4) a Party keeps the busy flag in storage across hibernation', () => {
  test('F4-AC10 (review-F4) an evicted Party that knew the site was busy still refuses, though Usage now says not busy (M5)', async () => {
    newDay(5);
    const g = await gmSocket(fresh64());
    // write rows until the Party learns the site is busy: its socket closes 4029 (U9)
    let code = null;
    for (let i = 0; i < 40 && code === null; i++) {
      try {
        await ticks(g, 20);
      } catch {}
      advance(61 * SEC);
      try {
        g.c.send({
          type: 'op',
          op: cop({ crawlers: [{ rec: { id: g.cid }, ver: g.ver }] }, 'adjust', g.cid, { field: 'aiFavor', delta: 0 }),
        });
      } catch {}
      await alarm(g.p.partyId);
      try {
        code = await g.c.closedCode(800);
      } catch {}
    }
    expect(code, `the Party never learned the site is busy; rowsWritten ${await metric('rowsWritten')}`).toBe(4029);

    // Usage forgets the day (so asking it again would say "not busy"); the Party is evicted (hibernation)
    await clearUsage();
    expect(await metric('rowsWritten'), 'Usage emptied').toBe(0);
    await evictDurableObject(stubOf(g.p.partyId));
    advance(2 * SEC);

    // the isolate's own flag was last read before the Party got busy (and has expired), so it lets the upgrade through
    const u = await upgrade(g.p.partyId, g.p.gm);
    let refused = u.status === 503 && u.json && u.json.error === 'busy';
    let detail = `upgrade ${u.status} ${u.text}`;
    if (!refused && u.client) {
      const c = u.client;
      try {
        const snap = await c.next('snapshot', 'snapshot', 2000);
        const dana = snap.crawlers.find((x) => x.rec.id === g.cid);
        const ans = await c.op(
          cop(snap, 'adjust', g.cid, { field: 'aiFavor', delta: dana.rec.state.aiFavor > 0 ? -1 : 1 }),
        );
        detail += `; op ${JSON.stringify(ans)}`;
        refused = ans.type === 'rejected' && ans.code === 'busy';
      } catch (e) {
        detail += `; ${e.message.slice(0, 200)}`;
      }
      if (!refused) {
        try {
          refused = (await c.closedCode(800)) === 4029;
        } catch {}
      }
      closeAll(c);
    }
    expect(refused, `the evicted Party forgot it was busy: ${detail}`).toBe(true);
  });
});

// ================================================================ decision 8: a daily-limit error from Usage (last: it holds the isolate busy)
describe('F4-AC9 (review-F4) a daily-limit error from the Usage call makes the isolate busy (M4)', () => {
  const failing = (message) => {
    const err = () => {
      throw new Error(message);
    };
    const stub = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : async () => err()) });
    return {
      idFromString: (s) => env.USAGE.idFromString(s),
      idFromName: (s) => env.USAGE.idFromName(s),
      newUniqueId: () => env.USAGE.newUniqueId(),
      get: () => stub,
      getByName: () => stub,
    };
  };

  test('F4-AC9 (review-F4) Usage failing for another reason: the site fails open (pages still served)', async () => {
    newDay(7);
    const r = await page('/', { USAGE: failing(OTHER_ERROR) });
    expect(r.status, r.text.slice(0, 80)).toBe(200);
    expect((await page('/')).status).toBe(200);
  });

  test('F4-AC9 (review-F4) Usage answering with a daily-limit error: the isolate is busy (503, busy page), not open', async () => {
    advance(61 * SEC);
    let r = await page('/', { USAGE: failing(DAILY_LIMIT_ERROR) });
    if (r.status !== 503) r = await page('/', { USAGE: failing(DAILY_LIMIT_ERROR) });
    expect(r.status, `a daily-limit error from Usage: ${r.status}`).toBe(503);
    expect(r.text).toMatch(/tomorrow/i);
    // the isolate keeps that for its 60 s cache, whatever Usage would say now
    const next = await page('/');
    expect(next.status).toBe(503);
  });

  test('F4-AC9 (review-F4) ... and the next UTC day it serves again', async () => {
    newDay(8);
    expect((await page('/')).status).toBe(200);
  });
});
