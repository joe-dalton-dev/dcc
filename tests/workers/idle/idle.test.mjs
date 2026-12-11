// SPEC H6 (demo idle deletion) in the Workers runtime, on a demo configuration whose idle window is IDLE_MS = 1 hour
// (tests/workers/idle/wrangler.test.json; the spec allows IDLE_MS in test configs only). The 90-day default, with no
// IDLE_MS, is checked in tests/workers/h6-idle-default.test.mjs (demo project).
//   H6-AC1 Every applied op and link exchange moves the idle job to lastActive + IDLE_MS; when the job runs and the party
//          has been idle that long it is deleted as F3-AC15 (all storage gone, sockets closed 4004, /me and the old
//          links 404); otherwise it is moved forward.
//   H6-AC2 An idle party is deleted; one used inside the window is never deleted.
//   Workstream H "One alarm per object": the usage meter shares the single alarm with the idle job, so its flush
//          (at most every 30 s, F4 U4) still happens while the idle job is pending, and neither job loses the other.
// Readings (the spec leaves these open; listed in the test report):
//   I1 Time is `Date`, faked here (as the F4 suites do) and moved forward by the test; nothing waits in real time.
//   I2 The alarm is run with runDurableObjectAlarm, which is how the runtime invokes it. It may be run before its time;
//      the scheduler then runs only the jobs that are due (spec: "alarm() runs every job that is due").
//   I3 "The alarm is set to the earliest" job, so while the idle job is pending storage.getAlarm() is set and no later
//      than lastActive + IDLE_MS. The job's own storage key is not read (the spec does not name it).
//   I4 "Party exists" is GET /api/parties/<id>/me with the GM cookie answering 200; deleted is 404 (F3-AC15).
//   I5 Ops are `adjust` aiFavor +1 / -1 on a sample crawler, as the F4 suites send them.
// Every test name starts with its AC id. Run: node build.mjs && npx vitest run --project idle
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SEC, advance, clock, fakeDate, metric, realDate, rowsOf } from '../f4-review.mjs';
import {
  api,
  closeAll,
  connect,
  cop,
  crawlerByName,
  createParty,
  env,
  exchange,
  join,
  needExports,
  stubOf,
  upgrade,
} from '../helpers.mjs';

const IDLE = Number(env.IDLE_MS);
const MIN = 60 * SEC;

beforeAll(fakeDate);
afterAll(realDate);

// ---------------------------------------------------------------- helpers
/** GET /me with the GM cookie: 200 while the party exists, 404 once deleted (I4). */
const meStatus = async (p, cookie = p.gm) => (await api('GET', `/api/parties/${p.partyId}/me`, { cookie })).status;
/** The object's alarm time (ms) or null. */
const alarmAt = (partyId) => runInDurableObject(stubOf(partyId), (_i, state) => state.storage.getAlarm());
/** Run the party's alarm; true when one was set and ran (I2). */
const runAlarm = (partyId) => runDurableObjectAlarm(stubOf(partyId));

/** A new party with a GM socket on Dana; `t` is the creation time. */
async function party() {
  const p = await createParty();
  const { c, snap } = await connect(p.partyId, p.gm);
  const dana = crawlerByName(snap, 'Dana');
  return { p, c, cid: dana.rec.id, ver: dana.ver, n: 0, t: clock.now };
}
/** One applied op (adjust aiFavor, alternating +1 / -1); returns the time it was applied. */
async function act(g) {
  const delta = g.n++ % 2 === 0 ? 1 : -1;
  const ans = await g.c.op(
    cop({ crawlers: [{ rec: { id: g.cid }, ver: g.ver }] }, 'adjust', g.cid, { field: 'aiFavor', delta }),
  );
  expect(ans.type, JSON.stringify(ans)).toBe('ack');
  g.ver = ans.version;
  g.c.drain();
  return clock.now;
}
/** Every stored row of the party (SQL tables and key-value entries). */
const stored = (partyId) => rowsOf(stubOf(partyId));
/** Move the clock to exactly `ms`. */
const goTo = (ms) => advance(ms - clock.now);

test('H6-AC2 the idle project runs the demo with IDLE_MS set to one hour', () => {
  needExports();
  expect(env.APP).toBe('demo');
  expect(IDLE).toBe(3600000);
});

