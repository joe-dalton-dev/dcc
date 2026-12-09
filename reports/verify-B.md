# Verification report: Workstream B (Party Tracker stage 1)

Verifier run, 2026-12-09. No code or tests were changed. All runs were in a clean clone.

**Verdict: NOT VERIFIED.** One blocking item (B1 below). Everything else that must pass did pass: every must-have AC passed at both viewports, both e2e runs were identical (no flakes), no number in the walk-through was wrong, and the cross-page check matched. The blocker is a small layout fix.

## Setup

| Item | Value |
|---|---|
| Commit | `7ed7eee` (Tracker fix round 1), cloned to `/tmp/verify-B` |
| Build | `node build.mjs`: built dist/builder.html and dist/tracker.html (175,550 bytes) |
| Unit | `node --test tests/unit/play.test.mjs`: **67 tests, 67 pass, 0 fail** (226 ms) |
| E2E run 1 | `python3 tests/e2e/tracker/test_tracker.py dist/tracker.html`: **573 passed, 0 failed**, exit 0, 1 m 49 s, seed 20261209 |
| E2E run 2 | same command: **573 passed, 0 failed**, exit 0, 2 m 02 s |
| Flakes | none. The PASS/FAIL lists of the two runs are identical once the timing numbers in the N6 names are stripped |

Caveat about the test harness: `test_tracker.py` hard-codes `ROOT=/home/claude/dcc`. So the page it tests is the clone's `dist/tracker.html`, but it makes its DCC5 codes with the **main repo's** `src/rules/rules.js` and writes `reports/test_tracker.json` and `reports/tracker-shots/` into the main repo. During this run the main repo had uncommitted workstream A edits to `rules.js` (`modOf`, `stageRepeats`, combat-pick checks). Those edits don't touch `encode`, and my own scripts used the clone's built `window.DCCRules.encode`. Both sources gave the same results.

## Coverage (from reports/test_tracker.json, run 1)

Each cell shows the result and, in brackets, the number of checks. The 390 and 1200 counts are always equal.

| AC | 1200 | 390 | AC | 1200 | 390 |
|---|---|---|---|---|---|
| B1-AC1 | pass (32) | pass (32) | B9-AC3 | pass (2) | pass (2) |
| B1-AC2 | pass (5) | pass (5) | B10-AC1 | pass (6) | pass (6) |
| B1-AC3 | pass (2) | pass (2) | B11-AC1 | pass (2) | pass (2) |
| B1-AC4 | pass (6) | pass (6) | B11-AC2 | pass (4) | pass (4) |
| B2-AC1 | pass (7) | pass (7) | B11-AC3 | pass (3) | pass (3) |
| B2-AC2 | pass (6) | pass (6) | B12-AC1 | pass (1) | pass (1) |
| B3-AC1 | pass (6) | pass (6) | B12-AC2 | pass (1) | pass (1) |
| B3-AC2 | pass (3) | pass (3) | B13-AC1 | pass (4) | pass (4) |
| B3-AC3 | pass (2) | pass (2) | B13-AC2 | pass (6) | pass (6) |
| B3-AC4 | pass (8) | pass (8) | B13-AC3 | pass (2) | pass (2) |
| B3-AC5 | pass (4) | pass (4) | B13-AC4 | pass (2) | pass (2) |
| B4-AC1 | pass (3) | pass (3) | B14-AC1 | pass (2) | pass (2) |
| B4-AC2 | pass (9) | pass (9) | B14-AC2 | pass (5) | pass (5) |
| B4-AC3 | pass (4) | pass (4) | B15-AC1 | pass (11) | pass (11) |
| B5-AC1 | pass (6) | pass (6) | B15-AC2 | pass (6) | pass (6) |
| B5-AC2 | pass (3) | pass (3) | B15-AC3 | pass (3) | pass (3) |
| B5-AC3 | pass (2) | pass (2) | B16-AC1 | pass (3) | pass (3) |
| B5-AC4 | pass (5) | pass (5) | B16-AC2 | pass (5) | pass (5) |
| B5-AC5 | pass (4) | pass (4) | B18-AC1 | pass (4) | pass (4) |
| B6-AC1 | pass (3) | pass (3) | B18-AC2 | pass (4) | pass (4) |
| B6-AC2 | pass (9) | pass (9) | B18-AC3 | pass (8) | pass (8) |
| B6-AC3 | pass (2) | pass (2) | B19-AC1 | pass (4) | pass (4) |
| B7-AC1 | pass (5) | pass (5) | B19-AC2 | pass (5) | pass (5) |
| B7-AC2 | pass (2) | pass (2) | B20-AC1 | pass (5) | pass (5) |
| B7-AC3 | pass (2) | pass (2) | B20-AC2 | pass (10) | pass (10) |
| B7-AC4 | pass (1) | pass (1) | B20-AC3 | pass (8) | pass (8) |
| B8-AC1 | pass (4) | pass (4) | B20-AC4 | pass (4) | pass (4) |
| B8-AC2 | pass (6) | pass (6) | N1 | pass (8) | pass (8) |
| B9-AC1 | pass (7) | pass (7) | N2 | pass (3) | pass (3) |
| B9-AC2 | pass (4) | pass (4) | N3 | pass (1) | pass (1) |
| N4 | pass (7) | pass (7) | N5 | pass (2) | pass (2) |
| N6 | pass (2) | pass (2) | N7 | **not covered** | **not covered** |
| N8 | pass (1, whole run) | | | | |

