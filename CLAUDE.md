# CLAUDE.md: start here

This repository holds the DCC crawler tools: **Crawler Intake** (the builder) and the **Party Tracker**, which are being taken to Cloudflare as a public demo and a private table. Read this file first, then the sources below, before changing anything.

## Sources of truth, in order

1. The plan, "DCC Crawler Tools: Public Demo on Cloudflare" (Claude Doc): https://claude.ai/artifact/V6RGyKTFAcL64iQAmq5S1M
2. The Build Spec, "DCC Crawler Tools: Build Spec" (Claude Doc): https://claude.ai/artifact/3zHWn6DWgWJHNuhuh7r9V7. `docs/SPEC.md` is the repo copy for agents.
3. Claude Project "DCC RPG", docs `07 Tracker App Plan` and `12 GM Rulings`. New decisions are saved back to these two docs.
4. This repository: `docs/PROCESS.md`, `docs/SPEC.md`, `docs/ARCHITECTURE.md`, `docs/ARCHITECTURE-TRACKER.md`, `docs/TRACKER-UI.md`, `docs/RULES.md`.

Project docs 08, 10 and 11 (and the mockup canvas) still show the game's monsters, items and characters. They are private reference only. **Nothing is built from them.**

## The plan in one screen

- **Goal:** two sites built from one codebase on Cloudflare Workers.
  - `dcc.joedalton.us` is the public demo: no sign-in, a private GM link and a player invite link per party, and parties kept until 90 days idle.
  - `table.dcc.joedalton.us` is the private table for the group, behind Cloudflare Access.
  - `staging.dcc.joedalton.us` is a staging copy of the table, behind Access.
- **Architecture:** one Durable Object per party holds live game state, with updates sent over WebSockets. D1 holds accounts and the monster, item and encounter libraries. R2 holds backups. The demo Worker has no binding to any table resource.
- **Phases.** Each phase is done only when every check under it passes:
  - 0: secure the source and CI.
  - 1: Cloudflare foundation.
  - 2: public demo with live game state.
  - 3: private table, sign-in and the DM board.
  - 4a, 4b, 4c: the rest of the DM tooling.
  - 5: showcase and launch.
  - Work one phase at a time, and stop at the end of each for the GM's sign-off.
- **Status (10 Dec 2026):** Phase 0's PRs are signed off by the GM and squash-merged: #1 (CLAUDE.md and the CI pipeline) and #4 (content cleanup and the denylist check). Still to apply, and not covered by that sign-off: the `main` ruleset, secret scanning with push protection, and the Renovate config in `.github/settings/`. Demo PRs #2 and #3 stay open until branch protection is on. Phase 1 has not started.
- **Security design:** the plan's threat and control table is the contract. Key points:
  - strict CSP with Trusted Types, and no CORS;
  - `__Host-` cookies, exact-origin checks on every state-changing request and WebSocket upgrade;
  - the Access JWT verified on every table request;
  - server-side dice, with derived numbers recomputed on the server;
  - zod validation on every message;
  - secrets only in URL fragments, stored hashed.

## Decisions already made (don't reopen them)

- Stage 1 is accepted: Crawler Intake `A-1.1-rc1` and Party Tracker `B-1.0-rc1`, both tags at commit `76b92dd`.
- **No characters, items or monsters from the game anywhere**, on either site: not in code, sample data or tests.
- **No sample monsters and no potions.** The bestiary starts empty. The tracker restores health and mana by amount.
- Rules material stays. Skills, backgrounds, debuffs and Popularity are mechanics, written in our own words, not the book's table text.
- The sample crawlers stay and must be original. The builder ships three today (Dana, Marcus, Sam); the plan says four (open, see below).
- Live shared game state is part of the first release. Parties are kept.
- Sites: `dcc.joedalton.us`, `table.dcc.joedalton.us`, `staging.dcc.joedalton.us`.
- Repository: github.com/joe-dalton-dev/dcc. It was planned private; on 10 Dec 2026 the GM made it **public**. That makes branch protection, CodeQL and secret scanning available free. The full git history is public too.
- Coverage (GM, 10 Dec 2026): 95% of lines and branches is enforced on the rules modules (`src/rules/rules.js`, `src/rules/play.js`) from Phase 0. The 80% "screens" threshold is enforced from Phase 2, once page code moves out of inline `<script>` into files.

## Open items (ask, don't guess)

- Whether to remove the game's title ("Dungeon Crawler Carl") from page metadata, and whether to put it on the denylist. This ties to the plan's open decision on asking Renegade Game Studios for permission.
- Whether there should be four sample crawlers (the code has three).
- Whether the five starting spell names count as items. Today they are treated as mechanics, like skills.
- Everything listed under "Decisions for you" in the plan.

## How the work runs (from `docs/PROCESS.md`)

