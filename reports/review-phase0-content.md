# Review: Phase 0, workstream C (content cleanup)

Reviewer, 2026-12-10. Diff reviewed: `git diff ci/pipeline...content/cleanup` (commits 531e038..c899ff7). I did not write any of this work. Every experiment ran in `/tmp` copies (`/tmp/rc`, `/tmp/rc-ci`, `/tmp/rc-cl`). In the worktree I only ran the commands the lead listed; they write to git-ignored `dist/` and `reports/`. `git status` is clean.

Reviewed against: SPEC C1 and C2, the ARCHITECTURE "Content check contract", and the GM decisions in CLAUDE.md.

## Verdict

- No blockers.
- C1 is done correctly:
  - the potions are gone from code, the built pages and tests;
  - the heal and mana caps, "ask before healing the dead" and "1 slot ends Dying" are intact;
  - every removed test check is a potion check.
- C2 meets the letter of the spec and the contract, and passes on the repository. But its whole-word matching lets realistic forms of real game names through:
  - plurals;
  - camelCase identifiers;
  - typographic apostrophes and `&nbsp;`.
- The denylist leaves out several distinctive names at no cost.
- Game item names are still in the public repository, outside the paths the check scans.

| Severity | Count |
|---|---|
| Blocker | 0 |
| Major | 4 |
| Minor | 6 |
| Note | 9 |

---

## Major

### M1. Plurals of denied terms are not matched
- **Where:** `scripts/check-content.mjs:38-44` (`wordRegex`); `content/denylist.json` entries.
- **Problem:** whole-word matching means "Goblin" does not match "Goblins", and "Kobold" does not match "Kobolds". The same goes for "Healing Potions", "Werehounds", "Tusklings", "Troglodytes", "Brood Guardians", "Scatterers" and so on.
  - The denylist already knows this: it adds plurals by hand for a few terms ("Bogbrick"/"Bogbricks", "Crawler Biscuit"/"Crawler Biscuits", "Riff Rougher"/"Riff Roughers", "potion"/"potions").
  - It does not do so for the other ~110.
- **Why it matters:** an encounter note or sample text written in the plural ("three Kobolds") is the most natural way a monster name gets in. Today it passes with exit 0.
- **Reproducer:** in `/tmp/rc`, with entries `Goblin` and `Kobold`, a file holding `three Goblins and two Kobolds` gives `0 match(es)`, exit 0.
- **Fix (pick one):**
  - Let `wordRegex` accept an optional plural or possessive suffix (`(?:s|es)?` before the trailing boundary). Check the false positives with the probe in the Evidence section; "Rat" is already left out.
  - Or generate the plurals into the denylist.
  - Either way, add a fixture test.
  - This is a spec gap too: C2-AC2 says nothing about inflections, so the lead should settle it in the spec.

### M2. camelCase and joined identifiers are not matched
- **Where:** `scripts/check-content.mjs:30,38-44`; SPEC C2-AC2.
- **Problem:** a letter on either side blocks a match, so identifiers in code are invisible.
  - Real evidence: I ran this check with the real denylist over ci/pipeline's sources. It flagged lines 1071 and 1073 of `src/tracker/index.html`, but not line 1072, `function doPotion(id) {`.
  - Other misses: `carlHp`, `goblinEngineer`, `KoboldRider`, `mordecaiShop`.
  - Multi-word terms joined by `_` are missed too (`princess_donut`), because a space in a term only matches spaces, tabs or hyphens.
- **Why it matters:** code is the very place the check guards (`src/`, `dist/`), and identifiers are how names enter code.
- **Reproducer:** `/tmp/rc/t/camel.txt` holding `const carlHp = 1; const goblinEngineer = 2; class KoboldRider {}` and `/tmp/rc/t/under.txt` holding `princess_donut` both give 0 matches.
- **Fix:**
  - Also treat a lower-to-upper case change as a boundary (split `doPotion` into `do Potion` before matching, keeping columns).
  - Let `_` count as a separator inside multi-word terms.
  - This changes C2-AC2, so it needs a spec line from the lead.

