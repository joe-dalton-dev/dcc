// Shared helpers and readings for the `h2` Vitest project (SPEC H2, table parties; plus the H2 parts of H4-AC7 and
// H7). The project runs the real Worker (tests/workers/entry.mjs) with SITE=table, APP=table, PARTY (class Party), a
// local D1 `DB` with the repository's migrations (../h1/apply-migrations.mjs) and a GM_EMAILS list in the test config
// only (tests/workers/h2/wrangler.test.json). Requests go through SELF with a test Access token (../access.mjs); the
// table E1 headers are checked on every response by req(). Nothing here reads the implementation.
//
// Test writer's readings, where SPEC H leaves a shape open (listed in the H2 test report):
//   R1  POST /api/parties answers 201 with exactly { partyId, inviteSecret } and sets no cookie (no GM link on the
//       table). partyId is 64 lowercase hex characters (the object's id), inviteSecret 16 bytes base64url (22 chars).
//   R2  GET /api/parties/<id>/members answers 200 with a JSON array of exactly { email, role, crawlers } rows;
//       `crawlers` is an array naming that member's crawlers, by id (a row may carry { id, name } objects or names;
//       holds() accepts an id, { id } or the crawler's name).
//   R3  Member add answers 200 or 201, remove 200 or 204 (both with a JSON or empty body). Refusals: a bad email 400
//       `invalid`; removing the owner a 4xx (400, 403 or 409) with an error code and nothing changed; removing a
//       non-member 404; a full party 409 (`limit` or `full`); the hourly limit 429 `rate`. Add and remove bodies are
//       { email } (parseMemberBody), DELETE included.
//   R4  POST /api/parties/<id>/links/invite answers 200 { secret } as on the demo (F "HTTP routes").
//   R5  Op `assign` is a crawler op frame: { opId, type: 'assign', cid, base, email }; acked like any op; refusals are
//       `rejected` frames with the code.
//   R6  On the table a GM's snapshot and events give each crawler `player` (a member email or ''); a player's frames
//       hold no other member's email anywhere (its own may appear).
//   R7  "writes an audit_log row": at least one new audit_log row with party_id = the party and actor_email = the
//       email that acted (the joiner for an invite exchange, the GM for add and remove); action names are free. No
//       audit detail holds a secret.
//   R8  /api/parties/<id>/me answers exactly { role, crawlerId, name }; crawlerId is the caller's crawler (assigned,
//       claimed or imported) or null.
//   R9  Socket expiry (AC8): the Worker passes the verified token's `exp` (seconds); the object closes the socket
//       with 4001 when its scheduler runs at or after that time. Time is injected by faking `Date`
//       (vi.useFakeTimers({ toFake: ['Date'] })) and the scheduler is run with runDurableObjectAlarm.
//   R10 D1 mirror (AC9): party_state.version equals the party's version and party_state.state is JSON holding the
//       snapshot (its text names every crawler id); each new log entry is a roll_log row with crawler_id NULL and
//       the crawler id inside `entry`. "Within 5 s" is checked on the real clock (no faked Date in that file).
//   R11 "no object is called": in a direct call to the Worker with a wrapped PARTY namespace, no method is called
//       on any stub the namespace hands out (getting a stub or parsing an id is not a call). "before any D1 call":
//       no method is called on a wrapped DB.
//   R12 DELETE /api/parties/<id> answers 200 or 204; its sockets close 4004 (F3-AC15).
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { expect } from 'vitest';
import worker from '../entry.mjs';
import { ORIGIN_OF, bodyText, env, genKey, req, stubCerts, token } from '../access.mjs';
import { assertE1 } from '../../support/worker-fixtures.mjs';
import { Client } from '../helpers.mjs';
import { newOpId } from '../../support/f3-readings.mjs';

