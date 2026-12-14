// SPEC G1 (workstream G, the guided tour and showcase): the checks that need no browser and no network.
// - AC1: `node build.mjs` (in a temp copy, tests/support/build-temp.mjs) writes dist/site/tour/index.html, tour.css and
//   every image the page uses; the page follows F1-AC2 and loads exactly one script, /js/notice.js, and no inline
//   script (lead decision 11 Dec, Workstream N).
// - AC2: page structure. AC3: images (pixel size from the PNG/WebP header, limits, lazy loading, no orphans).
// - AC4: the home page links to the tour. AC7: content check and no private host names.
// - AC8: README.md and docs/SHOWCASE.md headings, links and images.
// Test writer's readings (spec ambiguities, named in the G1 test report):
// - R1 "250 KB" and "2 MB" are decimal (250 000 and 2 000 000 bytes): the spec writes KiB where it means 1024.
// - R2 "every image after the first step's": every <img> after the last image of the first tour step (in document
//   order) has loading="lazy"; the first step's own images may load eagerly.
// - R3 "a short text": each step has text outside its h2 and its links, at least 20 characters.
// - R4 headings: README sections are `##` headings whose text equals the name (case and straight or curly apostrophe
//   ignored). docs/SHOWCASE.md sections are headings of level 2 or deeper with those names.
// - R5 "resolves to a file in the repository": the target (query and fragment removed, relative to the Markdown file,
//   or to the repository root when it starts with `/`) exists inside the repository and is not git-ignored. A folder
//   counts (GitHub shows it). Links inside code blocks and code spans are not links.
// - R6 "link-buttons" (AC5, browser suite) are `a.go` and `a[data-testid="tour-try"]`.
// Every test name starts with the AC id it checks. Run: node --test tests/unit/g1-static.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT, buildTemp } from '../support/build-temp.mjs';

const built = () => {
  const b = buildTemp();
  assert.equal(b.status, 0, `node build.mjs failed:\n${b.output.slice(-1500)}`);
  return b;
};
const SITE = () => path.join(built().dist, 'site');
const TOUR_SRC = path.join(ROOT, 'src/site/tour');
const IMG_SRC = path.join(TOUR_SRC, 'img');
const MAX_FILE = 250_000; // R1
const MAX_TOTAL = 2_000_000; // R1

// ---------------------------------------------------------------- a small HTML parser (enough for our own pages)
const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const RAW = new Set(['script', 'style']);
function parseAttrs(s) {
  const attrs = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(s))) attrs[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  return attrs;
}
const decode = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
/** Parse HTML into { tag, attrs, children, parent } nodes; text nodes are { text }. */
function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  let cur = root;
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</gi;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!')) continue;
    if (m[4] !== undefined || m[0] === '<') {
      cur.children.push({ text: decode(m[4] ?? '<'), parent: cur });
      continue;
    }
    const tag = m[2].toLowerCase();
    if (m[1]) {
      let n = cur;
      while (n && n.tag !== tag) n = n.parent;
      if (n && n.parent) cur = n.parent;
      continue;
    }
    const el = { tag, attrs: parseAttrs(m[3]), children: [], parent: cur };
    cur.children.push(el);
    if (RAW.has(tag)) {
      const end = html.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
      const stop = end < 0 ? html.length : end;
      el.children.push({ text: html.slice(re.lastIndex, stop), parent: el });
      re.lastIndex = stop;
      continue;
    }
    if (!VOID.has(tag) && !m[3].trim().endsWith('/')) cur = el;
  }
  return root;
}
function all(node, pred, out = []) {
  for (const c of node.children || []) {
    if (c.tag && pred(c)) out.push(c);
    if (c.tag) all(c, pred, out);
  }
  return out;
}
const byTag = (node, tag) => all(node, (e) => e.tag === tag);
const text = (node, skip = () => false) =>
  node.text !== undefined ? node.text : skip(node) ? '' : (node.children || []).map((c) => text(c, skip)).join('');
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const testid = (id) => (e) => e.attrs['data-testid'] === id;
const relList = (e) => (e.attrs.rel || '').toLowerCase().split(/\s+/);

