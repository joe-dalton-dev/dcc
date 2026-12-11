// SPEC "H coverage and tests": src/worker/accounts.js (Vitest with a local D1) and src/worker/table.js at 95% in the
// Workers runtime. Written by the lead while integrating Phase 3 wave 1 (11 Dec), from the spec's "Interfaces" and
// "Table API", to cover in the runtime what tests/unit/h1-accounts.test.mjs and tests/unit/h1-table.test.mjs check
// under Node. Runs in the `h1` project (SITE=table, APP=table, a local D1 with migrations/ applied, PARTY).
// Every test name starts with the AC id it checks. Run: npx vitest run --project h1 (after node build.mjs)
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import worker from '../entry.mjs';
import { ORIGIN_OF, env, genKey, req, stubCerts, token } from '../access.mjs';
import {
  MAX_OWNED_PARTIES,
  addMember,
  audit,
  createParty,
  deleteParty,
  identity,
  isGm,
  ownedCount,
  partiesOf,
  removeMember,
  roleIn,
  sqlTime,
  touchUser,
} from '../../../src/worker/accounts.js';
import { tableApp } from '../../../src/worker/table.js';

const AUD = 'e5561b155be14e542934c6de159821740365bd762f4ca140c6fca54c7a3808df';
const ORIGIN = ORIGIN_OF.table;
const GM = 'gm@example.test';
const HOUR = 3600 * 1000;
let KEY;
let n = 0;
const fresh = (tag = 'c') => `${tag}${++n}-cov@example.test`;
const hex = (k) => k.toString(16).padStart(64, '0');
let idSeq = 0x5000;
const newId = () => hex(++idSeq);

beforeAll(async () => {
  KEY = await genKey('kid-h1-cov');
  stubCerts([KEY]);
});
afterAll(() => vi.restoreAllMocks());

const q = async (sql, ...args) =>
  (
    await env.DB.prepare(sql)
      .bind(...args)
      .all()
  ).results;

/** A request through the real Worker, signed in as `email`; `headers` exactly as given (no defaults). */
async function call(method, path, { email = GM, headers = {}, body } = {}) {
  const jwt = await token(KEY, AUD, { email });
  const r = await req('table', method, path, { jwt, headers, body });
  let json = null;
  try {
    json = r.text ? JSON.parse(r.text) : null;
  } catch {}
  return { ...r, json };
}
const JSON_POST = { Origin: ORIGIN, 'Content-Type': 'application/json' };

