// SPEC F3-AC14 in the Workers runtime: every cap in SPEC F "Caps (per party)" with its stated outcome.
//   Crawlers 12 (import rejected cap); seats 40: 4 GM and 36 player seats (review-F3 decision 2; 409 full only when
//   no idle player seat can be freed, in f3-review.test.mjs); open connections 20 (upgrade 429 full), at most 4 per seat;
//   client message 128 KiB (rejected too_big; a second within 60 s closes 1009); 30 messages per 10 s per connection
//   (rejected rate; three within 60 s closes 4008); 4 codes per import, DCC5 <= 20,000 and DCT1 <= 60,000 characters
//   (rejected invalid); failed link exchanges 20 per hour (429 rate, in f3-http.test.mjs); roll log 50 and undo 20
//   per crawler, remembered opIds 1,000 (oldest dropped).
// Messages per connection changed with the lead decisions from review-F4 (decision 2): 5 a second with a burst of 20,
// then rejected rate, and 3 strikes close 1008. The rest is in tests/workers/budgets/budgets.test.mjs.
// The creator's seat is one of the 4 GM seats (lead reading F3: it counts toward the 40).
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';
import { DCCSamples } from '../../dist/lib/dcc-rules.mjs';
import { opFrame } from '../support/f3-readings.mjs';
import {
  closeAll,
  connect,
  cop,
  createParty,
  crawlerByName,
  exchange,
  pop,
  sleep,
  stubOf,
  upgrade,
} from './helpers.mjs';

const KiB = 1024;
const count = (partyId, sql, ...args) =>
  runInDurableObject(stubOf(partyId), (_i, state) => state.storage.sql.exec(sql, ...args).one().n);

/** Connect, retrying while closed sockets are still being let go (the 20-connection cap). */
async function connectRetry(partyId, cookie) {
  for (let i = 0; i < 50; i++) {
    const u = await upgrade(partyId, cookie);
    if (u.status === 101) return { c: u.client, snap: await u.client.next('snapshot', 'snapshot') };
    expect(u.status, u.text).toBe(429);
    await sleep(50);
  }
  throw new Error('could not reconnect: the connection cap never freed');
}
/**
 * Send `total` ops, at most `per` on one connection (20, the burst of review-F4 decision 2), each after the last one's
 * outcome. The local snapshot follows
 * the events, so every crawler op carries its crawler's current ver as base.
 */
async function sendAll(partyId, cookie, makeOp, total, per = 20) {
  const outs = [];
  let sent = 0;
  while (sent < total) {
    const { c, snap } = await connectRetry(partyId, cookie);
    const n = Math.min(per, total - sent);
    for (let i = 0; i < n; i++) {
      const out = await c.op(makeOp(snap, sent + i));
      outs.push(out);
      if (out.type !== 'ack') continue;
      const ev = await c.next((m) => m.type === 'event' && m.version === out.version, `event ${out.version}`);
      snap.version = ev.version;
      for (const x of ev.crawlers) snap.crawlers[snap.crawlers.findIndex((y) => y.rec.id === x.rec.id)] = x;
    }
    sent += n;
    closeAll(c);
    await sleep(10);
  }
  return outs;
}

