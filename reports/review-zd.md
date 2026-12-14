# Review ZD: building a character, a newcomer's path

Reviewer: independent (did not write this code). Checkout `main` at `bd6b384` (ZA, ZB and ZC included).
Method: read `CLAUDE.md`, `docs/SPEC.md` U, U7, Y, Z, ZA, ZB and ZC and `reports/review-zc.md`. Anything those settled
or fixed is not reported again. Then ran the table app locally (wrangler dev, test Access key, `tests/support/vcommon.py`
`Server('table')`) as a DM (`gm@`) and two players with no characters (`new@`, `cat@`), at 390 x 844 and 1200 x 900,
light and dark. Flows run:
- front page, then `/play/`, then "Make a new character" (`/builder/?new=1`);
- every step of the Human personality path and the Animal real-life path (spec Y sets);
- save, reload, edit (`?character=<id>`), a bad id, "Make another character";
- the DM's new game, then join by code and "Bring which character?";
- the first view of Fight, Gear and Sheet;
- the DM's Level up on the board, the player's banner, the Sheet's level card and "Done";
- the PDF download and copying the sheet.

The numbers the builder shows were checked against `02 Crawler Creation.md` and `12 GM Rulings.md`.
Screenshots are in `/home/user/review-zd-shots/` (not in the repo); names are given below.

Checked and fine (nothing to report):
- **Rules.** All of these match doc 02 and the doc 12 rulings:
  - stat modifiers (Table 1);
  - health 10 x CON mod;
  - max mana = INT score;
  - Evade d20 + DEX mod;
  - Unarmed Combat and weapon attack lines (base die + Table 14 rank die + stat mod; Slice Attack hits with DEX and
    deals damage with STR);
  - spell lines (no rank die, + INT, "casts from full" = floor(INT / mana));
  - the INT 4 gate on spells;
  - Bite and Back Claw for animals, with Back Claw blocked after Litter-Raised or Stray;
  - Heal at rank 1;
  - AI Favor 1 for humans, 0 for animals;
  - 11 skills.
- **Animal sets.** The animal question and measure sets show with Animal selected (Y2-AC1, AC2).
- **Dead ends.** Life path backgrounds that would be a dead end are greyed out with the reason.
- **Checks.** No axe-core violations on the builder's first steps in light or dark at either size. No CSP violations,
  page errors or console errors in any flow.
- **Downloads and copy.** "Download sheet (PDF)" downloads `Crawler <name>.pdf`. Copying the sheet works.
- **Joining.** Join by code, then "Bring <name>", lands on the claimed crawler. Level up, the banner and Done work
  end to end.

Ranks:
- **blocker:** a stated requirement is broken.
- **major:** a newcomer making a first character hits a dead end, loses work or is misled.
- **minor:** words, polish, a11y basics.

Findings that need the GM's call are in their own section at the end.

---

## Blockers

None. Every stated requirement in this path behaved as specified. The problems below are gaps the spec does not cover.

---

## Major

### 1. A reload, the phone's Back gesture or a closed tab throws away a character in progress, with no warning

- **Page:** `/builder/?new=1` (the only way into the builder from `/play/`), and `/builder/?character=<id>` before
  a save.
- **What's wrong:**
  - U7-AC2 keeps a `?new=1` draft in memory only. `save()` returns without writing when `editingChar` is set
    (`src/builder/builder.js:91`, `:479-483`).
  - The steps do not add browser history entries, so the browser's Back leaves the builder.
  - There is no `beforeunload` guard.
  - On a phone, a reload, the Back gesture, switching apps until the tab is dropped, or tapping Home or "Log out"
    mid-build silently starts the character again from nothing.
  - In the run, `new@` answered 5 of 8 questions ("Step 7 of 16"), then reloaded. The page was back on "Choose your
    path" with every answer gone.
  - The same happens to unsaved edits on `?character=<id>`. A reload there quietly reverts to the saved version.
