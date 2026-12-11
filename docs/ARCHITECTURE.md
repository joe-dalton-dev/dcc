# Architecture and contracts

This file is the contract between agents. The test writer and the builder work in parallel from it, so neither may change it. If something here is wrong or missing, stop and report it to the lead.

## Repository layout

```
docs/SPEC.md            requirements and acceptance criteria (AC)
docs/RULES.md           rules summary (project docs 01–12 are the full source)
docs/ARCHITECTURE.md    this file
docs/PROCESS.md         how agents work
src/rules/rules.js      ONE shared rules module (A8)
src/builder/index.html  builder page template
src/tracker/index.html  tracker page template (workstream B)
build.mjs               node build.mjs → dist/builder.html, dist/tracker.html
dist/                   built single-file pages (git-ignored; always rebuilt)
tests/unit/*.test.mjs   node --test, against src/rules/rules.js
tests/e2e/builder/      Playwright (Python, sync API) against dist/builder.html
tests/e2e/tracker/      Playwright against dist/tracker.html (workstream B)
tests/support/common.py shared Playwright setup (fonts, PDF libs, downloads stub)
scripts/test.sh         builds, then runs every suite; exit code 0 only if all pass
scripts/check-content.mjs  content denylist check (spec C2); reads content/denylist.json
content/denylist.json   the game's names that must not appear (lead-owned data, spec C2)
reports/                JSON results written by test runs (git-ignored)
prior-art/              the published v1 builder and the lead's draft patch: reference only
vendor/node_modules     html2canvas 1.4.1, jspdf 4.2.1, axe-core, @fontsource fonts (for tests only)
```

Ownership: the test writer writes only under `tests/`. The builder writes only `src/`, `build.mjs` and `scripts/`. Nobody but the lead runs `git commit`.

## Build

- Since Phase 2 slice F1 (spec F1-AC1), `node build.mjs` writes the served tree `dist/site/`: `index.html` (home), `builder/` and `tracker/` (each `index.html` plus its own CSS and JS files), `js/dcc-rules.js` (`rules.js`, `play.js` and `samples.js` joined unchanged; F2 adds `actions.js`), `fonts/`, and `vendor/` (html2canvas 1.4.1 and jsPDF copied byte for byte from `vendor/node_modules`). It also writes `dist/lib/dcc-rules.mjs` for Node and the Worker. Run `(cd vendor && npm ci)` first.
- Served pages have no inline script or style, no `style=` or `on*=` attributes and no URL to another origin; the build fails if one appears. Markup goes through `DCCDom.html` (`src/shared/dom.js`, Trusted Types policy `dcc-html`), and ESLint refuses the raw HTML sinks in page code.
- `dist/builder.html` and `dist/tracker.html` are still built as single-file test pages (CSS and page JS inlined, fonts and PDF libraries loaded from `site/` beside them) so the stage 1 file-mode suites keep running. The browser suites also run in served mode against `dist/site` with the demo headers (`tests/support/serve.py`, `--base-url`).
- Downloads: with `window.claude` present the page uses `window.claude.use('downloads')` as v1 did; without it the PDF is saved through a Blob and `<a download>`. Never rely on `localStorage` without try/catch.

## Rules module contract (`src/rules/rules.js`)

Plain ES2019 script, no imports. It defines one global and also supports Node:

```js
var DCCRules = (function () { /* ... */ return { /* API below */ }; })();
if (typeof module === 'object' && module.exports) module.exports = DCCRules;
```

The builder page keeps its own UI code but takes ALL rules data and rules logic from `DCCRules` (A8). Values and behaviour must equal v1 (`prior-art/builder-v1-published.html`) except where the spec changes them.

### Data (same content as v1's constants)

