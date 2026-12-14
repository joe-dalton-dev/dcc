# Review ZC: third critical pass over the table app

Reviewer: independent (did not write this code). Checkout `zb/int` at `b3f391d` (ZA and ZB included).
Method: read `CLAUDE.md`, `docs/SPEC.md` ZA and ZB (decided items are not reported again), then ran the table app
locally (wrangler dev, test Access key, `tests/support/vcommon.py` `Server('table')`) as a DM (`gm@`), two players
(`ann@` with her own character, `bea@` with none) and a signed-in non-member who is not a DM (`out@`), at 390 x 844
and 1200 x 900, light and dark. Flows run: front page, new game, DM board, library (monster and encounter), start a
fight, player attack on a phone, step the round, end the fight, spoils, Level up, `/play/` join with code and Bring,
`/join/` and This is me, the player's Roll, Gear and Sheet tabs, `/tracker/`, `/tour/`, the 404 page.
Screenshots are in `/home/user/review-zc-shots/` (not in the repo); names are given below.

Checked and fine (nothing to report): response headers on `/`, `/nope`, `/b/<bad>` and `/api/me` carry the strict
E1 CSP with `require-trusted-types-for 'script'`, `X-Frame-Options: DENY`, `no-store`; a POST to `/api/parties` with a
foreign Origin, or with no Origin, is refused `403 origin`; no CSP violations or page errors in any flow; no page
scrolls sideways at 390 px; every visible control measured at least 44 x 44 px; keyboard focus is visible on every
page tried; the text-contrast scan of the board and party page found nothing under 4.5:1 in light or dark; `levelUp`,
`lootRoll` and fight ops are DM-only in `src/worker/party/authz.js`.

Ranks: **blocker** (a stated requirement is broken on the live table), **major** (a real user hits a dead end,
a wrong result or a misleading screen), **minor** (polish, words, layout). Findings needing the GM's call are in their
own section at the end.

---

## Blockers

### 1. Players and non-DMs always see "Run a game" on the front page (U2-AC2 broken; its test cannot see it)

- **Page:** `/`
- **What's wrong:** `front.js` sets `#f-run.hidden = true` for anyone who is not a DM and runs nothing, but
  `src/site/site.css:107-114` gives every `.card` `display: grid`, which overrides the `hidden` attribute. The Run
  card is shown to every signed-in person. A player who taps it lands on `/run/` ("You don't run any games yet")
  and from there on the DM library, which then errors (finding 4).
- **Evidence:** `src/site/table/index.html:36` (`<section class="card" id="f-run" ... hidden>`),
  `src/site/site.css:107-114`. `/api/me` for `ann@` answers `"gm":false` with her one game as `player`; the card is
  still on screen: `10-front-ann-390.png`. A scan of every table page for `[hidden]` elements that still render
  found exactly this one (`f-run display=grid`, for `ann@` and `out@`).
- **Why the tests pass:** `tests/e2e/table/test_table_home.py:330` treats anything under a `[hidden]` ancestor as
  not shown, so it never measures what is drawn.
- **Fix (acceptance criterion):** For a caller with `me.gm === false` and no game with role `gm`, `front-run` and
  its card have no client rects (`getClientRects().length === 0`) and are not in the accessibility tree. Add
  `[hidden] { display: none !important; }` (or `.card[hidden]`) to the shared stylesheet. The U2-AC2 test checks
  rendered visibility (`getClientRects` or Playwright `is_visible`), not the attribute.

---

## Major

### 2. Typing the code of a game you already play in offers "Bring which character?", then refuses it

- **Page:** `/play/` (join form)
- **What's wrong:** `join()` calls `offerBring()` whenever the code is accepted and the caller has any unplaced
  character (`src/site/table/play.js:340-345`). It does not check whether the caller already has a character in that
  game. Ann, already playing Juno in "Saturday crew", typed its code again: the page said "Joined.", offered
  "Bring Juno" (her second character) and, on tap, "You already have a character in that game." (a 409 also shows in
  the console). The "Games you play in" list above still said "No games yet" while the Bring card was open
  (`31-play-bring-390-dark.png`).
- **Evidence:** `90-ann-second-char-same-game-390.png`, `31-play-bring-390-dark.png`; `play.js:340-345`, `:370`.
- **Fix (AC):** After a code is accepted on `/play/`, if `chars.placed` already holds a character in that party
  (or `/api/characters` `open` does not list it), the page opens `/p/<id>?crawler=mine` straight away with no Bring
  card. `join-bring` is offered only for a game in `open`. When the Bring card shows, "Games you play in" already
  lists the joined game.

