// node build.mjs: builds everything the sites and the tests use (spec F1-AC1). No dependencies, no network.
//
//   dist/site/                 the Workers' static assets (spec E5, F1)
//     index.html, holding.html, maintenance.html, busy.html, site.css, favicon.svg, fonts/   copied from src/site/
//     builder/  index.html builder.js builder.css pdf.css                          copied from src/builder/
//     tracker/  index.html local.js party.js panels.js tracker.js tracker.css         copied from src/tracker/;
//               table.html, the table's tracker (index.html plus <meta name="dcc-library" content="api">)
//     library/  index.html stores.js pack.js lootbox.js page.js library.css            copied from src/library/ (spec L2);
//               pack.js (the sample pack DCCPack, spec X2) gets src/library/pack-data.json written in at its
//               /* dcc:pack-data */ marker; lootbox.js is DCCLootBox (spec X3). The tracker and board pages load both
//     board/    index.html board.js page.js board.css, panels/<id>.js                from src/board/ (spec H4): the
//               panels listed in src/board/panels.json, in that order, get their <script> tags in index.html at the
//               <!-- dcc:panels --> marker (the only file the build changes)
//     combat/   board.js strip.js board.css   the combat board and the mob strip (spec M3), copied from src/combat/;
//               the tracker page loads them (and /library/stores.js) and its single-file page inlines them
//     clock/    ui.js clock.css   the game clock's header strip and tile (spec GC), loaded by the board and tracker pages
//     kit/      panel.js   the GM loot panel DCCKitPanel (spec K2), loaded by the tracker pages
//     js/dcc-rules.js   the shared rules modules joined, unchanged and in order (RULES_MODULES): DCCRules, DCCPlay,
//                       DCCEffects (spec P), DCCSamples, DCCActions, the GM library DCCLibrary (src/library/library.js, spec L1-AC1),
//                       the fight rules DCCCombat (src/combat/combat.js, spec M1-AC1)
//                       gear, advancement and loot DCCKit (src/rules/kit.js, spec K1-AC1)
//                       and the game clock DCCClock (src/rules/clock.js, spec GC)
//     js/dom.js         src/shared/dom.js
//     js/logout.js      src/shared/logout.js: the table's Log out link (spec O1)
//     js/confirm.js     src/shared/confirm.js: the approve pop-up for every delete (spec Z1, DCCConfirm)
//     js/notice.js, css/notice.css   src/shared/notice.{js,css}: the fan notice and rules gate (spec N2, N3)
//     css/tokens.css        src/shared/tokens.css: the one colour palette (spec ZA5-AC6)
//     vendor/           the PDF libraries, byte for byte from vendor/node_modules (pinned by vendor/package-lock.json)
//   dist/lib/dcc-rules.mjs     the same text as js/dcc-rules.js plus a `require` binding and one export line, for the Worker
//                              (src/worker/** and src/library/store.js import it)
//   dist/builder.html, dist/tracker.html, dist/library.html
//                              single-file pages for the regression suites (file mode): the served page with its
//                              stylesheets and scripts inlined; fonts, PDF libraries and js/notice.js from site/
//                              beside them
//
// Every file is copied byte for byte; only the single-file pages are assembled. The build fails on anything that
// would break the served pages' rules (spec F1-AC2): inline script or style, style= or on*= attributes, a URL to
// another origin.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST = join(ROOT, 'dist');
const SITE = join(DIST, 'site');

// The shared modules, in load order. Each is a plain script defining one global (and module.exports under Node).
// The library (spec L1-AC1) reads the DCCRules and DCCPlay globals defined before it.
// The fight rules (spec M1-AC1) come after it: they read DCCLibrary and DCCPlay. DCCActions finds DCCCombat when an op
// runs, not when it loads, so loading it earlier is fine.
// The kit (spec K1-AC1) is last; it and play.js find each other when first called, so the order is safe.
const RULES_MODULES = [
  'src/rules/rules.js',
  'src/rules/play.js',
  'src/rules/effects.js',
  'src/rules/samples.js',
  'src/rules/actions.js',
  'src/library/library.js',
  'src/combat/combat.js',
  'src/rules/kit.js',
  'src/rules/clock.js',
];
const RULES_GLOBALS = [
  'DCCRules',
  'DCCPlay',
  'DCCEffects',
  'DCCSamples',
  'DCCActions',
  'DCCLibrary',
  'DCCCombat',
  'DCCKit',
  'DCCClock',
];

