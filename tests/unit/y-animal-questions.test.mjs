// Unit tests for spec Workstream Y, "Creation questions for animal crawlers" (docs/SPEC.md), Y1-AC1 to AC5.
// Every test name starts with the AC id it checks.
// Run: node --test tests/unit/y-animal-questions.test.mjs
//
// Readings where the spec leaves a detail open (test writer's):
// Y-R1 "questions(p) returns ANIMAL_QUESTIONS" is read as the same array object (strict identity), not a copy.
// Y-R2 `p.an && p.aq` is JavaScript truthiness for questions()/measures() and encode(); encode() always writes the
//      number 1. decode() keeps aq only for the number 1 (a code with aq 2, 0, null or "1" decodes with no aq).
// Y-R3 For Y1-AC3 on the measures path, "leans X" is answering 2 on X's two measures and 0 on the other eight,
//      which makes X the 6 whatever the order rules for ties (X has 4 points, every other stat 0).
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
const PLAY_PATH = process.env.DCC_PLAY_PATH
  ? path.resolve(process.cwd(), process.env.DCC_PLAY_PATH)
  : '../../src/rules/play.js';

let R0 = null,
  P0 = null,
  rulesError = null,
  playError = null;
try {
  R0 = require(RULES_PATH);
} catch (e) {
  rulesError = e;
}
try {
  P0 = require(PLAY_PATH);
} catch (e) {
  playError = e;
}
const R = () => {
  if (rulesError) throw new Error(`cannot load rules module ${RULES_PATH}: ${rulesError.message}`);
  return R0;
};
const P = () => {
  if (playError) throw new Error(`cannot load play module ${PLAY_PATH}: ${playError.message}`);
  return P0;
};
const fn = (name) => {
  const f = R()[name];
  assert.equal(typeof f, 'function', `DCCRules.${name} must be a function`);
  return f;
};
const data = (name) => {
  const d = R()[name];
  assert.ok(Array.isArray(d), `DCCRules.${name} must be an exported array`);
  return d;
};

const STATS = ['STR', 'INT', 'CON', 'DEX', 'CHA'];
const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/builder_golden.json'), 'utf8')).crawlers;
const clone = (o) => JSON.parse(JSON.stringify(o));
const gold = (id) => GOLDEN.find((c) => c.id === id);
const WHISKERS = gold(4); // the golden animal crawler (cat), questions path, made before spec Y
const enc = (o) => 'DCC5.' + Buffer.from(JSON.stringify(o), 'utf8').toString('base64');
const payload = (code) => JSON.parse(Buffer.from(code.slice(5), 'base64').toString('utf8'));

// A finished animal draft (golden Whiskers) on the given path, with the given answers and aq.
function animal({ m = 'who', a, ra, aq } = {}) {
  const p = clone(WHISKERS.draft);
  p.m = m;
  p.a = a || (m === 'who' ? p.a : Array(8).fill(-1));
  p.ra = ra || (m === 'real' ? Array(10).fill(0) : Array(10).fill(-1));
  if (aq === undefined) delete p.aq;
  else p.aq = aq;
  return p;
}
// In every animal question, the index of the answer that leans stat X.
const leanAll = (X) => data('ANIMAL_QUESTIONS').map((q) => q.a.findIndex((x) => x[1] === X));
// Measures: 2 on X's two measures, 0 on the rest (reading Y-R3).
const measureAll = (X) => data('ANIMAL_MEASURES').map((q) => (q.st === X ? 2 : 0));

// ---------------------------------------------------------------- Y1-AC1 shapes

test('Y1-AC1 ANIMAL_QUESTIONS: 8 entries { g, q, a }, each with 5 [text, stat] answers, one per stat', () => {
  const Q = data('ANIMAL_QUESTIONS');
  assert.equal(Q.length, 8);
  Q.forEach((e, i) => {
    assert.equal(typeof e.g, 'string', `entry ${i}: g`);
    assert.ok(e.g.trim(), `entry ${i}: g is not empty`);
    assert.equal(typeof e.q, 'string', `entry ${i}: q`);
    assert.ok(e.q.trim(), `entry ${i}: q is not empty`);
    assert.ok(Array.isArray(e.a) && e.a.length === 5, `entry ${i}: 5 answers`);
    e.a.forEach((x, j) => {
      assert.ok(Array.isArray(x) && x.length === 2, `entry ${i} answer ${j}: a [text, stat] pair`);
      assert.equal(typeof x[0], 'string', `entry ${i} answer ${j}: text`);
      assert.ok(x[0].trim(), `entry ${i} answer ${j}: text is not empty`);
      assert.ok(STATS.includes(x[1]), `entry ${i} answer ${j}: stat ${x[1]}`);
    });
    assert.deepEqual(e.a.map((x) => x[1]).sort(), [...STATS].sort(), `entry ${i}: each stat exactly once`);
  });
});

