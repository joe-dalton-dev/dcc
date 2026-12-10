# Review: Phase 0 CI (PR #1, branch `ci/pipeline`, head `5559dff`)

Reviewer role. I read `git diff main...ci/pipeline` against the plan's "Testing in the pipeline" section, the GM's Phase 0 decisions, `CLAUDE.md` and `docs/PROCESS.md`. I changed no code, tests or config. All experiments ran in temp copies under `/tmp`.

**Verdict:** no blockers. 2 major, 10 minor, 9 notes. The pipeline does what it claims in most respects. A failing PR can't be merged once the ruleset is applied. Fix the two majors before the GM signs off Phase 0.

## What I ran (evidence)

| Check | Result |
|---|---|
| `npm run lint` (ESLint, Prettier, ruff 0.16.9) | pass |
| `npm run test:unit` | 219/219 pass, 1.4 s. rules.js 99.82% lines / 97.48% branches; play.js 97.91% / 98.53% |
| `node build.mjs` in a copy with no `node_modules` | builds both pages, so the build job needs no `npm ci` |
| Coverage gate, temp copy: 40 uncovered lines added to play.js | fails, 91.23% lines < 95%, exit 1 |
| Coverage gate, temp copy: 30 untaken branches added to play.js | fails, 92.67% branches < 95%, exit 1 |
| Coverage gate, temp copy: 60 uncovered lines added to rules.js | `test:unit` fails at the rules script, exit 1 |
| Coverage gate, temp copy: include path that matches no file | **passes, "100%", exit 0** (see M2) |
| Coverage gate, temp copy: uncalled one-line function | **passes**; line % doesn't move (see m2) |
| A6-AC5 test against the `e9d08c8` tree (jsPDF 2.5.1) | fails as intended; passes at head |
| `npm audit --audit-level=moderate`, root and vendor | 0 vulnerabilities, exit 0 |
| `npm audit` on main's vendor lockfile | 1 critical and 1 high (jspdf ≤4.2.0 via dompurify), exit 1, so the audit really fails |
| `pip-audit -r requirements-dev.txt` | none found, exit 0. A known-vulnerable pin (`requests==2.19.0`) gives exit 1 |
| YAML parse, `actionlint` | clean |
| `zizmor --offline` (auditor persona) | only low-confidence template-injection hints (n1) and one "undocumented permission" hint |
| Action SHAs vs tags (`git ls-remote`) | all 6 match their commented tags |
| `ruleset-main.json` vs GitHub REST OpenAPI (`@octokit/openapi` 24.0.0, POST `/repos/{o}/{r}/rulesets` body schema) | 0 schema errors |
| README API endpoints (PATCH repo `security_and_analysis`, PUT `vulnerability-alerts`, PUT `private-vulnerability-reporting`, POST `rulesets`) | all exist in the OpenAPI description |
| Check runs on `5559dff` (REST, read-only) | the 10 names match the ruleset contexts exactly, all with app id 15368 (GitHub Actions) |
| CodeQL JS job log | SARIF written to `sarif/javascript.sarif`; the gate printed "0 finding(s)"; both page templates were extracted |
| CodeQL gate script, synthetic SARIF | fail-closed on errors, suppressed results and a missing `sarif/` directory. Edge cases in m1 |
| `renovate-config-validator --strict --no-global` | valid |
| Browser suites | not run (CI ran them: builder 5m31s, tracker 2m45s, both green) |

---

## Blockers

None.

## Major

### M1. The builder gets no accessibility scan, but its check is named "Browser and accessibility (builder)"

