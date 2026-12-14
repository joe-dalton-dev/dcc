// The table app (spec H "Table API", H1), for table and staging with env.APP === 'table'. Plain ES module.
// src/worker/index.js calls tableApp() only after E3 has verified the Access token and accounts.identity() has
// checked its email, so every request here has a signed-in email; no identity is ever read from the client.
// tableApp() answers plain Responses; index.js adds E1's headers (table: no-store, noindex) and `no-store` on /api/.
//
// H1 serves the pages, GET /api/me and the GM check on POST /api/parties. H2 runs table parties: creation by a GM,
// membership in D1 checked first on every party route and upgrade (a non-member gets 404 and no Party object is
// called), the invite exchange that adds the caller as a player, members and the WebSocket. The Party object gets the
// role and email from here only (X-DCC-Role, X-DCC-Seat) and the Access token's exp (X-DCC-Exp). Nothing here logs.
// The library routes (H3) are in library-routes.js, the characters routes (U4) in characters.js.
import {
  addMember,
  audit,
  createParty,
  deleteParty,
  identity as checkIdentity,
  isGm,
  MAX_MEMBER_CHANGES,
  MAX_MEMBERS,
  MEMBER_ACTIONS,
  memberChangesSince,
  memberCount,
  membersOf,
  partiesOf,
  removeMember,
  roleIn,
  touchParty,
  touchUser,
} from './accounts.js';
import { MAX_BODY_BYTES, parseCreateBody, parseJoinBody, parseMemberBody, parseSessionBody } from './schema.js';
import { hashSecret } from './tokens.js';
import { codeKey } from './join.js';
import { lookupCode } from './codes.js';
import { isLibraryPath, libraryApi } from './library-routes.js';
import { charactersApi, isCharactersPath, returnCharacters } from './characters.js';

const HOUR = 3600 * 1000;
const DEFAULT_NAME = 'New game';

const PARTY_ID = '([0-9a-f]{64})';
// The table party routes (spec H "Table API"): path, method, and whether it is the WebSocket upgrade.
// `open`: any signed-in email (the invite exchange); `gm`: the party's GM only; otherwise any member.
const PARTY_ROUTES = [
  { re: new RegExp(`^/api/parties/${PARTY_ID}/me$`), method: 'GET', action: 'me' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/session$`), method: 'POST', open: true, action: 'session' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/links/invite$`), method: 'POST', gm: true, action: 'invite' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/members$`), method: 'GET', gm: true, action: 'members' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/members$`), method: 'POST', gm: true, action: 'memberAdd' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/members$`), method: 'DELETE', gm: true, action: 'memberRemove' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}$`), method: 'DELETE', gm: true, action: 'delete' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/code$`), method: 'GET', gm: true, action: 'code' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/code/reset$`), method: 'POST', gm: true, action: 'codeReset' },
  { re: new RegExp(`^/api/parties/${PARTY_ID}/ws$`), method: 'GET', upgrade: true, action: 'ws' },
];

// Pages (H1-AC6), each read from its file with a bare request (method only), as the holding pages are.
// The tracker on the table is tracker/table.html: the demo's page plus <meta name="dcc-library" content="api">, so the
// loot panel reads the GM's D1 loot tables (Phase 4c request).
// Workstream U: the front page is / (table/index.html), with "Run a game" at /run/ (table/run/index.html) and "Play a
// character" at /play/ (table/play/index.html) (U2-AC3); the builder on the table is builder/table.html, the demo's
// page plus <meta name="dcc-characters" content="api"> (U5-AC5).
const PAGES = new Map([
  ['/', '/table/'],
  ['/run/', '/table/run/'],
  ['/play/', '/table/play/'],
  ['/builder/', '/builder/table'],
  ['/tracker/', '/tracker/table'],
  ['/join/', '/join/'], // spec J2-AC2: the Join screen, behind Access like every page
]);
const PAGE_ROUTES = [
  [new RegExp(`^/p/${PARTY_ID.slice(1, -1)}$`), '/tracker/table'],
  [new RegExp(`^/b/${PARTY_ID.slice(1, -1)}$`), '/board/'],
];
// The pages' own files: served as they are. Index files are reached only through the page routes above (the table
// home only at /, its run and play pages only at /run/ and /play/, the table builder only at /builder/, the library's
// API-store page only at /library/, the table tracker only at /tracker/ and /p/<id>), so /library/index.html (the
// demo's this-device page), /builder/index.html (the demo's builder), /builder/table.html, /table/index.html,
// /table/run/index.html, /table/play/index.html and /tracker/table.html answer 404. The tour (U2-AC3) is served as
// it is, /tour/ included.
const FILE_PREFIXES = [
  '/builder/',
  '/tracker/',
  '/board/',
  '/library/',
  '/table/',
  '/combat/',
  '/kit/',
  '/join/',
  '/tour/',
  '/js/',
  '/css/',
  '/vendor/',
  '/fonts/',
];
const FILES = new Set(['/tour/', '/site.css', '/favicon.svg']);
const NO_DIRECT =
  /^\/(?:library|table|table\/run|table\/play|builder)\/(?:index(?:\.html)?)?$|^\/table\/(?:run|play)(?:\.html)?$|^\/(?:library|tracker|builder)\/table(?:\.html)?$/;

