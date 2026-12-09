# Verification: Workstream A (Crawler Intake builder fixes)

- Verifier run: 2026-12-09
- Commit: `f66f6b9876d322f0b5510748d06c6cc28a83142a` (master HEAD, "Tracker tests (B test writer): 67 unit, e2e for B1-B20 and N1-N8"); main working tree was clean at the time.
- Clean clone: `/tmp/verify-A`. No code or test was changed.

## Commands run

```sh
git clone -q /home/claude/dcc /tmp/verify-A && cd /tmp/verify-A
node build.mjs                                   # built dist/builder.html (107745 B) and dist/tracker.html (172424 B)
node --test tests/unit/rules.builder.test.mjs
DCC_WORKERS=3 python3 <copy of tests/e2e/builder/test_builder.py> dist/builder.html   # run 1
DCC_WORKERS=3 python3 <same copy> dist/builder.html                                    # run 2
```

Note on the e2e runs: `test_builder.py` hard-codes `ROOT = '/home/claude/dcc'`, so it reads the golden file from, and writes reports into, the main repo. To avoid colliding with other agents I ran a byte-identical copy (`/tmp/verify-A-run/test_builder.py`) whose only change is `ROOT = '/tmp/verify-A'`. The golden file and test script in the clone are identical to the main tree (checked with `diff`). The page under test was `/tmp/verify-A/dist/builder.html`. I did not touch `/home/claude/dcc/reports/test_builder.json`; copies of my two result files are in `reports/verify-A/test_builder-run{1,2}.json`.

## Counts

| Suite | Pass | Fail | Time |
|---|---|---|---|
| Unit `tests/unit/rules.builder.test.mjs` | 37 | 0 | 0.09 s |
| E2E run 1 (seed 20261208, sweep 15, 3 workers) | 668 | 0 | 277 s (4 m 37 s wall) |
| E2E run 2 (same settings) | 668 | 0 | 285 s (4 m 45 s wall) |

Failures: none in either run. N8 (no page/console errors across the run) passed both times.

Flaky checks: none. The two runs have identical check sets (668 = 668, no check only in one run). Both runs use the same fixed seed, so this shows timing stability, not seed variation.

For information (workstream B, not part of this verdict): `node --test tests/unit/play.test.mjs` gave 66 pass / 1 fail: `N4 importExport validates fields by type` ("Missing expected exception: slotsLost must be a number").

## Requirement coverage (from run 1; run 2 identical)

Counts include checks tagged with more than one id (e.g. `A1-AC1 A1-AC5 ...`).

| Id | Status | Checks | @1200 / @390 | Notes |
|---|---|---|---|---|
| A1-AC1 | pass | 38 | 19 / 19 | |
| A1-AC2 | pass | 28 | 14 / 14 | |
| A1-AC3 | pass | 12 | 6 / 6 | |
| A1-AC4 | pass | 10 | 5 / 5 | includes 60 rolls on golden 5 Career |
| A1-AC5 | pass | 40 | 20 / 20 | seeded sweep: who/real x human/animal, both viewports |
| A2-AC1 | pass | 44 | 22 / 22 | |
| A3-AC1 | pass | 50 | 25 / 25 | |
| A3-AC2 | pass | 20 | 10 / 10 | |
| A4-AC1 | pass | 12 | 6 / 6 | |
| A4-AC2 | pass | 12 | 6 / 6 | |
| A4-AC3 | pass | 2 | 1 / 1 | |
| A5-AC1 | pass | 2 | 1 / 1 | |
| A5-AC2 | pass | 12 | 6 / 6 | |
| A6-AC1 | pass | 24 | 12 / 12 | |
| A6-AC2 | pass | 72 | 36 / 36 | page 596 x 792 pt fits A4 and Letter |
| A6-AC3 | pass | 4 | 4 / 0 | **only at 1200** (no 390 check): test gap vs the definition of done |
| A6-AC4 | pass | 130 | 65 / 65 | |
| A7-AC1 | pass | 28 | 14 / 14 | |
| A8-AC1 | pass | 13 | 6 / 6 (+1 static) | I also confirmed both dist pages embed `src/rules/rules.js` verbatim |
| A8-AC2 | pass (builder half) | 42 | 21 / 21 | Tracker half is not tagged A8-AC2 in any suite; the equivalent check is B1-AC1 (`play.test.mjs` "fromCode ... equal the builder (golden 1-5)", passes; tracker e2e B1-AC1 not run by me) |
| O1 | pass | 28 | 14 / 14 | |
| O2 | pass | 210 | 105 / 105 | |
| N1 | not covered by suite | 0 | | checked by hand below |
| N2 | not covered by suite | 0 | | checked by hand below: fails (inherited from v1) |
| N4 | pass | 4 | 2 / 2 | |
| N8 | pass | 1 | (whole run) | |

