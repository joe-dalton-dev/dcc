#!/usr/bin/env node
// Content denylist check: spec C2 (AC1-AC7), contract in docs/ARCHITECTURE.md "Content check contract".
// Spec N4-AC1: an allow entry may carry "in": [paths or globs]; its phrase is then allowed only in those files.
//
//   node scripts/check-content.mjs [--denylist <file>] [--root <dir>] [path ...]
//
// Prints `path:line:column: "<term>" (<category>)` per match and a one-line summary.
// Exit 0: no matches. Exit 1: at least one match. Exit 2: usage or denylist error (message on stderr).
// No dependencies, no network.
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Text extensions (C2-AC5), compared in lowercase; anything else is treated as binary and skipped
const TEXT_EXT = new Set(
  (
    '.js .mjs .cjs .jsx .ts .tsx .mts .cts .html .htm .css .json .jsonc .json5 .toml .xml .md .py .sh .txt .csv' +
    ' .yml .yaml .svg .webmanifest .sql'
  ).split(' '),
);

// Whole-word matching (C2-AC2). The regex has no `i` flag: each letter becomes a class of its cases instead,
// so \p{Ll} and \p{Lu} test the real characters (under /iu, \p{Lu} would match lowercase letters too).
const WORD = '[\\p{L}\\p{M}\\p{N}]';
const CAMEL = '(?<=\\p{Ll})(?=\\p{Lu})'; // lowercase then uppercase: a boundary inside joined words
const START = `(?:(?<!${WORD})|${CAMEL})`;
const END = `(?:(?!${WORD})|${CAMEL})`;
const SEP = `(?:(?:[\\s_-]|&nbsp;)+|${CAMEL})`; // \s includes the non-breaking space
const SUFFIX = "(?:['’][sS]|[eE][sS]|[sS])?"; // plural and possessive endings

class Fail extends Error {}
const fail = (msg) => {
  throw new Fail(msg);
};

const escape = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
function charPattern(ch) {
  if (ch === "'" || ch === '’') return "['’]";
  const forms = [...new Set([ch, ch.toLowerCase(), ch.toUpperCase()])];
  if (forms.length === 1) return escape(ch);
  return forms.every((f) => [...f].length === 1) ? `[${forms.join('')}]` : `(?:${forms.map(escape).join('|')})`;
}
// Lowercase with one apostrophe form: a cheap test that a line could hold a word before the regex runs
const fold = (s) => s.toLowerCase().replace(/’/g, "'");
// A term or allow phrase as a regex: any letter case, whole word, with the C2-AC2 variants. `key` is its
// longest word, folded: every variant contains it, so a line without it is skipped (the check stays fast).
function wordRegex(text) {
  const words = text.split(/[\s-]+/).filter(Boolean);
  const body = words.map((w) => [...w].map(charPattern).join('')).join(SEP);
  const re = new RegExp(`${START}${body}${SUFFIX}${END}`, 'gu');
  const key = fold(words.reduce((a, b) => (b.length > a.length ? b : a), ''));
  re.key = [...key].some((c) => c.toUpperCase().length > 1) ? '' : key; // e.g. ß ~ SS: no shortcut
  return re;
}

// Denylist paths are relative to --root, and a leading `/` means "from the root": `./src/`, `/src/`, `src`
// and `src/x/..` all mean `src` (C2-AC5). '' is the root itself.
function normPath(p) {
  const s = posix.normalize(String(p).split(sep).join('/').replace(/^\/+/, ''));
  const t = s.replace(/\/+$/, '');
  return t === '.' ? '' : t;
}
const outside = (rel) => rel === '..' || rel.startsWith('../');
// A command-line path: relative to --root, or an absolute filesystem path that must lie inside it (C2-AC6)
function argPath(root, p) {
  const rel = isAbsolute(p) ? relative(root, resolve(p)).split(sep).join('/') : normPath(p);
  if (outside(rel) || isAbsolute(rel)) fail(`scan path is outside --root: ${p}`);
  return rel;
}
const under = (rel, prefix) => prefix === '' || rel === prefix || rel.startsWith(prefix + '/');

// An allow entry's "in" item (N4-AC1): a path (that file, or everything under that folder) or a glob, relative to
// --root like every denylist path. In a glob `*` and `?` stay inside one path segment and `**` spans segments.
function pathMatcher(p) {
  const norm = normPath(p);
  if (!/[*?]/.test(norm)) return (rel) => under(rel, norm);
  let src = '';
  for (let i = 0; i < norm.length; i++) {
    const c = norm[i];
    if (c === '*' && norm[i + 1] === '*') {
      i++;
      if (norm[i + 1] === '/') {
        i++;
        src += '(?:.*/)?';
      } else src += '.*';
    } else if (c === '*') src += '[^/]*';
    else if (c === '?') src += '[^/]';
    else src += escape(c);
  }
  const re = new RegExp(`^${src}$`);
  return (rel) => re.test(rel);
}

function parseArgs(argv) {
  const opts = { denylist: null, root: REPO, paths: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--denylist' || a === '--root') {
      const v = argv[++i];
      if (v === undefined || v === '') fail(`${a} needs a value`);
      opts[a.slice(2)] = resolve(v);
    } else if (a.startsWith('--')) fail(`unknown option ${a}`);
    else opts.paths.push(a);
  }
  opts.denylist ??= join(opts.root, 'content', 'denylist.json');
  return opts;
}

const isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