// The served pages and their files (spec F1-AC1, Interfaces)
const PAGES = {
  builder: ['index.html', 'builder.js', 'builder.css', 'pdf.css'],
  tracker: ['index.html', 'local.js', 'party.js', 'panels.js', 'tracker.js', 'tracker.css'],
  library: ['index.html', 'stores.js', 'pack.js', 'lootbox.js', 'page.js', 'library.css'],
  board: ['index.html', 'board.js', 'page.js', 'board.css'],
};
// Pages with no single-file test copy (they need the party server)
const SERVED_ONLY = new Set(['board']);

// Panels that pages load from their own folder (no page of their own): served path folder -> files (spec M3)
const PANELS = { combat: ['board.js', 'strip.js', 'board.css'], clock: ['ui.js', 'clock.css'] };
// Scripts served on their own (no page of their own): served path -> source (spec K2: the loot panel)
const EXTRA = { 'kit/panel.js': 'src/kit/panel.js' };

// Self-hosted PDF libraries: served path -> file in vendor/node_modules (byte-identical copies)
const VENDOR = {
  'html2canvas.min.js': 'html2canvas/dist/html2canvas.min.js',
  'jspdf.umd.min.js': 'jspdf/dist/jspdf.umd.min.js',
};
// The single-file page of each listed page loads these (from site/vendor/) ahead of its own script
const INLINE_VENDOR = { builder: Object.keys(VENDOR) };

const SITE_REQUIRED = ['index.html', 'holding.html', 'maintenance.html', 'busy.html', 'site.css', 'favicon.svg'];
const FONTS = [
  'bungee-latin-400-normal.woff2',
  'barlow-latin-400-normal.woff2',
  'barlow-latin-600-normal.woff2',
  'barlow-latin-700-normal.woff2',
  'barlow-condensed-latin-600-normal.woff2',
  'barlow-condensed-latin-700-normal.woff2',
  'OFL.txt',
];

function fail(msg) {
  console.error('build failed: ' + msg);
  process.exit(1);
}
const rel = (p) => relative(ROOT, p);
function read(path, enc = 'utf8') {
  if (!existsSync(path)) fail(`missing ${rel(path)}`);
  return readFileSync(path, enc);
}

// ---------------------------------------------------------------- checks on the served HTML (spec F1-AC2)
const OTHER_ORIGIN = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
function checkServedHtml(file, html) {
  const problems = [];
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (!/\bsrc\s*=/i.test(m[1])) problems.push('an inline <script>');
  }
  if (/<style\b/i.test(html)) problems.push('an inline <style>');
  for (const m of html.matchAll(/<[a-z][^>]*>/gi)) {
    const tag = m[0];
    if (/\sstyle\s*=/i.test(tag)) problems.push(`a style= attribute: ${tag.slice(0, 80)}`);
    if (/\son[a-z]+\s*=/i.test(tag)) problems.push(`an event-handler attribute: ${tag.slice(0, 80)}`);
    for (const a of tag.matchAll(/\s(?:src|href|action|formaction|poster|data)\s*=\s*["']?([^"'\s>]*)/gi)) {
      if (OTHER_ORIGIN.test(a[1])) problems.push(`a URL to another origin: ${a[1]}`);
    }
  }
  if (problems.length) fail(`${file} has ${problems.join('; ')}`);
}

function checkInlineable(file, text, kind) {
  const end = kind === 'script' ? /<\/script/i : /<\/style/i;
  if (end.test(text)) fail(`${file} contains "</${kind}", which would end the inline ${kind} early`);
  if (kind === 'script' && /<!--|<script/i.test(text)) fail(`${file} contains "<!--" or "<script"`);
}

// ---------------------------------------------------------------- copying
function copyFiles(from, to) {
  mkdirSync(to, { recursive: true });
  let files = 0;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name),
      dest = join(to, entry.name);
    if (entry.isDirectory()) files += copyFiles(src, dest);
    else if (entry.isFile()) {
      copyFileSync(src, dest);
      files++;
    }
  }
  return files;
}