### 3. The player's Sheet tab offers Level + and AI Favor +, which the server always refuses with "That isn't yours to change"

- **Page:** `/p/<id>?crawler=mine`, Sheet tab
- **What's wrong:** The K decision (review-K1 (3), spec line 1477) says a player can't raise their own level, and
  AI Favor is DM-only. The Sheet still draws enabled `edit-level-plus` and `edit-ai-plus` steppers for a claimed
  player (`src/tracker/tracker.js:3001`). Tapping one shows the toast "That isn't yours to change."
  (`tracker.js:4930`) on the player's own character, which reads as a bug. The heading also says "Edit Juno"
  (`tracker.js:2997`) on a tab named Sheet.
- **Evidence:** `C-ann-level-plus-390.png` (level stays 1, toast shown).
- **Fix (AC):** For a claimed player (table and demo), `edit-level-plus` and `edit-ai-plus` are disabled (or absent)
  with a hint under them, "Your DM raises these". A `forbidden` refusal of an `edit` on the player's own crawler
  reads "Only your DM can raise that." and not "That isn't yours to change". The Sheet tab's heading reads
  "Sheet · <name>" (or "<name>'s sheet").

### 4. A non-DM is sent into the DM library and sees a raw 403 error over a full monster editor

- **Pages:** `/run/`, `/library/`
- **What's wrong:** `/run/` shows "Open the DM library" (`src/site/table/run/index.html:41`) and the DM-only note
  about the sign-in list to everyone. `/library/` for a non-DM draws the whole editor plus a red banner "Couldn't
  load your loot tables: the table server answered with an error (403)." (`src/library/page.js:632`), and Save can
  never work. Together with finding 1, a player reaches this in two taps from the front page.
- **Evidence:** `D-out-library-390.png`, `D-out-run-390.png`; the console shows four 403s.
- **Fix (AC):** On `/run/`, when `me.gm` is false: no `table-library` link and no `run-signin-note`; the empty
  text reads "Only DMs on the table's list can start a game. Ask your DM to add you to theirs." On `/library/`, when
  the first library request answers 403: the tabs, editor and Sample pack are not shown; one notice `lib-dm-only`
  reads "The DM library is for DMs." with a link home; no "answered with an error (403)" text.

### 5. The tour still shows the old demo screens: "GM link", "Party links", "Save crawler", "Start a live party"

