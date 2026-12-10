# Rules summary for the tools (Floors 1–2)

Condensed from the DCC RPG project docs 01–04, 11 and 12 (GM rulings). Doc and section in brackets. If you can, read the full project docs with the Projects tool (`project_read`, paths `claude/01 Core Rules.md` … `claude/12 GM Rulings.md`). Where this summary and a project doc disagree, the doc wins: report it to the lead. Never invent a rule; raise an open question.

## Dice and checks [01 §2–5]
- Dice: d2, d4, d6, d8, d10, d12, d20. Always round down. GMs never roll the d20; players roll checks.
- Check = d20 + skill rank + stat mod. Stat check = d20 + stat mod.
- Difficulty: stat check 10 + F; unopposed skill 10 + 2F; opposed 10 + opponent's mod + F (F = Floor number).
- Advantage: roll 2 d20 keep higher; Disadvantage: keep lower; they cancel one for one; multiples don't stack.
- Degrees (compare total with Difficulty; natural 20 / 1 always win):

| Result | Name |
|---|---|
| Natural 20 | Critical Hit |
| Beat by 10+ | Amazing Success |
| Beat by 0–9 | Standard Success |
| Miss by 1–2 | Near Miss Fail |
| Miss by 3–9 | Standard Fail |
| Miss by 10+ | Major Fail |
| Natural 1 | Critical Fail |

- The GM announces the degree and keeps the margin hidden (except a Near Miss).
- Untrained [01 §3, 02 §6]: an Attack or Utility skill with no ranks rolls with Disadvantage, stat mod only. On Floors 1–2, note each skill tried untrained; at the end of a 2-hour session gain Rank 1 in one of them. No spells with no ranks (scrolls excepted). Passive skills can't be used untrained.
- Untrained attack damage [12]: 1 + STR mod on a hit, no die, whatever the weapon.

## AI Favor and actions [01 §6, §8]
- Spend AI Favor to reroll a d20 once per check (not on a natural 1), or for one extra non-attack action per round in combat.
- 2 actions per round in combat. Interrupts (Evade, Catcher, Heal, Intervene, Taunt) come from the same 2. No holding actions.
- Help: +1d2 (no skill) or +1d6 (has ranks) to an ally's non-combat check. Intervene: +1d6 to an ally's roll after it. Call a Play: 2d6 keep higher.

## Stats and derived values [02 §2, §5]
- Stat modifier (Table 1): 1–2 → +1; 3–5 → +2; 6–9 → +3; 10–19 → +4; 20–49 → +5; 50–99 → +6; 100–149 → +7; 150–199 → +8; 200–299 → +9; 300+ → +10.
- Enhanced score = unenhanced + gear/spells/buffs. Mods and derived values use the enhanced score.
- Health Bar: 10 slots, each worth the CON mod. Max mana = full INT score. Evade = d20 + DEX mod + buffs (+1 per Dodge rank [12]). DR starts 0. Move 20, Step 10. AI Favor: human 1, animal 0. Popularity 0. Level 1. Floor 1.

## Attacks and damage dice [02 §4, §6; 03 §3; 12]
- To hit = d20 + rank + stat mod (melee STR, ranged DEX, spells INT; each skill names its stat).
- Damage = base die + rank damage die + damage stat mod (some skills list no stat mod: Crossbow, Handgun, Shotgun).
- Table 14, rank damage die: rank 1 → +1; 2–3 → +1d2; 4–5 → +1d4; 6–7 → +1d6; 8–9 → +1d8; 10–11 → +1d10. (Read from a photo; the GM accepts it; keep in one table.)
- Natural 20 [12]: double only the base die (2× the dice count), then add rank die, stat mod, bonuses once.
- Amazing Success: + Floor number to damage.
- Major Fail on attack: miss with a consequence. Natural 1: worst outcome.
- Spells: INT to hit and damage; mana spent on cast. Heal: 1 mana, self only, heals 2 slots, Interrupt, max rank 1.

## Evade [03 §2–3]
- Evade is an Interrupt (1 action) that covers every attack on you that round, one roll per attack, Difficulty = the mob's attack value (the GM says it).
- Outcomes: Natural 20 or Amazing Success → avoid, and Advantage on your next attack against that mob. Standard Success → avoid. Near Miss → fail, an ally can Intervene. Standard Fail → hit. Major Fail → + Floor number damage and a Minor Injury after combat. Natural 1 → double damage and a Major Injury after combat.
- Area attacks: a successful Evade halves the damage (quarter in the splash zone).

## Taking damage [04 §1]
1. Subtract DR (works against every type).
2. Resistance: half. Vulnerability: double. Immunity: none (and no side effects).
3. Mark one slot per full slot value in what's left; ignore the remainder. Example: slot value 3, damage 14 → 4 slots.
- At 0 slots: Dying. Can't act. Countdown = CON mod rounds; −1 each Clean Up and −1 more each time they'd take damage. Healed to ≥ 1 slot ends Dying.
- Debuff damage ignores DR (stage 3).

## Healing, rest and mana [04 §2–3]
- Healing is in slots, never above 10. A % heal heals that share of slots (20% = 2 slots).

| Rest | Recovers |
|---|---|
| Calm hour | 1 slot and 5 mana |
| Short rest (2 h) | 5 slots and half max mana, rounded down. Ends a Minor Injury |
| Long rest (8 h) | Full Health Bar and mana. Removes Fatigued. Ends a Major Injury and a Long-Term Minor Injury |
| Full day (30 h) | Full Health Bar and mana. Ends a Long-Term Major Injury |

- Mana: max = INT score; never above max or below 0.
- Injuries (checks penalty): Minor −2, Major −5, Long-Term Minor −2, Long-Term Major −5. Fatigued −1 per stack.

## Health Bar colours and Popularity [11 §1, §3]
- Green 100–66%, yellow 66–33%, red 33–0%.
- Popularity tracked from Floor 2; everyone starts at 0.

## Healing items (GM, 10 Dec 2026)
- The tools ship no potions or other preset items. Health is healed by a number of slots (B4: never above 10, at least 1 slot ends Dying) and mana is restored by an amount or to full (never above max). The GM decides what any item they hand out does.

## Advancement [02 §8]
- Tick a skill whenever you attempt a check with it, success or fail. Passive skills mostly don't get ticks.
- Advancement check: d20 ≥ current rank → +1 rank (max 15). Rank ≤4: every 2 hours of play; rank 5+: each floor.
