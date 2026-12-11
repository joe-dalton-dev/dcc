// SPEC F4-AC9 (usage counting) and F4-AC10 (while busy) in the Workers runtime, on a demo configuration with low
// limits (tests/workers/usage/wrangler.test.json): USAGE_LIMITS workerRequests 200, rowsWritten 3000, the others
// high, BUSY_SHARE 0.5, so busy is reached at 100 Worker requests or 1,500 rows written in a UTC day.
// Readings U1..U9 are in tests/support/f4-readings.mjs. Time: `Date` is faked (U3) and moved forward through the
// file, one UTC day per part, so each part starts with zero counts; tests in this file run in order and share it.
// Requests go through the real Worker: `call()` invokes its default export with this project's bindings and waits for
// ctx.waitUntil (so a flush has landed before Usage is read); the party helpers go through SELF.
// Usage's rows are read with runInDurableObject on the one instance named `usage`, whatever its tables (U1, U2).
// Every test name starts with its AC id. Run: npx vitest run --project usage (after node build.mjs)
import {
  createExecutionContext,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { assertE1 } from '../../support/worker-fixtures.mjs';
import {
  DAILY_LIMIT_ERROR,
  DAY_MS,
  METRICS,
  OTHER_ERROR,
  USAGE_NAME,
  countOf,
  retryAfterIsMidnight,
  rowOfDay,
  rowOfMetric,
} from '../../support/f4-readings.mjs';
import worker from '../entry.mjs';
import {
  ORIGIN,
  closeAll,
  connect,
  cop,
  createParty,
  crawlerByName,
  env,
  join,
  needExports,
  sleep,
  stubOf,
  upgrade,
} from '../helpers.mjs';

const LIMITS = JSON.parse(env.USAGE_LIMITS);
const SHARE = Number(env.BUSY_SHARE);
const BUSY_REQUESTS = SHARE * LIMITS.workerRequests; // 100
const BUSY_ROWS = SHARE * LIMITS.rowsWritten; // 1500
const DAY = (n, h = 12, m = 0, s = 0) => Date.UTC(2031, 2, n, h, m, s);
const SEC = 1000;

// ---------------------------------------------------------------- the clock (U3)
let NOW = DAY(1);
const setNow = (ms) => {
  NOW = ms;
  vi.setSystemTime(ms);
};
const advance = (ms) => setNow(NOW + ms);
/** A new UTC day, 61 s after its start time, so every isolate's busy flag from the day before has expired. */
const newDay = (n, h = 0, m = 0) => setNow(DAY(n, h, m) + 61 * SEC);

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  setNow(DAY(1));
});
afterAll(() => vi.useRealTimers());

// ---------------------------------------------------------------- requests through the real Worker
/** One request to the Worker's default export with this project's bindings (plus `over`); waits for waitUntil. */
async function call(method, path, { headers = {}, body, over = {} } = {}) {
  const h = new Headers(headers);
  if (method !== 'GET' && method !== 'HEAD') {
    if (!h.has('Origin')) h.set('Origin', ORIGIN);
    if (!h.has('Content-Type')) h.set('Content-Type', 'application/json');
  }
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${ORIGIN}${path}`, { method, headers: h, body }),
    { ...env, ...over },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const text = method === 'HEAD' || res.status === 101 ? '' : await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { res, status: res.status, text, json };
}
const page = (path = '/') => call('GET', path);

// ---------------------------------------------------------------- Usage's rows (U1, U2)
const usageStub = () => env.USAGE.get(env.USAGE.idFromName(USAGE_NAME));
/** Every stored row of the Usage object: SQL tables (not sqlite_* or _cf_*) and the key-value API. */
async function usageRows() {
  return runInDurableObject(usageStub(), async (_i, state) => {
    const out = [];
    const tables = state.storage.sql
      .exec(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
      )
      .toArray();
    for (const { name } of tables) {
      for (const row of state.storage.sql.exec(`SELECT * FROM "${name.replace(/"/g, '""')}"`).toArray()) {
        out.push({ ...row });
      }
    }
    try {
      for (const [key, value] of await state.storage.list()) out.push({ key, value });
    } catch {}
    return out;
  });
}
/** The rows of one metric for the UTC day holding `ms`, and its count (null when there is no row). */
async function metric(name, ms = NOW) {
  const rows = (await usageRows()).filter((r) => rowOfMetric(r, name) && rowOfDay(r, ms));
  return { rows, count: rows.length ? countOf(rows[0], ms) || 0 : 0 };
}

