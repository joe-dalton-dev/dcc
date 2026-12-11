// Link secrets and party session cookies (spec F3, "Interfaces", "HTTP routes"). Plain ES module, Web APIs only
// (crypto, atob, btoa, TextEncoder), so it runs in Workers and in Node. Nothing here logs or throws on bad input.
//   Cookie value: 1.<g|p>.<seat>.<epoch>.<sig>, sig = base64url HMAC-SHA-256 of `1|partyId|<g|p>|seat|epoch`.

const LETTER = { gm: 'g', player: 'p' };
const ROLE = { g: 'gm', p: 'player' };
const PARTY_ID = /^[0-9a-f]{64}$/;
const SEAT = /^[A-Za-z0-9_-]{1,64}$/;
const EPOCH = /^[1-9][0-9]{0,14}$/;
const SIG = /^[A-Za-z0-9_-]{43}$/;
const HMAC = { name: 'HMAC', hash: 'SHA-256' };
const MAX_AGE = 34560000; // 400 days; the link epoch, not the cookie age, ends a session

function toBase64url(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromBase64url(text) {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
const utf8 = (s) => new TextEncoder().encode(s);

/** 16 random bytes from crypto.getRandomValues, as base64url (22 characters). */
export function newSecret() {
  return toBase64url(crypto.getRandomValues(new Uint8Array(16)));
}

/** SHA-256 of the secret's UTF-8 bytes, lowercase hex. */
export async function hashSecret(secret) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(secret)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time string comparison (time depends only on the lengths). Non-strings are never equal. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const n = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  return diff === 0;
}

export const MIN_SESSION_KEY_BYTES = 32;
const KEY_TEXT = /^[A-Za-z0-9_-]+$/;

/**
 * The session key (32 random bytes, base64url) as an HMAC SHA-256 CryptoKey, or null when the value is missing, isn't
 * base64url, or decodes to fewer than 32 bytes (lead decision, review-F3 6: the Worker then answers 500 `config`).
 */
export async function importSessionKey(b64) {
  if (typeof b64 !== 'string' || !KEY_TEXT.test(b64) || b64.length % 4 === 1) return null;
  const raw = fromBase64url(b64);
  if (raw.length < MIN_SESSION_KEY_BYTES) return null;
  return crypto.subtle.importKey('raw', raw, HMAC, false, ['sign', 'verify']);
}

const macInput = (partyId, letter, seat, epoch) => utf8(`1|${partyId}|${letter}|${seat}|${epoch}`);

/** The cookie value for a seat: 1.<g|p>.<seat>.<epoch>.<sig>. */
export async function signSession({ partyId, role, seat, epoch }, key) {
  const letter = LETTER[role];
  const sig = new Uint8Array(await crypto.subtle.sign(HMAC, key, macInput(partyId, letter, seat, epoch)));
  return `1.${letter}.${seat}.${epoch}.${toBase64url(sig)}`;
}

/** { ok: true, role, seat, epoch } for a value signed for this party under this key, else { ok: false }. */
export async function verifySession(value, partyId, key) {
  const parts = typeof value === 'string' ? value.split('.') : [];
  const [version, letter, seat, epoch, sig] = parts;
  const shaped =
    parts.length === 5 &&
    version === '1' &&
    Object.hasOwn(ROLE, letter) &&
    SEAT.test(seat) &&
    EPOCH.test(epoch) &&
    SIG.test(sig) &&
    PARTY_ID.test(partyId);
  // The shape checks above leave nothing for atob to refuse; a bad key refuses rather than throws.
  const good =
    shaped &&
    (await crypto.subtle
      .verify(HMAC, key, fromBase64url(sig), macInput(partyId, letter, seat, epoch))
      .catch(() => false));
  return good ? { ok: true, role: ROLE[letter], seat, epoch: Number(epoch) } : { ok: false };
}

export function cookieName(partyId) {
  return `__Host-dcc-${partyId}`;
}

export function setCookie(name, value) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}`;
}

export function clearCookie(name) {
  return `${name}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}
