#!/usr/bin/env node
// Content denylist check: spec C2 (AC1-AC7), contract in docs/ARCHITECTURE.md "Content check contract".
//
//   node scripts/check-content.mjs [--denylist <file>] [--root <dir>] [path ...]
//
// Prints `path:line:column: "<term>" (<category>)` per match and a one-line summary.
// Exit 0: no matches. Exit 1: at least one match. Exit 2: usage or denylist error (message on stderr).
// No dependencies, no network.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEXT_EXT = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.html',
  '.css',
  '.json',
  '.md',
  '.py',
  '.sh',
  '.txt',
  '.yml',
  '.yaml',
  '.svg',
]);
// A letter, mark or digit in any script: a term must not touch one on either side (whole word, C2-AC2)
const WORD = '[\\p{L}\\p{M}\\p{N}]';

class Fail extends Error {}
const fail = (msg) => {
  throw new Fail(msg);
};

// A term or phrase as a whole-word, case-insensitive regex. Each space matches a run of spaces, tabs or hyphens (C2-AC2).
function wordRegex(text) {
  const words = text
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'));
  return new RegExp(`(?<!${WORD})${words.join('[ \\t-]+')}(?!${WORD})`, 'giu');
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
  const entries = d.entries.map((e, i) => {
    if (!e || typeof e !== 'object' || !nonEmpty(e.term)) fail(`denylist entry ${i + 1} has no "term"`);
    if (e.only !== undefined && !isStrList(e.only))
      fail(`denylist entry ${i + 1} ("${e.term}"): "only" must be a list of paths`);
    return { term: e.term, category: e.category ?? 'uncategorized', only: e.only, re: wordRegex(e.term) };
  });
  return {
    scan: d.scan ?? [],
    exclude: d.exclude ?? [],
    allow: (d.allow ?? []).map((a) => wordRegex(a.phrase)),
    entries,
  };
}

// "src/" matches src/x; "src" matches src and src/x but not srcx
const under = (rel, prefix) =>
  prefix.endsWith('/') ? rel.startsWith(prefix) : rel === prefix || rel.startsWith(prefix + '/');
const toRel = (root, abs) => relative(root, abs).split(sep).join('/');

// Every text file under the scan paths. `exclude` always wins, even for a path named directly (C2-AC5)
function collect(root, scanPaths, exclude) {
  const files = [];
  const skipped = [];
  const excluded = (abs) => exclude.some((p) => under(toRel(root, abs), p));
  const walk = (abs) => {
    if (excluded(abs)) return;
    const st = statSync(abs);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) {
        const child = join(abs, name);
        const s = statSync(child, { throwIfNoEntry: false });
        if (s && (s.isDirectory() || s.isFile())) walk(child);
      }
    } else if (st.isFile() && TEXT_EXT.has(extname(abs).toLowerCase())) files.push(abs);
  };
  for (const p of scanPaths) {
    const abs = resolve(root, p);
    if (statSync(abs, { throwIfNoEntry: false })) walk(abs);
    else skipped.push(p);
  }
  return { files: [...new Set(files)], skipped };
}

// Matches in one file, line by line, after blanking allowed phrases (same length, so columns hold) (C2-AC2, AC3)
function scanFile(text, entries, allow) {
  const hits = [];
  text.split(/\r\n|\r|\n/).forEach((original, i) => {
    let line = original;
    for (const re of allow) line = line.replace(re, (m) => ' '.repeat(m.length));
    for (const e of entries) for (const m of line.matchAll(e.re)) hits.push({ line: i + 1, col: m.index + 1, e });
  });
  return hits.sort((a, b) => a.line - b.line || a.col - b.col);
}

function main(argv) {
  const opts = parseArgs(argv);
  const deny = loadDenylist(opts.denylist);
  const scanPaths = opts.paths.length ? opts.paths : deny.scan;
  if (!scanPaths.length) fail('nothing to scan: no paths given and the denylist has no "scan" list');
  const { files, skipped } = collect(opts.root, scanPaths, deny.exclude);
  for (const p of skipped) console.log(`skipped (missing): ${p}`);
  let total = 0;
  let withHits = 0;
  for (const abs of files) {
    const rel = toRel(opts.root, abs);
    const entries = deny.entries.filter((e) => !e.only || e.only.some((p) => under(rel, p))); // C2-AC4
    const hits = scanFile(readFileSync(abs, 'utf8'), entries, deny.allow);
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
