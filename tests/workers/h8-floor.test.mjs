// SPEC H8-AC1 and H8-AC2 (party server part, demo): over the party WebSocket the GM's `floorSet { floor }` is acked,
// one `event` reaches every open socket (a second GM device and a player) carrying every crawler on the new Floor and
// one `edit` log entry per crawler, and the snapshot after a reconnect keeps it. A player's floorSet is refused
// `forbidden` and changes nothing; a bad floor is refused `invalid`.
// Readings (as tests/unit/h8-floor.test.mjs): F1 floorSet is a party op { opId, type, floor } (no cid, no base);
//   F2 the log entry is { kind: 'edit', field: 'floor', was, value }; the event's `log` carries the entries.
// Runs in the Workers runtime (vitest project `demo`); needs `node build.mjs` first.
import { describe, expect, test } from 'vitest';
import { closeAll, connect, createParty, join, needExports, pop, sleep } from './helpers.mjs';

const floors = (snap) => snap.crawlers.map((x) => x.rec.state.floor);

describe('H8-AC1 floorSet over the party WebSocket (demo)', () => {
  test('H8-AC1 H8-AC2 a GM floorSet is acked and reaches every device in one event; a reconnect keeps it', async () => {
    needExports();
    const p = await createParty();
    const player = await join(p);
    const g = await connect(p.partyId, p.gm);
    const g2 = await connect(p.partyId, p.gm); // the GM's second device
    const pl = await connect(p.partyId, player);
    const n = g.snap.crawlers.length;
    expect(n).toBeGreaterThanOrEqual(3);
    const was = Object.fromEntries(g.snap.crawlers.map((x) => [x.rec.id, x.rec.state.floor]));
    g2.c.drain();
    pl.c.drain();

    const a = await g.c.op(pop('floorSet', { floor: 4 }));
    expect(a.type, JSON.stringify(a)).toBe('ack');
    expect(a.version).toBe(g.snap.version + 1);

    for (const [who, cl] of [
      ['gm device 2', g2.c],
      ['player', pl.c],
    ]) {
      const ev = await cl.next(
        (m) => m && m.type === 'event' && m.version === a.version,
        `the floorSet event (${who})`,
      );
      expect(ev.crawlers.length, `${who}: the event carries every crawler`).toBe(n);
      for (const x of ev.crawlers) {
        expect(x.rec.state.floor, `${who}: ${x.rec.id} on Floor 4`).toBe(4);
        expect(x.ver).toBe(a.version);
      }
      const entries = (ev.log || []).filter((e) => e && e.kind === 'edit' && e.field === 'floor');
      expect(entries.length, `${who}: one floor entry per crawler`).toBe(n);
      for (const e of entries) {
        expect(e.value).toBe(4);
        expect(e.was).toBe(was[e.cid]);
      }
      expect(await cl.sees((m) => m && m.type === 'event' && m.version > a.version, 200)).toBe(false);
    }

    const before = await g.c.resync();
    expect(floors(before)).toEqual(Array(n).fill(4));
    closeAll(g.c, g2.c, pl.c);
    await sleep(20);
    const again = await connect(p.partyId, p.gm);
    expect(again.snap).toEqual(before);
    for (const x of again.snap.crawlers) {
      const last = (again.snap.logs[x.rec.id] || []).filter((e) => e.kind === 'edit' && e.field === 'floor');
      expect(last.length, `${x.rec.id}: the floor entry is kept`).toBe(1);
    }
    closeAll(again.c);
  });

  test('H8-AC1 a player floorSet is refused forbidden, even owning a crawler; nothing changes and no event is sent', async () => {
    needExports();
    const p = await createParty();
    const player = await join(p);
    const g = await connect(p.partyId, p.gm);
    const pl = await connect(p.partyId, player);
    const cid = g.snap.crawlers[0].rec.id;
    expect((await pl.c.op(pop('claim', { cid }))).type).toBe('ack');
    const s0 = await g.c.resync();
    g.c.drain();
    for (const floor of [2, 1, 99]) {
      const r = await pl.c.op(pop('floorSet', { floor }));
      expect(r, `player floorSet ${floor}`).toMatchObject({ type: 'rejected', code: 'forbidden' });
    }
    expect(await g.c.sees('event', 300)).toBe(false);
    const s1 = await g.c.resync();
    expect(s1.version).toBe(s0.version);
    expect(floors(s1)).toEqual(floors(s0));
    closeAll(g.c, pl.c);
  });

  test('H8-AC1 a bad floor from the GM is refused invalid (zod) and changes nothing', async () => {
    needExports();
    const p = await createParty();
    const g = await connect(p.partyId, p.gm);
    const s0 = g.snap;
    for (const fields of [{ floor: 0 }, { floor: 100 }, { floor: 2.5 }, { floor: '3' }, {}, { floor: 3, cid: 'x' }]) {
      const r = await g.c.op(pop('floorSet', fields));
      expect(r, JSON.stringify(fields)).toMatchObject({ type: 'rejected', code: 'invalid' });
    }
    const s1 = await g.c.resync();
    expect(s1.version).toBe(s0.version);
    expect(floors(s1)).toEqual(floors(s0));
    closeAll(g.c);
  });
});
