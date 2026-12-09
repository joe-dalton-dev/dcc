// Unit tests for the play rules module DCCPlay (docs/ARCHITECTURE-TRACKER.md "Play module contract";
// SPEC workstream B and "Decisions from the mockup review"; docs/RULES.md).
// Every expected value is hand-computed from docs/RULES.md. Every test name starts with the AC id it checks.
// Dice are deterministic: a sequence-based fake rng (seed printed below) or typed values.
// Run: node --test tests/unit/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const PLAY_PATH = process.env.DCC_PLAY_PATH ? path.resolve(process.cwd(), process.env.DCC_PLAY_PATH) : '../../src/rules/play.js';

let P0 = null, loadError = null;
try { P0 = require(PLAY_PATH); } catch (e) { loadError = e; }
const Rules = require('../../src/rules/rules.js');
const P = () => {
  if (loadError) throw new Error(`cannot load play module ${PLAY_PATH}: ${loadError.message}`);
  return P0;
};
const fn = (name) => {
  const f = P()[name];
  assert.equal(typeof f, 'function', `DCCPlay.${name} must be a function`);
  return f;
};

const SEED = 20261209;
console.log(`# play.test.mjs fixed seed ${SEED} (fake rng is sequence based; the seed only labels the run)`);

// ---------------------------------------------------------------- helpers
const clone = (o) => JSON.parse(JSON.stringify(o));
const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const gold = (id) => GOLDEN.find((c) => c.id === id);
const codeOf = (id) => Rules.encode(clone(gold(id).draft));
const NOW = '2026-12-09T20:00:00.000Z';
const rec = (id) => fn('fromCode')(codeOf(id), { now: NOW, id: 'test-' + id });

/** Fake rng: returns the midpoint of each wanted face in turn, so both floor(r*s)+1 and ceil(r*s) give that face.
 *  faces = [[face, sides], ...]. After the list runs out it returns 0.5. */
function seqRng(faces) {
  let i = 0;
  const f = () => {
    const x = faces[i++];
    if (!x) return 0.5;
    return (x[0] - 0.5) / x[1];
  };
  f.used = () => i;
  return f;
}
const constRng = (v) => () => v;

// Record field access follows the "Record" section of docs/TRACKER-UI.md:
// state { slotsLost, mana, aiFavor, popularity, level, floor, dr, standing:{v,note}, dying /* null or rounds */, dead, reminders:[{t,pen,on}] },
// stats { STR:{base,enh}, ... }, skills [{ n, rk, ... }], identity { name, no, ... }.
const st = (r) => r.state;
const manaOf = (r) => st(r).mana;
const slotsLeft = (r) => 10 - st(r).slotsLost;
const dyingOf = (r) => (typeof st(r).dying === 'number' ? st(r).dying : null);
const isDying = (r) => typeof st(r).dying === 'number' && !st(r).dead;
const PEN = { 'Minor Injury': -2, 'Major Injury': -5, 'Long-Term Minor Injury': -2, 'Long-Term Major Injury': -5, Fatigued: -1 };
function withInjuries(r, list) {
  const o = clone(r);
  o.state.reminders = (o.state.reminders || []).concat(list.map((t) => ({ t, pen: PEN[t], on: true })));
  return o;
}
const injuryNames = (r) => (st(r).reminders || []).map((x) => x.t);
function setEnhanced(r, stat, v) {
  const o = clone(r);
  o.stats[stat].enh = v;
  return o;
}
const unenhanced = (r, stat) => r.stats[stat].base;
const pct100 = (p) => (p > 0 && p < 1 ? Math.round(p * 100) : p);
const take = (r, n) => fn('takeSlots')(r, n);

// ---------------------------------------------------------------- dice
test('B8-AC1 parseDie reads dice strings and the flat rank-1 die', () => {
  const parseDie = fn('parseDie');
  const a = parseDie('1d10');
  assert.equal(a.n, 1); assert.equal(a.sides, 10);
  const b = parseDie('2d2');
  assert.equal(b.n, 2); assert.equal(b.sides, 2);
  const c = parseDie('1');
  assert.equal(c.n, 0); assert.equal(c.sides, 0); assert.equal(c.flat, 1);
});

test('B8-AC1 rollDie returns 1..sides through the injected rng', () => {
  const rollDie = fn('rollDie');
  assert.equal(rollDie(20, constRng(0)), 1);
  assert.equal(rollDie(20, constRng(0.9999999)), 20);
  assert.equal(rollDie(10, seqRng([[7, 10]])), 7);
  for (let i = 0; i < 200; i++) {
    const v = rollDie(6, constRng(i / 200));
    assert.ok(Number.isInteger(v) && v >= 1 && v <= 6, `rollDie(6) gave ${v}`);
  }
});

test('B8-AC2 validateTyped accepts integers 1..sides only', () => {
  const v = fn('validateTyped');
  assert.equal(v([1, 20], 20), true);
  assert.equal(v([7], 10), true);
  assert.equal(v([0], 20), false);
  assert.equal(v([21], 20), false);
  assert.equal(v([11], 10), false);
  assert.equal(v([2.5], 20), false);
  assert.equal(v([NaN], 20), false);
  assert.equal(v([3, 3], 2), false);
});

