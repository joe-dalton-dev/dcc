# Gear, advancement and loot: screen contract (workstream K2)

Adds to `docs/TRACKER-UI.md` and follows its conventions (testids, `aria-pressed`, real minus sign in readouts, render before the handler returns). Written before the UI; tests use only these testids, the test hook and the visible text listed. Spec: `docs/SPEC.md`, "Workstream K".

## Gear tab (`view-kit`)

A sixth tab `tab-kit` labelled `Gear`, shown when a crawler is selected.

| testid | What |
|---|---|
| `kit-gold` `kit-junk` | number inputs (apply on change), each with `<id>-minus` and `<id>-plus` |
| `kit-hot-count` | `Hotlist N/10` |
| `kit-hot` (many, `data-id` item id or `data-name` spell name) | one Hotlist entry; text is the name |
| `kit-spell-hot` (many, `data-name`) | one toggle per Spell skill on the sheet, `aria-pressed` when on the Hotlist |
| `kit-slot` (many, `data-slot`) | one row per slot id (the 7 single slots, then the accessories); text is the slot label and the item name or `Empty`. Accessory rows only for accessories worn, plus `kit-acc-count` `Accessories N/10` |
| `kit-item` (many, `data-id`) | one row per item in the kit (pack, Hotlist and equipped); text has name, tier, `×qty` when qty > 1, and the note |
| `kit-item-equip` `kit-item-hot` `kit-item-pack` `kit-item-use` `kit-item-give` `kit-item-drop` (many, inside a `kit-item`) | actions; a button that can't apply is `disabled` (Use only for consumables, scrolls and items with uses; Equip not for slot `none`; Give only with another crawler) |
| `kit-slot-pick` | for held items: select `held1` / `held2` shown with Equip |
| `kit-give-to` | crawler select shown by Give |
| `kit-preview` | sheet shown by Equip and Give: `kit-preview-line` (many) lists `DCCKit.effects` (or `No sheet changes`), `kit-preview-ok` applies, `kit-preview-cancel` closes |
| `kit-add-name` `kit-add-kind` `kit-add-qty` `kit-add-go` | add a typed-in item (kind select from `DCCLibrary.ITEM_KINDS`, tier bronze) |
| `kit-add-code` `kit-add-code-go` | add from a `DIT1.` code |
| `kit-msg` | the last refusal in words (`Hotlist is full`, `That slot is taken by …`, `Not a valid item code`, …) |
| `kit-note` (many) | `DCCKit.notes` lines |
| `kit-empty` | `Nothing carried yet` when the kit has no items |

## Advance (inside `view-edit`)

| testid | What |
|---|---|
| `adv-session` | `Session check (ranks 1–4)` |
| `adv-floor` | `Floor check (all ranks)` |
| `adv-learn` | select of Tried untrained names plus `None`; shown on Floors 1–2 only |
| `adv-row` (many, `data-name`) | result of the last check: `Dodge 3 → 4 (rolled 12)` or `Dodge stays 3 (rolled 2)`; a learned skill reads `Learned Climbing (rank 1)` |
| `adv-msg` | refusal, e.g. `Nothing ticked to check` |
| `lvl-reason` `lvl-n` `lvl-adjust` `lvl-d2` `lvl-all` `lvl-go` `lvl-msg` | GM only: Level up. `lvl-n` is the quest/other number or the boss tier select; `lvl-adjust` shows for `kill`, `lvl-d2` for `grind`; `lvl-all` levels every crawler in the party |

Typed dice: with the tracker's "type my dice" switch on, the checks ask for one d20 per skill (`adv-typed` (many, `data-name`) inputs, `adv-typed-go`).

## Loot panel (`DCCKitPanel`, GM only)

Mounted by the tracker inside `view-party` for the GM (party mode) and on this device, as `kit-panel`.

| testid | What |
|---|---|
| `loot-table` | select of the GM's loot tables |
| `loot-to` | crawler select |
| `loot-roll` | rolls the chosen table for the chosen crawler (`lootRoll`) |
| `loot-item` `loot-give` | select of the GM's library items, and give it (`itemAdd`) |
| `loot-code` `loot-code-go` | give a pasted `DIT1.` item |
| `loot-result` | `Loot: <text> → <crawler>` |
| `loot-msg` | refusal or store error, never silent |
| `loot-empty` | `No loot tables yet` with a link to `/library/` |

## Test hook

`window.__dccTracker` gains `kit(id?)` (deep copy of the crawler's `kit`) and `setLibrary(store)` (replace the panel's library store with a `stores.js`-shaped fake).
