// Security headers for every response (spec E1). Plain ES module, Web APIs only.

const COMMON = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; " +
    "require-trusted-types-for 'script'; upgrade-insecure-requests",
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy':
    'accelerometer=(), browsing-topics=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), ' +
    'microphone=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
};

// E1-AC5: no-transform on every response, so Cloudflare's edge never rewrites a page
// (for example, injecting the Web Analytics script, which the CSP would block).
const DEMO = {
  'Cache-Control': 'public, max-age=0, must-revalidate, no-transform',
};

// E1-AC2: the private sites are never cached or indexed.
const PRIVATE = {
  'Cache-Control': 'no-store, no-transform',
  'X-Robots-Tag': 'noindex, nofollow',
};

export function securityHeaders(site) {
  return site === 'table' || site === 'staging' ? { ...COMMON, ...PRIVATE } : { ...COMMON, ...DEMO };
}
