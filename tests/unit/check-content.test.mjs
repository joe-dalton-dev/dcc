// Unit tests for the content denylist check, SPEC C2 (workstream C) and docs/ARCHITECTURE.md "Content check contract":
//   node scripts/check-content.mjs [--denylist <file>] [--root <dir>] [path ...]
// The script runs as a child process from the repository root. Fixtures live in tests/content/fixtures/ and use
// invented terms only (Zorbulon, Quaxle Tonic, Glimmerwick, and the generic "rat" from the spec's example);
// the real denylist excludes that folder. Every test name starts with the AC id it checks.
// Run: node --test tests/unit/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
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
  'tree/code/items.mjs:5:4: "Quaxle Tonic" (item)', // "QuaxleTonic": a PascalCase join (C2-AC2 as of d234b12)
];
const NOTES = ['tree/docs/notes.md:4:3: "Zorbulon" (monster)'];
// C2-AC5 text extensions (as of d234b12): one tree/ext/sample.<ext> each, plus upper.TS and upper.HTML
const EXTS = [
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'mts',
  'cts',
  'html',
  'htm',
  'css',
  'json',
  'jsonc',
  'json5',
  'toml',
  'xml',
  'md',
  'py',
  'sh',
  'txt',
  'csv',
  'yml',
  'yaml',
  'svg',
  'webmanifest',
];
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
  jsx: 4,
  ts: 4,
  tsx: 4,
  mts: 4,
  cts: 4,
  htm: 4,
  jsonc: 4,
  json5: 4,
  toml: 3,
  xml: 4,
  csv: 3,
  webmanifest: 12,
};
const EXT_LINES = [
  ...EXTS.map((e) => `tree/ext/sample.${e}:1:${EXT_COL[e]}: "Zorbulon" (monster)`),
  'tree/ext/upper.HTML:1:4: "Zorbulon" (monster)',
  'tree/ext/upper.TS:1:4: "Zorbulon" (monster)',
];
const ALL_TREE = [...CREATURES, ...ITEMS, ...NOTES, ...EXT_LINES].sort();

// ---------------------------------------------------------------- C2-AC1 output and exit codes
test('C2-AC1 each match prints `path:line:column: "term" (category)`, then a one-line summary; exit 1', () => {
  const res = fixture('tree/code');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), [...CREATURES, ...ITEMS].sort(), show(res));
  assert.deepEqual(summary(res), { matches: 11, files: 2, scanned: 2 }, show(res));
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
  // 31 text files read: creatures.js, items.mjs, notes.md, clean.txt and 27 in tree/ext; 30 of them have matches
  assert.deepEqual(summary(res), { matches: 39, files: 30, scanned: 31 }, show(res));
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

// words/forms.txt, one form per line (NBSP is U+00A0, ’ is U+2019); every match starts before any non-ASCII character
const FORMS = [
  'words/forms.txt:1:1: "Zorbulon" (monster)', // Zorbulons
  'words/forms.txt:2:1: "Zorbulon" (monster)', // Zorbulones
  'words/forms.txt:3:1: "Zorbulon" (monster)', // Zorbulon's
  'words/forms.txt:4:1: "Zorbulon" (monster)', // Zorbulon’s
  'words/forms.txt:5:3: "Zorbulon" (monster)', // doZorbulon
  'words/forms.txt:6:1: "Zorbulon" (monster)', // zorbulonList
  'words/forms.txt:7:1: "Zorbulon" (monster)', // ZorbulonEngine
  'words/forms.txt:8:1: "Quaxle Tonic" (item)', // quaxleTonic
  // 9 Zorbulonx, 10 xzorbulon: no match
  'words/forms.txt:11:1: "Quaxle Tonic" (item)', // Quaxle<NBSP>Tonic
  'words/forms.txt:12:1: "Quaxle Tonic" (item)', // Quaxle&nbsp;Tonic
  'words/forms.txt:13:1: "Quaxle Tonic" (item)', // Quaxle_Tonic
  'words/forms.txt:14:1: "Quaxle Tonic" (item)', // Quaxle-Tonic
  'words/forms.txt:15:1: "Quaxle Tonic" (item)', // Quaxle_-&nbsp;<NBSP> <TAB>-Tonic
  'words/forms.txt:16:1: "Snorf-Gadget" (gear)', // Snorf Gadget: a hyphenated term in its spaced form
  'words/forms.txt:17:1: "Snorf-Gadget" (gear)', // snorf_gadget
  'words/forms.txt:18:1: "Mog\'s Lantern" (item)', // Mog’s Lantern: a straight apostrophe in the term, curly in the file
  'words/forms.txt:19:1: "Mog\'s Lantern" (item)', // mog's lantern
  // 20 quaxletonic, 21 "ratio pirate Ärat rat9": no match
  'words/forms.txt:22:5: "Zorbulon" (monster)', // the Zorbulon’s den
];
const formsRun = () => fixture('words/forms.txt');
const formLines = (res, nums) =>
  matches(res).filter((l) => nums.includes(Number(/^words\/forms\.txt:(\d+):/.exec(l)?.[1])));
