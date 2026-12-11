# Review F4: live party in the tracker and the usage cap (Phase 2, slice F4)

Reviewer: an independent agent that wrote none of this code. Scope: `git diff db57ea4 52f5e66`, which covers `src/tracker/party.js`, the `src/tracker/tracker.js` and `tracker.css` changes, `src/worker/usage.js`, the `src/worker/index.js` and `src/worker/party/object.js` changes, `src/site/busy.html`, `wrangler/demo.json` and `staging.json`, `scripts/check-headers.mjs`, the CI `5 Browser (party)` job, `scripts/test.sh` and the tests. I checked it against CLAUDE.md, `docs/PROCESS.md`, `docs/TRACKER-UI.md` "Party mode", `docs/RUNBOOK.md`, and `docs/SPEC.md` workstreams E and F: every lead readings and decisions paragraph, the F4 decisions and readings, amended E4-AC3, F4-AC1 to AC11 and the F coverage table. I changed no code or tests. Every run was in a separate worktree (`/tmp/rev-f4` at `52f5e66`), which I removed afterwards. I ran two short measurement tests there and deleted them; neither was committed.

## What I ran

| Command | Result |
| --- | --- |
| `npm ci --ignore-scripts`, `(cd vendor && npm ci --ignore-scripts)`, `node build.mjs` | pass |
| `npm run test:unit` | **fail (exit 1)**: 1162 of 1163 passed. `F4-AC11 the runbook records the CPU time per message measured on staging` fails because `docs/RUNBOOK.md:143` still says "_to be recorded here_". The failure is in the first sub-step (`test:unit:rules`), so the coverage gates after it never run (see H1). The coverage figures it printed were all over their gates. |
| `npm run test:workers:coverage` | pass: 9 files, 173 tests. usage.js 97.7 lines / 95.7 branches, object.js 97.4 / 92.3, index.js 99.4 / 100. All over the 90% / 95% gates. |
| `python3 tests/e2e/party/test_party.py` | pass: 104 checks, 0 failed. AC4 latency over 20 changes: p95 5.5 ms, max 6.9 ms (local). axe: no violations on the GM and player views at 390 and 1200 px, light and dark. Zero CSP violations, nothing requested from another origin. |
| `npm run check:wrangler` | pass. The demo binds `PARTY`, `USAGE`, `ASSETS` and the vars `SITE=demo`, `APP=demo`, `ORIGIN=https://dcc.joedalton.us`, `USAGE_LIMITS` and `BUSY_SHARE=0.8`. It binds no D1, KV or R2 and no Access vars, has no secrets in the file, and names no table or staging resource. The table is unchanged. Staging adds the usage vars. |
| Measurement test in the `usage` Workers project (scratch, deleted) | Creating a party writes **48** SQLite rows (counted). One applied `adjust` op writes about **7.2** rows and reads about 53 (25 ops: 180 written, 1,319 read). Each Party flush costs the Usage object **3 rows written and 4 read that nobody counts**. `SELECT COUNT(*) FROM creates WHERE key = ?` reads every row in the table (51 rows read with 51 rows in it). |
| Second scratch test (deleted) | A GM cookie that trades the party's own invite secret gets `200 {"role":"player"}` and a new cookie that replaces the GM's. `/me` then says `player`, and `POST links/gm` answers 403 (M4). |

## Findings, highest severity first

### H1 (high, release blocker): CI is red on this commit, and the failing test can only pass after a staging deploy that needs green CI

- **Where:** `tests/unit/f4-static.test.mjs:125-129` against `docs/RUNBOOK.md:143-145`. `package.json` `test:unit` runs `test:unit:rules` first, which runs every node test file, so the failure ends `npm run test:unit` at once.
- **What:** `2 Unit tests and coverage` fails. Every later job is then skipped and `CI passed` fails, so the PR can't merge. Staging deploys only from a push to `main` that passes CI (RUNBOOK "Deploy"), but the value the test asks for is a measurement taken "on staging after deploy". As written, the slice can't get through the normal path before the morning release.
- **Fix (a GM decision, because every way out touches a test, a deploy or the process):** either
  1. the GM approves a one-off manual staging deploy of this branch (`wrangler deploy -c wrangler/staging.json`), and the lead records the median and p99 CPU time per message, then pushes; or
  2. the GM approves splitting AC11's CPU line into a post-deploy check, for example a `reports/verify-F4.md` item instead of a unit test. That weakens a test, so the PR needs a line saying why.

  AC10's "a scripted load turns staging busy" is in the same position: the runbook describes it, but nobody has done it yet.

