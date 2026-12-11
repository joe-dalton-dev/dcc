// SPEC H2-AC9: the table's D1 mirror. Within 5 s of an applied op, party_state holds the party's version and snapshot
// JSON and roll_log holds each new log entry (crawler_id NULL, the crawler id inside `entry`), at most 5,000 entries
// per party (oldest removed). A failed mirror write is retried with backoff and never blocks or reorders play.
// Reading R10 is in ./h2.mjs. Real clock in this file ("within 5 s" is measured), except where a test runs the
// object's alarm itself to step through retries. Every test name starts with the AC id it checks.
// Run: node build.mjs && npx vitest run --project h2
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { closeAll, stubOf } from '../helpers.mjs';
import { connect, cop, env, newParty, q, sleep, useAccess } from './h2.mjs';

const GM = 'gm-mirror@example.test';
const WITHIN = 5000;

beforeAll(() => useAccess('kid-h2-mirror'));
afterAll(() => vi.restoreAllMocks());

const ROLL = { kind: 'stat', name: 'STR', untrained: false, adv: false, dis: false, mod: 0, target: null };
const stateRow = async (partyId) => (await q('SELECT version, state FROM party_state WHERE party_id = ?', partyId))[0];
const logRows = (partyId) => q('SELECT id, crawler_id, entry FROM roll_log WHERE party_id = ? ORDER BY id', partyId);

/** Polls until fn() is truthy; returns the elapsed ms, or fails after `ms`. */
async function within(fn, what, ms = WITHIN) {
  const t0 = Date.now();
  for (;;) {
    if (await fn()) return Date.now() - t0;
    if (Date.now() - t0 > ms) throw new Error(`${what}: not within ${ms} ms`);
    await sleep(50);
  }
}

describe('H2-AC9 D1 mirror', () => {
  test('H2-AC9 within 5 s of an applied op, party_state holds the version and the snapshot JSON (R10)', async () => {
    const { partyId } = await newParty(GM);
    const { c, snap } = await connect(partyId, GM);
    const cid = snap.crawlers[0].rec.id;
    const ack = await c.op(cop(snap, 'adjust', cid, { field: 'popularity', delta: 1 }));
    expect(ack.type).toBe('ack');
    await within(async () => (await stateRow(partyId))?.version === ack.version, 'party_state at the new version');
    const row = await stateRow(partyId);
    const state = JSON.parse(row.state);
    expect(state && typeof state).toBe('object');
    for (const e of snap.crawlers) expect(row.state, `the snapshot names ${e.rec.id}`).toContain(e.rec.id);
    closeAll(c);
  });

  test('H2-AC9 each new log entry becomes a roll_log row: crawler_id NULL, the crawler id inside entry', async () => {
    const { partyId } = await newParty(GM);
    const { c, snap } = await connect(partyId, GM);
    const [a, b] = snap.crawlers.map((x) => x.rec.id);
    const before = (await logRows(partyId)).length;
    expect((await c.op(cop(snap, 'roll', a, ROLL))).type).toBe('ack');
    expect((await c.op(cop(snap, 'roll', b, ROLL))).type).toBe('ack');
    await within(async () => (await logRows(partyId)).length >= before + 2, 'two roll_log rows');
    const rows = (await logRows(partyId)).slice(before);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.crawler_id).toBeNull();
      expect(() => JSON.parse(r.entry)).not.toThrow();
    }
    expect(rows[0].entry).toContain(a);
    expect(rows[1].entry).toContain(b);
    closeAll(c);
  });

  test('H2-AC9 at most 5,000 roll_log entries per party: the oldest are removed', async () => {
    const { partyId } = await newParty(GM);
    const { c, snap } = await connect(partyId, GM);
    const cid = snap.crawlers[0].rec.id;
    // 5,000 older rows already mirrored for this party
    const stmts = [];
    for (let i = 0; i < 5000; i++) {
      stmts.push(
        env.DB.prepare(
          "INSERT INTO roll_log (party_id, crawler_id, at, entry) VALUES (?, NULL, '2031-01-01 00:00:00', ?)",
        ).bind(partyId, JSON.stringify({ seeded: i, cid })),
      );
    }
    for (let i = 0; i < stmts.length; i += 500) await env.DB.batch(stmts.slice(i, i + 500));
    const firstId = (await logRows(partyId))[0].id;
    expect((await c.op(cop(snap, 'roll', cid, ROLL))).type).toBe('ack');
    await within(
      async () => (await logRows(partyId)).some((r) => !r.entry.includes('"seeded"')),
      'the new entry in roll_log',
    );
    await sleep(200);
    const rows = await logRows(partyId);
    expect(rows.length).toBeLessThanOrEqual(5000);
    expect(rows.map((r) => r.id)).not.toContain(firstId);
    expect(rows.at(-1).entry).not.toContain('"seeded"');
    closeAll(c);
  }, 60000);

  test('H2-AC9 a failed mirror write never blocks or reorders play, and is retried until party_state catches up', async () => {
    const { partyId } = await newParty(GM);
    const { c, snap } = await connect(partyId, GM);
    const cid = snap.crawlers[0].rec.id;
    // Break the mirror's table for a while (a D1 outage as the object sees it).
    await q('ALTER TABLE party_state RENAME TO party_state_away');
    const acks = [];
    try {
      let s = snap;
      for (let i = 0; i < 4; i++) {
        const a = await c.op(cop(s, 'adjust', cid, { field: 'popularity', delta: 1 }));
        acks.push(a);
        s = await c.resync();
      }
      expect(acks.map((a) => a.type)).toEqual(['ack', 'ack', 'ack', 'ack']);
      expect(acks.map((a) => a.version)).toEqual([1, 2, 3, 4].map((i) => snap.version + i));
      // a retry may already have run against the missing table
      await sleep(1500);
    } finally {
      await q('ALTER TABLE party_state_away RENAME TO party_state');
    }
    const last = acks.at(-1).version;
    // Retries are on the object's scheduler (with backoff): run what is due until the mirror catches up.
    const t0 = Date.now();
    for (;;) {
      if ((await stateRow(partyId))?.version === last) break;
      if (Date.now() - t0 > 60000) throw new Error('party_state never caught up after the outage');
      try {
        await runDurableObjectAlarm(stubOf(partyId));
      } catch {}
      await sleep(200);
    }
    expect((await stateRow(partyId)).version).toBe(last);
    const after = await c.op(cop(await c.resync(), 'adjust', cid, { field: 'popularity', delta: -1 }));
    expect(after).toMatchObject({ type: 'ack', version: last + 1 });
    closeAll(c);
  }, 90000);
});