const expectedLines = (nums) =>
  FORMS.filter((l) => nums.includes(Number(/^words\/forms\.txt:(\d+):/.exec(l)[1]))).sort();

test("C2-AC2 plurals and possessives match: Zorbulons, Zorbulones, Zorbulon's, Zorbulon’s", () => {
  const res = formsRun();
  assert.deepEqual(formLines(res, [1, 2, 3, 4, 22]), expectedLines([1, 2, 3, 4, 22]), show(res));
});

test('C2-AC2 camelCase and PascalCase joins are word boundaries: doZorbulon, zorbulonList, ZorbulonEngine, quaxleTonic', () => {
  const res = formsRun();
  assert.deepEqual(formLines(res, [5, 6, 7, 8]), expectedLines([5, 6, 7, 8]), show(res));
});

test('C2-AC2 lowercase on both sides is not a camel boundary: Zorbulonx, xzorbulon and quaxletonic do not match', () => {
  const res = formsRun();
  assert.deepEqual(formLines(res, [9, 10, 20]), [], show(res));
});

test('C2-AC2 separators between words: NBSP, &nbsp;, _, - and runs of them; a hyphenated term matches its spaced form', () => {
  const res = formsRun();
  const nums = [11, 12, 13, 14, 15, 16, 17];
  assert.deepEqual(formLines(res, nums), expectedLines(nums), show(res));
});

test('C2-AC2 an apostrophe in a term matches a straight or a curly apostrophe', () => {
  const res = formsRun();
  assert.deepEqual(formLines(res, [18, 19]), expectedLines([18, 19]), show(res));
});

test('C2-AC2 the forms file as a whole: every expected match and nothing else (ratio, pirate, Ärat, rat9 stay clean)', () => {
  const res = formsRun();
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), [...FORMS].sort(), show(res));
  assert.deepEqual(summary(res), { matches: 18, files: 1, scanned: 1 }, show(res));
});

test('C2-AC2 a space in a term matches any run of spaces, tabs or hyphens, and a PascalCase join (QuaxleTonic)', () => {
  const res = fixture('tree/code/items.mjs');
  assert.deepEqual(matches(res), ITEMS, show(res));
});

