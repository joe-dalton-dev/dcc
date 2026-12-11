// Coverage gate, one test run for every gated file (docs/ARCHITECTURE.md, "Coverage gate contract").
// node scripts/coverage-all.mjs [--config <json-file>] [--tests <file> ...]
// The gates (file, lines, branches) come from `coverageGates` in package.json, or from --config.
// The unit suite runs once under Node's coverage; each file is then checked against its own thresholds
// from the lcov report. Running scripts/coverage.mjs once per file ran the whole suite eleven times.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize, resolve } from 'node:path';

function fail(message) {
  console.error(`coverage gate: ${message}`);
  process.exit(2);
}

const opts = { tests: [] };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const m = /^--(config|tests)(?:=(.*))?$/.exec(argv[i]);
  if (!m) fail(`unknown argument ${argv[i]}`);
  const [, name, inline] = m;
  const values = inline !== undefined ? [inline] : [];
  // A flag takes the following values up to the next flag; --tests may take several.
  while (inline === undefined && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
    values.push(argv[++i]);
    if (name !== 'tests') break;
  }
  if (values.length === 0 || values.some((v) => v === '')) fail(`--${name} needs a value`);
  if (name === 'tests') opts.tests.push(...values);
  else opts.config = values[0];
}

function readJson(path, what) {
  if (!existsSync(path) || !statSync(path).isFile()) fail(`${what} ${path} not found`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    fail(`${what} ${path} is not valid JSON (${e.message})`);
  }
}

const gates = opts.config ? readJson(opts.config, 'config') : readJson('package.json', 'package').coverageGates;
if (!Array.isArray(gates) || gates.length === 0)
  fail('no gates: expected a non-empty array of {file, lines, branches}');

const whole = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100;
const seen = new Set();
for (const [i, g] of gates.entries()) {
  if (!g || typeof g !== 'object' || typeof g.file !== 'string' || g.file === '') {
    fail(`gate ${i} needs a "file"`);
  }
  if (!whole(g.lines)) fail(`gate ${i} (${g.file}): "lines" must be a whole number from 0 to 100`);
  if (!whole(g.branches)) fail(`gate ${i} (${g.file}): "branches" must be a whole number from 0 to 100`);
  g.file = normalize(g.file); // ./x, x//y and x/../x all mean x
  if (seen.has(g.file)) fail(`${g.file} is listed twice`);
  seen.add(g.file);
  if (!existsSync(g.file) || !statSync(g.file).isFile()) fail(`${g.file} not found`);
}

let tests = opts.tests;
if (tests.length === 0) {
  const dir = join('tests', 'unit');
  tests = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.endsWith('.test.mjs'))
        .sort()
        .map((name) => join(dir, name))
    : [];
}
tests = tests.filter((t) => existsSync(t) && statSync(t).isFile());
if (tests.length === 0) fail('no test files found');

console.log(`coverage gate: ${gates.length} files, one test run`);
const tmp = mkdtempSync(join(tmpdir(), 'coverage-all-'));
const lcov = join(tmp, 'lcov.info');
let run;
let report = '';
try {
  run = spawnSync(
    process.execPath,
    [
      '--test',
      '--experimental-test-coverage',
      ...gates.map((g) => `--test-coverage-include=${g.file}`),
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      '--test-reporter=lcov',
      `--test-reporter-destination=${lcov}`,
      ...tests,
    ],
    { stdio: 'inherit' },
  );
  if (existsSync(lcov)) report = readFileSync(lcov, 'utf8');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (run.error) fail(run.error.message);

// lcov records: SF:<path> ... LF/LH (lines found/hit), BRF/BRH (branches found/hit) ... end_of_record.
// SF paths are relative to the cwd in some Node versions and absolute in others.
// One file can have several records: Node writes one per module URL, so a test that imports a file again
// with a query string (`./x.js?fresh`) adds a second record. They are added together, as Node's own
// threshold check does; one record never replaces another (review of PR #28, M1).
// A record without all four counts fails the run: a missing count never reads as 100%.
const COUNTS = ['LF', 'LH', 'BRF', 'BRH'];
const records = new Map();
let current = null;
let incomplete = false;
const close = () => {
  if (!current) return;
  if (COUNTS.some((k) => current.seen[k] !== true)) {
    console.error(`coverage gate: incomplete lcov record for ${current.path}`);
    incomplete = true;
  }
  const total = records.get(current.path) ?? { LF: 0, LH: 0, BRF: 0, BRH: 0 };
  for (const k of COUNTS) total[k] += current.counts[k] ?? 0;
  records.set(current.path, total);
  current = null;
};
for (const line of report.split(/\r?\n/)) {
  if (line.startsWith('SF:')) {
    close();
    current = { path: resolve(line.slice(3)), counts: {}, seen: {} };
  } else if (current && /^(LF|LH|BRF|BRH):\d+$/.test(line)) {
    const [k, v] = line.split(':');
    current.counts[k] = Number(v);
    current.seen[k] = true;
  } else if (line === 'end_of_record') {
    close();
  }
}
close();

// The gate file may appear under its plain path, its real path (symbolic links), or both.
function recordFor(file) {
  const keys = [...new Set([resolve(file), realpathSync(file)])].filter((k) => records.has(k));
  if (keys.length === 0) return null;
  const total = { LF: 0, LH: 0, BRF: 0, BRH: 0 };
  for (const key of keys) for (const k of COUNTS) total[k] += records.get(key)[k];
  return total;
}

const pct = (hit, found) => (found === 0 ? 100 : (hit / found) * 100);
let ok = !incomplete;
for (const g of gates) {
  const rec = recordFor(g.file);
  if (!rec) {
    console.error(`coverage gate: ${g.file} was not loaded by any test`);
    ok = false;
    continue;
  }
  const lines = pct(rec.LH, rec.LF);
  const branches = pct(rec.BRH, rec.BRF);
  const pass = lines >= g.lines && branches >= g.branches;
  if (!pass) ok = false;
  console.log(
    `coverage gate: ${g.file} lines ${lines.toFixed(2)}% (>= ${g.lines}) ` +
      `branches ${branches.toFixed(2)}% (>= ${g.branches}) ${pass ? 'PASS' : 'FAIL'}`,
  );
}

// A signal or a missing status is a failure, never a pass.
if (run.signal || run.status === null) process.exit(1);
if (run.status !== 0) process.exit(run.status);
process.exit(ok ? 0 : 1);
