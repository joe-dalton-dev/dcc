# How the agent team works

Spec-driven, test-first. The lead (the main Claude session) owns the plan, integration, git commits and talking to the GM. Sub-agents each have one role.

| Role | Writes | Must not |
|---|---|---|
| Test writer | `tests/**` | Read or wait for the builder's new code. Tests come from `docs/SPEC.md`, `docs/RULES.md`, `docs/ARCHITECTURE.md` and the v1 page only |
| Builder | `src/**`, `build.mjs`, `scripts/**` | Edit tests, or weaken a requirement to make something pass |
| Designer | `design/**` | Write production code |
| Verifier | `reports/verify-*.md` | Change code or tests. It runs everything and reports facts |
| Reviewer | `reports/review-*.md` | Change code or tests. It reads the diff against spec and rules and reports findings |
| Planner | `docs/plans/**` | Write code, tests or other docs. It turns the spec into tasks, write paths and parallel groups |

Rules for every agent:
- Work only from the spec, rules and architecture docs. An ambiguity becomes an open question in your report, not a guess.
- Never claim something works without running it. Say plainly what failed or was skipped.
- Don't run `git commit`, `git reset`, `git checkout` or anything that rewrites history. The lead commits.
- Stay inside `/home/claude/dcc`. The network only reaches package registries; tests run offline using `tests/support/common.py`.
- Finish with a short report: what you did, by requirement id; what passes; what doesn't; open questions.

Flow per workstream: tests (fail first) ∥ build → verify → review → fixes → verify → GM acceptance → release.

## Running in parallel (GM, 11 Dec 2026)

The GM wants the build to run in parallel wherever the work allows, at the lowest cost that keeps quality.

- **Roles are defined in `.claude/agents/`**, each with its model pinned and its tool list. Every role except the planner (which writes only its plan) runs with `isolation: worktree`. `.claude/settings.json` sets `worktree.baseRef` to `head`, so each agent's worktree starts from the lead's current commit, not from `main`.
- **Models.** Planner: Fable, once per phase. Lead: Opus. Test writer, builder, designer: Sonnet. Builder on Opus (pass `model: opus` on the call) only for large, cross-module or security-sensitive tasks. Verifier: Haiku. Reviewer: Opus.
- **Plan first.** Each phase starts with the planner writing `docs/plans/<phase>.md`, with tasks, write paths and **parallel groups**.
- **Launch a whole group in one message.** The lead sends one Agent call per task in the group, all in the same message, all in the background. Never run tasks of the same group one after another. Independent workstreams run side by side too.
- **No shared write paths inside a group.** Two tasks that write the same file never run at the same time.
- **Integrate.** For each finished worktree, the lead copies its changes onto the branch (`git -C <worktree> add -A && git -C <worktree> diff --cached --binary | git apply --index`), checks the file list against the role's write paths, runs `npm run lint` and `npm run test:unit`, then commits. Reports under `reports/verify-*.md` and `reports/review-*.md` are not git-ignored, so they come across too. Then remove the worktree: Claude Code locks agent worktrees, so run `git worktree unlock <worktree>` before `git worktree remove <worktree>`.
- **Size.** Three to five agents at once is the sweet spot. More adds coordination cost faster than it saves time.
- **Sign-off stays serial.** The GM still signs off each phase. Parallel work never merges to `main` without it.
