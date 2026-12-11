// Accounts on the table and staging (spec H "Decisions", "Interfaces", H1-AC4, AC5). Plain ES module, Web APIs only.
// The identity is the Access token's `email` claim, already verified by E3 (src/worker/access.js); nothing here reads
// an identity from the client. Every D1 statement is a prepared statement with bound parameters (H7-AC3): no SQL is
// ever built from a value. Nothing here logs: no email, no GM list, no detail (H7-AC4).
//
// Tables: `users`, `parties`, `party_members` and `audit_log` come from the baseline migration (0001, workstream L);
// `users.last_seen_at`, `parties.owner_email`, `parties.updated_at` and `party_members.added_at` from 0003.

const MAX_EMAIL = 254;
const HOUR = 3600 * 1000;
// A GM owns at most this many parties (spec "Table API": 409 `limit` past 20).
export const MAX_OWNED_PARTIES = 20;
// The emails this isolate has written `last_seen_at` for, with when (H1-AC4: at most once an hour per isolate).
// Bounded so a long-lived isolate never grows it without end; clearing it only costs one write per email.
const SEEN_MAX = 1000;
const seen = new Map();

// Control characters and any whitespace: never in an email the Worker accepts.
const BAD_CHARS = /[\s\p{Cc}]/u;

/**
 * The checked identity: the claim trimmed and lower-cased, at most 254 characters, exactly one `@` with something on
 * each side, and no whitespace or control character inside. `{ ok: true, email }` or `{ ok: false }`.
 */
export function identity(email) {
  if (typeof email !== 'string') return { ok: false };
  const e = email.trim().toLowerCase();
  if (e.length === 0 || e.length > MAX_EMAIL || BAD_CHARS.test(e)) return { ok: false };
  const parts = e.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false };
  return { ok: true, email: e };
}

/**
 * Whether the email is on GM_EMAILS (a Worker secret: comma-separated). The match ignores case and the spaces
 * around each entry. Missing or empty: nobody is GM (fails closed). The list itself is never returned or logged.
 */
export function isGm(email, env) {
  const list = env && typeof env.GM_EMAILS === 'string' ? env.GM_EMAILS : '';
  const id = identity(email);
  if (!id.ok) return false;
  return list.split(',').some((entry) => entry.trim().toLowerCase() === id.email);
}

