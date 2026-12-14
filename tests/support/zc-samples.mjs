// Shared checks for SPEC ZC4-AC1 (samples are marked by the server) at the live Party object. The demo suite
// (tests/workers/zc-samples.test.mjs) and the table suite (tests/workers/h2/zc-samples.test.mjs) each hand in an adapter
// for their own sessions; the object under test is the same class on both apps.
//
// Test writer's readings (for the lead to check against the builders):
//   ZR1 "sets `sample: true` on the record": every crawler entry in a snapshot is { rec, ver, ... }; the flag is
//       `entry.rec.sample === true`, in the GM's snapshot and in a player's. A crawler that is not a sample has
//       `rec.sample` undefined or false (never true).
//   ZR2 "an imported record carrying `sample` has it dropped": a DCT1 code whose JSON has `sample: true` at the top level
//       is imported; the new crawler has no `rec.sample === true`. A code whose number is a sample's number does not set
//       it either (the number is not used).
//   ZR3 "old records without the flag ... one-time fallback": the stored row's rec JSON has the flag removed (SQL, in
//       runInDurableObject), the object is evicted, and a new socket loads it. After the load the snapshot carries
//       `rec.sample === true` for a record that is among the game's first three crawlers (ORDER BY ord) and whose
//       identity.no is a DCCSamples number, and not for any other. The fallback is applied when the object loads (the
//       server marks them), so the clients still read only the flag.
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { DCCPlay, DCCSamples } from '../../dist/lib/dcc-rules.mjs';

export const SAMPLE_NUMBERS = DCCSamples.DRAFTS.map((d) => String(d.no));
export const SAMPLE_CODES = DCCSamples.codes();

/** A DCT1 code for a copy of a sample crawler, with `sample: true` (and `extra`) added at the record's top level. */
export function codeCarryingSample(extra = {}) {
  const rec = DCCPlay.fromCode(SAMPLE_CODES[0]);
  const code = DCCPlay.exportCode(rec);
  const bin = atob(code.slice('DCT1.'.length));
  const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  Object.assign(json, { sample: true }, extra);
  const bytes = new TextEncoder().encode(JSON.stringify(json));
  return 'DCT1.' + btoa(String.fromCharCode(...bytes));
}

export const flagOf = (snap, cid) => {
  const e = snap.crawlers.find((x) => x.rec.id === cid);
  return e ? e.rec.sample : undefined;
};
export const isSample = (snap, cid) => flagOf(snap, cid) === true;

/** Removes `sample` from every stored crawler record (and optionally sets identity.no for one) as before ZC. */
export async function storeOldRecords(stub, { setNo = {} } = {}) {
  await runInDurableObject(stub, (_i, state) => {
    const sql = state.storage.sql;
    for (const row of sql.exec('SELECT id, rec FROM crawlers').toArray()) {
      const rec = JSON.parse(row.rec);
      delete rec.sample;
      if (setNo[row.id]) rec.identity.no = setNo[row.id];
      sql.exec('UPDATE crawlers SET rec = ? WHERE id = ?', JSON.stringify(rec), row.id);
    }
  });
  await evictDurableObject(stub, { webSockets: 'close' });
}

/**
 * The ZC4-AC1 checks. `A` is the adapter:
 *   open()                    -> { c, snap, ids: {Dana, Marcus, Sam}, stub, done }  a new game and the DM's socket
 *   reopen(g)                 -> { c, snap }                                        a new DM socket after an eviction
 *   player(g)                 -> { c, snap }                                        a player with no crawler
 *   assign?(g, snap, cid)     -> op frame that gives the crawler to a player (table only)
 *   cop, pop                  the op builders of the app's helpers
 */
