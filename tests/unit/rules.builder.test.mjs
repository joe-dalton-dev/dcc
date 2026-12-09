// Unit tests for the shared rules module (docs/ARCHITECTURE.md "Rules module contract"; SPEC A1-A8, O2).
// Every test name starts with the AC / objective id it checks.
// Run: node --test tests/unit/
// Against the v1 shim (to see which checks v1 already meets): DCC_RULES_PATH=tests/support/v1_rules_shim.cjs node --test tests/unit/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = process.env.DCC_RULES_PATH
  ? path.resolve(process.cwd(), process.env.DCC_RULES_PATH)
  : '../../src/rules/rules.js';

let loaded = null, loadError = null;
try { loaded = require(RULES_PATH); } catch (e) { loadError = e; }
const R = () => {
  if (loadError) throw new Error(`cannot load rules module ${RULES_PATH}: ${loadError.message}`);
  return loaded;
};
const fn = (name) => {
  const f = R()[name];
  assert.equal(typeof f, 'function', `DCCRules.${name} must be a function`);
  return f;
};

const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const clone = (o) => JSON.parse(JSON.stringify(o));
const g = (id) => clone(GOLDEN.find((c) => c.id === id).draft);

// v1 blank() draft shape
const blankLp = () => [0, 1, 2, 3].map(() => ({ b: null, pk: [], cn: '', cs: [{ n: '', st: '' }, { n: '', st: '' }] }));
const blank = () => ({ m: '', an: false, sp: '', sz: 'Small', a: Array(8).fill(-1), ra: Array(10).fill(-1), lp: blankLp(), ord: null, cb: { k: '', n: '', st: '' }, step: 0, n: '', no: '', pr: '', t: '', l: '', r: '', cl: '', pk: '', od: '' });
const setOf = (s) => {
  assert.ok(s instanceof Set, 'heldOutside must return a Set');
  return s;
};
// v1 pick() + enc(), for DCC5 compatibility checks
const pick = (p) => { const o = { m: p.m, an: p.an, sp: p.sp, sz: p.sz, lp: p.lp, n: p.n, no: p.no, pr: p.pr, ord: null, cb: { k: p.cb.k, n: p.cb.n, st: p.cb.st }, t: p.t, l: p.l, r: p.r, cl: p.cl, pk: p.pk, od: p.od }; if (p.m === 'real') o.ra = p.ra; else o.a = p.a; return o; };
const v1enc = (o) => 'DCC5.' + Buffer.from(JSON.stringify(o), 'utf8').toString('base64');

// ---------------------------------------------------------------- module shape
test('A8-AC1 module loads and exposes the contract API', () => {
  const r = R();
  for (const f of ['modOf', 'fmtMod', 'rankDie', 'eras', 'lifeTables', 'lean', 'autoOrder', 'order', 'stats', 'lpSkills', 'skills',
    'heldOutside', 'clash', 'deadEnd', 'stageWarning', 'dodgeRank', 'derived', 'attackLine', 'problems', 'encode', 'decode']) {
    assert.equal(typeof r[f], 'function', `missing function ${f}`);
  }
  for (const d of ['STATS', 'STAT_NAMES', 'ARRAY', 'ERAS_HUMAN', 'ERAS_ANIMAL', 'LIFE_HUMAN', 'LIFE_ANIMAL', 'SKILLS', 'SPELLS',
    'WEAPONS', 'FISTS', 'ANIMAL_NATURAL', 'ANIMAL_ONLY', 'AI_FAVOR', 'NOTES', 'QUESTIONS', 'MEASURES', 'PASS', 'RANK_DIE', 'UNTRAINED_NOTE']) {
    assert.ok(r[d] !== undefined, `missing data ${d}`);
  }
});

