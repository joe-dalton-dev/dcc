# Review F1: pages on the demo app (Phase 2, slice F1)

Reviewer: independent agent (did not write this code). Scope: commit `6d327de` (branch `phase2/f1-pages`), `git diff c40a306..6d327de`, checked against `docs/SPEC.md` workstream E (E1-E4) and workstream F (decisions, interfaces, F1-AC1..AC11) and the CLAUDE.md security design. No code or tests were changed. All runs were in a separate worktree (`/tmp/rev-f1` at `6d327de`), not in the repo's `dist/`.

## What I ran

| Command | Result |
| --- | --- |
| `node build.mjs` (worktree) | pass: 23 files in `dist/site/`, `dist/lib/dcc-rules.mjs`, `dist/builder.html`, `dist/tracker.html` |
| `npm run test:unit` | pass, 677 tests per gate; coverage gates (rules, play, samples, access, headers, index) all pass |
| `npm run lint` | pass (ESLint, Prettier, ruff, content check 0 matches) |
| `tests/e2e/builder/test_builder.py --base-url http://localhost:8791/builder/` (served mode, `serve.py`) | PASS 877, FAIL 0 (276 s) |
| Same tests in a copy **without `vendor/node_modules`** (what CI step 2 has) | `f1-build.test.mjs` and `vendor-versions.test.mjs` fail (see H1) |
| Mutation A: CSP without the `sha256-` style source, builder part `goldens-1200` served | the `F1-AC7 … zero securitypolicyviolation events` check still **passes**; only the console-error list catches it (see M2) |
| Mutation B: `allowPdfClone` no-op (no `default` policy in the clone frame) | PDF export fails ("The PDF couldn't be made here"), `A6-AC1 … PDF saved` FAILs: the remedy is needed and is tested |
| `node -e` hash of html2canvas 1.4.1's pseudo-hide `<style>` text, from the vendored file | `sha256-UP0QZg7irvSMvOBz9mH2PIIE28+57UiavRfeVea0l3g=`, matches `headers.js` and E1-AC1 |
| `wrangler dev -c wrangler/demo.json --local` (APP=holding), by hand | `/` 200 holding page; `/maintenance.html`, `/site.css`, `/fonts/OFL.txt` 200; `/index.html`, `/holding.html`, `/holding`, `/builder`, `/builder/`, `/builder/index.html`, `/tracker/`, `/js/dom.js`, `/maintenance`, `/fonts/..%2fbuilder%2findex.html`, `/fonts/%2e%2e/builder/` all 404 |
| Same with `--var APP:demo` | `/` home, `/builder/`, `/tracker/`, `/js/dom.js` 200; `/builder` 307 to `/builder/`; `/p/abc` 404 |
| A temp `dist/site` with the game's full title in the builder `<title>`, then `node scripts/check-content.mjs dist/site` | exit 0, 0 matches (see M3) |

## Findings, highest severity first

### H1 (high): CI step 2 will fail, so nothing after it runs and F1 can't reach staging

- **Where:** `.github/workflows/ci.yml:48-63` (job `unit`). The job runs `npm ci` at the root only; it never runs `npm ci` in `vendor/`.
- **What:** `npm run test:unit` runs every `tests/unit/*.test.mjs` under each coverage gate. Two of them now need `vendor/node_modules`: `tests/unit/f1-build.test.mjs` (runs `node build.mjs`, which exits with "missing vendor/node_modules/…: run (cd vendor && npm ci) first") and `tests/unit/vendor-versions.test.mjs` (tests 2, 5, 6, 7 read the installed libraries). The commit adds the vendor install to `build`, `browser` and the header scan, but not to `unit`.
- **Reproduced:** in a copy of `6d327de` with no `vendor/node_modules`, `node --test tests/unit/f1-build.test.mjs tests/unit/vendor-versions.test.mjs` fails on every build test and on 4 vendor tests. The branch hasn't been pushed, so no CI run shows it yet (last runs listed by `gh run list` are on `main`, before this commit).
- **Impact:** `2 Unit tests and coverage` fails on the PR, and every later job (build, browser, CodeQL, audit) is skipped. `CI passed` fails, so the PR can't merge and staging (F1-AC11) never deploys.
- **Fix:** in the `unit` job add `cache-dependency-path: package-lock.json vendor/package-lock.json` to `setup-node` and `- run: npm ci --no-audit --no-fund --ignore-scripts` with `working-directory: vendor` before `npm run test:unit`. Push the branch and confirm the full pipeline goes green before asking for sign-off.

