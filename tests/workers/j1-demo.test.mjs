// SPEC J1 (join with a short party code) on the demo (project `demo`: SITE=demo, APP=demo, Codes DO binding CODES from
// the test config). The shared checks are in ./j1-shared.mjs; this file adds the demo's own: the player cookie and the
// unlimited use of the invite link beside the code. Readings JR1..JR5 are in j1-shared.mjs; also:
//   JD1 The limited client is `CF-Connecting-IP` (J1 Decisions: demo per CF-Connecting-IP).
//   JD2 The player cookie is `__Host-dcc-<partyId>` as the invite exchange sets it (F3-AC2); the join with a code sets
//       the same cookie and /me with it answers role "player".
// Run: node build.mjs && npx vitest run --project demo tests/workers/j1-demo.test.mjs
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, cookieFrom, createParty, env, exchange, join, nextAddress, ORIGIN } from './helpers.mjs';
import { CODE_RE, body, codeSuite, unknownCode } from './j1-shared.mjs';

const ip = (c) => ({ 'CF-Connecting-IP': c });

const A = {
  app: 'demo',
  async newParty() {
    const p = await createParty();
    expect(p.r.json.partyCode, 'create returns partyCode (J1-AC1)').toMatch(CODE_RE);
    return { ...p, partyCode: p.r.json.partyCode };
  },
  player: (p) => join(p),
  stranger: async () => null,
  getCode: (p, cookie) => api('GET', `/api/parties/${p.partyId}/code`, { cookie }),
  reset: (p, cookie, o = {}) =>
    api('POST', `/api/parties/${p.partyId}/code/reset`, {
      cookie,
      origin: o.origin === undefined ? ORIGIN : o.origin,
      body: '{}',
    }),
  client: () => nextAddress(),
  join(b, client, o = {}) {
    const method = o.method || 'POST';
    return api(method, o.path || '/api/join', {
      headers: ip(client),
      origin: o.origin === undefined ? ORIGIN : o.origin,
      contentType: o.contentType === undefined ? 'application/json' : o.contentType,
      body: method === 'GET' ? undefined : b,
    });
  },
  remove: (p, cookie) => api('DELETE', `/api/parties/${p.partyId}`, { cookie }),
  async assertJoined(p, c, j) {
    const cookie = cookieFrom(j, p.partyId);
    expect(cookie, 'the join sets the party cookie (JD2)').toBeTruthy();
    const me = await api('GET', `/api/parties/${p.partyId}/me`, { cookie });
    expect(me.status, me.text).toBe(200);
    expect(me.json.role).toBe('player');
  },
  async assertNoSeat(p, c, j) {
    expect(cookieFrom(j, p.partyId), 'a refused join sets no cookie').toBeNull();
    expect(j.setCookies).toEqual([]);
  },
  async inviteStillWorks(p, c) {
    const r = await exchange(p.partyId, 'join', p.inviteSecret, { headers: ip(c) });
    expect(r.status, r.text).toBe(200);
  },
};

afterEach(() => vi.restoreAllMocks());

test('J1 the demo project binds the Codes Durable Object (CODES) and has no D1', () => {
  expect(env.APP).toBe('demo');
  expect(env.CODES, 'the test config binds CODES').toBeDefined();
  expect(env.DB).toBeUndefined();
});

codeSuite({ A, describe, test, vi, afterEach });

describe('J1-AC4 the demo exchange', () => {
  test('J1-AC4 a code join sets the player cookie for that party only, and the cookie does not carry the code', async () => {
    const p = await A.newParty();
    const j = await A.join(body(p.partyCode), A.client());
    expect(j.status).toBe(200);
    expect(j.json).toEqual({ partyId: p.partyId, role: 'player' });
    expect(j.setCookies.map((c) => c.name)).toEqual([`__Host-dcc-${p.partyId}`]);
    const raw = j.res.headers.getSetCookie().join(';').toUpperCase();
    expect(raw).not.toContain(p.partyCode.replace('-', ''));
    expect(j.text.toUpperCase()).not.toContain(p.partyCode.replace('-', ''));
  });

  test('J1-AC4 a player who joined by code is a player, not a GM: the GM-only code routes refuse that cookie', async () => {
    const p = await A.newParty();
    const j = await A.join(body(p.partyCode), A.client());
    const cookie = cookieFrom(j, p.partyId);
    expect([401, 403, 404]).toContain((await A.getCode(p, cookie)).status);
    expect([401, 403, 404]).toContain((await A.reset(p, cookie)).status);
    expect((await A.getCode(p, p.gm)).json).toEqual({ partyCode: p.partyCode });
  });

  test('J1-AC4 the invite link is unchanged by the code: it still trades for a cookie after a code reset', async () => {
    const p = await A.newParty();
    expect((await A.reset(p, p.gm)).status).toBe(200);
    const r = await exchange(p.partyId, 'join', p.inviteSecret);
    expect(r.status).toBe(200);
  });

  test('J1-AC4 the party code is not the invite secret or GM secret: neither joins by code', async () => {
    const p = await A.newParty();
    for (const s of [p.inviteSecret, p.gmSecret]) {
      const j = await A.join(body(s.slice(0, 8)), A.client());
      expect(j.status).toBe(404);
    }
  });
});

describe('J1-AC2 lazy code (demo)', () => {
  test('J1-AC2 two reads of the code agree (it is stored, not made per request)', async () => {
    const p = await A.newParty();
    const a = (await A.getCode(p, p.gm)).json.partyCode;
    const b = (await A.getCode(p, p.gm)).json.partyCode;
    expect([a, b]).toEqual([p.partyCode, p.partyCode]);
    expect(a).toMatch(CODE_RE);
  });
});

describe('J1-AC6 audit and logs (demo)', () => {
  test('J1-AC6 the join response, headers and the GM route answers carry the code only where the spec says', async () => {
    const p = await A.newParty();
    const j = await A.join(body(unknownCode()), A.client());
    expect(JSON.stringify([...j.res.headers])).not.toContain(p.partyCode);
    const g = await A.getCode(p, p.gm);
    expect(g.res.headers.get('Cache-Control')).toMatch(/no-store/);
  });
});