test('A8-AC1 data matches the book tables (spot checks)', () => {
  const r = R();
  assert.deepEqual(r.STATS, ['STR', 'INT', 'CON', 'DEX', 'CHA']);
  assert.deepEqual(r.ARRAY, [6, 5, 4, 3, 2]);
  assert.equal(r.STAT_NAMES.CON, 'Constitution');
  assert.deepEqual(r.ERAS_HUMAN.map((e) => e.rk), [1, 1, 3, 2]);
  assert.deepEqual(r.ERAS_ANIMAL.map((e) => e.rk), [1, 1, 3, 2]);
  assert.equal(r.LIFE_HUMAN.length, 4);
  assert.deepEqual(r.LIFE_HUMAN.map((t) => t.length), [12, 12, 12, 12]);
  assert.deepEqual(r.LIFE_ANIMAL.map((t) => t.length), [6, 6, 6, 6]);
  assert.deepEqual(r.LIFE_HUMAN[0][4], ['Military Brat', ['Deception', 'Streetwise', 'Tactics']]);
  assert.deepEqual(r.LIFE_HUMAN[2][0], ['Criminal', ['Deception', 'Stealth', 'Streetwise']]);
  assert.deepEqual(r.LIFE_HUMAN[2][10], ['Middle Manager', ['Deception', 'Intimidate', 'Negotiation']]);
  assert.deepEqual(r.LIFE_ANIMAL[0][5], ['Stray', ['Back Claw', 'Streetwise', 'Survival']]);
  assert.deepEqual(r.LIFE_ANIMAL[0][2], ['Litter-Raised', ['Animal Handling', 'Detect Lies', 'Back Claw']]);
  assert.deepEqual(r.SKILLS['Warhammer'], ['STR', 'Attack', 'Evade', ['Melee, two hands', '1d10', 'Bludgeoning', 'STR']]);
  assert.deepEqual(r.SKILLS['Handgun'], ['DEX', 'Attack', 'Evade', ['Ranged 150 ft', '1d8', 'Piercing', '']]);
  assert.deepEqual(r.SKILLS['Dodge'], ['—', 'Passive', 'Passive']);
  assert.deepEqual(r.SPELLS['Fire Fingers'], [3, 'Melee', '1d4', 'Fire', 1]);
  assert.deepEqual(Object.keys(r.SPELLS).sort(), ['Dirt Clod', 'Fire Fingers', 'Frost Scar', 'Shock Treatment', 'Soul Collector']);
  assert.deepEqual(r.ANIMAL_NATURAL, ['Bite', 'Back Claw']);
  assert.equal(r.PASS, 9);
  assert.equal(r.QUESTIONS.length, 8);
  assert.equal(r.MEASURES.length, 10);
});

// ---------------------------------------------------------------- Table 1
test('O2 modOf follows Table 1 at every boundary', () => {
  const modOf = fn('modOf');
  const cases = [[1, 1], [2, 1], [3, 2], [4, 2], [5, 2], [6, 3], [9, 3], [10, 4], [19, 4], [20, 5], [49, 5], [50, 6], [99, 6],
    [100, 7], [149, 7], [150, 8], [199, 8], [200, 9], [299, 9], [300, 10], [1000, 10]];
  for (const [score, mod] of cases) assert.equal(modOf(score), mod, `modOf(${score})`);
});

test('O2 fmtMod prints a signed modifier', () => {
  const fmtMod = fn('fmtMod');
  assert.equal(fmtMod(6), '+3');
  assert.equal(fmtMod(2), '+1');
  assert.equal(fmtMod(4), '+2');
});

// ---------------------------------------------------------------- Table 14
test('O2 rankDie follows Table 14 and RANK_DIE is the one table', () => {
  const rankDie = fn('rankDie');
  assert.deepEqual(R().RANK_DIE, [[1, '1'], [3, '1d2'], [5, '1d4'], [7, '1d6'], [9, '1d8'], [11, '1d10']]);
  const cases = [[1, '1'], [2, '1d2'], [3, '1d2'], [4, '1d4'], [5, '1d4'], [6, '1d6'], [7, '1d6'], [8, '1d8'], [9, '1d8'], [10, '1d10'], [11, '1d10']];
  for (const [rk, die] of cases) assert.equal(rankDie(rk), die, `rankDie(${rk})`);
});

// ---------------------------------------------------------------- stats()
test('O2 stats() assigns the standard array in answer order (golden crawlers)', () => {
  const stats = fn('stats');
  for (const c of GOLDEN) assert.deepEqual(stats(clone(c.draft)), c.expected.stats, c.label);
});

