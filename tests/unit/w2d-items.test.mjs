// SPEC W2-D ("Item rolls", GM 12 Dec 2026): a thrown damaging item rolls Throwing + STR (AC1), a scroll carries use.rank and
// rolls rank + INT with no mana (AC2), an area damage item may tick crawlers along with at least one mob (AC3), and using a
// Hotlist item costs one action (AC4). Written from docs/SPEC.md "W2", "W2-D" before the code. Items are invented.
// Dice: ctx.rng is a fake; rngOf(f) makes the FIRST die (the d20) show f and every later die the middle face.
// Crawlers (tests/support/combat-fixtures.mjs): Dana STR +3, DEX +2, INT +2 (has Throwing rank 1); Marcus STR +2, DEX +2,
// INT +3, no Throwing; Sam STR +3, DEX +2, INT +2, no Throwing. Test Mob has Evade 11, DR 2, slot value 2.
// Readings (the spec is open here, so assertions are loose):
//   W2-D-R1  The to-hit roll is result.roll (total, kept) and the d20 log entry (total, kept, terms, what); "mentions
//            Throwing" means the roll terms, the log entry's `what` or the result's name/terms text contains "Throwing".
//   W2-D-R2  A validation error for use.rank has a path at or under `use.rank`; an out-of-range integer is `range`, a
//            non-integer or a string is `type` or `range`, a rank on a non-damage-scroll is `unknown` (as extra fields are).
//   W2-D-R3  A crawler entry in result.targets has kind 'crawler' and the crawler's id somewhere in it.
// Run: node --test tests/unit/w2d-items.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, P, L, NOW, DANA, MARCUS, SAM, TEST_MOB, clone, mk as mkBase, start } from '../support/combat-fixtures.mjs';

const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const norm = (it) => {
  const v = L.validateItem(it);
  assert.ok(v.ok, `fixture ${it.name} must validate: ${JSON.stringify(v.errors)}`);
  return v.value;
};
let kseq = 0;
const ent = (it, o = {}) => ({
  id: o.id || `kd${++kseq}`,
  item: norm(it),
  qty: o.qty ?? 1,
  at: o.at || 'hot',
  note: '',
});
const mkItem = (name, kind, use) => ({ name, kind, tier: 'bronze', use });
const FIRE_JAR = mkItem('Ember Jar', 'consumable', { effect: 'damage', dice: '1d4+1', damageType: 'Fire' });
const FIRE_CLOUD = mkItem('Ember Cloud', 'consumable', {
  effect: 'damage',
  dice: '1d4+1',
  damageType: 'Fire',
  area: true,
});
const SCROLL = (name, rank, extra = {}) =>
  mkItem(name, 'scroll', {
    effect: 'damage',
    dice: '1d6',
    damageType: 'Fire',
    ...(rank === undefined ? {} : { rank }),
    ...extra,
  });
const HEAL_POT = mkItem('Salve Pot', 'consumable', { effect: 'heal', dice: '2d4+2', qty: undefined });
delete HEAL_POT.use.qty;

