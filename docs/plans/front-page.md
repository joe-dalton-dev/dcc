# Plan: one front page, your characters, spending a level (Workstream U)

Planner, 12 Dec 2026. Branch `front/one-front-page` at `77bb3ff`. Source: the GM's decisions of 12 Dec 2026 (one front page at `dcc.joedalton.us`, sign-in first, Run a game / Play a character, each character in one game, the DM grants levels and the player spends them); spec workstreams D (host move), H, J, K, O, S, W.

What I found in the code that shapes the plan:

- Sign-in already comes first on the table app: every request needs the Access token (E3). "The front page after sign-in" is the table home `/`.
- The redirect code needs no change: `REDIRECT_HOSTS` is already a comma list (`redirectMoved`, `src/worker/index.js`).
- The table app does not serve `/tour/` today (`FILE_PREFIXES` in `src/worker/table.js`).
- A granted level is spent the moment it is granted: `levelUp` adds straight to `state.level` (`src/rules/kit.js`). There is no unspent level. `docs/RULES.md` (Advancement, 02 §8) gives a level nothing to buy, and K's decisions say "no stat points".
- The D1 mirror (`party_state.state`) already holds each crawler with its `player` email, so a person's in-game characters can be listed with one D1 read, no Party object calls and no new index.
- `T1`/`T2` (table home) are cited by S and by the tests but are not written in `docs/SPEC.md`.

## 1. Proposed spec text (for the lead to add to `docs/SPEC.md`; the GM may overrule)

### Workstream U: One front page, your characters and spending a level (GM, 12 Dec 2026)

Decisions (lead):

