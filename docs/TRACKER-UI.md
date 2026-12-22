# Party Tracker: screen contract (workstream B)

Written by the B builder before the UI. Tests use only the `data-testid`s below, the test hook, and visible text the spec requires. Once written this list only grows; a testid is never renamed or removed without telling the lead.

Conventions
- Every testid is unique on the page at any moment unless marked **(many)**. Rows marked (many) carry `data-name` or `data-id` to pick one.
- Toggles and chips that can be "on" use `aria-pressed="true|false"`. Tabs use `aria-selected`. Disabled controls have the `disabled` attribute and stay in the DOM.
- Numbers in readouts are plain digits. Signs in readouts and working lines use the real minus sign `−` (U+2212) and `+`; a mod prints as `+3`. Input fields hold ASCII digits (`-2`).
- Hidden means not rendered (absent from the DOM), unless the entry says otherwise.
- The page renders after every change; the result of a roll or damage entry is in the DOM before the click handler returns (N6).

## Test hook

`window.__dccTracker`:

| Member | Does |
|---|---|
| `records()` | array of all crawler records on the device (deep copies), party order |
| `current()` | the selected crawler record (deep copy) or `null` |
| `setRng(fn)` | replace the dice source; `fn()` returns a number in [0,1). `setRng(null)` restores `Math.random` |
| `log(id?)` | roll log entries for crawler `id` (default: current), newest first |
| `undoDepth()` | number of undo steps for the current crawler |

`window.DCCRules` and `window.DCCPlay` are the module globals.

Storage keys: `dccTracker.v1.crawler.<id>`, `dccTracker.v1.log.<id>`, `dccTracker.v1.ui`. Record shape: see "Record" at the end.

## Page frame (always present)

| testid | What |
|---|---|
| `app-title` | header title: the current crawler's name, or `Party` when none |
| `app-sub` | header sub-line: `#<number> · <species> · <size>` and `Level N · Floor F` (only with a crawler) |
| `save-state` | header chip: `Saved ✓`, or `Not saved!` while any storage key's last write failed (each key stays failed until that same key saves again), while storage is blocked, or after a tab conflict |
| `save-banner` | B11-AC2 banner (role=alert), shown while any write has failed, and at load when storage is blocked (a probe write fails). Text starts `This device can't save` |
| `save-banner-code` | read-only textarea in the banner with the current crawler's `DCT1.` export code |
| `save-banner-copy` | copies that code |
| `load-problem` | shown only when a saved record couldn't be parsed at all or has an unknown schema; names how many were left untouched |
| `load-notice` | shown when a crawler from this device's storage broke a limit and was trimmed to fit (it is never discarded); lists what was fixed. `load-notice-ok` dismisses it |
| `conflict-banner` | `Changed in another tab`: this tab's change was refused because another tab or window changed or removed the crawler since this tab read it; nothing was overwritten. `conflict-reload` reloads the page |
| `tab-party` `tab-status` `tab-roll` `tab-log` `tab-edit` | the five tabs (`aria-selected`). Status, Roll and Edit are `disabled` until a crawler exists |
| `view-party` `view-status` `view-roll` `view-log` `view-edit` | the five views; only the selected one is rendered |
| `toast` | short confirmation line after an action (e.g. `Lost 6 slots`), role=status. Replaced by the next toast, emptied after about 2.6 s and when switching crawler |

Phone (< 900 px): tabs are a bar fixed to the bottom. Laptop: tabs sit under the header.

## 1. Party and import (`view-party`)

| testid | What |
|---|---|
| `party-empty` | shown when no crawler is on the device |
| `party-list` | list of crawlers |
| `party-row` (many) | one per crawler, `data-id` = record id, `aria-current="true"` on the selected one. Tap selects it and opens Status |
| `party-row-name` (many) | `Crawler <name>` |
| `party-row-meta` (many) | `#<number> · <species> · Level N · Floor F` |
| `party-row-band` (many) | health percent, e.g. `60%` (plus `Dying`/`Dead` when so) |
| `party-row-health` (many) | `6/10 slots · 3/5 mana` |
| `import-code` | textarea: paste one or more `DCC5.` or `DCT1.` codes, separated by spaces, commas or new lines |
| `import-add` | adds them |
| `import-clear` | empties the box and the message |
| `import-msg` | result line. Errors have `data-kind="error"`, success `data-kind="ok"` |

Import rules (B1):
- Size limits, checked first and before any decoding: a whole paste over 200,000 characters is refused as soon as it is pasted (`too long`, the box is emptied so the browser never lays it out); a `DCC5.` code over 20,000 characters or a `DCT1.` code over 60,000 is refused (`Code N is too long to be a crawler code`). Nothing is added. (`DCT1.` gets 60,000 because a crawler with long campaign lists exports to about 22,000.)
- Prefixes: text starting `DCC5.` or `DCT1.` is decoded; another `DCC<n>.`/`DCT<n>.` prefix is `old`; anything else is `not a crawler code`.
- A `DCT1.` code with any field of the wrong type or out of range (e.g. `state.slotsLost` = `"lots"` or `99`) is refused as `damaged`; `DCCPlay.importExport` throws `Error('bad')` for it. Strings are capped (names 40, notes 400, `origin` 8000 and must look like a `DCC5.` code).
- All-or-nothing: every code in the box is checked first. If any is bad or old, nothing is added and `import-msg` (`data-kind="error"`) names each refused code by its position and reason. Reasons: old prefix → text contains `old` (e.g. `Not added: code 1 is an old DCC3 code`); damaged → contains `damaged`; unknown → contains `not a crawler code`. Storage and the party are untouched.
- A `DCC5.` code builds a fresh record (`DCCPlay.fromCode`). A `DCT1.` code restores the exported record (`DCCPlay.importExport`) with a new `id`.
- After a successful add: `import-msg` `data-kind="ok"` says `Added N crawler(s)`; the box is cleared; the last added crawler is selected.
- `import-warn`: shown with the ok message when a `DCC5.` code is unfinished in the builder (`DCCRules.problems` not empty); lists the problems; the crawler is still added.

Prompts, shown one at a time in `view-party` before the crawler goes in:

| testid | What |
|---|---|
| `dup-prompt` | B1-AC4: `<name> is already here`. Matches by name + crawler number |
| `dup-replace` | replace the existing crawler with the code (same `id`; undo brings the old record back) |
| `dup-keep` | ignore this code; the existing crawler is unchanged |
| `cw-prompt` | B16-AC2: `<name>'s weapon needs damage` for a custom weapon ("GM sets the damage") |
| `cw-die` | group of die buttons `cw-die-1d2` `cw-die-1d4` `cw-die-1d6` `cw-die-1d8` `cw-die-1d10` `cw-die-1d12` (`aria-pressed`; default `1d6`) |
| `cw-stat-STR` `cw-stat-DEX` `cw-stat-CON` `cw-stat-INT` `cw-stat-CHA` `cw-stat-none` | damage stat (`aria-pressed`; default STR), the same choices as Edit |
| `cw-range-melee` `cw-range-ranged` | melee or ranged (default melee), so the weapon's chip is right. Stored as `range: 'Ranged'` only when ranged |
| `cw-preview` | the attack line, e.g. `Tire Iron: d20 + 3 + STR mod to hit · 1d6 + 1d2 + STR mod` |
| `cw-confirm` | saves the choice into `record.attacks` and adds the crawler |

## 2. Status (`view-status`)

