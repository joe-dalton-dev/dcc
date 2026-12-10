// Coverage tests for the shared rules module DCCRules (src/rules/rules.js), Phase 0 CI (95% lines and branches).
// Sources: docs/SPEC.md (workstream A, O1, O2, N4), docs/RULES.md, docs/ARCHITECTURE.md (rules module contract:
// "as v1" means the published v1 page, prior-art/builder-v1-published.html, which PROCESS.md lists as a source).
// Every test name starts with its requirement id ("N4" for hostile input).
// Run: node --test tests/unit/*.test.mjs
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
const R = require(RULES_PATH);

const clone = (o) => JSON.parse(JSON.stringify(o));
const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const g = (id) => clone(GOLDEN.find((c) => c.id === id).draft);
const enc = (o) => 'DCC5.' + Buffer.from(JSON.stringify(o), 'utf8').toString('base64');
const blankLp = () => ({
  b: null,
  pk: [],
  cn: '',
  cs: [
    { n: '', st: '' },
    { n: '', st: '' },
  ],
});
const own = (cn, a, sta, b, stb) => ({
  b: -1,
  pk: [],
  cn,
  cs: [
    { n: a, st: sta },
    { n: b, st: stb },
  ],
});
const names = (list) => list.map((s) => s.n);
const throwsBad = (f, why) => assert.throws(f, (e) => e instanceof Error && e.message !== 'old', why);

// ---------------------------------------------------------------- Table 1 and Table 14
test('O2 modOf: scores of 300 and more give +10 (Table 1); an infinite score is not a number', () => {
  assert.equal(R.modOf(300), 10);
  assert.equal(R.modOf(100000), 10);
  assert.equal(R.modOf(Infinity), 0);
  assert.equal(R.modOf('  '), 0);
});

test('O2 rankDie: ranks past Table 14 (12 to 15) still give one of its dice (see report: open question)', () => {
  const dice = R.RANK_DIE.map((x) => x[1]);
  for (const rk of [12, 13, 15]) assert.ok(dice.includes(R.rankDie(rk)), `rank ${rk}: ${R.rankDie(rk)}`);
});

// ---------------------------------------------------------------- array order
test('O2 stats(): incomplete or missing answers still give each array value exactly once (both paths)', () => {
  const drafts = [
    { m: 'who' },
    { m: 'real' },
    { m: 'who', a: [0, -1, 9, 2] },
    { m: 'who', a: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    { m: 'real', ra: [9, 9, -1] },
    { m: 'real', ra: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2] },
  ];
  for (const p of drafts) {
    const st = R.stats(p);
    assert.deepEqual(Object.keys(st).sort(), [...R.STATS].sort(), JSON.stringify(p));
    assert.deepEqual(Object.values(st).sort(), [...R.ARRAY].sort(), JSON.stringify(p));
  }
});

test('O2 stats(): a measures-path PASS counts 1 toward its stat (house method)', () => {
  // MEASURES[0] and [1] are STR; PASS (9) on both counts 2 -> STR highest -> STR gets 6
  const ra = [R.PASS, R.PASS, 0, 0, 0, 0, 0, 0, 0, 0];
  assert.equal(R.stats({ m: 'real', ra }).STR, 6);
  const lean = R.lean({ m: 'real', ra });
  assert.equal(lean.b.STR, 2);
});

test('O2 autoOrder: ties go to the stat answered first (golden notes "first Q4")', () => {
  // questions path: one answer each for INT (Q1) and CHA (Q2) -> tie at 1, INT answered first
  const qINT = R.QUESTIONS[0].a.findIndex((x) => x[1] === 'INT');
  const qCHA = R.QUESTIONS[1].a.findIndex((x) => x[1] === 'CHA');
  const o = R.autoOrder({ m: 'who', a: [qINT, qCHA, -1, -1, -1, -1, -1, -1] });
  assert.deepEqual(o.slice(0, 2), ['INT', 'CHA']);
});

// ---------------------------------------------------------------- skills and life path
test('O2 skills(): with no combat pick the list is the life path, the free combat skill and Heal', () => {
  const p = g(1);
  delete p.cb;
  const sk = names(R.skills(p));
  assert.equal(sk.length, 10);
  assert.equal(sk[8], 'Unarmed Combat');
  assert.equal(sk[9], 'Heal');
  const a = g(4);
  delete a.cb;
  assert.equal(names(R.skills(a))[8], 'Slice Attack', 'animals start with Slice Attack');
});

