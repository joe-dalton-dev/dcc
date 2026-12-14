// SPEC ZC4-AC1 on the demo app's Party object (Workers runtime, project `demo`): the seed marks the three sample
// crawlers with `sample: true`; edits keep it; import, claim and player ops never set it; records stored before ZC
// fall back to "first three and a sample number". The checks are tests/support/zc-samples.mjs (readings ZR1 to ZR3).
// Run: node build.mjs && npx vitest run --project demo tests/workers/zc-samples.test.mjs
import { describe, expect, test } from 'vitest';
import { samplesSuite } from '../support/zc-samples.mjs';
import { connect, cop, createParty, crawlerByName, join, pop, stubOf } from './helpers.mjs';

samplesSuite(
  { describe, test, expect },
  {
    cop,
    pop,
    async open() {
      const p = await createParty();
      const { c, snap } = await connect(p.partyId, p.gm);
      const ids = Object.fromEntries(['Dana', 'Marcus', 'Sam'].map((nm) => [nm, crawlerByName(snap, nm)?.rec.id]));
      return { ...p, c, snap, ids, stub: stubOf(p.partyId), done: () => {} };
    },
    async reopen(g) {
      return connect(g.partyId, g.gm);
    },
    async player(g) {
      return connect(g.partyId, await join(g));
    },
  },
);
