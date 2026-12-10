# Verify: Phase 0 (secure the source and CI)

Verifier report, 10 Dec 2026 (UTC 20:15 to 20:40). No code, tests, docs or config changed; git used read-only. Local runs in fresh clones under `/tmp`, never in `/home/claude/dcc`, `/home/claude/dcc-demo` or the working tree of `/home/claude/dcc-cleanup`.

## What was verified

| Clone | Commit | Used for |
|---|---|---|
| `/tmp/verify` (from `/home/claude/dcc-cleanup`, branch `content/cleanup`) | `01c88de` (merge of `ci/pipeline` 84eafb0) | Full local run A1 to A5 |
| `/tmp/verify2` (copy of the above) | `01c88de` + planted changes | Gate checks A6 (thrown away) |
| `/tmp/verify3` (from GitHub) | `2575b7e` | Re-run of A1 to A3 and A6c on PR #4's new head |

**PR #4's head moved during verification.** At 20:29:57 UTC `content/cleanup` was pushed from `01c88de` to `2575b7e` (merge of `ci/pipeline` ac74ee9, plus `6f450ed`/`1dc3e3a`: C2-AC6 content-check change and its tests, two docs commits, two review reports). I re-ran lint, unit, build and the dist content check on `2575b7e`. `node build.mjs` there produces byte-identical pages to `01c88de` (sha256 builder `319b781e…`, tracker `8b996a89…`), so the local browser results below apply to both commits. Also at the time of checking, `/home/claude/dcc-cleanup` had an uncommitted change to `tests/unit/check-content.test.mjs` in its working tree; I did not touch it.

Tool versions: Node 22.23.5, Python 3.13.18, `pip install -r requirements-dev.txt` (playwright 1.63.0, ruff 0.16.9, pip-audit 2.10.0, pypdf 6.21.4; ruff was 0.17.7 before the install). `npm ci` at root and in `vendor/`: both "found 0 vulnerabilities".

## A. Local runs in the fresh clone

| # | Item | Result | Evidence |
|---|---|---|---|
| A1 | `npm run lint` | **PASS** | Exit 0. ESLint clean; Prettier "All matched files use Prettier code style!"; ruff "All checks passed!"; content check "0 match(es) in 0 file(s), 31 file(s) scanned" (dist missing before build, reported as skipped). Same on `2575b7e`. |
| A2 | `npm run test:unit` | **PASS** | Exit 0 in 13 s. `01c88de`: 283 tests, 283 pass, 0 fail, 0 skipped (run once per module). `2575b7e`: 292 / 292 / 0. Coverage: **rules.js 99.82 % lines, 97.48 % branches** (uncovered line 209); **play.js 100.00 % lines, 98.53 % branches**. Both above 95/95. |
| A3 | `node build.mjs` then `node scripts/check-content.mjs dist` | **PASS** | Build exit 0: dist/builder.html 114 859 B, dist/tracker.html 197 375 B. Content check: "0 match(es) in 0 file(s), 2 file(s) scanned", exit 0. Same on `2575b7e`. |
| A4a | `python3 tests/e2e/builder/test_builder.py dist/builder.html` | **PASS** | Exit 0. "PASS 833 FAIL 0 (281s) seed 20261208". **axe ran and passed**: 30 axe PASS lines (light and dark, at 1200 and 390 px; "no serious or critical violations"). **Glyph contrast ran and passed**: 4 checks, "rank dots (light/dark) are at least 4.5:1" at 1200 and 390. N8 zero page or console errors. |
| A4b | `python3 tests/e2e/tracker/test_tracker.py dist/tracker.html` | **PASS** | Exit 0. "712 passed, 0 failed". **axe ran and passed**: 17 PASS lines (availability plus 8 screens x light/dark: party, status, roll, roll-result, log, edit, damage sheet, heal sheet), **all at 390 px only**. No glyph-contrast check exists in the tracker suite (it is a builder rank-dot check). N8 zero console errors. |
| A5 | Audits | **PASS** | `vendor/ npm audit --audit-level=moderate`: "found 0 vulnerabilities", exit 0. Root: "found 0 vulnerabilities", exit 0. `pip-audit -r requirements-dev.txt`: "No known vulnerabilities found", exit 0. |
| A6a | A failing unit test fails `npm run test:unit` | **PASS** | Added `tests/unit/zz-verify-fail.test.mjs` asserting 1 === 2. Exit 1; "tests 284, pass 283, fail 1", "✖ verifier: deliberately failing test". |
| A6b | Untested code in play.js below 95 % fails it | **PASS** | (i) 46 lines of an exported, never-called function: `test:unit:play` and `test:unit` exit 1, "Error: 92.76% line coverage does not meet threshold of 95%" (all 283 tests passed). (ii) Branch-only drop (a load-time IIFE with 20 untaken `if`s, lines 100 %): exit 1, "Error: 94.56% branch coverage does not meet threshold of 95%". |
| A6c | A denied name in `src/` fails `npm run lint` | **PASS** | `// verifier plant: Healing Potion` in play.js: lint exit 1, `src/rules/play.js:550:20: "Healing Potion" (item)` and `"potion"`. camelCase `<!-- healingPotion -->` in src/tracker/index.html (passes ESLint and Prettier): lint exit 1, `"Healing Potion" (item)` at 1344:6. `var manaPotion` (content check alone): exit 1, `"Mana Potion" (item)`. `HealPetPotion and PRINCESS_DONUT` in builder: 4 matches incl. `"Heal Pet Potion"` and `"Princess Donut" (character)`. Re-run on `2575b7e` with `healingPotion and Mana Potion`: exit 1, 4 matches. |