### M1 (medium): nothing enforces F1-AC11 ("demo and table keep `APP=holding`")

- **Where:** `wrangler/demo.json` and `wrangler/table.json` (`vars.APP: "holding"`), `tests/unit/worker-config.test.mjs` (no `APP` assertion), `scripts/scan-headers-local.sh:35` (checks only `/`, `/site.css`, `/fonts/OFL.txt`, `/missing`).
- **What:** the routing code is correct and fails safe (see "Checked and fine"). But the only thing keeping the tools off the public demo and the table until the GM's release is one string in two config files. No test pins it. A change of `demo.json` to `"APP": "demo"` (or deleting staging's `APP`, which silently turns staging into holding) passes lint, unit tests, the dry-runs and the header scan. It ships on the next tag once the GM approves a release that seems unrelated. The deploy smoke test checks headers only, so it can't see the difference either.
- **Fix:** add to `worker-config.test.mjs`: `demo.vars.APP === 'holding'`, `table.vars.APP === 'holding'`, `staging.vars.APP === 'demo'` (citing F1-AC11, to be changed on purpose at the release). In `scan-headers-local.sh`, also expect 404 on the demo for `/builder/`, `/tracker/` and `/js/dcc-rules.js`, so the real assets binding in workerd is checked too.

### M2 (medium): the served-mode "zero securitypolicyviolation events" check can't see the PDF clone frame, where the violations happen

- **Where:** `tests/support/common.py:72-74` (`CSP_INIT`, a `document` listener added by `add_init_script`) and `served_checks()` at `common.py:143`.
- **What:** F1-AC7 says served mode "fails on any `securitypolicyviolation`". The only CSP-sensitive code in F1 runs inside html2canvas's hidden same-origin iframe. html2canvas calls `document.open()`/`write()` there, which removes all event listeners on that document, and the violation event fires on the iframe's document, not the top page's. So the `F1-AC7 … zero securitypolicyviolation events` check is blind exactly where F1-AC5 needs it.
- **Reproduced:** with the `sha256-` source removed from the CSP (mutation A), every PDF export logs "Applying inline style violates … 'style-src 'self''", yet `PASS F1-AC7 part goldens-1200: zero securitypolicyviolation events`. The run still fails overall only because N8 (zero console errors) collects iframe console messages. That backstop is indirect. It depends on Chrome logging the violation as a console error and on the N8 filter (`'net::' not in m.text`) staying as it is. The tracker suite has the same blind spot for any future frame.
- **Fix:** in `served_checks`, also count every console message from any frame whose text matches `Content Security Policy|Trusted Type` (collect them in `setup()` with `ctx.on('console')` or per page) as a CSP violation. Or, in the html2canvas wrapper the builder test already installs, re-attach the listener to `iframe.contentDocument` after `onclone`. Keep mutation A as a regression test: removing the hash must fail the F1-AC7 check by name.

### M3 (medium): F1-AC9 "no game name" on the served pages is not tested; the content check allows the full title

