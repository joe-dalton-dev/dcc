// SPEC U8-AC3 and U8-AC4 at the live Party object on the table app (Workers runtime, project `h2`): a GM's socket
// sends op `import` with `own: true`.
//   U8R1 The GM's seat on the table is the GM's email, so the new crawler's `player` (the GM's view, R6) is that email.
//   U8R2 `you.crawlerId` is on every snapshot (resync) and on the event after the op (a test accepts it on the event
//        frame as `event.you`); /api/parties/<id>/me gives the same id (R8).
// Helpers and readings R1..R12: ./h2.mjs. Run: node build.mjs && npx vitest run --project h2 tests/workers/h2/u8-object.test.mjs
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { DCCSamples } from '../../../dist/lib/dcc-rules.mjs';
import { closeAll } from '../helpers.mjs';
import { added, assign, connect, entryOf, fresh, gmTable, partyMe, pop, useAccess } from './h2.mjs';

beforeAll(() => useAccess('kid-u8-object'));
afterAll(() => vi.restoreAllMocks());

const CODES = DCCSamples.codes();
const GM = 'gm-u8@example.test';

describe('U8-AC3 a GM imports their own character', () => {
  test('U8-AC3 own: true with one code: ack; the new crawler is owned by the GM email and the GM may act on it', async () => {
    const t = await gmTable(GM);
    const before = await t.c.resync();
    expect(before.you.crawlerId ?? null).toBeNull();
    const ack = await t.c.op(pop('import', { codes: [CODES[0]], own: true }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const after = await t.c.resync();
    expect(after.crawlers).toHaveLength(before.crawlers.length + 1);
    const mine = after.crawlers.filter((x) => x.player === GM);
    expect(mine, 'exactly one crawler is the GM’s').toHaveLength(1);
    expect(before.crawlers.map((x) => x.rec.id)).not.toContain(mine[0].rec.id);
    for (const nm of ['Dana', 'Marcus', 'Sam']) expect(entryOf(after, t.ids[nm]).player).toBe('');
    closeAll(t.c);
  });

  test('U8-AC4 you.crawlerId names the GM’s own crawler in the snapshot, in the event after the import, and in /me', async () => {
    const t = await gmTable(GM);
    t.c.drain();
    const ack = await t.c.op(pop('import', { codes: [CODES[1]], own: true }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const ev = await t.c.next('event', 'the import event');
    const snap = await t.c.resync();
    const own = snap.crawlers.find((x) => x.player === GM).rec.id;
    expect(snap.you).toMatchObject({ role: 'gm', crawlerId: own });
    if (ev.you !== undefined) expect(ev.you).toMatchObject({ role: 'gm', crawlerId: own });
    expect(ev.you, 'the event carries `you` with the GM’s new crawler (U8-AC4)').toBeTruthy();
    expect((await partyMe(t.partyId, GM)).json).toMatchObject({ role: 'gm', crawlerId: own });
    // a fresh socket gets it on its snapshot
    const again = await connect(t.partyId, GM);
    expect(again.snap.you).toMatchObject({ role: 'gm', crawlerId: own });
    closeAll(t.c, again.c);
  });

  test('U8-AC3 a second own import is forbidden, with no change', async () => {
    const t = await gmTable(GM);
    expect((await t.c.op(pop('import', { codes: [CODES[0]], own: true }))).type).toBe('ack');
    const snap = await t.c.resync();
    expect(await t.c.op(pop('import', { codes: [CODES[1]], own: true }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    expect((await t.c.resync()).version).toBe(snap.version);
    closeAll(t.c);
  });

  test('U8-AC3 own with two codes or with replace is forbidden', async () => {
    const t = await gmTable(GM);
    const snap = await t.c.resync();
    expect(await t.c.op(pop('import', { codes: [CODES[0], CODES[1]], own: true }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    expect(await t.c.op(pop('import', { codes: [CODES[0]], replace: t.ids.Dana, own: true }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    expect((await t.c.resync()).version).toBe(snap.version);
    closeAll(t.c);
  });

  test('U8-AC3 own: false and other values are refused invalid', async () => {
    const t = await gmTable(GM);
    for (const own of [false, 'true', 1]) {
      expect(await t.c.op(pop('import', { codes: [CODES[0]], own })), String(own)).toMatchObject({
        type: 'rejected',
        code: 'invalid',
      });
    }
    closeAll(t.c);
  });

  test('U8-AC3 a GM import without own stays unowned, many codes allowed, and gives the GM no crawler', async () => {
    const t = await gmTable(GM);
    const before = await t.c.resync();
    const ack = await t.c.op(pop('import', { codes: [CODES[0], CODES[1]] }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const after = await t.c.resync();
    expect(after.crawlers).toHaveLength(before.crawlers.length + 2);
    expect(after.crawlers.filter((x) => x.player !== '')).toEqual([]);
    expect(after.you.crawlerId ?? null).toBeNull();
    closeAll(t.c);
  });

  test('U8-AC3 an unowned import does not block a later own import', async () => {
    const t = await gmTable(GM);
    expect((await t.c.op(pop('import', { codes: [CODES[0]] }))).type).toBe('ack');
    expect((await t.c.op(pop('import', { codes: [CODES[1]], own: true }))).type).toBe('ack');
    closeAll(t.c);
  });

  test('U8-AC3 a player’s import is owned as before, with or without own', async () => {
    const t = await gmTable(GM);
    const a = fresh('u8pa');
    const b = fresh('u8pb');
    await added(t.partyId, GM, a);
    await added(t.partyId, GM, b);
    const pa = await connect(t.partyId, a);
    const pb = await connect(t.partyId, b);
    expect((await pa.c.op(pop('import', { codes: [CODES[0]] }))).type).toBe('ack');
    expect((await pb.c.op(pop('import', { codes: [CODES[1]], own: true }))).type).toBe('ack');
    const g = await t.c.resync();
    expect(g.crawlers.filter((x) => x.player === a)).toHaveLength(1);
    expect(g.crawlers.filter((x) => x.player === b)).toHaveLength(1);
    expect((await pa.c.resync()).you.crawlerId).toBeTruthy();
    expect((await pb.c.resync()).you.crawlerId).toBeTruthy();
    closeAll(t.c, pa.c, pb.c);
  });
});

describe('U8-AC4 assign to the GM’s own email', () => {
  test('U8-AC4 the GM assigns a crawler to their own email: you.crawlerId names it, and a GM who owns one may not own-import', async () => {
    const t = await gmTable(GM);
    const snap = await t.c.resync();
    t.c.drain();
    const ack = await t.c.op(assign(snap, t.ids.Dana, GM));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const ev = await t.c.next('event', 'the assign event');
    expect(ev.you, 'the event carries the GM’s new `you`').toMatchObject({ role: 'gm', crawlerId: t.ids.Dana });
    expect((await t.c.resync()).you).toMatchObject({ role: 'gm', crawlerId: t.ids.Dana });
    expect((await partyMe(t.partyId, GM)).json).toMatchObject({ role: 'gm', crawlerId: t.ids.Dana });
    expect(await t.c.op(pop('import', { codes: [CODES[0]], own: true }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    // unassigning ends it
    const snap2 = await t.c.resync();
    expect((await t.c.op(assign(snap2, t.ids.Dana, ''))).type).toBe('ack');
    expect((await t.c.resync()).you.crawlerId ?? null).toBeNull();
    closeAll(t.c);
  });

  test('U8-AC4 a player’s you is unchanged: a GM with no crawler has crawlerId null', async () => {
    const t = await gmTable(GM);
    expect((await t.c.resync()).you.crawlerId ?? null).toBeNull();
    closeAll(t.c);
  });
});
