# Review M2: the fight on the party server (Phase 4b, slice M2)

Reviewer: an independent agent that wrote none of this code. Scope: `git show HEAD` (22a4e2d) on branch `combat/m2-server`, which covers `src/worker/schema.js`, `src/worker/party/authz.js`, `src/worker/party/object.js` and the tests (`tests/unit/m2-*.test.mjs`, `tests/workers/m2-fight.test.mjs`, `tests/support/m2-readings.mjs`). I also read `src/combat/combat.js` and the fight part of `src/rules/actions.js` from M1 (169692e) where they bear on the server. I checked it against CLAUDE.md and `docs/SPEC.md` workstreams F (security design, F3 caps and decisions) and M (decisions, Interfaces, Fight ops, M2-AC1 to AC7). I changed no code or tests. Scratch scripts went in `/tmp/m2rev/`, outside the repo.

## What I ran

| Command | Result |
| --- | --- |
| `node build.mjs` | pass |
| `npm run test:unit` | pass (exit 0); `combat.js` 100% lines / 95.9% branches |
| `npm run test:workers` | pass: 14 files, 293 tests |
| `/tmp/m2rev/probe.mjs` (schema probe) | 15 hostile frames: `__proto__` inside a monster, 30k- and 60k-deep nesting, both or neither damage source, `mobEdit` with a wrong type or a prototype field name, extra keys on `fightStep` and `fightEnd`, a 17 KB monster, an array as the monster, 41 mobs, a lower-case letter. All refused `invalid`, none threw, and `Object.prototype` stayed clean. |
| `/tmp/m2rev/size.cjs` (fight size) | 40 mobs from a 602 B monster: 29 KB fight, 627 KB after 20 undoable ops. 40 mobs from a 12.7 KB monster (valid, within the 16 KiB and 128 KiB caps): 502 KB at start, 1004 KB after 1 op, 1507 KB after 2 ops, and **over the 1.5 MiB cap from the 3rd op on** (see M1). |

## What holds

- **Authorisation.** All ten fight ops are in `GM_OPS` (`authz.js:31-44`), and `DCCActions.fightOp` refuses a non-GM actor again (`actions.js:1042`). A player gets `forbidden` whatever crawler it owns.
- **No GM data reaches a player.**
  - The ack (with `result`, so the dice, `bossDown` and loot) goes only to the sending socket.
  - A replayed opId is looked up per seat (`key = seat:opId`), so a player can't fetch a GM op's stored outcome.
  - `rejected` frames go only to the sender.
  - The event's `log` holds only crawler log entries (Combat on/off, Clean Up, Dying tick). `out.fightLog` is never sent.
  - The per-role send uses the role tag every socket gets at accept (`object.js:432`). The `role:epoch` and `seat:` tags can't collide with the bare role tag.
  - `fightFor` returns `null` for a player rather than the whole fight if the rules module isn't loaded. In practice it always is, because `route` and `webSocketMessage` load it first.
  - `playerView` copies only letter, name, size name, band and declared name, hit, type, shape and targets, which matches the spec. `/me` and the Worker never touch the fight.
- **Frames for non-fight ops are unchanged.** `begin()` copies the `fight` reference, so `fightChanged` is false and the plain `broadcast(event)` path runs with no `fight` key. Snapshots gain `fight: null`, as M2-AC6 requires.
- **Ops still apply synchronously.** Everything from `this.meta()` to the end of `transactionSync` is synchronous in `onMessage` / `applyClientOp`. The only await, `loadRules`, comes before the read.
- **Storage stays consistent.**
  - The fight row write and delete, the crawler rows, logs, undo, `version`, `opsToday` and the `ops` row are one `transactionSync`.
  - The `cap` refusal returns before the transaction, so nothing is half-written.
  - For fight ops every crawler's undo steps are loaded, so `persistUndo` sees the reducer's `slice(-20)` and deletes the trimmed rows. The 25-round test checks this (M2-AC5).