test('O2 stats() honours a swapped order and ignores a malformed one', () => {
  const stats = fn('stats');
  const p = g(1);
  p.ord = ['CHA', 'STR', 'INT', 'CON', 'DEX'];
  assert.deepEqual(stats(p), { CHA: 6, STR: 5, INT: 4, CON: 3, DEX: 2 });
  p.ord = ['CHA', 'CHA', 'INT', 'CON', 'DEX'];
  assert.deepEqual(stats(p), GOLDEN[0].expected.stats);
});

test('O2 stats() always uses each array value once', () => {
  const stats = fn('stats');
  for (const c of GOLDEN) assert.deepEqual(Object.values(stats(clone(c.draft))).sort(), [2, 3, 4, 5, 6]);
});

// ---------------------------------------------------------------- derived()
test('A2-AC1 A7-AC1 O2 derived() matches the hand-computed golden values', () => {
  const derived = fn('derived');
  for (const c of GOLDEN) {
    const d = derived(clone(c.draft));
    for (const [k, v] of Object.entries(c.expected.derived)) assert.deepEqual(d[k], v, `${c.label}: ${k}`);
  }
});

test('A2-AC1 derived() level is 1 and floor 1 for every crawler', () => {
  const derived = fn('derived');
  for (const c of GOLDEN) { const d = derived(clone(c.draft)); assert.equal(d.level, 1); assert.equal(d.floor, 1); }
});

test('O2 derived(): slotValue = CON mod, health = 10 x slotValue, maxMana = INT score', () => {
  const derived = fn('derived'), stats = fn('stats'), modOf = fn('modOf');
  for (const c of GOLDEN) {
    const p = clone(c.draft), st = stats(p), d = derived(p);
    assert.equal(d.slotValue, modOf(st.CON), c.label);
    assert.equal(d.health, 10 * d.slotValue, c.label);
    assert.equal(d.maxMana, st.INT, c.label);
  }
});

test('A7-AC1 derived(): evadeBonus = DEX mod + Dodge rank', () => {
  const derived = fn('derived');
  const g4 = derived(g(4));
  assert.equal(g4.dexMod, 3); assert.equal(g4.dodge, 1); assert.equal(g4.evadeBonus, 4);
  const g3 = derived(g(3));
  assert.equal(g3.dodge, 2, 'Dodge from a rank-2 Hobby stage counts as rank 2'); assert.equal(g3.evadeBonus, 4);
  const g1 = derived(g(1));
  assert.equal(g1.dodge, 0); assert.equal(g1.evadeBonus, g1.dexMod);
});

test('O2 derived(): AI Favor human 1, animal 0; size Medium for humans, chosen size for animals', () => {
  const derived = fn('derived');
  assert.equal(derived(g(1)).aiFavor, 1);
  assert.equal(derived(g(4)).aiFavor, 0);
  assert.equal(derived(g(1)).size, 'Medium');
  const a = g(4); a.sz = 'Medium';
  assert.equal(derived(a).size, 'Medium');
  assert.equal(derived(g(4)).size, 'Small');
});

test('A7-AC1 dodgeRank() reads the Dodge rank from a skill list', () => {
  const dodgeRank = fn('dodgeRank'), skills = fn('skills');
  assert.equal(dodgeRank(skills(g(4))), 1);
  assert.equal(dodgeRank(skills(g(3))), 2);
  assert.equal(dodgeRank(skills(g(1))), 0);
  assert.equal(dodgeRank([]), 0);
});

// ---------------------------------------------------------------- skills()
test('O1 skills() gives 11 skills for every complete build, ending with Heal', () => {
  const skills = fn('skills');
  for (const c of GOLDEN) {
    const sk = skills(clone(c.draft));
    assert.equal(sk.length, c.expected.skillsCount, c.label);
    assert.deepEqual(sk.map((s) => s.n), c.expected.skills, c.label);
    assert.equal(sk[sk.length - 1].n, 'Heal');
  }
});

