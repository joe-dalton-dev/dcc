// M2 (review of PR #1): the coverage gate must never pass by accident.
// Contract: docs/ARCHITECTURE.md "Coverage gate contract (scripts/coverage.mjs)".
// Runs the script as a child process against fixture modules and fixture tests in tests/coverage/fixtures/.
// Those fixture tests end in .fixture.mjs, so neither the main glob (tests/unit/*.test.mjs) nor a bare
// `node --test` picks them up; they run only when passed with --tests.
// Run: node --test tests/unit/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = 'scripts/coverage.mjs';
const FX = 'tests/coverage/fixtures';

/** Run the gate from the repository root; returns {code, out, err, first} */
function gate(args) {
  assert.ok(
    existsSync(path.join(ROOT, SCRIPT)),
    `${SCRIPT} does not exist yet (docs/ARCHITECTURE.md "Coverage gate contract")`,
  );
  // A child run must not report into this test run or write into its coverage data
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('NODE_TEST') || k === 'NODE_V8_COVERAGE') delete env[k];
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  const out = r.stdout || '';
  return { code: r.status, out, err: r.stderr || '', first: out.split('\n')[0] };
}
const show = (r) => `exit ${r.code}\n--- stdout\n${r.out.slice(0, 1500)}\n--- stderr\n${r.err.slice(0, 1500)}`;
const fx = (name) => `${FX}/${name}`;

test('M2 coverage gate: a --file that does not exist exits 2 with "coverage gate: <path> not found" on stderr', () => {
  const missing = fx('no-such-module.mjs');
  const r = gate(['--file', missing, '--lines', '95', '--branches', '95', '--tests', fx('full.fixture.mjs')]);
  assert.equal(r.code, 2, show(r));
  assert.ok(r.err.includes(`coverage gate: ${missing} not found`), show(r));
});

test('M2 coverage gate: no --file at all exits 2', () => {
  const r = gate(['--lines', '95', '--branches', '95', '--tests', fx('full.fixture.mjs')]);
  assert.equal(r.code, 2, show(r));
});

test('M2 coverage gate: missing or invalid --lines or --branches exit 2 (whole numbers 0 to 100 only)', () => {
  const base = ['--file', fx('full.mjs'), '--tests', fx('full.fixture.mjs')];
  const cases = [
    ['--branches', '95'],
    ['--lines', '95'],
    ['--lines', 'abc', '--branches', '95'],
    ['--lines', '95', '--branches', '101'],
    ['--lines', '-1', '--branches', '95'],
    ['--lines', '95.5', '--branches', '95'],
    ['--lines', '95', '--branches', ''],
    ['--lines', '95', '--branches'],
  ];
  for (const c of cases) {
    const r = gate([...base, ...c]);
    assert.equal(r.code, 2, `${c.join(' ')}\n${show(r)}`);
  }
});

test('M2 coverage gate: --tests naming no existing test file exits 2', () => {
  const r = gate(['--file', fx('full.mjs'), '--lines', '95', '--branches', '95', '--tests', fx('no-such.fixture.mjs')]);
  assert.equal(r.code, 2, show(r));
});

test('M2 coverage gate: a module its test covers fully passes at 95/95 (exit 0)', () => {
  const r = gate(['--file', fx('full.mjs'), '--lines', '95', '--branches', '95', '--tests', fx('full.fixture.mjs')]);
  assert.equal(r.code, 0, show(r));
});

test('M2 coverage gate: an untaken branch fails --branches 95 and passes --branches 50', () => {
  const args = ['--file', fx('branchy.mjs'), '--lines', '95', '--tests', fx('branchy.fixture.mjs')];
  const hi = gate([...args, '--branches', '95']);
  assert.notEqual(hi.code, 0, show(hi));
  const lo = gate([...args, '--branches', '50']);
  assert.equal(lo.code, 0, show(lo));
});

test('M2 coverage gate: uncovered lines fail --lines 95 (and pass a threshold they meet)', () => {
  const args = ['--file', fx('lines.mjs'), '--branches', '0', '--tests', fx('lines.fixture.mjs')];
  const hi = gate([...args, '--lines', '95']);
  assert.notEqual(hi.code, 0, show(hi));
  const lo = gate([...args, '--lines', '30']);
  assert.equal(lo.code, 0, show(lo));
});

test('M2 coverage gate: a failing test fails the gate even when coverage is met', () => {
  const r = gate(['--file', fx('full.mjs'), '--lines', '95', '--branches', '95', '--tests', fx('failing.fixture.mjs')]);
  assert.notEqual(r.code, 0, show(r));
});

test('M2 coverage gate: --tests may be repeated; one failing test among them fails the gate', () => {
  const both = gate([
    '--file',
    fx('full.mjs'),
    '--lines',
    '95',
    '--branches',
    '95',
    '--tests',
    fx('full.fixture.mjs'),
    '--tests',
    fx('failing.fixture.mjs'),
  ]);
  assert.notEqual(both.code, 0, show(both));
});

test('M2 coverage gate: the first output line is "coverage gate: <path> lines >= <n>% branches >= <n>%"', () => {
  const r = gate(['--file', fx('full.mjs'), '--lines', '95', '--branches', '90', '--tests', fx('full.fixture.mjs')]);
  assert.equal(r.first, `coverage gate: ${fx('full.mjs')} lines >= 95% branches >= 90%`, show(r));
});

// ---------------------------------------------------------------- re-review R1 (contract updated in 4b74d2b)
test('R1 coverage gate: a --file that exists but no given test loads exits 1 with "coverage gate: <path> was not loaded by any test"', () => {
  const file = fx('unloaded.mjs');
  for (const t of [
    ['--lines', '95', '--branches', '95'],
    ['--lines', '0', '--branches', '0'],
  ]) {
    const r = gate(['--file', file, ...t, '--tests', fx('full.fixture.mjs')]);
    assert.notEqual(r.code, 0, `never exit 0 (${t.join(' ')})\n${show(r)}`);
    assert.equal(r.code, 1, `${t.join(' ')}\n${show(r)}`);
    assert.ok(r.err.includes(`coverage gate: ${file} was not loaded by any test`), show(r));
  }
});

test('R1 coverage gate: "./path", a doubled slash and a ".." segment behave exactly like the plain path (40% lines fails --lines 95 in every spelling)', () => {
  const plain = fx('lines.mjs');
  const spellings = [
    `./${plain}`,
    'tests//coverage/fixtures/lines.mjs',
    'tests/coverage//fixtures//lines.mjs',
    'tests/coverage/fixtures/../fixtures/lines.mjs',
    'tests/unit/../coverage/fixtures/lines.mjs',
  ];
  const tests = ['--branches', '0', '--tests', fx('lines.fixture.mjs')];
  const hiPlain = gate(['--file', plain, '--lines', '95', ...tests]);
  const loPlain = gate(['--file', plain, '--lines', '30', ...tests]);
  assert.notEqual(hiPlain.code, 0, show(hiPlain));
  assert.equal(loPlain.code, 0, show(loPlain));
  for (const f of spellings) {
    const hi = gate(['--file', f, '--lines', '95', ...tests]);
    assert.notEqual(hi.code, 0, `${f} must fail --lines 95 (40% lines)\n${show(hi)}`);
    assert.equal(hi.code, hiPlain.code, `${f}: same exit code as the plain path\n${show(hi)}`);
    const lo = gate(['--file', f, '--lines', '30', ...tests]);
    assert.equal(lo.code, loPlain.code, `${f}: same result as the plain path at --lines 30\n${show(lo)}`);
  }
});
