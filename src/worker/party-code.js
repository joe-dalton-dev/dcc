// The short party code (spec Workstream J, "Decisions"). Plain ES module, Web APIs only, no dependencies.
// 8 characters from the Crockford base32 alphabet without I, L, O, U, shown as XXXX-XXXX: 40 bits from
// crypto.getRandomValues. Input is case-insensitive, ignores spaces and hyphens, and reads I/L as 1 and O as 0.
// The Party object keeps the code itself (normalised, no hyphen); the lookup index (src/worker/codes.js) keeps only
// SHA-256 of the normalised code. Nothing here logs.
import { hashSecret } from './tokens.js';

export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 8;
const CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** A new code: 8 characters, 5 random bits each (40 bits), from crypto.getRandomValues. Normalised (no hyphen). */
export function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 31]; // 256 is a multiple of 32: every character equally likely
  return out;
}

/**
 * The code as typed, normalised: upper case, spaces and hyphens dropped, I and L read as 1 and O as 0. The 8
 * characters of a code, or null when the text can't be one.
 */
export function normaliseCode(text) {
  if (typeof text !== 'string') return null;
  const t = text
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  return CODE.test(t) ? t : null;
}

/** The code as shown: XXXX-XXXX. Anything that is not a code gives ''. */
export function formatCode(code) {
  const c = normaliseCode(code);
  return c ? `${c.slice(0, 4)}-${c.slice(4)}` : '';
}

/** The lookup index's key: SHA-256 of the normalised code, lowercase hex. */
export function hashCode(code) {
  return hashSecret(code);
}
