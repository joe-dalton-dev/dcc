# Verification 2: Workstream A (Crawler Intake builder) after fix round 1

**Verdict: NOT VERIFIED.** One blocking item, B1 below: the R-A7 fix now cuts off book values on the PDF, which breaks A6-AC2.

- Verifier run: 2026-12-09
- Commit: `9877aa331cdd347db130faa54c0ea01ace50457b` ("Workstream A fix round 1 ...")
- Clean clone: `/tmp/verify-A2`. I changed no code and no tests.
- Artifacts: `reports/verify-A2/` (`shots/`, `pdf/`, and `runs/`, which holds the suite JSON and logs plus my repro scripts)

## Blocking

| id | what | evidence | suggested fix |
|---|---|---|---|
| B1 | **A6-AC2 regression: book values are cut off with "…" on the PDF.** The new `fitText` (PDF_MIN_PX = 9) can't wrap a 20 px table row onto two lines, so it truncates. This happens to rules text on ordinary crawlers, golden ones included. Before the fix, these cells shrank and stayed whole (verify-A: "very small font, still legible"). | Golden 3: Throwing check type prints `Unopposed, or vs Eva…`. Golden 5: Aiming prints `Passive (ranged attac…`. Escape Artist prints `Unopposed or STR-Op…`. The Crossbow attack range prints `Ranged 50 ft, two hands, once per r…`, which loses the once-per-round note. Measured against the column widths at 9 px, these are the only 4 book values affected. See `pdf/trunc-throwing-golden3.png`, `pdf/trunc-aiming-golden5.png`, `pdf/trunc-crossbow-escape.png`. The suite's A6-AC2 "cut off" check only looks for overflow, so it misses this. | Never truncate book text. Options: let those cells go below the 9 px floor; widen the Check type and Range columns; or use shorter book wording on the sheet. Keep the "…" only for player-typed text. Add a test that no PDF cell holding book data contains "…". |

## 1. Suites

| Suite | Pass | Fail | Time |
|---|---|---|---|
| `node build.mjs` | built builder.html and tracker.html | | |
| Unit `rules.builder.test.mjs` | 43 | 0 | 0.11 s |
| E2E run 1 (DCC_WORKERS=3, seed 20261208, sweep 15) | 736 | 0 | 307 s |
| E2E run 2 (same settings) | 736 | 0 | 298 s |

- Failures: none.
- Flakes: none. Both runs produced the identical set of 736 check ids. N8 (no console or page errors) passed in both runs.
- The e2e runs used a copy of `test_builder.py` with only `ROOT='/tmp/verify-A2'` changed.

## 2. Review findings

All checks below were my own Playwright repros against the clone's dist, using `setup(context)`, at 1200 and 390 px. No page errors occurred.

| Finding | Status | My repro |
|---|---|---|
| R-A1 | **closed** | I put `<img src=x onerror=window.__x=1>` in every free-text field: name, number, pronouns, species, baggage x3, clothing, pockets, odd item, background names, own skills and custom weapon. I loaded it as a draft and also typed it into the inputs. Then I visited Finish (problems listed), every pip, the preview, the side sheet, the live stage and combat warnings, the text sheet (clipboard), the single PDF, Save crawler, the party tab, the party-row PDF, Download all, and Copy party code followed by a paste import. `window.__x` stayed undefined throughout, with no `img[src=x]` in the DOM and the payload shown as literal text (46/46 checks). The only images added were html2canvas's own data:gif placeholders. |
| R-A2 | closed | Typing `survival ` into the custom weapon box turns the Career (Military) pip `bad` and swaps Next for Skip with no click needed. Clearing the text restores both. Typing `knitting` into an own Hobby skill flags the Childhood pip live. |
| R-A3 | closed | Perception, Handgun (held), Unarmed Combat, heal, Climbing (not an attack), Bite (human) and Fire Fingers (a spell) are each refused with a reason, and Next is hidden. Finish also lists the non-attack case. |
| R-A4 | closed | `Knitting`/`knitting`, Unarmed Combat, Heal, and Fire Fingers with the Fire Fingers spell: in each case the stage pip goes `bad` and the warning names the skill. |
| R-A5 | closed | Pasting codes for human+Bite, animal+weapon, animal+fist or a duplicated pick gives "couldn't be read" and leaves the party unchanged. A good code still imports. I also checked v1 export: it is gated on `problems()`, and every duplicate case the strict decode rejects is one v1 also flagged, so no exportable v1 code is lost. |
| R-A6 | closed | `modOf(undefined/NaN/'x'/'')` returns 0, `'6'` returns 3, and `6` returns 3. No unit test covers this (see test gaps). |
| R-A7 | **fixed, but caused B1** | With the worst-case draft (40-character names, 400-character baggage), every cell fits at 9 px or more and typed text ends in "…". That is acceptable for typed text. Book text is the problem (B1). |
| R-A8 | closed | (a) The script runs in an IIFE in strict mode, and `typeof window.renderIntake` (and the other functions) is `undefined`. (b) `extra`, `hit` and `dmg` are now escaped. (c) `Q.length` and `RQ.length` replace the hard-coded counts. |
| R-A9 | partly | Added: hostile tests on every field (H1 to H4), R-A3 and R-A4 e2e tests, and A6-AC3 at 390. Still missing: an e2e test for pips updating while typing (R-A2), unit tests for decode combinations and `modOf` (R-A5, R-A6), the tighter untrained-wording regexes ("whatever the weapon", "no die"), and any check that would catch B1. |
| verify-A N2 | closed | At 390 px: pips are 44×44; the party-row PDF and Remove buttons are at least 44×44; the `s-eff` label is 313×44 and toggles the checkbox when tapped on its edge. Suite N2: 13/13 pass. |

## 3. Regression

- **v1 codes.** I built 3 crawlers by clicking through `prior-art/builder-v1-published.html` (golden 1, 3 and 4, named Ava, Bo and Cleo) and pressed Copy party code for each. Both v1 and dist say "Added 3 crawlers." The party rows are identical apart from the new "Level 1". Note that the two pages share `localStorage`, so dist also showed v1's saved party; that is expected.
- **PDF.**
  - One crawler (golden 3): 1 page, 595.5×792 pt. A party of 3 (golden 1, 2 and 4): 3 pages.
  - I looked at the renders. Fonts, stats, Health Bar, attacks, skills, Level 1, Dodge in Evade and the untrained footer are all present, with nothing outside the page.
  - The exception is B1: the Throwing check type on golden 3.
- **Screenshots.** `reports/verify-A2/shots/`: intake, dead-end Career, life path, combat, finish and party, each at 390 and 1200 px, light and dark (24 files). No sideways scroll and dark mode is readable.
  - Non-blocking, inherited from v1: at 390 px the side-sheet attack damage line for Pugilism (golden 5) runs 14 px past the card's right edge. I reproduced it on the v1 page.
  - **Pips on 3 rows at 390 px: acceptable.**
    - The layout is 7 + 7 + 1 on the questions path and 7 + 7 + 3 on the measures path, which pushes the card down by about 50 px.
    - All pips are tappable and in order.
    - A lone ✓ on the third row looks a little odd. That is cosmetic only.
    - At 1200 px the pips now wrap to 2 rows, which is fine.

## Still open from the review (GM questions, not A defects)

- Q1: spell rank die.
- Q2: Table 14 above rank 11.
- Q3: the PDF page is 595.5×792 pt (A4 width, Letter height).
- Q4: the "none left" branch is unreachable.
