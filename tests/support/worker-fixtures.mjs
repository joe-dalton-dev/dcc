// Shared test fixtures for the Worker unit tests (SPEC workstream E). Test-only; no network.
// Every expected value here is copied from docs/SPEC.md "Workstream E", never from the implementation.
import assert from 'node:assert/strict';

// ---------------------------------------------------------------- E1 headers, word for word from the spec
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'sha256-UP0QZg7irvSMvOBz9mH2PIIE28+57UiavRfeVea0l3g='; img-src 'self' data:; font-src 'self'; connect-src 'self'; " +
  "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; require-trusted-types-for 'script'; " +
  'upgrade-insecure-requests';

export const BASE_HEADERS = Object.freeze({
  'Content-Security-Policy': CSP,
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy':
    'accelerometer=(), browsing-topics=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
});
export const PRIVATE_EXTRA = Object.freeze({
  'Cache-Control': 'no-store, no-transform',
  'X-Robots-Tag': 'noindex, nofollow',
});
// E1-AC5 (added 10 Dec 2026 by the lead): no-transform everywhere, so the edge never rewrites a page.
export const DEMO_EXTRA = Object.freeze({ 'Cache-Control': 'public, max-age=0, must-revalidate, no-transform' });
// Lead decision 3 from review-F3 (SPEC F3, 11 Dec 2026): every `/api/` response carries `Cache-Control: no-store` on
// every site; with E1-AC5 (no-transform on every response) that is `no-store, no-transform`, as on the private sites.
export const API_CACHE = 'no-store, no-transform';
export const expectedHeaders = (site, { api = false } = {}) => {
  const want =
    site === 'table' || site === 'staging' ? { ...BASE_HEADERS, ...PRIVATE_EXTRA } : { ...BASE_HEADERS, ...DEMO_EXTRA };
  if (api) want['Cache-Control'] = API_CACHE;
  return want;
};
/** Whether a label names an /api/ path ("/api/..." or "METHOD /api/..."). */
export const isApiLabel = (label) => /(^|\s)\/api\//.test(String(label));

/**
 * E1-AC1..AC3 on a Response: every expected header with its exact value, and no Access-Control-* header. An /api/
 * response (opts.api, or a label that names an /api/ path) must carry Cache-Control no-store (review-F3 decision 3).
 */
export function assertE1(res, site, label = '', { api = isApiLabel(label) } = {}) {
  const want = expectedHeaders(site, { api });
  for (const [name, value] of Object.entries(want)) {
    assert.equal(res.headers.get(name), value, `${label} status ${res.status}: header ${name}`);
  }
  assertNoCors(res, label);
}
export function assertNoCors(res, label = '') {
  const cors = [...res.headers.keys()].filter((k) => k.toLowerCase().startsWith('access-control-'));
  assert.deepEqual(cors, [], `${label} status ${res.status}: no Access-Control-* header`);
}

// ---------------------------------------------------------------- Access settings (E4-AC5 values)
export const TEAM = 'little-flower-b346.cloudflareaccess.com';
export const AUD_TABLE = 'e5561b155be14e542934c6de159821740365bd762f4ca140c6fca54c7a3808df';
export const AUD_STAGING = '9e38f543c8e77683c37e3954e0f608fbf449ea4376e85e9dcf914f4a96ec7070';
export const CERTS_URL = `https://${TEAM}/cdn-cgi/access/certs`;
export const EMAIL = 'gm@example.test';

// A fixed "now" far from the real clock, so an implementation that reads Date.now() instead of the injected now() fails.
export const NOW = Date.UTC(2031, 0, 1, 12, 0, 0);
export const SEC = Math.floor(NOW / 1000);
/** A mutable clock: clock.now() is what gets injected; clock.t is moved by the tests. */
export function makeClock(t = NOW) {
  const clock = { t, now: () => clock.t, advance: (ms) => (clock.t += ms) };
  return clock;
}

// ---------------------------------------------------------------- JWT helpers
export const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
export const b64json = (obj) => b64url(Buffer.from(JSON.stringify(obj), 'utf8'));
export const b64text = (s) => b64url(Buffer.from(s, 'utf8'));

const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

/** A fresh RSA key pair with its public JWK as Access publishes it (kid, kty, alg, use, n, e). */
export async function genKey(kid) {
  const pair = await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    kid,
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    jwk: { kid, kty: 'RSA', alg: 'RS256', use: 'sig', n: j.n, e: j.e },
  };
}

/** RS256-sign the exact signing input `${h}.${p}` (both already encoded) and return the compact token. */
export async function signRaw(h, p, privateKey) {
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(sig)}`;
}

/** Valid Access claims at `sec` (seconds); `over` replaces or (with undefined) removes claims. */
export function claims(over = {}, { sec = SEC, aud = AUD_TABLE } = {}) {
  return {
    aud: [aud],
    email: EMAIL,
    exp: sec + 3600,
    iat: sec,
    nbf: sec,
    iss: `https://${TEAM}`,
    type: 'app',
    identity_nonce: 'n0nce',
    sub: '7335d417-61da-459d-899c-0a01c76a2f94',
    country: 'US',
    ...over,
  };
}

/** A signed token. header defaults to { alg: RS256, kid: key.kid, typ: JWT }; `header` overrides (undefined removes). */
export async function token(key, over = {}, header = {}, opts = {}) {
  const h = b64json({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header });
  return signRaw(h, b64json(claims(over, opts)), key.privateKey);
}

// ---------------------------------------------------------------- fake certs endpoint (deps.fetch)
const urlOf = (input) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