// ================================================================ accounts.js in the runtime, on the real D1
describe('H1 accounts.js on a local D1', () => {
  test('H1-AC3 identity() and H1-AC5 isGm() in the runtime', () => {
    expect(identity(' A@Example.TEST ')).toEqual({ ok: true, email: 'a@example.test' });
    for (const bad of [undefined, 7, '', '   ', 'a@', '@b', 'a@b@c', 'a b@c', `${'a'.repeat(250)}@b.cc`]) {
      expect(identity(bad).ok, String(bad)).toBe(false);
    }
    expect(isGm(' GM@example.test', { GM_EMAILS: 'x@example.test, gm@EXAMPLE.test ' })).toBe(true);
    expect(isGm('gm@example.test', { GM_EMAILS: 'gm2@example.test' })).toBe(false);
    expect(isGm('gm@example.test', {})).toBe(false);
    expect(isGm('gm@example.test', undefined)).toBe(false);
    expect(isGm('not an email', { GM_EMAILS: 'not an email' })).toBe(false);
  });

  test('H1-AC4 touchUser(): writes once an hour per email on an isolate, again after the hour or a clock step back', async () => {
    const email = fresh('touch');
    const t0 = Date.UTC(2031, 0, 1, 12);
    expect(await touchUser(env.DB, email, t0)).toBe(true);
    expect(await touchUser(env.DB, email, t0 + HOUR - 1)).toBe(false);
    expect(await touchUser(env.DB, email, t0 + HOUR)).toBe(true);
    expect(await touchUser(env.DB, email, t0)).toBe(true); // the clock went back: write again
    const rows = await q('SELECT last_seen_at FROM users WHERE email = ?', email);
    expect(rows).toEqual([{ last_seen_at: sqlTime(t0) }]);
  });

  test('H1-AC4 touchUser(): the per-isolate memory is bounded (1000 emails), and only costs a write when cleared', async () => {
    const t = Date.UTC(2031, 0, 2, 12);
    const first = fresh('bound');
    expect(await touchUser(env.DB, first, t)).toBe(true);
    const stmts = [];
    for (let i = 0; i < 1000; i++) stmts.push(fresh('bulk'));
    for (const e of stmts) await touchUser(env.DB, e, t);
    expect(await touchUser(env.DB, first, t + 1)).toBe(true); // forgotten after the bound: written again
  }, 120000);

  test('H2 createParty(), roleIn(), partiesOf(), ownedCount() and the owned-party limit', async () => {
    const owner = fresh('owner');
    const t = Date.UTC(2031, 0, 3, 12);
    const ids = [];
    for (let i = 0; i < MAX_OWNED_PARTIES; i++) {
      const id = newId();
      ids.push(id);
      expect(await createParty(env.DB, { id, name: `P${i}`, owner }, t + i * 1000)).toEqual({ ok: true });
    }
    expect(await createParty(env.DB, { id: newId(), name: 'One too many', owner }, t)).toEqual({
      ok: false,
      code: 'limit',
    });
    expect(await ownedCount(env.DB, owner)).toBe(MAX_OWNED_PARTIES);
    expect(await ownedCount(env.DB, fresh('nobody'))).toBe(0);
    expect(await roleIn(env.DB, ids[0], owner)).toBe('gm');
    expect(await roleIn(env.DB, ids[0], fresh('stranger'))).toBe(null);
    const list = await partiesOf(env.DB, owner);
    expect(list).toHaveLength(MAX_OWNED_PARTIES);
    expect(list[0]).toEqual({
      id: ids[MAX_OWNED_PARTIES - 1],
      name: `P${MAX_OWNED_PARTIES - 1}`,
      role: 'gm',
      updated: sqlTime(t + (MAX_OWNED_PARTIES - 1) * 1000),
    });
    expect(await partiesOf(env.DB, fresh('none'))).toEqual([]);
  });

  test('H2 addMember(), removeMember() and deleteParty()', async () => {
    const owner = fresh('own2');
    const id = newId();
    const t = Date.UTC(2031, 0, 5, 12);
    await createParty(env.DB, { id, name: 'Members', owner }, t);
    const p = fresh('player');
    expect(await addMember(env.DB, id, p, t)).toBe('player');
    expect(await addMember(env.DB, id, p, t, 'gm')).toBe('player'); // an existing member keeps its role
    expect(await addMember(env.DB, id, owner, t)).toBe('gm'); // the GM stays GM
    const g = fresh('second');
    expect(await addMember(env.DB, id, g, t, 'gm')).toBe('gm');
    expect(await removeMember(env.DB, id, owner)).toEqual({ ok: false, code: 'owner' });
    expect(await removeMember(env.DB, id, fresh('ghost'))).toEqual({ ok: false, code: 'not_found' });
    expect(await removeMember(env.DB, id, p)).toEqual({ ok: true });
    expect(await roleIn(env.DB, id, p)).toBe(null);
    expect(await removeMember(env.DB, newId(), p)).toEqual({ ok: false, code: 'not_found' }); // no such party
    await deleteParty(env.DB, id);
    expect(await q('SELECT * FROM parties WHERE id = ?', id)).toEqual([]);
    expect(await q('SELECT * FROM party_members WHERE party_id = ?', id)).toEqual([]);
    expect(await partiesOf(env.DB, owner)).toEqual([]);
  });

  test('H2 audit(): one row, the detail as JSON or NULL, the party and actor optional', async () => {
    const actor = fresh('audit');
    await audit(env.DB, actor, 'test.one', null, { a: 1 });
    await audit(env.DB, actor, 'test.two', undefined);
    await audit(env.DB, undefined, 'test.three', undefined, 'x');
    const rows = await q(
      "SELECT party_id, actor_email, action, detail FROM audit_log WHERE action LIKE 'test.%' ORDER BY id",
    );
    expect(rows).toEqual([
      { party_id: null, actor_email: actor, action: 'test.one', detail: '{"a":1}' },
      { party_id: null, actor_email: actor, action: 'test.two', detail: null },
      { party_id: null, actor_email: null, action: 'test.three', detail: '"x"' },
    ]);
  });
});