| testid | What |
|---|---|
| `status-level` | `Level N` |
| `status-floor` | `Floor F` |
| `health-now` | `12/20` (health now / max health) |
| `health-slots` | `6 of 10 slots` |
| `health-band` | `60% · yellow`, `100% · green`, `30% · red`, `0% · dying`, `0% · dead` |
| `health-bar` | the bar; `data-band` = `green|yellow|red|dead`; `aria-label` spells it out |
| `health-slot` (many) | 10 slots left to right, `data-on="1"` kept / `"0"` lost, `data-index` 1–10. Text: the slot value and its percent, e.g. `2` and `10%` |
| `mana-now` | `3/5` |
| `evade-value` | `d20 +2` |
| `evade-detail` | `DEX +2 · Dodge 0 · buffs 0` |
| `dr-value` | DR number |
| `ai-minus` `ai-value` `ai-plus` | B19-AC1. Minus is `disabled` at 0 |
| `pop-row` | B20-AC4. Absent on Floor 1; from Floor 2 shows `pop-minus` `pop-value` `pop-plus` (never below 0) |
| `standing-value` | total standing modifier on every d20 roll: `None`, or e.g. `−2` |
| `standing-detail` | its parts, e.g. `−2 Minor Injury` |
| `standing-clear` | clears the hand-set part (shown when it isn't 0) |
| `reminders` | list of reminder chips |
| `reminder` (many) | one per reminder, `data-name` = its text (e.g. `Minor Injury`). Injuries show their penalty |
| `reminder-toggle` (many, inside `reminder`, injuries only) | switches the penalty on/off (`aria-pressed`). Evade-noted injuries start off ("after combat") |
| `reminder-clear` (many, inside `reminder`) | removes it |
| `reminder-add-kind` | select: `Minor Injury`, `Major Injury`, `Long-Term Minor Injury`, `Long-Term Major Injury`, `Fatigued`, `Held`, `Other…` |
| `reminder-add-text` | text for `Other…` |
| `reminder-add` | adds it (injuries added here start with the penalty on). A note without a penalty is kept once per text; at most 40 reminders, the oldest notes without a penalty go first |
| `injury-prompt` | when In combat is switched off and an injury noted by Evade is still paused: `Start the injury penalties now?` `injury-start` switches them on (undoable), `injury-skip` dismisses |
| `combat-toggle` | "In combat" switch (`aria-pressed`). Only while on do rolls spend action pips |
| `action-pips` | pips, `data-left` = actions left |
| `actions-left` | `2 of 2 left` / `1 of 2 left` / `3 of 3 left` after an extra action |
| `new-round` | refills to 2, clears the extra-action and Evade-this-round marks |
| `extra-action` | B9-AC3: +1 non-attack action for 1 AI Favor; once per round; `disabled` at 0 Favor, when bought, or Dying |
| `open-damage` | opens the damage sheet |
| `open-heal` | opens the Heal & rest sheet (heal part) |
| `open-rest` | opens the same sheet scrolled to Rest |
| `open-evade` | Roll tab with Evade picked |
| `open-roll` | Roll tab |
| `undo` | B3-AC5/B15-AC3: undoes the last change to this crawler; `disabled` when nothing to undo. `undo-label` inside shows what it undoes, e.g. `Take 6 slots` |
| `attack-row` (many) | attacks and spells on the sheet, `data-name` = skill name. Shows the to-hit and damage line, e.g. `d20 +6 · 1d10 + 1d2 + 3 Bludgeoning` |
| `attack-chip` (many) | B18-AC1 reminder chips inside a row: range text, `Two hands`, `Needs ammo`, `Once per round`, `Reload after a Major Fail`, `Target Held on a hit`, `Lose 1 slot on a hit`, `No damage stat`, `Interrupt`, `Self only` |
| `attack-ai` (many) | B19-AC2 AI Favor tag, e.g. `AI Favor 1` or `AI Favor 1 if no Damage Effect` |
| `attack-roll` (many) | opens Roll with that attack/spell picked (Heal's button is `status-cast-heal` instead) |
| `status-cast-heal` | casts Heal: 1 mana, +2 slots, no roll, no tick, 1 pip in combat. `disabled` with a reason when Dying or mana < 1 |
| `dying-banner` | B3-AC4, shown while Dying: `Dying`, `dying-count` (rounds left), text `rounds left` |
| `dying-tick` | Clean Up tick: countdown −1 |
| `dead-banner` | shown when the countdown reached 0: `Countdown over` … GM has the final word; Undo still works |
| `cant-act` | shown while Dying/dead: rolls, Evade and Heal cast are locked |

## 3. Roll (`view-roll`)

Setup:

| testid | What |
|---|---|
| `roll-blocked-dying` | shown instead of the roll button while Dying or dead: `A Dying crawler can't roll or spend actions` |
| `roll-kind-attack` `roll-kind-spell` `roll-kind-skill` `roll-kind-stat` `roll-kind-evade` | what to roll (`aria-pressed`) |
| `roll-option` (many) | choices for the kind, `data-name` = skill name / stat code (`STR`…) / `Evade`; `aria-pressed` on the picked one. Each shows its bonus (`+6`) and chips (`attack-chip`, `attack-ai`) |
| `roll-option` at Rank 0 | a skill at Rank 0 rolls as untrained (Disadvantage, stat mod only, no tick, untrained hit 1 + STR); a Rank-0 spell or Passive skill is blocked |
| `untrained-pick` | select of skills not on the sheet for this kind (attack: weapon and unarmed skills; skill: Utility and Passive book skills; spell: book spells). Choosing one makes it the subject |
| `roll-blocked` | B5-AC4/B7-AC3 reason the roll can't go, e.g. `Needs 3 mana. Marcus has 2 of 5.`, `Spells can't be used untrained`, `Passive skills can't be used untrained` |
| `cast-heal` | (spell kind) casts Heal like `status-cast-heal` |
| `roll-adv` `roll-dis` | Advantage / Disadvantage toggles (`aria-pressed`); both on cancel |
| `roll-mod` | number input, this roll's modifier (default 0); `roll-mod-minus` `roll-mod-plus` step it. Resets to 0 after every roll (the standing modifier is the persistent one) |
| `roll-standing` | the standing modifier that will be added: `None` or `−2` |
| `roll-target` | number input, optional target. Blank = the GM calls the degree |
| `diff-stat` `diff-unopposed` `diff-opposed` | B6-AC1 chips: `Stat 11`, `Unopposed 12`, `Opposed 11 + mod` (Floor 1). Tapping fills `roll-target` (opposed adds `roll-opp-mod`) |
| `roll-opp-mod` | number input, the opponent's mod for the opposed chip (default 0) |
| `dice-app` `dice-typed` | B8: app rolls / type my own die (`aria-pressed`) |
| `typed-d20-1` `typed-d20-2` | typed d20 values (the second only with Advantage or Disadvantage). Emptied after each typed roll, and not shown while a typed roll's result is open (tap Done first) |
| `typed-error` | refusal for an out-of-range typed value: `A d20 shows 1 to 20…` / `A d6 shows 1 to 6…` |
| `roll-go` | rolls. Label `Roll d20 +6` (attack/skill/stat/evade) or `Cast Fire Fingers (3 mana)` |
| `roll-note` | after a roll that spent nothing: e.g. `No actions left this round (not blocked)` |

Result (`roll-result`, shown after a roll until `roll-done`):

| testid | What |
|---|---|
| `result-title` | what was rolled, e.g. `Warhammer`, `Longsword (untrained)`, `Strength check`, `Evade` |
| `result-d20` (many) | each d20 face; `data-kept="1"` on the kept die, `"0"` on the dropped one |
| `result-mode` | `Advantage: kept the higher` / `Disadvantage: kept the lower` / `Typed` … |
| `result-working` | `14 + 3 rank + 3 STR + 1 mod − 2 standing` (terms that are 0 are left out, except the die) |
| `result-total` | the total, digits only |
| `result-typed` | shown when the d20 was typed: `typed` |
| `degree-crit` `degree-amazing` `degree-success` `degree-near` `degree-fail` `degree-major` `degree-critfail` | B6 degree chips (`aria-pressed`). Natural 20 → crit picked and the rest disabled; natural 1 → critfail likewise; otherwise crit/critfail disabled. With a target the app picks the degree (the player may still change it); with none, nothing is picked until tapped |
| `result-degree` | label of the picked degree (`Amazing Success`…) or `Tap the degree the GM calls` (the heading above the chips just says `Degree`) |
| `ai-reroll` | B9-AC1: spend 1 AI Favor to reroll the whole d20 roll once (both dice with Adv/Dis). `disabled` on a natural 1, at 0 Favor, or after one reroll |
| `reroll-d20-1` `reroll-d20-2` | typed mode only, on the result card: the NEW d20 (both with Adv/Dis). `ai-reroll` refuses (`reroll-error`) and spends nothing until they hold 1–20 |
| `tick-msg` | B7-AC1: `✓ Warhammer ticked for advancement` |
| `untrained-msg` | B7-AC2: `Longsword added to Tried untrained` |
| `reminder-chips` | B18-AC1 chips of the rolled attack (never block) |
| `evade-adv-msg` | B13-AC3 (Evade, crit or amazing): `Advantage on your next attack against that mob` |
| `evade-to-damage` | (Evade) opens the damage sheet with this degree as the Evade outcome |
| `roll-done` | closes the result |

Damage (inside `roll-result`, attack/spell only, after a hit degree: crit, amazing, success):

| testid | What |
|---|---|
| `damage-total` | damage total, digits only |
| `damage-working` | e.g. `1d10 [6] + 1d2 [1] + 3 STR + 1 Floor = 11`; crit `2d10 [7, 4] + 1d2 [2] + 3 STR = 16`; untrained `Untrained hit: 1 + 3 STR = 4` (`+ 1 Floor` on Amazing) |
| `damage-die` (many) | each damage die face, `data-die` = `d10`… |
| `damage-type-dice` | switches to typing damage dice; shows `typed-base-1…n`, `typed-rank-1…n` inputs and `damage-typed-go`. When the d20 was typed, a hit opens these inputs straight away and `damage-total` / the log entry appear only once they are filled |
| `typed-base-1` … `typed-rank-1` … | typed damage dice (range-checked against the die; `typed-error` on refusal) |
| `damage-typed-go` | uses the typed dice |
| `noggin-prompt` | B18-AC2 after a Noggin Nocker hit: `noggin-lose` (takes 1 slot, undoable) and `noggin-skip` |

## 4. Damage sheet (`sheet-damage`) and Heal & rest sheet (`sheet-heal`)

Sheets are dialogs over the current view; `sheet-close` closes either.

Damage:

| testid | What |
|---|---|
| `dmg-amount` | number input (raw damage); `dmg-minus` `dmg-plus` |
| `dmg-type` | select of damage types (for the log/undo label only) |
| `dmg-dr` | number input, DR for this hit, starts at the sheet's DR (changing it here doesn't change the sheet) |
| `dmg-mode-normal` `dmg-mode-resist` `dmg-mode-vuln` `dmg-mode-immune` | `aria-pressed` |
| `evade-none` `evade-amazing` `evade-success` `evade-near` `evade-fail` `evade-major` `evade-critfail` | Evade outcome the GM called (default `evade-none`). `evade-amazing` covers natural 20 and Amazing |
| `dmg-area` | area attack toggle: a successful Evade halves instead of avoiding |
| `dmg-working` | the working, e.g. `14 − 2 DR = 12 → 6 slots`; with Evade first: `14 + 1 Floor = 15 · 15 − 2 DR = 13 → 6 slots`; `14 × 2 = 28 · 28 − 2 DR = 26 → 13 slots`; resist `14 − 2 DR = 12 ÷ 2 = 6 → 3 slots`; plus `slot value 2 · remainder 0 ignored` |
| `dmg-outcome` | what applying does, e.g. `6/10 → 0/10. Dana starts Dying with 2 rounds` |
| `dmg-apply` | `Take 6 slots` (or `Take 0 slots`; avoided → `Evaded: no damage`). Applies, closes the sheet, logs nothing |

Heal & rest:

| testid | What |
|---|---|
| `heal-amount` | number input, slots to heal; `heal-minus` `heal-plus` |
| `heal-apply` | `Heal 2 → 8/10` |
| `heal-cast` | Cast Heal (as `status-cast-heal`) |
| `revive-prompt` | healing or any rest on a dead crawler first asks `Bring <name> back? (GM's call)`: `revive-yes` goes ahead (clears dead), `revive-no` cancels |
| `mana-amount` | number input; `mana-restore` restores that much; `mana-full` restores to max |
| `rest-hour` `rest-short` `rest-long` `rest-day` | rests (B4-AC2), clearing the injuries they end |
| `heal-msg` | what the last heal/rest did, including the capped part, e.g. `+2 slots → 10/10 (1 over the cap ignored)` |

## 5. Edit and export (`view-edit`)

Every edit applies on `change` (blur/enter) and on the −/+ buttons, goes through undo, and saves.

| testid | What |
|---|---|
| `edit-name` `edit-no` `edit-pronouns` `edit-species` | identity text inputs |
| `edit-level` `edit-floor` `edit-dr` `edit-evade-buff` `edit-health` `edit-mana` `edit-ai` `edit-pop` `edit-standing` | number inputs; each has `<id>-minus` and `<id>-plus` buttons. `edit-health` is slots now (0–10; 0 starts Dying, >0 ends it). `edit-mana` is capped 0–max |
| `edit-standing-note` | text note for the hand-set standing modifier |
| `edit-stat-STR-base` … `edit-stat-CHA-base` | unenhanced scores |
| `edit-stat-STR-enh` … `edit-stat-CHA-enh` | enhanced scores (drive everything) |
| `edit-stat-STR-mod` … | the mod from the enhanced score, `+3` |
| `edit-slot-value` `edit-health-max` `edit-max-mana` `edit-evade` | derived chips: `Slot value 2`, `Health 20`, `Max mana 5`, `Evade d20 +2` |
| `edit-skill` (many) | one per skill, `data-name`. Text: stat · kind · source, and `ticked` when ticked |
| `edit-skill-rank` (many) | rank input (0–15) inside the row; `edit-skill-minus` / `edit-skill-plus` |
| `edit-skill-tick` (many) | advancement tick toggle (`aria-pressed`) |
| `edit-skill-remove` (many) | removes the skill |
| `edit-cw-die` / `edit-cw-stat` / `edit-cw-range` (many, `data-name`) | selects for a custom weapon's die, damage stat (any of the five, or none) and Melee/Ranged |
| `untried-chip` (many) | skills tried untrained; tap fills `add-skill-name` |
| `add-skill-name` | text input with a list of book skills and spells |
| `add-skill-stat` | stat select (used for a non-book skill) |
| `add-skill-rank` | rank (default 1) |
| `add-skill-go` | adds it; a book skill takes its book stat and kind; adding removes it from Tried untrained |
| `add-skill-msg` | refusal, e.g. `Already on the sheet`, or the 100-skill limit |
| `edit-undo` | same as `undo` |
| `export-code` | read-only textarea: the current crawler's `DCT1.` code (no log) |
| `export-copy` | copies it; `export-msg` reports copied or "select and copy" |
| `remove-crawler` | asks `remove-confirm` / `remove-cancel` before deleting this crawler and its log |

## 6. Log (`view-log`)

| testid | What |
|---|---|
| `log-filter-all` | all crawlers (`aria-pressed`) |
| `log-filter` (many) | one per crawler, `data-id` |
| `log-empty` | no rolls yet |
| `log-row` (many) | newest first, at most 50 per crawler; the All view shows the newest 50 overall |
| `log-time` | `21:44` (local 24 h) |
| `log-who` | `Dana · Warhammer` / `Dana · Warhammer damage` / `Dana · Strength check` |
| `log-dice` | dice and terms: `Adv d20 [14, 9̶] +3 rank +3 STR +1 mod −2 standing`, `d10 [6] + d2 [1] +3 STR +1 Floor`; the dropped d20 is in `<s>` |
| `log-total` | the total |
| `log-degree` | the degree label (empty for damage) |
| `log-typed` | chip `typed` when any die was typed |
| `log-reroll` | chip `AI Favor reroll` with the first roll's dice |

## Record (one per crawler, `DCCPlay.SCHEMA` = 1)

```
{ schema: 1, id: 'c…', owner: '', origin: 'DCC5.…',
  identity: { name, no, species, size, pronouns, animal, baggage: {trauma, looseEnds, regrets}, gear: {clothing, pocket, odd} },
  stats: { STR: {base, enh}, INT: {…}, CON: {…}, DEX: {…}, CHA: {…} },
  skills: [ { n, rk, st, kind /* Attack|Utility|Passive|Spell */, ck, tick, src, bk /* 1 book, 0 own */ } ],
  attacks: { '<custom weapon>': { die: '1d6', stat: 'STR'|'DEX'|'' } },
  state: { slotsLost, mana, aiFavor, popularity, level, floor, dr, evadeBuff,
           standing: { v, note }, dying /* null or rounds left */, dead,
           actions, extraBought, evaded, inCombat, untried: [names],
           reminders: [ { t, pen /* 0, -1, -2, -5 */, on } ] },
  updated: { at: ISO time, by: 'this device' } }
```

Log entry: `{ t, cid, who, what, kind /* d20|damage, and use|give|advance|loot|level (spec K) */, mode, dice, kept, first /* dice before an AI Favor reroll, or null */, terms, total, degree, typed, reroll }`.

## Lead decisions applied (fix round 1, 2026-12-09)

- Rests are cumulative: a long rest also ends what a short rest ends; a full day also ends what a long rest ends. Rests clear only injuries in Reminders; a hand-set standing modifier is never cleared by a rest.
- Area attack with an Amazing or natural-20 Evade: damage halved, plus the Advantage-on-next-attack reminder.
- Untrained attack with a natural 20: damage stays 1 + STR mod (no dice to double, no Floor: a crit is not an Amazing Success). Amazing Success on an untrained hit adds the Floor.
- Damage while Dying: the countdown drops by 1 whenever the damage after Evade, DR and resist/vulnerable/immune is above 0, even if it marks no slot.
- Editing an unenhanced score moves the enhanced score by the same amount.
- Popularity is clamped at 0 (GM question pending).
- Spell damage (GM ruling, doc 12, 10 Dec 2026; lead decision from review-F2): the spell's base die + INT mod at ranks 1 to 4; from rank 5, add the spell's own rank 5 upgrade die (Dirt Clod +2d2, Fire Fingers +1d4, Frost Scar +1d4, Shock Treatment +1d2, Soul Collector +1d4). Spells never take the Table 14 rank die. `DCCActions.rankDieOf` holds the rule; the builder's spell line has no rank die.

## Fix round 2 (review-B, verify-B), 2026-12-09

- Limits held at the source: reminders ≤ 40 (notes without a penalty de-duplicated), skills ≤ 100, tried-untrained a case-insensitive set ≤ 60 (oldest dropped). `DCCPlay.addReminder`, `addUntried`, `LIMITS`.
- Records from this device's storage load through `DCCPlay.loadStored` (trusted): over-long lists are trimmed, out-of-range numbers clamped, wrong types defaulted, and a `load-notice` lists the fixes; the crawler is never discarded. A `DCT1.` code from outside stays strict (`importExport` throws).
- Save status is per storage key; a probe write at load detects blocked storage.
- Two tabs: a `storage` event refreshes the changed crawler (its undo history is dropped, since it no longer matches). Before writing, a crawler whose stored `updated.at` is newer than this tab's copy (or that was removed) is not overwritten: `conflict-banner`.
- Every name-keyed lookup is an own-property lookup (`DCCPlay.own`); `__proto__`, `constructor` and `prototype` are never used as custom-weapon keys.
- The roll log from storage is checked entry by entry (bad entries dropped) and every value is escaped.
- Health and mana come back by amount through `DCCPlay.heal` and `DCCPlay.restoreMana` (no preset items, C1); rest previews are computed with `DCCPlay.rest`.
- The export code leaves out fields the import rebuilds exactly (default check text, false ticks, own-skill flag 0, Utility kind, reminder penalties), so it stays short.

## Workstream C (content cleanup), 2026-12-10

- C1: the heal sheet's preset buttons are gone (their testids are removed, with the lead's knowledge). The sheet keeps `heal-amount` `heal-minus` `heal-plus` `heal-apply`, `heal-cast`, `mana-amount` `mana-restore` `mana-full`, `rest-hour` `rest-short` `rest-long` `rest-day` and `heal-msg` (plus `sheet-close` and, on a dead crawler, the `revive-*` prompt). Healing by amount never ends an injury.