### M3. Distinctive names are left out, though denying them costs nothing today
- **Where:** `content/denylist.json:16-37` (`left_out`).
- **Problem:** `left_out` drops "Jack, Imani, Kevin, Lexis, Tucker, Donut" and "Maestro, Llama, Mimic, Juicer, Hoarder" as common words.
  - I probed each one as a whole word over `src/`, `scripts/`, `tests/` and `dist/`: Donut, Imani, Lexis, Tucker, Kevin, Jack, Maestro, Mimic, Llama, Juicer and Hoarder all have **0 matches**.
  - Only "Ghost" (`.btn.ghost`) and "Rat" ("Gym Rat", the C2 test fixtures) really clash, and those two are rightly left out.
  - "Donut" matters most. It is the game's best-known character after "Carl", and the denylist only catches the full "Princess Donut". A sample or golden cat crawler named "Donut" would pass today.
  - Golden crawler 4 is already a female cat (see N7).
- **Also possibly missing:** these well-known characters from the books are in neither `entries` nor `left_out`: Mongo, Zev, Lucia Mar, Prepotente, Florin, Hekla, Quan Ch, Signet. I can't read docs 06 and 08-11, so I don't know whether those docs name them. The lead should check.
- **Fix:**
  - Deny Donut, Imani and Lexis at least, and the others with no clash. Add an `allow` phrase if a real clash ever appears.
  - Check the candidates above against the docs.

### M4. Game item names remain in the public repository, outside the scanned paths
- **Where:**
  - `design/tracker-mockups.html:580-586`: Healing Potion, Good Healing, Gold Standard, Heal Severe Injury, Mana Potion, Good Mana Refill;
  - `reports/review-B.md:23,28,30,46`;
  - `reports/verify-B2.md:45,96`;
  - `reports/verify-final.md:118`;
  - `docs/SPEC.md:228`: "Healing Potion" in the format example;
  - and `content/denylist.json` itself, which is a public list of about 120 of the game's names.
  - The removed potion code also stays in the public git history.
- **Problem:** C2-AC8 only covers `src/`, `scripts/`, `tests/` and `dist/`, so this is not a spec failure. But CLAUDE.md says "No characters, items or monsters from the game **anywhere**", and on 10 Dec the GM made the repository public.
  - Evidence: `node scripts/check-content.mjs docs design reports prior-art CLAUDE.md build.mjs .github` finds 18 matches in 5 files. `prior-art/` is clean.
- **Fix:** the GM decides. Options:
  - scrub `design/tracker-mockups.html` and the old reports, and add `design`, `docs` and `reports` to `scan`;
  - use a neutral term in the SPEC example;
  - decide whether a public denylist of the game's names is acceptable, or whether it should live somewhere private (for example a CI secret or a private repository).

---

## Minor

### m1. The replacement C1 checks are narrower than C1-AC1 and AC2
- **Where:** `tests/e2e/tracker/test_tracker.py:1652-1655`; `tests/unit/content.c1.test.mjs:30-46`.
- **e2e, C1-AC1:** the exact-set check only collects `button, input, select, textarea`.
  - It **does** catch a new preset `<button>`, with or without a `data-testid`; one with no testid shows up as `(none)`, and duplicates are flagged.
  - It **does not** catch a preset built from another element. The tracker handles clicks on any `[data-act]` (`src/tracker/index.html:1301`).
  - Mutation test in `/tmp/rc-cl`: I added a labelled `<a class="btn" href="#" aria-label="Mana tonic" data-act="mana-full">` to the heal sheet. The whole tracker suite raised nothing against it, C1-AC1 included.
  - A `<div role="button" data-act="heal-apply" data-testid="quick-heal">` beside it was caught only by axe (label-content mismatch), not by C1-AC1.
  - The smoke check in `scripts/smoke_tracker.py` selects `[data-testid]`, so it has the same blind spot for untagged elements.
- **Unit, C1-AC2:** the unit check matches names: export keys against `/potion|drink/i`, and the JSON of exported values against "potion". An exported `HEALS = { tonic: { slots: 5 } }` table would pass.
- **Fix:**
  - In the e2e check, also collect `[data-act], [role=button], a[href], [tabindex]` inside `sheet-heal`.
  - In the unit test, assert DCCPlay's exact set of exported keys (an allowlist), as the e2e test does for testids.

### m2. Multi-word terms miss common separator and apostrophe variants
- **Where:** `scripts/check-content.mjs:38-44`.
- **Missed (all exit 0):**
  - `Princess` + U+00A0 + `Donut`;
  - `Princess&nbsp;Donut` and `Healing&#32;Potion` in HTML;
  - `Gobblin’ Gator` and `Brynhild’s Daughters` with the typographic apostrophe U+2019, which is likely if text is pasted from a doc;
  - `Hide Hitter`, because a hyphen inside a term matches only a hyphen. The spec only says what a *space* in a term matches.
