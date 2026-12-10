# GitHub settings for joe-dalton-dev/dcc (prepared, not applied)

These are Phase 0 settings for the GM to switch on by hand. Nothing in this folder changes anything by itself.

The repository is **public** (GM, 10 Dec 2026), so every item here is free.

Do them in this order. Each takes a minute or two.

## 1. Workflow permissions and fork pull requests

On GitHub, go to **Settings → Actions → General**:

- **Workflow permissions:** choose **Read repository contents and packages permissions**.
- Untick **Allow GitHub Actions to create and approve pull requests**.
- **Actions permissions:** tick **Require actions to be pinned to a full-length commit SHA**. Every action in the workflow is already pinned this way, so this only stops an unpinned action from being added later.
- **Approval for running fork pull request workflows from contributors:** choose **Require approval for all external contributors**. On a public repo this stops a stranger's pull request from running CI without your say.

The workflow already asks for read-only access, and only the CodeQL job adds `security-events: write`. These settings make read-only the default for any workflow added later.

## 2. Secret scanning, push protection and alerts

Go to **Settings → Advanced Security** and turn on:

- **Secret Protection** (secret scanning), then **Push protection**. Push protection blocks a push that contains a recognised secret.
- **Dependabot alerts.** Renovate reads these to open security update PRs straight away.
- Leave **Dependabot security updates** and **Dependabot version updates** off. Renovate does that work, and two bots would open duplicate PRs.
- **Private vulnerability reporting.** This gives `security.txt` (Phase 5) somewhere to point.
- **Code scanning:** do **not** turn on "Default setup". CodeQL runs from the workflow (advanced setup), and the two can't run together.

Or the same with the API (Dependabot alerts and private vulnerability reporting have their own endpoints):

```bash
gh api -X PATCH repos/joe-dalton-dev/dcc --input - <<'EOF'
{"security_and_analysis": {"secret_scanning": {"status": "enabled"}, "secret_scanning_push_protection": {"status": "enabled"}}}
EOF
gh api -X PUT repos/joe-dalton-dev/dcc/vulnerability-alerts
gh api -X PUT repos/joe-dalton-dev/dcc/private-vulnerability-reporting
```

## 3. Renovate

1. Install the **Mend Renovate** GitHub App from https://github.com/apps/renovate.
2. When asked which repositories it may use, choose **Only select repositories → dcc**.

Renovate reads `renovate.json` at the root:

- monthly grouped PRs, on the first of the month before 06:00 Berlin time;
- security fixes at any time;
- new releases wait 3 days;
- GitHub Actions stay pinned to commit hashes;
- **nothing merges automatically.**

A bump to the PDF libraries is labelled `needs-page-change`, because the builder page loads the same version from cdnjs.

## 4. Protect `main` (ruleset)

Do this last, once CI has run at least once on a pull request, so GitHub knows the check names.

1. Go to **Settings → Rules → Rulesets → New ruleset → Import a ruleset**.
2. Choose `.github/settings/ruleset-main.json`, check it, then **Create**.

Or with the API:

```bash
gh api -X POST repos/joe-dalton-dev/dcc/rulesets --input .github/settings/ruleset-main.json
```

What the ruleset does on the default branch (`main`):

| Rule                         | Effect                                                                                                                                                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull request required        | No direct pushes to `main`. 0 approvals needed, since you are the only maintainer and GitHub won't let you approve your own PR. Review threads must be resolved. **Squash merge only**, so every commit on `main` is one that passed CI as a whole |
| Required status checks       | Every CI job must pass on the PR's latest commit, and the branch must be up to date with `main`. These are plan steps 1 to 6 plus the `CI passed` summary                                                                                          |
| Code scanning results        | CodeQL must have analysed the PR, with no new alerts of high or critical security severity, and no errors                                                                                                                                          |
| No force pushes, no deletion | `main`'s history can't be rewritten or removed                                                                                                                                                                                                     |
| No bypass list               | Not even an admin can merge a red PR. In an emergency you can switch the ruleset to "Disabled" in the same screen, and that is logged                                                                                                              |

Required check names, which must match the job names in `.github/workflows/ci.yml`:

- `1 Lint, format and content`
- `2 Unit tests and coverage`
- `3 Build`
- `5 Browser and accessibility (builder)`
- `5 Browser and accessibility (tracker)`
- `6 CodeQL (javascript-typescript)`
- `6 CodeQL (python)`
- `6 CodeQL (actions)`
- `6 Dependency audit`
- `CI passed`

If a job is renamed, update this list and the ruleset in the same PR.

## 5. Check it worked

```bash
gh api repos/joe-dalton-dev/dcc/rulesets --jq '.[].name'          # → Protect main
gh api repos/joe-dalton-dev/dcc --jq '.security_and_analysis'     # secret scanning and push protection: enabled
```

Then open a pull request with a failing test. It should show **Merging is blocked**.
