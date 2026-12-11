// SPEC F3 in the Workers runtime: the WebSocket protocol end to end. F3-AC6 (upgrade, snapshot, tags), AC7 (order,
// ack, event), AC8 (opId dedupe, replay), AC10 (authorize with the cookie's role and seat), AC11 (server dice),
// AC12 (schema on every frame), AC13 (crafted codes). Dice are rolled by the object (crypto.getRandomValues), so no
// test here depends on a die's value: rolls are checked for shape and range only, and every other op is
// deterministic. No more than 20 frames are sent on one connection (the burst of 20, review-F4 decision 2).
// Readings: tests/support/f3-readings.mjs (R1 frames, R2 server frames, R3 roles).
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, test, vi } from 'vitest';
import { DCCPlay, DCCRules, DCCSamples } from '../../dist/lib/dcc-rules.mjs';
import { ROLE, newOpId, opFrame } from '../support/f3-readings.mjs';
import {
  closeAll,
  connect,
  cop,
  createParty,
  crawlerByName,
  join,
  pop,
  recOf,
  seatOf,
  sleep,
  stubOf,
  upgrade,
} from './helpers.mjs';

const rec = (snap, cid) => recOf(snap, cid).rec;

/** A party with a GM socket and a player socket; the player has claimed Marcus. */
async function table() {
  const p = await createParty();
  const player = await join(p);
  const g = await connect(p.partyId, p.gm);
  const pl = await connect(p.partyId, player);
  const dana = crawlerByName(g.snap, 'Dana').rec.id;
  const marcus = crawlerByName(g.snap, 'Marcus').rec.id;
  const sam = crawlerByName(g.snap, 'Sam').rec.id;
  const claim = await pl.c.op(pop('claim', { cid: marcus }));
  expect(claim.type, JSON.stringify(claim)).toBe('ack');
  return { p, player, gc: g.c, pc: pl.c, dana, marcus, sam, done: () => closeAll(g.c, pl.c) };
}

// ================================================================ AC6
describe('F3-AC6 upgrade and snapshot', () => {
  test('F3-AC6 the GM gets a snapshot: version, party { id, name }, crawlers [{ rec, ver, claimed }], logs, you, caps', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    expect(snap.type).toBe('snapshot');
    expect(Number.isInteger(snap.version)).toBe(true);
    expect(snap.party.id).toBe(p.partyId);
    expect(typeof snap.party.name).toBe('string');
    expect(snap.you).toEqual({ role: ROLE.gm, crawlerId: null });
    expect(snap.caps && typeof snap.caps).toBe('object');
    expect(snap.logs && typeof snap.logs).toBe('object');
    for (const x of snap.crawlers) {
      expect(Object.keys(x).sort()).toEqual(['claimed', 'rec', 'ver']);
      expect(x.ver).toBeLessThanOrEqual(snap.version);
    }
    closeAll(c);
  });

  test('F3-AC6 no seat id ever reaches a client: not in snapshots, events, acks or records', async () => {
    const t = await table();
    const ev = await t.gc.op(cop(await t.gc.resync(), 'damage', t.marcus, { amount: 2, mode: 'normal' }));
    expect(ev.type).toBe('ack');
    await t.pc.next('event', 'event for the damage');
    const s1 = await t.gc.resync();
    const s2 = await t.pc.resync();
    const text = JSON.stringify([t.gc.all, t.pc.all, s1, s2]);
    for (const seat of [seatOf(t.p.gm), seatOf(t.player)]) {
      expect(seat.length).toBeGreaterThan(3);
      expect(text, 'a seat id was sent to a client').not.toContain(seat);
    }
    expect(s2.you).toEqual({ role: ROLE.player, crawlerId: t.marcus });
    expect(recOf(s1, t.marcus).claimed).toBe(true);
    expect(recOf(s1, t.dana).claimed).toBe(false);
    t.done();
  });

  test('F3-AC6 upgrade without a valid session is 401', async () => {
    const p = await createParty();
    expect((await upgrade(p.partyId, null)).status).toBe(401);
    expect((await upgrade(p.partyId, `__Host-dcc-${p.partyId}=1.g.x.1.AAAA`)).status).toBe(401);
  });

  test('F3-AC6 the socket is accepted through the Hibernation API, tagged, with an attachment', async () => {
    const p = await createParty();
    const player = await join(p);
    const g = await connect(p.partyId, p.gm);
    const pl = await connect(p.partyId, player);
    const info = await runInDurableObject(stubOf(p.partyId), (_inst, state) =>
      state.getWebSockets().map((ws) => ({ tags: state.getTags(ws), att: ws.deserializeAttachment() })),
    );
    expect(info.length, 'ctx.getWebSockets() lists both sockets: accepted with ctx.acceptWebSocket').toBe(2);
    for (const s of info) {
      expect(s.tags.length).toBeGreaterThan(0);
      expect(s.att, 'per-connection state lives in the attachment').toBeTruthy();
    }
    const [a, b] = info.map((s) => JSON.stringify(s.tags));
    expect(a, 'GM and player sockets carry different tags (role)').not.toBe(b);
    closeAll(g.c, pl.c);
  });

  test("F3-AC6 'ping' is answered 'pong' (hibernation auto-response)", async () => {
    const p = await createParty();
    const { c } = await connect(p.partyId, p.gm);
    c.send('ping');
    expect(await c.next((m) => m === 'pong', 'pong')).toBe('pong');
    closeAll(c);
  });
});

