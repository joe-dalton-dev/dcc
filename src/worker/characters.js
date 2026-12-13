// "My characters" on the table and staging (spec U4). Plain ES module, Web APIs only.
// src/worker/table.js calls charactersApi() for every /api/characters path, after E3 (Access), the email check
// (accounts.identity: trimmed and lower-cased) and the Origin check on every non-GET (H7-AC1); index.js adds E1's
// headers and `no-store`. The demo never reaches this module: index.js answers 404 for /api/characters there.
//
//   GET    /api/characters                  -> 200 { unplaced, placed, open }; an unplaced row with a DCT1. code
//                                              (returned from a deleted game, spec Z3-AC5) carries played: true
//   POST   /api/characters          { code } -> 201 { id, name }; 400 `invalid`; 409 `limit` past MAX_CHARACTERS
//   GET    /api/characters/<id>              -> 200 { id, name, code, placing }
//   PUT    /api/characters/<id>     { code } -> 200 { id, name, code, placing }
//   DELETE /api/characters/<id>              -> 204
//   POST   /api/characters/<id>/placing { partyId } -> 200 { id, partyId }; 404 not a member; 409 `placing`, `has_crawler`
//   DELETE /api/characters/<id>/placing      -> 204 (clears the placing mark); 404 not the owner's
//
// The owner is the signed-in email; every statement is prepared, with bound parameters, and scoped by owner, so
// another person's id answers 404 like a missing one. Bodies are JSON only (415), at most 24 KiB (413), checked by
// zod strict objects in schema.js. A code must be one the `import` op accepts: it is run through the same reducer
// (DCCActions' import, so DCCPlay.fromCode's strict decoder and the import's name rule), on an empty party.
// Nothing here logs; the audit row of a placing (`character_use`) holds no code and no email in its detail.
import { audit, roleIn, sqlTime, touchUser } from './accounts.js';
import { MAX_CHARACTER_BODY_BYTES, parseCharacterBody, parsePlacingBody } from './schema.js';

/** Characters an owner may keep (spec U4-AC2: 409 `limit` past 20). */
export const MAX_CHARACTERS = 20;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
// /api/characters, /api/characters/<id> or /api/characters/<id>/placing; any other shape is 404.
const LOOSE_PATH = /^\/api\/characters(?:\/([^/]+)(\/placing)?)?$/;
const PATH = /^\/api\/characters(?:\/(ch_[a-z2-7]{20})(\/placing)?)?$/;

/** Whether a path belongs to the characters routes (used by index.js and table.js). */
export const isCharactersPath = (pathname) => pathname === '/api/characters' || pathname.startsWith('/api/characters/');

let actions = null;
/** DCCActions, loaded once per isolate (dist/lib/dcc-rules.mjs, built by `node build.mjs`). */
async function rules() {
  actions = actions || (await import('../../dist/lib/dcc-rules.mjs')).DCCActions;
  return actions;
}

const isJson = (request) =>
  (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() === 'application/json';
function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
const error = (status, code, headers) => json(status, { error: code }, headers);
const notFound = () => error(404, 'not_found');

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let out = 'ch_';
  for (const b of bytes) out += ID_ALPHABET[b & 31];
  return out;
}

/**
 * The character's name when the `import` op would accept the code, else null. The code goes through DCCActions'
 * import on an empty party (as the GM, so only the code itself is judged), which decodes it strictly.
 */
async function nameOf(code, now) {
  const A = await rules();
  try {
    const out = A.applyOp(
      A.newState([]),
      { type: 'import', codes: [code] },
      { rng: () => 0, now: () => now, actor: { role: 'gm', seat: '', label: '' } },
    );
    return out.state.crawlers[0].rec.identity.name;
  } catch {
    return null;
  }
}

/** A checked { code } body -> { ok, code, name } or { ok: false, res }. */
async function readCode(body, now) {
  const parsed = parseCharacterBody(body);
  if (!parsed.ok) return { ok: false, res: error(parsed.code === 'too_big' ? 413 : 400, parsed.code) };
  const code = parsed.value.code;
  const name = await nameOf(code, now);
  return name === null ? { ok: false, res: error(400, 'invalid') } : { ok: true, code, name };
}

/**
 * One /api/characters request on the table app. `email` is the checked identity; `now` the clock in ms; `readBody(request,
 * max)` reads the body as text, or null when it is over `max` bytes.
 */
