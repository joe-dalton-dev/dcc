# GM library page: screen contract (workstream L2)

Written by the lead before the UI, from spec L2 and the approved mockups ("New monster form", "Items and equipment", "Encounter builder and bestiary"). Tests use only the `data-testid`s below, the test hook, and visible text the spec requires. The builder may add testids; none below is renamed or removed without telling the lead.

Conventions (as `docs/TRACKER-UI.md`)
- Every testid is unique on the page at any moment unless marked **(many)**. Rows marked (many) carry `data-id` (the record id) or `data-index` (position in a form list, from 0).
- Toggles and chips that can be on use `aria-pressed`. Tabs use `role="tab"` and `aria-selected`. Disabled controls have the `disabled` attribute and stay in the DOM.
- Readouts use plain digits, the real minus sign `−` (U+2212) and `+`; a mod prints as `+2`. Inputs hold ASCII digits.
- Hidden means not rendered, unless the entry says otherwise.
- Every typed value is shown as text (never markup).
- The page re-renders the preview on every `input` event; there is no separate "update preview" button.

## Test hook

`window.__dccLibrary`:

| Member | Does |
|---|---|
| `setRng(fn)` | replace the dice source for Roll buttons; `null` restores `Math.random` |
| `store()` | the store in use (`localStore` or `apiStore` object) |
| `mode()` | `'local'` or `'api'` |
| `dump()` | `Promise` of `{ monsters, items, encounters, loot }`, each the list of stored rows `{ id, version, value, updated }` |

`window.DCCLibrary`, `window.DCCRules`, `window.DCCPlay` are the module globals. Local storage keys start with `dcc.lib.`.

## Page frame

| testid | What |
|---|---|
| `lib-title` | page title `GM library` |
| `store-mode` | chip: `This device` (local store) or `Table` (API store) |
| `tab-monsters` `tab-items` `tab-encounters` `tab-loot` | tabs (`aria-selected`) |
| `view-monsters` `view-items` `view-encounters` `view-loot` | the views; only the selected one is rendered |
| `save-error` | role=alert line shown when the last save, delete or load failed (quota, network, `stale`, `limit`); text names the reason; cleared by the next successful save |
| `toast` | role=status confirmation (`Saved`, `Deleted`, `Copied`, `Sample pack added`) |
| `pack-open` | `Sample pack` (spec X4-AC2), above the error line; toggles the pack card (`aria-expanded`); reads `Close the sample pack` while it is open |
| `pack-card` | the card: says the pack is original content copied into the GM's own library as ordinary records, and what is in it (`pack-contents`: counts of monsters, items (and how many carry spells), encounters and loot tables, from `DCCPack`) |
| `pack-add` | `Add to my library`: `DCCPack.addTo(store)`; `disabled` while it runs; the lists reload after it |
| `pack-result` | role=status `Added N, skipped M` (N = every record added, M = records skipped because the GM already has one of that kind and name). A store failure shows on `save-error` (`Sample pack not added: …`) instead |

Each of the four views has the same list and import parts, with the prefix `mon-`, `item-`, `enc-` or `loot-` (written `<p>-` below):

| testid | What |
|---|---|
| `<p>-count` | `My monsters · N` / `My items · N` / `Saved encounters · N` / `Loot tables · N` |
| `<p>-empty` | shown when the list is empty: a "create your first …" prompt with a button `<p>-empty-new` |
| `<p>-row` (many, `data-id`) | one saved record: its name, a short line; clicking it opens it in the form |
| `<p>-new` | `+ New`: an empty form |
| `<p>-delete` | deletes the record open in the form (shown only for a saved record); asks no browser dialog: a second click on `<p>-delete-confirm` confirms |
| `<p>-delete-confirm` | shown after `<p>-delete` |
| `<p>-save` | Save; `disabled` while the form does not validate |
| `<p>-invalid` | shown while the form does not validate: the reasons, one per line, in plain words |
| `<p>-import-open` | `Import a share code` (not for loot) |
| `<p>-import-text` `<p>-import-go` | textarea and button; a good code fills the form (not saved yet) |
| `<p>-import-error` | shown for a bad code; nothing else changes |
| `<p>-share` | `Copy share code` (not for loot), shown for a form that validates; puts the code in `<p>-share-code` |
| `<p>-share-code` | read-only textarea with the code |

