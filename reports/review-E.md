# Review E: Cloudflare foundation (Phase 1)

Reviewer: independent agent (did not write this code). Scope: `git diff d653058..HEAD` (commit `de479e0`, branch `phase1/foundation`), checked against `docs/SPEC.md` workstream E and the CLAUDE.md security design. No code or tests were changed.

## What I ran

| Command | Result |
| --- | --- |
| `npm run lint` | pass (ESLint, Prettier, ruff, content check 0 matches) |
| `npm run test:unit` | pass, 532 tests; `access.js` 100/100 lines and branches; `headers.js` and `index.js` 100/100 |
| `bash scripts/scan-headers-local.sh` | pass (demo 200/200/200/404, table 403/403, all headers) |
| `wrangler dev -c wrangler/demo.json --var MAINTENANCE:on` (by hand) | `/`, `/maintenance.html`, `/fonts/%2e%2e/index.html` give 503 with the maintenance body and all E1 headers; `/site.css`, `/fonts/OFL.txt` give 200; `/fonts/..%2findex.html` and `/fonts/..%2f..%2fmaintenance.html` give 404 (no bypass); POST gives 405 |
| `actionlint .github/workflows/*.yml` | only SC2016 info on the CodeQL step, which was already there before this diff |
| `node` script: `createHandler()` with an `ASSETS.fetch` that throws | the handler rejects (see M1) |
| git 2.43 sparse checkout with the paths in `uptime.yml` | works (cone mode includes the files in `scripts/` and `src/worker/`) |

## Findings, highest severity first

No high-severity finding. The Access check itself is sound (see "Checked and fine").

### M1 (medium): a thrown error in the Worker produces a response with none of the E1 headers

- **Where:** `src/worker/index.js:155-181` (no `try`/`catch` around the handler body).
- **What:** if `env.ASSETS.fetch` rejects (binding missing or misconfigured, a runtime hiccup), or anything else throws, the promise rejects and Cloudflare answers with its own error page (1101 / 500) carrying no CSP, HSTS, `X-Frame-Options` and so on. E1-AC1 says every response, "whatever its status (… 500 …)", carries the headers.
- **Reproduced:** `createHandler()(new Request('https://x/'), { SITE: 'demo', ASSETS: { fetch: async () => { throw new Error('boom') } } })` rejects with `boom`; with `ASSETS` absent it rejects with `Cannot read properties of undefined`.
- **Fix:** wrap the body after the SITE check in `try { … } catch { return text(site, 'Server error', 500); }` (log nothing that could hold the token). Test gap: no unit test has an assets binding that throws; add one that expects 500, `Server error` and every E1 header.

### M2 (medium): the "tag is on main and passed CI" check is not a trust boundary, and it runs after the GM approves

- **Where:** `.github/workflows/deploy.yml:65-90`.
- **What:** on `push: tags`, GitHub runs the workflow file **from the tagged commit**. Whoever can push a `v*` tag on an unmerged commit can also edit `deploy.yml` in that commit to drop the check step. The only real gate is the `production` environment, whose policy (RUNBOOK: "only from tags `v*`") accepts any `v*` tag, on any commit. There is no tag ruleset in `.github/settings/` (only `ruleset-main.json`). Also, environment approval happens before the job starts, so the GM approves before the check has run and cannot see its result at approval time.
- **Failing scenario:** a collaborator with write access (or a leaked PAT with `contents: write`) pushes branch `x` whose `deploy.yml` has no check step, tags it `v9.9.9`, and pushes the tag. The run waits for approval looking like a normal release; once approved it deploys unreviewed code to table and demo with the production token. Today the repository has a single owner, so the practical risk is low, but the workflow comment claims a guarantee it doesn't give.
- **Fix (any of these):** (a) add a tag ruleset restricting creation, update and deletion of `refs/tags/v*` to the GM/admin; (b) better, deploy production from a `workflow_dispatch` (or `workflow_run`) defined on `main` that takes the tag as an input, resolves it, and runs the ancestor and CI checks from main's copy of the workflow; (c) at least move the check into a separate job without `environment:` that `production` `needs`, so it runs and shows its result before the approval prompt.

