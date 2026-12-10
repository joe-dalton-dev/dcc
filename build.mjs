// node build.mjs -> dist/builder.html (and dist/tracker.html when src/tracker/index.html exists),
// and dist/site/ (the Workers' static assets, spec E5): a plain recursive copy of src/site/, files only.
// Replaces the marker /*@@RULES@@*/ (inside a <script>) with the full text of src/rules/rules.js.
// No other transformation, no dependencies (docs/ARCHITECTURE.md, Build).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const MARKER = '/*@@RULES@@*/';
const PLAY_MARKER = '/*@@PLAY@@*/';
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
  let out = html.split(MARKER).join(rules);
  // Optional second module for play rules (tracker): /*@@PLAY@@*/ -> src/rules/play.js
  if (out.includes(PLAY_MARKER)) {
    const playPath = join(ROOT, 'src/rules/play.js');
    if (!existsSync(playPath)) fail(`src/${page}/index.html uses ${PLAY_MARKER} but src/rules/play.js is missing`);
    const play = readFileSync(playPath, 'utf8');
    if (/<\/script/i.test(play)) fail('src/rules/play.js contains "</script"');
    if (out.split(PLAY_MARKER).length !== 2) fail(`${PLAY_MARKER} must appear exactly once in src/${page}/index.html`);
    out = out.split(PLAY_MARKER).join(play);
  }
  const dest = join(ROOT, 'dist', page + '.html');
  writeFileSync(dest, out);
  console.log(`built dist/${page}.html (${out.length} bytes)`);
  built++;
}
if (!built) fail('no pages built');

// dist/site/: copied byte for byte, no transformation. Cleared first so a file removed from src/site/ is not deployed.
function copyFiles(from, to) {
  mkdirSync(to, { recursive: true });
  let files = 0;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name), dest = join(to, entry.name);
    if (entry.isDirectory()) files += copyFiles(src, dest);
    else if (entry.isFile()) {
      copyFileSync(src, dest);
      files++;
    }
  }
  return files;
}
const siteSrc = join(ROOT, 'src/site');
if (!existsSync(join(siteSrc, 'index.html'))) fail('missing src/site/index.html');
rmSync(join(ROOT, 'dist/site'), { recursive: true, force: true });
console.log(`built dist/site/ (${copyFiles(siteSrc, join(ROOT, 'dist/site'))} files)`);