Gaps in the automated suite:
- **N7 has no automated check.** I reviewed the file by hand: `dist/tracker.html` is a single file. Its only outside loads are the Google Fonts `<link>`s. It has no `<script src>`, no `fetch`, no XHR and no dynamic import. **Pass.**
- **The N2/B12-AC2 tap-target check only measures buttons, tabs, switches and links, not inputs.** That is why it missed the 28 px skill-rank inputs (N-1 below).
- **The N1/B2-AC2 sideways-scroll checks never run with the save banner showing.** That is why it missed blocker B1.
- **There is no axe-core run**, although the spec names it for N2. Labels and focus are checked with a custom script instead.
- **Thin coverage:** B7-AC4 and B12-AC1 have one check each. The data model has no e2e check (the unit tests cover it). I checked a live record by hand: it has all ten field groups (`schema` 1, `owner` empty, `origin` the DCC5 string, `updated` `{at, by}`). No derived values are stored. Storage keys match the architecture doc.

## Walk-through at 390 × 800 (my own Playwright script)

Script and full output: `reports/verify-B/walk.py`, `reports/verify-B/walk.out`. I imported Rex (golden 1) and Marcus (golden 2) with codes made by `window.DCCRules.encode`. Dice came from a seeded generator, not chosen faces. The dice shown on screen were read back and every result was checked by hand against docs/RULES.md and the decisions section.

