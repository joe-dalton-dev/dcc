// SPEC H2-AC8: on the table the object keeps the Access token's `exp` with each socket and closes the socket with
// 4001 at that time (through its scheduler), so a person removed from the Access policy loses an open connection when
// the token runs out; the reconnect then fails at E3. Also the scheduler decision ("one alarm per object"). Readings
// R9 and R11 are in ./h2.mjs: `Date` is faked (the injected clock), tokens are signed at the faked time, and the
// object's alarm is run with runDurableObjectAlarm. Every test name starts with the AC id it checks.
// Run: node build.mjs && npx vitest run --project h2
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { closeAll, stubOf } from '../helpers.mjs';
import { added, call, connect, fresh, jwtFor, newParty, sleep, upgrade, useAccess } from './h2.mjs';

const GM = 'gm-exp@example.test';
let now = Date.UTC(2031, 8, 1, 12, 0, 0);
const setNow = (ms) => {
  now = ms;
  vi.setSystemTime(ms);
};

beforeAll(() => useAccess('kid-h2-expiry'));
afterAll(() => vi.restoreAllMocks());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  setNow(now + 24 * 3600 * 1000);
});
afterEach(() => vi.useRealTimers());

const alarmAt = (partyId) => runInDurableObject(stubOf(partyId), (_i, state) => state.storage.getAlarm());
/** Runs the object's scheduler at the current faked time (if an alarm is set). */
async function runDue(partyId) {
  try {
    return await runDurableObjectAlarm(stubOf(partyId));
  } catch {
    return false;
  }
}

describe('H2-AC8 sockets close when the Access token expires', () => {
  test('H2-AC8 a socket closes with 4001 once its token exp has passed; a socket with a later exp stays open', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('exp');
    await added(partyId, GM, pl);
    const exp = Math.floor(now / 1000) + 120;
    const p = await connect(partyId, pl, { jwt: await jwtFor(pl, { exp }) });
    const g = await connect(partyId, GM, { jwt: await jwtFor(GM, { exp: exp + 3600 }) });
    const at = await alarmAt(partyId);
    expect(at, 'the scheduler has an alarm set for the socket expiry').not.toBeNull();
    expect(at).toBeLessThanOrEqual(exp * 1000 + 1000);
    // before exp: running whatever is due closes nothing
    setNow(exp * 1000 - 10 * 1000);
    await runDue(partyId);
    await sleep(100);
    expect(p.c.closeInfo, 'still open 10 s before exp').toBeNull();
    // at exp
    setNow(exp * 1000 + 1000);
    for (let i = 0; i < 3 && !p.c.closeInfo; i++) {
      await runDue(partyId);
      await sleep(50);
    }
    expect(await p.c.closedCode()).toBe(4001);
    expect(g.c.closeInfo, 'the GM socket (later exp) stays open').toBeNull();
    const snap = await g.c.resync();
    expect(snap.you.role).toBe('gm');
    closeAll(g.c);
  });

  test('H2-AC8 the reconnect with the expired token fails at E3 (403); a fresh token works', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('reexp');
    await added(partyId, GM, pl);
    const exp = Math.floor(now / 1000) + 60;
    const jwt = await jwtFor(pl, { exp });
    const p = await connect(partyId, pl, { jwt });
    setNow(exp * 1000 + 1000);
    for (let i = 0; i < 3 && !p.c.closeInfo; i++) {
      await runDue(partyId);
      await sleep(50);
    }
    expect(await p.c.closedCode()).toBe(4001);
    expect((await upgrade(partyId, pl, { jwt })).status).toBe(403);
    expect((await call('GET', `/api/parties/${partyId}/me`, { jwt })).status).toBe(403);
    const again = await connect(partyId, pl);
    closeAll(again.c);
  });

  test('H2-AC8 the exp comes from the verified token only: a client X-DCC-Exp header does not extend it', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('forgeexp');
    await added(partyId, GM, pl);
    const exp = Math.floor(now / 1000) + 90;
    const p = await connect(partyId, pl, {
      jwt: await jwtFor(pl, { exp }),
      headers: { 'X-DCC-Exp': String(exp + 10 * 365 * 86400) },
    });
    setNow(exp * 1000 + 1000);
    for (let i = 0; i < 3 && !p.c.closeInfo; i++) {
      await runDue(partyId);
      await sleep(50);
    }
    expect(await p.c.closedCode()).toBe(4001);
  });

  test('H2-AC8 one alarm per object: with two sockets the alarm is the earlier exp, then moves to the later one', async () => {
    const { partyId } = await newParty(GM);
    const a = fresh('ea');
    const b = fresh('eb');
    await added(partyId, GM, a);
    await added(partyId, GM, b);
    const base = Math.floor(now / 1000);
    const pa = await connect(partyId, a, { jwt: await jwtFor(a, { exp: base + 300 }) });
    const pb = await connect(partyId, b, { jwt: await jwtFor(b, { exp: base + 900 }) });
    // let any short job (the D1 mirror) run first
    setNow(now + 10 * 1000);
    await runDue(partyId);
    const first = await alarmAt(partyId);
    expect(first).not.toBeNull();
    expect(first).toBeLessThanOrEqual((base + 300) * 1000 + 1000);
    setNow((base + 300) * 1000 + 1000);
    for (let i = 0; i < 3 && !pa.c.closeInfo; i++) {
      await runDue(partyId);
      await sleep(50);
    }
    expect(await pa.c.closedCode()).toBe(4001);
    expect(pb.c.closeInfo).toBeNull();
    const next = await alarmAt(partyId);
    expect(next, 'the alarm moves to the remaining socket').not.toBeNull();
    expect(next).toBeGreaterThan(first);
    expect(next).toBeLessThanOrEqual((base + 900) * 1000 + 1000);
    setNow((base + 900) * 1000 + 1000);
    for (let i = 0; i < 3 && !pb.c.closeInfo; i++) {
      await runDue(partyId);
      await sleep(50);
    }
    expect(await pb.c.closedCode()).toBe(4001);
  });
});