test('B5-AC1 d20 normal rolls one die', () => {
  const r = fn('d20')({ rng: seqRng([[13, 20]]) });
  assert.equal(r.mode, 'normal');
  assert.deepEqual(r.dice, [13]);
  assert.equal(r.kept, 13);
});

test('B5-AC1 d20 Advantage keeps the higher, Disadvantage the lower', () => {
  const d20 = fn('d20');
  const a = d20({ adv: true, rng: seqRng([[14, 20], [9, 20]]) });
  assert.equal(a.mode, 'adv'); assert.equal(a.dice.length, 2); assert.equal(a.kept, 14);
  const a2 = d20({ adv: true, rng: seqRng([[3, 20], [18, 20]]) });
  assert.equal(a2.kept, 18);
  const d = d20({ dis: true, rng: seqRng([[15, 20], [7, 20]]) });
  assert.equal(d.mode, 'dis'); assert.equal(d.dice.length, 2); assert.equal(d.kept, 7);
});

test('B5-AC1 d20 Advantage and Disadvantage together cancel to one plain d20', () => {
  const r = fn('d20')({ adv: true, dis: true, rng: seqRng([[11, 20], [2, 20]]) });
  assert.equal(r.mode, 'normal');
  assert.equal(r.dice.length, 1);
  assert.equal(r.kept, 11);
});

test('B8-AC1 d20 uses typed values instead of rolling', () => {
  const d20 = fn('d20');
  let called = 0;
  const rng = () => { called++; return 0.5; };
  assert.equal(d20({ typed: [17], rng }).kept, 17);
  const a = d20({ adv: true, typed: [14, 9], rng });
  assert.deepEqual([...a.dice].sort((x, y) => x - y), [9, 14]);
  assert.equal(a.kept, 14);
  assert.equal(d20({ dis: true, typed: [14, 9], rng }).kept, 9);
  assert.equal(called, 0, 'typed dice must not call the rng');
});

test('B8-AC2 d20 refuses out-of-range or wrongly counted typed values', () => {
  const d20 = fn('d20');
  assert.throws(() => d20({ typed: [21] }));
  assert.throws(() => d20({ typed: [0] }));
  assert.throws(() => d20({ typed: [4.5] }));
  assert.throws(() => d20({ adv: true, typed: [14] }), 'Advantage needs two typed d20s');
  assert.throws(() => d20({ typed: [14, 9] }), 'a normal roll takes one typed d20');
});

// ---------------------------------------------------------------- difficulty and degree
test('B6-AC1 difficulty on Floor 1: stat 11, unopposed 12, opposed 11 + mod', () => {
  const d = fn('difficulty');
  assert.equal(d('stat', 1), 11);
  assert.equal(d('unopposed', 1), 12);
  assert.equal(d('opposed', 1, 2), 13);
  assert.equal(d('opposed', 1, 0), 11);
  assert.equal(d('opposed', 1, 4), 15);
});

test('B6-AC1 difficulty on Floor 2: stat 12, unopposed 14, opposed 12 + mod', () => {
  const d = fn('difficulty');
  assert.equal(d('stat', 2), 12);
  assert.equal(d('unopposed', 2), 14);
  assert.equal(d('opposed', 2, 3), 15);
});

test('B6-AC2 DEGREES are the seven degrees in order', () => {
  assert.deepEqual(P().DEGREES.map((x) => x.id), ['crit', 'amazing', 'success', 'near', 'fail', 'major', 'critfail']);
  assert.deepEqual(P().DEGREES.map((x) => x.label),
    ['Critical Hit', 'Amazing Success', 'Success', 'Near Miss', 'Fail', 'Major Fail', 'Critical Fail']);
});

test('B6-AC2 degree boundaries against target 12', () => {
  const deg = fn('degree');
  const cases = [
    [22, 'amazing'], [30, 'amazing'], // beat by 10+
    [21, 'success'], [12, 'success'], // beat by 0-9
    [11, 'near'], [10, 'near'], // miss by 1-2
    [9, 'fail'], [3, 'fail'], // miss by 3-9
    [2, 'major'], [-5, 'major'], // miss by 10+
  ];
  for (const [total, want] of cases) assert.equal(deg(total, 12, 10), want, `total ${total} vs 12`);
});

test('B6-AC2 a natural 20 and a natural 1 always win', () => {
  const deg = fn('degree');
  assert.equal(deg(5, 30, 20), 'crit');
  assert.equal(deg(40, 12, 20), 'crit');
  assert.equal(deg(40, 12, 1), 'critfail');
  assert.equal(deg(1, 12, 1), 'critfail');
});

// ---------------------------------------------------------------- checks
test('B5-AC1 B14-AC1 B14-AC2 check total = kept + rank + stat mod + modifier + standing', () => {
  const check = fn('check');
  const r = check({ rank: 3, statMod: 3, mod: 1, standing: -2, adv: true, typed: [14, 9] });
  assert.equal(r.roll.kept, 14);
  assert.equal(r.natural, 14);
  assert.equal(r.total, 19); // mockup 3b: 14 + 3 rank + 3 STR + 1 mod - 2 standing
  assert.ok(!r.untrained);
  const r2 = check({ rank: 0, statMod: 2, mod: 0, standing: 0, rng: seqRng([[11, 20]]) });
  assert.equal(r2.total, 13); // B7-AC4 stat check: d20 + stat mod
});