| Step | App showed | Hand check |
|---|---|---|
| Import 2 codes | "Added 2 crawlers." Rex 10/10 slots, 3/3 mana. Marcus 10/10, 6/6 | ✓ |
| Rex status | 30/30, mana 3/3, Evade d20 +2, AI Favor 1, Warhammer `d20 +5 · 1d10 + 1d2 + 2` | CON 6 → +3 → 30. INT 3. DEX 4 → +2. Rank 3 + STR 2 = +5. Rank 3 → 1d2 ✓ |
| Warhammer with Advantage, no target | d20 [5, 19], kept 19 (data-kept 0/1). `19 + 3 rank + 2 STR` = **24**. "Tap the degree the GM calls"; tick message shown | 19+3+2 = 24 ✓ |
| GM taps Success | `1d10 [7] + 1d2 [2] + 2 STR = 11` | 7+2+2 = 11 ✓ |
| 2nd attack, GM taps Amazing | `6 + 3 rank + 2 STR` = 11. Damage `1d10 [3] + 1d2 [2] + 2 STR + 1 Floor = 8` | ✓ (+Floor 1) |
| Pips in combat | 0 of 2 left after 2 attacks | ✓ |
| DR set to 1. Evade | `5 + 2 DEX` = 7. GM taps Major Fail | ✓ |
| Evade → damage 8 | `8 + 1 Floor = 9 · 9 − 1 DR = 8 → 2 slots`, slot value 3, remainder 2 ignored. "Notes a Minor Injury (after combat)". Afterwards 24/30, 80% green, Minor Injury penalty off, 1 of 2 pips | +Floor before DR (decision) ✓. ⌊8/3⌋ = 2 ✓. Evade used 1 pip ✓ |
| Damage 30 | `30 − 1 DR = 29 → 9 slots`, remainder 2. "8/10 → 0/10. Rex starts Dying with 3 rounds (CON mod +3)" | ⌊29/3⌋ = 9, capped at the 8 left. Countdown = CON mod 3 ✓ |
| Tick | Countdown 3 → 2 | ✓ |
| Damage 5 while Dying | `5 − 1 DR = 4 → 1 slot`. "countdown 2 → 1" | ✓ |
| While Dying | Roll view: "A Dying crawler can't roll or spend actions…". Cast Heal disabled | ✓ B3-AC4, B5-AC5 |
| Heal 2 slots | "Heal 2: +2 slots → 2/10". Dying ended. 6/30, 20% red | ✓ |
| Cast Heal | Mana 3 → 2, slots 2 → 4, 12/30, 40% yellow, pip spent | ✓ (1 mana, +2 slots, Interrupt) |
| Short rest | "9/10 · 3/3 mana. Ended: Minor Injury" | 4+5 = 9. 2 + ⌊3/2⌋ = 3, capped at 3 ✓ |
| Damage 13 | `13 − 1 DR = 12 → 4 slots`, 9 → 5, 15/30, 50% yellow | ✓ |
| Long rest | 10/10 · 3/3 | ✓ |
| Marcus Fire Fingers × 3 | Cast 1: `5 + 3 rank + 3 INT` = 11, Success, `1d4 [2] + 1d2 [1] + 3 INT = 6`, mana 6 → 3. Cast 2: same dice, mana 3 → 0. Cast 3: button disabled, "Needs 3 mana. Marcus has 0 of 6." | ✓ (the matching dice come from my seed, not the app) |
| Edit Warhammer rank 3 → 4 | `d20 +6 · 1d10 + 1d4 + 2`. Undo label "Warhammer rank → 4" | Rank 4 → 1d4 (Table 14) ✓ |
| Export DCT1, remove Rex, import back | DCT1 code, 3,973 characters. Remove left only Marcus. Import: "Added 1 crawler." Record identical except a new `id` and `updated`: health, mana, DR 1, ticks, ranks and combat state all carried | ✓ B11-AC3. The log stays behind, as specified |
| Reload | `records()` identical before and after. Log counts identical (Marcus 4) | ✓ B11-AC1 |
| Console | 0 errors | ✓ |

Extra hand checks from the screenshot run, all correct:
- Dana Pugilism with Advantage: `14 + 3 rank + 3 DEX + 1 mod − 2 standing = 19`. Amazing damage `1d2 [2] + 1d2 [1] + 2 STR + 1 Floor = 6`.
- Untrained Longsword with Disadvantage [15, 7]: `7 + 2 STR + 1 mod − 2 standing = 8`. Hit = 1 + 2 STR = 3.
- Noggin Nocker: `12 + 1 rank + 2 STR + 1 mod − 2 = 14`. Damage `1d4 [3] + 1 + 2 CON = 6` (rank 1 → +1).
- Damage sheet: `14 + 1 Floor = 15 · 15 − 2 DR = 13 → 6 slots`, remainder 1.
- 10 damage with DR 2: `8 → 4 slots`, 12/20, 60% yellow.

**Wrong numbers: none.**

## Screens (reports/verify-B/shots/)

I captured 18 screens × {390×800, 1200×900} × {light, dark}, which is 72 full-page PNGs, plus `19-save-banner-scrolled-390-light.png`. `audit.json` holds, per shot: sideways overflow, controls under 44 px (inputs included) and a computed text-contrast check. Full-page captures show the fixed tab bar and the sheets mid-page; that is a capture artifact. Compared with design/tracker-mockups.html, the layout follows the approved mockups closely: header, Health Bar with value and % per slot, mana/Evade/DR cards, actions card, damage and heal sheets, degree chips, edit tracks and export.

