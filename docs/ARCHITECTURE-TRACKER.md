# Tracker architecture and contracts (workstream B)

Read with `docs/ARCHITECTURE.md` (shared conventions), `docs/SPEC.md` (Workstream B, data model, and the final "Decisions from the mockup review" section) and `design/tracker-mockups.html` (the GM-approved layout).

## Files

```
src/rules/rules.js        creation rules (DCCRules). Workstream A owns it; B may only READ it.
src/rules/play.js         play rules (DCCPlay) — new, B builder owns it
src/tracker/index.html    tracker page template; its script and styles are src/tracker/tracker.js and tracker.css (F1)
docs/TRACKER-UI.md        the tracker's screen contract (data-testid list) — B builder writes it FIRST
tests/unit/play.test.mjs  unit tests for DCCPlay — B test writer
tests/e2e/tracker/test_tracker.py   — B test writer, written from SPEC + TRACKER-UI.md
```

`build.mjs` joins `rules.js`, `play.js` and `samples.js` into `js/dcc-rules.js`, loaded before the page script (see ARCHITECTURE.md, Build). Don't change `rules.js`: if the tracker needs a creation rule that `DCCRules` doesn't expose, ask the lead.

## Play module contract (`src/rules/play.js`)

Same packaging as rules.js: `var DCCPlay = (function(){ ... })(); if (typeof module==='object' && module.exports) module.exports = DCCPlay;`. It uses the global `DCCRules` in the browser; in Node it does `require('./rules.js')` when `DCCRules` is undefined. Pure functions: no DOM, no storage, no `Math.random` except through an injected `rng` (a function returning [0,1)), default `Math.random`. Every function names its rules source in a comment.

### Dice

| Function | Returns |
|---|---|
| `parseDie(s)` | `'1d10'` → `{n:1, sides:10}`; `'2d2'` → `{n:2, sides:2}`; `'1'` → `{n:0, sides:0, flat:1}` |
| `rollDie(sides, rng)` | integer 1..sides |
| `d20({adv, dis, rng, typed})` | `{dice:[..], kept, mode}`; mode `'normal'`, `'adv'` or `'dis'`; adv and dis cancel; `typed` = array of player-entered d20 values (validated 1–20, length 1 or 2 to match mode), else rolled |
| `validateTyped(values, sides)` | true if every value is an integer 1..sides |

### Checks and degrees [01 §3–5]

| Function | Returns |
|---|---|
| `difficulty(kind, floor, mod)` | `'stat'` → 10+F; `'unopposed'` → 10+2F; `'opposed'` → 10+mod+F |
| `DEGREES` | ordered list `[{id:'crit',label:'Critical Hit'},{id:'amazing',label:'Amazing Success'},{id:'success',label:'Success'},{id:'near',label:'Near Miss'},{id:'fail',label:'Fail'},{id:'major',label:'Major Fail'},{id:'critfail',label:'Critical Fail'}]` |
| `degree(total, target, natural)` | a degree id; natural 20 → `'crit'`, natural 1 → `'critfail'` always |
| `check({rank, statMod, mod, standing, adv, dis, untrained, rng, typed})` | `{roll /* d20() result */, natural, total, untrained}`; total = kept + rank + statMod + mod + standing; `untrained` forces a Disadvantage source and rank 0 |

### Damage rolls [02 §4, §6; 03 §3; 12]

`damage({baseDie, rankDie, statMod, crit, amazing, floor, untrained, rng, typed})` →
`{parts:[{label, die, rolls, sum}], flat, total}`
- normal: base die + rank die (`DCCRules.rankDie(rank)`) + statMod (statMod may be 0 for skills with no damage stat)
- `crit` (natural 20): base die count doubled; rank die and statMod once; no Floor
- `amazing`: + floor
- `untrained`: total = 1 + statMod (STR) (+ floor if amazing), no dice
- `typed`: `{base:[...], rank:[...]}` player-entered values, validated against the die sizes

### Taking damage [04 §1; 12]

`applyDamage({amount, slotValue, dr, mode})` → `{afterDR, afterMode, slots, working}`
- afterDR = max(0, amount − dr); mode `'normal'|'resist'|'vuln'|'immune'` → afterDR, ⌊afterDR/2⌋, afterDR×2, 0; slots = ⌊afterMode / slotValue⌋.
- `working` is a short human line that contains the amount, the DR, the result and the slot count, e.g. `14 − 2 DR = 12 → 4 slots`.

`evadeDamage({degree, amount, floor, area})` → `{amount, avoided, injury, advantageNext}` — applied BEFORE `applyDamage` (GM ruling):
- `crit` or `amazing` → avoided, advantageNext true; `success` → avoided (area: amount halved, not avoided)
- `near`, `fail` → amount unchanged
- `major` → amount + floor, injury `'Minor Injury'`; `critfail` → amount × 2, injury `'Major Injury'`

### Record and state [SPEC data model; 04 §2–3]

| Function | Returns |
|---|---|
| `SCHEMA` | `1` |
| `fromCode(code, {now, id})` | a new crawler record from a `DCC5.` code via `DCCRules.decode`, `skills`, `stats`, `derived`; throws `Error('old')` / `Error('bad')` |
| `derive(record)` | `{mods:{STR..}, slotValue, health, healthNow, pct, band /* 'green'|'yellow'|'red'|'dead' */, maxMana, evadeBonus, dodge, standing}` from ENHANCED stats; band by current health: ≥70% green, 40–60% yellow, 10–30% red, 0 → `'dead'` only when dead, else red |
| `heal(record, slots)` | new record; never above 10 slots; ≥1 slot ends Dying |
| `takeSlots(record, slots)` | new record; at 0 → Dying with countdown = CON mod; damage while Dying → countdown −1 |
| `tickDying(record)` | countdown −1; at 0 → `state.dead = true` |
| `rest(record, kind)` | `'hour'` +1 slot +5 mana; `'short'` +5 slots, + ⌊max/2⌋ mana, ends Minor Injury; `'long'`/`'day'` full health and mana, `'long'` ends Major Injury, Long-Term Minor Injury and all Fatigued, `'day'` also ends Long-Term Major Injury; mana capped at max |
| `spendMana(record, n)` | new record, or throws `Error('mana')` when short |
| `exportCode(record)` / `importExport(code)` | `'DCT1.'` + base64 JSON of the record (no log); import validates every field and caps strings at 400 chars, throws on bad input |
| `upgrade(raw)` | record at `SCHEMA`, or throws `Error('schema')` |
| `sameCrawler(a, b)` | true when identity name and crawler number match |

Records are plain JSON objects shaped as the SPEC data model; every function returns a NEW object (no mutation), so undo can keep previous records.

## Page rules

- Single file, same look as the builder (Bungee + Barlow, red/black/gold, light and dark via `light-dark()`), phone first (390 px), 44 px targets, every user string escaped.
- Storage: `localStorage` key `dccTracker.v1.crawler.<id>` per crawler, `dccTracker.v1.log.<id>` per log, `dccTracker.v1.ui` for UI prefs; always in try/catch; a failed write shows the B11-AC2 banner.
- Test hook: `window.__dccTracker = { records: () => [...], current: () => record, setRng: fn => {...} }` so tests can make dice deterministic.
- Screen contract: before building the UI, the builder writes `docs/TRACKER-UI.md` listing a `data-testid` for every control and readout the ACs need (import box, party rows, health slots, mana, each roll option, degree chips, damage form, rest buttons, undo, edit fields, export, log rows, banners …), with what each shows. Tests use only those testids, the test hook, and visible text required by the spec.