test('B7-AC2 B16-AC1 untrained check: rank forced to 0 and Disadvantage', () => {
  const check = fn('check');
  const r = check({ rank: 3, statMod: 3, mod: 0, standing: -2, untrained: true, typed: [15, 7] });
  assert.equal(r.roll.mode, 'dis');
  assert.equal(r.roll.kept, 7);
  assert.equal(r.total, 8); // mockup 3c: 7 + 3 STR - 2 standing
  assert.equal(r.untrained, true);
  const r2 = check({ rank: 0, statMod: 2, untrained: true, rng: seqRng([[6, 20], [16, 20]]) });
  assert.equal(r2.roll.kept, 6);
  assert.equal(r2.total, 8);
});

test('B7-AC2 untrained is one Disadvantage source: Advantage cancels it', () => {
  const r = fn('check')({ rank: 0, statMod: 1, untrained: true, adv: true, rng: seqRng([[12, 20], [3, 20]]) });
  assert.equal(r.roll.mode, 'normal');
  assert.equal(r.total, 13);
});

test('B6-AC2 check reports the natural die for degree', () => {
  const r = fn('check')({ rank: 3, statMod: 3, typed: [20] });
  assert.equal(r.natural, 20);
  assert.equal(fn('degree')(r.total, 99, r.natural), 'crit');
});

// ---------------------------------------------------------------- damage rolls
const WH = { baseDie: '1d10', rankDie: '1d2', statMod: 3, floor: 1 }; // Warhammer rank 3 (Table 14 -> 1d2), STR mod 3

test('B5-AC2 Warhammer rank 3, STR mod 3: 1d10 + 1d2 + 3', () => {
  const dmg = fn('damage');
  assert.equal(dmg({ ...WH, typed: { base: [6], rank: [1] } }).total, 10);
  assert.equal(dmg({ ...WH, rng: constRng(0) }).total, 1 + 1 + 3);
  assert.equal(dmg({ ...WH, rng: constRng(0.9999999) }).total, 10 + 2 + 3);
  const r = dmg({ ...WH, typed: { base: [6], rank: [1] } });
  assert.ok(Array.isArray(r.parts));
  assert.equal(r.parts.reduce((s, p) => s + p.sum, 0) + r.flat, r.total, 'parts + flat add up to total');
});

test('B5-AC2 rank 1 die is a flat +1 (Table 14)', () => {
  // Back Claw rank 1: 1d6 + 1 + STR mod 2
  assert.equal(fn('damage')({ baseDie: '1d6', rankDie: '1', statMod: 2, floor: 1, typed: { base: [4] } }).total, 7);
  assert.equal(fn('damage')({ baseDie: '1d6', rankDie: '1', statMod: 2, floor: 1, rng: constRng(0) }).total, 4);
});

test('B5-AC2 Handgun has no damage stat mod: 1d8 + 1d2', () => {
  assert.equal(fn('damage')({ baseDie: '1d8', rankDie: '1d2', statMod: 0, floor: 1, typed: { base: [5], rank: [2] } }).total, 7);
  assert.equal(fn('damage')({ baseDie: '1d8', rankDie: '1d2', statMod: 0, floor: 1, rng: constRng(0.9999999) }).total, 10);
});

test('B5-AC3 natural 20 doubles only the base die; rank die and stat mod once', () => {
  const dmg = fn('damage');
  const r = dmg({ ...WH, crit: true, typed: { base: [7, 4], rank: [2] } });
  assert.equal(r.total, 16); // mockup 3b: 2d10 [7,4] + 1d2 [2] + 3 STR
  const base = r.parts.find((p) => Array.isArray(p.rolls) && p.rolls.length === 2);
  assert.ok(base, 'a part with the two base-die rolls');
  assert.deepEqual(base.rolls, [7, 4]);
  assert.equal(base.sum, 11);
  assert.equal(dmg({ ...WH, crit: true, rng: constRng(0.9999999) }).total, 10 + 10 + 2 + 3);
  assert.equal(dmg({ ...WH, crit: true, rng: constRng(0) }).total, 1 + 1 + 1 + 3);
});

test('B5-AC3 Amazing Success adds the Floor number', () => {
  const dmg = fn('damage');
  assert.equal(dmg({ ...WH, amazing: true, typed: { base: [6], rank: [1] } }).total, 11); // mockup 3b
  assert.equal(dmg({ ...WH, floor: 2, amazing: true, typed: { base: [6], rank: [1] } }).total, 12);
});

test('B5-AC3 (lead decision) a natural 20 does not also add the Floor', () => {
  const dmg = fn('damage');
  assert.equal(dmg({ ...WH, floor: 3, crit: true, typed: { base: [7, 4], rank: [2] } }).total, 16);
  assert.equal(dmg({ ...WH, floor: 3, crit: true, amazing: true, typed: { base: [7, 4], rank: [2] } }).total, 16);
});

