// Coverage gate (docs/ARCHITECTURE.md, "Coverage gate contract").
// node scripts/coverage.mjs --file <path> --lines <n> --branches <n> [--tests <file> ...]
// Wraps Node's built-in test coverage so a threshold can never pass by accident.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function fail(message) {
  console.error(`coverage gate: ${message}`);
  process.exit(2);
}

const opts = { tests: [] };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const m = /^--(file|lines|branches|tests)(?:=(.*))?$/.exec(argv[i]);
  if (!m) fail(`unknown argument ${argv[i]}`);
  const [, name, inline] = m;
  const values = inline !== undefined ? [inline] : [];
  // A flag takes the following values up to the next flag; --tests may take several.
  while (inline === undefined && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
    values.push(argv[++i]);
    if (name !== 'tests') break;
  }
  if (values.length === 0) fail(`--${name} needs a value`);
  if (name === 'tests') opts.tests.push(...values);
  else opts[name] = values[0];
}

function threshold(name) {
  const raw = opts[name];
  if (raw === undefined || !/^\d+$/.test(raw) || Number(raw) > 100) {
    fail(`--${name} must be a whole number from 0 to 100`);
  }
  return Number(raw);
}

if (!opts.file) fail('--file is required');
if (!existsSync(opts.file) || !statSync(opts.file).isFile()) fail(`${opts.file} not found`);
const lines = threshold('lines');
const branches = threshold('branches');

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

console.log(`coverage gate: ${opts.file} lines >= ${lines}% branches >= ${branches}%`);
const run = spawnSync(
  process.execPath,
  [
    '--test',
    '--experimental-test-coverage',
    `--test-coverage-include=${opts.file}`,
    `--test-coverage-lines=${lines}`,
    `--test-coverage-branches=${branches}`,
    ...tests,
  ],
  { stdio: 'inherit' },
);
if (run.error) fail(run.error.message);
// A signal or a missing status is a failure, never a pass.
process.exit(run.signal || run.status === null ? 1 : run.status);
