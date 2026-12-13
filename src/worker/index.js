// The one Worker for all three sites (spec E1-E3). Plain ES module, Web APIs only, no dependencies.
// env.SITE: demo | table | staging. env.ASSETS: the static assets binding (dist/site).
// Table and staging: env.ACCESS_TEAM_DOMAIN and env.ACCESS_AUD. env.MAINTENANCE === 'on' turns maintenance on.
// env.APP (spec F1-AC8): 'demo' serves the demo app (home, builder, tracker); anything else, missing included, is
// 'holding': the holding page at / with its own files and the maintenance page, 404 for everything else.
// The demo app also has the party API under /api/ (spec F3, "HTTP routes") and the party page at /p/<id>, with
// env.PARTY (the Party Durable Objects), env.ORIGIN (the exact Origin every state-changing request must carry) and
// env.SESSION_KEY (a secret: the HMAC key of the session cookies).
// env.APP 'table' (spec H1, table and staging only): the table app (src/worker/table.js), signed in by the Access
// token's email (src/worker/accounts.js), with env.DB (D1), env.ORIGIN and the secret env.GM_EMAILS. On the demo site
// APP 'table' is a misconfiguration and fails closed (500).
import { securityHeaders } from './headers.js';
import { createKeyStore, verifyAccessJwt } from './access.js';
import { adminDelete } from './admin.js';
import { identity } from './accounts.js';
import { tableApp } from './table.js';
import { isLibraryPath } from './library-routes.js';
import { isCharactersPath } from './characters.js';
import { MAX_BODY_BYTES, parseSessionBody } from './schema.js';
import { clearCookie, cookieName, importSessionKey, setCookie, signSession, verifySession } from './tokens.js';
import { clientKey, createMeter } from './usage.js';
import { joinDemo } from './join.js';

// The Durable Object classes the Wrangler configs name (spec F "Interfaces").
export { Party } from './party/object.js';
export { Usage } from './usage.js';
export { Codes } from './codes.js';

const SITES = new Set(['demo', 'table', 'staging']);
const METHODS = new Set(['GET', 'HEAD']);
// The maintenance page's own files stay served during maintenance (E2-AC3), and with them the fan notice every
// page carries (spec N2-AC1: /js/notice.js and /css/notice.css); the holding app serves the same files.
const MAINTENANCE_FILES = /^\/(?:site\.css|favicon\.svg|fonts\/[^/]+|js\/notice\.js|css\/notice\.css)$/;
// The holding app (F1-AC8): its two pages, each read from its file, and the files they use; nothing else.
// The party API (spec F "HTTP routes"): path, method, the action the Party object runs, and who may call it.
// `session`: needs a valid cookie for the party; `gm`: and the GM role; `upgrade`: a WebSocket upgrade request.
// The id must be 64 lowercase hex characters, so a path with any other id matches no route (404) and never reaches
// idFromString (F3-AC2).
const API_METHODS = new Set(['GET', 'POST', 'DELETE']);
// The library routes (spec H3) and the characters routes (spec U4) also take PUT; they exist on the table app only.
const LIBRARY_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE']);
const API = [
  { re: /^\/api\/parties$/, method: 'POST', action: 'create' },
  { re: /^\/api\/parties\/([0-9a-f]{64})\/session$/, method: 'POST', action: 'session' },
  { re: /^\/api\/parties\/([0-9a-f]{64})\/me$/, method: 'GET', action: 'me', session: true },
  { re: /^\/api\/parties\/([0-9a-f]{64})\/(links\/(?:gm|invite))$/, method: 'POST', session: true, gm: true },
  { re: /^\/api\/parties\/([0-9a-f]{64})$/, method: 'DELETE', action: 'delete', session: true, gm: true },
  // The party code (spec J1-AC2, AC3): the GM's only
  { re: /^\/api\/parties\/([0-9a-f]{64})\/code$/, method: 'GET', action: 'code', session: true, gm: true },
  {
    re: /^\/api\/parties\/([0-9a-f]{64})\/code\/reset$/,
    method: 'POST',
    action: 'code/reset',
    session: true,
    gm: true,
  },
  { re: /^\/api\/parties\/([0-9a-f]{64})\/ws$/, method: 'GET', action: 'ws', session: true, upgrade: true },
];
// /p/<id> is the tracker in party mode; /b/<id> the DM board (spec H4-AC2). Each serves its page's index file.
const PARTY_PAGE = /^\/([pb])\/[0-9a-f]{64}$/;
const PARTY_PAGES = { p: '/tracker/', b: '/board/' };
// Files only the table serves (spec H "Interfaces"): the demo answers 404 for them.
const TABLE_ONLY = /^\/(?:table\/|(?:library|tracker)\/table(?:\.html)?$)/;
const DCC_HEADER = /^x-dcc-/i;
// Lead decision, review-F3 3: no /api/ response is ever stored by a cache, on any site (no-transform stays, E1-AC5).
const API_CACHE = 'no-store, no-transform';

