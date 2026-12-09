# Final verification: Builder and Tracker at 76b92dd

**Builder: VERIFIED**
**Tracker: VERIFIED**

Blocking items: **none**.

- Verifier run: 2026-12-09
- Commit: `76b92dd3cd15fc3f5a2a058b78f4a99d7d0b0be6` ("Workstream A fix round 2 ...")
- Clean clone: `/tmp/verify-final`. I changed no code and no tests.
- Artifacts: `reports/verify-final/`
  - `runs/`: suite logs and JSON, and my scripts and their output
  - `pdf/`: my PDFs and PNG renders
  - `shots/`: side sheet at 390 px
  - `old-9877aa3/`: the new check run against the old build
- Harness: the e2e scripts hard-code `ROOT=/home/claude/dcc`. I ran copies (`runs/test_builder_vf.py`, `runs/test_tracker_vf.py`) with only `ROOT` changed to `/tmp/verify-final`. `tests/support/common.py` still loads fonts and PDF libraries from `/home/claude/dcc/vendor`; these are libraries, not code under test. axe-core came from pip `axe-playwright-python`, as tests/README.md says.

## 1. Suites

| Suite | Pass | Fail | Time |
|---|---|---|---|
| `node build.mjs` | builder.html 114,251 B, tracker.html 200,286 B | | |
| Unit `node --test tests/unit/*.test.mjs` | 117 | 0 | 0.23 s |
| Builder e2e run 1 (DCC_WORKERS=3, seed 20261208, sweep 15) | 799 | 0 | 311 s |
| Builder e2e run 2 (same settings) | 799 | 0 | 292 s |
| Tracker e2e (once) | 692 | 0 | exit 0 |

- **Failures:** none.
- **Flakes:** none.
  - The two builder runs produced the identical set of 799 check ids.
  - Run 1 ran alongside the tracker suite and still passed.
  - N8 (no console or page errors) passed in all three e2e runs.
- **Tracker note:** `dist/tracker.html` at HEAD is byte-identical (md5 `af518449…`) to the build verified in verify-B2 at 3cacb73. The strict decode and `modOf` changes came in at 9877aa3, which is before 3cacb73, so the tracker was already verified with them. Its e2e run still passes: 692/692.

## 2. The new A6-AC2 book-text check catches the old bug

Method:

1. I made a worktree of `9877aa3` at `/tmp/verify-old` and built it.
2. I ran the **current** test file's `goldens-1200` part against `/tmp/verify-old/dist/builder.html`. I used my copy `runs/test_builder_old.py` with its reports sent to `/tmp`.
3. I filtered the results to the "book text in every PDF cell is whole" checks.

Result: 7 fail and 6 pass (the goldens that have no long book text). Every B1 value is caught:

| Check | Old build printed |
|---|---|
| golden 3 (single, party, party of 3) | Throwing check type `'Unopposed, or vs Eva…' at 9px` |
| golden 5 (single, party, party of 3) | Aiming check type `'Passive (ranged attac…' at 9px` |
| party of 3, Crossbow crawler | Escape Artist `'Unopposed or STR-Op…' at 9px`; Crossbow range `'Ranged 50 ft, two hands, once per r…' at 9px` |

Every other check in that part passed on the old build. This confirms the old "cut off" check could not see B1. Evidence: `old-9877aa3/goldens-1200.json`.

At HEAD the same 23 book-text checks pass in both runs (goldens, parties, and the party of 3, at 1200 and 390).

## 3. B1 closed: PDF render

I generated the PDFs myself from the party tab (`runs/pdf_render.py`). I made single sheets for golden 3 (Sam) and golden 5 (Dana), and a party PDF of 3: a Crossbow crawler with Escape Artist, golden 3, and golden 5. I rasterised them at 150 dpi and looked at every page, plus a 300 dpi crop.

**Every book value is whole, with no "…":**

| Book value | Size in the PDF |
|---|---|
| `Unopposed, or vs Evade to hit a foe` | 8 px |
| `Passive (ranged attacks)` | 11.5 px |
| `Unopposed or STR-Opposed` | 10.5 px |
| `Ranged 50 ft, two hands, once per round` | 9.5 px |

- No cell overflows and nothing falls outside the page.
- Fonts, stats, Health Bar, attacks, 11 skills, Level 1 and the untrained footer are all present.
- The PDF is 3 pages, 595.5 × 792 pt.

**Smallest text:** the Throwing check type, at 8 CSS px. The page is 794 px wide drawn onto 595.5 pt, so this is **about 6 pt** in print. The next smallest are the Crossbow range at about 7.1 pt and the footer and Escape Artist at about 7.9 pt.

**Readable on A4?** Yes, as fine print. The page width equals A4 width, so it prints at 100% with a blank strip at the bottom. In the 300 dpi crop (`pdf/crop-throwing-300dpi.png`) the 6 pt condensed text is crisp and legible. It is small, about the size of footnote text. This is not blocking. If the GM wants it larger, widen the Check type column again or shorten the Throwing wording.

## 4. Side sheet at 390 px, Pugilism crawler (golden 5)

I checked steps 13 and 15, light and dark (`runs/side390.py`, `side390.out`, `shots/`).

**HEAD:** no element of `#sheet` extends past the card. The Pugilism damage line now wraps onto 2 lines inside the card (right edge 351 px against the card's 371 px). The page has no sideways scroll (scrollWidth 390) and no errors.

**v1, for comparison:** the same line still runs past the card's right edge (385 px against 371 px). The inherited defect is fixed in HEAD.

## 5. Regression: v1 party codes

I made 2 codes by clicking through `prior-art/builder-v1-published.html`: golden 4 (Whiskers, a cat with Bite) and golden 5 (Dana, Pugilism). Script: `runs/v1reg.py`, output in `v1reg.out`.

- **Decoding:** both codes decode in HEAD's `DCCRules`. Stats, derived values and skills equal the golden values.
- **Builder party tab:** "Added 2 crawlers." The rows match the v1 page's rows exactly, apart from the new "Level 1".
- **Tracker:** "Added 2 crawlers.", with no warning. For each crawler, the stats and skills (with ranks) equal `DCCRules`.

| | Slot | Health | Max mana | Evade |
|---|---|---|---|---|
| Whiskers | 2 | 20/20 | 3/3 | d20 +4 |
| Dana | 2 | 20/20 | 2/2 | d20 +3 |

All of these match the rules and the golden values. Every attack line (hit and damage) equals `DCCRules.attackLine`. There were no console or page errors.

## Earlier findings

- **B1 (verify-A2):** closed. See sections 2 and 3.
- **R-A9 gaps:** closed.
  - The e2e checks for pips updating while typing (R-A2) are present and pass.
  - New unit tests: R-A5 decode combinations (species/combat mismatch, repeated pick, v1 codes still decode) and R-A6 `modOf` of a non-number.
  - The untrained wording is now checked against `whatever the weapon` and `no die`, plus a word-for-word `UNTRAINED_NOTE` check on the preview, text sheet, PDF and rules tab.
  - The book-text check is proven above.
- **Inherited side-sheet overflow (verify-A2, non-blocking):** fixed.

## Open, non-blocking

1. The smallest PDF text is about 6 pt (Throwing check type). It is legible but small.
2. These GM questions and rulings from earlier reports are unchanged:
   - spell rank die (Fire Fingers: builder and tracker disagree)
   - Table 14 above rank 11
   - the page is 595.5 × 792 pt
   - the unreachable "none left" branch
   - R-B17 (Adv/Dis counting)
   - R-B18 (Heal Severe Injury wording)
3. The tracker minors listed in verify-B2 are unchanged. The tracker build is identical.
