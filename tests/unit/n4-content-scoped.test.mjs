// Unit tests for spec N4-AC1 (Workstream N): scoped allows in the content check.
//   node scripts/check-content.mjs [--denylist <file>] [--root <dir>] [path ...]
// An allow entry may carry `"in": [paths or globs]`; its phrase is then allowed only in those files (their sources
// and built copies under dist/ are named in the list), and refused everywhere else. An allow without `in` stays
// global (C2-AC3). The fixtures live in tests/content/fixtures/scoped/ (invented terms only; that folder is excluded
// from the repository's own scan). Every test name starts with the AC id it checks.
//
// Test writer's readings where N4 leaves the shape open (named so the lead can overrule them):
//   R1. `in` paths are relative to --root, like `scan`, `exclude` and `only`, and are normalised the same way
//       (`./x`, `/x`, `x/`, `x/y/..` mean `x`).
//   R2. A plain path in `in` (no glob characters) means that file, or every file under that folder (as `only`).
//   R3. Globs: `*` matches any run of characters inside one path segment (never `/`); `**` matches any number of
//       whole segments, zero included (`dist/**/notice-*.js` matches `dist/notice-top.js`).
//   R4. `in` that is not a list of strings is a denylist error: exit 2 with a message on stderr (as `only`, C2-AC6).
//   R5. A scoped allow blanks only its phrase in the named files: the denied word alone is still reported there.
//   R6. The real denylist names the game's title in exactly one allow entry, that entry has a non-empty `in`, and no
//       allow without `in` holds the title's last word. Files that have nothing to do with the notice or the gate
//       (rules, worker, DOM helper, scripts, tests, migrations, the built rules bundle) still refuse the title.
// The game's title is assembled at run time so that this file never holds it (tests/ is scanned).
// DCC_CONTENT_SCRIPT runs the same tests against another implementation (path relative to the repository root).
// Run: node --test tests/unit/n4-content-scoped.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const SCRIPT = process.env.DCC_CONTENT_SCRIPT || 'scripts/check-content.mjs';
const FIX = path.join(ROOT, 'tests/content/fixtures');
const SCOPED = path.join(FIX, 'scoped.denylist.json');
const DENYLIST = path.join(ROOT, 'content/denylist.json');
const TITLE = ['Dungeon', 'Crawler', 'C' + 'arl'].join(' ');
const LAST = TITLE.split(' ').pop();

function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  const lines = (r.stdout || '').split(/\r?\n/).filter((l) => l.trim() !== '');
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', lines };
}
const scoped = (...paths) => run(['--denylist', SCOPED, '--root', FIX, ...paths]);
const MATCH_LINE = /^(.+):(\d+):(\d+): "(.+)" \((.+)\)$/;
const matches = (res) => res.lines.filter((l) => MATCH_LINE.test(l)).sort();
const SUMMARY = /^content check: (\d+) match(?:es|\(es\))? in (\d+) files?(?:\(s\))?, (\d+) files?(?:\(s\))? scanned$/;
function summary(res) {
  const last = res.lines[res.lines.length - 1] || '';
  const m = SUMMARY.exec(last.trim());
  assert.ok(m, `the last line is the summary; got ${JSON.stringify(last)}\n${show(res)}`);
  return { matches: +m[1], files: +m[2], scanned: +m[3] };
}
const show = (res) => `exit ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`;
function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dcc-n4-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** A temporary denylist: the fixture term, one allow for "Zorbulon Dance" with the given `in` (left out if undefined) */
function denylistWithIn(t, inList) {
  const allow = { phrase: 'Zorbulon Dance', why: 'fixture' };
  if (inList !== undefined) allow.in = inList;
  const dl = path.join(tempDir(t), 'denylist.json');
  writeFileSync(
    dl,
    JSON.stringify({
      version: 1,
      scan: ['scoped'],
      allow: [allow],
      entries: [{ term: 'Zorbulon', category: 'monster' }],
    }),
  );
  return dl;
}

