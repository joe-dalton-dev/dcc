# Review L1: monster, item and loot library data layer (PR #21)

Reviewer: independent, read-only. Commit reviewed: `8a811c3` (library/l1-data), diff against `origin/main` (`ab57015` merge base).

## Verdict: approve with follow-ups

I found no blockers. The SQL is all prepared, every query is scoped by owner, the validators never threw under any hostile input I tried, and 0001 is byte-for-byte the live v2 schema. 0002 applies cleanly to a live-shaped database. The should-fix items are one deploy check to confirm before merge and two follow-ups.

## What I ran

| Check | Result |
|---|---|
| `npm run lint` | pass (ESLint, Prettier, ruff, content check) |
| `npm run test:unit` | 1276/1276 pass; `library.js` 99.90% lines, 98.43% branches (gate 95/95) |
| `npm run test:workers:coverage` | 285/285 pass, 13 files; `store.js` 95.61% lines, 90.32% branches, 100% functions (gate 90) |
| 0001 vs the live schema | I read `sqlite_master` of `dcc-staging` (read-only SELECT through the Cloudflare API). With `IF NOT EXISTS` removed, 0001 is textually identical to the live DDL for all 10 tables and 4 indexes. Both `dcc-staging` and `dcc-table` have 0 rows in monsters, items, encounters, parties and party_state, 2 rows in schema_version, and no `d1_migrations` table. |
| Local apply on a live-shaped DB | I built a local D1 from the live DDL (no IF NOT EXISTS), added 1 party and 1 party_state row, then ran `wrangler d1 migrations apply dcc-staging --local -c wrangler/staging.json --persist-to /tmp/l1rev`. Result: both migrations applied and `d1_migrations` was created with both names. The party_state row was kept, `party_state.encounter_id` still references `encounters(id)` ON DELETE SET NULL, and `PRAGMA foreign_key_check` is empty. A second run says "No migrations to apply". `migrations_dir: "../migrations"` resolves relative to the config file. |
| Same, with party_state pointing at an encounter | Applies without error. The encounter row is dropped, and `party_state.encounter_id` is set to NULL by the FK action (see S3). |
| Hostile-input probes (node) | I tried 100,000-deep nesting, a 1 MB key, `__proto__` through JSON.parse, a throwing getter, a Proxy whose getPrototypeOf throws, an 8 KiB deep-array share code, and a 9 KB share code. All were refused without a throw and without prototype pollution. Size is checked before base64/JSON decode. |

## Security and data safety (focus 1): no findings above nit

- **SQL:** every statement uses `prepare().bind()`. Table and column names come from the constant `KINDS` map, never from input. `LIMIT ?` is bound. Both cursor values are bound and the query also carries `owner = ?`.
- **Owner scope:** every SELECT, UPDATE, DELETE, COUNT and MAX query carries `owner = ?`. A cursor taken from another owner's list can only move the keyset position inside the caller's own rows.
- **Cap:** the per-owner cap is checked in the INSERT statement itself, so two creates can't both pass it.
- **Ids:** 20 bytes come from `crypto.getRandomValues`, and `b & 31` maps them uniformly to base32 (256 divides evenly by 32), giving 100 bits. Ids are checked against `^p_[a-z2-7]{20}$` before any query.
- **Validators:** only own keys are read (`hasOwnProperty`), output is built from literals, `run()` catches exotic throws, and the string-size check runs before trim.

## Findings

### Should-fix

**S1. Confirm before merging that the staging token can write to D1** (`.github/workflows/deploy.yml:64-70`).
- The new step needs D1 Edit on `dcc-staging`. Deploying a Worker with a D1 binding does not.
- The workflow comment only says the token is "scoped to the three Workers and D1". I could not see the token's permissions: listing tokens was refused in this session.
- If the token has D1 Read only, the first staging deploy after merge fails at this step and the Worker is not deployed.
- Fix: the lead checks the token's permission groups (D1 Edit) before merge, or runs the step once by hand.

**S2. AC10 "no-op on a database that already has v2" has no automated test against the real starting state** (`tests/workers/library/migrations.test.mjs:121-140`).
- The existing test re-runs 0001 after 0002, on a database that 0001 itself created. It never starts from the live DDL (plain `CREATE TABLE`), and it never has a party_state row in place while 0002 drops `encounters`. I proved that case by hand (above), but CI does not.
- Fix (test writer):
  1. Add a second D1 binding with no migrations.
  2. Create the live v2 DDL in it, plus one party and one party_state row (`encounter_id` NULL).
  3. Run `applyD1Migrations`.
  4. Assert: the row is kept, the FK on encounter_id is still there, `PRAGMA foreign_key_check` is empty, and the library tables have the spec columns.