## Monsters (`view-monsters`)

Form fields (inputs; numbers are `type="number"`):

| testid | Field |
|---|---|
| `mon-name` `mon-where` `mon-type` | text |
| `mon-kind-<kind>` | kind buttons `mob` `elite` `boss` `rival` `npc` (`aria-pressed`) |
| `mon-size` | select 1–8 (`4 · Medium`) |
| `mon-level` | number |
| `mon-hb-slots` `mon-hb-each` | Health Bar slots and slot value |
| `mon-dr` `mon-surprise` `mon-evade` | numbers, each with a +F toggle `mon-dr-f` `mon-surprise-f` `mon-evade-f` (`aria-pressed`) |
| `mon-move` `mon-move-step` `mon-move-note` | feet, Step toggle, note |
| `mon-stat-STR` … `mon-stat-CHA` | stats; `mon-mod-STR` … readouts `mod +2` |
| `mon-resist-input` `mon-resist-add`, chips `mon-resist-chip` (many, `data-index`, each with its own remove button `mon-resist-remove`) | same for `vuln` and `immune` |
| `mon-attack-add`; per attack (many, `data-index`) `mon-attack` containing `mon-attack-name` `mon-attack-hit` `mon-attack-hit-f` `mon-attack-dmg` `mon-attack-dmg-f` `mon-attack-type` `mon-attack-shape` (select) `mon-attack-range` `mon-attack-splash` `mon-attack-debuff` `mon-attack-remove` | attacks |
| `mon-special-add`; per rule (many) `mon-special` with `mon-special-name` `mon-special-text` `mon-special-remove` | special rules |
| `mon-loot` | textarea |
| `mon-description` | textarea, "Description" section with the hint "Only you see this. Players never do." (spec Q2-AC1; at most 2,000 characters) |
| `mon-aitext` | textarea, "System AI says" section with the hint "Players see this." (`mon-aitext-hint`; spec X4-AC1; at most 500 characters; left out of the record when blank) |

Preview:

| testid | What |
|---|---|
| `mon-floor-1` `mon-floor-2` | Floor toggle for the preview (`aria-pressed`) |
| `mon-preview` | the card |
| `mon-preview-name`, `mon-preview-line` | name; `Mob · Medium (4) · <type> · Level 3 · <where>` |
| `mon-preview-health` | `3 slots of 2` |
| `mon-preview-evade` `mon-preview-dr` `mon-preview-surprise` `mon-preview-move` | numbers at the chosen Floor (+F added) |
| `mon-preview-stats` | `STR 3 (+2) · INT 2 (+1) · …` |
| `mon-preview-attack` (many) | `<name> · Evade vs <hit> · <damage> <type> · <range>` at the Floor; a debuff adds a line `Major Fail or worse: <debuff>` |
| `mon-preview-description` | the description, line breaks kept; only when not empty (spec Q2-AC1) |
| `mon-preview-aitext` | `System AI says` and the monster's `aiText`, line breaks kept; only when not empty (spec X4-AC1) |
| `mon-share-none` | shown instead of the share button when the code would pass 8 KiB |
| `mon-preview-board` | `On the combat board`: `<name> A  <slots>/<slots> slots · Evade <n> · DR <n>` from `mobFromMonster` |

## Items (`view-items`)