- **Spec first, test first.** Tests are written from the spec before the code, **by a different agent from the one writing the code**. The work is then verified independently and reviewed by an agent that didn't write it.
- **Roles:**

  | Role        | Writes                              | Must not                                |
  | ----------- | ----------------------------------- | --------------------------------------- |
  | Test writer | `tests/**`                          | Read or wait for the builder's new code |
  | Builder     | `src/**`, `build.mjs`, `scripts/**` | Edit tests, or weaken a requirement     |
  | Designer    | `design/**`                         | Write production code                   |
  | Verifier    | `reports/verify-*.md`               | Change code or tests                    |
  | Reviewer    | `reports/review-*.md`               | Change code or tests                    |

  The lead (the main session) plans, integrates, commits and talks to the GM.

- Every bug fix comes with a test that fails without it.
- Test in a real browser before saying anything works. Report by requirement ID, and say plainly what failed or was skipped.
- Never weaken, skip or delete a test, or lower a coverage threshold, without asking the GM. Any such change needs a line in the PR saying why.
- Dice use an injected random source, so every test is repeatable. A flaky test is a failure to fix, never something to retry.
- Unit tests run in under a minute and need no network.
- A new `// codeql[...]` suppression comment also needs a line in the PR saying why, for the GM to approve, like a skipped test.
- Keep the black, gold and red game-show style: Bungee and Barlow type, 44 px tap targets, light and dark modes.
- **Stop and ask the GM before:**
  - changing any GitHub or Cloudflare setting;
  - creating any Cloudflare resource, or deploying;
  - merging to `main`;
  - anything the plan or spec leaves unclear.

## Repository map

```
src/rules/rules.js      creation rules (DCCRules), shared by both pages
src/rules/play.js       play rules (DCCPlay): dice, damage, rests, records
src/rules/samples.js    the three sample crawlers (DCCSamples)
src/shared/dom.js       DCCDom: the only place markup and script URLs are created (Trusted Types)
src/builder/            builder page: index.html template, builder.js, builder.css, pdf.css
src/tracker/            tracker page: index.html template, tracker.js, tracker.css
src/site/               home page, holding and maintenance pages, site.css, fonts
src/worker/             the Worker: routing, E1 headers, Access JWT check
build.mjs               node build.mjs → dist/site/ (served tree), dist/lib/dcc-rules.mjs, and single-file test pages dist/builder.html, dist/tracker.html
tests/unit/             node:test unit tests for the rules modules
tests/e2e/<page>/       Playwright (Python) browser checks against dist/<page>.html, and served mode with --base-url
tests/golden/           golden crawlers, hand-checked against the rules docs
scripts/test.sh         build plus every suite; exit 0 only if all pass
scripts/check-content.mjs  the content denylist check (spec C2)
content/denylist.json   the game's names that must not appear; lead-owned, terms from project docs 06, 08-11
vendor/                 pinned libraries (npm ci in vendor/): fonts and the PDF libraries, copied into dist/site and served to users; axe-core for tests only
.github/workflows/ci.yml   the pipeline
.github/settings/       prepared GitHub settings (rulesets, Renovate), applied by the GM by hand
docs/                   spec, architecture, process, rules summary, release notes
reports/                test output (git-ignored); verify-*.md and review-*.md are committed with git add -f
```

## Commands

```bash
npm ci && (cd vendor && npm ci)    # dev tools; test-only browser libraries
npm run lint                       # ESLint, Prettier, Python lint and the content denylist check
npm run test:unit                  # unit tests with enforced coverage, per rules module
node build.mjs                     # build dist/site and the test pages (needs vendor/ npm ci)
bash scripts/test.sh               # build, unit tests and both browser suites (needs Playwright + Chromium); not lint, coverage or security
```

## CI (`.github/workflows/ci.yml`), on every pull request and push to `main`

Job names carry the plan's step numbers. Each step needs the one before it, so a failure stops everything after it.

1. `1 Lint, format and content`: ESLint, Prettier, ruff and the content denylist check (spec C2). The build job also runs the content check on `dist/`.
2. `2 Unit tests and coverage`: 95% of lines and branches per rules module (`scripts/coverage.mjs`, with thresholds in `package.json`).
3. `3 Build`.
4. (Integration tests in Cloudflare's local runtime: from Phase 2, once Workers exist.)
5. `5 Browser and accessibility (builder)` and `5 Browser and accessibility (tracker)`: Playwright and axe-core against the built pages.
6. `6 CodeQL (...)` and `6 Dependency audit`. The response-header scan joins step 6 in Phase 1.

`CI passed` is the summary check. It fails if any job failed, was cancelled or was skipped. GitHub treats a skipped required check as passing, so this one is what blocks a merge after an early failure.

Deploys (steps 7 and 8) arrive in Phase 1. Required status checks on `main` are listed in `.github/settings/README.md`. Merge into `main` by squash only, so every commit on `main` passed CI.
