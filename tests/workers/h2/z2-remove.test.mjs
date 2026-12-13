// SPEC Z2-AC6 at the live Party object on the table app (Workers runtime, project `h2`): op `remove` by the crawler's
// owner (a player, or a GM on their own crawler, U8) is acked; a player's `remove` of another's crawler is
// `forbidden` with no change; the GM may still remove any crawler. Helpers and readings R1..R12: ./h2.mjs.
// Run: node build.mjs && npx vitest run --project h2 tests/workers/h2/z2-remove.test.mjs
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { DCCSamples } from '../../../dist/lib/dcc-rules.mjs';
import { closeAll } from '../helpers.mjs';
import { added, assign, connect, fresh, gmTable, pop, useAccess } from './h2.mjs';

beforeAll(() => useAccess('kid-z2-remove'));
afterAll(() => vi.restoreAllMocks());

const GM = 'gm-z3@example.test';
const CODES = DCCSamples.codes();

/** A table party: Dana is p1's, Marcus is p2's, Sam has no owner. */
async function table() {
  const t = await gmTable(GM);
  const p1 = fresh('z2a');
  const p2 = fresh('z2b');
  await added(t.partyId, GM, p1);
  await added(t.partyId, GM, p2);
  let snap = await t.c.resync();
  expect((await t.c.op(assign(snap, t.ids.Dana, p1))).type).toBe('ack');
  snap = await t.c.resync();
  expect((await t.c.op(assign(snap, t.ids.Marcus, p2))).type).toBe('ack');
  const a = await connect(t.partyId, p1);
  const b = await connect(t.partyId, p2);
  return { ...t, p1, p2, a, b, done: () => closeAll(t.c, a.c, b.c) };
}
const ids = (snap) => snap.crawlers.map((x) => x.rec.id);

describe('Z2-AC6 remove by the crawler’s owner', () => {
  test('Z2-AC6 a player removes their own crawler: ack; it is gone for everyone', async () => {
    const t = await table();
    const ack = await t.a.c.op(pop('remove', { cid: t.ids.Dana }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    expect(ids(await t.c.resync())).not.toContain(t.ids.Dana);
    expect(ids(await t.b.c.resync())).not.toContain(t.ids.Dana);
    t.done();
  });

  test("Z2-AC6 a player may not remove another player's or an unclaimed crawler (forbidden, no change)", async () => {
    const t = await table();
    const before = await t.a.c.resync();
    for (const cid of [t.ids.Marcus, t.ids.Sam]) {
      expect(await t.a.c.op(pop('remove', { cid })), cid).toMatchObject({ type: 'rejected', code: 'forbidden' });
    }
    const after = await t.a.c.resync();
    expect(after.version).toBe(before.version);
    expect(ids(after)).toEqual(ids(before));
    t.done();
  });

  test('Z2-AC6 a GM removes their own crawler (U8) and still any other crawler', async () => {
    const t = await table();
    expect((await t.c.op(pop('import', { codes: [CODES[0]], own: true }))).type).toBe('ack');
    const snap = await t.c.resync();
    const own = snap.crawlers.find((x) => x.player === GM).rec.id;
    for (const cid of [own, t.ids.Dana, t.ids.Sam]) {
      const ack = await t.c.op(pop('remove', { cid }));
      expect(ack.type, `${cid}: ${JSON.stringify(ack)}`).toBe('ack');
    }
    expect(ids(await t.c.resync())).toEqual([t.ids.Marcus]);
    t.done();
  });

  test("Z2-AC6 a player may not remove the GM's own crawler (forbidden)", async () => {
    const t = await table();
    expect((await t.c.op(pop('import', { codes: [CODES[0]], own: true }))).type).toBe('ack');
    const own = (await t.c.resync()).crawlers.find((x) => x.player === GM).rec.id;
    expect(await t.a.c.op(pop('remove', { cid: own }))).toMatchObject({ type: 'rejected', code: 'forbidden' });
    t.done();
  });
});
