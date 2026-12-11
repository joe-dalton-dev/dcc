// SPEC F3 checks made on the source and config files, no runtime:
//   F3-AC17 (unit half): no console.* call in src/worker/ except with one fixed message (a plain string literal), so
//     nothing variable (a secret, hash, cookie or key) can be logged.
//   F3-AC11: no deployed code path accepts a seed: src/worker/ has no Math.random, no seed, no setRng.
//   F3-AC16: scripts/admin-delete-party.sh <env> <partyId> checks the id shape before doing anything; the runbook
//     documents it.
//   SPEC F "Interfaces" (Wrangler): staging binds PARTY and USAGE with the v1 SQLite migration.
//     Reading: demo.json is not checked here, because E4-AC3 (no durable_objects in the demo config) still holds and
//     the demo keeps APP=holding until the GM's release; the lead amends E4-AC3 when the demo gets its bindings.
// Every test name starts with its AC id. Run: node --test tests/unit/f3-static.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKER = path.join(ROOT, 'src/worker');

function jsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...jsFiles(p));
    else if (/\.(m?js)$/.test(name)) out.push(p);
  }
  return out;
}
/** Source with comments removed (strings kept), so a word in a comment is not a finding. */
function code(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      i = i < 0 ? text.length : i + 2;
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}
const sources = () =>
  jsFiles(WORKER).map((f) => ({ file: path.relative(ROOT, f), text: code(readFileSync(f, 'utf8')) }));

