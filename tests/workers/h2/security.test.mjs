// SPEC H7 on the H2 routes (table parties): H7-AC1 (Origin on every non-GET and the upgrade, refused before any D1
// or object call), H7-AC3 (strict bodies; SQL text stored as text) and H7-AC4 (nothing logged holds an email, a
// token, a secret or its hash), plus the Table API's body rules (415, 413, no CORS). Readings R1..R12 in ./h2.mjs.
// Every test name starts with the AC id it checks. Run: node build.mjs && npx vitest run --project h2
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { sha256Forms } from '../f4-review.mjs';
import { closeAll } from '../helpers.mjs';
import {
  OLD_ORIGIN,
  ORIGIN,
  addMember,
  added,
  assign,
  call,
  connect,
  counted,
  deleteParty,
  direct,
  exchange,
  fresh,
  jwtFor,
  memberMap,
  newParty,
  q,
  removeMember,
  resetInvite,
  useAccess,
} from './h2.mjs';

const GM = 'gm-sec@example.test';

beforeAll(() => useAccess('kid-h2-sec'));
afterAll(() => vi.restoreAllMocks());

/** The H2 state-changing routes and the upgrade for a party (body as the browser sends it). */
const routes = (partyId, secret) => [
  ['POST', '/api/parties', '{}'],
  ['POST', `/api/parties/${partyId}/session`, JSON.stringify({ kind: 'join', secret })],
  ['POST', `/api/parties/${partyId}/links/invite`, undefined],
  ['POST', `/api/parties/${partyId}/members`, JSON.stringify({ email: 'new-sec@example.test' })],
  ['DELETE', `/api/parties/${partyId}/members`, JSON.stringify({ email: 'new-sec@example.test' })],
  ['DELETE', `/api/parties/${partyId}`, undefined],
  ['GET', `/api/parties/${partyId}/ws`, undefined, { Upgrade: 'websocket', Connection: 'Upgrade' }],
];

describe('H7-AC1 Origin on the H2 routes', () => {
  for (const [label, origin] of [
    ['the old table origin dm.dcc.joedalton.us (U1-AC4)', OLD_ORIGIN],
    ['a foreign origin', 'https://evil.example'],
    ['no Origin', null],
    ['staging', 'https://staging.dcc.joedalton.us'],
    ['the table origin with a trailing slash', `${ORIGIN}/`],
  ]) {
    test(`H7-AC1 ${label}: 403 origin on every non-GET H2 route and the upgrade, before any D1 or object call (R11)`, async () => {
      const { partyId, invite } = await newParty(GM);
      for (const [method, path, body, extra = {}] of routes(partyId, invite)) {
        const spy = counted();
        const headers = { ...extra };
        if (origin) headers.Origin = origin;
        if (method !== 'GET') headers['Content-Type'] = 'application/json';
        const r = await direct(method, path, { email: GM, headers, body, over: spy.over });
        expect([r.status, r.json], `${method} ${path}`).toEqual([403, { error: 'origin' }]);
        expect(spy.seen.db, `${method} ${path}: no D1 call`).toEqual([]);
        expect(spy.seen.party, `${method} ${path}: no object call`).toEqual([]);
      }
      // and nothing changed
      expect((await memberMap(partyId, GM))[GM].role).toBe('gm');
      expect((await call('GET', `/api/parties/${partyId}/me`, { email: GM })).status).toBe(200);
    });
  }
});

