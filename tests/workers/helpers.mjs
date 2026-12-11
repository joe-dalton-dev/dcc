// Helpers for the F3 Workers integration suite (Vitest in the Workers runtime, @cloudflare/vitest-plugin).
// Requests go through SELF (the real Worker, tests/workers/entry.mjs re-exporting src/worker/index.js) exactly as a
// browser would send them: Origin, Content-Type, the __Host- cookie. Frame shapes come from
// tests/support/f3-readings.mjs (R1, R2). Nothing here reads the implementation.
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { assertE1 } from '../support/worker-fixtures.mjs';
import { CRAWLER_OPS, newOpId, opFrame, parseSetCookie, resyncFrame } from '../support/f3-readings.mjs';
import { MISSING } from './entry.mjs';

export { env };
export const ORIGIN = env.ORIGIN;
export const ID_RE = /^[0-9a-f]{64}$/;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fails with a clear message when the Worker does not export the classes the spec names. */
export function needExports() {
  expect(MISSING, `src/worker/index.js must export ${MISSING.join(', ')} (SPEC F "Interfaces")`).toEqual([]);
}

/** A request through the real Worker. E1 headers are checked on every response except a 101 upgrade. */
export async function api(
  method,
  path,
  { cookie, origin = ORIGIN, contentType = 'application/json', body, headers } = {},
) {
  const h = new Headers(headers || {});
  if (origin !== null) h.set('Origin', origin);
  if (contentType !== null && method !== 'GET' && method !== 'HEAD') h.set('Content-Type', contentType);
  if (cookie) h.set('Cookie', cookie);
  const res = await SELF.fetch(`${ORIGIN}${path}`, { method, headers: h, body });
  if (res.status !== 101) assertE1(res, 'demo', `${method} ${path}`);
  const text = res.status === 101 || method === 'HEAD' ? '' : await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return { res, status: res.status, text, json, setCookies: setCookies.map(parseSetCookie) };
}

/** The cookie a response set for this party, as `name=value` for a Cookie header, or null. */
export function cookieFrom(r, partyId) {
  const c = r.setCookies.find((x) => x.name === `__Host-dcc-${partyId}`);
  return c && c.value ? `${c.name}=${c.value}` : null;
}
export const cookieValue = (cookie) => cookie.slice(cookie.indexOf('=') + 1);
/** The seat id inside a cookie value 1.<g|p>.<seat>.<epoch>.<sig>. */
export const seatOf = (cookie) => cookieValue(cookie).split('.')[2];

/**
 * A different client address for every party creation (`CF-Connecting-IP`, as Cloudflare sets it), so the F4-AC9
 * limit of 10 creations per address per hour never refuses the suites' own setup. Each one is in its own IPv6 /64
 * (review-F4 decision 4 keys the limit on the /64, so addresses that differ only in the last 64 bits share it).
 */
let addr = 0;
export const nextAddress = () =>
  `2001:db8:${Math.floor(Math.random() * 0xffff).toString(16)}:${(++addr).toString(16)}::1`;

/** POST /api/parties; returns the answer, the ids and secrets, and the GM cookie. */
export async function createParty() {
  const r = await api('POST', '/api/parties', { headers: { 'CF-Connecting-IP': nextAddress() } });
  expect(r.status, `create party: ${r.text}`).toBe(201);
  const { partyId, gmSecret, inviteSecret } = r.json || {};
  expect(partyId).toMatch(ID_RE);
  const gm = cookieFrom(r, partyId);
  expect(gm, 'the creator receives the GM cookie').toBeTruthy();
  return { r, partyId, gmSecret, inviteSecret, gm };
}

/** POST /api/parties/<id>/session. */
export async function exchange(partyId, kind, secret, opts = {}) {
  const r = await api('POST', `/api/parties/${partyId}/session`, { body: JSON.stringify({ kind, secret }), ...opts });
  return { ...r, cookie: cookieFrom(r, partyId) };
}
/** A player cookie for the party (trades the invite secret). */
export async function join(p) {
  const r = await exchange(p.partyId, 'join', p.inviteSecret);
  expect(r.status, `join: ${r.text}`).toBe(200);
  return r.cookie;
}

