// SPEC ZC4-AC1 on the table app's Party object (Workers runtime, project `h2`): as tests/workers/zc-samples.test.mjs,
// with email sessions and the table's `assign` op. Readings ZR1 to ZR3: tests/support/zc-samples.mjs.
// Run: node build.mjs && npx vitest run --project h2 tests/workers/h2/zc-samples.test.mjs
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { samplesSuite } from '../../support/zc-samples.mjs';
import { GM, added, assign, connect, cop, env, fresh, gmTable, pop, useAccess } from './h2.mjs';

beforeAll(() => useAccess('kid-zc-samples'));
afterAll(() => vi.restoreAllMocks());

const GMX = GM;
const stubOf = (partyId) => env.PARTY.get(env.PARTY.idFromString(partyId));

samplesSuite(
  { describe, test, expect },
  {
    cop,
    pop,
    assign: (g, snap, cid) => assign(snap, cid, g.member),
    async open() {
      const t = await gmTable(GMX);
      const member = fresh('zc');
      await added(t.partyId, GMX, member);
      return { ...t, member, stub: stubOf(t.partyId), done: () => {} };
    },
    async reopen(g) {
      return connect(g.partyId, GMX);
    },
    async player(g) {
      return connect(g.partyId, g.member);
    },
  },
);