test('O2 skills(): a typed custom weapon with no stat named rolls with STR (melee) and the GM sets its damage', () => {
  const p = g(3);
  p.cb = { k: 'weapon', n: 'Rolling Pin' };
  const w = R.skills(p).find((s) => s.n === 'Rolling Pin');
  assert.equal(w.st, 'STR');
  assert.equal(w.kind, 'Attack');
  assert.equal(w.rk, 3);
  assert.equal(R.attackLine(w, R.stats(p)).dmg, 'GM sets the damage');
});

test('O2 lpSkills(): empty or missing stages give no skills; an unnamed own background still names its stage', () => {
  assert.deepEqual(R.lpSkills({}), []);
  assert.deepEqual(R.lpSkills({ lp: [null, blankLp(), { b: 99, pk: ['Axe'] }] }), []);
  const p = { lp: [own('', 'Knots', 'DEX', '', 'INT'), { b: -1, cs: [null, { n: '  ' }] }] };
  const sk = R.lpSkills(p);
  assert.deepEqual(names(sk), ['Knots']);
  assert.match(sk[0].src, /^Childhood/);
  assert.equal(sk[0].rk, 1, 'Childhood rank 1');
  const noStat = R.lpSkills({ lp: [own('Mine', 'Knots', '', 'Juggling', '')] });
  assert.deepEqual(
    noStat.map((s) => s.st),
    ['?', '?'],
    'an own skill with no stat is not given one',
  );
});

test("O2 stMod: a skill with no stat (Passive, e.g. Dodge) adds no stat mod; others add their stat's Table 1 mod", () => {
  const st = { STR: 6, INT: 5, CON: 4, DEX: 3, CHA: 2 };
  assert.equal(R.stMod({ st: '—' }, st), null);
  assert.equal(R.stMod({ st: 'INT' }, st), 2);
  assert.equal(R.stMod({ st: 'STR' }, st), 3);
});

test('A7-AC1 dodgeRank of no list is 0', () => {
  assert.equal(R.dodgeRank(undefined), 0);
  assert.equal(R.dodgeRank([null, { n: 'Perception', rk: 2 }]), 0);
});

test('O2 derived(): an animal with no size chosen is Small (v1 default)', () => {
  const a = g(4);
  delete a.sz;
  assert.equal(R.derived(a).size, 'Small');
});

test('O2 attackLine(): a spell castable once from full says "1 cast"', () => {
  const sc = { n: 'Soul Collector', st: 'INT', kind: 'Spell', rk: 3, sp: R.SPELLS['Soul Collector'] }; // 4 mana
  const line = R.attackLine(sc, { STR: 2, INT: 5, CON: 4, DEX: 3, CHA: 6 });
  assert.match(line.extra, /^4 mana \(1 cast from full\), AI Favor 1$/);
  assert.equal(line.hit, 'd20 + 3 + 2');
});

test('A4 (sheet notes) upNote(): Heal keeps its own note; Dodge notes its Evade buff; an own skill points to the GM', () => {
  const sk = R.skills(g(3));
  assert.match(R.upNote(sk.find((s) => s.n === 'Heal')), /1 mana, self only, heals 2 health slots/);
  assert.match(R.upNote(sk.find((s) => s.n === 'Dodge')), /Evade/);
  assert.match(R.upNote(sk.find((s) => s.n === 'Tuba')), /GM/);
  assert.equal(R.upNote({ n: 'Not In The Book', bk: 1 }), '');
  assert.match(
    R.upNote({ n: 'Axe', bk: 1 }),
    /^Rank 5: \+1d6 base damage$/,
    'a note with no description shows only the rank 5 upgrade',
  );
});

test('O2 hotlist(): attacks, spells and Heal only', () => {
  const h = R.hotlist(R.skills(g(2)));
  assert.deepEqual(h, ['Unarmed Combat', 'Fire Fingers', 'Heal']);
});

// ---------------------------------------------------------------- no double dipping (A1)
test('A1-AC1 heldOutside(): own backgrounds count; empty stages and a missing combat pick add nothing', () => {
  const p = { lp: [own('Mine', 'Knots', 'DEX', 'Perception', ''), null, blankLp(), { b: 0, pk: ['Endurance', ''] }] };
  const s = R.heldOutside(p, 2);
  assert.deepEqual([...s].sort(), ['endurance', 'knots', 'perception']);
  const q = { lp: [{ b: -1, cs: [null, { n: '' }] }], cb: { k: 'fist', n: '' } };
  assert.equal(R.heldOutside(q, 1).size, 0);
});

test('A1-AC1 clash(): a stage or background that does not exist has no clashes', () => {
  const p = g(5);
  assert.deepEqual(R.clash(p, 7, 0), []);
  assert.deepEqual(R.clash(p, 2, 99), []);
  assert.equal(R.deadEnd(p, 2, 99), false);
});

