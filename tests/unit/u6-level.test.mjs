// SPEC Workstream U, U6 AC1..AC3 (spending a level), written from docs/SPEC.md before the code.
//   AC1 state.unspent: integer 0..98, 0 when absent; DCCPlay.sanitize keeps and clamps it; DCT1 carries it; a DCC5 crawler
//       starts at 0; samples and golden crawlers decode as before.
//   AC2 levelUp adds each crawler's real gain to state.unspent in the same undo step; result and log entry unchanged.
//   AC3 op levelSpend (owner, GM; cid, base): sets unspent to 0, logs one `level` entry ("Spent N levels"), one undo step;
//       `invalid` at 0; zod strict; authorize allows the owner and the GM and refuses another player.
// Readings: a rejected op throws Error(code) (the F2 contract). "Spent N levels" is matched on any string field of the log
// entry, case-insensitively, as the K tests read log text; "Spent 1 level" for N = 1 is accepted too. Strict (untrusted)
// sanitize may either clamp or throw 'bad' for an out-of-range unspent; trusted sanitize clamps.
// Run: node --test tests/unit/u6-level.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  A,
  P,
  S,
  NOW,
  DANA,
  MARCUS,
  mk,
  party,
  clone,
  rec,
  find,
  logs,
  undos,
  GM,
  constRng,
  ctxOf,
} from '../support/combat-fixtures.mjs';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, newOpId, view, workerModule } from '../support/f3-readings.mjs';

let seq = 0;
const pop = (type, fields = {}) => ({ opId: `u6-${++seq}-t`, type, ...fields });
const cop = (st, type, cid, fields = {}) => ({ ...pop(type, fields), cid, base: find(st, cid).ver });
const apply = (st, op, o = {}) => A.applyOp(st, op, ctxOf(o));
const code = (fn) => {
  try {
    fn();
  } catch (e) {
    return e && e.message;
  }
  return null;
};
const withUnspent = (n) => party([mk('dana', DANA, (r) => (r.state.unspent = n)), mk('marcus', MARCUS)]);
const lvlUp = (st, cids, extra = {}) => apply(st, pop('levelUp', { cids, reason: 'hours', ...extra }));
const spentText = (e) =>
  Object.values(e)
    .filter((v) => typeof v === 'string')
    .join(' | ');

// ---------------------------------------------------------------- AC1
test('U6-AC1 a crawler with no unspent field reads 0 through sanitize', () => {
  const r = mk('dana', DANA);
  delete r.state.unspent;
  assert.equal(P.sanitize(r, { trusted: true }).state.unspent, 0);
});

test('U6-AC1 a DCC5 crawler starts at 0 and the samples decode with unspent 0', () => {
  assert.equal(mk('dana', DANA).state.unspent, 0);
  for (const c of S.codes()) assert.equal(P.fromCode(c, { now: NOW, id: 'cx' }).state.unspent, 0);
});

test('U6-AC1 sanitize keeps a valid unspent and clamps to 0..98', () => {
  const at = (v) => {
    const r = mk('dana', DANA);
    r.state.unspent = v;
    return P.sanitize(r, { trusted: true }).state.unspent;
  };
  assert.equal(at(0), 0);
  assert.equal(at(7), 7);
  assert.equal(at(98), 98);
  assert.equal(at(99), 98);
  assert.equal(at(500), 98);
  assert.equal(at(-3), 0);
  assert.equal(at(2.5), 0, 'not a whole number: default 0');
  assert.equal(at('4'), 0, 'not a number: default 0');
});

test('U6-AC1 strict sanitize clamps or refuses an out-of-range unspent, and keeps a valid one', () => {
  const r = mk('dana', DANA);
  r.state.unspent = 12;
  assert.equal(P.sanitize(r).state.unspent, 12);
  r.state.unspent = 120;
  const e = code(() => assert.equal(P.sanitize(r).state.unspent, 98));
  assert.ok(e === null || e === 'bad' || /bad/.test(String(e)), `clamped or refused bad, got ${e}`);
});

test('U6-AC1 a DCT1 export carries unspent through the round trip', () => {
  const r = mk('dana', DANA);
  r.state.unspent = 6;
  const out = P.importExport(P.exportCode(r));
  assert.equal(out.state.unspent, 6);
  const z = P.importExport(P.exportCode(mk('dana', DANA)));
  assert.equal(z.state.unspent, 0);
});