- **Evidence:** `20-reload-new-lost.png`. `window.onbeforeunload` is null.
- **Fix (AC):**
  - A `?new=1` draft is kept on the device under a key of its own (for example `dccgen-new.v1`), apart from
    `dccgen-draft5`, so U7-AC2's "never touches the device draft" still holds. It is cleared on its first successful
    save and on Start over.
  - Reloading `/builder/?new=1` with such a draft reopens it at the same step, with the line "We kept your unfinished
    character." and a "Start a fresh one instead" button.
  - Unsaved changes on `?character=<id>` are kept the same way, under the character's id.
  - While unsaved changes exist, leaving the page (a link, reload or close) shows the browser's leave-page prompt.
  - Test: answer 3 questions, reload, and the same 3 answers are selected and the progress text is unchanged.

### 2. On a phone you cannot jump to a step, so fixing one thing means pressing Next up to 16 times

- **Pages:** `/builder/?new=1` and `/builder/?character=<id>` at 390 px.
- **What's wrong:**
  - Under 600 px, ZB5-AC4 replaced the step dots with "Step N of M" and a bar. `builder.css:219` hides every
    `.pip`, so the phone has no way to move between steps except Back and Next.
  - Opening a saved character always starts at the path choice (step 1), because the load sets `{ step: 0 }`
    (`builder.js:644`).
  - Renaming a finished character on a phone therefore takes 16 taps on Next (personality path) or 18
    (measures path).
  - "Skip for now" lets a newcomer pass a step. The last step then says "To finish: Answer question 1, 2, 3 …
    Pick a background and two skills for: Childhood, Adolescence …". None of these lines can be tapped, and on a
    phone there is no way to reach those steps other than paging back.
  - The page also does not say it is editing a character: the heading still reads "Make a character"
    (`src/builder/index.html:17`).
- **Evidence:** `31-edit-open-1200.png` (editing a finished character opens on "Choose your path"),
  `40-finish-incomplete-1200.png` ("To finish" list), `10-human-s14-stats.png` (390 px: the progress bar only, no
  dots). The Finish dot is `display: none` at 390 px (Playwright: "element is not visible").
- **Fix (AC):**
  - At 390 px the step progress has a "Jump to step" control (a `<select>` or a list sheet, `step-jump`). It lists
    every step by name (Path, Question 1 to 8 or Measure 1 to 10, Childhood, Adolescence, Career, Hobby, Stats,
    Combat, Finish) and marks unfinished ones.
  - `?character=<id>` opens on the Finish step when the character has no problems, and on the first unfinished step
    otherwise.
  - Each item in the "To finish" list is a button that opens its step (`finish-goto`).
  - While editing, the `<h1>` reads "Edit <name>" and the `<title>` reads "Edit <name> · Make a character".

### 3. The stats step never says what each stat does, so a player who wants magic learns about INT 4 too late

- **Pages:** builder, the Stats step and the Combat step.
- **What's wrong:**
  - The Stats step (`builder.js:391`) explains only the array and "Constitution sets your health".
  - Nowhere in the table builder does it say:
    - INT sets max mana, and a starting spell needs Intelligence 4 or more;
    - DEX sets Evade;
    - STR is added to melee hits and damage;
    - CHA is used for social skills and viewers.
  - The Rules view that explains this is hidden on the table (ZA3-AC5), so a table player has no way to read it.
  - The Combat step, which comes after Stats, is the first place that says "Magic: Needs Intelligence 4 or more.
    Yours is 2." It does not say the player can go back and move INT up.
  - The question steps give no hint of what they decide, beyond the path card on step 1. The "Show stat effects"
    setting lives in the hidden Rules view, so it cannot be turned on at the table either.
- **Evidence:** `51-animal-s14-stats.png`, `51-animal-s15-combat.png` ("Needs Intelligence 4 or more. Yours is 2.").
  Doc 02 section 2 gives the one-line meaning of each stat.