- **Where:** `.github/workflows/ci.yml:83`, `tests/e2e/builder/test_builder.py` (whole file); compare `tests/e2e/tracker/test_tracker.py:1637-1669` and `docs/SPEC.md:423`.
- **What's wrong:** plan step 5 asks for "browser checks and accessibility scans (Playwright) against the built sites". Only the tracker suite runs axe-core (`t_r2_axe`). The builder suite has no axe call, no focus check and no labelling check. Its only N2 check is the 44 px tap-target size (`test_builder.py:989-1061`). SPEC N2 says "every control labelled; no colour-only meaning | axe-core + keyboard run". The PR says step 5 covers both pages, and the required check name says so too.
- **Why it matters:** the builder is the public demo's front page. A required check named for accessibility passes without scanning it, and that is the kind of false assurance the ruleset is meant to stop.
- **Fix:** have the test writer add an axe-core scan to the builder suite, mirroring `t_r2_axe`: each intake step, Finish, Party, light and dark, 390 px and desktop, failing on serious or critical. Until then, say in the PR that builder accessibility scanning is missing and track it as an open item.

### M2. The coverage gate fails open when the included file isn't found

- **Where:** `package.json:14-15` (`--test-coverage-include=src/rules/rules.js`, `…/play.js`).
- **What's wrong:** if the include path matches nothing, Node reports `all files | 100.00 | 100.00 | 100.00` and exits 0. I reproduced this with `--test-coverage-include=src/rules/nosuchfile.js` and the 95/95 thresholds: 219 pass, exit 0.
- **Why it matters:** Phase 2 restructures the code ("page code moves out of inline `<script>` into files"; Workers need a module layout). Moving or renaming `src/rules/*.js` without editing `package.json` would silently switch off the 95% requirement. CI would stay green and no threshold would visibly be "lowered".
- **Fix:** make the gate fail when its file is missing or absent from the report. For example, prefix each script with `test -f src/rules/rules.js &&`. Better, add a small `scripts/coverage.mjs` that holds the per-file thresholds, asserts each listed file appears in the lcov or JSON report, and fails otherwise. That also fixes n9.

## Minor

### m1. The CodeQL "Fail on findings" step resolves rule levels from `driver.rules` only

- **Where:** `.github/workflows/ci.yml:156-175`, especially line 164.
- **What's wrong:** the step can't pass while a result has an explicit or resolved `error` or `warning` level, and it is fail-closed when `sarif/` is missing. But:
  - **Level resolution:** CodeQL results usually carry no `level`. The step looks the rule up in `run.tool.driver.rules` only. CodeQL can put rule metadata in `run.tool.extensions[n].rules` (resolved through `result.rule.toolComponent.index`). When it does, every result falls back to `"warning"`, including note-level "recommendation" queries.
  - **Notes with a security severity:** when the rule is in `driver.rules` with a `note` default, the result is ignored even if it has a `security-severity`. A synthetic SARIF with `note` + `security-severity: 5.0` passed (exit 0). So the policy depends on where the CLI happens to put metadata.
  - **Empty directory:** an empty `sarif/` directory passes ("0 findings").
  - **Suppressions:** inline-suppressed results still fail. With no bypass actors (ruleset), a CodeQL false positive can only be cleared by a code change or a query filter in `ci.yml`.
- **Why it matters:** the gate's real policy is undefined, which makes it hard to reason about. One edge (an empty directory) passes silently.
- **Fix:**
  - Resolve rules through `toolComponent` (driver or extensions).
  - Fail on any result with a `security-severity` regardless of level, plus error/warning results otherwise.
  - Require `sarif/${{ matrix.language }}.sarif` to exist and parse.
  - Document how to handle a false positive: a `query-filters` entry in the init `config`, with a PR line saying why.

### m2. There's no functions threshold, so an uncalled one-line function is invisible