const MAINTENANCE_PAGE = { page: '/maintenance.html', retry: '3600' };
const HOLDING_PAGES = new Map([
  ['/', '/holding.html'],
  ['/maintenance.html', '/maintenance.html'],
]);

// Copy into a new Response so the headers are mutable, drop any CORS header (E1-AC3) and any internal X-DCC-*
// header from the Party object, then set E1's headers, which replace any value from the assets binding (E1-AC2).
function finish(site, response, extra = {}) {
  const out = new Response(response.body, response);
  for (const name of [...out.headers.keys()]) {
    if (name.toLowerCase().startsWith('access-control-') || DCC_HEADER.test(name)) out.headers.delete(name);
  }
  for (const [name, value] of Object.entries({ ...securityHeaders(site), ...extra })) out.headers.set(name, value);
  return out;
}

// Spec D1-AC2: env.REDIRECT_HOSTS (comma-separated host names) lists hosts that only redirect: 301 to the same
// path and query on env.ORIGIN, for every method, with the E1 headers. Unset or empty: null, nothing changes.
function redirectMoved(request, env) {
  if (!env.REDIRECT_HOSTS) return null;
  const url = new URL(request.url);
  const hosts = String(env.REDIRECT_HOSTS)
    .split(',')
    .map((h) => h.trim().toLowerCase());
  if (!hosts.includes(url.hostname)) return null;
  const target = String(env.ORIGIN).replace(/\/+$/, '') + url.pathname + url.search;
  return finish(env.SITE, new Response(null, { status: 301 }), { Location: target });
}

// Short generic bodies only (E2-AC5): never the request, a token or a reason.
function text(site, body, status, extra) {
  return finish(site, new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }), extra);
}

// API errors are {"error":"<code>"} (spec F "HTTP routes").
function json(site, status, body, extra) {
  return finish(
    site,
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
    extra,
  );
}