test('O2 skills() uses the stage ranks 1, 1, 3, 2 and rank 3 for combat skills', () => {
  const skills = fn('skills');
  const sk = skills(g(1));
  const rk = Object.fromEntries(sk.map((s) => [s.n, s.rk]));
  assert.equal(rk['Endurance'], 1); assert.equal(rk['Investigation'], 1); assert.equal(rk['Detect Lies'], 3);
  assert.equal(rk['Perception'], 2); assert.equal(rk['Unarmed Combat'], 3); assert.equal(rk['Warhammer'], 3); assert.equal(rk['Heal'], 1);
  const a = Object.fromEntries(skills(g(4)).map((s) => [s.n, s.rk]));
  assert.equal(a['Slice Attack'], 3); assert.equal(a['Back Claw'], 1); assert.equal(a['Bite'], 3);
});

test('O2 skills(): custom skills keep their chosen stat; book skills typed in custom backgrounds use the book', () => {
  const skills = fn('skills');
  const sk = Object.fromEntries(skills(g(3)).map((s) => [s.n, s]));
  assert.equal(sk['Tuba'].st, 'CON');
  assert.equal(sk['Freerunning'].st, 'DEX');
  assert.equal(sk['Dodge'].kind, 'Passive');
  assert.equal(sk['Dodge'].rk, 2);
  assert.equal(sk['Tuba Swing'].kind, 'Attack');
});

// ---------------------------------------------------------------- attackLine()
const findSkill = (p, name) => fn('skills')(p).find((s) => s.n === name);

test('O2 attackLine(): Warhammer rank 3 with STR 6', () => {
  const attackLine = fn('attackLine');
  const s = { n: 'Warhammer', st: 'STR', kind: 'Attack', ck: 'Evade', atk: R().SKILLS['Warhammer'][3], rk: 3, src: 'Weapon', bk: 1 };
  const a = attackLine(s, { STR: 6, INT: 5, CON: 4, DEX: 3, CHA: 2 });
  assert.equal(a.hit, 'd20 + 3 + 3');
  assert.equal(a.dmg, '1d10 + 1d2 + 3 Bludgeoning');
  assert.equal(a.rng, 'Melee, two hands');
  assert.equal(a.extra, '');
});

test('O2 attackLine(): golden attack lines (hit, damage, range, extra)', () => {
  const attackLine = fn('attackLine'), stats = fn('stats');
  for (const c of GOLDEN) {
    const p = clone(c.draft), st = stats(p);
    for (const ex of c.expected.attacks) {
      const s = findSkill(p, ex.n);
      assert.ok(s, `${c.label}: ${ex.n} missing from skills()`);
      const a = attackLine(s, st);
      assert.equal(a.hit, ex.hit, `${c.label} ${ex.n} hit`);
      if (ex.dmg !== null) assert.equal(a.dmg, ex.dmg, `${c.label} ${ex.n} dmg`);
      else { assert.ok(a.dmg.startsWith(ex.dmgStartsWith), `${ex.n} dmg ${a.dmg}`); assert.ok(a.dmg.endsWith(ex.dmgEndsWith), `${ex.n} dmg ${a.dmg}`); }
      assert.equal(a.rng, ex.rng, `${c.label} ${ex.n} rng`);
      assert.equal(a.extra, ex.extra, `${c.label} ${ex.n} extra`);
    }
  }
});

test('O2 attackLine(): no damage stat mod for Handgun; rank 1 die is a flat +1; Noggin Nocker damage uses CON', () => {
  const attackLine = fn('attackLine');
  const st = { STR: 6, INT: 5, CON: 2, DEX: 3, CHA: 4 };
  const mk = (n, rk) => ({ n, st: R().SKILLS[n][0], kind: 'Attack', ck: 'Evade', atk: R().SKILLS[n][3], rk, src: 'x', bk: 1 });
  assert.equal(attackLine(mk('Handgun', 3), st).dmg, '1d8 + 1d2 Piercing');
  assert.equal(attackLine(mk('Shotgun', 2), st).dmg, '1d10 + 1d2 Piercing');
  assert.equal(attackLine(mk('Crossbow', 1), st).dmg, '1d8 + 1 Piercing');
  assert.equal(attackLine(mk('Back Claw', 1), st).dmg, '1d6 + 1 + 3 Slashing');
  const nn = attackLine(mk('Noggin Nocker', 3), st);
  assert.equal(nn.hit, 'd20 + 3 + 3');
  assert.equal(nn.dmg, '1d4 + 1d2 + 1 Bludgeoning');
  assert.equal(nn.extra, 'AI Favor 1 if no Damage Effect');
});