// ---------------------------------------------------------------- AC2
test('U6-AC2 levelUp adds the gain to unspent, for each crawler named', () => {
  const st = withUnspent(2);
  const out = lvlUp(st, [DANA, MARCUS], { reason: 'quest', n: 3 });
  assert.equal(rec(out.state, DANA).state.unspent, 5);
  assert.equal(rec(out.state, MARCUS).state.unspent, 3);
  assert.equal(rec(out.state, DANA).state.level, rec(st, DANA).state.level + 3, 'level still rises at once');
});

test('U6-AC2 a crawler not named keeps its unspent', () => {
  const out = lvlUp(withUnspent(4), [MARCUS]);
  assert.equal(rec(out.state, DANA).state.unspent, 4);
});

test('U6-AC2 the gain is the real gain: a level capped at 99 adds only what was gained', () => {
  const st = party([mk('dana', DANA, (r) => (r.state.level = 97))]);
  const out = lvlUp(st, [DANA], { reason: 'quest', n: 5 });
  assert.equal(rec(out.state, DANA).state.level, 99);
  assert.equal(rec(out.state, DANA).state.unspent, 2);
  const at99 = party([mk('dana', DANA, (r) => (r.state.level = 99))]);
  assert.equal(
    code(() => lvlUp(at99, [DANA])),
    'invalid',
    'naming only crawlers at 99 is refused',
  );
});

test('U6-AC2 M1 naming a crawler at 99 with another succeeds; the 99 one is unchanged', () => {
  const st = party([mk('dana', DANA, (r) => (r.state.level = 99)), mk('marcus', MARCUS)]);
  const before = rec(st, MARCUS).state.level;
  const out = lvlUp(st, [DANA, MARCUS], { reason: 'quest', n: 2 });
  assert.equal(out.result.levels[DANA], 0);
  assert.equal(out.result.levels[MARCUS], 2);
  assert.equal(rec(out.state, DANA).state.level, 99);
  assert.equal(rec(out.state, DANA).state.unspent, 0);
  assert.equal(rec(out.state, MARCUS).state.level, before + 2);
  assert.equal(rec(out.state, MARCUS).state.unspent, 2);
});

test('U6-AC2 unspent stays within 0..98 when many levels are granted', () => {
  let st = party([mk('dana', DANA, (r) => (r.state.unspent = 95))]);
  st = lvlUp(st, [DANA], { reason: 'quest', n: 15 }).state;
  assert.ok(rec(st, DANA).state.unspent <= 98);
  assert.deepEqual(P.sanitize(rec(st, DANA), { trusted: true }).state.unspent, rec(st, DANA).state.unspent);
});

test('U6-AC2 the kill dice gain is what is added (the real gain)', () => {
  const st = party([mk('dana', DANA)]);
  const out = apply(st, pop('levelUp', { cids: [DANA], reason: 'kill', adjust: 0 }), { rng: constRng(0.999999) });
  const gain = out.result.levels[DANA];
  assert.ok(gain >= 1);
  assert.equal(rec(out.state, DANA).state.unspent, gain);
});

test('U6-AC2 levelUp result and log entry are unchanged in shape; level and unspent are one undo step', () => {
  const st = withUnspent(1);
  const out = lvlUp(st, [DANA]);
  assert.equal(rec(out.state, DANA).state.unspent, 2);
  assert.deepEqual(out.result.levels, { [DANA]: 1 });
  assert.deepEqual(out.result.level, { [DANA]: rec(st, DANA).state.level + 1 });
  const entries = logs(out.state, DANA).slice(logs(st, DANA).length);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, 'level');
  assert.match(spentText(entries[0]), /Level \d+ → \d+/);
  assert.equal(undos(out.state, DANA).length, undos(st, DANA).length + 1, 'one undo step');
  const back = apply(out.state, cop(out.state, 'undo', DANA)).state;
  assert.equal(rec(back, DANA).state.unspent, 1);
  assert.equal(rec(back, DANA).state.level, rec(st, DANA).state.level, 'level and unspent come back together');
});

// ---------------------------------------------------------------- AC3
test('U6-AC3 levelSpend sets unspent to 0 and logs one level entry "Spent N levels"', () => {
  const st = withUnspent(3);
  const out = apply(st, cop(st, 'levelSpend', DANA));
  assert.equal(rec(out.state, DANA).state.unspent, 0);
  assert.equal(rec(out.state, DANA).state.level, rec(st, DANA).state.level, 'no other number changes');
  const entries = logs(out.state, DANA).slice(logs(st, DANA).length);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, 'level');
  assert.match(spentText(entries[0]), /Spent 3 levels/i);
  assert.deepEqual([...out.changed], [DANA]);
});

