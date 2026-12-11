#!/usr/bin/env node
// D1 preflight (spec H7-AC6): node scripts/d1-preflight.mjs <database> [config]
//
// Run by the deploy job before `wrangler d1 migrations apply <database> --remote`. It reads, never writes:
//   1. the migrations already applied to the remote database (Wrangler's d1_migrations table) and those in
//      migrations/, and prints the pending ones;
//   2. when 0002_library.sql is pending, it fails unless the old monsters, items and encounters tables are empty
//      (0002 drops and recreates them: review-L1 S3);
//   3. it fails on any pending migration numbered 0003 or later that drops or renames anything (H7-AC5), so a Worker
//      one release older still runs on the new schema.
// `config` defaults to wrangler/<name>.json for dcc-<name>. Uses `wrangler d1 execute --remote --json`, so the job
// needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as the deploy steps do. Nothing here prints a row's contents.
// Exit 0: safe to apply. Exit 1: a check failed. Exit 2: bad arguments or Wrangler failed.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = join(ROOT, 'migrations');
const DATABASES = new Set(['dcc-table', 'dcc-staging']);
const LIBRARY = '0002_library.sql';
// Only these names are ever put into SQL text, and only from this fixed list.
const LIBRARY_TABLES = ['monsters', 'items', 'encounters'];
const USAGE = 'usage: node scripts/d1-preflight.mjs <dcc-table|dcc-staging> [wrangler config]';

function stop(code, message) {
  console.error(`d1-preflight: ${message}`);
  process.exit(code);
}

/** The SQL text with comments removed, so a word in a comment never counts. */
export function stripComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

/** The schema changes H7-AC5 refuses in a migration numbered 0003 or later: DROP, RENAME, ALTER ... DROP. */
export function breaking(name, sql) {
  const n = Number((/^(\d{4})_/.exec(name) || [])[1]);
  if (!(n >= 3)) return [];
  const text = stripComments(sql);
  const found = [];
  if (/\bDROP\b/i.test(text)) found.push('DROP');
  if (/\bRENAME\b/i.test(text)) found.push('RENAME');
  return found;
}

/** The migration files in order, as Wrangler applies them. */
export function localMigrations(dir = MIGRATIONS) {
  return readdirSync(dir)
    .filter((f) => /^\d{4}_[A-Za-z0-9_-]+\.sql$/.test(f))
    .sort();
}

/** One `wrangler d1 execute --remote --json` call: the rows of the first statement. */
function query(database, config, sql) {
  let out;
  try {
    out = execFileSync(
      'npx',
      ['wrangler', 'd1', 'execute', database, '--remote', '--json', '-c', config, '--command', sql],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
    );
  } catch {
    stop(2, `wrangler d1 execute failed on ${database}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    stop(2, 'wrangler did not answer JSON');
  }
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!first || first.success === false || !Array.isArray(first.results)) stop(2, 'wrangler answered no results');
  return first.results;
}

/**
 * The checks on what the database answered. `applied`: names in d1_migrations; `counts`: rows per library table that
 * exists; `files`: { name: sql } for migrations/. Returns { pending, problems }.
 */
export function check({ files, applied, counts }) {
  const pending = Object.keys(files)
    .sort()
    .filter((f) => !applied.includes(f));
  const problems = [];
  if (pending.includes(LIBRARY)) {
    for (const t of LIBRARY_TABLES) {
      if ((counts[t] || 0) > 0)
        problems.push(`${LIBRARY} is pending and ${t} has ${counts[t]} row(s): it would drop them`);
    }
  }
  for (const f of pending) {
    const bad = breaking(f, files[f]);
    if (bad.length)
      problems.push(`${f} is pending and uses ${bad.join(', ')} (H7-AC5: migrations from 0003 are additive)`);
  }
  return { pending, problems };
}

function main(argv) {
  const [database, configArg, ...rest] = argv;
  if (!database || rest.length) stop(2, `expected a database\n${USAGE}`);
  if (!DATABASES.has(database)) stop(2, `unknown database: ${database}\n${USAGE}`);
  const config = configArg || `wrangler/${database.replace(/^dcc-/, '')}.json`;

  const files = {};
  for (const f of localMigrations()) files[f] = readFileSync(join(MIGRATIONS, f), 'utf8');

  const names = ['d1_migrations', ...LIBRARY_TABLES].map((t) => `'${t}'`).join(', ');
  const tables = new Set(
    query(database, config, `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${names})`).map(
      (r) => r.name,
    ),
  );
  const applied = tables.has('d1_migrations')
    ? query(database, config, 'SELECT name FROM d1_migrations ORDER BY id').map((r) => r.name)
    : [];
  const counts = {};
  const present = LIBRARY_TABLES.filter((t) => tables.has(t));
  if (present.length) {
    const sql = `SELECT ${present.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(', ')}`;
    const row = query(database, config, sql)[0] || {};
    for (const t of present) counts[t] = Number(row[t]) || 0;
  }

  const { pending, problems } = check({ files, applied, counts });
  console.log(`d1-preflight: ${database}: ${pending.length} pending migration(s)${pending.length ? ':' : ''}`);
  for (const f of pending) console.log(`  ${f}`);
  if (problems.length) {
    for (const p of problems) console.log(`FAIL ${p}`);
    process.exit(1);
  }
  console.log('d1-preflight: safe to apply');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