- **Where:** `tests/e2e/site/test_site.py:186` (docstring: "The game's name is caught by the content check … its title's last word is on content/denylist.json"), `content/denylist.json:11-14` (allow phrase for the full title).
- **What:** the denylist *allows* the three-word title phrase (kept for the open item on page metadata). It blanks the phrase before the denied character name is matched, so the title passes the check anywhere, `dist/site` included. Today's served pages don't carry it (checked: `grep` over `dist/site` finds nothing). But no test fails if it comes back (for example through a template edit or a `<meta>` copied from the single-file pages, which the decisions say may keep theirs).
- **Reproduced:** a temp `dist/site` with the title added to `builder/index.html`'s `<title>` gives `content check: 0 match(es)`, exit 0.
- **Fix:** in `t_f1_static`, assert that no served `.html` (and no `dist/site` file outside `vendor/`) contains the title phrase, case-insensitively. Correct the docstring. When the GM decides the open item, the same test can carry the decision.

### L1 (low): the `dcc-html` policy is an identity function, and the CSP has no `trusted-types` directive

- **Where:** `src/shared/dom.js:25-27` (`createHTML: function (markup) { return markup; }`), `src/worker/headers.js` (no `trusted-types`).
- **What:** this matches the interface as written, and all markup reaching `DCCDom.html` is built with the pages' `esc()` helpers (I diffed both page scripts against their stage 1 inline versions: the changes are mechanical, `innerHTML =` → `html()` and `style=` → utility classes, and no escaping changed). So it isn't a bug. But Trusted Types adds auditing, not protection: any string passed to `DCCDom.html` (a global) is trusted. Without a `trusted-types` directive, any same-origin script (the vendored jsPDF or html2canvas, or a future dependency) may create any policy, including a permissive `default` in the main page, which would silently neutralise TT for every sink. Script injection itself is still stopped by `script-src 'self'`, so the remaining exposure is markup injection.
- **Fix (defence in depth):** (a) add `trusted-types dcc-html default` to E1-AC1, which the spec's decisions already allow. (b) In `dom.js`, install a deny-all `default` policy in the main window at load (`createHTML: () => null`), so nothing else can claim it there; the clone frame keeps its own. (c) Optionally have `createHTML` throw on `<script`, `<iframe`, `<object` or `javascript:` in markup, which costs nothing and backs up F1-AC2 at run time.

### L2 (low): `build.mjs`'s served-HTML guard has gaps

- **Where:** `build.mjs:71`, `build.mjs:78`.
- **What:**
  - `/\bsrc\s*=/` also matches `data-src=`, so `<script data-src="x">…inline…</script>` passes as "not inline".
  - The URL check captures nothing when the value starts with a space (`href=" https://x"`), and doesn't treat `/\host` (which browsers read as `//host`) as another origin.
  - `srcset`, `xlink:href` and `<meta http-equiv=refresh content="…url=…">` aren't checked.

  The CSP still blocks all of these at run time, and the HTML is our own, so the risk is low. But the guard is meant to fail the build first.
