// The library routes on the table and staging (spec H3, workstream L "L-Routes"). Plain ES module.
// src/worker/table.js calls libraryApi() for every /api/library path, after E3 (Access), the email check
// (accounts.identity) and the Origin check on every non-GET (H7-AC1); index.js adds E1's headers and `no-store`.
// The demo never reaches this module: index.js answers 404 for /api/library there (H3-AC1).
//
//   GET    /api/library/<kind>?limit&cursor  store.list   -> 200 { items, cursor }
//   POST   /api/library/<kind>               store.create -> 201 { id, version, value, updated }
//   GET    /api/library/<kind>/<id>          store.get    -> 200 { id, version, value, updated }
//   PUT    /api/library/<kind>/<id>          { version, value } -> store.update -> 200
//   DELETE /api/library/<kind>/<id>          store.remove -> 204
//
// Only GM-list emails (403 `forbidden`, H3-AC2). The owner is the signed-in email, already trimmed and lower-cased by
// accounts.identity, so one GM never reads or changes another's rows (the store scopes every statement by owner and
// answers `not_found`). Bodies are JSON only (415), at most 16 KiB (413). Store results map `invalid` -> 400 with
// `errors`, `not_found` -> 404, `stale` and `limit` -> 409 (H3-AC3). Errors carry `error` (the table API's shape)
// and `code` (the L-Routes client's, src/library/stores.js) with the same value.
import { z } from 'zod';
import { isGm, touchUser } from './accounts.js';
import { libraryStore } from '../library/store.js';

export const MAX_LIBRARY_BODY_BYTES = 16 * 1024;
const KINDS = new Set(['monsters', 'items', 'encounters', 'loot']);
// /api/library/<kind> or /api/library/<kind>/<id>; any other shape is 404. Ids are checked again by the store.
const PATH = /^\/api\/library\/([a-z]+)(?:\/([A-Za-z0-9_-]{1,64}))?$/;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// The PUT envelope (H7-AC3: strict); the value itself is checked by the store's DCCLibrary validator.
const PUT_BODY = z.strictObject({ version: z.number().int().min(1), value: z.unknown() });

/** Whether a path belongs to the library routes (used by index.js and table.js). */
export const isLibraryPath = (pathname) => pathname === '/api/library' || pathname.startsWith('/api/library/');

const isJson = (request) =>
  (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() === 'application/json';

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
const error = (status, code, more = {}, headers) => json(status, { error: code, code, ...more }, headers);

// JSON text -> { ok, value }; a "__proto__", "constructor" or "prototype" key at any depth refuses the whole text.
function parseJson(text) {
  try {
    return {
      ok: true,
      value: JSON.parse(text, (key, value) => {
        if (BAD_KEYS.has(key)) throw new Error('key');
        return value;
      }),
    };
  } catch {
    return { ok: false };
  }
}
const badBody = () => error(400, 'invalid', { errors: [{ path: '', code: 'type' }] });

/** A store result -> its Response (H3-AC3). */
function answer(result, status = 200) {
  if (result.ok) return status === 204 ? new Response(null, { status }) : json(status, result.value);
  if (result.code === 'invalid') return error(400, 'invalid', { errors: result.errors || [] });
  if (result.code === 'not_found') return error(404, 'not_found');
  return error(409, result.code); // 'stale' or 'limit'
}

/**
 * One /api/library request on the table app. `email` is the checked identity; `now` the clock in ms; `readBody(request,
 * max)` reads the body as text, or null when it is over `max` bytes.
 */
export async function libraryApi(request, env, { pathname, email, now, readBody }) {
  // H3-AC2: GM-list emails only, before anything is read or written.
  if (!isGm(email, env)) return error(403, 'forbidden');
  const m = PATH.exec(pathname);
  if (!m || !KINDS.has(m[1])) return error(404, 'not_found');
  const [, kind, id] = m;
  const allowed = id ? ['GET', 'PUT', 'DELETE'] : ['GET', 'POST'];
  if (!allowed.includes(request.method)) return error(405, 'method', {}, { Allow: allowed.join(', ') });

  let body = '';
  if (request.method !== 'GET') {
    const hasBody = request.body !== null && request.headers.get('Content-Length') !== '0';
    if ((hasBody || request.method !== 'DELETE') && !isJson(request)) return error(415, 'content_type');
    body = hasBody ? await readBody(request, MAX_LIBRARY_BODY_BYTES) : '';
    if (body === null) return error(413, 'too_big');
  }
  // H1-AC4: a library request refreshes the account like every other table request.
  await touchUser(env.DB, email, now);
  const store = libraryStore(env.DB, email)[kind];

  if (request.method === 'GET' && !id) {
    const q = new URL(request.url).searchParams;
    return answer(await store.list({ limit: q.get('limit') ?? undefined, cursor: q.get('cursor') ?? undefined }));
  }
  if (request.method === 'GET') return answer(await store.get(id));
  if (request.method === 'DELETE') return answer(await store.remove(id), 204);

  const parsed = parseJson(body);
  if (!parsed.ok) return badBody();
  if (request.method === 'POST') return answer(await store.create(parsed.value), 201);
  const put = PUT_BODY.safeParse(parsed.value);
  if (!put.success) return badBody();
  return answer(await store.update(id, put.data.value, put.data.version));
}
