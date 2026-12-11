# Review F2: shared play actions (Phase 2, slice F2)

Reviewer: an independent agent that wrote none of this code. Scope: `git diff 95290fc 19553cc`, which covers:

- `src/rules/actions.js`, `src/tracker/local.js`, `src/tracker/tracker.js`, `src/tracker/index.html`, `build.mjs`, `package.json`;
- `tests/unit/actions.test.mjs`, `tests/unit/f2-build.test.mjs`, `tests/support/f2-fixed.mjs` and the F2 part of `tests/e2e/tracker/test_tracker.py`.

I checked it against `docs/SPEC.md` workstream F: the decisions, interfaces, op table, `rejected` codes, caps, both "Lead readings" paragraphs and F2-AC1..AC8. I also checked it against the stage 1 B ACs, `docs/RULES.md`, `docs/TRACKER-UI.md` and the stage 1 tracker at `95290fc`. No code or tests were changed. Everything ran in a separate worktree (`/tmp/rev-f2` at `19553cc`); probes ran from `/tmp/probe-f2`.

## What I ran

| Command | Result |
| --- | --- |
| `npm run test:unit` | pass, 849 tests per gate. The `src/rules/actions.js` gate passes at **95.25% lines / 95.11% branches**, just over 95 (see M4) |
| `bash scripts/test.sh` | exit 0, ALL PASSED. Unit 322/322; builder 756/0; tracker 758/0 (file mode); site PASS; builder and tracker PASS in served mode |
| `npm run lint` | pass (ESLint, Prettier, ruff, content check 0 matches) |
| Node probe: Evade roll with a natural 1, then `evadeResult` with `degree: 'crit'` and that `logId` | **applied**: `{ avoided: true, advantageNext: true }` (M1) |
| Same `logId` used again, then a `logId` pointing at a STR check | both applied, damage avoided (M1) |
| Node probe: player `roll`, then `reroll` (AI Favor 2 → 1), then that player's `undo` | applied: AI Favor back to 2, and the log entry stays `reroll: true` with the new die (M2) |
| Node probe: `Date.now` wrapped during `damage` and `heal` | called twice, through `DCCPlay.touch` (L2) |
| Node probe: a second `claim` by a seat that already owns a crawler | applied: that seat now owns two crawlers (L7, for F3) |
| Playwright: a stage 1 `localStorage` record plus a log stored with degree *labels* (`"Success"`), then the F2 page | loads; degree mapped to the id `success`; the log shows "Success"; stored log untouched until the next write; no page errors |
| Playwright: 13 stage 1 crawlers saved, then import one more `DCC5.` code | all 13 load. The import is refused with toast "That is over the limit." and import-msg "Nothing added." (L4) |

## Findings, highest severity first

### M1 (medium): `evadeResult` takes the degree from the op even when it names a roll, so a natural 1 can be applied as a Critical Success

- **Where:** `src/rules/actions.js:547-560` (`evadeResult`). Line 550 only checks that `logId` exists (`entryIndex`), then line 551 passes `op.degree` straight to `P.evadeDamage`.
- **What:** with a `logId`, the logged roll should bind the outcome. The lead reading says "a degree contradicting a natural 20 or 1 is `invalid`", and `degree` enforces that at line 477. `evadeResult` doesn't:
  - an Evade that rolled a natural 1 can be applied as `crit`: damage avoided, plus an Advantage reminder, instead of double damage and a Major Injury (reproduced);
  - the entry doesn't have to be an Evade roll (a STR check was accepted);
  - one Evade entry can be applied to any number of attacks. B13-AC1 asks for a separate roll per attack.
- **Why it matters for F3:** in party mode a player sends this op for their own crawler, and F2-AC4 says degrees for app rolls come from the server's record. Applying an outcome without a roll (no `logId`, the sheet's chips) is allowed by the amended op table, but a *named* roll should be binding.
- **Fix:** when `logId` is given:
  - require `e.roll && e.roll.kind === 'evade'`;
  - apply the same natural 20/1 rule as `degree` (`kept === 20` → `crit` only, `kept === 1` → `critfail` only);
  - if the entry already has a degree, require `op.degree` to match it, or record the degree on the entry with `updEntry`;
  - optionally mark the entry used (`applied: true`) and refuse a second use.

  Add unit tests for each.

### M2 (medium): "AI Favor by the GM only" isn't enforceable as built. A player can raise their own AI Favor three ways, and F3's authz table needs a decision first