// ================================================================ AC7
describe('F3-AC7 ops, acks and events', () => {
  test('F3-AC7 a GM op: the sender gets ack { opId, version, result }; every socket gets the event', async () => {
    const t = await table();
    const snap = await t.gc.resync();
    const op = cop(snap, 'damage', t.dana, { amount: 3, mode: 'normal' });
    const ack = await t.gc.op(op);
    expect(ack.type).toBe('ack');
    expect(ack.opId).toBe(op.opId);
    expect(ack.version).toBe(snap.version + 1);
    expect('result' in ack).toBe(true);
    expect(ack.dup).toBeFalsy();
    for (const c of [t.gc, t.pc]) {
      const ev = await c.next((m) => m.type === 'event' && m.version === snap.version + 1, 'the event');
      expect(ev.by).toBe('GM');
      const changed = ev.crawlers.find((x) => x.rec.id === t.dana);
      expect(changed.ver).toBe(snap.version + 1);
      expect(changed.claimed).toBe(false);
      expect(Object.keys(changed).sort()).toEqual(['claimed', 'rec', 'ver']);
      expect(Array.isArray(ev.removed)).toBe(true);
      expect(Array.isArray(ev.log)).toBe(true);
    }
    const after = await t.pc.resync();
    expect(after.version).toBe(snap.version + 1);
    expect(rec(after, t.dana).state.slotsLost).toBeGreaterThan(rec(snap, t.dana).state.slotsLost);
    t.done();
  });

  test("F3-AC7 a player's op: by is the acting crawler's name", async () => {
    const t = await table();
    const snap = await t.pc.resync();
    const ack = await t.pc.op(cop(snap, 'adjust', t.marcus, { field: 'popularity', delta: 1 }));
    expect(ack.type).toBe('ack');
    const ev = await t.gc.next((m) => m.type === 'event' && m.version === ack.version, 'event');
    expect(ev.by).toBe(rec(snap, t.marcus).identity.name);
    t.done();
  });

  test('F3-AC7 ops apply one at a time in arrival order: 12 pipelined ops get versions v+1 .. v+12', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana');
    const ops = [];
    for (let i = 0; i < 12; i++) {
      const base = i === 0 ? dana.ver : snap.version + i;
      ops.push(cop(snap, 'adjust', dana.rec.id, { field: 'popularity', delta: 1 }, base));
    }
    for (const op of ops) c.send(opFrame(op));
    const acks = [];
    for (const op of ops) acks.push(await c.next((m) => m.opId === op.opId && m.type !== 'event', `ack ${op.opId}`));
    expect(acks.map((a) => a.type)).toEqual(Array(12).fill('ack'));
    expect(acks.map((a) => a.version)).toEqual(ops.map((_, i) => snap.version + 1 + i));
    const after = await c.resync();
    expect(rec(after, dana.rec.id).state.popularity).toBe(dana.rec.state.popularity + 12);
    closeAll(c);
  });

  test('F3-AC7 a stale base is rejected stale with no change and no retry', async () => {
    const t = await table();
    const snap = await t.gc.resync();
    expect((await t.gc.op(cop(snap, 'damage', t.dana, { amount: 4, mode: 'normal' }))).type).toBe('ack');
    const mid = await t.gc.resync();
    const stale = cop(snap, 'heal', t.dana, { slots: 1 }); // base from before the damage
    const r = await t.gc.op(stale);
    expect(r).toMatchObject({ type: 'rejected', opId: stale.opId, code: 'stale' });
    const after = await t.gc.resync();
    expect(after.version).toBe(mid.version);
    expect(rec(after, t.dana)).toEqual(rec(mid, t.dana));
    expect(await t.pc.sees((m) => m.type === 'event' && m.version > mid.version)).toBe(false);
    t.done();
  });

  test('F3-AC7 a rejected op goes to the sender only; no event is sent', async () => {
    const t = await table();
    const snap = await t.pc.resync();
    t.gc.drain();
    const r = await t.pc.op(cop(snap, 'damage', t.dana, { amount: 1, mode: 'normal' }));
    expect(r).toMatchObject({ type: 'rejected', code: 'forbidden' });
    expect(await t.gc.sees((m) => m.type === 'event' || m.type === 'rejected')).toBe(false);
    t.done();
  });

  test('F3-AC7 rename: the event carries party { name }', async () => {
    const t = await table();
    const ack = await t.gc.op(pop('rename', { name: 'Night Shift' }));
    expect(ack.type).toBe('ack');
    const ev = await t.pc.next((m) => m.type === 'event' && m.version === ack.version, 'rename event');
    expect(ev.party && ev.party.name).toBe('Night Shift');
    expect((await t.pc.resync()).party.name).toBe('Night Shift');
    t.done();
  });

  test('F3-AC7 remove: the event lists the crawler in removed', async () => {
    const t = await table();
    const ack = await t.gc.op(pop('remove', { cid: t.sam }));
    expect(ack.type).toBe('ack');
    const ev = await t.pc.next((m) => m.type === 'event' && m.version === ack.version, 'remove event');
    expect(ev.removed).toEqual([t.sam]);
    expect((await t.gc.resync()).crawlers.map((x) => x.rec.id)).not.toContain(t.sam);
    t.done();
  });
});