- **Fix (AC):**
  - Each stat row on the Stats step carries one line in our own words, from doc 02 section 2:
    - STR: added to melee attacks and damage;
    - DEX: sets Evade and ranged attacks;
    - CON: sets health (10 x the modifier);
    - INT: sets max mana; 4 or more lets you start with a spell;
    - CHA: social skills and viewers.
  - When INT is below 4, the Stats step shows "Want to start with a spell? Intelligence needs 4 or more."
  - The disabled Magic option on the Combat step carries a button, "Change my stats", that opens the Stats step.

### 4. Your trauma, loose ends, regrets, clothes and pocket items never appear once the character is in a game

- **Pages:** builder last step, then `/p/<id>?crawler=mine` (Fight, Gear and Sheet).
- **What's wrong:**
  - The last step asks for Past trauma, Loose ends, Regrets, Clothing, Pocket items and "One odd thing you always
    carry" (`builder.js:441-447`).
  - `DCCPlay.fromCode` keeps them on the record (`src/rules/play.js:219`, `identity.baggage` and `identity.gear`).
  - The tracker never reads them: `grep` for `baggage`, `looseEnds` or `clothing` in `src/tracker/` finds nothing.
  - So after "Bring", the player's Gear tab says "Nothing carried yet". Hand 1 is "Fists", although the player chose
    "A weapon: Axe" on the Combat step, whose question is "What did you walk into the dungeon with?". The Sheet tab
    has no field for the baggage at all.
  - What the newcomer wrote appears to have been lost.
- **Evidence:** `64-tab-kit-390-light.png` (empty carried list, empty hands), `64-tab-edit-390-light.png` (no
  baggage), `10-human-s16-finish.png` (the fields filled).
- **Fix (AC):**
  - The Sheet tab has a "Background" section (`sheet-baggage`) showing, and letting the owner edit: Past trauma,
    Loose ends, Regrets, Clothing, Pocket items and Odd item. Each is plain text, at most 400 characters, saved with
    the existing `edit` op.
  - A character brought from the builder shows the text it was saved with.
  - Whether the clothing, pocket items and starting weapon also become Gear items is the GM's call (G1).

### 5. One tap on "Animal" (or "Human") wipes every answer, background and combat pick, with no confirmation

- **Page:** builder, step 1, including `?character=<id>`.
- **What's wrong:**
  - The species switch resets `a`, `ra`, `ord`, `lp` and `cb` at once (`builder.js:978-991`). This is spec Y's
    rule, but there is no confirmation and no undo.
  - A player paging back to step 1 of a finished character to check the path, who taps the other card, sees "Skills
    11 of 11" become "2 of 11". Tapping back to Human does not restore anything.
  - On `?new=1` the work is gone for good (finding 1).
- **Evidence:** `80-animal-toggle-wiped-1200.png`. The run printed "before Skills 11 of 11", then "after Animal tap
  Skills 2 of 11", then "back to Human Skills 2 of 11".
- **Fix (AC):**
  - When the draft has any answer, background or combat pick, choosing the other kind opens the shared approve
    pop-up (`DCCConfirm`). Title: "Switch to Animal?" (or Human). Line: "Animals answer their own questions and use
    their own backgrounds, so your answers, backgrounds and combat pick are cleared."
  - Cancel changes nothing.
  - With nothing answered there is no pop-up.

### 6. The last step tells table players to "Send this to your DM", and "Save to my characters" is the least visible button

- **Page:** builder, last step (table).
- **What's wrong:**
  - On the table the only working path is Save, then join with the game code and "Bring". The character code field
    still says "Send this to your DM." (`builder.js:449`), which points a newcomer at the paste-a-code route.
  - "Save to my characters" is a plain `btn`, the fifth of five same-looking buttons, after "Start over".
  - At 390 px it sits about 6,100 px down a 7,360 px page, under the whole printed sheet.
  - No message says the character is not kept until it is saved.
