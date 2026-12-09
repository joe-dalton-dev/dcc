# Verification report 2: Workstream B (Party Tracker stage 1), after fix round 2

Verifier run, 2026-12-09. No code or tests changed. Clean clone of `/home/claude/dcc` at `/tmp/verify-B2`.

**Verdict: VERIFIED.** No blocking items. The blocker and all three major review findings are fixed, and so is the banner overflow. Both e2e runs passed with the same results (no flakes). No number in the walk-through was wrong, and the cross-page check matched. A few minor items and GM questions remain open. None of them blocks the release.

## Setup and suites

| Item | Value |
|---|---|
| Commit | `3cacb73` (Tracker tests round 2), on top of `91a0d3e` (Tracker fix round 2) |
| Harness | `test_tracker.py` hard-codes `ROOT=/home/claude/dcc`. I ran a copy, `/tmp/test_tracker_B2.py`, with only `ROOT` changed to `/tmp/verify-B2`. axe-core was loaded from pip `axe-playwright-python`, as tests/README.md says. Note: the main repo has uncommitted workstream A edits (builder, builder tests). They are not part of this commit and the clone doesn't have them |
| Build | `node build.mjs`: builder.html 113,528 B, tracker.html 200,286 B |
| Unit | `node --test tests/unit/*.test.mjs`: **113 tests, 113 pass, 0 fail** (238 ms). play 70/70, rules.builder 43/43 |
| E2E run 1 | **692 passed, 0 failed**, exit 0, 1 m 51 s, seed 20261209 |
| E2E run 2 | **692 passed, 0 failed**, exit 0, 2 m 21 s |
| Flakes | none. The PASS lists are identical once the N6 timings are stripped. N6: 3–6 ms |
| New coverage | N7 (outside requests), axe-core (8 screens × light/dark at 390 and 1200, serious/critical), overflow with the banner showing (7 views), 44 px including inputs, and checks named after R-B1…R-B19 and V-B1, V-N1…V-N4 |

Logs: `reports/verify-B2/e2e-run1.txt`, `e2e-run2.txt`.

## Earlier findings, re-checked with my own repros

Scripts are in `reports/verify-B2/` (`r_b1.py`, `r_b2.py`, `r_b3b.py`, `r_b4.py`, `minors.py`, `dark.py`). Each uses Playwright with `tests/support/common.py setup(context)`.