export { env };
export const AUD = 'e5561b155be14e542934c6de159821740365bd762f4ca140c6fca54c7a3808df';
export const ORIGIN = ORIGIN_OF.table;
// U1-AC4: the old table name, refused as an Origin on the table
export const OLD_ORIGIN = 'https://dm.dcc.joedalton.us';
export const ID_RE = /^[0-9a-f]{64}$/;
export const SECRET_RE = /^[A-Za-z0-9_-]{22}$/;
export const GM = 'gm@example.test';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let KEY = null;
/** One Access key per test file (the Worker keeps the key set per isolate). Call in beforeAll. */
export async function useAccess(kid) {
  KEY = await genKey(kid);
  stubCerts([KEY]);
}
export const jwtFor = (email, over = {}) => token(KEY, AUD, { email, ...over });

let n = 0;
/** A fresh player email, unique in the run. */
export const fresh = (tag = 'p') => `${tag}${++n}-h2@example.test`;

/** A request as the browser sends it, signed in as `email` (or with `jwt`); JSON and Origin on non-GET. */
export async function call(method, path, { email, jwt, headers = {}, body, origin = ORIGIN } = {}) {
  const h = { ...headers };
  if (method !== 'GET' && method !== 'HEAD') {
    if (origin && !h.Origin) h.Origin = origin;
    if (!h['Content-Type']) h['Content-Type'] = 'application/json';
  }
  const tok = jwt !== undefined ? jwt : email !== undefined ? await jwtFor(email) : undefined;
  const r = await req('table', method, path, { jwt: tok, headers: h, body });
  let json = null;
  try {
    json = r.text ? JSON.parse(r.text) : null;
  } catch {}
  return { ...r, json };
}