- **Dice.** `rng` is the server's `crypto.getRandomValues` (`object.js:91`), passed to `DCCCombat` through `begin()`. The only client dice are the GM's `typed`, which the spec allows and which are range-checked against the parsed die.
- **Dedupe and opsToday.** Refused fight ops, including `cap`, are neither counted nor recorded, so a retry with the same opId is evaluated again. This is the same as for every other op.
- **Zod and caps.**
  - Every fight op is a `strictObject`. `.refine` works on the members of the discriminated union in zod 4.6.
  - The 128 KiB frame check comes before `JSON.parse`. The reviver refuses prototype keys at any depth.
  - `monster` is an object of at most 16 KiB of UTF-8 JSON, and the reducer rebuilds it field by field through `validateMonster`, so unknown keys never reach the fight.
  - The `mobEdit` field is an enum of own keys, and its value is checked per field.
  - The 1.5 MiB `MAX_FIGHT_BYTES` keeps the meta value under SQLite's 2 MB limit. The other per-op values (the `ops` outcome, at most 40 × 500-character loot) stay well under it.

## Findings, highest severity first

No High findings.

### M1 (medium): a large fight hits the 1.5 MiB cap and then gets stuck. Every undoable op is refused `cap` until the GM undoes or ends the fight

- **Where:** `src/worker/party/object.js:38` and `:624`, together with `src/combat/combat.js:512-518` (each undoable op pushes a whole copy of the fight, mobs included, onto `fight.undo`, up to 20 copies).
- **What:** The fight's size is about (1 + undo depth) × the size of the mobs. Monster records can legally be up to about 13 KB (8 specials × 500 characters, 500-character loot, non-ASCII text). Measured with one valid 12.7 KB monster × 40: 502 KB at start, 1004 KB after one op, 1507 KB after two. From the third op on, `fightStep`, `mobDamage`, `mobDeclare`, `mobRoll`, `mobEdit` and `mobHeal` are all refused `cap`. The undo stack never shrinks by itself, so the fight can't move on; only `fightUndo` and `fightEnd` still work. A moderate 3 KB monster × 40 gets stuck after about 11 ops, inside the first round. Nothing is corrupted, but the board is unusable, and no test covers it (L1). The code comment ("40 mobs and 20 undo copies of large monsters") assumes this is rare. My measurements say it isn't.
- **Fix (pick one):**
  - (a) In `applyClientOp`, when `fightText` is over the cap, drop the oldest `next.fight.undo` entries until it fits, and refuse `cap` only if the fight with an empty undo stack is still too big. Undo depth is a convenience, and the spec only caps it at 20.
  - (b) Better, in M1's `combat.js`: keep only the per-mob fields that change in each undo entry (`slotsLost`, `down`, `downRound`, `actionsLeft`, `declared`, `note`, `evade`, `dr`, `debuffs`), plus `round`, `step`, `next`, `applied`, `log` and the list of mob letters, instead of whole mobs. That shrinks the stack about 10× and keeps "deep equal" undo.

  Either way, add a Workers test that makes a near-cap fight and keeps stepping (see L1).

### M2 (medium): fight ops read every crawler's logs and undo rows, even from a player who is about to be refused `forbidden`

- **Where:** `src/worker/party/object.js:608` (`loadState` before `authorize` at `:612`) and `:679` (all crawlers for any `FIGHT_OPS` type).
- **What:**
  - **Players.** For every fight op frame, `loadState` reads and `JSON.parse`s up to 12 × (50 log + 20 undo) rows before `authorize` refuses it. Undo rows are whole crawler records, so a single message can parse megabytes. A player holding the invite link can send 5 per second per socket, from up to 20 sockets. `resync` already costs about 600 rows, so the row amplification isn't new, but this path adds about 40% more rows and much more CPU, all of it before authorisation.
  - **The GM, legitimately.** A GM's fight op reads about 850 rows. Review F4 measured about 53 for an ordinary `adjust`. With `opsPerDay` at 2000, one party's fight ops alone can read about 1.7M rows a day, over 40% of the site-wide busy threshold (0.8 × 5M). A few busy fights, or a GM spamming `fightStep`, can turn the whole demo busy (F4-AC9/AC10).
