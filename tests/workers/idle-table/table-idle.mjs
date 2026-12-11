// SPEC H6-AC2 on the table app: "table and staging objects never schedule the job". Shared by the `idle-table`
// (SITE=table) and `idle-staging` (SITE=staging) projects, both APP=table with IDLE_MS set to one hour in their test
// configs, so a table object that read IDLE_MS or scheduled the idle job would be seen here.
// Parties are made and used through the table API of Workstream H ("Table API"): POST /api/parties as a GM-list email,
// then the WebSocket with F's protocol, every request carrying a test Access token (tests/workers/access.mjs).
// Readings (as in tests/workers/idle/idle.test.mjs): I1 `Date` is faked and moved forward; I2 the alarm is run with
// runDurableObjectAlarm; I4 "exists" is GET /api/parties/<id>/me answering 200.
//   I6 With its socket closed and its D1 mirror written, a table party has no job left but ones that end (socket
//      expiry at the token's exp, a mirror retry). Running the alarm at its time a few times therefore leaves no alarm
//      set. An idle job would reschedule itself for ever (or delete the party), so either shows here.
// Nothing here reads the implementation.
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EMAIL, ORIGIN_OF, env, genKey, req, stubCerts, token } from '../access.mjs';
import { advance, clock, fakeDate, realDate } from '../f4-review.mjs';
import { Client, closeAll, cop, stubOf } from '../helpers.mjs';

const SEC = 1000;

export function tableIdleSuite(site) {
  const origin = ORIGIN_OF[site];
  const IDLE = Number(env.IDLE_MS);
  let key;

  beforeAll(async () => {
    fakeDate();
    key = await genKey(`h6-${site}`);
    stubCerts([key]);
  });
  afterAll(realDate);

  /** A fresh Access token for the GM email, valid at the faked time. */
  const jwt = () => token(key, env.ACCESS_AUD, { email: EMAIL });
  const goTo = (ms) => advance(ms - clock.now);
  const alarmAt = (partyId) => runInDurableObject(stubOf(partyId), (_i, state) => state.storage.getAlarm());

  async function createTableParty() {
    const r = await req(site, 'POST', '/api/parties', {
      jwt: await jwt(),
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(r.status, `create: ${r.text}`).toBe(201);
    return JSON.parse(r.text).partyId;
  }
  async function meStatus(partyId) {
    return (await req(site, 'GET', `/api/parties/${partyId}/me`, { jwt: await jwt() })).status;
  }
  /** One applied op on the party through its WebSocket, then the socket is closed. */
  async function playOnce(partyId) {
    const r = await req(site, 'GET', `/api/parties/${partyId}/ws`, {
      jwt: await jwt(),
      headers: { Origin: origin, Upgrade: 'websocket', Connection: 'Upgrade' },
    });
    expect(r.status, `upgrade: ${r.text}`).toBe(101);
    const c = new Client(r.res.webSocket);
    const snap = await c.next('snapshot', 'the snapshot sent on connect');
    const cid = snap.crawlers[0].rec.id;
    const ans = await c.op(cop(snap, 'adjust', cid, { field: 'aiFavor', delta: 1 }));
    expect(ans.type, JSON.stringify(ans)).toBe('ack');
    closeAll(c);
    await c.closedCode().catch(() => null);
  }

  describe(`H6-AC2 ${site}: table objects never schedule the idle job`, () => {
    test(`H6-AC2 ${site} runs APP=table with IDLE_MS set (so the setting is present and must be ignored)`, () => {
      expect(env.APP).toBe('table');
      expect(env.SITE).toBe(site);
      expect(IDLE).toBe(3600000);
      expect(env.DB, 'the D1 binding').toBeTruthy();
      expect(env.PARTY, 'the Party binding').toBeTruthy();
    });

    test(`H6-AC2 ${site}: a party idle for ten windows is never deleted, whatever alarms run`, async () => {
      const partyId = await createTableParty();
      await playOnce(partyId);
      const t = clock.now;
      for (let i = 1; i <= 10; i++) {
        goTo(t + i * (IDLE + 60 * SEC));
        try {
          await runDurableObjectAlarm(stubOf(partyId));
        } catch {}
        expect(await meStatus(partyId), `after ${i} idle windows`).toBe(200);
      }
      const rows = await runInDurableObject(stubOf(partyId), (_i, state) => {
        try {
          return state.storage.sql.exec('SELECT COUNT(*) AS n FROM crawlers').one().n;
        } catch {
          return 0;
        }
      });
      expect(rows, 'the crawlers are still stored').toBeGreaterThan(0);
    });

    test(`H6-AC2 ${site}: once its other jobs have run, a quiet table party has no alarm left (I6)`, async () => {
      const partyId = await createTableParty();
      await playOnce(partyId);
      goTo(clock.now + 10 * SEC); // past the D1 mirror's 5 s
      const seen = [];
      for (let i = 0; i < 6; i++) {
        const at = await alarmAt(partyId);
        seen.push(at);
        if (at === null) break;
        goTo(Math.max(clock.now, at) + SEC);
        expect(await runDurableObjectAlarm(stubOf(partyId))).toBe(true);
      }
      expect(await alarmAt(partyId), `alarm times seen: ${JSON.stringify(seen)}`).toBeNull();
      expect(await meStatus(partyId), 'and the party is still there').toBe(200);
    });
  });
}