test('B16-AC1 untrained hit: 1 + STR mod, no die, whatever the weapon', () => {
  const dmg = fn('damage');
  let called = 0;
  const rng = () => { called++; return 0.5; };
  const r = dmg({ baseDie: '1d10', rankDie: '1d2', statMod: 3, floor: 1, untrained: true, rng });
  assert.equal(r.total, 4); // mockup 3c: 1 + 3 STR
  assert.equal(called, 0, 'no die rolled');
  assert.ok(r.parts.every((p) => !p.rolls || p.rolls.length === 0), 'no dice parts');
  assert.equal(dmg({ baseDie: '1d8', rankDie: '1d4', statMod: 1, floor: 1, untrained: true, rng }).total, 2);
});

test('B16-AC1 (lead decision) untrained hit gets + Floor on an Amazing Success', () => {
  const dmg = fn('damage');
  assert.equal(dmg({ baseDie: '1d10', rankDie: '1d2', statMod: 3, floor: 2, untrained: true, amazing: true }).total, 6);
});

test('B8-AC2 typed damage dice outside their range are refused', () => {
  const dmg = fn('damage');
  assert.throws(() => dmg({ ...WH, typed: { base: [11], rank: [1] } }));
  assert.throws(() => dmg({ ...WH, typed: { base: [0], rank: [1] } }));
  assert.throws(() => dmg({ ...WH, typed: { base: [5], rank: [3] } }));
});

// ---------------------------------------------------------------- taking damage
test('B3-AC2 slot value 3, damage 14, DR 0: 4 slots', () => {
  const r = fn('applyDamage')({ amount: 14, slotValue: 3, dr: 0, mode: 'normal' });
  assert.equal(r.afterDR, 14); assert.equal(r.afterMode, 14); assert.equal(r.slots, 4);
});

test('B3-AC2 slot value 3, damage 14, DR 2: 4 slots', () => {
  const r = fn('applyDamage')({ amount: 14, slotValue: 3, dr: 2, mode: 'normal' });
  assert.equal(r.afterDR, 12); assert.equal(r.slots, 4);
});

test('B3-AC2 slot value 2, damage 1: no slots', () => {
  assert.equal(fn('applyDamage')({ amount: 1, slotValue: 2, dr: 0, mode: 'normal' }).slots, 0);
});

test('B3-AC1 resistance halves, vulnerability doubles, immunity zeroes, after DR, rounding down', () => {
  const ap = fn('applyDamage');
  const res = ap({ amount: 14, slotValue: 2, dr: 2, mode: 'resist' });
  assert.equal(res.afterDR, 12); assert.equal(res.afterMode, 6); assert.equal(res.slots, 3);
  const vul = ap({ amount: 14, slotValue: 2, dr: 2, mode: 'vuln' });
  assert.equal(vul.afterMode, 24); assert.equal(vul.slots, 12);
  const imm = ap({ amount: 14, slotValue: 2, dr: 2, mode: 'immune' });
  assert.equal(imm.afterMode, 0); assert.equal(imm.slots, 0);
  const odd = ap({ amount: 13, slotValue: 2, dr: 0, mode: 'resist' });
  assert.equal(odd.afterMode, 6); assert.equal(odd.slots, 3);
  assert.equal(ap({ amount: 11, slotValue: 3, dr: 0, mode: 'normal' }).slots, 3, 'remainder ignored');
});

test('B3-AC1 DR larger than the damage leaves 0', () => {
  const r = fn('applyDamage')({ amount: 1, slotValue: 2, dr: 2, mode: 'normal' });
  assert.equal(r.afterDR, 0); assert.equal(r.slots, 0);
  assert.equal(fn('applyDamage')({ amount: 3, slotValue: 1, dr: 5, mode: 'vuln' }).slots, 0);
});

test('B3-AC3 the working line shows amount, DR, result and slots', () => {
  const w = fn('applyDamage')({ amount: 14, slotValue: 3, dr: 2, mode: 'normal' }).working;
  assert.equal(typeof w, 'string');
  const nums = (w.match(/\d+/g) || []).map(Number);
  for (const n of [14, 2, 12, 4]) assert.ok(nums.includes(n), `working "${w}" should contain ${n}`);
  assert.match(w, /DR/);
  assert.match(w, /slot/);
});

// ---------------------------------------------------------------- Evade outcomes (before DR)
test('B13-AC3 Evade natural 20 or Amazing: avoided, Advantage on the next attack', () => {
  const ev = fn('evadeDamage');
  for (const d of ['crit', 'amazing']) {
    const r = ev({ degree: d, amount: 14, floor: 1 });
    assert.equal(r.avoided, true, d); assert.equal(r.advantageNext, true, d);
  }
});

test('B13-AC2 Evade Success avoids; Near Miss and Fail take the damage entered', () => {
  const ev = fn('evadeDamage');
  const s = ev({ degree: 'success', amount: 14, floor: 1 });
  assert.equal(s.avoided, true); assert.ok(!s.advantageNext);
  for (const d of ['near', 'fail']) {
    const r = ev({ degree: d, amount: 14, floor: 1 });
    assert.equal(r.amount, 14, d); assert.ok(!r.avoided, d); assert.ok(!r.injury, d);
  }
});

test('B13-AC2 Evade Major Fail adds the Floor and notes a Minor Injury', () => {
  const r = fn('evadeDamage')({ degree: 'major', amount: 14, floor: 1 });
  assert.equal(r.amount, 15); assert.equal(r.injury, 'Minor Injury'); assert.ok(!r.avoided);
  assert.equal(fn('evadeDamage')({ degree: 'major', amount: 14, floor: 2 }).amount, 16);
});