### M1 (medium): one visitor can make the demo busy for the rest of the UTC day within minutes, and the cap can't protect the account-wide Worker request quota that staging and the table share

- **Where:** the design in `src/worker/usage.js` (metering only) and `wrangler/demo.json` (`run_worker_first: true`, no other rate limit). Turnstile and the WAF are deferred to Phase 3 (SPEC F "Deferred").
- **What:**
  - **Rows written:** busy comes at 80,000 rows written. An applied op writes about 7.2 rows (measured), so that is about 11,000 ops. The caps allow 30 messages per 10 s per socket, 4 sockets per seat and 20 per party. One party with a GM and a few self-joined player seats reaches 60 ops/s, which turns the demo busy in about 3 minutes. One socket does it in about an hour. All it takes is one anonymous `POST /api/parties`.
  - **Worker requests:** 80,000 `GET /site.css` calls turn it busy too, and nothing limits them per address.
  - **The account quota:** the Workers Free daily limits are per **account**, not per Worker, and staging and the table run on the same account (`81ff8c8e…`). The busy page is itself served by the Worker, so every request after busy still uses the account's 100,000 Worker requests. About 20,000 more requests reach the hard limit, and then every Worker on the account fails until 00:00 UTC: staging, and from Phase 3 the private table. Each site's Usage object also counts only its own site, so 0.8 of the limit "for the demo" assumes nothing else uses the account.
  - **Cost:** none on the Free plan; this is availability only. It is still the first thing a hostile visitor will find once the demo is public tomorrow.
- **Fix (for the GM before release; several are settings, not code):**
  1. Add a Cloudflare rate-limiting rule on `dcc.joedalton.us`. The Free plan includes one. For example, per IP on `/api/*` and `/p/*`, or site-wide at a generous rate. Requests blocked at the WAF don't reach the Worker or use its quota.
  2. Add a per-party daily budget of ops or rows written in the Party object (refused `cap`), so one party can't use the whole day's rows.
  3. Consider `run_worker_first: ["/api/*", "/p/*", "/"]` plus a `_headers` file for E1 on static files, so most asset requests don't count against the Worker quota (SPEC F already says "revisit if the free quota gets tight").
  4. State the account-wide sharing in the runbook. Either lower the demo's share or count staging into the same budget.

### M2 (medium): the counts err low by more than "a count lost when an isolate stops", so 0.8 may not leave the margin the runbook promises

