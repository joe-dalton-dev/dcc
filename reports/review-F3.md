# Review F3: party server (Phase 2, slice F3)

Reviewer: an independent agent that wrote none of this code. Scope: `git diff 6a06c85 2223084`, which covers `src/worker/{tokens,schema,index,admin,usage}.js`, `src/worker/party/{authz,object}.js`, `scripts/admin-delete-party.sh`, `wrangler/staging.json`, `build.mjs`, `.github/workflows/ci.yml`, `vitest.config.mjs` and the tests. I checked it against `docs/SPEC.md` workstreams E and F (decisions, interfaces, party state, routes, protocol, op table, caps, every "Lead readings" and "Lead decisions" paragraph, F3-AC1..AC17 and the F coverage table), `docs/PROCESS.md`, `docs/RUNBOOK.md` and the CLAUDE.md security design. I changed no code or tests. Every run was in a separate worktree (`/tmp/rev-f3` at `2223084`), which I removed afterwards.

## What I ran

| Command | Result |
| --- | --- |
| `npm ci --ignore-scripts`, `(cd vendor && npm ci --ignore-scripts)`, `node build.mjs` | pass |
| `npm run test:unit` | pass (exit 0). Every coverage gate passes, including the new `test:unit:f3` gates: tokens 100/100, authz 100/100, schema 95/95. |
| `npm run test:workers:coverage` | pass: 7 files, 125 tests, 18 s. index.js 100/100, object.js 98.9 lines / 92.3 branches, admin.js 100, usage.js 0 (not gated, see L9) |
| `npm run check:wrangler` | pass. The demo binds only `ASSETS`, `SITE` and `APP=holding`. The table binds `DB` (dcc-table), Access and `APP=holding`. Staging binds `PARTY`, `USAGE`, `DB` (dcc-staging), Access, `APP=demo` and `ORIGIN`. |
| `wrangler dev -c tests/workers/wrangler.test.json --local` (demo app with the party bindings and the test-only SESSION_KEY), driven by hand with curl | M1 and M2 reproduced (below). A client-sent `X-DCC-Role: gm` / `X-DCC-Seat` / `X-DCC-Epoch` on `/me` got 401. `Origin: https://dcc.joedalton.us/` (trailing slash) got 403. The create response carries `Cache-Control: public, …` on the demo site (L1). |

## Findings, highest severity first

No High findings. I found no authz bypass, no way to forge or replay a cookie, no CSWSH, no internal-header injection, and no secret in any log (see "Checked and fine").

### M1 (medium): anyone who knows a party id can lock everyone out of that party's links, the GM included, and nothing clears the lockout

- **Where:** `src/worker/party/object.js:205-216` (`exchange`). The lockout check at line 211 comes before the comparison at line 213. `resetLink` (`object.js:241-271`) never clears `meta.fails`.
- **What:** the failed-exchange window is per party and shared by both kinds (`gm` and `join`). It is checked before the secret is compared. After 20 wrong guesses in an hour, every exchange gets 429, even one with the right GM secret. The party id isn't secret: it's in both links and in `/p/<id>`, so every invited player has it, and so does anyone they forward the invite to. One `curl` loop of 20 requests an hour, from anyone, keeps a party closed to new devices indefinitely. A GM who has lost their cookie can't get back in, and a reset of either link doesn't help.
- **Reproduced (wrangler dev):** I created a party and sent 20 `join` exchanges with `secret: "x"`. The next exchange, with `kind: gm` and the **correct** GM secret, got `429 {"error":"rate"}`. The GM then reset the invite link (200). The correct GM secret still got 429.
- **Why it matters:** the secrets are 128-bit, so the lockout adds nothing against guessing. What it adds is a cheap denial of service on the one recovery path the demo has, which has no sign-in.
- **Fix (needs a lead or GM decision, because it touches F3-AC2 and the caps table):**
  1. Key the miss window per client: a hashed `CF-Connecting-IP` plus the party, as F4-AC9 already plans for party creation, kept in `Usage` or in the party's `meta`. Keep a much higher per-party ceiling only as a storage and cost guard.
  2. At minimum, clear `fails` when the GM resets either link, so the GM has a way out.
  3. Add a test that the correct secret from a different client still works after another client's 20 misses.

### M2 (medium): seats are never reused or reclaimed, so a party fills up and players lose their own crawler