// Cleared first, so a file removed from src/ is not deployed
rmSync(SITE, { recursive: true, force: true });
rmSync(join(DIST, 'lib'), { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

// src/site/: home, holding and maintenance pages, their stylesheet, the icon and the fonts
const siteSrc = join(ROOT, 'src/site');
for (const f of SITE_REQUIRED) read(join(siteSrc, f));
for (const f of FONTS) read(join(siteSrc, 'fonts', f), null);
let count = copyFiles(siteSrc, SITE);

// the pages
for (const [page, files] of Object.entries(PAGES)) {
  mkdirSync(join(SITE, page), { recursive: true });
  for (const f of files) {
    const src = join(ROOT, 'src', page, f);
    if (!existsSync(src)) fail(`missing ${rel(src)}`);
    copyFileSync(src, join(SITE, page, f));
    count++;
  }
}

// library/pack.js: the sample pack's data (src/library/pack-data.json) written in at the marker (spec X2-AC1), as
// one JSON literal with every "<" escaped, so the file stays inlineable and holds no markup
{
  const MARK = '/* dcc:pack-data */ null';
  const dest = join(SITE, 'library/pack.js');
  const parts = readFileSync(dest, 'utf8').split(MARK);
  if (parts.length !== 2) fail('src/library/pack.js must hold the /* dcc:pack-data */ null marker exactly once');
  let data;
  try {
    data = JSON.parse(read(join(ROOT, 'src/library/pack-data.json')));
  } catch (e) {
    fail('src/library/pack-data.json is not JSON');
  }
  // The spell and ability cards are reference data for the GM's readable copy; DCCPack doesn't read them, so pages
  // don't carry them
  delete data.spells;
  delete data.abilities;
  const json = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const text = parts.join(json);
  checkInlineable('library/pack.js', text, 'script');
  writeFileSync(dest, text);
}

// library/table.html: the table's library page (spec H "Interfaces", H1-AC6), the same page with
// <meta name="dcc-library" content="api">, so it saves through the L-Routes. Only the table serves it (/library/).
{
  const VIEWPORT = '    <meta name="viewport" content="width=device-width, initial-scale=1" />\n';
  const parts = readFileSync(join(SITE, 'library/index.html'), 'utf8').split(VIEWPORT);
  if (parts.length !== 2) fail('src/library/index.html must hold the viewport meta line exactly once');
  writeFileSync(
    join(SITE, 'library/table.html'),
    parts.join(VIEWPORT + '    <meta name="dcc-library" content="api" />\n'),
  );
  count++;
}

// tracker/table.html: the table's tracker page (Phase 4c request, integrator): the same page with
// <meta name="dcc-library" content="api">, so the loot panel reads the GM's D1 loot tables through the L-Routes.
// Only the table serves it (/tracker/ and /p/<id>); the demo's tracker/index.html is unchanged.
{
  const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">\n';
  const parts = readFileSync(join(SITE, 'tracker/index.html'), 'utf8').split(VIEWPORT);
  if (parts.length !== 2) fail('src/tracker/index.html must hold the viewport meta line exactly once');
  writeFileSync(join(SITE, 'tracker/table.html'), parts.join(VIEWPORT + '<meta name="dcc-library" content="api">\n'));
  count++;
}

// builder/table.html: the table's builder page (spec U5-AC5): the demo page plus <meta name="dcc-characters" content="api">
// and the template builder.js clones into the top of the last step ("Save to my characters", the gold button, spec ZD6). The demo's builder/index.html is unchanged.
{
  const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">\n';
  const TEMPLATE =
    '<template id="save-tpl"><div class="savetop"><div class="row"><button class="btn pri gold" id="saveChar" data-testid="save-character">Save to my characters</button></div>' +
    '<p class="note" id="notSaved" data-testid="save-character-unsaved">Not saved yet. Save it, then join a game from Play a character.</p>' +
    '<div class="msg" data-testid="save-character-msg" role="status"></div></div></template>\n';
  const parts = readFileSync(join(SITE, 'builder/index.html'), 'utf8').split(VIEWPORT);
  if (parts.length !== 2) fail('src/builder/index.html must hold the viewport meta line exactly once');
  const html = parts.join(VIEWPORT + '<meta name="dcc-characters" content="api">\n');
  if (!html.includes('</body>')) fail('src/builder/index.html must have a </body>');
  writeFileSync(join(SITE, 'builder/table.html'), html.split('</body>').join(TEMPLATE + '</body>'));
  count++;
}

// board/panels/: the DM board's panels (spec H4, "Interfaces"), in src/board/panels.json's order
{
  const PANEL_ID = /^[a-z][a-z0-9-]{1,30}$/;
  const MARKER = '    <!-- dcc:panels -->\n';
  let ids;
  try {
    ids = JSON.parse(read(join(ROOT, 'src/board/panels.json')));
  } catch (e) {
    fail('src/board/panels.json is not JSON');
  }
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !PANEL_ID.test(id)))
    fail('src/board/panels.json must be a list of panel ids (^[a-z][a-z0-9-]{1,30}$)');
  if (new Set(ids).size !== ids.length) fail('src/board/panels.json lists a panel twice');
  mkdirSync(join(SITE, 'board/panels'), { recursive: true });
  for (const id of ids) {
    const src = join(ROOT, 'src/board/panels', id + '.js');
    checkInlineable(rel(src), read(src), 'script');
    copyFileSync(src, join(SITE, 'board/panels', id + '.js'));
    count++;
  }
  const page = join(SITE, 'board/index.html');
  const parts = readFileSync(page, 'utf8').split(MARKER);
  if (parts.length !== 2) fail('src/board/index.html must hold the <!-- dcc:panels --> marker line exactly once');
  writeFileSync(page, parts.join(ids.map((id) => `    <script src="/board/panels/${id}.js"></script>\n`).join('')));
}

