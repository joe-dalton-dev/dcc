# Release notes

## Release candidates for GM acceptance (2026-12-09)

Both verified at commit `76b92dd` by an independent verifier (reports/verify-final.md). Published as separate test copies; the live Crawler Intake is unchanged until the GM accepts.

| Page | Version | Test copy |
|---|---|---|
| Crawler Intake | A-1.1-rc1 | https://claude.ai/artifact/4znXJNSHxLB6n3fPZzNr7E |
| Party Tracker | B-1.0-rc1 | https://claude.ai/artifact/5pNCT8Yjqv1KjVcZ7d82ZW |

### Evidence

| Suite | Result |
|---|---|
| Unit tests (rules + play modules) | 117 / 117 pass |
| Builder browser tests (1200 px and 390 px) | 799 / 799 pass, two identical runs, no console errors |
| Tracker browser tests (1200 px and 390 px, incl. axe-core light/dark) | 692 / 692 pass, two identical runs earlier, re-run at 76b92dd |
| PDF book-text check proven against the old broken build | 7 checks fail on 9877aa3, all pass now |
| Hand-checked fight walk-through at 390 px | every number matches the rules and rulings |
| Cross-page (A8-AC2): 5 golden crawlers | builder, tracker and rules module agree |
| v1 party codes | import into both pages unchanged |
| In the Claude artifact viewer | both pages start with no page errors |

Every acceptance criterion A1-AC1 … A8-AC2 and B1-AC1 … B20-AC4, plus N1–N8, has passing checks. Coverage tables: reports/verify-A.md, reports/verify-B2.md.

### What changed

**Crawler Intake A-1.1**
- A1: dead-end backgrounds disabled with the reason; warnings after back-edits; the roll never lands on a dead end (the step 11 bug).
- A2 Level 1 everywhere; A3 untrained-skills note (1 + STR on a hit); A4 animal combat per GM ruling; A5 text fixes; A6 PDF with book text never cut; A7 Dodge in Evade; A8 one shared rules module.
- Review fixes: escaped problem messages (a typed-script hole), live pips while typing, custom weapon checks, strict party-code decoding, 44 px tap targets (pips wrap to three rows on a phone).

**Party Tracker B-1.0 (new)**
- Import from DCC5 codes; status with Health Bar; damage the book's way with the working shown; Dying; heal, potions and rests (clearing injuries); attack, spell, skill, stat and Evade rolls with Advantage, modifiers, typed dice and GM-called degrees; AI Favor; action pips; roll log; edits with undo; DCT1 export; save on the device with a visible warning when it can't.
- Review fixes: crawlers can't vanish on reload, failed saves always show, two tabs can't overwrite each other, typed AI Favor rerolls, contrast and tap sizes.

### Known issues (not blocking)
- Tracker: past 40 reminders the oldest drop without a notice; the can't-save banner offers the export code of the crawler on screen, not the one whose save failed; custom weapons take one damage die; the DR field has no −/+; two moderate axe findings (tab bar landmark, heading order in import prompts).
- Builder: smallest PDF book text is 8 px (Throwing check type), readable but fine print.

### GM rulings (all settled by 11 Dec 2026; see docs/SPEC.md "Settled for the GM")
1. Spell damage: base die + INT mod at ranks 1–4; from rank 5 the spell's own upgrade die; no Table 14 die (GM, 10 Dec).
2. Popularity never goes below 0 (GM, 10 Dec).
3. Untrained note wording: kept as written (lead, 11 Dec; GM may override).
4. Table 14 above rank 11: ranks 12–15 use 1d10, the table's highest die, until a later book gives more (lead, 11 Dec; GM may override).
5. "AI Favor 1/2" on an attack or spell is awarded when the GM decides (GM, 10 Dec).