describe('F3-AC14 caps', () => {
  test('F3-AC14 crawlers: 12 per party; an import past 12 is rejected cap with no change', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const codes = DCCSamples.codes();
    expect(snap.crawlers.length).toBe(3);
    expect((await c.op(pop('import', { codes: [codes[0], codes[1], codes[2], codes[0]] }))).type).toBe('ack'); // 7
    expect((await c.op(pop('import', { codes: [codes[1], codes[2], codes[0], codes[1]] }))).type).toBe('ack'); // 11
    const before = await c.resync();
    expect(before.crawlers.length).toBe(11);
    expect(await c.op(pop('import', { codes: [codes[0], codes[1]] }))).toMatchObject({ type: 'rejected', code: 'cap' });
    expect((await c.op(pop('import', { codes: [codes[2]] }))).type).toBe('ack'); // 12
    expect(await c.op(pop('import', { codes: [codes[0]] }))).toMatchObject({ type: 'rejected', code: 'cap' });
    const after = await c.resync();
    expect(after.crawlers.length).toBe(12);
    expect(after.version).toBe(before.version + 1);
    closeAll(c);
  });

  test('F3-AC14 (review-F3) seats: 40 = 4 GM + 36 player seats; more players free idle seats, never the GM', async () => {
    // Updated for the lead decisions from review-F3 (decision 2; caps table "Seats"): the old version expected the
    // 41st exchange, the GM's included, to answer 409 full. Now a full player side frees its oldest idle unclaimed
    // seat, and GM seats never compete with player seats; 409 full is covered in f3-review.test.mjs.
    const p = await createParty();
    const results = [];
    for (let i = 0; i < 41; i++) results.push((await exchange(p.partyId, 'join', p.inviteSecret)).status);
    expect(results.every((s) => s === 200)).toBe(true);
    expect(await count(p.partyId, 'SELECT COUNT(*) AS n FROM seats'), '1 GM + 36 players').toBe(37);
    const gm = await exchange(p.partyId, 'gm', p.gmSecret);
    expect(gm.status, gm.text).toBe(200);
    expect(await count(p.partyId, 'SELECT COUNT(*) AS n FROM seats')).toBe(38);
    // a full party is not a failed exchange: many more joins never turn into 429
    for (let i = 0; i < 22; i++) expect((await exchange(p.partyId, 'join', p.inviteSecret)).status).toBe(200);
    expect((await exchange(p.partyId, 'gm', p.gmSecret)).status).toBe(200);
    expect(await count(p.partyId, 'SELECT COUNT(*) AS n FROM seats')).toBeLessThanOrEqual(40);
  });

  test('F3-AC14 open connections: 20; the next upgrade answers 429 full; closing one frees a place', async () => {
    // (review-F3 decision 4) at most 4 sockets per seat, so the 20 are spread over 5 seats and the 21st comes from
    // a sixth seat.
    const p = await createParty();
    const cookies = [p.gm];
    for (let i = 0; i < 5; i++) cookies.push((await exchange(p.partyId, 'join', p.inviteSecret)).cookie);
    const clients = [];
    for (let i = 0; i < 20; i++) clients.push((await connect(p.partyId, cookies[i % 5])).c);
    const u = await upgrade(p.partyId, cookies[5]);
    expect(u.status).toBe(429);
    expect(u.json).toEqual({ error: 'full' });
    expect(u.client).toBeNull();
    clients.shift().close();
    const again = await connectRetry(p.partyId, cookies[5]);
    expect(again.snap.type).toBe('snapshot');
    closeAll(again.c, ...clients);
  });

  test('F3-AC14 message size: over 128 KiB is rejected too_big with no change; a second within 60 s closes 1009', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana').rec.id;
    const big = opFrame(cop(snap, 'reminderAdd', dana, { text: 'x'.repeat(128 * KiB), on: false }));
    c.send(big);
    expect(await c.next('rejected', 'too_big')).toMatchObject({ code: 'too_big' });
    expect((await c.resync()).version).toBe(snap.version);
    expect(c.closeInfo).toBeNull();
    c.send('y'.repeat(128 * KiB + 1));
    expect(await c.closedCode()).toBe(1009);
  });

  test('F3-AC14 a frame of 100 KiB is not too_big (the cap is 128 KiB)', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    c.send(' '.repeat(100 * KiB));
    const r = await c.next('rejected', 'rejected');
    expect(r.code).toBe('invalid');
    expect(c.closeInfo).toBeNull();
    expect((await c.resync()).version).toBe(snap.version);
    closeAll(c);
  });

  test('F3-AC14 (review-F4) messages: a burst of 20 per connection; then rejected rate; the third strike closes 1008', async () => {
    // Updated for the lead decisions from review-F4 (decision 2): was 30 per 10 s and close 4008.
    const p = await createParty();
    const { c } = await connect(p.partyId, p.gm);
    const ops = Array.from({ length: 30 }, (_, i) => pop('rename', { name: `Party ${i}` }));
    for (const op of ops) c.send(opFrame(op));
    const code = await c.closedCode();
    expect(code).toBe(1008);
    const outcomes = c.all.filter((m) => m && (m.type === 'ack' || m.type === 'rejected'));
    const acks = outcomes.filter((m) => m.type === 'ack');
    const rated = outcomes.filter((m) => m.type === 'rejected');
    expect(acks.slice(0, 20).map((a) => a.opId)).toEqual(ops.slice(0, 20).map((o) => o.opId));
    expect(acks.length, 'at most a token or two refills while 30 frames arrive').toBeLessThanOrEqual(22);
    expect(rated.length).toBeGreaterThanOrEqual(2);
    expect(rated.length).toBeLessThanOrEqual(3);
    expect(rated.every((r) => r.code === 'rate')).toBe(true);
    // a new connection has its own bucket
    const fresh = await connectRetry(p.partyId, p.gm);
    expect((await fresh.c.op(pop('rename', { name: 'Calm' }))).type).toBe('ack');
    closeAll(fresh.c);
  });

  test('F3-AC14 codes per import: more than 4 codes is invalid', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const code = DCCSamples.codes()[0];
    expect(await c.op(pop('import', { codes: Array(5).fill(code) }))).toMatchObject({ code: 'invalid' });
    expect(await c.op(pop('import', { codes: [] }))).toMatchObject({ code: 'invalid' });
    expect((await c.resync()).crawlers.length).toBe(snap.crawlers.length);
    closeAll(c);
  });

  test('F3-AC14 roll log: at most 50 entries per crawler, oldest dropped (storage and snapshot)', async () => {
    const p = await createParty();
    const roll = { kind: 'stat', name: 'STR', untrained: false, adv: false, dis: false, mod: 0, target: null };
    let dana;
    const outs = await sendAll(
      p.partyId,
      p.gm,
      (snap) => {
        dana = dana || crawlerByName(snap, 'Dana').rec.id;
        return cop(snap, 'roll', dana, roll);
      },
      55,
    );
    expect(
      outs.every((o) => o.type === 'ack'),
      JSON.stringify(outs.find((o) => o.type !== 'ack')),
    ).toBe(true);
    const { c, snap } = await connectRetry(p.partyId, p.gm);
    const firstId = outs[0].result && outs[0].result.logId;
    expect(snap.logs[dana].length).toBe(50);
    if (firstId) expect(snap.logs[dana].map((e) => e.id)).not.toContain(firstId);
    expect(await count(p.partyId, 'SELECT COUNT(*) AS n FROM logs WHERE cid = ?', dana)).toBe(50);
    closeAll(c);
  });

  test('F3-AC14 undo: at most 20 steps per crawler', async () => {
    const p = await createParty();
    let dana;
    const outs = await sendAll(
      p.partyId,
      p.gm,
      (snap, i) => {
        dana = dana || crawlerByName(snap, 'Dana').rec.id;
        return cop(snap, 'edit', dana, { field: 'level', value: i % 2 === 0 ? 2 : 1 });
      },
      25,
    );
    expect(
      outs.every((o) => o.type === 'ack'),
      JSON.stringify(outs.find((o) => o.type !== 'ack')),
    ).toBe(true);
    expect(await count(p.partyId, 'SELECT COUNT(*) AS n FROM undo WHERE cid = ?', dana)).toBe(20);
  });

  test('F3-AC14 remembered opIds: the last 1,000 outcomes', async () => {
    const p = await createParty();
    const outs = await sendAll(p.partyId, p.gm, (_snap, i) => pop('rename', { name: `Party ${i % 7}` }), 1005, 20);
    expect(outs.every((o) => o.type === 'ack')).toBe(true);
    expect(await count(p.partyId, 'SELECT COUNT(*) AS n FROM ops')).toBe(1000);
  }, 120000);
});