/** A fake fetch for the Access key set. state.mode: ok | reject | status | notjson | nokeys | keysnotarray | badjwk. */
export function certs(teamDomain, keys) {
  const state = { keys, calls: [], wrongUrls: [], mode: 'ok', status: 500 };
  const fetch = async (input, init) => {
    const url = urlOf(input);
    state.calls.push(url);
    if (url !== `https://${teamDomain}/cdn-cgi/access/certs`) {
      state.wrongUrls.push(url);
      return new Response('not found', { status: 404 });
    }
    const json = (o, status = 200) =>
      new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
    switch (state.mode) {
      case 'reject':
        throw new TypeError('fetch failed');
      case 'status':
        return json({ keys: state.keys.map((k) => k.jwk) }, state.status);
      case 'notjson':
        return new Response('<html>oops</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      case 'nokeys':
        return json({ public_cert: { kid: 'x', cert: 'x' } });
      case 'keysnotarray':
        return json({ keys: { kid: state.keys[0] && state.keys[0].kid } });
      case 'badjwk':
        return json({ keys: state.keys.map((k) => ({ kid: k.kid, kty: 'RSA', alg: 'RS256', use: 'sig' })) });
      default:
        return json({ keys: state.keys.map((k) => k.jwk), public_cert: { kid: 'x', cert: 'x' }, public_certs: [] });
    }
  };
  return { fetch, state };
}

// ---------------------------------------------------------------- fake static assets binding (env.ASSETS)
export const HOLDING_BODY = '<!doctype html><title>holding</title><p>HOLDING-PAGE</p>';
export const MAINT_BODY = '<!doctype html><title>maintenance</title><p>MAINTENANCE-PAGE</p>';

/** env.ASSETS stand-in: records every call; `extra` headers go on every asset response (to prove they are replaced). */
export function assets(extra = {}) {
  const calls = [];
  const base = { 'Cache-Control': 'public, max-age=3600', 'X-Robots-Tag': 'all', ETag: '"v1"', ...extra };
  return {
    calls,
    async fetch(input, init) {
      const req = input instanceof Request ? input : new Request(urlOf(input), init);
      const pathname = new URL(req.url).pathname;
      calls.push({ url: req.url, method: req.method, pathname });
      const html = { ...base, 'Content-Type': 'text/html; charset=utf-8' };
      if (pathname === '/' || pathname === '/index.html' || pathname === '/index') {
        return new Response(HOLDING_BODY, { status: 200, headers: html });
      }
      if (pathname === '/maintenance.html' || pathname === '/maintenance') {
        return new Response(MAINT_BODY, { status: 200, headers: html });
      }
      if (pathname === '/site.css') {
        return new Response('body{}', { status: 200, headers: { ...base, 'Content-Type': 'text/css' } });
      }
      if (pathname === '/cached') return new Response(null, { status: 304, headers: base });
      return new Response('Not found', { status: 404, headers: { ...base, 'Content-Type': 'text/plain' } });
    },
  };
}

export const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });

/** Load an ES module of the implementation; tests that need it fail with a clear message if it does not load. */
export async function load(rel, from) {
  try {
    return { mod: await import(new URL(rel, from).href), error: null };
  } catch (e) {
    return { mod: null, error: e };
  }
}
export function need(loaded, name, what) {
  if (loaded.error) throw new Error(`cannot load ${what}: ${loaded.error.message}`);
  const f = loaded.mod[name];
  assert.equal(typeof f, 'function', `${what} must export function ${name}`);
  return f;
}

// ---------------------------------------------------------------- F1: a fake assets binding holding dist/site
// Every file answers `FILE:<path>`, so a test can see which file was served. Like Cloudflare's static assets with
// html_handling "auto-trailing-slash": `/` and `/dir/` serve the folder's index.html, `/dir` redirects to `/dir/`.
export const SITE_FILES = Object.freeze([
  '/index.html',
  '/holding.html',
  '/maintenance.html',
  '/site.css',
  '/favicon.svg',
  '/fonts/bungee-latin-400-normal.woff2',
  '/fonts/barlow-latin-400-normal.woff2',
  '/fonts/OFL.txt',
  '/builder/index.html',
  '/builder/builder.js',
  '/builder/builder.css',
  '/builder/pdf.css',
  '/tracker/index.html',
  '/tracker/tracker.js',
  '/tracker/tracker.css',
  '/js/dcc-rules.js',
  '/js/dom.js',
  '/vendor/html2canvas.min.js',
  '/vendor/jspdf.umd.min.js',
]);
export const fileBody = (p) => `FILE:${p}`;

export function siteAssets() {
  const calls = [];
  const files = new Set(SITE_FILES);
  const dirs = new Set(SITE_FILES.map((f) => f.slice(0, f.lastIndexOf('/') + 1)));
  const base = { 'Cache-Control': 'public, max-age=3600', ETag: '"v1"' };
  const type = (p) =>
    p.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : p.endsWith('.css')
        ? 'text/css'
        : p.endsWith('.js')
          ? 'text/javascript'
          : 'application/octet-stream';
  return {
    calls,
    async fetch(input, init) {
      const req = input instanceof Request ? input : new Request(urlOf(input), init);
      const url = new URL(req.url);
      const pathname = url.pathname;
      calls.push({ url: req.url, method: req.method, pathname });
      const file = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
      if (!files.has(file) && dirs.has(`${pathname}/`) && files.has(`${pathname}/index.html`)) {
        return new Response(null, { status: 307, headers: { ...base, Location: `${pathname}/` } });
      }
      if (!files.has(file)) {
        return new Response('Not found', { status: 404, headers: { ...base, 'Content-Type': 'text/plain' } });
      }
      return new Response(req.method === 'HEAD' ? null : fileBody(file), {
        status: 200,
        headers: { ...base, 'Content-Type': type(file) },
      });
    },
  };
}