| ID | Status | Evidence |
|---|---|---|
| R-B1 (blocker) | **Closed** | 30 Amazing Evades leave 1 Advantage reminder (de-duplicated). I added 50 notes and 3 injuries through the UI: the list is capped at 40, the oldest notes are dropped and the injuries are kept. Add-skill stops at 100 ("A sheet holds at most 100 skills"). After a reload the record is identical. Its DCT1 export (11 k) re-imports. I also injected 70 reminders, 130 skills, 80 tried-untrained, AI Favor 5000, mana 99 and slotsLost 15 into storage, then reloaded. The crawler stays, trimmed or clamped to 40 / 100 / 60 / 999 / 3 / 10, and `load-notice` lists every fix. The trimmed export re-imports strictly |
| R-B2 | **Closed** | Crawler-key writes failed and log/ui writes worked. After a roll: "Not saved!" and the banner stays through later log and ui writes. It clears only when that crawler saves. With two crawlers, Marcus failing and Rex saving later still shows "Not saved!" |
| R-B3 | **Closed** | (a) Normal tabs: tab C refreshes on A's damage ("Updated from another tab"), and A sees C's AI Favor change. (b) A tab that misses storage events (listener blocked in an init script): its AI+ is refused with `conflict-banner`, and a fresh load still shows A's 6 slots lost. Undo is disabled. Reload recovers. Acting on a crawler that another tab removed is refused, and the crawler isn't brought back |
| R-B4 | **Closed** | Typed 4, then reroll with the field empty or 0: refused ("Type the new d20 (1 to 20) first."), AI Favor not spent. Then 15: `15 + 2 STR = 17`, AI Favor 1 → 0, and the log keeps `first [4]` and `typed`. With Advantage, both new dice are needed. The typed fields are empty after Done |
| R-B5 | Closed | Reminder `constructor`: standing "None", no "function" text. Skills `constructor`, `__proto__`, `prototype` and `toString` add and roll with no errors |
| R-B6 | Closed | Rank-0 Warhammer: "(untrained, rank 0)", Disadvantage, `7 + 2 STR`, no tick. Hit: 1 + 2 STR = 3 |
| R-B7 | Closed | localStorage denied at load: "Not saved!" and the banner at once ("Storage is blocked here…") |
| R-B8 | Closed | A tampered log loads 1 valid row. Bad entries are dropped, nothing is injected and there are no errors |
| R-B9 | Closed | In combat off → "Combat is over. Start the injury penalties now?" Start → standing −2, undoable |
| R-B10 | Closed | A typed-d20 hit opens the typed damage inputs. No total until they're filled. d10 = 11 is refused. The log entry is marked typed |
| R-B11 | Closed (relabelled) | "+15 now, tap again each round (10 rounds)". The e2e checks +15 with max mana 20 |
| R-B12 | Mostly closed | The prompt and Edit both offer all 5 stats plus None, and Melee/Ranged. Still a single die only (no "2d4") |
| R-B13 | Closed | `DCCPlay.POTIONS` / `drink`. `touch(r, now)` takes an optional time |
| R-B14 | Closed | e2e: an unfinished code shows `import-warn` and is still added |
| R-B15 | Closed | "Tap the degree" appears once |
| R-B16 | Closed | The tests named in the review are present and pass |
| R-B17 | **Open (GM question)** | Untrained + Adv + Dis still gives "One d20" |
| R-B18 | **Open (GM question)** | Heal Severe Injury "mends all injuries". The doc 11 wording is still unconfirmed (no Projects tool here either) |
| R-B19 | Closed | Heal, a potion or a rest on a dead crawler asks first. No keeps them dead, Yes heals |
| R-B20 | Closed | `cw-range-melee` / `ranged` in the prompt, `edit-cw-range` in Edit |
| V-B1 banner overflow (blocker) | **Closed** | Save banner plus conflict banner on every view and sheet, at 390 and 1200, light and dark: no sideways overflow (`scrollWidth` = viewport) |
| V-N1 44 px | Closed | Rank input is 48×44. 0 small targets in 116 audited screens |
| V-N2 dark contrast | **Closed** | Selected-option chip: light text on a dark pill. Floor caption: dark text on gold. Green slots: dark text. My contrast audit found 0 text below AA, and axe found 0 serious or critical violations on any screen |
| V-N3 toast | Closed | Clears after about 2.6 s and on crawler switch |
| V-N4 roll mod | Closed | Resets to 0 after a roll |
| V-N5 DR field | Open (cosmetic) | The damage sheet's DR is still a plain input |
| Fire Fingers rank die | **Open (GM ruling)** | Builder: `1d4 + 3 Fire`. Tracker: `1d4 + 1d2 + 3 Fire` (lead decision, pending) |

## Walk-through at 390 × 800 (`walk2.py`, output in `walk.out`)

