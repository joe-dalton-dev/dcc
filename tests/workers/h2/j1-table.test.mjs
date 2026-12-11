// SPEC J1 (join with a short party code) on the table (project `h2`: SITE=table, APP=table, behind Access, PARTY, CODES
// and a local D1). The shared checks are in ../j1-shared.mjs; this file adds the table's: the signed-in email becomes a
// member (an existing GM stays GM), the `join_code` audit row, Access on /api/join, and the per-email limit.
// Readings JR1..JR5 are in ../j1-shared.mjs and R1..R12 in ./h2.mjs; also:
//   JT1 The limited client is the Access email (J1 Decisions: table per Access email), trimmed and lower-cased as H2.
//   JT2 The audit row for a code join has party_id = the party, actor_email = the joiner and action `join_code`
//       (J1-AC4, AC6). No audit row for the party holds a code in any form (J1-AC6).
//   JT3 The table sets no party cookie on a code join (H2-AC4).
//   JT4 Each party is created by one of 12 GM emails in rotation (gm-code-0..11), because a GM may own at most 20 parties.
// Run: node build.mjs && npx vitest run --project h2 tests/workers/h2/j1-table.test.mjs
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { req } from '../access.mjs';
import { ORIGIN, call, deleteParty, exchange, fresh, jwtFor, me, newParty, partyMe, q, useAccess, env } from './h2.mjs';
import { CODE_RE, body, captureConsole, codeSuite, compact, restoreConsole, unknownCode } from '../j1-shared.mjs';

let n = 0;
beforeAll(() => useAccess('kid-j1-table'));
afterAll(() => vi.restoreAllMocks());
afterEach(() => restoreConsole());

const A = {
  app: 'table',
  async newParty() {
    const gm = `gm-code-${n++ % 12}@example.test`;
    const p = await newParty(gm);
    expect(p.r.json.partyCode, 'create returns partyCode (J1-AC1)').toMatch(CODE_RE);
    return { ...p, partyCode: p.r.json.partyCode, inviteSecret: p.invite };
  },
  async player(p) {
    const who = fresh('jp');
    expect((await exchange(p.partyId, who, p.invite)).status).toBe(200);
    return who;
  },
  stranger: async () => fresh('js'),
  getCode: (p, email) => call('GET', `/api/parties/${p.partyId}/code`, { email }),
  reset: (p, email, o = {}) =>
    call('POST', `/api/parties/${p.partyId}/code/reset`, {
      email,
      origin: o.origin === undefined ? ORIGIN : o.origin,
      body: '{}',
    }),
  client: () => fresh('jc'),
  async join(b, email, o = {}) {
    const method = o.method || 'POST';
    const headers = {};
    if (method !== 'GET') {
      const origin = o.origin === undefined ? ORIGIN : o.origin;
      if (origin !== null) headers.Origin = origin;
      const ct = o.contentType === undefined ? 'application/json' : o.contentType;
      if (ct !== null) headers['Content-Type'] = ct;
    }
    const r = await req('table', method, o.path || '/api/join', {
      jwt: await jwtFor(email),
      headers,
      body: method === 'GET' ? undefined : b,
    });
    let json = null;
    try {
      json = r.text ? JSON.parse(r.text) : null;
    } catch {}
    return { ...r, json };
  },
  remove: (p, gm) => deleteParty(p.partyId, gm),
  async assertJoined(p, c, j) {
    expect(j.res.headers.get('Set-Cookie'), 'no party cookie on the table (JT3)').toBeNull();
    expect(await q('SELECT role FROM party_members WHERE party_id = ? AND email = ?', p.partyId, c)).toEqual([
      { role: 'player' },
    ]);
    expect((await partyMe(p.partyId, c)).json).toMatchObject({ role: 'player' });
    expect((await me(c)).json.parties.map((x) => x.id)).toContain(p.partyId);
  },
  async assertNoSeat(p, c) {
    expect(await q('SELECT role FROM party_members WHERE party_id = ? AND email = ?', p.partyId, c)).toEqual([]);
  },
  async inviteStillWorks(p, c) {
    const r = await exchange(p.partyId, c, p.invite);
    expect(r.status, r.text).toBe(200);
  },
};

test('J1 the h2 project binds the Codes Durable Object (CODES) beside PARTY and DB', () => {
  expect(env.APP).toBe('table');
  expect(env.CODES, 'the test config binds CODES').toBeDefined();
});

codeSuite({ A, describe, test, vi, afterEach });

