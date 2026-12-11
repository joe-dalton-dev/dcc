// A D1 stand-in for the Node unit tests (SPEC H "Interfaces": accounts.js and the table router use D1 with prepared
// statements and bound parameters only). It runs the repository's own migrations (migrations/*.sql, in name order,
// Wrangler D1 format) in an in-memory SQLite database from node:sqlite, with foreign keys on as D1 has them, and
// offers the D1 API the Worker may use: prepare(sql).bind(...).first(col?) / all() / run() / raw(), batch(), exec(),
// withSession(). Every statement is recorded in `log` ({ sql, params, write }) so a test can see what was written.
// Test-only; no network. Nothing here reads the implementation.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const MIGRATIONS_DIR = path.join(ROOT, 'migrations');

/** The migration files, in the order Wrangler applies them (by name). */
export function migrationFiles() {
  if (!existsSync(MIGRATIONS_DIR)) return [];
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_[A-Za-z0-9_-]+\.sql$/.test(f))
    .sort();
}

/** Throws a clear error when the schema the H tests need is not in the repository. */
export function needMigrations() {
  const files = migrationFiles();
  const missing = [];
  if (!files.some((f) => f.startsWith('0001_')))
    missing.push("migrations/0001_*.sql (workstream L's baseline: users, parties, party_members, audit_log)");
  if (!files.some((f) => f.startsWith('0003_'))) missing.push('migrations/0003_table.sql (SPEC H "Interfaces", H7-AC5)');
  if (missing.length) throw new Error(`missing D1 migrations: ${missing.join('; ')}`);
  return files;
}

const READ = /^\s*(SELECT|PRAGMA|EXPLAIN|VALUES)\b/i;
const isWrite = (sql) => {
  if (/^\s*WITH\b/i.test(sql)) return /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
  return !READ.test(sql);
};

function param(v) {
  if (v === undefined) throw new TypeError('D1_TYPE_ERROR: Type undefined is not supported as a bound value');
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object' && !(v instanceof Uint8Array) && !(v instanceof ArrayBuffer)) {
    throw new TypeError(`D1_TYPE_ERROR: Type object is not supported as a bound value`);
  }
  return v instanceof ArrayBuffer ? new Uint8Array(v) : v;
}

/** A fresh database with every migration applied. `files` (names in `dir`) limits the migrations (default: all). */
export function createD1({ files, dir = MIGRATIONS_DIR } = {}) {
  const list = files || needMigrations();
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const f of list) sqlite.exec(readFileSync(path.join(dir, f), 'utf8'));
  const log = [];

  function run(sql, params) {
    const write = isWrite(sql);
    log.push({ sql, params, write });
    const st = sqlite.prepare(sql);
    const rows = st.all(...params).map((r) => ({ ...r }));
    const info = sqlite.prepare('SELECT changes() AS c, last_insert_rowid() AS r').get();
    return {
      results: rows,
      success: true,
      meta: {
        changes: write ? Number(info.c) : 0,
        last_row_id: Number(info.r),
        changed_db: write && Number(info.c) > 0,
        rows_read: rows.length,
        rows_written: write ? Number(info.c) : 0,
        duration: 0,
      },
    };
  }

  class Statement {
    constructor(sql, params = []) {
      if (typeof sql !== 'string') throw new TypeError('prepare() needs a string');
      this.sql = sql;
      this.params = params;
    }
    bind(...values) {
      return new Statement(this.sql, values.map(param));
    }
    _run() {
      return run(this.sql, this.params);
    }
    async all() {
      return this._run();
    }
    async run() {
      return this._run();
    }
    async first(col) {
      const row = this._run().results[0];
      if (!row) return null;
      if (col === undefined) return row;
      if (!(col in row)) throw new Error(`D1_COLUMN_NOTFOUND: ${col}`);
      return row[col];
    }
    async raw({ columnNames = false } = {}) {
      const st = sqlite.prepare(this.sql);
      const { results } = this._run();
      const rows = results.map((r) => Object.values(r));
      if (!columnNames) return rows;
      const cols = results[0] ? Object.keys(results[0]) : st.columns().map((c) => c.name);
      return [cols, ...rows];
    }
  }

  const db = {
    prepare: (sql) => new Statement(sql),
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((s) => s._run());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
    async exec(sql) {
      log.push({ sql, params: [], write: isWrite(sql) });
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    withSession() {
      return { prepare: db.prepare, batch: db.batch, getBookmark: () => null };
    },
  };
  // Test helpers (not part of D1): the raw database, the statement log, and direct queries.
  Object.defineProperties(db, {
    sqlite: { value: sqlite },
    log: { value: log },
    writes: { value: () => log.filter((e) => e.write) },
    rows: { value: (sql, ...p) => sqlite.prepare(sql).all(...p).map((r) => ({ ...r })) },
    put: { value: (sql, ...p) => sqlite.prepare(sql).run(...p) },
  });
  return db;
}

/**
 * Seeds a party straight into D1 as the table app would hold it: the users rows, the parties row (owner and
 * updated_at, columns of 0003) and one party_members row per member. `members` maps email -> 'gm' | 'player'.
 */
export function seedParty(db, { id, name = 'A party', owner, members = {} }) {
  const at = '2031-01-01 12:00:00';
  for (const email of new Set([owner, ...Object.keys(members)])) {
    db.put('INSERT OR IGNORE INTO users (email) VALUES (?)', email);
  }
  db.put('INSERT INTO parties (id, name, owner_email, updated_at) VALUES (?, ?, ?, ?)', id, name, owner, at);
  for (const [email, role] of Object.entries(members)) {
    db.put('INSERT INTO party_members (party_id, email, role, added_at) VALUES (?, ?, ?, ?)', id, email, role, at);
  }
}
