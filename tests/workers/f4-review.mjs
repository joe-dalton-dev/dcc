// Shared helpers for the review-F4 Workers tests (tests/workers/budgets/**, tests/workers/meter/**), written from the
// "Lead decisions from review-F4" in docs/SPEC.md F4. Nothing here reads the implementation.
//
// Time: `Date` is faked (reading U3 in tests/support/f4-readings.mjs) and moved forward through each file, one UTC day
// per part, so each part starts with zero counts; tests in a file run in order and share the clock.
// Requests go through the real Worker: `call()` invokes its default export with the project's bindings (plus `over`)
// and waits for ctx.waitUntil, so a flush has landed before Usage is read.
import {
  createExecutionContext,
  createScheduledController,
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { expect, vi } from 'vitest';
import { USAGE_NAME, countOf, rowOfDay, rowOfMetric } from '../support/f4-readings.mjs';
import worker from './entry.mjs';
import { ORIGIN, connect, cop, crawlerByName, env, sleep, stubOf } from './helpers.mjs';

export const SEC = 1000;
export const DAY = (n, h = 12, m = 0, s = 0) => Date.UTC(2031, 4, n, h, m, s);

// ---------------------------------------------------------------- the clock
export const clock = { now: DAY(1) };
export const setNow = (ms) => {
  clock.now = ms;
  vi.setSystemTime(ms);
};
export const advance = (ms) => setNow(clock.now + ms);
/** A new UTC day, 61 s after its start time, so every busy flag cached the day before has expired. */
export const newDay = (n, h = 0, m = 0) => setNow(DAY(n, h, m) + 61 * SEC);
export function fakeDate() {
  vi.useFakeTimers({ toFake: ['Date'] });
  setNow(DAY(1));
}
export const realDate = () => vi.useRealTimers();

// ---------------------------------------------------------------- requests through the real Worker
/** One request to the Worker's default export with this project's bindings (plus `over`); waits for waitUntil. */
export async function call(method, path, { headers = {}, body, over = {} } = {}) {
  const h = new Headers(headers);
  if (method !== 'GET' && method !== 'HEAD') {
    if (!h.has('Origin')) h.set('Origin', ORIGIN);
    if (!h.has('Content-Type')) h.set('Content-Type', 'application/json');
  }
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${ORIGIN}${path}`, { method, headers: h, body }),
    { ...env, ...over },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const text = method === 'HEAD' || res.status === 101 ? '' : await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { res, status: res.status, text, json };
}
export const page = (path = '/', over = {}) => call('GET', path, { over });
/** POST /api/parties from one client address (CF-Connecting-IP). */
export const create = (ip, over = {}) => call('POST', '/api/parties', { headers: { 'CF-Connecting-IP': ip }, over });
/** POST /api/parties/<id>/session from one client address. */
export const exchangeFrom = (partyId, kind, secret, ip) =>
  call('POST', `/api/parties/${partyId}/session`, {
    headers: { 'CF-Connecting-IP': ip },
    body: JSON.stringify({ kind, secret }),
  });
/** The GM cookie a creation answer set, as `name=value`. */
export function gmCookie(r, partyId) {
  const all = r.res.headers.getSetCookie ? r.res.headers.getSetCookie() : [];
  const c = all.find((x) => x.startsWith(`__Host-dcc-${partyId}=`));
  return c ? c.split(';')[0] : null;
}
/** One run of the Worker's cron (`scheduled`), waiting for its waitUntil. */
export async function cron(over = {}) {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ cron: '* * * * *' }), { ...env, ...over }, ctx);
  await waitOnExecutionContext(ctx);
}

// ---------------------------------------------------------------- stored rows (Usage, a Party)
export const usageStub = () => env.USAGE.get(env.USAGE.idFromName(USAGE_NAME));
const userTables = (state) =>
  state.storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
    .toArray()
    .map((r) => r.name);
const quote = (name) => `"${name.replace(/"/g, '""')}"`;

