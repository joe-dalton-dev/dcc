// SPEC H2-AC1 (creating a table party), H2-AC2 (the party list), H2-AC3 (membership checked in D1 first) and the
// "Table API" DELETE route, in the Workers runtime on the table app. Readings R1..R12 are in ./h2.mjs.
// Every test name starts with the AC id it checks. Run: node build.mjs && npx vitest run --project h2
import { runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { sha256Forms, storedText } from '../f4-review.mjs';
import { closeAll, stubOf } from '../helpers.mjs';
import {
  GM,
  ID_RE,
  SECRET_RE,
  added,
  byName,
  call,
  connect,
  cop,
  counted,
  deleteParty,
  direct,
  env,
  exchange,
  fresh,
  me,
  newParty,
  partyMe,
  q,
  upgrade,
  useAccess,
} from './h2.mjs';

beforeAll(() => useAccess('kid-h2-parties'));
afterAll(() => vi.restoreAllMocks());

const OTHER_GM = 'gm-other@example.test';

// ================================================================ H2-AC1
describe('H2-AC1 POST /api/parties (GM)', () => {
  test('H2-AC1 201 with exactly { partyId, inviteSecret } (R1), no cookie, no GM secret, no-store', async () => {
    const r = await call('POST', '/api/parties', { email: GM, body: '{}' });
    expect(r.status, r.text).toBe(201);
    // J1-AC1: the answer gains partyCode
    expect(Object.keys(r.json).sort()).toEqual(['inviteSecret', 'partyCode', 'partyId']);
    expect(r.json.partyId).toMatch(ID_RE);
    expect(r.json.inviteSecret).toMatch(SECRET_RE);
    expect(r.res.headers.get('Set-Cookie')).toBeNull();
    expect(r.res.headers.get('Cache-Control')).toBe('no-store, no-transform');
  });

  test('H2-AC1 the party id is the object id: idFromString round-trips it', async () => {
    const { partyId } = await newParty();
    expect(env.PARTY.idFromString(partyId).toString()).toBe(partyId);
  });

  test('H2-AC1 inserts parties (id, owner_email) and a party_members row with role gm for the owner', async () => {
    const { partyId } = await newParty(GM, JSON.stringify({ name: 'Thursday Crawl' }));
    const parties = await q('SELECT id, name, owner_email FROM parties WHERE id = ?', partyId);
    expect(parties).toEqual([{ id: partyId, name: 'Thursday Crawl', owner_email: GM }]);
    expect(await q('SELECT email, role FROM party_members WHERE party_id = ?', partyId)).toEqual([
      { email: GM, role: 'gm' },
    ]);
  });

  test('H2-AC1 the object starts with the samples (DCCSamples.codes(): Dana, Marcus, Sam), and the GM is GM there', async () => {
    const { partyId } = await newParty();
    const { c, snap } = await connect(partyId, GM);
    expect(snap.crawlers.map((x) => x.rec.identity.name.split(' ')[0]).sort()).toEqual(['Dana', 'Marcus', 'Sam']);
    expect(snap.you).toMatchObject({ role: 'gm' });
    expect(snap.party).toMatchObject({ id: partyId });
    closeAll(c);
  });

  test('H2-AC1 the invite secret is returned once and only its hash is kept, in the object; D1 holds neither', async () => {
    const { partyId, invite } = await newParty();
    const stored = await storedText(stubOf(partyId));
    expect(stored).not.toContain(invite);
    const forms = await sha256Forms(invite);
    expect(
      forms.some((f) => stored.includes(f)),
      'the object keeps the SHA-256 of the invite secret',
    ).toBe(true);
    const d1 = JSON.stringify([
      await q('SELECT * FROM parties WHERE id = ?', partyId),
      await q('SELECT * FROM party_members WHERE party_id = ?', partyId),
      await q('SELECT * FROM audit_log WHERE party_id = ?', partyId),
      await q('SELECT * FROM party_state WHERE party_id = ?', partyId),
    ]);
    for (const f of [invite, ...forms]) expect(d1).not.toContain(f);
    // Only the creation answer carries it: /me, /api/me, the members list and the GM snapshot don't.
    const { c, snap } = await connect(partyId, GM);
    const later = [
      (await partyMe(partyId, GM)).text,
      (await me(GM)).text,
      (await call('GET', `/api/parties/${partyId}/members`, { email: GM })).text,
      JSON.stringify(snap),
    ].join('\n');
    for (const f of [invite, ...forms]) expect(later).not.toContain(f);
    closeAll(c);
  });

  test('H2-AC1 the invite from creation works once traded: the joiner becomes a player', async () => {
    const { partyId, invite } = await newParty();
    const joiner = fresh('ac1join');
    const r = await exchange(partyId, joiner, invite);
    expect([r.status, r.json]).toEqual([200, { role: 'player' }]);
  });

  test('H2-AC1 a name with markup or SQL is stored as text (H7-AC3)', async () => {
    const name = "x'); DROP TABLE users; --";
    const { partyId } = await newParty(GM, JSON.stringify({ name }));
    expect((await q('SELECT name FROM parties WHERE id = ?', partyId))[0].name).toBe(name);
    expect((await q('SELECT COUNT(*) AS c FROM users'))[0].c).toBeGreaterThan(0);
    const list = (await me(GM)).json.parties;
    expect(list.find((p) => p.id === partyId)).toMatchObject({ name });
  });

  test('H2-AC1 a player (not on GM_EMAILS) gets 403 and nothing is created', async () => {
    const who = fresh('notgm');
    const before = (await q('SELECT COUNT(*) AS c FROM parties'))[0].c;
    const r = await call('POST', '/api/parties', { email: who, body: '{}' });
    expect(r.status).toBe(403);
    expect((await q('SELECT COUNT(*) AS c FROM parties'))[0].c).toBe(before);
  });

  test('H2-AC1 env: if the object call fails, the D1 rows are removed (no parties or party_members row left)', async () => {
    const gm = 'gm-fail@example.test';
    const broken = new Proxy(env.PARTY, {
      get(t, k) {
        const v = t[k];
        if (k === 'get' || k === 'getByName') {
          return () =>
            new Proxy(
              {},
              {
                get(_t, m) {
                  if (m === 'then') return undefined;
                  return () => Promise.reject(new Error('object unavailable (test)'));
                },
              },
            );
        }
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const r = await direct('POST', '/api/parties', {
      email: gm,
      headers: { Origin: 'https://dm.dcc.joedalton.us', 'Content-Type': 'application/json' },
      body: '{}',
      over: { PARTY: broken },
    });
    expect(r.status, r.text).toBeGreaterThanOrEqual(500);
    expect(r.text).not.toMatch(/partyId|inviteSecret/);
    await new Promise((res) => setTimeout(res, 100));
    expect(await q('SELECT id FROM parties WHERE owner_email = ?', gm)).toEqual([]);
    expect(await q("SELECT party_id FROM party_members WHERE email = ? AND role = 'gm'", gm)).toEqual([]);
    expect((await me(gm)).json.parties).toEqual([]);
  });
});

// ================================================================ H2-AC2
describe('H2-AC2 the party list', () => {
  test('H2-AC2 /api/me lists exactly the parties the email is a member of, with its role', async () => {
    const player = fresh('list');
    const a = await newParty(GM, JSON.stringify({ name: 'Alpha' }));
    const b = await newParty(OTHER_GM, JSON.stringify({ name: 'Beta' }));
    await newParty(OTHER_GM, JSON.stringify({ name: 'Gamma' }));
    expect((await exchange(a.partyId, player, a.invite)).status).toBe(200);
    await added(b.partyId, OTHER_GM, player);
    const list = (await me(player)).json.parties;
    expect(list.map((p) => [p.id, p.name, p.role]).sort()).toEqual(
      [
        [a.partyId, 'Alpha', 'player'],
        [b.partyId, 'Beta', 'player'],
      ].sort(),
    );
    const gmList = (await me(GM)).json.parties;
    expect(gmList.find((p) => p.id === a.partyId)).toMatchObject({ role: 'gm' });
    expect(gmList.find((p) => p.id === b.partyId)).toBeUndefined();
  });

  test("H2-AC2 a party deleted by its GM disappears from every member's list, and its rows go (R12)", async () => {
    const p1 = fresh('gone1');
    const p2 = fresh('gone2');
    const { partyId, invite } = await newParty();
    await exchange(partyId, p1, invite);
    await added(partyId, GM, p2);
    const { c } = await connect(partyId, p1);
    for (const e of [GM, p1, p2]) expect((await me(e)).json.parties.map((p) => p.id)).toContain(partyId);
    const r = await deleteParty(partyId, GM);
    expect([200, 204], r.text).toContain(r.status);
    expect(await c.closedCode()).toBe(4004);
    for (const e of [GM, p1, p2]) {
      expect(
        (await me(e)).json.parties.map((p) => p.id),
        e,
      ).not.toContain(partyId);
      expect((await partyMe(partyId, e)).status, e).toBe(404);
    }
    expect(await q('SELECT * FROM parties WHERE id = ?', partyId)).toEqual([]);
    expect(await q('SELECT * FROM party_members WHERE party_id = ?', partyId)).toEqual([]);
    const left = await runInDurableObject(stubOf(partyId), async (_i, state) => {
      const tables = state.storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND name NOT LIKE '_cf%'",
        )
        .toArray();
      let rows = 0;
      for (const { name } of tables) rows += state.storage.sql.exec(`SELECT COUNT(*) AS n FROM "${name}"`).one().n;
      return rows + (await state.storage.list()).size;
    });
    expect(left, "the party's object storage is deleted").toBe(0);
  });

  test('H2-AC2 only the GM may delete the party: a player 403, a non-member 404, nothing deleted', async () => {
    const pl = fresh('nodel');
    const { partyId } = await newParty();
    await added(partyId, GM, pl);
    expect((await deleteParty(partyId, pl)).status).toBe(403);
    expect((await deleteParty(partyId, fresh('stranger'))).status).toBe(404);
    expect((await partyMe(partyId, GM)).status).toBe(200);
    expect(await q('SELECT id FROM parties WHERE id = ?', partyId)).toHaveLength(1);
  });
});

// ================================================================ H2-AC3
describe('H2-AC3 the role comes from D1, for every party route and upgrade', () => {
  test('H2-AC3 GET /api/parties/<id>/me: exactly { role, crawlerId, name } for members (R8), 404 for a non-member', async () => {
    const pl = fresh('me');
    const { partyId } = await newParty(GM, JSON.stringify({ name: 'Me Party' }));
    await added(partyId, GM, pl);
    const g = await partyMe(partyId, GM);
    expect(g.status).toBe(200);
    expect(Object.keys(g.json).sort()).toEqual(['crawlerId', 'name', 'role']);
    expect(g.json).toMatchObject({ role: 'gm', crawlerId: null });
    expect((await partyMe(partyId, pl)).json).toMatchObject({ role: 'player', crawlerId: null });
    const x = await partyMe(partyId, fresh('nm'));
    expect([x.status, x.json]).toEqual([404, { error: 'not_found' }]);
  });

  test('H2-AC3 a non-member gets 404 on every member route and the upgrade, and no object is called (R11)', async () => {
    const { partyId } = await newParty();
    const stranger = fresh('stranger');
    const routes = [
      ['GET', `/api/parties/${partyId}/me`],
      ['GET', `/api/parties/${partyId}/members`],
      ['POST', `/api/parties/${partyId}/members`, JSON.stringify({ email: stranger })],
      ['DELETE', `/api/parties/${partyId}/members`, JSON.stringify({ email: GM })],
      ['POST', `/api/parties/${partyId}/links/invite`],
      ['DELETE', `/api/parties/${partyId}`],
      ['GET', `/api/parties/${partyId}/ws`, undefined, { Upgrade: 'websocket', Connection: 'Upgrade' }],
    ];
    for (const [method, path, body, extra = {}] of routes) {
      const spy = counted();
      const headers = { Origin: 'https://dm.dcc.joedalton.us', ...extra };
      if (method !== 'GET') headers['Content-Type'] = 'application/json';
      const r = await direct(method, path, { email: stranger, headers, body, over: spy.over });
      expect([r.status, r.json], `${method} ${path}`).toEqual([404, { error: 'not_found' }]);
      expect(spy.seen.party, `${method} ${path}: no object call`).toEqual([]);
    }
    expect(await q('SELECT * FROM party_members WHERE party_id = ? AND email = ?', partyId, stranger)).toEqual([]);
  });

  test('H2-AC3 an unknown (well-shaped) party id: 404 on every route, the session exchange included', async () => {
    const id = env.PARTY.newUniqueId().toString();
    for (const [m, path, body] of [
      ['GET', `/api/parties/${id}/me`],
      ['GET', `/api/parties/${id}/members`],
      ['POST', `/api/parties/${id}/session`, JSON.stringify({ kind: 'join', secret: 'AAAAAAAAAAAAAAAAAAAAAA' })],
    ]) {
      expect((await call(m, path, { email: GM, body })).status, path).toBe(404);
    }
  });

  test('H2-AC3 role and seat come only from the Worker: X-DCC-Role / X-DCC-Seat / X-DCC-Exp from the client are ignored', async () => {
    const pl = fresh('forge');
    const { partyId } = await newParty();
    await added(partyId, GM, pl);
    const forged = { 'X-DCC-Role': 'gm', 'X-DCC-Seat': GM, 'X-DCC-Exp': '99999999999' };
    const r = await call('GET', `/api/parties/${partyId}/me`, { email: pl, headers: forged });
    expect(r.json).toMatchObject({ role: 'player' });
    const u = await upgrade(partyId, pl, { headers: forged });
    expect(u.status).toBe(101);
    const snap = await u.client.next('snapshot');
    expect(snap.you).toMatchObject({ role: 'player' });
    // F3-AC10 with the email as seat: the forged GM seat gives no GM power.
    const dana = byName(snap, 'Dana');
    expect(await u.client.op(cop(snap, 'damage', dana.rec.id, { amount: 1, mode: 'normal' }))).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    expect(await u.client.op({ opId: 'h2-forge-rename', type: 'rename', name: 'Mine' })).toMatchObject({
      type: 'rejected',
      code: 'forbidden',
    });
    closeAll(u.client);
  });

  test('H2-AC3 a role changed in D1 takes effect on the next request (looked up every time)', async () => {
    const pl = fresh('demote');
    const { partyId } = await newParty();
    await added(partyId, GM, pl);
    expect((await partyMe(partyId, pl)).status).toBe(200);
    await q('DELETE FROM party_members WHERE party_id = ? AND email = ?', partyId, pl);
    expect((await partyMe(partyId, pl)).status).toBe(404);
    expect((await upgrade(partyId, pl)).status).toBe(404);
  });
});