test('Y1-AC1 ANIMAL_MEASURES: 10 entries { st, q, a }, 3 answer texts each, exactly two per stat', () => {
  const M = data('ANIMAL_MEASURES');
  assert.equal(M.length, 10);
  const per = Object.fromEntries(STATS.map((t) => [t, 0]));
  M.forEach((e, i) => {
    assert.ok(STATS.includes(e.st), `entry ${i}: st ${e.st}`);
    per[e.st]++;
    assert.equal(typeof e.q, 'string', `entry ${i}: q`);
    assert.ok(e.q.trim(), `entry ${i}: q is not empty`);
    assert.ok(Array.isArray(e.a) && e.a.length === 3, `entry ${i}: 3 answers`);
    e.a.forEach((x, j) => {
      assert.equal(typeof x, 'string', `entry ${i} answer ${j}: a text`);
      assert.ok(x.trim(), `entry ${i} answer ${j}: not empty`);
    });
  });
  assert.deepEqual(per, Object.fromEntries(STATS.map((t) => [t, 2])));
});

test('Y1-AC1 the animal sets are their own text, not the human sets', () => {
  const human = new Set([...R().QUESTIONS.map((q) => q.q), ...R().MEASURES.map((q) => q.q)]);
  for (const q of [...data('ANIMAL_QUESTIONS'), ...data('ANIMAL_MEASURES')]) {
    assert.ok(!human.has(q.q), `animal question repeats a human one: ${q.q}`);
  }
  assert.equal(R().QUESTIONS.length, 8, 'human QUESTIONS unchanged in length');
  assert.equal(R().MEASURES.length, 10, 'human MEASURES unchanged in length');
});

// ---------------------------------------------------------------- Y1-AC2 questions() / measures()

test('Y1-AC2 questions(p) and measures(p) are exported functions', () => {
  fn('questions');
  fn('measures');
});

test('Y1-AC2 questions(p): ANIMAL_QUESTIONS for an animal with aq, else QUESTIONS', () => {
  const questions = fn('questions');
  const r = R();
  assert.equal(questions({ an: true, aq: 1 }), r.ANIMAL_QUESTIONS, 'an + aq');
  assert.equal(questions(animal({ aq: 1 })), r.ANIMAL_QUESTIONS, 'full animal draft with aq 1');
  assert.equal(questions({ an: true }), r.QUESTIONS, 'animal without aq (made before spec Y)');
  assert.equal(questions(animal()), r.QUESTIONS, 'golden Whiskers (no aq)');
  assert.equal(questions({ an: true, aq: 0 }), r.QUESTIONS, 'animal with aq 0');
  assert.equal(questions({ an: false, aq: 1 }), r.QUESTIONS, 'human with aq');
  assert.equal(questions({ an: false }), r.QUESTIONS, 'human');
});

test('Y1-AC2 measures(p): ANIMAL_MEASURES for an animal with aq, else MEASURES', () => {
  const measures = fn('measures');
  const r = R();
  assert.equal(measures({ an: true, aq: 1 }), r.ANIMAL_MEASURES, 'an + aq');
  assert.equal(measures(animal({ m: 'real', aq: 1 })), r.ANIMAL_MEASURES, 'full animal draft with aq 1');
  assert.equal(measures({ an: true }), r.MEASURES, 'animal without aq');
  assert.equal(measures({ an: true, aq: 0 }), r.MEASURES, 'animal with aq 0');
  assert.equal(measures({ an: false, aq: 1 }), r.MEASURES, 'human with aq');
  assert.equal(measures({ an: false }), r.MEASURES, 'human');
});

// ---------------------------------------------------------------- Y1-AC3 lean, autoOrder, order, stats

