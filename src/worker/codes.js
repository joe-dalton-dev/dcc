// The party code lookup index (spec Workstream J, "Lookup index", "Guess limits"): the Codes Durable Object, one
// instance by name `codes` (SQLite), on demo, table and staging (wrangler migration v2). It keeps only
// SHA-256(code) -> party id, never a code, and the failed lookups of the last hour (per client key, and in all).
// It is reached only from this Worker and its Party objects, through fetch() on internal paths (no public route
// reaches it):
//   POST /register    { hash, partyId }: 200 { ok: true } (also when it already maps to that party), or 409
//                     { error: 'taken' } when the hash belongs to another party (the caller makes a new code).
//   POST /unregister  { hash, partyId }: removes the row if it maps to that party; 204.
//   POST /lookup      { hash (null for text that can't be a code), client }: 429 { error: 'rate' } after
//                     MISSES_PER_CLIENT misses by this client in the hour or GLOBAL_MISSES in all; else 200 { partyId },
//                     or 404 { error: 'not_found' }, counted as a miss.
// `client` is a key, never an address or an email in clear: on the demo clientKey() (an HMAC of the address), on the
// table SHA-256 of the Access email. Nothing here logs.

export const MISSES_PER_CLIENT = 10;
export const GLOBAL_MISSES = 1000;
const HOUR = 3600 * 1000;
const CODES_NAME = 'codes';
const HASH = /^[0-9a-f]{64}$/;
const PARTY_ID = /^[0-9a-f]{64}$/;

const TABLES = [
  'CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY, party TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS codes_party ON codes (party)',
  'CREATE TABLE IF NOT EXISTS misses (key TEXT NOT NULL, t INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS misses_key_t ON misses (key, t)',
  'CREATE INDEX IF NOT EXISTS misses_t ON misses (t)',
];

const json = (status, body) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export class Codes {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    for (const t of TABLES) this.sql.exec(t);
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    let body;
    try {
      body = Object(await request.json());
    } catch {
      return json(400, { error: 'invalid' });
    }
    const hash = typeof body.hash === 'string' && HASH.test(body.hash) ? body.hash : null;
    const partyId = typeof body.partyId === 'string' && PARTY_ID.test(body.partyId) ? body.partyId : null;
    if (path === '/lookup') return this.lookup(hash, typeof body.client === 'string' ? body.client : '', Date.now());
    if (!hash || !partyId) return json(400, { error: 'invalid' });
    if (path === '/register') return this.register(hash, partyId);
    if (path === '/unregister') {
      this.sql.exec('DELETE FROM codes WHERE hash = ? AND party = ?', hash, partyId);
      return json(204, null);
    }
    return json(404, { error: 'not_found' });
  }

  register(hash, partyId) {
    const row = this.sql.exec('SELECT party FROM codes WHERE hash = ?', hash).toArray()[0];
    if (row && row.party !== partyId) return json(409, { error: 'taken' });
    if (!row) this.sql.exec('INSERT INTO codes (hash, party) VALUES (?, ?)', hash, partyId);
    return json(200, { ok: true });
  }

  lookup(hash, client, now) {
    const since = now - HOUR;
    this.sql.exec('DELETE FROM misses WHERE t <= ?', since);
    const all = this.sql.exec('SELECT COUNT(*) AS n FROM misses WHERE t > ?', since).one().n;
    if (all >= GLOBAL_MISSES) return json(429, { error: 'rate' });
    if (client) {
      const mine = this.sql.exec('SELECT COUNT(*) AS n FROM misses WHERE key = ? AND t > ?', client, since).one().n;
      if (mine >= MISSES_PER_CLIENT) return json(429, { error: 'rate' });
    }
    const row = hash ? this.sql.exec('SELECT party FROM codes WHERE hash = ?', hash).toArray()[0] : null;
    if (row) return json(200, { partyId: row.party });
    this.sql.exec('INSERT INTO misses (key, t) VALUES (?, ?)', client, now);
    return json(404, { error: 'not_found' });
  }
}

/** The one Codes object's stub, or null when the Worker has no CODES binding. */
export function codesStub(env) {
  return env && env.CODES ? env.CODES.get(env.CODES.idFromName(CODES_NAME)) : null;
}

function post(stub, path, body) {
  return stub.fetch(`https://codes${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Register a code's hash for a party: 'ok', 'taken', or 'none' without a CODES binding. Throws when unreachable. */
export async function registerCode(env, hash, partyId) {
  const stub = codesStub(env);
  if (!stub) return 'none';
  const res = await post(stub, '/register', { hash, partyId });
  return res.status === 200 ? 'ok' : 'taken';
}

/** Remove a code's hash for a party (best effort: never throws). */
export async function unregisterCode(env, hash, partyId) {
  const stub = codesStub(env);
  if (!stub) return;
  try {
    await post(stub, '/unregister', { hash, partyId });
  } catch {}
}

/** Look a code's hash up: { status: 200, partyId } | { status: 404 } | { status: 429 }. No binding: 404. */
export async function lookupCode(env, hash, client) {
  const stub = codesStub(env);
  if (!stub) return { status: 404 };
  const res = await post(stub, '/lookup', { hash, client });
  if (res.status === 200) {
    const { partyId } = await res.json();
    return PARTY_ID.test(String(partyId)) ? { status: 200, partyId } : { status: 404 };
  }
  return { status: res.status === 429 ? 429 : 404 };
}