export function samplesSuite({ describe, test, expect }, A) {
  const closeAll = (...cs) => cs.forEach((c) => c && c.close());
  const ack = async (c, op) => {
    const m = await c.op(op);
    expect(m.type, `${op.type}: ${JSON.stringify(m)}`).toBe('ack');
    return m;
  };
  const ids = (snap) => snap.crawlers.map((x) => x.rec.id);

  describe('ZC4-AC1 the seed marks the sample crawlers', () => {
    test('ZC4-AC1 a new game seeds its three crawlers with sample: true at the top of the record (DM and player snapshots)', async () => {
      const g = await A.open();
      expect(g.snap.crawlers).toHaveLength(3);
      for (const nm of ['Dana', 'Marcus', 'Sam']) {
        const e = g.snap.crawlers.find((x) => x.rec.id === g.ids[nm]);
        expect(e.rec.sample, `${nm} carries the flag`).toBe(true);
      }
      const p = await A.player(g);
      for (const cid of Object.values(g.ids)) expect(isSample(p.snap, cid), 'a player sees the flag too').toBe(true);
      closeAll(g.c, p.c);
      g.done();
    });

    test('ZC4-AC1 an edit keeps the flag', async () => {
      const g = await A.open();
      await ack(g.c, A.cop(g.snap, 'edit', g.ids.Dana, { field: 'name', value: 'Dana Renamed' }));
      let s = await g.c.resync();
      expect(isSample(s, g.ids.Dana), 'name edit').toBe(true);
      await ack(g.c, A.cop(s, 'edit', g.ids.Dana, { field: 'level', value: 2 }));
      s = await g.c.resync();
      expect(isSample(s, g.ids.Dana), 'level edit').toBe(true);
      expect(s.crawlers.find((x) => x.rec.id === g.ids.Dana).rec.identity.name).toContain('Dana Renamed');
      closeAll(g.c);
      g.done();
    });

    test('ZC4-AC1 the flag survives a restart of the object', async () => {
      const g = await A.open();
      closeAll(g.c);
      await evictDurableObject(g.stub, { webSockets: 'close' });
      const again = await A.reopen(g);
      for (const cid of Object.values(g.ids)) expect(isSample(again.snap, cid)).toBe(true);
      closeAll(again.c);
      g.done();
    });
  });

  describe('ZC4-AC1 nothing but the seed sets it', () => {
    test('ZC4-AC1 an import never sets it, even for a code with a sample number or a record carrying sample: true', async () => {
      const g = await A.open();
      const before = ids(g.snap);
      await ack(g.c, A.pop('import', { codes: [SAMPLE_CODES[0]] }));
      await ack(g.c, A.pop('import', { codes: [codeCarryingSample()] }));
      const s = await g.c.resync();
      const added = ids(s).filter((id) => !before.includes(id));
      expect(added, 'two new crawlers').toHaveLength(2);
      for (const cid of added) expect(flagOf(s, cid) === true, `imported ${cid} is not a sample`).toBe(false);
      for (const cid of Object.values(g.ids)) expect(isSample(s, cid), 'the seeded three still are').toBe(true);
      closeAll(g.c);
      g.done();
    });

    test('ZC4-AC1 a player importing their own character (a sample number, carrying the flag) is not a sample', async () => {
      const g = await A.open();
      const p = await A.player(g);
      await ack(p.c, A.pop('import', { codes: [codeCarryingSample()] }));
      const s = await p.c.resync();
      const mine = s.you.crawlerId;
      expect(mine).toBeTruthy();
      expect(isSample(s, mine)).toBe(false);
      const gs = await g.c.resync();
      expect(isSample(gs, mine)).toBe(false);
      closeAll(g.c, p.c);
      g.done();
    });

    test('ZC4-AC1 claim does not change the flag either way, and a player op cannot set it', async () => {
      const g = await A.open();
      const p = await A.player(g);
      // the player claims a seeded sample: it stays a sample
      await ack(p.c, A.pop('claim', { cid: g.ids.Marcus }));
      let s = await g.c.resync();
      expect(isSample(s, g.ids.Marcus), 'a claimed sample is still marked').toBe(true);
      // an import by the DM makes a non-sample; the player's edits (a field named sample) never mark it
      await ack(g.c, A.pop('import', { codes: [SAMPLE_CODES[1]] }));
      s = await g.c.resync();
      const own = ids(s).find((id) => !Object.values(g.ids).includes(id));
      expect(isSample(s, own)).toBe(false);
      if (A.assign) await ack(g.c, A.assign(g, s, own));
      s = await g.c.resync();
      expect(isSample(s, own), 'an assigned crawler is not marked by assign').toBe(false);
      const ps = await p.c.resync();
      const mineOp = A.cop(ps, 'edit', g.ids.Marcus, { field: 'sample', value: true });
      await p.c.op(mineOp); // ack or rejected: either way it must not mark anything new
      s = await g.c.resync();
      expect(isSample(s, own)).toBe(false);
      expect(s.crawlers.filter((x) => x.rec.sample === true).map((x) => x.rec.id).sort()).toEqual(Object.values(g.ids).sort());
      closeAll(g.c, p.c);
      g.done();
    });

    test('ZC4-AC1 the remaining samples can be removed and the others stay (remove does not need the number)', async () => {
      const g = await A.open();
      await ack(g.c, A.pop('import', { codes: [SAMPLE_CODES[0]] })); // same number as Dana, not a sample
      let s = await g.c.resync();
      const extra = ids(s).find((id) => !Object.values(g.ids).includes(id));
      expect(isSample(s, extra)).toBe(false);
      for (const nm of ['Dana', 'Sam']) await ack(g.c, A.pop('remove', { cid: g.ids[nm] }));
      s = await g.c.resync();
      expect(ids(s).sort()).toEqual([g.ids.Marcus, extra].sort());
      expect(isSample(s, g.ids.Marcus)).toBe(true);
      expect(isSample(s, extra)).toBe(false);
      closeAll(g.c);
      g.done();
    });
  });

  describe('ZC4-AC1 records stored before ZC (no flag): the one-time fallback', () => {
    test('ZC4-AC1 ZR3 among the first three and the number matches: marked; otherwise not', async () => {
      const g = await A.open();
      await ack(g.c, A.pop('import', { codes: [SAMPLE_CODES[0]] })); // a fourth crawler with a sample number
      const s0 = await g.c.resync();
      const fourth = ids(s0).find((id) => !Object.values(g.ids).includes(id));
      closeAll(g.c);
      // Sam (the third) gets a number that is not a sample's; the fourth keeps a sample number
      await storeOldRecords(g.stub, { setNo: { [g.ids.Sam]: '7310099' } });
      const again = await A.reopen(g);
      expect(isSample(again.snap, g.ids.Dana), 'Dana: first three, sample number').toBe(true);
      expect(isSample(again.snap, g.ids.Marcus), 'Marcus: first three, sample number').toBe(true);
      expect(isSample(again.snap, g.ids.Sam), 'Sam: first three but the number no longer matches').toBe(false);
      expect(isSample(again.snap, fourth), 'a fourth crawler with a sample number is not a sample').toBe(false);
      closeAll(again.c);
      g.done();
    });

    test('ZC4-AC1 ZR3 a record that is not among the first three never counts, even with a sample number', async () => {
      const g = await A.open();
      for (const nm of ['Dana', 'Marcus', 'Sam']) await ack(g.c, A.pop('remove', { cid: g.ids[nm] }));
      await ack(g.c, A.pop('import', { codes: [SAMPLE_CODES[0]] }));
      await ack(g.c, A.pop('import', { codes: [SAMPLE_CODES[1]] }));
      await ack(g.c, A.pop('import', { codes: [SAMPLE_CODES[2]] }));
      await ack(g.c, A.pop('import', { codes: [SAMPLE_CODES[0]] }));
      const s0 = await g.c.resync();
      expect(s0.crawlers).toHaveLength(4);
      closeAll(g.c);
      await storeOldRecords(g.stub);
      const again = await A.reopen(g);
      const marked = again.snap.crawlers.filter((x) => x.rec.sample === true).map((x) => x.rec.id);
      // the first three by order are the three imports (each with a sample number): they match the fallback; the fourth does not
      expect(marked, 'only the first three of the stored order can be marked').toHaveLength(3);
      const fourth = again.snap.crawlers[3].rec.id;
      expect(marked).not.toContain(fourth);
      closeAll(again.c);
      g.done();
    });
  });
}
