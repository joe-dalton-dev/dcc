// SPEC F3 in the Workers runtime: the HTTP routes end to end through the real Worker and Party object.
// F3-AC1 (create), AC2 (session exchange), AC3 (origin, content type, size), AC4 (link reset), AC5 (cookies),
// AC15 (delete), AC16 (no public admin route), and E1 headers on every response (checked inside api()).
// Readings: tests/support/f3-readings.mjs. Run: npx vitest run tests/workers/f3-http.test.mjs (after node build.mjs)
import { createExecutionContext, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';
import { DCCPlay, DCCSamples } from '../../dist/lib/dcc-rules.mjs';
import { createHandler } from '../../src/worker/index.js';
import { ROLE, ROLE_LETTER } from '../support/f3-readings.mjs';
import {
  ID_RE,
  ORIGIN,
  api,
  closeAll,
  connect,
  cookieFrom,
  cookieValue,
  createParty,
  env,
  exchange,
  join,
  needExports,
  pop,
  stubOf,
  upgrade,
} from './helpers.mjs';

const SECRET_RE = /^[A-Za-z0-9_-]{22}$/;
const COOKIE_ATTRS = { path: '/', secure: true, httponly: true, samesite: 'Lax', 'max-age': '34560000' };
const hex = async (s) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
/** A valid id of this namespace that no party was created under. */
const unknownId = () => env.PARTY.newUniqueId().toString();
/** 64 random hex characters: the right shape, but not an id this namespace ever issued. */
const randomHex = () =>
  [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Every row of every table in the party's SQLite storage, as JSON text (for "only hashes are stored"). */
async function dumpStorage(partyId) {
  return runInDurableObject(stubOf(partyId), (_inst, state) => {
    const sql = state.storage.sql;
    const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray();
    const out = {};
    for (const { name } of tables) {
      if (name.startsWith('_cf_') || name.startsWith('sqlite_')) continue;
      out[name] = sql.exec(`SELECT * FROM "${name}"`).toArray();
    }
    return JSON.stringify(out);
  });
}
/** Rows in a table, or 0 when the table does not exist. */
async function rowCount(partyId, table) {
  return runInDurableObject(stubOf(partyId), (_inst, state) => {
    try {
      return state.storage.sql.exec(`SELECT COUNT(*) AS n FROM "${table}"`).one().n;
    } catch {
      return 0;
    }
  });
}

test('F3 the Worker exports Party and Usage (SPEC F "Interfaces")', () => {
  needExports();
});

// ================================================================ AC1
describe('F3-AC1 create a party', () => {
  test('F3-AC1 POST /api/parties: 201 { partyId, gmSecret, inviteSecret }, a 64-hex id and two 16-byte secrets', async () => {
    const { r, partyId, gmSecret, inviteSecret } = await createParty();
    // J1-AC1: the answer gains partyCode
    expect(Object.keys(r.json).sort()).toEqual(['gmSecret', 'inviteSecret', 'partyCode', 'partyId']);
    expect(partyId).toMatch(ID_RE);
    expect(gmSecret).toMatch(SECRET_RE);
    expect(inviteSecret).toMatch(SECRET_RE);
    expect(gmSecret).not.toBe(inviteSecret);
    expect(r.res.headers.get('Content-Type')).toMatch(/^application\/json/);
  });

  test('F3-AC1 the creator receives the GM cookie, __Host-dcc-<partyId>, with exactly the spec attributes', async () => {
    const { r, partyId, gm } = await createParty();
    const c = r.setCookies.find((x) => x.name === `__Host-dcc-${partyId}`);
    expect(c.attrs).toEqual(COOKIE_ATTRS);
    expect(cookieValue(gm).split('.').slice(0, 2)).toEqual(['1', ROLE_LETTER.gm]);
    const me = await api('GET', `/api/parties/${partyId}/me`, { cookie: gm });
    expect(me.status).toBe(200);
    expect(me.json.role).toBe(ROLE.gm);
    expect(me.json.crawlerId).toBeNull();
    expect(typeof me.json.name).toBe('string');
  });

  test('F3-AC1 the party id is a Durable Object id the namespace accepts', async () => {
    const { partyId } = await createParty();
    expect(env.PARTY.idFromString(partyId).toString()).toBe(partyId);
  });

  test('F3-AC1 a new party starts with the three samples (DCCSamples.codes() through DCCPlay.fromCode)', async () => {
    const { partyId, gm } = await createParty();
    const { c, snap } = await connect(partyId, gm);
    const codes = DCCSamples.codes();
    expect(snap.crawlers.length).toBe(3);
    const want = codes.map((code) => DCCPlay.fromCode(code, { now: 0, id: 'x' }));
    expect(snap.crawlers.map((x) => x.rec.identity.name)).toEqual(want.map((w) => w.identity.name));
    expect(snap.crawlers.map((x) => x.rec.origin)).toEqual(codes);
    for (let i = 0; i < 3; i++) {
      expect(snap.crawlers[i].rec.stats).toEqual(want[i].stats);
      expect(snap.crawlers[i].rec.skills).toEqual(want[i].skills);
      expect(snap.crawlers[i].rec.state).toEqual(want[i].state);
      expect(snap.crawlers[i].claimed).toBe(false);
    }
    expect(new Set(snap.crawlers.map((x) => x.rec.id)).size).toBe(3);
    closeAll(c);
  });

  test('F3-AC1 only the SHA-256 hashes of the secrets are stored, never the secrets', async () => {
    const { partyId, gmSecret, inviteSecret } = await createParty();
    const dump = await dumpStorage(partyId);
    expect(dump).not.toContain(gmSecret);
    expect(dump).not.toContain(inviteSecret);
    const meta = await runInDurableObject(stubOf(partyId), (_i, state) =>
      Object.fromEntries(
        state.storage.sql
          .exec('SELECT k, v FROM meta')
          .toArray()
          .map((r) => [r.k, String(r.v)]),
      ),
    );
    expect(meta.gmHash).toBe(await hex(gmSecret));
    expect(meta.inviteHash).toBe(await hex(inviteSecret));
    expect(meta.partyId).toBe(partyId);
    expect(String(meta.schema)).toBe('1');
  });

  test('F3-AC1 the secrets are returned once: no later answer or frame carries them', async () => {
    const p = await createParty();
    const player = await join(p);
    const answers = [
      await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm }),
      await api('GET', `/api/parties/${p.partyId}/me`, { cookie: player }),
      await exchange(p.partyId, 'gm', p.gmSecret),
    ];
    const { c, snap } = await connect(p.partyId, p.gm);
    const text = JSON.stringify([answers.map((a) => [a.text, a.res.headers.get('Set-Cookie')]), snap]);
    expect(text).not.toContain(p.gmSecret);
    expect(text).not.toContain(p.inviteSecret);
    closeAll(c);
  });

  test('F3-AC1 two parties get different ids and secrets', async () => {
    const a = await createParty();
    const b = await createParty();
    expect(a.partyId).not.toBe(b.partyId);
    expect([a.gmSecret, a.inviteSecret]).not.toContain(b.gmSecret);
  });
});