export async function charactersApi(request, env, { pathname, email, now, readBody }) {
  // U4-AC2: the method is checked before the id, so a wrong method is 405 even for a malformed id.
  const loose = LOOSE_PATH.exec(pathname);
  if (!loose) return notFound();
  const allowed = loose[2] ? ['POST', 'DELETE'] : loose[1] ? ['GET', 'PUT', 'DELETE'] : ['GET', 'POST'];
  if (!allowed.includes(request.method)) return error(405, 'method', { Allow: allowed.join(', ') });
  const m = PATH.exec(pathname);
  if (!m) return notFound();
  const [, id, placing] = m;

  let body = '';
  if (request.method !== 'GET') {
    const hasBody = request.body !== null && request.headers.get('Content-Length') !== '0';
    if ((hasBody || request.method !== 'DELETE') && !isJson(request)) return error(415, 'content_type');
    body = hasBody ? await readBody(request, MAX_CHARACTER_BODY_BYTES) : '';
    if (body === null) return error(413, 'too_big');
  }
  // H1-AC4: every table request refreshes the account; the users row is also the owner's foreign key.
  await touchUser(env.DB, email, now);
  const db = env.DB;

  if (placing) return request.method === 'DELETE' ? unplace(db, email, id) : place(db, email, id, body, now);
  if (!id) return request.method === 'GET' ? list(db, email) : create(db, email, body, now);
  if (request.method === 'GET') return getOne(db, email, id);
  if (request.method === 'DELETE') {
    const out = await db.prepare('DELETE FROM characters WHERE id = ? AND owner_email = ?').bind(id, email).run();
    return out.meta.changes > 0 ? new Response(null, { status: 204 }) : notFound();
  }
  return replace(db, email, id, body, now);
}

/** A returned crawler's code (spec Z3-AC4): a DCT1. export within the import's limit. */
const MAX_RETURNED_CODE = 60000;
const RETURNED_NAME_MAX = 60;

/**
 * Spec Z3-AC4: the owned crawlers of a deleted table party go back to their owners' My characters, as one `characters`
 * row each (a new id, `owner_email` = owner, `name`, the DCT1. `code`, `placing` NULL), all in one batch. The
 * 20-character cap (U4-AC2) is for new saves only, so it is not checked here. A row whose owner has no account is
 * skipped (the owner's foreign key). Resolves the number of rows written; a failed batch writes none and resolves 0.
 */
export async function returnCharacters(db, crawlers, now) {
  if (!Array.isArray(crawlers) || !crawlers.length) return 0;
  const at = sqlTime(now);
  const rows = crawlers.filter(
    (x) =>
      x &&
      typeof x.owner === 'string' &&
      x.owner !== '' &&
      typeof x.name === 'string' &&
      typeof x.code === 'string' &&
      x.code.startsWith('DCT1.') &&
      x.code.length <= MAX_RETURNED_CODE,
  );
  if (!rows.length) return 0;
  const statements = rows.map((x) =>
    db
      .prepare(
        'INSERT INTO characters (id, owner_email, name, code, placing, created_at, updated_at) ' +
          'SELECT ?, ?, ?, ?, NULL, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE email = ?)',
      )
      .bind(newId(), x.owner, x.name.slice(0, RETURNED_NAME_MAX) || 'Crawler', x.code, at, at, x.owner),
  );
  try {
    const out = await db.batch(statements);
    return out.reduce((n, r) => n + ((r && r.meta && r.meta.changes) || 0), 0);
  } catch {
    return 0;
  }
}

// GET /api/characters (U4-AC2, AC4): the owner's saved characters, and from one statement over party_members, parties
// and the D1 mirror (party_state, read with json_each) the parties the caller is a member of, as GM or player (spec
// U8-AC2): each crawler there whose `player` is the caller (placed), and each such party with none (open), each with
// the caller's `role` there. No Party object is called.
async function list(db, email) {
  const saved = await db
    .prepare(
      "SELECT id, name, updated_at, placing, substr(code, 1, 5) = 'DCT1.' AS played FROM characters " +
        'WHERE owner_email = ? ORDER BY updated_at DESC, id',
    )
    .bind(email)
    .all();
  const unplaced = saved.results.map((r) => {
    const row = { id: r.id, name: r.name, updated: r.updated_at };
    if (r.placing) row.placing = r.placing;
    // Spec Z3-AC5: a character returned from a deleted game keeps its DCT1. export code; the builder can't edit it
    if (r.played) row.played = true;
    return row;
  });
  const games = await db
    .prepare(
      'SELECT p.id AS party_id, p.name AS party, m.role AS role, ' +
        "json_extract(c.value, '$.rec.id') AS crawler_id, " +
        "COALESCE(json_extract(c.value, '$.rec.identity.name'), 'Crawler') AS name, " +
        "json_extract(c.value, '$.rec.state.level') AS level, " +
        "json_extract(c.value, '$.rec.state.unspent') AS unspent " +
        'FROM party_members m JOIN parties p ON p.id = m.party_id ' +
        'LEFT JOIN party_state s ON s.party_id = p.id ' +
        "LEFT JOIN json_each(CASE WHEN json_valid(s.state) THEN s.state ELSE '{}' END, '$.crawlers') c ON json_extract(c.value, '$.player') = m.email " +
        "WHERE m.email = ? AND m.role IN ('gm', 'player') " +
        'ORDER BY COALESCE(p.updated_at, p.created_at) DESC, p.id, c.key',
    )
    .bind(email)
    .all();
  const placed = [];
  const open = [];
  // A mirror crawler with no id is never written (the object's records always carry one), so a null id is a party
  // with no crawler of the caller's: the LEFT JOIN's empty row.
  for (const r of games.results) {
    const role = r.role; // 'gm' or 'player' (the WHERE and the table's CHECK)
    if (r.crawler_id === null) open.push({ partyId: r.party_id, party: r.party, role });
    else
      placed.push({
        partyId: r.party_id,
        party: r.party,
        crawlerId: String(r.crawler_id),
        name: r.name ? String(r.name) : 'Crawler',
        level: Number(r.level) || 0,
        unspent: Number(r.unspent) || 0,
        role,
      });
  }
  return json(200, { unplaced, placed, open });
}