- **Evidence:** `10-human-s16-finish.png`, `82-finish-save-1200-dark.png`; `build.mjs:233` (`class="btn"`, not
  `pri`).
- **Fix (AC):** On the table:
  - The last step shows `save-character` as the primary (gold) button at the top of the step, above "Your sheet",
    and again in the button row.
  - Until the first save, a line under it reads "Not saved yet. Save it, then join a game from Play a character."
  - The code field's hint reads "Only needed if your DM asks for it. To play, save the character and join the game
    from Play a character."
  - "Start over" sits last, in the muted style.

---

## Minor

### 7. A character can be saved with no name, and shows as "Unnamed" everywhere

- **Page:** builder last step, then `/play/`.
- **Evidence:**
  - `problems()` does not require `n` (`src/rules/rules.js:468-506`). Saving with an empty First name gave "Saved to
    your characters."
  - The row reads "Unnamed" (`22-play-noname-row.png`), and the sheet shows "Crawler Unnamed".
  - In a game, `sanitize` names it 'Unnamed' (`play.js:488`).
- **Fix (AC):** In table mode, `problems()` (or the builder's save) adds "Give your character a first name." when
  `n` is blank. `save-character` refuses with that line, and the First name field is marked `aria-invalid`.

### 8. A refused crawler number stays on screen, but the old value is the one saved

- **Page:** builder last step.
- **Evidence:** typing "300000" shows "Use a number from 500,000 to 12,900,000." The field keeps "300000", but the
  draft keeps the previous good value, here blank (`builder.js:1149`). The player is never told which number will
  be saved.
- **Fix (AC):** While the field holds an invalid number, Save and Copy are refused with the same line, or the field
  goes back to the stored value when it loses focus. The value shown and the value saved are always the same.

### 9. A bad or deleted `?character=<id>` opens a blank builder, and Save then fails with a generic error

- **Page:** `/builder/?character=<unknown>`.
- **Evidence:** `33-edit-badid.png`. The load ignores a 404 (`builder.js:638`). After a full build, Save answered
  "Could not save the character. Try again, and tell the DM if it keeps happening." (a PUT to a missing id).
- **Fix (AC):** When `GET /api/characters/<id>` answers 404, the page shows `character-missing`: "That character
  isn't in your list any more." with links to `/play/` and to `/builder/?new=1`. It shows no builder steps.

### 10. Life path dots are announced as "Question 9" to "Question 14"

- **Page:** builder (1200 px dots).
- **Evidence:** `stepName` (`builder.js:229`) names every step that is not stats, combat or finish "Question N". On the
  measures path the dots' labels run up to 'Question 1' … 'Question 14', 'Stats', 'Combat', 'Finish', so the four
  life path stages are "Question 11" to "Question 14".
  The visible text of each life path dot is also a bare number.
- **Fix (AC):** The dots' `title` and `aria-label` read "Question N" (personality), "Measure N" (measures), and the
  stage name for life path steps ("Childhood", "Youth" and so on).

### 11. After each answer, keyboard and screen reader focus falls to the page body

- **Page:** builder question and measure steps.
- **Evidence:** pressing Enter on an answer re-renders the card. `document.activeElement` is then `BODY`, at both
  sizes, and nothing announces the new question. Sighted keyboard users recover with Tab; screen reader users get
  no cue.
- **Fix (AC):** After any step change, focus moves to the new step's `<h2>` (`tabindex="-1"`), so it is announced.
  Tab from there reaches the first answer.

### 12. Animal characters get human-only wording on the last steps

- **Pages:** builder Combat and last step, with Animal selected.
- **Evidence:**
  - The last step says: "Who walks into the dungeon?", "First name … You'll be Crawler (your name)", "Gender /
    pronouns", "Pocket items", "Playing yourself? …".
  - The Combat step asks "What did you walk into the dungeon with?" (`builder.js:405`, `:435-447`). See
    `51-animal-s16-finish.png`.
- **Fix (AC):** With Animal selected:
  - the name field reads "Name (you'll be Crawler <name>)";
  - "Pocket items" reads "Collar, tags or anything you carry";
  - the Combat heading reads "How do you fight?";
  - the baggage note drops "Playing yourself?".

  Human text is unchanged.

### 13. Before any answer, the sidebar and the top strip show finished-looking stats

- **Page:** builder step 1.
- **Evidence:** `03-builder-step1-390.png`. "STR 6 INT 5 CON 4 DEX 3 CHA 2" with full bars, "Health 10 x 2 = 20",
  and an Unarmed Combat line, before anything is chosen. A newcomer reads these as their stats.
- **Fix (AC):** Until the Stats step has been reached once, the stat rows and the mini strip show "?" and a line
  "Your answers set these.", or are drawn muted.

### 14. "Skip for now" is offered on every required step, and "Answer question" is used for measures

- **Page:** builder.
- **Evidence:** the Next button reads "Skip for now" on every unanswered question, background and the Combat step
  (`builder.js:255`). The finish list says "Answer question 1, 2, … 10" on the measures path.
- **Fix (AC):** The button reads "Next (come back to this)" or "Skip this one for now". The finish list says "Answer
  measure N" on the measures path, and uses stage names for backgrounds (as it already does).

### 15. The Stats step says "Swap any two", but the controls only move a stat one place

- **Page:** builder Stats step.
- **Evidence:** `10-human-s14-stats.png`: ▲ and ▼ per row. Swapping the 6 and the 2 takes four moves and also shifts
  the stats in between.
- **Fix (AC):** Either the text reads "Move any stat up or down", or tapping one stat then another swaps exactly those
  two (`stat-swap`). The test checks that only the two stats change.

### 16. On a player's Sheet tab, tapping a teammate turns the whole screen into that crawler

- **Page:** `/p/<id>?crawler=mine`, Sheet tab.
- **Evidence:** the party chips (Dana, Marcus, Sam, Bo) sit above "Bo's sheet". Tapping Dana switched to the Fight
  tab with the header "Crawler Dana · #2041187" and her attacks, as if she were the player's character
  (`74-sheet-tap-dana-390.png`). A newcomer looking at their new sheet can easily do this by accident.
- **Fix (AC):** For a claimed player, the chips on the Sheet tab are not buttons, or open a read-only summary of that
  crawler. The header always names the player's own crawler.

---

## Needs the GM

### G1. Should what you "walked in with" become Gear?

The builder's Combat step asks "What did you walk into the dungeon with?" and records a weapon skill (Axe). The last
step records clothing, pocket items and an odd item. Doc 02 step 10 calls these starting equipment. In a game, the
character has no items: "Fists" in hand, "Nothing carried yet".

- Possible AC: on first import, the chosen weapon becomes a carried gear item ("Axe", no effects, held in Hand 1), and
  clothing, pocket items and the odd item each become a plain carried item with the player's text as its name.
- This changes what a new crawler starts with, so it is the GM's call. (ZC's G1, spells on the Hotlist, is still
  open too.)

### G2. Must a character have a name and a crawler number before saving?

Finding 7 proposes requiring a first name on the table. Doc 02 makes the crawler number part of creation (step 2),
but the builder lets it be blank, and the in-game header then shows "#—". Should the table require a number, or
roll one at save?

### G3. Should players be able to read the rules explanation at the table?

The builder's Rules view (how the questions set stats, stat modifiers, every question and what it gives, the "Show
stat effects" switch) is hidden on the table (ZA3-AC5). Finding 3 adds the minimum to the Stats step. Whether players
should also be able to open the full explanation, and see which stat each answer leans toward, is a choice about
honest answers versus understanding, so it is the GM's call.

---

## Counts

- Blocker: 0
- Major: 6 (findings 1 to 6)
- Minor: 10 (findings 7 to 16)
- For the GM: 3 (G1 to G3)

Top findings, most harmful first: 1, 2, 4, 6, 3, 5, 7, 16, 9, 8.