### M3 (medium): the staging environment holds a token that can deploy production

- **Where:** `docs/RUNBOOK.md` ("Secrets and who holds them"), `deploy.yml:56-61`.
- **What:** the same `CLOUDFLARE_API_TOKEN`, with account-wide Workers Scripts Edit and D1 Edit, is stored in both `staging` (no approval, deploys automatically on every green push to main) and `production`. Whatever can run in the staging deploy step (wrangler and its dependency tree via `npx`, any code merged to main, a Renovate automerge) can deploy `dcc-table`/`dcc-demo` or read and write the table's D1 database without the GM's approval. That makes the `production` approval gate bypassable by anything that reaches main.
- **Fix:** use two tokens. Cloudflare can't scope Workers Scripts Edit to one script, and D1 Edit can't be scoped to one database either, so a real split needs a separate Cloudflare account for staging. If one account must stay, accept and document the risk in the RUNBOOK, keep Renovate automerge off for anything touching `package-lock.json`, and treat "merge to main" as equivalent to a production deploy right. Ask the GM which.

### M4 (medium, operational): the maintenance switch will be refused by the production environment's tag-only rule

- **Where:** `.github/workflows/maintenance.yml:30`, `docs/RUNBOOK.md` ("`production` only from tags `v*`").
- **What:** `maintenance.yml` is `workflow_dispatch`, so it runs on `refs/heads/main` (or whichever branch is picked). An environment whose deployment rule allows only tags `v*` rejects it ("Branch main is not allowed to deploy to production due to environment protection rules"). The switch for "the demo is being abused" (RUNBOOK step 1) would fail when needed.
- **Fix:** either allow `main` (only `main`, never "all branches") on `production`, or give maintenance its own environment (e.g. `maintenance`, deployable from `main` only, with the GM as reviewer) holding the token. Update the RUNBOOK to match, and rehearse the switch along with the rollback.

### L1 (low): `scan-headers-local.sh` leaks its servers, and a second run can pass against stale code

- **Where:** `scripts/scan-headers-local.sh:9-16`.
- **What:** `pids` holds the PID of `npx`; killing it leaves the `wrangler` node process and both `workerd` processes running (after my run, 8 processes stayed on ports 8787/8788). On the next local run, `start()` succeeds at once because `curl` gets an answer from the old server, the new `wrangler dev` fails to bind, and the checks run against the previous code. Also line 7 only builds when `dist/site` is missing, so a stale `dist/site` is scanned as is (here, `dist/site/*.html` differ from `src/site/*.html`). CI uses a fresh runner and a fresh `dist`, so CI is not affected.
- **Fix:** start wrangler with `setsid` and kill the process group (`kill -- -$pid`), or run `node_modules/.bin/wrangler` directly; fail if the port already answers before starting; always run `node build.mjs`.

### L2 (low): a transient certs-fetch failure throws away good keys

- **Where:** `src/worker/access.js:17` and `34-36`.
- **What:** at the 10-minute expiry, a failed or malformed fetch replaces the good key set with an empty one and pushes the next scheduled load 10 minutes out; recovery depends on the unknown-kid refetch, which may be blocked for up to 60 s if one just happened. So a single Cloudflare blip makes the table answer 403 to everyone for up to a minute. This is what E3-AC3 asks ("A failed or malformed fetch means no key"), so it isn't a spec violation. It's still fail-closed if the last good set is kept, because those keys are real.
- **Suggestion (spec question for the GM):** keep the previous set on a failed refresh (and retry sooner); only an empty initial load means no key.

### L3 (low): staging can end up on an older commit

- **Where:** `deploy.yml:20-23, 31-47`.
- **What:** CI runs on main are never cancelled and are grouped per SHA, so two merges in quick succession run CI in parallel. If the older commit's CI finishes last, its `workflow_run` deploys it over the newer one. The concurrency group queues them but doesn't order them. A manual re-run of an old green CI run on main does the same.
- **Fix:** in the staging job, `git fetch origin main` and skip (or fail loudly) when `head_sha` is not `origin/main`'s tip.