- **Fix:** use `/\ssrc\s*=/`; trim the captured value and treat a leading `\` or `/\` as another origin; add `srcset`, `xlink:href` and the `http-equiv=refresh` content to the list. `test_site.py`'s `scan_html` has the same patterns worth mirroring.

### L3 (low): the "Lee Driscoll" allow applies to every file, not just the vendored jsPDF

- **Where:** `content/denylist.json:16`.
- **What:** the allow masks the denied surname everywhere: any page, test or sample could use the character's surname after that first name and pass C2. The reason given covers only `dist/site/vendor/jspdf.umd.min.js`.
- **Fix:** don't scan third-party bytes. Add `dist/site/vendor` to `exclude` (the files are already pinned byte-for-byte by `vendor-versions.test.mjs` and audited), and drop the allow. Or support a per-file `allow` with a `path` and use that.

### L4 (low): file mode accepts either a download or the stage 1 "isn't available" message

- **Where:** `tests/e2e/builder/test_builder.py:1219-1250`.
- **What:** F1-AC6 says that without `window.claude`, the page saves through `Blob` and `<a download>`. File mode passes on `downloaded or explained`, so a regression that drops `blobSaver` passes file mode (served mode catches it). The other half of AC6 ("with `window.claude` present the page behaves as today", including the "isn't available" message when `use('downloads')` gives nothing) has no test now that the no-stub context always downloads.
- **Fix:** require `downloaded` in both modes, since the single-file page is built from the same `builder.js`. Add a file-mode context whose `window.claude.use` resolves `null`, and expect the "isn't available" message.

### L5 (low): no unit test for `DCCDom`, and the CSP hash isn't tied to the vendored file

- **Where:** `src/shared/dom.js` (no test imports it, though it `module.exports`), `src/worker/headers.js` `PDF_CLONE_STYLE_HASH`.
- **What:** the security-relevant contracts are only exercised indirectly by the builder browser suite: `scriptUrl` refuses anything but the two paths, `cloneOnly` passes only `CLONE_DOC`, and `allowPdfClone` acts only on iframes with class `html2canvas-container` and never replaces an existing `default`. The spec puts `dom.js` under browser coverage from F4, so this isn't required yet.
- **Fix:** add a small `node:test` file:
  - `scriptUrl('/vendor/x.js')` and `scriptUrl('//evil/vendor/jspdf.umd.min.js')` throw;
  - `cloneOnly` gives `null` for `CLONE_DOC + ' '` and for `'<img src=x onerror=…>'`;
  - `allowPdfClone` with a fake `win` adds the policy only for the class and is idempotent.

  Also add a test that recomputes the `sha256-` from the pseudo-hide text in `vendor/node_modules/html2canvas/dist/html2canvas.min.js`, so a library bump fails with a clear message instead of an N8 console error.

### L6 (low): docs still call `vendor/` test-only

- **Where:** `CLAUDE.md:103` and `:113`.
- **What:** the PDF libraries in `vendor/` are now served to users from `dist/site/vendor/`. That makes `vendor/package-lock.json` a production dependency: Renovate rules, audit severity and review of bumps should treat it that way.
- **Fix:** reword both lines. Note in `.github/settings/README.md` (Renovate) that `vendor/` bumps need a PDF export check and, for html2canvas, a new CSP hash.

## Checked and fine

**APP routing (`src/worker/index.js`):**
- Anything other than exactly `demo` (missing, `''`, `Demo`, `demo `) is the holding app. That's fail-safe and unit-tested for each spelling.
- The order is unchanged: SITE, Access (table and staging), method, maintenance, then APP. So E2 and E3 apply on every route, and the holding app sits behind Access on the table (tested: 403 with no asset fetch).
- The holding app answers only `/` (from `/holding.html`), `/maintenance.html` and the `MAINTENANCE_FILES` regex (`site.css`, `favicon.svg`, `fonts/<one segment>`). Everything else gets a generic 404 with the E1 headers.
- The regex runs on the normalised pathname, and the encoded-traversal attempts I tried in workerd got 404. `/index.html` (now the home page with the tool links) and `/holding.html` are 404 on the holding app.
- Pages are fetched with a bare `Request` (method only). That avoids the `html_handling` 307 and was confirmed in `wrangler dev`.
- `run_worker_first: true` is unchanged in all three configs, so no file in `dist/site` bypasses the Worker.

**`DCCDom.allowPdfClone` (`src/shared/dom.js:57-93`): as narrow as claimed.**
- The `default` policy is created in the clone iframe's realm only, never in the main window.
- It is created only for an iframe whose class contains `html2canvas-container`, and only if that frame has no default policy yet.
- It defines only `createHTML`, which passes the single exact constant `<!DOCTYPE html><html></html>` and returns `null` for anything else (so the sink throws). There is no `createScript` or `createScriptURL`, so script sinks in that frame stay blocked.
- Abusing it needs script already running in the page, which has full power anyway; user text can't create such an iframe, because it is escaped. The getter wrap stays installed for the page's life, but has no effect on other iframes.
- Mutation B shows it is needed, and the served suite shows PDF export works under the real headers.

**CSP change:**
- The single `sha256-` source is exactly the hash of html2canvas 1.4.1's constant pseudo-hide `<style>`. I recomputed it from the vendored file.
- There is no `'unsafe-inline'` or `'unsafe-eval'`. E1-AC1, `headers.js`, the unit fixtures and `check-headers.mjs` (which imports `securityHeaders`) agree.
- The hash allows that exact harmless stylesheet text on every page and site, nothing more.
- This change loosens the E1 header contract, made under the lead's standing authority: worth naming to the GM at sign-off.

**ESLint sinks (`eslint.config.mjs`):**
- `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `srcdoc`, `document.write`/`writeln`, `setAttribute('src'|'srcdoc')`, `createContextualFragment` and `parseFromString` are refused everywhere in `src/` except `dom.js`.
- Any `.src` assignment or `Object.assign({src})` is refused in page code.
- The fixtures test each sink against every page file, plus an allow control on `dom.js`.
- Remaining holes are things runtime TT already blocks (for example `Object.assign(el, { innerHTML })`), so not a finding.

