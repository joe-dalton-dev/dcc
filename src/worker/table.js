// The table app (spec H "Table API", H1), for table and staging with env.APP === 'table'. Plain ES module.
// src/worker/index.js calls tableApp() only after E3 has verified the Access token and accounts.identity() has
// checked its email, so every request here has a signed-in email; no identity is ever read from the client.
// tableApp() answers plain Responses; index.js adds E1's headers (table: no-store, noindex) and `no-store` on /api/.
//
// H1 serves the pages, GET /api/me and the GM check on POST /api/parties. The party routes look up membership in D1
// first, so a non-member (and every id, since no table party exists yet) gets 404 and no Party object is ever called
// (H1-AC7). Creating, joining and running table parties arrive with H2; until then a request that passes every check
// gets 501 `not_ready`. The library routes (H3) are in library-routes.js.
import {
  identity as checkIdentity,
  isGm,
  ownedCount,
  MAX_OWNED_PARTIES,
  partiesOf,
  roleIn,
  touchUser,
} from './accounts.js';
import { MAX_BODY_BYTES, parseCreateBody } from './schema.js';
import { isLibraryPath, libraryApi } from './library-routes.js';

const PARTY_ID = '([0-9a-f]{64})';
// The table party routes (spec H "Table API"): path, method, and whether it is the WebSocket upgrade.
const PARTY_ROUTES = [
  { re: new RegExp(`^/api/parties/${PARTY_ID}/me$`), method: 'GET' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/session$`), method: 'POST', open: true },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/links/invite$`), method: 'POST' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/members$`), method: 'GET' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/members$`), method: 'POST' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/members$`), method: 'DELETE' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}$`), method: 'DELETE' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/ws$`), method: 'GET', upgrade: true },
];

// Pages (H1-AC6), each read from its file with a bare request (method only), as the holding pages are.
const PAGES = new Map([['/', '/table/']]);
const PAGE_ROUTES = [
  [new RegExp(`^/p/${PARTY_ID.slice(1, -1)}$`), '/tracker/'],
  [new RegExp(`^/b/${PARTY_ID.slice(1, -1)}$`), '/board/'],
];
// The builder and tracker pages and the pages' own files: served as they are. Index files are reached only through the page routes above (the table
// home only at /, the library's API-store page only at /library/), so /library/index.html (the demo's
// this-device page) and /table/index.html answer 404.
const FILE_PREFIXES = ['/builder/', '/tracker/', '/board/', '/library/', '/table/', '/js/', '/vendor/', '/fonts/'];
const FILES = new Set(['/builder/', '/tracker/', '/site.css', '/favicon.svg']);
const NO_DIRECT = /^\/(?:library|table)\/(?:index(?:\.html)?)?$|^\/(?:library\/table(?:\.html)?)$/;

const isUpgrade = (request) => String(request.headers.get('Upgrade')).toLowerCase() === 'websocket';
const isJson = (request) =>
  (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() === 'application/json';

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const error = (status, code) => json(status, { error: code });
const notFoundPage = () =>
  new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/**
 * One table request. `email` is the signed-in email (checked by accounts.identity), `now` the clock in ms, and `readBody(request,
 * max)` reads the body as text or null when it is over `max` bytes.
 */
export async function tableApp(request, env, { email, now, readBody }) {
  const { pathname } = new URL(request.url);
  if (!checkIdentity(email).ok || !env.DB) return error(500, 'config');
  if (pathname.startsWith('/api/')) return api(request, env, pathname, email, now, readBody);
  return page(request, env, pathname, email, now);
}

// Every page request refreshes the account too (H1-AC4); a failed write never stops a page.
async function touch(env, email, now) {
  try {
    await touchUser(env.DB, email, now);
  } catch {}
}

async function page(request, env, pathname, email, now) {
  await touch(env, email, now);
  const bare = (file) => env.ASSETS.fetch(new Request(new URL(file, request.url), { method: request.method }));
  if (PAGES.has(pathname)) return bare(PAGES.get(pathname));
  if (pathname === '/library/') return bare('/library/table');
  for (const [re, file] of PAGE_ROUTES) if (re.test(pathname)) return bare(file);
  if (NO_DIRECT.test(pathname)) return notFoundPage();
  if (FILES.has(pathname) || FILE_PREFIXES.some((p) => pathname.startsWith(p) && pathname.length > p.length)) {
    return env.ASSETS.fetch(request);
  }
  return notFoundPage();
}

async function api(request, env, pathname, email, now, readBody) {
  // H7-AC1: every non-GET and every upgrade needs Origin exactly ORIGIN, before any D1 or object call.
  const changes = request.method !== 'GET' || isUpgrade(request);
  if (changes && !(env.ORIGIN && request.headers.get('Origin') === env.ORIGIN)) return error(403, 'origin');
  // H3: the library routes (src/worker/library-routes.js) read their own bodies, up to 16 KiB.
  if (isLibraryPath(pathname)) return libraryApi(request, env, { pathname, email, now, readBody });
  let body = '';
  if (request.method !== 'GET') {
    const hasBody = request.body !== null && request.headers.get('Content-Length') !== '0';
    if (hasBody && !isJson(request)) return error(415, 'content_type');
    body = hasBody ? await readBody(request, MAX_BODY_BYTES) : '';
    if (body === null) return error(413, 'too_big');
  }
  await touchUser(env.DB, email, now);

  if (pathname === '/api/me') {
    if (request.method !== 'GET') return error(405, 'method');
    return json(200, { email, gm: isGm(email, env), parties: await partiesOf(env.DB, email) });
  }
  if (pathname === '/api/parties') {
    if (request.method !== 'POST') return error(405, 'method');
    // H1-AC5: only an email on GM_EMAILS may create a party.
    if (!isGm(email, env)) return error(403, 'forbidden');
    const parsed = parseCreateBody(body === '' ? '{}' : body);
    if (!parsed.ok) return error(parsed.code === 'too_big' ? 413 : 400, parsed.code);
    if ((await ownedCount(env.DB, email)) >= MAX_OWNED_PARTIES) return error(409, 'limit');
    return error(501, 'not_ready'); // H2-AC1
  }
  const route = PARTY_ROUTES.find(
    (r) => r.method === request.method && r.re.test(pathname) && (!r.upgrade || isUpgrade(request)),
  );
  if (!route) return error(404, 'not_found');
  const [, partyId] = route.re.exec(pathname);
  // H2-AC3 and H1-AC7: membership in D1 first. A non-member, a party D1 doesn't know (a Phase 2 staging party
  // included) and a well-shaped id never issued all get 404, and no Party object is called.
  const role = await roleIn(env.DB, partyId, email);
  if (!role && !route.open) return error(404, 'not_found');
  if (route.open) {
    const known = await env.DB.prepare('SELECT 1 AS one FROM parties WHERE id = ?').bind(partyId).first();
    if (!known) return error(404, 'not_found');
  }
  // H1-AC7: D1 alone never opens a party. The object must hold a table party (its meta row `app` is 'table'); a
  // Phase 2 staging party, or any object D1 names without one, answers 404 and is never opened as a table party.
  if (!(await isTableParty(env, partyId))) return error(404, 'not_found');
  return error(501, 'not_ready'); // H2: the table party routes
}

/** Whether the Party object for this id holds a table party. Reads only: the probe writes nothing to the object. */
async function isTableParty(env, partyId) {
  let stub;
  try {
    stub = env.PARTY.get(env.PARTY.idFromString(partyId));
  } catch {
    return false; // an id this namespace never issued
  }
  const res = await stub.fetch('https://party/exists');
  return res.status === 204;
}
