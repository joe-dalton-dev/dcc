// node build.mjs -> dist/builder.html (and dist/tracker.html when src/tracker/index.html exists)
// Replaces the marker /*@@RULES@@*/ (inside a <script>) with the full text of src/rules/rules.js.
// No other transformation, no dependencies (docs/ARCHITECTURE.md, Build).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const MARKER = '/*@@RULES@@*/';
const PAGES = ['builder', 'tracker'];

function fail(msg) {
  console.error('build failed: ' + msg);
  process.exit(1);
}

const rulesPath = join(ROOT, 'src/rules/rules.js');
if (!existsSync(rulesPath)) fail('missing src/rules/rules.js');
const rules = readFileSync(rulesPath, 'utf8');
if (/<\/script/i.test(rules)) fail('src/rules/rules.js contains "</script", which would end the inline script early');

mkdirSync(join(ROOT, 'dist'), { recursive: true });
let built = 0;
for (const page of PAGES) {
  const src = join(ROOT, 'src', page, 'index.html');
  if (!existsSync(src)) {
    if (page === 'builder') fail('missing src/builder/index.html');
    continue;
  }
  const html = readFileSync(src, 'utf8');
  const count = html.split(MARKER).length - 1;
  if (count === 0) fail(`marker ${MARKER} not found in src/${page}/index.html`);
  if (count > 1) fail(`marker ${MARKER} appears ${count} times in src/${page}/index.html (expected once)`);
  const at = html.indexOf(MARKER);
  const open = html.lastIndexOf('<script', at), close = html.lastIndexOf('</script', at);
  if (open < 0 || close > open) fail(`marker in src/${page}/index.html is not inside a <script> element`);
  // split/join, not String.replace, so "$" sequences in rules.js are copied literally
  const out = html.split(MARKER).join(rules);
  const dest = join(ROOT, 'dist', page + '.html');
  writeFileSync(dest, out);
  console.log(`built dist/${page}.html (${out.length} bytes)`);
  built++;
}
if (!built) fail('no pages built');
