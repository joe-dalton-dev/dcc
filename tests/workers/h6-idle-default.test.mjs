// SPEC H6-AC1 with the production window: the demo project's config has no IDLE_MS (as wrangler/demo.json), so the
// idle job is due at lastActive + 90 days. `Date` is faked and moved forward (reading I1 in tests/workers/idle/
// idle.test.mjs); the alarm is run with runDurableObjectAlarm (I2); "exists" is GET /me answering 200 (I4).
// Run: node build.mjs && npx vitest run --project demo tests/workers/h6-idle-default.test.mjs
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { advance, clock, fakeDate, realDate, rowsOf } from './f4-review.mjs';
import { api, closeAll, connect, cop, crawlerByName, createParty, env, needExports, stubOf } from './helpers.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const NINETY = 90 * DAY_MS;
const HOUR = 60 * 60 * 1000;

beforeAll(fakeDate);
afterAll(realDate);

const goTo = (ms) => advance(ms - clock.now);
const meStatus = async (p) => (await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status;
const alarmAt = (partyId) => runInDurableObject(stubOf(partyId), (_i, state) => state.storage.getAlarm());

test('H6-AC1 the demo project has no IDLE_MS, so the window is 90 days', () => {
  needExports();
  expect(env.APP).toBe('demo');
  expect(env.IDLE_MS).toBeUndefined();
});

test('H6-AC1 a demo party is kept at 90 days less an hour after its last op, and deleted just after 90 days', async () => {
  const p = await createParty();
  const { c, snap } = await connect(p.partyId, p.gm);
  const dana = crawlerByName(snap, 'Dana');
  goTo(clock.now + 10 * DAY_MS);
  const ans = await c.op(cop(snap, 'adjust', dana.rec.id, { field: 'aiFavor', delta: 1 }));
  expect(ans.type, JSON.stringify(ans)).toBe('ack');
  const t = clock.now;
  const at = await alarmAt(p.partyId);
  expect(at, 'an alarm is set').not.toBeNull();
  expect(at, 'no later than lastActive + 90 days').toBeLessThanOrEqual(t + NINETY);

  goTo(t + NINETY - HOUR);
  expect(await runDurableObjectAlarm(stubOf(p.partyId))).toBe(true);
  expect(await meStatus(p), '90 days less an hour: kept').toBe(200);
  expect(await alarmAt(p.partyId), 'still scheduled').not.toBeNull();

  goTo(t + NINETY + HOUR);
  expect(await runDurableObjectAlarm(stubOf(p.partyId))).toBe(true);
  expect(await c.closedCode(), 'sockets closed 4004 (F3-AC15)').toBe(4004);
  expect(await meStatus(p), '90 days and an hour: deleted').toBe(404);
  expect(await rowsOf(stubOf(p.partyId)), 'all storage removed').toEqual([]);
  closeAll(c);
});
