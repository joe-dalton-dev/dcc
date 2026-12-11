// Cloudflare Access token check (spec E3). Plain ES module, Web APIs only (crypto.subtle, atob, TextDecoder),
// so it runs in Workers and in Node. No dependencies.

const KEY_TTL_MS = 10 * 60 * 1000; // E3-AC3: the key set is kept for 10 minutes
const REFETCH_MS = 60 * 1000; // E3-AC3: an unknown kid refetches at most once per 60 seconds
const CLOCK_SKEW_S = 60; // E3-AC2: nbf and iat may be at most 60 s in the future
const ALGORITHM = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

// The team's key set, per isolate. A failed or malformed fetch leaves an empty set (fails closed).
// The set is kept for 10 minutes even when empty; an unknown kid may refetch it once per 60 seconds.
export function createKeyStore({ teamDomain, fetch, now }) {
  let keys = new Map();
  let expires = -Infinity; // when the kept set expires; the first getKey loads it
  let nextRefetch = -Infinity; // earliest time an unknown kid may trigger another fetch

  async function load() {
    expires = now() + KEY_TTL_MS;
    try {
      const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
      if (!res.ok) throw new Error('key set fetch failed');
      const { keys: list } = await res.json();
      const loaded = new Map();
      for (const jwk of list) {
        // The whole JWK goes to importKey, so its kty, alg, use and key_ops are checked too. n and e must be
        // strict base64url (importKey alone accepts an empty or garbled n). A key that fails is skipped; the
        // others stay usable.
        try {
          base64urlBytes(jwk.n);
          base64urlBytes(jwk.e);
          loaded.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, ALGORITHM, false, ['verify']));
        } catch {}
      }
      keys = loaded;
    } catch {
      keys = new Map();
    }
  }

  return {
    async getKey(kid) {
      if (now() >= expires) {
        await load();
      } else if (!keys.has(kid) && now() >= nextRefetch) {
        nextRefetch = now() + REFETCH_MS;
        await load();
      }
      return keys.get(kid) ?? null;
    },
  };
}

// Strict base64url (no padding, no other characters) to bytes. Throws on anything else.
function base64urlBytes(part) {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) throw new Error('bad base64url');
  const binary = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

const decodeJson = (part) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(base64urlBytes(part)));

// `now` is a clock: a function returning the current time in milliseconds (the same clock as the key store).
// Resolves to { ok: true, email, exp } or { ok: false, reason }. Never throws, never logs.
export async function verifyAccessJwt(token, { teamDomain, aud, keyStore, now }) {
  const refuse = (reason) => ({ ok: false, reason });
  try {
    if (typeof token !== 'string') return refuse('missing');
    const parts = token.split('.');
    if (parts.length !== 3) return refuse('malformed');
    const header = decodeJson(parts[0]);
    const payload = decodeJson(parts[1]);
    const signature = base64urlBytes(parts[2]);
    if (header.alg !== 'RS256') return refuse('alg');
    const key = await keyStore.getKey(header.kid);
    if (!key) return refuse('kid');
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    if (!(await crypto.subtle.verify(ALGORITHM, key, signature, signed))) return refuse('signature');
    if (payload.iss !== `https://${teamDomain}`) return refuse('iss');
    if (![].concat(payload.aud).includes(aud)) return refuse('aud');
    const seconds = now() / 1000;
    if (!(typeof payload.exp === 'number' && payload.exp > seconds)) return refuse('exp');
    for (const claim of ['nbf', 'iat']) {
      if (claim in payload && !(typeof payload[claim] === 'number' && payload[claim] <= seconds + CLOCK_SKEW_S)) {
        return refuse(claim);
      }
    }
    return { ok: true, email: payload.email, exp: payload.exp };
  } catch {
    return refuse('malformed');
  }
}