// Hand-computed from the fixture files (1-based line and column)
const REFUSED = [
  'scoped/dist/site/index.html:1:12: "Zorbulon" (monster)', // <title> in a built page: not named in `in`
  'scoped/dist/sub/page.single.html:1:8: "Zorbulon" (monster)', // `dist/*.single.html` does not reach dist/sub/
  'scoped/src/notice/gate.js:3:11: "Zorbulon" (monster)', // the lone word, inside the allowed file (R5)
  'scoped/src/other.js:1:8: "Zorbulon" (monster)', // outside the notice module
  'scoped/src/site/index.html:2:12: "Zorbulon" (monster)', // page <title>
  'scoped/src/site/index.html:3:39: "Zorbulon" (monster)', // meta description
].sort();

// ---------------------------------------------------------------- the scoped allow
test('N4-AC1 an allow with `in` is honoured only in the files it names; the phrase is refused everywhere else', () => {
  const res = scoped();
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), REFUSED, show(res));
  assert.deepEqual(summary(res), { matches: 6, files: 5, scanned: 8 }, show(res));
});

test('N4-AC1 a plain file path in `in`: the phrase passes in that file, the denied word alone still fails there (R2, R5)', () => {
  const res = scoped('scoped/src/notice/gate.js');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), ['scoped/src/notice/gate.js:3:11: "Zorbulon" (monster)'], show(res));
});

test('N4-AC1 the same phrase in a page <title> and a meta tag outside `in` is refused', () => {
  const res = scoped('scoped/src/site/index.html', 'scoped/dist/site/index.html');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(
    matches(res),
    [
      'scoped/dist/site/index.html:1:12: "Zorbulon" (monster)',
      'scoped/src/site/index.html:2:12: "Zorbulon" (monster)',
      'scoped/src/site/index.html:3:39: "Zorbulon" (monster)',
    ],
    show(res),
  );
});

test('N4-AC1 `**` matches built copies at any depth under dist/, zero folders included (R3)', () => {
  const res = scoped('scoped/dist/site/js/notice-gate.js', 'scoped/dist/notice-top.js');
  assert.equal(res.status, 0, show(res));
  assert.deepEqual(matches(res), [], show(res));
  assert.deepEqual(summary(res), { matches: 0, files: 0, scanned: 2 }, show(res));
});

test('N4-AC1 `*` matches inside one path segment only: dist/*.single.html allows dist/page.single.html, not dist/sub/ (R3)', () => {
  const res = scoped('scoped/dist/page.single.html', 'scoped/dist/sub/page.single.html');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), ['scoped/dist/sub/page.single.html:1:8: "Zorbulon" (monster)'], show(res));
});

test('N4-AC1 C2-AC3 an allow without `in` is still global, beside a scoped one ("Zorbulon Waltz" on the page passes)', () => {
  const res = scoped('scoped/src/site/index.html');
  assert.ok(!matches(res).some((l) => l.startsWith('scoped/src/site/index.html:4:')), show(res));
});

test('N4-AC1 C2-AC3 an allow with no `in` key behaves as before: allowed in every file', (t) => {
  const res = run(['--denylist', denylistWithIn(t, undefined), '--root', FIX]);
  assert.equal(res.status, 1, show(res));
  // this temporary denylist has no "Zorbulon Waltz" allow, so line 4 of the page is reported
  assert.deepEqual(
    matches(res),
    ['scoped/src/notice/gate.js:3:11: "Zorbulon" (monster)', 'scoped/src/site/index.html:4:8: "Zorbulon" (monster)'],
    show(res),
  );
});

test('N4-AC1 a folder in `in` covers every file under it (R2)', (t) => {
  const res = run(['--denylist', denylistWithIn(t, ['scoped/src']), '--root', FIX]);
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(
    matches(res),
    [
      'scoped/dist/notice-top.js:1:8: "Zorbulon" (monster)',
      'scoped/dist/page.single.html:1:8: "Zorbulon" (monster)',
      'scoped/dist/site/index.html:1:12: "Zorbulon" (monster)',
      'scoped/dist/site/js/notice-gate.js:1:8: "Zorbulon" (monster)',
      'scoped/dist/sub/page.single.html:1:8: "Zorbulon" (monster)',
      'scoped/src/notice/gate.js:3:11: "Zorbulon" (monster)',
      'scoped/src/site/index.html:4:8: "Zorbulon" (monster)', // no "Zorbulon Waltz" allow in this denylist
    ],
    show(res),
  );
});