// ---------------------------------------------------------------- party helpers
/** A GM socket and the id of Dana, for `adjust` ops (aiFavor +1 then -1, so nothing grows). */
async function gmSocket() {
  const p = await createParty();
  const { c, snap } = await connect(p.partyId, p.gm);
  const dana = crawlerByName(snap, 'Dana').rec.id;
  return { p, c, cid: dana, ver: crawlerByName(snap, 'Dana').ver, n: 0 };
}
/** Send one adjust op on the GM socket and wait for its answer; keeps `base` current. */
async function tick(g) {
  const delta = g.n++ % 2 === 0 ? 1 : -1;
  const ans = await g.c.op(
    cop({ crawlers: [{ rec: { id: g.cid }, ver: g.ver }] }, 'adjust', g.cid, { field: 'aiFavor', delta }),
  );
  if (ans.type === 'ack') g.ver = ans.version;
  return ans;
}
/** Clock step before each op: the socket bucket (5 a second, burst 20; SPEC "Lead decisions from review-F4" 2) refills
 * more than the one message each op spends, so it never empties. 100 ops take 25 s, under the 30 s flush interval, so
 * a Party's flushes still come only from flushParty and its alarm. */
const OP_STEP = 250;
/** `count` ops, moving the clock OP_STEP before each so the socket limit is never reached. */
async function ticks(g, count) {
  for (let i = 0; i < count; i++) {
    advance(OP_STEP);
    const a = await tick(g);
    expect(a.type, `op ${i}: ${JSON.stringify(a)}`).toBe('ack');
  }
}
/** Make a Party flush (U4): 31 s on, one more message, then its alarm if it set one. */
async function flushParty(g) {
  advance(31 * SEC);
  await tick(g);
  try {
    await runDurableObjectAlarm(stubOf(g.p.partyId));
  } catch {}
  await sleep(150);
}

test('F4-AC9 the usage project runs with low limits (busy at 100 Worker requests or 1,500 rows written a day)', () => {
  needExports();
  expect(env.USAGE).toBeTruthy();
  expect(env.PARTY).toBeTruthy();
  expect(BUSY_REQUESTS).toBe(100);
  expect(BUSY_ROWS).toBe(1500);
});