// ================================================================ AC8
describe('F3-AC8 opId dedupe', () => {
  test('F3-AC8 a repeated opId from the same seat gets the stored outcome with dup: true and is not applied again', async () => {
    const t = await table();
    const snap = await t.gc.resync();
    const op = cop(snap, 'damage', t.dana, { amount: 3, mode: 'normal' });
    const first = await t.gc.op(op);
    expect(first.type).toBe('ack');
    const once = await t.gc.resync();
    t.gc.send(opFrame(op));
    const again = await t.gc.next((m) => m.opId === op.opId && m.type === 'ack', 'the repeated ack');
    expect(again.dup).toBe(true);
    expect(again.version).toBe(first.version);
    expect(again.result).toEqual(first.result);
    const after = await t.gc.resync();
    expect(after.version).toBe(once.version);
    expect(rec(after, t.dana)).toEqual(rec(once, t.dana));
    expect(await t.pc.sees((m) => m.type === 'event' && m.version > once.version)).toBe(false);
    t.done();
  });

  test('F3-AC8 the outcome is stored under seat:opId in the ops table', async () => {
    const t = await table();
    const snap = await t.pc.resync();
    const op = cop(snap, 'heal', t.marcus, { slots: 1 });
    expect((await t.pc.op(op)).type).toBe('ack');
    const keys = await runInDurableObject(stubOf(t.p.partyId), (_i, state) =>
      state.storage.sql
        .exec('SELECT key FROM ops')
        .toArray()
        .map((r) => r.key),
    );
    expect(keys).toContain(`${seatOf(t.player)}:${op.opId}`);
    t.done();
  });

  test('F3-AC8 the same opId from another seat is a different op', async () => {
    const t = await table();
    const snap = await t.gc.resync();
    const opId = newOpId('shared');
    const a = await t.gc.op({ ...cop(snap, 'adjust', t.marcus, { field: 'popularity', delta: 1 }), opId });
    expect(a.type).toBe('ack');
    const now = await t.pc.resync();
    const b = await t.pc.op({ ...cop(now, 'adjust', t.marcus, { field: 'popularity', delta: 1 }), opId });
    expect(b.type).toBe('ack');
    expect(b.dup).toBeFalsy();
    expect(b.version).toBe(a.version + 1);
    t.done();
  });

  test('F3-AC8 replaying 100 recorded ops after a simulated drop equals applying each once', async () => {
    const p = await createParty();
    let { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana');
    const v0 = snap.version;
    // 100 ops recorded up front; op i is made from the version op i-1 leaves (each changes Dana, +1 version).
    const ops = Array.from({ length: 100 }, (_, i) =>
      cop(snap, 'adjust', dana.rec.id, { field: 'popularity', delta: 1 }, i === 0 ? dana.ver : v0 + i),
    );
    closeAll(c);
    // First pass: 20 per connection (the burst, review-F4 decision 2), each connection dropped right after sending.
    for (let k = 0; k < 5; k++) {
      ({ c } = await connect(p.partyId, p.gm));
      const batch = ops.slice(k * 20, k * 20 + 20);
      for (const op of batch) c.send(opFrame(op));
      await c.next((m) => m.opId === batch[19].opId && m.type !== 'event', 'last op of the batch');
      closeAll(c);
      await sleep(20);
    }
    // Second pass: every op resent with the same opId, as party.js does after a reconnect.
    const dups = [];
    for (let k = 0; k < 5; k++) {
      ({ c } = await connect(p.partyId, p.gm));
      const batch = ops.slice(k * 20, k * 20 + 20);
      for (const op of batch) c.send(opFrame(op));
      for (const op of batch) dups.push(await c.next((m) => m.opId === op.opId && m.type !== 'event', op.opId));
      closeAll(c);
      await sleep(20);
    }
    expect(dups.every((m) => m.type === 'ack' && m.dup === true)).toBe(true);
    expect(dups.map((m) => m.version)).toEqual(ops.map((_, i) => v0 + 1 + i));
    ({ c, snap } = await connect(p.partyId, p.gm));
    expect(snap.version).toBe(v0 + 100);
    expect(rec(snap, dana.rec.id).state.popularity).toBe(dana.rec.state.popularity + 100);
    closeAll(c);
  });
});

// ================================================================ AC10
describe('F3-AC10 authorize in the object', () => {
  test("F3-AC10 a player may not act on another player's or an unclaimed crawler (forbidden, no change)", async () => {
    const t = await table();
    const snap = await t.pc.resync();
    for (const op of [
      cop(snap, 'damage', t.dana, { amount: 2, mode: 'normal' }),
      cop(snap, 'heal', t.sam, { slots: 1 }),
      cop(snap, 'undo', t.dana),
    ]) {
      expect(await t.pc.op(op)).toMatchObject({ type: 'rejected', code: 'forbidden' });
    }
    expect((await t.pc.resync()).version).toBe(snap.version);
    t.done();
  });

  test('F3-AC10 a player may not import, remove, release or rename (forbidden)', async () => {
    const t = await table();
    const snap = await t.pc.resync();
    for (const op of [
      pop('import', { codes: [DCCSamples.codes()[0]] }),
      pop('remove', { cid: t.dana }),
      pop('release', { cid: t.marcus }),
      pop('rename', { name: 'Mine now' }),
    ]) {
      expect(await t.pc.op(op), op.type).toMatchObject({ type: 'rejected', code: 'forbidden' });
    }
    expect((await t.pc.resync()).version).toBe(snap.version);
    t.done();
  });

  test('F3-AC10 claim: once, only an unclaimed crawler; a second player is refused taken; the GM may not claim', async () => {
    const t = await table();
    expect(await t.pc.op(pop('claim', { cid: t.dana })), 'second claim').toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    const other = await connect(t.p.partyId, await join(t.p));
    expect(await other.c.op(pop('claim', { cid: t.marcus }))).toMatchObject({ type: 'rejected', code: 'taken' });
    expect(await t.gc.op(pop('claim', { cid: t.dana }))).toMatchObject({ type: 'rejected', code: 'forbidden' });
    expect((await other.c.op(pop('claim', { cid: t.dana }))).type).toBe('ack');
    closeAll(other.c);
    t.done();
  });

  test('F3-AC10 the GM may act on a claimed crawler; after a release the player is refused', async () => {
    const t = await table();
    let snap = await t.gc.resync();
    expect((await t.gc.op(cop(snap, 'heal', t.marcus, { slots: 1 }))).type).toBe('ack');
    expect((await t.gc.op(pop('release', { cid: t.marcus }))).type).toBe('ack');
    snap = await t.pc.resync();
    expect(snap.you.crawlerId).toBeNull();
    expect(await t.pc.op(cop(snap, 'heal', t.marcus, { slots: 1 }))).toMatchObject({ code: 'forbidden' });
    t.done();
  });

  test('F3-AC10 role or seat fields in a frame are refused (invalid), never used', async () => {
    const t = await table();
    const snap = await t.pc.resync();
    for (const extra of [{ role: 'gm' }, { seat: seatOf(t.p.gm) }, { actor: { role: 'gm' } }]) {
      const op = { ...cop(snap, 'damage', t.dana, { amount: 1, mode: 'normal' }), ...extra };
      expect(await t.pc.op(op)).toMatchObject({ type: 'rejected', code: 'invalid' });
    }
    expect((await t.pc.resync()).version).toBe(snap.version);
    t.done();
  });
});

// ================================================================ AC11
describe('F3-AC11 dice on the server', () => {
  test('F3-AC11 an op carrying dice, a total, a kept die, a natural or a degree for an app roll is invalid', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana').rec.id;
    const roll = { kind: 'skill', name: 'Survival', untrained: false, adv: false, dis: false, mod: 0, target: null };
    for (const extra of [
      { dice: [20] },
      { total: 40 },
      { kept: 20 },
      { natural: 20 },
      { degree: 'crit' },
      { seed: 7 },
    ]) {
      expect(await c.op(cop(snap, 'roll', dana, { ...roll, ...extra })), JSON.stringify(extra)).toMatchObject({
        type: 'rejected',
        code: 'invalid',
      });
    }
    expect((await c.resync()).version).toBe(snap.version);
    closeAll(c);
  });

  test('F3-AC11 an app roll is rolled in the object with crypto.getRandomValues; dice 1..20', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana').rec.id;
    const spy = vi.spyOn(crypto, 'getRandomValues');
    const roll = { kind: 'skill', name: 'Survival', untrained: false, adv: true, dis: false, mod: 0, target: null };
    const ack = await c.op(cop(snap, 'roll', dana, roll));
    const calls = spy.mock.calls.length;
    spy.mockRestore();
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    expect(calls, 'crypto.getRandomValues was used for the dice').toBeGreaterThan(0);
    const after = await c.resync();
    const e = after.logs[dana].at(-1);
    expect(e.kind).toBe('d20');
    expect(e.typed).toBeFalsy();
    expect(e.dice.length).toBe(2);
    for (const d of e.dice) expect(d >= 1 && d <= 20 && Number.isInteger(d)).toBe(true);
    expect(e.dice).toContain(e.kept);
    expect(e.by).toBe('GM');
    closeAll(c);
  });

  test('F3-AC11 typed dice are accepted and logged typed: true; the total is computed on the server', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana');
    const roll = { kind: 'skill', name: 'Survival', untrained: false, adv: false, dis: false, mod: 1, target: null };
    const ack = await c.op(cop(snap, 'roll', dana.rec.id, { ...roll, typed: { d20: [14] } }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const e = (await c.resync()).logs[dana.rec.id].at(-1);
    expect(e.typed).toBe(true);
    expect(e.dice).toEqual([14]);
    const k = dana.rec.skills.find((s) => s.n === 'Survival');
    const mods = DCCPlay.derive(dana.rec).mods;
    expect(e.total).toBe(14 + k.rk + (mods[k.st] || 0) + 1);
    closeAll(c);
  });

  test('F3-AC11 typed dice out of range are invalid with no change', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana').rec.id;
    const roll = { kind: 'skill', name: 'Survival', untrained: false, adv: false, dis: false, mod: 0, target: null };
    for (const d20 of [[0], [21], [1, 2, 3], []]) {
      expect(await c.op(cop(snap, 'roll', dana, { ...roll, typed: { d20 } }))).toMatchObject({ code: 'invalid' });
    }
    expect((await c.resync()).version).toBe(snap.version);
    closeAll(c);
  });
});

