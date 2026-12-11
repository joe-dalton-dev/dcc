// The usage cap (spec F4-AC9, AC10): the demo stays inside the Workers Free daily limits by counting what it uses and
// turning "busy" before a limit is reached.
//
// The Usage Durable Object (spec F "Interfaces"; one instance, named `usage`) keeps one row per metric per UTC day
// and the party creations per hashed client address. It is reached only from this Worker and its Party objects,
// through fetch() on internal paths (no public route reaches it):
//   POST /add     body { workerRequests?, doRequests?, rowsRead?, rowsWritten? } (non-negative integers): adds them
//                 to today's rows; answers { busy }.
//   GET  /busy    answers { busy, day, counts }.
//   POST /limit   a Durable Object call failed with a daily-limit error: busy until the end of this UTC day.
//   POST /create  body { key } (SHA-256 hex of the client's address): answers { ok } and records the creation when
//                 the key has made fewer than CREATE_LIMIT parties in the last hour.
// Busy: any metric of today >= BUSY_SHARE x its limit in USAGE_LIMITS, or a daily-limit error today. Both are vars
// (spec F4 lead decisions: 0.8 of the Free limits in production; staging can test with low limits). A var that is
// missing or unreadable falls back to the Free plan's limits and 0.8, so a bad config never switches the cap off.
//
// createMeter() is the isolate's side: it counts this isolate's requests (and its calls to Durable Objects) and
// flushes them to Usage every FLUSH_EVERY requests or FLUSH_MS, through ctx.waitUntil; it caches the busy flag for
// BUSY_TTL_MS. createPartyMeter() is a Party object's side: it counts WebSocket messages (FREE_MESSAGES_PER_REQUEST to
// one Durable Object request, as Cloudflare bills them) and SQLite rows read and written, flushed at most every
// FLUSH_MS. Counting is best effort: a failed flush is dropped, never retried, and never fails a request.

export const METRICS = ['workerRequests', 'doRequests', 'rowsRead', 'rowsWritten'];
export const FREE_LIMITS = Object.freeze({
  workerRequests: 100000,
  doRequests: 100000,
  rowsRead: 5000000,
  rowsWritten: 100000,
});
export const DEFAULT_SHARE = 0.8;
export const CREATE_LIMIT = 10; // parties per hashed address per hour (F4-AC9)
export const FLUSH_EVERY = 50;
export const FLUSH_MS = 30 * 1000;
export const BUSY_TTL_MS = 60 * 1000;
export const FREE_MESSAGES_PER_REQUEST = 20;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const KEEP_DAYS = 35;
const USAGE_NAME = 'usage';
// The runtime's error when a Free plan daily limit is used up (Durable Objects, SQLite rows, requests).
const DAILY_LIMIT = /free tier|daily limit/i;

/** The UTC day of a time in ms, e.g. '2026-12-11'. */
export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Whole seconds from `ms` to the next 00:00 UTC (at least 1): the busy answers' Retry-After. */
export function secondsToMidnight(ms) {
  return Math.max(1, Math.ceil((Math.floor(ms / DAY) * DAY + DAY - ms) / 1000));
}

/** USAGE_LIMITS and BUSY_SHARE read from env; anything missing or out of range falls back to the Free plan. */
export function readLimits(env) {
  let raw = {};
  try {
    raw = Object(JSON.parse(env.USAGE_LIMITS));
  } catch {} // missing or unreadable: the Free limits
  const limits = {};
  for (const m of METRICS) {
    const n = Number(raw[m]); // NaN (missing) and anything <= 0 fail the test below
    limits[m] = n > 0 ? n : FREE_LIMITS[m];
  }
  const s = Number(env.BUSY_SHARE);
  return { limits, share: s > 0 ? Math.min(s, 1) : DEFAULT_SHARE };
}

/** Whether a Durable Object call failed because a Free plan daily limit is used up. */
export const isDailyLimitError = (e) => DAILY_LIMIT.test(String(e && e.message));

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const errorResponse = (status, code, headers) => json({ error: code }, status, headers);

const TABLES = [
  'CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, metric TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, metric))',
  'CREATE TABLE IF NOT EXISTS creates (key TEXT NOT NULL, t INTEGER NOT NULL)',
];