// ================================================================ table.js in the runtime
describe('H1 table.js routes in the runtime', () => {
  test('H1 tableApp() fails closed (500 config) without a checked email or without D1', async () => {
    const r1 = await tableApp(new Request(`${ORIGIN}/api/me`), env, { email: 'not an email', now: 0 });
    expect([r1.status, await r1.json()]).toEqual([500, { error: 'config' }]);
    const r2 = await tableApp(new Request(`${ORIGIN}/`), { ...env, DB: undefined }, { email: GM, now: 0 });
    expect([r2.status, await r2.json()]).toEqual([500, { error: 'config' }]);
  });

  test('H1-AC6 index files reached directly, and paths outside the served set, are 404', async () => {
    for (const path of [
      '/library/index.html',
      '/library/',
      '/table/',
      '/table/index.html',
      '/library/table',
      '/tracker/table', // integrator, Phase 3 + 4
      '/tracker/table.html',
      '/x.js',
    ]) {
      if (path === '/library/') continue; // the API-store page (checked in h1.test.mjs)
      expect((await call('GET', path)).status, path).toBe(404);
    }
    expect((await call('GET', '/js/dom.js')).status).toBe(200);
  });

  test('H7-AC1 a state-changing request needs Origin exactly ORIGIN; with no ORIGIN configured nothing passes', async () => {
    expect(
      (await call('POST', '/api/parties', { headers: { 'Content-Type': 'application/json' }, body: '{}' })).json,
    ).toEqual({ error: 'origin' });
    const h = new Headers({ 'Cf-Access-Jwt-Assertion': await token(KEY, AUD, { email: GM }), ...JSON_POST });
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${ORIGIN}/api/parties`, { method: 'POST', headers: h, body: '{}' }),
      { ...env, ORIGIN: undefined },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect([res.status, await res.json()]).toEqual([403, { error: 'origin' }]);
  });

  test('Table API bodies: 415 without JSON, 413 over 4 KiB, an empty POST counts as {}', async () => {
    expect((await call('POST', '/api/parties', { headers: { Origin: ORIGIN }, body: '{}' })).status).toBe(415);
    expect(
      (await call('POST', '/api/parties', { headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: '{}' }))
        .status,
    ).toBe(415);
    const big = JSON.stringify({ name: 'x'.repeat(5000) });
    expect((await call('POST', '/api/parties', { headers: JSON_POST, body: big })).json).toEqual({ error: 'too_big' });
    // An empty POST passes every check and counts as {} (H2: creation answers 201; was 501 not_ready in H1).
    const empty = await call('POST', '/api/parties', {
      email: GM,
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    });
    expect(empty.status, empty.text).toBe(201);
    expect(Object.keys(empty.json).sort()).toEqual(['inviteSecret', 'partyCode', 'partyId']);
  });

  test('Table API: wrong methods are 405, a bad create body 400, an unknown /api/ path 404', async () => {
    expect((await call('POST', '/api/me', { headers: JSON_POST, body: '{}' })).status).toBe(405);
    expect((await call('GET', '/api/parties')).status).toBe(405);
    const bad = await call('POST', '/api/parties', { headers: JSON_POST, body: '{"name":"x","extra":1}' });
    expect([bad.status, bad.json.error]).toEqual([400, 'invalid']);
    expect((await call('GET', '/api/nothing')).json).toEqual({ error: 'not_found' });
  });

  test('Table API: POST /api/parties is 409 limit past 20 owned parties', async () => {
    const gm = 'second-gm@example.test';
    await q('DELETE FROM party_members WHERE email = ?', gm);
    await q('DELETE FROM parties WHERE owner_email = ?', gm);
    for (let i = 0; i < MAX_OWNED_PARTIES; i++) {
      await createParty(env.DB, { id: newId(), name: `L${i}`, owner: gm }, Date.UTC(2031, 0, 6));
    }
    const r = await call('POST', '/api/parties', { email: gm, headers: JSON_POST, body: '{"name":"More"}' });
    expect([r.status, r.json]).toEqual([409, { error: 'limit' }]);
  });

  test('H1-AC7 a member of a party D1 names, whose id this namespace never issued, gets 404', async () => {
    const id = newId(); // well-shaped, but not an id from env.PARTY
    await createParty(env.DB, { id, name: 'Forged', owner: GM }, Date.UTC(2031, 0, 7));
    const r = await call('GET', `/api/parties/${id}/me`);
    expect([r.status, r.json]).toEqual([404, { error: 'not_found' }]);
    const s = await call('POST', `/api/parties/${id}/session`, {
      email: fresh('joiner'),
      headers: JSON_POST,
      body: JSON.stringify({ kind: 'join', secret: 'AAAAAAAAAAAAAAAAAAAAAA' }),
    });
    expect(s.status).toBe(404);
  });

  test('H1-AC7 a table party (made by POST /api/parties, H2) is opened by the table app: /me 200, a wrong invite 403', async () => {
    // Was "501 not_ready until H2" in H1 (a hand-made object with an `app` meta row); H2 makes real table parties.
    const made = await call('POST', '/api/parties', { email: GM, headers: JSON_POST, body: '{}' });
    expect(made.status, made.text).toBe(201);
    const id = made.json.partyId;
    const r = await call('GET', `/api/parties/${id}/me`);
    expect(r.status, r.text).toBe(200);
    expect(r.json.role).toBe('gm');
    // A known party on the open route (the invite exchange) reaches the object's check.
    const s = await call('POST', `/api/parties/${id}/session`, {
      email: fresh('joiner'),
      headers: JSON_POST,
      body: JSON.stringify({ kind: 'join', secret: 'AAAAAAAAAAAAAAAAAAAAAA' }),
    });
    expect(s.status).toBe(403);
  });
});