describe('H7-AC3 bodies and SQL', () => {
  test('H7-AC3 members and session bodies are strict: extra keys or wrong types 400, non-JSON 415, over 4 KiB 413', async () => {
    const { partyId, invite } = await newParty(GM);
    const path = `/api/parties/${partyId}/members`;
    for (const body of [
      JSON.stringify({ email: 'a@example.test', role: 'gm' }),
      JSON.stringify({ email: ['a@example.test'] }),
      JSON.stringify([{ email: 'a@example.test' }]),
      'not json',
      '',
    ]) {
      const r = await call('POST', path, { email: GM, body });
      expect([r.status, r.json && r.json.error], body).toEqual([400, 'invalid']);
    }
    const t = await call('POST', path, {
      email: GM,
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ email: 'a@example.test' }),
    });
    expect(t.status).toBe(415);
    const big = await call('POST', path, { email: GM, body: JSON.stringify({ email: `${'a'.repeat(5000)}@x.test` }) });
    expect(big.status).toBe(413);
    const s = await call('POST', `/api/parties/${partyId}/session`, {
      email: fresh('strict'),
      body: JSON.stringify({ kind: 'join', secret: invite, extra: 1 }),
    });
    expect(s.status).toBe(400);
    expect(Object.keys(await memberMap(partyId, GM))).toEqual([GM]);
  });

  test("H7-AC3 an email with a quote is stored as text (prepared statements): o'brien", async () => {
    const { partyId } = await newParty(GM);
    const odd = "o'brien-h2@example.test";
    await added(partyId, GM, odd);
    expect(await q('SELECT email FROM party_members WHERE party_id = ? AND email = ?', partyId, odd)).toEqual([
      { email: odd },
    ]);
    expect((await q("SELECT COUNT(*) AS c FROM sqlite_master WHERE name = 'users'"))[0].c).toBe(1);
    const r = await removeMember(partyId, GM, odd);
    expect([200, 204]).toContain(r.status);
  });

  test('H7-AC3 the assign op is strict: unknown keys or a non-string email are refused invalid', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('strictop');
    await added(partyId, GM, pl);
    const { c, snap } = await connect(partyId, GM);
    const cid = snap.crawlers[0].rec.id;
    for (const op of [
      { ...assign(snap, cid, pl), extra: 1 },
      { ...assign(snap, cid, pl), email: 7 },
      { ...assign(snap, cid, pl), email: null },
      (({ email, ...rest }) => rest)(assign(snap, cid, pl)),
    ]) {
      expect(await c.op(op), JSON.stringify(op)).toMatchObject({ type: 'rejected', code: 'invalid' });
    }
    expect((await c.resync()).version).toBe(snap.version);
    closeAll(c);
  });

  test('Table API: OPTIONS is 405 and no response carries Access-Control-* (checked by req on every call)', async () => {
    const { partyId } = await newParty(GM);
    for (const path of [`/api/parties/${partyId}/members`, `/api/parties/${partyId}/links/invite`]) {
      const r = await call('OPTIONS', path, { email: GM, headers: { Origin: ORIGIN } });
      expect(r.status, path).toBe(405);
    }
  });
});

describe('H7-AC4 nothing logged holds an email, a token, a secret or its hash', () => {
  test('H7-AC4 console capture across create, exchange, add, remove, assign, reset, the socket, expiry of a member and delete', async () => {
    const lines = [];
    const spies = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'].map((m) =>
      vi
        .spyOn(console, m)
        .mockImplementation((...a) =>
          lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
        ),
    );
    const pl = fresh('logp');
    const joiner = fresh('logj');
    const secrets = [];
    const tokens = [];
    try {
      const { partyId, invite } = await newParty(GM);
      secrets.push(invite);
      await added(partyId, GM, pl);
      await exchange(partyId, joiner, 'AAAAAAAAAAAAAAAAAAAAAA');
      await exchange(partyId, joiner, invite);
      const { c, snap } = await connect(partyId, GM);
      await c.op(assign(snap, snap.crawlers[0].rec.id, pl));
      await c.op(assign(await c.resync(), snap.crawlers[1].rec.id, 'nobody-h2@example.test'));
      const p = await connect(partyId, pl);
      await addMember(partyId, GM, 'bad email');
      await removeMember(partyId, GM, pl);
      await p.c.closedCode().catch(() => null);
      const r = await resetInvite(partyId, GM);
      if (r.json && r.json.secret) secrets.push(r.json.secret);
      tokens.push(await jwtFor(GM), await jwtFor(pl), await jwtFor(joiner));
      await call('GET', '/api/me', { jwt: tokens[0] });
      await deleteParty(partyId, GM);
      await c.closedCode().catch(() => null);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const log = lines.join('\n');
    for (const v of [GM, pl, joiner, 'nobody-h2@example.test', '@example.test']) expect(log, v).not.toContain(v);
    for (const s of secrets) {
      expect(log).not.toContain(s);
      for (const f of await sha256Forms(s)) expect(log).not.toContain(f);
    }
    for (const t of tokens) {
      expect(log).not.toContain(t);
      expect(log).not.toContain(t.split('.')[2]);
    }
  });
});
