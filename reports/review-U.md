# Review: Workstream U (PR 51, `front/one-front-page`, 77bb3ff..36cfd96)

Reviewer: Opus reviewer agent. Read against `docs/SPEC.md` Workstream U, H7, and the CLAUDE.md security design. No code or tests changed.

Scope note: U1 (hostname, wrangler, deploy) is not in this diff. Per `docs/plans/front-page.md` sections 2 and 5 it goes on its own host branch (L1, T4, B6, R2), so it is not counted as missing here. Until that lands, `wrangler/table.json` still has `ORIGIN` `https://dm.dcc.joedalton.us`, so the GM's "one front page at dcc.joedalton.us" is not live after this PR alone.

## Security controls checked (no finding)

- Origin: `table.js` `api()` checks for exactly `ORIGIN` on every non-GET before `charactersApi`, after E3 and the email check. Browsers send `Origin` on the builder's and play page's POST, PUT and DELETE fetches.
- Owner scoping: every statement in `characters.js` binds `owner_email = ?`. Another person's id gets the same 404 as a missing one. Placing checks the row before the role, so both failures give the same 404 and reveal nothing.
- SQL: every statement is prepared with bound values. The `json_each` statement binds the email, and the tests check that the email is not in the SQL text.
- Body caps: 24 KiB is checked in `readBody` and again in `parseText`. zod objects are strict. The code is capped at 20,000 characters and must decode through the real `import` reducer. `partyId` must match `^[0-9a-f]{64}$`. `__proto__` is refused by the shared parser.
- Ids: 20 random bytes, each `& 31`. That is unbiased (256 is a multiple of 32) and gives 100 bits. The strict `PATH` regex runs before D1.
- The limit of 20 is a single INSERT…SELECT, so two saves at once cannot pass it.
- Demo: `index.js` answers 404 for `/api/characters*` on the demo, whatever the method.
- XSS: `play.js`, `run.js` and `front.js` build markup only through `DCCDom.html`, and every server value goes through `esc`. Ids are checked against the ID or SAFE pattern before they go into an href. The tracker's `charMsgHtml` escapes. Builder messages use `textContent`.
- Open redirect: every `location.assign` target is `/p/` or `/b/` plus a 64-hex id that has been checked. `?character=` goes through `/^[A-Za-z0-9_-]{1,64}$/` and is used only as a same-origin API path segment.
- Audit: the `character_use` detail is NULL. No `console.*` calls.

## Major

**M1. A `levelUp` on a crawler already at 99 now fails, even for a whole-party grant.** `src/rules/kit.js:1007` (`check(from < 99)`). U6-AC2 says "Its result and log entry are unchanged", and K's `levelUp` row says up to 99.

- Before this PR, a crawler at 99 got `levels[cid] = 0` and the other crawlers levelled as normal.
- Now the whole op throws `invalid`.
- I checked both commits' `src/rules` with `levelUp {cids:[at99, other], reason:'hours'}`:
  - 77bb3ff: `ok {"levels":{"ca":0,"cb":1},"level":{"ca":99,"cb":2}}`
  - 36cfd96: `err invalid`
- Failure case: the GM presses "Two hours of play" for the party while one crawler is at 99. Nobody levels and the GM sees an error.
- The test `tests/unit/u6-level.test.mjs:113-123` asserts this new refusal and labels it "as before". That label is wrong, so the test enforces the regression.
- Fix: drop the check. `unspent` only gains when `st.level > from` anyway. Then correct the test to expect the old result: `levels[cid] === 0`, the others levelled, and `unspent` unchanged at 99.

## Should-fix

**S1. A character placed in a game where the player already has a crawler is stuck there for good.** `src/worker/characters.js:202-220`, `src/tracker/tracker.js:4963-4970`, `src/site/table/play.js:75-86`. U4-AC3 and the GM's "Each character should exist in only one game".

- `placing` does not check whether the caller already has a crawler in that party.
- The "Use in a game" typed-code path joins and then places, even in a party the player is already in.
- The tracker then shows "You already have a character in that game." and keeps the row, with `placing` still set to that party. Nothing ever clears it.
- From then on the row offers only "Finish joining" to the same party, which gives the same message. Edit keeps the lock. The only way out is Delete, which destroys the character.
- The same trap follows when the import fails, or when the party is later deleted or the player removed. "Finish joining" then leads to a 404 page.
- Fix, one of:
  - refuse placing (409 `has_crawler`) when the mirror shows a crawler of the caller's in that party;
  - let the tracker clear `placing` (a DELETE on `/placing`) when it refuses;
  - offer "Cancel" on a placing row.

