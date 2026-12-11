// Contract: `node scripts/coverage-all.mjs [--config <json-file>] [--tests <file> ...]`.
// One test run under Node's coverage, then every gate in package.json "coverageGates" (or --config) is checked.
// Runs the script as a child process against the fixture modules and fixture tests in tests/coverage/fixtures/.
// Those fixture tests end in .fixture.mjs, so neither tests/unit/*.test.mjs nor a bare `node --test` picks them up.
// Run: node --test tests/unit/*.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = 'scripts/coverage-all.mjs';
const FX = 'tests/coverage/fixtures';

const TMP = mkdtempSync(path.join(tmpdir(), 'coverage-all-'));
after(() => rmSync(TMP, { recursive: true, force: true }));
let seq = 0;

/** Run the script from the repository root; returns {code, out, err, first} */
function gate(args) {
  assert.ok(existsSync(path.join(ROOT, SCRIPT)), `${SCRIPT} does not exist yet`);
  // A child run must not report into this test run or write into its coverage data
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('NODE_TEST') || k === 'NODE_V8_COVERAGE') delete env[k];
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 });
  const out = r.stdout || '';
  return { code: r.status, out, err: r.stderr || '', first: out.split('\n')[0] };
}
const show = (r) => `exit ${r.code}\n--- stdout\n${r.out.slice(0, 1500)}\n--- stderr\n${r.err.slice(0, 1500)}`;
const fx = (name) => `${FX}/${name}`;
const g = (file, lines, branches) => ({ file, lines, branches });

/** Write a config (value is JSON-encoded unless it is a string, which is written raw); returns its path */
function cfg(value) {
  const p = path.join(TMP, `gates-${seq++}.json`);
  writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value));
  return p;
}
const run = (value, extra = []) => gate(['--config', cfg(value), ...extra]);
const FULL = ['--tests', fx('full.fixture.mjs')];

// ---------------------------------------------------------------- CA1 gate source
test('CA1 coverage-all: package.json coverageGates holds the agreed gates at no lower than the agreed thresholds', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.coverageGates) && pkg.coverageGates.length > 0, 'coverageGates is a non-empty array');
  const want = {
    'src/rules/rules.js': [95, 95],
    'src/rules/play.js': [95, 95],
    'src/rules/effects.js': [95, 95],
    'src/rules/samples.js': [95, 95],
    'src/rules/actions.js': [95, 95],
    'src/worker/access.js': [100, 100],
    'src/worker/headers.js': [95, 95],
    'src/worker/index.js': [95, 95],
    'src/worker/tokens.js': [100, 100],
    'src/worker/party/authz.js': [100, 100],
    'src/worker/schema.js': [95, 95],
    'src/library/library.js': [95, 95],
  };
  assert.equal(Object.keys(want).length, 12);
  for (const [file, [lines, branches]] of Object.entries(want)) {
    const e = pkg.coverageGates.find((x) => x.file === file);
    assert.ok(e, `${file} has a gate`);
    assert.ok(e.lines >= lines, `${file} lines ${e.lines} >= ${lines}`);
    assert.ok(e.branches >= branches, `${file} branches ${e.branches} >= ${branches}`);
  }
});

test('CA1 coverage-all: --config takes a JSON file whose top level is the gates array', () => {
  const r = run([g(fx('full.mjs'), 95, 95)], FULL);
  assert.equal(r.code, 0, show(r));
});

// ---------------------------------------------------------------- CA2 usage errors
test('CA2 coverage-all: an unknown argument exits 2 with "coverage gate:" on stderr', () => {
  const r = gate(['--config', cfg([g(fx('full.mjs'), 95, 95)]), '--bogus', ...FULL]);
  assert.equal(r.code, 2, show(r));
  assert.ok(r.err.startsWith('coverage gate:'), show(r));
});

test('CA2 coverage-all: a --config file that is missing or not valid JSON exits 2', () => {
  const missing = gate(['--config', path.join(TMP, 'nope.json'), ...FULL]);
  assert.equal(missing.code, 2, show(missing));
  assert.ok(missing.err.startsWith('coverage gate:'), show(missing));
  const bad = run('{ not json', FULL);
  assert.equal(bad.code, 2, show(bad));
  assert.ok(bad.err.startsWith('coverage gate:'), show(bad));
});

test('CA2 coverage-all: a top level that is not a non-empty array exits 2', () => {
  for (const v of [[], {}, { coverageGates: [g(fx('full.mjs'), 95, 95)] }, 'null', '"x"', '7']) {
    const r = run(v, FULL);
    assert.equal(r.code, 2, `${JSON.stringify(v)}\n${show(r)}`);
    assert.ok(r.err.startsWith('coverage gate:'), show(r));
  }
});

test('CA2 coverage-all: an entry missing file, lines or branches exits 2', () => {
  const f = fx('full.mjs');
  for (const e of [{ lines: 95, branches: 95 }, { file: f, branches: 95 }, { file: f, lines: 95 }, {}]) {
    const r = run([e], FULL);
    assert.equal(r.code, 2, `${JSON.stringify(e)}\n${show(r)}`);
    assert.ok(r.err.startsWith('coverage gate:'), show(r));
  }
});