// ================================================================ AC2
describe('F3-AC2 session exchange', () => {
  test('F3-AC2 the GM secret gives role gm and the cookie; the invite secret gives role player', async () => {
    const p = await createParty();
    for (const [kind, secret, role] of [
      ['gm', p.gmSecret, ROLE.gm],
      ['join', p.inviteSecret, ROLE.player],
    ]) {
      const r = await exchange(p.partyId, kind, secret);
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ role });
      const c = r.setCookies.find((x) => x.name === `__Host-dcc-${p.partyId}`);
      expect(c, `${kind}: Set-Cookie`).toBeTruthy();
      expect(c.attrs).toEqual(COOKIE_ATTRS);
      expect(c.value.split('.')[1]).toBe(ROLE_LETTER[role]);
      const me = await api('GET', `/api/parties/${p.partyId}/me`, { cookie: r.cookie });
      expect(me.json.role).toBe(role);
    }
  });

  test('F3-AC2 each exchange is a new seat: two players get different seats', async () => {
    const p = await createParty();
    const a = cookieValue(await join(p)).split('.')[2];
    const b = cookieValue(await join(p)).split('.')[2];
    expect(a).not.toBe(b);
  });

  test('F3-AC2 a miss is 403 and sets nothing: wrong secret, or the right secret for the other kind', async () => {
    const p = await createParty();
    for (const [kind, secret] of [
      ['gm', p.inviteSecret],
      ['join', p.gmSecret],
      ['gm', 'AAAAAAAAAAAAAAAAAAAAAA'],
      ['join', p.inviteSecret.slice(0, 21) + (p.inviteSecret[21] === 'A' ? 'B' : 'A')],
    ]) {
      const r = await exchange(p.partyId, kind, secret);
      expect(r.status, `${kind} miss`).toBe(403);
      expect(r.setCookies).toEqual([]);
      expect(r.json).toEqual({ error: expect.any(String) });
    }
    expect(await rowCount(p.partyId, 'seats')).toBeLessThanOrEqual(1);
  });

  test('F3-AC2 F3-AC14 after 20 misses in an hour, 429 rate', async () => {
    const p = await createParty();
    for (let i = 1; i <= 20; i++) {
      const r = await exchange(p.partyId, 'join', `wrong-secret-${String(i).padStart(9, '0')}`);
      expect(r.status, `miss ${i}`).toBe(403);
    }
    const r = await exchange(p.partyId, 'join', 'wrong-secret-000000021');
    expect(r.status).toBe(429);
    expect(r.json).toEqual({ error: 'rate' });
    expect(r.setCookies).toEqual([]);
  });

  test('F3-AC2 a party with no meta row gives 404 and nothing is written', async () => {
    const id = unknownId();
    const r = await exchange(id, 'gm', 'AAAAAAAAAAAAAAAAAAAAAA');
    expect(r.status).toBe(404);
    expect(r.setCookies).toEqual([]);
    expect(await rowCount(id, 'meta')).toBe(0);
    expect(await rowCount(id, 'seats')).toBe(0);
    expect(await rowCount(id, 'crawlers')).toBe(0);
  });

  test('F3-AC2 a well-shaped id the namespace never issued gives 404, not a 500', async () => {
    const p = await createParty();
    const id = randomHex();
    expect((await exchange(id, 'gm', 'AAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404);
    const me = await api('GET', `/api/parties/${id}/me`, { cookie: `__Host-dcc-${id}=${cookieValue(p.gm)}` });
    expect([401, 404]).toContain(me.status);
  });

  test('F3-AC2 an id that is not 64 lowercase hex never reaches idFromString (404 or 400, not a 500)', async () => {
    for (const bad of ['ABCDEF'.padEnd(64, '0'), 'abc', unknownId() + 'a', 'z'.repeat(64)]) {
      const r = await exchange(bad, 'gm', 'AAAAAAAAAAAAAAAAAAAAAA');
      expect([400, 404], `${bad}: ${r.status}`).toContain(r.status);
    }
  });

  test('F3-AC2 F3-AC12 a malformed session body is refused with no cookie', async () => {
    const p = await createParty();
    for (const body of [
      '',
      '{',
      'null',
      '{"kind":"admin","secret":"x"}',
      `{"kind":"gm","secret":"${p.gmSecret}","x":1}`,
    ]) {
      const r = await api('POST', `/api/parties/${p.partyId}/session`, { body });
      expect(r.status, body).toBeGreaterThanOrEqual(400);
      expect(r.status, body).toBeLessThan(500);
      expect(r.setCookies).toEqual([]);
    }
  });
});

// ================================================================ AC3
describe('F3-AC3 origin, content type and size in the runtime', () => {
  test('F3-AC3 create with a missing or wrong Origin is 403 and creates nothing', async () => {
    for (const origin of [null, 'https://evil.example', 'http://dcc.joedalton.us', `${ORIGIN}.evil.example`]) {
      const r = await api('POST', '/api/parties', { origin });
      expect(r.status, `Origin ${origin}`).toBe(403);
      expect(r.json).toEqual({ error: expect.any(String) });
      expect(r.text).not.toContain('partyId');
      expect(r.setCookies).toEqual([]);
    }
  });

  test('F3-AC3 session exchange: 403 wrong Origin, 415 not JSON, 413 over 4 KiB, before the party is looked up', async () => {
    const p = await createParty();
    const body = JSON.stringify({ kind: 'gm', secret: p.gmSecret });
    const path = `/api/parties/${p.partyId}/session`;
    expect((await api('POST', path, { body, origin: 'https://evil.example' })).status).toBe(403);
    expect((await api('POST', path, { body, origin: null })).status).toBe(403);
    expect((await api('POST', path, { body, contentType: 'text/plain' })).status).toBe(415);
    expect((await api('POST', path, { body, contentType: null })).status).toBe(415);
    const big = JSON.stringify({ kind: 'gm', secret: p.gmSecret, pad: 'x'.repeat(4096) });
    expect((await api('POST', path, { body: big })).status).toBe(413);
    // a refused request does not count as a failed exchange: 25 refusals, then the right secret still works
    for (let i = 0; i < 25; i++) await api('POST', path, { body, origin: 'https://evil.example' });
    expect((await exchange(p.partyId, 'gm', p.gmSecret)).status).toBe(200);
  });

  test('F3-AC3 a WebSocket upgrade with a missing or wrong Origin is 403', async () => {
    const p = await createParty();
    for (const origin of [null, 'https://evil.example', 'null']) {
      const u = await upgrade(p.partyId, p.gm, { origin });
      expect(u.status, `upgrade Origin ${origin}`).toBe(403);
      expect(u.client).toBeNull();
    }
  });

  test('F3-AC3 DELETE and link resets with a wrong Origin are 403 and change nothing', async () => {
    const p = await createParty();
    expect(
      (await api('DELETE', `/api/parties/${p.partyId}`, { cookie: p.gm, origin: 'https://evil.example' })).status,
    ).toBe(403);
    expect(
      (await api('POST', `/api/parties/${p.partyId}/links/invite`, { cookie: p.gm, origin: 'https://evil.example' }))
        .status,
    ).toBe(403);
    expect((await exchange(p.partyId, 'join', p.inviteSecret)).status).toBe(200);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status).toBe(200);
  });

  test('F3-AC3 OPTIONS is 405 with no Access-Control-* header (checked by api())', async () => {
    const p = await createParty();
    const r = await api('OPTIONS', `/api/parties/${p.partyId}/session`, {
      origin: 'https://evil.example',
      headers: { 'Access-Control-Request-Method': 'POST' },
    });
    expect(r.status).toBe(405);
  });
});