- **Where:** `src/worker/party/object.js:217-229`. Every successful exchange inserts a new seat. Seats are removed only by a link reset (`object.js:257`, `:261`).
- **What:**
  - **Party full:** every exchange, including a second opening of the same link on the same device, adds a seat for good. After 40 seats the party answers `409 full` to everyone, the GM's own link included. One invited player can do this on purpose with 39 requests. It also happens without anyone trying, over the life of a party, as people open the link again or clear cookies. The only remedy is an invite reset, which also signs out every player and releases every claim.
  - **Lost crawler:** a player who has claimed a crawler and opens the invite link again gets a new seat and a new cookie, which overwrites the old one. The old seat still owns the crawler. The player now gets `forbidden` on their own crawler and `taken` on `claim`, until the GM releases it.
- **Reproduced (wrangler dev):** I made 39 `join` exchanges from one client. The 40th exchange, a GM exchange with the correct GM secret, got `409 {"error":"full"}`.
- **Fix:**
  1. When the exchange request already carries a valid cookie for this party (role-compatible and on the current epoch), reuse that seat and re-sign it instead of inserting a new one. The Worker can pass the checked identity in the X-DCC-* headers on `session` too.
  2. When the party is full, evict the oldest player seat that owns no crawler and has no open socket, instead of answering 409.
  3. Never let player seats block a GM exchange: for example, reserve a few seats for the GM role.
  4. Add tests for re-exchange on the same device (crawler kept) and for 40 player seats followed by a GM exchange.
  5. This touches the caps table's "Seats: 40 → 409 full", so it needs the lead to amend that row.

### L1 (low): API responses on the demo site will say `Cache-Control: public`, including the one that carries the secrets

- **Where:** `src/worker/index.js:62-68` (`json` → `finish`), with `src/worker/headers.js:29`.
- **What:** E1-AC5 gives demo responses `public, max-age=0, must-revalidate, no-transform`. In F3 the API runs only on staging (`no-store`), but from F4 the demo will serve `201 {partyId, gmSecret, inviteSecret}` plus `Set-Cookie`, and the cookie-dependent `GET /me`, with `public`. That explicitly permits shared caches to store them. It isn't exploitable today: POST isn't cacheable, and Cloudflare doesn't cache these paths. But it's the wrong signal on secret-bearing responses.
- **Fix:** before F4, amend E1-AC5 so every `/api/` response carries `Cache-Control: no-store, no-transform` on every site, and set it in `party()`. Extend `check-headers.mjs` for the `/api` error response that F4-AC11 checks.

### L2 (low): one cookie can take every connection slot, so a player can keep the GM off the socket

- **Where:** `src/worker/party/object.js:303-304`.
- **What:** the 20-connection cap is per party, not per seat. Any player cookie can open 20 sockets, and then the GM's upgrade gets `429 full`. The GM can recover only by resetting the invite link.
- **Fix:** cap sockets per seat (for example 3, closing the oldest), or reserve slots for the GM role. Add a test for either.

### L3 (low): a player can make their log entries read "by GM"

- **Where:** `src/worker/party/object.js:426`. The label is `own.rec.identity.name`, which the player sets with `edit name`, and `by` is that label.
- **What:** a player can rename their crawler "GM", or give it another crawler's name. Their rolls then show `by: "GM"` in every log and event, so the attribution the spec gives (`by` is `GM` or the acting crawler's name) can be spoofed.
- **Fix:** add a role flag to log entries and events (for example `gm: true`) and have the client show that, not the text. Or have the reducer refuse a crawler name equal to `GM`, case-insensitively. Add a test either way.

### L4 (low): the admin delete script leaves the secret behind if it is interrupted, and accepts `demo` before the demo can use it

- **Where:** `scripts/admin-delete-party.sh:27-32`, `src/worker/admin.js:9-10`.
- **What:**
  - **Interrupted run:** a Ctrl-C or a failure during the 150-second wait leaves `ADMIN_DELETE_PARTY` set. Every later cron run then calls that object (harmless, since party ids are never reused, but it's 1,440 Durable Object requests a day until someone notices).
  - **The `demo` target:** the script accepts `demo` today. Running it against the production demo would make two new production deployments (secret put and delete), outside the approval-gated deploy flow, for a Worker that has no cron and no `PARTY` binding yet. That does nothing useful, and CLAUDE.md requires the GM's approval before any deploy.
  - **Silent malformed secret:** a secret set with a trailing newline (`echo id | wrangler secret put`) fails the id regex silently, with no log line.
- **Fix:**
  1. Add `trap 'npx wrangler secret delete ADMIN_DELETE_PARTY -c "$config" --force' EXIT` after the put.
  2. Refuse `demo` until F4 adds its bindings and cron, with a message saying so.
  3. In `adminDelete`, log a fixed `admin delete: secret is not a party id` when the secret is set but malformed.
  4. In the runbook, note that the every-minute cron counts toward the daily request quota (about 1,440 a day per site).

### L5 (low): with the rules not yet loaded, frame order isn't guaranteed

- **Where:** `src/worker/party/object.js:60-64`, `:341-344`.
- **What:** `webSocketMessage` awaits `loadRules()` before the synchronous handler. `rules` is set only after the import resolves. Until then, each frame that arrives on a cold isolate starts its own `import()` and awaits it. The input gate doesn't hold delivery during a module import (it isn't storage), so in-order application relies on those promises resolving in arrival order. That probably holds in workerd today but isn't guaranteed. It matters only on the first frames after an isolate start, which is exactly when a reconnecting client resends its unacknowledged ops.
- **Fix:** cache the promise, not the module (`rulesP ||= import(...)`), so every frame chains on one promise. Or load the rules once in `fetch`/the constructor with `ctx.blockConcurrencyWhile`.