test('B13-AC2 Evade natural 1 doubles the damage and notes a Major Injury', () => {
  const r = fn('evadeDamage')({ degree: 'critfail', amount: 14, floor: 1 });
  assert.equal(r.amount, 28); assert.equal(r.injury, 'Major Injury'); assert.ok(!r.avoided);
});

test('B13-AC4 Evade success against an area attack halves the damage (round down)', () => {
  const ev = fn('evadeDamage');
  const r = ev({ degree: 'success', amount: 14, floor: 1, area: true });
  assert.equal(r.amount, 7); assert.equal(r.avoided, false);
  assert.equal(ev({ degree: 'success', amount: 15, floor: 1, area: true }).amount, 7);
  assert.equal(ev({ degree: 'fail', amount: 14, floor: 1, area: true }).amount, 14, 'a failed Evade does not halve');
});

test('B13-AC2 (GM ruling) Evade outcome is applied BEFORE DR (mockup 4a examples, slot value 2, DR 2)', () => {
  const ev = fn('evadeDamage'), ap = fn('applyDamage');
  const run = (degree, area) => ap({ amount: ev({ degree, amount: 14, floor: 1, area }).amount, slotValue: 2, dr: 2, mode: 'normal' });
  const maj = run('major');
  assert.equal(maj.afterDR, 13); assert.equal(maj.slots, 6);
  const c1 = run('critfail');
  assert.equal(c1.afterDR, 26); assert.equal(c1.slots, 13);
  const area = run('success', true);
  assert.equal(area.afterDR, 5); assert.equal(area.slots, 2);
});

// ---------------------------------------------------------------- record from a code
test('B1-AC1 fromCode builds a record whose derived values equal the builder (golden 1-5)', () => {
  for (const g of GOLDEN) {
    const r = rec(g.id), d = fn('derive')(r), e = g.expected;
    assert.equal(r.schema, 1, `golden ${g.id} schema`);
    assert.equal(P().SCHEMA, 1);
    assert.equal(r.id, 'test-' + g.id);
    assert.equal(r.origin, codeOf(g.id), 'origin is the code unchanged');
    assert.equal(d.slotValue, e.derived.slotValue, `golden ${g.id} slotValue`);
    assert.equal(d.health, e.derived.health, `golden ${g.id} health`);
    assert.equal(d.maxMana, e.derived.maxMana, `golden ${g.id} maxMana`);
    assert.equal(d.evadeBonus, e.derived.evadeBonus, `golden ${g.id} evadeBonus`);
    assert.equal(d.dodge, e.derived.dodge, `golden ${g.id} dodge`);
    for (const s of ['STR', 'INT', 'CON', 'DEX', 'CHA']) assert.equal(d.mods[s], e.mods[s], `golden ${g.id} ${s} mod`);
    assert.deepEqual(r.skills.map((s) => s.n), e.skills, `golden ${g.id} skills`);
    const ranks = Object.fromEntries(Rules.skills(gold(g.id).draft).map((s) => [s.n, s.rk]));
    for (const s of r.skills) assert.equal(s.rk, ranks[s.n], `golden ${g.id} rank of ${s.n}`);
    for (const s of ['STR', 'INT', 'CON', 'DEX', 'CHA']) assert.equal(unenhanced(r, s), e.stats[s], `golden ${g.id} ${s}`);
  }
});

test('B1-AC1 a fresh record starts full: 10 slots, full mana, AI Favor by species, Popularity 0, Level 1, Floor 1', () => {
  for (const g of GOLDEN) {
    const r = rec(g.id), d = fn('derive')(r);
    assert.equal(st(r).slotsLost, 0);
    assert.equal(d.healthNow, d.health);
    assert.equal(manaOf(r), g.expected.derived.maxMana);
    assert.equal(st(r).aiFavor, g.expected.derived.aiFavor, `golden ${g.id} AI Favor`);
    assert.equal(st(r).popularity, 0);
    assert.equal(st(r).level, 1);
    assert.equal(st(r).floor, 1);
    assert.ok(!isDying(r)); assert.ok(!st(r).dead);
  }
});

test('B1-AC2 fromCode rejects old and bad codes', () => {
  const fc = fn('fromCode');
  const old = 'DCC3.' + Buffer.from(JSON.stringify({ n: 'Rosa', no: '7710244' })).toString('base64');
  assert.throws(() => fc(old, { now: NOW, id: 'x' }), /old/);
  assert.throws(() => fc('DCC5.!!!not-base64!!!', { now: NOW, id: 'x' }), /bad|old/);
  assert.throws(() => fc('DCC5.' + Buffer.from('[1,2,3]').toString('base64'), { now: NOW, id: 'x' }), /bad|old/);
  assert.throws(() => fc('', { now: NOW, id: 'x' }));
  assert.throws(() => fc('hello world', { now: NOW, id: 'x' }));
});

