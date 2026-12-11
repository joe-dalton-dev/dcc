// Integrator, Phase 3 + 4 (second test writer), INT-1 in the Workers runtime on the table app: Phase 4's ops (4a's
// debuffs and Popularity, 4c's gear) go through the table's assignment rules. A player acts only on the crawler the
// GM assigned to them; others' crawlers are read-only; popAward and popLoss stay the GM's alone. The unit side (every
// Phase 4 op type) is tests/unit/int-p34.test.mjs. Run: node build.mjs && npx vitest run --project h2
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { closeAll } from '../helpers.mjs';
import { added, assign, connect, cop, fresh, gmTable, useAccess } from './h2.mjs';

beforeAll(() => useAccess('kid-int-p4'));
afterAll(() => vi.restoreAllMocks());

const INT_GM = 'gm-int-p4@example.test';

/** A party whose Dana is assigned to player one; player two has no crawler. */
async function table() {
  const t = await gmTable(INT_GM);
  const p1 = fresh('int-one');
  const p2 = fresh('int-two');
  await added(t.partyId, INT_GM, p1);
  await added(t.partyId, INT_GM, p2);
  const snap = await t.c.resync();
  expect((await t.c.op(assign(snap, t.ids.Dana, p1))).type).toBe('ack');
  const a = await connect(t.partyId, p1);
  const b = await connect(t.partyId, p2);
  return { ...t, p1, p2, a, b, done: () => closeAll(t.c, a.c, b.c) };
}

const PHASE4 = [
  ['effectAdd', { effect: 'bleed' }],
  ['wealth', { field: 'gold', delta: 5 }],
  ['cleanUp', {}],
];

describe('INT-1 Phase 4 ops on the table follow the assignment', () => {
  for (const [type, fields] of PHASE4) {
    test(`INT-1 ${type}: the assigned player on their crawler is acked; on another crawler, or unassigned, forbidden`, async () => {
      const t = await table();
      let mine = await t.a.c.resync();
      const own = await t.a.c.op(cop(mine, type, t.ids.Dana, fields));
      expect(own.type, JSON.stringify(own)).toBe('ack');
      mine = await t.a.c.resync();
      expect(await t.a.c.op(cop(mine, type, t.ids.Marcus, fields))).toMatchObject({
        type: 'rejected',
        code: 'forbidden',
      });
      const none = await t.b.c.resync();
      expect(await t.b.c.op(cop(none, type, t.ids.Dana, fields))).toMatchObject({
        type: 'rejected',
        code: 'forbidden',
      });
      const gm = await t.c.resync();
      const g = await t.c.op(cop(gm, type, t.ids.Sam, fields));
      expect(g.type, JSON.stringify(g)).toBe('ack');
      t.done();
    });
  }

  test('INT-1 popAward and popLoss: forbidden to a player even on their assigned crawler', async () => {
    const t = await table();
    const mine = await t.a.c.resync();
    expect(await t.a.c.op(cop(mine, 'popAward', t.ids.Dana, { reason: 'event' }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    expect(await t.a.c.op(cop(mine, 'popLoss', t.ids.Dana, { reasons: ['boring'] }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    t.done();
  });

  test('INT-1 after the GM unassigns, the former player may no longer send Phase 4 ops on that crawler', async () => {
    const t = await table();
    const gm = await t.c.resync();
    expect((await t.c.op(assign(gm, t.ids.Dana, ''))).type).toBe('ack');
    const mine = await t.a.c.resync();
    expect(await t.a.c.op(cop(mine, 'effectAdd', t.ids.Dana, { effect: 'bleed' }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    t.done();
  });
});