test('A1-AC3 stageRepeats()/stageWarning(): an empty stage has nothing to warn about', () => {
  const p = g(1);
  p.lp[2] = blankLp();
  assert.deepEqual(R.stageRepeats(p, 2), []);
  assert.equal(R.stageWarning(p, 2), false);
  assert.deepEqual(R.stageRepeats({}, 0), []);
  assert.equal(R.stageWarning({}, 0), false);
  assert.equal(R.stageWarning({ lp: [{ b: 40, pk: [] }] }, 0), false, 'a background number past the table');
});

test('A1-AC3 stageRepeats(): an own skill repeated across stages, and a repeated own name, are each named once', () => {
  const p = g(1); // Childhood Gymnast: Endurance, Jumping
  p.lp[3] = own('Mine', 'endurance', '', 'Endurance', '');
  assert.deepEqual(R.stageRepeats(p, 3), ['endurance']);
  p.lp[3] = { b: -1, pk: [], cn: 'Mine', cs: [null, { n: '' }] };
  assert.deepEqual(R.stageRepeats(p, 3), []);
  const q = g(1);
  q.lp[2] = { b: 3, pk: ['Detect Lies', 'First Aid'] };
  delete q.cb;
  assert.deepEqual(R.stageRepeats(q, 2), []);
});

// ---------------------------------------------------------------- combat pick (A4)
test('A4-AC1 problems(): an animal must take Tooth and claw or Magic; a weapon or fighting style is flagged', () => {
  for (const cb of [
    { k: 'weapon', n: 'Axe', st: 'STR' },
    { k: 'fist', n: 'Pugilism', st: 'STR' },
  ]) {
    const a = g(4);
    a.cb = cb;
    const pr = R.problems(a);
    assert.ok(
      pr.some((x) => /Bite/.test(x) && /Back Claw/.test(x) && /Magic/.test(x)),
      JSON.stringify(pr),
    );
  }
});

test('A4-AC1 problems(): Bite and Back Claw are for animal crawlers only', () => {
  const p = g(1);
  p.cb = { k: 'nat', n: 'Bite', st: 'STR' };
  assert.ok(
    R.problems(p).some((x) => /animal/.test(x) && /Bite/.test(x)),
    JSON.stringify(R.problems(p)),
  );
});

test('A4-AC2 problems(): a spell name typed as a weapon is flagged; a fighting style held already is a duplicate', () => {
  const p = g(1);
  p.cb = { k: 'weapon', n: 'fire fingers', st: 'INT' };
  assert.ok(
    R.problems(p).some((x) => /fire fingers is a spell/i.test(x)),
    JSON.stringify(R.problems(p)),
  );
  const q = g(5);
  q.lp[0] = { b: 8, pk: ['Intimidate', 'Pugilism'] }; // Problem Child gives Pugilism; Dana's pick is Pugilism
  assert.equal(R.combatIssue(q).kind, 'dup');
  assert.ok(
    R.problems(q).some((x) => /Pugilism appears twice/.test(x)),
    JSON.stringify(R.problems(q)),
  );
  const r = g(5);
  r.cb = { k: 'fist', n: 'Foot Soldier', st: 'STR' };
  assert.equal(R.combatIssue(r), null, 'a fighting style not yet held is fine');
  assert.equal(R.combatIssue({ an: true, lp: [], cb: { k: 'spell', n: 'Dirt Clod' } }), null);
});

// ---------------------------------------------------------------- problems() (O1: messages as v1)
test('O1 problems(): an empty draft lists every unfinished part (v1 wording)', () => {
  const pr = R.problems({ m: 'who', an: true, sp: '  ' });
  assert.deepEqual(pr, [
    'Answer question 1, 2, 3, 4, 5, 6, 7, 8.',
    'Name your species.',
    'Pick a background and two skills for: Youth, Training, Adult, Quirk.',
    'Choose your extra combat skill.',
  ]);
});

test('O1 problems(): measures-path answers still missing are named by step number', () => {
  const p = g(2);
  p.ra[0] = -1;
  p.ra[9] = -1;
  assert.equal(R.problems(p)[0], 'Answer question 1, 10.');
  const q = g(2);
  delete q.ra;
  assert.match(R.problems(q)[0], /^Answer question 1, 2, 3, 4, 5, 6, 7, 8, 9, 10\.$/);
});