export class Usage {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    for (const t of TABLES) this.sql.exec(t);
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    const now = Date.now();
    // Internal paths only (this Worker and its Party objects call them, always with a JSON body on POST)
    if (path === '/busy') return json(this.status(now));
    const body = Object(await request.json());
    if (path === '/limit') {
      this.bump(dayOf(now), 'limitHit', 1);
      return json({ busy: true });
    }
    if (path === '/create') return json({ ok: this.create(String(body.key), now) });
    return json({ busy: this.add(body, now) }); // '/add'
  }

  bump(day, metric, n) {
    this.sql.exec(
      'INSERT INTO usage (day, metric, n) VALUES (?, ?, ?) ON CONFLICT(day, metric) DO UPDATE SET n = n + excluded.n',
      day,
      metric,
      n,
    );
  }

  /** Add counts to today's rows (one row per metric per UTC day); old days are dropped. Returns busy. */
  add(body, now) {
    const day = dayOf(now);
    this.ctx.storage.transactionSync(() => {
      for (const m of METRICS) {
        const n = Number(body[m]);
        if (Number.isInteger(n) && n > 0) this.bump(day, m, n);
      }
      this.sql.exec('DELETE FROM usage WHERE day < ?', dayOf(now - KEEP_DAYS * DAY));
    });
    return this.status(now).busy;
  }

  status(now) {
    const day = dayOf(now);
    const counts = Object.fromEntries(METRICS.map((m) => [m, 0]));
    const rows = { limitHit: 0 };
    for (const r of this.sql.exec('SELECT metric, n FROM usage WHERE day = ?', day)) rows[r.metric] = r.n;
    for (const m of METRICS) counts[m] = rows[m] || counts[m];
    const { limits, share } = readLimits(this.env);
    const busy = rows.limitHit > 0 || METRICS.some((m) => counts[m] >= share * limits[m]);
    return { busy, day, counts };
  }

  /** At most CREATE_LIMIT party creations per key per hour (F4-AC9). */
  create(key, now) {
    this.sql.exec('DELETE FROM creates WHERE t <= ?', now - HOUR);
    const n = this.sql.exec('SELECT COUNT(*) AS n FROM creates WHERE key = ?', key).one().n;
    if (n >= CREATE_LIMIT) return false;
    this.sql.exec('INSERT INTO creates (key, t) VALUES (?, ?)', key, now);
    return true;
  }
}

/** The one Usage object's stub, or null when the Worker has no USAGE binding (the holding app, unit tests). */
function usageStub(env) {
  return env.USAGE ? env.USAGE.get(env.USAGE.idFromName(USAGE_NAME)) : null;
}

async function call(stub, path, body) {
  const init = body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) };
  const res = await stub.fetch(`https://usage${path}`, init);
  return res.json();
}

/** SHA-256 hex of the client's address, as the creation limit keeps it. */
export async function hashAddress(ip) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`dcc-create|${ip}`));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The isolate's meter. `now()` is injected for tests. Every method is a no-op (never busy, creation allowed) when
 * env has no USAGE binding.
 */
export function createMeter(opts) {
  const now = opts.now;
  const pending = Object.fromEntries(METRICS.map((m) => [m, 0]));
  let requests = 0;
  let last = now();
  let busy = { value: false, at: -Infinity, until: 0 };

  function remember(value, t) {
    busy = { value: !!value || busy.until > t, at: t, until: busy.until };
  }

  function flush(stub, t) {
    const body = { ...pending };
    for (const m of METRICS) pending[m] = 0;
    requests = 0;
    last = t;
    return call(stub, '/add', body).then(
      (r) => remember(r.busy, now()),
      () => {},
    );
  }

  const meter = {
    /** Count one request to this Worker; flush when due. */
    count(env, ctx) {
      const stub = usageStub(env);
      if (!stub) return;
      pending.workerRequests += 1;
      requests += 1;
      const t = now();
      if (requests >= FLUSH_EVERY || t - last >= FLUSH_MS) {
        pending.doRequests += 1; // the flush is itself a Durable Object request
        ctx.waitUntil(flush(stub, t));
      }
    },

    /** Whether the site is busy: cached for BUSY_TTL_MS, asked of Usage when older (fails open on error). */
    async isBusy(env) {
      const stub = usageStub(env);
      if (!stub) return false;
      const t = now();
      if (busy.until > t) return true;
      if (t - busy.at < BUSY_TTL_MS) return busy.value;
      pending.doRequests += 1;
      try {
        remember((await call(stub, '/busy')).busy, t);
      } catch {
        remember(false, t); // fails open: an unreachable Usage never closes the site
      }
      return busy.value;
    },

    /** A Durable Object call failed with a daily-limit error: busy until 00:00 UTC, and Usage is told. */
    limitHit(env, ctx) {
      const t = now();
      busy = { value: true, at: t, until: t + secondsToMidnight(t) * 1000 };
      ctx.waitUntil(call(usageStub(env), '/limit', {}).catch(() => {}));
    },

    /** Whether this client may create another party (10 per hashed address per hour). */
    async mayCreate(env, ip) {
      const stub = usageStub(env);
      if (!stub || !ip) return true;
      pending.doRequests += 1;
      try {
        return (await call(stub, '/create', { key: await hashAddress(ip) })).ok === true;
      } catch {
        return true;
      }
    },

    /** For a page request while busy: { page: '/busy.html', retry } (503 until 00:00 UTC); otherwise null. */
    async hold(env, api) {
      if (api || !(await meter.isBusy(env))) return null;
      return { page: '/busy.html', retry: String(secondsToMidnight(now())) };
    },

    /**
     * A call to a Party object, through the cap: while busy, creating a party or opening a socket answers 503
     * `busy` (and a refused socket also tells that party to close its open sockets with 4029); creating one answers
     * 429 `rate` after 10 from this address in the hour; a call that fails with a daily limit error answers 503
     * `busy` and makes the site busy until 00:00 UTC. Otherwise the object's own answer. `party(name, init)` calls
     * the party's object.
     */
    async callParty(env, ctx, request, action, party) {
      const busyAnswer = () => errorResponse(503, 'busy', { 'Retry-After': String(secondsToMidnight(now())) });
      if ((action === 'create' || action === 'ws') && (await meter.isBusy(env))) {
        if (action === 'ws') {
          pending.doRequests += 1;
          ctx.waitUntil(party('busy', { method: 'POST' }).catch(() => {}));
        }
        return busyAnswer();
      }
      if (action === 'create' && !(await meter.mayCreate(env, request.headers.get('CF-Connecting-IP')))) {
        return errorResponse(429, 'rate');
      }
      pending.doRequests += 1;
      try {
        return await party(action);
      } catch (e) {
        if (!isDailyLimitError(e)) throw e;
        meter.limitHit(env, ctx);
        return busyAnswer();
      }
    },
  };
  return meter;
}

