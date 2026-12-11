// SPEC H2-AC6 (op `assign`, and the amended `import` for a player with no crawler), H2-AC7 (what a GM and a player
// see; a player acts only on its own crawler) and H2-AC10 (F3/F4 live-state checks on the table app: ordering, stale
// rejection, duplicate opId, reconnect without loss, restart survival), in the Workers runtime on the table app.
// H2-AC10 names `wrangler dev -c wrangler/table.json --local`; the same checks run here in the runtime, and the
// browser suite tests/e2e/board-table/test_board_table.py runs reconnect and restart against `wrangler dev`.
// Readings R1..R12 are in ./h2.mjs. Every test name starts with the AC id it checks.
// Run: node build.mjs && npx vitest run --project h2
import { evictDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { DCCSamples } from '../../../dist/lib/dcc-rules.mjs';
import { closeAll, stubOf } from '../helpers.mjs';
import {
  added,
  assign,
  connect,
  cop,
  entryOf,
  frameText,
  fresh,
  gmTable,
  memberMap,
  partyMe,
  pop,
  sleep,
  useAccess,
} from './h2.mjs';

beforeAll(() => useAccess('kid-h2-play'));
afterAll(() => vi.restoreAllMocks());

const PLAY_GM = 'gm-play@example.test';

/** A party with a GM socket and two added players, each with an open socket. */
async function table() {
  const t = await gmTable(PLAY_GM);
  const p1 = fresh('one');
  const p2 = fresh('two');
  await added(t.partyId, PLAY_GM, p1);
  await added(t.partyId, PLAY_GM, p2);
  const a = await connect(t.partyId, p1);
  const b = await connect(t.partyId, p2);
  return { ...t, p1, p2, a, b, done: () => closeAll(t.c, a.c, b.c) };
}

// ================================================================ H2-AC6
describe('H2-AC6 op assign (GM, table only)', () => {
  test("H2-AC6 the GM assigns a crawler to a member: ack; the member's /me and snapshot name it; the member can act on it", async () => {
    const t = await table();
    const snap = await t.c.resync();
    const ack = await t.c.op(assign(snap, t.ids.Dana, t.p1));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    expect((await partyMe(t.partyId, t.p1)).json).toMatchObject({ role: 'player', crawlerId: t.ids.Dana });
    const mine = await t.a.c.resync();
    expect(mine.you).toMatchObject({ role: 'player', crawlerId: t.ids.Dana });
    const hit = await t.a.c.op(cop(mine, 'damage', t.ids.Dana, { amount: 1, mode: 'normal' }));
    expect(hit.type, JSON.stringify(hit)).toBe('ack');
    t.done();
  });

  test("H2-AC6 '' unassigns: the crawler has no player and the former member may no longer act on it", async () => {
    const t = await table();
    let snap = await t.c.resync();
    expect((await t.c.op(assign(snap, t.ids.Marcus, t.p1))).type).toBe('ack');
    snap = await t.c.resync();
    expect((await t.c.op(assign(snap, t.ids.Marcus, ''))).type).toBe('ack');
    snap = await t.c.resync();
    expect(entryOf(snap, t.ids.Marcus).player).toBe('');
    const mine = await t.a.c.resync();
    expect(mine.you.crawlerId).toBeNull();
    expect(await t.a.c.op(cop(mine, 'heal', t.ids.Marcus, { slots: 1 }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    t.done();
  });

  test('H2-AC6 assigning to an email that is not a current member is refused invalid, with no change', async () => {
    const t = await table();
    const snap = await t.c.resync();
    for (const email of [fresh('outsider'), 'not an email', t.p1.toUpperCase() + 'x']) {
      expect(await t.c.op(assign(snap, t.ids.Sam, email)), email).toMatchObject({ type: 'rejected', code: 'invalid' });
    }
    expect((await t.c.resync()).version).toBe(snap.version);
    t.done();
  });

  test('H2-AC6 a player may not assign (forbidden), not even to itself', async () => {
    const t = await table();
    const snap = await t.a.c.resync();
    expect(await t.a.c.op(assign(snap, t.ids.Sam, t.p1))).toMatchObject({ type: 'rejected', code: 'forbidden' });
    expect((await t.a.c.resync()).version).toBe(snap.version);
    t.done();
  });

  test('H2-AC6 assign is a crawler op: a stale base is refused stale', async () => {
    const t = await table();
    const snap = await t.c.resync();
    expect((await t.c.op(cop(snap, 'adjust', t.ids.Sam, { field: 'popularity', delta: 1 }))).type).toBe('ack');
    expect(await t.c.op(assign(snap, t.ids.Sam, t.p1))).toMatchObject({ type: 'rejected', code: 'stale' });
    t.done();
  });

  test('H2-AC6 import (amended): a player who owns no crawler may import exactly one code, which becomes its own', async () => {
    const t = await table();
    const before = await t.b.c.resync();
    expect(before.you.crawlerId).toBeNull();
    const two = await t.b.c.op(pop('import', { codes: [DCCSamples.codes()[0], DCCSamples.codes()[1]] }));
    expect(two.type).toBe('rejected');
    expect(['forbidden', 'invalid']).toContain(two.code);
    const ack = await t.b.c.op(pop('import', { codes: [DCCSamples.codes()[2]] }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const after = await t.b.c.resync();
    expect(after.crawlers).toHaveLength(before.crawlers.length + 1);
    const own = after.you.crawlerId;
    expect(own).toBeTruthy();
    expect(before.crawlers.map((x) => x.rec.id)).not.toContain(own);
    expect((await partyMe(t.partyId, t.p2)).json.crawlerId).toBe(own);
    expect((await t.b.c.op(cop(after, 'heal', own, { slots: 1 }))).type).toBe('ack');
    // a second import while owning one: forbidden
    expect(await t.b.c.op(pop('import', { codes: [DCCSamples.codes()[0]] }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    // the GM sees it as that member's crawler
    const g = await t.c.resync();
    expect(entryOf(g, own).player).toBe(t.p2);
    const m = await memberMap(t.partyId, PLAY_GM);
    expect(m[t.p2].crawlers.length).toBe(1);
    t.done();
  });

  test('H2-AC6 a player who was assigned a crawler may not import another (forbidden)', async () => {
    const t = await table();
    const snap = await t.c.resync();
    await t.c.op(assign(snap, t.ids.Dana, t.p1));
    expect(await t.a.c.op(pop('import', { codes: [DCCSamples.codes()[0]] }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    t.done();
  });
});

// ================================================================ H2-AC7
describe('H2-AC7 what each member sees', () => {
  test("H2-AC7 the GM's snapshot and events give each crawler `player` (member email or '') (R6)", async () => {
    const t = await table();
    let snap = await t.c.resync();
    for (const e of snap.crawlers) expect(e.player, e.rec.identity.name).toBe('');
    t.c.drain();
    expect((await t.c.op(assign(snap, t.ids.Dana, t.p1))).type).toBe('ack');
    const ev = await t.c.next('event', 'the assign event');
    const changed = (ev.crawlers || []).find((x) => x.rec.id === t.ids.Dana);
    expect(changed && changed.player).toBe(t.p1);
    snap = await t.c.resync();
    expect(entryOf(snap, t.ids.Dana).player).toBe(t.p1);
    expect(entryOf(snap, t.ids.Marcus).player).toBe('');
    t.done();
  });

  test("H2-AC7 a player's frames carry no other member's email", async () => {
    const t = await table();
    const snap = await t.c.resync();
    await t.c.op(assign(snap, t.ids.Dana, t.p1));
    const s2 = await t.c.resync();
    await t.c.op(assign(s2, t.ids.Marcus, t.p2));
    const mine1 = await t.a.c.resync();
    const mine2 = await t.b.c.resync();
    await sleep(200);
    const seen1 = frameText(t.a.c.all);
    const seen2 = frameText(t.b.c.all);
    for (const other of [PLAY_GM, t.p2]) expect(seen1, other).not.toContain(other);
    for (const other of [PLAY_GM, t.p1]) expect(seen2, other).not.toContain(other);
    // each player knows which crawler is its own, and that the other is taken
    expect(mine1.you.crawlerId).toBe(t.ids.Dana);
    expect(entryOf(mine1, t.ids.Marcus).claimed).toBe(true);
    expect(mine2.you.crawlerId).toBe(t.ids.Marcus);
    t.done();
  });

  test('H2-AC7 a player acts only on its own crawler; every other crawler is read-only (forbidden, no change)', async () => {
    const t = await table();
    const snap = await t.c.resync();
    await t.c.op(assign(snap, t.ids.Dana, t.p1));
    const mine = await t.a.c.resync();
    for (const cid of [t.ids.Marcus, t.ids.Sam]) {
      for (const op of [
        cop(mine, 'damage', cid, { amount: 1, mode: 'normal' }),
        cop(mine, 'edit', cid, { field: 'level', value: 2 }),
        cop(mine, 'roll', cid, {
          kind: 'stat',
          name: 'STR',
          untrained: false,
          adv: false,
          dis: false,
          mod: 0,
          target: null,
        }),
      ]) {
        expect(await t.a.c.op(op), `${op.type} on ${cid}`).toMatchObject({ type: 'rejected', code: 'forbidden' });
      }
    }
    for (const op of [
      pop('rename', { name: 'Mine' }),
      pop('remove', { cid: t.ids.Sam }),
      pop('release', { cid: t.ids.Dana }),
    ]) {
      expect(await t.a.c.op(op), op.type).toMatchObject({ type: 'rejected', code: 'forbidden' });
    }
    expect((await t.a.c.resync()).version).toBe(mine.version);
    t.done();
  });

  test('H2-AC7 a player with no crawler may claim an unclaimed one; the GM then sees its email as `player`', async () => {
    const t = await table();
    const mine = await t.b.c.resync();
    const ack = await t.b.c.op(pop('claim', { cid: t.ids.Sam }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    expect(entryOf(await t.c.resync(), t.ids.Sam).player).toBe(t.p2);
    expect((await t.b.c.resync()).you.crawlerId).toBe(t.ids.Sam);
    expect(mine.version).toBeLessThan((await t.b.c.resync()).version);
    t.done();
  });
});

// ================================================================ H2-AC10
describe('H2-AC10 F3/F4 live-state checks on the table app', () => {
  test('H2-AC10 ops apply in arrival order: acks follow send order, versions +1 each; every socket gets the events', async () => {
    const t = await table();
    const snap = await t.c.resync();
    const ops = [
      cop(snap, 'adjust', t.ids.Dana, { field: 'popularity', delta: 1 }),
      cop(snap, 'adjust', t.ids.Marcus, { field: 'popularity', delta: 1 }),
      cop(snap, 'adjust', t.ids.Sam, { field: 'popularity', delta: 1 }),
      pop('rename', { name: 'Order Test' }),
    ];
    for (const op of ops) t.c.send({ type: 'op', op });
    const acks = [];
    for (const op of ops) acks.push(await t.c.next((m) => m && m.opId === op.opId, `answer to ${op.opId}`));
    expect(acks.map((a) => a.type)).toEqual(['ack', 'ack', 'ack', 'ack']);
    expect(acks.map((a) => a.version)).toEqual([1, 2, 3, 4].map((i) => snap.version + i));
    const seen = [];
    for (let i = 0; i < 4; i++) seen.push((await t.b.c.next('event', `event ${i}`)).version);
    expect(seen).toEqual([1, 2, 3, 4].map((i) => snap.version + i));
    t.done();
  });

  test('H2-AC10 a stale base is rejected stale with no change; a repeated opId gets the stored outcome with dup: true', async () => {
    const t = await table();
    const snap = await t.c.resync();
    const op = cop(snap, 'adjust', t.ids.Dana, { field: 'popularity', delta: 1 });
    const first = await t.c.op(op);
    expect(first.type).toBe('ack');
    const again = await t.c.op(op);
    expect(again).toMatchObject({ type: 'ack', version: first.version, dup: true });
    const stale = await t.c.op(cop(snap, 'adjust', t.ids.Dana, { field: 'popularity', delta: 1 }));
    expect(stale).toMatchObject({ type: 'rejected', code: 'stale' });
    const now = await t.c.resync();
    expect(now.version).toBe(first.version);
    expect(entryOf(now, t.ids.Dana).rec.state.popularity).toBe(entryOf(snap, t.ids.Dana).rec.state.popularity + 1);
    t.done();
  });

  test('H2-AC10 reconnect without loss: a new socket gets a snapshot equal to the last state', async () => {
    const t = await table();
    const snap = await t.c.resync();
    await t.c.op(cop(snap, 'adjust', t.ids.Sam, { field: 'popularity', delta: 1 }));
    const last = await t.c.resync();
    closeAll(t.c);
    const again = await connect(t.partyId, PLAY_GM);
    expect(again.snap.version).toBe(last.version);
    expect(again.snap.crawlers).toEqual(last.crawlers);
    closeAll(again.c);
    t.done();
  });

  test('H2-AC10 restart survival: after the object is evicted the snapshot, members and assignments are unchanged', async () => {
    const t = await table();
    const snap = await t.c.resync();
    await t.c.op(assign(snap, t.ids.Dana, t.p1));
    const last = await t.c.resync();
    t.done();
    await evictDurableObject(stubOf(t.partyId), { webSockets: 'close' }).catch(() => {});
    const g = await connect(t.partyId, PLAY_GM);
    expect(g.snap.version).toBe(last.version);
    expect(g.snap.crawlers).toEqual(last.crawlers);
    const p = await connect(t.partyId, t.p1);
    expect(p.snap.you.crawlerId).toBe(t.ids.Dana);
    closeAll(g.c, p.c);
  });

  test('H2-AC10 the GM board can run any crawler: GM ops on a member-assigned crawler are applied', async () => {
    const t = await table();
    const snap = await t.c.resync();
    await t.c.op(assign(snap, t.ids.Dana, t.p1));
    const s = await t.c.resync();
    expect((await t.c.op(cop(s, 'damage', t.ids.Dana, { amount: 1, mode: 'normal' }))).type).toBe('ack');
    expect((await t.c.op(cop(await t.c.resync(), 'edit', t.ids.Dana, { field: 'level', value: 3 }))).type).toBe('ack');
    expect((await t.a.c.resync()).version).toBe(s.version + 2);
    t.done();
  });
});