No Workstream A AC is without a check. Gaps: A6-AC3 has no 390 px check; A8-AC2's tracker half is covered only under B1-AC1.

## N1: 390 px and 1200 px, light and dark

Screenshots (full page, golden 3 for the finish step, golden 1-5 in the party): `reports/verify-A/shots/{intake,finish,party}-{390,1200}-{light,dark}.png`.

- The page has a real dark theme (`color-scheme: light dark`); light and dark renders differ from the header down.
- No sideways scrolling: `scrollWidth == innerWidth` on the finish step and party tab at 390 and 1200, both themes.
- Looked at intake, finish and party in both themes and widths: text is readable in dark mode (light text on near-black panels, gold/red accents kept), no cut-off content, no overflow. Party table stacks to label/value rows at 390.
- Minor, non-blocking: the sticky stat strip (STR 6 INT 5 ...) stays a light band in dark mode (readable, deliberate-looking); at 390 the stacked attack table shows "To hit 3 + 2" without "d20 +" (same as the column meaning at 1200).

## N2: tap targets at 390 px

Walked golden 1 (human, questions), golden 2 (human, measures) and golden 4 (animal) step by step at 390 x 800, plus the party tab (5 crawlers) and rules tab, measuring every visible button/input/select/textarea/link. Details: `reports/verify-A/n2-small-targets.json`.

Under 44 px:

| Element | Size (w x h) | Where |
|---|---|---|
| Step pips `#pips button.pip` | 34 x 34 | every intake step |
| Party row "PDF" button `button.x[data-sheet]` | 35.1 x 44 (narrow only) | party tab |
| `#s-eff` checkbox | 22 x 22 (inside a label 313 x 28) | GM rules tab |

Every other control (tabs, `.btn`, background cards, `.mv`, inputs, selects) is at least 44 px high. All three items are unchanged from v1 (same CSS/markup in `prior-art/builder-v1-published.html`), and N2 is a non-functional requirement, not a Workstream A AC, so I list it as non-blocking for A; the lead should decide whether it must be fixed before release (the definition of done does not name N2 explicitly for A).

## PDF findings

PDFs from run 1: 10 single-crawler PDFs (golden 1-5 at both viewports) and 2 party PDFs, each 5 pages; every page 596 x 792 pt. Looked at renders at 110 dpi: golden 3 single sheet and party page 4 (golden 4, animal), copies in `reports/verify-A/pdf/`.

- Nothing cut off or overlapping on either page. Fonts render (Bungee headings, Barlow body).
- Level field shows **1** on both.
- Footer strip has the **Untrained** cell with the full note.
- Evade Buffs field shows **2 Dodge** (golden 3, Dodge 2) and **1 Dodge** (golden 4).
- Health Bar (10 slots, slot value), attacks (3 rows), skills (11 of 15 rows) all present.
- Cosmetic only: long cells are shrunk to fit (e.g. Throwing check type "Unopposed, or vs Evade to hit a foe" and Bite range "Melee, target needs an appendage" print in a very small font, still legible). Evade "Total" is left blank to fill by hand.

## Backward compatibility (v1 party codes)

Built in the v1 page (`prior-art/builder-v1-published.html`) by clicking through the UI: its three SAMPLE crawlers (Dana, Marcus, Sam (sample); v1's SAMPLE constants are block-scoped so I rebuilt them via the UI from the same values) and golden 1 and 3, pressing **Copy party code** each time (5 codes). Pasted all 5 into the party tab of the v1 page and of `dist/builder.html`.

- Both pages: "Added 5 crawlers."
- Party table rows are identical (STR/INT/CON/DEX/CHA, Health, Extra combat) except that the new page adds "Level 1" to each tag line, as A2-AC1 requires.
- Through `tests/support/v1_rules_shim.cjs` vs `src/rules/rules.js`, the decoded stats and skills (name, rank, stat) for all 5 codes are identical.
- No page errors on either page.

Result: **pass**.

## Verdict

**VERIFIED** for Workstream A: every A AC passes at both viewports where the suite tests it, two runs had no flaky checks, and I found no blocking defect.

Non-blocking items for the lead:
1. N2 tap targets fail at 390 px: pips 34 x 34, party "PDF" button 35 px wide, rules checkbox 22 x 22 (all inherited from v1).
2. Test gaps: A6-AC3 is checked only at 1200 px; A8-AC2's tracker half is covered only by B1-AC1 tests, not under an A8-AC2 id.
3. PDF: long table cells shrink to a very small font.
4. Workstream B: `play.test.mjs` has 1 failing unit test (N4 importExport slotsLost type check).