// ================================================================ AC9 counting and flushing
describe('F4-AC9 counting', () => {
  test('F4-AC9 the isolate flushes its request count to Usage every 50 requests, through ctx.waitUntil', async () => {
    newDay(1);
    const counts = [];
    for (let i = 0; i < 160; i++) {
      const r = await page('/site.css');
      expect(r.status, `request ${i}`).toBe(200);
      counts.push((await metric('workerRequests')).count);
    }
    const jumps = [];
    for (let i = 1; i < counts.length; i++)
      if (counts[i] !== counts[i - 1]) jumps.push({ at: i, by: counts[i] - counts[i - 1] });
    const after = jumps.slice(1);
    expect(after.length, `count after each request: ${counts.join(',')}`).toBeGreaterThanOrEqual(2);
    for (const j of after) expect(j.by, JSON.stringify(jumps)).toBe(50);
    for (let k = 1; k < jumps.length; k++) expect(jumps[k].at - jumps[k - 1].at, JSON.stringify(jumps)).toBe(50);
  });

  test('F4-AC9 ... and on the first request 30 s or more after its last flush', async () => {
    const before = (await metric('workerRequests')).count;
    advance(10 * SEC);
    await page('/site.css');
    const mid = (await metric('workerRequests')).count;
    advance(21 * SEC);
    await page('/site.css');
    const after = (await metric('workerRequests')).count;
    expect(after, `before ${before}, 10 s ${mid}, 31 s ${after}`).toBeGreaterThan(before);
    expect(after - before, 'only the requests since the last flush are added').toBeLessThanOrEqual(51);
  });

  test('F4-AC9 the busy flag is cached by the isolate: many requests within 60 s reach Usage only a few times', async () => {
    advance(61 * SEC);
    let calls = 0;
    const wrap = (ns) =>
      new Proxy(ns, {
        get(target, prop) {
          const v = Reflect.get(target, prop);
          if (prop !== 'get' && prop !== 'getByName') return typeof v === 'function' ? v.bind(target) : v;
          return (...args) => {
            const stub = v.apply(target, args);
            return new Proxy(stub, {
              get(s, q) {
                const m = Reflect.get(s, q);
                if (typeof m !== 'function') return m;
                return (...a) => {
                  calls++;
                  return m.apply(s, a);
                };
              },
            });
          };
        },
      });
    const USAGE = wrap(env.USAGE);
    for (let i = 0; i < 120; i++) {
      const r = await call('GET', '/site.css', { over: { USAGE } });
      expect(r.status).toBe(200);
    }
    // at most one flag read (cached 60 s) plus a flush per 50 requests, with one to spare
    expect(calls, 'calls to the Usage object for 120 requests at one instant').toBeLessThanOrEqual(5);
  });

  test('F4-AC9 Party objects count messages at 20 per Durable Object request, and the rows they read and write', async () => {
    newDay(3);
    const g = await gmSocket();
    await flushParty(g);
    const before = Object.fromEntries(await Promise.all(METRICS.map(async (m) => [m, (await metric(m)).count])));
    await ticks(g, 100);
    await flushParty(g);
    const after = Object.fromEntries(await Promise.all(METRICS.map(async (m) => [m, (await metric(m)).count])));
    const d = Object.fromEntries(METRICS.map((m) => [m, after[m] - before[m]]));
    expect(d.doRequests, `101 messages: ${JSON.stringify({ before, after })}`).toBeGreaterThanOrEqual(5);
    expect(d.doRequests, `101 messages are about 6 requests, not 101: ${JSON.stringify(d)}`).toBeLessThanOrEqual(30);
    expect(d.rowsWritten, `each applied op writes at least one row: ${JSON.stringify(d)}`).toBeGreaterThanOrEqual(101);
    expect(d.rowsRead, JSON.stringify(d)).toBeGreaterThan(0);
    closeAll(g.c);
  });

  test('F4-AC9 Usage keeps one row per metric per UTC day', async () => {
    const day3 = NOW;
    for (const m of METRICS) {
      const r = await metric(m, day3);
      expect(r.rows.length, `${m} on ${new Date(day3).toISOString().slice(0, 10)}: ${JSON.stringify(r.rows)}`).toBe(1);
      expect(r.count, m).toBeGreaterThan(0);
    }
    // the next day gets its own rows; the day before keeps exactly one each
    newDay(4);
    const g = await gmSocket();
    await ticks(g, 5);
    await flushParty(g);
    for (let i = 0; i < 55; i++) await page('/site.css');
    for (const m of METRICS) {
      expect((await metric(m, day3)).rows.length, `${m}, day 3`).toBe(1);
      const r = await metric(m, NOW);
      expect(r.rows.length, `${m}, day 4: ${JSON.stringify(r.rows)}`).toBe(1);
    }
    closeAll(g.c);
  });
});