/** Every stored row of a Durable Object: its SQL tables (not sqlite_* or _cf_*) and its key-value entries. */
export function rowsOf(stub) {
  return runInDurableObject(stub, async (_i, state) => {
    const out = [];
    for (const name of userTables(state)) {
      for (const row of state.storage.sql.exec(`SELECT * FROM ${quote(name)}`).toArray()) out.push({ ...row });
    }
    try {
      for (const [key, value] of await state.storage.list()) out.push({ key, value });
    } catch {}
    return out;
  });
}
/** Every stored row as one JSON text (bigints as numbers, bytes as hex), for "this value is not stored" checks. */
export async function storedText(stub) {
  const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
  return JSON.stringify(await rowsOf(stub), (_k, v) => {
    if (typeof v === 'bigint') return Number(v);
    if (v instanceof ArrayBuffer) return hex(new Uint8Array(v));
    if (ArrayBuffer.isView(v)) return hex(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    return v;
  });
}
/** Empty every table and key of the Usage object, then evict it, so it starts again with no counts. */
export async function clearUsage() {
  await runInDurableObject(usageStub(), async (_i, state) => {
    for (const name of userTables(state)) state.storage.sql.exec(`DELETE FROM ${quote(name)}`);
    try {
      const keys = [...(await state.storage.list()).keys()];
      if (keys.length) await state.storage.delete(keys);
    } catch {}
  });
  await evictDurableObject(usageStub());
}
/** One metric's count for the UTC day holding `ms` (0 when there is no row). */
export async function metric(name, ms = clock.now) {
  const rows = (await rowsOf(usageStub())).filter((r) => rowOfMetric(r, name) && rowOfDay(r, ms));
  return rows.length ? countOf(rows[0], ms) || 0 : 0;
}

// ---------------------------------------------------------------- SHA-256 candidates ("not the plain SHA-256")
const enc = new TextEncoder();
const toB64 = (u8) => btoa(String.fromCharCode(...u8));
/** The SHA-256 of `s` in every common text form: hex (both cases), base64, base64url (padded or not). */
export async function sha256Forms(s) {
  const u8 = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  const hex = [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
  const b64 = toB64(u8);
  const url = b64.replace(/\+/g, '-').replace(/\//g, '_');
  return [hex, hex.toUpperCase(), b64, b64.replace(/=+$/, ''), url, url.replace(/=+$/, '')];
}
/** The ways an IPv6 /64 prefix might be written before hashing, e.g. 2001:db8:aa:1. */
export function prefixForms(prefix4) {
  const groups = prefix4.split(':');
  const padded = groups.map((g) => g.padStart(4, '0')).join(':');
  return [
    prefix4,
    `${prefix4}::`,
    `${prefix4}::/64`,
    padded,
    `${padded}::`,
    `${padded}::/64`,
    `${padded}:0000:0000:0000:0000`,
  ];
}

// ---------------------------------------------------------------- party helpers
/** A GM socket on a new party and Dana's id, for `adjust` ops (aiFavor +1 then -1, so nothing grows). */
export async function gmSocket(ip) {
  const r = await create(ip);
  expect(r.status, `create: ${r.text}`).toBe(201);
  const partyId = r.json.partyId;
  const p = { partyId, gm: gmCookie(r, partyId), gmSecret: r.json.gmSecret, inviteSecret: r.json.inviteSecret };
  const { c, snap } = await connect(partyId, p.gm);
  const dana = crawlerByName(snap, 'Dana');
  return { p, c, snap, cid: dana.rec.id, ver: dana.ver, n: 0 };
}
/** Send one adjust op on the GM socket and wait for its answer; keeps `base` current. */
export async function tick(g) {
  const delta = g.n++ % 2 === 0 ? 1 : -1;
  const ans = await g.c.op(
    cop({ crawlers: [{ rec: { id: g.cid }, ver: g.ver }] }, 'adjust', g.cid, { field: 'aiFavor', delta }),
  );
  if (ans.type === 'ack') g.ver = ans.version;
  return ans;
}
/** `count` ops, moving the clock 5 s every 20 so the per-socket limit (5 a second, burst 20) is never reached. */
export async function ticks(g, count) {
  for (let i = 0; i < count; i++) {
    if (i && i % 20 === 0) advance(5 * SEC);
    const a = await tick(g);
    expect(a.type, `op ${i}: ${JSON.stringify(a)}`).toBe('ack');
  }
  g.c.drain();
}
/** Run the Party's alarm if one is set (true when it ran). */
export async function alarm(partyId) {
  try {
    return await runDurableObjectAlarm(stubOf(partyId));
  } catch {
    return false;
  }
}
export { sleep, stubOf };
