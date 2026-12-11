// The one Worker for all three sites (spec E1-E3). Plain ES module, Web APIs only, no dependencies.
// env.SITE: demo | table | staging. env.ASSETS: the static assets binding (dist/site).
// Table and staging: env.ACCESS_TEAM_DOMAIN and env.ACCESS_AUD. env.MAINTENANCE === 'on' turns maintenance on.
// env.APP (spec F1-AC8): 'demo' serves the demo app (home, builder, tracker); anything else, missing included, is
// 'holding': the holding page at / with its own files and the maintenance page, 404 for everything else.
import { securityHeaders } from './headers.js';
import { createKeyStore, verifyAccessJwt } from './access.js';

const SITES = new Set(['demo', 'table', 'staging']);
const METHODS = new Set(['GET', 'HEAD']);
// The maintenance page's own files stay served during maintenance (E2-AC3).
const MAINTENANCE_FILES = /^\/(?:site\.css|favicon\.svg|fonts\/[^/]+)$/;
// The holding app (F1-AC8): its two pages, each read from its file, and the files they use; nothing else.
const HOLDING_PAGES = new Map([
  ['/', '/holding.html'],
  ['/maintenance.html', '/maintenance.html'],
]);

// Copy into a new Response so the headers are mutable, drop any CORS header (E1-AC3), then set E1's headers,
// which replace any value from the assets binding (E1-AC2).
function finish(site, response, extra = {}) {
  const out = new Response(response.body, response);
  for (const name of [...out.headers.keys()]) {
    if (name.toLowerCase().startsWith('access-control-')) out.headers.delete(name);
  }
  for (const [name, value] of Object.entries({ ...securityHeaders(site), ...extra })) out.headers.set(name, value);
  return out;
}

// Short generic bodies only (E2-AC5): never the request, a token or a reason.
function text(site, body, status, extra) {
  return finish(site, new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }), extra);
}

export function createHandler(deps = {}) {
  const fetchKeys = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const keyStores = new Map(); // per team domain, kept for the life of the isolate

  function keyStoreFor(teamDomain) {
    if (!keyStores.has(teamDomain)) keyStores.set(teamDomain, createKeyStore({ teamDomain, fetch: fetchKeys, now }));
    return keyStores.get(teamDomain);
  }

  return async function handle(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch {
      // A thrown error would let Cloudflare answer with no E1 headers; answer a generic 500 instead.
      return text(SITES.has(env?.SITE) ? env.SITE : undefined, 'Server error', 500);
    }
  };

  async function route(request, env) {
    const site = env.SITE;
    if (!SITES.has(site)) return text(site, 'Server error', 500); // E2-AC4: fails closed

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
    }

    if (!METHODS.has(request.method)) return text(site, 'Method not allowed', 405, { Allow: 'GET, HEAD' });

    const { pathname } = new URL(request.url);
    if (env.MAINTENANCE === 'on' && !MAINTENANCE_FILES.test(pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL('/maintenance.html', request.url)));
      return finish(site, new Response(page.body, { status: 503, headers: page.headers }), { 'Retry-After': '3600' });
    }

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

    return finish(site, await env.ASSETS.fetch(request));
  }
}

const handle = createHandler();
export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
};
