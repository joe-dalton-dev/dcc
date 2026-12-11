// A6-AC5 (docs/SPEC.md, Phase 0, GM 10 Dec 2026): the PDF libraries the builder page loads are free of known
// advisories (jsPDF 4.2.1 or later, html2canvas 1.4.1), and every page loads the same versions as
// vendor/package-lock.json, which CI audits. No network: the page templates and the lockfile are read from disk.
// Run: node --test tests/unit/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildTemp } from '../support/build-temp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LIBS = ['jspdf', 'html2canvas'];
const CDN = /https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/([^/"'\s]+)\/([^/"'\s]+)\//g;

/** Every page template src/<page>/index.html: [{page, file, html}] */
function templates() {
  const src = path.join(ROOT, 'src');
  return readdirSync(src, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(path.join(src, d.name, 'index.html')))
    .map((d) => ({
      page: d.name,
      file: `src/${d.name}/index.html`,
      html: readFileSync(path.join(src, d.name, 'index.html'), 'utf8'),
    }));
}
/** The version vendor/node_modules actually holds (its package.json) */
const installedVersion = (lib) =>
  JSON.parse(readFileSync(path.join(ROOT, 'vendor/node_modules', lib, 'package.json'), 'utf8')).version;
const lockPackages = () => JSON.parse(readFileSync(path.join(ROOT, 'vendor/package-lock.json'), 'utf8')).packages || {};

/** The jsPDF / html2canvas cdnjs URLs in one page: [{lib, version, url}] */
function libUrls(html) {
  const out = [];
  for (const m of html.matchAll(CDN)) if (LIBS.includes(m[1])) out.push({ lib: m[1], version: m[2], url: m[0] });
  return out;
}

/** Problems for a set of pages against lockfile packages: one clear line per mismatch */
function versionProblems(pages, packages) {
  const out = [];
  for (const p of pages) {
    for (const u of libUrls(p.html)) {
      const entry = packages[`node_modules/${u.lib}`];
      if (!entry || !entry.version) {
        out.push(
          `${p.file} loads ${u.lib} ${u.version} (${u.url}) but vendor/package-lock.json has no node_modules/${u.lib}: add it to vendor/ so CI audits it`,
        );
      } else if (entry.version !== u.version) {
        out.push(`${p.file} loads ${u.lib} ${u.version} but vendor/package-lock.json has ${entry.version}`);
      }
    }
  }
  return out;
}

/** Numeric semver compare of 'x.y.z' (a pre-release such as 4.2.1-beta sorts before 4.2.1) */
function cmpVersion(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v).split('-', 2);
    const n = core.split('.').map((x) => Number(x));
    if (n.length !== 3 || n.some((x) => !Number.isInteger(x) || x < 0)) throw new Error(`not a version: ${v}`);
    return { n, pre: pre !== undefined };
  };
  const x = parse(a),
    y = parse(b);
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] < y.n[i] ? -1 : 1;
  if (x.pre !== y.pre) return x.pre ? -1 : 1;
  return 0;
}