// ================================================================ AC12
describe('F3-AC12 every frame through schema.js', () => {
  test('F3-AC12 junk frames are rejected invalid with no change; the socket stays open', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana').rec.id;
    const frames = [
      'not json',
      '{',
      '[]',
      'null',
      '42',
      JSON.stringify({ type: 'nope' }),
      JSON.stringify({ type: 'op' }),
      JSON.stringify({ type: 'resync', extra: 1 }),
      JSON.stringify({ type: 'op', op: { type: 'damage', cid: dana, base: 0, amount: 1, mode: 'normal' } }),
    ];
    for (const f of frames) {
      c.send(f);
      const r = await c.next('rejected', `rejected for ${f.slice(0, 40)}`);
      expect(r.code, f).toBe('invalid');
    }
    const bad = [
      cop(snap, 'damage', dana, { amount: 1, mode: 'normal', extra: true }),
      cop(snap, 'damage', dana, { amount: '1', mode: 'normal' }),
      cop(snap, 'damage', dana, { amount: 10000, mode: 'normal' }),
      cop(snap, 'heal', dana, { slots: 11 }),
      cop(snap, 'edit', dana, { field: 'bogus', value: 1 }),
      cop(snap, 'edit', dana, { field: 'level', value: 1000 }),
      cop(snap, 'adjust', dana, { field: 'popularity', delta: 5 }),
      pop('rename', { name: 'x'.repeat(41) }),
      pop('drinkPotion', { cid: dana }),
    ];
    for (const op of bad) expect(await c.op(op), JSON.stringify(op).slice(0, 80)).toMatchObject({ code: 'invalid' });
    const after = await c.resync();
    expect(after.version).toBe(snap.version);
    expect(after.crawlers).toEqual(snap.crawlers);
    expect(c.closeInfo).toBeNull();
    closeAll(c);
  });

  test('F3-AC12 a binary frame is rejected invalid', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    c.ws.send(new Uint8Array([123, 125]));
    expect((await c.next('rejected', 'rejected for a binary frame')).code).toBe('invalid');
    expect((await c.resync()).version).toBe(snap.version);
    closeAll(c);
  });

  test('F3-AC12 reducer refusals reach the client with their code and no change (not_found, mana)', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const dana = crawlerByName(snap, 'Dana').rec.id;
    expect(await c.op(cop(snap, 'heal', 'cnobody', { slots: 1 }, 0))).toMatchObject({ code: 'not_found' });
    expect(await c.op(pop('remove', { cid: 'cnobody' }))).toMatchObject({ code: 'not_found' });
    expect(await c.op(cop(snap, 'degree', dana, { logId: 'no-such-entry', degree: 'success' }))).toMatchObject({
      code: 'not_found',
    });
    expect((await c.resync()).version).toBe(snap.version);
    closeAll(c);
  });
});