// ================================================================ AC4
describe('F3-AC4 link reset', () => {
  test('F3-AC4 invite reset: new secret once, old secret 403, old player cookie 401, sockets closed 4001', async () => {
    const p = await createParty();
    const player = await join(p);
    const { c: pc } = await connect(p.partyId, player);
    const { c: gc } = await connect(p.partyId, p.gm);
    const r = await api('POST', `/api/parties/${p.partyId}/links/invite`, { cookie: p.gm });
    expect(r.status).toBe(200);
    expect(Object.keys(r.json)).toEqual(['secret']);
    expect(r.json.secret).toMatch(SECRET_RE);
    expect(r.json.secret).not.toBe(p.inviteSecret);
    expect(await pc.closedCode()).toBe(4001);
    expect((await exchange(p.partyId, 'join', p.inviteSecret)).status).toBe(403);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: player })).status).toBe(401);
    const u = await upgrade(p.partyId, player);
    expect(u.status, 'an old-epoch upgrade is refused').toBe(401);
    expect((await exchange(p.partyId, 'join', r.json.secret)).status).toBe(200);
    // the GM is not signed out by an invite reset
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status).toBe(200);
    expect(gc.closeInfo).toBeNull();
    closeAll(gc);
  });

  test('F3-AC4 an invite reset releases every claim', async () => {
    const p = await createParty();
    const player = await join(p);
    const { c: pc, snap } = await connect(p.partyId, player);
    const cid = snap.crawlers[0].rec.id;
    expect((await pc.op(pop('claim', { cid }))).type).toBe('ack');
    const { c: gc, snap: before } = await connect(p.partyId, p.gm);
    expect(before.crawlers.find((x) => x.rec.id === cid).claimed).toBe(true);
    expect((await api('POST', `/api/parties/${p.partyId}/links/invite`, { cookie: p.gm })).status).toBe(200);
    const after = await gc.resync();
    expect(after.crawlers.map((x) => x.claimed)).toEqual([false, false, false]);
    expect(after.version).toBeGreaterThanOrEqual(before.version);
    closeAll(gc, pc);
  });

  test('F3-AC4 GM reset: the caller gets a new GM cookie; other GM devices are signed out (401, 4001)', async () => {
    const p = await createParty();
    const other = (await exchange(p.partyId, 'gm', p.gmSecret)).cookie;
    const player = await join(p);
    const { c: oc } = await connect(p.partyId, other);
    const { c: me } = await connect(p.partyId, p.gm);
    const r = await api('POST', `/api/parties/${p.partyId}/links/gm`, { cookie: p.gm });
    expect(r.status).toBe(200);
    expect(r.json.secret).toMatch(SECRET_RE);
    const fresh = cookieFrom(r, p.partyId);
    expect(fresh, 'a GM reset sends the caller a new GM cookie').toBeTruthy();
    expect(fresh).not.toBe(p.gm);
    expect(r.setCookies.find((x) => x.name === `__Host-dcc-${p.partyId}`).attrs).toEqual(COOKIE_ATTRS);
    expect(await oc.closedCode()).toBe(4001);
    expect(await me.closedCode(), "the caller's own old-epoch socket is closed too").toBe(4001);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: other })).status).toBe(401);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status).toBe(401);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: fresh })).json.role).toBe(ROLE.gm);
    expect((await exchange(p.partyId, 'gm', p.gmSecret)).status).toBe(403);
    expect((await exchange(p.partyId, 'gm', r.json.secret)).status).toBe(200);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: player })).status, 'players unaffected').toBe(
      200,
    );
  });

  test('F3-AC4 a player cannot reset a link (403) and nothing changes', async () => {
    const p = await createParty();
    const player = await join(p);
    for (const which of ['gm', 'invite']) {
      const r = await api('POST', `/api/parties/${p.partyId}/links/${which}`, { cookie: player });
      expect(r.status, which).toBe(403);
      expect(r.text).not.toContain('secret');
    }
    expect((await exchange(p.partyId, 'gm', p.gmSecret)).status).toBe(200);
    expect((await exchange(p.partyId, 'join', p.inviteSecret)).status).toBe(200);
  });

  test('F3-AC4 links/<other> is not a route', async () => {
    const p = await createParty();
    const r = await api('POST', `/api/parties/${p.partyId}/links/admin`, { cookie: p.gm });
    expect([400, 404, 405]).toContain(r.status);
  });
});

