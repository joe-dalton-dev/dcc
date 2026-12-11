// integrator, wave 2. SPEC H7-AC2 support: `scripts/check-headers.mjs <url> <site> --header 'Name: value'` sends the
// header with its one request (so a table page behind Access can be checked with a test token); a malformed or
// unknown extra argument exits 2. The server here answers the E1 headers only when the header arrives.
// Run: node --test tests/unit/h7-check-headers.test.mjs
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { expectedHeaders } from '../support/worker-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOKEN = 'test-token-not-a-secret';
let server;
let base;
before(async () => {
  server = http.createServer((req, res) => {
    const ok = req.headers['cf-access-jwt-assertion'] === TOKEN && req.headers['x-second'] === 'two';
    res.writeHead(ok ? 200 : 403, ok ? expectedHeaders('table') : { 'Content-Type': 'text/plain' });
    res.end('x');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

function run(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['scripts/check-headers.mjs', ...args], { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (status) => resolve({ status, out }));
  });
}

test('H7-AC2 (integrator) --header sends each header: the table page answers its E1 headers (exit 0)', async () => {
  const r = await run([
    `${base}/`,
    'table',
    '--header',
    `Cf-Access-Jwt-Assertion: ${TOKEN}`,
    '--header',
    'X-Second:two',
  ]);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.out.includes(TOKEN), 'the header value is never printed');
});
test('H7-AC2 (integrator) without the headers the same page fails (exit 1)', async () => {
  const r = await run([`${base}/`, 'table']);
  assert.equal(r.status, 1, r.out);
});
test('H7-AC2 (integrator) a malformed --header, a --header with no value or an unknown argument exits 2', async () => {
  for (const extra of [['--header', 'no colon'], ['--header'], ['--other', 'x'], ['--header', ': empty name']]) {
    const r = await run([`${base}/`, 'table', ...extra]);
    assert.equal(r.status, 2, `${extra.join(' ')}: ${r.out}`);
  }
});
