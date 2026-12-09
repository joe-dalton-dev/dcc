# Tests

Spec-first tests for the DCC Crawler Tools. Every check name starts with the AC id it covers (docs/SPEC.md).

## Run

```sh
node build.mjs && node --test tests/unit/*.test.mjs && python3 tests/e2e/builder/test_builder.py dist/builder.html
```

Node 22 note: `node --test tests/unit/` (a bare directory) is treated as a module path and fails; use the glob above
(or plain `node --test`, which finds `**/*.test.mjs`).

## What is here

| Path | What it checks |
|---|---|
| `unit/rules.builder.test.mjs` | `src/rules/rules.js` API from docs/ARCHITECTURE.md: Table 1, Table 14, `stats`, `derived`, `skills`, dead ends (`heldOutside`, `clash`, `deadEnd`, `stageWarning`), `attackLine`, `problems`, `UNTRAINED_NOTE`, DCC5 `encode`/`decode` |
| `e2e/builder/test_builder.py` | The built page in headless Chromium at 1200×900 and 390×800: the 5 golden crawlers end to end (preview, text sheet, party code, PDF), dead-end and back-edit scenarios, animal combat, roll button, party and rules tabs, PDF without a downloads API, hostile names, a seeded random sweep, console errors |
| `golden/builder_golden.json` | The 5 golden crawlers (v1 draft shape) with hand-computed expected values from docs/RULES.md, plus open questions |
| `support/common.py` | Offline Playwright setup: fonts, PDF libraries, downloads stub (`window.__saved`) |
| `support/v1_rules_shim.cjs` | Test-only: exposes the v1 page's rules code under the DCCRules names, to compare v1 with the spec |

## Options

- E2E: `DCC_SEED` (default 20261208, printed at the start) and `DCC_SWEEP_N` (builds per path/species combo and viewport, default 15).
- Unit tests against v1: `DCC_RULES_PATH=tests/support/v1_rules_shim.cjs node --test tests/unit/*.test.mjs`.
- E2E against v1: `python3 tests/e2e/builder/test_builder.py prior-art/builder-v1-published.html`.

## Output

- `reports/test_builder.json`: `{"suite", "passed": [...], "failed": [{"id", "detail"}]}`; the script exits 1 if anything failed.
- `reports/pdf/`: every downloaded PDF, a PNG per page for human review, and `*-source.json` (what each PDF page held, read from its HTML just before it was drawn).

## Notes for reviewers

- PDF values are read from the page's own HTML at the moment `html2canvas` draws it (the PDF itself is an image). Page counts and sizes come from the PDF file (pypdf).
- "Cut off" (A6-AC2) means a text cell whose content is wider or taller than its box, or any element outside the page box.
- The tracker half of A8-AC2 is a TODO until workstream B exists.