- **Where:**
  - the op table (`docs/SPEC.md` 685-686: `adjust` and `edit` are "owner, GM");
  - `src/rules/actions.js:604-612` (`adjust`) and `:652` (`edit aiFavor`);
  - `:784-792` (`undo`: a player may undo their own last change);
  - `:495-520` (`reroll`) and `:589-595` (`extraAction`), which spend AI Favor as an undoable record change.
- **What:** F2-AC1 says AI Favor is by the GM only (doc 12). The reducer correctly never *awards* Favor itself; the property test checks that. But the ops that F3 will let an owner send give a player three ways to raise it:
  1. `adjust aiFavor +1`;
  2. `edit aiFavor`;
  3. `reroll` then `undo`. The undo restores the spent Favor, while the log entry keeps the rerolled die and `reroll: true` (reproduced). The same works for `extraAction` then `undo`. The net effect is free rerolls and free actions.

  In this-device mode (GM-run, stage 1) that's fine, and it matches stage 1, where undo covered rerolls too. In party mode it contradicts the ruling.
- **Fix:** the lead decides, then amends the op table before F3's `authorize` is written. Suggested:
  - a player may send `adjust aiFavor` with delta −1 only, and never `edit aiFavor`;
  - in the reducer, a player's `undo` of a step that spent AI Favor or bought an action is refused `forbidden`, or the reducer keeps `aiFavor` at `min(current, restored)` when undoing a player step.

  Add a role × op test for it in F3's authz table.

### M3 (medium): spell damage adds the Table 14 rank die. Check this against the GM's ruling before the server makes it authoritative

- **Where:** `src/rules/actions.js:397-408` (`dmgSpec`: `rankDie: R.rankDie(sk.rk)` for spells too). Pinned by `tests/unit/actions.test.mjs:682` ("Fire Fingers 1d4 + 1d2 + 3").
- **What:** the review brief lists a GM ruling that a spell's rank die comes from the spell's description. The repo still says the question is open:
  - `docs/TRACKER-UI.md:293`: "Spell damage includes the rank die … pending a GM ruling";
  - `docs/RELEASE-NOTES.md:43`: open question 1.

  `R.SPELLS` carries no per-spell rank die, so the ruling can't be implemented from the data as it stands. F2 copies stage 1 here, so this is not a regression. But from F3 on this is the server's number, and a unit test pins it.
- **Fix:** the lead confirms the ruling's wording (doc 12), then:
  - adds the per-spell rank die to `R.SPELLS` in rules.js (one table);
  - uses it in `dmgSpec` when `info.kind === 'spell'`;
  - updates the `:682` test, `TRACKER-UI.md:293` and the release notes.

  If the ruling is still open, say so in the F2 hand-off, so the test isn't read as settled.

### M4 (medium): several ops the lead readings added have no unit test; coverage clears 95% by 0.25%

- **Where:** these uncovered lines in `src/rules/actions.js`, from the gate's own report:
  - `334-339`: Heal cast through `roll`, with its `mana` and `dying` refusals;
  - `632-639`: `statBase:` / `statEnh:` edits;
  - `659-672`: `slotsLost`, `standing` and `standingNote` edits;
  - `688-691`: `skillTick:`;
  - `835-844`: `import` with `replace`;
  - `251-253`: the `dropped` result on a miss after a hit;
  - `625-627`: identity text edits.
- **What:** the tracker browser suite drives most of these through the UI, so the behaviour isn't untested in this-device mode. But F3 will call `applyOp` directly with client-made ops, and these are exactly the paths that need unit tests at the reducer level:
  - B5-AC5: Heal is refused `mana` at 0 mana and `dying` while Dying, and spends a pip;
  - B15-AC3 / B20-AC1: a base-score edit moves the enhanced score; mana is clamped when INT drops; values out of range are refused;
  - `slotsLost` 10 starts Dying and less ends it;
  - B1-AC4: `replace` keeps the id, owner and log, is one undo step, takes exactly one code, and refuses an unknown cid with `not_found`;
  - `result.dropped` is set when a reroll or miss removes a damage entry, which F3's events rely on.

  Also, several existing tests accept either of two codes ("invalid or not_found", "cap or invalid"). The client maps codes to messages, so the contract should pin one.
- **Fix:** the test writer adds the cases above, asserting exact refusal codes. Keep the gate at 95%; after these tests it should sit well above it.

