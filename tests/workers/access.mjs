// Helpers for the table and staging projects (SPEC E1, E2, E3, F1-AC8) in the Workers runtime. Requests go through
// SELF, the real Worker (tests/workers/entry.mjs) with the project's bindings. The Access key set is served by a stub
// of the runtime's global fetch: the Worker fetches https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs (E3-AC3), and
// the stub answers that exact URL with a test RSA key and refuses anything else, so no test reaches the network.
// Tokens are RS256, signed here with crypto.subtle, the same way tests/support/worker-fixtures.mjs makes them.
// Nothing here reads the implementation.
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import { assertE1 } from '../support/worker-fixtures.mjs';

export { env };
export const TEAM = 'little-flower-b346.cloudflareaccess.com';
export const CERTS_URL = `https://${TEAM}/cdn-cgi/access/certs`;
export const EMAIL = 'gm@example.test';
export const ORIGIN_OF = {
  table: 'https://table.dcc.joedalton.us',
  staging: 'https://staging.dcc.joedalton.us',
};

const enc = new TextEncoder();
const b64url = (bytes) => {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64json = (obj) => b64url(enc.encode(JSON.stringify(obj)));

const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

/** A fresh RSA key pair with its public JWK as Access publishes it. */
export async function genKey(kid) {
  const pair = await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { kid, privateKey: pair.privateKey, jwk: { kid, kty: 'RSA', alg: 'RS256', use: 'sig', n: j.n, e: j.e } };
}

/** A signed Access token for `aud`, valid now; `over` replaces claims, `header` replaces header fields. */
export async function token(key, aud, over = {}, header = {}) {
  const sec = Math.floor(Date.now() / 1000);
  const claims = {
    aud: [aud],
    email: EMAIL,
    exp: sec + 3600,
    iat: sec,
    nbf: sec,
    iss: `https://${TEAM}`,
    type: 'app',
    sub: '7335d417-61da-459d-899c-0a01c76a2f94',
    ...over,
  };
  const h = b64json({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header });
  const p = b64json(claims);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, enc.encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(sig)}`;
}

/**
 * Replace the runtime's fetch with the Access certs endpoint for `keys`. Returns the list of URLs the Worker asked
 * for. The key set is kept by the Worker for 10 minutes (E3-AC3), so every test of a project uses the same keys.
 */
export function stubCerts(keys) {
  const calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    if (url !== CERTS_URL) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify({ keys: keys.map((k) => k.jwk) }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return calls;
}

const TEXTUAL = /^(text\/|application\/(json|javascript)|image\/svg)/;
/** The body as text for a textual type, '' for HEAD or a 101, and a byte count for anything else (fonts). */
export async function bodyText(res, method = 'GET') {
  if (method === 'HEAD' || res.status === 101) return '';
  const bytes = await res.arrayBuffer();
  if (!TEXTUAL.test(res.headers.get('Content-Type') || 'text/plain')) return `<${bytes.byteLength} bytes>`;
  return new TextDecoder().decode(bytes);
}

/**
 * A request through the real Worker for `site`; E1 (headers for that site, no Access-Control-*) is checked on every
 * response. `jwt` goes in Cf-Access-Jwt-Assertion (E3-AC1).
 */
export async function req(site, method, path, { jwt, headers, body } = {}) {
  const h = new Headers(headers || {});
  if (jwt !== undefined) h.set('Cf-Access-Jwt-Assertion', jwt);
  const res = await SELF.fetch(`${ORIGIN_OF[site]}${path}`, { method, headers: h, body });
  if (res.status !== 101) assertE1(res, site, `${method} ${path}`);
  return { res, status: res.status, text: await bodyText(res, method) };
}

/** The body of a dist/site file, read straight from the assets binding (what the Worker should pass through). */
export async function file(path) {
  const res = await env.ASSETS.fetch(new Request(`https://assets.invalid${path}`));
  return { status: res.status, text: await res.text() };
}
