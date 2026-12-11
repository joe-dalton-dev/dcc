// SPEC H2-AC5 (members: add, remove, limits) and the server half of H4-AC7 on the table (the member list the
// members panel shows), in the Workers runtime on the table app. Readings R1..R12 are in ./h2.mjs; also:
//   M1 "A party holds at most 30 members" counts the owner: the GM plus 29 players fill it; the 30th add is 409.
//   M2 "a GM makes at most 60 member changes an hour": successful adds and removes count, per GM email across its
//      parties; the 61st change in the hour is 429 `rate` with nothing changed; an hour later changes work again.
//      Time is injected by faking `Date`.
// Every test name starts with the AC id it checks. Run: node build.mjs && npx vitest run --project h2
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { closeAll } from '../helpers.mjs';
import {
  addMember,
  added,
  byName,
  connect,
  entryOf,
  fresh,
  holds,
  me,
  memberMap,
  members,
  newParty,
  partyMe,
  q,
  removeMember,
  upgrade,
  useAccess,
} from './h2.mjs';

const GM = 'gm-members@example.test';

beforeAll(() => useAccess('kid-h2-members'));
afterAll(() => vi.restoreAllMocks());
afterEach(() => vi.useRealTimers());

const audits = async (partyId, actor) =>
  (await q('SELECT COUNT(*) AS c FROM audit_log WHERE party_id = ? AND actor_email = ?', partyId, actor))[0].c;

describe('H2-AC5 H4-AC7 the member list', () => {
  test('H4-AC7 H2-AC5 GET members (GM): exactly [{ email, role, crawlers }] (R2), the owner as gm', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('row');
    await added(partyId, GM, pl);
    const r = await members(partyId, GM);
    expect(r.status).toBe(200);
    expect(r.res.headers.get('Cache-Control')).toBe('no-store, no-transform');
    for (const row of r.json) expect(Object.keys(row).sort()).toEqual(['crawlers', 'email', 'role']);
    const m = Object.fromEntries(r.json.map((x) => [x.email, x]));
    expect(Object.keys(m).sort()).toEqual([GM, pl].sort());
    expect(m[GM].role).toBe('gm');
    expect(m[pl]).toMatchObject({ role: 'player', crawlers: [] });
  });

  test("H4-AC7 H2-AC5 a member's crawlers are listed once assigned", async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('crawlers');
    await added(partyId, GM, pl);
    const { c, snap } = await connect(partyId, GM);
    const sam = byName(snap, 'Sam');
    const ack = await c.op({ opId: 'h2-mem-assign-1', type: 'assign', cid: sam.rec.id, base: sam.ver, email: pl });
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const m = await memberMap(partyId, GM);
    expect(holds(m[pl], sam.rec.id, sam.rec.identity.name), JSON.stringify(m[pl])).toBe(true);
    closeAll(c);
  });

  test('H2-AC5 only the GM sees or changes members: a player 403, a non-member 404', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('nolist');
    await added(partyId, GM, pl);
    expect((await members(partyId, pl)).status).toBe(403);
    expect((await addMember(partyId, pl, fresh('x'))).status).toBe(403);
    expect((await removeMember(partyId, pl, GM)).status).toBe(403);
    expect((await members(partyId, fresh('nm'))).status).toBe(404);
  });
});

describe('H2-AC5 add', () => {
  test('H2-AC5 the GM adds an email as a player, lower-cased and trimmed; it can open the party at once', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('add');
    await added(partyId, GM, `  ${pl.toUpperCase()} `);
    expect(await q('SELECT email, role FROM party_members WHERE party_id = ? AND email = ?', partyId, pl)).toEqual([
      { email: pl, role: 'player' },
    ]);
    expect((await me(pl)).json.parties.map((p) => p.id)).toContain(partyId);
    expect((await partyMe(partyId, pl)).json).toMatchObject({ role: 'player' });
    const { c, snap } = await connect(partyId, pl);
    expect(snap.you).toMatchObject({ role: 'player' });
    closeAll(c);
    expect(await audits(partyId, GM)).toBeGreaterThanOrEqual(1);
  });

  test('H2-AC5 a bad email is 400 invalid and nothing is written', async () => {
    const { partyId } = await newParty(GM);
    const before = (await q('SELECT COUNT(*) AS c FROM party_members WHERE party_id = ?', partyId))[0].c;
    for (const email of ['', '   ', 'no-at-sign', 'a@b@example.test', `${'a'.repeat(250)}@example.test`, 7, null]) {
      const r = await addMember(partyId, GM, email);
      expect([r.status, r.json], JSON.stringify(email)).toEqual([400, { error: 'invalid' }]);
    }
    const extra = await addMember(partyId, GM, undefined);
    expect(extra.status).toBe(400);
    expect((await q('SELECT COUNT(*) AS c FROM party_members WHERE party_id = ?', partyId))[0].c).toBe(before);
  });

  test('H2-AC5 adding the GM keeps it GM; adding a player twice keeps one row', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('twice');
    await added(partyId, GM, pl);
    await addMember(partyId, GM, pl);
    await addMember(partyId, GM, GM);
    expect(await q('SELECT email, role FROM party_members WHERE party_id = ? ORDER BY role', partyId)).toEqual([
      { email: GM, role: 'gm' },
      { email: pl, role: 'player' },
    ]);
  });

  test('H2-AC5 M1 a party holds at most 30 members: the 30th add (31st member) is 409', async () => {
    const gm = 'gm-limit@example.test';
    const { partyId } = await newParty(gm);
    for (let i = 0; i < 29; i++) await added(partyId, gm, fresh(`full${i}-`));
    const r = await addMember(partyId, gm, fresh('over'));
    expect(r.status, r.text).toBe(409);
    expect(['limit', 'full']).toContain(r.json && r.json.error);
    expect((await q('SELECT COUNT(*) AS c FROM party_members WHERE party_id = ?', partyId))[0].c).toBe(30);
  }, 60000);
});