// The request body as text, or null when it is over `max` bytes (read no further than that).
async function readBody(request, max) {
  const chunks = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      size += r.value.byteLength;
      if (size > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(r.value);
    }
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

// The value of one cookie, or null.
function readCookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

const isApiPath = (request) => new URL(request.url).pathname.startsWith('/api/');
const isUpgrade = (request) => String(request.headers.get('Upgrade')).toLowerCase() === 'websocket';
const isJson = (request) =>
  (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() === 'application/json';

export function createHandler(deps = {}) {
  const fetchKeys = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const keyStores = new Map(); // per team domain, kept for the life of the isolate
  const sessionKeys = new Map(); // per SESSION_KEY value, kept for the life of the isolate
  // The usage cap (F4-AC9, AC10): this isolate's request count and its cached busy flag. A no-op without USAGE.
  const meter = createMeter({ now });

  // The session CryptoKey, or null when SESSION_KEY is unusable (missing, not base64url, under 32 bytes).
  function sessionKey(b64) {
    if (!sessionKeys.has(b64))
      sessionKeys.set(
        b64,
        importSessionKey(b64).catch(() => null),
      );
    return sessionKeys.get(b64);
  }

  function keyStoreFor(teamDomain) {
    if (!keyStores.has(teamDomain)) keyStores.set(teamDomain, createKeyStore({ teamDomain, fetch: fetchKeys, now }));
    return keyStores.get(teamDomain);
  }

  async function handle(request, env, ctx) {
    let res;
    try {
      meter.count(env, ctx);
      res = await route(request, env, ctx);
    } catch {
      // A thrown error would let Cloudflare answer with no E1 headers; answer a generic 500 instead.
      res = text(SITES.has(env?.SITE) ? env.SITE : undefined, 'Server error', 500);
    }
    // Every response here is a fresh Response from finish(), so its headers can be changed.
    if (isApiPath(request)) res.headers.set('Cache-Control', API_CACHE);
    return res;
  }
  // A cron run is a Worker invocation too: it is counted like a request (review-F4 M2).
  handle.count = (env, ctx) => meter.count(env, ctx);
  return handle;

  async function route(request, env, ctx) {
    const site = env.SITE;
    if (!SITES.has(site)) return text(site, 'Server error', 500); // E2-AC4: fails closed
    const moved = redirectMoved(request, env);
    if (moved) return moved; // spec D1-AC2: an old host redirects before Access, routing or storage
    const isTable = env.APP === 'table';
    if (isTable && site === 'demo') return text(site, 'Server error', 500); // the table app needs Access

    let who = null;
    if (site !== 'demo') {
      // E3: Access first, on every request, static files included.
      const teamDomain = env.ACCESS_TEAM_DOMAIN;
      const aud = env.ACCESS_AUD;
      if (!teamDomain || !aud) return text(site, 'Forbidden', 403);
      const result = await verifyAccessJwt(request.headers.get('Cf-Access-Jwt-Assertion'), {
        teamDomain,
        aud,
        keyStore: keyStoreFor(teamDomain),
        now,
      });
      if (!result.ok) return text(site, 'Forbidden', 403);
      if (isTable) {
        // H1-AC3: the table app needs the token's email (trimmed, lower-cased, at most 254 characters) on every
        // route, pages included.
        who = identity(result.email);
        if (!who.ok) return text(site, 'Forbidden', 403);
        who.exp = result.exp; // H2-AC8: the token's exp (seconds), for the table's sockets
      }
    }

    const { pathname } = new URL(request.url);
    const api = (env.APP === 'demo' || isTable) && pathname.startsWith('/api/');
    // H3-AC1, U4: the library and characters routes are the table's only; the demo answers 404 for /api/library and
    // /api/characters, whatever the method.
    const tableOnly = isLibraryPath(pathname) || isCharactersPath(pathname);
    if (env.APP === 'demo' && tableOnly) return json(site, 404, { error: 'not_found' });
    const methods = isTable && tableOnly ? LIBRARY_METHODS : API_METHODS;
    if (!(api ? methods : METHODS).has(request.method)) {
      return api
        ? json(site, 405, { error: 'method' }, { Allow: [...methods].join(', ') })
        : text(site, 'Method not allowed', 405, { Allow: 'GET, HEAD' });
    }

    // E2-AC3 maintenance, or (F4-AC10) the usage cap: pages answer 503 with the maintenance or busy page, whose own
    // files are still served. While busy the API decides for itself (only new parties and sockets are refused).
    const hold = env.MAINTENANCE === 'on' ? MAINTENANCE_PAGE : await meter.hold(env, api);
    if (hold && !MAINTENANCE_FILES.test(pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL(hold.page, request.url)));
      return finish(site, new Response(page.body, { status: 503, headers: page.headers }), {
        'Retry-After': hold.retry,
      });
    }

    if (isTable)
      return finish(site, await tableApp(request, env, { email: who.email, exp: who.exp, now: now(), readBody }));

    if (env.APP !== 'demo') {
      // F1-AC8: the holding app. The holding page moved from /index.html to /holding.html and is served at /.
      // A page is read with a bare request (method only), as the maintenance page is: forwarding the incoming request
      // got a 307 to the extensionless path from the assets binding in wrangler dev, which the holding app refuses.
      const file = HOLDING_PAGES.get(pathname);
      if (file)
        return finish(
          site,
          await env.ASSETS.fetch(new Request(new URL(file, request.url), { method: request.method })),
        );
      if (!MAINTENANCE_FILES.test(pathname)) return text(site, 'Not found', 404);
    }

    if (api) return party(request, env, site, pathname, ctx);
    if (TABLE_ONLY.test(pathname)) return text(site, 'Not found', 404);
    const page = PARTY_PAGE.exec(pathname);
    if (page) {
      // GET /p/<id> or /b/<id>: the tracker or the board page, with no party lookup (the page opens the party).
      return finish(
        site,
        await env.ASSETS.fetch(new Request(new URL(PARTY_PAGES[page[1]], request.url), { method: request.method })),
      );
    }
    return finish(site, await env.ASSETS.fetch(request));
  }

  // The party API (spec F3-AC2, AC3, AC5, AC10). Every check here comes before any party lookup: the Origin on
  // every POST, DELETE and upgrade (403), the content type (415), the body size (413), the id's shape (404) and the
  // session cookie (401; 403 for a GM-only route). The Party object then gets the checked identity in X-DCC-*
  // headers and never sees the cookie.
  async function party(request, env, site, pathname, ctx) {
    // Lead decision, review-F3 6: a SESSION_KEY that is missing or shorter than 32 bytes stops the whole API before
    // any route, cookie or party lookup.
    const key = await sessionKey(env.SESSION_KEY);
    if (!key) return json(site, 500, { error: 'config' });
    if (pathname === '/api/join') {
      // Spec J1-AC4: join by the short party code (src/worker/join.js)
      const { res, extra } = await joinDemo(request, env, { key, meter, ctx, readBody });
      return finish(site, res, extra);
    }
    const route = API.find(
      (r) => r.method === request.method && r.re.test(pathname) && (!r.upgrade || isUpgrade(request)),
    );
    if (!route) return json(site, 404, { error: 'not_found' });
    const [, partyId, links] = route.re.exec(pathname);
    const action = route.action || links;
    const changes = request.method !== 'GET' || action === 'ws';
    if (changes && !(env.ORIGIN && request.headers.get('Origin') === env.ORIGIN)) {
      return json(site, 403, { error: 'origin' });
    }
    let body = '';
    if (request.method !== 'GET') {
      if (!isJson(request)) return json(site, 415, { error: 'content_type' });
      body = await readBody(request, MAX_BODY_BYTES);
      if (body === null) return json(site, 413, { error: 'too_big' });
    }

    const headers = new Headers();
    const init = { method: request.method === 'GET' ? 'GET' : 'POST', headers };
    if (action === 'session') {
      const parsed = parseSessionBody(body);
      if (!parsed.ok) return json(site, 400, { error: parsed.code });
      init.body = JSON.stringify(parsed.value);
      headers.set('Content-Type', 'application/json');
    }
    if (route.session || action === 'session') {
      // On `session` the cookie is optional: a valid one lets the object reuse that seat (review-F3 decision 2).
      const s = await verifySession(readCookie(request, cookieName(partyId)), partyId, key);
      if (route.session && !s.ok) return json(site, 401, { error: 'signed_out' });
      if (route.gm && s.role !== 'gm') return json(site, 403, { error: 'forbidden' });
      if (s.ok) {
        headers.set('X-DCC-Role', s.role);
        headers.set('X-DCC-Seat', s.seat);
        headers.set('X-DCC-Epoch', String(s.epoch));
      }
    }
    // The client, for the per-client miss count (review-F3 decision 1) and the creation limit: an HMAC keyed by
    // SESSION_KEY of the address, or of its /64 for IPv6 (review-F4 decision 4). `headers` is new, so a client can't
    // send this header itself; it is always set here. No address reaches a Durable Object in clear.
    const client =
      action === 'session' || action === 'create' ? await clientKey(key, request.headers.get('CF-Connecting-IP')) : '';
    if (action === 'session') headers.set('X-DCC-Client', client);
    if (route.upgrade) headers.set('Upgrade', 'websocket');

    let id;
    try {
      id = action === 'create' ? env.PARTY.newUniqueId() : env.PARTY.idFromString(partyId);
    } catch {
      return json(site, 404, { error: 'not_found' }); // a well-shaped id this namespace never issued
    }
    // A 101 keeps its WebSocket through finish() (the Response copy carries `webSocket`).
    // The usage cap (F4-AC9, AC10) answers for the object when the site is busy (503 `busy` for a new party or a
    // socket), when this address made 10 parties in the hour (429 `rate`), when 300 parties were made site-wide
    // today (503 `busy`), or when the call hits a daily limit.
    const res = await meter.callParty(
      env,
      ctx,
      action,
      (name, over) => env.PARTY.get(id).fetch(`https://party/${name}`, over || init),
      client,
    );

    // The object may ask for a session cookie (signed here) or for the cookie to be cleared.
    const name = cookieName(id.toString());
    const extra = {};
    const grant = res.headers.get('X-DCC-Session');
    if (grant) {
      const [role, seat, epoch] = grant.split('.');
      const value = await signSession({ partyId: id.toString(), role, seat, epoch: Number(epoch) }, key);
      extra['Set-Cookie'] = setCookie(name, value);
    }
    if (res.headers.get('X-DCC-Clear-Session')) extra['Set-Cookie'] = clearCookie(name);
    return finish(site, res, extra);
  }
}

const handle = createHandler();
export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
  // The cron trigger: the admin delete (spec F3-AC16, src/worker/admin.js); does nothing unless the secret is set.
  // Each run is counted as a Worker request (review-F4 M2).
  scheduled(controller, env, ctx) {
    handle.count(env, ctx);
    ctx.waitUntil(adminDelete(env));
  },
};
