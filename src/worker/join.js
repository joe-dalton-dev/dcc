// POST /api/join on the demo (spec J1-AC4): join a party by its short code instead of the invite link. Called from
// src/worker/index.js's party API with the session key and the usage meter; it answers { res, extra } and index.js
// adds the E1 headers and `extra` (the Set-Cookie of a new player seat). Every check comes before any lookup: the
// Origin (403), the content type (415), the body size (413) and the body (zod, 400). Then the Codes index (misses
// counted and limited, 404 / 429), then the party's own exchange (src/worker/party/object.js codeJoin). The code is
// never logged and never put in a URL.
import { MAX_BODY_BYTES, parseJoinBody } from './schema.js';
import { cookieName, setCookie, signSession, verifySession } from './tokens.js';
import { clientKey } from './usage.js';
import { hashCode, normaliseCode } from './party-code.js';
import { lookupCode } from './codes.js';

const answer = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const refuse = (status, code) => ({ res: answer(status, { error: code }), extra: {} });

const isJson = (request) =>
  (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() === 'application/json';

function readCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/**
 * The code's lookup key: SHA-256 of the normalised code, or null for text that can't be a code (still counted as a
 * miss by the index).
 */
export async function codeKey(text) {
  const code = normaliseCode(text);
  return { code, hash: code ? await hashCode(code) : null };
}

/** The demo's POST /api/join. `deps`: { key (session CryptoKey), meter, ctx, readBody }. */
export async function joinDemo(request, env, deps) {
  const { key, meter, ctx, readBody } = deps;
  if (request.method !== 'POST') return refuse(405, 'method');
  if (!(env.ORIGIN && request.headers.get('Origin') === env.ORIGIN)) return refuse(403, 'origin');
  if (!isJson(request)) return refuse(415, 'content_type');
  const body = await readBody(request, MAX_BODY_BYTES);
  if (body === null) return refuse(413, 'too_big');
  const parsed = parseJoinBody(body);
  if (!parsed.ok) return refuse(parsed.code === 'too_big' ? 413 : 400, parsed.code);
  const { code, hash } = await codeKey(parsed.value.code);
  const client = await clientKey(key, request.headers.get('CF-Connecting-IP'));

  let found = null;
  const lookup = await meter.callParty(env, ctx, 'join', async () => {
    found = await lookupCode(env, hash, client);
    return answer(found.status, {});
  });
  if (!found) return { res: lookup, extra: {} }; // the meter answered (a daily limit: 503 busy)
  if (found.status === 429) return refuse(429, 'rate');
  if (found.status !== 200) return refuse(404, 'not_found');

  const partyId = found.partyId;
  let id;
  try {
    id = env.PARTY.idFromString(partyId);
  } catch {
    return refuse(404, 'not_found');
  }
  // A device already in this party keeps its seat (and a GM stays GM): its cookie is checked here, as on `session`.
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const s = await verifySession(readCookie(request, cookieName(partyId)), partyId, key);
  if (s.ok) {
    headers.set('X-DCC-Role', s.role);
    headers.set('X-DCC-Seat', s.seat);
    headers.set('X-DCC-Epoch', String(s.epoch));
  }
  const init = { method: 'POST', headers, body: JSON.stringify({ code }) };
  const res = await meter.callParty(env, ctx, 'join', () => env.PARTY.get(id).fetch('https://party/code-join', init));
  if (res.status === 404) return refuse(404, 'not_found');
  if (res.status !== 200) return { res, extra: {} };
  const out = await res.json();
  const extra = {};
  const grant = res.headers.get('X-DCC-Session');
  if (grant) {
    const [role, seat, epoch] = grant.split('.');
    const value = await signSession({ partyId, role, seat, epoch: Number(epoch) }, key);
    extra['Set-Cookie'] = setCookie(cookieName(partyId), value);
  }
  return { res: answer(200, { partyId, role: out.role === 'gm' ? 'gm' : 'player' }), extra };
}