### L1 (low): in combat, every roll now spends a pip. This changes accepted stage 1 behaviour and should be in the GM's summary

- **Where:** `src/rules/actions.js:368` (`spendPip` for every roll kind); `src/tracker/tracker.js:787` (hint text changed).
- **What:** in stage 1 (`B-1.0-rc1`, accepted), only attacks, spells, Heal and the first Evade each round spent a pip. Now skill checks, stat checks and trained Passive rolls do too. The lead reading allows it, and the GM may overrule. No saved data is affected, since `actions` is reset by New round.
- **Fix:** none needed in code. List it in the release notes and the PR as a behaviour change for the GM to confirm.

### L2 (low): `Date.now()` is still reachable from `applyOp`

- **Where:** `src/rules/play.js:196,261` (`touch` → `nowIso(undefined)` → `Date.now()`). It is called by `P.heal`, `takeSlots`, `setSlots`, `tickDying`, `rest`, `spendMana`, `restoreMana`, `addReminder` and `addUntried` inside `applyOp`.
- **What:** `closeCrawler` overwrites `updated` with `ctx.now`, so the output is deterministic, and the leak test (`actions.test.mjs:1773`) passes because it only compares output. But F2-AC1 says "time only from `ctx.now`". In the Worker this would be a hidden clock read, and a future op that returns a record without passing through `closeCrawler` would leak it.
- **Fix:** have `applyOp` stamp only through `closeCrawler`. For example, give `touch` a `now` argument that the actions pass (`x.now`), or strip `updated` in the `P.*` helpers when called from actions. Make the test throw from `Date.now`/`Math.random` instead of replacing their values.

### L3 (low): undo puts back an older `updated` stamp

- **Where:** `src/rules/actions.js:205-208`. "undo puts the record back exactly as it was, stamp included". Stage 1 restamped on undo.
- **What:**
  - The data model says `updated` is the time and author of the last change ("Every write"). After an undo it shows the earlier change's time and author.
  - In this-device mode the two-tab guard (`stale()`, tracker.js:101) compares `updated.at` with `>`. A stamp that goes backwards can hide a change from a tab that missed the storage event.
- **Fix:** on undo, set `updated = { at: x.iso, by: x.by }` like any write. Any test that relied on the exact old stamp should compare the record without `updated`.

### L4 (low): this-device import at the 12-crawler cap

- **Where:** `src/tracker/tracker.js` `next()` (one `import` op per code) and `REFUSED.cap` ("That is over the limit.").
- **What:**
  - Saved data over 12 still loads (checked with 13), so the GM's data is safe.
  - Importing past 12 shows only "That is over the limit." and "Nothing added."; it doesn't say the limit is 12 crawlers.
  - With 11 crawlers and 2 codes in the box, the first is added and the second refused. B1's all-or-nothing rule covers bad codes, but a partial add here is surprising.
- **Fix:**
  - message: "A party holds at most 12 crawlers. Remove one first.";
  - check `recs.length + codes` before the loop, so nothing is added when the batch doesn't fit;
  - add a browser test with 12 saved crawlers.

### L5 (low): `reroll` and `damageTyped` accept any entry in the 50-entry log, not only the last check

- **Where:** `src/rules/actions.js:495-499`, `:485-492`.
- **What:** B9-AC1 says "rerolls the last d20". A client can reroll any unrerolled entry from earlier in the session, or replace an old hit's damage. Typed dice are trusted by design, so this is not a security issue, but it widens what a player can send.
- **Fix:** limit `reroll` to the crawler's latest `d20` entry (or the latest of this round), and `damageTyped` to the damage of that entry. Or record the choice as a lead reading.

### L6 (low): seat ids are stored in `undo[].by`, so F3 must not send `undo` to clients

- **Where:** `src/rules/actions.js:197` (`by: x.actor.seat`). The party-state decision says "No seat id is ever sent to a client".
- **What:** this is correct inside the reducer. The note is for F3: snapshots and events must leave out `state.undo` and map `owner` to `claimed`. LocalStore exposes the whole state, but it never sends it anywhere.
- **Fix:** F3 test: no snapshot or event contains a seat id, either from `owner` or from `undo[].by`.

### L7 (low): `claim` doesn't check that the seat holds no other crawler, and `release` of an unclaimed crawler still bumps `version`