test('O2 attackLine(): spells hit with INT and show mana and casts from full', () => {
  const attackLine = fn('attackLine');
  const sp = (n) => ({ n, st: 'INT', kind: 'Spell', ck: 'Evade', rk: 3, src: 'Starting spell', sp: R().SPELLS[n] });
  const a = attackLine(sp('Soul Collector'), { STR: 2, INT: 4, CON: 6, DEX: 5, CHA: 3 });
  assert.equal(a.hit, 'd20 + 3 + 2');
  assert.equal(a.rng, '50 ft');
  assert.equal(a.extra, '4 mana (1 cast from full), AI Favor 1');
  assert.ok(a.dmg.startsWith('1d4 ') && a.dmg.endsWith('+ 2 Necrotic'), a.dmg);
});

// ---------------------------------------------------------------- A1 dead ends
test('A1-AC1 heldOutside(): other stages plus a non-spell combat pick, lower-case', () => {
  const heldOutside = fn('heldOutside');
  const s = setOf(heldOutside(g(5), 2));
  for (const n of ['deception', 'streetwise', 'endurance', 'jumping', 'aiming', 'perception', 'pugilism']) assert.ok(s.has(n), `has ${n}`);
  assert.ok(!s.has('intimidate') && !s.has('negotiation'), 'the stage\'s own picks are not held outside it');
  const s2 = setOf(heldOutside(g(2), 0));
  assert.ok(!s2.has('fire fingers'), 'a spell combat pick is not counted');
  assert.ok(s2.has('animal handling'));
  const s3 = setOf(heldOutside(g(3), 1));
  for (const n of ['tuba', 'performance', 'dodge', 'freerunning', 'handgun', 'tactics']) assert.ok(s3.has(n), `custom/book skill ${n}`);
});

test('A1-AC1 Military Brat (Deception + Streetwise) makes Career Criminal a dead end; Middle Manager is not', () => {
  const clash = fn('clash'), deadEnd = fn('deadEnd');
  const p = blank(); p.m = 'who'; p.lp[0] = { b: 4, pk: ['Deception', 'Streetwise'], cn: '', cs: [{ n: '', st: '' }, { n: '', st: '' }] };
  assert.deepEqual(clash(p, 2, 0), ['Deception', 'Streetwise']);
  assert.equal(deadEnd(p, 2, 0), true);
  assert.deepEqual(clash(p, 2, 10), ['Deception']);
  assert.equal(deadEnd(p, 2, 10), false);
  assert.deepEqual(clash(p, 2, 11), [], 'Military: no clash');
  assert.equal(deadEnd(p, 0, 4), false, 'a stage never clashes with itself');
});

test('A1-AC1 clash() lists names in table order (golden 5 hobby and childhood)', () => {
  const clash = fn('clash'), deadEnd = fn('deadEnd');
  const p = g(5);
  const de = GOLDEN.find((c) => c.id === 5).deadEnds;
  for (const x of de.career_dead) { assert.deepEqual(clash(p, 2, x.b), x.clash, x.name); assert.equal(deadEnd(p, 2, x.b), true, x.name); }
  for (const x of de.career_open_with_one_clash) { assert.deepEqual(clash(p, 2, x.b), x.clash, x.name); assert.equal(deadEnd(p, 2, x.b), false, x.name); }
  for (const x of de.hobby_dead) { assert.deepEqual(clash(p, 3, x.b), x.clash, x.name); assert.equal(deadEnd(p, 3, x.b), true, x.name); }
  for (const x of de.childhood_dead_after_combat) { assert.deepEqual(clash(p, 0, x.b), x.clash, x.name); assert.equal(deadEnd(p, 0, x.b), true, x.name); }
  assert.equal(deadEnd(p, 3, 3), false, 'Gamer (the pick) is open');
});