Findings:
- **B1 (BLOCKING): sideways scroll while the "This device can't save" banner shows.** The page is 404 px wide at 390 and 1216 px at 1200, on every view (Status included). I confirmed it scrolls for real: `scrollX` reaches 14. The overflowing element is a visually hidden `label.vh` (white-space: nowrap) in the save banner, `src/tracker/index.html:366`. This breaks B2-AC2 and N1 in the B11-AC2 state.
- **N-1: tap targets.** The skill-rank inputs (`edit-skill-rank`) are 28×44 px, under 44 px wide, at both viewports. The −/+ buttons beside them are fine.
- **N-2: unreadable dark-mode text.** On the selected (gold) roll option, the range chip ("Melee") is dark text on a dark pill, 1.17:1 (shots 07, 08, 12 dark). On the damage die tiles, the "Floor" caption is 1.45:1. Green Health Bar slots in dark mode put white "10%…100%" on bright green, 2.57:1 (shot 06 dark). Red chip text on the dark card is 4.47:1, which is borderline.
- **N-3: the toast never clears and is not replaced by heal or rest actions.** "Lost 4 slots" from Dana stays on screen on Sam's Status. "Lost 6 slots (19 from the hit): Dying" was still showing after Dana was healed. It is still there after 6 s. This is misleading but doesn't change any state.
- **N-4: the roll modifier carries over.** `roll-mod`, specified as "this roll's modifier", stayed at +1 across the next rolls with different subjects (Pugilism → Longsword → Noggin Nocker). The total shows it, but a player can easily carry a stale +1.
- **N-5: small layout differences from the mockups.** The damage sheet's DR field is a plain input without −/+. The Popularity row in dark mode etc. matches. No other material deviation.

## Cross-page check (A8-AC2, tracker half)

Script: `reports/verify-B/cross2.py`. For each golden crawler I put the draft in the builder (`dccgen-draft5`, Finish step) and read its preview. I imported all 5 DCC5 codes into the tracker (Sam's custom weapon confirmed with the default 1d6 STR).

| Golden | Stats (tracker enh = base = DCCRules = builder) | Slot value | Health | Max mana | Evade | Skills + ranks (tracker = DCCRules.skills = preview table) |
|---|---|---|---|---|---|---|
| 1 Rex | ✓ | 3 / 3 / "10 × 3" | 30 | 3 | +2 / d20 +2 | ✓ 11 |
| 2 Marcus | ✓ | 2 | 20 | 6 | +2 | ✓ 11 |
| 3 Sam | ✓ | 1 | 10 | 5 | +4 (DEX 2 + Dodge 2) / preview "d20 +2 +2 Dodge" | ✓ 11 |
| 4 Whiskers | ✓ | 2 | 20 | 3 | +4 (DEX 3 + Dodge 1) / "d20 +3 +1 Dodge" | ✓ 11 |
| 5 Dana | ✓ | 2 | 20 | 2 | +3 | ✓ 11 |

**Result: match on every compared value.** All attack lines also match, with two exceptions:
- **Fire Fingers (Marcus).** The builder preview shows `1d4 + 3 Fire`; the tracker shows `1d4 + 1d2 + 3 Fire`. This is the documented lead decision (spell damage includes the rank die until the GM rules), consistent with SPEC B5-AC2, but the two pages disagree. It needs a GM ruling, after which one side changes.
- **Tuba Swing (Sam).** The builder shows "GM sets the damage"; the tracker shows the die chosen at import (B16-AC2). This is expected.

## Verdict

**NOT VERIFIED.** Blocking:
1. **Sideways scroll at 390 px (and 1200) on every view while the can't-save banner shows** (B2-AC2 / N1 in the B11-AC2 state). The cause is the save banner's `label.vh`.

Not blocking, but should be fixed or decided: N-1 (28 px rank inputs; N2 test gap), N-2 (dark-mode contrast on the selected-option chip, Floor caption, green slots), N-3 (stale toast), N-4 (sticky per-roll modifier), the Fire Fingers rank-die difference between the pages (GM ruling), and test gaps (N7 not automated, no axe-core, overflow not tested with the banner, inputs excluded from the 44 px check).