### L6 (low): `SESSION_KEY` length isn't checked

- **Where:** `src/worker/tokens.js:45-47`, `src/worker/index.js:113-116`.
- **What:** HMAC accepts any key length, so a mistyped short key (a few bytes) works silently. A missing or empty key fails closed: I traced it to a 500 on every API call, which is right.
- **Fix:** in `importSessionKey`, reject keys shorter than 32 bytes, so the Worker answers 500, and add a unit test. Optionally add a staging smoke check that `POST /api/parties` isn't a 500 after deploy, to catch an unset secret.

### L7 (low): a GM link reset closes the caller's own sockets with 4001 "signed out"

- **Where:** `src/worker/party/object.js:265`, pinned by `tests/workers/f3-http.test.mjs:368`.
- **What:** the caller keeps its seat and gets a new cookie, but its open socket closes with the "signed out" code. If the F4 client follows the spec literally, it will show `signed-out` on the device that just did the reset. This matches the AC4 wording ("every socket that used it"), so it isn't a bug in F3.
- **Fix:** for F4, either close the caller's sockets with a different code (for example 4002 "reconnect"), or have `party.js` reconnect silently after a reset it made itself. Record the choice in TRACKER-UI.

### L8 (low): maintenance mode doesn't stop open sockets

- **Where:** `src/worker/index.js:158-161`. The Party object never sees `MAINTENANCE`.
- **What:** new requests get the 503 page, but sockets opened before maintenance keep applying ops. That may be fine, but neither E2-AC3 nor the F3 lead decision says so.
- **Fix:** have the lead state the intended behaviour. If maintenance should freeze play, close sockets with a fixed code, as F4 already plans for busy (4029).

### L9 (low): two coverage and tooling points

- **Coverage gate missing:** the F coverage table lists `usage.js` at 90% under Vitest. `vitest.config.mjs:36` comments that gate out "until F4" (usage.js is at 0% today). That is reasonable, but it is a coverage deviation recorded only in a code comment. PROCESS asks for such changes to be stated. Add a line to the F3 lead decisions.
- **Package renamed:** `@cloudflare/vitest-pool-workers@0.23.0` prints that it has been renamed to `@cloudflare/vitest-plugin` and gets no further updates. Plan the switch, through Renovate, before F4 adds the party browser job.

## Checked and fine

- **Secrets:**
  - `newSecret` is 16 bytes from `crypto.getRandomValues`.
  - Only SHA-256 hashes are stored (`object.js:166-187`), and the secrets are returned once (`create`, `resetLink`).
  - `safeEqual` compares hashes and depends only on the lengths. Non-strings are never equal.
  - The session body is size-checked (4 KiB) before parsing, and is strict zod (`kind`, `secret` ≤ 128).
  - A miss writes nothing but the miss timestamp. A miss on a party that doesn't exist writes nothing.
  - Refused requests (bad Origin, content type or size) never reach the object, so they don't count as misses.
- **Cookie:**
  - Name `__Host-dcc-<id>` with `Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=34560000`.
  - The HMAC covers version, partyId, role letter, seat and epoch.
  - `verifySession` checks the shape strictly before decoding, uses `crypto.subtle.verify` (constant time), never throws, and refuses another party, another key, an unknown role, or a tampered seat or epoch.
  - The object checks seat, role and epoch against `seats` and `meta` on every HTTP call and on every frame (`object.js:125-134`, `:379-383`). An old cookie after either reset, or a GM device dropped by a GM reset, is refused, and its sockets close 4001.
- **Origin and CSWSH:**
  - Exact `Origin === env.ORIGIN` on every POST, DELETE and the WebSocket upgrade, before the content type, body, cookie or any lookup. A missing `ORIGIN` refuses everything.
  - `GET /ws` without `Upgrade: websocket` matches no route. `HEAD`, `OPTIONS`, `PUT` and `PATCH` on `/api/` get 405 JSON.
  - No `Access-Control-*` header is ever sent: `finish` strips them.
