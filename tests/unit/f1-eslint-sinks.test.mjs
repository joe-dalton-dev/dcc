// SPEC F1-AC3: ESLint refuses innerHTML, outerHTML, insertAdjacentHTML, document.write, srcdoc and assigning .src on a
// script element anywhere outside src/shared/dom.js (the one place markup and script URLs reach the DOM, through
// Trusted Types). Each fixture in tests/fixtures/f1-ac3/ is linted with the repository's own config (eslint.config.mjs)
// as if it were a page file, then as if it were src/shared/dom.js. The fixtures end in .txt so ESLint never lints
// them as test code. Every test name starts with the AC id it checks.
// Run: node --test tests/unit/f1-eslint-sinks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ESLint } from 'eslint';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIX = path.join(ROOT, 'tests/fixtures/f1-ac3');
const eslint = new ESLint({ cwd: ROOT });

// fixture -> the line that holds the forbidden sink
const SINKS = {
  'innerHTML.js.txt': 3,
  'outerHTML.js.txt': 3,
  'insertAdjacentHTML.js.txt': 3,
  'document-write.js.txt': 3,
  'srcdoc.js.txt': 3,
  'script-src.js.txt': 4,
};
const PAGE_FILES = [
  'src/builder/builder.js',
  'src/tracker/tracker.js',
  'src/tracker/local.js',
  'src/tracker/party.js',
  'src/tracker/panels.js',
];
const DOM_FILE = 'src/shared/dom.js';
// rules that would fire for reasons other than the sink; they don't count as "ESLint refuses the sink"
const NOT_THE_SINK = new Set(['no-undef', 'no-unused-vars', null]);

async function lint(fixture, filePath) {
  const text = readFileSync(path.join(FIX, fixture), 'utf8');
  const [r] = await eslint.lintText(text, { filePath: path.join(ROOT, filePath) });
  return r.messages;
}
const show = (msgs) => msgs.map((m) => `${m.line}:${m.column} ${m.ruleId} ${m.message}`).join('\n');

for (const [fixture, line] of Object.entries(SINKS)) {
  for (const file of PAGE_FILES) {
    test(`F1-AC3 ESLint refuses ${fixture.replace('.js.txt', '')} in ${file}`, async () => {
      const msgs = await lint(fixture, file);
      const hits = msgs.filter((m) => m.severity === 2 && m.line === line && !NOT_THE_SINK.has(m.ruleId));
      assert.ok(
        hits.length > 0,
        `no ESLint error on line ${line} of ${fixture} as ${file}:\n${show(msgs) || '(no messages)'}`,
      );
    });
  }
  test(`F1-AC3 ESLint allows ${fixture.replace('.js.txt', '')} in ${DOM_FILE}`, async () => {
    const msgs = await lint(fixture, DOM_FILE);
    // only the sink rules matter here: the globals dom.js may use are the config's business
    const errors = msgs.filter((m) => m.severity === 2 && !NOT_THE_SINK.has(m.ruleId));
    assert.deepEqual(errors, [], `ESLint errors in ${fixture} as ${DOM_FILE}:\n${show(errors)}`);
  });
}

test('F1-AC3 control: clean page code (textContent) passes ESLint in every page file', async () => {
  for (const file of PAGE_FILES) {
    const msgs = await lint('clean.js.txt', file);
    const errors = msgs.filter((m) => m.severity === 2);
    assert.deepEqual(errors, [], `ESLint errors in clean.js.txt as ${file}:\n${show(errors)}`);
  }
});

test('F1-AC3 the page files are linted at all (not ignored by eslint.config.mjs)', async () => {
  for (const file of [...PAGE_FILES, DOM_FILE]) {
    assert.equal(await eslint.isPathIgnored(path.join(ROOT, file)), false, `${file} is ignored by ESLint`);
  }
});