test('CA2 coverage-all: lines and branches must be whole JSON numbers 0..100', () => {
  const f = fx('full.mjs');
  for (const bad of [95.5, -1, 101, '95', null, true]) {
    for (const e of [g(f, bad, 95), g(f, 95, bad)]) {
      const r = run([e], FULL);
      assert.equal(r.code, 2, `${JSON.stringify(e)}\n${show(r)}`);
      assert.ok(r.err.startsWith('coverage gate:'), show(r));
    }
  }
  for (const ok of [0, 100]) {
    const r = run([g(f, ok, ok)], FULL);
    assert.equal(r.code, 0, `${ok}\n${show(r)}`);
  }
});

test('CA2 coverage-all: a gate file that does not exist exits 2 with "coverage gate: <path> not found"', () => {
  const missing = fx('no-such-module.mjs');
  const r = run([g(fx('full.mjs'), 95, 95), g(missing, 95, 95)], FULL);
  assert.equal(r.code, 2, show(r));
  assert.ok(r.err.includes(`coverage gate: ${missing} not found`), show(r));
});

test('CA2 coverage-all: --tests naming no existing file exits 2', () => {
  const r = run([g(fx('full.mjs'), 95, 95)], ['--tests', fx('no-such.fixture.mjs')]);
  assert.equal(r.code, 2, show(r));
  assert.ok(r.err.startsWith('coverage gate:'), show(r));
});

test('CA2 coverage-all: a file listed twice, even as ./x or x//y, exits 2', () => {
  const plain = fx('full.mjs');
  for (const dup of [
    plain,
    `./${plain}`,
    'tests//coverage/fixtures/full.mjs',
    `./tests/coverage//fixtures//full.mjs`,
  ]) {
    const r = run([g(plain, 95, 95), g(dup, 95, 95)], FULL);
    assert.equal(r.code, 2, `${dup}\n${show(r)}`);
    assert.ok(r.err.startsWith('coverage gate:'), show(r));
  }
});

// ---------------------------------------------------------------- CA3 --tests
test('CA3 coverage-all: --tests may be repeated and may take several values; a failing one among them fails the run', () => {
  const gates = [g(fx('full.mjs'), 95, 95)];
  const repeated = run(gates, ['--tests', fx('full.fixture.mjs'), '--tests', fx('full.fixture.mjs')]);
  assert.equal(repeated.code, 0, show(repeated));
  const many = run(gates, ['--tests', fx('full.fixture.mjs'), fx('branchy.fixture.mjs')]);
  assert.equal(many.code, 0, show(many));
  const bothRepeated = run(gates, ['--tests', fx('full.fixture.mjs'), '--tests', fx('failing.fixture.mjs')]);
  assert.notEqual(bothRepeated.code, 0, show(bothRepeated));
  const bothMany = run(gates, ['--tests', fx('full.fixture.mjs'), fx('failing.fixture.mjs')]);
  assert.notEqual(bothMany.code, 0, show(bothMany));
});

// ---------------------------------------------------------------- CA4 one run, several gates
test('CA4 coverage-all: several gates are checked from a single test run', () => {
  const r = run(
    [g(fx('full.mjs'), 95, 95), g(fx('branchy.mjs'), 95, 50), g(fx('lines.mjs'), 30, 0)],
    ['--tests', fx('full.fixture.mjs'), fx('branchy.fixture.mjs'), fx('lines.fixture.mjs')],
  );
  assert.equal(r.code, 0, show(r));
  assert.equal(r.first, 'coverage gate: 3 files, one test run', show(r));
  assert.equal(
    r.out.split('\n').filter((l) => l.startsWith('coverage gate:') && l.includes(' lines ')).length,
    3,
    show(r),
  );
});

test('CA4 coverage-all: an untaken branch fails branches 95 and passes 50; uncovered lines fail lines 95 and pass 30', () => {
  const b = ['--tests', fx('branchy.fixture.mjs')];
  assert.notEqual(run([g(fx('branchy.mjs'), 95, 95)], b).code, 0);
  assert.equal(run([g(fx('branchy.mjs'), 95, 50)], b).code, 0);
  const l = ['--tests', fx('lines.fixture.mjs')];
  assert.notEqual(run([g(fx('lines.mjs'), 95, 0)], l).code, 0);
  assert.equal(run([g(fx('lines.mjs'), 30, 0)], l).code, 0);
});

// ---------------------------------------------------------------- CA5 output
test('CA5 coverage-all: first stdout line is "coverage gate: <N> files, one test run"; each gate has a PASS or FAIL line', () => {
  const one = run([g(fx('full.mjs'), 95, 95)], FULL);
  assert.equal(one.first, 'coverage gate: 1 files, one test run', show(one));
  const line = one.out.split('\n').find((l) => l.startsWith(`coverage gate: ${fx('full.mjs')} lines `));
  assert.ok(line && line.endsWith(' PASS'), show(one));

  const bad = run([g(fx('branchy.mjs'), 95, 95)], ['--tests', fx('branchy.fixture.mjs')]);
  const badLine = bad.out.split('\n').find((l) => l.startsWith(`coverage gate: ${fx('branchy.mjs')} lines `));
  assert.ok(badLine && badLine.endsWith(' FAIL'), show(bad));
});