- **Fix:**
  - Normalise each line before matching: NBSP and other `\p{Zs}` to a space, ’ and ‘ to `'`, and decode the common HTML entities.
  - Treat `-` inside a term the same way as a space.

### m3. `only` and `exclude` prefixes are neither normalised nor checked
- **Where:** `scripts/check-content.mjs:98-100,148`; ARCHITECTURE contract.
- **Problem:** an `only` prefix written as `./src/`, `/src/`, `src/../src/` or `src\` never matches, so the entry quietly checks nothing.
  - Reproducer: `/tmp/rc/d2.json` with `"potion"` and those `only` forms, over a file `t2/src/p.js` holding `a potion here`, gives exit 0.
  - Scan paths outside `--root` give `../`-relative paths, which no `only` prefix can match.
- **Symlinks:**
  - A symlink to an excluded folder is read under its own name. `t2/exlink -> ex` reported `t2/exlink/hidden.txt` although `t2/ex` is excluded, which breaks "excluded paths are never read".
  - Symlinks that point outside the root are followed.
  - A symlink loop gives exit 2 (ELOOP), not a false pass.
- **Fix:**
  - Reject (exit 2) `only`/`exclude` values that are absolute or contain `.`, `..` or `\` segments; or normalise them with `path.posix.normalize`.
  - Compare excludes on `realpath`.

### m4. The text-extension list will miss Phase 1 and 2 files
- **Where:** `scripts/check-content.mjs:14-28`; SPEC C2-AC5.
- **Problem:** `.ts`, `.tsx`, `.jsx`, `.htm`, `.jsonc`, `.toml`, `.webmanifest`, `.xml` and `.csv` are skipped. Wrangler configs (`wrangler.jsonc`/`.toml`) and any TypeScript Worker code are coming in Phase 1 and 2.
  - A file of one of those types passed directly on the command line is skipped silently: 0 scanned, exit 0.
  - Uppercase extensions (`.JS`, `.HTML`) and dotfiles with a text extension *are* checked correctly.
- **Fix:** add those extensions to AC5 before Phase 1. A file passed directly with an extension the check doesn't read should give a warning, or exit 2.

### m5. Changed user-facing text now under-states the rule
- **Where:** `src/tracker/index.html:602`.
- **Problem:** "Healing from an ally or a potion ends Dying." became "Healing from an ally ends Dying."
  - B4 and RULES.md say that any heal of 1 slot or more ends Dying, including from an item the GM hands out, which is now healed by amount.
  - The other wording change, the placeholder "vs the goblin" becoming "vs that mob", is fine and minimal.
- **Fix:** "Healing from an ally or an item ends Dying."

### m6. Stale potion references left after the removal
- `tests/unit/play.coverage.test.mjs:7` still says "Potions (DCCPlay.POTIONS, DCCPlay.drink) are deliberately not tested: the GM removes them in Phase 0." This is a test-writer fix.
- `src/rules/play.js:338,544`: `INJURY_NAMES` is still exported, but its only user (`mendInjuries`) is gone. Nothing in `src/` or `docs/` uses it. Either drop it or document it.
- `docs/RELEASE-NOTES.md:35` (B-1.0-rc1: "heal, potions and rests") is history and can stay. The next release note should say that potions were removed (C1).

---

## Notes

- **N1. Unicode lookalikes and encodings slip through.** All of these give a false pass:
  - Turkish İ (`PRİNCESS DONUT`; plain `CARL` is caught);
  - `Princeß Donut`;
  - fullwidth `Ｃａｒｌ`;
  - Cyrillic `Cаrl`;
  - a zero-width space or soft hyphen inside a word;
  - a file encoded as UTF-16.

  These only matter against hostile input; CI checks our own repository, so I'd accept them. If you want, NFKC-normalise each line and strip `\p{Cf}`.
- **N2.** A UTF-8 BOM shifts the reported column by one (`bom.txt:1:2` for a term at column 1). The match itself is found. CRLF line endings and a 4 MB line both work correctly.
- **N3. Duplicates and validation.**
  - A duplicate denylist term prints every match twice and counts it twice. It never causes a false pass, and a duplicate restricted by `only` doesn't narrow the unrestricted one. Consider rejecting duplicates.
  - `version` is not checked.
  - An empty `scan` with no paths exits 2, which is correct but not written in the contract.
  - Regex metacharacters in terms and allow phrases (`C++`, `Mr. X`, `[a-z]+`, `a.b (c)`) are escaped correctly.
  - Overlapping allow phrases behave correctly: `Dungeon Crawler Carl Carl` reports the second "Carl".
- **N4. Phrases that could cause false matches later.**
  - Most likely: "Gold Standard", "Good Healing", "Pet Carrier", "Shadow Boxer" and "Unanswered Prayer" are ordinary English phrases. "Heal Severe Injury" could also turn up in future rules text, and "Meadow Lark" and "Lucky Bastard" are everyday phrases too.
  - Today none of them matches `src/rules/rules.js` or anything else that is scanned.
  - The only overlap with a mechanic is the skill "Goblin Explosives", which is correctly allowed, in both the name and the lowercase description in rules.js.
  - "Gym Rat" (a background) and `.btn.ghost` are why "Rat" and "Ghost" are rightly left out.
- **N5. Questionable denylist labels.**
  - Shows and organisations are labelled `character`.
  - "Ash Cult", "Crimson Spiderlord", "Wire Stalkers", "Rift Leeches", "Blood Farmers" (and possibly "Overcompensating Kobold") are labelled `item` with the item source "docs 08 and 11 §5, §7". They read like groups or creatures. I can't check this against the docs.
  - Only the output label is affected.
- **N6.** The game's title is still in the `<meta>` description of both pages (`src/builder/index.html:7`, `src/tracker/index.html:7`, and dist). It is allowed on purpose, pending the open GM decision, and is consistent with the spec.
- **N7. Sample data looks original.**
  - The builder's SAMPLE crawlers: Dana, Marcus and Sam, each marked "(sample)".
  - The golden crawlers: Rex, Marcus, Sam, Whiskers and Dana.
  - Test names: Rosa, Unfin, and the invented fixture terms Zorbulon, Quaxle Tonic and Glimmerwick.
  - The fixtures are clean: with the real denylist and no `exclude`, `tests/content/fixtures` gives 0 matches.
  - The one I'd flag for the GM: golden crawler 4, **Whiskers**, a female animal crawler (`sp: Cat`, she/her, collar and bell). It isn't named or described like the game's cat, but it is the closest resemblance.
- **N8. Docs accuracy.** These all match the code:
  - SPEC B20 and C;
  - the ARCHITECTURE contract (defaults, `--denylist` relative to the current directory, exclude wins, output format, exit codes, extra keys ignored);
  - RULES.md "Healing items";
  - TRACKER-UI (the heal-sheet testids, the `revive-prompt` row, the workstream C section);
  - the CLAUDE.md map and lint line;
  - `tests/README.md`;
  - CI step 3.

  The only documentation gaps are the ones in M1, M2, m2 and m4, where the spec says nothing.
- **N9. The changed tests, in full.** Comparing `tests/e2e/tracker/test_tracker.py` on ci/pipeline and on content/cleanup:
  - **Removed, all potion checks.** Each runs at both viewports; ten per viewport:
    1. `B20-AC2 potion-healing heals 5 slots (capped at 10)`
    2. `B20-AC2 potion-good heals 6 slots (capped at 10)`
    3. `B20-AC2 potion-gold heals 7 slots (capped at 10)`
    4. `B20-AC2 potion-supreme heals 8 slots (capped at 10)`
    5. `B20-AC2 potion-severe heals 9 slots (capped at 10)`
    6. `B20-AC2 Gold Standard mends a Minor Injury`
    7. `B20-AC2 potion-mana restores mana to 6`
    8. `B20-AC2 potion-goodmana restores mana to 6`
    9. `B4-AC1 R-B19 potion-healing on a dead crawler asks first`
    10. `B4-AC1 R-B19 potion-healing: No keeps the crawler dead`
  - **Converted, not weakened:** `R-B16` now restores 15 mana with `mana-amount` on a crawler with max mana 20. It is the same assertion (`mana == 15`), plus a new check that full gives 20.
  - **Added, 14 per viewport:**
    - C1-AC3: all four rests and heal-apply on a dead crawler (5);
    - C1-AC1 (3);
    - C1-AC4 (5);
    - R-B16 full mana (1).
  - **Nothing else changed:** no threshold, regex or assertion. The kept `mana-full` check now loops over a single item, which is harmless.
  - **The caps still have tests:**
    - `B4-AC1 healing never goes over 10 slots` and `B4-AC1 healing 1 slot ends Dying` are unchanged (lines 493 and 506);
    - `B4-AC3 restored mana capped at max` is unchanged;
    - the new unit tests in `content.c1.test.mjs` add the caps for `heal` and `restoreMana`.
  - **Counts:** 696 checks before and 704 after (696 − 20 + 28). Both suites pass.
  - **Smoke script** (`scripts/smoke_tracker.py`, the builder's own run, not the acceptance suite): the potion checks were replaced with heal and mana by amount, and the "Good Mana label" check was dropped, since it was a potion check.
- **N10. Behaviour (point 3 of the brief).** All of these were checked in code and pass in the browser:
  - **Heal and mana caps:** `heal()` and `restoreMana()` are unchanged (`play.js:264-270`, `330-335`).
  - **Healing or resting a dead crawler asks first:** `heals = heal-apply || rest` (`index.html:1209`). Cast Heal is still disabled for a dead or dying crawler (`cantAct`).
  - **No references left:** `mendInjuries`, `drink`, `POTIONS`, `doPotion` and `potion` appear nowhere in `src/`, `scripts/`, `tests/` or `dist/` (searched with grep and with the check).
  - **The check still catches the old code:** run over ci/pipeline's `src`, `scripts` and `tests`, it finds 40 matches in 4 files.

---

## Evidence (run 2026-12-10, in `/home/claude/dcc-cleanup` unless marked)

| Command | Result |
|---|---|
| `node build.mjs` | built builder.html (114251 B) and tracker.html (197313 B), exit 0 |
| `npm run lint` | ESLint, Prettier, ruff, and check:content (`0 match(es) … 23 file(s) scanned`): exit 0 |
| `node --test tests/unit/*.test.mjs` | 260 pass, 0 fail |
| `npm run test:unit` | 260 pass; rules.js 99.82% lines / 97.48% branches; play.js 100% / 98.53%; thresholds met |
| `node scripts/check-content.mjs` | 0 matches, 23 files, exit 0 |
| `node scripts/check-content.mjs dist` | 0 matches, 2 files, exit 0 |
| `node scripts/check-content.mjs src/rules/rules.js` | 0 matches, exit 0 |
| `python3 tests/e2e/tracker/test_tracker.py dist/tracker.html` | **704 passed, 0 failed**, exit 0 (all the C1 checks at 1200 and 390) |
| ci/pipeline tracker suite (`/tmp/rc-ci`, from `git archive`) | 696 passed, 0 failed |
| `scripts/smoke_tracker.py` (`/tmp/rc-cl`) | 90 passed, 0 failed |
| Mutation: a labelled `<a data-act>` preset plus a `<div role=button>` preset in the heal sheet (`/tmp/rc-cl`) | C1-AC1 PASS; only axe flagged the div (m1) |
| The check over docs, design, reports, prior-art, CLAUDE.md, build.mjs and .github | 18 matches in 5 files (M4) |
| Probe denylist of left-out names over the scanned paths | only "Rat" and "Ghost" match (M3) |
| Attempts to make the check pass wrongly (`/tmp/rc/t`, `/tmp/rc/t2`, `d1`-`d7.json`) | false passes: plurals, camelCase, `_`-joined, NBSP, `&nbsp;`/`&#32;`, ’, a hyphenated term written with a space, İ/ß/fullwidth/Cyrillic/zero-width/soft hyphen, UTF-16, `./`, `/`, `..` and `\` in `only`. Correct: CRLF, BOM, a 4 MB line, `.JS`/`.HTML`, dotfiles with an extension, regex metacharacters, overlapping allow phrases, duplicate terms (counted twice), a traversal path to an excluded file (still excluded), and a symlink loop (exit 2) |

## Open questions for the lead or GM
1. Should matching cover plurals and camelCase (M1, M2)? Either needs a C2-AC2 change.
2. Should Donut, Imani and Lexis be denied (M3)? Do the docs name Mongo, Zev and the others listed there?
3. Should the public repository carry game names in `design/`, `reports/`, the SPEC example and the denylist itself (M4)?
4. Is golden crawler "Whiskers", a female cat, acceptable as original (N7)?

---

# Re-review, 2026-12-10, content/cleanup at 01c88de

Scope: the changes since c899ff7:
- d234b12: spec and denylist;
- 4dc9d16: tests;
- 2e879b8: checker and wording;
- the merge of ci/pipeline.

Every experiment ran in fresh `/tmp/rr/*` copies made with `git archive HEAD`. I wrote nothing in any worktree except this section. I didn't run the full browser suites, which the verifier is running. I ran only a targeted C1-AC1/AC6 browser check, in /tmp.

## Status of the first review's findings

| ID | Status | Evidence |
|---|---|---|
| M1 plurals | **Resolved** | `Kobolds`, `Werehounds`, `Scatterers`, `Goblin's`, `Goblins'` and `GOBLINS` all match with the real denylist (`/tmp/rr/exp/t/11-ies.txt`, `10-acronym.txt`). The `-ies` plural is still missed: see R-m2. |
| M2 camelCase and `_` | **Resolved** | `healingPotionList`, `princessDonut`, `PrincessDonutCat`, `mordecaiShop`, `princess_donut`, `PRINCESS__DONUT`, `goblin_engineer` and `HIDE_HITTER` all match (`14-camel.txt`, `07-underscore.txt`). Digit suffixes and acronym prefixes are still missed: see R-m1. |
| M3 left-out names | **Resolved** | 17 names added. Ghost and Rat are rightly kept out. Quan Ch and Signet were not added; that is the lead's call against the docs. With the new plural and camelCase matching, the check still finds 0 matches in the repo. |
| M4 names in the public repo | **Open (GM)** | Unchanged, and in the PR's open list. |
| m1 C1 checks too narrow | **Partly resolved** | The e2e check is fixed: the `INTERACTIVE` selector now matches C1-AC1. My mutant, a labelled `<a href="#" data-act="mana-full">` in the heal sheet, now fails `C1-AC1 the heal sheet holds exactly the listed controls` with `(none)` listed; the clean page passes (`/tmp/rr/drv/run_c1.py`). The unit check in `tests/unit/content.c1.test.mjs:30-46` is unchanged and still matches names only, so an export such as `HEALS = { tonic: { slots: 5 } }` would pass. An allowlist of the exact exported keys would close it. |
| m2 separators and apostrophes | **Resolved** for every form the spec names: NBSP, U+202F, `&nbsp;`, `_`, `-`, ’, and a hyphenated term written with a space. Other HTML entities: see R-m2. |
| m3 path normalisation and symlinks | **Resolved**: `./src/` in `only` now works (`/tmp/rr/paths`), and symlinked files and folders are never read. The normalisation brought in a new problem: see R-m3 and R-m4. |
| m4 extensions | **Resolved**: the AC5 list is in place, extensions are compared case-insensitively, and there are fixtures for each. |
| m5 Can't act wording | **Resolved**: "Any healing ends Dying: an amount healed here, an ally's healing, or an item the GM hands out." All four C1-AC6 checks pass in the targeted run. |
| m6 stale references | **Resolved**: the comment is rewritten (`play.coverage.test.mjs:7`). `INJURY_NAMES` is kept on purpose, which I accept. |
| N1 look-alike letters | **Open, accepted**: the spec now puts other scripts out of scope. Same-script edge cases: see R-N2. |
| N2, N3, N5 | Unchanged: the BOM column offset, duplicate terms counted twice, the questionable category labels. |
| N6, N7 | **Open (GM)**: the title in page metadata, and Whiskers. |

## Pre-filter and case folding

- **How it works now:** the regex no longer uses the `i` flag. Each letter becomes a class of its own case forms, built by `charPattern`. A line is skipped unless its lowercase form, with ’ turned into `'`, contains the term's longest word in the same form (`re.key`).
- **For today's denylist it is sound:**
  - All 135 terms and both allow phrases are printable ASCII.
  - I made a copy of the checker with the pre-filter removed (`/tmp/rr/exp/scripts/nopf.mjs`) and ran both over a 15-file adversarial corpus (`/tmp/rr/exp/t`, real denylist). The two outputs are **identical** (34 matches).
  - When the longest word sits next to `&nbsp;` or `_`, the pre-filter still finds it, because separators only come between words: `Princess&nbsp;Donut` and `princess_donut` both match.
- **It is unsound for a few non-ASCII letters (R-N1 below):** the dotless ı, the long ſ, final ς and a few others. For these, the lowercase of the letter's uppercase is a different letter.

## New findings

### R-m1 (minor). Digit suffixes and acronym prefixes still hide a name
- **Where:** `scripts/check-content.mjs:24-29` (`WORD`, `CAMEL`, `START`, `END`).
- **Problem:**
  - `const goblin1`, `kobold2` and `Carl2` are missed, because a digit counts as a word character. `katia_2` is caught.
  - `NPCGoblin`, `GMCarl`, `DMKatia` and `isNPCDonut` are missed (the last only as "Donut"), because `CAMEL` only covers a lowercase letter followed by an uppercase one, not an uppercase letter followed by an uppercase-then-lowercase pair, as in XMLHttp.
- **Why it matters:** numbered test data and ids (`goblin1`) and acronym-prefixed identifiers are ordinary in code.
- **Reproducer:** `/tmp/rr/exp/t/09-digits.txt` and `10-acronym.txt` give no match for those lines.
- **Fix:**
  - Add `(?<=\p{Lu})(?=\p{Lu}\p{Ll})` as a second camel boundary.
  - Decide whether a change between letter and digit is a boundary. The spec's own example ("rat9" does not match) says it isn't, so this is the lead's call.

### R-m2 (minor). `-ies` plurals and HTML entities other than `&nbsp;` are missed
- **Missed:**
  - "Crib Daddies" (`SUFFIX` only adds `s`, `es`, `'s` and `’s`);
  - `Princess&#160;Donut` and `Princess&#xA0;Donut` ("Princess Donut" is missed, though "Donut" is still caught);
  - `Brynhild&#39;s Daughters`, `Brynhild&rsquo;s Daughters`, `Brynhild`s Daughters`, the modifier letter apostrophe ʼ (U+02BC), and `Gobblin‘ Gator`.
  - Two-word names that have no denied word of their own, such as "Healing Potion" in `tests/` or "Gold Standard", slip through completely in those forms.
- **Reproducer:** `/tmp/rr/exp/t/06-nbsp-in-key.txt` (lines 4 and 5), `08-apos.txt` and `11-ies.txt` (line 1).
- **Fix:**
  - Decode the common entities (`&#160;`, `&#xA0;`, `&#39;`, `&apos;`, `&rsquo;`, `&lsquo;`) in a copy of the line, keeping column positions.
  - Accept ʼ and ‘ as apostrophes.
  - Allow `y` → `ies`, or add that plural by hand for the one term that needs it (Crib Daddy).

### R-m3 (minor). An `exclude` that normalises to the root turns the whole check off
- **Where:** `scripts/check-content.mjs:59-65` (`normPath`) and `66` (`under`, where `prefix === ''` matches everything).
- **Problem:** `exclude: ["/"]`, `["."]`, `[""]` or `["src/.."]` now excludes every path, and the run ends with `0 file(s) scanned`, exit 0. Before the change, `"/"` and `""` excluded nothing.
- **Why it matters:** one slip in the lead-owned denylist makes CI pass silently. A slip is easy to make, because the spec teaches that `/src/` means `src`.
- **Reproducer:** `/tmp/rr/paths`, cases `exclude "/"`, `"."`, `""` and `"src/.."`, all exit 0.
- **Fix:** exit 2 when an `exclude` or `only` value normalises to `''` or starts with `..`. Consider also exiting 2 when there are scan paths but 0 files were scanned.

### R-m4 (minor). Paths outside `--root` and symlinks are handled silently and inconsistently
- **Problem:**
  - An absolute path outside the root is reported as `skipped (missing): /tmp/rr-outside/o.txt`, exit 0, although the file exists: `normPath` strips the leading `/` and treats it as relative to the root.
  - The same file given as `../../rr-outside/o.txt` *is* scanned, and matches.
  - A symlink given directly, or met during the walk, is dropped with no output line. Example: `src/out.txt -> /tmp/rr-outside/o.txt` gives 0 files scanned, exit 0.
- **Why it matters:** it isn't a CI risk today (CI passes `dist`), but someone checking a file by hand gets a misleading pass.
- **Fix:**
  - Exit 2 for an absolute path outside `--root`, or scan it as before.
  - Print `skipped (symlink): <path>` for each symlink not followed.
  - Write both behaviours into the contract.

### R-N1 (note). The pre-filter is unsound for a few non-ASCII term letters
- **Problem:** for a term letter whose uppercase lowercases to a different letter (ı, ſ, ς and a few others), the regex matches but the pre-filter skips the line.
- **Reproducer:** `/tmp/rr/latent`, term `Katıa`, text `KATIA`. The checker reports nothing; the copy without the pre-filter reports `t/a.txt:1:1`.
- **Why it matters:** it doesn't affect the current denylist, which is all ASCII.
- **Fix:** build the key from every case form (for example `fold(word.toUpperCase())` as well, with no shortcut when the two differ). Or reject non-ASCII terms until there is a test for them.

### R-N2 (note). Same-script case edge cases are all false passes
- **Missed:**
  - Turkish `PRİNCESS DONUT` (only "Donut" is caught), `İMANİ`, `KATİA`, and the dotless `katıa`, `ımani`;
  - `Princeß Donut`, `PRINCEẞ DONUT`, `All-Busineß Bugaboo`;
  - the ligatures `ﬂorin` and `Biscuiﬅ`;
  - combining marks (`Kátia`, `Möngo`);
  - a zero-width space between words;
  - fullwidth `Ｃａｒｌ`;
  - JS escapes and string concatenation (`'Mordecai'`, `'Kat' + 'ia'`).
- **One small regression:** dropping the `i` flag means the Kelvin sign (`Kobold`) and the long ſ (`princeſs`) no longer match, as they did under `/iu`.
- **Severity:** all of these need deliberate obfuscation, so they are acceptable for a repo we control. If you want to cover them, NFKC-normalise each line and strip `\p{Cf}` before matching.

### R-N3 (note). Generic words are now denied, and plurals and camelCase widen them
- **Problem:** Jack, Mimic, Llama, Juicer, Hoarder, Maestro, Florin, Tucker and Lexis are everyday words. Their plural and camelCase forms will now also match: "jacks", "mimics", "hoarders", "llamas", "hiJack", `MongoDB`.
- **Today:** there are 0 matches. A substring scan of `rules.js`, `play.js`, both pages and `RULES.md` shows no near-miss.
- **Risk:**
  - Future rules text, for example "mimics a voice", will collide.
  - So will a test crawler whose animal species is "Llama".
- **Fix:** use `allow` phrases when that happens.

### R-N4 (note). Small doc gaps
- `docs/SPEC.md` C1 lists AC6 before AC5.
- The ARCHITECTURE "Content check contract" doesn't mention the path normalisation, the never-followed symlinks or the new extension list (C2-AC5). It only refers to C2-AC2.
- There is no blank line before `## Coverage gate contract`.

## No false matches on rules text
- `node scripts/check-content.mjs src/rules/rules.js` gives 0 matches.
- The default scan (33 files) and `dist` (2 files) give 0 matches.
- The only overlap between a mechanic and the denylist is "Goblin Explosives", in both its name and its lowercase description, and it is still allowed.
- "standard array" and "standard success" don't match "Gold Standard".

## Re-review evidence (in /tmp/rr/repo, a `git archive` of HEAD 01c88de)

| Command | Result |
|---|---|
| `node build.mjs` | builder.html 114859 B, tracker.html 197375 B |
| `npm run lint` | exit 0; content check: 0 matches, 33 files |
| `node --test tests/unit/*.test.mjs` | 283 pass, 0 fail (`check-content.test.mjs`: 44 pass) |
| `check-content.mjs dist` / `src/rules/rules.js` | 0 matches each |
| Corpus with and without the pre-filter (`/tmp/rr/exp`, real denylist) | identical output, 34 matches; the misses are listed in R-m1, R-m2 and R-N2 |
| Path cases (`/tmp/rr/paths`) | `./src/` in `only` works; `exclude` of `/`, `.`, `""` or `src/..` gives exit 0 with 0 files scanned; an absolute path outside the root is reported "missing"; a direct symlink gives 0 files scanned |
| Dotless-i pre-filter test (`/tmp/rr/latent`) | the checker misses `KATIA` for term `Katıa`; the copy without the pre-filter catches it |
| Targeted browser run, C1-AC1 and C1-AC6 at 1200 px (`/tmp/rr/drv/run_c1.py`) | clean page: 7/7 pass; `<a data-act>` mutant: C1-AC1 exact-set FAIL with `(none)` listed |

**Re-review counts:**
- Of the first review's 10 majors and minors: 8 resolved, 1 partly resolved (m1, the unit half), 1 open with the GM (M4).
- New findings: 0 blockers, 0 majors, 4 minors (R-m1 to R-m4), 4 notes (R-N1 to R-N4).