// ================================================================ AC5
describe('F3-AC5 cookies', () => {
  test("F3-AC5 a cookie for another party is refused (401), even under that party's cookie name", async () => {
    const a = await createParty();
    const b = await createParty();
    const swapped = `__Host-dcc-${b.partyId}=${cookieValue(a.gm)}`;
    expect((await api('GET', `/api/parties/${b.partyId}/me`, { cookie: swapped })).status).toBe(401);
    expect((await api('GET', `/api/parties/${b.partyId}/me`, { cookie: a.gm })).status).toBe(401);
    expect((await upgrade(b.partyId, swapped)).status).toBe(401);
  });

  test('F3-AC5 a tampered cookie or unknown role is refused (401)', async () => {
    const p = await createParty();
    const [v, r, seat, epoch, sig] = cookieValue(p.gm).split('.');
    const name = `__Host-dcc-${p.partyId}`;
    for (const value of [
      [v, r, seat, epoch, sig.slice(0, 10) + (sig[10] === 'A' ? 'B' : 'A') + sig.slice(11)],
      [v, 'p', seat, epoch, sig],
      [v, 'x', seat, epoch, sig],
      [v, r, seat, String(Number(epoch) + 1), sig],
      ['nonsense'],
    ]) {
      const cookie = `${name}=${value.join('.')}`;
      expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie })).status, value.join('.')).toBe(401);
    }
  });

  test('F3-AC5 a cookie is still valid 7 days later if its link was not reset (clock injected)', async () => {
    const p = await createParty();
    const player = await join(p);
    const later = Date.now() + 7 * 24 * 3600 * 1000 + 60000;
    const handler = createHandler({ now: () => later });
    for (const [cookie, role] of [
      [p.gm, ROLE.gm],
      [player, ROLE.player],
    ]) {
      const ctx = createExecutionContext();
      const res = await handler(
        new Request(`${ORIGIN}/api/parties/${p.partyId}/me`, { headers: { Cookie: cookie } }),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(200);
      expect((await res.json()).role).toBe(role);
    }
  });

  test("F3-AC5 /me: 401 without a valid session for that party (no cookie, or another party's)", async () => {
    const p = await createParty();
    expect((await api('GET', `/api/parties/${p.partyId}/me`)).status).toBe(401);
    expect((await api('GET', `/api/parties/${unknownId()}/me`, { cookie: p.gm })).status).toBe(401);
  });
});

