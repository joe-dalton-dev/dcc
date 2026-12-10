// Unit tests for SPEC E1-AC4 and the interface `scripts/check-headers.mjs <url> <site>`: exit 0 only if the response
// carries exactly the E1 headers for that site; exit 1 lists each missing or wrong header; exit 2 on bad arguments or a
// network failure. A local node:http server on 127.0.0.1 sends controllable headers; the script runs as a child
// process. Expected headers come from securityHeaders(site) in src/worker/headers.js (the module, imported).
// Every test name starts with the AC id it checks.
// Run: node --test tests/unit/check-headers.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { load, need } from '../support/worker-fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const SCRIPT = process.env.DCC_CHECK_HEADERS_SCRIPT || 'scripts/check-headers.mjs';

const headersMod = await load('../../src/worker/headers.js', import.meta.url);
const securityHeaders = (site) => need(headersMod, 'securityHeaders', 'src/worker/headers.js')(site);

/** What the server sends next: status and headers. */
const serve = { status: 200, headers: {} };
let server;
let base;
before(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(serve.status, { 'Content-Type': 'text/html; charset=utf-8', ...serve.headers });
    res.end(req.method === 'HEAD' ? undefined : '<!doctype html><title>t</title>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

/** Run the script without blocking this process's event loop (the server lives here). */
function run(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, out });
    });
  });
}
const setHeaders = (h, status = 200) => {
  serve.status = status;
  serve.headers = h;
};
const mentions = (out, name) => out.toLowerCase().includes(name.toLowerCase());

// ---------------------------------------------------------------- exit 0
for (const site of ['demo', 'table', 'staging']) {
  test(`E1-AC4: ${site}: a response with exactly the E1 headers for ${site} exits 0`, async () => {
    setHeaders(securityHeaders(site));
    const r = await run([`${base}/`, site]);
    assert.equal(r.status, 0, r.out);
  });
}

// ---------------------------------------------------------------- exit 1: missing
for (const site of ['demo', 'table']) {
  test(`E1-AC4: ${site}: each missing header gives exit 1 and is named`, async () => {
    for (const name of Object.keys(securityHeaders(site))) {
      const h = { ...securityHeaders(site) };
      delete h[name];
      setHeaders(h);
      const r = await run([`${base}/`, site]);
      assert.equal(r.status, 1, `${name} missing: ${r.out}`);
      assert.ok(mentions(r.out, name), `${name} missing: the output names it: ${r.out}`);
    }
  });
}

test('E1-AC4: several missing headers are all listed', async () => {
  const h = { ...securityHeaders('table') };
  delete h['Content-Security-Policy'];
  delete h['X-Frame-Options'];
  delete h['Cache-Control'];
  setHeaders(h);
  const r = await run([`${base}/`, 'table']);
  assert.equal(r.status, 1, r.out);
  for (const name of ['Content-Security-Policy', 'X-Frame-Options', 'Cache-Control'])
    assert.ok(mentions(r.out, name), `${name}: ${r.out}`);
});

test('E1-AC4: no headers at all gives exit 1 naming every E1 header', async () => {
  setHeaders({});
  const r = await run([`${base}/`, 'staging']);
  assert.equal(r.status, 1, r.out);
  for (const name of Object.keys(securityHeaders('staging'))) assert.ok(mentions(r.out, name), `${name}: ${r.out}`);
});

test('E1-AC4: a demo response checked as table is missing the private extras (exit 1, both named)', async () => {
  setHeaders(securityHeaders('demo'));
  const r = await run([`${base}/`, 'table']);
  assert.equal(r.status, 1, r.out);
  assert.ok(mentions(r.out, 'Cache-Control'), r.out);
  assert.ok(mentions(r.out, 'X-Robots-Tag'), r.out);
});

// ---------------------------------------------------------------- exit 1: wrong
const WRONG = {
  'Content-Security-Policy': (v) => v.replace(" require-trusted-types-for 'script';", ''),
  'Strict-Transport-Security': () => 'max-age=300',
  'X-Content-Type-Options': () => 'sniff',
  'Referrer-Policy': () => 'strict-origin-when-cross-origin',
  'Permissions-Policy': (v) => v.replace('camera=(), ', ''),
  'Cross-Origin-Opener-Policy': () => 'unsafe-none',
  'Cross-Origin-Resource-Policy': () => 'cross-origin',
  'X-Frame-Options': () => 'SAMEORIGIN',
  'Cache-Control': () => 'public, max-age=3600',
  'X-Robots-Tag': () => 'all',
};
for (const site of ['demo', 'table']) {
  test(`E1-AC4: ${site}: each wrong header value gives exit 1 and is named`, async () => {
    for (const name of Object.keys(securityHeaders(site))) {
      const h = { ...securityHeaders(site) };
      h[name] = (WRONG[name] || (() => 'wrong'))(h[name]);
      assert.notEqual(h[name], securityHeaders(site)[name], `test setup: ${name} changed`);
      setHeaders(h);
      const r = await run([`${base}/`, site]);
      assert.equal(r.status, 1, `${name} wrong: ${r.out}`);
      assert.ok(mentions(r.out, name), `${name} wrong: the output names it: ${r.out}`);
    }
  });
}

test('E1-AC4: a value with extra text after the right one is wrong (exit 1)', async () => {
  const h = { ...securityHeaders('demo') };
  h['Content-Security-Policy'] += '; script-src *';
  setHeaders(h);
  const r = await run([`${base}/`, 'demo']);
  assert.equal(r.status, 1, r.out);
  assert.ok(mentions(r.out, 'Content-Security-Policy'), r.out);
});

test('E1-AC4 E1-AC3: an Access-Control-Allow-Origin header gives exit 1 and is named', async () => {
  setHeaders({ ...securityHeaders('demo'), 'Access-Control-Allow-Origin': '*' });
  const r = await run([`${base}/`, 'demo']);
  assert.equal(r.status, 1, r.out);
  assert.ok(mentions(r.out, 'Access-Control-Allow-Origin'), r.out);
});

// ---------------------------------------------------------------- exit 2
test('E1-AC4: no arguments exits 2', async () => {
  const r = await run([]);
  assert.equal(r.status, 2, r.out);
});

test('E1-AC4: a URL without a site exits 2', async () => {
  setHeaders(securityHeaders('demo'));
  const r = await run([`${base}/`]);
  assert.equal(r.status, 2, r.out);
});

for (const site of ['prod', 'Demo', 'production', '']) {
  test(`E1-AC4: unknown site ${JSON.stringify(site)} exits 2`, async () => {
    setHeaders(securityHeaders('demo'));
    const r = await run([`${base}/`, site]);
    assert.equal(r.status, 2, r.out);
  });
}

test('E1-AC4: a URL that does not parse exits 2', async () => {
  const r = await run(['not a url', 'demo']);
  assert.equal(r.status, 2, r.out);
});

test('E1-AC4: connection refused exits 2', async () => {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  const r = await run([`http://127.0.0.1:${port}/`, 'demo']);
  assert.equal(r.status, 2, r.out);
});
