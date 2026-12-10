# Tests

Spec-first tests for the DCC Crawler Tools. Every check name starts with the AC id it covers (docs/SPEC.md).

## Run

```sh
node build.mjs && node --test tests/unit/*.test.mjs && python3 tests/e2e/builder/test_builder.py dist/builder.html
```

Party Tracker (workstream B) only:

```sh
node --test tests/unit/play.test.mjs                                   # DCCPlay rules (src/rules/play.js)
node build.mjs && python3 tests/e2e/tracker/test_tracker.py dist/tracker.html
```

`scripts/test.sh` runs every suite, the tracker ones included.

The tracker's axe-core check (N2, 390 px, light and dark) loads `vendor/node_modules/axe-core/axe.min.js` if present, else the copy bundled with `pip install --break-system-packages axe-playwright-python`; without either, that check fails and says so. Round-2 checks carry the review/verify finding id (`R-B1` … from reports/review-B.md, `V-B1`, `V-N1` … from reports/verify-B.md).

Node 22 note: `node --test tests/unit/` (a bare directory) is treated as a module path and fails; use the glob above
(or plain `node --test`, which finds `**/*.test.mjs`).

## What is here

| Path | What it checks |
|---|---|
| `unit/rules.builder.test.mjs` | `src/rules/rules.js` API from docs/ARCHITECTURE.md: Table 1, Table 14, `stats`, `derived`, `skills`, dead ends (`heldOutside`, `clash`, `deadEnd`, `stageWarning`), `attackLine`, `problems`, `UNTRAINED_NOTE`, DCC5 `encode`/`decode` |
| `unit/play.test.mjs` | `src/rules/play.js` (DCCPlay) API from docs/ARCHITECTURE-TRACKER.md: dice and typed dice, difficulty, degrees (natural 20/1), checks (modifier, standing, untrained), damage (Table 14, natural 20 doubles only the base die, Amazing + Floor, untrained 1 + STR, no stat for Handgun), `applyDamage` (B3-AC2 examples, resist/vuln/immune, DR), `evadeDamage` before DR, Dying, heal, rests (mana caps, injuries cleared), `spendMana`, `fromCode` vs the golden crawlers, `derive` bands and enhanced stats, DCT1 export/import (hostile and oversized input), `upgrade`, `sameCrawler`, immutability. Dice are a sequence-based fake rng or typed values |
| `unit/content.c1.test.mjs` | C1-AC2: `DCCPlay` exports no potion table and no drink function (every exported key checked by name); `heal` and `restoreMana` keep their caps (10 slots, 0..max mana, 1 slot ends Dying) |
| `unit/check-content.test.mjs` | C2-AC1 to AC9: runs `node scripts/check-content.mjs` as a child process against the fixture denylists and trees in `content/fixtures/` (output format, exit codes 0/1/2, case, whole words, spaces vs tabs/hyphens, line by line, `allow`, `only`, `exclude`, missing paths, binary and other extensions, `--denylist`/`--root`, direct files); then the real check on the repository (AC8) and the shape of `content/denylist.json` (AC9). `DCC_CONTENT_SCRIPT` points it at another implementation |
| `content/fixtures/` | Fixture denylists and file trees for the content check. Invented terms only (Zorbulon, Quaxle Tonic, Glimmerwick, and the spec's generic "rat"); the real denylist excludes this folder |
| `e2e/tracker/test_tracker.py` | The built tracker in headless Chromium at 1200×900 and 390×800, through the `data-testid`s in docs/TRACKER-UI.md and `window.__dccTracker` (`setRng` makes dice deterministic): B1–B20 and C1 by AC id, N1 (light/dark screenshots in `reports/tracker-shots/`), N2 (44 px targets, labels, focus), N4 hostile input, N5/B11 reload and blocked storage, N6 (< 200 ms), N8 console errors |
| `e2e/builder/test_builder.py` | The built page in headless Chromium at 1200×900 and 390×800: the 5 golden crawlers end to end (preview, text sheet, party code, PDF), dead-end and back-edit scenarios, animal combat, roll button, party and rules tabs, PDF without a downloads API, hostile names, a seeded random sweep, console errors |
| `golden/builder_golden.json` | The 5 golden crawlers (v1 draft shape) with hand-computed expected values from docs/RULES.md, plus open questions |
| `support/common.py` | Offline Playwright setup: fonts, PDF libraries, downloads stub (`window.__saved`) |
| `support/v1_rules_shim.cjs` | Test-only: exposes the v1 page's rules code under the DCCRules names, to compare v1 with the spec |

## Options

- E2E: `DCC_SEED` (default 20261208, printed at the start) and `DCC_SWEEP_N` (builds per path/species combo and viewport, default 15).
- Unit tests against v1: `DCC_RULES_PATH=tests/support/v1_rules_shim.cjs node --test tests/unit/*.test.mjs`.
- E2E against v1: `python3 tests/e2e/builder/test_builder.py prior-art/builder-v1-published.html`.

## Output

- `reports/test_tracker.json`: same shape; every tracker check id ends with `@1200` or `@390`. Exits 1 if anything failed.
- Unit tests against another play module: `DCC_PLAY_PATH=path/to/play.js node --test tests/unit/play.test.mjs`.

- `reports/test_builder.json`: `{"suite", "passed": [...], "failed": [{"id", "detail"}]}`; the script exits 1 if anything failed.
- `reports/pdf/`: every downloaded PDF, a PNG per page for human review, and `*-source.json` (what each PDF page held, read from its HTML just before it was drawn).

## Notes for reviewers

- PDF values are read from the page's own HTML at the moment `html2canvas` draws it (the PDF itself is an image). Page counts and sizes come from the PDF file (pypdf).
- "Cut off" (A6-AC2) means a text cell whose content is wider or taller than its box, or any element outside the page box.
- The tracker half of A8-AC2 is a TODO until workstream B exists.
