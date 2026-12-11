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
//   POST /create  body { key } (clientKey(): an HMAC of the client's address or IPv6 /64, or '' when there is no
//                 address): answers { ok, code }. code 'busy' when CREATES_PER_DAY parties were made site-wide this UTC
//                 day, 'rate' when the key made CREATE_LIMIT in the last hour, else 'ok' and the creation is recorded.
// Busy: any metric of today >= BUSY_SHARE x its limit in USAGE_LIMITS, or a daily-limit error today. Both are vars
// (spec F4 lead decisions: 0.8 of the Free limits in production; staging can test with low limits). A var that is
// missing or unreadable falls back to the Free plan's limits and 0.8, so a bad config never switches the cap off.
// Usage counts the SQLite rows its own statements read and write (review-F4 M2): they are added to today's rows with
// the next /add (kept in memory until then, so a count not yet added when the object is evicted is lost).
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
export const CREATE_LIMIT = 10; // parties per address (IPv4) or /64 (IPv6) per hour (F4-AC9)
export const CREATES_PER_DAY = 300; // parties created site-wide per UTC day (review-F4 decision 2)
const CREATED = 'partiesCreated'; // the Usage row of today's creations (not a busy metric)
export const FLUSH_EVERY = 50;
export const FLUSH_MS = 30 * 1000;
export const BUSY_TTL_MS = 60 * 1000;
export const FREE_MESSAGES_PER_REQUEST = 20;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const KEEP_DAYS = 35;
const USAGE_NAME = 'usage';
// The runtime's error when a Free plan daily limit is used up (Durable Objects, SQLite rows, requests). The wording is
// not documented: the runbook says to confirm it on staging (review-F4 L4).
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

/**
 * The part of a client address the limits key on (review-F4 decision 4): an IPv4 address whole, an IPv6 address by
 * its /64 prefix (any IPv6 client holds a whole /64): its first four groups once `::` is expanded, without leading
 * zeros. Cloudflare's CF-Connecting-IP is one or the other.
 */
export function addressPrefix(ip) {
  const a = String(ip).trim().toLowerCase();
  if (!a.includes(':')) return a;
  const parts = a.split('::');
  const left = parts[0].split(':');
  const right = parts.slice(1).join(':').split(':').filter(Boolean);
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((h) => (parseInt(h, 16) || 0).toString(16))
    .join(':')}::/64`;
}

/**
 * The key the creation limit and the F3 per-client lockout count under: hex HMAC-SHA-256, keyed by SESSION_KEY (the
 * CryptoKey from importSessionKey), of the address prefix. '' when there is no address. No address is kept in clear,
 * and without the key a stored value can't be traced back to an address by trying them all (review-F4 L6).
 */
export async function clientKey(key, ip) {
  if (!ip) return '';
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`dcc-client|${addressPrefix(ip)}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const errorResponse = (status, code, headers) => json({ error: code }, status, headers);

const TABLES = [
  'CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, metric TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, metric))',
  'CREATE TABLE IF NOT EXISTS creates (key TEXT NOT NULL, t INTEGER NOT NULL)',
  // review-F4 decision 4: the per-key count and the hourly prune read only the rows they need
  'CREATE INDEX IF NOT EXISTS creates_key_t ON creates (key, t)',
  'CREATE INDEX IF NOT EXISTS creates_t ON creates (t)',
];

