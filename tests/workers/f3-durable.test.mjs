// SPEC F3-AC9 (state survives an object restart) and F3-AC6 (no per-connection state in memory except the socket
// attachment, so a socket keeps working after the object hibernates). In this runtime a socket held open by the test
// keeps its object from being evicted, so hibernation is simulated the way the runtime wakes an object: a new
// instance of the exported Party class on the same state handles the next frame through webSocketMessage().
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';
import { opFrame } from '../support/f3-readings.mjs';
import { Party } from './entry.mjs';
import {
  api,
  closeAll,
  connect,
  cop,
  createParty,
  crawlerByName,
  env,
  exchange,
  join,
  needExports,
  pop,
  sleep,
  stubOf,
} from './helpers.mjs';

describe('F3-AC9 restart', () => {
  test('F3-AC9 state survives an object restart: the snapshot is unchanged after evict and reopen', async () => {
    const p = await createParty();
    const player = await join(p);
    let g = await connect(p.partyId, p.gm);
    let pl = await connect(p.partyId, player);
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
    expect((await pl.c.op(pop('claim', { cid: marcus }))).type).toBe('ack');
    let snap = await g.c.resync();
    expect((await g.c.op(cop(snap, 'damage', dana, { amount: 5, mode: 'normal' }))).type).toBe('ack');
    snap = await g.c.resync();
    const roll = { kind: 'stat', name: 'STR', untrained: false, adv: false, dis: false, mod: 0, target: null };
    expect((await g.c.op(cop(snap, 'roll', dana, roll))).type).toBe('ack');
    expect((await g.c.op(pop('rename', { name: 'Kept Party' }))).type).toBe('ack');
    const before = await g.c.resync();
    const beforePlayer = await pl.c.resync();
    closeAll(g.c, pl.c);
    await sleep(20);

    await evictDurableObject(stubOf(p.partyId), { webSockets: 'close' });

    g = await connect(p.partyId, p.gm);
    pl = await connect(p.partyId, player);
    expect(g.snap).toEqual(before);
    expect(pl.snap).toEqual(beforePlayer);
    expect(g.snap.party.name).toBe('Kept Party');
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: player })).json.crawlerId).toBe(marcus);
    // the links, the dedupe memory and the version all carry on
    expect((await exchange(p.partyId, 'join', p.inviteSecret)).status).toBe(200);
    const next = await g.c.op(cop(g.snap, 'heal', dana, { slots: 1 }));
    expect(next).toMatchObject({ type: 'ack', version: before.version + 1 });
    closeAll(g.c, pl.c);
  });

  test('F3-AC9 a link reset survives a restart (old epoch still refused)', async () => {
    const p = await createParty();
    const player = await join(p);
    expect((await api('POST', `/api/parties/${p.partyId}/links/invite`, { cookie: p.gm })).status).toBe(200);
    await evictDurableObject(stubOf(p.partyId), { webSockets: 'close' }).catch(() => {});
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: player })).status).toBe(401);
    expect((await exchange(p.partyId, 'join', p.inviteSecret)).status).toBe(403);
  });
});

describe('F3-AC6 hibernation-safe sockets', () => {
  test('F3-AC6 a fresh Party instance (as after hibernation) handles the next frame on an open socket', async () => {
    needExports();
    const p = await createParty();
    const player = await join(p);
    const g = await connect(p.partyId, p.gm);
    const pl = await connect(p.partyId, player);
    const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
    const claim = pop('claim', { cid: marcus });
    await runInDurableObject(stubOf(p.partyId), async (_inst, state) => {
      const fresh = new Party(state, env); // a new instance: nothing in memory but what storage and attachments hold
      const sockets = state.getWebSockets();
      expect(sockets.length).toBe(2);
      // find the player's socket by trying the claim on each fresh-instance path: the GM's claim is forbidden
      for (const ws of sockets) await fresh.webSocketMessage(ws, JSON.stringify(opFrame(claim)));
    });
    const pAck = await pl.c.next(
      (m) => m.opId === claim.opId && m.type !== 'event',
      'claim outcome on the player socket',
    );
    const gOut = await g.c.next((m) => m.opId === claim.opId && m.type !== 'event', 'claim outcome on the GM socket');
    expect(pAck.type, 'the player (role and seat from the attachment) may claim').toBe('ack');
    expect(gOut).toMatchObject({ type: 'rejected', code: 'forbidden' });
    const op = cop(await g.c.resync(), 'damage', marcus, { amount: 4, mode: 'normal' });
    await runInDurableObject(stubOf(p.partyId), async (_inst, state) => {
      const fresh = new Party(state, env);
      for (const ws of state.getWebSockets()) await fresh.webSocketMessage(ws, JSON.stringify(opFrame(op)));
    });
    const outs = [
      await g.c.next((m) => m.opId === op.opId && m.type !== 'event', 'GM heal outcome'),
      await pl.c.next((m) => m.opId === op.opId && m.type !== 'event', 'player heal outcome'),
    ];
    // both seats sent the same opId from the same base: two different ops (seat:opId); the second is stale
    expect(outs.map((o) => o.type).sort()).toEqual(['ack', 'rejected']);
    expect(outs.find((o) => o.type === 'rejected').code).toBe('stale');
    closeAll(g.c, pl.c);
  });

  test('F3-AC6 (review-F4) the rate bucket lives in the attachment: it carries over to a fresh instance', async () => {
    // Updated for the lead decisions from review-F4 (decision 2): the burst is 20 (was 30 per 10 s), so 19 frames
    // nearly empty the bucket; 3 strikes close 1008 (was 4008).
    const p = await createParty();
    const g = await connect(p.partyId, p.gm);
    const ops = Array.from({ length: 19 }, (_, i) => pop('rename', { name: `Party ${i}` }));
    for (const op of ops) g.c.send(opFrame(op));
    await g.c.next((m) => m.opId === ops[18].opId && m.type !== 'event', 'the 19th outcome');
    const extra = Array.from({ length: 5 }, (_, i) => pop('rename', { name: `Fresh ${i}` }));
    await runInDurableObject(stubOf(p.partyId), async (_inst, state) => {
      const fresh = new Party(state, env);
      const [ws] = state.getWebSockets();
      for (const op of extra) {
        try {
          await fresh.webSocketMessage(ws, JSON.stringify(opFrame(op)));
        } catch {} // the socket may be closed 1008 after the third refusal
      }
    });
    await sleep(200);
    const outs = g.c.all.filter((m) => m && extra.some((o) => o.opId === m.opId) && m.type !== 'event');
    expect(
      outs.some((o) => o.type === 'rejected' && o.code === 'rate'),
      `the fresh instance kept counting: ${JSON.stringify(outs)}`,
    ).toBe(true);
    closeAll(g.c);
  });
});
