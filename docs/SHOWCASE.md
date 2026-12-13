# Showcase: how Crawler Tools was built and secured

Crawler Tools is a fan-made builder and party tracker for game night, run at [https://dcc.joedalton.us/](https://dcc.joedalton.us/) for one group behind sign-in (the public demo is retired), with a five-minute guided tour at `/tour/`. This page is for people judging the work: how it was built, what it defends against, and the evidence that it works. Every claim points at something in this repository you can check.

## How it's built

### Architecture

- **One Worker, static pages.** The builder and tracker are plain HTML, CSS and JavaScript files. The build ([build.mjs](../build.mjs)) refuses any inline script or style, any `style=` or event-handler attribute, and any URL to another origin. The Worker ([src/worker/index.js](../src/worker/index.js)) adds the security headers to every response and serves the party API.
- **A Durable Object per live party** ([src/worker/party/object.js](../src/worker/party/object.js)) holds the crawlers, roll log and undo history in SQLite. Devices connect over WebSockets using the Hibernation API, so an idle party costs nothing.
- **Shared rules.** Character creation ([src/rules/rules.js](../src/rules/rules.js)), play ([src/rules/play.js](../src/rules/play.js)) and the play actions ([src/rules/actions.js](../src/rules/actions.js)) are one set of modules, loaded by the pages and by the server. In a live party the server applies every change with them, rolls the dice itself, and recomputes every total, so a page can't send a forged roll.
- **Two modes in the tracker.** On one device the party stays in the browser and works offline. In a live party nothing about the crawlers is stored on the device.

### The process

The plan, the spec and the rulings come first; code comes last. The process is in [docs/PROCESS.md](PROCESS.md):

| Role        | Writes                     | Must not                                        |
| ----------- | -------------------------- | ----------------------------------------------- |
| Lead        | the spec, commits, merges  | merge without a green pipeline                  |
| Test writer | `tests/**`, from the spec  | read the builder's new code                     |
| Builder     | `src/**`, `scripts/**`     | edit tests or weaken a requirement              |
| Verifier    | a verification report      | change code or tests                            |
| Reviewer    | a review report            | change code or tests                            |

Every requirement in [docs/SPEC.md](SPEC.md) has numbered acceptance criteria, and every test name starts with the criterion it checks (for example `F3-AC8`). Decisions made along the way are written into the spec next to the requirement they change. A test may never be skipped, weakened or deleted, and a coverage threshold never lowered, without the owner's written approval in the pull request.

## Threat model

The main control is separation: the public demo has no binding to the private table's data, so no bug in the demo can reach it. Everything else is enforced on the server; the browser is trusted only for display.

| Threat                                                         | Control                                                                                                                                                                                                                  | Status        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| A visitor reads or changes someone else's party                | Each party is its own Durable Object with a random 256-bit id. Access needs a signed `__Host-` cookie (HttpOnly, Secure, SameSite=Lax), traded once for a GM or invite link secret                                         | Built         |
| A party link leaks (history, logs, Referer, a screenshot)      | The secret rides in the URL fragment, so it never reaches a server log or a Referer. The page trades it once and clears it from the address bar. 128-bit secrets, stored only as SHA-256 hashes, compared in constant time, attempts rate limited. The GM can reset either link, which signs every other device out | Built         |
| A player edits another crawler or uses GM actions              | The party checks the role and seat from the server-checked cookie on every message, never from the message itself                                                                                                       | Built         |
| A player forges a roll or a stat                               | The server rolls app dice from a cryptographic source, marks typed-in rolls as typed, and recomputes every derived number with the rules modules. Whole-record replacement is refused                                    | Built         |
| Script injection through names, notes or codes                 | zod validation on every message; text always rendered as text; strict CSP with Trusted Types, so markup reaches the page only through one audited policy                                                                  | Built         |
| Another site acts with a visitor's session                     | An exact Origin check on every state-changing request and WebSocket upgrade; no CORS headers; SameSite=Lax cookies                                                                                                        | Built         |
| Bots fill storage or burn the free quota                       | Caps per party (crawlers, seats, connections, message size and rate, ops per day) and site-wide (new parties per day, per address per hour). At a set share of the daily quota the demo shows a "busy, back tomorrow" page | Built         |
| Bots at scale                                                  | Turnstile before a party is made; a WAF rate-limiting rule; idle parties deleted after 90 days                                                                                                                            | Planned       |
| A bad dependency                                               | One runtime dependency (zod), exact pins, committed lockfiles, Renovate updates merged by hand, CodeQL and npm audit and pip-audit in CI                                                                                  | Built         |
| The build pipeline is hijacked                                 | Actions pinned to commit hashes; a read-only default token; squash-only merges to a protected `main`; production deploys need the owner's approval                                                                       | Built         |
| Secrets end up in logs or error pages                          | Logs never record tokens, cookies or link secrets; errors are generic JSON codes; API responses are `no-store`                                                                                                           | Built         |

Every response carries a Content-Security-Policy (`default-src 'self'`, no inline script, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`, `require-trusted-types-for 'script'`), Strict-Transport-Security, X-Content-Type-Options, Referrer-Policy `no-referrer`, a Permissions-Policy, and Cross-Origin-Opener-Policy and Cross-Origin-Resource-Policy set to same-origin. The exact values are in [src/worker/headers.js](../src/worker/headers.js), and CI scans the responses of a local Worker for them. What to do when something goes wrong is in the [runbook](RUNBOOK.md).

## Test evidence

Each pull request runs the pipeline in [.github/workflows/ci.yml](../.github/workflows/ci.yml), and nothing merges or deploys unless every step passes. As of 11 December 2026:

| Suite                                   | What it checks                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Unit tests (Node's test runner)         | 1,218 tests: the rules modules, the play actions, tokens, validation, authorisation, routing, headers, the content check and the build |
| Coverage gates                          | 95% of lines and branches on each rules module; 100% on the token and authorisation code; 90% on the party and usage objects; 80% of page-script lines |
| Workers integration (Vitest, workerd)   | The party server and the usage cap in Cloudflare's own runtime: sockets, ordering, duplicate ops, restarts, caps and the busy switch  |
| Browser and accessibility (Playwright)  | The builder, tracker, home page and tour at 390 px and 1200 px, light and dark, with axe-core, under the real security headers, with zero CSP violations allowed |
| Live party (Playwright + wrangler dev)  | Two devices against a local Worker: joining, claiming, a change showing on the other device within a second, conflicts, reconnects and link resets |
| Golden crawlers                         | Five crawlers checked by hand against the rules, rebuilt through the builder on every run ([tests/golden](../tests/golden))            |
| Security                                | CodeQL, npm audit, pip-audit, and a scan of the served response headers                                                              |

The test layout and how to run each suite are in [tests/README.md](../tests/README.md). Release notes, with what each version changed, are in [docs/RELEASE-NOTES.md](RELEASE-NOTES.md).
