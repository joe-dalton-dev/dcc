# Tests

Spec-first tests for the DCC Crawler Tools. Every check name starts with the AC id it covers (docs/SPEC.md).

## Run

```sh
node build.mjs && node --test tests/unit/*.test.mjs && python3 tests/e2e/builder/test_builder.py dist/builder.html
```

Cloudflare foundation (workstream E) only:

```sh
node --test tests/unit/worker-*.test.mjs tests/unit/check-headers.test.mjs
node build.mjs && python3 tests/e2e/site/test_site.py dist/site
```

Served mode (F1-AC7): the builder and tracker suites against the pages as the demo serves them, under the demo's E1
headers. `tests/support/serve.py` serves `dist/site` on 127.0.0.1 like a static host (`/builder/` is
`builder/index.html`) and takes the headers from `securityHeaders('demo')` in `src/worker/headers.js`:

```sh
node build.mjs
python3 tests/support/serve.py dist/site --port 8790 &
python3 tests/e2e/builder/test_builder.py --base-url http://127.0.0.1:8790/builder/
python3 tests/e2e/tracker/test_tracker.py --base-url http://127.0.0.1:8790/tracker/
kill %1
```

In served mode there is no `window.claude` stub and no font or CDN routing; PDFs are caught from Playwright's download
event (F1-AC6, `Blob` + `<a download>`); axe is evaluated into the page rather than added as an inline `<script>`; and
every `securitypolicyviolation` event and every request to another origin is recorded and fails the run
(`F1-AC7 ...: zero securitypolicyviolation events`, `F1-AC4 ...: no request to another origin`). With no `--base-url`
the suites run in file mode against `dist/builder.html` / `dist/tracker.html`, as before.

F1 unit tests (no browser): `node --test tests/unit/f1-*.test.mjs tests/unit/samples.test.mjs tests/unit/worker-routing.test.mjs tests/unit/vendor-versions.test.mjs`.
The build checks run `node build.mjs` in a temporary copy of the repository (`tests/support/build-temp.mjs`).

Party server (F3). Unit tests (no runtime) and the Workers integration suite (Vitest in the Workers runtime,
`@cloudflare/vitest-plugin`, config `vitest.config.mjs`, Wrangler config `tests/workers/wrangler.test.json`):

```sh
node --test tests/unit/f3-*.test.mjs
node build.mjs && npx vitest run            # tests/workers/*.test.mjs; add --coverage for the object.js / index.js gates
```