// ---------------------------------------------------------------- derive and bands
test('B20-AC3 (lead decision) Health Bar band by current health at slot granularity', () => {
  const derive = fn('derive');
  const r0 = rec(1); // slot value 3
  const want = { 0: ['green', 100], 1: ['green', 90], 3: ['green', 70], 4: ['yellow', 60], 5: ['yellow', 50], 6: ['yellow', 40], 7: ['red', 30], 9: ['red', 10] };
  for (const [lost, [band, pct]] of Object.entries(want)) {
    const r = Number(lost) ? take(r0, Number(lost)) : r0;
    const d = derive(r);
    assert.equal(d.band, band, `${lost} slots lost`);
    assert.equal(pct100(d.pct), pct, `${lost} slots lost pct`);
    assert.equal(d.healthNow, (10 - Number(lost)) * 3, `${lost} slots lost healthNow`);
  }
});

test('B20-AC3 at 0 slots the band is red while Dying and dead only once dead', () => {
  const derive = fn('derive');
  let r = take(rec(1), 10);
  assert.equal(derive(r).healthNow, 0);
  assert.equal(derive(r).band, 'red');
  for (let i = 0; i < 3; i++) r = fn('tickDying')(r); // CON mod 3
  assert.equal(st(r).dead, true);
  assert.equal(derive(r).band, 'dead');
});

test('B20-AC1 enhanced scores drive mod, slot value, health, max mana and Evade', () => {
  const derive = fn('derive');
  let r = rec(2); // CON 4, INT 6, DEX 5
  r = setEnhanced(r, 'CON', 6);
  let d = derive(r);
  assert.equal(d.mods.CON, 3); assert.equal(d.slotValue, 3); assert.equal(d.health, 30);
  assert.equal(unenhanced(r, 'CON'), 4, 'unenhanced score kept');
  r = setEnhanced(r, 'INT', 10);
  assert.equal(derive(r).maxMana, 10);
  assert.equal(derive(r).mods.INT, 4);
  let r3 = rec(3); // DEX 3 (+2), Dodge 2 -> Evade +4
  r3 = setEnhanced(r3, 'DEX', 10);
  d = derive(r3);
  assert.equal(d.mods.DEX, 4); assert.equal(d.dodge, 2); assert.equal(d.evadeBonus, 6);
});

// ---------------------------------------------------------------- Dying, heal
test('B3-AC4 reaching 0 slots starts Dying with countdown = CON mod', () => {
  assert.equal(dyingOf(take(rec(1), 10)), 3); // CON 6 -> +3
  assert.equal(dyingOf(take(rec(2), 10)), 2); // CON 4 -> +2
  assert.equal(dyingOf(take(rec(3), 12)), 1); // CON 2 -> +1; overkill
  assert.equal(st(take(rec(3), 12)).slotsLost, 10, 'never more than 10 slots lost');
  assert.ok(!isDying(take(rec(1), 9)));
});

test('B3-AC4 damage while Dying lowers the countdown by 1 more; tick lowers by 1', () => {
  let r = take(rec(1), 10);
  r = take(r, 1);
  assert.equal(dyingOf(r), 2);
  r = fn('tickDying')(r);
  assert.equal(dyingOf(r), 1);
  assert.ok(!st(r).dead);
});

test('B3-AC4 (lead decision) countdown reaching 0 marks the crawler dead', () => {
  let r = take(rec(2), 10); // countdown 2
  r = fn('tickDying')(r);
  assert.ok(!st(r).dead);
  r = fn('tickDying')(r);
  assert.equal(st(r).dead, true);
  let r2 = take(rec(3), 10); // countdown 1
  r2 = take(r2, 2);
  assert.equal(st(r2).dead, true, 'damage while Dying can also end the countdown');
});

test('B4-AC1 healing is in slots and never goes over 10', () => {
  const heal = fn('heal');
  let r = take(rec(1), 5);
  assert.equal(slotsLeft(heal(r, 3)), 8);
  assert.equal(slotsLeft(heal(r, 9)), 10);
  assert.equal(st(heal(r, 9)).slotsLost, 0);
  assert.equal(slotsLeft(heal(rec(1), 2)), 10);
});

test('B4-AC1 healing at least 1 slot ends Dying', () => {
  const r = fn('heal')(take(rec(1), 10), 1);
  assert.ok(!isDying(r), 'no longer Dying');
  assert.equal(slotsLeft(r), 1);
});

// ---------------------------------------------------------------- mana and rest
test('B5-AC4 spendMana spends, and throws "mana" when short', () => {
  const spend = fn('spendMana');
  const r = rec(2); // max 6
  const r2 = spend(r, 3);
  assert.equal(manaOf(r2), 3);
  assert.equal(manaOf(spend(r2, 3)), 0);
  assert.throws(() => spend(r2, 4), /mana/);
  assert.equal(manaOf(r2), 3, 'record unchanged after a refused spend');
});

test('B4-AC2 calm hour: +1 slot and +5 mana, capped', () => {
  const rest = fn('rest'), spend = fn('spendMana');
  let r = spend(take(rec(2), 4), 6); // 6/10 slots, 0/6 mana
  r = rest(r, 'hour');
  assert.equal(slotsLeft(r), 7); assert.equal(manaOf(r), 5);
  r = rest(r, 'hour');
  assert.equal(slotsLeft(r), 8); assert.equal(manaOf(r), 6, 'mana never over max (INT score)');
});