- **X-DCC-\* headers:**
  - The Worker builds a fresh `Headers` for the object call, so client headers (cookies, X-DCC-\*) are never forwarded. Unit test `f3-routes` line 308, and my curl.
  - `finish` strips every `X-DCC-*` from the object's answers. `X-DCC-Session` is signed in the Worker only.
  - The object's `admin-delete` action can't be named by any HTTP route: the action comes from the route table, never from the path.
- **Authz:**
  - `authorize` takes role and seat only from the attachment (set from the Worker-checked cookie).
  - A player can act only on the crawler its seat owns. `claim` requires a player with no crawler and an unclaimed target. Import, remove, release and rename are GM-only, and the GM can't claim.
  - The `role`/`seat` fields in a frame are refused by the strict schema.
  - Claim races can't happen: the handler is synchronous from read to write.
  - Raising AI Favor and undoing another seat's change are refused in the reducer, with the same actor.
- **Validation:**
  - zod `strictObject` everywhere, a discriminated union over exactly the op table, and the byte size checked before `JSON.parse`.
  - Any `__proto__`/`constructor`/`prototype` key at any depth refuses the whole frame.
  - Binary frames are `invalid`. An `opId` is echoed only if it matches the opId regex.
  - Codes are capped per spec. Crawler ids are assigned by the server (`readCode`), never taken from the code.
  - Record growth is bounded by `DCCPlay.LIMITS`: 100 skills, 40 reminders, 20 attacks.
- **Durable Object:**
  - `create` and link resets run in `transactionSync`. Each op runs synchronously from reading meta to `transactionSync(persist + ops insert)`, and the ack is sent after the write (the output gate holds it until durable).
  - No per-connection state lives in memory: the rate bucket and the oversize history are in the attachment.
  - `setWebSocketAutoResponse('ping','pong')` is set.
  - Evict-and-reopen and the fresh-instance tests pass.
  - `persist` writes only what changed (the reducer clones changed log entries in `updEntry`, so identity diffing is safe).
  - The `ops` table is pruned to 1,000 rows. Dedupe is keyed `seat:opId`, and only applied ops are stored (lead decision).
  - Stale `base` is refused by the reducer with no change.
- **Delete:** a GM `DELETE` and the cron both close every socket with 4004, then call `deleteAll()`. Afterwards `/me`, the links and the WebSocket get 404 (meta is gone), and the cookie is cleared. The cron reads only an id that matches `^[0-9a-f]{64}$`, calls `idFromString` in a try (a foreign or uppercase id does nothing), and deletes only that object. A stray secret can't hit another party, because ids are never reused.
- **Logging (AC17):** the only `console.*` calls in `src/worker/` are three fixed strings in `admin.js`. Nothing logs a secret, hash, cookie, key or party id. Staging has `invocation_logs: false`. The integration test captures every console method across create, exchange, reset, WebSocket and delete.
- **E1 headers:** every API answer, the 101 upgrade, errors from the object and the catch-all 500 go through `finish`.
- **Exposure:**
  - Demo and table keep `APP=holding` and have no Durable Object binding. `/api/*` and `/p/*` on them are 404, or 405 for non-GET, before any party code runs.
  - Staging binds its own `PARTY`/`USAGE` and `ORIGIN=https://staging.dcc.joedalton.us`, and its `SESSION_KEY` is a secret: it isn't in `staging.json`, only in the test config, as an obvious test value.
  - E4-AC3 holds for the demo.
- **Dice (AC11):** `rng` comes only from `crypto.getRandomValues`, no route or frame accepts a seed, and the schema has no field for dice, total, kept, natural or degree on an app roll. Typed dice are logged `typed: true`.
- **CI:**
  - New job `4 Integration (Workers)`, after build. Browser jobs now depend on it, and `CI passed` includes it.
  - Actions are pinned by hash, and `contents: read`.
  - The required-check list relies on `CI passed`, so no ruleset change is needed.
- **Build:** the `const require = undefined;` line in `dist/lib/dcc-rules.mjs` is never reached in its temporal dead zone. Every `require` use is behind `typeof DCCRules !== 'undefined' ? … :`, and the globals are defined above it.
- **Tests:** they cover every F3 AC by ID, including:
  - forged X-DCC-\* headers;
  - another player's crawler;
  - a foreign-namespace id;
  - restart, rate, size, seat, connection and opId caps;
  - markup in imported names;
  - 100-op replay;
  - no seat id in any client frame;
  - the cron.

  I found none weaker than the spec, beyond the missing tests noted under M1, M2 and L2.

## Counts

High 0, Medium 2, Low 9.