/**
 * A Party object's meter: messages and SQLite rows, flushed at most every FLUSH_MS (an alarm sends what is left).
 * `track(cursor)` records a cursor of the object's own SQL; `settle()` adds the rows those cursors read and wrote.
 */
export function createPartyMeter(ctx, env, hooks) {
  const { onBusy, carrier } = hooks;
  // Counts not yet sent survive hibernation in `carrier` (the object's socket attachments: no storage is written)
  const kept = carrier.load();
  const pending = { messages: 0, rowsRead: 0, rowsWritten: 0 };
  let last = 0;
  if (kept) {
    for (const k of Object.keys(pending)) pending[k] = kept[k];
    last = kept.last;
  }
  const keep = () => carrier.save({ ...pending, last });
  let cursors = [];
  let refreshing = false;
  let busy = { value: false, at: -Infinity };
  const stub = () => usageStub(env);
  function setBusy(value) {
    busy = { value, at: Date.now() };
    if (value) onBusy();
  }

  function take() {
    const doRequests = Math.floor(pending.messages / FREE_MESSAGES_PER_REQUEST);
    const body = { doRequests, rowsRead: pending.rowsRead, rowsWritten: pending.rowsWritten };
    pending.messages -= doRequests * FREE_MESSAGES_PER_REQUEST;
    pending.rowsRead = 0;
    pending.rowsWritten = 0;
    return body;
  }

  const meter = {
    track(cursor) {
      cursors.push(cursor);
      return cursor;
    },
    message() {
      pending.messages += 1;
    },
    /** Add up the tracked cursors' rows; flush now when FLUSH_MS has passed, else make sure an alarm will. */
    settle() {
      for (const c of cursors) {
        pending.rowsRead += c.rowsRead || 0;
        pending.rowsWritten += c.rowsWritten || 0;
      }
      cursors = [];
      keep();
      const s = stub();
      if (!s || (pending.messages < FREE_MESSAGES_PER_REQUEST && !pending.rowsRead && !pending.rowsWritten)) return;
      const t = Date.now();
      if (t - last >= FLUSH_MS) ctx.waitUntil(meter.flush());
      else ctx.waitUntil(ctx.storage.getAlarm().then((a) => a || ctx.storage.setAlarm(last + FLUSH_MS)));
    },
    /** Send what is counted to Usage (the alarm handler and settle() call this). */
    async flush() {
      const s = stub();
      if (!s) return;
      last = Date.now();
      const body = take();
      keep();
      if (!body.doRequests && !body.rowsRead && !body.rowsWritten) return;
      body.doRequests += 1; // this call to Usage
      try {
        setBusy((await call(s, '/add', body)).busy === true);
      } catch {}
    },
    /**
     * The busy flag as last known, without waiting (so messages keep their arrival order). When it is older than
     * BUSY_TTL_MS a refresh starts in the background; a busy answer calls onBusy().
     */
    busyNow() {
      const s = stub();
      if (!s) return false;
      const t = Date.now();
      if (t - busy.at >= BUSY_TTL_MS && !refreshing) {
        refreshing = true;
        pending.messages += FREE_MESSAGES_PER_REQUEST; // this call to Usage, as one request
        ctx.waitUntil(
          call(s, '/busy')
            .then(
              (r) => setBusy(r.busy === true),
              (e) => setBusy(isDailyLimitError(e)),
            )
            .finally(() => {
              refreshing = false;
            }),
        );
      }
      return busy.value;
    },
  };
  return meter;
}