**Pages:**
- No `style=` or `on*=` in rendered markup. The bar widths go through `style.setProperty`, and the PDF's health-bar colours moved to `nth-child` rules in `pdf.css`.
- The PDF libraries load only through `DCCDom.loadScript`, from `/vendor/`.
- `blobSaver` is used only when `window.claude` is absent.
- Samples now come from `DCCSamples.DRAFTS`, deep-copied per use; the golden test decodes all three to the stage 1 crawlers.

**`build.mjs`:**
- Clears `dist/site` and `dist/lib` first.
- Copies files byte-for-byte and joins the rules modules unchanged and in order.
- `dist/lib/dcc-rules.mjs` adds only the export line, and lives outside `dist/site`, so it is never served.
- Vendor files are byte-identical (tested).
- The single-file pages use `split`/`join` (so `$` sequences are safe), refuse `</script`, `<!--` and `</style` in inlined text, and fail on any leftover root-relative URL.
- The served-HTML guard works for the current tree (L2 lists its gaps).

**Workflows:**
- The vendor install was added to `build`, the header-scan job and both deploy jobs. It uses `--ignore-scripts`, a lockfile-pinned `npm ci`, and no new secrets or permissions.
- `vendor/` is audited in step 6.
- The served-mode browser step has no `${{ }}` in `run:` other than through `env:`.
- Deploys still build from source at the checked-out commit.

**Tests:** broad and well aimed.
- Routing covers demo/staging × APP=demo, demo/table × APP=holding, maintenance, method, Access and unknown APP values.
- Build output, fonts, vendor identity, samples golden, ESLint sinks, the served suites for builder and tracker, and site pages at 390/1200 in light and dark with axe.
- Weaknesses are H1 (CI wiring), M1-M3 and L4-L5 above.

## Open questions for the lead/GM

1. M3: until the open item on the game's title is decided, should the served pages be tested for its absence, as F1-AC9 says? (I recommend yes.)
2. L1: add `trusted-types dcc-html default` to E1-AC1 now? The decisions already allow it.
3. The `sha256-` style source widens E1-AC1. It's within the spec's stated remedies, but the GM may want to see it named at sign-off.

## Summary

1 high, 3 medium, 6 low.

- **H1:** CI's unit job doesn't install `vendor/`, so the new build and vendor unit tests fail in step 2, which blocks the whole pipeline and the staging deploy.
- **M1:** nothing tests that demo and table keep `APP=holding` (F1-AC11).
- **M2:** the served-mode CSP-violation check is blind inside html2canvas's clone iframe, where the only F1 violations can happen; a missing hash is caught only indirectly by the console-error check.
- **M3:** "no game name on the served pages" (F1-AC9) is untested, and the content check allows the full title.

The routing is correct and fails safe. The `default` Trusted Types policy is confined to the clone frame and the one constant. The CSP hash is exact, and there is no `unsafe-inline` or `unsafe-eval`. The served builder suite passes 877 of 877.
