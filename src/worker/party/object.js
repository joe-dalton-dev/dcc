// The Party Durable Object (spec F3): one per party, SQLite storage, WebSockets through the Hibernation API.
// Called only by the Worker (src/worker/index.js), which has already checked the Origin, the body and the session
// cookie, and passes the checked identity in X-DCC-Role, X-DCC-Seat and X-DCC-Epoch (and, on a link exchange, the
// client's address in X-DCC-Client). The object never sees a cookie or the session key. Its answers may carry X-DCC-Session (<role>.<seat>.<epoch>: the Worker signs that cookie) and
// X-DCC-Clear-Session; the Worker strips both before anything reaches a client.
//
// Ops go through DCCActions.applyOp (dist/lib/dcc-rules.mjs, built by `node build.mjs`), loaded on first use so
// that src/worker/index.js still imports under Node without a build. From reading the state to writing it, an op is
// handled synchronously (ctx.storage.sql, no await), so ops apply one at a time in arrival order.
// Dice come only from crypto.getRandomValues. No per-connection state is kept in memory: a socket's role, seat,
// epoch and rate counters live in its attachment, so a socket keeps working after the object hibernates.
// The object's one alarm is shared by its jobs through a small scheduler (spec H "One alarm per object"): the usage
// meter's flush, on the demo only idle deletion after 90 days (H6), and on the table the D1 mirror and socket expiry
// (H2-AC8, AC9).
//
// Table mode (spec H "Decisions", H2; env.APP === 'table'): the Worker has looked up the caller's role in D1 and
// passes X-DCC-Role, X-DCC-Seat (the signed-in Access email) and X-DCC-Exp (the Access token's exp, in seconds). There
// are no cookies, no GM link and no link epochs: a crawler's owner is the member's email. The object keeps a copy of
// the member list in the meta row `members` ({ email: role }), replaced by the Worker after every change; it is used
// for `assign` and to close a removed member's sockets at once.
/* global WebSocketPair, WebSocketRequestResponsePair */
import { FIGHT_OPS, authorize } from './authz.js';
import { MAX_MESSAGE_BYTES, parseClientMessage } from '../schema.js';
import { hashSecret, newSecret, safeEqual } from '../tokens.js';
import { createPartyMeter, secondsToMidnight } from '../usage.js';
import { sqlTime } from '../accounts.js';
import { formatCode, hashCode, newCode } from '../party-code.js';
import { registerCode, unregisterCode } from '../codes.js';

export const CAPS = Object.freeze({
  crawlers: 12,
  seats: 40,
  gmSeats: 4,
  playerSeats: 36,
  connections: 20,
  socketsPerSeat: 4,
  messageBytes: MAX_MESSAGE_BYTES,
  messagesPerSecond: 5,
  messageBurst: 20,
  opsPerDay: 2000,
  codesPerImport: 4,
  log: 50,
  undo: 20,
  opIds: 1000,
  failedExchangesPerHour: 20,
});
const SCHEMA_VERSION = 1;
// The fight (spec M2) is one meta row of JSON text. A Durable Object SQLite value holds at most 2 MB. A fight bigger
// than this loses its oldest undo steps until it fits (review-M2 M1); only a fight too big with no undo at all (40 mobs
// of very large monsters) is refused `cap` with no change.
const MAX_FIGHT_BYTES = 1536 * 1024;
const DEFAULT_NAME = 'New game';
const HOUR = 3600 * 1000;
const MINUTE = 60 * 1000;
const DAY = 24 * HOUR;
// H6: a demo party idle this long is deleted. IDLE_MS overrides it only in test configs (never in wrangler/*.json).
const IDLE_DEFAULT_MS = 90 * DAY;
const OP_ID = /^[A-Za-z0-9_-]{8,40}$/;
// Failed link exchanges are kept for an hour, at most this many rows per party (oldest dropped first): 20 per client
// for 100 clients. The count is per client (review-F3 decision 1), so a full table only loosens old clients' counts.
const FAIL_ROWS = 2000;
const REJECTED = new Set([
  'stale',
  'undo_late',
  'forbidden',
  'invalid',
  'too_big',
  'rate',
  'cap',
  'taken',
  'mana',
  'dying',
  'not_found',
  'busy',
  // Spec W2-B: no action left In combat, targets that don't suit the thing used, a spell or item not on the Hotlist
  // In combat, no junk to pull out
  'no_actions',
  'targets',
  'not_hot',
  'no_junk',
  // Spec GC: going back over what the clock did needs `how`; a crawler already resting, not resting, or dead
  'crossing',
  'resting',
  'not_resting',
  'dead',
]);
// Rate: review-F4 decision 2 closes a socket after its third refusal within 60 s with 1008 (policy violation).
const CLOSE = { signedOut: 4001, replaced: 4002, deleted: 4004, rate: 1008, tooBig: 1009, busy: 4029 };
/** The UTC day of a time in ms, e.g. '2026-12-11' (the party's daily op budget). */
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
/** Today's applied ops from the meta row `opsToday` ('<day>|<n>'): 0 on another day or when there is none. */
function opsToday(meta, now) {
  const [day, n] = String(meta.opsToday || '').split('|');
  return day === dayOf(now) ? Number(n) || 0 : 0;
}

// One row per failed link exchange: key = SHA-256 of the client's address and the party id. IF NOT EXISTS, so a party
// created before this table existed gets it on its next exchange or link reset.
const FAILS_TABLE = 'CREATE TABLE IF NOT EXISTS fails (key TEXT NOT NULL, t INTEGER NOT NULL)';
// Table only (H2-AC9): new log entries waiting for the D1 mirror, in the order they were made.
const MIRROR_TABLE = 'CREATE TABLE IF NOT EXISTS mirror (seq INTEGER PRIMARY KEY AUTOINCREMENT, entry TEXT NOT NULL)';
// The D1 mirror (H2-AC9): a change is mirrored at once by the alarm, rows go to D1 in batches of MIRROR_BATCH, at most
// MIRROR_QUEUE entries wait (oldest dropped), D1 keeps ROLL_LOG_MAX entries per party. A failed write is retried after
// MIRROR_BACKOFF_MS × 2^(tries - 1) (at most MIRROR_BACKOFF_MAX_MS), MIRROR_TRIES times; then the next change retries.
export const MIRROR = Object.freeze({
  batch: 200,
  queue: 5000,
  rollLog: 5000,
  backoffMs: 1000,
  backoffMaxMs: 5 * 60 * 1000,
  tries: 8,
});

const TABLES = [
  'CREATE TABLE meta (k TEXT PRIMARY KEY, v)',
  'CREATE TABLE crawlers (id TEXT PRIMARY KEY, ord INTEGER NOT NULL, ver INTEGER NOT NULL, owner TEXT NOT NULL, rec TEXT NOT NULL)',
  'CREATE TABLE logs (id TEXT NOT NULL, cid TEXT NOT NULL, t INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (cid, id))',
  'CREATE TABLE undo (cid TEXT NOT NULL, seq INTEGER NOT NULL, label TEXT NOT NULL, "by" TEXT NOT NULL, rec TEXT NOT NULL, PRIMARY KEY (cid, seq))',
  'CREATE TABLE seats (seat TEXT PRIMARY KEY, role TEXT NOT NULL, epoch INTEGER NOT NULL, crawler TEXT NOT NULL, created INTEGER NOT NULL)',
  'CREATE TABLE ops (key TEXT PRIMARY KEY, version INTEGER NOT NULL, outcome TEXT NOT NULL, t INTEGER NOT NULL)',
  FAILS_TABLE,
];

// The shared rules (DCCPlay, DCCSamples, DCCActions), loaded once per isolate.
let rules = null;
async function loadRules() {
  rules = rules || (await import('../../../dist/lib/dcc-rules.mjs'));
  return rules;
}

/** A float in [0, 1) from crypto.getRandomValues: the only source of app dice. */
function rng() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
}

function json(status, body, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}
const error = (status, code) => json(status, { error: code });