// POST /api/characters { code }: a new row, unless the owner already keeps MAX_CHARACTERS. The count and the insert
// are one statement, so two saves at once cannot pass the limit.
async function create(db, email, body, now) {
  const read = await readCode(body, now);
  if (!read.ok) return read.res;
  const id = newId();
  const at = sqlTime(now);
  const out = await db
    .prepare(
      'INSERT INTO characters (id, owner_email, name, code, created_at, updated_at) ' +
        'SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM characters WHERE owner_email = ?) < ?',
    )
    .bind(id, email, read.name, read.code, at, at, email, MAX_CHARACTERS)
    .run();
  if (out.meta.changes === 0) return error(409, 'limit');
  return json(201, { id, name: read.name });
}

async function getOne(db, email, id) {
  const row = await db
    .prepare('SELECT id, name, code, placing FROM characters WHERE id = ? AND owner_email = ?')
    .bind(id, email)
    .first();
  return row ? json(200, { id: row.id, name: row.name, code: row.code, placing: row.placing || null }) : notFound();
}

// PUT /api/characters/<id> { code }: replaces the code (the same checks as a new one).
async function replace(db, email, id, body, now) {
  const read = await readCode(body, now);
  if (!read.ok) return read.res;
  const out = await db
    .prepare('UPDATE characters SET name = ?, code = ?, updated_at = ? WHERE id = ? AND owner_email = ?')
    .bind(read.name, read.code, sqlTime(now), id, email)
    .run();
  return out.meta.changes > 0 ? getOne(db, email, id) : notFound();
}

// POST /api/characters/<id>/placing { partyId } (U4-AC2, AC3, U8-AC1): the caller must be a member of that party, as
// a player or its GM. The row is marked as being placed there; once marked, it is never placed in another party (409
// `placing`), and marking it for the same party again is a no-op. The tracker then imports the code with the `import` op and deletes the row.
async function place(db, email, id, body, now) {
  const parsed = parsePlacingBody(body);
  if (!parsed.ok) return error(parsed.code === 'too_big' ? 413 : 400, parsed.code);
  const { partyId } = parsed.value;
  const row = await db
    .prepare('SELECT placing FROM characters WHERE id = ? AND owner_email = ?')
    .bind(id, email)
    .first();
  if (!row) return notFound();
  const role = await roleIn(db, partyId, email);
  if (!role) return notFound();
  // A placing for a party that is gone, or that no longer has the caller as a member, is stale: clear it.
  if (row.placing && row.placing !== partyId) {
    const old = await roleIn(db, row.placing, email);
    if (!old)
      await db.prepare('UPDATE characters SET placing = NULL WHERE id = ? AND owner_email = ?').bind(id, email).run();
  }
  // One character per member per game: refuse when the caller already owns a crawler there (the D1 mirror).
  if (row.placing !== partyId) {
    const has = await db
      .prepare(
        "SELECT 1 AS x FROM party_state s, json_each(CASE WHEN json_valid(s.state) THEN s.state ELSE '{}' END, '$.crawlers') c " +
          "WHERE s.party_id = ? AND json_extract(c.value, '$.player') = ? LIMIT 1",
      )
      .bind(partyId, email)
      .first();
    if (has) return error(409, 'has_crawler');
  }
  const out = await db
    .prepare('UPDATE characters SET placing = ? WHERE id = ? AND owner_email = ? AND (placing IS NULL OR placing = ?)')
    .bind(partyId, id, email, partyId)
    .run();
  if (out.meta.changes === 0) return error(409, 'placing');
  if (row.placing !== partyId) await audit(db, email, 'character_use', partyId, undefined, now);
  return json(200, { id, partyId });
}

// DELETE /api/characters/<id>/placing: the owner gives up joining; the row stays, with no party marked.
async function unplace(db, email, id) {
  const out = await db
    .prepare('UPDATE characters SET placing = NULL WHERE id = ? AND owner_email = ?')
    .bind(id, email)
    .run();
  return out.meta.changes > 0 ? new Response(null, { status: 204 }) : notFound();
}
