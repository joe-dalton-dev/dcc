# Review K1: gear, advancement and loot rules, ops and server checks (Phase 4c, slice K1, PR 27)

Reviewer: an independent agent that wrote none of this code. Scope: `git diff origin/main...phase4c/k1-kit` (base af3da60), which covers `src/rules/kit.js` (new), the changes to `src/rules/actions.js`, `src/rules/play.js`, `src/worker/party/object.js`, `src/worker/party/authz.js`, `src/worker/schema.js` and `build.mjs`, plus the tests. I checked it against docs/SPEC.md "Workstream K" (decisions, the lead decisions from the K1 build, interfaces, the op table, K1-AC1 to AC9), the Workstream F contract (purity, a refused op leaves state unchanged, version/ver, undo, a player undoes only their own seat's change, server dice, AI Favor raised only by the GM, caps) and doc 02 section 8. I changed no file in the repo. Every scratch script lives in `/tmp/k1rev/` and only `require`s the repo's modules.

## What I ran

| Command | Result |
| --- | --- |
| `npm run test:unit` | pass (exit 0). 1524 tests. Every coverage gate is met. kit.js is at 99.05% lines and 95.97% branches; lines 297-301 (the stack split on equip, lead decision 5), 349 and 436-437 are not covered. |
| `npx vitest run tests/workers/k1-kit.test.mjs` | pass, 2 tests. No Workers test undoes a gift, so the `{rec, pair}` round trip through SQLite is untested (see N3). |
| `/tmp/k1rev/size.cjs`, `size2.cjs` | A kit of **10** items at the largest size that validates makes a DCT1 code of 65,073 characters. `importExport` then refuses it as `bad`. A kit of 100 such items makes a 468 KB record, an 8.4 MB undo stack for that one crawler, and a 624,001-character DCT1 code (B1). |
| `/tmp/k1rev/cpu.cjs` | With that 100-item kit, parsing the crawler's 20 undo rows takes about 12 ms and one `wealth` applyOp takes about 5 ms. Both happen on every op in `loadState`. |
| `/tmp/k1rev/exp1.cjs` | Reproduces S1 (an `applied` crafted into a DCT1 code takes STR from 6 to 906 on unequip), S3 (a player rerolls advancement through undo), S4 (gift undo goes stale and blocks other undos), N1 (an orphan custom weapon after skillRemove) and N5 (Heal advances to rank 2). It also confirms that the stack split keeps the Hotlist count and passes the strict sanitize. |
| `/tmp/k1rev/exp2.cjs` | `applied.attack.skill` of `__proto__` or `constructor` in an imported code changes the prototype of the live record's `attacks`, or adds an own `constructor` key, when the item is unequipped (part of S1). |
| `/tmp/k1-deep.mjs` | An item nested 10k to 63k levels deep inside a 128 KiB frame gets `invalid`, with no throw: the `JSON.parse` reviver catches the stack overflow. 1,000 levels parses and is then refused by `validateItem`'s key check. |

## Findings, highest severity first

### B1 (Blocking): nothing limits the kit's size, so one crawler can outgrow the DCT1 import limit and the party's storage and per-op budget

- **Where:** `src/rules/kit.js:165-174` (`room`/`newEntry` count entries only). The caps are `LIMITS.items: 100` and `LIMITS.qty`. `src/rules/play.js:362` (`exportCode` never checks the length) and `play.js:520` (`importExport` refuses more than `MAX_DCT1` = 60,000). `src/worker/party/object.js:660` (every op parses the whole undo stack). The worker schema allows each item record up to 16 KiB.
- **What goes wrong:** an item that passes `validateItem` can be about 4.4 KB of JSON (description 500, a celestial tier with 5 benefits of 500-character text, 8 weapon reminders, a 120-character note).
  - **10 such items** give a DCT1 export of 65,073 characters. `importExport` refuses it with `bad`. Through the normal play ops, the crawler can no longer be backed up, moved between devices or imported into a party: the export button produces a code that no import will take. That is data loss on the main hand-off path, and nothing tells the user.
  - **100 items** (allowed by `LIMITS.items`) give a 468 KB record. Each op writes the whole record twice (the crawlers row and a new undo row). The crawler's 20 undo rows come to 8.4 MB, and `loadState` parses all of them on every op (12 ms measured, plus about 5 ms of applyOp). A full party is about 100 MB, and its snapshot is about 5.6 MB per (re)connect. The F caps and the usage meter (which counts rows, not bytes) were sized for 5-10 KB records.
  - This-device mode keeps up to 12 crawlers plus undo in `localStorage`, which a few large kits will overflow (K2 inherits this).
  - Even ordinary kits get close: 100 plain items with a one-line description already give a 33,053-character code.
  - Raising `MAX_DCT1` is not a fix on its own: an `import` op with 4 codes of 60,000 already passes the 128 KiB frame cap (`MAX_MESSAGE_BYTES`).
- **Repro:** `node /tmp/k1rev/size2.cjs` (adds 5, 8, 10 and 100 maximal items, then exports and imports).
- **Fix:** add a byte budget for the record. For example, refuse `cap` when `JSON.stringify(rec).length` after the op would be over about 42,000. The DCT1 code is base64, so 4/3 of that plus the prefix keeps it at 60,000 or less. Check it in `newEntry` (itemAdd, lootRoll, the split in `wear`), in `itemEdit` (note) and on the receiver in `itemGive`. Add the same check to `sanitizeKit` (trusted mode trims, strict mode refuses), and make `exportCode` refuse or warn past `MAX_DCT1` instead of handing out a code that can't be imported. Add a test at the boundary. Optionally, also cap the per-item description and benefit text kept on a crawler.

### S1 (Should fix): `applied` is taken from imported records without checking it against the item, so a crafted DCT1 code hides stat, DR, mana and custom-weapon changes that appear when the item is unequipped

- **Where:** `src/rules/kit.js:394-420` (`cleanApplied`) and `kit.js:261-273` (`takeOff`).
- **What goes wrong:** `cleanApplied` checks only the ranges (stats −999..999, dr −999..999, mana −999..0) and takes `attack.skill` as any string of up to 60 characters. Unequipping then "takes back" whatever the code says.
  - A player who hands the GM a DCT1 code (B1 import, the usual way a crawler joins a party) can include a plain bronze ring marked as equipped with `applied: { stats: { STR: -900, INT: -900 }, dr: -500, mana: -999 }`. The sheet looks normal. The first `stow` or `itemRemove` gives STR 6 → 906, INT 5 → 905, DR 0 → 500 and mana 5 → 905 (repro in exp1.cjs, case 5).
  - `attack.skill` can be `__proto__`, `constructor` or any name. On unequip, `r.attacks[a.skill] = a.prev` changes the live record's `attacks` prototype, or adds a reserved key that `sanitize` refuses elsewhere (exp2.cjs).
  - In trusted mode, an equipped entry that is dropped (an unreadable item) or moved to the pack (a slot conflict, an `at` the item doesn't fit) leaves its applied numbers on the stats for good.
- **Fix:** in `cleanApplied`, check `applied` against what `putOn` could have produced for this item. Each `stats[k]` must have the sign of the item's counted bonus for `k` and be no larger than it (0 when the item has none). `dr` is likewise checked against `item.dr` plus its dr benefits. `mana` must lie between `-(the INT cut)` and 0. `attack` is allowed only when the item is a weapon whose `weapon.skill` names an Attack skill on the sheet (with the same `BAD_KEYS` guard as `weaponSkill`), and `attack.skill` must be that skill's name. Strict mode refuses anything else; trusted mode drops it with a note. The alternative is to leave `applied` out of the DCT1 export: import it as unequipped and let the GM re-equip.

### S2 (Should fix): players can still raise their own level with `edit level`, which the K decision says is GM-only "like AI Favor"

- **Where:** `src/rules/actions.js:722` (`level: numEdit('level', 1, 99, 'Level')`). There is no `favorRaise`-style check. `authz.js` lets the owner send every crawler op.
- **What goes wrong:** `levelUp` is GM-only in `authz` (correct), but `{type:'edit', field:'level', value:99}` from the owning player is applied. Repro: a player edit gives level 99. AI Favor is protected by the reducer's `favorRaise`; level is not.
- **Fix:** in `EDITS.level`, refuse `forbidden` when a non-GM actor raises the value (the same pattern as `aiFavor`), and add an authz/reducer test. If the GM prefers self-edits of level, record that as a lead decision and change the K decision text.

### S3 (Should fix, GM decision): a player can reroll advancement checks by undoing them

- **Where:** `src/rules/actions.js:868-881` (`undo`) together with `kit.js:652` (`advance`).
- **What goes wrong:** `advance` changes the record (ranks and ticks), so it pushes an undo step with the player's seat. The player can undo it (ticks and ranks come back) and roll again with fresh server dice until every skill goes up. In the repro, a player got a failed rank-4 check to pass on the third try. The log keeps every `advance` entry, so a GM who reads it can see what happened, but the server-dice guarantee in AC6 is gone for players. This is the same hole the F2 lead decision closed for AI Favor spent ("can't win back AI Favor ... by undoing it"). `itemUse` undo, which gives back a used consumable and the action, is milder and is probably fine as a mistake fix.
- **Fix:** mark steps from dice ops (`advance`; also `lootRoll` and `levelUp` for completeness) and refuse a player's undo of them (`forbidden`), as the AI Favor check does. Or limit it to "undo only before anything else", or leave it to the GM and say so in the spec.

### S4 (Should fix, or a recorded lead decision): a gift lets one player clutter another player's undo stack and block it, and the giver's own undo history can become stuck behind it

- **Where:** `src/rules/kit.js:558-590` (`itemGive`: the receiver's step carries the giver's seat) and `src/rules/actions.js:885-897` (`undoPair`, `stale`).
- **What goes wrong (repro exp1.cjs, case 3):**
  1. Player A gives B anything. B's top undo step now has `by: A's seat`, so B's player gets `forbidden` on undo until B makes another change. A can repeat this whenever B acts (A can add pebbles freely), so B can't undo their own mistakes. Each gift also uses one of B's 20 undo steps and bumps B's `ver`, so B's in-flight ops come back `stale`.
  2. Once the other crawler changes after the gift, undo on the gift's side is `stale` for everyone, the GM included, until the other crawler undoes its own later changes. The giver's (or receiver's) older history below the gift can't be reached. When the other crawler's pair step has been pushed out by the 20-step cap, it stays unreachable for good.
- **Fix (pick one, then record it):**
  - (a) Give the receiver's step the receiver's owner seat, or accept both seats for a paired step, so the receiver can turn the gift down (which also reverts the giver).
  - (b) Let the GM undo one side when the pair is stale, with a note.
  - (c) At minimum, don't let a gift between two players' crawlers go through without the receiver able to undo it.
  - Add a Workers test that undoes a gift from each side after a reconnect.

### N1 (Note): removing an Attack skill while a weapon sets it, or a later `customWeapon` on that skill, isn't squared with `applied.attack`

- **Where:** `src/rules/actions.js:811-824` (`skillRemove` deletes `attacks[n]` but leaves the item's `applied.attack`) and `kit.js:261-273`.
- **What:** with a weapon equipped on "Ladle Swing", `skillRemove Ladle Swing` and then unequipping writes `attacks['Ladle Swing'] = {die:'1d6', stat:'STR'}` back for a skill that is no longer on the sheet (repro case 2). A GM's `customWeapon` on that skill while the weapon is equipped is overwritten by `prev` on unequip. Neither is dangerous, but AC4 ("custom weapons exactly where they were") only holds when nothing touched the skill in between. The same goes for `edit statEnh:*`/`dr` while gear is equipped: unequip subtracts from the edited value (the decisions accept that the app "reminds, doesn't enforce").
- **Fix:** in `skillRemove` (and `customWeapon`), set `applied.attack = null` on any kit entry whose `applied.attack.skill` is that skill.

### N2 (Note): the stack split on equip (lead decision 5) has no test, and it can be refused `cap`

- **Where:** `src/rules/kit.js:296-301`, the uncovered lines in the gate output.
- **What:** I checked that it behaves: the rest stays on the Hotlist, the count is kept, and the result passes the strict sanitize. However, no test pins it. With 100 entries, equipping one of a stack is refused `cap`, which the op table doesn't list for `equip`.
- **Fix:** add tests for splitting from the pack and from the Hotlist, and for the `cap` at 100. Add `cap` (items full) to the `equip` row of the op table.

### N3 (Note): undo rows tell `{rec, pair}` from a bare record by `saved.pair` being truthy

- **Where:** `src/worker/party/object.js:661-664, 739`.
- **What:** this is safe today. `DCCPlay.sanitize` builds a fixed set of top-level keys, so no stored record has `pair`, and an op can't add one. A crafted record or op therefore can't mix up the two shapes. But it depends on no future record field ever being called `pair`. Separately, and from before this PR: `step.log` (the log entries an undo restores) is never persisted, so `restoreLog` has no effect in party mode.
- **Fix:** store a tagged wrapper (`{ k: 2, rec, pair }`) or add a `pair` column. Add the Workers round-trip test mentioned in S4. Track the `step.log` persistence as an F follow-up.

### N4 (Note): `lootRoll` and `levelUp` are GM-only in `authz.js` alone

- **Where:** `src/worker/party/authz.js:43`. The reducer (`kit.js` lootRoll and levelUp) doesn't check `actor.role`.
- **What:** this is correct as wired: the party server always calls `authorize` first, and this-device mode acts as `gm`. The F contract, though, puts "what an op does" rules such as AI Favor in the reducer as well.
- **Fix (optional):** `if (x.actor.role !== 'gm') fail('forbidden')` in both, for defence in depth.

### N5 (Note): advancement ignores per-skill rank caps and the learn path skips the name guards

- **Where:** `src/rules/kit.js:664` (`rk < 15`) and `kit.js:695-712` (`learn`).
- **What:**
  - A ticked Heal (possible from an imported or crafted code; strict `sanitize` keeps `tick: true` on Heal) is rolled and goes to rank 2, past `MAX_RANK.Heal = 1` (repro case 4).
  - `learn` doesn't apply `skillAdd`'s `BAD_KEYS` check.
  - The book lookup is `own(R.SKILLS, name)` with exact case, so `dodge` from Tried untrained becomes an own Utility skill.
  - A spell name is learned as a Utility skill (`skillAdd` would make it a Spell).
- **Fix:** roll only `s.rk < maxRank(s.n)` (export `maxRank` from DCCActions or move it), and in `learn` reuse `skillAdd`'s name resolution (book, then spell, then own) and its `BAD_KEYS` guard.

### N6 (Note, for the GM): `import` with `replace` wipes the kit

- **Where:** `src/rules/actions.js` `replaceCrawler`, and `play.js` (`fromCode` gives an empty kit).
- **What:** this follows the existing lead decision ("Replace resets it to the code") and can be undone. However, re-importing an updated builder code (DCC5) now also throws away every item, the gold and the junk.
- **Fix:** if that isn't intended, carry the old kit over unequipped (with `applied` dropped) when the code has no `kit`.

## Checked and fine

- **authz:** a player can act only on `op.cid` they own. `itemGive` is checked on the giver only (as the spec says), and the receiver can't be changed except by that gift. `lootRoll` and `levelUp` are GM-only. A paired step's receiver side carries the giver's seat, so the receiving player can't undo it, and the giving player can't send ops for the receiver's `cid`.
- **schema:** every K op is a strict object; `slot`, `to`, `when`, `field` and `reason` are enums; ints are range-checked. `__proto__`, `constructor` and `prototype` keys at any depth are refused by the reviver before zod runs, and deep nesting is refused without a throw. Records are limited to 16 KiB and then rebuilt by `validateItem` and `validateLootTable` into fresh objects (`recordOf` copies into a null-prototype object first). `typed` keys are limited to 100.
- **object.js:** `loadState` → `applyOp` → `transactionSync(persist)` has no `await`. Extra crawlers are loaded once each (`cid in logs` on a null-prototype map). The undo partner is pushed only for `undo`. A refused op persists nothing.
- **Reducer:** inputs aren't mutated (`begin` copies the maps; `openOther` clones). The log id counter is shared through `x.seq`, and item ids through `x.ids`, so `x` and `y` don't collide. The checks `equip`/`unequip`/`give`/`remove` reversal, clamping, two items each lowering INT with mana given back, and a displaced item all came out exact in my runs. `effects()` runs `equip` on a clone and doesn't throw on a refusal. `lootRoll` uses `DCCLibrary.rollLoot` with `x.rng`, and the text-entry fallback always validates (the text is trimmed and non-empty, sliced to 60). `levelUp` stays at 99, kill is held to 0..15, and `d2` applies to the party's lowest level (lead decision 8). The doc 02 §8 boss table matches `BOSS_TIERS`.
- **Strict re-import:** none of the reducer paths I tried (split, give, displaced item, hotSpell, skillRemove of a hot spell, undo) left a record that strict `sanitize` refuses, apart from size (B1).