Note on A6c: a `var manaPotion = 1;` plant in play.js also trips ESLint (unused variable) first, so for that case I ran the content check alone to show it catches the name itself.

## B. GitHub (GET only)

`gh auth status` reports the GH_TOKEN as invalid, but `gh api` GETs work (rate limit 15 000/h, so requests are authenticated).

### 7. PR check runs

**PR #1** `ci/pipeline` head `ac74ee9` (polled until done, 20:22 to 20:30 UTC). All 11 `success`:

```
1 Lint, format and content            20:22:10 → 20:22:43
2 Unit tests and coverage             20:22:45 → 20:22:59
3 Build                               20:23:01 → 20:23:21
5 Browser and accessibility (tracker) 20:23:23 → 20:25:25
5 Browser and accessibility (builder) 20:23:23 → 20:28:46
6 CodeQL (actions|python|javascript-typescript), 6 Dependency audit   20:28:48 → 20:29:53
CodeQL (code scanning result)         20:29:23 → 20:29:30
CI passed                             20:29:55 → 20:29:59
```

**PR #4** `content/cleanup`:
- head `01c88de` (the commit verified locally): all 11 `success`, same order.
- new head `2575b7e` (polled until done, 20:30 to 20:38): all 11 `success`, same order. CI logs for this run: builder "PASS 833 FAIL 0", 30 axe and 4 glyph-contrast PASS lines; tracker "712 passed, 0 failed", 17 axe PASS lines; unit "pass 292, fail 0", rules.js 99.82/97.48, play.js 100.00/98.53.

Result: **PASS**.

### 8. Demo PRs #2 and #3

| PR | Head | Check runs | mergeable_state |
|---|---|---|---|
| #2 `demo/failing-unit-test` | `adbccdc` | `1 Lint` success; **`2 Unit tests and coverage` failure**; `3 Build`, `5 Browser…`, `6 CodeQL…`, `6 Dependency audit` skipped; **`CI passed` failure** | **`unstable`** |
| #3 `demo/coverage-drop` | `dd48864` | `1 Lint` success; **`2 Unit tests and coverage` failure**; rest skipped; **`CI passed` failure** | **`unstable`** |

Job logs confirm the reasons: #2 "not ok 1 - DEMO B3-AC2 deliberately wrong … (tests/unit/demo-failing.test.mjs)", "# fail 1"; #3 "Error: 89.38% line coverage does not meet threshold of 95%". The state is `unstable`, **not `blocked`**: no ruleset is applied, so GitHub would still let these be merged. Both are drafts. Skipped matrix jobs on these PRs report the literal names `5 Browser and accessibility (${{ matrix.page }})` and `6 CodeQL (${{ matrix.language }})`; once the ruleset requires the expanded names they will show as "expected", which also blocks.

At the end, PR #1 and PR #4 were `clean`.

### 9. Ruleset and security settings