// ================================================================ AC1, AC2: deletion after the window
describe('H6-AC1 an idle party is deleted when its idle job runs', () => {
  test('H6-AC1 a new party schedules its idle job: once the meter has flushed, an alarm is still set, no later than created + IDLE_MS (I3)', async () => {
    const g = await party();
    closeAll(g.c);
    await g.c.closedCode().catch(() => null);
    // Run whatever the meter scheduled (its flush at most 30 s out), so only the idle job can keep an alarm.
    for (let i = 0; i < 3; i++) {
      const at = await alarmAt(g.p.partyId);
      if (at === null || at > g.t + 5 * MIN) break;
      goTo(Math.max(clock.now, at) + SEC);
      await runAlarm(g.p.partyId);
    }
    const at = await alarmAt(g.p.partyId);
    expect(at, 'an alarm is still set for the idle job').not.toBeNull();
    expect(at).toBeLessThanOrEqual(g.t + IDLE);
    expect(at).toBeGreaterThan(g.t + 5 * MIN);
    expect(await meStatus(g.p)).toBe(200);
  });

  test('H6-AC2 a party never used after creation is deleted once IDLE_MS has passed', async () => {
    const p = await createParty();
    const t = clock.now;
    goTo(t + IDLE + MIN);
    expect(await runAlarm(p.partyId), 'the alarm was set and ran').toBe(true);
    expect(await meStatus(p)).toBe(404);
  });

  test('H6-AC1 just inside the window the job does not delete, and stays scheduled', async () => {
    const g = await party();
    const t = await act(g);
    goTo(t + IDLE - MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await meStatus(g.p), 'not yet idle for IDLE_MS').toBe(200);
    const at = await alarmAt(g.p.partyId);
    expect(at, 'the idle job is still scheduled after an early run').not.toBeNull();
    expect(at).toBeLessThanOrEqual(t + IDLE);
    goTo(t + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await meStatus(g.p), 'idle for IDLE_MS: deleted').toBe(404);
    closeAll(g.c);
  });

  test('H6-AC1 the deletion is F3-AC15: every socket closed 4004, all storage gone, /me and the old links 404', async () => {
    const g = await party();
    const player = await join(g.p);
    const { c: pc } = await connect(g.p.partyId, player);
    const t = clock.now; // the join was the last activity
    expect((await stored(g.p.partyId)).length, 'the party has rows before').toBeGreaterThan(0);
    goTo(t + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await g.c.closedCode(), 'GM socket').toBe(4004);
    expect(await pc.closedCode(), 'player socket').toBe(4004);
    expect(await stored(g.p.partyId), 'every table and key removed (ctx.storage.deleteAll)').toEqual([]);
    expect(await meStatus(g.p)).toBe(404);
    expect(await meStatus(g.p, player)).toBe(404);
    const gm = await exchange(g.p.partyId, 'gm', g.p.gmSecret);
    expect(gm.status, 'the old GM link').toBe(404);
    expect(gm.setCookies, 'no cookie for a deleted party').toEqual([]);
    expect((await exchange(g.p.partyId, 'join', g.p.inviteSecret)).status, 'the old invite link').toBe(404);
    expect([401, 404], 'the socket can not be reopened').toContain((await upgrade(g.p.partyId, g.p.gm)).status);
    expect(await stored(g.p.partyId), 'the lookups after deletion wrote nothing').toEqual([]);
  });

  test('H6-AC1 a deleted party stays deleted: a later alarm (if any) restores nothing', async () => {
    const p = await createParty();
    goTo(clock.now + IDLE + MIN);
    expect(await runAlarm(p.partyId)).toBe(true);
    goTo(clock.now + IDLE + MIN);
    try {
      await runAlarm(p.partyId);
    } catch {}
    expect(await stored(p.partyId)).toEqual([]);
    expect(await meStatus(p)).toBe(404);
    expect((await exchange(p.partyId, 'join', p.inviteSecret)).status).toBe(404);
  });

  test('H6-AC1 the due time is kept in storage: an evicted object still deletes when the window has passed', async () => {
    const g = await party();
    const t = await act(g);
    closeAll(g.c);
    await evictDurableObject(stubOf(g.p.partyId));
    goTo(t + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await meStatus(g.p)).toBe(404);
  });
});