/** A WebSocket client: collects frames, waits for a frame matching a predicate, sees the close. */
export class Client {
  constructor(ws) {
    this.ws = ws;
    this.frames = [];
    this.all = [];
    this.waiters = [];
    this.closeInfo = null;
    this.closed = new Promise((resolve) => {
      ws.addEventListener('close', (e) => {
        this.closeInfo = { code: e.code, reason: e.reason };
        resolve(this.closeInfo);
        this.flush();
      });
    });
    ws.addEventListener('message', (e) => {
      let m = e.data;
      if (typeof m === 'string' && m !== 'pong') {
        try {
          m = JSON.parse(m);
        } catch {}
      }
      this.all.push(m);
      this.frames.push(m);
      this.flush();
    });
    ws.accept();
  }
  flush() {
    for (const w of [...this.waiters]) {
      const i = this.frames.findIndex(w.pred);
      if (i >= 0) {
        const [m] = this.frames.splice(i, 1);
        this.waiters.splice(this.waiters.indexOf(w), 1);
        clearTimeout(w.timer);
        w.resolve(m);
      } else if (this.closeInfo && !w.keepOnClose) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        clearTimeout(w.timer);
        w.reject(new Error(`socket closed ${JSON.stringify(this.closeInfo)} while waiting for ${w.what}`));
      }
    }
  }
  /** The next frame matching pred (removed from the queue). */
  next(pred, what = 'a frame', ms = 5000) {
    const p = typeof pred === 'string' ? (m) => m && m.type === pred : pred;
    return new Promise((resolve, reject) => {
      const w = { pred: p, resolve, reject, what };
      w.timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        reject(new Error(`timed out waiting for ${what}; frames seen: ${JSON.stringify(this.all).slice(0, 600)}`));
      }, ms);
      this.waiters.push(w);
      this.flush();
    });
  }
  /** Whether a frame matching pred arrives within ms (it is left in the queue). */
  async sees(pred, ms = 300) {
    await sleep(ms);
    return this.frames.some(typeof pred === 'string' ? (m) => m && m.type === pred : pred);
  }
  /** The close code, once the socket closes; fails if it is still open after ms. */
  async closedCode(ms = 5000) {
    let timer;
    const t = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`socket still open after ${ms} ms`)), ms);
    });
    try {
      return (await Promise.race([this.closed, t])).code;
    } finally {
      clearTimeout(timer);
    }
  }
  /** Forget every frame received so far. */
  drain() {
    this.frames.length = 0;
  }
  send(obj) {
    this.ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
  }
  /** Send an op and wait for its ack or rejected. */
  async op(op) {
    this.send(opFrame(op));
    return this.next(
      (m) => m && (m.type === 'ack' || m.type === 'rejected') && m.opId === op.opId,
      `ack or rejected for ${op.type} ${op.opId}`,
    );
  }
  async resync() {
    this.send(resyncFrame());
    return this.next('snapshot', 'snapshot after resync');
  }
  close() {
    try {
      this.ws.close(1000, 'test done');
    } catch {}
  }
}

/** Upgrade to the party's WebSocket; returns the raw response (status, json) and, on 101, a Client. */
export async function upgrade(partyId, cookie, { origin = ORIGIN, headers = {} } = {}) {
  const r = await api('GET', `/api/parties/${partyId}/ws`, {
    cookie,
    origin,
    headers: { Upgrade: 'websocket', Connection: 'Upgrade', ...headers },
  });
  return { ...r, client: r.status === 101 && r.res.webSocket ? new Client(r.res.webSocket) : null };
}
/** Connect and wait for the first snapshot. */
export async function connect(partyId, cookie) {
  const u = await upgrade(partyId, cookie);
  expect(u.status, `upgrade: ${u.text}`).toBe(101);
  const snap = await u.client.next('snapshot', 'the snapshot sent on connect');
  return { c: u.client, snap };
}

/** Crawler op for a crawler in a snapshot, with base = its ver. */
export function cop(snap, type, cid, fields = {}, base) {
  const entry = snap.crawlers.find((x) => x.rec.id === cid);
  const b = base !== undefined ? base : entry ? entry.ver : 0;
  if (!CRAWLER_OPS.includes(type)) throw new Error(`${type} is not a crawler op`);
  return { opId: newOpId(type.slice(0, 6)), type, cid, base: b, ...fields };
}
export const pop = (type, fields = {}) => ({ opId: newOpId(type.slice(0, 6)), type, ...fields });

export const crawlerByName = (snap, prefix) => snap.crawlers.find((x) => x.rec.identity.name.startsWith(prefix));
export const recOf = (snap, cid) => snap.crawlers.find((x) => x.rec.id === cid);

/** The party's Durable Object stub. */
export const stubOf = (partyId) => env.PARTY.get(env.PARTY.idFromString(partyId));

/** Close every client and swallow errors. */
export function closeAll(...clients) {
  for (const c of clients) if (c) c.close();
}