test('A1-AC1 A4-AC2 a non-spell combat pick counts toward a clash; a spell does not', () => {
  const clash = fn('clash');
  const p = blank(); p.m = 'who';
  p.lp[1] = { b: 5, pk: ['Endurance', 'Jumping'], cn: '', cs: [{ n: '', st: '' }, { n: '', st: '' }] };
  p.cb = { k: 'weapon', n: 'Handgun', st: 'DEX' };
  assert.deepEqual(clash(p, 2, 4), ['Handgun'], 'Law Enforcement has Handgun');
  assert.deepEqual(clash(p, 2, 11), ['Handgun'], 'Military has Handgun');
  p.cb = { k: 'spell', n: 'Fire Fingers', st: 'INT' };
  assert.deepEqual(clash(p, 2, 11), []);
});

test('A1-AC5 animal tables: Stray and Litter-Raised share Back Claw; Bite as combat pick clashes nowhere', () => {
  const clash = fn('clash'), deadEnd = fn('deadEnd');
  const p = blank(); p.m = 'who'; p.an = true; p.sp = 'Cat';
  p.lp[1] = { b: 1, pk: ['Escape Artist', 'Survival'], cn: '', cs: [{ n: '', st: '' }, { n: '', st: '' }] }; // Free Range
  p.cb = { k: 'nat', n: 'Back Claw', st: 'STR' };
  assert.deepEqual(clash(p, 0, 5), ['Back Claw', 'Survival'], 'Stray');
  assert.equal(deadEnd(p, 0, 5), true);
  assert.deepEqual(clash(p, 0, 4), ['Escape Artist'], 'Runt');
  assert.equal(deadEnd(p, 0, 4), false);
  assert.deepEqual(clash(p, 0, 1), ['Escape Artist'], 'Farmed');
});

test('A1-AC3 stageWarning(): false on clean golden builds', () => {
  const stageWarning = fn('stageWarning');
  for (const c of GOLDEN) for (const i of [0, 1, 2, 3]) assert.equal(stageWarning(clone(c.draft), i), false, `${c.label} stage ${i}`);
});

test('A1-AC3 stageWarning(): an earlier change that duplicates a later pick flags the later stage', () => {
  const stageWarning = fn('stageWarning');
  const p = g(5);
  p.lp[0] = { b: -1, pk: [], cn: 'Scout', cs: [{ n: 'Perception', st: '' }, { n: 'Knots', st: 'DEX' }] };
  assert.equal(stageWarning(p, 3), true, 'Hobby (Gamer: Perception) now clashes');
  assert.equal(stageWarning(p, 1), false);
  assert.equal(stageWarning(p, 2), false);
});

test('A1-AC3 stageWarning(): a selected dead-end background flags its stage', () => {
  const stageWarning = fn('stageWarning');
  const p = g(5);
  p.lp[2] = { b: 0, pk: ['Stealth'], cn: '', cs: [{ n: '', st: '' }, { n: '', st: '' }] };
  assert.equal(stageWarning(p, 2), true);
});

test('A1-AC3 problems() lists a clash with "No double dipping"', () => {
  const problems = fn('problems');
  for (const c of GOLDEN) assert.deepEqual(problems(clone(c.draft)), c.expected.problems, c.label);
  const p = g(5);
  p.lp[0] = { b: -1, pk: [], cn: 'Scout', cs: [{ n: 'Perception', st: '' }, { n: 'Knots', st: 'DEX' }] };
  const pr = problems(p);
  assert.ok(pr.some((x) => x.includes('No double dipping')), JSON.stringify(pr));
});

test('A4-AC1 problems(): a starting spell needs Intelligence 4 or more', () => {
  const problems = fn('problems');
  const p = g(2);
  p.ord = ['CHA', 'DEX', 'CON', 'STR', 'INT']; // INT 2
  assert.ok(problems(p).some((x) => /Intelligence 4/.test(x)), JSON.stringify(problems(p)));
});