- **Page:** `/tour/`
- **What's wrong:** ZA3-AC4 fixed the tour's words and links, but its pictures are pre-ZA screenshots. Step 1 shows
  "Crawler Intake" with the Party and GM rules tabs (gone on the table, ZA3-AC5). Step 3 shows "Save crawler" and
  "Copy party code" (ZA2-AC3). Step 4 shows "Start a live party" and "Add crawlers". Step 6 ("Start a game ... opens on
  its DM board") shows the party page with "GM link · Keep this private", "Copy GM link", "New party · GM" and "Edit".
  The ZB3 decision is "DM everywhere on screen"; these images put "GM" and every retired name back on screen, and
  step 6's picture contradicts its own text.
- **Evidence:** `crop-tour-1200-a.png`, `crop-tour-1200-b.png`; `src/site/tour/index.html:45-136`
  (`/tour/img/*.png`).
- **Fix (AC):** Every tour image is retaken from the current table build (seeded test game, no real codes). No
  tour image shows "GM", "party code", "Party links", "Crawler Intake", "Save crawler", "Start a live party" or the
  Party and GM rules tabs. The image for the "Start a game" step is the DM board header and game code strip. A
  test pins each image's file hash to a manifest written when the images were retaken, so a later UI change
  prompts a retake.

### 6. Starting spells vanish from the Fight tab when a fight starts, with no explanation

- **Page:** `/p/<id>?crawler=mine`, Fight tab
- **What's wrong:** Out of combat, Juno's Attacks and spells list Heal. Once the DM starts a fight, Heal is gone,
  because only Hotlist spells can be cast in combat (W2 decision (5)). A character brought from the builder starts
  with an empty Hotlist, though the builder's last step printed "Suggested Hotlist: Unarmed Combat, Axe, Heal". The
  player is not told why the spell went or how to get it back, and in a fight it is too late to fix.
- **Evidence:** w4 output before the fight (Heal listed) and `60-ann-fight-390.png` / w8 output during it (Heal
  absent); `src/tracker/tracker.js:1357-1358`.
- **Fix (AC) (non-GM part):** While In combat, for each Spell skill not on the Hotlist, the Attacks and spells list
  shows one muted line `fight-spell-off`: "<Spell> isn't on your Hotlist, so it can't be cast in a fight. Add it
  between fights on the Gear tab." Out of combat, if the Hotlist has free room and a Spell skill is not on it, the
  Hotlist row shows a one-tap "Put <Spell> on the Hotlist" (`hot-add-spell`). (Pre-filling the Hotlist is in the GM
  section, G1.)

### 7. Spoils and Give loot default to a sample crawler nobody plays

- **Page:** `/b/<id>` (Combat spoils, Give loot panel)
- **What's wrong:** ZA7-AC1 picks the game's first crawler as `spoil-who`, and the Give loot select does the same.
  In every new table game that is the sample Dana (ZB keeps the samples). In the run, one tap on Give put the
  "Brass bits" on "Dana (sample)", not on the player's Juno. ZB4-AC3 already leaves samples unticked in Level up for
  this reason.
- **Evidence:** w10 output ("Given to Dana"); `81-board-levelup-kill-390.png`, `03-board-new-1200.png` (Give to
  "Dana (sample)"); `src/combat/board.js:1556`.
- **Fix (AC):** `spoil-who` and the Give loot `Give to` select pick, first, the first crawler claimed by or assigned
  to a player, then the first non-sample, then the first crawler. Samples are listed last and keep their "(sample)"
  suffix.

### 8. The party page for a player who has not picked a crawler looks as if they already are one

- **Page:** `/p/<id>` join screen (table)
- **What's wrong:** Bea, before picking, sees the header sub-line "Crawler Dana · #2041187 · Human · Medium"
  (ZB3-AC4 moves the selected crawler there). The first crawler card is highlighted gold as selected, and there are
  two sets of "This is me" buttons: three in the join card and one beside each card. The game's name shows twice
  (the h1 "Saturday crew" and "Saturday crew · Player").
- **Evidence:** `A0-bea-joinscreen-390.png`.
- **Fix (AC):** For a player with no claimed crawler: no crawler is selected (no `aria-current`, no gold card), the
  header sub-line shows only "Pick your crawler below", and "This is me" appears once per crawler (inside
  `join-screen` only). For the DM and for an unclaimed player, the party bar shows the role alone ("DM", "Player")
  when the h1 is already the game's name.

---

## Minor

### 9. Party rows at 390 px: "Floor" and its number split across lines, and the chip overlaps the number

- **Page:** `/p/<id>` Party tab (DM and unclaimed players)
- **Evidence:** `crop-partyrows-390.png`, `40-dm-p_61f610f285-390-dark.png` ("Level 1 · Floor" / "1(Claimed").
  The meta span and the chips sit inline in one `<div>`: `src/tracker/tracker.js:850`.
- **Fix (AC):** At 360 to 430 px, `party-row-meta` never breaks between "Floor" and its number (use `white-space:
  nowrap` per item), and `party-row-claimed` / `sample-chip` start on their own line with no overlap of any text
  (check that the bounding boxes don't intersect).

### 10. Old names left on the table: "Party Tracker", "Crawler Intake", "DCC5 or DCT1 codes", "the tracker owns"

- **Pages:** `/p/<id>`, `/tracker/`
- **What's wrong:** ZA2 set one name per thing, but the party page's `<title>` is still "Party Tracker"
  (`src/tracker/index.html:6`). The empty texts say "Paste a code from the Crawler Intake builder"
  (`tracker.js:841`). The DM's Add crawlers box is labelled "Paste DCC5 or DCT1 codes" and says "After import the
  tracker owns the crawler" (`tracker.js:864-868`).
- **Fix (AC):** On the table, `/p/<id>`'s title is "<game name> · Character sheets" for the DM and "<crawler
  name> · <game name>" for a claimed player. No table page shows "Crawler Intake", "Party Tracker" or "DCC5 or DCT1".
  The Add crawlers label reads "Paste character codes", and the note reads "Once added, the crawler's ranks, level and
  gear change on its Sheet, not in the builder."

### 11. "Library" vs "DM library" on the board

- **Page:** `/b/<id>` Combat panel
- **Evidence:** `src/combat/board.js:275-277` "Create your first monster in the Library" / "Open the Library", while
  the Give loot panel and `/run/` say "Open the DM library" and the page is titled "DM library" (ZB3-AC1).
- **Fix (AC):** Every link to `/library/` reads "Open the DM library", and every mention is "DM library".

### 12. The library's empty text says "nothing here is made for you" next to a Sample pack button

- **Page:** `/library/`
- **Evidence:** `src/library/page.js:1159`, `crop-lib390.png`.
- **Fix (AC):** The empty text reads "No <things> yet. Make one, or load the Sample pack." (The pack is X's
  original content, so the old line is no longer true.)

### 13. A non-member opening a game link is told "This link no longer works", over a half-drawn header

- **Pages:** `/p/<id>`, `/b/<id>` for a signed-in email that is not in the game
- **Evidence:** w16 output: header "Party · Offline · 0 crawlers in this party", or "DM BOARD · Live game ·
  Offline", above the notice "This link no longer works" (`src/tracker/tracker.js:5446`, `src/board/page.js:286`).
  They never had a link, and "Offline" suggests a network fault.
- **Fix (AC):** On the table, the `signed-out` notice's title reads "You're not in this game", and the header shows
  only the brand, Home and Log out (no "Offline" pill, crawler count or "Live game").

### 14. The builder has no site brand in its header

- **Page:** `/builder/`
- **Evidence:** `13-builder-ann-390.png`. Every other table page (including the library since ZB5-AC6) has
  `[data-testid=brand]` "Crawler Tools" above its h1.
- **Fix (AC):** The table builder header shows `brand` "Crawler Tools" like `/play/`. The demo builder is unchanged.

### 15. The builder's crawler-number hint uses commas, then refuses commas

- **Page:** `/builder/` last step
- **Evidence:** `src/builder/builder.js:437` hint "500,000 to 12,900,000"; `:1133` error "Use digits only ... (no
  commas or spaces)". A player who copies the hint's style ("2,041,187") is refused.
- **Fix (AC):** The field accepts commas and spaces and strips them before checking (stored digits only), or the
  hint shows the range without commas. Either way, "2,041,187" and "2041187" give the same saved value or the same
  message.

### 16. "Sample" is decided by crawler number alone, so a player's own character can be marked a sample and cleared

- **Page:** `/b/<id>` roster, Level up, party page
- **Evidence:** `src/board/panels/roster.js:25-27` (`isSample` = identity number in `DCCSamples`); `tracker.js:4860`.
  The builder lets a player pick any number from 500,000 to 12,900,000, including the samples' (for example 2041187).
  If the DM adds that character with Add crawlers (unclaimed), it gets the Sample chip, is left unticked in Level
  up, and "Remove the sample crawlers" deletes it.
- **Fix (AC):** A crawler is a sample only if the server marked it so when it seeded the game (a `sample: true`
  flag on the record, set only by the seed, kept through edits, never accepted from an import). The number is not
  used.

### 17. Combat panel: the damage-type select is cut off, and the hint shows as an error before anything is typed

- **Page:** `/b/<id>` Combat, "Apply a hit to A"
- **Evidence:** `51-board-fight-1200.png`: "Auto (from the mo…" truncated in the 1200 px layout, and "Type the
  damage (0 to 9999), or pick a hit." drawn in the red error style on first view, with Apply disabled.
- **Fix (AC):** The Resist/Immune select's chosen text is not clipped at 1200 px or 390 px. The damage hint shows in
  the muted style until the DM types an invalid value or presses Apply.

### 18. The tracker-old link uses the browser's default link colour inside a button

- **Page:** `/tracker/` on the table
- **Evidence:** `crop-tracker-1200-light.png` (UA blue `#0000ee`, underlined, on a white button; light purple
  `#9e9eff` in dark); `src/tracker/tracker.js:796` (`a.btn`).
- **Fix (AC):** `tracker-old-home` uses the site's button colours (text colour equal to other `.btn` text), with at
  least 4.5:1 contrast in light and dark.

---

## Needs the GM's call (would change his goals or rules)

### G1. Start new characters with their spells on the Hotlist

The builder already prints a "Suggested Hotlist" that includes the starting spells. Bringing a character into a game
could put those spells (and suggested Hotlist weapons) on the Hotlist, so Heal is castable in the first fight
(finding 6). This changes what a new crawler starts with, so it is the GM's call. Possible AC: on first import into a
game, `kit.spells` holds the character's Spell skills (up to the Hotlist cap), and nothing else changes.

### G2. Who sees the Run area at all

Finding 1 restores the existing rule (U2-AC2: Run is hidden unless the caller is a DM or runs a game). If the GM wants
players to see a Run card that explains how to become a DM, that is a change to U2 and needs his word.

---

## Counts

- Blocker: 1 (finding 1)
- Major: 7 (findings 2 to 8)
- Minor: 10 (findings 9 to 18)
- For the GM: 2 (G1, G2)

Top 10, most harmful first: 1, 2, 4, 3, 5, 6, 7, 8, 16, 10.