test('A6-AC5 every jsPDF and html2canvas URL in a page template has the version in vendor/package-lock.json', () => {
  const pages = templates();
  assert.ok(pages.length > 0, 'no page templates found under src/*/index.html');
  const problems = versionProblems(pages, lockPackages());
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('A6-AC5 the builder page loads jsPDF 4.2.1 or later and html2canvas 1.4.1', (t) => {
  const builder = templates().find((p) => p.page === 'builder');
  assert.ok(builder, 'src/builder/index.html is missing');
  const urls = libUrls(builder.html);
  if (urls.length === 0) {
    // F1: the page no longer loads the libraries from cdnjs; it loads the copies served from /vendor/, which the
    // F1-AC1 tests below check byte for byte against vendor/node_modules (whose versions are checked here).
    const installed = Object.fromEntries(LIBS.map((lib) => [lib, installedVersion(lib)]));
    assert.ok(
      cmpVersion(installed.jspdf, '4.2.1') >= 0,
      `vendor/node_modules has jsPDF ${installed.jspdf}; A6-AC5 needs 4.2.1 or later`,
    );
    assert.equal(
      installed.html2canvas,
      '1.4.1',
      `vendor/node_modules has html2canvas ${installed.html2canvas}; A6-AC5 needs 1.4.1`,
    );
    t.diagnostic('no cdnjs URL in the builder template: checked the vendored copies served from /vendor/ instead (F1)');
    return;
  }
  const jspdf = urls.filter((u) => u.lib === 'jspdf');
  const h2c = urls.filter((u) => u.lib === 'html2canvas');
  assert.ok(jspdf.length > 0, 'the builder page does not load jsPDF from cdnjs');
  assert.ok(h2c.length > 0, 'the builder page does not load html2canvas from cdnjs');
  for (const u of jspdf)
    assert.ok(
      cmpVersion(u.version, '4.2.1') >= 0,
      `the builder page loads jsPDF ${u.version}; A6-AC5 needs 4.2.1 or later (${u.url})`,
    );
  for (const u of h2c)
    assert.equal(u.version, '1.4.1', `the builder page loads html2canvas ${u.version}; A6-AC5 needs 1.4.1 (${u.url})`);
});

test('A6-AC5 a page loading a library the vendor lockfile does not contain fails with a clear message', () => {
  const page = {
    file: 'src/example/index.html',
    html: '<script src="https://cdnjs.cloudflare.com/ajax/libs/jspdf/4.2.1/jspdf.umd.min.js"></script>',
  };
  const problems = versionProblems([page], { 'node_modules/html2canvas': { version: '1.4.1' } });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /src\/example\/index\.html loads jspdf 4\.2\.1/);
  assert.match(problems[0], /vendor\/package-lock\.json has no node_modules\/jspdf/);
  const other = versionProblems([page], { 'node_modules/jspdf': { version: '2.5.1' } });
  assert.deepEqual(other, ['src/example/index.html loads jspdf 4.2.1 but vendor/package-lock.json has 2.5.1']);
});

test('A6-AC5 versions compare numerically, not as text (4.10.0 is later than 4.2.1)', () => {
  assert.equal(cmpVersion('4.10.0', '4.2.1'), 1);
  assert.equal(cmpVersion('4.2.1', '4.2.1'), 0);
  assert.equal(cmpVersion('2.5.1', '4.2.1'), -1);
  assert.equal(cmpVersion('10.0.0', '4.2.1'), 1);
  assert.equal(cmpVersion('4.2.1-beta.1', '4.2.1'), -1);
  assert.throws(() => cmpVersion('latest', '4.2.1'));
});

// ---------------------------------------------------------------- F1-AC1: the copies the demo serves
// dist/site/vendor/<file> must be byte-identical to the pinned file in vendor/node_modules (built in a temp copy).
const SERVED_LIBS = {
  'html2canvas.min.js': 'html2canvas/dist/html2canvas.min.js',
  'jspdf.umd.min.js': 'jspdf/dist/jspdf.umd.min.js',
};

test('A6-AC5 F1-AC1 vendor/node_modules holds the versions pinned in vendor/package-lock.json', () => {
  const packages = lockPackages();
  for (const lib of LIBS) {
    const locked = packages[`node_modules/${lib}`]?.version;
    assert.ok(locked, `vendor/package-lock.json has no node_modules/${lib}`);
    assert.equal(
      installedVersion(lib),
      locked,
      `vendor/node_modules/${lib} is not the locked version (run npm ci in vendor/)`,
    );
  }
});

for (const [file, rel] of Object.entries(SERVED_LIBS)) {
  test(`F1-AC1 dist/site/vendor/${file} is byte-identical to vendor/node_modules/${rel}`, () => {
    const b = buildTemp();
    assert.equal(b.status, 0, `node build.mjs failed:\n${b.output.slice(-1500)}`);
    const served = path.join(b.dist, 'site/vendor', file);
    assert.ok(existsSync(served), `dist/site/vendor/${file} is missing`);
    assert.ok(
      readFileSync(served).equals(readFileSync(path.join(ROOT, 'vendor/node_modules', rel))),
      `dist/site/vendor/${file} differs from vendor/node_modules/${rel}`,
    );
  });
}

test('F1-AC2 F1-AC4 no page template loads a library from cdnjs any more', () => {
  const left = templates().flatMap((p) => libUrls(p.html).map((u) => `${p.file}: ${u.url}`));
  assert.deepEqual(left, [], left.join('\n'));
});