## Party mode (F4, spec F4-AC1)

Written before the party UI (F4-AC1). The tracker has two modes. **This-device mode** (`/tracker/`) is everything
above, unchanged: crawlers in `localStorage`, every testid as listed. **Party mode** (`/p/<partyId>`) shows the same
screens, testids and test hook, but the crawlers, logs and versions come from the party server over a WebSocket
(spec F3 protocol) and nothing about a crawler is stored on the device. Every crawler change is the same op as in
this-device mode, sent to the server; the page changes only when the server's `event` (or `snapshot`) arrives, so a
roll's result appears after the round trip, not before the click handler returns (N6 applies to this-device mode).

Differences in party mode:
- `save-state` says `Live ✓` while connected and `Offline` otherwise; `save-banner`, `conflict-banner`,
  `load-problem` and `load-notice` never show (nothing is saved on the device).
- `import-code` / `import-add` are shown to the GM only. `remove-crawler` is GM only.
- `undo` is enabled whenever the viewer may act on the crawler (the server keeps the undo steps and refuses with a
  toast when there is nothing of yours to undo); `undo-label` says `last change`.
- A player's crawler is the one it claimed. Every other crawler is **read-only** for that player: the controls that
  change it are `disabled` (navigation, roll setup choices and copy buttons stay enabled).