**S3. 0002 destroys data silently if the v2 tables are not empty** (`migrations/0002_library.sql:41-47`).
- The spec says both databases are empty, and I confirmed that today. But nothing enforces it at apply time. If rows existed, the `DROP TABLE` would delete them, and the FK action would null `party_state.encounter_id` without any error (I reproduced this locally).
- This matters when Phase 3 applies the migrations to `dcc-table`.
- Fix (lead, before the table gets the migrations): add a pre-flight step that fails if any of the three tables has rows while 0002 is still pending, for example `wrangler d1 execute dcc-table --remote --command "SELECT (SELECT COUNT(*) FROM monsters)+(SELECT COUNT(*) FROM items)+(SELECT COUNT(*) FROM encounters) AS n"` checked for 0. Or record the empty check in the Phase 3 runbook.

### Nits

- **N1. Exported constants are mutable** (`src/library/library.js:16-104`).
  - The problem: `DCCLibrary.KINDS`, `TIERS`, `LIMITS`, `BENEFIT_TABLES` and the others are the same arrays and objects the validators read. Any script on the page, or any module in the Worker isolate, can widen validation, for example `DCCLibrary.KINDS.push(...)`.
  - The fix: `Object.freeze` them, including the nested ones.
- **N2. An unknown key is echoed at any length in the error `path`** (`library.js:161`).
  - The problem: a 1 MB key gives a 1 MB error path. The 16 KiB body cap on the L-Routes limits this.
  - The fix: cut the echoed key to about 64 characters.
- **N3. A benefit accepts `stat`, `skill` and `text` together, and `kind: 'stat'` with no `stat`** (`library.js:503-505`).
  - The problem: the spec says "`stat` or `skill` or `text`".
  - The fix: decide the rule, then add a check and a test. It is an open question for the lead, not a guess.
- **N4. Store branches are 90.32%, just over the gate.**
  - The problem: the `update` branch for a non-integer or below-1 `version` (`store.js:203-204`) and the cursor branches for bad JSON and bad shape (`store.js:104-106`) are untested.
  - The fix: add tests for both.
- **N5. Some tests accept either of two behaviours.**
  - `store.test.mjs:366-372`: for out-of-range limits, the test accepts clamping or `invalid`.
  - `store.test.mjs:246-251`: for a client `id`, the test accepts `invalid` or an ignored id.
  - The fix: the code has chosen `invalid` in both cases, so pin that.
- **N6. `library.js` shows 0% in the Workers coverage report** (`vitest.config.mjs:46`).
  - The problem: the coverage include `src/library/**` pulls in `library.js`, which no Workers test covers, so the report's "All files" total is misleading.
  - The fix: include only `src/library/store.js`.
- **N7. Owner is compared exactly, so case matters** (`store.js:65`).
  - The fix: the lead's L-Routes should lower-case the verified Access email before calling `libraryStore`, so one GM never ends up with two libraries.
- **N8. Paging can skip or repeat a row that is updated mid-walk.**
  - The cause: keyset paging on `updated_at` while an update moves that row to the top.
  - The fix: this is acceptable, but say it in the store header comment.
- **N9. The newest-first test sleeps for no reason** (`store.test.mjs:323`).
  - `sleep(25)` isn't needed, because `nextStamp` makes stamps strictly increasing. It is harmless and not flaky.

## Spec conformance (L1)

| AC | Status |
|---|---|
| AC1 bundle and exports | Met (tested). |
| AC2 validators | Met. N3 is the one ambiguity. |
| AC3 hostile input | Met (tested, and my probes). |
| AC4 dice | Met. |
| AC5 atFloor | Met. |
| AC6 damageMob | Met, including the mockup example (`9 − 1 DR = 8 × 2 = 16 → 8 slots`). |
| AC7 threatCount, letters, summary | Met. |
| AC8 rolls | Met. |
| AC9 share codes | Met. |
| AC10 migrations | Met in substance. The live-state test is missing (S2). |
| AC11 store | Met. |
| AC12 coverage | Met. |
| AC13 content check | Met: `migrations/` and `.sql` files are scanned. |

## Tests (focus 4)

- No test uses the network.
- The only timing dependence is the unneeded sleep (N9).
- Cap tests fill rows with one SQL statement, so they are fast and deterministic.
- The cross-owner tests check that the victim's row is unchanged afterwards, so a store that ignored the owner would fail them.