test('B4-AC2 short rest: +5 slots and half of max mana rounded down', () => {
  const rest = fn('rest'), spend = fn('spendMana');
  let r = spend(take(rec(2), 7), 6); // 3/10, 0/6
  r = rest(r, 'short');
  assert.equal(slotsLeft(r), 8); assert.equal(manaOf(r), 3);
  r = rest(r, 'short');
  assert.equal(slotsLeft(r), 10); assert.equal(manaOf(r), 6);
  let g1 = spend(rec(1), 3); // max mana 3 -> half = 1
  assert.equal(manaOf(rest(g1, 'short')), 1);
});

test('B4-AC2 long rest and full day: full health and mana', () => {
  const rest = fn('rest'), spend = fn('spendMana');
  for (const kind of ['long', 'day']) {
    const r = rest(spend(take(rec(2), 9), 5), kind);
    assert.equal(slotsLeft(r), 10, kind); assert.equal(manaOf(r), 6, kind);
  }
});

test('B4-AC3 mana never goes over max: short rest at full mana stays at max', () => {
  const r = fn('rest')(rec(2), 'short');
  assert.equal(manaOf(r), 6);
});

test('B4-AC2 (mockup decision) short rest ends a Minor Injury only', () => {
  const r0 = withInjuries(rec(1), ['Minor Injury', 'Major Injury']);
  const r = fn('rest')(r0, 'short');
  assert.deepEqual(injuryNames(r), ['Major Injury'], 'Minor Injury cleared, Major Injury stays');
});

test('B4-AC2 (mockup decision) long rest ends Major, Long-Term Minor and all Fatigued; not Long-Term Major', () => {
  const r0 = withInjuries(rec(1), ['Major Injury', 'Long-Term Minor Injury', 'Fatigued', 'Fatigued', 'Long-Term Major Injury']);
  const r = fn('rest')(r0, 'long');
  assert.deepEqual(injuryNames(r), ['Long-Term Major Injury'], 'only Long-Term Major stays after a long rest');
});

test('B4-AC2 (mockup decision) a full day ends a Long-Term Major Injury', () => {
  const r = fn('rest')(withInjuries(rec(1), ['Long-Term Major Injury']), 'day');
  assert.ok(!injuryNames(r).includes('Long-Term Major Injury'), injuryNames(r).join(', '));
});

test('B4-AC1 a rest that heals ends Dying', () => {
  const r = fn('rest')(take(rec(1), 10), 'hour');
  assert.ok(!isDying(r)); assert.equal(slotsLeft(r), 1);
});

// ---------------------------------------------------------------- export, import, upgrade
test('B11-AC3 exportCode / importExport round trip keeps health, mana and marks', () => {
  let r = take(rec(2), 4);
  r = fn('spendMana')(r, 2);
  const code = fn('exportCode')(r);
  assert.ok(code.startsWith('DCT1.'), code.slice(0, 10));
  const back = fn('importExport')(code);
  for (const k of ['schema', 'origin', 'identity', 'stats', 'skills', 'attacks', 'state']) assert.deepEqual(back[k], r[k], k);
  assert.equal(slotsLeft(back), 6); assert.equal(manaOf(back), 4);
});

test('B11-AC3 the export code carries no roll log', () => {
  const code = fn('exportCode')(rec(1));
  const obj = JSON.parse(Buffer.from(code.slice(5), 'base64').toString('utf8'));
  assert.ok(!('log' in obj), 'no log field');
});

const dct = (obj) => 'DCT1.' + Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');

test('N4 importExport rejects wrong prefixes and broken payloads', () => {
  const imp = fn('importExport');
  assert.throws(() => imp(codeOf(1)), 'a DCC5 code is not an export code');
  assert.throws(() => imp('DCT1.%%%%'));
  assert.throws(() => imp('DCT1.' + Buffer.from('not json').toString('base64')));
  assert.throws(() => imp(dct([1, 2])));
  assert.throws(() => imp(dct(null)));
  assert.throws(() => imp(''));
});

test('N4 importExport validates fields by type', () => {
  const imp = fn('importExport');
  const good = JSON.parse(Buffer.from(fn('exportCode')(rec(1)).slice(5), 'base64').toString('utf8'));
  const bad1 = clone(good); bad1.state.slotsLost = 'lots';
  assert.throws(() => imp(dct(bad1)), 'slotsLost must be a number');
  const bad2 = clone(good); bad2.state.mana = { $gt: 1 };
  assert.throws(() => imp(dct(bad2)), 'mana must be a number');
  const bad3 = clone(good); delete bad3.stats;
  assert.throws(() => imp(dct(bad3)), 'stats are required');
  const bad4 = clone(good); bad4.skills = 'Warhammer';
  assert.throws(() => imp(dct(bad4)), 'skills must be a list');
});

test('N4 importExport caps strings at 400 chars and keeps hostile text as plain data', () => {
  const imp = fn('importExport');
  const good = JSON.parse(Buffer.from(fn('exportCode')(rec(1)).slice(5), 'base64').toString('utf8'));
  const big = clone(good);
  big.identity.name = '<img src=x onerror=alert(1)>' + 'A'.repeat(5000);
  let out;
  try { out = imp(dct(big)); } catch (e) { out = null; }
  if (out) {
    assert.ok(out.identity.name.length <= 400, `name length ${out.identity.name.length}`);
    assert.ok(out.identity.name.startsWith('<img src=x onerror=alert(1)>'), 'text kept as data (escaping is the page\'s job)');
  }
  const huge = clone(good);
  huge.junk = 'x'.repeat(2_000_000);
  let out2 = null;
  try { out2 = imp(dct(huge)); } catch (e) { out2 = null; }
  if (out2) assert.ok(JSON.stringify(out2).length < 200_000, 'unknown oversized field not carried');
});