Shapes the spec leaves open (client frames, role names, `authorize`'s view, the session body as text) are pinned in
one place, `tests/support/f3-readings.mjs`. `DCC_F3_WORKER_DIR=<dir>` points the F3 unit tests at another copy of
`src/worker/`. The test Wrangler config uses compatibility date 2026-08-22, the newest the pool's workerd supports.

Live party and usage cap (F4). Unit checks, the Workers usage project (low limits, `Date` faked through the
30 s flush, the 60 s busy cache, the hour and UTC midnight), and the Playwright party suite against `wrangler dev`
with the demo config (it starts and stops the server itself, with a session key made for the run in a temporary
`.dev.vars` outside the repository):

```sh
node --test tests/unit/f4-*.test.mjs tests/unit/worker-config.test.mjs
node build.mjs && npx vitest run --project usage
node build.mjs && python3 tests/e2e/party/test_party.py      # writes reports/test_party.json (with AC4 p95/max)
```

Readings where the spec leaves a shape open: `tests/support/f4-readings.mjs` (U1..U10, usage and check-headers) and
the docstring of `tests/e2e/party/test_party.py` (P1..P11, the party UI and the server command).

Review-F4 lead decisions (SPEC F4, "Lead decisions from review-F4"). Two more Workers projects, `budgets` (far-away
limits: per-party, per-socket and site-wide budgets, the HMAC creation and lockout keys) and `meter` (low rows-written
limit: what Usage counts, the busy flag on a daily-limit error and across a Party's eviction), with shared helpers in
`tests/workers/f4-review.mjs`; the party suite's `(review-F4)` sections (M4, M5, L1, L2). Page-script coverage
(decision 7): the served builder and tracker suites and the party suite collect Chromium V8 coverage
(`tests/support/v8cov.py`, one file per process in `reports/v8cov/`); the gate merges them:

```sh
node build.mjs && npx vitest run --project budgets --project meter
python3 tests/support/page_coverage.py     # after the served builder, tracker and party suites; writes reports/page-coverage.json, exit 1 under 80%
```

DM board (SPEC H4). Unit checks (registry, panels.json and panel files, the "DM board" section of
docs/TRACKER-UI.md, ESLint sinks on src/board, the built page, `/b/<id>` on the demo) and the browser suite against
`wrangler dev` with the demo config (it starts and stops the server itself, like the party suite). The suite appends
test panels to the served `board.js` (Playwright route) to check the panel contract and error boxes; readings B1..B12
are in its docstring, H1..H5 at the top of the unit file:

```sh
node --test tests/unit/h4-board.test.mjs
node build.mjs && python3 tests/e2e/board/test_board.py      # writes reports/test_board.json and reports/board-shots/
```

Demo idle deletion (H6). Three Workers projects: `idle` (the demo with `IDLE_MS` one hour: deletion, activity
moving the job, the usage meter on the shared alarm), `idle-table` and `idle-staging` (APP=table with `IDLE_MS` set and
a local D1: the idle job is never scheduled), plus the 90-day default in the demo project and the config guard. Readings
I1..I6 are in the headers of `tests/workers/idle/idle.test.mjs` and `tests/workers/idle-table/table-idle.mjs`:

```sh
node --test tests/unit/h6-config.test.mjs
node build.mjs && npx vitest run --project idle --project idle-table --project idle-staging
node build.mjs && npx vitest run --project demo tests/workers/h6-idle-default.test.mjs
```

Party Tracker (workstream B) only:

```sh
node --test tests/unit/play.test.mjs                                   # DCCPlay rules (src/rules/play.js)
node build.mjs && python3 tests/e2e/tracker/test_tracker.py dist/tracker.html
```

`scripts/test.sh` runs every suite, the tracker ones included.

The tracker's axe-core check (N2, 390 px, light and dark) loads `vendor/node_modules/axe-core/axe.min.js` if present, else the copy bundled with `pip install --break-system-packages axe-playwright-python`; without either, that check fails and says so. Round-2 checks carry the review/verify finding id (`R-B1` … from reports/review-B.md, `V-B1`, `V-N1` … from reports/verify-B.md).

Node 22 note: `node --test tests/unit/` (a bare directory) is treated as a module path and fails; use the glob above
(or plain `node --test`, which finds `**/*.test.mjs`).

Private table, H1 (table app, accounts and config). Needs the D1 migrations in `migrations/` (workstream L's
`0001_baseline.sql` and H's `0003_table.sql`): the Node tests run them in `node:sqlite` (`support/d1-sqlite.mjs`),
the Workers project `h1` applies them to a local D1 (`workers/h1/apply-migrations.mjs`, wired in `vitest.config.mjs`).
Readings where the spec is open are at the top of each file (R1..R4, A1..A5, T1..T6, W1..W3, and the browser R1..R6).

```sh
node --test tests/unit/h1-*.test.mjs tests/unit/worker-config.test.mjs tests/unit/f3-static.test.mjs
node build.mjs && npx vitest run --project h1
node build.mjs && python3 tests/e2e/table/test_table_home.py     # writes reports/test_table_home.json
```

Credit, fan-project notice and rules gate (workstream N):

```sh
node --test tests/unit/n4-content-scoped.test.mjs              # N4-AC1 scoped allows (`in`) and the real denylist
node build.mjs && python3 tests/e2e/site/test_notice.py        # N1..N3 in the browser, N4 title rule; reports/test_notice.json
```

`test_notice.py` serves `dist/site` with the demo's E1 headers and opens every page without the gate key; its readings
(R1..R11) are in its docstring. Every other browser suite pre-sets `localStorage["dccRules.v1.owned"] = "1"` before page
scripts run (N3-AC4) through `tests/support/rules_gate.py`. Over http, `install()` adds it as each context's first
init script. In file mode (lead decision 11 Dec, Workstream N) no init script touches file:// storage, since Chromium
sometimes drops it on reload then: `install()` sets the key with `page.evaluate` on a throwaway file:// page when the
context is made, and a `goto()` or `reload()` that finds it missing (a suite cleared storage) sets it and reloads once.
`pass_gate(page)` ticks and continues where storage is unavailable. The board and the table home are checked too
(Phase 3); the table home's GET /api/me is answered from a fixture (reading R12), since the static server has no API.

## What is here

| Path | What it checks |
|---|---|
| `unit/rules.builder.test.mjs` | `src/rules/rules.js` API from docs/ARCHITECTURE.md: Table 1, Table 14, `stats`, `derived`, `skills`, dead ends (`heldOutside`, `clash`, `deadEnd`, `stageWarning`), `attackLine`, `problems`, `UNTRAINED_NOTE`, DCC5 `encode`/`decode` |
| `unit/y-animal-questions.test.mjs` | Y1-AC1 to AC5: `ANIMAL_QUESTIONS` / `ANIMAL_MEASURES` shapes, `questions(p)` / `measures(p)`, stats for an animal with `aq: 1` leaning each stat (both paths), `aq` in `encode`/`decode` (kept only with `an: true` and `aq: 1`; golden crawlers unchanged), `DCCPlay.fromCode`. Readings Y-R1..Y-R3 at the top |
| `e2e/builder/test_y_animal_questions.py` | Y2-AC1 to AC4 (file and served mode, `reports/test_y_animal_questions.json`): question and measure steps against the page's own `DCCRules` sets, the path buttons' animal text, Human/Animal switching clearing answers and `"aq":1` in the party code, the two animal tables in the Rules view. Readings Y-B1..Y-B4 in its docstring |
| `unit/play.test.mjs` | `src/rules/play.js` (DCCPlay) API from docs/ARCHITECTURE-TRACKER.md: dice and typed dice, difficulty, degrees (natural 20/1), checks (modifier, standing, untrained), damage (Table 14, natural 20 doubles only the base die, Amazing + Floor, untrained 1 + STR, no stat for Handgun), `applyDamage` (B3-AC2 examples, resist/vuln/immune, DR), `evadeDamage` before DR, Dying, heal, rests (mana caps, injuries cleared), `spendMana`, `fromCode` vs the golden crawlers, `derive` bands and enhanced stats, DCT1 export/import (hostile and oversized input), `upgrade`, `sameCrawler`, immutability. Dice are a sequence-based fake rng or typed values |
| `unit/content.c1.test.mjs` | C1-AC2: `DCCPlay` exports no potion table and no drink function (every exported key checked by name); `heal` and `restoreMana` keep their caps (10 slots, 0..max mana, 1 slot ends Dying) |
| `unit/check-content.test.mjs` | C2-AC1 to AC9: runs `node scripts/check-content.mjs` as a child process against the fixture denylists and trees in `content/fixtures/` (output format, exit codes 0/1/2, case, whole words, spaces vs tabs/hyphens, line by line, `allow`, `only`, `exclude`, missing paths, binary and other extensions, `--denylist`/`--root`, direct files); then the real check on the repository (AC8) and the shape of `content/denylist.json` (AC9). `DCC_CONTENT_SCRIPT` points it at another implementation |
| `unit/worker-headers.test.mjs` | E1-AC1 to AC3: `securityHeaders(site)` (src/worker/headers.js) is exactly the spec's eight headers, plus `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow` on table and staging; through `createHandler` every status (200, 304, 403, 404, 405, 500, 503) carries them, values from the assets binding are replaced, and no `Access-Control-*` header appears, even with `Origin` |
| `unit/worker-handler.test.mjs` | E2-AC1 to AC5 and the handler side of E3 through `createHandler(deps)` and the default export (src/worker/index.js): order of checks (Access, method, maintenance, asset), 405 with `Allow`, maintenance 503 with `Retry-After` and the `/maintenance.html` body (only the exact value `on`), unknown `SITE` 500 with no asset fetched, generic bodies that echo nothing, token only from `Cf-Access-Jwt-Assertion`, missing Access config 403, demo ignores Access. `env.ASSETS` is a recording fake |
| `unit/worker-access.test.mjs` | E3-AC1 to AC6: `verifyAccessJwt` and `createKeyStore` (src/worker/access.js) with real RSA keys made by `crypto.subtle` and tokens signed in the test: every AC2 condition and each refusal on its own (alg, kid, signature, impostor key, iss, aud string/array, exp, nbf/iat 60 s, malformed base64url/JSON, part count, non-strings), key-set caching (10 min, unknown kid at most once per 60 s, failed or malformed fetch fails closed), through the handler too, and a console spy for AC6. `now()` is injected (fixed in 2031) |
| `unit/worker-config.test.mjs` | E4-AC1 to AC5: `wrangler/{demo,table,staging}.json` read as JSON: names, `main`, `vars.SITE`, `workers_dev`/`preview_urls` off, one custom-domain route each, `assets` (directory resolved from the config's folder to `dist/site`, `ASSETS`, `run_worker_first`), no table binding or id in the demo, the right D1 per site, the Access vars; E4-AC3 as amended for F4 (the demo's own PARTY/USAGE and migration v1 only) and the F4 demo vars (APP demo, ORIGIN, USAGE_LIMITS, BUSY_SHARE 0.8, the admin cron). AC6 (dry-run deploy in CI) is not covered here |
| `unit/check-headers.test.mjs` | E1-AC4: runs `node scripts/check-headers.mjs <url> <site>` against a local `node:http` server on 127.0.0.1: exit 0 with the right headers, 1 naming each missing or wrong header (and an `Access-Control-Allow-Origin`), 2 on bad arguments, unknown site or connection refused. Expected headers come from `securityHeaders` (imported). `DCC_CHECK_HEADERS_SCRIPT` points it at another implementation |
| `unit/f1-build.test.mjs` | F1-AC1: `node build.mjs` (in a temp copy) writes every file AC1 lists, the six fonts byte-identical to `@fontsource`, `js/dcc-rules.js` joining rules, play and samples verbatim and in order (and running as a classic script), `dist/lib/dcc-rules.mjs` importing as an ES module with `DCCRules`, `DCCPlay`, `DCCSamples`; A8-AC1 on the single-file `dist/builder.html` |
| `unit/actions.test.mjs` | F2-AC1 to AC7 (and the B ACs the op table names): `src/rules/actions.js` (`DCCActions`) `applyOp`, `newState`, `OPS`. Every op type, happy path and each refusal code, compared with `DCCPlay` (stage 1 behaviour); input never mutated; `version` +1 and `ver` per applied op, `stale` for every crawler op; log 50 / undo 20 per crawler, `by`; a player's undo; caps (12 crawlers, 4 codes); AI Favor never awarded automatically, Popularity never below 0; a seeded property test (mulberry32, seeds printed) over random op sequences; determinism with `Math.random` and `Date.now` replaced. Readings where the spec is open are named at the top of the file (`CONTRACT`, `TYPED_DMG`). `DCC_ACTIONS_PATH` points it at another implementation |
| `unit/f2-build.test.mjs` | F2-AC8: in a temp build, `js/dcc-rules.js` and `lib/dcc-rules.mjs` hold the four rules files in order, define/export `DCCActions`, and the module's `applyOp` matches `src/rules/actions.js` on a fixed seeded sequence (`support/f2-fixed.mjs`) |
| `support/f2-fixed.mjs` | F2-AC8: the fixed op sequence on the three samples, run in Node (unit) and in the page (tracker suite) |
| `unit/samples.test.mjs` | F1-AC9: `src/rules/samples.js` (`DCCSamples`): exactly three `DRAFTS` (Dana, Marcus, Sam), `codes()` = `DCCRules.encode(DRAFTS[i])`, each decoding to the same crawler as `golden/samples_golden.json` (the stage 1 builder's samples), finished and importable by `DCCPlay.fromCode` |
| `unit/worker-routing.test.mjs` | F1-AC8 through `createHandler` with a fake `ASSETS` holding `dist/site` (`siteAssets` in `support/worker-fixtures.mjs`): `APP=demo` serves `/`, `/builder/`, `/tracker/` and their files (demo and staging); `APP=holding` serves `holding.html` at `/`, `site.css`, `favicon.svg`, `/fonts/*`, `maintenance.html` and 404 for the rest (demo and table); E1, E2-AC2/AC3 and E3 on those routes; APP missing or unknown never serves the tools (test writer's reading: fail safe as holding) |
| `unit/f1-eslint-sinks.test.mjs` | F1-AC3: ESLint (the repo config, node API `lintText`) refuses `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `srcdoc` and a script element's `.src` in the page files and allows them in `src/shared/dom.js`. Fixtures in `fixtures/f1-ac3/` (`.txt`, so they are never linted as tests) |
| `unit/f3-tokens.test.mjs` | F3-AC1/AC2/AC5/AC15: `src/worker/tokens.js`: secrets (16 random bytes, base64url, from `crypto.getRandomValues`), SHA-256 hex, `safeEqual`, session key, `signSession`/`verifySession` (format, HMAC, tamper, other party, other key, unknown role, never throws, valid 7 days later), cookie name and attributes, `clearCookie` |
| `unit/f3-schema.test.mjs` | F3-AC11..AC14: `src/worker/schema.js`: 128 KiB in UTF-8 bytes checked before `JSON.parse`, frames, every op type, strict objects, opId, cid/base, every range the op table states, codes per import and their lengths, session body |
| `unit/f3-authz.test.mjs` | F3-AC10: `authorize(actor, op, view)`, every role x every op type x own / other / unclaimed / missing crawler |
| `unit/f3-routes.test.mjs` | F3-AC2/AC3/AC5/AC10 through `createHandler` with a recording fake `env.PARTY`: Origin, Content-Type, 4 KiB, id shape, all before any lookup; cookie checks; X-DCC-* from the cookie only, never the client's; `/p/<id>`; E1 |
| `unit/f3-static.test.mjs` | F3-AC17 (console calls with fixed messages only), AC11 (no `Math.random`/seed in `src/worker/`), AC16 (admin script refuses bad ids with nothing called; runbook), staging and table Wrangler bindings |
| `workers/*.test.mjs` | F3-AC1..AC17 end to end in the Workers runtime through `SELF` and the Party object: create, exchange, link reset, cookies, delete, WebSocket snapshot/ack/event, stale, dedupe and replay, authorize, server dice, schema on every frame, crafted codes, every cap, restart (`evictDurableObject`), hibernation (a fresh `Party` instance on the same state), console capture. Helpers in `workers/helpers.mjs`; `workers/entry.mjs` re-exports the Worker |
| `unit/f4-static.test.mjs` | F4-AC1 (the "Party mode" section of docs/TRACKER-UI.md: every party testid and `window.__dccParty`), F4-AC10 (`src/site/busy.html`: busy, back tomorrow, E5-AC2 rules), F4-AC11 (the runbook items) |
| `unit/f4-check-headers.test.mjs` | F4-AC11: `check-headers.mjs` passes on an `/api` error response (Cache-Control no-store, no-transform) and still checks pages as before; also on the Worker's own `/api` 401 headers |
| `workers/usage/*.test.mjs` | F4-AC9, AC10 in the Workers runtime with low limits: flush every 50 requests or 30 s, Party message and row counting, one Usage row per metric per UTC day, the busy flag cache, busy at BUSY_SHARE x a limit and on a daily-limit error, 503 `busy.html` with Retry-After to 00:00 UTC and its own files served, `busy` on creation and upgrades, sockets closed 4029, 10 creations per address per hour (hashed) |
| `e2e/party/test_party.py` | F4-AC2..AC8 (and AC1's hook, AC11 on the live server): two or more browser contexts against `wrangler dev -c wrangler/demo.json --local`: start, links, fragment, join, claim, read-only, latency (p95/max), stale, reconnect and resend, browser and server restart, GM link, link resets, delete, markup names, CSP, console, axe at 390/1200 light and dark |
| `unit/h4-board.test.mjs` | H4 without a browser: `DCCBoard.register`/`panels()` (id pattern, duplicates, roles/apps and their defaults, mount) in a `vm` context; `panels.json` vs `src/board/panels/*.js`, one panel per file, `roster` and `members` GM panels on both apps; AC1 the "DM board" section (testids, `window.__dccBoard`, `dccBoard.v1.layout`); AC8 ESLint sink rules on src/board, no eval; the temp build writes `board/index.html` and its scripts (byte copies, F1-AC2 rules); `/b/<id>` on the demo serves the page under E1 with no party lookup |
| `e2e/board/test_board.py` | H4-AC2..AC8 against `wrangler dev -c wrangler/demo.json --local`: mounting by roles/apps/order in sections with heading and collapse, the ctx contract (keys, frozen, deep-frozen state, subscribe per snapshot/event, unsubscribe, send resolves/rejects, opId), panel-error for a panel failing in mount or a callback, roster cards and quick actions (ops sent), two-device latency (<= 1 s), `roster-open`, demo members (invite link and reset), player `board-gm-only`, stranger `signed-out`, layout at 390/900/1200 and `dccBoard.v1.layout`, markup names, axe light/dark, 44 px, CSP, unmount on leaving |
| `support/f4-readings.mjs` | F4: readings for the usage tests and check-headers (U1..U10) |
| `support/f3-readings.mjs` | F3: the readings where the spec leaves a shape open, the op table, one example per op type |
| `support/serve.py` | F1-AC7: the served-mode static server (stdlib), with the demo E1 headers from `src/worker/headers.js` |
| `support/build-temp.mjs` | Runs `node build.mjs` in a temporary copy of the repository for the unit tests |
| `golden/samples_golden.json` | The three builder sample drafts as stage 1 held them (F1-AC9 golden) |
| `support/worker-fixtures.mjs` | Shared Worker test helpers: the E1 values from the spec, RSA key and JWT helpers, a fake Access certs `fetch`, a fake `env.ASSETS` |
| `e2e/site/test_site.py` | E5 (with E1's policy) and F1-AC1/AC2/AC4/AC9/AC10: serves `dist/site` through `support/serve.py` and opens `holding.html` and `maintenance.html` (E5), and `/`, `/builder/`, `/tracker/` (F1: home links, rendered-DOM scan, no `claude:search` meta in any served page, the content check on `dist/` for the game name) in headless Chromium at 1200 and 390 px, light and dark, offline: page text, Bungee and Barlow load (`document.fonts`), zero CSP violations (`securitypolicyviolation`), nothing from another origin, no sideways scroll at 390, zero console errors, axe-core with no violations, light and dark differ; static checks (no inline script/style, no `style=` or `on*=`, no absolute URLs in HTML or CSS); the content check on `dist/site` (AC3); a licence file beside the fonts in `src/site/fonts/` (AC5). Writes `reports/test_site.json` and `reports/site-shots/` |
| `unit/g1-static.test.mjs` | G1-AC1..AC4, AC7, AC8 without a browser: the temp build writes `tour/index.html`, `tour.css` and the images; no `<script>`, F1-AC2 rules; page structure (lang, one h1, stylesheets, favicon, "about 5 minutes", 6 to 8 `tour-step`s each with h2, text, img and a `tour-try` link to `/builder/` or `/tracker/`, a link to `/`); images (alt, width/height = PNG/WebP header size, under `/tour/img/`, lazy after the first step, 1600 px, 250 KB / 2 MB decimal, no orphans in `src/site/tour/img/`); the home page `home-tour` link; check-content on `dist/`, README.md, docs/SHOWCASE.md and no table/staging host; README/SHOWCASE headings, links, a tour image, every relative link resolving. Readings R1..R6 at the top of the file |
| `unit/g1-routing.test.mjs` | G1-AC6 through `createHandler` with its own fake ASSETS (SITE_FILES plus the tour): APP=demo serves `/tour/`, `tour.css`, an image (demo, staging) with E1; 405, maintenance, Access on `/tour/`; APP=holding 404 for the tour |
| `e2e/site/test_tour.py` | G1-AC5 (and AC1, AC4 in the browser): `/tour/` served by `support/serve.py` with the demo headers, offline, at 1200 and 390 px light and dark: 200, every image loads, same-origin links 200, axe, no sideways scroll, console, CSP events, other origins, `a.go` and `tour-try` links at least 44 px; the home page tour link opens `/tour/`. Writes `reports/test_tour.json` |
| `unit/h1-config.test.mjs` | H1-AC1, AC2: `wrangler/table.json` and `staging.json` (APP table, own ORIGIN, PARTY only, table v1 [Party], staging v1 kept plus Usage deleted, D1 with `migrations_dir`, no USAGE/USAGE_LIMITS/BUSY_SHARE/SESSION_KEY/IDLE_MS/GM_EMAILS); the demo config unchanged; no demo origin in table/staging; no cross ids |
| `unit/h1-accounts.test.mjs` | H1-AC3..AC5 on `src/worker/accounts.js`: `identity`, `isGm`, `touchUser`, `roleIn`, `partiesOf`, `audit` against `support/d1-sqlite.mjs` |
| `unit/h1-table.test.mjs` | H1-AC3..AC7 through `createHandler` with APP=table: unusable emails 403 everywhere, users row on first request, nothing written within the hour (injected clock), `/api/me`, GM_EMAILS (case, spaces, missing, never leaked), pages and 404s, a party with no D1 rows 404 with no object call; the demo never touches `DB` |
| `support/d1-sqlite.mjs` | A D1 stand-in on `node:sqlite` with the repository's migrations, foreign keys on, a statement log (`writes()`), and `seedParty` |
| `workers/h1/*.test.mjs` | H1-AC3..AC7 in the Workers runtime (project `h1`): real local D1, faked `Date` for the hourly rule, pages equal to their `dist/site` files and every referenced file served, the table home script (`/api/me`, `DCCDom.html`, no HTML sinks), a Phase 2 party written into a Party object answering 404 with its storage unchanged |
| `e2e/table/test_table_home.py` | H1-AC6 page half: `/table/` served by `support/serve.py`, `/api/me` from fixtures: parties listed with links to `/p/<id>` or `/b/<id>`, "New party" for a GM only, a markup name as text, builder and library links, CSP, console, other origins, axe at 390/1200 light and dark |
| `content/fixtures/` | Fixture denylists and file trees for the content check. Invented terms only (Zorbulon, Quaxle Tonic, Glimmerwick, and the spec's generic "rat"); the real denylist excludes this folder |
| `e2e/tracker/test_tracker.py` | The built tracker in headless Chromium at 1200×900 and 390×800, through the `data-testid`s in docs/TRACKER-UI.md and `window.__dccTracker` (`setRng` makes dice deterministic): B1–B20 and C1 by AC id, N1 (light/dark screenshots in `reports/tracker-shots/`), N2 (44 px targets, labels, focus), N4 hostile input, N5/B11 reload and blocked storage, N6 (< 200 ms), N8 console errors; F2-AC6 (a spy on `DCCActions.applyOp`, set by an init script, sees each UI change as its op type), F2-AC5 (`by` on log entries), F2-AC8 (the fixed sequence gives the same result in the page as in Node) |
| `e2e/builder/test_builder.py` | The built page in headless Chromium at 1200×900 and 390×800: the 5 golden crawlers end to end (preview, text sheet, party code, PDF), dead-end and back-edit scenarios, animal combat, roll button, party and rules tabs, PDF without a downloads API, hostile names, a seeded random sweep, console errors |
| `golden/builder_golden.json` | The 5 golden crawlers (v1 draft shape) with hand-computed expected values from docs/RULES.md, plus open questions |
| `support/common.py` | Offline Playwright setup: fonts, PDF libraries, downloads stub (`window.__saved`) |
| `support/v1_rules_shim.cjs` | Test-only: exposes the v1 page's rules code under the DCCRules names, to compare v1 with the spec |

## Options

- E2E: `DCC_SEED` (default 20261208, printed at the start) and `DCC_SWEEP_N` (builds per path/species combo and viewport, default 15).
- Unit tests against v1: `DCC_RULES_PATH=tests/support/v1_rules_shim.cjs node --test tests/unit/*.test.mjs`.
- E2E against v1: `python3 tests/e2e/builder/test_builder.py prior-art/builder-v1-published.html`.

## Output

- `reports/test_tracker.json`: same shape; every tracker check id ends with `@1200` or `@390`. Exits 1 if anything failed.
- Unit tests against another play module: `DCC_PLAY_PATH=path/to/play.js node --test tests/unit/play.test.mjs`.

- `reports/test_builder.json`: `{"suite", "passed": [...], "failed": [{"id", "detail"}]}`; the script exits 1 if anything failed.
- `reports/pdf/`: every downloaded PDF, a PNG per page for human review, and `*-source.json` (what each PDF page held, read from its HTML just before it was drawn).

## Notes for reviewers

- PDF values are read from the page's own HTML at the moment `html2canvas` draws it (the PDF itself is an image). Page counts and sizes come from the PDF file (pypdf).
- "Cut off" (A6-AC2) means a text cell whose content is wider or taller than its box, or any element outside the page box.
- The tracker half of A8-AC2 is a TODO until workstream B exists.

Table parties, H2 (with the table half of H4-AC7 and the H7 checks on the H2 routes). Unit checks for `assign` and the
amended player `import` in `authorize`, and the `assign` op and table bodies in `schema.js`
(`tests/unit/h2-authz-schema.test.mjs`; `tests/unit/f3-authz.test.mjs` amended for H2-AC6); the Workers project `h2`
(APP=table, local D1, its own GM_EMAILS; readings R1..R12 in `tests/workers/h2/h2.mjs`) plus the demo half of H2-AC6
in the `demo` project (`tests/workers/h2-demo.test.mjs`); and the table browser suite against `wrangler dev` with a
test-only Access setup (`tests/e2e/board-table/`: `wrangler.test.json`, `access-entry.mjs` and `access-fetch.mjs` serve
a key set made for the run by `access-keys.mjs`; readings BT1..BT9 in the suite's docstring). It starts and stops the
server itself and writes V8 coverage for `page_coverage.py` (suite `test_board_table`):

```sh
node --test tests/unit/h2-authz-schema.test.mjs tests/unit/f3-authz.test.mjs
node build.mjs && npx vitest run --project h2
node build.mjs && npx vitest run --project demo tests/workers/h2-demo.test.mjs
node build.mjs && python3 tests/e2e/board-table/test_board_table.py   # writes reports/test_board_table.json
```