| Step | App | Hand check |
|---|---|---|
| Import Rex and Marcus | "Added 2 crawlers." 30/30 and 3/3; 20/20 and 6/6 | CON 6 → +3 × 10; INT 3 / 6 ✓ |
| Warhammer, Advantage, no target | [5, 19], kept 19. `19 + 3 rank + 2 STR` = 24 | ✓ |
| GM: Success | `1d10 [7] + 1d2 [2] + 2 STR = 11` | ✓ |
| GM: Amazing | `6 + 3 + 2` = 11. `3 + 2 + 2 + 1 Floor = 8` | ✓ |
| Pips | 0 of 2 after 2 attacks | ✓ |
| DR 1, Evade 7, Major Fail, damage 8 | `8 + 1 Floor = 9 · 9 − 1 DR = 8 → 2 slots`, remainder 2. Minor Injury paused | +Floor before DR ✓ |
| Damage 30 | `29 → 9 slots`, 8/10 → 0/10. Dying 3 (CON mod) | ✓ |
| Tick; then 5 damage while Dying | 3 → 2; `5 − 1 = 4 → 1 slot`, 2 → 1 | ✓ |
| While Dying | Roll blocked, Cast Heal disabled | ✓ |
| Heal 2; Cast Heal | 6/30, 20% red; mana 3 → 2, 12/30, 40% yellow, pip spent | ✓ |
| Short rest | 9/10, 3/3 mana. "Ended: Minor Injury" | 4 + 5; 2 + ⌊3/2⌋, capped at 3 ✓ |
| Damage 13 | `12 → 4 slots`, 15/30, 50% yellow | ✓ |
| Evade natural 1, damage 2 | `2 × 2 = 4 · 4 − 1 = 3 → 1 slot`. Major Injury noted | ✓ |
| Add Fatigued and LT Major Injury | Standing −6 (−1 and −5; Major Injury paused) | ✓ |
| Long rest | 10/10. Ended: Major Injury, Fatigued. LT Major stays | ✓ |
| Full day | Ended: LT Major Injury | ✓ |
| 40 damage, 3 ticks | "Countdown over … dead" | ✓ |
| Heal on dead crawler | Revive prompt. No: still dead. Yes: 3/10, 9/30, 30% red | ✓ |
| Fire Fingers × 3 | `5 + 3 + 3` = 11, damage `2 + 1 + 3 INT = 6`, mana 6 → 3 → 0. 3rd: "Needs 3 mana. Marcus has 0 of 6.", button disabled | ✓ (rank die per lead decision) |
| Warhammer rank 3 → 4 | `d20 +6 · 1d10 + 1d4 + 2` | Table 14 ✓ |
| DCT1 export (3,361 chars), remove, import | "Added 1 crawler." No differences except `id` and `updated` | ✓ |
| Reload | Records and log counts identical | ✓ |
| Console | 0 errors | ✓ |

**Wrong numbers: none.**

## Screens (`reports/verify-B2/shots/`, 117 PNG + `audit.json`)

29 states × {390, 1200} × {light, dark}. They include the revive prompt, the injury prompt, the typed-reroll card, the conflict banner and the save banner on 5 views and the damage sheet, plus `27-damage-tiles-390-dark.png`. Per shot: 0 overflow, 0 targets under 44 px, 0 low-contrast text. axe found only moderate issues: `region` (the tab bar is outside a landmark) on every screen, and `heading-order` on the two import prompts. Layout matches design/tracker-mockups.html: header, Health Bar with value and % per slot, mana/Evade/DR tiles, AI Favor, standing, actions, buttons and attack rows. Full-page captures show the fixed tab bar mid-page; that's an artifact of the capture.

## Cross-page A8-AC2 (`cross.py`, `cross.out`)

For all 5 golden crawlers, the tracker import matches the builder preview and DCCRules: stats (enhanced = unenhanced), slot value, health, max mana, Evade (Sam +4 = DEX 2 + Dodge 2; Whiskers +4 = 3 + 1), and all 11 skills with ranks. Every attack line matches, with two expected exceptions: Fire Fingers (rank die, see above) and Tuba Swing ("GM sets the damage" in the builder; 1d6 + STR chosen at import in the tracker).

## Open, non-blocking

1. GM rulings: Fire Fingers rank die (the two pages disagree), R-B17 Adv/Dis counting, R-B18 Heal Severe Injury wording.
2. When reminders go over 40, the oldest notes are dropped without a message, including an "Advantage on next attack" note.
3. When one of two crawlers fails to save, the save banner offers the export code of the crawler on screen, not the one that failed.
4. Cosmetic: the Heal sheet reads "Interrupt (1 action)Heal is self only" (missing space). The custom weapon takes one die only (R-B12). The DR field has no −/+. axe moderate: `region` and `heading-order`.