for (const form of ['./scoped/src/notice/gate.js', '/scoped/src/notice/gate.js', 'scoped/src/x/../notice/gate.js']) {
  test(`N4-AC1 an \`in\` path written as ${form} means scoped/src/notice/gate.js (R1)`, (t) => {
    const res = run(['--denylist', denylistWithIn(t, [form]), '--root', FIX, 'scoped/src/notice/gate.js']);
    assert.equal(res.status, 1, show(res));
    assert.deepEqual(matches(res), ['scoped/src/notice/gate.js:3:11: "Zorbulon" (monster)'], show(res));
  });
}

test('N4-AC1 `in` paths are relative to --root (R1): with --root at scoped/, "scoped/src/notice/gate.js" names nothing', () => {
  const res = run(['--denylist', SCOPED, '--root', path.join(FIX, 'scoped'), 'src/notice/gate.js']);
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(
    matches(res),
    ['src/notice/gate.js:2:8: "Zorbulon" (monster)', 'src/notice/gate.js:3:11: "Zorbulon" (monster)'],
    show(res),
  );
});

test('N4-AC1 an `in` that names nothing that exists allows nothing (the phrase is refused everywhere)', (t) => {
  const res = run(['--denylist', denylistWithIn(t, ['scoped/no-such-file.js']), '--root', FIX, 'scoped/src/other.js']);
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), ['scoped/src/other.js:1:8: "Zorbulon" (monster)'], show(res));
});

for (const [label, bad] of [
  ['a string, not a list', 'scoped/src/notice/gate.js'],
  ['a list holding a number', ['scoped/src/notice/gate.js', 7]],
  ['an object', { path: 'scoped/src/notice/gate.js' }],
]) {
  test(`N4-AC1 C2-AC6 an \`in\` that is ${label} exits 2 with a message on stderr (R4)`, (t) => {
    const res = run(['--denylist', denylistWithIn(t, bad), '--root', FIX]);
    assert.equal(res.status, 2, show(res));
    assert.ok(res.stderr.trim().length > 0, show(res));
  });
}

// ---------------------------------------------------------------- the real denylist
const fold = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();
const realDenylist = () => JSON.parse(readFileSync(DENYLIST, 'utf8'));

test("N4-AC1 content/denylist.json has exactly one allow entry for the game's title, and it is scoped with `in` (R6)", () => {
  const d = realDenylist();
  const allow = Array.isArray(d.allow) ? d.allow : [];
  const titled = allow.filter((a) => a && fold(a.phrase) === fold(TITLE));
  assert.equal(titled.length, 1, `allow entries for the title: ${JSON.stringify(titled)}`);
  const a = titled[0];
  assert.ok(
    Array.isArray(a.in) && a.in.length > 0,
    `the title's allow has a non-empty \`in\` list: ${JSON.stringify(a)}`,
  );
  assert.ok(
    a.in.every((p) => typeof p === 'string' && p.trim() !== ''),
    `every \`in\` item is a path: ${JSON.stringify(a.in)}`,
  );
  assert.ok(typeof a.why === 'string' && a.why.trim() !== '', 'the allow says why (C2-AC9)');
});

test("N4-AC1 the title's allow is not global: no allow without `in` holds the title's last word (R6)", () => {
  const d = realDenylist();
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${LAST}($|[^\\p{L}\\p{N}])`, 'iu');
  const global = (d.allow || []).filter((a) => a && a.in === undefined && re.test(String(a.phrase)));
  assert.deepEqual(global, [], 'a global allow would let the title through everywhere');
});

test("N4-AC1 the title's `in` list covers no whole tree: not '', '.', '*', '**', or a bare top folder", () => {
  const d = realDenylist();
  const a = (d.allow || []).find((x) => x && fold(x.phrase) === fold(TITLE));
  assert.ok(a && Array.isArray(a.in), 'the scoped allow exists (see the test above)');
  const norm = (p) => p.replace(/^\.?\/+/, '').replace(/\/+$/, '');
  const tooWide = a.in.filter((p) => {
    const n = norm(p);
    return ['', '.', '*', '**', '**/*'].includes(n) || /^[^/]+(\/\*\*(\/\*)?)?$/.test(n);
  });
  assert.deepEqual(tooWide, [], `\`in\` items that cover a whole tree: ${JSON.stringify(tooWide)}`);
});