// ================================================================ AC9 / AC10 busy from Worker requests
describe('F4-AC9 F4-AC10 busy at BUSY_SHARE x the Worker request limit', () => {
  let g, player, p;
  test('F4-AC9 below BUSY_SHARE x the limit the site serves; at it, pages answer 503 within a flush and a 60 s cache', async () => {
    newDay(5);
    g = await gmSocket();
    p = g.p;
    player = await join(p);
    let sent = 0;
    let first503 = null;
    while (first503 === null && sent < 400) {
      for (let i = 0; i < 50 && first503 === null; i++) {
        const r = await page('/');
        sent++;
        if (r.status === 503) first503 = sent;
        else expect(r.status, `request ${sent}`).toBe(200);
      }
      advance(61 * SEC);
    }
    const count = (await metric('workerRequests')).count;
    expect(first503, `no 503 after ${sent} requests (workerRequests today ${count})`).not.toBeNull();
    // Usage can't hold 100 before about 51 of today's requests (an isolate carries at most 49 unflushed ones)
    expect(first503, `first 503 at request ${first503}`).toBeGreaterThan(BUSY_REQUESTS - 50);
    expect(first503, `first 503 at request ${first503}`).toBeLessThanOrEqual(BUSY_REQUESTS + 101);
  });

  test('F4-AC10 while busy, pages answer 503 with busy.html (busy, back tomorrow) and Retry-After to 00:00 UTC', async () => {
    const busy = await (await env.ASSETS.fetch('https://assets.local/busy.html')).text();
    expect(busy, 'dist/site/busy.html is built').toMatch(/busy/i);
    expect(busy).toMatch(/tomorrow/i);
    for (const path of ['/', '/builder/', '/tracker/', `/p/${p.partyId}`]) {
      const r = await page(path);
      expect(r.status, path).toBe(503);
      assertE1(r.res, 'demo', `GET ${path}`);
      expect(r.text, `${path} body`).toBe(busy);
      expect(r.res.headers.get('Content-Type') || '', path).toMatch(/text\/html/);
      const ra = r.res.headers.get('Retry-After');
      expect(retryAfterIsMidnight(ra, NOW), `Retry-After ${ra} at ${new Date(NOW).toISOString()}`).toBe(true);
    }
    // late in the day: still busy (the day's count stands), and Retry-After is the minute left
    setNow(DAY(5, 23, 59, 0));
    const late = await page('/');
    expect(late.status).toBe(503);
    expect(retryAfterIsMidnight(late.res.headers.get('Retry-After'), NOW, 1), late.res.headers.get('Retry-After')).toBe(
      true,
    );
    expect(Number(late.res.headers.get('Retry-After')) || 60).toBe(60);
  });

  test("F4-AC10 while busy, the busy page's own files are still served", async () => {
    for (const path of [
      '/site.css',
      '/favicon.svg',
      '/fonts/bungee-latin-400-normal.woff2',
      '/fonts/barlow-latin-400-normal.woff2',
    ]) {
      const r = await page(path);
      expect(r.status, path).toBe(200);
      assertE1(r.res, 'demo', `GET ${path}`);
    }
  });

  test('F4-AC10 while busy, POST /api/parties and WebSocket upgrades answer 503 {"error":"busy"}', async () => {
    const c = await call('POST', '/api/parties', { headers: { 'CF-Connecting-IP': '2001:db8::f4:1' } });
    expect(c.status, c.text).toBe(503);
    expect(c.json).toEqual({ error: 'busy' });
    assertE1(c.res, 'demo', 'POST /api/parties');
    expect(c.res.headers.getSetCookie ? c.res.headers.getSetCookie() : [], 'no cookie while busy').toEqual([]);
    for (const cookie of [p.gm, player]) {
      const u = await upgrade(p.partyId, cookie);
      expect(u.status, u.text).toBe(503);
      expect(u.json).toEqual({ error: 'busy' });
      expect(u.client).toBeNull();
    }
  });

  test('F4-AC10 while busy, an open socket is closed with 4029 (U9)', async () => {
    let code = null;
    for (let i = 0; i < 4 && code === null; i++) {
      advance(61 * SEC);
      try {
        g.c.send({
          type: 'op',
          op: cop({ crawlers: [{ rec: { id: g.cid }, ver: g.ver }] }, 'adjust', g.cid, { field: 'aiFavor', delta: 1 }),
        });
      } catch {}
      try {
        await runDurableObjectAlarm(stubOf(p.partyId));
      } catch {}
      try {
        code = await g.c.closedCode(1500);
      } catch {}
    }
    expect(code, `frames: ${JSON.stringify(g.c.all).slice(0, 400)}`).toBe(4029);
  });

  test('F4-AC10 busy is "back tomorrow": after 00:00 UTC (and the 60 s cache) the site serves again', async () => {
    setNow(DAY(6, 0, 0, 30));
    const r0 = await page('/');
    expect([200, 503], 'within 60 s of midnight either is allowed').toContain(r0.status);
    setNow(DAY(6, 0, 1, 2));
    const r = await page('/');
    expect(r.status, r.text.slice(0, 80)).toBe(200);
    const c = await call('POST', '/api/parties', { headers: { 'CF-Connecting-IP': '2001:db8::f4:2' } });
    expect(c.status, c.text).toBe(201);
  });
});

// ================================================================ AC9 busy from rows written
describe('F4-AC9 busy at BUSY_SHARE x the rows-written limit', () => {
  test('F4-AC9 a Party writing rows past BUSY_SHARE x the limit makes the site busy (Worker requests stay low)', async () => {
    newDay(7);
    const g = await gmSocket();
    let busyAt = null;
    let ops = 0;
    let closed = null;
    while (busyAt === null && ops < 2600) {
      try {
        await ticks(g, 100);
        ops += 100;
        await flushParty(g);
        ops++;
      } catch (e) {
        // the Party may close its socket with 4029 as soon as it learns the site is busy (AC10)
        closed = g.c.closeInfo;
        expect(closed && closed.code, `socket failed: ${e.message}`).toBe(4029);
      }
      advance(61 * SEC);
      const r = await page('/');
      if (r.status === 503) busyAt = ops;
      else expect(r.status).toBe(200);
      if (closed && busyAt === null) {
        advance(61 * SEC);
        expect((await page('/')).status, 'the socket closed 4029, so pages are busy too').toBe(503);
        busyAt = ops;
      }
    }
    const rows = (await metric('rowsWritten')).count;
    const reqs = (await metric('workerRequests')).count;
    expect(busyAt, `not busy after ${ops} ops; rowsWritten today ${rows}`).not.toBeNull();
    expect(rows, 'rows written today when busy').toBeGreaterThanOrEqual(BUSY_ROWS);
    expect(reqs, 'Worker requests today stay under their threshold').toBeLessThan(BUSY_REQUESTS);
    closeAll(g.c);
  }, 180000);
});