describe('H2-AC5 remove', () => {
  test('H2-AC5 removing a member deletes its row, releases its crawlers, closes its sockets 4001 and writes audit_log', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('rm');
    await added(partyId, GM, pl);
    const g = await connect(partyId, GM);
    const dana = byName(g.snap, 'Dana');
    expect(
      (await g.c.op({ opId: 'h2-rm-assign-01', type: 'assign', cid: dana.rec.id, base: dana.ver, email: pl })).type,
    ).toBe('ack');
    const p1 = await connect(partyId, pl);
    const p2 = await connect(partyId, pl);
    expect(p1.snap.you).toMatchObject({ role: 'player', crawlerId: dana.rec.id });
    const a0 = await audits(partyId, GM);
    const r = await removeMember(partyId, GM, pl);
    expect([200, 204], r.text).toContain(r.status);
    expect(await p1.c.closedCode()).toBe(4001);
    expect(await p2.c.closedCode()).toBe(4001);
    expect(await q('SELECT * FROM party_members WHERE party_id = ? AND email = ?', partyId, pl)).toEqual([]);
    expect(await audits(partyId, GM)).toBeGreaterThan(a0);
    const snap = await g.c.resync();
    const e = entryOf(snap, dana.rec.id);
    expect(e.player, 'the crawler is released').toBe('');
    expect(JSON.stringify(snap)).not.toContain(pl);
    expect((await partyMe(partyId, pl)).status).toBe(404);
    expect((await upgrade(partyId, pl)).status).toBe(404);
    expect((await me(pl)).json.parties.map((p) => p.id)).not.toContain(partyId);
    closeAll(g.c);
  });

  test('H2-AC5 the owner cannot be removed (4xx, R3); a non-member remove is 404; nothing changes', async () => {
    const { partyId } = await newParty(GM);
    const before = await memberMap(partyId, GM);
    const r = await removeMember(partyId, GM, GM);
    expect([400, 403, 409], r.text).toContain(r.status);
    expect(typeof (r.json && r.json.error)).toBe('string');
    expect((await removeMember(partyId, GM, fresh('ghost'))).status).toBe(404);
    expect(await memberMap(partyId, GM)).toEqual(before);
  });

  test('H2-AC5 a removed member added again is a player with no crawler', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('back');
    await added(partyId, GM, pl);
    await removeMember(partyId, GM, pl);
    await added(partyId, GM, pl);
    expect((await partyMe(partyId, pl)).json).toMatchObject({ role: 'player', crawlerId: null });
  });
});

describe('H2-AC5 M2 the hourly limit on member changes', () => {
  test('H2-AC5 M2 a GM makes at most 60 member changes an hour (429 rate), counted across its parties; after the hour it works', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.UTC(2031, 7, 1, 9, 0, 0);
    vi.setSystemTime(T0);
    const gm = 'gm-rate@example.test';
    const a = await newParty(gm);
    const b = await newParty(gm);
    const pl = fresh('rate');
    for (let i = 0; i < 15; i++) {
      for (const p of [a, b]) {
        await added(p.partyId, gm, pl);
        const r = await removeMember(p.partyId, gm, pl);
        expect([200, 204], `change ${i}: ${r.text}`).toContain(r.status);
      }
    }
    // 60 changes made (15 x 2 parties x add+remove)
    const over = await addMember(a.partyId, gm, pl);
    expect([over.status, over.json]).toEqual([429, { error: 'rate' }]);
    expect(await q('SELECT * FROM party_members WHERE party_id = ? AND email = ?', a.partyId, pl)).toEqual([]);
    // another GM is not limited
    const o = await newParty(GM);
    await added(o.partyId, GM, pl);
    vi.setSystemTime(T0 + 61 * 60 * 1000);
    await added(a.partyId, gm, pl);
  }, 60000);
});
