# DCC Crawler Tools: Build Spec (repository copy)

Source of truth: the Claude doc "DCC Crawler Tools: Build Spec" (https://claude.ai/artifact/3zHWn6DWgWJHNuhuh7r9V7), approved by the GM (Joseph) on 2026-12-08. This file copies the parts agents build and test against. If the two disagree, the Claude doc wins; tell the lead.

## Objectives

| ID | Objective | Measured by |
|---|---|---|
| O1 | Every player can build a legal crawler without the GM's help | 100% of scripted builds (both paths, human and animal) reach the Finish step with no errors |
| O2 | Sheets match the book | Every derived value on the preview, PDF and text sheet matches the rules on the golden crawlers |
| O3 | Play runs off the tracker, not paper | One test session: every health, mana and rest change made in the app; 0 hand corrections |
| O4 | Stage 1 is ready for the DM board | Saved crawler records follow the data model |

## Decisions and GM rulings (binding)

- Everyone uses the standard array (6, 5, 4, 3, 2) and the same 11 skill ranks; answers only set the order.
- Access: players' phones and the DM screen both run crawlers. Trust: players edit their own crawler; the DM can override. Dice: app rolls, or the player types a physical die result.
- Animal second combat skill: Bite or Back Claw at rank 3, or a starting spell if Intelligence is 4+. Back Claw can't be picked if already taken from the Litter-Raised or Stray background.
- Dead-end backgrounds are blocked: a background with fewer than 2 skills the crawler doesn't already have can't be taken.
- Natural 20 damage: double only the weapon's or spell's base die; then add the rank die, stat mod and bonuses once.
- Untrained attack damage: 1 + STR mod on a hit, whatever the weapon, no die rolled. The attack roll is made with Disadvantage, stat mod only, no ranks.
- Dodge: +1 Evade per rank of Dodge.
- Table 14 (rank damage dice): as in the rules summary; kept in ONE rules table so it can be corrected in one place.
- Damage Effects: a starting crawler has none.
- Stage 1 principles: the GM calls the degree of success; the app does the arithmetic that follows. The app reminds; it doesn't enforce side effects. Anything the app can't know can be entered by hand.
- AI Favor in stage 1 is tracked by hand (plus/minus); attacks show their AI Favor number as a tag only.

## Definition of done

Every AC passes in automated tests at 390 px and 1200 px; no console errors; the independent review has no open blocking findings; docs updated; GM accepts the release note.

---

## Workstream A: Crawler Intake builder fixes

The existing builder is edited, not rewritten. Its balance rule and DCC5 party codes stay unchanged, so codes already sent still import. All existing element ids and data attributes stay as they are (tests depend on them).

### A1. Dead-end backgrounds (the step 11 bug)
Objective: no player can get stuck on a life path stage.
Root cause (reproduced, confirmed by the GM): after no-double-dipping, some backgrounds offer fewer than 2 new skills, so the stage can't be completed and the button stays "Skip for now".
- AC1. Given other stages (and a non-spell combat pick) already hold 2 of a background's 3 skills, when the stage shows, that background is disabled and names the clashing skills.
- AC2. Given a background with 2 or more new skills, it stays selectable, and picking 2 skills shows **Next**.
- AC3. Given a player changes an earlier stage and creates a clash in a later one, the later stage's pip and card show a warning, and the Finish step lists it.
- AC4. The d12/d6 roll button never lands on a disabled background: it rerolls among the allowed ones, or says none are left.
- AC5. The same holds for humans (Tables 1–4) and animals (Tables 5–8), on both the questions and measures paths.

### A2. Level 1
- AC1. The preview, PDF, text sheet and party table all show Level 1.

### A3. Untrained skills
- AC1. The preview and PDF carry one note: Attack or Utility skills roll with Disadvantage and add only the stat mod; an untrained hit deals 1 + STR mod; on Floors 1–2, note each one tried and gain Rank 1 in one of them at the end of a 2-hour session; spells and Passive skills can't be used untrained.
- AC2. The wording matches the rules summary.

### A4. Animal second combat skill
- AC1. An animal is offered Bite or Back Claw, plus a starting spell only if Intelligence is 4 or more.
- AC2. Back Claw is disabled if the animal took it from Litter-Raised or Stray, with the reason shown. (General rule: any combat pick already taken in the life path is disabled with the reason, e.g. Handgun from Military.)
- AC3. The "check with your GM" note is replaced by "GM ruling".

### A5. Text fixes
- AC1. The GM rules tab no longer says animals aren't built in.
- AC2. The party code box placeholder shows the `DCC5.` prefix.

### A6. PDF download
- AC1. One crawler downloads as a one-page PDF; the whole party downloads as one page per crawler.
- AC2. Each page renders fonts, stats, Health Bar, attacks and up to 15 skills with nothing cut off, on A4 and Letter.
- AC3. Where downloads are unavailable, the button explains what to do instead and the page doesn't break.
- AC4. Values on the PDF match the preview for all golden crawlers.

### A7. Evade includes Dodge
- AC1. A crawler with Dodge shows Evade as d20 + DEX mod + its Dodge rank on the preview, PDF and text sheet.

### A8. Shared rules
- AC1. Both pages are built from one rules module (stat mods, skills, spells, rank dice, derived values).
- AC2. A test builds every golden crawler in both and fails on any difference.

---

## Workstream B: Party Tracker stage 1

A new page that runs crawlers on one device (phone or the GM's laptop). No shared data yet. Examples use a golden crawler with CON 4 (slot value 2), INT 5 and DEX 3 (Evade d20 +2), on Floor 1. B3's damage examples use other slot values on purpose.

### B1. Import crawlers
- AC1. Pasting one or more `DCC5.` codes adds those crawlers, with stats, skills, ranks and derived values identical to the builder's preview.
- AC2. A bad or old code is rejected with a reason, and nothing else on the device changes.
- AC3. After import the tracker owns the crawler: rank, level and gear edits don't need the builder.
- AC4. A party list switches between every crawler on the device. Importing a code for a crawler already on the device asks whether to replace it or keep the existing one; never a silent duplicate.

### B2. Status panel
- AC1. One screen shows Level, Floor, the 10-slot Health Bar with each slot's value, current and max mana, Evade, DR, AI Favor and Popularity.
- AC2. It fits a 390 px wide screen with no sideways scrolling.

### B3. Take damage
- AC1. Order: DR, then resistance (half), vulnerability (double) or immunity (none), then whole slots; remainder ignored; rounding down.
- AC2. Slot value 3, damage 14, DR 0: 4 slots lost. Slot value 3, damage 14, DR 2: 4 slots lost. Slot value 2, damage 1: no slots lost.
- AC3. The app shows the working ("14 − 2 DR = 12, 4 slots").
- AC4. At 0 slots the crawler gains Dying with a countdown equal to its CON mod, and a tick button that lowers it by 1. Damage while Dying lowers it by 1 more. A Dying crawler can't roll or spend actions.
- AC5. An undo button reverses the last change to health or mana.

### B4. Heal and rest
- AC1. Healing is counted in slots and never goes over 10. Healing at least 1 slot ends Dying.
- AC2. Calm hour: +1 slot and +5 mana. Short rest: +5 slots and half of max mana, rounded down. Long rest and full day: full health and mana.
- AC3. Mana never goes over max (INT score) or below 0.

### B5. Attack and spell rolls
- AC1. To-hit is d20 + rank + stat mod. Advantage and Disadvantage toggles roll 2 d20s and keep the higher or lower; both on cancel out.
- AC2. Damage is base die + rank die (Table 14) + damage stat mod, with no stat mod where the rules list none (Crossbow, Handgun, Shotgun).
- AC3. A natural 20 doubles only the weapon's or spell's base die; the rank die, stat mod and bonuses are added once. An Amazing Success (beats the target by 10+, or the GM calls it) adds the Floor number.
- AC4. A spell spends its mana when cast, and is blocked with a reason when mana is short.
- AC5. Heal costs 1 mana and restores 2 slots, and can be used as an Interrupt. It is self only, so a Dying crawler can't cast it.

### B6. Difficulty and degree
- AC1. With the Floor set, the app shows stat (10 + F), unopposed (10 + 2F) and opposed (10 + mod + F) targets.
- AC2. Given a target entered by whoever runs the screen, every roll is labelled with the degrees in the rules summary. A natural 20 and a natural 1 always win.
- AC3. With no target set, the roll shows its total and the player taps the degree the GM calls (default in stage 1). The tapped degree drives the damage bonus.

### B7. Skill checks and untrained skills
- AC1. Any skill on the sheet rolls d20 + rank + stat mod, and ticks its advancement box. Attack rolls tick their skill too. Passive skills and Heal are never ticked.
- AC2. A skill not on the sheet rolls with Disadvantage and stat mod only, and joins a "tried untrained" list.
- AC3. Spells and Passive skills can't be rolled untrained; the app says why.
- AC4. A stat check rolls d20 + stat mod.

### B8. Typed-in dice
- AC1. Every roll can be entered by hand instead (d20 values 1–20; damage dice within their range).
- AC2. Out-of-range values are refused, and typed rolls are marked "typed" in the log.

### B9. AI Favor and actions (can slip)
- AC1. Spending AI Favor rerolls the last d20 once and keeps the new result; blocked on a natural 1 and at 0 Favor.
- AC2. Two action pips per round; Interrupts use the same pips; New Round refills them.
- AC3. AI Favor can buy one extra non-attack action per round.

### B10. Roll log (can slip)
- AC1. The last 50 rolls show with time, crawler, what was rolled, the dice, the total and the degree.

### B11. Save and move
- AC1. Every change saves on the device straight away and survives a reload.
- AC2. If the device can't save, a banner says so and offers the export code.
- AC3. An export code moves a crawler, with its current health, mana and marks, to another device.

### B12. Look and feel (polish can slip)
- AC1. Black, gold and red game-show style with Bungee and Barlow type, matching the builder and the sheet.
- AC2. Every tap target is at least 44 px.

### B13. Evade
- AC1. Evade rolls d20 + DEX mod + Evade buffs (including Dodge rank), uses one action pip, and covers every attack on the crawler that round, with a separate roll for each attack.
- AC2. The player taps the degree the GM calls. A Standard Fail applies the damage entered. A Major Fail adds the Floor number and notes a Minor Injury. A natural 1 doubles the damage and notes a Major Injury.
- AC3. An Amazing Success or natural 20 shows a reminder: Advantage on the next attack against that mob.
- AC4. Evading an area attack halves the damage on a success.

### B14. Roll modifiers
- AC1. Every roll has a plus or minus modifier field, added to the total and shown in the log.
- AC2. A crawler can hold a standing modifier (e.g. −2 for a Minor Injury) that applies to every check until cleared.

### B15. Manual edits
- AC1. Level, Floor, DR, AI Favor, Popularity, current health and mana, skill ranks and Evade buffs can be edited by hand.
- AC2. A skill can be added (e.g. Rank 1 gained from untrained use) or removed.
- AC3. Edits are covered by undo and never break derived values: changing a stat score updates its mod, slot value, max mana and Evade.

### B16. Attacks without book values
- AC1. An untrained attack rolls with Disadvantage and stat mod only. On a hit it deals 1 + STR mod, no die rolled, whatever the weapon.
- AC2. A custom weapon imported with "GM sets the damage" asks once for its damage die and damage stat, then rolls like any other attack.

### B17. Priority
Must have: B1–B8, B11, B13–B16, B18–B20, and the data model. Can slip: B9, B10, B12 polish beyond the base style.

### B18. Side-effect reminders
- AC1. Each attack shows its notes: range, two hands, needs ammo, once per round (Crossbow), reload after a Major Fail (Handgun), Held on a hit (Wrasslin').
- AC2. After a Noggin Nocker hit, the app offers a one-tap "lose 1 slot"; it doesn't apply it unasked.
- AC3. No roll is ever blocked for one of these notes. The only blocks in stage 1 are short mana, Dying, and untrained spells or Passive skills.

### B19. AI Favor by hand
- AC1. Plus and minus buttons change AI Favor; it never goes below 0.
- AC2. Attacks and spells that list an AI Favor number show it as a tag. The app awards nothing by itself.

### B20. Gear, potions and Popularity
- AC1. Each stat has an unenhanced and an enhanced score. The enhanced score drives the mod, slot value, max mana and Evade.
- AC2. "Heal N slots" and "restore mana" (an amount, or full) cover every Atlas potion.
- AC3. The Health Bar is green from 100% to 66%, yellow to 33% and red below, and each slot also shows its percentage, so colour is never the only signal.
- AC4. Popularity is a counter with plus and minus, shown from Floor 2.

---

## Data model (tracker)

One record per crawler. Anything derivable (mods, slot value, max mana, Evade, attack lines) is computed, never stored.

| Field group | Holds | Changed by |
|---|---|---|
| `schema` | Record version number, starting at 1 | Upgrades only |
| `id`, `owner` | Random id made at import; claiming player (empty in stage 1) | Import; claim in stage 2 |
| `origin` | The DCC5 code string as imported, unchanged | Never |
| `identity` | Name, crawler number, species, size, pronouns, baggage, starting gear | Manual edit |
| `stats` | Unenhanced and enhanced score for each of the five stats | Manual edit |
| `skills` | Per skill: name, rank, stat, kind, check type, advancement tick, source | Rolls (tick); manual edit |
| `attacks` | Only what the book doesn't give: custom weapon die and damage stat | Import prompt; manual edit |
| `state` | Slots lost, current mana, AI Favor, Popularity, Level, Floor, DR, Evade buff, standing modifier, Dying countdown, actions left, skills tried untrained, reminders (injuries, Held) | Play; manual edit |
| `updated` | Time and who made the last change | Every write |

- Roll log is separate from the crawler record, one entry per roll, capped at 50 per crawler.
- Stage 1 storage: on the device, one saved item per crawler.
- Export code: prefix `DCT1.`, then the crawler record without its log. On import every field is checked and capped in length.
- Upgrades: on load, an older `schema` is upgraded in place; a record that can't be upgraded is left untouched and reported.
- Nothing private is stored.

## Non-functional requirements

| ID | Requirement | Check |
|---|---|---|
| N1 | Works on a 390 px phone and a 1200 px laptop, light and dark mode | Screenshots at both sizes and themes |
| N2 | Tap targets ≥ 44 px; visible focus; every control labelled; no colour-only meaning | axe-core + keyboard run |
| N3 | Black, gold and red game-show look, Bungee and Barlow | Screenshot review vs builder |
| N4 | Typed names and notes escaped; codes validated field by field and capped | Hostile-input tests |
| N5 | A failed save is shown, never silent; reload keeps state | Reload test; storage-blocked test |
| N6 | A roll or damage entry shows its result in < 200 ms | Timed in browser test |
| N7 | One HTML file per page; only fonts and the PDF libraries load from outside | File review |
| N8 | Zero uncaught console errors across the test run | Browser test log |

## Golden crawlers

1. Human, questions path, weapon (Warhammer), CON 6.
2. Human, measures path, starting spell (Fire Fingers), INT 6.
3. Human with custom backgrounds and a custom weapon.
4. Animal with Back Claw from Stray, so Back Claw is blocked as its combat pick.
5. A build that hits a dead-end Career background.

## Decisions from the mockup review (2026-12-08, GM approved mockups as is)

- Mockups in design/tracker-mockups.html are approved as is; they are the layout reference for workstream B.
- Evade Major Fail (+Floor) and natural 1 (×2) are applied to the damage BEFORE DR is subtracted.
- An AI Favor reroll with Advantage or Disadvantage rerolls the whole roll (both d20s), keeping higher or lower as before.
- Rests clear the injuries they end, automatically, with undo: short rest ends a Minor Injury; long rest ends a Major Injury and a Long-Term Minor Injury and all Fatigued; a full day ends a Long-Term Major Injury.
- Lead decisions (GM may overrule): a natural 20 does not also add the Floor (only the single highest degree applies); the Health Bar is coloured as a whole by current health (green ≥ 70%, yellow 40–60%, red 10–30%, lost slots grey); a duplicate crawler is matched by name + crawler number, and Replace resets it to the code; a Dying countdown reaching 0 marks the crawler dead (undo available; GM has the final word); an untrained hit gets +Floor on an Amazing Success like any hit; the roll log keeps 50 entries per crawler; Popularity is hidden on Floor 1; action pips are spent automatically by rolls only while an "In combat" switch is on.