// ================================================================ AC13
describe('F3-AC13 crafted codes', () => {
  const markup = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  /** Import codes as the GM; returns the outcome and the snapshot after. */
  async function importCodes(codes) {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const r = await c.op(pop('import', { codes }));
    const after = await c.resync();
    closeAll(c);
    return { r, snap, after };
  }

  test('F3-AC13 a DCC5 code with markup in the name is refused or stored as plain text within the B1 limit', async () => {
    const draft = JSON.parse(JSON.stringify(DCCSamples.DRAFTS[0]));
    draft.n = markup;
    const { r, snap, after } = await importCodes([DCCRules.encode(draft)]);
    if (r.type === 'rejected') {
      expect(r.code).toBe('invalid');
      expect(after.version).toBe(snap.version);
      return;
    }
    expect(r.type).toBe('ack');
    const added = after.crawlers.find((x) => !snap.crawlers.some((s) => s.rec.id === x.rec.id));
    expect(typeof added.rec.identity.name).toBe('string');
    expect(added.rec.identity.name.length).toBeLessThanOrEqual(40);
    expect(markup.startsWith(added.rec.identity.name) || !/[<>]/.test(added.rec.identity.name)).toBe(true);
  });

  test('F3-AC13 a DCT1 export with markup in the name is refused or stored as plain text', async () => {
    const r0 = DCCPlay.fromCode(DCCSamples.codes()[1], { now: 0, id: 'cx' });
    r0.identity.name = markup;
    r0.identity.pronouns = '<svg onload=alert(3)>';
    const { r, snap, after } = await importCodes([DCCPlay.exportCode(r0)]);
    if (r.type === 'rejected') {
      expect(r.code).toBe('invalid');
      return;
    }
    const added = after.crawlers.find((x) => !snap.crawlers.some((s) => s.rec.id === x.rec.id));
    expect(added.rec.identity.name.length).toBeLessThanOrEqual(40);
    expect(typeof added.rec.identity.pronouns).toBe('string');
  });

  test('F3-AC13 wrong-shape and oversized codes are refused invalid with no change', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const bad = [
      ['DCC5.!!!!not-base64!!!!'],
      ['DCC5.' + btoa('{"n":"x"}')],
      ['DCT1.' + btoa('{"schema":1,"id":"x","identity":"<script>"}')],
      ['DCT1.e30'],
      ['hello'],
      [''],
      ['DCC5.' + 'A'.repeat(20000)],
      ['DCT1.' + 'A'.repeat(60000)],
      [DCCSamples.codes()[0], 'DCC5.broken'],
    ];
    for (const codes of bad) {
      expect(await c.op(pop('import', { codes })), codes.join(',').slice(0, 40)).toMatchObject({
        type: 'rejected',
        code: 'invalid',
      });
    }
    const after = await c.resync();
    expect(after.version).toBe(snap.version);
    expect(after.crawlers.length).toBe(3);
    closeAll(c);
  });
});
