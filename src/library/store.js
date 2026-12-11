// The GM library's D1 store (spec L "Interfaces", L1-AC11), Worker side. libraryStore(db, owner) gives, for each of
// monsters, items, encounters and loot: list({ limit, cursor }), get(id), create(value), update(id, value, version)
// and remove(id). Every call checks the owner and validates with DCCLibrary (dist/lib/dcc-rules.mjs, built by
// `node build.mjs`, loaded on first use like src/worker/party/object.js does), and runs only prepared statements
// with bound parameters, each scoped by owner: one GM never reads or changes another's rows.
//
// Results: { ok: true, value } or { ok: false, code } with code 'invalid' (plus errors), 'not_found', 'stale' or
// 'limit'. A row is { id, version, value: record, updated } (updated = the row's updated_at); list gives
// { items: [rows], cursor: string | null }; remove gives { ok: true }.
//
// Order: newest first by updated_at, then id. updated_at is written with milliseconds and kept strictly increasing
// per owner and table (a write in the same millisecond as the owner's newest row lands 1 ms after it), so "newest"
// is the order of writes and an update moves its row to the top. The cursor is opaque: base64url of
// [updated_at, id] of the last row returned.
/* global crypto, atob, btoa, TextEncoder, TextDecoder */

let library = null;
/** DCCLibrary, loaded once per isolate. */
async function lib() {
  library = library || (await import('../../dist/lib/dcc-rules.mjs')).DCCLibrary;
  return library;
}

// Per-owner caps (spec L "D1 tables")
export const CAPS = Object.freeze({ monsters: 500, items: 1000, encounters: 200, loot: 100 });
const LIST_DEFAULT = 50;
const LIST_MAX = 100;
const MAX_OWNER = 254;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

// One entry per kind: its table, id prefix, validator and the indexed columns copied from the validated record.
// Table and column names are constants here, never taken from input.
const KINDS = {
  monsters: {
    table: 'monsters',
    prefix: 'm_',
    validate: 'validateMonster',
    columns: ['name', 'kind', 'level'],
    values: (r) => [r.name, r.kind, r.level],
  },
  items: {
    table: 'items',
    prefix: 'i_',
    validate: 'validateItem',
    columns: ['name', 'kind', 'tier'],
    values: (r) => [r.name, r.kind, r.tier],
  },
  encounters: {
    table: 'encounters',
    prefix: 'e_',
    validate: 'validateEncounter',
    columns: ['party_id', 'name', 'threat', 'status'],
    values: (r) => [r.partyId === undefined ? null : r.partyId, r.name, r.threat, r.status],
  },
  loot: {
    table: 'loot_tables',
    prefix: 'l_',
    validate: 'validateLootTable',
    columns: ['name', 'tier'],
    values: (r) => [r.name, r.tier],
  },
};

/** The owner: a non-empty string of at most 254 characters, else Error('owner'). */
function checkOwner(owner) {
  if (typeof owner !== 'string' || owner.length === 0 || owner.length > MAX_OWNER) throw new Error('owner');
  return owner;
}

/** A new id: the kind's prefix and 20 lowercase base32 characters from crypto.getRandomValues. */
export function newId(prefix) {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let id = prefix;
  for (const b of bytes) id += BASE32[b & 31];
  return id;
}

const invalid = (errors) => ({ ok: false, code: 'invalid', errors });
const NOT_FOUND = Object.freeze({ ok: false, code: 'not_found' });

/** A stored time with milliseconds, 'YYYY-MM-DD HH:MM:SS.SSS' (UTC, sorts as text, readable by SQLite). */
function stamp(ms) {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
}
/** The next updated_at for an owner: now, or 1 ms after the owner's newest row in this table if that is later. */
function nextStamp(newest) {
  const now = Date.now();
  const last = typeof newest === 'string' ? Date.parse(newest.replace(' ', 'T') + 'Z') : NaN;
  return stamp(Number.isFinite(last) && last >= now ? last + 1 : now);
}

function encodeCursor(updated, id) {
  const bin = String.fromCharCode(...new TextEncoder().encode(JSON.stringify([updated, id])));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** [updated_at, id] from a cursor, or null when it is not one of ours. */
function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length > 200 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  try {
    const bin = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'));
    const v = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))),
    );
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'string') return null;
    // Only shapes and lengths: the cursor's values are bound parameters in an owner-scoped query.
    if (v[0].length > 40 || v[1].length === 0 || v[1].length > 64) return null;
    return v;
  } catch {
    return null;
  }
}
const idShape = (prefix) => new RegExp('^' + prefix + '[a-z2-7]{20}$');

/** A stored row -> { id, version, value, updated }. */
function rowOut(row) {
  return { id: row.id, version: row.version, value: JSON.parse(row.data), updated: row.updated_at };
}