/** The opId of a frame that failed the schema, when it can be read; otherwise null. */
function opIdOf(message) {
  if (typeof message !== 'string' || message.length > MAX_MESSAGE_BYTES) return null;
  try {
    const id = JSON.parse(message).op.opId;
    return OP_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

const roleEpoch = (meta, role) => (role === 'gm' ? meta.gmEpoch : meta.inviteEpoch);
/** The idle window in ms: a positive whole number from IDLE_MS (test configs only), otherwise 90 days. */
function idleWindow(value) {
  const ms = Number(value);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : IDLE_DEFAULT_MS;
}
const isOpen = (ws) => ws.readyState === WebSocket.OPEN;
const seatTag = (seat) => `seat:${seat}`;
const ROLES = new Set(['gm', 'player']);
const view = (c) => ({ rec: c.rec, ver: c.ver, claimed: c.owner !== '' });
// The GM's view on the table (H2-AC7): also the crawler's player, the member's email or ''.
const gmView = (c) => ({ rec: c.rec, ver: c.ver, claimed: c.owner !== '', player: c.owner });
/** The attachment of a socket, or null. */
function attachment(ws) {
  try {
    return ws.deserializeAttachment() || null;
  } catch {
    return null;
  }
}
const byteLength = (text) => new TextEncoder().encode(text).length;
/**
 * The fight as a role may see it (spec M decisions): the GM the whole fight except its undo stack, with `undoDepth`
 * (the number of undo steps) in its place (review-M2 L3); a player only DCCCombat.playerView (no slots, DR, Evade,
 * stats or dice). The rules are always loaded before a frame is built (route and webSocketMessage load them first);
 * without them a player sees no fight rather than the whole one.
 */
function fightFor(role, fight) {
  if (fight === null) return null;
  if (role === 'gm') {
    const { undo, ...rest } = fight;
    return { ...rest, undoDepth: Array.isArray(undo) ? undo.length : 0 };
  }
  return rules ? rules.DCCCombat.playerView(fight) : null;
}
/**
 * The fight's JSON text, at most MAX_FIGHT_BYTES: the oldest undo steps are dropped until it fits (review-M2 M1).
 * Null when it does not fit even with no undo step.
 */
function fitFight(fight) {
  let text = JSON.stringify(fight);
  if (byteLength(text) <= MAX_FIGHT_BYTES) return text;
  const undo = fight.undo;
  const fixed = byteLength(JSON.stringify({ ...fight, undo: [] }));
  if (fixed > MAX_FIGHT_BYTES) return null;
  // Keep the newest steps that fit: each step costs its own bytes plus a comma between steps.
  let room = MAX_FIGHT_BYTES - fixed;
  let keep = 0;
  for (let i = undo.length - 1; i >= 0; i--) {
    const cost = byteLength(JSON.stringify(undo[i])) + (keep > 0 ? 1 : 0);
    if (cost > room) break;
    room -= cost;
    keep++;
  }
  fight.undo = undo.slice(undo.length - keep);
  text = JSON.stringify(fight);
  return text;
}

// An undo row's rec column (review-K1 N3): the bare record, or, for a step that carries more (a gift's pair, a
// server-dice mark, an act, changed log entries), a wrapper tagged STEP_TAG. A record never has a `k` field
// (DCCPlay.sanitize builds a fixed set of keys), so the tag can't be mistaken for one.
const STEP_TAG = 'undo-step/2';
function stepRow(step) {
  const log = Array.isArray(step.log) && step.log.length ? step.log : null;
  if (!step.pair && !step.dice && !step.act && !log) return step.rec;
  const row = { k: STEP_TAG, rec: step.rec };
  if (step.pair) row.pair = step.pair;
  if (step.dice) row.dice = true;
  // W2-E: an act's step keeps the fight log entry it added and the other crawlers' records before it
  if (step.act) row.act = step.act;
  // ZA7-AC2: the log entries the step changed or dropped (a reroll, an Evade roll used), put back by undo
  if (log) row.log = log;
  return row;
}
// Tolerant of rows written before the tag: an untagged { rec, pair } (the old two-sided gift step) loads as a plain
// step of its rec, since its pair can no longer be undone from this side (lead decision, review-K1 (5)).
function stepOf(saved, label, by) {
  const step = { rec: saved, label, by };
  if (saved.k === STEP_TAG) {
    step.rec = saved.rec;
    if (saved.pair) step.pair = saved.pair;
    if (saved.dice === true) step.dice = true;
    if (saved.act && typeof saved.act === 'object' && Array.isArray(saved.act.others)) step.act = saved.act;
    if (Array.isArray(saved.log) && saved.log.length) step.log = saved.log;
  } else if (Object.keys(saved).sort().join() === 'pair,rec') step.rec = saved.rec;
  return step;
}

// ZC4-AC1: the three starting sample crawlers carry `sample: true` at the top of the record, set here and nowhere else. Imports
// go through DCCPlay.sanitize, which builds a fixed set of keys, so an incoming `sample` is dropped; edits copy the
// record and keep it.
function sampleRecords(R, now) {
  return R.DCCSamples.codes().map((code, i) => ({
    ...R.DCCPlay.fromCode(code, { now, id: `c${now.toString(36)}s${i}` }),
    sample: true,
  }));
}

/** The floor most crawlers are on (ties: the lower), 1 with none: where a party with no saved clock starts it. */
function partyFloor(crawlers) {
  const count = new Map();
  for (const c of crawlers) {
    const f = Number(c.rec.state.floor);
    if (Number.isInteger(f) && f >= 1 && f <= 99) count.set(f, (count.get(f) || 0) + 1);
  }
  let best = 1;
  let n = 0;
  for (const [f, k] of count) if (k > n || (k === n && f < best)) [best, n] = [f, k];
  return best;
}

export class Party {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    // The usage cap (F4-AC9): every statement's rows read and written, and every message, are counted and flushed to
    // the Usage object at most every 30 s (src/worker/usage.js).
    // The busy flag is kept in the meta row `busy`, so it outlives hibernation (review-F4 L5).
    const sql = ctx.storage.sql;
    this.sql = { exec: (...args) => (this.usage ? this.usage.track(sql.exec(...args)) : sql.exec(...args)) };
    this.usage = createPartyMeter(ctx, env, {
      onBusy: () => this.closeAll(CLOSE.busy, 'busy'),
      carrier: { save: (u) => this.saveUsage(u), load: () => this.loadUsage() },
      busyStore: { save: (b) => this.saveBusy(b), load: () => this.loadBusy() },
      wake: (at) => this.wake(at),
    });
    // H6: only demo parties are deleted when idle; table and staging parties are kept (spec H Decisions).
    this.idleMs = env.SITE === 'demo' && env.APP === 'demo' ? idleWindow(env.IDLE_MS) : null;
    this.table = env.APP === 'table';
    this.waking = Promise.resolve();
    // 'ping' is answered without waking the object (spec F "Message protocol").
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // ---------------------------------------------------------------- storage helpers
  /**
   * The meta rows as an object, or null when the party does not exist (never created, or deleted) or belongs to the
   * other app (spec H1-AC7): a party's meta row `app` is 'table' for a table party and missing for a demo party, so a
   * demo party (a Phase 2 staging party included) is never opened by the table app, nor a table party by the demo.
   * The fight row is left out: it can be large, and only fight ops and snapshots read it (fight(), review-M2 L2).
   */
  meta() {
    const meta = this.storedMeta();
    return meta && (meta.app || 'demo') === (this.env.APP === 'table' ? 'table' : 'demo') ? meta : null;
  }
  /** The meta rows whatever the party's app (the admin delete only), or null. */
  storedMeta() {
    const table = this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray();
    if (table.length === 0) return null;
    const out = {};
    for (const { k, v } of this.sql.exec("SELECT k, v FROM meta WHERE k != 'fight' AND k != 'clock'")) out[k] = v;
    return out.partyId ? out : null;
  }
  /** The party's fight from the meta row `fight` (absent: no fight). */
  fight() {
    const row = this.sql.exec("SELECT v FROM meta WHERE k = 'fight'").toArray()[0];
    return row ? JSON.parse(row.v) : null;
  }
  /**
   * The game clock (spec GC) from the meta row `clock`; a party with none (made before the clock) gets a fresh one on
   * the floor most of its crawlers are on. Needs the rules loaded.
   */
  clock(crawlers = this.crawlers()) {
    const row = this.sql.exec("SELECT v FROM meta WHERE k = 'clock'").toArray()[0];
    let saved = null;
    try {
      saved = row ? JSON.parse(row.v) : null;
    } catch {}
    return rules.DCCClock.read(saved, partyFloor(crawlers));
  }
  setMeta(k, v) {
    this.sql.exec('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
  }
  seat(seat) {
    return this.sql.exec('SELECT seat, role, epoch FROM seats WHERE seat = ?', seat).toArray()[0] || null;
  }
  /**
   * ZC4-AC1: records stored before ZC carry no `sample` key (new games say true, imports false). Before a socket gets
   * its snapshot, the first three crawlers by order with no key and a DCCSamples number are marked `sample: true`.
   */
  async markOldSamples() {
    const old = this.crawlers()
      .slice(0, 3)
      .filter((c) => !('sample' in c.rec));
    if (old.length === 0) return;
    const R = await loadRules();
    const nos = R.DCCSamples.DRAFTS.map((d) => String(d.no));
    for (const c of old) {
      if (nos.indexOf(String(c.rec.identity.no)) < 0) continue;
      this.sql.exec('UPDATE crawlers SET rec = ? WHERE id = ?', JSON.stringify({ ...c.rec, sample: true }), c.rec.id);
    }
  }
  crawlers() {
    let rows;
    try {
      rows = this.sql.exec('SELECT id, ver, owner, rec FROM crawlers ORDER BY ord').toArray();
    } catch {
      return []; // a party with a meta row but no crawlers table (never fully created): no crawlers
    }
    return rows.map((r) => ({ rec: JSON.parse(r.rec), ver: r.ver, owner: r.owner }));
  }

  /** The checked identity from the Worker, still current: { role, seat, epoch, meta } or a Response. */
  session(request) {
    const meta = this.meta();
    if (!meta) return error(404, 'not_found');
    if (this.table) return this.tableSession(request, meta);
    const role = request.headers.get('X-DCC-Role');
    const seat = request.headers.get('X-DCC-Seat');
    const epoch = Number(request.headers.get('X-DCC-Epoch'));
    const row = this.seat(seat);
    const current = row && row.role === role && row.epoch === epoch && roleEpoch(meta, role) === epoch;
    return current ? { role, seat, epoch, meta } : error(401, 'signed_out');
  }

  /**
   * Table mode: the role and email the Worker looked up in D1 for this request (H2-AC3). The object never reads an
   * identity from a message. A member the copy doesn't hold yet (added in D1 by another path) is added to it here.
   */
  tableSession(request, meta) {
    const role = request.headers.get('X-DCC-Role');
    const seat = request.headers.get('X-DCC-Seat');
    if (!ROLES.has(role) || !seat) return error(401, 'signed_out');
    const members = this.members(meta);
    if (!members.has(seat)) {
      members.set(seat, role);
      this.setMeta('members', JSON.stringify(Object.fromEntries(members)));
    }
    const exp = Number(request.headers.get('X-DCC-Exp'));
    return { role, seat, epoch: 0, meta, exp: Number.isFinite(exp) ? exp * 1000 : NaN };
  }

  /** The object's copy of the member list (table): Map email → role. */
  members(meta) {
    try {
      const m = JSON.parse(meta.members || '{}');
      return new Map(Object.entries(m).filter(([, role]) => ROLES.has(role)));
    } catch {
      return new Map();
    }
  }

  // ---------------------------------------------------------------- HTTP (from the Worker only)
  async fetch(request) {
    try {
      return await this.route(request);
    } finally {
      this.usage.settle();
    }
  }

  // ---------------------------------------------------------------- the alarm scheduler (spec H "One alarm per object")
  // A Durable Object has one alarm. Each job below knows its own due time, read from storage where it has one: the
  // idle check's is the meta row `lastActive` plus the idle window. The usage meter's flush needs no storage: the
  // meter keeps its counts in socket attachments, and it runs on every alarm, since the runtime bills every alarm
  // (F4-AC9, review-F4 M2). The alarm is kept no later than the earliest due job; alarm() runs every job that is due,
  // then sets the alarm to the earliest one left. A job's time only moves later as the party is used, so the alarm
  // may fire early: the job is then simply not due, and the alarm is moved on. Later jobs add an entry to jobs().

  /** The scheduled jobs: { due() → ms or null, run(now) → Promise }. The usage flush is not here: it runs on every alarm. */
  jobs() {
    return [
      { due: () => this.idleDue(), run: () => this.idleCheck() },
      { due: () => this.mirrorDue(), run: (now) => this.mirror(now) },
      { due: () => this.expiryDue(), run: (now) => this.expire(now) },
    ];
  }

  /**
   * Make sure the alarm fires no later than `at`. Calls are chained, so two jobs asking at once can't overwrite each
   * other's time (a get and a set from each would otherwise interleave).
   */
  wake(at) {
    const run = this.waking.then(async () => {
      const alarm = await this.ctx.storage.getAlarm();
      if (alarm === null || alarm > at) await this.ctx.storage.setAlarm(at);
    });
    this.waking = run.catch(() => {}); // one failed call must not stop the ones after it
    return run;
  }

  async alarm() {
    // The usage meter's job: counts this alarm and sends what is still counted (F4-AC9). Touches no party storage.
    await this.usage.alarm();
    const now = Date.now();
    for (const job of this.jobs()) {
      const due = job.due();
      if (due !== null && due <= now) await job.run(now);
    }
    // The alarm that fired is cleared, so the earliest job left (if any) sets the next one.
    const next = Math.min(...this.jobs().map((job) => job.due() ?? Infinity));
    if (next !== Infinity) await this.wake(next);
  }

  // H6: the demo's idle deletion. Due at lastActive + the idle window; null on table and staging, and for a party
  // that does not exist (never created, or deleted).
  idleDue() {
    if (this.idleMs === null) return null;
    const meta = this.meta();
    return meta ? Number(meta.lastActive) + this.idleMs : null;
  }

  /** The idle job, run only when due: unused for the whole window, the party is deleted as F3-AC15 (4004, all storage). */
  async idleCheck() {
    await this.destroy();
  }

  // H2-AC9 (table): the D1 mirror. Due at the meta row `mirrorDue`, set by every change (at once) or by a failed write
  // (later, with backoff). It writes the party's snapshot to `party_state` and the queued log entries to `roll_log`
  // in one D1 batch, then drops what it wrote from the queue. Play never waits for it: ops are applied and answered
  // first, and anything changed while the write is in flight is mirrored by the next run.
  mirrorDue() {
    if (!this.table) return null;
    const meta = this.meta();
    return meta && meta.mirrorDue !== undefined ? Number(meta.mirrorDue) : null;
  }

  /** A change to mirror: due now unless a run is already due (or backing off). Call outside a transaction. */
  markMirror(now) {
    if (!this.table) return;
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('mirrorDue', ?) ON CONFLICT(k) DO NOTHING", now);
    this.ctx.waitUntil(this.wake(Number(this.meta().mirrorDue)));
  }

  async mirror(now) {
    const meta = this.meta();
    const db = this.env.DB;
    if (!meta) return;
    this.sql.exec("DELETE FROM meta WHERE k = 'mirrorDue'");
    if (!db) return;
    this.sql.exec(MIRROR_TABLE);
    const rows = this.sql.exec('SELECT seq, entry FROM mirror ORDER BY seq LIMIT ?', MIRROR.batch).toArray();
    const partyId = meta.partyId;
    const state = JSON.stringify({ version: meta.version, name: meta.name, crawlers: this.crawlers().map(gmView) });
    const at = sqlTime(now);
    const statements = [
      db
        .prepare(
          'INSERT INTO party_state (party_id, version, state, updated_at) VALUES (?, ?, ?, ?) ' +
            'ON CONFLICT(party_id) DO UPDATE SET version = excluded.version, state = excluded.state, ' +
            'updated_at = excluded.updated_at',
        )
        .bind(partyId, Number(meta.version), state, at),
      ...rows.map((r) => {
        let t = now;
        try {
          t = Number(JSON.parse(r.entry).t) || now;
        } catch {}
        return db
          .prepare('INSERT INTO roll_log (party_id, crawler_id, at, entry) VALUES (?, NULL, ?, ?)')
          .bind(partyId, sqlTime(t), r.entry);
      }),
      db
        .prepare(
          'DELETE FROM roll_log WHERE party_id = ? AND id NOT IN ' +
            '(SELECT id FROM roll_log WHERE party_id = ? ORDER BY id DESC LIMIT ?)',
        )
        .bind(partyId, partyId, MIRROR.rollLog),
      // U9-AC5: the party's name too, so the game lists (/api/me, /api/characters) follow a rename
      db
        .prepare('UPDATE parties SET updated_at = ?, name = ? WHERE id = ?')
        .bind(at, String(meta.name || DEFAULT_NAME), partyId),
    ];
    let ok = true;
    try {
      await db.batch(statements);
    } catch {
      ok = false;
    }
    if (!this.meta()) return; // deleted while the write was in flight
    if (ok) {
      if (rows.length) this.sql.exec('DELETE FROM mirror WHERE seq <= ?', rows[rows.length - 1].seq);
      this.sql.exec("DELETE FROM meta WHERE k = 'mirrorTries'");
      if (rows.length === MIRROR.batch) this.markMirror(now); // more entries waiting
      return;
    }
    const tries = (Number(this.meta().mirrorTries) || 0) + 1;
    if (tries >= MIRROR.tries) {
      // Given up for now: the next change mirrors everything still queued.
      this.sql.exec("DELETE FROM meta WHERE k = 'mirrorTries'");
      return;
    }
    this.setMeta('mirrorTries', tries);
    this.setMeta('mirrorDue', now + Math.min(MIRROR.backoffMaxMs, MIRROR.backoffMs * 2 ** (tries - 1)));
  }

  // H2-AC8 (table): a socket closes 4001 when its Access token runs out. Due at the earliest exp of an open socket.
  expiryDue() {
    if (!this.table) return null;
    let at = Infinity;
    for (const ws of this.ctx.getWebSockets()) {
      const exp = isOpen(ws) ? Number(attachment(ws)?.exp) : NaN;
      if (exp < at) at = exp;
    }
    return at === Infinity ? null : at;
  }

  expire(now) {
    for (const ws of this.ctx.getWebSockets()) {
      if (Number(attachment(ws)?.exp) <= now) this.close(ws, CLOSE.signedOut, 'signed out');
    }
  }

  /** The party was used at `now` (an applied op, a link exchange or reset): move the idle job. */
  active(now) {
    this.setMeta('lastActive', now);
    this.scheduleIdle(now);
  }

  /** Make sure the alarm fires by `lastActive` + the idle window (demo only). Writes no party storage. */
  scheduleIdle(lastActive) {
    if (this.idleMs !== null) this.ctx.waitUntil(this.wake(lastActive + this.idleMs));
  }

  async route(request) {
    const action = new URL(request.url).pathname.slice(1);
    const R = await loadRules();
    switch (action) {
      case 'create':
        return this.table ? this.createTable(request, R) : this.create(R);
      case 'session':
        return this.table ? this.join(request) : this.exchange(request);
      case 'members':
        return this.table ? this.syncMembers(request) : error(404, 'not_found');
      case 'me':
        return this.me(request);
      case 'links/gm':
      case 'links/invite':
        if (this.table) return action === 'links/invite' ? this.resetInvite(request) : error(404, 'not_found');
        return this.resetLink(request, action.slice(6));
      case 'delete':
        return this.remove(request);
      case 'code':
        return this.getCode(request);
      case 'code/reset':
        return this.resetCode(request);
      case 'code-join':
        return this.codeJoin(request);
      case 'busy':
        // The Worker refused a socket because the site is busy (F4-AC10): every open socket closes 4029 too. No HTTP
        // route produces this action.
        this.closeAll(CLOSE.busy, 'busy');
        return json(204, null);
      case 'exists':
        // The table app's probe (H1-AC7): 204 for a party of this app, 404 otherwise. Reads only.
        return this.meta() ? json(204, null) : error(404, 'not_found');
      case 'admin-delete':
        return this.storedMeta() ? this.destroy() : error(404, 'not_found');
      case 'ws':
        await this.markOldSamples();
        return this.connect(request);
      default:
        return error(404, 'not_found');
    }
  }

  // POST /api/parties (F3-AC1): the three samples, two secrets returned once, only their hashes kept. The Worker
  // sends this only to a new object (newUniqueId).
  async create(R) {
    const gmSecret = newSecret();
    const inviteSecret = newSecret();
    const gmHash = await hashSecret(gmSecret);
    const inviteHash = await hashSecret(inviteSecret);
    const now = Date.now();
    const partyId = this.ctx.id.toString();
    const partyCode = await this.makeCode(partyId);
    const seat = newSecret();
    const records = sampleRecords(R, now);
    this.ctx.storage.transactionSync(() => {
      for (const t of TABLES) this.sql.exec(t);
      const meta = {
        schema: SCHEMA_VERSION,
        partyId,
        name: DEFAULT_NAME,
        version: 0,
        created: now,
        lastActive: now,
        gmHash,
        inviteHash,
        gmEpoch: 1,
        inviteEpoch: 1,
        partyCode,
      };
      for (const [k, v] of Object.entries(meta)) this.setMeta(k, v);
      records.forEach((rec, i) =>
        this.sql.exec(
          'INSERT INTO crawlers (id, ord, ver, owner, rec) VALUES (?, ?, 0, ?, ?)',
          rec.id,
          i,
          '',
          JSON.stringify(rec),
        ),
      );
      this.sql.exec("INSERT INTO seats (seat, role, epoch, crawler, created) VALUES (?, 'gm', 1, '', ?)", seat, now);
    });
    this.scheduleIdle(now);
    return json(
      201,
      { partyId, gmSecret, inviteSecret, partyCode: formatCode(partyCode) },
      { 'X-DCC-Session': `gm.${seat}.1` },
    );
  }

  // ---------------------------------------------------------------- table mode (spec H2)
  // POST /api/parties on the table (H2-AC1): the samples, an invite secret returned once (only its hash kept), the
  // owner as the GM member. The Worker sends this only to a new object (newUniqueId), after writing the D1 rows.
  async createTable(request, R) {
    let body;
    try {
      body = await request.json();
    } catch {
      return error(400, 'invalid');
    }
    const owner = typeof body?.owner === 'string' ? body.owner : '';
    const name = typeof body?.name === 'string' && body.name ? body.name : DEFAULT_NAME;
    if (!owner) return error(400, 'invalid');
    if (this.storedMeta()) return error(409, 'exists');
    const inviteSecret = newSecret();
    const inviteHash = await hashSecret(inviteSecret);
    const now = Date.now();
    const partyId = this.ctx.id.toString();
    const partyCode = await this.makeCode(partyId);
    const records = sampleRecords(R, now);
    this.ctx.storage.transactionSync(() => {
      for (const t of [...TABLES, MIRROR_TABLE]) this.sql.exec(t);
      const meta = {
        schema: SCHEMA_VERSION,
        partyId,
        app: 'table',
        name,
        version: 0,
        created: now,
        lastActive: now,
        inviteHash,
        owner,
        members: JSON.stringify({ [owner]: 'gm' }),
        partyCode,
      };
      for (const [k, v] of Object.entries(meta)) this.setMeta(k, v);
      records.forEach((rec, i) =>
        this.sql.exec(
          'INSERT INTO crawlers (id, ord, ver, owner, rec) VALUES (?, ?, 0, ?, ?)',
          rec.id,
          i,
          '',
          JSON.stringify(rec),
        ),
      );
    });
    this.markMirror(now);
    return json(201, { partyId, inviteSecret, partyCode: formatCode(partyCode) });
  }

  // POST /api/parties/<id>/session on the table (H2-AC4): the invite secret, compared by hash. Misses are counted per
  // email and party (the email the Worker passes, hashed with the party id); 20 in an hour → 429 `rate`, even with a
  // right secret. A hit answers 200 and the Worker adds the email to party_members; no cookie, no seat.
  async join(request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return error(400, 'invalid');
    }
    const email = request.headers.get('X-DCC-Seat') || '';
    const hash = await hashSecret(String(body?.secret));
    const client = await hashSecret(`${email}|${this.ctx.id.toString()}`);
    const meta = this.meta();
    if (!meta) return error(404, 'not_found');
    if (!email || body?.kind !== 'join') return error(400, 'invalid');
    const now = Date.now();
    this.sql.exec(FAILS_TABLE);
    const misses = this.sql.exec('SELECT COUNT(*) AS n FROM fails WHERE key = ? AND t > ?', client, now - HOUR).one().n;
    if (misses >= CAPS.failedExchangesPerHour) return error(429, 'rate');
    if (!safeEqual(hash, meta.inviteHash)) {
      this.sql.exec('DELETE FROM fails WHERE t <= ?', now - HOUR);
      this.sql.exec('INSERT INTO fails (key, t) VALUES (?, ?)', client, now);
      this.sql.exec('DELETE FROM fails WHERE rowid <= (SELECT MAX(rowid) FROM fails) - ?', FAIL_ROWS);
      return error(403, 'forbidden');
    }
    this.active(now);
    return json(200, { ok: true });
  }

  // POST /api/parties/<id>/links/invite on the table (H2-AC4): a new secret returned once; the old one stops working.
  // Members stay members and no socket is closed.
  async resetInvite(request) {
    const secret = newSecret();
    const hash = await hashSecret(secret);
    const s = this.session(request);
    if (s instanceof Response) return s;
    if (s.role !== 'gm') return error(403, 'forbidden');
    this.setMeta('inviteHash', hash);
    this.active(Date.now());
    return json(200, { secret });
  }

  // GET /members: { owners: { email: [crawler id] } }. POST /members { members: [{ email, role }] } (from the Worker
  // after every change to party_members, H2-AC5): replaces the copy; every crawler whose owner is no longer a member is
  // released (one version step) and that member's sockets close 4001 at once.
  async syncMembers(request) {
    let list = null;
    if (request.method === 'POST') {
      try {
        list = (await request.json()).members;
      } catch {}
      if (!Array.isArray(list)) return error(400, 'invalid');
    }
    const meta = this.meta();
    if (!meta) return error(404, 'not_found');
    let released = [];
    let gone = [];
    if (list) {
      const next = new Map();
      for (const m of list) if (m && typeof m.email === 'string' && ROLES.has(m.role)) next.set(m.email, m.role);
      gone = [...this.members(meta).keys()].filter((e) => !next.has(e));
      this.ctx.storage.transactionSync(() => {
        this.setMeta('members', JSON.stringify(Object.fromEntries(next)));
        const out = this.crawlers().filter((c) => c.owner !== '' && !next.has(c.owner));
        gone = [...new Set([...gone, ...out.map((c) => c.owner)])];
        if (!out.length) return;
        const version = Number(meta.version) + 1;
        this.setMeta('version', version);
        for (const c of out) this.sql.exec("UPDATE crawlers SET owner = '', ver = ? WHERE id = ?", version, c.rec.id);
        released = out.map((c) => ({ rec: c.rec, ver: version, owner: '' }));
      });
      for (const email of gone) {
        for (const ws of this.ctx.getWebSockets(seatTag(email))) this.close(ws, CLOSE.signedOut, 'signed out');
      }
      if (released.length) {
        this.broadcastEvent({ type: 'event', version: released[0].ver, by: 'GM', removed: [], log: [] }, released);
        this.markMirror(Date.now());
      }
    }
    const owners = {};
    for (const c of this.crawlers()) if (c.owner) (owners[c.owner] = owners[c.owner] || []).push(c.rec.id);
    return json(200, { owners });
  }

  /** An event naming changed crawlers (raw { rec, ver, owner }): on the table the GM's sockets also get each player. */
  /**
   * An event to every open socket: the GM's views on the table carry `player`. Sockets of the seats in `moved` (their
   * own crawler changed hands: an assign, or a player's own import) get the same event with their new `you`, so no
   * frame arrives outside the protocol's order (snapshots stay on connect and in reply to resync only).
   */
  broadcastEvent(frame, raw, moved = [], fight = undefined) {
    const seats = new Set(moved.filter(Boolean));
    const own = seats.size ? this.crawlers() : [];
    const texts = {};
    // The fight changed (spec M decisions): each role gets its own view of it
    const extra = (role) => (fight === undefined ? {} : { fight: fightFor(role, fight) });
    const textFor = (role, gm) => {
      const key = `${role}|${gm}`;
      if (!(key in texts))
        texts[key] = JSON.stringify({ ...frame, crawlers: raw.map(gm ? gmView : view), ...extra(role) });
      return texts[key];
    };
    for (const ws of this.ctx.getWebSockets()) {
      const att = attachment(ws);
      const role = att?.role === 'gm' ? 'gm' : 'player';
      const gm = this.table && role === 'gm';
      let text = textFor(role, gm);
      if (att && seats.has(att.seat)) {
        // spec U8-AC4: a GM's own crawler is named too
        const mine = own.find((c) => c.owner === att.seat);
        const crawlers = raw.map(gm ? gmView : view);
        const you = { role: att.role, crawlerId: mine ? mine.rec.id : null };
        text = JSON.stringify({ ...frame, crawlers, you, ...extra(role) });
      }
      try {
        ws.send(text);
      } catch {}
    }
  }

  // POST /api/parties/<id>/session (F3-AC2, review-F3 decisions 1 and 2): compare hashes. Misses are counted per
  // client (the address the Worker passes in X-DCC-Client, hashed with the party id); 20 in an hour lock out that
  // client only, even with a right secret. A hit from a device whose cookie already holds a current seat of the same
  // role keeps that seat; otherwise it is a new seat on that link's epoch, within the role's own seat limit.
  async exchange(request) {
    const body = await request.json();
    const hash = await hashSecret(String(body.secret));
    const client = await hashSecret(`${request.headers.get('X-DCC-Client') || ''}|${this.ctx.id.toString()}`);
    // From here to the answer there is no await, so the checks and writes can't interleave with another request.
    const meta = this.meta();
    if (!meta) return error(404, 'not_found');
    const now = Date.now();
    this.sql.exec(FAILS_TABLE);
    const misses = this.sql.exec('SELECT COUNT(*) AS n FROM fails WHERE key = ? AND t > ?', client, now - HOUR).one().n;
    if (misses >= CAPS.failedExchangesPerHour) return error(429, 'rate');
    const role = body.kind === 'gm' ? 'gm' : 'player';
    if (!safeEqual(hash, role === 'gm' ? meta.gmHash : meta.inviteHash)) {
      this.sql.exec('DELETE FROM fails WHERE t <= ?', now - HOUR);
      this.sql.exec('INSERT INTO fails (key, t) VALUES (?, ?)', client, now);
      // Rows are only ever added at the top, so this keeps the newest FAIL_ROWS.
      this.sql.exec('DELETE FROM fails WHERE rowid <= (SELECT MAX(rowid) FROM fails) - ?', FAIL_ROWS);
      return error(403, 'forbidden');
    }
    const epoch = roleEpoch(meta, role);
    const seat = this.reusableSeat(request, role) || this.newSeat(role, epoch, now);
    if (!seat) return error(409, 'full');
    this.active(now);
    return json(200, { role }, { 'X-DCC-Session': `${role}.${seat}.${epoch}` });
  }

  /** The seat of the caller's own cookie when it is still current (as session() checks it) and of this role. */
  reusableSeat(request, role) {
    const s = this.session(request);
    return !(s instanceof Response) && s.role === role ? s.seat : null;
  }

  /**
   * A new seat, or null when the role's seats are full. GM seats (4) and player seats (36) never compete. When the
   * player seats are full, the oldest player seat with no claimed crawler and no open socket is freed first.
   */
  newSeat(role, epoch, now) {
    const count = this.sql.exec('SELECT COUNT(*) AS n FROM seats WHERE role = ?', role).one().n;
    if (count >= (role === 'gm' ? CAPS.gmSeats : CAPS.playerSeats)) {
      if (role === 'gm') return null;
      const connected = new Set(
        this.ctx
          .getWebSockets()
          .filter(isOpen)
          .map((ws) => ws.deserializeAttachment().seat),
      );
      const idle = this.sql
        .exec(
          "SELECT seat FROM seats WHERE role = 'player' AND NOT EXISTS (SELECT 1 FROM crawlers WHERE owner = seats.seat) " +
            'ORDER BY created, rowid',
        )
        .toArray()
        .find((r) => !connected.has(r.seat));
      if (!idle) return null;
      this.sql.exec('DELETE FROM seats WHERE seat = ?', idle.seat);
    }
    const seat = newSecret();
    this.sql.exec(
      "INSERT INTO seats (seat, role, epoch, crawler, created) VALUES (?, ?, ?, '', ?)",
      seat,
      role,
      epoch,
      now,
    );
    return seat;
  }

  // GET /api/parties/<id>/me
  me(request) {
    const s = this.session(request);
    if (s instanceof Response) return s;
    const own = this.crawlers().find((c) => c.owner === s.seat);
    return json(200, { role: s.role, crawlerId: own ? own.rec.id : null, name: s.meta.name });
  }

  // POST /api/parties/<id>/links/<gm|invite> (F3-AC4): a new secret, the link's epoch bumped, its sockets closed 4001.
  async resetLink(request, which) {
    const secret = newSecret();
    const hash = await hashSecret(secret);
    const s = this.session(request);
    if (s instanceof Response) return s;
    if (s.role !== 'gm') return error(403, 'forbidden');
    const role = which === 'gm' ? 'gm' : 'player';
    const old = roleEpoch(s.meta, role);
    const epoch = old + 1;
    let released = [];
    this.ctx.storage.transactionSync(() => {
      this.setMeta(role === 'gm' ? 'gmHash' : 'inviteHash', hash);
      this.setMeta(role === 'gm' ? 'gmEpoch' : 'inviteEpoch', epoch);
      this.active(Date.now());
      if (role === 'gm') {
        // Other GM devices are signed out; the caller keeps its seat on the new epoch.
        this.sql.exec("DELETE FROM seats WHERE role = 'gm' AND seat != ?", s.seat);
        this.sql.exec('UPDATE seats SET epoch = ? WHERE seat = ?', epoch, s.seat);
        // The GM's way out of a lockout: a GM reset clears every client's miss count (review-F3 decision 1).
        this.sql.exec(FAILS_TABLE);
        this.sql.exec('DELETE FROM fails');
      } else {
        // Every player is signed out and every claim released.
        this.sql.exec("DELETE FROM seats WHERE role = 'player'");
        released = this.releaseAll(s.meta);
      }
    });
    for (const ws of this.ctx.getWebSockets(`${role}:${old}`)) this.close(ws, CLOSE.signedOut, 'signed out');
    if (released.length) {
      this.broadcast({ type: 'event', version: released[0].ver, by: 'GM', crawlers: released, removed: [], log: [] });
    }
    const headers = role === 'gm' ? { 'X-DCC-Session': `gm.${s.seat}.${epoch}` } : {};
    return json(200, { secret }, headers);
  }

  /** Release every claimed crawler as one version step; returns their views for the event. */
  releaseAll(meta) {
    const claimed = this.crawlers().filter((c) => c.owner !== '');
    if (!claimed.length) return [];
    const version = meta.version + 1;
    this.setMeta('version', version);
    this.sql.exec("UPDATE crawlers SET owner = '', ver = ? WHERE owner != ''", version);
    this.sql.exec("UPDATE seats SET crawler = ''");
    return claimed.map((c) => view({ rec: c.rec, ver: version, owner: '' }));
  }

  // ---------------------------------------------------------------- the party code (spec Workstream J)
  // The object keeps the code itself (meta row `partyCode`, normalised) so the GM can read it on any device; only the
  // GM reads it, and it is never in a snapshot, an event or a log. The lookup index (Codes) holds only its SHA-256.

  /**
   * A new code registered in the index for this party (a collision with another party's code makes another one). A
   * failed registration still gives a code: the GM's next GET .../code registers it again.
   */
  async makeCode(partyId) {
    let code = newCode();
    for (let i = 0; i < 5; i++) {
      let out;
      try {
        out = await registerCode(this.env, await hashCode(code), partyId);
      } catch {
        return code;
      }
      if (out !== 'taken') return code;
      code = newCode();
    }
    return code;
  }

  /** The GM's session, or a Response refusing the caller. */
  gmSession(request) {
    const s = this.session(request);
    if (s instanceof Response) return s;
    return s.role === 'gm' ? s : error(403, 'forbidden');
  }

  // GET /api/parties/<id>/code (J1-AC2, GM only): the code, made and registered if the party has none (a party made
  // before Workstream J). An existing code is registered again, so a registration that failed is mended here.
  async getCode(request) {
    const s = this.gmSession(request);
    if (s instanceof Response) return s;
    let code = s.meta.partyCode;
    if (code) {
      let out = 'ok';
      try {
        out = await registerCode(this.env, await hashCode(code), s.meta.partyId);
      } catch {}
      if (out === 'taken') code = null;
    }
    if (!code) {
      code = await this.makeCode(s.meta.partyId);
      if (!this.meta()) return error(404, 'not_found'); // deleted meanwhile
      this.setMeta('partyCode', code);
    }
    return json(200, { partyCode: formatCode(code) });
  }

  // POST /api/parties/<id>/code/reset (J1-AC3, GM only): a new code; the old one leaves the index and is refused here
  // from now on (codeJoin compares with the stored code). Players already in stay in.
  async resetCode(request) {
    const s = this.gmSession(request);
    if (s instanceof Response) return s;
    const old = s.meta.partyCode;
    const code = await this.makeCode(s.meta.partyId);
    if (!this.meta()) return error(404, 'not_found');
    this.setMeta('partyCode', code);
    this.active(Date.now());
    if (old && old !== code) await unregisterCode(this.env, await hashCode(old), s.meta.partyId);
    return json(200, { partyCode: formatCode(code) });
  }

  // POST code-join { code } (J1-AC4; from the Worker after the index named this party): the same exchange as trading
  // the invite link. The code must be this party's current one. Demo: a device that is already this party's GM stays
  // GM (no new cookie); otherwise its current player seat, or a new player seat on the invite epoch, and the player
  // cookie. Table: the Worker adds the member and writes the audit row; here only the check.
  async codeJoin(request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return error(400, 'invalid');
    }
    const meta = this.meta();
    if (!meta) return error(404, 'not_found');
    if (!meta.partyCode || !safeEqual(String(body?.code), meta.partyCode)) return error(404, 'not_found');
    const now = Date.now();
    const partyId = meta.partyId;
    if (this.table) {
      this.active(now);
      return json(200, { partyId });
    }
    const s = this.session(request);
    if (!(s instanceof Response) && s.role === 'gm') return json(200, { partyId, role: 'gm' });
    const epoch = meta.inviteEpoch;
    const seat = this.reusableSeat(request, 'player') || this.newSeat('player', epoch, now);
    if (!seat) return error(409, 'full');
    this.active(now);
    return json(200, { partyId, role: 'player' }, { 'X-DCC-Session': `player.${seat}.${epoch}` });
  }

  // DELETE /api/parties/<id> (F3-AC15): every socket closed 4004, all storage deleted.
  // Spec Z3-AC4 (table only): before the storage goes, the answer carries every crawler whose owner is set, as
  // { owner, name, code } with code the record's DCT1. export, so the Worker can return each to its owner's My
  // characters: 200 { crawlers } when there is one or more, else 204 as before. A crawler whose export fails (too big)
  // is left out. The demo answers 204 with nothing (Z3-AC6).
  async remove(request) {
    const s = this.session(request);
    if (s instanceof Response) return s;
    if (s.role !== 'gm') return error(403, 'forbidden');
    const returned = this.table ? this.returnedCrawlers(await loadRules()) : [];
    return this.destroy(returned);
  }

  /** The owned crawlers of a table party as [{ owner, name, code }] (spec Z3-AC4); unowned and unexportable ones skipped. */
  returnedCrawlers(R) {
    const out = [];
    for (const c of this.crawlers()) {
      if (!c.owner) continue;
      let code;
      try {
        code = R.DCCPlay.exportCode(c.rec);
      } catch {
        continue;
      }
      const name = String((c.rec.identity && c.rec.identity.name) || 'Crawler').slice(0, 60) || 'Crawler';
      out.push({ owner: c.owner, name, code });
    }
    return out;
  }

  async destroy(returned = []) {
    // Spec J1-AC5: a deleted or idled-out party's code leaves the lookup index.
    const meta = this.storedMeta();
    if (meta && meta.partyCode) await unregisterCode(this.env, await hashCode(meta.partyCode), meta.partyId);
    for (const ws of this.ctx.getWebSockets()) this.close(ws, CLOSE.deleted, 'party deleted');
    await this.ctx.storage.deleteAll();
    if (returned.length) return json(200, { crawlers: returned }, { 'X-DCC-Clear-Session': '1' });
    return json(204, null, { 'X-DCC-Clear-Session': '1' });
  }

  // GET /api/parties/<id>/ws (F3-AC6): role, epoch and the connection cap checked, then the Hibernation API. The
  // Worker forwards only WebSocket upgrade requests here.
  connect(request) {
    const s = this.session(request);
    if (s instanceof Response) return s;
    // F4-AC10: the busy flag this party knows (kept in storage across hibernation, review-F4 L5) refuses the socket
    // even when the Worker's own flag says not busy; any socket still open closes 4029.
    if (this.usage.busyNow()) {
      this.closeAll(CLOSE.busy, 'busy');
      return json(503, { error: 'busy' }, { 'Retry-After': String(secondsToMidnight(Date.now())) });
    }
    // At most 4 open sockets per seat (review-F3 decision 4): the new one replaces that seat's oldest, closed 4002.
    // Replacing comes first, so a seat at its own limit never meets the party cap.
    // Sockets opened in the same millisecond keep the runtime's order (sort is stable).
    const opened = (ws) => ws.deserializeAttachment().opened;
    const mine = this.ctx
      .getWebSockets(seatTag(s.seat))
      .filter(isOpen)
      .sort((a, b) => opened(a) - opened(b));
    for (const ws of mine.slice(0, Math.max(0, mine.length - CAPS.socketsPerSeat + 1))) {
      this.close(ws, CLOSE.replaced, 'replaced');
    }
    const open = this.ctx.getWebSockets().filter(isOpen).length;
    if (open >= CAPS.connections) return error(429, 'full');
    // Table (H2-AC8): the Access token's exp from the Worker; a socket is never opened past it, and closes 4001 then.
    if (this.table && !(s.exp > Date.now())) return error(401, 'signed_out');
    // Opening a party is not use (it does not move lastActive), but it makes sure the idle job is scheduled, also for
    // a party made before H6 that has had no op since.
    this.scheduleIdle(Number(s.meta.lastActive));
    const [client, server] = Object.values(new WebSocketPair());
    const tags = this.table ? [s.role, seatTag(s.seat)] : [s.role, `${s.role}:${s.epoch}`, seatTag(s.seat)];
    this.ctx.acceptWebSocket(server, tags);
    const att = {
      role: s.role,
      seat: s.seat,
      epoch: s.epoch,
      opened: Date.now(),
      tokens: CAPS.messageBurst,
      at: Date.now(),
      rated: [],
      big: [],
    };
    if (this.table) att.exp = s.exp;
    server.serializeAttachment(att);
    if (this.table) this.ctx.waitUntil(this.wake(s.exp));
    server.send(JSON.stringify(this.snapshot(s.meta, s.seat, s.role)));
    return new Response(null, { status: 101, webSocket: client });
  }

  snapshot(meta, seat, role) {
    const crawlers = this.crawlers();
    const logs = {};
    for (const c of crawlers) logs[c.rec.id] = [];
    for (const r of this.sql.exec('SELECT cid, entry FROM logs ORDER BY rowid')) {
      logs[r.cid].push(JSON.parse(r.entry)); // a crawler's log rows go with it (persist)
    }
    const own = crawlers.find((c) => c.owner === seat);
    return {
      type: 'snapshot',
      version: meta.version,
      party: { id: meta.partyId, name: meta.name },
      crawlers: crawlers.map(this.table && role === 'gm' ? gmView : view),
      logs,
      you: { role, crawlerId: own ? own.rec.id : null }, // a GM's own crawler too (spec U8-AC4)
      caps: CAPS,
      fight: fightFor(role, this.fight()),
      // Spec GC: the game clock, the same for every role (no saved crawler states)
      clock: rules.DCCClock.viewOf(this.clock(crawlers)),
    };
  }

  // ---------------------------------------------------------------- WebSocket (Hibernation API)
  async webSocketMessage(ws, message) {
    this.usage.message();
    const R = await loadRules();
    // F4-AC10: while the site is busy every open socket closes 4029. The flag is the one last known (refreshed in the
    // background every 60 s, and with every flush), so no await comes between messages and their order holds.
    if (this.usage.busyNow()) return this.closeAll(CLOSE.busy, 'busy');
    try {
      this.onMessage(ws, message, R);
    } finally {
      this.usage.settle();
    }
  }

  webSocketClose(ws) {
    this.close(ws, 1000, 'closed');
  }

  webSocketError(ws) {
    this.close(ws, 1011, 'error');
  }

  // The usage meter's counts not yet sent ride in every open socket's attachment, so they outlive hibernation
  // without a storage write; the newest copy wins.
  saveUsage(u) {
    const usage = { ...u, at: Date.now() };
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const att = ws.deserializeAttachment();
        if (att) ws.serializeAttachment({ ...att, usage });
      } catch {}
    }
  }

  loadUsage() {
    let best = null;
    for (const ws of this.ctx.getWebSockets()) {
      try {
        const u = ws.deserializeAttachment()?.usage;
        if (u && (!best || u.at > best.at)) best = u;
      } catch {}
    }
    return best;
  }

  /** The busy flag into the meta row `busy`, only while the party exists (a deleted party keeps no storage). */
  saveBusy(b) {
    try {
      if (this.meta()) this.setMeta('busy', JSON.stringify({ value: b.value, at: b.at }));
    } catch {}
  }

  loadBusy() {
    try {
      const row = this.sql.exec("SELECT v FROM meta WHERE k = 'busy'").toArray()[0];
      return row ? JSON.parse(row.v) : null;
    } catch {
      return null; // no meta table: never created, or deleted
    }
  }

  closeAll(code, reason) {
    for (const ws of this.ctx.getWebSockets()) this.close(ws, code, reason);
  }

  close(ws, code, reason) {
    try {
      ws.close(code, reason);
    } catch {}
  }

  send(ws, frame) {
    try {
      ws.send(JSON.stringify(frame));
    } catch {}
  }

  broadcast(frame) {
    const text = JSON.stringify(frame);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {}
    }
  }

  /** One frame, handled synchronously from reading state to writing it. */
  onMessage(ws, message, R) {
    const meta = this.meta();
    if (!meta) return this.close(ws, CLOSE.deleted, 'party deleted');
    const att = ws.deserializeAttachment();
    const now = Date.now();
    if (this.table) {
      // A removed member, or a token past its exp, is signed out (H2-AC5, AC8).
      if (!this.members(meta).has(att.seat) || !(att.exp > now)) return this.close(ws, CLOSE.signedOut, 'signed out');
    } else {
      const row = this.seat(att.seat);
      if (!row || row.role !== att.role || roleEpoch(meta, att.role) !== att.epoch) {
        return this.close(ws, CLOSE.signedOut, 'signed out');
      }
    }

    // 5 messages a second per connection with a burst of 20 (token bucket, review-F4 decision 2); three refusals
    // within 60 s close 1008.
    att.tokens = Math.min(CAPS.messageBurst, att.tokens + ((now - att.at) * CAPS.messagesPerSecond) / 1000);
    att.at = now;
    if (att.tokens < 1) {
      att.rated = [...att.rated.filter((t) => now - t < MINUTE), now];
      ws.serializeAttachment(att);
      this.send(ws, { type: 'rejected', opId: opIdOf(message), code: 'rate' });
      if (att.rated.length >= 3) this.close(ws, CLOSE.rate, 'rate');
      return;
    }
    att.tokens -= 1;

    // 128 KiB, checked before parsing; a second oversized frame within 60 s closes 1009.
    const parsed = parseClientMessage(message);
    if (!parsed.ok && parsed.code === 'too_big') {
      att.big = att.big.filter((t) => now - t < MINUTE);
      const again = att.big.length > 0;
      att.big.push(now);
      ws.serializeAttachment(att);
      if (again) return this.close(ws, CLOSE.tooBig, 'too big');
      return this.send(ws, { type: 'rejected', opId: null, code: 'too_big' });
    }
    ws.serializeAttachment(att);
    if (!parsed.ok) return this.send(ws, { type: 'rejected', opId: opIdOf(message), code: 'invalid' });
    if (parsed.value.type === 'resync') return this.send(ws, this.snapshot(meta, att.seat, att.role));
    return this.applyClientOp(ws, att, meta, parsed.value.op, R, now);
  }

  applyClientOp(ws, att, meta, op, R, now) {
    const reject = (code) => this.send(ws, { type: 'rejected', opId: op.opId, code });
    // A repeated opId from the same seat gets the stored outcome, never a second application (F3-AC8).
    const key = `${att.seat}:${op.opId}`;
    const prior = this.sql.exec('SELECT version, outcome FROM ops WHERE key = ?', key).toArray()[0];
    if (prior) {
      const { result } = JSON.parse(prior.outcome);
      return this.send(ws, { type: 'ack', opId: op.opId, version: prior.version, result, dup: true });
    }

    // At most CAPS.opsPerDay applied ops per party per UTC day (review-F4 decision 2): then `rate` until 00:00 UTC
    const applied = opsToday(meta, now);
    if (applied >= CAPS.opsPerDay) return reject('rate');

    // Authorised on the crawlers alone, before any log, undo step or fight is read (review-M2 M2).
    const crawlers = this.crawlers();
    const own = crawlers.find((c) => c.owner === att.seat);
    const label = att.role === 'gm' ? 'GM' : own ? own.rec.identity.name : 'Player';
    const actor = { role: att.role, seat: att.seat, label };
    if (op.type === 'assign') op.email = op.email.trim().toLowerCase();
    const members = this.table ? this.members(meta) : null;
    const allowed = authorize(actor, op, {
      crawlers,
      app: this.table ? 'table' : 'demo',
      members: members ? new Set(members.keys()) : undefined,
    });
    if (!allowed.ok) return reject(allowed.code);
    const state = this.loadState(meta, op, crawlers);
    let out;
    try {
      out =
        op.type === 'assign' ? this.assign(state, op) : R.DCCActions.applyOp(state, op, { rng, now: () => now, actor });
    } catch (e) {
      return reject(REJECTED.has(Object(e).message) ? e.message : 'invalid');
    }
    // H2-AC6: a player's import (one code, owning none) becomes that player's own crawler; so does a GM's import
    // with `own` (spec U8-AC3; authorize() held it to the same rule).
    const ownImport = op.type === 'import' && (att.role === 'player' || op.own === true);
    const mine = ownImport ? new Set(out.result.ids || []) : null;
    if (mine) {
      out.state.crawlers = out.state.crawlers.map((c) => (mine.has(c.rec.id) ? { ...c, owner: att.seat } : c));
    }
    // The seats whose own crawler changed hands get their new `you` in the event (broadcastEvent).
    const moved = [];
    if (mine) moved.push(att.seat);
    if (op.type === 'assign') moved.push(state.crawlers.find((c) => c.rec.id === op.cid).owner, op.email);

    const next = out.state;
    const fightChanged = next.fight !== state.fight;
    const clockChanged = next.clock !== state.clock;
    const fightText = fightChanged && next.fight ? fitFight(next.fight) : null;
    if (fightChanged && next.fight && fightText === null) return reject('cap');
    this.ctx.storage.transactionSync(() => {
      if (fightChanged) {
        if (fightText) this.setMeta('fight', fightText);
        else this.sql.exec("DELETE FROM meta WHERE k = 'fight'");
      }
      if (clockChanged) this.setMeta('clock', JSON.stringify(next.clock));
      this.persist(state, next, now);
      this.setMeta('opsToday', `${dayOf(now)}|${applied + 1}`);
      this.sql.exec(
        'INSERT INTO ops (key, version, outcome, t) VALUES (?, ?, ?, ?)',
        key,
        next.version,
        JSON.stringify({ result: out.result }),
        now,
      );
      // The last 1,000 outcomes: rows are only ever added at the top, so rowids stay contiguous.
      this.sql.exec('DELETE FROM ops WHERE rowid <= (SELECT MAX(rowid) FROM ops) - ?', CAPS.opIds);
    });

    this.send(ws, { type: 'ack', opId: op.opId, version: next.version, result: out.result });
    const before = new Set(state.crawlers);
    const ids = new Set(next.crawlers.map((c) => c.rec.id));
    const event = {
      type: 'event',
      version: next.version,
      by: label,
      removed: state.crawlers.filter((c) => !ids.has(c.rec.id)).map((c) => c.rec.id),
      log: out.log,
    };
    if (out.result.dropped) event.dropped = out.result.dropped;
    if (next.name !== state.name) event.party = { id: meta.partyId, name: next.name };
    // Spec GC: an event carries the clock only when the op changed it
    if (clockChanged) event.clock = R.DCCClock.viewOf(next.clock);
    this.broadcastEvent(
      event,
      next.crawlers.filter((c) => !before.has(c)),
      moved,
      fightChanged ? next.fight : undefined,
    );
    this.markMirror(now);
  }

  /** Op `assign` (H2-AC6, table only; authorize() has checked the GM, the member and the crawler): one version step. */
  assign(state, op) {
    const i = state.crawlers.findIndex((c) => c.rec.id === op.cid);
    const c = state.crawlers[i];
    if (op.base !== c.ver) throw new Error('stale');
    const version = state.version + 1;
    const crawlers = state.crawlers.slice();
    crawlers[i] = { rec: c.rec, ver: version, owner: op.email };
    return { state: { ...state, version, crawlers }, changed: [c.rec.id], log: [], result: {} };
  }

  /**
   * The party state in DCCActions' shape. Logs and undo steps are loaded only for the crawlers the op can change (the
   * reducer touches no other): the one it names, an import's replaced crawler, itemGive's receiver, levelUp's
   * crawlers, and for an undo of a gift the other crawler of that step (spec K1-AC5); mobDamage reads op.cid's damage
   * entry. seq/id bookkeeping is kept beside the entries so persist() writes only what changed.
   * A fight op may change every crawler (combat on and off, Clean Up) without reading its undo steps or any other
   * crawler's log, so its undo steps and every other crawler's log are empty and not loaded (this.partial): persist()
   * only adds to those, then trims the table to the newest CAPS.log / CAPS.undo rows (review-M2 M2). The fight row is
   * read for fight ops only; other ops carry no fight (the reducer leaves it as it is, review-M2 L2).
   */
  loadState(meta, op, crawlers) {
    const logs = Object.create(null);
    const undo = Object.create(null);
    this.seqs = new Map();
    this.partial = new Set();
    const fightOp = FIGHT_OPS.has(op.type);
    let undoAct = false;
    // floorSet (spec H8) changes every crawler, so it loads every crawler's log and undo; so does clockMove (spec GC:
    // a 2-hour mark levels every crawler, and rests end)
    const every = op.type === 'floorSet' || op.type === 'clockMove' ? crawlers.map((c) => c.rec.id) : [];
    // act (spec W2-B) may heal, restore or debuff the crawlers it targets, and reads the fight for its mob targets
    const acted = op.type === 'act' ? op.targets.filter((t) => t.kind === 'crawler').map((t) => t.id) : [];
    const cids = [op.cid, op.replace, op.to].concat(Array.isArray(op.cids) ? op.cids : [], every, acted);
    for (let k = 0; k < cids.length; k++) {
      const cid = cids[k];
      if (cid in logs || !crawlers.some((c) => c.rec.id === cid)) continue;
      logs[cid] = this.sql
        .exec('SELECT entry FROM logs WHERE cid = ? ORDER BY rowid', cid)
        .toArray()
        .map((r) => JSON.parse(r.entry));
      if (fightOp) {
        undo[cid] = [];
        this.partial.add(`undo:${cid}`);
        continue;
      }
      undo[cid] = this.sql
        .exec('SELECT seq, label, "by", rec FROM undo WHERE cid = ? ORDER BY seq', cid)
        .toArray()
        .map((r) => {
          const step = stepOf(JSON.parse(r.rec), r.label, r.by);
          this.seqs.set(step, r.seq);
          return step;
        });
      const top = undo[cid][undo[cid].length - 1];
      if (op.type === 'undo' && top && top.pair) cids.push(top.pair.cid);
      // W2-E: undoing an act also puts back the fight and the other crawlers it changed
      if (op.type === 'undo' && top && top.act && k === 0) {
        undoAct = true;
        top.act.others.forEach((o) => cids.push(o.cid));
      }
    }
    if (fightOp) {
      for (const c of crawlers) {
        const cid = c.rec.id;
        if (!logs[cid]) {
          logs[cid] = [];
          this.partial.add(`logs:${cid}`);
        }
        if (!undo[cid]) {
          undo[cid] = [];
          this.partial.add(`undo:${cid}`);
        }
      }
    }
    const fight = fightOp || op.type === 'act' || undoAct ? this.fight() : undefined;
    // Spec GC: every op reads the clock (it is small); a fight op moves it each round, a rest starts on it
    return { version: meta.version, name: meta.name, crawlers, logs, undo, fight, clock: this.clock(crawlers) };
  }

  /** Write the difference between two states (entries the reducer kept are the same objects). */
  persist(state, next, now) {
    const ids = new Set(next.crawlers.map((c) => c.rec.id));
    for (const c of state.crawlers) {
      if (ids.has(c.rec.id)) continue;
      for (const t of ['crawlers WHERE id', 'logs WHERE cid', 'undo WHERE cid']) {
        this.sql.exec(`DELETE FROM ${t} = ?`, c.rec.id);
      }
      this.sql.exec("UPDATE seats SET crawler = '' WHERE crawler = ?", c.rec.id);
    }
    const before = new Map(state.crawlers.map((c) => [c.rec.id, c]));
    for (const c of next.crawlers) {
      const old = before.get(c.rec.id);
      if (old === c) continue;
      this.sql.exec(
        'INSERT INTO crawlers (id, ord, ver, owner, rec) VALUES (?, (SELECT COALESCE(MAX(ord), -1) + 1 FROM crawlers), ?, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET ver = excluded.ver, owner = excluded.owner, rec = excluded.rec',
        c.rec.id,
        c.ver,
        c.owner,
        JSON.stringify(c.rec),
      );
      if (old && old.owner !== c.owner) {
        this.sql.exec("UPDATE seats SET crawler = '' WHERE seat = ?", old.owner);
        this.sql.exec('UPDATE seats SET crawler = ? WHERE seat = ?', c.rec.id, c.owner);
      } else if (!old && c.owner) {
        this.sql.exec('UPDATE seats SET crawler = ? WHERE seat = ?', c.rec.id, c.owner);
      }
    }
    // The reducer keeps logs and undo only for crawlers it keeps (remove deletes both keys).
    for (const cid of Object.keys(next.logs)) this.persistLog(cid, state.logs[cid] || [], next.logs[cid]);
    for (const cid of Object.keys(next.undo)) this.persistUndo(cid, state.undo[cid] || [], next.undo[cid]);
    this.setMeta('version', next.version);
    if (next.name !== state.name) this.setMeta('name', next.name);
    this.active(now);
  }

  persistLog(cid, before, after) {
    if (this.partial.has(`logs:${cid}`)) return this.appendOnly('logs', cid, after);
    const kept = new Set(after.map((e) => e.id));
    for (const e of before) if (!kept.has(e.id)) this.sql.exec('DELETE FROM logs WHERE cid = ? AND id = ?', cid, e.id);
    const same = new Set(before);
    const had = new Set(before.map((e) => e.id));
    for (const e of after) {
      if (same.has(e)) continue;
      if (this.table && !had.has(e.id)) this.queueMirror(e);
      this.insertLog(cid, e);
    }
  }

  /** A new log entry for the D1 mirror's roll_log (table); at most MIRROR.queue wait, the oldest dropped. */
  queueMirror(entry) {
    this.sql.exec(MIRROR_TABLE);
    this.sql.exec('INSERT INTO mirror (entry) VALUES (?)', JSON.stringify(entry));
    this.sql.exec('DELETE FROM mirror WHERE seq <= (SELECT MAX(seq) FROM mirror) - ?', MIRROR.queue);
  }

  persistUndo(cid, before, after) {
    if (this.partial.has(`undo:${cid}`)) return this.appendOnly('undo', cid, after);
    const kept = new Set(after);
    for (const step of before) {
      if (!kept.has(step)) this.sql.exec('DELETE FROM undo WHERE cid = ? AND seq = ?', cid, this.seqs.get(step));
    }
    const same = new Set(before);
    for (const step of after) if (!same.has(step)) this.insertUndo(cid, step);
  }

  /**
   * Rows added to a crawler's log or undo steps that were not loaded (loadState, this.partial): the reducer started
   * from none, so every entry is new. Then one statement keeps only the newest CAPS.log or CAPS.undo rows.
   */
  appendOnly(table, cid, after) {
    if (after.length === 0) return;
    if (table === 'logs') {
      for (const e of after) {
        if (this.table) this.queueMirror(e);
        this.insertLog(cid, e);
      }
      this.sql.exec(
        'DELETE FROM logs WHERE cid = ? AND rowid NOT IN (SELECT rowid FROM logs WHERE cid = ? ORDER BY rowid DESC LIMIT ?)',
        cid,
        cid,
        CAPS.log,
      );
    } else {
      for (const step of after) this.insertUndo(cid, step);
      this.sql.exec(
        'DELETE FROM undo WHERE cid = ? AND seq <= (SELECT MAX(seq) FROM undo WHERE cid = ?) - ?',
        cid,
        cid,
        CAPS.undo,
      );
    }
  }

  insertLog(cid, e) {
    this.sql.exec(
      'INSERT INTO logs (id, cid, t, entry) VALUES (?, ?, ?, ?) ON CONFLICT(cid, id) DO UPDATE SET t = excluded.t, entry = excluded.entry',
      e.id,
      cid,
      e.t,
      JSON.stringify(e),
    );
  }

  insertUndo(cid, step) {
    this.sql.exec(
      'INSERT INTO undo (cid, seq, label, "by", rec) VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM undo WHERE cid = ?), ?, ?, ?)',
      cid,
      cid,
      step.label,
      step.by,
      JSON.stringify(stepRow(step)),
    );
  }
}