// the panels
for (const [dir, files] of Object.entries(PANELS)) {
  mkdirSync(join(SITE, dir), { recursive: true });
  for (const f of files) {
    const src = join(ROOT, 'src', dir, f);
    if (!existsSync(src)) fail(`missing ${rel(src)}`);
    copyFileSync(src, join(SITE, dir, f));
    count++;
  }
}
for (const [to, from] of Object.entries(EXTRA)) {
  const text = read(join(ROOT, from));
  checkInlineable(from, text, 'script');
  mkdirSync(dirname(join(SITE, to)), { recursive: true });
  copyFileSync(join(ROOT, from), join(SITE, to));
  count++;
}

// js/: the rules modules joined unchanged, and the DOM module
const modules = RULES_MODULES.map((f) => {
  const text = read(join(ROOT, f));
  checkInlineable(f, text, 'script');
  return text.endsWith('\n') ? text : text + '\n';
});
const rulesText = modules.join('');
mkdirSync(join(SITE, 'js'), { recursive: true });
writeFileSync(join(SITE, 'js/dcc-rules.js'), rulesText);
const domText = read(join(ROOT, 'src/shared/dom.js'));
checkInlineable('src/shared/dom.js', domText, 'script');
writeFileSync(join(SITE, 'js/dom.js'), domText);
writeFileSync(
  join(SITE, 'js/logout.js'),
  (() => {
    const t = read(join(ROOT, 'src/shared/logout.js'));
    checkInlineable('src/shared/logout.js', t, 'script');
    return t;
  })(),
);
// js/confirm.js: the approve pop-up for every delete (spec Z1, DCCConfirm); its style is in css/notice.css
writeFileSync(
  join(SITE, 'js/confirm.js'),
  (() => {
    const t = read(join(ROOT, 'src/shared/confirm.js'));
    checkInlineable('src/shared/confirm.js', t, 'script');
    return t;
  })(),
);
count += 4;

// js/notice.js and css/notice.css: the fan-project notice and the rules gate (spec N2, N3), loaded by every page.
// The only files (with the single-file pages that inline them) where the game's title may appear (spec N4).
const noticeText = read(join(ROOT, 'src/shared/notice.js'));
checkInlineable('src/shared/notice.js', noticeText, 'script');
writeFileSync(join(SITE, 'js/notice.js'), noticeText);
const noticeCss = read(join(ROOT, 'src/shared/notice.css'));
checkInlineable('src/shared/notice.css', noticeCss, 'style');
mkdirSync(join(SITE, 'css'), { recursive: true });
writeFileSync(join(SITE, 'css/notice.css'), noticeCss);
// css/tokens.css: the one colour palette (spec ZA5-AC6), loaded by every page before its own stylesheet
const tokensCss = read(join(ROOT, 'src/shared/tokens.css'));
checkInlineable('src/shared/tokens.css', tokensCss, 'style');
writeFileSync(join(SITE, 'css/tokens.css'), tokensCss);
count += 3;

// vendor/: byte-identical copies of the pinned libraries
const vendorDir = join(ROOT, 'vendor/node_modules');
mkdirSync(join(SITE, 'vendor'), { recursive: true });
for (const [name, from] of Object.entries(VENDOR)) {
  if (!existsSync(join(vendorDir, from))) fail(`missing vendor/node_modules/${from}: run (cd vendor && npm ci) first`);
  copyFileSync(join(vendorDir, from), join(SITE, 'vendor', name));
  count++;
}