// ---------------------------------------------------------------- A3 untrained note
test('A3-AC1 A3-AC2 UNTRAINED_NOTE carries the untrained rules', () => {
  const t = R().UNTRAINED_NOTE;
  assert.equal(typeof t, 'string');
  assert.match(t, /Disadvantage/);
  assert.match(t, /stat mod/i);
  assert.match(t, /1 \+ STR/);
  assert.match(t, /Rank 1/);
  assert.match(t, /2[- ]hour/);
  assert.match(t, /Floors? 1[–-]2/);
  assert.match(t, /spells/i);
  assert.match(t, /Passive/);
});

// ---------------------------------------------------------------- DCC5 codes
test('A1 (codes unchanged) encode() keeps the DCC5 format of v1', () => {
  const encode = fn('encode');
  for (const c of GOLDEN) {
    const p = clone(c.draft);
    const code = encode(p);
    assert.ok(code.startsWith('DCC5.'), code.slice(0, 10));
    assert.equal(code, v1enc(pick(p)), `${c.label}: same bytes as v1 enc(pick(p))`);
  }
});

test('A8-AC2 decode(encode(p)) round-trips every golden crawler', () => {
  const encode = fn('encode'), decode = fn('decode'), stats = fn('stats'), skills = fn('skills'), derived = fn('derived');
  for (const c of GOLDEN) {
    const p = clone(c.draft);
    const q = decode(encode(p));
    for (const k of ['m', 'an', 'sp', 'sz', 'n', 'no', 'pr', 't', 'l', 'r', 'cl', 'pk', 'od']) assert.deepEqual(q[k], p[k], `${c.label}: ${k}`);
    assert.deepEqual(q.lp.map((L) => [L.b, L.pk]), p.lp.map((L) => [L.b, L.pk]), c.label);
    assert.deepEqual([q.cb.k, q.cb.n, q.cb.st], [p.cb.k, p.cb.n, p.cb.st], c.label);
    assert.deepEqual(stats(q), c.expected.stats, c.label);
    assert.deepEqual(skills(q).map((s) => s.n), c.expected.skills, c.label);
    assert.deepEqual(derived(q), derived(p), c.label);
  }
});

test('A8-AC2 decode() reads a code made by the v1 page', () => {
  const decode = fn('decode'), stats = fn('stats');
  const p = g(1);
  const q = decode(v1enc(pick(p)));
  assert.deepEqual(stats(q), GOLDEN[0].expected.stats);
  assert.equal(q.n, 'Rex');
});

test('A8-AC2 decode() rejects old and bad codes', () => {
  const decode = fn('decode');
  assert.throws(() => decode('DCC3.x'), (e) => e instanceof Error && e.message === 'old');
  assert.throws(() => decode('DCC5.!!!notbase64'), (e) => e instanceof Error && e.message !== 'old');
  assert.throws(() => decode(v1enc({ m: 'who', a: [1, 2], lp: [] })), (e) => e instanceof Error);
});

test('N4 decode() caps typed fields', () => {
  const decode = fn('decode');
  const p = g(1);
  p.n = 'x'.repeat(500); p.t = 'y'.repeat(5000);
  const q = decode(v1enc(pick(p)));
  assert.ok(q.n.length <= 40, `name length ${q.n.length}`);
  assert.ok(q.t.length <= 400, `trauma length ${q.t.length}`);
});

// ---------------------------------------------------------------- fix round 1 (review R-A3, R-A4)
const ownStage = (a, b, sta = 'DEX', stb = 'DEX') => ({ b: -1, pk: [], cn: 'Own', cs: [{ n: a, st: sta }, { n: b, st: stb }] });

test('R-A4 A1-AC3 stageWarning(): the two own skills of one stage are the same (case-insensitive)', () => {
  const stageWarning = fn('stageWarning');
  const p = g(1); p.lp[3] = ownStage('Knitting', 'knitting');
  assert.equal(stageWarning(p, 3), true);
});