// ================================================================ AC1, AC2: activity moves the job
describe('H6-AC1 activity moves the idle job forward', () => {
  test('H6-AC1 an applied op moves the job: the original due time passes without a deletion', async () => {
    const g = await party();
    const t0 = g.t;
    goTo(t0 + IDLE / 2);
    const t1 = await act(g);
    const at = await alarmAt(g.p.partyId);
    expect(at).not.toBeNull();
    expect(at, 'the alarm never runs later than the moved due time').toBeLessThanOrEqual(t1 + IDLE);
    goTo(t0 + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await meStatus(g.p), 'used IDLE_MS / 2 ago: kept').toBe(200);
    const moved = await alarmAt(g.p.partyId);
    expect(moved, 'moved forward, still scheduled').not.toBeNull();
    expect(moved).toBeLessThanOrEqual(t1 + IDLE);
    goTo(t1 + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await meStatus(g.p), 'idle for IDLE_MS after the op: deleted').toBe(404);
    expect(await g.c.closedCode()).toBe(4004);
  });

  test('H6-AC1 a link exchange (join) moves the job', async () => {
    const p = await createParty();
    const t0 = clock.now;
    goTo(t0 + (3 * IDLE) / 4);
    await join(p);
    const t1 = clock.now;
    goTo(t0 + IDLE + MIN);
    expect(await runAlarm(p.partyId)).toBe(true);
    expect(await meStatus(p), 'joined IDLE_MS / 4 ago: kept').toBe(200);
    goTo(t1 + IDLE + MIN);
    expect(await runAlarm(p.partyId)).toBe(true);
    expect(await meStatus(p)).toBe(404);
  });

  test('H6-AC1 a GM link exchange moves the job too', async () => {
    const p = await createParty();
    const t0 = clock.now;
    goTo(t0 + IDLE / 2);
    const r = await exchange(p.partyId, 'gm', p.gmSecret);
    expect(r.status, r.text).toBe(200);
    const t1 = clock.now;
    goTo(t0 + IDLE + MIN);
    expect(await runAlarm(p.partyId)).toBe(true);
    expect(await meStatus(p)).toBe(200);
    goTo(t1 + IDLE + MIN);
    expect(await runAlarm(p.partyId)).toBe(true);
    expect(await meStatus(p)).toBe(404);
  });

  test('H6-AC1 the moved due time survives eviction: activity then eviction, the old due time passes, kept', async () => {
    const g = await party();
    goTo(g.t + IDLE / 2);
    await act(g);
    closeAll(g.c);
    await evictDurableObject(stubOf(g.p.partyId));
    goTo(g.t + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await meStatus(g.p)).toBe(200);
  });

  test('H6-AC2 a party used inside every window is never deleted (five windows, an op every IDLE_MS / 2)', async () => {
    const g = await party();
    for (let i = 0; i < 10; i++) {
      goTo(clock.now + IDLE / 2);
      await act(g);
      try {
        await runAlarm(g.p.partyId);
      } catch {}
      expect(await meStatus(g.p), `after half-window ${i + 1}`).toBe(200);
      expect(await alarmAt(g.p.partyId), `still scheduled after half-window ${i + 1}`).not.toBeNull();
    }
    expect(g.c.closeInfo, 'the GM socket was never closed').toBeNull();
    closeAll(g.c);
  });

  test('H6-AC1 an open socket with no ops does not keep a party alive (only applied ops and exchanges count)', async () => {
    const g = await party();
    goTo(g.t + IDLE / 2);
    expect(await meStatus(g.p)).toBe(200); // a read is not activity
    goTo(g.t + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await g.c.closedCode()).toBe(4004);
    expect(await meStatus(g.p)).toBe(404);
  });
});

// ================================================================ the shared alarm: usage meter alongside
describe('H6-AC1 the usage meter keeps working on the shared alarm', () => {
  test('H6-AC1 with the idle job pending an hour out, counted messages still get an alarm within 30 s (F4 U4)', async () => {
    const g = await party();
    // Let the creation's counts flush, so only the idle job is left far away.
    goTo(g.t + 31 * SEC);
    await runAlarm(g.p.partyId).catch(() => false);
    goTo(clock.now + MIN);
    await act(g); // may flush at once (30 s since the last flush)
    advance(SEC);
    const t = await act(g); // inside 30 s of that flush: counted, waiting for the alarm
    const at = await alarmAt(g.p.partyId);
    expect(at, 'an alarm is set').not.toBeNull();
    expect(at, 'the flush is not held back to the idle due time').toBeLessThanOrEqual(t + 30 * SEC);
    const before = await metric('doRequests');
    goTo(t + 31 * SEC);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    const after = await metric('doRequests');
    expect(after, `doRequests ${before} -> ${after}: the alarm flushed the counted ops to Usage`).toBeGreaterThan(
      before,
    );
    // The flush did not drop the idle job, nor delete the party early.
    expect(await meStatus(g.p)).toBe(200);
    const next = await alarmAt(g.p.partyId);
    expect(next, 'the idle job is still scheduled after the meter flush').not.toBeNull();
    expect(next).toBeLessThanOrEqual(t + IDLE);
    goTo(t + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await meStatus(g.p), 'and it still deletes the party once idle').toBe(404);
    expect(await g.c.closedCode()).toBe(4004);
  });

  test('H6-AC1 the meter running inside the idle run writes nothing back into the deleted party', async () => {
    const g = await party();
    const t = await act(g); // counted, so the idle run also has meter counts to send
    goTo(t + IDLE + MIN);
    expect(await runAlarm(g.p.partyId)).toBe(true);
    expect(await g.c.closedCode()).toBe(4004);
    expect(await meStatus(g.p)).toBe(404);
    expect(await stored(g.p.partyId), 'no table or key left behind by either job').toEqual([]);
    expect((await api('GET', '/site.css')).status, 'the site keeps answering').toBe(200);
  });
});