export class Usage {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    // Every statement's cursor is kept until the request ends, then its rows go into `own` (review-F4 M2)
    const sql = ctx.storage.sql;
    this.cursors = [];
    this.own = { rowsRead: 0, rowsWritten: 0 };
    this.sql = {
      exec: (...args) => {
        const c = sql.exec(...args);
        this.cursors.push(c);
        return c;
      },
    };
    for (const t of TABLES) this.sql.exec(t);
  }

  async fetch(request) {
    try {
      return await this.route(request);
    } finally {
      for (const c of this.cursors) {
        this.own.rowsRead += c.rowsRead || 0;
        this.own.rowsWritten += c.rowsWritten || 0;
      }
      this.cursors = [];
    }
  }

  async route(request) {
    const path = new URL(request.url).pathname;
    const now = Date.now();
    // Internal paths only (this Worker and its Party objects call them, always with a JSON body on POST)
    if (path === '/busy') return json(this.status(now));
    const body = Object(await request.json());
    if (path === '/limit') {
      this.bump(dayOf(now), 'limitHit', 1);
      return json({ busy: true });
    }
    if (path === '/create') {
      const code = this.create(String(body.key || ''), now);
      return json({ ok: code === 'ok', code });
    }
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
    // Usage's own rows so far go in with this call's counts (the rows of this call go in with the next one)
    const own = this.own;
    this.own = { rowsRead: 0, rowsWritten: 0 };
    this.ctx.storage.transactionSync(() => {
      for (const m of METRICS) {
        const n = Number(body[m]);
        const sum = (Number.isInteger(n) && n > 0 ? n : 0) + (own[m] || 0);
        if (sum > 0) this.bump(day, m, sum);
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

  /**
   * A party creation: 'busy' after CREATES_PER_DAY site-wide this UTC day (review-F4 decision 2), 'rate' after
   * CREATE_LIMIT from this key in the hour (F4-AC9; no per-key limit when the key is ''), else 'ok' and recorded.
   */
  create(key, now) {
    const day = dayOf(now);
    const today = this.sql.exec('SELECT n FROM usage WHERE day = ? AND metric = ?', day, CREATED).toArray()[0];
    if (today && today.n >= CREATES_PER_DAY) return 'busy';
    this.sql.exec('DELETE FROM creates WHERE t <= ?', now - HOUR);
    if (key) {
      const n = this.sql.exec('SELECT COUNT(*) AS n FROM creates WHERE key = ? AND t > ?', key, now - HOUR).one().n;
      if (n >= CREATE_LIMIT) return 'rate';
      this.sql.exec('INSERT INTO creates (key, t) VALUES (?, ?)', key, now);
    }
    this.bump(day, CREATED, 1);
    return 'ok';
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
  // A daily-limit error from a call to Usage: busy until 00:00 UTC, as for a Party call (review-F4 L4). Any other
  // error leaves the flag as it is (an unreachable Usage never closes the site).
  function failed(e, t) {
    if (!isDailyLimitError(e)) return false;
    console.log('usage: a Free plan daily limit error was seen; busy until 00:00 UTC');
    busy = { value: true, at: t, until: t + secondsToMidnight(t) * 1000 };
    return true;
  }

  function flush(stub, t) {
    const body = { ...pending };
    for (const m of METRICS) pending[m] = 0;
    requests = 0;
    last = t;
    return call(stub, '/add', body).then(
      (r) => remember(r.busy, now()),
      (e) => failed(e, now()),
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
      } catch (e) {
        // fails open on any other error: an unreachable Usage never closes the site
        if (!failed(e, t)) remember(false, t);
      }
      return busy.value;
    },

    /** A Durable Object call failed with a daily-limit error: busy until 00:00 UTC, and Usage is told. */
    limitHit(env, ctx) {
      const t = now();
      console.log('usage: a Free plan daily limit error was seen; busy until 00:00 UTC');
      busy = { value: true, at: t, until: t + secondsToMidnight(t) * 1000 };
      ctx.waitUntil(call(usageStub(env), '/limit', {}).catch(() => {}));
    },

    /**
     * Whether a party may be created: 'ok', 'rate' (10 from this key in the hour) or 'busy' (CREATES_PER_DAY
     * site-wide today, or a daily-limit error). `key` is clientKey() of the caller's address.
     */
    async mayCreate(env, key) {
      pending.doRequests += 1;
      try {
        const r = await call(usageStub(env), '/create', { key });
        return r.code === 'busy' || r.code === 'rate' ? r.code : 'ok';
      } catch (e) {
        return failed(e, now()) ? 'busy' : 'ok';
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
     * 429 `rate` after 10 from this address in the hour, and 503 `busy` after CREATES_PER_DAY site-wide in the UTC
     * day; a call that fails with a daily limit error answers 503 `busy` and makes the site busy until 00:00 UTC.
     * Otherwise the object's own answer. `party(name, init)` calls the party's object; `client` is clientKey() of
     * the caller's address.
     */
    async callParty(env, ctx, action, party, client) {
      const busyAnswer = () => errorResponse(503, 'busy', { 'Retry-After': String(secondsToMidnight(now())) });
      if ((action === 'create' || action === 'ws') && (await meter.isBusy(env))) {
        if (action === 'ws') {
          pending.doRequests += 1;
          ctx.waitUntil(party('busy', { method: 'POST' }).catch(() => {}));
        }
        return busyAnswer();
      }
      if (action === 'create') {
        const may = await meter.mayCreate(env, client);
        if (may === 'busy') return busyAnswer();
        if (may === 'rate') return errorResponse(429, 'rate');
      }
      pending.doRequests += 1;
      try {
        const answer = await party(action);
        // The party refused the socket: it knows the site is busy (its flag outlives hibernation, review-F4 L5)
        if (action === 'ws' && answer.status === 503) remember(true, now());
        return answer;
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
 * A Party object's meter: messages, alarm invocations and SQLite rows, flushed at most every FLUSH_MS (an alarm sends
 * what is left). `track(cursor)` records a cursor of the object's own SQL; `settle()` adds the rows those cursors read
 * and wrote. `hooks.busyStore` keeps the busy flag in the object's storage, so it outlives hibernation (review-F4 L5).
 * `hooks.wake(at)` asks the object's alarm scheduler to fire no later than `at` (the object has one alarm, shared by
 * several jobs: spec H "One alarm per object").
 */
export function createPartyMeter(ctx, env, hooks) {
  const { onBusy, carrier, busyStore, wake } = hooks;
  // Counts not yet sent survive hibernation in `carrier` (the object's socket attachments: no storage is written)
  const kept = carrier.load();
  const pending = { messages: 0, alarms: 0, rowsRead: 0, rowsWritten: 0 };
  let last = 0;
  if (kept) {
    for (const k of Object.keys(pending)) pending[k] = Number(kept[k]) || 0;
    last = kept.last;
  }
  const keep = () => carrier.save({ ...pending, last });
  let cursors = [];
  let refreshing = false;
  const stored = busyStore.load();
  let busy = stored && typeof stored.at === 'number' ? { value: stored.value === true, at: stored.at } : null;
  busy = busy || { value: false, at: -Infinity };
  const stub = () => usageStub(env);
  let saved = busy;
  // Busy lasts until 00:00 UTC once known (a day's counts only grow): a later "not busy" from Usage, as after its
  // rows were lost, does not clear a flag learned today.
  const busyToday = (t) => busy.value && dayOf(busy.at) === dayOf(t);
  function setBusy(answer) {
    const t = Date.now();
    const value = answer || busyToday(t);
    busy = { value, at: t };
    // Written when it changes, or at most once per BUSY_TTL_MS to keep its age: one row, not one per flush
    if (value !== saved.value || busy.at - saved.at >= BUSY_TTL_MS) {
      saved = busy;
      busyStore.save(busy);
    }
    if (value) onBusy();
  }

  function take() {
    const fromMessages = Math.floor(pending.messages / FREE_MESSAGES_PER_REQUEST);
    const body = {
      doRequests: fromMessages + pending.alarms,
      rowsRead: pending.rowsRead,
      rowsWritten: pending.rowsWritten,
    };
    pending.messages -= fromMessages * FREE_MESSAGES_PER_REQUEST;
    pending.alarms = 0;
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
      else ctx.waitUntil(wake(last + FLUSH_MS));
    },
    /** The object's alarm fired: Cloudflare bills it as one Durable Object request (review-F4 M2); then flush. */
    alarm() {
      pending.alarms += 1;
      return meter.flush();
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
      } catch (e) {
        if (isDailyLimitError(e)) setBusy(true);
      }
    },
    /**
     * The busy flag as last known, without waiting (so messages keep their arrival order). When it is older than
     * BUSY_TTL_MS a refresh starts in the background; a busy answer calls onBusy().
     */
    busyNow() {
      const s = stub();
      if (!s) return false;
      const t = Date.now();
      // A flag from an earlier UTC day (kept in storage) is never busy today: busy always ends at 00:00 UTC
      if (busy.value && !busyToday(t)) busy = { value: false, at: -Infinity };
      // Busy today stays busy until 00:00 UTC, so Usage is not asked again
      if (!busy.value && t - busy.at >= BUSY_TTL_MS && !refreshing) {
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
