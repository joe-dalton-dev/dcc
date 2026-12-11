// SPEC F4 (live party and the usage cap): the test writer's readings where docs/SPEC.md leaves a shape open. The
// F4 Workers tests (tests/workers/usage/**) and tests/unit/f4-*.test.mjs take these from here; the Playwright party
// suite (tests/e2e/party/test_party.py) lists its own UI readings at the top of that file. If the lead pins a
// different shape, this file is the one place to change. Each reading is listed in the F4 test report.
//
// U1  Metric names are the keys of USAGE_LIMITS: workerRequests, doRequests, rowsWritten, rowsRead. Usage stores
//     each one under that name (as a column value, or inside a key such as `2031-03-01:workerRequests`).
// U2  The UTC day of a Usage row is written as `YYYY-MM-DD`, `YYYYMMDD`, or a number: days since 1970-01-01, or the
//     day's 00:00 UTC in milliseconds or seconds. The tests find a row by its metric name and its day, so any of
//     those layouts works, in SQL tables or in the key-value API of the one Usage object (`idFromName('usage')`).
// U3  Time is read through `Date` (Date.now() / new Date()) in the Worker, the Party objects and Usage, as everywhere
//     else in the Worker. The usage tests fake `Date` (vi.useFakeTimers({ toFake: ['Date'] })) to move through the
//     30 s flush, the 60 s busy cache, the hour of the creation limit and UTC midnight. Timers are not faked.
// U4  The isolate flushes on the request that makes 50 unflushed requests, or on the first request 30 s or more
//     after its last flush (that is what `via ctx.waitUntil` allows: no timers). A Party object flushes when it
//     handles a message or request 30 s or more after its last flush, or from its alarm; the tests trigger both.
// U5  Busy is reached when a metric's count for the UTC day is >= BUSY_SHARE x its limit. Usage reached with a
//     Worker request flag older than 60 s is read again; within 60 s an isolate need not see a change.
// U6  The 11th party creation from one address within an hour answers 429 `{"error":"rate"}` (as the F3 lockout).
// U7  A Durable Object daily-limit error is an Error whose message says the free tier's allowance was exceeded,
//     e.g. `Exceeded allowed rows written in Durable Objects free tier.` (to be confirmed by the lead against
//     Cloudflare's wording). Another error (`Network connection lost.`) does not make the site busy.
// U8  Busy is "back tomorrow": the next UTC day starts with zero counts, so the site serves again once the 60 s flag
//     cache has expired after midnight. `Retry-After` on busy pages is the number of seconds to 00:00 UTC (an
//     HTTP-date for 00:00 UTC is accepted too).
// U9  While busy, an open socket is closed with 4029 at the latest when it next sends a message after the busy flag
//     (with its 60 s cache) is seen; a `rejected busy` before the close is allowed.
// U10 scripts/check-headers.mjs on an `/api/` URL expects the E1 headers with `Cache-Control: no-store,
//     no-transform` (review-F3 decision 3); every other URL is checked exactly as before.

export const METRICS = Object.freeze(['workerRequests', 'doRequests', 'rowsWritten', 'rowsRead']);
export const USAGE_NAME = 'usage';
export const DAY_MS = 86400000;
export const DAILY_LIMIT_ERROR = 'Exceeded allowed rows written in Durable Objects free tier.';
export const OTHER_ERROR = 'Network connection lost.';

/** The ways U2 allows a UTC day to be written, for the day holding `ms`. */
export function dayTokens(ms) {
  const iso = new Date(ms).toISOString().slice(0, 10);
  const n = Math.floor(ms / DAY_MS);
  return { iso, compact: iso.replace(/-/g, ''), numbers: [n, n * DAY_MS, (n * DAY_MS) / 1000] };
}

const values = (row) => Object.values(row).flatMap((v) => (v && typeof v === 'object' ? Object.values(v) : [v]));

/** Whether a stored row belongs to the UTC day holding `ms` (U2). */
export function rowOfDay(row, ms) {
  const t = dayTokens(ms);
  return values(row).some((v) =>
    typeof v === 'string' ? v.includes(t.iso) || v.includes(t.compact) : t.numbers.includes(Number(v)),
  );
}

/** Whether a stored row is the row of `metric` (U1): a value equal to it, or a key holding it as a whole word. */
export function rowOfMetric(row, metric) {
  return values(row).some(
    (v) => typeof v === 'string' && (v === metric || v.split(/[^A-Za-z0-9]+/).includes(metric)),
  );
}

/** The count in a metric row: its largest number that is not a day token and not a timestamp. */
export function countOf(row, ms) {
  const t = dayTokens(ms);
  const nums = values(row)
    .filter((v) => typeof v === 'number' || typeof v === 'bigint')
    .map(Number)
    .filter((n) => !t.numbers.includes(n) && n < 1e11);
  return nums.length ? Math.max(...nums) : null;
}

/** Seconds from `ms` to the next 00:00 UTC. */
export const secondsToMidnight = (ms) => Math.ceil(((Math.floor(ms / DAY_MS) + 1) * DAY_MS - ms) / 1000);

/** Whether a Retry-After value points at the next 00:00 UTC from `ms` (U8), within `slack` seconds. */
export function retryAfterIsMidnight(value, ms, slack = 2) {
  if (value === null || value === undefined) return false;
  const want = secondsToMidnight(ms);
  if (/^\d+$/.test(value.trim())) return Math.abs(Number(value) - want) <= slack;
  const at = Date.parse(value);
  return Number.isFinite(at) && Math.abs(at - (Math.floor(ms / DAY_MS) + 1) * DAY_MS) <= slack * 1000;
}