test('C2-AC2 a term split across two lines is not matched (files are checked line by line)', () => {
  const res = fixture('tree/code/items.mjs');
  const lines67 = matches(res).filter((l) => /^tree\/code\/items\.mjs:[67]:/.test(l));
  assert.deepEqual(lines67, [], show(res));
  assert.deepEqual(summary(res), { matches: 5, files: 1, scanned: 1 }, show(res));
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
  assert.deepEqual(summary(res), { matches: 39, files: 30, scanned: 31 }, show(res));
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

// ---------------------------------------------------------------- C2-AC5 path normalisation and symbolic links
/** A temporary folder, removed after the test */
function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dcc-content-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const PATH_FORMS = {
  './x/': (p) => `./${p}/`,
  '/x/': (p) => `/${p}/`,
  x: (p) => p,
  'x/y/..': (p) => `${p}/y/..`,
};
for (const [label, f] of Object.entries(PATH_FORMS)) {
  test(`C2-AC5 scan, exclude and only paths written as ${label} mean the same path`, (t) => {
    const dl = path.join(tempDir(t), 'denylist.json');
    writeFileSync(
      dl,
      JSON.stringify({
        version: 1,
        scan: [f('tree/code'), f('tree/docs')],
        exclude: [f('tree/docs')],
        entries: [
          { term: 'Zorbulon', category: 'monster' },
          { term: 'Glimmerwick', category: 'gear', only: [f('tree/code')] },
        ],
      }),
    );
    const res = run(['--denylist', dl, '--root', FIX]);
    assert.equal(res.status, 1, show(res));
    // no allow list here, so "The Zorbulon Dance" (line 5) and "zorbulon DANCE" (line 6) match too; tree/docs is excluded
    assert.deepEqual(
      matches(res),
      [
        'tree/code/creatures.js:2:6: "Zorbulon" (monster)',
        'tree/code/creatures.js:5:8: "Zorbulon" (monster)',
        'tree/code/creatures.js:6:25: "Zorbulon" (monster)',
        'tree/code/creatures.js:6:4: "Zorbulon" (monster)',
        'tree/code/creatures.js:7:4: "Glimmerwick" (gear)',
      ],
      show(res),
    );
    assert.deepEqual(skipped(res), [], show(res));
    assert.deepEqual(summary(res), { matches: 5, files: 1, scanned: 2 }, show(res));
  });
}

test('C2-AC5 symbolic links are never followed (made at test time; skipped where the OS cannot make them)', (t) => {
  const dir = tempDir(t);
  mkdirSync(path.join(dir, 'real'));
  mkdirSync(path.join(dir, 'scan'));
  writeFileSync(path.join(dir, 'real', 'target.txt'), 'A Zorbulon behind a link.\n');
  writeFileSync(path.join(dir, 'scan', 'plain.txt'), 'Nothing to see here.\n');
  try {
    symlinkSync(path.join(dir, 'real'), path.join(dir, 'scan', 'linkdir'), 'dir');
    symlinkSync(path.join(dir, 'real', 'target.txt'), path.join(dir, 'scan', 'linkfile.txt'), 'file');
  } catch (e) {
    t.skip(`this OS cannot create symbolic links here (${e.code || e.message}); C2-AC5 symlink case not checked`);
    return;
  }
  const dl = path.join(dir, 'denylist.json');
  writeFileSync(
    dl,
    JSON.stringify({ version: 1, scan: ['scan'], entries: [{ term: 'Zorbulon', category: 'monster' }] }),
  );
  const res = run(['--denylist', dl, '--root', dir]);
  assert.equal(res.status, 0, 'neither the linked folder nor the linked file is read\n' + show(res));
  assert.deepEqual(matches(res), [], show(res));
  assert.deepEqual(summary(res), { matches: 0, files: 0, scanned: 1 }, show(res));
  const direct = run(['--denylist', dl, '--root', dir, 'scan/linkfile.txt', 'scan/linkdir']);
  assert.notEqual(direct.status, 2, show(direct));
  assert.deepEqual(matches(direct), [], 'a link passed directly is not followed either\n' + show(direct));
});

test('C2-AC5 every text extension is checked, case-insensitively (.TS and .HTML too)', () => {
  const res = fixture('tree/ext');
  assert.equal(res.status, 1, show(res));
  assert.deepEqual(matches(res), [...EXT_LINES].sort(), show(res));
  assert.deepEqual(summary(res), { matches: 27, files: 27, scanned: 27 }, show(res));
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

// ---------------------------------------------------------------- C2-AC6 slips that would switch the check off
/** A denylist in a temp folder: the fixture terms, scanning `tree`, with the given changes */
function tempDenylist(t, changes) {
  const dl = path.join(tempDir(t), 'denylist.json');
  const base = { version: 1, scan: ['tree'], entries: [{ term: 'Zorbulon', category: 'monster' }] };
  writeFileSync(dl, JSON.stringify({ ...base, ...changes }));
  return dl;
}

for (const ex of ['.', '/', '', 'src/..', './']) {
  test(`C2-AC6 an exclude that normalises to the whole root (${JSON.stringify(ex)}) exits 2 with a message on stderr`, (t) => {
    const res = run(['--denylist', tempDenylist(t, { exclude: [ex] }), '--root', FIX]);
    assert.equal(res.status, 2, show(res));
    assert.ok(res.stderr.trim().length > 0, show(res));
  });
}

test('C2-AC6 a scan path outside --root in the denylist (../loose) exits 2 with a message on stderr', (t) => {
  // --root is tree/, and ../loose (fixtures/loose) holds a match: it must be an error, never read or skipped quietly
  const res = run(['--denylist', tempDenylist(t, { scan: ['code', '../loose'] }), '--root', path.join(FIX, 'tree')]);
  assert.equal(res.status, 2, show(res));
  assert.ok(res.stderr.trim().length > 0, show(res));
});

test('C2-AC6 a scan path outside --root on the command line (../x, or x/../../y) exits 2 with a message on stderr', () => {
  for (const arg of ['../loose/direct.txt', 'code/../../loose/direct.txt']) {
    const res = run(['--denylist', BASIC, '--root', path.join(FIX, 'tree'), arg]);
    assert.equal(res.status, 2, `${arg}\n` + show(res));
    assert.ok(res.stderr.trim().length > 0, `${arg}\n` + show(res));
  }
});

test('C2-AC6 an absolute scan path outside --root on the command line exits 2 with a message on stderr', () => {
  const res = run(['--denylist', BASIC, '--root', path.join(FIX, 'tree'), path.join(FIX, 'loose', 'direct.txt')]);
  assert.equal(res.status, 2, show(res));
  assert.ok(res.stderr.trim().length > 0, show(res));
});

test('C2-AC6 a skipped symbolic link prints `skipped (symlink): <path>`, met in a walk or passed directly', (t) => {
  const dir = tempDir(t);
  mkdirSync(path.join(dir, 'real'));
  mkdirSync(path.join(dir, 'scan'));
  writeFileSync(path.join(dir, 'real', 'target.txt'), 'A Zorbulon behind a link.\n');
  writeFileSync(path.join(dir, 'scan', 'plain.txt'), 'Nothing to see here.\n');
  try {
    symlinkSync(path.join(dir, 'real'), path.join(dir, 'scan', 'linkdir'), 'dir');
    symlinkSync(path.join(dir, 'real', 'target.txt'), path.join(dir, 'scan', 'linkfile.txt'), 'file');
  } catch (e) {
    t.skip(`this OS cannot create symbolic links here (${e.code || e.message}); C2-AC6 symlink line not checked`);
    return;
  }
  const dl = path.join(dir, 'denylist.json');
  writeFileSync(
    dl,
    JSON.stringify({ version: 1, scan: ['scan'], entries: [{ term: 'Zorbulon', category: 'monster' }] }),
  );
  const links = (res) => res.lines.filter((l) => l.startsWith('skipped (symlink): ')).sort();
  const walked = run(['--denylist', dl, '--root', dir]);
  assert.equal(walked.status, 0, show(walked));
  assert.deepEqual(
    links(walked),
    ['skipped (symlink): scan/linkdir', 'skipped (symlink): scan/linkfile.txt'],
    'met in a walk\n' + show(walked),
  );
  assert.deepEqual(summary(walked), { matches: 0, files: 0, scanned: 1 }, show(walked));
  const direct = run(['--denylist', dl, '--root', dir, 'scan/linkfile.txt', 'scan/linkdir']);
  assert.equal(direct.status, 0, show(direct));
  assert.deepEqual(
    links(direct),
    ['skipped (symlink): scan/linkdir', 'skipped (symlink): scan/linkfile.txt'],
    'passed directly\n' + show(direct),
  );
  assert.deepEqual(summary(direct), { matches: 0, files: 0, scanned: 0 }, show(direct));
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