/** The Worker's default export with this project's bindings changed by `over`; waits for ctx.waitUntil. */
export async function direct(method, path, { email = GM, jwt, headers = {}, body, over = {} } = {}) {
  const h = new Headers(headers);
  h.set('Cf-Access-Jwt-Assertion', jwt !== undefined ? jwt : await jwtFor(email));
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${ORIGIN}${path}`, { method, headers: h, body }),
    { ...env, ...over },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  if (res.status !== 101) assertE1(res, 'table', `${method} ${path}`);
  const text = await bodyText(res, method);
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { res, status: res.status, text, json };
}

/** R11: env.DB and env.PARTY wrapped so every method call is counted. */
export function counted() {
  const seen = { db: [], party: [] };
  const wrap = (target, log, label) =>
    new Proxy(target, {
      get(t, k) {
        const v = t[k];
        if (typeof v !== 'function') return v;
        return (...a) => {
          log.push(`${label}.${String(k)}`);
          return v.apply(t, a);
        };
      },
    });
  const DB = wrap(env.DB, seen.db, 'DB');
  const PARTY = new Proxy(env.PARTY, {
    get(t, k) {
      const v = t[k];
      if (typeof v !== 'function') return v;
      if (k === 'get' || k === 'getByName') return (...a) => wrap(v.apply(t, a), seen.party, 'stub');
      return (...a) => v.apply(t, a);
    },
  });
  return { seen, over: { DB, PARTY } };
}

/** Rows from the local D1. */
export const q = async (sql, ...args) =>
  (
    await env.DB.prepare(sql)
      .bind(...args)
      .all()
  ).results;

/** Polls fn until it returns a truthy value (D1 writes may land in ctx.waitUntil after the response). */
export async function eventually(fn, what, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

// ---------------------------------------------------------------- the Table API
/** POST /api/parties as a GM-list email (R1). */
export async function newParty(gm = GM, body = '{}') {
  const r = await call('POST', '/api/parties', { email: gm, body });
  expect(r.status, `create party: ${r.status} ${r.text}`).toBe(201);
  expect(r.json && r.json.partyId).toMatch(ID_RE);
  return { partyId: r.json.partyId, invite: r.json.inviteSecret, gm, r };
}
export const me = (email) => call('GET', '/api/me', { email });
export const partyMe = (partyId, email) => call('GET', `/api/parties/${partyId}/me`, { email });
export const exchange = (partyId, email, secret, kind = 'join') =>
  call('POST', `/api/parties/${partyId}/session`, { email, body: JSON.stringify({ kind, secret }) });
export const members = (partyId, email = GM) => call('GET', `/api/parties/${partyId}/members`, { email });
export const addMember = (partyId, gm, email) =>
  call('POST', `/api/parties/${partyId}/members`, { email: gm, body: JSON.stringify({ email }) });
export const removeMember = (partyId, gm, email) =>
  call('DELETE', `/api/parties/${partyId}/members`, { email: gm, body: JSON.stringify({ email }) });
export const resetInvite = (partyId, gm) => call('POST', `/api/parties/${partyId}/links/invite`, { email: gm });
export const deleteParty = (partyId, gm) => call('DELETE', `/api/parties/${partyId}`, { email: gm });

/** Adds `email` as a player through the API and checks the answer (R3). */
export async function added(partyId, gm, email) {
  const r = await addMember(partyId, gm, email);
  expect([200, 201], `add ${email}: ${r.status} ${r.text}`).toContain(r.status);
  return r;
}
/** The member list (R2), as { email: row }. */
export async function memberMap(partyId, gm = GM) {
  const r = await members(partyId, gm);
  expect(r.status, `members: ${r.text}`).toBe(200);
  expect(Array.isArray(r.json), 'the member list is an array').toBe(true);
  return Object.fromEntries(r.json.map((row) => [row.email, row]));
}
/** R2: whether a member row's `crawlers` names the crawler (by id, { id } or name). */
export const holds = (row, cid, name) =>
  !!row &&
  Array.isArray(row.crawlers) &&
  row.crawlers.some((x) => x === cid || (x && x.id === cid) || (name && (x === name || (x && x.name === name))));

// ---------------------------------------------------------------- the WebSocket
/** Upgrade to the party's socket as `email`; on 101 a Client (../helpers.mjs). */
export async function upgrade(partyId, email, { jwt, headers = {} } = {}) {
  const r = await call('GET', `/api/parties/${partyId}/ws`, {
    email,
    jwt,
    headers: { Upgrade: 'websocket', Connection: 'Upgrade', Origin: ORIGIN, ...headers },
  });
  return { ...r, client: r.status === 101 && r.res.webSocket ? new Client(r.res.webSocket) : null };
}
/** Connect and wait for the first snapshot. */
export async function connect(partyId, email, opts) {
  const u = await upgrade(partyId, email, opts);
  expect(u.status, `upgrade as ${email}: ${u.status} ${u.text}`).toBe(101);
  const snap = await u.client.next('snapshot', 'the snapshot sent on connect');
  return { c: u.client, snap };
}
export const byName = (snap, prefix) => snap.crawlers.find((x) => x.rec.identity.name.startsWith(prefix));
export const entryOf = (snap, cid) => snap.crawlers.find((x) => x.rec.id === cid);

/** A crawler op (cid and base from the snapshot), any type, `assign` included (R5). */
export function cop(snap, type, cid, fields = {}) {
  const e = entryOf(snap, cid);
  return { opId: newOpId(type.slice(0, 6)), type, cid, base: e ? e.ver : 0, ...fields };
}
export const pop = (type, fields = {}) => ({ opId: newOpId(type.slice(0, 6)), type, ...fields });
export const assign = (snap, cid, email) => cop(snap, 'assign', cid, { email });

/** A GM socket on a new party, with the sample crawlers' ids. */
export async function gmTable(gm = GM) {
  const p = await newParty(gm);
  const { c, snap } = await connect(p.partyId, gm);
  const ids = Object.fromEntries(['Dana', 'Marcus', 'Sam'].map((nm) => [nm, byName(snap, nm)?.rec.id]));
  return { ...p, c, snap, ids };
}

/** Every key of every object in a JSON-like value (for "carries no email" checks on frames). */
export const frameText = (frames) => JSON.stringify(frames);
