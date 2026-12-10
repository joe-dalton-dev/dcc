// Unit tests for the content denylist check, SPEC C2 (workstream C) and docs/ARCHITECTURE.md "Content check contract":
//   node scripts/check-content.mjs [--denylist <file>] [--root <dir>] [path ...]
// The script runs as a child process from the repository root. Fixtures live in tests/content/fixtures/ and use
// invented terms only (Zorbulon, Quaxle Tonic, Glimmerwick, and the generic "rat" from the spec's example);
// the real denylist excludes that folder. Every test name starts with the AC id it checks.
// Run: node --test tests/unit/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
// DCC_CONTENT_SCRIPT runs the same tests against another implementation (path relative to the repository root)
const SCRIPT = process.env.DCC_CONTENT_SCRIPT || 'scripts/check-content.mjs';
const FIX = path.join(ROOT, 'tests/content/fixtures');
const BASIC = path.join(FIX, 'basic.denylist.json');

/** Run the check from the repository root; returns status, stdout and stderr lines. */
function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  const lines = (r.stdout || '').split(/\r?\n/).filter((l) => l.trim() !== '');
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', lines, error: r.error };
}
/** Run against the fixture denylist with --root at the fixtures folder. */
const fixture = (...paths) => run(['--denylist', BASIC, '--root', FIX, ...paths]);