test('U6-AC3 Spent 1 level for a single level', () => {
  const st = withUnspent(1);
  const out = apply(st, cop(st, 'levelSpend', DANA));
  assert.match(spentText(logs(out.state, DANA).at(-1)), /Spent 1 levels?/i);
});

test('U6-AC3 levelSpend is one undo step and undo brings unspent back', () => {
  const st = withUnspent(4);
  const out = apply(st, cop(st, 'levelSpend', DANA));
  assert.equal(undos(out.state, DANA).length, undos(st, DANA).length + 1);
  const back = apply(out.state, cop(out.state, 'undo', DANA)).state;
  assert.equal(rec(back, DANA).state.unspent, 4);
  assert.equal(undos(back, DANA).length, undos(st, DANA).length);
});

test('U6-AC3 levelSpend at 0 is invalid and changes nothing', () => {
  const st = withUnspent(0);
  const before = clone(st);
  assert.equal(
    code(() => apply(st, cop(st, 'levelSpend', DANA))),
    'invalid',
  );
  assert.deepEqual(st, before);
});

test('U6-AC3 a second levelSpend straight after is invalid (nothing left)', () => {
  const st = withUnspent(2);
  const once = apply(st, cop(st, 'levelSpend', DANA)).state;
  assert.equal(
    code(() => apply(once, cop(once, 'levelSpend', DANA))),
    'invalid',
  );
});

test('U6-AC3 a stale base is refused and an unknown crawler is not found', () => {
  const st = withUnspent(2);
  assert.equal(
    code(() => apply(st, { ...cop(st, 'levelSpend', DANA), base: find(st, DANA).ver + 5 })),
    'stale',
  );
  assert.equal(
    code(() => apply(st, { ...pop('levelSpend'), cid: 'nope', base: 0 })),
    'not_found',
  );
});

test('U6-AC3 the GM may spend for a crawler too (actor GM)', () => {
  const st = withUnspent(2);
  const out = apply(st, cop(st, 'levelSpend', DANA), { actor: GM });
  assert.equal(rec(out.state, DANA).state.unspent, 0);
});

// ---------------------------------------------------------------- AC3 schema and authorize
const schema = await load(workerModule('schema.js'), import.meta.url);
const authz = await load(workerModule('party/authz.js'), import.meta.url);
const parseOp = (o) => need(schema, 'parseOp', 'src/worker/schema.js')(o);
const authorize = (a, o, v) => need(authz, 'authorize', 'src/worker/party/authz.js')(a, o, v);

test('U6-AC3 parseOp accepts levelSpend { opId, type, cid, base } and refuses extra or missing keys', () => {
  const good = { opId: newOpId('ls'), type: 'levelSpend', cid: 'c1', base: 3 };
  assert.equal(parseOp(good).ok, true);
  for (const bad of [
    { ...good, extra: 1 },
    { ...good, n: 3 },
    { ...good, cid: undefined },
    { ...good, base: undefined },
    { ...good, base: -1 },
    { ...good, cid: 5 },
  ]) {
    const out = parseOp(bad);
    assert.equal(out.ok, false, JSON.stringify(bad));
    assert.equal(out.code, 'invalid');
  }
});

const VIEW = view([
  { id: 'c1', owner: 's1', name: 'Dana (sample)' },
  { id: 'c2', owner: 's2', name: 'Marcus (sample)' },
  { id: 'c3', owner: '' },
]);
const WGM = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const P1 = { role: ROLE.player, seat: 's1', label: 'Dana (sample)' };
const P2 = { role: ROLE.player, seat: 's2', label: 'Marcus (sample)' };
const P9 = { role: ROLE.player, seat: 's9', label: 'player' };
const spend = (cid) => ({ opId: newOpId('ls'), type: 'levelSpend', cid, base: 1 });

test('U6-AC3 authorize: the GM and the owner may spend; another player and a crawler-less player may not', () => {
  assert.deepEqual(authorize(WGM, spend('c1'), VIEW), { ok: true });
  assert.deepEqual(authorize(WGM, spend('c3'), VIEW), { ok: true });
  assert.deepEqual(authorize(P1, spend('c1'), VIEW), { ok: true });
  assert.deepEqual(authorize(P2, spend('c1'), VIEW), { ok: false, code: 'forbidden' });
  assert.deepEqual(authorize(P9, spend('c1'), VIEW), { ok: false, code: 'forbidden' });
  assert.deepEqual(authorize(P1, spend('c3'), VIEW), { ok: false, code: 'forbidden' });
});