| testid | Field |
|---|---|
| `item-name` | text |
| `item-kind-<kind>` | `weapon` `armour` `accessory` `consumable` `scroll` `gear` |
| `item-tier-<tier>` | `bronze` … `celestial`, each showing its benefit count |
| `item-slot` | select of the spec's slots |
| `item-weight` | select: `Not set`, then the weight bands (`DCCKit.WEIGHTS`, spec K3c) |
| `item-dr` `item-uses` | numbers |
| `item-weapon` | the weapon section, rendered only for kind `weapon`: `item-w-skill` `item-w-stat` (select) `item-w-dmgstat` (select, with `None`) `item-w-die` `item-w-type` `item-w-range`, reminders `item-w-rem-input` `item-w-rem-add`, chips `item-w-rem-chip` (many) with `item-w-rem-remove` |
| `item-benefits-count` | `Benefits · N of M` |
| `item-benefit-roll` | `Roll` (uses `rollBenefit` with the hook's rng); adds a benefit with the rolled kind; disabled when the tier's count is reached or the tier is bronze |
| `item-benefit-pick` | select of benefit kinds for this item kind + `item-benefit-pick-add` |
| `item-benefit` (many, `data-index`) | one benefit: `item-benefit-kind` (readout), `item-benefit-stat` `item-benefit-skill` `item-benefit-text` `item-benefit-x` `item-benefit-when` (select) `item-benefit-remove` |
| `item-description` | textarea |
| `item-aitext` | textarea, "System AI says" section with the hint "Players see this." (`item-aitext-hint`; spec X4-AC1) |
| `item-card` | preview card from `DCCLibrary.itemCard`: `item-card-title` `item-card-tier` `item-card-line1` `item-card-line2` `item-card-reminder` (many) `item-card-description`, then `item-preview-aitext` (`System AI says` and the text; only when not empty) |

## Encounters (`view-encounters`)

| testid | What |
|---|---|
| `enc-floor` `enc-party` | Floor and party size numbers |
| `enc-search` | filters the bestiary by name |
| `enc-bestiary-row` (many, `data-id`) | one of the GM's monsters: name, level, `HB 3×2`, Evade at the Floor; `enc-bestiary-add` inside adds 1 to the encounter |
| `enc-bestiary-empty` | shown when the GM has no monsters: points to the Monsters tab |
| `enc-name` | encounter name |
| `enc-threat-<threat>` | `weak` `moderate` `strong` `overwhelming` (`aria-pressed`), each showing `about N mobs` (`8 or more` for overwhelming) from `threatCount` |
| `enc-entry` (many, `data-id` = monster id) | `<name>  A, B · HB … · Evade …`, with `enc-entry-minus` `enc-entry-count` `enc-entry-plus`; minus at 1 removes the entry |
| `enc-summary` | `What the party is facing`: `enc-summary-mobs` (`4 mobs, 4 attacks a round.`) `enc-summary-evade` (`Evade checks against 12 to 14.`) and a line with the threat and suggested count |
| `enc-missing` | shown when an entry names a monster that no longer exists |
| `enc-notes` | textarea |
| `enc-start` | `Start fight → combat board`, always `disabled`, with `enc-start-note` `Needs the combat board (coming next)` |

(`enc-save` is the view's `<p>-save`, labelled `Save for later`.)

## Loot tables (`view-loot`)

| testid | What |
|---|---|
| `loot-name` | text |
| `loot-tier` | select (`Any`, then the tiers) |
| `loot-entry-add`; `loot-entry` (many, `data-index`) with `loot-entry-text` `loot-entry-weight` `loot-entry-aitext` (optional "System AI says" text input, spec X4-AC1) `loot-entry-remove` | entries |
| `loot-roll` | `Roll`: uses `rollLoot` with the hook's rng; disabled with no entries |
| `loot-result` | the picked entry's text |

## Sample pack and loot boxes (spec X)

`window.DCCPack` (src/library/pack.js, data in src/library/pack-data.json, written into the served file by the build) and `window.DCCLootBox` (src/library/lootbox.js) are loaded on this page, the tracker pages and the DM board. Nothing from the pack is in the library until the GM presses `pack-add`.

## Start fight and browser keys (spec M4-AC5, ZA4-AC2)

Start fight leaves `{ encounterId, at }` under localStorage `dcc.combat.pending` and opens the path under `dcc.combat.tracker`: the DM board `/b/<id>` or the party page `/p/<id>` the GM opened last (`/tracker/` too on the demo). With nothing recorded it opens `/run/` on the table and `/tracker/` on the demo. The front page's Continue card reads `dccParty.last` (see docs/TRACKER-UI.md).
