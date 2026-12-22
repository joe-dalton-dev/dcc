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
| `kit-item` (many, `data-id`) | one compact row per item in the kit (pack, Hotlist and equipped), in the order `kit-sort` picks; `kit-item-name` is the name; `kit-item-meta` the muted line (tier, kind, where, `×qty` when qty > 1, uses left, and effect and bonus, e.g. `Protection +3`); the note when there is one; `kit-item-menu` is the `⋯` button at the end (`aria-label` `Actions for <name>`, `aria-expanded`) (K3b) |
| `kit-item-acts` (inside the open `kit-item`) with `kit-item-equip` `kit-item-hot` `kit-item-pack` `kit-item-use` `kit-item-give` `kit-item-drop` | the row's action menu, shown only after its `kit-item-menu` is pressed, one open at a time; Escape or a tap elsewhere closes it; a button that can't apply is `disabled` (Use only for consumables, scrolls and items with uses; Equip not for slot `none`; Give only with another crawler) |
| `kit-sort` | select: `name` Name (default), `type` Type, `effect` Effect, `bonus` Bonus (K3b decision (3)) |
| `kit-slot-pick` | for held items: select `held1` / `held2` shown with Equip |
| `kit-give-to` | crawler select shown by Give |
| `kit-preview` | sheet shown by Equip and Give: `kit-preview-line` (many) lists `DCCKit.effects` (or `No sheet changes`), `kit-preview-ok` applies, `kit-preview-cancel` closes |
| `kit-add-name` `kit-add-kind` `kit-add-slot` `kit-add-qty` `kit-add-go` | add a typed-in item (kind select from `DCCLibrary.ITEM_KINDS`; `kit-add-slot` "Worn on" select, `none` (`Not worn`) then every slot id; tier bronze) |
| `kit-add-code` `kit-add-code-go` | add from a `DIT1.` code |
| `kit-msg` | the last refusal in words (`Hotlist is full`, `That slot is taken by …`, `Not a valid item code`, …) |
| `kit-note` (many) | `DCCKit.notes` lines |
| `kit-empty` | `Nothing carried yet` when the kit has no items |

## Equipment slots (inside `view-kit`, workstream K3)

Replaces the old `kit-slot` rows. Spec: `docs/SPEC.md`, "K3. Equipment slots".

| testid | What |
|---|---|
| `kit-doll` | the doll; `data-layout` is `biped` or `quadruped`; holds an `<svg>` figure (`kit-figure`) with the slot boxes placed around it (K3b) |
| `kit-layout` (2, `data-layout` `biped` / `quadruped`) | the layout toggle, `aria-pressed` on the one shown; buttons labelled `Two legs` and `Four legs` |
| `kit-acc-count` | `Accessories N/10` (kept) |
| `kit-pos` (many, `data-slot`) | one cell per slot id in the layout (biped hides `tail` when empty); `data-filled` `true` or `false`; class `on` (green) or `off` (grey); a small `<button>`: filled, its text is only the worn item names (comma-separated); empty, only the layout's short slot label (K3b); `aria-label` and `title` `<label>: <names>` or `<label>: empty` |
| `kit-pos-sheet` | the sheet a cell opens (a dialog, like `kit-preview`); its heading is the slot label |
| `kit-pos-item` (many, `data-id`) | one row per item worn in that slot, with `kit-pos-off` (Take off: `stow` to the pack) |
| `kit-pos-fit` `kit-pos-wear` | select of the carried (pack or Hotlist) items that fit the slot, and Wear, which opens the Equip preview (`kit-preview`) for it; both left out when none fit, with `kit-pos-none` `Nothing carried fits here` |
| `kit-pos-name` `kit-pos-add` | name box (with a `<datalist>` of generic example names for the slot) and `Add and wear`: `itemAdd` (kind `accessory` for an accessory slot, `weapon` for `held1`/`held2`, else `armour`; tier bronze; `slot` = this slot, or `held1` for either hand) then `equip` into this slot |
| `kit-pos-msg` | refusal in words inside the sheet (`Type the item name first`, `No room: at most 10 accessories, one belt and one cape`) |
| `kit-pos-close` | closes the sheet |

Labels (biped / quadruped): head Head; face Face / Muzzle; eyes Eyes; ears Ears; neck Neck / Collar; cape Cape; back Back / Saddle; torso Torso / Body; arms Arms / Front legs; wrist Wrists / Leg bands; hands Hands / Front paws; held1 Hand 1 / Mouth; held2 Hand 2 / Carried; ring Rings; nipple Nipple rings; piercing Piercings; waist Waist; legs Legs / Hind legs; knees Knees; feet Feet / Hind paws; tail Tail; other Other.

Test hook: `window.__dccTracker.kitLayout()` returns the layout shown.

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

### Open a loot box (spec X4-AC5)

Inside `kit-panel`, below the library item and code parts; uses `DCCLootBox.open` with the pack (no import needed) and the panel's box rng.

| testid | What |
|---|---|
| `box-type` | select of `DCCLootBox.TYPES` (value the id, text the label); `Earned by: …` under it |
| `box-tier` | select of the tiers (`bronze` … `celestial`, by name) |
| `box-open` | `Open the box`: opens one for the `loot-to` crawler's Floor |
| `box-result` | role=status card: the box's tier and type, `box-quip` (the opening line), `box-gold` (`<G> gold`, plain digits) and one `box-line` (many, `data-index` from 0) per item: name, `· <tier>`, and its `aiText` |
| `box-give` | `Give it all` to the `loot-to` crawler: one `itemAdd` per item, then `wealth` (`gold`, `+G`) when G > 0. Then `loot-result` reads `Box: N items and G gold → <crawler>` and the card closes. A refusal shows on `loot-msg` with how many items were already given |
| `box-reroll` | opens a new box of the same type and tier |

Test hook: `window.__dccTracker.setBoxRng(fn)` (`null` restores `Math.random`); it calls `DCCKitPanel.setBoxRng(fn)`.

## Test hook

`window.__dccTracker` gains `kit(id?)` (deep copy of the crawler's `kit`) and `setLibrary(store)` (replace the panel's library store with a `stores.js`-shaped fake).

Test hook (K3b): `window.__dccTracker.kitOrder()` returns the item ids of the `kit-item` rows in the order shown; `DCCKit.traits(item)` returns `{ effects: [words], bonus: n | null }`.

## Weight bands (K3c)

| testid | What |
|---|---|
| `kit-add-weight` | select in Add an item: `none` `Not set` first, then each `DCCKit.WEIGHTS` id by name |
| `kit-pos-weight` | the same select in the slot sheet, used by `Add and wear` |
| `kit-item-heavy` (inside a `kit-item`) | shown only when `DCCKit.liftOk` is false: `Too heavy to lift: needs STR <n>`, or `Can't be lifted by anyone` for `unliftable` |
| `kit-item-meta` | also carries the band name (e.g. `Heavy`) when the item has a weight |
| `kit-msg` | after adding or giving a too-heavy item, the same warning with the item name: `<name>: too heavy to lift (needs STR <n>)` / `<name>: can't be lifted by anyone` (the item is still added) |
| `kit-sort` | gains `weight` Weight: heaviest band first, then name, no weight last |

The library item editor gains a Weight select (`Not set` plus the bands); testid `item-weight`, next to `item-slot` (`docs/LIBRARY-UI.md`).