/** The store for one kind, scoped to one owner. */
function kindStore(db, owner, kind) {
  const k = KINDS[kind];
  const T = k.table;
  const isId = idShape(k.prefix);
  const cap = CAPS[kind];

  async function validate(value) {
    const L = await lib();
    return L[k.validate](value);
  }
  async function newest() {
    const row = await db.prepare(`SELECT MAX(updated_at) AS m FROM ${T} WHERE owner = ?`).bind(owner).first();
    return row ? row.m : null;
  }

  return {
    /** L1-AC11: newest first, limit 1-100 (default 50), opaque cursor; a bad limit or cursor is 'invalid'. */
    async list(opts = {}) {
      checkOwner(owner);
      await lib();
      const o = opts && typeof opts === 'object' ? opts : {};
      let limit = o.limit === undefined || o.limit === null || o.limit === '' ? LIST_DEFAULT : o.limit;
      if (typeof limit === 'string' && /^\d{1,3}$/.test(limit)) limit = Number(limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX) return invalid([{ path: 'limit', code: 'range' }]);
      let after = null;
      if (o.cursor !== undefined && o.cursor !== null && o.cursor !== '') {
        after = decodeCursor(o.cursor);
        if (!after) return invalid([{ path: 'cursor', code: 'type' }]);
      }
      const cols = 'id, version, data, updated_at';
      const stmt = after
        ? db
            .prepare(
              `SELECT ${cols} FROM ${T} WHERE owner = ? AND (updated_at < ? OR (updated_at = ? AND id < ?)) ` +
                'ORDER BY updated_at DESC, id DESC LIMIT ?',
            )
            .bind(owner, after[0], after[0], after[1], limit + 1)
        : db
            .prepare(`SELECT ${cols} FROM ${T} WHERE owner = ? ORDER BY updated_at DESC, id DESC LIMIT ?`)
            .bind(owner, limit + 1);
      const { results } = await stmt.all();
      const rows = results.slice(0, limit);
      const last = rows[rows.length - 1];
      const cursor = results.length > limit ? encodeCursor(last.updated_at, last.id) : null;
      return { ok: true, value: { items: rows.map(rowOut), cursor } };
    },

    /** L1-AC11: one of the owner's rows, else 'not_found' (also for another owner's id). */
    async get(id) {
      checkOwner(owner);
      await lib();
      if (typeof id !== 'string' || !isId.test(id)) return NOT_FOUND;
      const row = await db
        .prepare(`SELECT id, version, data, updated_at FROM ${T} WHERE id = ? AND owner = ?`)
        .bind(id, owner)
        .first();
      return row ? { ok: true, value: rowOut(row) } : NOT_FOUND;
    },

    /** L1-AC11: validates before any write; the per-owner cap is checked in the same statement ('limit'). */
    async create(value) {
      checkOwner(owner);
      const v = await validate(value);
      if (!v.ok) return invalid(v.errors);
      const id = newId(k.prefix);
      const at = nextStamp(await newest());
      const cols = ['id', 'owner', ...k.columns, 'data', 'version', 'created_at', 'updated_at'];
      const params = [id, owner, ...k.values(v.value), JSON.stringify(v.value), 1, at, at];
      const row = await db
        .prepare(
          `INSERT INTO ${T} (${cols.join(', ')}) SELECT ${cols.map(() => '?').join(', ')} ` +
            `WHERE (SELECT COUNT(*) FROM ${T} WHERE owner = ?) < ? RETURNING id, version, data, updated_at`,
        )
        .bind(...params, owner, cap)
        .first();
      return row ? { ok: true, value: rowOut(row) } : { ok: false, code: 'limit' };
    },

    /** L1-AC11: only with the row's current version (then version + 1); an older one is 'stale' and changes nothing. */
    async update(id, value, version) {
      checkOwner(owner);
      const v = await validate(value);
      if (!v.ok) return invalid(v.errors);
      if (!Number.isInteger(version) || version < 1) return invalid([{ path: 'version', code: 'type' }]);
      if (typeof id !== 'string' || !isId.test(id)) return NOT_FOUND;
      const at = nextStamp(await newest());
      const sets = [...k.columns, 'data'].map((c) => `${c} = ?`).join(', ');
      const row = await db
        .prepare(
          `UPDATE ${T} SET ${sets}, version = version + 1, updated_at = ? ` +
            'WHERE id = ? AND owner = ? AND version = ? RETURNING id, version, data, updated_at',
        )
        .bind(...k.values(v.value), JSON.stringify(v.value), at, id, owner, version)
        .first();
      if (row) return { ok: true, value: rowOut(row) };
      const exists = await db.prepare(`SELECT 1 AS x FROM ${T} WHERE id = ? AND owner = ?`).bind(id, owner).first();
      return exists ? { ok: false, code: 'stale' } : NOT_FOUND;
    },

    /** L1-AC11: deletes one of the owner's rows, else 'not_found'. */
    async remove(id) {
      checkOwner(owner);
      if (typeof id !== 'string' || !isId.test(id)) return NOT_FOUND;
      const row = await db.prepare(`DELETE FROM ${T} WHERE id = ? AND owner = ? RETURNING id`).bind(id, owner).first();
      return row ? { ok: true } : NOT_FOUND;
    },
  };
}

/** Spec L "libraryStore": the GM's library in D1. A missing, empty or over-long owner throws Error('owner'). */
export function libraryStore(db, owner) {
  checkOwner(owner);
  return {
    monsters: kindStore(db, owner, 'monsters'),
    items: kindStore(db, owner, 'items'),
    encounters: kindStore(db, owner, 'encounters'),
    loot: kindStore(db, owner, 'loot'),
  };
}