- While `conn-state` is not `Live`, every state-changing control on the page is `disabled`.

### This-device page (`/tracker/`)

| testid | What |
|---|---|
| `party-start` | button in `view-party`: `Start a live party`. Creates a party (`POST /api/parties`), keeps only the invite link on this device, then moves this page to `/p/<partyId>` (no fragment; `history.pushState`) and runs the party there as GM, showing both links from the create answer, held in memory only. The GM secret is never put in a URL (review-F4 decision 6). Back returns to `/tracker/` and reloads it. `disabled` while the request runs |
| `party-start-msg` | refusal line under it, e.g. busy or not reachable (`data-kind="error"`) |
| `party-busy` | shown instead of starting when the site is over its daily limit (503 `busy`): `The live parties are busy today` … `back tomorrow` |

### Party page (`/p/<partyId>`)

Page frame additions (always present in party mode, above the tabs):

| testid | What |
|---|---|
| `party-bar` | strip under the header: the party's name (`party-name`, plain text) and `conn-state` |
| `party-name` | the party's name (any markup shows as text) |
| `conn-state` | `data-state` = `connecting` \| `open` \| `reconnecting` \| `closed`. Text: `Connecting…`, `Live`, `Reconnecting…`, `Offline` |
| `party-role` | `GM` or `Player` (`Player · <crawler name>` once claimed) |
| `stale-banner` | role=alert, shown after the server refused a change as `stale`: `<name> changed on another device first` … `nothing was overwritten`; the page already shows the current state. `stale-ok` dismisses it |
| `signed-out` | full-page notice (replaces the tabs and views) when this device's link was reset, or it has no session for this party: `This link no longer works` … ask the GM for a new link |
| `party-missing` | full-page notice when the party doesn't exist (deleted, or never was): `This party is gone` |
| `party-busy` | full-page notice when the site is over its daily limit (503 `busy`, socket close 4029): `The live parties are busy today` … `back tomorrow` |
| `party-error` | full-page notice for anything else that stops the page (e.g. the server isn't configured): `Something went wrong` |
| `rate-banner` | role=status: the server said slow down (`rate`); `Too many changes at once` |
| `gm-note` | role=status: this device is already the party's GM and opened the invite link. The link was not traded (the device stays GM) and the fragment is removed: `You're the GM of this party; share the invite link instead`. `gm-note-ok` dismisses it |

`signed-out`, `party-missing`, `party-busy` and `party-error` each link back to `/tracker/` (`party-home`).

Party view (`view-party`) additions:

| testid | What |
|---|---|
| `party-links` | GM only: the links card |
| `link-gm` | GM only, and only while this page knows the GM link (just after creating the party or opening the GM link; it is never stored): text content is exactly the full GM link `https://<host>/p/<id>#gm=<secret>`. Labelled **Keep this private**. When not known, `link-gm-hidden` says to reset it to see a new one |
| `link-gm-copy` | copies the GM link |
| `link-invite` | GM only: text content is exactly the invite link `https://<host>/p/<id>#join=<secret>` (kept on this device in `localStorage` `dccParty.v1.invite.<partyId>`, the only party data the device keeps). When not known, `link-invite-hidden` says to reset it |
| `link-invite-copy` | copies the invite link |
| `link-reset-gm` | makes a new GM link (the old one stops working; other GM devices are signed out) and shows it in `link-gm` |
| `link-reset-invite` | makes a new invite link (every player is signed out and every claim released) and shows it in `link-invite` |
| `link-msg` | result line for copy and reset (`data-kind="ok"` or `"error"`) |
| `party-delete` | GM only: asks before deleting the party |
| `party-delete-confirm` | deletes the party for everyone (each device shows `party-missing`); `party-delete-cancel` keeps it |
| `claim` (many) | player with no crawler yet: one per unclaimed crawler, inside its `party-row` group, `data-id` = crawler id, text `This is me`. Claiming makes it that player's crawler |
| `party-row-claimed` (many) | inside a row: `Claimed` (or `You` for the viewer's own crawler) when a player has claimed it |

`party-row` keeps its meaning (tap selects the crawler). In party mode each row sits in a `party-item` wrapper with
the row button and, for a player with no crawler, its `claim` button beside it (a button never contains another).

### Join screen (H5, spec H5 and H2-AC6; demo and table)

Written before the join UI. A player who owns no crawler (after trading an invite link, or on the table after opening
a party it was added to) sees the join screen at the top of `view-party`, on both apps. It goes away as soon as the
player owns a crawler (claimed, imported, or assigned by the GM on the table). The GM never sees it.

| testid | What |
|---|---|
| `join-screen` | the join card (a `section`, heading `Join the party`). Shown only to a player who owns no crawler, while the party view is open |
| `join-claim` (many) | one per unclaimed crawler, `data-id` = crawler id, text `This is me: <name>`. Sends `claim`, as `claim` does. None when every crawler is claimed (the card then says so) |
| `join-import` | textarea for **one** `DCC5.` (builder) or `DCT1.` (tracker export) code: the player's own crawler |
| `join-import-go` | `Bring my crawler`: checks the code on the page (size, prefix, damage, exactly one code), then sends `import` with that one code. The crawler joins the party as the player's own; the Party view stays open with its `party-row` current (`aria-current="true"`), as after a `join-claim` (H5 reading J4; the F4 `claim` button still opens Status). A builder code whose weapon needs damage shows the `cw-prompt` first, as the GM's import does. `disabled` while an import runs and while not Live |
| `join-msg` | the result line under the box, `data-kind="error"` (role=alert): an empty box, more than one code, a code that is too long, old, damaged or not a crawler code (nothing is sent), or the server's refusal (`forbidden`: `You already have a crawler in this party`; nothing changed) |

Nothing typed in `join-import` is stored on the device. On the table, a member the GM assigned a crawler to opens
`/p/<id>` with that crawler selected (its `party-row` has `aria-current="true"`; no link, no code), and a player on
the join screen whom the GM assigns a crawler has it selected the same way.

### Test hook (party mode)

`window.__dccParty` (present in party mode only; `window.__dccTracker` keeps working in both modes, `setRng` has no
effect on server dice):

| Member | Does |
|---|---|
| `status()` | `'connecting'`, `'open'`, `'reconnecting'`, `'closed'` (same as `conn-state`'s `data-state`), or `'signed-out'`, `'missing'`, `'busy'`, `'error'` once a full-page notice shows |
| `version()` | the party version this page last applied (from a `snapshot` or `event`), or `null` before the first snapshot |
| `dropSocket()` | closes the WebSocket as if the network dropped; the page shows `Reconnecting…` and reconnects with backoff |
| `dropAfterNextSend()` | the next op is sent, then the socket is dropped at once (before its `ack` can arrive); on reconnect the page resends it with the same `opId` |
| `pending()` | number of ops sent or queued that have no `ack` or `rejected` yet |

Reconnect: after a drop the page waits 0.25 s, then 0.5, 1, 2, 4, 8 and at most 10 s between tries (each ±20%). On
each new socket the server's `snapshot` replaces the page's state, then every unacknowledged op is sent again with
the same `opId`, in order. Close codes: 4001 → `signed-out` (except on the device that made a new GM link itself:
it has the new session and reconnects), 4004 → `party-missing`, 4029 → `party-busy`, 4002 (opened in more than
four tabs) → `closed` with a `Reconnect` button (`conn-retry`). A socket that can't open asks `/me` why (401 →
`signed-out`, 404 → `party-missing`, 503 or a 503 page → `party-busy`) and otherwise keeps retrying. Ops are sent one
at a time: the next goes once the last has its `ack` and `event` (or `rejected`). A `rejected` never settles an op that
already has its `ack`, and a `rejected` `rate` with no `opId` (the answer to a resync) settles none. An op's `base` is
the crawler's `ver` when the user acted; an op queued behind this device's own op on the same crawler moves to that
op's version only when that op was the crawler's last change, so a change made from a view another device has since
changed is refused `stale` (review-F4 decision 8). A socket closed 1008 (three `rate` refusals within a minute)
reconnects like a dropped one.

Opening a link: the page reads `#gm=<secret>` or `#join=<secret>`, removes the fragment with
`history.replaceState` straight away (whether the exchange then works or not), asks `/me`, and trades it once
(`POST /api/parties/<id>/session`). When `/me` says this device is already the party's GM and the link is an invite
link, it is not traded: the page opens as GM and shows `gm-note` (review-F4 decision 5). 403 → `signed-out`; 404 → `party-missing`; 429 → `party-error` with `Too many
tries` text; 503 → `party-busy`. With no fragment the page asks `/me`: 200 opens the socket, 401 → `signed-out`,
404 → `party-missing`.

## DM board (H4, spec H4-AC1)

Written before the board UI (H4-AC1). The DM board is the GM's view of one party, at `/b/<partyId>` on both apps
(demo and table). It is a shell that opens the party store (`src/tracker/party.js`, the same live state as the
tracker's party page) and mounts **panels** from a registry (`src/board/board.js`, global `DCCBoard`). Phase 4 adds
panels; the shell does not change. Same style as the tracker (`/tracker/tracker.css` plus `/board/board.css`): black,
gold and red, Bungee and Barlow, light and dark from the system setting, 44 px tap targets.

### Page frame

| testid | What |
|---|---|
| `board` | the page's main element. Always present |
| `board-tiles` | (spec ZF1) a `nav` ("Board tiles") directly above the grid: one `board-tile` per panel, then `board-arrange`. Combat first, the others in the board's order. Under 600 px one row that scrolls sideways inside itself |
| `board-tile` (many) | `data-panel=<id>`, the panel's title. Pressed: opens the panel (shown if it was collapsed, untucked in a fight), scrolls to it and focuses its heading. `aria-pressed` is true while the panel's body is showing |
| `board-arrange` | `Arrange tiles` / `Done arranging`, `aria-pressed`. `panel-up`, `panel-down`, `panel-wide` and `panel-full` are drawn only while it is on (`board-grid` then has `data-arranging`); a full-screen panel keeps its `panel-full`. Not kept across reloads |
| `board-grid` | the grid of panel sections; present once the board has started (GM, or a player when a panel is meant for players) |
| `board-panel` (many) | one `section` per mounted panel, `data-panel=<id>`, in display order. It holds an `h2` heading (the panel's `title`), a collapse button and the panel's own container |
| `panel-collapse` (many) | inside each `board-panel`: hides or shows the panel's container (`aria-expanded`, `aria-controls`). The panel stays mounted while collapsed |
| `panel-up` `panel-down` (many) | inside each `board-panel`: move it one place earlier or later. The first panel's `panel-up` and the last one's `panel-down` are `disabled` |
| `panel-wide` (many) | inside each `board-panel` (spec R1): text `Wide` / `Narrow` (plus the panel title, visually hidden), `aria-pressed`. Pressed, the section gets `data-size="wide"` and spans every grid column (`grid-column: 1 / -1`) from 900 px; again, `data-size` is removed. Hidden (`display: none`) below 900 px, where the grid has one column. The panel stays mounted |
| `panel-full` (many) | inside each `board-panel` (spec R1): text `Full screen` / `Exit full screen` (plus the panel title, visually hidden), `aria-pressed`. Pressed, the section gets `data-full="true"` and covers the window (`position: fixed; inset: 0`, above the page header); its body scrolls inside it and the page behind does not (`body.board-full`). At most one panel is full screen: turning on another turns the first off. The button again or the Escape key ends it, and focus goes back to that panel's `panel-full`. In full screen `panel-up`, `panel-down`, `panel-collapse` and `panel-wide` are hidden; a collapsed panel shows its body while full screen and is collapsed again after. Not kept across reloads. The panel stays mounted |
| `panel-error` (many) | replaces a panel's container when its `mount` or one of its `subscribe` callbacks threw: `This panel stopped working` … `reload the page`. The panel is unmounted; the other panels keep working |
| `board-gm-only` | shown to a player instead of the GM panels: `The DM board is for the DM`, with a link (`board-player-link`, `Open your crawler`) to `/p/<partyId>` |
| `party-name` | in the header: the party's name (plain text; markup shows as text) |
| `conn-state` | in the header: `data-state` = `connecting` \| `open` \| `reconnecting` \| `closed`; text `Connecting…`, `Live`, `Reconnecting…`, `Offline` (as the tracker) |
| `board-tracker` | in the header: link to the tracker for this party, `/p/<partyId>` |
| `signed-out` `party-missing` `party-busy` `party-error` | full-page notices, as the tracker's (replace the board). Each links to `/tracker/` (`party-home`). A signed-out device, and on the table a non-member (the API answers 404 so a party's existence is not revealed), see `signed-out` |

Layout: one column below 900 px, two columns from 900 px, three from 1400 px; never a sideways scroll (also with a
panel wide or full screen). Collapsed panels, the order and the sizes are kept in `localStorage` key
`dccBoard.v1.layout`, JSON `{ "order": [<panel id>, …], "collapsed": [<panel id>, …], "sizes": { "<panel id>": "wide"
| "normal" } }` (UI only, no game data; an unreadable value is ignored; `sizes` keys are checked as `order` ids, other
values are ignored, at most 100 entries; a value without `sizes` still reads). A panel not named in `order` goes after
the named ones, by its `order` field. A panel's size is the GM's choice in `sizes` when there is one (both ways), else
the panel's own `size`. Full screen is never kept.

**Fight view (spec ZF1-AC4 to AC7).** While `fight` is not null and the board is not being arranged, Combat is the first
panel, full width, open and without `panel-collapse`; every other `board-panel` is `hidden` until its tile is pressed,
which shows it below Combat for the rest of that fight (`panel-collapse` tucks it away again and the focus goes to its
tile). The saved layout is neither read nor written. While arranging, and once the fight ends, the saved layout shows. When a
fight starts, a panel holding the focus stays shown; otherwise Combat is scrolled to and, if the focus was in it or
lost, its heading is focused. Opening the page in the middle of a fight scrolls nothing. Panels stay mounted throughout.

**Phone header (spec ZF AC-S2, ZF3-AC1).** Under 600 px `dm-bar` holds `party-name`, `conn-state` (while not `open`),
`board-party-code-copy` (`Copy code`) and `header-menu` (`Menu`, `aria-expanded`) in one row, then the parts marked
`hd-more`, drawn while the header's `.in` has `data-menu="open"`: `board-label`, `board-rename`, `conn-state` when Live,
`board-party-code`, `board-nav-board`, `board-tracker`, `party-delete`, `home-link`, `logout`. Escape closes the menu and
focuses its button. From 600 px `header-menu` is not drawn and `board-party-code` is inside the copy button.

Opening `/b/<partyId>`: any fragment is removed with `history.replaceState` at once (the board takes no link). The
page asks `GET /api/parties/<id>/me`: 200 opens the board with that role; 401 or 403 → `signed-out`; 404 →
`signed-out` on the table, `party-missing` on the demo; 503 → `party-busy`; anything else → `party-error`. The app
(`demo` or `table`) is read from `GET /api/me`: a 200 with an `email` is the table; anything else is the demo.

### Panel contract (`DCCBoard`, `src/board/board.js`)

- `DCCBoard.register(panel)`: `panel` is `{ id, title, roles, apps, order, size, mount }`. `id` matches
  `^[a-z][a-z0-9-]{1,30}$` and is unique (a duplicate throws); `title` a non-empty string (≤ 60); `roles` ⊆
  `['gm','player']`, non-empty (default `['gm']`); `apps` ⊆ `['demo','table']`, non-empty (default both); `order` a
  finite number (default 100; lower comes first, ties by registration); `size` `'normal'` (default) or `'wide'` (the
panel starts wide, spec R1-AC3; anything else is a `TypeError`). Anything else throws. A panel registered after
  the board started is mounted at once if it matches.
- `DCCBoard.panels()`: the registered panels (frozen definitions), in registration order.
- `DCCBoard.start(root, store, opts)`: `opts` `{ role, app, partyId }`; `store` is a party store (`state()`,
  `subscribe(fn)`, `apply(op)`). Mounts each matching panel in order. Returns `{ stop() }`. `DCCBoard.stop()` unmounts
  everything (the page calls it on `pagehide`).
- `DCCBoard.context()`: `{ app, role, partyId }` of the running board (frozen), or `null`; for panels that call the
  HTTP API (members).
- `mount(container, ctx)` returns `unmount()`. `ctx` is frozen and has exactly `role`, `getState`, `subscribe`, `send`,
  `dom`: `getState()` is the store's current snapshot `{ version, party, crawlers, logs, you }`, deep-frozen (a copy:
  changing it can't reach the store), or `null` before the first snapshot; `subscribe(cb)` calls `cb(state)` once
  after every snapshot and every event and returns `unsubscribe()`; `send(op)` is the store's `apply` (adds `opId`
  when missing, and `base` on crawler ops), resolving with the `ack` result or rejecting `Error(code)`; `dom` is
  `DCCDom`. A panel writes markup only through `ctx.dom.html` with escaped values.

### Test hook

`window.__dccBoard` (always present on the board page):

| Member | Does |
|---|---|
| `panels()` | the registered panels (frozen definitions: `id`, `title`, `roles`, `apps`, `order`, `mount`), registration order |
| `mounted()` | ids of the panels mounted now, display order (a failed panel is not mounted) |
| `subscribers()` | number of live `ctx.subscribe` callbacks across all panels (0 after `DCCBoard.stop()` or `pagehide`) |

### Panel `roster` (GM, both apps)

| testid | What |
|---|---|
| `roster` | the panel's container |
| `roster-empty` | no crawlers in the party yet |
| `roster-card` (many) | one per crawler, `data-id` = crawler id, party order. Shows the name (`roster-name`), a ten-slot health bar (`roster-health`, `data-band` green/yellow/red/dead) and the band (`roster-band`: `60%`, plus `· Dying N` or `· Dead`), mana (`roster-mana`, `3/5 mana`), `Dying` (`roster-dying`, only while dying), AI Favor (`roster-favor`, digits), Popularity (`roster-pop`, only from Floor 2) and the player (`roster-player`: the member's email on the table, else `Claimed` or `Unclaimed`) |
| `roster-amount` (many) | number box: damage amount in health points; blank means one slot's worth |
| `roster-damage` (many) | sends `damage` (`mode` normal) with that amount |
| `roster-heal` (many) | sends `heal` 1 slot |
| `roster-favor-up` `roster-favor-down` (many) | send `adjust` `aiFavor` +1 / −1 (`down` is `disabled` at 0) |
| `roster-open` (many) | link to `/p/<partyId>?crawler=<cid>`: the tracker opens on that crawler's Status, where the GM can run it and change any value (`edit`) |
| `roster-msg` (many) | a refused quick action's reason (`data-kind="error"`) |

### Panel `members` (GM, both apps)

| testid | What |
|---|---|
| `members` | the panel's container |
| `invite-link` | the invite link `https://<host>/p/<id>#join=<secret>`. On the demo, the link this device kept (F4-AC2) or the one just made; on the table only the one just made. When none is known, `invite-hidden` says to make a new one |
| `invite-copy` | copies it |
| `invite-reset` | makes a new invite link (`POST /api/parties/<id>/links/invite`); the old one stops working. On the demo every player is signed out (F4); on the table members stay members. The new secret is shown from the response only and is never stored (on the demo the old kept link is removed from this device) |
| `invite-msg` | result line (`data-kind="ok"` or `"error"`) |
| `member-list` | table only: the members (`GET /api/parties/<id>/members`) |
| `member-row` (many) | `data-email`; email, role and crawlers |
| `member-remove` (many) | `data-email`; removes that member (not shown for the owner) |
| `member-email` | email box for a new member |
| `member-add` | adds it as a player (`POST …/members`) |
| `member-msg` | result line for add and remove |
| `assign` (many) | table only: one `select` per crawler, `data-id` = crawler id, options the members' emails and `Nobody`; changing it sends op `assign` `{ cid, email }` (`''` unassigns) |

### Panel `floor` (GM, both apps; spec H8)

Sets the Floor for the whole party in one step (op `floorSet { floor }`, GM only, 1–99). The per-crawler Floor
stepper in the tracker's Edit tab stays as it is (H8-AC3).

| testid | What |
|---|---|
| `floor` | the panel's container |
| `floor-now` | the party's current Floor: `Floor N` when every crawler is on N; when they differ, the Floor most crawlers are on (ties: the lower) with `mixed, N–M` (the range); `No crawlers yet` for an empty party |
| `floor-minus` | lowers `floor-value` by 1 (`disabled` at 1) |
| `floor-value` | number box (1–99): the Floor to set. Starts at the current Floor and follows it while untouched; a value typed or stepped is kept until Set or until it matches the party again |
| `floor-plus` | raises `floor-value` by 1 (`disabled` at 99) |
| `floor-set` | sends `floorSet` with `floor-value`. `disabled` while sending, when the party has no crawlers, when the value is not 1–99, or when every crawler is already on that Floor |
| `floor-msg` | result line: `Party moved to Floor N` (`data-kind="ok"`) or the refusal's reason (`data-kind="error"`) |

The op sets `state.floor` on every crawler, writes one log entry per crawler (`kind` `edit`, `field` `floor`, `was`,
`value`; shown in the log and feed as `Floor 1 → 3`) and is one undo step on each crawler (each crawler's own undo,
not one party-wide undo). A crawler already on that Floor gets no log entry and no undo step (lead decision). Difficulty, the `pop` panel
(from Floor 2) and the roster cards follow live on every device, from the same event.

### Board panels `combat` and `kit` (GM, both apps; Phase 4b and 4c on the board, integrator)

Thin adapters (`src/board/panels/combat.js`, `src/board/panels/kit.js`) around the combat board
`DCCCombatBoard` (`src/combat/board.js`, spec M3) and the GM loot panel `DCCKitPanel` (`src/kit/panel.js`, spec K2),
which the board page loads (with `/library/stores.js` and `/combat/board.css`) before the panel files. Each passes the
board's `ctx` on with `library` added: `DCCBoard.library()`, the API store on `/api/library` (the GM's D1 library) on
the table and this device's store on the demo, one per running board. The combat adapter gives no `openEvade` (the
board then sends the Evade itself) and `preselect: null`. The board's `getState()` carries the party store's `fight`
(the role's view, or null). Titles: `Combat` (order 25, `size: 'wide'`: it starts as a whole row, spec R1-AC3; the
GM's `panel-wide` choice overrides that and is kept) and `Give loot` (order 50; the loot panel's own region is
`Loot`).

#### The fight at a glance (spec R2; the combat board on the board, in full screen and in the tracker's Combat panel)

The board root `.cb` is a size container (`container-type: inline-size`, name `cb`); the fight is laid out from its
own width, never the viewport's: below 700 px the regions stack (mobs, detail, crawlers); from 700 px two columns
(mobs then crawlers on the left, detail on the right); from 1100 px three (mobs | detail | crawlers). Every M3 and M4
testid keeps its meaning.

| testid | What |
|---|---|
| `fight-head` | the scoreboard, sticky at the top of the window (or of the full-screen panel) from 600 px of window width: `combat-round` (`Round N`, large), `fight-say`, the five `combat-step` as one row of segments (current one `aria-current="step"`), `combat-end`, `fight-summary` and, from 600 px, `combat-undo` and `combat-next` |
| `fight-say` | (spec ZF2) one sentence saying what the step needs from the DM |
| `combat-next` | says where it goes: `Next: Reactions`, `Next: Mobs resolve`, `Next: Crawlers act`, `Go to Clean Up`, `Start round N` |
| `fight-foot` | (spec ZF2) only under 600 px of window width: `combat-undo` and `combat-next` in a bar that stays at the bottom of the window while the fight is on screen |
| `fight-summary` | `N of M mobs standing`, `K declared` (mob actions declared this round, not yet cleared by Clean Up), and `X Dying` when any crawler is Dying (not dead) |
| `fight-mobs` | region 1: the mob tiles (`repeat(auto-fill, minmax(220px, 1fr))`), standing mobs first, then the down ones, each in letter order; and `combat-reinforce` |
| `mob-row` (many) | a tile, `data-letter`, `data-band` (`DCCCombat.band`). Its header is the `mob-select` button (`aria-pressed`) with the letter, `mob-name`, kind and size. Then `mob-bar`, `mob-health` (as M3), `mob-evade`, `mob-dr`, `mob-actions`, `mob-debuffs` (`mob-debuff` chips) and `mob-declared` (one line per declaration, or `Nothing declared`). A down mob's tile is dimmed, its name struck through |
| `mob-bar` (many) | `role="img"`, `aria-label` `Health n of m slots`; one segment a slot (a mob over 20 slots shows its share in 20); class `green` (≥ 70%), `yellow` (40–69%), `red` (below), `dead` (down) |
| `mob-actions` (many) | `n left`: the mob's actions left this round |
| `fight-detail` | region 2, only with a mob selected: the declare card then the hit card (the other way round in step 4), then `mob-more`. On a phone, choosing a mob scrolls here |
| `mob-more` | a `details`, closed at first (`mob-more-toggle` is its `summary`, `Stats, debuffs and loot`), holding `mob-card` with its debuffs. Stays as left through redraws and a change of mob, not a reload |
| `fight-crawlers` | region 3, read-only: one `fight-crawler` per crawler in the party |
| `fight-crawler` (many) | `data-cid`; the name, health percent, and: |
| `fight-crawler-health` | ten segments, `role="img"`, `aria-label` `Health n of 10 slots, p percent`, `data-band` (`DCCPlay.derive` band, as the roster) |
| `fight-crawler-mana` | `a/b mana` |
| `fight-crawler-dying` | `Dying N` or `Dead`; only when one applies |
| `fight-crawler-effects` | the crawler's debuffs (`rec.state.effects`, names with stacks and rounds), or `None` |
| `fight-crawler-targeted` | every declared mob action this round naming the crawler: `A Claw · Evade vs 5`, plus `· 7 dmg` once rolled; or `Not targeted` |
 The tracker's own Combat button and loot panel stay as they are. The table serves `/combat/` and `/kit/`.

### Board panels `feed` and `pop` (GM, both apps; Phase 4a on the board, integrator)

Thin adapters (`src/board/panels/feed.js`, `src/board/panels/pop.js`) around 4a's panels `DCCPanels.feed` and
`DCCPanels.popularity` (`src/tracker/panels.js`, loaded by the board page before the panel files). The board's `ctx`
is passed through unchanged: its `getState()` already has the shape those panels read (`crawlers: [{ rec, ver,
claimed, player? }]`, `logs: { cid: [entry] }`). Inside each board panel the testids are those of "Feed panel" and
"Popularity panel" below.

| Board panel | Title | What |
|---|---|---|
| `feed` | `Party rolls` | `DCCPanels.feed`: the roll feed over every crawler, filterable (`feed-panel`, `feed-filter`, `feed-row`, `feed-empty`) |
| `pop` | `Popularity ranks` | `DCCPanels.popularity` while any crawler is on Floor 2 or deeper (`pop-panel` …); before that `board-pop-off`: `Popularity starts on Floor 2…`. Going back to Floor 1 unmounts the inner panel |

The ids are `feed` and `pop` (not `popularity`): panel ids go into the UI-only layout key, which holds no game field
name. The board titles differ from the panels' own region labels, so no two landmarks share a name.

## Workstream P: debuffs, roll feed and Popularity (spec P)

Written by the lead before the UI. Same conventions as above. Both modes (this-device and party).

### Status additions (`view-status`)

| testid | What |
|---|---|
| `effects` | the debuff list (always rendered; empty list shows `effects-empty`: `No debuffs`) |
| `effect` (many) | one chip per `state.effects` entry, `data-id` = catalogue id (or `custom`), `data-index` = its index. Text: the name (custom: its text), `×N` when stacks > 1, `N rounds` / `1 round` when it has a timer, and the one-line catalogue text |
| `effect-dmg` (many, inside `effect`) | damage debuffs only: e.g. `1d8 + 1 Poison each round` (die + Floor, type when it has one) |
| `effect-remove` (many, inside `effect`) | removes it (`effectRemove`) |
| `effect-add-kind` | select: every catalogue debuff by name (catalogue order; value = id), then `Custom…` (value `custom`) |
| `effect-add-text` | text for `Custom…` (max 40) |
| `effect-add-rounds` | optional round count (number input, empty = the debuff's default) |
| `effect-add` | adds it (`effectAdd`). Reminder debuffs (Fatigued, injuries) appear under `reminders` as in stage 1 |
| `clean-up` | `Clean Up`: sends `cleanUp`. `disabled` when dead. The toast says what happened |
| `no-heal` | shown while The Taint is on: `The Taint: no healing` |

### Roll additions (`view-roll`)

| testid | What |
|---|---|
| `roll-fx` | shown when debuffs force Disadvantage on the picked roll: `Disadvantage from <names>` |
| `show-toggle` | `Show check` (`aria-pressed`), only rendered from Floor 2; kept on across rolls until switched off (per crawler on this page, not stored) |
| `show-note` | while on: `Show check: Popularity changes when the degree is called` |
| `show-pick` (many) | on the last roll's result, when it is a show check whose called degree needs a pick: `data-pick` = `self` (`+2 for me`), `party` (`+1 for the party`), `two` (`−2`), `one` (`−1, host annoyed`). Tapping sends `degree` with that degree and pick |
| `show-result` | after Popularity was applied to the last roll: e.g. `Popularity +2 (host likes you)` |

For a show roll, the existing degree chips (`degree-success`, `degree-near`, `degree-fail`) apply Table 10 straight away; for `degree-crit`, `degree-amazing`, `degree-major` and `degree-critfail` the chip selects the degree and the `show-pick` buttons appear. A show roll rolled with a target already has its degree: the page shows the `show-pick` buttons when that degree needs a pick, and otherwise `show-apply` (`Apply Popularity`), which sends `degree` with the same degree.

### Log additions (`view-log`)

| testid | What |
|---|---|
| `log-source` (many, inside `log-row`) | `app` or `typed` (every row) |
| `log-by` (many, inside `log-row`) | who acted, e.g. `by GM`, when the entry has `by` |
| `log-row` | also for `effect` and `pop` entries; `data-kind` = `d20` \| `damage` \| `effect` \| `pop` |
| `log-pop` (many, inside a show-check `log-row`) | e.g. `Popularity +1` / `Popularity −2 · host annoyed` / `+1 for the party` |
| `log-brink` (many, inside an `effect` row) | `Saved from the brink` or `Brink check failed`, with the CON check total and target |

The All list (`log-filter-all`) is `DCCEffects.feed(...)` over every crawler: newest 50 overall.

### Popularity panel (`DCCPanels.popularity`), in `view-party` from Floor 2

| testid | What |
|---|---|
| `pop-panel` | the panel; rendered in `view-party` when any crawler is on Floor 2 or more |
| `pop-rank` (many) | one row per crawler, highest Popularity first (ties by name), `data-id`; `pop-rank-name` and `pop-rank-value` inside |
| `pop-award` (many, GM only, inside `pop-rank`) | `data-reason` = an `AWARDS` id; disabled when a once-only award was given or its need isn't met |
| `pop-award-all` (many, GM only) | `data-reason` = `entertaining` or `event`: +1 for every crawler (one `popAward` per crawler) |
| `pop-loss-open` (many, GM only, inside `pop-rank`) | opens that crawler's end-of-Floor-2 losses form |
| `pop-loss` (many) | checkbox per `LOSSES` id (`data-reason`), already-taken ones disabled; `lowCharisma` pre-ticked when enhanced CHA ≤ 5 and not taken |
| `pop-loss-apply` | sends `popLoss` with the ticked reasons |

In this-device mode the viewer is the GM (stage 1), so the GM controls show.

### Feed panel (`DCCPanels.feed`)

| testid | What |
|---|---|
| `feed-panel` | the panel |
| `feed-filter` | select: `Everyone` (value empty) or one crawler (value = id) |
| `feed-row` (many) | same content and inner testids as `log-row` (`log-time`, `log-who`, `log-dice`, `log-total`, `log-degree`, `log-source`, `log-by`, `log-typed`, `log-reroll`, `log-pop`, `log-brink`), `data-kind` |
| `feed-empty` | no entries |

## Visible codes (spec Workstream V)

Builder: `sheet-code` (last step), `crawler-code` (many, `data-name`), `crawler-code-copy` (many) on the Party tab.
Tracker: `crawler-code-head`, `crawler-code-head-value` (header beside Saved, `/tracker/` only, V2-AC5), `crawler-code-blocked`, `crawler-code-blocked-ok`, `crawler-code-top` (banner when copying is blocked); in a party `crawler-code-fold` holding `crawler-code-card`, `crawler-code-top`, `crawler-code-top-copy`; `invite-strip`, `invite-strip-link`, `invite-strip-copy`, `invite-strip-new` (GM, every tab of `/p/<id>`).
Board (spec ZE): `dm-bar` in the header with `board-party-code-copy` (holding `board-party-code`), `board-nav-board`, `board-tracker`, `board-party-code-msg`; Members and links panel: `members-code`, `board-party-code-reset`, `board-party-code-reset-confirm`, `board-party-code-reset-cancel`, `board-party-code-msg-panel`. Party page (DM): `dm-bar` with `header-code`, `run-on-board`, `party-nav-sheets`. `board-invite` was removed by ZE3.

## Claimed player layout (spec Workstream W1)

In a party, a player who has claimed a crawler gets four tabs: Fight (`tab-status`/`view-status`), Roll, Gear (`tab-kit`) and Sheet (`tab-edit`/`view-edit`); no Party or Log tab. New testids: `party-strip`, `party-strip-item` (`data-id`, `aria-current`) at the top of Fight; `recent-rolls`, `recent-roll-row`, `recent-rolls-empty`, `recent-rolls-all` (`aria-expanded`) on Roll. The player's `crawler-code-fold` moves to the bottom of Sheet. GM and `/tracker/` unchanged.

### Fight first (spec Workstream ZF, ZF4 to ZF7)

The party page's header in a game, and the claimed player's Fight, Gear and Sheet tabs. `/tracker/` is unchanged.

| testid | Where | What |
|---|---|---|
| `header-menu` | header, under 600 px only | `Menu`, `aria-expanded`; shows or hides the header's `.hd-more` parts (the header's `.in` has `data-menu="open"`). Escape closes it and focuses it. Memory only |
| `header-sub` | a claimed player's header, under 600 px only | `Level N · <game>` under the name |
| `fight-health-bar` | in `fight-top` | `role="img"`, `Health n of 10 slots, p percent`, `data-band` (`green`, `yellow`, `red`, `dead`) |
| `fight-turn` | in `fight-round` | what is going on, in plain words, by the fight's step; `You're Dying. …` or `You're dead. …` when the crawler can't act. On another crawler's screen it names them |
| `open-damage`, `open-heal` | Fight | side by side right after the attacks (`open-heal` left the "more" card) |
| `hot-spell-note` (one per spell) | by the Hotlist, out of a fight | `<Spell> isn't on your Hotlist. …` with `hot-add-spell`; one note `Your Hotlist is full. …` without a button when it is full |
| `fight-hot-add` | the Hotlist with no items | `Add items`: opens the Gear tab |
| `fight-result` | Fight, and inside `fight-item-sheet` while it is open | takes keyboard focus after an act, cast or item use is confirmed or refused |
| `sheet-fold-background`, `sheet-fold-skills`, `sheet-fold-add` | a claimed player's Sheet | `<details>`; each `<summary>` is a `fold-toggle` with `data-name`. Closed at first (Skills open while there are levels to spend); open state is page memory |

## System AI text (spec Workstream X4)

An item's or monster's optional `aiText` ("System AI says") is player-facing; a monster's `description` stays GM-only. Every value is shown as text.

| testid | Where | What |
|---|---|---|
| `item-aitext` | Gear tab: inside the `kit-item` row whose `⋯` menu is open (under `kit-item-meta`); Fight tab: in `fight-item-sheet`, under the effect line (`fight-item-what`, or the description for an item with no `use`) | `System AI says` and the item's `aiText`; only when not empty. One item sheet is open at a time, so it is unique on the page |
| `enemy-aitext` (many) | Fight tab Enemies list, inside each `fight-enemy` | the mob's `aiText` from `DCCCombat.playerView` (`''` gives nothing) |
| `mob-aitext` | the combat board's `mob-card` (DM board, the tracker's Combat panel) | `Read aloud:` and the mob's `aiText`; only when not empty. Shown beside the GM-only `mob-description` |

The GM loot panel's "Open a loot box" part (`box-*` testids, `setBoxRng` hook) is in `docs/KIT-UI.md`.

## One site, one set of names (spec Workstream ZA)

Browser keys this page and the board use (localStorage):

| Key | Written by | Read by | Value |
|---|---|---|---|
| `dcc.combat.tracker` | the party page (`/p/<id>`, `/tracker/`) and the DM board (`/b/<id>`) on load | the library's Start fight | the page's own path |
| `dcc.combat.pending` | the library's Start fight | the party page's and the board's Combat panel, as the GM | `{ encounterId, at }`, taken once, under 10 minutes old |
| `dccParty.last` | the party page (`as: "play"` or `"gm"`) and the board (`as: "gm"`) | the front page's Continue card | `{ id, as }`; Log out clears it |

New testids: `home-link` (header, every table page but `/`), `board-label`, the board's Level up panel `lvlb-pick`, `lvlb-reason`, `lvlb-n`, `lvlb-adjust`, `lvlb-d2`, `lvlb-go`, `lvlb-msg`; `fight-end-confirm`, `fight-end-cancel`; `tracker-old`, `tracker-old-home`; `join-play-link`; `kit-add-open`; on the front page `front-continue`, on `/run/` `run-signin-note`.
