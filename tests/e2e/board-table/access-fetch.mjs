// Test only (SPEC H "H coverage and tests": "The test Access setup (a local key pair and ACCESS_* pointing at a local
// key server) lives only in test configs and is never in wrangler/*.json"). Imported first by access-entry.mjs, so it
// runs before src/worker/index.js is evaluated: the runtime's fetch answers the Access key-set URL
// https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs with the run's public key (the TEST_ACCESS_JWKS var, written by
// test_board_table.py into a .dev.vars outside the repository) and passes every other request on unchanged. This is
// the "local key server": nothing leaves the machine for the key set. Nothing here reads the implementation.
const realFetch = globalThis.fetch;
const keys = { url: null, body: null };

/** Called by access-entry.mjs on every request, with that request's env. */
export function useKeys(env) {
  keys.url = env && env.ACCESS_TEAM_DOMAIN ? `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs` : null;
  keys.body = env && typeof env.TEST_ACCESS_JWKS === 'string' ? env.TEST_ACCESS_JWKS : null;
}

globalThis.fetch = function fetchWithTestKeys(input, init) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
  if (keys.url && keys.body && url === keys.url) {
    return Promise.resolve(new Response(keys.body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  return realFetch.call(globalThis, input, init);
};