- **Where:** `src/rules/actions.js:861-868`.
- **What:** both are F3 authz's job by the spec ("may claim once"). The reducer already knows every owner, though, so a one-line check there would protect against a missed authz case. A `release` with nothing to release changes nothing but still sends an event.
- **Fix (defence in depth):**
  - in `claim`: `if (x.s.crawlers.some(c => c.owner === x.actor.seat)) fail('forbidden')`;
  - in `release`: `check(owner)`.

### L8 (low): small edges

- **Tests:** F2-AC8's Workers-runtime half is deferred (stated in `tests/unit/f2-build.test.mjs:4`). Make sure it's on F3's list (Vitest in workerd).
- **`rename`** (`actions.js:869-872`): stores the name untrimmed, and checks the 40-character limit before trimming. Store `op.name.trim()`.
- **`skillAdd`:** has no `MAX_RANK` check, so Heal can't be over rank 1 by edit but could be by add. Today a sample can't trip this, because Heal is always present.

## Checked and found fine

- **Purity and refusals:**
  - `begin` copies the top level, the crawler list, logs and undo, and each crawler op works on `clone(rec)`;
  - `remove`, `import` and `replace` work only on the copies, and log edits go through `slice` and `updEntry` (clone);
  - the deep-frozen test and the property test (3 seeds × 300 ops: the input is never mutated, and refusals are `Error(code)` from the `rejected` list) both pass;
  - every refusal throws before anything is returned, so a refused op can't leave a half-applied state.
- **Dice:**
  - every die comes from `x.rng`, which wraps `ctx.rng`;
  - `pickRng`'s `Math.random` fallback is never reached, because actions always pass `rng`;
  - `fromCode` gets an explicit `id`, so `newId` (`Math.random`) is never called.
- **Versions:**
  - `version` +1 per applied op;
  - `ver` is set only on changed crawlers;
  - a `stale` crawler op is checked before any work;
  - party ops apply on meaning.
- **Prototype pollution:**
  - logs and undo keys are written with `defineProperty` (`put`);
  - op dispatch, `ROUND`, `RESTS` and `EDITS` use own-property lookups, so `__proto__`, `constructor` and `toString` are refused;
  - `skillAdd` and `customWeapon` refuse reserved names;
  - `edit` field names go through `P.own`;
  - `statBase:`/`statEnh:` check against `R.STATS`;
  - `skillRank:` and `skillTick:` find the skill by exact name in an array;
  - `sanitize` drops reserved custom-weapon keys.
- **Rules against stage 1 and the rulings:**
  - B3 order (DR, then mode, then slots) and Dying (countdown −1 on damage that gets through, none when immune);
  - B4 heal and rests;
  - B5 natural 20 doubles only the base die;
  - Amazing Success adds the Floor;
  - an untrained hit deals 1 + STR;
  - B7 ticks (never Passive or Heal) and tried-untrained;
  - untrained spells and Passive skills are refused;
  - B9 reroll (not on a natural 1, not at 0 Favor, not twice; Adv/Dis rerolls both dice);
  - extra action once per round;
  - B13 Evade spends one pip per round, and its outcome is applied before DR (GM ruling);
  - B19: nothing awards AI Favor;
  - Popularity floor 0 in `adjust`, `edit` and `sanitize`;
  - B18: no roll is blocked except for short mana, Dying, and untrained spells or Passive skills;
  - spell rank die: same as stage 1 (see M3).
- **Player undo:** reverts only when the top step is that seat's own. Any role other than `'gm'` is treated as a player, which fails safe.
- **Caps:** 12 crawlers, 4 codes, log 50, undo 20, 100 skills (`cap`). `DCC5.` ≤ 20,000 and `DCT1.` ≤ 60,000 characters are checked inside `DCCPlay`, so they are refused `invalid`.
- **Stage 1 data on load:**
  - records go through `P.loadStored` unchanged;
  - logs stored newest first are reversed into the store and written back in the same order;
  - degree labels are mapped to ids, and log rendering uses `degreeLabel(id)`;
  - old entries without `roll` just can't be re-called, which only affects a result panel that isn't saved anyway;
  - the stage 1 undo was never saved, so dropping its depth from 100 to 20 loses nothing stored;
  - more than 12 saved crawlers load.
- **Build:** `dist/site/js/dcc-rules.js` and `dist/lib/dcc-rules.mjs` join the four modules in order, and give the same result as `src/` for a fixed seed. The page gives the same result as Node (F2-AC8, page half). The tracker loads `local.js` in both the served page and the single-file page, and the F2-AC6 spy sees each UI change as an op, with none refused in normal play.