const find = (st, cid) => st.crawlers.find((c) => c.rec.id === cid);
const rec = (st, cid) => find(st, cid).rec;
const mobOf = (st, letter) => st.fight.mobs.find((m) => m.letter === letter);
const slotsNow = (st, cid) => 10 - rec(st, cid).state.slotsLost;
const logs = (st, cid) => (st.logs && st.logs[cid]) || [];
const face = (f, sides) => (f - 0.5) / sides;
const rngOf = (f) => {
  let i = 0;
  return () => (i++ === 0 ? face(f, 20) : 0.5);
};
const mid = () => 0.5;
let seq = 0;
const cop = (st, type, cid, fields = {}) => ({
  opId: `w2d-${++seq}-t`,
  type,
  cid,
  base: find(st, cid) ? find(st, cid).ver : 0,
  ...fields,
});
const mobT = (letter) => ({ kind: 'mob', letter });
const crawT = (id) => ({ kind: 'crawler', id });
const actItem = (st, cid, itemId, targets) => cop(st, 'act', cid, { what: 'item', itemId, targets });
const ctxOf = (o = {}) => ({ rng: o.rng || mid, now: () => NOW, actor: GM });
const run = (st, op, rng) => A.applyOp(st, op, ctxOf({ rng }));
function refuse(st, op, codes) {
  const want = [].concat(codes);
  const before = clone(st);
  let threw = null;
  try {
    A.applyOp(st, op, ctxOf());
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} should be refused (${want.join(' or ')}) but applied`);
  assert.ok(want.includes(threw.message), `refused "${threw.message}", expected ${want.join(' or ')}`);
  assert.deepEqual(st, before, 'a refused act leaves the state unchanged');
}

/** A fight with 2 Test Mobs; `kits` maps a crawler key to its Hotlist items; `skills` adds or edits skills. */
function fight(kits = {}, muts = {}) {
  const build = (key, id, spec) =>
    mkBase(key, id, (r) => {
      if (kits[key]) r.kit = { items: kits[key].map((i) => ent(i)), spells: [], gold: 0, junk: 0 };
      if (muts[key]) muts[key](r);
    });
  const cs = [build('dana', DANA), build('marcus', MARCUS), build('sam', SAM)];
  return start(A.newState(cs, NOW), { entries: [{ monster: clone(TEST_MOB), count: 2 }] });
}
const idOf = (st, cid, name) => rec(st, cid).kit.items.find((e) => e.item.name === name).id;
const d20Of = (st, out, cid) =>
  logs(out.state, cid).find((e) => e.kind === 'd20' && !logs(st, cid).some((o) => o.id === e.id));
const mentions = (out, d20, word) =>
  [out.result.name, out.result.terms, out.result.roll && out.result.roll.terms, d20 && d20.terms, d20 && d20.what]
    .filter(Boolean)
    .join(' | ')
    .includes(word);
const setSkill =
  (n, rk, st = 'STR') =>
  (r) => {
    const have = r.skills.find((s) => s.n === n);
    if (have) have.rk = rk;
    else r.skills.push({ n, rk, st, kind: 'Utility', ck: '', tick: false, src: '', bk: 0 });
  };

// ---------------------------------------------------------------- W2-D AC1: Throwing
test('W2-D AC1 a thrown damaging item rolls d20 + Throwing rank + STR mod, not DEX (Throwing rank 4)', () => {
  const st = fight({ dana: [FIRE_JAR] }, { dana: setSkill('Throwing', 4) });
  const mods = P.derive(rec(st, DANA)).mods;
  assert.notEqual(mods.STR, mods.DEX, 'fixture: STR and DEX mods differ');
  const out = run(st, actItem(st, DANA, idOf(st, DANA, 'Ember Jar'), [mobT('A')]), rngOf(9));
  const want = 9 + 4 + mods.STR;
  assert.equal(out.result.roll.kept, 9);
  assert.equal(out.result.roll.total, want, 'total = d20 + 4 (Throwing) + STR mod');
  const d20 = d20Of(st, out, DANA);
  assert.ok(d20, 'the roll log gains a d20 entry');
  assert.equal(d20.total, want);
  assert.ok(mentions(out, d20, 'Throwing'), 'the roll terms or title say Throwing');
});

test('W2-D AC1 a crawler without Throwing rolls d20 + 0 + STR mod (rank 0, untrained), still not DEX', () => {
  const st = fight({ sam: [FIRE_JAR] });
  assert.ok(!rec(st, SAM).skills.some((s) => s.n === 'Throwing'), 'fixture: Sam lacks Throwing');
  const mods = P.derive(rec(st, SAM)).mods;
  assert.notEqual(mods.STR, mods.DEX, 'fixture: STR and DEX mods differ');
  const out = run(st, actItem(st, SAM, idOf(st, SAM, 'Ember Jar'), [mobT('A')]), rngOf(9));
  assert.equal(out.result.roll.total, 9 + mods.STR);
  assert.ok(mentions(out, d20Of(st, out, SAM), 'Throwing'));
});

test('W2-D AC1 the standing modifier is added to the Throwing to-hit', () => {
  const st = fight(
    { dana: [FIRE_JAR] },
    {
      dana: (r) => {
        setSkill('Throwing', 2)(r);
        r.state.standing = { v: -2, note: 'test' };
      },
    },
  );
  const mods = P.derive(rec(st, DANA)).mods;
  const out = run(st, actItem(st, DANA, idOf(st, DANA, 'Ember Jar'), [mobT('A')]), rngOf(9));
  assert.equal(out.result.roll.total, 9 + 2 + mods.STR - 2);
});

// ---------------------------------------------------------------- W2-D AC2: scrolls
const base = (use, over = {}) => ({ v: 1, name: 'Spark Scroll', kind: 'scroll', tier: 'bronze', use, ...over });
const DMG = { effect: 'damage', dice: '1d6', damageType: 'Fire' };
const pathOf = (p) =>
  (Array.isArray(p) ? p.join('.') : String(p ?? '')).replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '');
function refusesRank(res, codes) {
  assert.equal(res.ok, false, `expected a refusal, got ${JSON.stringify(res).slice(0, 300)}`);
  const hit = res.errors.some((e) => {
    const p = pathOf(e.path);
    return (p === 'use.rank' || p.startsWith('use.rank.')) && codes.includes(e.code);
  });
  assert.ok(hit, `expected ${codes.join('|')} at use.rank, got ${JSON.stringify(res.errors)}`);
}

test('W2-D AC2 validateItem accepts use.rank 1..15 on a damage scroll and keeps it', () => {
  for (const rank of [1, 2, 7, 15]) {
    const v = L.validateItem(base({ ...DMG, rank }));
    assert.equal(v.ok, true, `rank ${rank}: ${JSON.stringify(v.errors)}`);
    assert.equal(v.value.use.rank, rank);
  }
});

test('W2-D AC2 use.rank 0, 16, 2.5 and "3" are refused like other bad integers', () => {
  for (const rank of [0, 16, -1]) refusesRank(L.validateItem(base({ ...DMG, rank })), ['range']);
  for (const rank of [2.5, '3']) refusesRank(L.validateItem(base({ ...DMG, rank })), ['type', 'range']);
});

test('W2-D AC2 use.rank is refused as unknown on a heal scroll and on a damaging consumable', () => {
  refusesRank(L.validateItem(base({ effect: 'heal', dice: '2d4', rank: 3 })), ['unknown']);
  refusesRank(L.validateItem(base({ ...DMG, rank: 3 }, { kind: 'consumable' })), ['unknown']);
  refusesRank(L.validateItem(base({ effect: 'mana', dice: '1d4', rank: 3 })), ['unknown']);
});

test('W2-D AC2 a scroll without a rank leaves the field out, so records and codes are unchanged', () => {
  const v = L.validateItem(base({ ...DMG }));
  assert.equal(v.ok, true);
  assert.equal('rank' in v.value.use, false);
  const same = L.validateItem(base({ ...DMG, rank: undefined }));
  assert.equal(same.ok, true);
  assert.equal('rank' in same.value.use, false);
});

test('W2-D AC2 useText shows "rank 3" for such a scroll, and no rank when absent', () => {
  const withRank = norm(base({ ...DMG, area: true, rank: 3 }));
  assert.ok(L.useText(withRank).includes('rank 3'), L.useText(withRank));
  assert.ok(!L.useText(norm(base({ ...DMG }))).includes('rank'));
});

test('W2-D AC2 a scroll rolls d20 + use.rank + INT mod (not DEX, not Throwing) and spends no mana', () => {
  const st = fight({ marcus: [SCROLL('Spark Scroll', 3)] });
  const mods = P.derive(rec(st, MARCUS)).mods;
  assert.notEqual(mods.INT, mods.DEX, 'fixture: INT and DEX mods differ');
  const mana0 = rec(st, MARCUS).state.mana;
  const out = run(st, actItem(st, MARCUS, idOf(st, MARCUS, 'Spark Scroll'), [mobT('A')]), rngOf(9));
  assert.equal(out.result.roll.kept, 9);
  assert.equal(out.result.roll.total, 9 + 3 + mods.INT);
  assert.equal(rec(out.state, MARCUS).state.mana, mana0, 'a scroll costs no mana');
  assert.ok(!mentions(out, d20Of(st, out, MARCUS), 'Throwing'));
});

test('W2-D AC2 a scroll with no rank counts as rank 1', () => {
  const st = fight({ marcus: [SCROLL('Plain Scroll')] });
  const mods = P.derive(rec(st, MARCUS)).mods;
  const out = run(st, actItem(st, MARCUS, idOf(st, MARCUS, 'Plain Scroll'), [mobT('A')]), rngOf(9));
  assert.equal(out.result.roll.total, 9 + 1 + mods.INT);
});

test('W2-D AC2 a scroll hit rolls the scroll dice (1d6 on the middle face = 4) and is used up', () => {
  const st = fight({ marcus: [SCROLL('Spark Scroll', 5)] });
  const out = run(st, actItem(st, MARCUS, idOf(st, MARCUS, 'Spark Scroll'), [mobT('A')]), rngOf(9));
  assert.equal(out.result.hit, true);
  assert.equal(out.result.amount, 4);
  assert.equal(rec(out.state, MARCUS).kit.items.length, 0);
});

// ---------------------------------------------------------------- W2-D AC3: area damage, friend or foe
const cloudFight = () => fight({ dana: [FIRE_CLOUD, FIRE_JAR] });
const cloudId = (st) => idOf(st, DANA, 'Ember Cloud');

test('W2-D AC3 an area damage item hit hurts the mob and every picked crawler through their DR, the thrower too', () => {
  const st = cloudFight();
  const out = run(st, actItem(st, DANA, cloudId(st), [mobT('A'), crawT(SAM), crawT(DANA)]), rngOf(20));
  assert.equal(out.result.hit, true);
  const amount = out.result.amount;
  assert.ok(amount > 0);
  assert.ok(mobOf(out.state, 'A').slotsLost > 0, 'the mob is damaged');
  for (const id of [SAM, DANA]) {
    // oracle: the plain `damage` op, mode normal, with the same amount
    const via = A.applyOp(st, cop(st, 'damage', id, { amount, mode: 'normal' }), ctxOf());
    assert.equal(slotsNow(out.state, id), slotsNow(via.state, id), `${id} loses slots as the damage op would`);
    assert.ok(slotsNow(out.state, id) < 10, `${id} lost at least a slot`);
  }
  assert.equal(slotsNow(out.state, MARCUS), 10, 'an unpicked crawler is untouched');
  assert.equal(mobOf(out.state, 'B').slotsLost, 0, 'an unpicked mob is untouched');
  const crawlers = out.result.targets.filter((t) => t.kind === 'crawler');
  assert.equal(crawlers.length, 2, 'the result lists both crawler entries');
  for (const id of [SAM, DANA])
    assert.ok(
      crawlers.some((t) => JSON.stringify(t).includes(id)),
      `entry for ${id}`,
    );
});

test('W2-D AC3 an area damage item miss touches no one but is still spent', () => {
  const st = cloudFight();
  const out = run(st, actItem(st, DANA, cloudId(st), [mobT('A'), crawT(SAM), crawT(DANA)]), rngOf(1));
  assert.equal(out.result.hit, false);
  assert.equal(slotsNow(out.state, SAM), 10);
  assert.equal(slotsNow(out.state, DANA), 10);
  assert.equal(mobOf(out.state, 'A').slotsLost, 0);
  assert.equal(rec(out.state, DANA).state.actions, rec(st, DANA).state.actions - 1);
});

test('W2-D AC3 one attack roll is made against the first mob picked (a second mob does not change the roll)', () => {
  const st = cloudFight();
  const one = run(st, actItem(st, DANA, cloudId(st), [mobT('A'), crawT(SAM)]), rngOf(9));
  const two = run(st, actItem(st, DANA, cloudId(st), [mobT('A'), mobT('B'), crawT(SAM)]), rngOf(9));
  assert.equal(one.result.roll.total, two.result.roll.total);
  assert.equal(one.result.roll.degree, two.result.roll.degree);
});

test('W2-D AC3 an area damage item with only crawler targets is refused targets', () => {
  const st = cloudFight();
  refuse(st, actItem(st, DANA, cloudId(st), [crawT(SAM)]), ['targets']);
  refuse(st, actItem(st, DANA, cloudId(st), [crawT(SAM), crawT(DANA)]), ['targets']);
});

test('W2-D AC3 a non-area damaging item with a crawler target is still refused targets', () => {
  const st = cloudFight();
  const jar = idOf(st, DANA, 'Ember Jar');
  refuse(st, actItem(st, DANA, jar, [crawT(SAM)]), ['targets']);
  refuse(st, actItem(st, DANA, jar, [mobT('A'), crawT(SAM)]), ['targets']);
});

// ---------------------------------------------------------------- W2-D AC4: one action
test('W2-D AC4 act with a Hotlist item spends exactly 1 action In combat; at 0 actions it is refused no_actions', () => {
  const st = fight({ dana: [{ ...HEAL_POT }] });
  const id = idOf(st, DANA, 'Salve Pot');
  let s = st;
  rec(s, DANA).kit.items[0].qty = 3;
  const a0 = rec(s, DANA).state.actions;
  assert.ok(a0 >= 2, 'fixture: at least 2 actions');
  s = run(s, actItem(s, DANA, id, [crawT(DANA)])).state;
  assert.equal(rec(s, DANA).state.actions, a0 - 1);
  while (rec(s, DANA).state.actions > 0) s = run(s, actItem(s, DANA, id, [crawT(DANA)])).state;
  refuse(s, actItem(s, DANA, id, [crawT(DANA)]), ['no_actions']);
});

test('W2-D AC4 itemUse spends exactly 1 action In combat; at 0 actions it is refused no_actions', () => {
  let s = fight({ dana: [HEAL_POT] });
  rec(s, DANA).kit.items[0].qty = 4;
  const id = idOf(s, DANA, 'Salve Pot');
  const a0 = rec(s, DANA).state.actions;
  s = run(s, cop(s, 'itemUse', DANA, { itemId: id })).state;
  assert.equal(rec(s, DANA).state.actions, a0 - 1);
  while (rec(s, DANA).state.actions > 0) s = run(s, cop(s, 'itemUse', DANA, { itemId: id })).state;
  refuse(s, cop(s, 'itemUse', DANA, { itemId: id }), ['no_actions']);
});
