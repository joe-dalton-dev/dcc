// SPEC K3c "Item weight bands", rules side: AC1 (DCCKit.WEIGHTS, liftOk, liftNeed) and AC2 (validateItem, DIT1. codes,
// typed itemAdd keep `weight`). Names are invented. No random source is read. No network.
// Reading: the crawler's enhanced Strength is rec.stats.STR.enh; tests set it directly on a sanitized record, and one
// test gets it from a worn +STR item through the real equip op.
// Run: node --test tests/unit/kit-weight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const K = require('../../src/rules/kit.js');
const L = require('../../src/library/library.js');
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
const A = require('../../src/rules/actions.js');

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const DANA = 'cdana';
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const IDS = ['light', 'medium', 'heavy', 'veryheavy', 'massive', 'colossal', 'unliftable'];
const NEED = [1, 3, 6, 10, 15, 20, null, null];
const item = (extra = {}) => ({ v: 1, name: 'Weighty Thing', kind: 'gear', tier: 'bronze', slot: 'none', ...extra });
const withStr = (n) => {
  const r = P.sanitize(P.fromCode(S.codes()[0], { now: NOW, id: DANA }));
  r.stats.STR.enh = n;
  // ZD17: Dana starts holding her weapon; these checks start from an empty kit
  r.kit.items = [];
  return r;
};
const clone = (o) => JSON.parse(JSON.stringify(o));

test('K3c-AC1 DCCKit.WEIGHTS is exactly the seven bands, in order', () => {
  assert.deepEqual(K.WEIGHTS, [
    { id: 'light', name: 'Light', max: 15 },
    { id: 'medium', name: 'Medium', max: 45 },
    { id: 'heavy', name: 'Heavy', max: 90 },
    { id: 'veryheavy', name: 'Very heavy', max: 150 },
    { id: 'massive', name: 'Massive', max: 225 },
    { id: 'colossal', name: 'Colossal', max: 300 },
    { id: 'unliftable', name: 'Unliftable' },
  ]);
  assert.ok(!('max' in K.WEIGHTS[6]), 'unliftable has no max');
});

test('K3c-AC1 liftOk at every band edge: the band lifts at STR ceil(max/15) and not one below', () => {
  const edges = [1, 3, 6, 10, 15, 20];
  edges.forEach((need, i) => {
    const it = item({ weight: IDS[i] });
    assert.equal(K.liftOk(withStr(need), it), true, `${IDS[i]} at STR ${need}`);
    assert.equal(K.liftOk(withStr(need - 1), it), false, `${IDS[i]} at STR ${need - 1}`);
    assert.equal(K.liftOk(withStr(need + 3), it), true, `${IDS[i]} at STR ${need + 3}`);
  });
});

test('K3c-AC1 liftOk: STR 6 lifts Heavy, STR 5 does not', () => {
  const it = item({ weight: 'heavy' });
  assert.equal(K.liftOk(withStr(6), it), true);
  assert.equal(K.liftOk(withStr(5), it), false);
});

test('K3c-AC1 liftOk: unliftable is never liftable, even at a huge Strength', () => {
  for (const n of [1, 20, 99, 999])
    assert.equal(K.liftOk(withStr(n), item({ weight: 'unliftable' })), false, `STR ${n}`);
});

test('K3c-AC1 liftOk: an item with no weight is always fine, even at STR 0', () => {
  assert.equal(K.liftOk(withStr(0), item()), true);
  assert.equal(K.liftOk(withStr(1), item()), true);
});

test('K3c-AC1 liftNeed gives 1, 3, 6, 10, 15, 20 for the bands, and null for unliftable and no weight', () => {
  const got = IDS.map((id) => K.liftNeed(item({ weight: id }))).concat([K.liftNeed(item())]);
  assert.deepEqual(got, NEED);
});

test('K3c-AC1 liftOk counts enhanced Strength from a worn +STR item', () => {
  const belt = item({
    name: 'Strong Belt',
    kind: 'accessory',
    slot: 'waist',
    tier: 'silver',
    benefits: [{ kind: 'stat', stat: 'STR', x: 1, when: 'equipped' }],
  });
  const heavy = item({ name: 'Anvil Thing', weight: 'heavy' });
  let st = A.newState([withStr(5)], NOW);
  const cr = () => st.crawlers.find((c) => c.rec.id === DANA);
  const ctx = { rng: () => 0.5, now: () => NOW, actor: GM };
  let n = 0;
  const op = (type, f) => ({ opId: `kop-w${++n}-test`, type, cid: DANA, base: cr().ver, ...f });
  assert.equal(K.liftOk(cr().rec, heavy), false, 'STR 5 cannot lift Heavy');
  st = A.applyOp(st, op('itemAdd', { item: belt }), ctx).state;
  const id = cr().rec.kit.items[0].id;
  st = A.applyOp(st, op('equip', { itemId: id, slot: 'waist' }), ctx).state;
  assert.equal(cr().rec.stats.STR.enh, 6, 'the belt raised enhanced STR to 6');
  assert.equal(K.liftOk(cr().rec, heavy), true, 'STR 6 from the belt lifts Heavy');
});

test('K3c-AC2 validateItem keeps every valid weight', () => {
  for (const id of IDS) {
    const v = L.validateItem(item({ weight: id }));
    assert.ok(v.ok, id);
    assert.equal(v.value.weight, id);
  }
});

test('K3c-AC2 validateItem refuses an unknown weight', () => {
  for (const w of ['HEAVY', 'huge', '', 3, {}, 'light '])
    assert.equal(L.validateItem(item({ weight: w })).ok, false, JSON.stringify(w));
});

test('K3c-AC2 a null weight reads as not set, like every other optional item field', () => {
  const v = L.validateItem(item({ weight: null }));
  assert.ok(v.ok);
  assert.ok(!('weight' in v.value));
});

test('K3c-AC2 validateItem omits weight when absent: an old record normalizes exactly as before', () => {
  const v = L.validateItem(item());
  assert.ok(v.ok);
  assert.ok(!('weight' in v.value));
  const again = L.validateItem(v.value);
  assert.deepEqual(again.value, v.value);
});

test('K3c-AC2 a DIT1. code round-trips weight, and one without weight decodes without it', () => {
  const code = L.encode('item', item({ weight: 'colossal' }));
  assert.match(code, /^DIT1\./);
  const d = L.decode(code);
  assert.ok(d.ok);
  assert.equal(d.value.weight, 'colossal');
  const plain = L.decode(L.encode('item', item()));
  assert.ok(plain.ok && !('weight' in plain.value));
  assert.equal(L.encode('item', item({ weight: 'bogus' })), null);
});

test('K3c-AC2 itemAdd with a typed item carrying weight keeps it, and a heavy item is still added', () => {
  const st = A.newState([withStr(1)], NOW);
  const before = clone(st);
  const ctx = { rng: () => 0.5, now: () => NOW, actor: GM };
  const base = st.crawlers.find((c) => c.rec.id === DANA).ver;
  const out = A.applyOp(
    st,
    { opId: 'kop-w99-test', type: 'itemAdd', cid: DANA, base, item: item({ weight: 'massive' }) },
    ctx,
  );
  const items = out.state.crawlers.find((c) => c.rec.id === DANA).rec.kit.items;
  assert.equal(items.length, 1, 'too heavy still goes in (the app reminds, it does not enforce)');
  assert.equal(items[0].item.weight, 'massive');
  assert.deepEqual(st, before, 'the input state is not mutated');
});