### L4 (low): the live smoke tests can't see the Worker's own Access check

- **Where:** `scripts/smoke-access.sh`, `deploy.yml` (staging and table smoke steps).
- **What:** the Access edge answers the unsigned request (302) before the Worker runs, so a Worker that served everything without verifying would still pass. This meets E6-AC2 as written. E3 is covered only by unit tests and by the local `wrangler dev` scan (table 403). Also `curl` has no `--max-time` in `smoke-access.sh`, `maintenance.yml` and `uptime.yml`, so a hang uses up the job timeout instead of failing fast.
- **Suggestion:** note in the RUNBOOK that the Worker-level check is proven by CI step 6, not by the smoke test; add `--max-time 20`.

### L5 (low): the demo smoke test fails the release while maintenance is on

- **Where:** `deploy.yml:112`: `curl -fsS` fails on the 503. A release made during maintenance deploys and then marks the run failed. Either document it or accept 503 as `uptime.yml` does.

## Checked and fine

**`src/worker/access.js`:**
- `alg` must be exactly `RS256`, checked before any key lookup. `none`, `HS256` and others are refused. Keys are imported only as RSASSA-PKCS1-v1_5/SHA-256 for `verify`, so there's no algorithm confusion. The JWK's own `alg`/`use`/`kty` are checked by `importKey`.
- All three parts must be strict base64url (no `=`, `+`, `/`, whitespace), and a length ≡ 1 mod 4 throws inside the `try`. JSON is decoded with `TextDecoder({fatal:true})`. Non-object JSON (`null`, numbers) ends in a caught TypeError, so the result is "refused", never a throw. (Non-canonical trailing bits are accepted by `atob`, which gives signature malleability only. That is harmless here because tokens aren't used as identifiers.)
- The signature is verified before the claims are trusted. `iss` must equal `https://<team>` exactly. `aud` may be a string or an array (`[].concat` doesn't flatten nested arrays, so `[[aud]]` is refused). `exp` must be a number strictly in the future. `nbf`/`iat` are allowed up to 60 s ahead, a non-number is refused, and both are optional.
- `kid` is used only as a `Map` key, so there's no prototype pollution. An unknown kid refetches at most once per 60 s, and a cold flood costs at most 2 fetches (tested). The key set is kept for 10 minutes. A non-OK, non-JSON or non-iterable response means an empty set, so requests are refused. One bad JWK doesn't drop the others.
- Nothing is logged anywhere in `src/worker/`. Failures don't depend on any secret comparison, so their timing leaks nothing useful. The `reason` stays internal: the handler sends only `Forbidden`.

**`src/worker/index.js` / `headers.js`:**
- The order is SITE, then Access (table and staging), then method, then maintenance, then asset, as E2-AC1 requires. Unknown `SITE` gives 500 before any asset or Access work. Missing or empty `ACCESS_*` gives 403. The demo ignores the Access variables.
- `finish()` sets all E1 headers on every path the code returns: 200/304/404 from assets, 403, 405 with `Allow`, 500, and 503 with `Retry-After`. It removes every `Access-Control-*` header, whatever its case, and uses `set`, which replaces values, so table and staging get `no-store`/`noindex` over the assets' `Cache-Control` (seen live in `wrangler dev`).
- The maintenance exemption `^\/(?:site\.css|favicon\.svg|fonts\/[^/]+)$` runs on the WHATWG-normalized pathname: `..` and `%2e%2e` are resolved first, and `%2f`-encoded paths reach the assets binding, which answers 404 (tested live). It is checked after Access, so at worst it serves a static file during maintenance and never bypasses Access. `/maintenance.html` itself gets the 503. HEAD gets the 503 with no body. The assets binding serves `/maintenance.html` (no `html_handling` redirect) in workerd.
- The header values match E1-AC1 and E1-AC2 character for character.

**`wrangler/*.json`:** all three have `workers_dev: false`, `preview_urls: false`, a single custom-domain route, assets from `../dist/site` with `binding: ASSETS` and `run_worker_first: true`, and `invocation_logs: false` (so request headers, including the Access token, aren't logged). The demo has no bindings and no table or staging ids or names. Table and staging each bind only their own D1. The `ACCESS_AUD` values match E4-AC5. `check:wrangler` dry-runs all three in CI step 3.

**Workflows:**
- `workflow_run` runs `deploy.yml` from the default branch. The staging `if` requires `conclusion == success`, `event == push`, `head_branch == main` and `head_repository == this repo`, so a PR or fork, even one with a branch named `main`, never reaches the job or the `staging` secrets. `head_sha` is the right ref to check out for the push that passed CI.
- There is no `pull_request_target`. Top-level permissions are `contents: read`; the production job adds `checks: read`.
- Every `uses:` is pinned to a 40-character SHA. All `${{ }}` values reach `run:` through `env:` (`SHA`, `STATE`, `REPO`), and `$GITHUB_REF_NAME` is always quoted, so there's no script injection. `persist-credentials: false` everywhere, and `npm ci --ignore-scripts`.
- Concurrency: production deploys and the maintenance switch share `deploy-production`, and nothing cancels a deploy in flight. The npm cache can't be poisoned from PRs (PR caches aren't visible to main or tag runs).
- `uptime.yml` has no secrets and its sparse checkout works. The RUNBOOK mentions the 60-day schedule auto-disable.

**`scripts/check-headers.mjs`:** values are compared exactly, so a duplicated header (joined `a, b`) or extra text fails. `Access-Control-*` headers fail. Redirects aren't followed. Bad arguments and network errors exit 2. It imports `securityHeaders` from the source by design (E1-AC4); the spec text itself is pinned by `worker-headers.test.mjs` and the e2e test's literal CSP.

**`scripts/smoke-access.sh`:** passes only on 302/303/307 to `https://little-flower-b346.cloudflareaccess.com/…` (the trailing slash blocks a look-alike host) or on 401/403. A 200, a 5xx or a network failure (`000`) fails.

**`src/site`:** no inline `<script>`/`<style>`, no `style=` or event attributes, and only same-origin relative CSS, fonts and favicon (the SVG `xmlns` and the URLs inside `OFL.txt` are never fetched). No game name. The licence sits beside the fonts. The e2e suite serves the pages under the exact E1 CSP and records CSP violations.

**Tests:** broad and well aimed (alg confusion including HS256 with the public key as secret, swapped kids, tampered header/payload, audience swap, throttling, failure modes, order of checks, CORS stripping, header replacement, config guard at any depth). Gaps: no thrown assets binding (M1); nothing asserts `observability.logs.invocation_logs === false` or the absence of `tail_consumers`/`logpush` in the configs, which keep E3-AC6 true; no test of the workflows' `if:` conditions (out of scope for unit tests, so reviewed by hand above).

## Open questions for the lead/GM

1. M3: one token in two environments. Accept and document it, or split (a separate account)?
2. M4: which environment and branch rule should the maintenance switch use?
3. L2: should a failed key refresh keep the last good key set? That changes E3-AC3's wording.

## Summary

No high-severity issue. The Access JWT verification is correct and fails closed. Headers, CORS stripping, check order and the maintenance exemption hold up, including under `wrangler dev`. All unit tests (532), lint and the local header scan pass. Four medium findings: (M1) a thrown error in the Worker gives a response with no E1 headers; (M2) the tag "on main and passed CI" check is self-enforced by the tagged commit's own workflow and runs after approval, so only a tag ruleset or a main-defined dispatch makes it real; (M3) the staging environment's token can deploy production and reach table D1, which bypasses the approval gate; (M4) the maintenance workflow will be refused by a tags-only `production` environment. Five low findings cover the local scan leaking servers and scanning stale builds, key-set loss on a transient fetch error, staging possibly ending on an older commit, smoke tests that can't see the Worker's Access check, and the demo smoke test failing during maintenance.