// ---------------------------------------------------------------- CA6 not loaded
test('CA6 coverage-all: a gate file no test loaded exits 1 with "coverage gate: <path> was not loaded by any test"', () => {
  const file = fx('unloaded.mjs');
  for (const t of [
    [95, 95],
    [0, 0],
  ]) {
    const r = run([g(file, ...t)], FULL);
    assert.equal(r.code, 1, `${t.join('/')}\n${show(r)}`);
    assert.ok(r.err.includes(`coverage gate: ${file} was not loaded by any test`), show(r));
  }
});

// ---------------------------------------------------------------- CA7 exit status
test('CA7 coverage-all: exit 0 only when tests pass, thresholds are met and every file was loaded', () => {
  const ok = run([g(fx('full.mjs'), 95, 95)], FULL);
  assert.equal(ok.code, 0, show(ok));
});

test('CA7 coverage-all: a failing test fails the run even when coverage is met', () => {
  const r = run([g(fx('full.mjs'), 95, 95)], ['--tests', fx('failing.fixture.mjs')]);
  assert.notEqual(r.code, 0, show(r));
  const both = run([g(fx('full.mjs'), 95, 95)], ['--tests', fx('full.fixture.mjs'), fx('failing.fixture.mjs')]);
  assert.notEqual(both.code, 0, show(both));
});

test('CA7 coverage-all: one failing gate among passing ones fails the run; its line ends in FAIL and the other in PASS', () => {
  const r = run(
    [g(fx('full.mjs'), 95, 95), g(fx('branchy.mjs'), 95, 95)],
    ['--tests', fx('full.fixture.mjs'), fx('branchy.fixture.mjs')],
  );
  assert.notEqual(r.code, 0, show(r));
  assert.equal(r.first, 'coverage gate: 2 files, one test run', show(r));
  const lines = r.out.split('\n');
  const full = lines.find((l) => l.startsWith(`coverage gate: ${fx('full.mjs')} lines `));
  const branchy = lines.find((l) => l.startsWith(`coverage gate: ${fx('branchy.mjs')} lines `));
  assert.ok(full && full.endsWith(' PASS'), show(r));
  assert.ok(branchy && branchy.endsWith(' FAIL'), show(r));
});

// ---------------------------------------------------------------- CA8 package.json default
test('CA8 coverage-all: package.json has a non-empty coverageGates array of valid entries', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(Array.isArray(pkg.coverageGates) && pkg.coverageGates.length >= 11);
  for (const e of pkg.coverageGates) {
    assert.equal(typeof e.file, 'string');
    for (const k of ['lines', 'branches']) {
      assert.ok(Number.isInteger(e[k]) && e[k] >= 0 && e[k] <= 100, `${e.file} ${k}`);
    }
  }
  const files = pkg.coverageGates.map((e) => path.normalize(e.file));
  assert.equal(new Set(files).size, files.length, 'no file listed twice');
});

// ---------------------------------------------------------------- CA9 same file, several lcov records
// dup.fixture.mjs imports dup.mjs under two module URLs: the plain one calls partA, the ?second one calls nothing.
// Node reports two records for the file: lines 5/10 and 3/10. Combined (found and hit added) that is 8/20 = 40%.
test('CA9 coverage-all: several lcov records for one file are added together, so a low combined number fails every time', () => {
  const tests = ['--tests', fx('dup.fixture.mjs')];
  for (let i = 0; i < 3; i++) {
    const r = run([g(fx('dup.mjs'), 95, 0)], tests);
    assert.notEqual(r.code, 0, `run ${i + 1}\n${show(r)}`);
    // 45 sits above the combined 40 but below the 50 of the first record, so taking one record alone would pass it
    const mid = run([g(fx('dup.mjs'), 45, 0)], tests);
    assert.notEqual(mid.code, 0, `run ${i + 1} at 45\n${show(mid)}`);
  }
});

test('CA9 coverage-all: a threshold the combined records meet passes every time', () => {
  for (let i = 0; i < 3; i++) {
    const r = run([g(fx('dup.mjs'), 40, 0)], ['--tests', fx('dup.fixture.mjs')]);
    assert.equal(r.code, 0, `run ${i + 1}\n${show(r)}`);
  }
});

// ---------------------------------------------------------------- CA10 no branches
test('CA10 coverage-all: a gated file with no branches counts as 100% branches', () => {
  const r = run([g(fx('nobranch.mjs'), 100, 100)], ['--tests', fx('nobranch.fixture.mjs')]);
  assert.equal(r.code, 0, show(r));
  const line = r.out.split('\n').find((l) => l.startsWith(`coverage gate: ${fx('nobranch.mjs')} lines `));
  assert.ok(line && line.endsWith(' PASS'), show(r));
});
