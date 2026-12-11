# Review: parallel agent team, one-run coverage gate, CI jobs start together

Reviewer: independent (did not write this change). Diff reviewed: `git diff af3da60..fcc14d9`.

Note on the tree: the checkout is at `3703dc9`, which is `fcc14d9` rebased onto `0ff49a6` (Update dev tools #18). `git range-diff af3da60..fcc14d9 0ff49a6..3703dc9` shows the patch is identical (`1: fcc14d9 = 1: 3703dc9`). The only other differences are the vitest 5.1.2 / coverage-istanbul bumps from #18. All commands below ran on that tree. I changed no file except this report.

## What I ran

| Command | Result |
| --- | --- |
| `npm run test:unit` (new gate) | exit 0, 33 s, 1350/1350 tests, 11 gates PASS |
| `npm run test:unit:f3` (old gate, 3 files) | exit 0. tokens, authz, schema 100/100, the same numbers as the new gate |
| `node scripts/coverage.mjs` on rules.js, worker/index.js, library/library.js | exit 0. 99.82/97.49, 97.40/97.50, 99.90/98.43, the same numbers as the new gate to two decimals |
| Real-suite lcov: `sort \| uniq -c` on the SF lines | 11 records, one per gate file, relative paths (Node 22.23.5). No duplicates today |
| Scratch experiment, module imported as `./m.mjs` and as `./m.mjs?x=1` | See B-none / M1 |
| `eslint` + `prettier --check` on the changed files | clean |
| ESLint `isPathIgnored` / stdin lint for `.claude/worktrees/agent-1/...` | not ignored; see M3 |

Scope answers in brief:
1. **Is the lcov percentage the same as Node's own check?** Yes, when each file has one lcov record. `LH/LF` and `BRH/BRF` are the per-file counts Node's threshold check uses. found = 0 counts as 100% in both. Both use `>=`. A failing test run, a signal and a missing status all exit non-zero. The exception is a file with **more than one lcov record**. There the new gate can pass by accident, nondeterministically, where the old gate always failed (M1).
2. **coverageGates:** the same 11 files with the same thresholds as the old `test:unit:*` scripts (rules, play, samples, actions, headers, index, schema and library at 95/95; access, tokens and authz at 100/100). None is lowered. CA1 pins them.
3. **CI:** no job used another job's output except the `dist` artifact. build → integration/browser/party/headers and browser+party → pagecov still have their `needs`. The CodeQL baseline does better: it is no longer skipped on `main` when a browser suite fails. deploy.yml's `workflow_run` gate (`conclusion == 'success'`) is unaffected. `CI passed` still needs all 10 jobs with `if: always()` and fails on any failure, cancellation or skip, so it still blocks a merge. Parallel `cache: npm` saves can at most log "unable to reserve cache" warnings; they never fail a job.
4. **Agent frontmatter:** every field is valid for current Claude Code: `name`, `description`, `tools` (comma string), `model` (sonnet/opus/haiku/fable), `effort: high`, `isolation: worktree`, `background: true`, `maxTurns: 60`. `worktree.baseRef: "head"` is valid. `.claude/worktrees/` is the right path to ignore. The write paths match PROCESS.md for the five old roles. Problems are in M2, M4 and minors.

---

## Blockers

None.

## Major

### M1. `scripts/coverage-all.mjs:105-106, 118`: a file with two lcov records can pass by accident, unlike the old gate
`records.set(resolve(line.slice(3)), current)` overwrites, so the last record for a path wins. Node emits one lcov record per **module URL**, not per file. When a test loads a gated module under a second URL (a cache-busting `import('…/index.js?fresh')`, a common way to reset module state), the file gets two `SF:` records. Node's own `--test-coverage-lines/branches` check (the old gate) sums them. The new gate keeps only whichever record comes last, and that order varies between runs.

Reproduced in a scratch directory. `m.mjs` is fully covered by `a.test.mjs`, and `b.test.mjs` does `import('./m.mjs?x=1')` and covers part of it:
- Old gate / Node: `80.00% line coverage does not meet threshold of 99%`, exit 1, on every run.
- `coverage-all.mjs --config [{m.mjs,99,99}]`: 6 runs gave FAIL, FAIL, **PASS (100.00%/100.00%)**, FAIL, FAIL, **PASS**.

No unit test uses a query-string import today (I checked with grep, and the real lcov has one record per file), so today's numbers are correct. But the script's contract is that a threshold can never pass by accident, and this case passes by accident, at random. Fix: sum `LF/LH/BRF/BRH` over every record whose resolved path (or realpath) matches the gate file, which is what Node does. Alternatively, fail with exit 2 on a duplicate. Add a fixture test for it (see m2).

### M2. `.claude/agents/verifier.md:6`, `.claude/agents/reviewer.md:6` with `.gitignore:3`: verify and review reports are lost
Both roles run with `isolation: worktree` and write only `reports/verify-*.md` / `reports/review-*.md`, and `reports/` is git-ignored. In the Claude Code worktree docs (code.claude.com/docs/en/worktrees, "Isolate subagents with worktrees"), a subagent worktree with "a clean `git status` and no new commits" can be removed as soon as the subagent finishes, and "gitignored files don't count". The PROCESS.md integration step (`git -C <worktree> add -A && … diff --cached`, line 31) skips ignored files too.

Failure case: the lead launches the verifier. It writes `reports/verify-l2.md` in `.claude/worktrees/<id>/` and finishes. The worktree counts as clean and is removed, so the report is gone. CLAUDE.md says these reports "are committed with git add -f", but the file no longer exists, and only the agent's final message survives. Fix: change `.gitignore` to `reports/*` with `!reports/verify-*.md` and `!reports/review-*.md`. The reports then show as untracked, which keeps the worktree, and `add -A` picks them up. Another fix is to drop worktree isolation for the reviewer, which builds nothing.

### M3. `docs/PROCESS.md:31`, `eslint.config.mjs:38-47`: `npm run lint` in the lead's checkout also lints every live agent worktree
The worktrees live inside the repo (`.claude/worktrees/<id>/`). Prettier and ruff respect `.gitignore`, but ESLint 10 does not: `isPathIgnored('.claude/worktrees/agent-1/src/rules/rules.js')` returns `false`. Linting `const x = 1` from stdin with `--stdin-filename .claude/worktrees/agent-a/src/rules/new.js` reports `no-unused-vars`. The ignore list's `dist/**`, `prior-art/**` and `design/**` are root-relative, so they don't cover the copies in a worktree either.

Failure case: group 1 runs a builder and a test writer. The test writer finishes first. The lead integrates it and runs `npm run lint` as PROCESS.md says. ESLint reports errors in the builder's half-written files in its own worktree, so the integration fails for a reason unrelated to the change being integrated. The more worktrees are live, the longer lint takes. Fix: add `'.claude/worktrees/**'` to the ESLint `ignores`. Also confirm `content/denylist.json` scan paths stay root-only, which they do today.

### M4. `.claude/agents/designer.md:4`: the designer's tools contradict SPEC D1, and the role files land ahead of Workstream D's gating
SPEC D1 (docs/SPEC.md, "D1. Role definitions") gives the designer "Read, search, write" and shell "None". AC1 says each definition "lists exactly the tools in the table". `designer.md` grants `Edit` and `Bash`, and its prompt requires Playwright screenshots, which need a shell. D0 also says the controls must be proven before anything is built on them ("work stops there and the finding goes to the GM before D1–D3 start"). D-M2 lands D1 together with the live D2 gate. D8-AC4 asks for security smoke runs "after any change to a role definition". None of these exists yet.

Failure case: when D1-AC3's test is written as specified, it fails on `designer.md`. Until D2 exists, the write paths in every role file are prompts only. Any of the five roles with `Write` can write anywhere in its worktree. The integration step's file-list check is the only control.

This needs a GM call: amend the D1 table (designer gets a shell for screenshots), or drop `Bash`/`Edit` from the designer. Record in PROCESS.md that the write paths are not enforced until D2.

### M5. `docs/ARCHITECTURE.md:160, 170`, `package.json`: two sources of truth for the coverage thresholds, with no check that they agree
CI now enforces only `coverageGates`. The `test:unit:*` scripts still carry their own copies, and ARCHITECTURE.md:160 still says "The thresholds live in `package.json` (`test:unit:*` scripts)". SPEC.md (lines 804-807, 929, 963) names `scripts/coverage.mjs` / `npm run test:unit:library` as the gates. CA1 hard-codes the 11 current files, but nothing compares the two lists.

Failure case: one of the in-flight branches (`library/l2-editors`, `combat/k1-fight`, …) follows the old convention and adds `"test:unit:editors": "node scripts/coverage.mjs --file src/library/editors.js --lines 95 --branches 95"` to the chain. After rebase, the new gate exists only in `test:unit:each`, so CI never enforces it and no test fails. Fix: add a unit test that parses every `--file/--lines/--branches` in the `test:unit:*` scripts and asserts the set equals `coverageGates`, or generate one list from the other. Update ARCHITECTURE.md:160 and the SPEC coverage tables to name `coverageGates`.

## Minor

- **m1. `scripts/coverage-all.mjs:105`**: a record with no `LF` or `BRF` line defaults to 0 found, which counts as 100%. Node always writes both lines, and a run that is cut short exits non-zero, so this can't pass today. Still, it is a silent pass on malformed input. Require `LF` and `BRF` in each record, or treat a record without them as "not loaded".
- **m2. `tests/unit/coverage-all.test.mjs`**: no test for a duplicate `SF` record (M1), for a run killed by a signal, or for BRF = 0. The M1 fixture is two lines: a test that imports the fixture module with `?x=1`.
- **m3. `.github/workflows/ci.yml:70`**: the comment "Fails below 95% of lines or branches on either rules module" is stale. The step now checks 11 files at 95 or 100.
- **m4. `docs/PROCESS.md:26`**: says every role has `isolation: worktree`, but `planner.md` has none (correctly, since it writes into the lead's checkout). The planner and its write path, `docs/plans/**`, are also missing from the roles tables in PROCESS.md and CLAUDE.md. It is a sixth role outside Workstream D's scope ("the five sub-agent roles"), on a different model (Fable) with `Write`.
- **m5. `.claude/agents/verifier.md`, `reviewer.md`, `planner.md`**: they don't repeat the git rule from "Rules for every agent" (no `git commit`/`reset`/`checkout`). builder, test-writer and designer do. SPEC D1 limits the reviewer's shell to read-only git (`diff`, `log`, `show`, `status`), and D1-AC4 wants each prompt to carry its role's rules.
- **m6. `.claude/agents/test-writer.md:12`**: "Tests come from … and the existing code on your starting commit". PROCESS.md's table says the spec, rules and architecture docs and the v1 page only. With `baseRef: head`, the starting commit of a test writer in a fix loop or a later group can include the builder's integrated new code, which the role must not read.
- **m7. `docs/PROCESS.md:31`**: "Then `git worktree remove` the worktree." Claude Code puts a `git worktree lock` on each agent worktree. While the lock is held, `git worktree remove` refuses ("cannot remove a locked working tree"), so the step may need `git worktree unlock` first. The docs say the sweep releases the lock after the process exits, but not when.

## Open questions for the lead / GM

1. The "GM, 11 Dec 2026" rulings: parallel workstreams, CI jobs starting together, and the agent team with pinned models. CLAUDE.md says new decisions go back to Project docs 07 and 12. I can't see those from here, so please confirm they are recorded there. The change from "Work one phase at a time" to "Independent workstreams run in parallel" should rest on that record.
2. Do the role definitions count as Workstream D's D1 (and so wait for D0), or are they an interim team setup that D1 will replace? See M4.
3. The branches named in CLAUDE.md's new status line (`phase3/spec`, `library/l2-editors`, `combat/k1-fight`, `phase4c/k1-kit`, `ci/auto-production`) don't exist in this clone. Only `main` and `ci/parallel-agents` do, so I couldn't check that line.

---

Report: `/home/claude/dcc/reports/review-parallel-agents.md`. Findings: 0 blocker, 5 major, 7 minor (plus 3 open questions).