- **Where:** `src/worker/usage.js:100-140` (Usage's own SQL is never counted), `:315-340` (the Party alarm), `src/worker/index.js:292-294` (cron), `src/tracker/party.js:254-264` (pings).
- **What is not counted:**
  - **Usage's own rows:** 3 written and 4 read per Party flush, 2 written per isolate flush (measured: one upsert per non-zero metric), plus the `creates` scans (M3).
  - **Party flushes:** a Party sends one flush per 30 s whenever it has activity. In a slow game (one op per 30 s) that is about 7 counted rows against 3 uncounted, roughly 30% low. At 80,000 counted rows the real figure can pass 100,000.
  - **Alarm invocations:** the Party's usage alarm fires up to 2 a minute per active party, and Cloudflare bills each one as a Durable Object request. Only the Usage call inside it is counted.
  - **Cron:** 1,440 Worker invocations a day on each of the demo and staging, same account. The RUNBOOK mentions them; the meter doesn't count them.
  - **Pings:** the client's `ping` every 25 s is answered by the hibernation auto-response. Whether Cloudflare bills these as incoming messages (20:1) needs checking. If it does, that is about 170 Durable Object requests per open device per day, uncounted.
- **Fix:**
  1. Count Usage's own rows: wrap `this.sql.exec` the way Party does and add the cursor totals in the same transaction.
  2. Count each alarm invocation as one `doRequests`.
  3. Count `scheduled` with `meter.count`.
  4. Correct the runbook: the margin covers known undercounts, and list them.
  5. Check the platform's figures against Usage's on staging after the load rehearsal, and record the ratio in the runbook.

### M3 (medium): the per-address party limit is easy to step around, nothing caps creation globally, and the creation table is scanned in full on every create

- **Where:** `src/worker/usage.js:133-140` and `:155-158`, and `TABLES` at `:73-76`.
- **What:**
  - **The key:** it is the full `CF-Connecting-IP`. Any IPv6 client controls at least a /64, so it has an unlimited number of "addresses". There is no hourly or daily limit on creations across all addresses either. Each create writes 48 rows (measured), so about 1,700 creations make the demo busy.
  - **The scans:** `creates` has no index. `DELETE … WHERE t <= ?` and `SELECT COUNT(*) … WHERE key = ?` each read the whole hour's table on every create, and those reads are never counted (M2). With thousands of creations in an hour, rows read grow with the square of the count, past the 5,000,000 Free limit before the counted metrics say busy.
- **Fix:**
  1. Key IPv6 on its /64 (and IPv4 on the full address). A simple parse is enough: the first four hextets after expanding `::`.
  2. Add `CREATE INDEX IF NOT EXISTS creates_key_t ON creates(key, t)` and an index on `t`.
  3. Add a global ceiling, for example 200 creations per hour, answered `503 busy` or `429 rate`.
  4. Add tests for two IPv6 addresses in one /64 sharing a limit, and for the global ceiling.

### M4 (medium): a GM who opens their own invite link in the same browser becomes a player, and can lose control of the party for good

- **Where:** `src/tracker/tracker.js:2460-2470` (`partyBoot` trades any `#join=` fragment), with the server's seat reuse, which reuses a seat only for the same role (review-F3 decision 2).
- **What:** verified in the Workers runtime. A GM cookie that trades the invite secret gets `{"role":"player"}` and a player cookie that replaces the GM cookie (same `__Host-dcc-<id>` name). After that, `links/gm` answers 403. The GM link is shown only once and never stored, by design. A GM who copies the invite link and opens it to check it, which is the natural thing to do, is now a player and can't make a new GM link. Their only way back is the GM link they may not have saved. Otherwise the party has no GM, except through the admin delete.
- **Fix:**
  1. In `partyBoot`, when the fragment is `#join=`, ask `/me` first. If this device is already GM, don't trade: remove the fragment and show a toast: "You are the GM on this device. The invite link is for players; open it in another browser to try it."
  2. Better still, also on the server: a `join` exchange that carries a valid current-epoch GM cookie answers `200 {"role":"gm"}` and keeps the GM seat. That needs a lead reading.
  3. Add a browser test for this.

### M5 (medium): starting a party writes the GM secret into the browser's history

- **Where:** `src/tracker/tracker.js:2501`, `location.assign(base + '#gm=' + r.json.gmSecret)`.
- **What:** the page that creates the party navigates to a URL that holds the GM secret. `history.replaceState` (`:2462`) cleans the session history entry, but the visited URL, fragment included, is already in the browser's history database, URL-bar suggestions and, with browser sync, the user's other devices. That keeps the GM link on the device, against the intent of AC2 ("only the invite link is kept on the device") and TRACKER-UI ("it is never stored"). The navigation is also unnecessary. The create response already gave this device the GM cookie, so trading `#gm=` again costs a Durable Object request and does nothing else. A link opened from chat lands in history whatever the page does; this one is the page's own doing.
- **Fix:** don't put the secret in a URL. For example:
  1. `history.pushState(null, '', '/p/<id>')`, then run party mode in place with `pm.gmLink` and `pm.invite` set in memory (a small refactor of the `pm` setup); or
  2. navigate to `/p/<id>` with no fragment, and pass the GM link through `sessionStorage` under a one-shot key that `partyBoot` reads and deletes at once.

  Add a test that `party-start` never navigates to a URL containing `#gm=` (Playwright `page.on('framenavigated')`).

### M6 (medium): the 80% page-script coverage gate that SPEC says starts in F4 is not there

- **Where:** SPEC "F coverage and tests" (`docs/SPEC.md:801`): "Page scripts (`builder.js`, `tracker.js`, `local.js`, `party.js`, `dom.js`) | Chromium V8 coverage from the served suites | 80% from F4". CLAUDE.md also says the 80% screens threshold applies from Phase 2. Nothing in `tests/`, `scripts/`, `package.json` or `ci.yml` collects V8 coverage (`grep startJSCoverage|startPreciseCoverage` finds nothing).
- **Fix:** collect `page.coverage`-equivalent V8 coverage over CDP (`Profiler.startPreciseCoverage`) in the served builder, tracker and party suites. Merge it per file and fail under 80% lines. If it moves to a later slice, that needs the GM's OK, because it delays a stated threshold.

### L1 (low): a `rejected` with `opId: null` can reject an op that was already acknowledged

- **Where:** `src/tracker/party.js:248-251`.
- **What:** the server answers a rate-limited non-op frame, such as a `resync`, with `rejected` carrying `opId: opIdOf(message)`, which is `null` for a resync (`object.js` `onMessage`). The client accepts a `null` `opId` as being about the head op even when that op already has its `ack` and is only waiting for its event. It then rejects an op that was applied, shows an error, and moves the queue on. Separately, a snapshot that answers a resync re-sends a head op that is still in flight on the same socket (`:235-237`). The opId dedupe makes that harmless, but it spends rate tokens.
- **Fix:** ignore `rejected` when `q.ack` is set. Re-send on a snapshot only when it is the first snapshot of a new socket (`!opened` before it).

### L2 (low): a queued op takes its `base` when it is sent, so it can apply over another device's change

- **Where:** `src/tracker/party.js:192`.
- **What:** an op queued behind this device's own unsettled op gets `base = verOf(cid)` at send time. If another device changed the crawler in between, the queued op, made from the older view, is applied rather than refused `stale`. The file's header comment documents this, and ops express intent, so the damage is small. It is still a departure from AC5's "nothing is overwritten" in that window.
- **Fix:** take `base` at queue time, plus the number of this device's own unsettled ops on that crawler. Or accept it and add a sentence to TRACKER-UI.

### L3 (low): while busy, the builder and this-device tracker go away too, for no saving

- **Where:** `src/worker/index.js:176-182` (`hold` applies to every page); `src/tracker/tracker.js:2648` says "This device's tracker still works".
- **What:** serving `busy.html` is still a Worker request, and the static pages use no Durable Object or SQLite quota. So blocking `/`, `/builder/` and `/tracker/` saves nothing and takes away the offline tools. Once the isolate learns it is busy, the start card's own claim is also false. AC10 is met as written.
- **Fix:** a lead reading. Hold only `/p/*` (and the API, as now), and keep the start card's text. Otherwise change the card's text.

### L4 (low): the isolate's busy check opens up even on a daily-limit error, and that error's text is a guess

- **Where:** `src/worker/usage.js:208-212` and `:41`.
- **What:** `isBusy` treats any failure of the Usage call as "not busy". The Party meter, by contrast (`:356`), treats a daily-limit error as busy. Failing open is acceptable on the Free plan, where the platform's limits fail closed and nothing is billed. But a daily-limit error from Usage means the limit is reached. `DAILY_LIMIT = /free tier|daily limit/i` is also unverified against the real runtime message.
- **Fix:**
  1. In `isBusy`, `remember(isDailyLimitError(e), t)`, or call `limitHit`.
  2. Confirm the error text during the staging rehearsal, and record it in the runbook.
  3. Log one fixed line when a limit error is seen.

### L5 (low): a Party forgets its busy flag when it hibernates, so most wakes call Usage

- **Where:** `src/worker/usage.js:290` (`busy.at = -Infinity` in each new instance) and `:345-361`.
- **What:** objects hibernate after about 10 s idle. At a table, ops are often further apart than that, so nearly every message is followed by a `/busy` call to Usage, one counted Durable Object request each.
- **Fix:** keep `busy` (value and `at`) in the socket-attachment carrier, as the counts already are.

### L6 (low): the address hash is unsalted

- **Where:** `src/worker/usage.js:155-158`.
- **What:** SHA-256 of `dcc-create|<ip>`, so every IPv4 address can be recovered from a stored hash by trying all 2^32. The rows last an hour and only the account can read them, so the exposure is small. "Kept only as a hash" in the runbook overstates the protection. The same applies to the F3 lockout key.
- **Fix:** an HMAC with a key derived from `SESSION_KEY`, or a daily random salt kept in Usage.

### L7 (low): `conn-state` is a live region that is rebuilt on every render

- **Where:** `src/tracker/tracker.js:2613` (inside `headerHtml`, which every render rewrites).
- **What:** a new `role="status"` node on every event is announced unreliably, or repeated ("Live") on every remote change.
- **Fix:** keep one persistent live region outside `#hdr` and update its text only when the status changes.

### L8 (low): check WebSockets under `connect-src 'self'` on iOS Safari

- **Where:** `src/worker/headers.js:13`.
- **What:** CSP 3 lets `'self'` match same-host `wss:`, but older WebKit versions didn't. The table's phones are likely iPhones, and the suites run Chromium only.
- **Fix:** try one iPhone on staging. If it fails, add `wss://dcc.joedalton.us` (and staging's host) to `connect-src` in E1-AC1.

### L9 (low): the release's rollback and smoke test don't cover the new parts

- **Where:** `docs/RUNBOOK.md` "Roll back", `.github/workflows/deploy.yml:140-144`.
- **What:**
  - **Rollback:** after this deploy, rolling the demo back to the holding version crosses a Durable Object migration. Cloudflare may refuse that rollback; confirm it.
  - **Smoke test:** it checks only `/`. A missing or bad `SESSION_KEY` (API 500 `config`) would pass it.
- **Fix:**
  1. Write the demo's fallback into the runbook: the maintenance switch, or a redeploy with `APP=holding` that keeps the bindings.
  2. Add a smoke step that `GET /api/parties/<64 zeros>/me` answers 401 or 404 (not 500), with `Cache-Control: no-store, no-transform`.

### L10 (low, docs): SPEC Interfaces still says `BUSY_SHARE` `"0.5"`

- **Where:** `docs/SPEC.md:628`, against the F4 lead decision (0.8) and `wrangler/demo.json`.
- **Fix:** change it to `"0.8"`.

## Checked and fine

- **Rendering:** every party string goes through `esc()` into `DCCDom.html` (Trusted Types): party name, crawler names (`sname`, `dname`), log `who`/`what`/`terms`/`total`, `pm.why`, `pm.stale.name`, the link texts, and `aria-label` and `data-id` attributes. `esc` covers `& < > " '`. Toasts use `textContent`. The suite's markup names show as text on both devices with zero CSP violations. Snapshot and event logs are keyed with `defineProperty`/`own` (no prototype pollution). No `innerHTML` outside `dom.js`; ESLint passes.
- **Secrets on the device:**
  - `pm.gmLink` lives in memory only (but see M5 and M4). The invite link is stored only under `dccParty.v1.invite.<partyId>`, by the creator and on an invite reset, and removed when the party is missing.
  - `saveUi` is a no-op in party mode, and no crawler data is written.
  - The fragment is read and removed with `replaceState` synchronously, before any await, whether or not the exchange then works, and the fragment's shape is checked first.
  - Only same-origin `fetch` (`credentials: 'same-origin'`, `cache: 'no-store'`) and a same-host WebSocket are used.
- **Reconnect and acks:**
  - An unacknowledged op is re-sent with the same `opId` on the next socket.
  - An acked op settles only when its event or a covering snapshot has arrived.
  - `stale` drops the chained ops behind it.
  - A gap in event versions triggers `resync`.
  - Close codes map as TRACKER-UI says: 4001, with the own-GM-reset exception; 4004; 4029; 4002 → `closed` with Reconnect.
  - A socket that never opened asks `/me` and then the page's status.
  - Backoff with jitter, capped at 10 s.
  - `dropAfterNextSend` shows the change exactly once on both devices (suite).
- **Usage meter:**
  - Flushes every 50 requests or 30 s through `waitUntil`.
  - The busy flag is cached 60 s.
  - One row per metric per UTC day, with old days pruned.
  - `Retry-After` counts to 00:00 UTC on the pages and on the API's 503.
  - Upgrades and creates answer 503 `busy`, and the party's open sockets close 4029.
  - A config without `USAGE_LIMITS`/`BUSY_SHARE` falls back to the Free limits, never to "off".
  - Failing open when Usage can't be reached is acceptable on the Free plan (see L4 for the one exception).
  - The Party's message handler stays synchronous: `busyNow()` never awaits.
- **Worker:**
  - The busy and maintenance pages keep E1 headers, and `site.css`, the favicon and fonts are still served.
  - `X-DCC-Client` is always set by the Worker (a fresh `Headers`), so a client can't inject it.
  - The `busy` and `admin-delete` actions can't be reached from an HTTP route.
  - With no `SESSION_KEY` every `/api/` route answers 500 `config` and the pages still work (`tests/workers/f3-review.test.mjs:554`).
  - `check-headers.mjs` expects `no-store, no-transform` on `/api/` URLs.
- **`wrangler/demo.json`:**
  - `APP=demo`, `ORIGIN` exact, own `PARTY`/`USAGE` with no `script_name`.
  - Migration `v1` `new_sqlite_classes [Party, Usage]`, which is right for a first Durable Object deploy on `dcc-demo`.
  - Cron every minute for the admin delete.
  - No table or staging id or name, no `ACCESS_*`, no secrets.
  - `workers_dev` and `preview_urls` off, one custom domain.
  - E4-AC3 as amended holds.
- **CI and tests:**
  - `5 Browser (party)` runs after build and integration. CodeQL, audit and headers wait for it, and `CI passed` includes it.
  - `.dev.vars` is ignored, and the suite writes its key outside the repo.
- **This-device mode:**
  - The tracker's `doOp` refactor keeps synchronous behaviour: `then` runs before `doOp` returns, and `next()`'s `waiting` guard is false locally.
  - The stage 1 tracker suites in CI and the 104 party checks pass.
  - The `(sample)` suffix is stripped only for display.
- **Accessibility:** axe is clean on both party views at both widths and in both themes. Tap targets for Claim, Release and Reconnect are 44 px. Disabled controls stay in the DOM.