describe('J1-AC4 table membership and audit', () => {
  test('J1-AC4 JT2 a code join writes party_members (player) and one audit_log row `join_code` by the joiner', async () => {
    const p = await A.newParty();
    const who = fresh('aud');
    const j = await A.join(body(p.partyCode), who);
    expect([j.status, j.json]).toEqual([200, { partyId: p.partyId, role: 'player' }]);
    const rows = await q('SELECT action, detail FROM audit_log WHERE party_id = ? AND actor_email = ?', p.partyId, who);
    expect(rows.map((r) => r.action)).toEqual(['join_code']);
  });

  test('J1-AC4 an email is trimmed and lower-cased (JT1), as for the invite link', async () => {
    const p = await A.newParty();
    const who = fresh('Case');
    const j = await A.join(body(p.partyCode), ` ${who.toUpperCase()} `);
    expect(j.status, j.text).toBe(200);
    expect(await q('SELECT email FROM party_members WHERE party_id = ? AND role = ?', p.partyId, 'player')).toEqual([
      { email: who.toLowerCase() },
    ]);
  });

  test('J1-AC4 a GM who joins by the code stays GM: { role: "gm" } and no player row', async () => {
    const p = await A.newParty();
    const j = await A.join(body(p.partyCode), p.gm);
    expect([j.status, j.json]).toEqual([200, { partyId: p.partyId, role: 'gm' }]);
    expect(await q('SELECT email, role FROM party_members WHERE party_id = ?', p.partyId)).toEqual([
      { email: p.gm, role: 'gm' },
    ]);
  });

  test('J1-AC4 a player who joins twice stays one player row', async () => {
    const p = await A.newParty();
    const who = fresh('twice');
    for (let i = 0; i < 2; i++) expect((await A.join(body(p.partyCode), who)).json.role).toBe('player');
    expect(await q('SELECT COUNT(*) AS c FROM party_members WHERE party_id = ? AND email = ?', p.partyId, who)).toEqual(
      [{ c: 1 }],
    );
  });

  test('J1-AC4 a reset code adds nobody: a joiner with the old code has no row', async () => {
    const p = await A.newParty();
    await A.reset(p, p.gm);
    const who = fresh('old');
    expect((await A.join(body(p.partyCode), who)).status).toBe(404);
    expect(await q('SELECT 1 FROM party_members WHERE party_id = ? AND email = ?', p.partyId, who)).toEqual([]);
    expect(await q('SELECT 1 FROM audit_log WHERE party_id = ? AND actor_email = ?', p.partyId, who)).toEqual([]);
  });
});

describe('J1-AC4 Access on the table', () => {
  test('J1-AC4 /api/join without an Access token is refused (401 or 403) and nothing joins', async () => {
    const p = await A.newParty();
    const r = await req('table', 'POST', '/api/join', {
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: body(p.partyCode),
    });
    expect([401, 403]).toContain(r.status);
    expect(r.text).not.toContain(p.partyId);
  });

  test('J1-AC4 a bad token is refused the same way', async () => {
    const p = await A.newParty();
    const r = await req('table', 'POST', '/api/join', {
      jwt: 'not.a.jwt',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: body(p.partyCode),
    });
    expect([401, 403]).toContain(r.status);
  });

  test('J1-AC4 the limit is per Access email: ten misses by one email do not limit another', async () => {
    const p = await A.newParty();
    const a = fresh('lim');
    for (let i = 0; i < 10; i++) expect((await A.join(body(unknownCode()), a)).status).toBe(404);
    expect((await A.join(body(unknownCode()), a)).status).toBe(429);
    expect((await A.join(body(p.partyCode), a)).status).toBe(429);
    expect((await A.join(body(p.partyCode), fresh('other'))).status).toBe(200);
    // the same email in another case or with spaces is the same client (JT1)
    expect((await A.join(body(p.partyCode), ` ${a.toUpperCase()} `)).status).toBe(429);
  });
});

describe('J1-AC6 audit and logs (table)', () => {
  test('J1-AC6 JT2 no audit_log row of the party holds the code in any form, across create, read, reset, join and delete', async () => {
    const cap = captureConsole(vi);
    const p = await A.newParty();
    const codes = [p.partyCode];
    await A.getCode(p, p.gm);
    await A.join(body(p.partyCode), fresh('au1'));
    codes.push((await A.reset(p, p.gm)).json.partyCode);
    await A.join(body(codes[1]), fresh('au2'));
    await A.join(body(codes[0]), fresh('au3'));
    const audit = JSON.stringify(await q('SELECT * FROM audit_log WHERE party_id = ?', p.partyId)).toUpperCase();
    expect(audit).toContain('JOIN_CODE');
    const members = JSON.stringify(await q('SELECT * FROM party_members WHERE party_id = ?', p.partyId)).toUpperCase();
    await A.remove(p, p.gm);
    const after = JSON.stringify(await q('SELECT * FROM audit_log WHERE party_id = ?', p.partyId)).toUpperCase();
    const logs = cap.lines.join('\n').toUpperCase();
    for (const c of codes) {
      for (const form of [c, compact(c)]) {
        expect(audit, 'audit').not.toContain(form);
        expect(after, 'audit after delete').not.toContain(form);
        expect(members, 'members').not.toContain(form);
        expect(logs, 'console').not.toContain(form);
      }
    }
  });

  test('J1-AC6 the table lists no code in /api/me or the members list', async () => {
    const p = await A.newParty();
    const m = JSON.stringify([
      (await me(p.gm)).json,
      (await call('GET', `/api/parties/${p.partyId}/members`, { email: p.gm })).json,
    ]);
    expect(m.toUpperCase()).not.toContain(compact(p.partyCode));
  });
});