for (const X of STATS) {
  test(`Y1-AC3 questions path, animal with aq 1: every answer leaning ${X} makes ${X} the 6`, () => {
    const p = animal({ m: 'who', a: leanAll(X), aq: 1 });
    assert.ok(
      p.a.every((x) => x >= 0 && x < 5),
      `every animal question has an answer leaning ${X}`,
    );
    assert.equal(fn('lean')(p).b[X], 8, `lean counts 8 for ${X}`);
    assert.equal(fn('autoOrder')(p)[0], X, 'autoOrder puts it first');
    assert.equal(fn('order')(p)[0], X, 'order puts it first');
    const st = fn('stats')(p);
    assert.equal(st[X], 6, `stats gives ${X} the 6`);
    assert.deepEqual(Object.values(st).sort(), [2, 3, 4, 5, 6], 'still the standard array');
  });

  test(`Y1-AC3 measures path, animal with aq 1: 2 on both ${X} measures makes ${X} the 6`, () => {
    const p = animal({ m: 'real', ra: measureAll(X), aq: 1 });
    assert.equal(fn('lean')(p).b[X], 4, `lean counts 4 for ${X}`);
    for (const t of STATS) if (t !== X) assert.equal(fn('lean')(p).b[t], 0, `lean counts 0 for ${t}`);
    assert.equal(fn('autoOrder')(p)[0], X, 'autoOrder puts it first');
    assert.equal(fn('order')(p)[0], X, 'order puts it first');
    assert.equal(fn('stats')(p)[X], 6, `stats gives ${X} the 6`);
  });
}

test('Y1-AC3 an animal without aq still reads its answers against the human sets', () => {
  const stats = fn('stats');
  for (const X of STATS) {
    const a = leanAll(X);
    const old = animal({ m: 'who', a }); // no aq
    const human = Object.assign(clone(old), { an: false });
    assert.deepEqual(stats(old), stats(human), `answers ${a} without aq read like a human's`);
    const ra = measureAll(X);
    const oldR = animal({ m: 'real', ra });
    assert.deepEqual(stats(oldR), stats(Object.assign(clone(oldR), { an: false })), `measures ${ra} without aq`);
  }
});

test('Y1-AC3 a human with aq set still reads the human sets', () => {
  const stats = fn('stats');
  const h = clone(gold(1).draft);
  assert.deepEqual(stats(Object.assign(clone(h), { aq: 1 })), gold(1).expected.stats);
  const h2 = clone(gold(2).draft);
  assert.deepEqual(stats(Object.assign(clone(h2), { aq: 1 })), gold(2).expected.stats);
});

test('Y1-AC3 the animal sets change the reading: some answers give different stats with and without aq', () => {
  const stats = fn('stats');
  const differ = STATS.some((X) => {
    const a = leanAll(X);
    return JSON.stringify(stats(animal({ a, aq: 1 }))) !== JSON.stringify(stats(animal({ a })));
  });
  assert.ok(differ, 'answers are read through questions(p), not always the human QUESTIONS');
});

test('Y1-AC3 a chosen order (ord) still wins over the answers for an animal with aq', () => {
  const p = animal({ a: leanAll('STR'), aq: 1 });
  p.ord = ['CHA', 'DEX', 'CON', 'INT', 'STR'];
  assert.deepEqual(fn('order')(p), p.ord);
  assert.equal(fn('stats')(p).CHA, 6);
});

// ---------------------------------------------------------------- Y1-AC4 encode / decode

test('Y1-AC4 encode() writes "aq":1 for an animal draft with aq, on both paths', () => {
  const encode = fn('encode');
  for (const m of ['who', 'real']) {
    const code = encode(animal({ m, aq: 1 }));
    assert.ok(code.startsWith('DCC5.'), 'still a DCC5 code');
    const o = payload(code);
    assert.equal(o.aq, 1, `${m}: aq 1 in the code`);
    assert.equal(o.an, true);
  }
});

test('Y1-AC4 encode() leaves aq out for a human (even with aq set) and for an animal without aq', () => {
  const encode = fn('encode');
  const h = Object.assign(clone(gold(1).draft), { aq: 1 });
  assert.ok(!('aq' in payload(encode(h))), 'human with aq 1');
  assert.ok(!('aq' in payload(encode(animal()))), 'animal without aq');
  assert.ok(!('aq' in payload(encode(animal({ aq: 0 })))), 'animal with aq 0');
  for (const c of GOLDEN) assert.ok(!('aq' in payload(encode(clone(c.draft)))), `${c.label}: no aq`);
});

test('Y1-AC4 decode(encode(p)) keeps aq 1 for an animal, and the stats', () => {
  const encode = fn('encode'),
    decode = fn('decode'),
    stats = fn('stats');
  for (const X of STATS) {
    for (const p of [animal({ m: 'who', a: leanAll(X), aq: 1 }), animal({ m: 'real', ra: measureAll(X), aq: 1 })]) {
      const q = decode(encode(p));
      assert.equal(q.aq, 1, `${p.m} ${X}: aq kept`);
      assert.equal(q.an, true);
      assert.deepEqual(stats(q), stats(p), `${p.m} ${X}: same stats after the round trip`);
      assert.equal(stats(q)[X], 6, `${p.m} ${X}: ${X} still the 6`);
    }
  }
});

