# Runbook: the three sites on Cloudflare

One page for running `dcc.joedalton.us` (the private table and front page; the old names `dm.dcc.joedalton.us` and `table.dcc.joedalton.us` are custom domains that only redirect, 301, to it, set by `REDIRECT_HOSTS` in `wrangler/table.json`) and `staging.dcc.joedalton.us` (staging). The demo Worker `dcc-demo` is retired (spec U1): not deployed, kept with its data; the demo sections below apply only if it comes back. Spec: workstream E in `docs/SPEC.md`.

| Site    | Worker        | Config                  | Who can open it          | Deploys                                |
| ------- | ------------- | ----------------------- | ------------------------ | -------------------------------------- |
| Demo    | `dcc-demo`    | `wrangler/demo.json`    | Anyone                   | Every `main` commit, after staging     |
| Table   | `dcc-table`   | `wrangler/table.json`   | The group, through Access | Every `main` commit, after staging     |
| Staging | `dcc-staging` | `wrangler/staging.json` | The GM, through Access   | Every push to `main` that passes CI    |

Cloudflare account `81ff8c8efc1ced957f98fb7ceb108891`, zone `joedalton.us`, Access team `little-flower-b346.cloudflareaccess.com`.

## Deploy

- **Staging:** merge a pull request into `main`. When CI passes, `Deploy / 7 Deploy staging` runs and smoke-tests it.
- **Table and demo:** tag a commit on `main` and push the tag, then start the deploy:

  ```bash
  git tag -a v0.1.0 -m "Phase 1: holding pages" origin/main && git push origin v0.1.0
  ```

  Actions → **Deploy** → **Run workflow** (branch `main`) → tag `v0.1.0`. The job `8 Check the release tag` checks that the tag's commit is on `main` and passed CI. Then `8 Deploy table and demo` deploys the table, smoke-tests it, then the demo. Since 11 Dec 2026 this by-hand path is for rolling back to, or redeploying, a tag: every commit on `main` that passes CI deploys to staging and then, if staging's smoke test passes, straight to production with no approval step.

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
script refuses it (exit 3) unless `CONFIRM_PRODUCTION=yes` is set, and that is the GM's call. Since F4 the demo has
the party bindings and the cron, so the command works there too. The party id is the 64-character part of the party's
`/p/<partyId>` address. How it reaches the party's Durable Object:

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
file. Set it before the first deploy that has the party server (staging from F3, the demo from F4). On the demo, set it
only with the GM's go-ahead, before the release deploy; until it is set the demo's pages work and its API answers
`500 {"error":"config"}`.

```bash
# staging
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put SESSION_KEY -c wrangler/staging.json
# demo (production: the GM's go-ahead first)
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))" | npx wrangler secret put SESSION_KEY -c wrangler/demo.json
npx wrangler secret list -c wrangler/demo.json      # shows the name only, never the value
```

The key never touches a file or the clipboard: it goes straight from `node` into `wrangler`. Setting a secret makes a
new deployment of the code that is already live.

**Rotate** with the same command (a new random value replaces the old one). Rotating signs every device out of every
party on that site at once (their cookies no longer verify): each device shows "This link no longer works" and opens
its GM or invite link again. Parties, crawlers and links are not changed. Rotate when the key may have leaked, and
otherwise at most once a season, before a game night rather than during one.

The key must decode to at least 32 bytes. If it is missing, isn't base64url, or is shorter, every `/api/` route
answers `500 {"error":"config"}` and no cookie is set or read (review-F3 decision 6); pages still load.

## Usage cap (demo and staging)

The demo runs on the Workers Free plan. Spec F4-AC9 and AC10: the site counts what it uses and turns **busy** before a
daily Free limit runs out, instead of failing at random.

| Metric (per UTC day) | Free limit | Busy at (`BUSY_SHARE` 0.8) | Counted by |
| --- | --- | --- | --- |
| Worker requests | 100,000 | 80,000 | each isolate, flushed every 50 requests or 30 s |
| Durable Object requests | 100,000 | 80,000 | the Worker's calls to Party and Usage objects, WebSocket messages at 20 per request, and each Party alarm |
| SQLite rows read | 5,000,000 | 4,000,000 | each Party object, flushed at most every 30 s, and the Usage object's own statements |
| SQLite rows written | 100,000 | 80,000 | each Party object, flushed at most every 30 s, and the Usage object's own statements |

Worker requests include the cron runs (one a minute: 1,440 a day on each of the demo and staging).

- The limits and the share are vars in the Wrangler configs: `USAGE_LIMITS` (JSON with the four limits above) and
  `BUSY_SHARE`. A missing or unreadable value falls back to the Free limits and 0.8, so a config mistake never turns
  the cap off. Change them in `wrangler/<site>.json` and deploy.