// every served HTML page keeps the CSP rules
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.name.endsWith('.html')) checkServedHtml(rel(p), readFileSync(p, 'utf8'));
  }
})(SITE);
console.log(`built dist/site/ (${count} files)`);

// ---------------------------------------------------------------- dist/lib/dcc-rules.mjs (for the Worker)
mkdirSync(join(DIST, 'lib'), { recursive: true });
// The modules fall back to require('./rules.js') under Node CommonJS only; here each finds the others' globals first.
// A module-scope `require` binding keeps bundlers (Wrangler's esbuild) from resolving those never-run calls as imports.
writeFileSync(
  join(DIST, 'lib/dcc-rules.mjs'),
  rulesText +
    '// Bound here so bundlers never resolve the CommonJS fallbacks above (never reached: the globals are defined).\n' +
    'const require = undefined;\n' +
    `export { ${RULES_GLOBALS.join(', ')} };\n`,
);
console.log('built dist/lib/dcc-rules.mjs');

// ---------------------------------------------------------------- single-file pages (test artifacts)
// Stylesheets and the page's scripts are inlined. Fonts and the PDF libraries stay files, referenced relative to
// dist/ (site/fonts/, site/vendor/), so the page works from file:// with no network and no base64 blobs.
// A served path (/builder/builder.css, /js/dom.js) -> the built file
const servedFile = (path) => {
  const p = join(SITE, path.replace(/^\//, ''));
  if (!path.startsWith('/') || !p.startsWith(SITE) || !existsSync(p)) fail(`single-file build: unknown path ${path}`);
  return p;
};
// The template's external script tags, exactly as written: [[tag, src], …].
function scriptTags(html) {
  const open = '<script src="';
  const close = '"></script>';
  const tags = [];
  for (let i = html.indexOf(open); i !== -1; i = html.indexOf(open, i + 1)) {
    const end = html.indexOf(close, i + open.length);
    if (end === -1) fail('single-file build: unterminated script tag');
    tags.push([html.slice(i, end + close.length), html.slice(i + open.length, end)]);
  }
  return tags;
}

// split/join, never String.replace with the text, so "$" sequences in the files are copied literally
function inline(html, find, text) {
  const parts = html.split(find);
  if (parts.length !== 2) fail(`single-file build: expected "${find}" exactly once`);
  return parts.join(text);
}

for (const page of Object.keys(PAGES).filter((p) => !SERVED_ONLY.has(p))) {
  let html = readFileSync(join(SITE, page, 'index.html'), 'utf8');
  // The icon and stylesheet links as written by hand (`>`) or by Prettier (` />`, indented)
  const icon = html.match(/[ \t]*<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml"(?: \/)?>\n/g) || [];
  if (icon.length !== 1) fail(`single-file build: expected the icon link exactly once in ${page}`);
  html = inline(html, icon[0], '');
  for (const m of [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"(?: \/)?>/g)]) {
    const css = readFileSync(servedFile(m[1]), 'utf8').replace(/url\(\/fonts\//g, 'url(site/fonts/');
    checkInlineable(m[1], css, 'style');
    html = inline(html, m[0], `<style>\n${css}</style>`);
  }
  // Plain string scan of our own template's `<script src="…"></script>` tags (no HTML-matching regex).
  for (const m of scriptTags(html)) {
    // The notice module stays a file (site/js/notice.js), so the game's title is only ever in that one file (spec N4)
    if (m[1] === '/js/notice.js') {
      html = inline(html, m[0], '<script src="site/js/notice.js"></script>');
      continue;
    }
    let pre = '';
    if (m[1] === `/${page}/${page}.js`) {
      for (const lib of INLINE_VENDOR[page] || []) pre += `<script src="site/vendor/${lib}"></script>\n`;
    }
    const js = readFileSync(servedFile(m[1]), 'utf8');
    checkInlineable(m[1], js, 'script');
    html = inline(html, m[0], `${pre}<script>\n${js}</script>`);
  }
  if (/(?:href|src)="\//.test(html) || /url\(\//.test(html)) fail(`single-file ${page}: a root-relative URL is left`);
  writeFileSync(join(DIST, page + '.html'), html);
  console.log(`built dist/${page}.html (${html.length} bytes)`);
}
