# How the agent team works

Spec-driven, test-first. The lead (the main Claude session) owns the plan, integration, git commits and talking to the GM. Sub-agents each have one role.

| Role | Writes | Must not |
|---|---|---|
| Test writer | `tests/**` | Read or wait for the builder's new code. Tests come from `docs/SPEC.md`, `docs/RULES.md`, `docs/ARCHITECTURE.md` and the v1 page only |
| Builder | `src/**`, `build.mjs`, `scripts/**` | Edit tests, or weaken a requirement to make something pass |
| Designer | `design/**` | Write production code |
| Verifier | `reports/verify-*.md` | Change code or tests. It runs everything and reports facts |
| Reviewer | `reports/review-*.md` | Change code or tests. It reads the diff against spec and rules and reports findings |

Rules for every agent:
- Work only from the spec, rules and architecture docs. An ambiguity becomes an open question in your report, not a guess.
- Never claim something works without running it. Say plainly what failed or was skipped.
- Don't run `git commit`, `git reset`, `git checkout` or anything that rewrites history. The lead commits.
- Stay inside `/home/claude/dcc`. The network only reaches package registries; tests run offline using `tests/support/common.py`.
- Finish with a short report: what you did, by requirement id; what passes; what doesn't; open questions.

Flow per workstream: tests (fail first) ∥ build → verify → review → fixes → verify → GM acceptance → release.