const isUpgrade = (request) => String(request.headers.get('Upgrade')).toLowerCase() === 'websocket';
const isJson = (request) =>
  (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() === 'application/json';

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const error = (status, code) => json(status, { error: code });
// A body schema's refusal: 413 `too_big` or 400 with its code (H7-AC3).
const refused = (parsed) => error(parsed.code === 'too_big' ? 413 : 400, parsed.code);
// ZB1-AC4: an unknown page answers 404 with the site's styled page (src/site/notfound.html, fan notice included),
// read with a bare GET; plain text only if that file can't be read. API paths keep their JSON errors.
async function notFoundPage(request, env) {
  try {
    const res = await env.ASSETS.fetch(new Request(new URL('/notfound', request.url), { method: 'GET' }));
    if (res.status === 200) {
      const body = request.method === 'HEAD' ? null : res.body;
      return new Response(body, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
  } catch {}
  return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

/**
 * One table request. `email` is the signed-in email (checked by accounts.identity), `now` the clock in ms, and `readBody(request,
 * max)` reads the body as text or null when it is over `max` bytes.
 */
export async function tableApp(request, env, { email, exp, now, readBody }) {
  const { pathname } = new URL(request.url);
  if (!checkIdentity(email).ok || !env.DB) return error(500, 'config');
  if (pathname.startsWith('/api/')) return api(request, env, pathname, { email, exp, now }, readBody);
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
  if (NO_DIRECT.test(pathname)) return notFoundPage(request, env);
  if (FILES.has(pathname) || FILE_PREFIXES.some((p) => pathname.startsWith(p) && pathname.length > p.length)) {
    const res = await env.ASSETS.fetch(request);
    return res.status === 404 ? notFoundPage(request, env) : res;
  }
  return notFoundPage(request, env);
}

async function api(request, env, pathname, who, readBody) {
  const { email, now } = who;
  // H7-AC1: every non-GET and every upgrade needs Origin exactly ORIGIN, before any D1 or object call.
  const changes = request.method !== 'GET' || isUpgrade(request);
  if (changes && !(env.ORIGIN && request.headers.get('Origin') === env.ORIGIN)) return error(403, 'origin');
  // H3: the library routes (src/worker/library-routes.js) read their own bodies, up to 16 KiB.
  if (isLibraryPath(pathname)) return libraryApi(request, env, { pathname, email, now, readBody });
  // U4: the characters routes read their own bodies, up to 24 KiB.
  if (isCharactersPath(pathname)) return charactersApi(request, env, { pathname, email, now, readBody });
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
    if (!parsed.ok) return refused(parsed);
    // The owned-party limit (409 `limit`) is createParty's check, made before any row is written.
    return create(env, email, parsed.value.name || DEFAULT_NAME, now);
  }
  if (pathname === '/api/join') {
    if (request.method !== 'POST') return error(405, 'method');
    const parsed = parseJoinBody(body);
    if (!parsed.ok) return refused(parsed);
    return joinByCode(env, { email, now, exp: who.exp, request }, parsed.value.code);
  }
  const route = PARTY_ROUTES.find(
    (r) => r.method === request.method && r.re.test(pathname) && (!r.upgrade || isUpgrade(request)),
  );
  if (!route) return error(404, 'not_found');
  const [, partyId] = route.re.exec(pathname);
  // Bodies are checked before any lookup: zod strict objects (H7-AC3).
  let input = null;
  if (route.action === 'session') {
    const parsed = parseSessionBody(body);
    if (!parsed.ok) return refused(parsed);
    if (parsed.value.kind !== 'join') return error(400, 'invalid'); // no GM link on the table
    input = parsed.value;
  } else if (route.action === 'memberAdd' || route.action === 'memberRemove') {
    const parsed = parseMemberBody(body);
    const id = parsed.ok ? checkIdentity(parsed.value.email) : { ok: false };
    if (!parsed.ok) return refused(parsed);
    if (!id.ok) return error(400, 'invalid');
    input = id.email;
  }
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
  const stub = partyStub(env, partyId);
  if (!stub || !(await isTableParty(stub))) return error(404, 'not_found');
  // One GM per party, the owner (spec H "Settled"): GM-only routes refuse a player.
  if (route.gm && role !== 'gm') return error(403, 'forbidden');
  const ctx = { env, stub, partyId, email, role, now, exp: who.exp, request };
  return ROUTE_ACTIONS[route.action](ctx, input);
}

const ROUTE_ACTIONS = {
  me: (c) => call(c, 'me'),
  ws: (c) => call(c, 'ws', { upgrade: true }),
  invite: async (c) => {
    const res = await call(c, 'links/invite', { method: 'POST' });
    if (res.status === 200) await audit(c.env.DB, c.email, 'invite_reset', c.partyId, undefined, c.now);
    return res;
  },
  session: join,
  code: (c) => call(c, 'code'),
  codeReset: async (c) => {
    const res = await call(c, 'code/reset', { method: 'POST' });
    if (res.status === 200) await audit(c.env.DB, c.email, 'code_reset', c.partyId, undefined, c.now);
    return res;
  },
  members: listMembers,
  memberAdd: addOne,
  memberRemove: removeOne,
  delete: removeParty,
};

/** The Party object's stub for a well-shaped id, or null when this namespace never issued it. */
function partyStub(env, partyId) {
  try {
    return env.PARTY.get(env.PARTY.idFromString(partyId));
  } catch {
    return null;
  }
}

/** Whether the Party object holds a table party. Reads only: the probe writes nothing to the object. */
async function isTableParty(stub) {
  const res = await stub.fetch('https://party/exists');
  return res.status === 204;
}

/**
 * One call to the Party object with the checked identity (H2-AC3): the role and email from D1 and the token's exp,
 * in headers this Worker sets on a new Headers object, so nothing from the client reaches the object.
 */
function call({ stub, role, email, exp }, action, { method = 'GET', body, upgrade = false } = {}) {
  const headers = new Headers({ 'X-DCC-Seat': email, 'X-DCC-Exp': String(Number(exp) || 0) });
  if (role) headers.set('X-DCC-Role', role);
  if (upgrade) headers.set('Upgrade', 'websocket');
  const init = { method, headers };
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    init.body = JSON.stringify(body);
  }
  return stub.fetch(`https://party/${action}`, init);
}

/** Sends the party's member list from D1 to the object (H2-AC5): it releases and signs out anyone no longer there. */
async function syncMembers(c) {
  const members = await membersOf(c.env.DB, c.partyId);
  return call(c, 'members', { method: 'POST', body: { members } });
}

// POST /api/parties (H2-AC1): D1 rows first (the party and its GM member), then the new object with the samples and
// the invite hash. If the object call fails the D1 rows are removed. The secret is in this answer only.
async function create(env, email, name, now) {
  const id = env.PARTY.newUniqueId();
  const partyId = id.toString();
  const made = await createParty(env.DB, { id: partyId, name, owner: email }, now);
  if (!made.ok) return error(409, made.code);
  let res = null;
  try {
    res = await env.PARTY.get(id).fetch('https://party/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, owner: email }),
    });
  } catch {}
  if (!res || res.status !== 201) {
    await deleteParty(env.DB, partyId);
    return error(500, 'create_failed');
  }
  const { inviteSecret, partyCode } = await res.json();
  await audit(env.DB, email, 'party_create', partyId, undefined, now);
  return json(201, { partyId, inviteSecret, partyCode });
}

// POST /api/parties/<id>/session (H2-AC4): the object compares the secret (and counts misses per email); a right one
// adds the caller as a player (an existing member keeps its role) and writes audit_log. A wrong one writes nothing.
async function join(c, input) {
  const res = await call(c, 'session', { method: 'POST', body: { kind: 'join', secret: input.secret } });
  if (res.status !== 200) return res;
  const role = await addMember(c.env.DB, c.partyId, c.email, c.now);
  await audit(c.env.DB, c.email, 'join', c.partyId, undefined, c.now);
  if (!c.role) await syncMembers({ ...c, role });
  return json(200, { role });
}

// POST /api/join { code } (spec J1-AC4): the Codes index names the party (misses counted per email and in all; 429
// `rate` past the limits), the party must be a table party D1 knows, and the object checks the code is its current one.
// Then the same as an invite exchange: the email becomes a player (an existing member keeps its role) and audit_log
// gets a `join_code` row (never the code itself). Anything that doesn't name a party answers 404, as a miss.
async function joinByCode(env, who, text) {
  const { email, now } = who;
  const { code, hash } = await codeKey(text);
  const found = await lookupCode(env, hash, await hashSecret(`dcc-join|${email}`));
  if (found.status === 429) return error(429, 'rate');
  if (found.status !== 200) return error(404, 'not_found');
  const partyId = found.partyId;
  const known = await env.DB.prepare('SELECT 1 AS one FROM parties WHERE id = ?').bind(partyId).first();
  const stub = known ? partyStub(env, partyId) : null;
  if (!stub || !(await isTableParty(stub))) return error(404, 'not_found');
  const was = await roleIn(env.DB, partyId, email);
  const c = { env, stub, partyId, email, role: was, now, exp: who.exp, request: who.request };
  const res = await call(c, 'code-join', { method: 'POST', body: { code } });
  if (res.status !== 200) return error(404, 'not_found');
  const role = await addMember(env.DB, partyId, email, now);
  await audit(env.DB, email, 'join_code', partyId, undefined, now);
  if (!was) await syncMembers({ ...c, role });
  return json(200, { partyId, role });
}

// GET /api/parties/<id>/members (GM): [{ email, role, crawlers: [crawler id] }].
async function listMembers(c) {
  const members = await membersOf(c.env.DB, c.partyId);
  const res = await call(c, 'members');
  const owners = res.status === 200 ? (await res.json()).owners || {} : {};
  const own = (email) => (Object.prototype.hasOwnProperty.call(owners, email) ? owners[email] : []);
  return json(
    200,
    members.map((m) => ({ email: m.email, role: m.role, crawlers: own(m.email) })),
  );
}

/** H2-AC5: a GM makes at most MAX_MEMBER_CHANGES member changes an hour. */
async function overRate(c) {
  return (await memberChangesSince(c.env.DB, c.email, c.now - HOUR)) >= MAX_MEMBER_CHANGES;
}

// POST /api/parties/<id>/members (GM) { email }: adds it as a player. 201 when added, 200 when already a member.
async function addOne(c, email) {
  const existing = await roleIn(c.env.DB, c.partyId, email);
  if (existing) return json(200, { email, role: existing });
  if (await overRate(c)) return error(429, 'rate');
  if ((await memberCount(c.env.DB, c.partyId)) >= MAX_MEMBERS) return error(409, 'full');
  const role = await addMember(c.env.DB, c.partyId, email, c.now);
  await audit(c.env.DB, c.email, MEMBER_ACTIONS.add, c.partyId, { email }, c.now);
  await touchParty(c.env.DB, c.partyId, c.now);
  await syncMembers(c);
  return json(201, { email, role });
}

// DELETE /api/parties/<id>/members (GM) { email }: removes a member who is not the owner. Its crawlers are released
// and its sockets close 4001 at once (the object, from the new list).
async function removeOne(c, email) {
  if (await overRate(c)) return error(429, 'rate');
  const out = await removeMember(c.env.DB, c.partyId, email);
  if (!out.ok) return out.code === 'owner' ? error(403, 'forbidden') : error(404, 'not_found');
  await audit(c.env.DB, c.email, MEMBER_ACTIONS.remove, c.partyId, { email }, c.now);
  await touchParty(c.env.DB, c.partyId, c.now);
  await syncMembers(c);
  return new Response(null, { status: 204 });
}

// DELETE /api/parties/<id> (GM): the object's storage (its sockets close 4004), then the party's D1 rows.
// Spec Z3-AC4: the object answers 200 { crawlers: [{ owner, name, code }] } when the party had owned crawlers; each goes
// back to its owner's My characters (one batch), and the audit row holds only the count returned.
async function removeParty(c) {
  const res = await call(c, 'delete', { method: 'POST' });
  if (res.status !== 200 && res.status !== 204 && res.status !== 404) return error(500, 'delete_failed');
  let returned = 0;
  if (res.status === 200) {
    let body = null;
    try {
      body = await res.json();
    } catch {}
    returned = await returnCharacters(c.env.DB, body && body.crawlers, c.now);
  }
  await deleteParty(c.env.DB, c.partyId);
  await audit(c.env.DB, c.email, 'party_delete', c.partyId, { returned }, c.now);
  return new Response(null, { status: 204 });
}