- `gh api repos/joe-dalton-dev/dcc/rulesets` → `[]`. `rules/branches/main` → `[]`. `branches/main` → `protected: false`. **No ruleset, no branch protection.**
- Visibility: `public`.
- `security_and_analysis`: `secret_scanning` **disabled**, `secret_scanning_push_protection` **disabled**, `secret_scanning_non_provider_patterns` disabled, `secret_scanning_validity_checks` disabled, `dependabot_security_updates` disabled (the last is intended to stay off, per `.github/settings/README.md`).
- Prepared, not applied: `.github/settings/ruleset-main.json` ("Protect main": PR required, squash only, the 10 required checks incl. `CI passed`, CodeQL high-or-higher gate, no force push or deletion, no bypass). Renovate config is at the repo root `renovate.json` (monthly, no automerge, 3-day minimum age, security alerts at any time).
- Renovate: no Renovate PR, branch or Dependency Dashboard issue exists on the repo (only PRs #1 to #4, no issues), so there is no sign the app is installed. I cannot query app installation directly with GET as a user.

These are the GM's to switch on.

## C. Phase 0 checks from the plan

| Check | Result | Evidence |
|---|---|---|
| **P0-1** repository pushed; tags A-1.1-rc1 and B-1.0-rc1 at 76b92dd | **PASS** | `git ls-remote https://github.com/joe-dalton-dev/dcc`: `76b92dd3cd15…` for both `refs/tags/A-1.1-rc1` and `refs/tags/B-1.0-rc1`; branches main, ci/pipeline, content/cleanup, demo/* present. |
| **P0-2** CI runs unit tests and builder and tracker browser checks on every PR, all green | **PASS** | Workflow `on: pull_request` (any branch) and push to main. PR #1 (`ac74ee9`) and PR #4 (`01c88de` and `2575b7e`) all 11 checks success. Locally 283/292 unit, 833/0 builder, 712/0 tracker. |
| **P0-3** coverage measured in CI with thresholds; a failing-test PR or coverage-drop PR can't be merged | **FAIL (partly)** | Measured and enforced in CI: `2 Unit tests and coverage` runs `scripts/coverage.mjs` at 95/95 per module; demo PRs #2 and #3 go red with the right reasons, and `CI passed` fails. **But "can't be merged" is not in force**: both are `mergeable_state: unstable`, not `blocked`, because no ruleset is applied. Passes once the GM applies the ruleset (re-check that #2 and #3 then show `blocked`). |
| **P0-4** branch protection on main, secret scanning and Renovate on | **FAIL** | Rulesets `[]`, main `protected: false`; secret scanning and push protection `disabled`; no sign of Renovate installed. Config for all three is prepared in the repo. GM action. |
| **P0-5** game characters, items, monsters and potions removed from code, sample data and tests; potion buttons removed; health and mana by amount; tests create what they need | **PASS** | Content check over src, scripts, tests, dist: "0 match(es) in 0 file(s), 33 file(s) scanned" (135 denylist entries). `grep -rniE potion src scripts`: no matches; `dist/*.html`: 0 each. The 17 "potion" mentions under `tests/` are all negative assertions (e.g. "C1-AC1 no potion control anywhere on the page"). The excluded `tests/content/fixtures` also has 0 matches against the real denylist with the exclude removed (42 files). Browser: "C1-AC1 the heal sheet holds exactly the listed controls (heal, Cast Heal, restore mana, four rests) and no others", "C1-AC1 no potion control anywhere on the page", "B20-AC2 R-B16 restore 15 mana by amount gives 15", "C1-AC6 the Can't act card names no potion": all PASS at 1200 and 390. Unit C1-AC2: DCCPlay exports no key or table matching /potion\|drink/i. |

### Also confirmed

- **Pipeline order** (from `.github/workflows/ci.yml` `needs:` and the run timestamps): `1 Lint, format and content` → `2 Unit tests and coverage` (needs lint) → `3 Build` (needs unit; also runs the content check on dist) → `5 Browser and accessibility (builder, tracker)` (needs build; Playwright + axe-core on the built artifact) → `6 CodeQL (3 languages)` and `6 Dependency audit` (both need browser) → `CI passed` (`if: always()`, fails on any failure, cancellation or skip). Runs on every `pull_request`. **PASS.**
- **No game names in src/, scripts/, tests/ or dist/**: content check 0 matches over 33 files; case-insensitive `potion` grep in src and scripts: none. **PASS.**

## Notes and open points (facts, not fixes)

1. PR #4 head moved to `2575b7e` mid-verification; re-verified as above. If it moves again, this report covers `2575b7e`.
2. The tracker's axe scan runs at 390 px only; the builder's at 1200 and 390.
3. The `potion` / `potions` denylist entries are scoped (`only`) to src/, scripts/ and dist/, so tests may use the word; today that is only in negative assertions.
4. The public git history still holds the game's names: e.g. at the tagged commit `76b92dd`, `git grep -ci potion` finds 9 in src/rules/play.js, 8 in src/tracker/index.html, 6 in tests/e2e/tracker/test_tracker.py. Expected (tags are the accepted Stage 1), but worth knowing now the repo is public.
5. "Noggin Nocker" appears in the tracker and its tests; it is a skill name (`sk.n === 'Noggin Nocker'`), so it counts as a mechanic under the GM's ruling, and it is not on the denylist.
6. To close P0-3 and P0-4, the GM applies `.github/settings/README.md` steps 2 to 4; then re-check `rulesets`, `security_and_analysis`, and that PRs #2 and #3 report `blocked`.
