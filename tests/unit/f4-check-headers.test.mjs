// SPEC F4-AC11: `scripts/check-headers.mjs` passes on `/`, `/builder/`, `/tracker/` and an `/api` error response.
// Every /api/ answer carries `Cache-Control: no-store, no-transform` (review-F3 decision 3), not the demo pages'
// `public, max-age=0, must-revalidate, no-transform`, so check-headers must expect that on an /api/ URL (reading U10
// in tests/support/f4-readings.mjs) and keep checking every other URL exactly as before (E1-AC4).
// A local node:http server on 127.0.0.1 sends the headers; the script runs as a child process. The live check of the
// same four URLs against `wrangler dev` is in tests/e2e/party/test_party.py (F4-AC11).
// Every test name starts with the AC id it checks. Run: node --test tests/unit/f4-check-headers.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ctx, expectedHeaders, load, need, siteAssets } from '../support/worker-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = process.env.DCC_CHECK_HEADERS_SCRIPT || 'scripts/check-headers.mjs';
const ID = '0123456789abcdef'.repeat(4);
const API_ERROR = `/api/parties/${ID}/me`;

/** What the server sends for each path: status and headers. */
const routes = new Map();
let server;
let base;
before(async () => {
  server = http.createServer((req, res) => {
    const r = routes.get(new URL(req.url, 'http://x').pathname) || { status: 404, headers: {} };
    res.writeHead(r.status, { 'Content-Type': r.type || 'text/html; charset=utf-8', ...r.headers });
    res.end(req.method === 'HEAD' ? undefined : r.body || '<!doctype html><title>t</title>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

function run(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, out });
    });
  });
}
const apiError = (headers) => ({
  status: 401,
  type: 'application/json',
  body: '{"error":"session"}',
  headers,
});

for (const site of ['demo', 'staging', 'table']) {
  test(`F4-AC11 ${site}: an /api error response with the E1 headers and Cache-Control no-store passes (exit 0)`, async () => {
    routes.set(API_ERROR, apiError(expectedHeaders(site, { api: true })));
    const r = await run([`${base}${API_ERROR}`, site]);
    assert.equal(r.status, 0, r.out);
  });
}

test("F4-AC11 demo: an /api response with the pages' public Cache-Control fails and names Cache-Control (U10)", async () => {
  routes.set(API_ERROR, apiError(expectedHeaders('demo')));
  const r = await run([`${base}${API_ERROR}`, 'demo']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /cache-control/i);
});

test('F4-AC11 demo: an /api response missing an E1 header still fails and names it', async () => {
  const h = expectedHeaders('demo', { api: true });
  delete h['Content-Security-Policy'];
  routes.set(API_ERROR, apiError(h));
  const r = await run([`${base}${API_ERROR}`, 'demo']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /content-security-policy/i);
});

for (const p of ['/', '/builder/', '/tracker/']) {
  test(`F4-AC11 demo: the page ${p} is still checked with the pages' Cache-Control (no-store there fails)`, async () => {
    routes.set(p, { status: 200, headers: expectedHeaders('demo') });
    assert.equal((await run([`${base}${p}`, 'demo'])).status, 0);
    routes.set(p, { status: 200, headers: expectedHeaders('demo', { api: true }) });
    const r = await run([`${base}${p}`, 'demo']);
    assert.equal(r.status, 1, r.out);
  });
}

test('F4-AC11 demo: a path that only starts with "api" (/apix/) is a page, not the API', async () => {
  routes.set('/apix/', { status: 404, headers: expectedHeaders('demo') });
  assert.equal((await run([`${base}/apix/`, 'demo'])).status, 0);
});

// ---------------------------------------------------------------- the real Worker's /api error headers
const indexMod = await load('../../src/worker/index.js', import.meta.url);

test("F4-AC11 demo: the Worker's own /api error response (401 without a session) passes check-headers", async () => {
  const createHandler = need(indexMod, 'createHandler', 'src/worker/index.js');
  const env = {
    SITE: 'demo',
    APP: 'demo',
    ORIGIN: 'https://dcc.joedalton.us',
    SESSION_KEY: randomBytes(32).toString('base64url'),
    ASSETS: siteAssets(),
  };
  const res = await createHandler({ now: () => Date.UTC(2031, 0, 1) })(
    new Request(`https://dcc.joedalton.us${API_ERROR}`),
    env,
    ctx(),
  );
  assert.ok(res.status >= 400, `an error answer (${res.status})`);
  const headers = Object.fromEntries(res.headers);
  delete headers['content-length'];
  routes.set(API_ERROR, { status: res.status, type: headers['content-type'], body: await res.text(), headers });
  const r = await run([`${base}${API_ERROR}`, 'demo']);
  assert.equal(r.status, 0, r.out);
});