test('N4 importExport does not pollute Object.prototype', () => {
  const imp = fn('importExport');
  const s = Buffer.from(fn('exportCode')(rec(1)).slice(5), 'base64').toString('utf8');
  const evil = s.replace(/^\{/, '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},');
  try { imp('DCT1.' + Buffer.from(evil).toString('base64')); } catch (e) { /* rejecting is fine */ }
  assert.equal({}.polluted, undefined);
  assert.equal({}.polluted2, undefined);
});

test('Data model upgrade: current schema passes, an unknown schema throws "schema" and is left untouched', () => {
  const up = fn('upgrade');
  const r = rec(1);
  assert.deepEqual(up(clone(r)), r);
  for (const s of [99, 'x', undefined, 0]) {
    const raw = clone(r);
    if (s === undefined) delete raw.schema; else raw.schema = s;
    const before = JSON.stringify(raw);
    assert.throws(() => up(raw), /schema/, `schema ${s}`);
    assert.equal(JSON.stringify(raw), before, 'input left untouched');
  }
});

test('B1-AC4 (lead decision) sameCrawler matches name + crawler number', () => {
  const same = fn('sameCrawler');
  const a = rec(1);
  const b = fn('fromCode')(codeOf(1), { now: NOW, id: 'other' });
  assert.equal(same(a, b), true);
  assert.equal(same(a, rec(2)), false);
  const c = clone(a);
  c.identity.no = '9999999';
  assert.equal(same(a, c), false, 'same name, other number');
  const d = clone(a);
  d.identity.name = 'Somebody Else';
  assert.equal(same(a, d), false, 'other name, same number');
});

// ---------------------------------------------------------------- immutability
test('Contract: state functions return new records and never mutate their input', () => {
  const r = take(rec(2), 3);
  const frozen = JSON.stringify(r);
  const outs = [
    fn('heal')(r, 2), fn('takeSlots')(r, 2), fn('rest')(r, 'short'), fn('rest')(r, 'hour'),
    fn('rest')(r, 'long'), fn('rest')(r, 'day'), fn('spendMana')(r, 1),
  ];
  for (const o of outs) assert.notEqual(o, r, 'a new object');
  const dy = take(r, 10);
  const dyBefore = JSON.stringify(dy);
  fn('tickDying')(dy); fn('heal')(dy, 1); fn('takeSlots')(dy, 1);
  assert.equal(JSON.stringify(dy), dyBefore, 'Dying record unchanged');
  fn('derive')(r); fn('exportCode')(r); fn('sameCrawler')(r, r);
  assert.equal(JSON.stringify(r), frozen, 'input record unchanged');
  const opts = { ...WH, typed: { base: [6], rank: [1] } };
  const ob = JSON.stringify(opts);
  fn('damage')(opts);
  assert.equal(JSON.stringify(opts), ob);
});

// ---------------------------------------------------------------- round 2 (reports/review-B.md)
test('N4 R-B5 a reminder named "constructor" in a DCT1 code keeps a numeric penalty', () => {
  const good = JSON.parse(Buffer.from(fn('exportCode')(rec(1)).slice(5), 'base64').toString('utf8'));
  good.state.reminders = [{ t: 'constructor', pen: 0, on: true }, { t: '__proto__', pen: 0, on: true }];
  let out = null;
  try { out = fn('importExport')(dct(good)); } catch (e) { out = null; }
  if (out) for (const r of out.state.reminders) assert.equal(typeof r.pen, 'number', `pen of ${r.t} is ${typeof r.pen}`);
  if (out) assert.equal(typeof fn('derive')(out).standing, 'number', 'derived standing is a number');
});

test('N4 R-B5 an attacks key "__proto__" in a DCT1 code does not replace the prototype', () => {
  const s = Buffer.from(fn('exportCode')(rec(1)).slice(5), 'base64').toString('utf8');
  const evil = s.replace(/"attacks":\{/, '"attacks":{"__proto__":{"die":"1d6","stat":"STR"},"constructor":{"die":"1d6","stat":"STR"},');
  assert.notEqual(evil, s, 'fixture has an attacks object');
  let out = null;
  try { out = fn('importExport')('DCT1.' + Buffer.from(evil).toString('base64')); } catch (e) { out = null; }
  if (out) assert.equal(Object.getPrototypeOf(out.attacks), Object.prototype, 'attacks prototype unchanged');
  assert.equal({}.die, undefined);
});

test('N4 R-B5 fromCode with a crawler named "__proto__" or "constructor" keeps the name as data', () => {
  for (const n of ['__proto__', 'constructor']) {
    const d = clone(gold(1).draft); d.n = n;
    const r = fn('fromCode')(Rules.encode(d), { now: NOW, id: 'p' });
    assert.equal(r.identity.name, n);
    assert.equal(typeof fn('derive')(r).slotValue, 'number');
  }
});