// ================================================================ AC9 creation limit per address
describe('F4-AC9 party creation per address', () => {
  const create = (ip) => call('POST', '/api/parties', { headers: { 'CF-Connecting-IP': ip } });
  const A = '198.51.100.23';
  const B = '198.51.100.99';

  test('F4-AC9 10 party creations per address per hour; the 11th answers 429 rate (U6); another address is not held', async () => {
    newDay(9);
    for (let i = 0; i < 10; i++) {
      const r = await create(A);
      expect(r.status, `creation ${i + 1}: ${r.text}`).toBe(201);
      advance(60 * SEC);
    }
    const r = await create(A);
    expect(r.status, r.text).toBe(429);
    expect(r.json).toEqual({ error: 'rate' });
    assertE1(r.res, 'demo', 'POST /api/parties');
    expect(r.res.headers.getSetCookie ? r.res.headers.getSetCookie() : []).toEqual([]);
    expect((await create(B)).status, 'another address').toBe(201);
  });

  test('F4-AC9 ... an hour after its first creation the address may create again', async () => {
    // first creation at T, the tenth at T + 9 min, refused at T + 10 min; at T + 61 min the first has left the hour
    advance(51 * 60 * SEC);
    const r = await create(A);
    expect(r.status, r.text).toBe(201);
  });

  test('F4-AC9 the address is kept hashed in Usage: no row holds it in clear', async () => {
    const text = JSON.stringify(await usageRows(), (_k, v) => (typeof v === 'bigint' ? Number(v) : v));
    expect(text.includes(A)).toBe(false);
    expect(text.includes(B)).toBe(false);
    expect(text.includes('198.51.100')).toBe(false);
  });
});

// ================================================================ AC9 daily-limit errors (last: it may hold the isolate busy for the day)
describe('F4-AC9 a Durable Object daily-limit error', () => {
  const failing = (message) => {
    const err = () => {
      throw new Error(message);
    };
    const stub = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? undefined : async () => err()) });
    return {
      idFromString: (s) => env.PARTY.idFromString(s),
      idFromName: (s) => env.PARTY.idFromName(s),
      newUniqueId: () => env.PARTY.newUniqueId(),
      get: () => stub,
      getByName: () => stub,
    };
  };

  test('F4-AC9 another error from a Durable Object call does not make the site busy (U7)', async () => {
    newDay(11);
    const r = await call('POST', '/api/parties', {
      headers: { 'CF-Connecting-IP': '2001:db8::f4:3' },
      over: { PARTY: failing(OTHER_ERROR) },
    });
    expect(r.status, r.text).toBeGreaterThanOrEqual(500);
    expect((await page('/')).status).toBe(200);
    advance(61 * SEC);
    expect((await page('/')).status).toBe(200);
  });

  test('F4-AC9 a daily-limit error from a Durable Object call makes the site busy (U7)', async () => {
    advance(61 * SEC);
    const r = await call('POST', '/api/parties', {
      headers: { 'CF-Connecting-IP': '2001:db8::f4:4' },
      over: { PARTY: failing(DAILY_LIMIT_ERROR) },
    });
    expect(r.status, r.text).toBeGreaterThanOrEqual(500);
    let after = await page('/');
    if (after.status !== 503) {
      advance(61 * SEC);
      after = await page('/');
    }
    expect(after.status, 'pages are busy after a daily-limit error').toBe(503);
    expect(after.text).toMatch(/tomorrow/i);
    const c = await call('POST', '/api/parties', { headers: { 'CF-Connecting-IP': '2001:db8::f4:5' } });
    expect(c.status).toBe(503);
    expect(c.json).toEqual({ error: 'busy' });
    expect(DAY_MS).toBe(86400000);
  });
});