test('O1 problems(): a stage with one pick, or an own skill with no stat, is unfinished', () => {
  const p = g(1);
  p.lp[1].pk = ['Investigation'];
  p.lp[3] = own('Mine', 'Knots', '', 'Perception', '');
  assert.ok(
    R.problems(p).includes('Pick a background and two skills for: Adolescence, Hobby.'),
    JSON.stringify(R.problems(p)),
  );
  const q = g(1);
  q.lp[3] = own('Mine', 'Knots', 'DEX', '', '');
  assert.ok(R.problems(q).includes('Pick a background and two skills for: Hobby.'));
  const ok = g(1);
  ok.lp[3] = own('Mine', 'Knots', 'DEX', 'Perception', '');
  ok.lp[0] = { b: 3, pk: ['Endurance', 'Jumping'] };
  assert.ok(!R.problems(ok).some((x) => x.startsWith('Pick a background')), 'a book skill needs no stat');
});

test('O1 A4-AC1 problems(): Magic with no spell picked, and a weapon with no name, are unfinished', () => {
  const p = g(2);
  p.cb = { k: 'spell', n: '' };
  assert.ok(R.problems(p).includes('Pick your starting spell.'), JSON.stringify(R.problems(p)));
  const q = g(1);
  q.cb = { k: 'weapon', n: '   ', st: 'STR' };
  assert.ok(R.problems(q).includes('Pick or name your extra combat skill.'), JSON.stringify(R.problems(q)));
});

// ---------------------------------------------------------------- DCC5 codes (B1-AC2, N4)
test('A1 (codes unchanged) pick(): the measures path carries ra, not a; a draft with no combat pick still encodes', () => {
  const p = R.pick(g(2));
  assert.ok('ra' in p && !('a' in p));
  const q = g(1);
  delete q.cb;
  q.ord = ['STR'];
  const o = R.pick(q);
  assert.equal(o.ord, null, 'a malformed order is not carried');
  assert.deepEqual(o.cb, { k: undefined, n: undefined, st: undefined });
});

test('A8-AC2 encode/decode round-trip where btoa/atob are missing (Node Buffer path), with non-ASCII text', () => {
  const { btoa: b, atob: a } = globalThis;
  const p = g(3);
  p.n = 'Zoë ✓';
  p.t = 'Ünïcödé';
  let code;
  try {
    globalThis.btoa = undefined;
    globalThis.atob = undefined;
    code = R.encode(p);
    const q = R.decode(code);
    assert.equal(q.n, 'Zoë ✓');
    assert.equal(q.t, 'Ünïcödé');
  } finally {
    globalThis.btoa = b;
    globalThis.atob = a;
  }
  assert.equal(code, R.encode(p), 'the same code with btoa present');
});

test('B1-AC2 N4 decode(): a code that is not text, or has no DCC5 prefix, is "old"; surrounding blanks are fine', () => {
  for (const v of [undefined, null, 42, {}, 'DCT1.abc', '']) assert.throws(() => R.decode(v), /old/, String(v));
  assert.equal(R.decode('  ' + R.encode(g(1)) + '\n').n, 'Rex');
});

test('B1-AC2 N4 decode(): bad base64, bad JSON, a payload that is not a draft, are refused', () => {
  throwsBad(() => R.decode('DCC5.%%%%'), 'bad base64');
  throwsBad(() => R.decode('DCC5.' + Buffer.from('{oops').toString('base64')), 'bad JSON');
  for (const j of ['null', '5', '"x"', '[1]'])
    throwsBad(() => R.decode('DCC5.' + Buffer.from(j).toString('base64')), j);
});

test('B1-AC2 N4 decode(): answers must be complete and in range for their path', () => {
  const who = R.pick(g(1)),
    real = R.pick(g(2));
  for (const a of [
    undefined,
    'x',
    [0, 1],
    [0, 0, 0, 0, 0, 0, 0, 5],
    [0, 0, 0, 0, 0, 0, 0, 1.5],
    [0, 0, 0, 0, 0, 0, 0, '1'],
  ]) {
    throwsBad(() => R.decode(enc({ ...clone(who), a })), JSON.stringify(a));
  }
  for (const ra of [undefined, [0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 3], [0, 0, 0, 0, 0, 0, 0, 0, 0, -1]]) {
    throwsBad(() => R.decode(enc({ ...clone(real), ra })), JSON.stringify(ra));
  }
  assert.deepEqual(R.decode(enc(real)).ra, g(2).ra);
});

test('B1-AC2 N4 decode(): the life path must be four stages', () => {
  const o = R.pick(g(1));
  for (const lp of [undefined, 'x', [], [1, 2, 3], [1, 2, 3, 4, 5]])
    throwsBad(() => R.decode(enc({ ...clone(o), lp })), JSON.stringify(lp));
});