| Name | v1 name | Shape |
|---|---|---|
| `STATS` | `ST` | `['STR','INT','CON','DEX','CHA']` |
| `STAT_NAMES` | `SN` | `{STR:'Strength',…}` |
| `ARRAY` | `ARR` | `[6,5,4,3,2]` |
| `ERAS_HUMAN`, `ERAS_ANIMAL` | `ERAH`, `ERAA` | `[{g,rk,t,q}]` ×4 |
| `LIFE_HUMAN`, `LIFE_ANIMAL` | `LPH`, `LPA` | `[stage][bg] = [name, [skill, skill, skill]]` |
| `SKILLS` | `SKD` | `{name: [stat, kind, check, attack?]}`, attack = `[range, baseDie, dmgType, dmgStat]` |
| `SPELLS` | `SPD` | `{name: [mana, range, baseDie, dmgType, aiFavor]}` |
| `WEAPONS`, `FISTS` | same | arrays of skill names |
| `ANIMAL_NATURAL` | (inline) | `['Bite','Back Claw']` |
| `ANIMAL_ONLY` | same | array |
| `AI_FAVOR` | `AIF` | `{skill: n}` |
| `NOTES` | `NOTES` | `{skill: [what, rank5]}` |
| `QUESTIONS`, `MEASURES`, `PASS` | `Q`, `RQ`, `PASS` | as v1 |
| `RANK_DIE` | (in `rankDie`) | `[[1,'1'],[3,'1d2'],[5,'1d4'],[7,'1d6'],[9,'1d8'],[11,'1d10']]` upper bound → die; the ONE place Table 14 lives |
| `UNTRAINED_NOTE` | new | the single untrained-skills sentence block shown on preview, text sheet and PDF (A3) |

### Functions (crawler draft `p` has v1's draft shape: `{m, an, sp, sz, a, ra, lp, ord, cb, n, no, pr, t, l, r, cl, pk, od}`)

| Function | Returns |
|---|---|
| `modOf(score)` | integer modifier (Table 1) |
| `fmtMod(score)` | `'+3'` |
| `rankDie(rank)` | `'1'`, `'1d2'`, `'1d4'`, … from `RANK_DIE` |
| `eras(p)`, `lifeTables(p)` | human or animal set |
| `lean(p)`, `autoOrder(p)`, `order(p)` | as v1 |
| `stats(p)` | `{STR:6, INT:5, CON:4, DEX:3, CHA:2}` style |
| `lpSkills(p)`, `skills(p)` | skill objects as v1: `{n, st, kind, ck, rk, src, atk?, sp?, bk?, note?}`; `skills(p)` always ends with Heal |
| `heldOutside(p, stage)` | `Set` of lower-case skill names the crawler holds outside life path `stage` (other stages + a non-spell combat pick) |
| `clash(p, stage, bg)` | names (as printed in the table) of that background's skills already held outside `stage` |
| `deadEnd(p, stage, bg)` | `clash(...).length >= 2` |
| `stageWarning(p, stage)` | true if the stage's chosen background is a dead end, or one of its picked/custom skills is also held outside the stage |
| `dodgeRank(skillList)` | Dodge rank or 0 |
| `derived(p)` | `{level:1, floor:1, slotValue, health, maxMana, dexMod, dodge, evadeBonus /* dexMod + dodge */, dr:0, move:20, step:10, aiFavor /* human 1, animal 0 */, size}` |
| `attackLine(skill, statsObj)` | `{hit, dmg, rng, extra}` exactly as v1 `attackLine` |
| `problems(p)` | array of strings as v1, plus a clash message per `stageWarning` stage that contains the words "No double dipping" |
| `encode(p)` | `'DCC5.' + base64(JSON)` as v1 `enc(pick(p))` |
| `decode(code)` | draft object as v1 `dec`; throws `Error('old')` for a non-`DCC5.` prefix and another Error for bad data |

## Builder DOM contract (tests depend on these)

Keep every id, class and `data-*` attribute that v1 has. New or changed markup:

- Life path background buttons `#card .bgs [data-bg]`: a dead-end background has the `disabled` attribute (unless it is the currently selected one) and contains the text `Not available: you already have X and Y` (the clashing names joined with " and ").
- A skill button `[data-pk]` held outside the stage is disabled (v1 behaviour) and says `you already have this`.
- Pips `#pips [data-go]`: a life path stage with `stageWarning` gets class `bad`, and its `aria-label` ends with `, needs attention`.
- A stage card with `stageWarning` shows one `.warn` element.
- Roll button `[data-roll]`: picks uniformly among non-dead-end backgrounds; if none, selects nothing and shows a `.note` containing `Every background here clashes`.
- Combat step: for an animal, the top options are exactly `[data-cb="nat"]` ("Tooth and claw") and `[data-cb="spell"]` ("Magic"); natural weapons are `[data-fs="Bite"]` and `[data-fs="Back Claw"]`. Any combat option already held from the life path is disabled and says `already have this`. The note under the natural weapons contains `GM ruling`.
- Preview `#card .pv`: header shows `Level 1`; the Evade box shows `d20 +N` or `d20 +N +R Dodge`; one element `#untr` holds `UNTRAINED_NOTE`.
- Text sheet (Copy character sheet): line starts `Level: 1 `; Evade line `Evade: d20 +N (DEX mod) +R Dodge + 0 buffs   Move: 20   Step: 10` (the ` +R Dodge` part only when R > 0); a final line starting `Untrained skills: `.
- PDF page: Level field shows `1`; the Evade "Buffs" field shows `R Dodge` when R > 0; the footer strip includes an `Untrained` cell with the short note.
- Party table: each crawler's tag line includes `Level 1`. `#paste` placeholder starts `DCC5.`.
- GM rules tab `#v-rules`: does not contain `Animal crawlers and the rolled-stats option aren't built in`.
- Test hook: the page exposes `window.DCCRules` (it's the module global) and `window.__dccBuilder = { draft: () => dr, party: () => party }`.

## Test conventions

- E2E tests are plain Python scripts (`python3 tests/e2e/builder/test_*.py dist/builder.html`), Playwright sync API, headless Chromium. Use `tests/support/common.py` `setup(context)` so fonts, PDF libraries and the downloads stub work offline. The stub collects saved files in `window.__saved` as base64.
- Every check is named with its AC id first, e.g. `A1-AC4 roll never lands on a dead end`.
- Each script prints one `PASS`/`FAIL` line per check, writes `reports/<script-name>.json` as `{"suite": ..., "passed": [...], "failed": [{"id": ..., "detail": ...}]}`, and exits non-zero if anything failed.
- Viewports: 1200×900 and 390×800 (N1). Collect `pageerror` and console errors (except `net::` resource errors) and fail N8 on any.
- Randomised tests use a fixed seed printed at the start.
- Unit tests: `node --test tests/unit/`, using `node:test` and `node:assert/strict`, `require('../../src/rules/rules.js')` via `createRequire`.

## Content check contract (`scripts/check-content.mjs`, spec C2)

Node ES module, no dependencies, no network.

```
node scripts/check-content.mjs [--denylist <file>] [--root <dir>] [path ...]
```

- Defaults: `--root` is the repository root, and `--denylist` is `<root>/content/denylist.json`. A `--denylist` value given on the command line is relative to the current directory. With no paths, it scans the denylist's `scan` list. Scan paths are relative to `--root`.
- `exclude` always wins. An excluded path is never read, even when it is passed directly as an argument.
- A term is printed as the denylist writes it, not as found in the file.
- Word characters are Unicode letters, marks and digits. Anything else, including `_`, `-` and `.`, is a boundary, and so is a change from a lowercase to an uppercase letter (camelCase). Plural and possessive endings, separators and apostrophes follow spec C2-AC2.
- A path may be a directory, which is walked recursively, or a file. `exclude` prefixes, relative to `--root`, are never read.
- Each match prints one line to stdout: `<path relative to root>:<line>:<column>: "<term>" (<category>)`, with 1-based line and column.
- Skipped scan paths print `skipped (missing): <path>`, and skipped symbolic links print `skipped (symlink): <path>`. Symbolic links are never followed.
- `scan`, `exclude` and `only` paths are normalised (`./x/`, `/x/`, `x` and `x/y/..` all mean `x`). An `exclude` that normalises to the whole root, or a scan path outside `--root`, is a denylist or usage error (exit 2). In the denylist, a leading `/` means "from the root". On the command line, an absolute path is a real filesystem path: inside `--root` it is used, and outside it is an error.
- Text extensions are listed in spec C2-AC5, matched case-insensitively.
- The last line is a summary: `content check: <n> match(es) in <files> file(s), <scanned> file(s) scanned`.
- Exit codes: 0 when there are no matches, 1 when there is at least one, and 2 on a usage or denylist error, with the message on stderr.
- Denylist JSON:
  - `version` (1);
  - `scan` (paths);
  - `exclude` (path prefixes);
  - `allow` (`[{phrase, why}]`);
  - `entries` (`[{term, category, source?, only?}]`).

  Extra keys are ignored: for example, `left_out` lists terms deliberately not denied, with their reasons. `only` holds path prefixes, relative to `--root`. A missing or empty `entries` list is a denylist error (exit 2).
- npm script `check:content` runs it with the defaults. `npm run lint` includes it.

## Coverage gate contract (`scripts/coverage.mjs`, plan "Testing in the pipeline", step 2)

Node ES module, no dependencies, no network. It wraps Node's built-in test coverage, so that a coverage threshold can never pass by accident.

```
node scripts/coverage.mjs --file <path> --lines <n> --branches <n> [--tests <file> ...]
```

- `--file`: the one source file whose coverage is enforced, relative to the current directory. It is normalised (`./src/a.js`, `src//a.js` and `src/x/../a.js` all mean `src/a.js`). If it does not exist, the gate prints `coverage gate: <path> not found` to stderr and exits 2. It never passes on a missing file.
- If the test run passes but no test loaded the file, so that the coverage report has no entry for it, the gate prints `coverage gate: <path> was not loaded by any test` to stderr and exits 1. A file no test loads never passes as "100%".
- `--lines`, `--branches`: whole numbers from 0 to 100. Missing or invalid values exit 2.
- `--tests`: the test files to run, which may be repeated. The default is every `tests/unit/*.test.mjs`. If no test file is found, it exits 2.
- Otherwise it runs `node --test --experimental-test-coverage --test-coverage-include=<file> --test-coverage-lines=<n> --test-coverage-branches=<n> <tests>` and passes the output through. It exits 0 only when every test passes, both thresholds are met, and the file was loaded. Otherwise it exits non-zero.
- Its first line is `coverage gate: <path> lines >= <n>% branches >= <n>%`.
- The thresholds live in `coverageGates` in `package.json`, the one list CI enforces (see below). Lowering one needs the GM's approval, recorded in the PR.

### One run for every gate (`scripts/coverage-all.mjs`, 11 Dec 2026)

Running `scripts/coverage.mjs` once per file ran the whole unit suite once per gated file (eleven times, about five minutes on two cores). `npm run test:unit` now runs the suite once and checks every file from the same coverage report (about 30 seconds). Tests: `tests/unit/coverage-all.test.mjs`.

```
node scripts/coverage-all.mjs [--config <json-file>] [--tests <file> ...]
```

- The gates are `coverageGates` in `package.json`, an array of `{"file", "lines", "branches"}`, or the same array in a `--config` file. This is the only list of thresholds: the per-file `test:unit:*` scripts were removed, so a new gate is added here or not at all. `tests/unit/coverage-all.test.mjs` fails if any agreed gate is missing or lower; a new gate goes in both `coverageGates` and that test's list.
- Usage errors exit 2 with `coverage gate: ...` on stderr: an unknown argument, a missing or invalid config, an entry without `file`, `lines` or `branches`, a threshold that is not a whole number from 0 to 100, a gate file that does not exist (`coverage gate: <path> not found`), a file listed twice, or no test files.
- It runs `node --test --experimental-test-coverage` once, with one `--test-coverage-include` per gate file, and an lcov reporter to a temp file. Each file's line and branch percentages come from its lcov records (`LH/LF`, `BRH/BRF`; none found counts as 100%). A file with several records (a test imported it again under another URL, such as with a query string) has them added together, as Node's own check does. A record missing any of the four counts fails the run.
- Output: first line `coverage gate: <N> files, one test run`, then one line per file ending in `PASS` or `FAIL`. A file with no lcov record prints `coverage gate: <path> was not loaded by any test` and fails.
- It exits 0 only when every test passed, every file was loaded and every file met both thresholds.
- To check one module on its own, run `node scripts/coverage.mjs --file <path> --lines <n> --branches <n>` (the per-file gate above).
