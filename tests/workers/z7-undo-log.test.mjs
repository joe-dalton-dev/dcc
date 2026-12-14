// SPEC ZA7-AC2: an undo step's `log` (the log entries a step changed or dropped: a reroll, an Evade roll used) is kept
// in the party server's stored undo row (stepRow / stepOf), so undoing such a step after the Party object restarts
// puts those entries back, as it does without a restart. Rows stored before this change load as today.
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';
import { closeAll, connect, cop, createParty, crawlerByName, recOf, sleep, stubOf } from './helpers.mjs';

const ROLL = { kind: 'stat', name: 'STR', untrained: false, adv: false, dis: false, mod: 0, target: null };

async function ack(c, op) {
  const m = await c.op(op);
  expect(m.type, `${op.type}: ${JSON.stringify(m)}`).toBe('ack');
  return m;
}

/** Dana gets 1 AI Favor, rolls a typed 10, then rerolls it (typed 15). Returns the check as rolled and as rerolled. */
async function rollAndReroll(g, dana) {
  let snap = await g.c.resync();
  const favor = recOf(snap, dana).rec.state.aiFavor;
  await ack(g.c, cop(snap, 'adjust', dana, { field: 'aiFavor', delta: 1 }));
  snap = await g.c.resync();
  await ack(g.c, cop(snap, 'roll', dana, { ...ROLL, typed: { d20: [10] } }));
  snap = await g.c.resync();
  const rolled = snap.logs[dana][snap.logs[dana].length - 1];
  expect(rolled.kind).toBe('d20');
  expect(rolled.kept).toBe(10);
  await ack(g.c, cop(snap, 'reroll', dana, { logId: rolled.id, typed: { d20: [15] } }));
  snap = await g.c.resync();
  const rerolled = snap.logs[dana].find((e) => e.id === rolled.id);
  expect(rerolled.reroll, 'the reroll changed the check').toBe(true);
  expect(rerolled.kept).toBe(15);
  expect(recOf(snap, dana).rec.state.aiFavor).toBe(favor);
  return { rolled, snap, favor };
}

describe('ZA7-AC2 undo after a restart brings back log entries', () => {
  test('ZA7-AC2 undoing a reroll after the Party object is evicted puts the check back as rolled', async () => {
    const p = await createParty();
    let g = await connect(p.partyId, p.gm);
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    const { rolled, favor } = await rollAndReroll(g, dana);
    closeAll(g.c);
    await sleep(20);

    await evictDurableObject(stubOf(p.partyId), { webSockets: 'close' });

    g = await connect(p.partyId, p.gm);
    const undone = await ack(g.c, cop(g.snap, 'undo', dana));
    expect(undone.result.undone).toBe('AI Favor reroll');
    const snap = await g.c.resync();
    expect(recOf(snap, dana).rec.state.aiFavor, 'the AI Favor spent is back').toBe(favor + 1);
    const back = snap.logs[dana].find((e) => e.id === rolled.id);
    expect(back, 'the check is still in the log').toBeTruthy();
    expect(back.reroll, 'the reroll is undone in the log').toBeFalsy();
    expect(back.kept).toBe(10);
    expect(back).toEqual(rolled);
    closeAll(g.c);
  });

  test('ZA7-AC2 the stored undo row for a reroll carries the entry as it was before the step', async () => {
    const p = await createParty();
    const g = await connect(p.partyId, p.gm);
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    const { rolled } = await rollAndReroll(g, dana);
    closeAll(g.c);
    const rows = await runInDurableObject(stubOf(p.partyId), (_i, state) =>
      state.storage.sql.exec('SELECT label, rec FROM undo WHERE cid = ? ORDER BY seq', dana).toArray(),
    );
    const top = rows[rows.length - 1];
    expect(top.label).toBe('AI Favor reroll');
    // The row text holds the pre-reroll entry (its id, and kept 10 with no reroll mark), whatever its wrapper shape
    const text = top.rec;
    expect(text).toContain(rolled.id);
    const found = [];
    JSON.parse(text, (k, v) => {
      if (v && typeof v === 'object' && v.id === rolled.id) found.push(v);
      return v;
    });
    expect(found.length, `the row keeps the changed log entry: ${text.slice(0, 400)}`).toBeGreaterThan(0);
    expect(found.some((e) => e.kept === 10 && !e.reroll)).toBe(true);
  });

  test('ZA7-AC2 a row stored before this change (a tagged step with no log) still loads and undoes', async () => {
    const p = await createParty();
    let g = await connect(p.partyId, p.gm);
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    const snap = await g.c.resync();
    const favor = recOf(snap, dana).rec.state.aiFavor;
    await ack(g.c, cop(snap, 'adjust', dana, { field: 'aiFavor', delta: 1 }));
    closeAll(g.c);
    await sleep(20);
    // Rewrite the top row the old way: the bare record (no log), and an older tagged wrapper without a log
    await runInDurableObject(stubOf(p.partyId), (_i, state) => {
      const sql = state.storage.sql;
      const row = sql.exec('SELECT seq, rec FROM undo WHERE cid = ? ORDER BY seq DESC LIMIT 1', dana).toArray()[0];
      const saved = JSON.parse(row.rec);
      const rec = saved.k ? saved.rec : saved;
      sql.exec('UPDATE undo SET rec = ? WHERE cid = ? AND seq = ?', JSON.stringify(rec), dana, row.seq);
    });
    await evictDurableObject(stubOf(p.partyId), { webSockets: 'close' });
    g = await connect(p.partyId, p.gm);
    const undone = await ack(g.c, cop(g.snap, 'undo', dana));
    expect(undone.result.undone).toMatch(/AI Favor/);
    const after = await g.c.resync();
    expect(recOf(after, dana).rec.state.aiFavor).toBe(favor);
    closeAll(g.c);
  });
});