// ================================================================ AC15, AC16
describe('F3-AC15 delete', () => {
  test('F3-AC15 GM DELETE removes all storage, closes every socket 4004 and clears the cookie', async () => {
    const p = await createParty();
    const player = await join(p);
    const { c: gc } = await connect(p.partyId, p.gm);
    const { c: pc } = await connect(p.partyId, player);
    const r = await api('DELETE', `/api/parties/${p.partyId}`, { cookie: p.gm });
    expect([200, 204]).toContain(r.status);
    const cleared = r.setCookies.find((x) => x.name === `__Host-dcc-${p.partyId}`);
    expect(cleared, 'the cookie is cleared').toBeTruthy();
    expect(cleared.value).toBe('');
    expect(cleared.attrs.path).toBe('/');
    expect(cleared.attrs.secure).toBe(true);
    expect(await gc.closedCode()).toBe(4004);
    expect(await pc.closedCode()).toBe(4004);
    for (const t of ['meta', 'crawlers', 'logs', 'undo', 'seats', 'ops'])
      expect(await rowCount(p.partyId, t), t).toBe(0);
  });

  test('F3-AC15 after a delete, /me and the old links give 404', async () => {
    const p = await createParty();
    const player = await join(p);
    expect([200, 204]).toContain((await api('DELETE', `/api/parties/${p.partyId}`, { cookie: p.gm })).status);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status).toBe(404);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: player })).status).toBe(404);
    const g = await exchange(p.partyId, 'gm', p.gmSecret);
    expect(g.status).toBe(404);
    expect(g.setCookies).toEqual([]);
    expect((await exchange(p.partyId, 'join', p.inviteSecret)).status).toBe(404);
    expect([401, 404]).toContain((await upgrade(p.partyId, p.gm)).status);
    expect(await rowCount(p.partyId, 'meta'), 'the lookups wrote nothing').toBe(0);
  });

  test('F3-AC15 a player cannot delete the party (403); nothing changes', async () => {
    const p = await createParty();
    const player = await join(p);
    expect((await api('DELETE', `/api/parties/${p.partyId}`, { cookie: player })).status).toBe(403);
    expect((await api('DELETE', `/api/parties/${p.partyId}`)).status).toBe(401);
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status).toBe(200);
  });

  test('F3-AC16 there is no public admin route: none of these deletes a party', async () => {
    const p = await createParty();
    for (const [method, path] of [
      ['DELETE', `/api/admin/parties/${p.partyId}`],
      ['POST', `/api/admin/parties/${p.partyId}/delete`],
      ['POST', `/api/admin/delete`],
      ['DELETE', `/admin/parties/${p.partyId}`],
      ['POST', `/api/parties/${p.partyId}/delete`],
      ['DELETE', `/api/parties/${p.partyId}/admin`],
    ]) {
      const r = await api(method, path, { body: JSON.stringify({ partyId: p.partyId }) });
      expect(r.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
    }
    expect((await api('GET', `/api/parties/${p.partyId}/me`, { cookie: p.gm })).status).toBe(200);
  });
});