const MATCH_LINE = /^(.+):(\d+):(\d+): "(.+)" \((.+)\)$/;
const matches = (res) => res.lines.filter((l) => MATCH_LINE.test(l)).sort();
const skipped = (res) => res.lines.filter((l) => l.startsWith('skipped (missing): '));
// `content check: <n> match(es) in <files> file(s), <scanned> file(s) scanned`; plain plurals are accepted too
const SUMMARY = /^content check: (\d+) match(?:es|\(es\))? in (\d+) files?(?:\(s\))?, (\d+) files?(?:\(s\))? scanned$/;
function summary(res) {
  const last = res.lines[res.lines.length - 1] || '';
  const m = SUMMARY.exec(last.trim());
  assert.ok(
    m,
    `the last line is the summary; got ${JSON.stringify(last)}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
  );
  return { matches: +m[1], files: +m[2], scanned: +m[3] };
}
const show = (res) => `exit ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`;

// Expected matches, hand-computed from the fixture files (1-based line and column; the term as the denylist writes it)
const CREATURES = [
  'tree/code/creatures.js:2:6: "Zorbulon" (monster)', // "// A ZORBULON lurks here."
  'tree/code/creatures.js:4:6: "rat" (critter)', // "// A rat, a (rat) and rat."
  'tree/code/creatures.js:4:14: "rat" (critter)',
  'tree/code/creatures.js:4:23: "rat" (critter)',
  'tree/code/creatures.js:6:25: "Zorbulon" (monster)', // "// zorbulon DANCE and a Zorbulon." (allow phrase blanked)
  'tree/code/creatures.js:7:4: "Glimmerwick" (gear)', // "only" tree/code/
];
const ITEMS = [
  'tree/code/items.mjs:1:4: "Quaxle Tonic" (item)', // space
  'tree/code/items.mjs:2:4: "Quaxle Tonic" (item)', // tab, other case
  'tree/code/items.mjs:3:4: "Quaxle Tonic" (item)', // hyphen
  'tree/code/items.mjs:4:4: "Quaxle Tonic" (item)', // a run of space, hyphen, space, tab, space
];
const NOTES = ['tree/docs/notes.md:4:3: "Zorbulon" (monster)'];
const EXTS = ['js', 'mjs', 'cjs', 'html', 'css', 'json', 'md', 'py', 'sh', 'txt', 'yml', 'yaml', 'svg'];
const EXT_COL = {
  js: 4,
  mjs: 4,
  cjs: 4,
  html: 4,
  css: 4,
  json: 9,
  md: 3,
  py: 3,
  sh: 3,
  txt: 1,
  yml: 4,
  yaml: 4,
  svg: 48,
};
const EXT_LINES = EXTS.map((e) => `tree/ext/sample.${e}:1:${EXT_COL[e]}: "Zorbulon" (monster)`);
const ALL_TREE = [...CREATURES, ...ITEMS, ...NOTES, ...EXT_LINES].sort();

// ---------------------------------------------------------------- C2-AC1 output and exit codes
test('C2-AC1 each match prints `path:line:column: "term" (category)`, then a one-line summary; exit 1', () => {
  const res = fixture('tree/code');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), [...CREATURES, ...ITEMS].sort(), show(res));
  assert.deepEqual(summary(res), { matches: 10, files: 2, scanned: 2 }, show(res));
});

test('C2-AC1 no match: exit 0, no match lines, and the summary still printed', () => {
  const res = fixture('tree/docs/clean.txt');
  assert.equal(res.status, 0, show(res));
  assert.deepEqual(matches(res), [], show(res));
  assert.deepEqual(summary(res), { matches: 0, files: 0, scanned: 1 }, show(res));
});

test('C2-AC1 C2-AC7 with no paths it scans the denylist `scan` list (relative to --root) and reports every match', () => {
  const res = fixture();
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), ALL_TREE, show(res));
  assert.deepEqual(skipped(res), ['skipped (missing): missing-dir'], show(res));
  // 17 text files read: creatures.js, items.mjs, notes.md, clean.txt and 13 in tree/ext; 16 of them have matches
  assert.deepEqual(summary(res), { matches: 24, files: 16, scanned: 17 }, show(res));
});

test('C2-AC1 match lines go to stdout, nothing about matches goes to stderr', () => {
  const res = fixture('tree/docs/notes.md');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), NOTES, show(res));
  assert.ok(!/Zorbulon/.test(res.stderr), show(res));
});

// ---------------------------------------------------------------- C2-AC2 matching rules
test('C2-AC1 C2-AC2 matching ignores letter case; a term is printed as the denylist writes it, not as found', () => {
  const res = fixture('tree/code/creatures.js', 'tree/code/items.mjs');
  const m = matches(res);
  assert.ok(m.includes('tree/code/creatures.js:2:6: "Zorbulon" (monster)'), 'ZORBULON matches Zorbulon\n' + show(res));
  assert.ok(
    m.includes('tree/code/items.mjs:2:4: "Quaxle Tonic" (item)'),
    'quaxle<tab>TONIC matches Quaxle Tonic\n' + show(res),
  );
});

test('C2-AC2 whole words only: "rat" does not match inside "ratio" or "pirate", and does match next to punctuation', () => {
  const res = fixture('tree/code/creatures.js');
  const rats = matches(res).filter((l) => l.includes('"rat"'));
  assert.ok(
    !rats.some((l) => l.startsWith('tree/code/creatures.js:3:')),
    'line 3 has only "ratio" and "pirate"\n' + show(res),
  );
  assert.deepEqual(rats, CREATURES.filter((l) => l.includes('"rat"')).sort(), show(res));
});

test('C2-AC2 word characters are Unicode letters, marks and digits; `_`, `-` and `.` are boundaries', () => {
  // words/boundaries.txt: rat-like, _rat_, rat.js, ratio, Ärat, rat9, 9rat, rat + combining acute, "a rat_9 b"
  const res = fixture('words/boundaries.txt');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(
    matches(res),
    [
      'words/boundaries.txt:1:1: "rat" (critter)', // rat-like
      'words/boundaries.txt:2:2: "rat" (critter)', // _rat_
      'words/boundaries.txt:3:1: "rat" (critter)', // rat.js
      'words/boundaries.txt:9:3: "rat" (critter)', // a rat_9 b
    ],
    'not ratio, Ärat (letter), rat9 / 9rat (digit) or rat with a combining mark\n' + show(res),
  );
  assert.deepEqual(summary(res), { matches: 4, files: 1, scanned: 1 }, show(res));
});

test('C2-AC2 a space in a term matches any run of spaces, tabs or hyphens; joined words do not match', () => {
  const res = fixture('tree/code/items.mjs');
  assert.deepEqual(matches(res), ITEMS, show(res));
  assert.ok(
    !matches(res).some((l) => l.startsWith('tree/code/items.mjs:5:')),
    '"QuaxleTonic" is one word\n' + show(res),
  );
});

test('C2-AC2 a term split across two lines is not matched (files are checked line by line)', () => {
  const res = fixture('tree/code/items.mjs');
  const lines67 = matches(res).filter((l) => /^tree\/code\/items\.mjs:[67]:/.test(l));
  assert.deepEqual(lines67, [], show(res));
  assert.deepEqual(summary(res), { matches: 4, files: 1, scanned: 1 }, show(res));
});

// ---------------------------------------------------------------- C2-AC3 allow phrases
test('C2-AC3 an allow phrase is blanked out case-insensitively: the denied word inside it passes, alone it fails', () => {
  const res = fixture('tree/code/creatures.js');
  const z = matches(res).filter((l) => l.includes('"Zorbulon"'));
  // line 5 "The Zorbulon Dance": allowed; line 6 "zorbulon DANCE and a Zorbulon": only the lone word, at its own column
  assert.deepEqual(
    z,
    ['tree/code/creatures.js:2:6: "Zorbulon" (monster)', 'tree/code/creatures.js:6:25: "Zorbulon" (monster)'],
    show(res),
  );
});

// ---------------------------------------------------------------- C2-AC4 only
test('C2-AC4 an entry with `only` path prefixes is checked only under those prefixes', () => {
  const res = fixture('tree');
  const g = matches(res).filter((l) => l.includes('"Glimmerwick"'));
  assert.deepEqual(g, ['tree/code/creatures.js:7:4: "Glimmerwick" (gear)'], 'not in tree/docs/notes.md\n' + show(res));
});

// ---------------------------------------------------------------- C2-AC5 exclude, missing paths, binary files
test('C2-AC5 paths under `exclude` are never read', () => {
  const res = fixture('tree');
  assert.ok(!res.stdout.includes('tree/skipme'), show(res));
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(summary(res), { matches: 24, files: 16, scanned: 17 }, show(res));
});

test('C2-AC5 `exclude` always wins: an excluded file passed directly is never read, nor counted as scanned', () => {
  const res = fixture('tree/skipme/hidden.js');
  assert.equal(res.status, 0, show(res));
  assert.deepEqual(matches(res), [], show(res));
  assert.deepEqual(summary(res), { matches: 0, files: 0, scanned: 0 }, show(res));
});

test('C2-AC5 `exclude` always wins: an excluded folder passed directly is never read', () => {
  const res = fixture('tree/skipme', 'tree/docs/clean.txt');
  assert.equal(res.status, 0, show(res));
  assert.ok(!res.stdout.includes('tree/skipme/'), show(res));
  assert.deepEqual(summary(res), { matches: 0, files: 0, scanned: 1 }, show(res));
});

test('C2-AC5 a scan path that does not exist is listed as skipped, not an error', () => {
  const res = fixture('no-such-dir', 'tree/docs/clean.txt');
  assert.equal(res.status, 0, show(res));
  assert.deepEqual(skipped(res), ['skipped (missing): no-such-dir'], show(res));
  assert.deepEqual(summary(res), { matches: 0, files: 0, scanned: 1 }, show(res));
});

test('C2-AC5 only a missing path: skipped, exit 0, nothing scanned', () => {
  const res = fixture('no-such-dir');
  assert.equal(res.status, 0, show(res));
  assert.deepEqual(skipped(res), ['skipped (missing): no-such-dir'], show(res));
  assert.deepEqual(summary(res), { matches: 0, files: 0, scanned: 0 }, show(res));
});

test('C2-AC5 binary files and files outside the text extensions are skipped', () => {
  const res = fixture('tree/bin');
  assert.equal(res.status, 0, show(res));
  assert.deepEqual(matches(res), [], show(res));
  assert.deepEqual(summary(res), { matches: 0, files: 0, scanned: 0 }, show(res));
});

test('C2-AC5 every text extension (.js .mjs .cjs .html .css .json .md .py .sh .txt .yml .yaml .svg) is checked', () => {
  const res = fixture('tree/ext');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), [...EXT_LINES].sort(), show(res));
  assert.deepEqual(summary(res), { matches: 13, files: 13, scanned: 13 }, show(res));
});

// ---------------------------------------------------------------- C2-AC6 bad denylists
for (const [label, file] of [
  ['a missing denylist file', path.join(FIX, 'does-not-exist.denylist.json')],
  ['a denylist that is not JSON', path.join(FIX, 'not-json.denylist.json')],
  ['a denylist with no `entries`', path.join(FIX, 'no-entries.denylist.json')],
  ['a denylist with an empty `entries` list', path.join(FIX, 'empty-entries.denylist.json')],
  ['a denylist entry with no `term`', path.join(FIX, 'no-term.denylist.json')],
]) {
  test(`C2-AC6 ${label} exits 2 with a message on stderr, never 0`, () => {
    const res = run(['--denylist', file, '--root', FIX, 'tree']);
    assert.equal(res.status, 2, show(res));
    assert.ok(res.stderr.trim().length > 0, 'a clear message on stderr\n' + show(res));
  });
}

test('C2-AC6 a usage error (--denylist with no file) exits 2 with a message on stderr', () => {
  const res = run(['--denylist']);
  assert.equal(res.status, 2, show(res));
  assert.ok(res.stderr.trim().length > 0, show(res));
});

// ---------------------------------------------------------------- C2-AC7 overrides
test('C2-AC7 extra arguments replace the scan paths', () => {
  const res = fixture('tree/docs');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), NOTES, show(res));
  assert.deepEqual(skipped(res), [], 'the denylist scan list (with missing-dir) is not used\n' + show(res));
  assert.deepEqual(summary(res), { matches: 1, files: 1, scanned: 2 }, show(res));
});

test('C2-AC7 a file passed directly is checked even when it is not under a scan path', () => {
  const res = fixture('loose/direct.txt');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), ['loose/direct.txt:1:22: "Zorbulon" (monster)'], show(res));
  assert.deepEqual(summary(res), { matches: 1, files: 1, scanned: 1 }, show(res));
});

test('C2-AC7 --denylist overrides the default; without --root, paths are relative to the repository root', () => {
  const res = run(['--denylist', BASIC, 'tests/content/fixtures/loose/direct.txt']);
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), ['tests/content/fixtures/loose/direct.txt:1:22: "Zorbulon" (monster)'], show(res));
});

test('C2-AC7 a --denylist path relative to the current directory works (not resolved against --root)', () => {
  const res = run(['--denylist', 'tests/content/fixtures/basic.denylist.json', '--root', FIX, 'loose/direct.txt']);
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), ['loose/direct.txt:1:22: "Zorbulon" (monster)'], show(res));
});

test('C2-AC7 without --denylist, the denylist is <root>/content/denylist.json', () => {
  const res = run(['--root', path.join(FIX, 'altroot')]);
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), ['notes/a.txt:1:3: "Glimmerwick" (gear)'], show(res));
  assert.deepEqual(summary(res), { matches: 1, files: 1, scanned: 1 }, show(res));
});

test('C2-AC7 --root changes what paths and `only` prefixes are relative to', () => {
  const res = run(['--denylist', BASIC, '--root', path.join(FIX, 'tree'), 'code/creatures.js']);
  assert.equal(res.status, 1, show(res));
  // "only": ["tree/code/"] is relative to --root, so with --root at tree/ it no longer applies to code/creatures.js
  assert.ok(!matches(res).some((l) => l.includes('"Glimmerwick"')), show(res));
  assert.ok(matches(res).includes('code/creatures.js:2:6: "Zorbulon" (monster)'), show(res));
});

// ---------------------------------------------------------------- C2-AC8 the repository is clean
test('C2-AC8 the repository is clean: the check with its defaults exits 0 (dist/ missing is skipped, not an error)', () => {
  const res = run([]);
  assert.equal(res.status, 0, `the repository has denied names:\n${matches(res).join('\n')}\n${show(res)}`);
  summary(res);
  for (const s of skipped(res)) assert.equal(s, 'skipped (missing): dist', show(res));
});

// ---------------------------------------------------------------- C2-AC9 the denylist itself
test('C2-AC9 content/denylist.json parses: version 1, a scan list, and entries that each have a term and a category', () => {
  const d = JSON.parse(readFileSync(path.join(ROOT, 'content/denylist.json'), 'utf8'));
  assert.equal(d.version, 1);
  assert.ok(Array.isArray(d.scan) && d.scan.length > 0, 'a scan list');
  for (const p of ['src', 'scripts', 'tests', 'dist']) assert.ok(d.scan.includes(p), `scan includes ${p} (C2-AC8)`);
  assert.ok(Array.isArray(d.exclude) && d.exclude.includes('tests/content/fixtures'), 'test fixtures are excluded');
  assert.ok(Array.isArray(d.entries) && d.entries.length > 0, 'entries');
  d.entries.forEach((e, i) => {
    assert.ok(typeof e.term === 'string' && e.term.trim() !== '', `entry ${i} has a term`);
    assert.ok(typeof e.category === 'string' && e.category.trim() !== '', `entry ${i} has a category`);
    if (e.only !== undefined) assert.ok(Array.isArray(e.only) && e.only.length > 0, `entry ${i}: only is a list`);
  });
});

test('C2-AC9 every `allow` and `left_out` item says why', () => {
  const d = JSON.parse(readFileSync(path.join(ROOT, 'content/denylist.json'), 'utf8'));
  for (const key of ['allow', 'left_out']) {
    const list = d[key] === undefined ? [] : d[key];
    assert.ok(Array.isArray(list), `${key} is a list`);
    list.forEach((x, i) => {
      assert.ok(x && typeof x.why === 'string' && x.why.trim() !== '', `${key}[${i}] has a non-empty why`);
    });
  }
  (d.allow || []).forEach((a, i) =>
    assert.ok(typeof a.phrase === 'string' && a.phrase.trim() !== '', `allow[${i}] has a phrase`),
  );
});
