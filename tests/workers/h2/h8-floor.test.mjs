// SPEC H8-AC1 on the table (vitest project h2: SITE=table, APP=table): the GM's floorSet over the party WebSocket is
// acked and every member's socket gets the event with every crawler on the new Floor; a member, even one the GM
// assigned a crawler to, is refused `forbidden`. The demo side is tests/workers/h8-floor.test.mjs.
// The GM email gm-floor@example.test is on GM_EMAILS in this project's test config only.
// Run: node build.mjs && npx vitest run --project h2
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { closeAll } from '../helpers.mjs';
import { added, assign, connect, fresh, gmTable, pop, useAccess } from './h2.mjs';

beforeAll(() => useAccess('kid-h8-floor'));
afterAll(() => vi.restoreAllMocks());

const FLOOR_GM = 'gm-floor@example.test';
const floors = (snap) => snap.crawlers.map((x) => x.rec.state.floor);

describe('H8-AC1 floorSet on the table', () => {
  test('H8-AC1 the GM sets the Floor for the whole party; an assigned member sees it and is refused their own floorSet', async () => {
    const t = await gmTable(FLOOR_GM);
    const p1 = fresh('floor-one');
    await added(t.partyId, FLOOR_GM, p1);
    let snap = await t.c.resync();
    expect((await t.c.op(assign(snap, t.ids.Dana, p1))).type).toBe('ack');
    const a = await connect(t.partyId, p1);
    a.c.drain();

    const ack = await t.c.op(pop('floorSet', { floor: 3 }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const ev = await a.c.next((m) => m && m.type === 'event' && m.version === ack.version, "the member's event");
    expect(ev.crawlers.length).toBe(snap.crawlers.length);
    for (const x of ev.crawlers) expect(x.rec.state.floor).toBe(3);

    snap = await t.c.resync();
    t.c.drain();
    for (const floor of [5, 1]) {
      expect(await a.c.op(pop('floorSet', { floor }))).toMatchObject({ type: 'rejected', code: 'forbidden' });
    }
    expect(await t.c.sees('event', 300)).toBe(false);
    const after = await t.c.resync();
    expect(after.version).toBe(snap.version);
    expect(floors(after)).toEqual(Array(snap.crawlers.length).fill(3));
    closeAll(t.c, a.c);
  });
});
