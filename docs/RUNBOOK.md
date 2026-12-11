# Runbook: the three sites on Cloudflare

One page for running `dcc.joedalton.us` (demo), `table.dcc.joedalton.us` (private table) and `staging.dcc.joedalton.us` (staging). Spec: workstream E in `docs/SPEC.md`.

| Site    | Worker        | Config                  | Who can open it          | Deploys                                |
| ------- | ------------- | ----------------------- | ------------------------ | -------------------------------------- |
| Demo    | `dcc-demo`    | `wrangler/demo.json`    | Anyone                   | A release tag, after the GM approves   |
| Table   | `dcc-table`   | `wrangler/table.json`   | The group, through Access | A release tag, after the GM approves   |
| Staging | `dcc-staging` | `wrangler/staging.json` | The GM, through Access   | Every push to `main` that passes CI    |

Cloudflare account `81ff8c8efc1ced957f98fb7ceb108891`, zone `joedalton.us`, Access team `little-flower-b346.cloudflareaccess.com`.

## Deploy

- **Staging:** merge a pull request into `main`. When CI passes, `Deploy / 7 Deploy staging` runs and smoke-tests it.
- **Table and demo:** tag a commit on `main` and push the tag, then start the deploy:

  ```bash
  git tag -a v0.1.0 -m "Phase 1: holding pages" origin/main && git push origin v0.1.0
  ```

  Actions → **Deploy** → **Run workflow** (branch `main`) → tag `v0.1.0`. The job `8 Check the release tag` checks that the tag's commit is on `main` and passed CI. Then `8 Deploy table and demo` waits for the GM's approval (the run → **Review deployments** → **production** → **Approve**), deploys the table, smoke-tests it, then the demo.

## Roll back

The previous version back in one command (needs a Cloudflare login or the deploy token):

```bash
npx wrangler rollback -c wrangler/demo.json --message "why"      # or table.json / staging.json
npx wrangler deployments list -c wrangler/demo.json               # see what is live
```

Or in the dashboard: Workers & Pages → the Worker → Deployments → **Rollback** on the version you want. A rollback changes code only; it doesn't undo database changes.

**Rehearsal record:**

| Date        | Site    | From → to                                                            | Result                                                                                                                |
| ----------- | ------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 10 Dec 2026 | staging | `733ee5dc` (main 3ad9d78) → `48ac0e7e` (placeholder) → `733ee5dc` | Both switches live at once (about 1 s for the pair), done through the Cloudflare deployments API; staging stayed behind Access |

## Maintenance switch (demo)

Actions → **Demo maintenance** → **Run workflow** → `on` or `off`, then approve the `production` environment. It sets or deletes the `MAINTENANCE` secret on `dcc-demo`; the demo answers 503 with the maintenance page within seconds. From a terminal:

```bash
printf on | npx wrangler secret put MAINTENANCE --name dcc-demo    # on
npx wrangler secret delete MAINTENANCE --name dcc-demo --force     # off
```

## Delete a party (admin)

There is no public HTTP route for this (spec F3-AC16). From a terminal with a Cloudflare login or the deploy token:

```bash
bash scripts/admin-delete-party.sh staging <partyId>
CONFIRM_PRODUCTION=yes bash scripts/admin-delete-party.sh demo <partyId>    # production: only with the GM's approval
```

The script refuses anything but `staging` or `demo` and an id of exactly 64 lowercase hex characters, before it
calls anything. `demo` is production: setting and deleting a secret there makes two production deployments, so the
script refuses it (exit 3) unless `CONFIRM_PRODUCTION=yes` is set, and that is the GM's call. Until F4 gives the demo
its party bindings and cron, there is nothing on the demo for it to delete. How it reaches the party's Durable Object:

1. It sets the Worker secret `ADMIN_DELETE_PARTY` to the party id (`wrangler secret put`).
2. The Worker's cron trigger (`triggers.crons`, every minute) reads that secret and asks the party's object to delete
   itself, exactly as a GM delete does: every open socket is closed with 4004 and all of the party's storage is
   deleted. The Worker logs one fixed line: `admin delete: party deleted` or `admin delete: no such party`.
3. After 150 seconds (`ADMIN_DELETE_WAIT` to change it) the script deletes the secret again. It does so on any
   exit, through a `trap`: a failure, Ctrl-C or `kill` during the wait still removes `ADMIN_DELETE_PARTY`, and the
   script keeps its own exit status. If that delete fails, the script says so: delete it by hand with
   `npx wrangler secret delete ADMIN_DELETE_PARTY -c wrangler/<env>.json --force`, or every later cron run calls
   that object again.

The cron runs every minute whether or not the secret is set, so it counts toward the daily Workers request quota
(about 1,440 requests a day per site).

Workers Free has no way to call a Durable Object from outside its Worker, and a Workflow would need a
`cloudflare:workers` import in `src/worker/index.js`, which must also load under Node for the unit tests; the cron
and a secret need neither. Setting or deleting a secret makes a new deployment of the same code.

## Session key (party cookies)

`SESSION_KEY` (32 random bytes, base64url) signs the party session cookies. It is a Worker secret, never in a config
file. Set it before the first deploy that has the party server (staging from F3, the demo from F4):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put SESSION_KEY -c wrangler/staging.json
```

Rotating it signs every device out of every party (their cookies no longer verify); each device opens its link again.

The key must decode to at least 32 bytes. If it is missing, isn't base64url, or is shorter, every `/api/` route
answers `500 {"error":"config"}` and no cookie is set or read (review-F3 decision 6); pages still load.

## Uptime

`Uptime` (Actions) checks the demo every 15 minutes: HTTP 200 (or 503 during maintenance) and every security header. GitHub emails the owner when a run fails. GitHub turns scheduled workflows off after 60 days without repository activity; re-enable it from the Actions tab if that happens.

## Secrets and who holds them

| Secret                  | Where                                                 | Rotate                                                                                                          |
| ----------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | GitHub environments `staging` and `production` only    | Cloudflare → My Profile → API Tokens → **Roll**, then paste the new value into both environments                 |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub repository variable (an id, not a secret)      | Never                                                                                                           |

The deploy token has **Account → Workers Scripts → Edit** and **Account → D1 → Edit** only: no zone, DNS or Access permission, so a leaked token can't touch mail records or switch Access off. The custom domains already exist, so deploys don't need zone rights.

Environment rules: both `staging` and `production` allow only the `main` branch, and `production` needs the GM's approval. Pull requests can't read either environment's secrets.

**Known limit (review finding M3):** Cloudflare can't limit a token to one Worker or one database, so the staging environment's token could also deploy the table and demo. What stands between it and production is that only CI-passed commits on protected `main` reach staging, and dependency updates are never merged automatically. Removing this fully would need a separate Cloudflare account for staging.

## If something goes wrong

1. **The demo is being abused or misbehaving:** maintenance on (above).
2. **A bad release:** roll back the affected Worker (above), then fix forward through a pull request.
3. **The deploy token may have leaked:** roll it in Cloudflare (the old value stops working at once), update both environments, then read the Cloudflare audit log (Manage Account → Audit Log).
4. **Someone should no longer reach the table:** remove their email from the `DCC table` Access policy. Their session ends at their next request after the Access session expires (24 h at most); revoke it at once in Zero Trust → My Team → Users → **Revoke session**.

Security reports: the GitHub repository's private vulnerability reporting.