- **Fix:**
  - (1) Authorise first. `authorize()` for `GM_OPS` needs no state, so call it with a crawlers-only view (`{ crawlers: this.crawlers() }`), or check `FIGHT_OPS.has(op.type) && att.role !== 'gm'` and reject `forbidden` before `loadState`.
  - (2) For fight ops, load logs only for `op.cid` (the one crawler `mobDamage` reads). Logs for a Dying tick can be read inside the effect, or loaded only for crawlers in combat on the 4→5 step.
  - (3) Don't load undo rows for crawlers the op can't touch, which is all of them for `mobAdd`, `mobDamage`, `mobHeal`, `mobEdit`, `mobDeclare`, `mobRoll`, `fightUndo`, and `fightStep` other than 4→5. Where steps are pushed, trim with one statement instead of loading 20 records: `DELETE FROM undo WHERE cid = ? AND seq <= (SELECT MAX(seq) FROM undo WHERE cid = ?) - 20`. This needs a small change to `persistUndo` (insert-only when the step list wasn't loaded).

### L1 (low): the `cap` refusal path has no test

- **Where:** `object.js:624`. Nothing under `tests/workers/` sends a fight over `MAX_FIGHT_BYTES`. `grep "'cap'"` finds only the F3 import tests.
- **What:** Nothing shows that the refusal leaves the fight row, the crawler rows, `opsToday`, `version` and the `ops` table untouched, or that a retry with the same opId is evaluated again rather than replayed. That matters most because a crawler-changing op (`fightStart`, or `fightStep` 4→5) can be the one refused.
- **Fix:** Ask the test writer for a Workers test. Start a fight with 40 mobs from a large valid monster, apply undoable ops until `rejected code: 'cap'`, then check that storage is byte-identical and that the same opId is refused again (not `dup`). Once M1 is fixed, the expectation changes to "the op applies and the undo stack is shorter".

### L2 (low): every message reads and copies the fight row, and every op parses it, fight op or not

- **Where:** `object.js:154` (`meta()` does `SELECT k, v FROM meta`, the fight included, at the top of every `onMessage`, before the rate limit and the schema check) and `:695` (`fightOf(meta)` in `loadState` for every op, including crawler ops that never use it).
- **What:** At up to 1.5 MiB, each frame copies the string out of SQLite, even a frame that is rate-limited or invalid. Each crawler op and each `resync` `JSON.parse`s it, and a player's `resync` also builds a `playerView`. That's CPU per message that a player controls.
- **Fix:** Exclude the fight from `meta()` (`WHERE k != 'fight'`) and read it on demand with `fightRow()` in `snapshot()` and in `loadState()` for fight ops. For crawler ops, pass `fight: undefined` (the reducer carries it through untouched and `fightChanged` stays false). Note: `actions.js` `begin()` keeps `undefined`, and `fightOp` treats `undefined` as `null`, so this is safe.

### L3 (low): every GM fight event and snapshot carries the whole undo stack (up to 1.5 MiB)

- **Where:** `object.js:659` and `fightFor` (`:125-128`).
- **What:** M2-AC4 says the GM gets "the whole fight". Read literally, every GM socket (up to 4 per GM seat) gets up to 20 full copies of the fight on every op. The board needs only the undo depth. Not a leak, but bandwidth and client parse cost on each click.
- **Fix:** For the GM, send `{ ...fight, undo: undefined, undoDepth: fight.undo.length }`, and confirm with the lead that this reading of "whole fight" is fine. M3's board then uses `undoDepth`.

### L4 (low, informational): a fight op that changes nothing a player can see still sends players an event with a new `version`

- **Where:** `object.js:656-664`.
- **What:** For `mobRoll` and for `mobEdit` of `evade`, `dr` or `note`, players get an event whose `fight` is the same `playerView` as before. They learn that the GM did something, and when, but nothing about what. This is harmless and keeps `version` contiguous for clients. I note it only because it's the one way a GM-only op is visible to players at all.
- **Fix:** None needed. Keep it, because version continuity matters more.

### L5 (low, informational): fight references go stale when a crawler is removed or replaced mid-fight

- **Where:** `combat.js` `mobDeclare` targets and `partySize`, against `remove` and `import` with `replace` (party ops, which don't touch `fight`).
- **What:** Declared `targets` can name a crawler id that no longer exists, and players then see an unknown target id in `playerView`. `mobDamage` with that `cid` answers `not_found`. There's no integrity or security impact.
- **Fix:** Optional. M3's board and strip should show unknown target ids as "(removed)". Alternatively, the reducer's `remove` could filter the id out of `fight.mobs[].declared[].targets`, which would also make the fight change on `remove`.

## Questions for the lead

1. M1: is shrinking undo entries (fix b) acceptable as an M1 follow-up, or should M2 ship fix (a) now?
2. L3: does "the GM's carry the whole fight" (M2-AC4) have to include the undo copies?