test('N4-AC1 the notice/gate module named in `in` exists in src/ and holds the title (the allow is used, not spare)', () => {
  const d = realDenylist();
  const a = (d.allow || []).find((x) => x && fold(x.phrase) === fold(TITLE));
  assert.ok(a && Array.isArray(a.in), 'the scoped allow exists');
  const literal = a.in
    .filter((p) => typeof p === 'string' && !/[*?[\]{}]/.test(p))
    .map((p) => p.replace(/^\.?\/+/, ''));
  const files = literal.filter((p) => p.startsWith('src/') && existsSync(path.join(ROOT, p)));
  assert.ok(files.length > 0, `a source file under src/ is named in \`in\`: ${JSON.stringify(a.in)}`);
  const holds = files.filter((p) => fold(readFileSync(path.join(ROOT, p), 'utf8')).includes(fold(TITLE)));
  assert.ok(holds.length > 0, `one of ${JSON.stringify(files)} holds the title`);
});

// Files that have nothing to do with the notice or the gate. Each gets the title written into it in a temporary root
// that mirrors the repository's layout, and the real denylist must refuse every one.
const PROBES = [
  'src/rules/rules.js',
  'src/rules/play.js',
  'src/rules/samples.js',
  'src/shared/dom.js',
  'src/worker/index.js',
  'src/worker/headers.js',
  'src/library/store.js',
  'scripts/check-content.mjs',
  'tests/unit/n4-probe.test.mjs',
  'migrations/0099_probe.sql',
  'dist/lib/dcc-rules.mjs',
  'dist/site/js/dcc-rules.js',
];
test('N4-AC1 the real denylist still refuses the title everywhere else (rules, worker, DOM helper, scripts, tests, migrations, the built rules bundle)', (t) => {
  const dir = tempDir(t);
  for (const rel of PROBES) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    const text = rel.endsWith('.sql') ? `-- ${TITLE} probe\n` : `// ${TITLE} probe\n`;
    writeFileSync(path.join(dir, rel), text);
  }
  const res = run(['--denylist', DENYLIST, '--root', dir, ...PROBES]);
  assert.equal(res.status, 1, show(res));
  const reported = new Set(matches(res).map((l) => MATCH_LINE.exec(l)[1]));
  const missed = PROBES.filter((p) => !reported.has(p));
  assert.deepEqual(missed, [], `the title passed in: ${missed.join(', ')}\n${show(res)}`);
  for (const l of matches(res)) assert.equal(MATCH_LINE.exec(l)[4], LAST, l);
});

test("N4-AC1 the title's last word alone is still refused in the notice/gate module itself (R5)", (t) => {
  const d = realDenylist();
  const a = (d.allow || []).find((x) => x && fold(x.phrase) === fold(TITLE));
  assert.ok(a && Array.isArray(a.in), 'the scoped allow exists');
  const literal = a.in
    .filter((p) => typeof p === 'string' && !/[*?[\]{}]/.test(p))
    .map((p) => p.replace(/^\.?\/+/, ''));
  const target = literal.find((p) => p.startsWith('src/')) || 'src/shared/notice.js';
  const dir = tempDir(t);
  mkdirSync(path.dirname(path.join(dir, target)), { recursive: true });
  writeFileSync(path.join(dir, target), `// ${TITLE} is allowed here\n// ${LAST} alone is not\n`);
  const res = run(['--denylist', DENYLIST, '--root', dir, target]);
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), [`${target}:2:4: "${LAST}" (character)`], show(res));
});