test('R-A4 A1-AC3 stageWarning(): an own skill equal to a skill everyone gets (Unarmed Combat, Slice Attack, Heal)', () => {
  const stageWarning = fn('stageWarning');
  const p = g(1); p.lp[3] = ownStage('Unarmed Combat', 'Skipping');
  assert.equal(stageWarning(p, 3), true, 'Unarmed Combat');
  const q = g(1); q.lp[3] = ownStage('Heal', 'Bandaging', 'INT', 'INT');
  assert.equal(stageWarning(q, 3), true, 'Heal');
  const a = g(4); a.lp[3] = ownStage('Slice Attack', 'Purring');
  assert.equal(stageWarning(a, 3), true, 'Slice Attack (animal)');
});

test('R-A4 A1-AC3 stageWarning(): an own skill equal to the chosen spell', () => {
  const stageWarning = fn('stageWarning');
  const p = g(2); p.lp[3] = ownStage('Fire Fingers', 'Candles', 'INT', 'INT');
  assert.equal(stageWarning(p, 3), true);
});

test('R-A3 A4-AC2 problems(): a typed custom weapon that is not an attack skill is flagged', () => {
  const problems = fn('problems');
  const p = g(1); p.cb = { k: 'weapon', n: 'Stealth', st: 'DEX', custom: 1 };
  assert.ok(problems(p).length > 0, 'Stealth as the extra combat skill must be flagged');
});

test('R-A3 A4-AC2 problems(): a typed custom weapon already held from the life path is flagged', () => {
  const problems = fn('problems');
  const p = g(1);
  p.lp[2] = { b: 1, pk: ['Dagger', 'Sleight of Hand'], cn: '', cs: [{ n: '', st: '' }, { n: '', st: '' }] };
  p.lp[3] = { b: 0, pk: ['Fabricate', 'Determine Value'], cn: '', cs: [{ n: '', st: '' }, { n: '', st: '' }] };
  p.cb = { k: 'weapon', n: 'dagger ', st: 'DEX', custom: 1 };
  assert.ok(problems(p).length > 0, JSON.stringify(problems(p)));
});

test('R-A3 problems(): a human typing an animal-only attack (Bite) as a weapon is flagged', () => {
  const problems = fn('problems');
  const p = g(1); p.cb = { k: 'weapon', n: 'Bite', st: 'STR', custom: 1 };
  assert.ok(problems(p).length > 0);
});

// ---------------------------------------------------------------- round 2 (re-verify R-A5, R-A6)
const codeOf = (p) => v1enc(pick(p));

test('R-A5 B1-AC2 decode() rejects a species/combat mismatch', () => {
  const decode = fn('decode');
  const h = g(1); h.cb = { k: 'nat', n: 'Bite', st: 'STR' };
  assert.throws(() => decode(codeOf(h)), Error, 'human with Bite (natural weapon)');
  const a = g(4); a.cb = { k: 'weapon', n: 'Warhammer', st: 'STR' };
  assert.throws(() => decode(codeOf(a)), Error, 'animal with a weapon');
  const f = g(4); f.cb = { k: 'fist', n: 'Pugilism', st: 'STR' };
  assert.throws(() => decode(codeOf(f)), Error, 'animal with an unarmed style');
});

test('R-A5 B1-AC2 decode() rejects a repeated skill pick', () => {
  const decode = fn('decode');
  const p = g(1); p.lp[3] = { b: 6, pk: ['Perception', 'Perception'], cn: '', cs: [{ n: '', st: '' }, { n: '', st: '' }] };
  assert.throws(() => decode(codeOf(p)), Error);
});

test('R-A5 A8-AC2 every v1-shaped golden code still decodes', () => {
  const decode = fn('decode'), stats = fn('stats');
  for (const c of GOLDEN) assert.deepEqual(stats(decode(codeOf(clone(c.draft)))), c.expected.stats, c.label);
});

test('R-A6 modOf() returns 0 for a non-number', () => {
  const modOf = fn('modOf');
  assert.equal(modOf(undefined), 0);
  assert.equal(modOf('x'), 0);
  assert.equal(modOf(NaN), 0);
  assert.equal(modOf(6), 3);
});