**S2. Nothing checks the "exactly one game" rule against the party actually being opened.** `src/tracker/tracker.js:4963-4985`, `src/worker/characters.js:180-186`. U4-AC3.

- `bringCharacter` imports whatever row `?character=` names into the current party. It never compares the row's `placing` with `pm.id`, and `GET /api/characters/<id>` does not return `placing`.
- Failure case: two tabs, `/p/A?crawler=mine&character=X` and `/p/B?crawler=mine&character=X` (the second typed by hand, or a stale link). Both GET the code before either DELETE lands, so the character ends up in A and B.
- The 409 `placing` guard is never consulted on the path that does the import.
- The impact is the owner's own data, not a cross-user hole, so this is not a blocker.
- Fix: return `placing` from GET and have the tracker refuse when it is not `pm.id`. Or make the server's GET for import an atomic claim (`DELETE … RETURNING code WHERE placing = ?`).

**S3. The tracker's DELETE after import is fire-and-forget.** `src/tracker/tracker.js:999`.

- The result of `PartyApi.call('DELETE', …)` is ignored.
- If the DELETE fails (network, or Access expiry), the row stays, with `placing` set. The character now lives both in the game and in "My characters", and falls into S1's dead end.
- Fix: retry, or show `char-msg` on a non-204.

**S4. Opening the builder with `?character=` silently overwrites the device's draft.** `src/builder/builder.js:470-479`. U5-AC5.

- The draft in `dccgen-draft5` is replaced with no warning.
- Failure case: a player halfway through a new crawler clicks Edit on a saved one, and the half-made draft is lost.
- The edited character also stays as the draft. A later visit to plain `/builder/` followed by "Save to my characters" POSTs a duplicate (and the duplicate counts toward the 20-character limit).
- Fix: keep the API character in a separate draft key, or confirm before replacing.

**S5. On `/play/`, games that hold your character are listed twice.** `src/site/table/play.js:29-38`. U5-AC4 says "Games joined *with no character* stay as S1's player rows".

- `renderParties` lists every party where the caller is a player, including those already shown as a `placed` `char-row`.
- Fix: use `chars.open`, or filter out the `placed` party ids.

## Minor / nit

- **N1.** A placing row also offers Edit and Delete (`src/site/table/play.js:84-85`). U4-AC3 says it "offers only 'Finish joining'". Keeping Delete is the right call given S1, but the spec or the code should say so. The tests do not pin it either way.
- **N2.** Unplaced `char-row`s show no level (`play.js:95-101`), and the `unplaced` items in `GET /api/characters` carry none. U5-AC1 says each row has "name, level and …".
- **N3.** `characters.js:154`: `name: String(r.name)` gives the text `"null"` for a mirror crawler with no name. Use `r.name || ''` and let the client's `'Crawler'` fallback apply.
- **N4.** `characters.js:128-142`: the list parses every joined party's whole mirror snapshot with `json_each`, on every visit to `/play/`. That is fine at group scale, as the plan notes. One malformed `party_state.state` would make the whole list a 500; the object always writes it with `JSON.stringify`, so this is low risk. A `json_valid(s.state)` guard would cost nothing.
- **N5.** U4-AC5 says "nothing … audited holds … an email". The `character_use` row still has `actor_email`, as every other audit row does; only `detail` is clean, and the tests check only `detail`. Confirm that H7-AC4's reading is "detail only".
- **N6.** A player can still give themselves any `unspent` by importing a hand-made `DCT1.` code into an empty seat (U6-AC1: "DCT1 carries it"). This has no mechanical effect today, because spending changes no number. Revisit once a level buys something.
- **N7.** `isCharactersPath` (`characters.js:29`) matches `/api/characters/anything`. `index.js` then allows PUT on any such path, and `charactersApi` answers 404 or 405. That is harmless; noted only because the method allow-list is wider than the routes.

## Counts

Blocker 0, major 1, should-fix 5, minor/nit 7.