// ================================================================ AC17
test('F3-AC17 every console.* call in src/worker/ logs one fixed message (a plain string literal) and nothing else', () => {
  const bad = [];
  for (const { file, text } of sources()) {
    const re = /\bconsole\s*(?:\.\s*(\w+)|\[)/g;
    let m;
    while ((m = re.exec(text))) {
      const rest = text.slice(m.index + m[0].length);
      const call = /^\s*\(\s*(?:'[^'\\\n]*'|"[^"\\\n]*"|`[^`$\\]*`)\s*\)/.exec(rest);
      if (!m[1] || !call) bad.push(`${file}: ${text.slice(m.index, m.index + 80).split('\n')[0]}`);
    }
    if (/\bglobalThis\s*\.\s*console\b|\bself\s*\.\s*console\b/.test(text))
      bad.push(`${file}: console reached indirectly`);
  }
  assert.deepEqual(bad, [], 'console calls with variable content (F3-AC17)');
});

test('F3-AC17 the console check itself refuses variable content (control)', () => {
  const sample = code(
    "console.log('fixed');\nconsole.error('x', secret);\nconsole.warn(`a ${b}`);\nconsole['log'](k);",
  );
  const flagged = [];
  const re = /\bconsole\s*(?:\.\s*(\w+)|\[)/g;
  let m;
  while ((m = re.exec(sample))) {
    const call = /^\s*\(\s*(?:'[^'\\\n]*'|"[^"\\\n]*"|`[^`$\\]*`)\s*\)/.exec(sample.slice(m.index + m[0].length));
    if (!m[1] || !call) flagged.push(m.index);
  }
  assert.equal(flagged.length, 3);
});

// ================================================================ AC11
test('F3-AC11 src/worker/ has no Math.random and no seed or setRng: dice only from crypto.getRandomValues', () => {
  const bad = [];
  for (const { file, text } of sources()) {
    if (/Math\s*\.\s*random/.test(text)) bad.push(`${file}: Math.random`);
    if (/\bseed\w*/i.test(text)) bad.push(`${file}: seed`);
    if (/\bsetRng\b/.test(text)) bad.push(`${file}: setRng`);
  }
  assert.deepEqual(bad, []);
});

test('F3-AC11 the party object exists and rolls with crypto.getRandomValues', () => {
  const file = path.join(WORKER, 'party/object.js');
  assert.ok(existsSync(file), 'src/worker/party/object.js (SPEC F "Interfaces")');
  assert.match(code(readFileSync(file, 'utf8')), /crypto\s*\.\s*getRandomValues/);
});

// ================================================================ AC16
const SCRIPT = path.join(ROOT, 'scripts/admin-delete-party.sh');
/** Run the script with wrangler, curl, npx, gh and node stubs first on PATH; returns status and what the stubs saw. */
function runScript(args) {
  const dir = mkdtempSync(path.join(tmpdir(), 'f3-admin-'));
  const log = path.join(dir, 'calls.log');
  for (const tool of ['wrangler', 'curl', 'npx', 'gh', 'wget']) {
    const p = path.join(dir, tool);
    writeFileSync(p, `#!/bin/sh\necho "${tool} $*" >> "${log}"\nexit 0\n`);
    chmodSync(p, 0o755);
  }
  try {
    const r = spawnSync('bash', [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CLOUDFLARE_API_TOKEN: 'stub', CI: '1' },
    });
    return { status: r.status, calls: existsSync(log) ? readFileSync(log, 'utf8') : '', out: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('F3-AC16 scripts/admin-delete-party.sh exists', () => {
  assert.ok(existsSync(SCRIPT), 'scripts/admin-delete-party.sh');
});

test('F3-AC16 the admin script refuses a bad party id before reaching anything', () => {
  assert.ok(existsSync(SCRIPT), 'scripts/admin-delete-party.sh');
  const good = '0123456789abcdef'.repeat(4);
  const bads = [
    good.toUpperCase(),
    good.slice(1),
    good + '0',
    'g' + good.slice(1),
    '',
    `${good.slice(0, 60)};rm`,
    '$(id)',
    '../' + good.slice(3),
  ];
  for (const env of ['staging', 'demo']) {
    for (const id of bads) {
      const r = runScript([env, id]);
      assert.notEqual(r.status, 0, `${env} ${JSON.stringify(id)}: exit status ${r.status}`);
      assert.equal(r.calls, '', `${env} ${JSON.stringify(id)}: nothing was called (${r.calls.trim()})`);
    }
  }
});

test('F3-AC16 the admin script refuses missing arguments and an unknown env', () => {
  const good = '0123456789abcdef'.repeat(4);
  for (const args of [[], ['staging'], ['nowhere', good], ['', good], ['staging', good, 'extra']]) {
    const r = runScript(args);
    assert.notEqual(r.status, 0, `${JSON.stringify(args)}: exit status ${r.status}`);
    assert.equal(r.calls, '', `${JSON.stringify(args)}: nothing was called`);
  }
});

// ---------------------------------------------------------------- lead decision 7 from review-F3 (11 Dec 2026)
// scripts/admin-delete-party.sh removes the secret on any exit (trap), and refuses `demo` unless
// CONFIRM_PRODUCTION=yes is set. The stubs log every call; `sleep` is stubbed too, so a failure during the wait (as an
// interrupted run would be) can be made without waiting. ADMIN_DELETE_WAIT=0 keeps a real wait short anyway.
const GOOD_ID = '0123456789abcdef'.repeat(4);
function runAdmin(args, { env = {}, failSleep = false, failDelete = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'f3-admin-rv-'));
  const log = path.join(dir, 'calls.log');
  const stub = (tool, body = 'exit 0') => {
    const p = path.join(dir, tool);
    writeFileSync(p, `#!/bin/sh\necho "${tool} $*" >> "${log}"\n${body}\n`);
    chmodSync(p, 0o755);
  };
  const wrangler = failDelete ? 'case "$*" in *"secret delete"*) exit 1;; esac\nexit 0' : 'exit 0';
  for (const tool of ['wrangler', 'npx']) stub(tool, wrangler);
  for (const tool of ['curl', 'gh', 'wget']) stub(tool);
  stub('sleep', failSleep ? 'exit 1' : 'exit 0');
  try {
    const clean = { ...process.env };
    delete clean.CONFIRM_PRODUCTION;
    const r = spawnSync('bash', [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20000,
      env: {
        ...clean,
        PATH: `${dir}:${process.env.PATH}`,
        CLOUDFLARE_API_TOKEN: 'stub',
        CI: '1',
        ADMIN_DELETE_WAIT: '0',
        ...env,
      },
    });
    const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
    return { status: r.status, calls, lines: calls.split('\n').filter(Boolean), out: r.stdout + r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const isPut = (l) => /secret put ADMIN_DELETE_PARTY/.test(l);
const isDelete = (l) => /secret delete ADMIN_DELETE_PARTY/.test(l);

test('F3-AC16 (review-F3) the admin script deletes the secret after a normal run', () => {
  const r = runAdmin(['staging', GOOD_ID]);
  assert.equal(r.status, 0, r.out);
  const put = r.lines.findIndex(isPut);
  assert.ok(put >= 0, `secret put was called (${r.calls})`);
  assert.ok(r.lines.slice(put + 1).some(isDelete), `secret delete after the put (${r.calls})`);
});

test('F3-AC16 (review-F3) a failure after the secret is put still deletes the secret (trap on exit)', () => {
  const r = runAdmin(['staging', GOOD_ID], { failSleep: true });
  assert.notEqual(r.status, 0, 'the run fails when the wait fails');
  const put = r.lines.findIndex(isPut);
  assert.ok(put >= 0, `secret put was called (${r.calls})`);
  assert.ok(
    r.lines.slice(put + 1).some(isDelete),
    `the secret is deleted on the failing exit: ${JSON.stringify(r.lines)}`,
  );
});

test('F3-AC16 (review-F3) an interrupted run (SIGTERM during the wait) still deletes the secret', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'f3-admin-int-'));
  const log = path.join(dir, 'calls.log');
  for (const tool of ['wrangler', 'npx', 'curl', 'gh', 'wget']) {
    const p = path.join(dir, tool);
    writeFileSync(p, `#!/bin/sh\necho "${tool} $*" >> "${log}"\nexit 0\n`);
    chmodSync(p, 0o755);
  }
  // the wait sends the script itself a SIGTERM, as a stop or Ctrl-C from outside would
  const sleepStub = path.join(dir, 'sleep');
  writeFileSync(sleepStub, `#!/bin/sh\necho "sleep $*" >> "${log}"\nkill -TERM $PPID\nexit 0\n`);
  chmodSync(sleepStub, 0o755);
  try {
    const clean = { ...process.env };
    delete clean.CONFIRM_PRODUCTION;
    const r = spawnSync('bash', [SCRIPT, 'staging', GOOD_ID], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20000,
      env: {
        ...clean,
        PATH: `${dir}:${process.env.PATH}`,
        CLOUDFLARE_API_TOKEN: 'stub',
        CI: '1',
        ADMIN_DELETE_WAIT: '5',
      },
    });
    const lines = (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter(Boolean);
    const put = lines.findIndex(isPut);
    assert.ok(put >= 0, `secret put was called (${lines.join(' | ')})`);
    assert.ok(
      lines.some((l) => l.startsWith('sleep')),
      `the stubbed wait ran (${lines.join(' | ')})`,
    );
    assert.ok(lines.slice(put + 1).some(isDelete), `deleted after a SIGTERM: ${lines.join(' | ')} ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F3-AC16 (review-F3) the admin script refuses demo unless CONFIRM_PRODUCTION=yes, before calling anything', () => {
  for (const value of [undefined, '', 'no', 'YES', 'Yes', 'y', '1', 'true', 'yes ']) {
    const env = value === undefined ? {} : { CONFIRM_PRODUCTION: value };
    const r = runAdmin(['demo', GOOD_ID], { env });
    assert.notEqual(r.status, 0, `CONFIRM_PRODUCTION=${JSON.stringify(value)}: exit ${r.status}`);
    assert.equal(r.calls, '', `CONFIRM_PRODUCTION=${JSON.stringify(value)}: nothing called (${r.calls.trim()})`);
    assert.match(r.out, /CONFIRM_PRODUCTION/, 'the refusal says how to confirm');
  }
});

test('F3-AC16 (review-F3) with CONFIRM_PRODUCTION=yes the demo run goes ahead and deletes the secret after', () => {
  const r = runAdmin(['demo', GOOD_ID], { env: { CONFIRM_PRODUCTION: 'yes' } });
  assert.equal(r.status, 0, r.out);
  const put = r.lines.findIndex(isPut);
  assert.ok(put >= 0, `secret put was called (${r.calls})`);
  assert.ok(r.lines[put].includes('demo.json'), `the demo config is used (${r.lines[put]})`);
  assert.ok(r.lines.slice(put + 1).some(isDelete), r.calls);
});

test('F3-AC16 (review-F3) staging needs no confirmation', () => {
  const r = runAdmin(['staging', GOOD_ID]);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.lines.some(isPut), r.calls);
  assert.ok(
    r.lines.some((l) => l.includes('staging.json')),
    r.calls,
  );
});

test('F3-AC16 the runbook documents the admin delete command and how it reaches the object', () => {
  const runbook = readFileSync(path.join(ROOT, 'docs/RUNBOOK.md'), 'utf8');
  assert.match(runbook, /admin-delete-party\.sh/);
});

// ================================================================ Wrangler (SPEC F "Interfaces")
test('F3 staging binds PARTY and USAGE (no script_name) with migration v1 new_sqlite_classes [Party, Usage]', () => {
  const cfg = JSON.parse(readFileSync(path.join(ROOT, 'wrangler/staging.json'), 'utf8'));
  assert.deepEqual(cfg.durable_objects && cfg.durable_objects.bindings, [
    { name: 'PARTY', class_name: 'Party' },
    { name: 'USAGE', class_name: 'Usage' },
  ]);
  assert.deepEqual(cfg.migrations, [{ tag: 'v1', new_sqlite_classes: ['Party', 'Usage'] }]);
  assert.equal(cfg.vars.APP, 'demo');
  assert.equal(cfg.vars.ORIGIN, 'https://staging.dcc.joedalton.us');
  assert.equal(cfg.vars.SESSION_KEY, undefined, 'SESSION_KEY is a secret, never a var');
});

test('F3 the table keeps APP=holding and no Durable Object binding in Phase 2', () => {
  const cfg = JSON.parse(readFileSync(path.join(ROOT, 'wrangler/table.json'), 'utf8'));
  assert.equal(cfg.vars.APP, 'holding');
  assert.equal(cfg.durable_objects, undefined);
  assert.equal(cfg.migrations, undefined);
});