- **Where:** `package.json:14-15`.
- **What's wrong:** I added a one-line uncalled function with ten ternaries to play.js. Lines stayed at 97.91% and branches at 98.53%, so the gate passed. Only funcs% moved (97.59 → 96.43).
- **Why it matters:** dead or untested logic written on one line (common in this codebase's dense style) doesn't count against the gate.
- **Fix:** add `--test-coverage-functions=95` to both scripts. Today they'd pass: rules.js is at 100%, play.js at 97.59%.

### m3. `cancel-in-progress: true` also cancels runs on `main`

- **Where:** `.github/workflows/ci.yml:17-19`.
- **What's wrong:** for pushes, the group is `ci-refs/heads/main`. Two quick merges cancel the first commit's run, so that commit never gets CodeQL or audit results.
- **Why it matters:** code scanning compares PR results with the default branch's analyses, and Phase 1 deploys will hang off `main` runs. A cancelled main run is also a red X on `main`.
- **Fix:** `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`.

### m4. Python and npm installs aren't hash-locked, and install scripts run

- **Where:** `requirements-dev.txt:1-4`, `ci.yml:42,111,112,200`, `ci.yml:41,58,109` (`npm ci`).
- **What's wrong:**
  - Only the top-level Python packages are pinned. Transitive packages (playwright's `greenlet`, `pyee`, …) and all of pip-audit's dependencies resolve fresh on each run, with no `--require-hashes`.
  - `pip install pip-audit==2.10.0` sits inside a `run:` block, so Renovate won't track it.
  - `npm ci` runs dependency lifecycle scripts (for example, core-js's postinstall in vendor).
- **Why it matters:** the plan pins Actions to hashes for supply-chain reasons. The tools those jobs install are the larger, softer surface.
- **Fix:**
  - Generate a hash-locked `requirements-dev.txt` (`pip-compile --generate-hashes` or `uv pip compile --generate-hashes`) and install with `--require-hashes`.
  - Move pip-audit into a `requirements-ci.txt` that Renovate can see.
  - Use `npm ci --ignore-scripts` (nothing here needs install scripts).

### m5. `.prettierignore` ignores all of `tests/`, including the three new test files

- **Where:** `.prettierignore:13-18`.
- **What's wrong:** the reason given is "accepted stage 1 code, its tests and its docs, kept byte-for-byte". But `tests/unit/play.coverage.test.mjs`, `rules.coverage.test.mjs` and `vendor-versions.test.mjs` are new in this PR and still unformatted-checked. Prettier actually checks 8 files: the three `.github` files, `.prettierrc.json`, `CLAUDE.md`, `eslint.config.mjs`, `package.json` and `renovate.json`. The PR body says Prettier "checks new and infrastructure files".
- **Fix:** list the accepted files by name (`tests/e2e/**`, `tests/support/**`, `tests/unit/play.test.mjs`, `tests/unit/rules.builder.test.mjs`, the page templates, `docs/*.md`) instead of whole directories, so new files are checked. Or correct the PR text.

### m6. The ESLint `args: 'none'` exception has no stated reason

- **Where:** `eslint.config.mjs:18`.
- **What's wrong:** the comment explains `caughtErrors: 'none'` and `allowEmptyCatch`, but not `args: 'none'`. That setting hides 4 unused parameters in `src/tracker/index.html` (lines 386, 464, 628, 845; for example `spendPip(r, note)` never uses `note`). The PR says "each exception has its reason".
- **Why it matters:** the four cases look benign. But an unused parameter is sometimes a missed feature, and the exception covers all future code too.
- **Fix:** use `args: 'after-used', argsIgnorePattern: '^_'` and rename the four parameters in Phase 2, or add the reason to the comment. The other two exceptions (`no-useless-assignment`: 7 hits, all the stated style; `preserve-caught-error`: 2 hits in play.js) match their comments and hide nothing I'd want to fail.

### m7. CLAUDE.md doesn't quite match the pipeline and repo

- **Where:** `CLAUDE.md:93,98,108,113-121`; `requirements-dev.txt:1`.
- **What's wrong:**
  - **Step numbering:** the CI list numbers the steps 1-5, while the job and check names use the plan's numbers (1, 2, 3, 5, 6). An agent reading "step 4" gets the wrong job.
  - **Content check:** "1. lint and content check". There is no content check yet; it arrives in the next PR. CLAUDE.md doesn't say so.
  - **`scripts/test.sh`:** "bash scripts/test.sh # everything, as in CI". It runs no lint, no coverage thresholds, no audit and no CodeQL.
  - **Reports:** "reports/ … verify and review reports are committed", but `.gitignore:3` ignores `reports/` wholesale, so each one needs `git add -f`.
  - **Header scan:** the deferred response-header scan (Phase 1) isn't mentioned.
  - **`requirements-dev.txt:1`:** says "CI steps 1 and 4"; the browser step is 5.
  - **Plan test rules:** the "unit tests under a minute with no network" rule isn't carried into CLAUDE.md.
- **Fix:**
  - Use the plan's step numbers.
  - Mark the denylist and header scan as "arrives in …".
  - Reword the `test.sh` line ("build, unit and browser suites; CI also runs lint, coverage and security").
  - Change `.gitignore` to `reports/*` plus `!reports/verify-*.md` and `!reports/review-*.md`.
  - Add the missing test rule.

### m8. docs/ARCHITECTURE.md still says jsPDF 2.5.1

- **Where:** `docs/ARCHITECTURE.md:24` and `:32`.
- **What's wrong:** both lines still give 2.5.1. The spec (A6-AC5) and code now say 4.2.1.
- **Fix:** update both lines to 4.2.1 and point to A6-AC5.

### m9. CI can't catch a wrong or missing cdnjs URL

- **Where:** `src/builder/index.html:492`, `tests/support/common.py:20-24`.
- **What's wrong:**
  - The browser tests route every `cdnjs.cloudflare.com` request to `vendor/…/jspdf.umd.min.js` regardless of the URL's path. `vendor-versions.test.mjs` checks only the version segment.
  - If cdnjs doesn't serve `/ajax/libs/jspdf/4.2.1/jspdf.umd.min.js` (wrong file name, or a version not mirrored), CI stays green and PDF download breaks in production.
  - I couldn't check cdnjs from this sandbox (host blocked).
  - The scripts also load with no `integrity` attribute.
- **Fix:**
  - The GM or the lead should open the URL once before release.
  - Add SRI hashes, computed from the vendor files, which are the same bytes if cdnjs mirrors npm, and have the vendor-versions test assert that the hash matches the vendor file. Or self-host the libraries in Phase 2 when the CSP arrives.

### m10. The ruleset allows merge and rebase merges, but this branch's intermediate commits fail lint

- **Where:** `.github/settings/ruleset-main.json:18`.
- **What's wrong:** `ac3f195` and `e9d08c8` fail ESLint (`signed` unused) and ruff (2 unused imports); only `5559dff` fixes them. Rebase or merge-commit merging puts red commits on `main`. Required checks only test the PR head.
- **Why it matters:** `git bisect` lands on commits that fail CI, and "main is always green" stops being true commit by commit.
- **Fix:** squash-merge this PR. Consider `"allowed_merge_methods": ["squash"]` in the ruleset.

## Notes

- **n1. Template-injection-shaped expressions** (`ci.yml:114`, `:213-214`). `${{ matrix.page }}` comes from a static list. `toJSON(needs)` and `needs.*.result` contain only fixed result enums, because no job declares outputs. Neither is exploitable; zizmor rates them low confidence, and CodeQL `actions` reported 0. For hygiene and to keep future scanners quiet, pass them through `env:` (`PAGE: ${{ matrix.page }}` then `"$PAGE"`).
- **n2. The dependency audit ignores low-severity advisories** (`ci.yml:194,196`, `--audit-level=moderate`). That's a reasonable policy, but the PR says the audit "fails on findings". State the threshold in the PR or CLAUDE.md, or the GM may prefer `low`.
- **n3. The tracker's axe scan fails only on serious or critical violations.** Moderate issues pass. That's fine as a policy; record it next to N2.
- **n4. No automated guard enforces "no skip, no lowered threshold without a PR line".**
  - `node --test` exits 0 with skipped or todo tests.
  - A PR can edit `ci.yml` or `package.json` thresholds, and its own `pull_request` run uses the edited workflow.
  - Suggestion: a step-1 check that fails if the unit run reports `skipped > 0` or `todo > 0`, or if `package.json` thresholds, `ci.yml` or `ruleset-main.json` differ from `main`, unless the PR body has a `Weakening:` line.
- **n5. GitHub settings worth adding to `.github/settings/README.md` §1:**
  - **Require actions to be pinned to a full-length commit SHA:** enforces the plan point instead of relying on review and Renovate.
  - **Allow selected actions:** GitHub-owned only.
  - **Allow auto-merge:** off, in Settings → General. Renovate's `automerge: false` already holds, but this closes the manual path to "dependency updates never merged automatically".
- **n6. Fork PRs: CodeQL's `security-events: write` becomes read-only.** I haven't verified how the SARIF upload behaves for a fork PR on this repo. Check it on the first external PR. The required-check names would then show whether the job still reports.
- **n7. Tests.**
  - **No weakening:** no test was deleted, skipped or weakened. `play.test.mjs`, `rules.builder.test.mjs` and `tests/golden/` are unchanged.
  - **Browser test changes:** besides the path handling and the two added assertions (B3-AC3 at `test_tracker.py:465`, B10-AC1 at `:1068-1072`), the browser-test changes remove two unused imports: `time` in `test_tracker.py` and `base64` in `common.py`. Both are lint fixes, but the PR body's "Test writer" section doesn't list them.
  - **New unit tests:** no conditional asserts, no `.skip` or `.todo`, and the default-rng tests stub `Math.random`.
- **n8. `required_approving_review_count: 0`** fits a single maintainer. It does mean anything holding the GM's credentials can merge a green PR. "Stop and ask before merging to main" stays a process rule only. That's acceptable; just be aware of it.
- **n9. Per-file coverage runs the whole unit suite once per module.** That's fine now at 1.4 s each, but every new module (authorisation, validation, party state, links/tokens, database) needs another script. The coverage script suggested in M2 scales better.

## Checked and fine

- **Workflow order:** `needs:` gives lint → unit → build → browser (both legs, `fail-fast: false`) → {codeql ×3, audit}, so a failure stops every later step.
- **`CI passed`:** runs with `if: always()` and fails on any `failure`, `cancelled` or `skipped` among its needs. Skipped required checks would otherwise count as passing, and this aggregator plus the failing job's own required check closes that hole.
- **Check names:** contexts in `ruleset-main.json` match the actual check runs on `5559dff` exactly, matrix suffixes included, all pinned to integration 15368.
- **Ruleset:** valid against the API schema. It has no bypass actors. The recovery path is real: repo admins can always set a ruleset to Disabled, as the README says. There's no lockout risk.
- **Workflow security:**
  - Uses `pull_request`, not `pull_request_target`.
  - The top-level token is `contents: read`; only the CodeQL job adds `security-events: write`.
  - Every checkout sets `persist-credentials: false`.
  - The workflow uses no secrets.
  - Caches are only setup-node npm caches, which are ref-scoped, so PR caches can't poison `main`'s.
  - Every action is pinned to a SHA that matches its tag.
- **Dependency audit:** genuinely fails on advisories (shown against main's vendor lockfile and a known-vulnerable pip pin). It audits from the lockfile without installing.
- **jsPDF upgrade:**
  - The page URL (4.2.1) matches `vendor/package-lock.json` (4.2.1), enforced by `vendor-versions.test.mjs`, which fails on the pre-fix tree.
  - The builder's jsPDF use (`window.jspdf.jsPDF`, `addPage([w,h])`, `addImage(dataURL,'JPEG',…)`, `output('arraybuffer')`) is all present in the 4.2.1 UMD bundle, and the builder suite passed in CI with it.
  - Nothing else in `src/` or `tests/` references 2.x; only `prior-art/` and `docs/ARCHITECTURE.md` (m8).
- **Other files:** `renovate.json` validates (no automerge, security PRs at any time, Actions digests pinned). `.github/settings/README.md` API commands are correct.
- **Test-first:** the A6-AC5 spec and tests (`e9d08c8`) come before the fix (`5559dff`), and the test fails without the fix. All commits are authored "Claude (lead)", so the test-writer/builder separation is stated in the PR body but not visible in git metadata.

## Reviewer conduct

While setting up the coverage experiment, a failed `cd` (rsync was missing) made my edit script run once in `/home/claude/dcc`. It inserted a dummy function into `src/rules/play.js`. I removed exactly that insertion straight away. `git hash-object src/rules/play.js` equals `HEAD:src/rules/play.js` (`c77b5e5…`), and `git status --porcelain` is empty. Only the file's modification time changed. All later experiments ran in `/tmp` copies with a path guard.

---

## Re-review (37f25b8)

New commits: `54ca269` (tests for M1/M2 and Prettier reformatting of the new unit tests), `1d4df0d` (configuration fixes) and `37f25b8` (`scripts/coverage.mjs`, builder accessibility fixes).

**Method.** Both trees (`5559dff` and `37f25b8`) were exported with `git archive` into `/tmp/rr37/{old,new}`, with `node_modules` copied rather than linked. In `/home/claude/dcc` I ran only read-only git and `gh api` GETs. `git status --porcelain` there stayed empty throughout.

**Verdict.**
- No blockers.
- M2 is only partly fixed: the gate still passes at 100% in two cases (R1, major).
- Two new minors: R2 (red rank dots on dark panels, missed by the axe filter) and R3 (CodeQL suppressions are self-service).
- One new note: R4 (`1d4df0d` alone fails unit; fine under squash).
- Everything else the lead said was fixed is fixed, or partly fixed where noted.

### Evidence

| Check (in /tmp copy of 37f25b8) | Result |
|---|---|
| `npm run lint` | pass |
| `npm run test:unit` | 229/229 pass in each of the two gate runs (5.4 s total); rules.js 99.82/97.48, play.js 97.91/98.53, unchanged |
| prettier(old test file) vs new test file, for `play.coverage`, `rules.coverage` and `vendor-versions` tests | identical: the 619- and 214-line diffs are formatting only, with no assertion changed |
| 40 uncovered lines added to play.js, via `npm run test:unit:play` | exit 1, 91.23% < 95% |
| play.js moved away | exit 2, `coverage gate: src/rules/play.js not found` |
| `coverage.mjs --file <existing file no test loads>` | **exit 0, "100%"** (R1) |
| `coverage.mjs --file ./tests/coverage/fixtures/lines.mjs` (40% covered) | **exit 0, "100%"**; the same file without `./` gives exit 1 (R1) |
| Same file as an absolute path | exit 1 (correct) |
| A test with `{skip: true}` | exit 0 (n4, unchanged) |
| CodeQL gate, synthetic SARIF | Behaves as its comment says: note level → 0; note + security-severity 5.0 → 1 (rule in `driver` or in `extensions`); error → 1; empty, missing or unreadable `sarif/` → 1. In-source suppression → 0. `underReview` suppression → 0 (R3) |
| `ruleset-main.json` vs GitHub REST schema | 0 errors; `allowed_merge_methods: ["squash"]` |
| actionlint; zizmor (auditor persona) | clean; zizmor still flags `toJSON(needs)` in `CI passed` (low confidence) |
| Contrast ratios (WCAG formula) and an axe-core 4.14.1 probe in Chromium | see "Colour change" below |
| CI on `37f25b8` (REST, read-only) | all 11 checks green. Builder log: 30 `N2 axe` checks pass (7 screens × light/dark × 1200/390, plus the availability check). CodeQL JS: "0 finding(s) counted, in 1 SARIF file(s)" |

### Status of each earlier finding

| Finding | Status | Evidence |
|---|---|---|
| **M1** builder accessibility scan | **Resolved** (residuals in R2 and below) | `run_axe` in `test_builder.py:1065-1133` scans start, questions, life path, combat, preview, party and GM-rules screens, light and dark, at 1200 and 390, failing on serious or critical, as the tracker's scan does. The scan was committed before the fixes (`54ca269` then `37f25b8`). All 9 `.scroll` regions now have `tabindex="0" role="region" aria-label`, and the global `:focus-visible` gold outline covers them. CI green. **Residual (minor):** unscanned screens are the stats step (`.big` order rows), the real-life-measures path, the animal path, and warning states (`.pip.bad` after a back-edit, the restart confirm). Results axe marks `incomplete` are dropped, which is how R2 slipped through. |
| **M2** coverage gate fails open | **Partly** | A missing file now exits 2 (verified), and `coverage-gate.test.mjs` covers the contract. But the gate still passes at 100% when the file exists and isn't loaded, or is spelled `./…` (R1). |
| m1 CodeQL gate levels | **Resolved** | Rules come from `driver` and `extensions`. Security-severity ≥ 4 counts at any level. No SARIF or an unreadable SARIF fails. See R3 for suppressions. |
| m2 functions threshold | **Open, by decision** | The lead: the plan sets lines and branches only. Accepted. The blind spot (an uncalled one-line function) remains. |
| m3 main runs cancelled | **Resolved** | `group: ci-${{ github.event.pull_request.number \|\| github.sha }}`, `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` (`ci.yml:17-21`). |
| m4 supply chain | **Partly** | All `npm ci` calls have `--ignore-scripts`, and vendor still works, since the browser jobs are green. `pip-audit==2.10.0` moved into `requirements-dev.txt`, where Renovate can see it. Hash-locking is deferred by decision. |
| m5 Prettier ignore | **Resolved** | `.prettierignore` names the accepted test files individually. New test files are checked and pass. |
| m6 `args: 'none'` | **Resolved** | Its reason is now stated (`eslint.config.mjs:18`). |
| m7 CLAUDE.md accuracy | **Partly** | Fixed: step numbers, the denylist pending, the header scan in Phase 1, the `test.sh` description, reports and `git add -f`, the `CI passed` explanation, the requirements comment. Still missing: the plan rule "unit tests run in under a minute with no network" (`grep minute CLAUDE.md` finds nothing). |
| m8 ARCHITECTURE jsPDF version | **Resolved** | `docs/ARCHITECTURE.md:24,32` say 4.2.1. |
| m9 cdnjs URL and SRI | **Open, by decision** | Phase 2 self-hosts the libraries. Accepted; keep it on the Phase 2 checklist. |
| m10 merge methods | **Resolved** | Squash only, and the README says why. See R4. |
| n1 template expressions | **Partly** | The browser step uses `env: PAGE`. The `CI passed` step (`ci.yml:228-229`) still inlines `toJSON(needs)` and `needs.*.result`. Harmless, since they're fixed enums. |
| n5 settings | **Partly** | "Require actions to be pinned to a full-length commit SHA" was added to the settings README. "Allow selected actions" and "Allow auto-merge: off" were not. |
| n2, n3, n4, n6, n7, n8, n9 | **Open, by decision** | Unchanged. |

### Colour change (builder)

- **Game-show red kept.** `--red #d4163c` still drives every band, background and border:
  - `.top`, `.stg`, `.bar i`, the `.pip.bad` border and its `!` badge;
  - `--deep` for the tabs.
- **New `--redtx`:** used only for red *text*. It is `light-dark(var(--red), #e9294f)`.
  - Light mode: identical to `--red` (5.28:1 on white).
  - Dark mode: the same hue (348.0° vs 348.1°) and saturation (0.81), slightly lighter (lightness 0.46 → 0.54). It reads as the same red.
- **Where it applies:** `.pip.bad` (background `--bg`), `.x` (party table, background `--bg`) and `.left.over`. `.left` is never rendered (dead CSS).
- **Margins are thin:**
  - `#e9294f` on `--bg #150b0f` is **4.504:1**, just over 4.5.
  - On `--pan #21141a` it is **4.14:1**, which fails (axe probe: "insufficient color contrast of 4.14").
  - So `--redtx` is safe only on `--bg` today; any later use on a panel fails.
- **Missed spot: R2 below.**
- **Other red text:** `.big` (stats-step array numbers, 28 px Bungee) stays `--red`. That's 3.66:1 on `--bg` and 3.37:1 on `--pan`. It counts as large text (3:1), so it passes, though the stats step isn't scanned.

### New findings

**R1 (major). The coverage gate still passes at 100% when the file isn't in the report**

- **Where:** `scripts/coverage.mjs:39,62`; `docs/ARCHITECTURE.md` "Coverage gate contract".
- **What's wrong:** the gate checks that `--file` exists, then passes the raw string as `--test-coverage-include`. Two cases still give "all files 100%", exit 0:
  - (a) **The file exists but no test loads it.** For example, Phase 2 moves `rules.js` and updates the tests' `require`, but leaves the old file for `build.mjs`.
  - (b) **A path spelling the include glob doesn't match.** `./src/rules/rules.js` exits 0 on a 40%-covered file; the same file without `./` exits 1.
- **Why it matters:** the contract says the gate "can never pass by accident". These are the same fail-open class as M2, reachable by a one-character edit to `package.json` or by an ordinary refactor. `coverage-gate.test.mjs` doesn't test either case.
- **Fix:**
  - Normalise the path: `path.relative(process.cwd(), path.resolve(file))`.
  - Fail unless the file appears in the coverage output. For example, add `--test-reporter=lcov --test-reporter-destination=<tmp>` alongside the default spec reporter and require an `SF:` line for the resolved path, or check for the file's row in the table.
  - Add both cases to `coverage-gate.test.mjs`, using `tests/coverage/fixtures/lines.mjs` with `full.fixture.mjs`, and `./`-prefixed paths. Both should exit 2.

**R2 (minor). Red rank dots on dark panels are under 4.5:1, and the scan can't see them**

- **Where:**
  - CSS: `src/builder/index.html:173`, `.dots{…color:var(--red)}`.
  - Markup: `sheetHTML`, line 276, `<span class="dots" aria-label="rank N">●●●</span>` inside `.sh` (background `--pan`).
- **What's wrong:** in dark mode the dots are `#d4163c` on `#21141a` = **3.37:1**. axe-core puts glyph-only text in `incomplete`, not `violations`. A Chromium probe with axe 4.14.1 confirmed it: the dots were "incomplete" while a word in the same colour was a violation. `AXE_RUN` keeps only violations, so neither the old scan nor the new one can flag it.
- **Why it matters:**
  - As a graphic (WCAG 1.4.11, 3:1) the dots pass. As text (1.4.3, 4.5:1) they fail.
  - `--redtx` wouldn't fix it either (4.14:1 on `--pan`).
  - It's the one red-on-dark spot the colour change missed.
- **Fix:**
  - Make the GM's call on 1.4.11 vs 1.4.3 explicit.
  - To meet 4.5:1 on both dark grounds while keeping the hue, set the dark value of `--redtx` to `#eb3d60` (hue 348°, lightness 0.58): 4.94:1 on `--bg` and 4.55:1 on `--pan`. Use it for `.dots` as well.
  - Have the scan report `incomplete` color-contrast results in `reports/axe-builder-*.json`, so they're at least visible.

**R3 (minor). CodeQL suppressions are self-service, and broader than the comment says**

- **Where:** `ci.yml` "Fail on findings", the line with `(r.suppressions || []).some((x) => x.status !== "rejected")`.
- **What's wrong:** the comment says only in-source `// codeql[...]` suppressions are honoured. The code skips any suppression whose status isn't `rejected`, including `external` and `underReview`. Any agent writing `src/` can silence a required security check with a comment. Only a human reading the diff would notice.
- **Fix:**
  - Narrow the test to `x.kind === "inSource" && (x.status === undefined || x.status === "accepted")`.
  - Print every suppressed result in the log.
  - Add a step-1 check that fails when the PR diff adds a `codeql[` comment unless the PR body has a `Suppression:` line (the same mechanism n4 suggests for skips and thresholds).

**R4 (note). `1d4df0d` alone fails the unit step**

- At `1d4df0d`, `package.json` calls `scripts/coverage.mjs`, which only arrives in `37f25b8`.
- Harmless under squash-only merging (m10). It's one more reason to keep squash-only, and to squash this PR.

### Process

- The test commit `54ca269` comes before the builder fixes and the gate script (`37f25b8`), so the order is test-first.
- All three commits are authored "Claude (lead)", including the `src/` and `scripts/` changes, so the role split is still visible only in the PR text (as in the earlier note).