test('Y1-AC4 decode() returns aq 1 only for an:true with aq:1 (reading Y-R2)', () => {
  const decode = fn('decode');
  const base = (o) => {
    const p = animal({ a: leanAll('DEX') });
    return enc(Object.assign(p, o));
  };
  assert.equal(decode(base({ aq: 1 })).aq, 1, 'an true, aq 1');
  for (const aq of [2, 0, null, '1', 'yes']) {
    const q = decode(base({ aq }));
    assert.ok(!('aq' in q), `an true, aq ${JSON.stringify(aq)}: aq left out (got ${JSON.stringify(q.aq)})`);
  }
  assert.ok(!('aq' in decode(base({}))), 'an true, no aq');
  // a human code carrying aq 1: dropped
  const h = Object.assign(clone(gold(1).draft), { aq: 1 });
  const qh = decode(enc(h));
  assert.ok(!('aq' in qh), 'human with aq 1: aq left out');
  assert.deepEqual(fn('stats')(qh), gold(1).expected.stats, 'human stats unchanged');
});

test('Y1-AC4 golden Whiskers (no aq) decodes exactly as before: no aq, same stats as builder_golden.json', () => {
  const encode = fn('encode'),
    decode = fn('decode'),
    stats = fn('stats');
  const d = clone(WHISKERS.draft);
  assert.ok(!('aq' in d), 'the golden draft has no aq');
  const q = decode(encode(d));
  assert.ok(!('aq' in q), 'no aq after decode');
  assert.deepEqual(stats(q), WHISKERS.expected.stats);
  // and a code shaped exactly as the v1 page made it
  const v1 = {
    m: d.m,
    an: d.an,
    sp: d.sp,
    sz: d.sz,
    lp: d.lp,
    n: d.n,
    no: d.no,
    pr: d.pr,
    ord: null,
    cb: { k: d.cb.k, n: d.cb.n, st: d.cb.st },
    t: d.t,
    l: d.l,
    r: d.r,
    cl: d.cl,
    pk: d.pk,
    od: d.od,
    a: d.a,
  };
  const q1 = decode(enc(v1));
  assert.ok(!('aq' in q1));
  assert.deepEqual(stats(q1), WHISKERS.expected.stats);
});

test('Y1-AC4 every golden crawler still decodes to its golden stats (no aq anywhere)', () => {
  const encode = fn('encode'),
    decode = fn('decode'),
    stats = fn('stats');
  for (const c of GOLDEN) {
    const q = decode(encode(clone(c.draft)));
    assert.ok(!('aq' in q), `${c.label}: no aq`);
    assert.deepEqual(stats(q), c.expected.stats, c.label);
  }
});

// ---------------------------------------------------------------- Y1-AC5 DCCPlay.fromCode

test('Y1-AC5 DCCPlay.fromCode on an animal code with aq 1 stores the stats DCCRules.stats gives for the animal sets', () => {
  const encode = fn('encode'),
    decode = fn('decode'),
    stats = fn('stats');
  const fromCode = P().fromCode;
  assert.equal(typeof fromCode, 'function', 'DCCPlay.fromCode');
  for (const X of STATS) {
    for (const p of [animal({ m: 'who', a: leanAll(X), aq: 1 }), animal({ m: 'real', ra: measureAll(X), aq: 1 })]) {
      const code = encode(p);
      const rec = fromCode(code, { id: 'y1-ac5', now: 0 });
      const want = stats(p);
      assert.equal(want[X], 6, `${p.m} ${X}: rules give ${X} the 6`);
      for (const t of STATS) {
        assert.equal(rec.stats[t].base, want[t], `${p.m} ${X}: ${t} base`);
        assert.equal(rec.stats[t].enh, want[t], `${p.m} ${X}: ${t} enhanced`);
      }
      assert.deepEqual(want, stats(decode(code)), `${p.m} ${X}: the same as the decoded code`);
      assert.equal(rec.identity.animal, true);
    }
  }
});

test('Y1-AC5 DCCPlay.fromCode on golden Whiskers (no aq) keeps its golden stats', () => {
  const rec = P().fromCode(fn('encode')(clone(WHISKERS.draft)), { id: 'y1-ac5-old', now: 0 });
  for (const t of STATS) assert.equal(rec.stats[t].base, WHISKERS.expected.stats[t], t);
});
