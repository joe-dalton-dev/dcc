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
/* global WebSocketPair, WebSocketRequestResponsePair */
import { FIGHT_OPS, authorize } from './authz.js';
import { MAX_MESSAGE_BYTES, parseClientMessage } from '../schema.js';
import { hashSecret, newSecret, safeEqual } from '../tokens.js';
import { createPartyMeter, secondsToMidnight } from '../usage.js';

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
const DEFAULT_NAME = 'New party';
const HOUR = 3600 * 1000;
const MINUTE = 60 * 1000;
const OP_ID = /^[A-Za-z0-9_-]{8,40}$/;
// Failed link exchanges are kept for an hour, at most this many rows per party (oldest dropped first): 20 per client
// for 100 clients. The count is per client (review-F3 decision 1), so a full table only loosens old clients' counts.
const FAIL_ROWS = 2000;
const REJECTED = new Set([
  'stale',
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
const isOpen = (ws) => ws.readyState === WebSocket.OPEN;
const seatTag = (seat) => `seat:${seat}`;
const view = (c) => ({ rec: c.rec, ver: c.ver, claimed: c.owner !== '' });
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
// server-dice mark), a wrapper tagged STEP_TAG. A record never has a `k` field (DCCPlay.sanitize builds a fixed set
// of keys), so the tag can't be mistaken for one.
const STEP_TAG = 'undo-step/2';
function stepRow(step) {
  if (!step.pair && !step.dice) return step.rec;
  const row = { k: STEP_TAG, rec: step.rec };
  if (step.pair) row.pair = step.pair;
  if (step.dice) row.dice = true;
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
  } else if (Object.keys(saved).sort().join() === 'pair,rec') step.rec = saved.rec;
  return step;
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
    });
    // 'ping' is answered without waking the object (spec F "Message protocol").
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // ---------------------------------------------------------------- storage helpers
  /**
   * The meta rows as an object, or null when the party does not exist (never created, or deleted). The fight row is
   * left out: it can be large, and only fight ops and snapshots read it (fight(), review-M2 L2).
   */
  meta() {
    const table = this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").toArray();
    if (table.length === 0) return null;
    const out = {};
    for (const { k, v } of this.sql.exec("SELECT k, v FROM meta WHERE k != 'fight'")) out[k] = v;
    return out.partyId ? out : null;
  }
  /** The party's fight from the meta row `fight` (absent: no fight). */
  fight() {
    const row = this.sql.exec("SELECT v FROM meta WHERE k = 'fight'").toArray()[0];
    return row ? JSON.parse(row.v) : null;
  }
  setMeta(k, v) {
    this.sql.exec('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
  }
  seat(seat) {
    return this.sql.exec('SELECT seat, role, epoch FROM seats WHERE seat = ?', seat).toArray()[0] || null;
  }
  crawlers() {
    return this.sql
      .exec('SELECT id, ver, owner, rec FROM crawlers ORDER BY ord')
      .toArray()
      .map((r) => ({ rec: JSON.parse(r.rec), ver: r.ver, owner: r.owner }));
  }

  /** The checked identity from the Worker, still current: { role, seat, epoch, meta } or a Response. */
  session(request) {
    const meta = this.meta();
    if (!meta) return error(404, 'not_found');
    const role = request.headers.get('X-DCC-Role');
    const seat = request.headers.get('X-DCC-Seat');
    const epoch = Number(request.headers.get('X-DCC-Epoch'));
    const row = this.seat(seat);
    const current = row && row.role === role && row.epoch === epoch && roleEpoch(meta, role) === epoch;
    return current ? { role, seat, epoch, meta } : error(401, 'signed_out');
  }

  // ---------------------------------------------------------------- HTTP (from the Worker only)
  async fetch(request) {
    try {
      return await this.route(request);
    } finally {
      this.usage.settle();
    }
  }

  // The usage meter's alarm: counts itself and sends what is still counted (F4-AC9). Touches no party storage.
  async alarm() {
    await this.usage.alarm();
  }

  async route(request) {
    const action = new URL(request.url).pathname.slice(1);
    const R = await loadRules();
    switch (action) {
      case 'create':
        return this.create(R);
      case 'session':
        return this.exchange(request);
      case 'me':
        return this.me(request);
      case 'links/gm':
      case 'links/invite':
        return this.resetLink(request, action.slice(6));
      case 'delete':
        return this.remove(request);
      case 'busy':
        // The Worker refused a socket because the site is busy (F4-AC10): every open socket closes 4029 too. No HTTP
        // route produces this action.
        this.closeAll(CLOSE.busy, 'busy');
        return json(204, null);
      case 'admin-delete':
        return this.meta() ? this.destroy() : error(404, 'not_found');
      case 'ws':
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
    const seat = newSecret();
    const records = R.DCCSamples.codes().map((code, i) =>
      R.DCCPlay.fromCode(code, { now, id: `c${now.toString(36)}s${i}` }),
    );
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
    return json(201, { partyId, gmSecret, inviteSecret }, { 'X-DCC-Session': `gm.${seat}.1` });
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
    this.setMeta('lastActive', now);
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
      this.setMeta('lastActive', Date.now());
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

  // DELETE /api/parties/<id> (F3-AC15): every socket closed 4004, all storage deleted.
  async remove(request) {
    const s = this.session(request);
    if (s instanceof Response) return s;
    if (s.role !== 'gm') return error(403, 'forbidden');
    return this.destroy();
  }

  async destroy() {
    for (const ws of this.ctx.getWebSockets()) this.close(ws, CLOSE.deleted, 'party deleted');
    await this.ctx.storage.deleteAll();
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
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [s.role, `${s.role}:${s.epoch}`, seatTag(s.seat)]);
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
    server.serializeAttachment(att);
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
      crawlers: crawlers.map(view),
      logs,
      you: { role, crawlerId: role === 'player' && own ? own.rec.id : null },
      caps: CAPS,
      fight: fightFor(role, this.fight()),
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
    const row = this.seat(att.seat);
    if (!row || row.role !== att.role || roleEpoch(meta, att.role) !== att.epoch) {
      return this.close(ws, CLOSE.signedOut, 'signed out');
    }
    const now = Date.now();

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
    const allowed = authorize(actor, op, { crawlers });
    if (!allowed.ok) return reject(allowed.code);
    const state = this.loadState(meta, op, crawlers);
    let out;
    try {
      out = R.DCCActions.applyOp(state, op, { rng, now: () => now, actor });
    } catch (e) {
      return reject(REJECTED.has(Object(e).message) ? e.message : 'invalid');
    }

    const next = out.state;
    const fightChanged = next.fight !== state.fight;
    const fightText = fightChanged && next.fight ? fitFight(next.fight) : null;
    if (fightChanged && next.fight && fightText === null) return reject('cap');
    this.ctx.storage.transactionSync(() => {
      if (fightChanged) {
        if (fightText) this.setMeta('fight', fightText);
        else this.sql.exec("DELETE FROM meta WHERE k = 'fight'");
      }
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
      crawlers: next.crawlers.filter((c) => !before.has(c)).map(view),
      removed: state.crawlers.filter((c) => !ids.has(c.rec.id)).map((c) => c.rec.id),
      log: out.log,
    };
    if (out.result.dropped) event.dropped = out.result.dropped;
    if (next.name !== state.name) event.party = { id: meta.partyId, name: next.name };
    if (!fightChanged) return this.broadcast(event);
    // The fight changed: each role gets its own view of it (sockets are tagged with their role on connect).
    for (const role of ['gm', 'player']) {
      const text = JSON.stringify({ ...event, fight: fightFor(role, next.fight) });
      for (const s of this.ctx.getWebSockets(role)) {
        try {
          s.send(text);
        } catch {}
      }
    }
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
    const cids = [op.cid, op.replace, op.to].concat(Array.isArray(op.cids) ? op.cids : []);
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
    return { version: meta.version, name: meta.name, crawlers, logs, undo, fight: fightOp ? this.fight() : undefined };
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
      }
    }
    // The reducer keeps logs and undo only for crawlers it keeps (remove deletes both keys).
    for (const cid of Object.keys(next.logs)) this.persistLog(cid, state.logs[cid] || [], next.logs[cid]);
    for (const cid of Object.keys(next.undo)) this.persistUndo(cid, state.undo[cid] || [], next.undo[cid]);
    this.setMeta('version', next.version);
    if (next.name !== state.name) this.setMeta('name', next.name);
    this.setMeta('lastActive', now);
  }

  persistLog(cid, before, after) {
    if (this.partial.has(`logs:${cid}`)) return this.appendOnly('logs', cid, after);
    const kept = new Set(after.map((e) => e.id));
    for (const e of before) if (!kept.has(e.id)) this.sql.exec('DELETE FROM logs WHERE cid = ? AND id = ?', cid, e.id);
    const same = new Set(before);
    for (const e of after) if (!same.has(e)) this.insertLog(cid, e);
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
      for (const e of after) this.insertLog(cid, e);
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
