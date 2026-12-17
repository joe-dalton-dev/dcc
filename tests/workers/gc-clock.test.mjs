// SPEC GC (party server part, demo): every snapshot carries the game clock; the DM's clockMove is acked and one
// event carries the new clock (and the crawlers a 2-hour mark levelled) to every device; a player's clockMove is
// refused `forbidden`; a player's own restStart puts their rest on the clock; a reconnect keeps it all.
// Runs in the Workers runtime (vitest project `demo`); needs `node build.mjs` first.
import { describe, expect, test } from 'vitest';
import { closeAll, connect, createParty, join, needExports, pop, sleep } from './helpers.mjs';

describe('GC the game clock over the party WebSocket (demo)', () => {
  test('GC-AC2 GC-AC3 GC-AC4 snapshot clock, DM move with a 2-hour mark, player rest, reconnect', async () => {
    needExports();
    const p = await createParty();
    const player = await join(p);
    const g = await connect(p.partyId, p.gm);
    const pl = await connect(p.partyId, player);
    expect(g.snap.clock).toMatchObject({ floor: 1, days: 5, t: 0, now: null, rests: [] });
    expect(pl.snap.clock).toEqual(g.snap.clock);
    const cid = g.snap.crawlers[0].rec.id;
    expect((await pl.c.op(pop('claim', { cid }))).type).toBe('ack');

    const refused = await pl.c.op(pop('clockMove', { by: 600 }));
    expect(refused).toMatchObject({ type: 'rejected', code: 'forbidden' });

    const s1 = await pl.c.resync();
    const ver = s1.crawlers.find((x) => x.rec.id === cid).ver;
    const r = await pl.c.op(pop('restStart', { cid, base: ver, kind: 'short' }));
    expect(r.type, JSON.stringify(r)).toBe('ack');
    expect(r.result).toMatchObject({ instant: false, secs: 7200 });

    g.c.drain();
    pl.c.drain();
    const a = await g.c.op(pop('clockMove', { by: 7200 }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    const ev = await pl.c.next((m) => m && m.type === 'event' && m.version === a.version, 'the clockMove event');
    expect(ev.clock.t).toBe(7200);
    expect(ev.clock.rests).toEqual([]);
    expect(ev.clock.marks.map((m) => m.kind).sort()).toEqual(['level', 'rest']);
    for (const m of ev.clock.marks) expect(m.prev, 'no saved crawler state goes to the devices').toBeUndefined();
    for (const x of ev.crawlers) expect(x.rec.state.level).toBe(2);

    const before = await g.c.resync();
    closeAll(g.c, pl.c);
    await sleep(20);
    const again = await connect(p.partyId, p.gm);
    expect(again.snap.clock).toEqual(before.clock);
    expect(again.snap.clock.t).toBe(7200);

    const back = await again.c.op(pop('clockMove', { by: -7200 }));
    expect(back).toMatchObject({ type: 'rejected', code: 'crossing' });
    const undo = await again.c.op(pop('clockMove', { by: -7200, how: 'undo' }));
    expect(undo.type, JSON.stringify(undo)).toBe('ack');
    const after = await again.c.resync();
    expect(after.clock.t).toBe(0);
    expect(after.clock.rests.map((x) => x.cid)).toEqual([cid]);
    for (const x of after.crawlers) expect(x.rec.state.level).toBe(1);
    closeAll(again.c);
  });
});