- The site is also busy for the rest of the UTC day as soon as a call to a Durable Object fails with a Free plan daily
  limit error.
- While busy: every page answers 503 with the busy page ("busy, back tomorrow") and `Retry-After` set to the seconds
  until 00:00 UTC (the page's stylesheet, icon and fonts still load); `POST /api/parties` and new sockets answer
  `503 {"error":"busy"}`; open sockets are closed with code 4029 (the page shows "The live parties are busy today").
  Opening a link, `/me`, link resets and deletes still work. Busy ends by itself at 00:00 UTC, when the day's counts
  start again. Nothing is deleted.
- Each isolate keeps the busy flag for up to 60 s, so busy can take a minute to reach every visitor.
- New parties: at most 10 per hour from one address (`CF-Connecting-IP`; an IPv6 address counts by its /64, since any
  IPv6 client holds a whole /64); the 11th answers `429 {"error":"rate"}`. The address is kept for an hour in the
  `Usage` object only as an HMAC keyed by `SESSION_KEY`, so a stored value can't be traced back by trying every
  address. The F3 lockout (20 wrong links an hour) uses the same key. Rotating `SESSION_KEY` starts both counts again.
- At most **300 new parties a day** site-wide (UTC); after that `POST /api/parties` answers `503 {"error":"busy"}`
  with `Retry-After` to 00:00 UTC until midnight. Existing parties carry on. The number is `CREATES_PER_DAY` in `src/worker/usage.js`.
- Budgets so one visitor can't spend the day's share (review-F4 decision 2):
  - each party applies at most **2,000 ops a UTC day**; after that its ops are refused `rate` until 00:00 UTC;
  - each socket may send **5 messages a second, with a burst of 20**; past that a message is refused `rate`, and the
    third refusal within a minute closes the socket with 1008 (the page reconnects).
- The counts are an estimate that errs low. Known undercounts:
  - a count not yet flushed when an isolate or a Party object stops is lost;
  - the `Usage` object's own rows are added with the next flush, so the rows of its last requests before it is evicted
    are lost;
  - the WebSocket `ping` every 25 s is answered by the hibernation auto-response and is not counted (if Cloudflare
    bills these, it is about 170 Durable Object requests per open device per day);
  - the admin delete's one call to a Party object.

  The share of 0.8 leaves the margin for these. After the staging load rehearsal, compare the platform's figures with
  `Usage`'s for the same day and note the ratio here.
- **The Free limits are per account, not per Worker.** The demo, staging and (from Phase 3) the table share one
  account's 100,000 Worker requests and Durable Object allowances. Each site's `Usage` counts only its own site, and
  the busy page is itself a Worker request. Keep staging's traffic small on a demo day, and lower the demo's
  `BUSY_SHARE` if the table starts using Durable Objects.
- The runtime's wording of a daily-limit error is not documented. The code treats any error whose message contains
  "free tier" or "daily limit" as one and logs the fixed line `usage: a Free plan daily limit error was seen; busy
  until 00:00 UTC`. Confirm the real wording during the staging rehearsal and note it here.
- The platform's own figures are authoritative: Cloudflare dashboard → **Workers & Pages** →
  `dcc-demo` → **Metrics** (requests), and **Storage & Databases** → **Durable Objects** → `dcc-demo_Party` (requests,
  rows read and written).
- **Rehearse on staging** with low limits, without changing the file: deploy staging with, for example,
  `npx wrangler deploy -c wrangler/staging.json --var 'USAGE_LIMITS:{"workerRequests":200,"doRequests":100000,"rowsRead":5000000,"rowsWritten":100000}'`,
  make about 300 requests through Access (signed in with `cloudflared access login https://staging.dcc.joedalton.us`,
  then `for i in $(seq 300); do cloudflared access curl https://staging.dcc.joedalton.us/site.css -s -o /dev/null; done`), and check that `/` answers 503 with the busy page. Staging stays busy until 00:00 UTC; deploy it
  again from `main` (or run the deploy workflow) to put the normal limits back for the next day.

### Rate limiting at Cloudflare (GM setting, recommended before the demo is public)

The budgets above are in the Worker, so every refused request still counts against the account's Worker requests. A
Cloudflare WAF rate-limiting rule stops a flood before it reaches the Worker. The Free plan includes one rule. Suggested:
Cloudflare dashboard → `joedalton.us` → **Security** → **WAF** → **Rate limiting rules** → **Create rule**:

- name `dcc demo per IP`; match: hostname equals `dcc.joedalton.us`;
- characteristic: IP; **60 requests per 10 seconds**; action **Block** for 10 seconds (the Free plan's options).

A table's devices open one socket each and send a request only when a page loads or a link opens, so this never
touches normal play; a script fetching `site.css` in a loop is stopped at the edge. This is a Cloudflare setting:
the GM applies it by hand, and nothing in this repository changes it.

### CPU time per message

**CPU time per message (local workerd): 2.6 ms** per op message (three runs: 2.65, 2.57 and 2.53 ms; 11 Dec 2026,
wrangler 4.173.1, branch `phase2/f4-live`). Measured with `node scripts/measure-party-cpu.mjs --ops 600`: `wrangler dev
-c wrangler/demo.json --local`, 4 parties with 3 GM sockets each, 600 ops (adjust, edit and roll in turn, each acked
and broadcast to the party's 3 sockets). The figure is the workerd processes' CPU time (user + system, from
`/proc`) during the run, less the idle rate, divided by the ops: the Party handler, its SQLite writes, the broadcast
and the local runtime's own WebSocket work. It is an upper bound on the handler's CPU time, and well under the Free
plan's 10 ms per invocation. The client's round trip (send to ack, wall time through the local proxy) was 22 to 24 ms
at the median and 34 to 52 ms at the 99th percentile.

**After each deploy that changes `src/worker/party/` or `src/rules/actions.js`, re-measure on staging** (not a CI
check): play a short session on staging (or run the AC10 load rehearsal), then Cloudflare dashboard → **Workers &
Pages** → `dcc-staging` → **Metrics** → **CPU time** (median and 99th percentile per invocation; the Durable Object's
own view is under **Storage & Databases** → **Durable Objects** → `dcc-staging_Party`). Note the median and the 99th
percentile here with the date and the version, labelled "staging". If the 99th percentile nears 10 ms, look at
`persist()` and the snapshot first.

## Reading party counts

How many parties exist, and how busy they are:

- Dashboard: **Storage & Databases** → **Durable Objects** → `dcc-demo_Party` (or `dcc-staging_Party`): the number of
  objects with stored data is the number of parties (a deleted party has none), plus requests and storage per day.
- API, with a token that can read Workers (`Account → Workers Scripts → Read`):

  ```bash
  ACCOUNT=81ff8c8efc1ced957f98fb7ceb108891
  curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/durable_objects/namespaces" | jq '.result[] | {id, name}'
  # then, with the id of dcc-demo_Party (repeat with ?cursor=… while result_info.cursor is not empty)
  curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/durable_objects/namespaces/<id>/objects?limit=10000" \
    | jq '[.result[] | select(.hasStoredData)] | length'
  ```

  The list holds only object ids: no party names, crawlers or links. The `Usage` namespace always has one object.

## Uptime

`Uptime` (Actions) checks the demo every 15 minutes: HTTP 200 (or 503 during maintenance) and every security header. GitHub emails the owner when a run fails. GitHub turns scheduled workflows off after 60 days without repository activity; re-enable it from the Actions tab if that happens.

## Secrets and who holds them

| Secret                  | Where                                                 | Rotate                                                                                                          |
| ----------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | GitHub environments `staging` and `production` only    | Cloudflare → My Profile → API Tokens → **Roll**, then paste the new value into both environments                 |
| `CLOUDFLARE_ACCOUNT_ID` | GitHub repository variable (an id, not a secret)      | Never                                                                                                           |

The deploy token has **Account → Workers Scripts → Edit** and **Account → D1 → Edit** only: no zone, DNS or Access permission, so a leaked token can't touch mail records or switch Access off. The custom domains already exist, so deploys don't need zone rights.

Environment rules: both `staging` and `production` allow only the `main` branch, and `production` has no approval step (GM, 11 Dec 2026). Pull requests can't read either environment's secrets.

**Known limit (review finding M3):** Cloudflare can't limit a token to one Worker or one database, so the staging environment's token could also deploy the table and demo. What stands between it and production is that only CI-passed commits on protected `main` reach staging, and dependency updates are never merged automatically. Removing this fully would need a separate Cloudflare account for staging.

## If something goes wrong

1. **The demo is being abused or misbehaving:** maintenance on (above).
2. **A bad release:** roll back the affected Worker (above), then fix forward through a pull request.
3. **The deploy token may have leaked:** roll it in Cloudflare (the old value stops working at once), update both environments, then read the Cloudflare audit log (Manage Account → Audit Log).
4. **Someone should no longer reach the table:** remove their email from the `DCC table` Access policy. Their session ends at their next request after the Access session expires (24 h at most); revoke it at once in Zero Trust → My Team → Users → **Revoke session**.

Security reports: the GitHub repository's private vulnerability reporting.