/** SQLite's datetime('now') text for a time in ms: 'YYYY-MM-DD HH:MM:SS' (UTC), as the baseline's columns use. */
export function sqlTime(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Create the email's `users` row on its first request, or refresh `last_seen_at` (H1-AC4). On one isolate, a second
 * call for the same email within the hour writes nothing. Resolves true when it wrote, false when it skipped.
 * A failed write is not remembered, so the next request tries again.
 */
export async function touchUser(db, email, now) {
  const last = seen.get(email);
  if (last !== undefined && now - last < HOUR && now >= last) return false;
  const at = sqlTime(now);
  await db
    .prepare(
      'INSERT INTO users (email, created_at, last_seen_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(email) DO UPDATE SET last_seen_at = excluded.last_seen_at',
    )
    .bind(email, at, at)
    .run();
  if (seen.size >= SEEN_MAX) seen.clear();
  seen.set(email, now);
  return true;
}

/** The email's role in the party: 'gm', 'player' or null for a non-member (or a party that does not exist). */
export async function roleIn(db, partyId, email) {
  const row = await db
    .prepare('SELECT role FROM party_members WHERE party_id = ? AND email = ?')
    .bind(partyId, email)
    .first();
  return row && (row.role === 'gm' || row.role === 'player') ? row.role : null;
}

/** The parties the email is a member of, newest change first: [{ id, name, role, updated }]. */
export async function partiesOf(db, email) {
  const { results } = await db
    .prepare(
      'SELECT p.id AS id, p.name AS name, m.role AS role, COALESCE(p.updated_at, p.created_at) AS updated ' +
        'FROM party_members m JOIN parties p ON p.id = m.party_id WHERE m.email = ? ' +
        'ORDER BY updated DESC, p.id',
    )
    .bind(email)
    .all();
  return (results || []).map((r) => ({ id: r.id, name: r.name, role: r.role, updated: r.updated }));
}

/** How many parties the email owns. */
export async function ownedCount(db, email) {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM parties WHERE owner_email = ?').bind(email).first();
  return row ? Number(row.n) : 0;
}

/**
 * A new party owned by `owner`, with the owner as its GM member (spec H2-AC1): `{ ok: true }`, or
 * `{ ok: false, code: 'limit' }` when the owner already owns MAX_OWNED_PARTIES.
 */
export async function createParty(db, { id, name, owner }, now) {
  if ((await ownedCount(db, owner)) >= MAX_OWNED_PARTIES) return { ok: false, code: 'limit' };
  const at = sqlTime(now);
  await db.batch([
    db.prepare('INSERT INTO users (email, created_at) VALUES (?, ?) ON CONFLICT(email) DO NOTHING').bind(owner, at),
    db
      .prepare('INSERT INTO parties (id, name, owner_email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, name, owner, at, at),
    db
      .prepare("INSERT INTO party_members (party_id, email, role, added_at) VALUES (?, ?, 'gm', ?)")
      .bind(id, owner, at),
  ]);
  return { ok: true };
}

/** Removes the party's D1 rows: its members, mirror rows and the party itself (the schema also cascades). */
export async function deleteParty(db, partyId) {
  await db.batch([
    db.prepare('DELETE FROM party_members WHERE party_id = ?').bind(partyId),
    db.prepare('DELETE FROM party_state WHERE party_id = ?').bind(partyId),
    db.prepare('DELETE FROM roll_log WHERE party_id = ?').bind(partyId),
    db.prepare('DELETE FROM parties WHERE id = ?').bind(partyId),
  ]);
}

/**
 * Adds the email to the party as `role` (default 'player'). An existing member keeps its role. Resolves the role the
 * email holds afterwards.
 */
export async function addMember(db, partyId, email, now, role = 'player') {
  const at = sqlTime(now);
  await db.batch([
    db.prepare('INSERT INTO users (email, created_at) VALUES (?, ?) ON CONFLICT(email) DO NOTHING').bind(email, at),
    db
      .prepare(
        'INSERT INTO party_members (party_id, email, role, added_at) VALUES (?, ?, ?, ?) ' +
          'ON CONFLICT(party_id, email) DO NOTHING',
      )
      .bind(partyId, email, role === 'gm' ? 'gm' : 'player', at),
  ]);
  return roleIn(db, partyId, email);
}

/**
 * Removes a member who is not the party's owner. `{ ok: true }`, or `{ ok: false, code }` with 'owner' for the owner
 * and 'not_found' for a non-member.
 */
export async function removeMember(db, partyId, email) {
  const owner = await db.prepare('SELECT owner_email FROM parties WHERE id = ?').bind(partyId).first();
  if (owner && owner.owner_email === email) return { ok: false, code: 'owner' };
  const out = await db
    .prepare('DELETE FROM party_members WHERE party_id = ? AND email = ? AND role != ?')
    .bind(partyId, email, 'gm')
    .run();
  return out.meta && out.meta.changes > 0 ? { ok: true } : { ok: false, code: 'not_found' };
}

/**
 * One `audit_log` row. `detail` is stored as JSON text (or NULL). `now` (ms), when given, is the row's `at`; otherwise
 * the column's default (the database's clock) is used.
 */
export async function audit(db, actor, action, partyId, detail, now) {
  const text = detail === undefined ? null : JSON.stringify(detail);
  if (now === undefined) {
    await db
      .prepare('INSERT INTO audit_log (party_id, actor_email, action, detail) VALUES (?, ?, ?, ?)')
      .bind(partyId ?? null, actor ?? null, action, text)
      .run();
    return;
  }
  await db
    .prepare('INSERT INTO audit_log (at, party_id, actor_email, action, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(sqlTime(now), partyId ?? null, actor ?? null, action, text)
    .run();
}

// ---------------------------------------------------------------- members (spec H2-AC5)
// A party holds at most this many members, the GM included; a GM makes at most MAX_MEMBER_CHANGES member changes
// (adds and removes, over all its parties) in an hour, counted from its own `audit_log` rows.
export const MAX_MEMBERS = 30;
export const MAX_MEMBER_CHANGES = 60;
export const MEMBER_ACTIONS = Object.freeze({ add: 'member_add', remove: 'member_remove' });

/** The party's members, owner first, then in the order they were added: [{ email, role }]. */
export async function membersOf(db, partyId) {
  const { results } = await db
    .prepare("SELECT email, role FROM party_members WHERE party_id = ? ORDER BY role = 'gm' DESC, added_at, email")
    .bind(partyId)
    .all();
  return (results || []).map((r) => ({ email: r.email, role: r.role }));
}

/** How many members the party has. */
export async function memberCount(db, partyId) {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM party_members WHERE party_id = ?').bind(partyId).first();
  return row ? Number(row.n) : 0;
}

/** How many member changes the email made since `since` (ms), from its `audit_log` rows. */
export async function memberChangesSince(db, email, since) {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM audit_log WHERE actor_email = ? AND action IN (?, ?) AND at > ?')
    .bind(email, MEMBER_ACTIONS.add, MEMBER_ACTIONS.remove, sqlTime(since))
    .first();
  return row ? Number(row.n) : 0;
}

/** Moves the party's `updated_at` (the party list's order) to `now`. */
export async function touchParty(db, partyId, now) {
  await db.prepare('UPDATE parties SET updated_at = ? WHERE id = ?').bind(sqlTime(now), partyId).run();
}