// Read and validate the denylist (C2-AC6): any problem is an error, never a clean pass.
function loadDenylist(file) {
  let raw, d;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    fail(`denylist not found: ${file}`);
  }
  try {
    d = JSON.parse(raw);
  } catch (e) {
    fail(`denylist is not valid JSON: ${file} (${e.message})`);
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) fail('denylist must be a JSON object');
  if (!Array.isArray(d.entries) || d.entries.length === 0) fail('denylist "entries" list is missing or empty');
  for (const k of ['scan', 'exclude'])
    if (d[k] !== undefined && !isStrList(d[k])) fail(`denylist "${k}" must be a list of paths`);
  if (d.allow !== undefined && !(Array.isArray(d.allow) && d.allow.every((a) => a && nonEmpty(a.phrase))))
    fail('denylist "allow" must be a list of {phrase, why}');
  for (const a of d.allow ?? [])
    if (a.in !== undefined && !(isStrList(a.in) && a.in.length > 0 && a.in.every(nonEmpty)))
      fail(`denylist allow "${a.phrase}": "in" must be a non-empty list of paths or globs`);
  const entries = d.entries.map((e, i) => {
    if (!e || typeof e !== 'object' || !nonEmpty(e.term)) fail(`denylist entry ${i + 1} has no "term"`);
    if (e.only !== undefined && !isStrList(e.only))
      fail(`denylist entry ${i + 1} ("${e.term}"): "only" must be a list of paths`);
    const only = e.only && e.only.map(normPath);
    return { term: e.term, category: e.category ?? 'uncategorized', only, re: wordRegex(e.term) };
  });
  return {
    scan: (d.scan ?? []).map((p) => {
      const rel = normPath(p);
      if (outside(rel)) fail(`denylist "scan" path is outside --root: ${p}`);
      return { p, rel };
    }),
    exclude: (d.exclude ?? []).map((p) => {
      const rel = normPath(p);
      if (rel === '') fail(`denylist "exclude" path "${p}" covers the whole root, which would switch the check off`);
      return rel;
    }),
    allow: (d.allow ?? []).map((a) => {
      const re = wordRegex(a.phrase);
      if (a.in !== undefined) re.within = a.in.map(pathMatcher); // N4-AC1: scoped to these files
      return re;
    }),
    entries,
  };
}

const lstat = (abs) => lstatSync(abs, { throwIfNoEntry: false });
// True when any part of `rel` below --root is a symbolic link: links are never followed (C2-AC5)
function viaLink(root, rel) {
  let abs = root;
  for (const part of rel.split('/').filter(Boolean)) {
    abs = join(abs, part);
    const st = lstat(abs);
    if (!st || st.isSymbolicLink()) return Boolean(st);
  }
  return false;
}

// Every text file under the scan paths. `exclude` always wins, even for a path named directly (C2-AC5)
function collect(root, scanPaths, exclude) {
  const files = [];
  const skipped = [];
  const links = [];
  const walk = (rel) => {
    if (exclude.some((p) => under(rel, p))) return;
    const abs = join(root, rel);
    const st = lstat(abs);
    if (!st) return;
    if (st.isSymbolicLink()) return void links.push(rel);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) walk(rel ? `${rel}/${name}` : name);
    } else if (st.isFile() && TEXT_EXT.has(extname(rel).toLowerCase())) files.push(rel);
  };
  for (const { p, rel } of scanPaths) {
    if (exclude.some((x) => under(rel, x))) continue;
    if (!lstat(join(root, rel))) skipped.push(p);
    else if (viaLink(root, rel)) links.push(p);
    else walk(rel);
  }
  return { files: [...new Set(files)], skipped, links: [...new Set(links)] };
}

// Matches in one file, line by line, after blanking allowed phrases (same length, so columns hold) (C2-AC2, AC3)
function scanFile(text, entries, allow) {
  const hits = [];
  text.split(/\r\n|\r|\n/).forEach((original, i) => {
    let line = original;
    const folded = fold(original);
    for (const re of allow) if (folded.includes(re.key)) line = line.replace(re, (m) => ' '.repeat(m.length));
    for (const e of entries) {
      if (!folded.includes(e.re.key)) continue;
      for (const m of line.matchAll(e.re)) hits.push({ line: i + 1, col: m.index + 1, e });
    }
  });
  return hits.sort((a, b) => a.line - b.line || a.col - b.col);
}

function main(argv) {
  const opts = parseArgs(argv);
  const deny = loadDenylist(opts.denylist);
  const scanPaths = opts.paths.length ? opts.paths.map((p) => ({ p, rel: argPath(opts.root, p) })) : deny.scan;
  if (!scanPaths.length) fail('nothing to scan: no paths given and the denylist has no "scan" list');
  const { files, skipped, links } = collect(opts.root, scanPaths, deny.exclude);
  for (const p of skipped) console.log(`skipped (missing): ${p}`);
  for (const p of links) console.log(`skipped (symlink): ${p}`);
  let total = 0;
  let withHits = 0;
  for (const rel of files) {
    const entries = deny.entries.filter((e) => !e.only || e.only.some((p) => under(rel, p))); // C2-AC4
    const allow = deny.allow.filter((a) => !a.within || a.within.some((m) => m(rel))); // N4-AC1
    const hits = scanFile(readFileSync(join(opts.root, rel), 'utf8'), entries, allow);
    for (const h of hits) console.log(`${rel}:${h.line}:${h.col}: "${h.e.term}" (${h.e.category})`);
    total += hits.length;
    if (hits.length) withHits++;
  }
  console.log(`content check: ${total} match(es) in ${withHits} file(s), ${files.length} file(s) scanned`);
  return total ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`content check: ${e instanceof Fail ? e.message : `error: ${e.message}`}`);
  process.exitCode = 2;
}