let page = null;
const tourHtml = () => {
  const p = path.join(SITE(), 'tour/index.html');
  assert.ok(existsSync(p), 'dist/site/tour/index.html is missing');
  return readFileSync(p, 'utf8');
};
const tour = () => (page ??= parseHtml(tourHtml()));
const stepsList = () => {
  const ols = all(tour(), (e) => e.tag === 'ol' && e.attrs['data-testid'] === 'tour-steps');
  assert.equal(ols.length, 1, 'exactly one ol[data-testid="tour-steps"]');
  return ols[0];
};
const steps = () => stepsList().children.filter((c) => c.tag === 'li' && c.attrs['data-testid'] === 'tour-step');
const images = () => byTag(tour(), 'img');

// ---------------------------------------------------------------- image headers
/** { type, width, height } from a PNG or WebP file's header, or null. */
function imageSize(buf) {
  if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (buf.toString('latin1', 12, 16) !== 'IHDR') return null;
    return { type: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = buf.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return { type: 'webp', width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    if (chunk === 'VP8L' && buf[20] === 0x2f) {
      const b = buf.readUInt32LE(21);
      return { type: 'webp', width: (b & 0x3fff) + 1, height: ((b >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      return { type: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
  }
  return null;
}
const srcFile = (src) => path.join(SITE(), src.split(/[?#]/)[0]);

// ================================================================ AC1
test('G1-AC1 node build.mjs exits 0', () => {
  built();
});

for (const f of ['tour/index.html', 'tour/tour.css']) {
  test(`G1-AC1 the build writes dist/site/${f}`, () => {
    assert.ok(existsSync(path.join(SITE(), f)), `dist/site/${f} is missing`);
  });
}

test('G1-AC1 every image the tour page uses is in dist/site/tour/img/', () => {
  const imgs = images();
  assert.ok(imgs.length > 0, 'the tour page has no <img>');
  for (const img of imgs) {
    const src = img.attrs.src || '';
    assert.ok(src.startsWith('/tour/img/'), `img src ${JSON.stringify(src)} is not under /tour/img/`);
    assert.ok(existsSync(srcFile(src)) && statSync(srcFile(src)).isFile(), `dist/site${src} is missing`);
  }
});

// lead decision 11 Dec, Workstream N: the tour loads exactly one script, /js/notice.js (the fan notice), and no inline script.
test('G1-AC1 the tour page loads exactly one script, /js/notice.js, and no inline script', () => {
  const html = tourHtml();
  const scripts = byTag(tour(), 'script');
  assert.deepEqual(
    scripts.map((e) => e.attrs.src ?? null),
    ['/js/notice.js'],
    'the page must load exactly one script, /js/notice.js',
  );
  for (const e of scripts) {
    const inline = e.children.map((c) => c.text ?? '').join('');
    assert.equal(inline.trim(), '', 'the <script src> element has inline content');
  }
  assert.equal((html.match(/<script\b/gi) || []).length, 1, 'the text "<script" is in the page more than once');
});

test('G1-AC1 F1-AC2 tour page: no inline <style>, no style= attribute, no on*= attribute', () => {
  assert.equal(byTag(tour(), 'style').length, 0, 'inline <style> element');
  const bad = all(tour(), (e) => Object.keys(e.attrs).some((k) => k === 'style' || k.startsWith('on')));
  assert.deepEqual(
    bad.map((e) => `<${e.tag} ${Object.keys(e.attrs).join(' ')}>`),
    [],
    'style= or on*= attributes',
  );
});

const URL_ATTRS = ['href', 'src', 'srcset', 'action', 'formaction', 'poster', 'data', 'cite', 'manifest', 'ping'];
const ABS = /(^|[\s,])(?:[a-z][a-z0-9+.-]*:)?\/\//i;
test('G1-AC1 F1-AC2 tour page: no URL to another origin (no absolute or protocol-relative URL)', () => {
  const bad = [];
  for (const e of all(tour(), () => true)) {
    for (const a of URL_ATTRS) {
      const v = (e.attrs[a] || '').trim();
      if (ABS.test(v) || /^(javascript|vbscript|data|blob):/i.test(v)) bad.push(`<${e.tag} ${a}="${v}">`);
    }
  }
  assert.deepEqual(bad, []);
});

test('G1-AC1 F1-AC2 tour.css: no url() or @import to another origin', () => {
  const css = readFileSync(path.join(SITE(), 'tour/tour.css'), 'utf8');
  const urls = [...css.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)].map((m) => m[2]);
  urls.push(...[...css.matchAll(/@import\s+['"]([^'"]+)['"]/g)].map((m) => m[1]));
  assert.deepEqual(
    urls.filter((u) => ABS.test(u) || /^\s*(javascript|blob):/i.test(u)),
    [],
  );
  assert.ok(!/expression\s*\(/i.test(css), 'no CSS expression()');
});

// ================================================================ AC2
test('G1-AC2 <html lang="en">', () => {
  const html = byTag(tour(), 'html');
  assert.equal(html.length, 1, 'one <html> element');
  assert.equal(html[0].attrs.lang, 'en');
});

test('G1-AC2 exactly one h1', () => {
  assert.equal(byTag(tour(), 'h1').length, 1);
});

test('G1-AC2 the page links the shared /site.css and /tour/tour.css', () => {
  const sheets = byTag(tour(), 'link')
    .filter((l) => relList(l).includes('stylesheet'))
    .map((l) => l.attrs.href);
  assert.ok(sheets.includes('/site.css'), `stylesheets: ${sheets}`);
  assert.ok(sheets.includes('/tour/tour.css'), `stylesheets: ${sheets}`);
});

test('G1-AC2 the page links /favicon.svg as its icon', () => {
  const icons = byTag(tour(), 'link')
    .filter((l) => relList(l).includes('icon'))
    .map((l) => l.attrs.href);
  assert.ok(icons.includes('/favicon.svg'), `icons: ${icons}`);
});

test('G1-AC2 a line says the tour takes about 5 minutes', () => {
  const body = norm(text(tour(), (e) => e.tag === 'head' || e.tag === 'script' || e.tag === 'style'));
  assert.match(body, /about\s+(5|five)\s+min(ute)?s?\b/i, body.slice(0, 300));
});

test('G1-AC2 one ol[data-testid="tour-steps"] holding 6 to 8 li[data-testid="tour-step"]', () => {
  const list = stepsList();
  const n = steps().length;
  assert.ok(n >= 6 && n <= 8, `${n} steps`);
  const otherLi = list.children.filter((c) => c.tag === 'li' && c.attrs['data-testid'] !== 'tour-step');
  assert.equal(otherLi.length, 0, 'every li in the list is a tour-step');
  assert.equal(all(tour(), testid('tour-step')).length, n, 'no tour-step outside the list');
});

test('G1-AC2 each step has an h2, a short text, at least one img and a "Try it" link to /builder/, /play/ or /run/ (ZA3-AC4)', () => {
  const list = steps();
  assert.ok(list.length > 0, 'no steps');
  list.forEach((li, i) => {
    const at = `step ${i + 1}`;
    const h2 = byTag(li, 'h2');
    assert.ok(h2.length >= 1 && norm(text(h2[0])), `${at}: an h2 with text`);
    const rest = norm(text(li, (e) => e.tag === 'h2' || e.tag === 'a'));
    assert.ok(rest.length >= 20, `${at}: a short text outside the h2 and links (R3), got ${JSON.stringify(rest)}`);
    assert.ok(byTag(li, 'img').length >= 1, `${at}: at least one img`);
    const tries = all(li, (e) => e.tag === 'a' && e.attrs['data-testid'] === 'tour-try');
    assert.ok(tries.length >= 1, `${at}: a[data-testid="tour-try"]`);
    for (const a of tries) {
      assert.ok(['/builder/', '/play/', '/run/'].includes(a.attrs.href), `${at}: tour-try href ${a.attrs.href}`);
      assert.match(norm(text(a)), /try it/i, `${at}: the link says "Try it"`);
    }
  });
});

test('G1-AC2 every a[data-testid="tour-try"] on the page goes to /builder/, /play/ or /run/ (ZA3-AC4)', () => {
  const tries = all(tour(), testid('tour-try'));
  assert.ok(tries.length > 0);
  for (const a of tries) assert.ok(['/builder/', '/play/', '/run/'].includes(a.attrs.href), a.attrs.href);
});

test('G1-AC2 a link back to /', () => {
  const hrefs = byTag(tour(), 'a').map((a) => a.attrs.href);
  assert.ok(hrefs.includes('/'), `links: ${hrefs}`);
});

// ================================================================ AC3
test('G1-AC3 every img has a non-empty alt', () => {
  for (const img of images()) assert.ok(norm(img.attrs.alt || ''), `img ${img.attrs.src}: empty or missing alt`);
});

test('G1-AC3 every img src is under /tour/img/', () => {
  for (const img of images()) assert.ok((img.attrs.src || '').startsWith('/tour/img/'), img.attrs.src);
});

test("G1-AC3 every img has numeric width and height matching the file's pixel size", () => {
  const imgs = images();
  assert.ok(imgs.length > 0);
  for (const img of imgs) {
    const { src = '', width, height } = img.attrs;
    assert.match(String(width), /^\d+$/, `${src}: width ${width}`);
    assert.match(String(height), /^\d+$/, `${src}: height ${height}`);
    const size = imageSize(readFileSync(srcFile(src)));
    assert.ok(size, `${src}: not a PNG or WebP file`);
    assert.deepEqual([Number(width), Number(height)], [size.width, size.height], `${src}: attributes vs pixels`);
  }
});

test('G1-AC3 every image after the first step\'s has loading="lazy" (R2)', () => {
  const order = all(tour(), () => true);
  const first = steps()[0];
  assert.ok(first, 'no first step');
  const firstImgs = byTag(first, 'img');
  assert.ok(firstImgs.length > 0, 'the first step has no image');
  const after = order.slice(order.indexOf(firstImgs.at(-1)) + 1).filter((e) => e.tag === 'img');
  assert.ok(after.length > 0, 'no images after the first step');
  const eager = after.filter((e) => e.attrs.loading !== 'lazy').map((e) => e.attrs.src);
  assert.deepEqual(eager, [], 'images after the first step without loading="lazy"');
});

const srcImages = () => {
  assert.ok(existsSync(IMG_SRC), 'src/site/tour/img/ is missing');
  return readdirSync(IMG_SRC).filter((f) => statSync(path.join(IMG_SRC, f)).isFile());
};

test('G1-AC3 every file in src/site/tour/img/ is a PNG or WebP (by its header and extension), at most 1600 px wide', () => {
  const files = srcImages();
  assert.ok(files.length > 0, 'src/site/tour/img/ is empty');
  for (const f of files) {
    const size = imageSize(readFileSync(path.join(IMG_SRC, f)));
    assert.ok(size, `${f}: not a PNG or WebP file`);
    assert.equal(path.extname(f).toLowerCase(), `.${size.type}`, `${f}: extension does not match its ${size.type}`);
    assert.ok(size.width <= 1600, `${f}: ${size.width} px wide`);
  }
});

test('G1-AC3 every image file is at most 250 KB and all together at most 2 MB (R1: decimal)', () => {
  let total = 0;
  for (const f of srcImages()) {
    const n = statSync(path.join(IMG_SRC, f)).size;
    total += n;
    assert.ok(n <= MAX_FILE, `${f}: ${n} bytes > ${MAX_FILE}`);
  }
  assert.ok(total <= MAX_TOTAL, `all together ${total} bytes > ${MAX_TOTAL}`);
});

test('G1-AC3 the images the page uses (in dist/) are each PNG or WebP, within the limits', () => {
  for (const src of new Set(images().map((i) => i.attrs.src))) {
    const buf = readFileSync(srcFile(src));
    const size = imageSize(buf);
    assert.ok(size, `${src}: not a PNG or WebP file`);
    assert.ok(size.width <= 1600, `${src}: ${size.width} px wide`);
    assert.ok(buf.length <= MAX_FILE, `${src}: ${buf.length} bytes`);
  }
});

test('G1-AC3 every file in src/site/tour/img/ is used by the page (no orphans)', () => {
  const used = new Set(images().map((i) => (i.attrs.src || '').split(/[?#]/)[0].replace(/^\/tour\/img\//, '')));
  const orphans = srcImages().filter((f) => !used.has(f));
  assert.deepEqual(orphans, []);
});

// ================================================================ AC4
test('G1-AC4 the home page links to the tour: a[data-testid="home-tour"][href="/tour/"]', () => {
  const home = parseHtml(readFileSync(path.join(SITE(), 'index.html'), 'utf8'));
  const links = all(home, (e) => e.tag === 'a' && e.attrs['data-testid'] === 'home-tour');
  assert.ok(links.length >= 1, 'no a[data-testid="home-tour"] on the home page');
  assert.ok(
    links.every((a) => a.attrs.href === '/tour/'),
    links.map((a) => a.attrs.href),
  );
});

// ================================================================ AC7
const runContent = (args, cwd) =>
  spawnSync(process.execPath, ['scripts/check-content.mjs', ...args], { cwd, encoding: 'utf8', timeout: 60000 });

test('G1-AC7 check-content passes on dist/ (the temp build)', () => {
  const { dir } = built();
  const r = runContent(['dist'], dir);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`.slice(-1500));
});

test('G1-AC7 check-content passes on README.md and docs/SHOWCASE.md', () => {
  for (const f of ['README.md', 'docs/SHOWCASE.md']) assert.ok(existsSync(path.join(ROOT, f)), `${f} is missing`);
  const r = runContent(['README.md', 'docs/SHOWCASE.md'], ROOT);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`.slice(-1500));
});

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
test('G1-AC7 no "table.dcc." or "staging.dcc." in src/site/**, README.md or docs/SHOWCASE.md', () => {
  const files = [
    ...walk(path.join(ROOT, 'src/site')),
    path.join(ROOT, 'README.md'),
    path.join(ROOT, 'docs/SHOWCASE.md'),
  ];
  const hits = [];
  for (const f of files) {
    assert.ok(existsSync(f), `${path.relative(ROOT, f)} is missing`);
    const s = readFileSync(f, 'latin1').toLowerCase();
    for (const host of ['table.dcc.', 'staging.dcc.'])
      if (s.includes(host)) hits.push(`${path.relative(ROOT, f)}: ${host}`);
  }
  assert.deepEqual(hits, []);
});

// ================================================================ AC8
const md = (f) => {
  const p = path.join(ROOT, f);
  assert.ok(existsSync(p), `${f} is missing`);
  return readFileSync(p, 'utf8');
};
/** Markdown with fenced code blocks and code spans removed (R5). */
const prose = (s) => s.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '');
const headings = (s, min) =>
  [...prose(s).matchAll(/^(#{1,6})[ \t]+(.+?)[ \t#]*$/gm)]
    .filter((m) => m[1].length >= min)
    .map((m) => ({ level: m[1].length, text: norm(m[2]).replace(/’/g, "'").toLowerCase() }));
/** Every link and image target: inline, reference definitions, autolinks and HTML href/src. */
function targets(s) {
  const p = prose(s);
  const links = [];
  const images = [];
  for (const m of p.matchAll(/(!?)\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)) {
    (m[1] ? images : links).push(m[2]);
  }
  for (const m of p.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)) links.push(m[1]);
  for (const m of p.matchAll(/<((?:https?:)\/\/[^>\s]+)>/g)) links.push(m[1]);
  for (const m of p.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) images.push(m[1]);
  for (const m of p.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) links.push(m[1]);
  // reference-style images ![alt][ref] resolve through the definitions above; collect their targets as images too
  const defs = Object.fromEntries(
    [...p.matchAll(/^\s{0,3}\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s|$)/gm)].map((m) => [m[1].toLowerCase(), m[2]]),
  );
  for (const m of p.matchAll(/!\[([^\]]*)\]\[([^\]]*)\]/g)) {
    const t = defs[(m[2] || m[1]).toLowerCase()];
    if (t) images.push(t);
  }
  return { links, images };
}
const isRelative = (u) => !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//') && !u.startsWith('#');
const resolveIn = (file, u) => {
  const clean = decodeURI(u.split(/[?#]/)[0]);
  return clean.startsWith('/') ? path.join(ROOT, clean) : path.resolve(path.dirname(path.join(ROOT, file)), clean);
};
const gitIgnored = (abs) => {
  const r = spawnSync('git', ['check-ignore', '-q', path.relative(ROOT, abs)], { cwd: ROOT });
  return r.status === 0;
};

const README_SECTIONS = ['Try it', "How it's built", 'Security', 'Tests', 'Licence'];
for (const name of README_SECTIONS) {
  test(`G1-AC8 README.md has the section "## ${name}" (R4)`, () => {
    const hs = headings(md('README.md'), 1)
      .filter((h) => h.level === 2)
      .map((h) => h.text);
    assert.ok(hs.includes(name.toLowerCase()), `## headings: ${JSON.stringify(hs)}`);
  });
}

for (const url of ['https://dcc.joedalton.us/', 'https://dcc.joedalton.us/tour/']) {
  test(`G1-AC8 README.md links ${url}`, () => {
    assert.ok(targets(md('README.md')).links.includes(url), `links: ${targets(md('README.md')).links}`);
  });
}

test('G1-AC8 README.md links docs/SHOWCASE.md', () => {
  const { links } = targets(md('README.md'));
  assert.ok(
    links.some((u) => isRelative(u) && resolveIn('README.md', u) === path.join(ROOT, 'docs/SHOWCASE.md')),
    `links: ${links}`,
  );
});

test('G1-AC8 README.md shows at least one tour image by relative path', () => {
  const { images: imgs } = targets(md('README.md'));
  const tourImgs = imgs.filter(
    (u) => isRelative(u) && !u.startsWith('/') && resolveIn('README.md', u).startsWith(IMG_SRC + path.sep),
  );
  assert.ok(tourImgs.length >= 1, `images: ${imgs}`);
  for (const u of tourImgs) assert.ok(existsSync(resolveIn('README.md', u)), `${u} does not exist`);
});

for (const name of ["How it's built", 'Threat model', 'Test evidence']) {
  test(`G1-AC8 docs/SHOWCASE.md has the section "${name}" (R4)`, () => {
    const hs = headings(md('docs/SHOWCASE.md'), 2).map((h) => h.text);
    assert.ok(hs.includes(name.toLowerCase()), `headings: ${JSON.stringify(hs)}`);
  });
}

for (const f of ['README.md', 'docs/SHOWCASE.md']) {
  test(`G1-AC8 every relative link and image in ${f} resolves to a file in the repository (R5)`, () => {
    const { links, images: imgs } = targets(md(f));
    const bad = [];
    for (const u of [...links, ...imgs].filter(isRelative)) {
      const abs = resolveIn(f, u);
      if (path.relative(ROOT, abs).startsWith('..')) bad.push(`${u}: outside the repository`);
      else if (!existsSync(abs)) bad.push(`${u}: not found`);
      else if (gitIgnored(abs)) bad.push(`${u}: git-ignored, so not in the repository`);
    }
    assert.deepEqual(bad, []);
  });
}
