// Security headers for every response (spec E1). Plain ES module, Web APIs only.

// F1-AC5: html2canvas 1.4.1 (the builder's PDF export) adds one constant <style> to its hidden copy of the page, which
// hides pseudo-elements while it draws. This is that exact text's hash (the AC5 second remedy); no other inline style
// is allowed. It changes only if the vendored html2canvas changes.
const PDF_CLONE_STYLE_HASH = 'sha256-UP0QZg7irvSMvOBz9mH2PIIE28+57UiavRfeVea0l3g=';

const COMMON = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' '" +
    PDF_CLONE_STYLE_HASH +
    "'; img-src 'self' data:; font-src 'self'; " +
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