test('N4 decode(): each life path stage is checked field by field; picks must come from the chosen background (max 2)', () => {
  const o = R.pick(g(1));
  o.lp = [
    null,
    { b: 99, pk: [] },
    { b: 3, pk: ['Detect Lies', 'Axe', 'First Aid', 'Sleight of Hand'] },
    { b: -1, cn: 'C'.repeat(90), cs: 'x' },
  ];
  const p = R.decode(enc(o));
  assert.deepEqual(p.lp[0], {
    b: null,
    pk: [],
    cn: '',
    cs: [
      { n: '', st: '' },
      { n: '', st: '' },
    ],
  });
  assert.equal(p.lp[1].b, null);
  assert.deepEqual(p.lp[1].pk, []);
  assert.deepEqual(p.lp[2].pk, ['Detect Lies', 'First Aid']);
  assert.equal(p.lp[3].cn.length, 40);
  assert.deepEqual(p.lp[3].cs, [
    { n: '', st: '' },
    { n: '', st: '' },
  ]);
  const far = R.pick(g(1));
  far.lp[1] = { b: 99, pk: ['Investigation', 'Repair'] };
  throwsBad(() => R.decode(enc(far)), 'a background past the table, with picks');
  const q = R.pick(g(3));
  q.lp[0] = { b: -1, cn: 'Band', cs: [null, { n: 'K'.repeat(90), st: 'LUCK' }] };
  q.lp[1].pk = 'Endurance';
  const d = R.decode(enc(q));
  assert.deepEqual(d.lp[0].cs[0], { n: '', st: '' });
  assert.equal(d.lp[0].cs[1].n.length, 40);
  assert.equal(d.lp[0].cs[1].st, '');
  assert.deepEqual(d.lp[1].pk, [], 'picks that are not a list');
});

test('N4 decode(): the combat pick is checked: unknown kinds, spells, fighting styles and natural weapons are cleared', () => {
  const human = R.pick(g(1)),
    animal = R.pick(g(4));
  const cbOf = (o, cb) => R.decode(enc({ ...clone(o), cb })).cb;
  assert.deepEqual(cbOf(human, 'Axe'), { k: '', n: '', st: 'STR' });
  assert.deepEqual(cbOf(human, null), { k: '', n: '', st: 'STR' });
  assert.deepEqual(cbOf(human, { k: 'laser', n: 'Ray', st: 'LUCK' }), { k: '', n: 'Ray', st: 'STR' });
  assert.equal(cbOf(human, { k: 'spell', n: 'Fireball', st: 'INT' }).n, '');
  assert.equal(cbOf(human, { k: 'fist', n: 'Axe', st: 'STR' }).n, '');
  assert.equal(cbOf(animal, { k: 'nat', n: 'Slice Attack', st: 'STR' }).n, '');
});

test('A4-AC2 N4 decode(): an animal code whose combat pick repeats a life path skill (Back Claw from Stray) is refused', () => {
  const a = R.pick(g(4));
  a.cb = { k: 'nat', n: 'Back Claw', st: 'STR' };
  throwsBad(() => R.decode(enc(a)));
});

test('N4 decode(): unknown path and size values fall back; an empty name reads as "Unnamed" (v1)', () => {
  const o = R.pick(g(1));
  const p = R.decode(enc({ ...clone(o), m: 'other', sz: 'Huge', n: '' }));
  assert.equal(p.m, 'who');
  assert.equal(p.sz, 'Small');
  assert.equal(p.n, 'Unnamed');
  const a = R.pick(g(4));
  a.sz = 'Medium';
  assert.equal(R.decode(enc(a)).sz, 'Medium');
});

test('O2 A8-AC2 a swapped stat order travels in the code and back (pick, encode, decode)', () => {
  const p = g(1);
  p.ord = ['INT', 'STR', 'CON', 'DEX', 'CHA'];
  assert.deepEqual(R.pick(p).ord, p.ord);
  const q = R.decode(R.encode(p));
  assert.deepEqual(q.ord, p.ord);
  assert.equal(R.stats(q).INT, 6);
});

test('O2 lpSkills(): a background with no picks list, or an own background with no skills list, gives no skills', () => {
  assert.deepEqual(R.lpSkills({ lp: [{ b: 3 }, { b: -1, cn: 'Mine' }] }), []);
});

test('O2 upNote(): Heal with no rank 5 upgrade shows only what it does (RULES: self only, heals 2 slots, max rank 1)', () => {
  assert.equal(R.upNote({ n: 'Heal', bk: 1 }), 'Self only, heals 2 health slots. Max rank 1.');
});
