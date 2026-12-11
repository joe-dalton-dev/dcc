// SPEC H2-AC6 on the demo app (the `demo` Vitest project): op `assign` is table only and refused `forbidden` on the
// demo; the amended `import` ("a player who owns no crawler may import exactly one code, which becomes its own crawler
// (both apps)") holds on the demo too. Also "demo behaviour unchanged": the GM's demo snapshot carries no `player`
// email. Every test name starts with the AC id it checks. Run: node build.mjs && npx vitest run --project demo
import { describe, expect, test } from 'vitest';
import { DCCSamples } from '../../dist/lib/dcc-rules.mjs';
import { closeAll, connect, createParty, crawlerByName, join, needExports, pop } from './helpers.mjs';
import { newOpId } from '../support/f3-readings.mjs';

const assignOp = (snap, cid, email) => {
  const e = snap.crawlers.find((x) => x.rec.id === cid);
  return { opId: newOpId('assign'), type: 'assign', cid, base: e.ver, email };
};

describe('H2-AC6 on the demo', () => {
  test('H2-AC6 the GM may not assign on the demo (forbidden), no change', async () => {
    needExports();
    const p = await createParty();
    const g = await connect(p.partyId, p.gm);
    const dana = crawlerByName(g.snap, 'Dana');
    for (const email of ['', 'someone@example.test']) {
      const r = await g.c.op(assignOp(g.snap, dana.rec.id, email));
      expect(r.type, JSON.stringify(r)).toBe('rejected');
      expect(r.code, `assign "${email}" on the demo`).toBe('forbidden');
    }
    expect((await g.c.resync()).version).toBe(g.snap.version);
    closeAll(g.c);
  });

  test('H2-AC6 a demo player with no crawler imports exactly one code, which becomes its own; a second import is forbidden', async () => {
    needExports();
    const p = await createParty();
    const pc = await connect(p.partyId, await join(p));
    expect(pc.snap.you.crawlerId).toBeNull();
    const two = await pc.c.op(pop('import', { codes: [DCCSamples.codes()[0], DCCSamples.codes()[1]] }));
    expect(two.type).toBe('rejected');
    expect(['forbidden', 'invalid']).toContain(two.code);
    const ack = await pc.c.op(pop('import', { codes: [DCCSamples.codes()[1]] }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const after = await pc.c.resync();
    expect(after.crawlers).toHaveLength(pc.snap.crawlers.length + 1);
    const own = after.you.crawlerId;
    expect(own).toBeTruthy();
    expect(after.crawlers.find((x) => x.rec.id === own).claimed).toBe(true);
    expect(await pc.c.op(pop('import', { codes: [DCCSamples.codes()[0]] }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    closeAll(pc.c);
  });

  test('H2-AC7 demo unchanged: snapshots carry no `player` field (no emails on the demo)', async () => {
    needExports();
    const p = await createParty();
    const g = await connect(p.partyId, p.gm);
    for (const e of g.snap.crawlers) expect(e).not.toHaveProperty('player');
    closeAll(g.c);
  });
});
