// Test-only harness: the table app (wrangler/table.json, APP=table) running locally in workerd through Wrangler's
// `unstable_startWorker`, with a test Access key set (SPEC H "coverage and tests": "The test Access setup (a local key
// pair and ACCESS_* pointing at a local key server) lives only in test configs and is never in wrangler/*.json").
//
// The Worker's only outbound request, https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs (E3-AC3), is answered by
// `dev.outboundService` with the public half of an RSA key made here for this run; every other outbound request is
// answered 502 and recorded, so nothing reaches the network. The repository's D1 migrations are applied to a local
// state folder first (`wrangler d1 migrations apply DB --local`), so the Worker meets the schema the deploy job gives
// it (H7-AC6). Overrides, as `wrangler dev --var` would: ORIGIN (the local URL, so the browser's Origin matches) and
// the secret GM_EMAILS (test addresses only). Nothing here reads the implementation.
//
// Usage: node tests/support/table-dev.mjs --port <n> --state <dir> --gm <a,b> --emails <a,b,c> [--config <file>]
// Prints one line `DCC-READY <json>` when ready, json { "url", "tokens": { <email>: <Access JWT valid 2 h> }, "aud" },
// then serves until SIGTERM or SIGINT; `DCC-OUTBOUND <json>` lines name refused outbound requests. Wrangler's own
// output (warnings) is on the same streams and is ignored by readers.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, createSign, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unstable_startWorker } from 'wrangler';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const port = Number(arg('port', '0'));
const state = resolve(arg('state', join(ROOT, '.wrangler-test-state')));
const config = resolve(ROOT, arg('config', 'wrangler/table.json'));
const gm = arg('gm', '');
const emails = arg('emails', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (!port) throw new Error('--port is required (ORIGIN is set from it)');
const BASE = `http://localhost:${port}`;
const raw = JSON.parse(readFileSync(config, 'utf8'));
const TEAM = raw.vars.ACCESS_TEAM_DOMAIN;
const AUD = raw.vars.ACCESS_AUD;
const CERTS = `https://${TEAM}/cdn-cgi/access/certs`;

// ---- the test key pair and tokens (RS256, as Access signs them)
const KID = `test-${randomUUID().slice(0, 8)}`;
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };
const b64url = (buf) => Buffer.from(buf).toString('base64url');
function token(email) {
  const sec = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: 'RS256', kid: KID, typ: 'JWT' }));
  const p = b64url(
    JSON.stringify({
      aud: [AUD],
      email,
      exp: sec + 7200,
      iat: sec,
      nbf: sec - 5,
      iss: `https://${TEAM}`,
      type: 'app',
      sub: randomUUID(),
    }),
  );
  const s = createSign('RSA-SHA256').update(`${h}.${p}`).sign(privateKey);
  return `${h}.${p}.${b64url(s)}`;
}

// ---- a copy of the config for this run, in the state folder: paths made absolute, ORIGIN the local URL (as the
// board and party suites pass `--var ORIGIN:<local url>` to wrangler dev), so the browser's Origin passes the
// exact-origin check. Only this copy changes; wrangler/*.json is read, never written.
const cfgDir = dirname(config);
const run = structuredClone(raw);
run.main = resolve(cfgDir, raw.main);
if (run.assets?.directory) run.assets.directory = resolve(cfgDir, raw.assets.directory);
for (const d of run.d1_databases || []) if (d.migrations_dir) d.migrations_dir = resolve(cfgDir, d.migrations_dir);
delete run.routes;
delete run.triggers;
run.vars = { ...raw.vars, ORIGIN: BASE };
mkdirSync(state, { recursive: true });
const runConfig = join(state, 'wrangler.test-run.json');
writeFileSync(runConfig, JSON.stringify(run, null, 2));

// ---- migrations to the local D1 in the state folder
const wrangler = join(ROOT, 'node_modules', '.bin', 'wrangler');
execFileSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '-c', runConfig, '--persist-to', state], {
  cwd: ROOT,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
});

const worker = await unstable_startWorker({
  config: runConfig,
  bindings: {
    // the secret, as `wrangler secret put GM_EMAILS` would give it (never in a config file)
    GM_EMAILS: { type: 'secret_text', value: gm },
  },
  dev: {
    server: { hostname: 'localhost', port },
    inspector: false,
    persist: state,
    watch: false,
    liveReload: false,
    logLevel: 'warn',
    outboundService: async (request) => {
      if (request.url === CERTS) {
        return new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      process.stdout.write(`DCC-OUTBOUND ${JSON.stringify({ outbound: request.url })}\n`);
      return new Response('no network in tests', { status: 502 });
    },
  },
});
await worker.ready;
const base = BASE;
const tokens = Object.fromEntries(emails.map((e) => [e, token(e)]));
process.stdout.write(`DCC-READY ${JSON.stringify({ url: base, aud: AUD, tokens })}\n`);

const stop = async () => {
  try {
    await worker.dispose();
  } finally {
    process.exit(0);
  }
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
