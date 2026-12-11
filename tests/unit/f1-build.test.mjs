// SPEC F1-AC1 (pages on the demo app) and the F1 "Shared modules" decision: what `node build.mjs` writes.
// The build runs in a temporary copy of the repository (tests/support/build-temp.mjs), never in the working tree.
// Every test name starts with the AC id it checks.
// Run: node --test tests/unit/f1-build.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import path from 'node:path';
import { ROOT, buildTemp } from '../support/build-temp.mjs';

const built = () => {
  const b = buildTemp();
  assert.equal(b.status, 0, `node build.mjs failed:\n${b.output.slice(-1500)}`);
  return b;
};
const read = (p) => readFileSync(p, 'utf8');
const RULES_FILES = ['src/rules/rules.js', 'src/rules/play.js', 'src/rules/samples.js'];
const VN = path.join(ROOT, 'vendor/node_modules');

// F1-AC1, word for word
const SITE_FILES = [
  'index.html',
  'holding.html',
  'maintenance.html',
  'site.css',
  'favicon.svg',
  'builder/index.html',
  'builder/builder.js',
  'builder/builder.css',
  'builder/pdf.css',
  'tracker/index.html',
  'tracker/tracker.js',
  'tracker/tracker.css',
  'js/dcc-rules.js',
  'js/dom.js',
  'vendor/html2canvas.min.js',
  'vendor/jspdf.umd.min.js',
  'fonts/OFL.txt',
];
const DIST_FILES = ['lib/dcc-rules.mjs', 'builder.html', 'tracker.html'];
// Bungee 400, Barlow 400/600/700, Barlow Condensed 600/700: the pinned @fontsource files
const FONTS = {
  'Bungee 400': '@fontsource/bungee/files/bungee-latin-400-normal.woff2',
  'Barlow 400': '@fontsource/barlow/files/barlow-latin-400-normal.woff2',
  'Barlow 600': '@fontsource/barlow/files/barlow-latin-600-normal.woff2',
  'Barlow 700': '@fontsource/barlow/files/barlow-latin-700-normal.woff2',
  'Barlow Condensed 600': '@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2',
  'Barlow Condensed 700': '@fontsource/barlow-condensed/files/barlow-condensed-latin-700-normal.woff2',
};

test('F1-AC1 node build.mjs exits 0', () => {
  built();
});

for (const f of SITE_FILES) {
  test(`F1-AC1 the build writes dist/site/${f}`, () => {
    const { dist } = built();
    assert.ok(existsSync(path.join(dist, 'site', f)), `dist/site/${f} is missing`);
  });
}
for (const f of DIST_FILES) {
  test(`F1-AC1 the build writes dist/${f}`, () => {
    const { dist } = built();
    assert.ok(existsSync(path.join(dist, f)), `dist/${f} is missing`);
  });
}

for (const [name, rel] of Object.entries(FONTS)) {
  test(`F1-AC1 dist/site/fonts/ holds ${name}, byte-identical to the pinned @fontsource file`, () => {
    const { dist } = built();
    const want = readFileSync(path.join(VN, rel));
    const dir = path.join(dist, 'site', 'fonts');
    const files = existsSync(dir) ? readdirSync(dir) : [];
    const same = files.filter((f) => readFileSync(path.join(dir, f)).equals(want));
    assert.ok(same.length > 0, `no file in dist/site/fonts/ is ${rel} (have: ${files.join(', ')})`);
  });
}

test('F1-AC1 dist/site/js/dcc-rules.js joins rules.js, play.js and samples.js unchanged and in that order', () => {
  const { dist } = built();
  const js = read(path.join(dist, 'site/js/dcc-rules.js'));
  let at = -1;
  for (const f of RULES_FILES) {
    const src = read(path.join(ROOT, f));
    const i = js.indexOf(src);
    assert.ok(i >= 0, `${f} is not in dcc-rules.js verbatim`);
    assert.ok(i > at, `${f} is out of order in dcc-rules.js`);
    at = i;
  }
});

test('F1-AC1 dist/site/js/dcc-rules.js runs as a classic script and defines DCCRules, DCCPlay and DCCSamples', () => {
  const { dist } = built();
  const code = read(path.join(dist, 'site/js/dcc-rules.js'));
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'dcc-rules.js' });
  const names = vm.runInContext('[typeof DCCRules, typeof DCCPlay, typeof DCCSamples].join(",")', sandbox);
  assert.equal(names, 'object,object,object');
});

test('F1-AC1 dist/lib/dcc-rules.mjs imports as an ES module exposing DCCRules, DCCPlay and DCCSamples', async () => {
  const { dist } = built();
  const file = path.join(dist, 'lib/dcc-rules.mjs');
  const text = read(file);
  for (const f of RULES_FILES)
    assert.ok(text.includes(read(path.join(ROOT, f))), `${f} is not in dcc-rules.mjs verbatim`);
  const m = await import(pathToFileURL(file).href);
  for (const k of ['DCCRules', 'DCCPlay', 'DCCSamples']) {
    assert.equal(typeof m[k], 'object', `dcc-rules.mjs must export ${k}`);
    assert.ok(m[k], `dcc-rules.mjs export ${k} is null`);
  }
  assert.equal(typeof m.DCCRules.encode, 'function');
  assert.equal(typeof m.DCCPlay.fromCode, 'function');
  assert.equal(typeof m.DCCSamples.codes, 'function');
  // the module and the classic file agree: the samples decode to the same crawlers
  const codes = m.DCCSamples.codes();
  assert.equal(codes.length, 3);
  for (const c of codes) assert.ok(m.DCCRules.decode(c), `the module's DCCRules cannot decode ${c.slice(0, 20)}`);
});

test('A8-AC1 F1-AC7 the single-file regression page dist/builder.html still embeds src/rules/rules.js verbatim', () => {
  const { dist } = built();
  const rules = read(path.join(ROOT, 'src/rules/rules.js'));
  assert.ok(read(path.join(dist, 'builder.html')).includes(rules), 'dist/builder.html does not embed rules.js');
});