- The table app is the one front page, at `dcc.joedalton.us`. `dm.` and `table.` only redirect. The demo moves to `demo.dcc.joedalton.us` (default; see open question 1).
- The front page holds the tour link and the two choices only. S1's DM section moves to `/run/`, its player section to `/play/`; every S1/T1/T2 testid and href is kept on its new page. This amends S1-AC1, AC2 and AC5.
- "Run a game" shows to a GM-list email or anyone who runs a game (S1-AC3's rule); everyone sees "Play a character".
- A character not yet in a game is a `DCC5.` code kept in D1 under the owner's email. A character in a game is the crawler that email owns in that party (one per party, H2-AC6). In-game characters are read from the D1 mirror (at most 5 s behind, H2-AC9).
- Unspent levels: `levelUp` still raises `state.level` at once (K unchanged), and also adds the gain to a new counter. Spending is a confirmation on the Sheet tab; it changes no number until the GM says what a level buys (open question 2).
- The level prompt is a banner, never a forced jump mid-turn. It stays on `/p/<id>`, so the socket is kept.

**U1. Hostname** (amends D1, E4, H1-AC2, H7-AC1)

- AC1. `wrangler/table.json`: custom domains `dcc.joedalton.us`, `dm.dcc.joedalton.us`, `table.dcc.joedalton.us`; `ORIGIN` `https://dcc.joedalton.us`; `REDIRECT_HOSTS` `"dm.dcc.joedalton.us,table.dcc.joedalton.us"`. `ACCESS_AUD` unchanged.
- AC2. `wrangler/demo.json`: custom domain `demo.dcc.joedalton.us`; `ORIGIN` `https://demo.dcc.joedalton.us`. Step one of the move (section 5) also keeps `dcc.joedalton.us` as a redirect-only host; step two removes it.
- AC3. D1-AC2 holds for both old hosts: 301, same path and query, every method, before Access, routing or storage, E1 headers.
- AC4. The config guard now reads: the table and staging configs carry no `demo.dcc.joedalton.us` and no `dcc-demo`; the demo config carries no table or staging host, id or name. H7-AC1 reads: `Origin: https://demo.dcc.joedalton.us`, `https://dm.dcc.joedalton.us` or no Origin is refused 403 on the table.
- AC5. Deploy smoke: `https://dcc.joedalton.us/` is sent to the Access login; `dm.` and `table.` are not served unsigned (login or 301 to `https://dcc.joedalton.us/`); the demo check and the uptime check use `https://demo.dcc.joedalton.us/`.
- AC6. Docs (`CLAUDE.md`, `README.md`, `docs/RUNBOOK.md`, `docs/SHOWCASE.md`) name the new addresses. Tests that pin the old values are updated to these; none is dropped.

**U2. Front page** (`/` on the table app; `body[data-testid=table-home]`)

- AC1. It shows `table-who`, `logout`, and exactly three actions: `front-tour` (link to `/tour/`, "New here? Take the tour"), `front-run` (link to `/run/`, "Run a game") and `front-play` (link to `/play/`, "Play a character"). No party list, join form or tool link is on this page.
- AC2. `front-run` is absent unless `me.gm` is true or the caller runs a game. While `/api/me` loads the page says so; if it fails it shows the error line and `front-play` still works.
- AC3. The table app serves `/tour/` and its files under E1 (table headers). `/run/` and `/play/` are pages; their files are not served directly (as `/table/index.html` today).
- AC4. Style and checks as S1-AC7; O1-AC1 gains `/run/` and `/play/`.

**U3. Run a game** (`/run/`)

- AC1. S1's DM section as it is: `table-dm`, `table-dm-parties`, one `table-party` row per game the caller runs with `table-party-open` (to `/b/<id>`) and `table-party-play`, `table-dm-empty`, `table-new-party` (GM list only), `table-msg`. Also `table-library` and `front-back` (to `/`).
- AC2. A caller who runs nothing and is not on the GM list sees `table-dm-empty` and no `table-new-party`.

**U4. Characters on the server** (table app only; the demo answers 404)

- AC1. `migrations/0005_characters.sql`, additive: `characters (id TEXT PRIMARY KEY, owner_email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE, name TEXT NOT NULL, code TEXT NOT NULL, placing TEXT, created_at, updated_at)` and an index on `owner_email`.
- AC2. Routes, all behind E3, exact `Origin` on non-GET, JSON only, bodies at most 24 KiB (413), strict zod in `schema.js`, prepared statements only, owner = the caller's email, another person's id answers 404:

| Route | Does |
|---|---|
| `GET /api/characters` | 200 `{ unplaced: [{ id, name, updated, placing? }], placed: [{ partyId, party, crawlerId, name, level, unspent }], open: [{ partyId, party }] }`. `placed` = crawlers whose `player` is the caller in parties the caller is a player in; `open` = such parties with no crawler of theirs |
| `POST /api/characters` `{ code }` | The code must be a `DCC5.` code of at most 20,000 characters that the `import` op's strict decoder accepts; 201 `{ id, name }`; 400 `invalid`; 409 `limit` past 20 |
| `GET`, `PUT`, `DELETE /api/characters/<id>` | 200 `{ id, name, code }`; replace the code (same checks); 204 |
| `POST /api/characters/<id>/use` `{ code }` or `{ partyId }` | Joins by party code exactly as J1-AC4 (same limits and miss counts), or names a party the caller is already a player in. The Party object then imports the code as the caller's own crawler under the `import` op's rules. 200 `{ partyId, crawlerId }` and the row is gone. 409 `has_crawler` if the caller owns one there; 409 `gm` if the caller runs that party; 404 as J1-AC4 |

- AC3. Exactly one game: the row's `placing` is set to the party id before the object call and the row is deleted after it. A row with `placing` set is refused by every `use` for another party and is listed with `placing`, so the page offers only "Finish joining"; a repeat `use` for the same party completes without a second crawler.
- AC4. `placed` and `open` come from one D1 statement over `party_members`, `parties` and `party_state` (`json_each`); no Party object is called for the list.
- AC5. Nothing logged or audited holds a code or an email (H7-AC4); the audit row says `character_use`.
- AC6. Coverage: `src/worker/characters.js` 95%; `table.js`, `schema.js`, `authz.js`, `object.js` keep their gates.

**U5. Play a character** (`/play/`, the builder, the tracker)

- AC1. `char-list`: one `char-row` per character (`data-kind` `placed` or `unplaced`, `data-id`), with name, level and the game's name or "Not in a game yet". `char-empty` when there are none: "No characters yet. Make one in the builder." `table-builder` ("Make a character") and `front-back`.
- AC2. A placed row: `char-play` (to `/p/<partyId>?crawler=mine`) and `char-edit` (to `/p/<partyId>?crawler=mine&tab=sheet`); `char-levelup` ("Level up") with the edit href when `unspent` > 0.
- AC3. An unplaced row: `char-edit` (to `/builder/?character=<id>`), `char-delete` (asks first) and `char-use`, which opens `char-use-form`: `char-use-code` (formatted as J2-AC2) or `char-use-party` (a choice from `open`), `char-use-go`, `char-use-msg`. Success goes to `/p/<partyId>?crawler=mine`. Errors use J2-AC2's lines plus "You already have a character in that game."
- AC4. Games joined with no character stay as S1's player rows (`table-play`, `table-play-parties`, `table-party`, `table-party-open` to `/p/<id>`), and S1's join form keeps its testids under them.
- AC5. Builder on the table app only (its page carries `<meta name="dcc-characters" content="api">`, built as `builder/table.html` and served at `/builder/`; the demo's builder is unchanged): the last step shows `save-character` ("Save to my characters") with `save-character-msg`; `/builder/?character=<id>` loads that character into the draft and saving replaces it.
- AC6. Tracker: `tab=sheet` with `crawler=mine` opens the player's own crawler on the Sheet tab (`tab-edit` selected), once.
- AC7. Style and checks as S1-AC7 on every new screen; names with markup show as text.

**U6. Spending a level** (amends K; adds to the F op table)

- AC1. Record: `state.unspent`, an integer 0 to 98, 0 when absent (no schema bump). `DCCPlay.sanitize` keeps and clamps it; `DCT1.` carries it; a `DCC5.` crawler starts at 0. Samples and golden crawlers decode as before.
- AC2. `levelUp` adds each crawler's real gain to `state.unspent` in the same undo step. Its result and log entry are unchanged.
- AC3. Op `levelSpend` (owner, GM; `cid`, `base`): sets `unspent` to 0, logs one `level` entry ("Spent N levels"), one undo step. `invalid` at 0. zod strict; `authorize` 100% branches.
- AC4. A claimed player whose crawler has `unspent` > 0 sees `level-banner` at the top of the Fight tab ("Level up! N to spend") with `level-go`, which opens the Sheet tab. It appears within 1 s of the GM's `levelUp`, with no reload.
- AC5. The Sheet tab then starts with `level-card`: the new level, N, and `level-done` ("Done, back to the fight"), which sends `levelSpend` and, on its ack, shows the Fight tab (`tab-status` selected) on the same page. The GM's edit view and `/tracker/` show the count and `level-done` in the Advance section, with no banner.
- AC6. Style and checks as W1-AC7.

## 2. Tasks

Feature track (this branch). Models are the role defaults unless marked.

| Id | Role | Model | Covers | May write | Size |
|---|---|---|---|---|---|
| L0 | lead | | Spec text above into `docs/SPEC.md`; GM answers to section 7 | `docs/SPEC.md` | S |
| DS1 | designer | sonnet | U2, U3, U5 screens at 390 and 1200 px, light and dark, for the GM to see before B3 | `design/front-page-mockup.html` | S |
| T1 | test-writer | sonnet | U4, U2-AC3, U3/U5 page routes, `levelSpend` schema and authz (U6-AC3) | `tests/unit/u4-*.test.mjs`, `tests/unit/u6-authz-schema.test.mjs`, `tests/unit/h1-table.test.mjs`, `tests/unit/g1-routing.test.mjs`, `tests/workers/h2/u4-*.test.mjs`, `tests/workers/h2/u6-*.test.mjs` | L |
| T2 | test-writer | sonnet | U6-AC1, AC2, AC3 (rules), U6-AC4 to AC6 and U5-AC6 (browser) | `tests/unit/u6-level*.test.mjs`, `tests/e2e/party/test_level_spend.py`, `tests/e2e/board-table/test_level_table.py` | M |
| T3 | test-writer | sonnet | U2, U3, U5-AC1 to AC5, AC7; S1/T1/T2/O1 checks moved to the new pages | `tests/e2e/table/**`, `tests/e2e/builder/test_save_character.py` | L |
| B1 | builder | opus (L, cross-module, authz and validation) | U4, U2-AC3, page routes for `/run/`, `/play/`, `/builder/`; `levelSpend` in schema and authz | `src/worker/table.js`, `src/worker/characters.js` (new), `src/worker/schema.js`, `src/worker/party/authz.js`, `src/worker/party/object.js`, `migrations/0005_characters.sql` (outside the builder's usual paths; named here on purpose) | L |
| B2 | builder | sonnet | U6-AC1 to AC3 (rules half) | `src/rules/kit.js`, `src/rules/play.js`, `src/rules/actions.js` | M |
| B3 | builder | sonnet | U2, U3, U5-AC1 to AC4, AC7 | `src/site/table/**` | M |
| B4 | builder | sonnet | U6-AC4 to AC6, U5-AC6 | `src/tracker/**` | M |
| B5 | builder | sonnet | U5-AC5 | `src/builder/**`, `build.mjs` | M |
| V1 | verifier | haiku | Lint, unit, coverage gates, Workers suites, every browser suite; facts by AC | `reports/verify-U.md` | S |
| R1 | reviewer | opus | The whole diff against U, H7 and the threat table; the `use` path and the new routes first | `reports/review-U.md` | M |
| F1 | builder | as the finding needs | Fixes from V1 and R1, each with a failing test first (test writer for the test) | the files of the finding | S |
| V2 | verifier | haiku | Re-run after fixes | `reports/verify-U-2.md` | S |

Host track (its own branch and two PRs, section 5).

| Id | Role | Model | Covers | May write | Size |
|---|---|---|---|---|---|
| T4 | test-writer | sonnet | U1 | `tests/unit/h1-config.test.mjs`, `tests/unit/worker-config.test.mjs`, `tests/unit/d1-redirect.test.mjs`, `tests/unit/d1-deploy.test.mjs`, `tests/unit/u1-*.test.mjs`, `tests/workers/table/**`, `tests/workers/h2/security.test.mjs` | M |
| B6 | builder | sonnet | U1-AC5 (script half) | `scripts/smoke-access.sh` | S |
| L1 | lead | | U1-AC1, AC2, AC5, AC6 | `wrangler/table.json`, `wrangler/demo.json`, `.github/workflows/deploy.yml`, `uptime.yml`, `maintenance.yml`, `CLAUDE.md`, `README.md`, `docs/RUNBOOK.md`, `docs/SHOWCASE.md` | M |
| V3 | verifier | haiku | `wrangler deploy --dry-run` on all three configs, unit and Workers suites | `reports/verify-U1.md` | S |
| R2 | reviewer | opus | Origins, redirects, the config guard, the order of section 5 | `reports/review-U1.md` | S |

## 3. Parallel groups

| Group | Tasks | Needs |
|---|---|---|
| 0 | L0, DS1 | The GM's answers to questions 1 to 3 (work can start on the defaults) |
| 1 | T1, T2, T3, B1, B2 | L0 in `docs/SPEC.md` |
| 2 | B3, B4, B5, T4, B6 | Group 1 integrated (B3 and B5 need B1's routes; B4 needs B2's op). T4 and B6 go to the host branch |
| 3 | V1, R1; on the host branch L1 then V3, R2 | Group 2 integrated |
| 4 | F1 tasks in one message, then V2 | Findings |
| 5 | GM sign-off, feature PR to `main`, then section 5 | |

## 4. Conflicts

- `src/worker/schema.js` and `authz.js` are needed by both characters and `levelSpend`: both go to B1, so B2 stays inside `src/rules/**`.
- `src/worker/table.js` is needed for page routes and the API: all of it is B1's. B3 keeps its pages under `src/site/table/` (already copied by the build) and reports if `build.mjs` must change; `build.mjs` is B5's.
- `tests/unit/h1-table.test.mjs` is T1's only; `tests/e2e/table/**` is T3's only; the config tests are T4's only.
- `src/tracker/tracker.js` is on other branches too (`combat/k1-fight`, W2 work). B4 is the only writer here; the lead rebases before Group 2.
- T4's tests fail until L1 lands, so the host track never shares a commit with the feature PR.

## 5. Cloudflare and GM steps, in order (lead with the GM's OK; not builder tasks)

What the move can and cannot break:

- Table party ids and data are tied to the Worker `dcc-table` (its `PARTY` namespace and D1), not to a host. Nothing moves.
- The table sets no cookie of its own. Access's cookie is per host, so everyone signs in once more at the new address.
- Adding a hostname to the existing Access app keeps its AUD (as on 11 Dec), so `ACCESS_AUD` stays. Confirm it after the change.
- Origin checks are exact: after the deploy only `https://dcc.joedalton.us` passes. Open sockets drop on any deploy; a reload on `dm.` follows the 301 with path, query and fragment, so `/p/<id>`, `/b/<id>` and invite links keep working.
- Browser storage is per address: crawlers saved on a device under `dm.` (builder, `/tracker/`) and the board layout do not follow. Ship "My characters" first so players can save them.
- Demo: its `__Host-` cookies and saved links are bound to `dcc.joedalton.us`. On `demo.` every seat is lost until its holder opens the GM or invite link with the new host. Once Access covers `dcc.joedalton.us`, old demo links stop at the login page for good.

Order:

1. Feature PR merged and live on `dm.` (auto release). Tell the group to save device crawlers to "My characters".
2. GM OK. PR "demo moves": `demo.json` routes `demo.dcc.joedalton.us` (a new custom domain) and keeps `dcc.joedalton.us` with `REDIRECT_HOSTS` set to it, so old demo links 301 to `demo.` for now; `ORIGIN` `https://demo.dcc.joedalton.us`; smoke, uptime and maintenance workflows point at `demo.`. GM: change the WAF rule "dcc demo per IP" to the new hostname. Check the demo at its new address.
3. Pick a time with no session running. GM: add `dcc.joedalton.us` to the Access app "DCC table (dm)" as an exact hostname (no wildcard, so `demo.` stays public). Check the AUD.
4. PR "table moves" (L1's second half): `table.json` as U1-AC1; `demo.json` drops `dcc.joedalton.us` and `REDIRECT_HOSTS`. The demo must release the host before the table claims it: `deploy.yml` deploys the demo first in this release, or the GM detaches the domain by hand. The lead checks how Wrangler treats a custom domain held by another Worker before merging (staging cannot rehearse this).
5. Check: `dcc.joedalton.us` asks for sign-in; the front page loads; a live party opens on `/p/` and `/b/` and its socket connects; a `dm.` link lands on the same party; uptime is green. Roll back by reverting step 4's PR (config only; `dm.` is still in the Access app).
6. Lead: docs (U1-AC6) and the decision saved to project docs 07 and 12.

If the demo is retired instead: step 2 becomes "remove the demo deploy, smoke, uptime and maintenance steps", there is no `demo.` domain and no WAF change; the GM deletes the Worker `dcc-demo` (its parties are gone for good) after step 4; U1-AC2 and the demo half of AC4 and AC5 drop; `README.md` and `docs/SHOWCASE.md` lose their live link; the `APP=demo` code and its tests stay until a separate cleanup the GM approves.

## 6. Risks

- "Exactly one game" holds for saved characters only: the join screen's paste box and the `DCT1.` export still let a copy enter a second party (question 3).
- The `use` route is a new path into the Party object for a caller who may have joined seconds ago. It must reuse the `import` op's authorisation and caps, not copy them. Opus build, reviewed first.
- `GET /api/characters` reads whole mirror snapshots through `json_each`. Fine for one group; the reviewer checks rows read and the 5 s lag (a character just claimed may be missing from the list for a moment).
- A stored `DCC5.` code is 20,000 characters at most, over the 4 KiB body cap: the characters routes need their own 24 KiB cap, as the library routes have 16 KiB.
- The tour was written for the demo ("no sign-in", start a party from the tracker). On the signed-in site some steps may read wrong. The lead reads it on staging; copy changes are a follow-up.
- Updating tests that pin the old hosts, S1's page and H7-AC1's origin is a change to existing tests: each needs its line in the PR.
- `demo.` is a subdomain of the private site's host. The table reads no cookie of its own, and the Access app must stay exact-host; R2 checks both.
- B2 touches `DCCPlay.sanitize` (one clamped integer) on Sonnet; `play.js` keeps its 95% gate and R1 reads it.

## 7. Open questions for the GM

1. The demo: move it to `demo.dcc.joedalton.us` (planned), or retire it? Either way, links to demo parties at the old address stop working once sign-in covers it.
2. What does a player spend a level on? The rules summary gives a level nothing to buy and K says no stat points yet. Planned: the level number rises when the DM grants it, and "spending" is the player confirming on the Sheet tab. Say so if a level should buy something (for example one stat point).
3. One character, one game: should players on the signed-in site lose the paste-a-code box on the join screen, so characters enter a game only from "My characters"? Planned: keep the box and accept that a copied code can enter a second game.
4. May a character leave a game and go back to "not in a game"? Planned: no; not built here.
