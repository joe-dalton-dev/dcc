# Review ZF: fight first, one phone screen, pick up where you left off

Reviewer: independent (did not write this code). Read: the staged and unstaged diff over `47838ec` for `src` and `docs`,
the test changes in part, against "Workstream ZF" in `docs/SPEC.md`. **Method: reading only.** No build, suite or browser was run
(the lead was using this checkout), so the steps below are traced through the code, not seen on a screen. Line numbers
are the working tree's.

Must fix: 0. Should fix: 6. Notes: 6.

## Should fix

1. **A refused Next or Undo is invisible on a phone (ZF2-AC6).** `src/combat/board.js:1819-1820` (with `footHtml`, 563).
   `combat-error` and `combat-note` are drawn at the very top of the combat board, above `fight-head`. Next and Undo are
   now in a bar at the bottom of the window, used while scrolled down to the mob cards.
   Reproduce: 390x844, a running fight, scroll to the declare card, drop the connection, tap Next. The step does not
   change and the reason is off screen; the Offline pill is in the header, also off screen.
   Fix: under 600 px also show the error (and note) in or right above `fight-foot`.

2. **The declare card keeps the last fight's attack and targets (ZF2-AC4).** `src/combat/board.js:1239`; the resets at
   431 (`startFight`) and in `end-confirm` leave `ui.decl` alone. It is only reset when the letter changes, and every
   fight's first mob is A.
   Reproduce: fight 1, mob A with two attacks: choose the second, tick a crawler, do not declare, end the fight. Fight 2,
   mob A with one attack: the select shows that attack, the button says "Declare other action at <name>", and pressing it
   sends `attack: 1`, which the rules refuse (`src/combat/combat.js:494`). If the new mob has two attacks, its second one
   and the old target are silently chosen. The state bug is older than ZF; the new button text makes it contradict the
   select.
   Fix: reset `ui.decl` (and `ui.dtarget`) when the fight's id changes; also fall back when `attack` is out of range.

3. **"Choose what <Name> does" can point at the wrong mob (ZF2-AC1).** `src/combat/board.js:526`. The sentence has no
   letter, and mobs from one entry share a name. It also names the first mob still to declare, while the declare card
   stays on the selected one.
   Reproduce: start with three of one monster, declare for A. It says "choose what Brass Drone does", which fits A, B and
   C, and the card below is still "A Brass Drone declares". If A has a second action, Declare is still live for A.
   Fix: put the letter in the sentence. The spec fixes the words, so this needs the lead's call.

4. **An answer from the server takes focus out of an open sheet (ZF5-AC8).** `src/tracker/tracker.js`, `fightFocus` (from
   line 756), set by `sendAct` (1571) and `fight-item-go`. It checks the tab, not whether a sheet is open or the player
   has moved on to a field.
   Reproduce: as a claimed player on a slow connection, confirm an attack, tap "I took damage" before the answer and start
   typing. When the answer arrives, focus jumps to `fight-result` behind the sheet; the phone keyboard closes and the next
   digits are lost.
   Fix: skip the move when `sheet` is open, or when focus is already in another input.

5. **The menu and the page disagree when Copy code is blocked with the rename form open (AC-S2, ZF3-AC1).**
   `src/board/page.js:84-85`. `copyCode` sets `menuOpen = true` and calls `header()`, which returns early while the rename
   input is open (274-282), so `data-menu` and `aria-expanded` are not changed and `codeMsg` is not drawn.
   Reproduce: 390 px, Menu, Rename, Menu (closes; the form stays), clipboard permission denied, Copy code. Nothing
   happens, the selected code is hidden, and the next tap on Menu does nothing either (it "closes" a closed menu).
   Fix: call `setMenu(true)` there, and update the message lines in the early-return branch. The same branch hides
   "Deleting…" and a failed delete's line while the form is open (older than ZF).

6. **A slow `/api/characters` holds back every card (ZF8-AC1, AC4).** `src/site/table/front.js:173`. A failed answer is
   handled, a pending one is not: the DM's own card needs only `/api/me`, but waits for both. Nor is there a time limit.
   Reproduce: answer `/api/me` at once and leave `/api/characters` pending. The page stays on "What do you want to do?"
   with rows only: no `front-continue`, no error.
   Fix: draw `front-resume-game` once `/api/me` answers and add the crawler card later, or race the second call against a
   short timer. Add a test with a pending call.

## Notes

7. **The end of a fight moves the page away from someone typing elsewhere.** `src/board/board.js:365`. With the DM board
   open on two devices, type in an untucked Roster on one and end the fight on the other: the page scrolls to Combat while
   focus stays in the Roster. If the saved layout has that panel collapsed, `paint()` hides the focused field; the browser
   may still report it as active when `focusLost()` is read, and focus then drops to the page body.
   ZF1-AC6 asks for the scroll, so only the second half is a defect.

8. **An old result shows inside a newly opened item sheet.** `src/tracker/tracker.js:2157`. The sheet draws `fui.result`
   whatever it came from. Attack, then open a Hotlist item within 6 seconds: the attack's result (or its red refusal)
   reads as if it were about the item, and its Undo is gone meanwhile (2032). Clear the result in `fight-hot`.

9. **"Put <Spell> on the Hotlist" loses keyboard focus (ZF5-AC6).** `src/tracker/tracker.js`, `fightKit`. The button goes
   once the spell is on the Hotlist, and only acts set `fui.focus`. AC8 names only attack, cast and item use.

10. **The Skills fold can move by itself (ZF7-AC1).** `src/tracker/tracker.js:3239`. Until the player touches it, its
    state follows `unspent` on every redraw, not just "at first": a level granted while they are on the Sheet opens it and
    pushes the page down; taking the level back closes it.

11. **Keyboard focus is lost after every fight op on the board (older than ZF).** `src/combat/board.js`, `run` (239). The
    redraw while busy disables the focused button, so `restoreFocus` cannot focus it and the next redraw has no key to
    restore. Pressing Next with Enter several times needs a new Tab trip each time.

12. **A sample crawler keeps its suffix on the front page.** `src/site/table/front.js:85`. Other pages strip " (sample)"
    from the name; a claimed sample's card heading shows it.

## Read and found sound

- Panels are not mounted again: `paint`, `reorder`, `openTile` and `toggle` only hide, show and move sections, and the
  focused node is never the one moved.
- The fight view does not write the saved layout; the changes that do write it (tile, Hide, move, size) are outside the
  fight view or in Arrange. Spoils show without a write.
- Listeners: the combat board removes its `matchMedia` listener on unmount; the two page-level ones live as long as the page.
- Names go in escaped or as text; the front page's addresses use only ids checked as 64 hex digits.
- Players see nothing new about mobs: `playerView` is unchanged, and the header clock's round was already on the Fight tab.
- `/tracker/` gets no phone menu. On a phone its Combat overlay's bar sits above the tab bar.
- `/api/me` failing leaves the rows that need no answer and the error line. `/api/characters` failing leaves the rest.
- The older suites read were brought to the new clauses with their checks kept; none was dropped.
