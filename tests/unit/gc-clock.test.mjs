// SPEC GC "The game clock" (mockup v3, Joseph 16-17 Dec 2026), rules side: DCCClock (src/rules/clock.js) and the
// clock ops through DCCActions.applyOp. Every crawler and item text is invented; time is fixed.
//   GC-AC1  The clock reads and shows time: floors 1-2 last 5 and 6 days (30-hour days), Floor 3+ 10; stamp, span,
//           left, dayOf; read() is tolerant of bad stored fields.
//   GC-AC2  Only the DM moves the clock: clockMove (by or to, clamped to the floor), clockFlash, clockDays.
//   GC-AC3  Every 2 hours of play each living crawler gains a level (unspent +1) with a skill-check reminder, once.
//   GC-AC4  A player starts and stops their own rest; it ends when the clock passes its end; an away rest repeats.
//   GC-AC5  Going back over what the clock did asks: undo (levels off, a rest's heal back if nothing changed), keep,
//           or flashback; in a flashback nothing happens to the crawlers.
//   GC-AC6  Items with a Rest effect shorten rests (carried or equipped; owner or whole party); shortest wins;
//           instant heals at once.
//   GC-AC7  Each fight round moves the clock 10 seconds; the end of a fight is logged; a new floor starts a new clock.
// Run: node --test tests/unit/gc-clock.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../../src/rules/clock.js');
const A = require('../../src/rules/actions.js');
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
const L = require('../../src/library/library.js');

const NOW = Date.UTC(2026, 11, 17, 9, 0, 0);
const H = 3600;
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const PL = { role: 'player', seat: 'seat-p', label: 'Player' };
const MOB = { v: 1, name: 'Test Rat', kind: 'mob', level: 1 };
const clone = (o) => JSON.parse(JSON.stringify(o));

function item(name, rest, o = {}) {
  const v = L.validateItem({ name, kind: 'gear', tier: 'bronze', slot: o.slot || 'none', rest });
  assert.ok(v.ok, JSON.stringify(v.errors));
  return v.value;
}
function mk(i, id, items = []) {
  const r = P.fromCode(S.codes()[i], { now: NOW, id });
  r.kit = { items, spells: [], gold: 0, junk: 0 };
  return P.sanitize(r);
}
function world(o = {}) {
  const st = A.newState([mk(0, 'ca', o.a), mk(1, 'cb', o.b)], NOW);
  st.crawlers[0].owner = 'seat-p';
  if (o.clock !== false) st.clock = o.clock || C.fresh(1);
  return st;
}
let n = 0;
function run(st, op, actor = GM) {
  const full = Object.assign({ opId: 'gcop' + n++ }, op);
  if (full.cid && full.base === undefined && ['restStart', 'restStop'].includes(full.type)) {
    full.base = st.crawlers.find((c) => c.rec.id === full.cid).ver;
  }
  return A.applyOp(st, full, { rng: () => 0.5, now: () => NOW + n, actor });
}
const rec = (st, id) => st.crawlers.find((c) => c.rec.id === id).rec;
const throws = (fn, code) => assert.throws(fn, (e) => e.message === code);

// ---------------------------------------------------------------- AC1
test('GC-AC1 floors 1 and 2 last 5 and 6 days, Floor 3 and up 10 (stub), 30-hour days', () => {
  assert.equal(C.DAY, 30 * H);
  assert.equal(C.fresh(1).days, 5);
  assert.equal(C.fresh(2).days, 6);
  assert.equal(C.fresh(3).days, 10);
  assert.equal(C.fresh(0).floor, 1, 'a bad floor is Floor 1');
  assert.equal(C.total(C.fresh(1)), 150 * H);
  assert.equal(C.left(Object.assign(C.fresh(1), { t: 150 * H })), 0);
});

test('GC-AC1 stamp, span and dayOf', () => {
  assert.equal(C.stamp(0), 'Day 1, 00:00');
  assert.equal(C.stamp(31 * H + 125), 'Day 2, 01:02');
  assert.equal(C.stamp(31 * H + 125, true), 'Day 2, 01:02:05');
  assert.equal(C.span(0), 'no time');
  assert.equal(C.span(30), '30 s');
  assert.equal(C.span(40 * 60), '40 m');
  assert.equal(C.span(2 * H), '2 h');
  assert.equal(C.span(117 * H + 5 * 60), '117 h 05 m');
  assert.equal(C.span(-5), 'no time');
  const c = C.fresh(1);
  assert.equal(C.dayOf(c), 1);
  c.t = 150 * H;
  assert.equal(C.dayOf(c), 5, 'never past the last day');
});

test('GC-AC1 read() keeps good fields and drops bad ones', () => {
  assert.deepEqual(C.read(null, 2), C.fresh(2));
  assert.deepEqual(C.read([], 1), C.fresh(1));
  const good = {
    floor: 2,
    days: 7,
    t: 100,
    hw: 0,
    now: 200,
    log: [{ t: 5, text: 'x'.repeat(200) }, { t: -1, text: 'bad' }, null],
    marks: [
      { t: 3, kind: 'level', text: 'm', cids: [] },
      { t: 3, kind: 'other', text: 'm' },
      { t: 3, kind: 'rest' },
    ],
    rests: [
      { cid: 'ca', kind: 'short', start: 0, end: 7200 },
      { cid: 'cb', kind: 'nap', start: 0, end: 1 },
      { cid: 5, kind: 'short', start: 0, end: 1 },
      null,
    ],
    fid: 'f1',
    fround: 3,
  };
  const c = C.read(good, 1);
  assert.equal(c.floor, 2);
  assert.equal(c.days, 7);
  assert.equal(c.t, 100);
  assert.equal(c.now, 200);
  assert.equal(c.log.length, 1);
  assert.equal(c.log[0].text.length, 120);
  assert.equal(c.marks.length, 1);
  assert.equal(c.rests.length, 1);
  assert.equal(c.fid, 'f1');
  assert.equal(c.fround, 3);
  const bad = C.read(
    { floor: 'x', days: 99, t: -5, hw: 'a', log: 'x', marks: 'x', rests: 'x', fid: 9, fround: -1, now: 'x' },
    1,
  );
  assert.deepEqual(bad, C.fresh(1));
  assert.equal(C.read({ t: 50, now: 10 }, 1).now, null, 'a flashback "now" before t is dropped');
});

test('GC-AC1 viewOf leaves out the saved crawler states; isOp names the clock ops', () => {
  assert.equal(C.viewOf(null), null);
  const c = C.fresh(1);
  c.marks = [
    { t: 1, kind: 'rest', cid: 'ca', text: 'r', prev: { a: 1 }, after: { a: 2 } },
    { t: 2, kind: 'level', cids: ['ca'], text: 'l' },
  ];
  const v = C.viewOf(c);
  assert.deepEqual(v.marks, [
    { t: 1, kind: 'rest', text: 'r', cid: 'ca' },
    { t: 2, kind: 'level', text: 'l', cids: ['ca'] },
  ]);
  assert.ok(C.isOp('clockMove') && C.isOp('restStop') && !C.isOp('rest'));
});

// ---------------------------------------------------------------- AC2
test('GC-AC2 clockMove forward by and to, clamped to the floor; the log keeps the last 3', () => {
  let st = world();
  st = run(st, { type: 'clockMove', by: 600 }).state;
  assert.equal(st.clock.t, 600);
  assert.equal(st.clock.log[0].text, '+10 m');
  st = run(st, { type: 'clockMove', to: 30 * H, why: 'set' }).state;
  assert.equal(st.clock.t, 30 * H);
  assert.equal(st.clock.log[0].text, 'Set to Day 2, 00:00');
  st = run(st, { type: 'clockMove', by: 2 * H, why: 'short' }).state;
  assert.equal(st.clock.log[0].text, 'Skipped a short rest (+2 h)');
  st = run(st, { type: 'clockMove', to: 800 * H }).state;
  assert.equal(st.clock.t, 150 * H, 'never past collapse');
  assert.equal(st.clock.log.length, 3);
  const same = run(st, { type: 'clockMove', by: H });
  assert.equal(same.state.clock, st.clock, 'no move at collapse: the clock is unchanged');
  assert.deepEqual(same.result, { t: 150 * H, events: 0 });
});

test('GC-AC2 clockMove refuses players, bad shapes and a game with no clock', () => {
  const st = world();
  throws(() => run(st, { type: 'clockMove', by: 600 }, PL), 'forbidden');
  throws(() => run(st, { type: 'clockMove' }), 'invalid');
  throws(() => run(st, { type: 'clockMove', by: 1, to: 1 }), 'invalid');
  throws(() => run(st, { type: 'clockMove', by: 1.5 }), 'invalid');
  throws(() => run(st, { type: 'clockMove', to: -1 }), 'invalid');
  throws(() => run(st, { type: 'clockMove', by: 1, why: 'nap' }), 'invalid');
  throws(() => run(st, { type: 'clockMove', by: 1, how: 'maybe' }), 'invalid');
  throws(() => run(world({ clock: false }), { type: 'clockMove', by: 600 }), 'invalid');
});

test('GC-AC2 clockDays changes how long the floor lasts, never before now', () => {
  let st = world();
  st = run(st, { type: 'clockDays', days: 1 }).state;
  assert.equal(st.clock.days, 1);
  assert.equal(st.clock.log[0].text, 'Floor 1 lasts 1 day');
  st = run(st, { type: 'clockDays', days: 8 }).state;
  assert.equal(st.clock.log[0].text, 'Floor 1 lasts 8 days');
  st = run(st, { type: 'clockMove', to: 40 * H }).state;
  throws(() => run(st, { type: 'clockDays', days: 1 }), 'invalid');
  throws(() => run(st, { type: 'clockDays', days: 31 }), 'invalid');
  throws(() => run(st, { type: 'clockDays', days: 3 }, PL), 'forbidden');
});

// ---------------------------------------------------------------- AC3
test('GC-AC3 each 2-hour mark: +1 level and +1 unspent for each living crawler, with a skill-check reminder', () => {
  let st = world();
  st = clone(st);
  st.crawlers[1].rec.state.dead = true;
  const out = run(st, { type: 'clockMove', by: 4 * H + 60 });
  st = out.state;
  assert.equal(rec(st, 'ca').state.level, 3);
  assert.equal(rec(st, 'ca').state.unspent, 2);
  assert.equal(rec(st, 'cb').state.level, 1, 'the dead gain nothing');
  assert.equal(out.result.events, 2);
  const lv = out.log.filter((e) => e.kind === 'level');
  assert.equal(lv.length, 2);
  assert.match(lv[0].terms, /roll skill checks for skills ranked 4 or lower/);
  assert.equal(lv[0].reason, 'hours');
  assert.equal(st.clock.hw, 4 * H);
  assert.equal(st.clock.marks.length, 2);
  assert.equal(C.nextCheck(st.clock), 6 * H - (4 * H + 60));
  // A player can't undo a level the clock gave (the server's step)
  const top = st.undo.ca[st.undo.ca.length - 1];
  assert.equal(top.dice, true);
});

test('GC-AC3 a crawler at level 99 gains nothing; no mark when nobody gained', () => {
  let st = clone(world());
  st.crawlers.forEach((c) => (c.rec.state.level = 99));
  st = run(st, { type: 'clockMove', by: 2 * H }).state;
  assert.equal(st.clock.marks.length, 0);
  assert.equal(st.clock.hw, 2 * H);
});

test('GC-AC3 nextCheck: null in a flashback and past collapse, 0 when a mark is due now', () => {
  const c = C.fresh(1);
  assert.equal(C.nextCheck(c), 2 * H);
  c.now = 5;
  assert.equal(C.nextCheck(c), null);
  c.now = null;
  c.t = 149 * H;
  c.hw = 150 * H;
  assert.equal(C.nextCheck(c), null, 'the next mark is past collapse');
  c.t = 10 * H;
  c.hw = 6 * H;
  assert.equal(C.nextCheck(c), 0);
});

// ---------------------------------------------------------------- AC4
test('GC-AC4 a player starts a short rest; it ends as the DM moves the clock past it', () => {
  let st = clone(world());
  st.crawlers[0].rec.state.slotsLost = 6;
  let out = run(st, { type: 'restStart', cid: 'ca', kind: 'short' }, PL);
  st = out.state;
  assert.deepEqual(out.result, { instant: false, secs: 2 * H, end: 2 * H });
  assert.deepEqual(C.restOf(st.clock, 'ca'), { cid: 'ca', kind: 'short', start: 0, end: 2 * H, away: false });
  assert.match(out.log[0].what, /Short rest started/);
  throws(() => run(st, { type: 'restStart', cid: 'ca', kind: 'long' }, PL), 'resting');
  st = run(st, { type: 'clockMove', by: H }).state;
  assert.equal(rec(st, 'ca').state.slotsLost, 6, 'not yet');
  out = run(st, { type: 'clockMove', by: H });
  st = out.state;
  assert.equal(rec(st, 'ca').state.slotsLost, 1, 'a short rest gives 5 slots back (doc 04)');
  assert.equal(C.restOf(st.clock, 'ca'), null);
  assert.ok(out.log.some((e) => e.kind === 'clock' && e.what === 'Short rest finished'));
  assert.ok(st.clock.marks.some((m) => m.kind === 'rest' && m.cid === 'ca'));
});

test('GC-AC4 restStop stops a rest (nothing heals); a dead crawler cannot rest; bad kinds are refused', () => {
  let st = run(world(), { type: 'restStart', cid: 'ca', kind: 'long' }, PL).state;
  const out = run(st, { type: 'restStop', cid: 'ca' }, PL);
  st = out.state;
  assert.equal(C.restOf(st.clock, 'ca'), null);
  assert.equal(out.log[0].what, 'Long rest stopped');
  throws(() => run(st, { type: 'restStop', cid: 'ca' }, PL), 'not_resting');
  throws(() => run(st, { type: 'restStart', cid: 'ca', kind: 'hour' }, PL), 'invalid');
  throws(() => run(st, { type: 'restStart', cid: 'ca', kind: 'short', away: true }, PL), 'invalid');
  const dead = clone(st);
  dead.crawlers[0].rec.state.dead = true;
  throws(() => run(dead, { type: 'restStart', cid: 'ca', kind: 'short' }, PL), 'dead');
  throws(() => run(world({ clock: false }), { type: 'restStart', cid: 'ca', kind: 'short' }, PL), 'invalid');
});

test('GC-AC4 away: long rests one after another until the player is back', () => {
  let st = run(world(), { type: 'restStart', cid: 'ca', kind: 'long', away: true }, PL).state;
  assert.equal(C.restOf(st.clock, 'ca').away, true);
  st = run(st, { type: 'clockMove', by: 17 * H }).state;
  const r = C.restOf(st.clock, 'ca');
  assert.deepEqual(r, { cid: 'ca', kind: 'long', start: 16 * H, end: 24 * H, away: true });
  assert.equal(st.clock.marks.filter((m) => m.kind === 'rest').length, 2);
  const out = run(st, { type: 'restStop', cid: 'ca' }, PL);
  assert.equal(out.log[0].what, 'Back in the game');
});

test('GC-AC4 a rest whose crawler is gone just stops', () => {
  let st = run(world(), { type: 'restStart', cid: 'cb', kind: 'short' }).state;
  st = clone(st);
  st.crawlers = st.crawlers.filter((c) => c.rec.id !== 'cb');
  st = run(st, { type: 'clockMove', by: H + 1800 }).state;
  st = run(st, { type: 'clockMove', by: 1800 }).state;
  assert.equal(st.clock.rests.length, 0);
});

// ---------------------------------------------------------------- AC5
test('GC-AC5 going back over a mark asks; undo takes the levels off and puts the rest back', () => {
  let st = clone(world());
  st.crawlers[0].rec.state.slotsLost = 6;
  st = run(st, { type: 'restStart', cid: 'ca', kind: 'short' }, PL).state;
  st = run(st, { type: 'clockMove', by: 3 * H }).state;
  assert.deepEqual(
    C.crossed(st.clock, 0).map((m) => m.kind),
    ['level', 'rest'],
    'newest first',
  );
  throws(() => run(st, { type: 'clockMove', by: -3 * H }), 'crossing');
  const out = run(st, { type: 'clockMove', by: -3 * H, how: 'undo' });
  const back = out.state;
  assert.equal(back.clock.t, 0);
  assert.equal(rec(back, 'ca').state.level, 1);
  assert.equal(rec(back, 'ca').state.unspent, 0);
  assert.equal(rec(back, 'ca').state.slotsLost, 6, 'the heal is taken back');
  assert.deepEqual(C.restOf(back.clock, 'ca'), { cid: 'ca', kind: 'short', start: 0, end: 2 * H, away: false });
  assert.equal(back.clock.marks.length, 0);
  assert.equal(back.clock.hw, 0);
  assert.equal(back.clock.log[0].text, `${'\u2212'}3 h, 2 changes undone`);
  // forward again: the mark pays again
  const again = run(back, { type: 'clockMove', by: 3 * H }).state;
  assert.equal(rec(again, 'ca').state.level, 2);
});

test('GC-AC5 undo leaves a rest healed when the crawler changed since; level 1 stays level 1', () => {
  let st = clone(world());
  st.crawlers[0].rec.state.slotsLost = 6;
  st = run(st, { type: 'restStart', cid: 'ca', kind: 'short' }, PL).state;
  st = run(st, { type: 'clockMove', by: H + 1800 }).state;
  st = run(st, { type: 'clockMove', by: 1800 }).state; // the rest ends at 2 h, with the level mark
  st = clone(st);
  st.crawlers[0].rec.state.slotsLost = 3; // a hit since
  st.crawlers[1].rec.state.level = 1; // brought back down by hand
  const back = run(st, { type: 'clockMove', by: -H, how: 'undo' }).state;
  assert.equal(rec(back, 'ca').state.slotsLost, 3, 'the heal stays');
  assert.equal(C.restOf(back.clock, 'ca'), null, 'and the rest does not run again');
  assert.equal(rec(back, 'cb').state.level, 1);
});

test('GC-AC5 keep moves the clock only: marks are not paid twice going forward again', () => {
  let st = run(world(), { type: 'clockMove', by: 2 * H }).state;
  const kept = run(st, { type: 'clockMove', by: -H, how: 'keep' }).state;
  assert.equal(rec(kept, 'ca').state.level, 2);
  assert.match(kept.clock.log[0].text, /changes kept/);
  st = run(kept, { type: 'clockMove', by: 2 * H }).state;
  assert.equal(rec(st, 'ca').state.level, 2, 'the 2-hour mark was already paid');
  // no marks crossed: no question, and `how` is not needed
  const plain = run(world(), { type: 'clockMove', by: 600 }).state;
  assert.equal(run(plain, { type: 'clockMove', by: -600 }).state.clock.t, 0);
});

test('GC-AC5 flashback: back over marks as a flashback, nothing changes, back to now', () => {
  let st = run(world(), { type: 'clockMove', by: 3 * H }).state;
  st = run(st, { type: 'clockMove', by: -2 * H, how: 'flash' }).state;
  assert.equal(st.clock.now, 3 * H);
  assert.equal(st.clock.t, H);
  assert.equal(st.clock.log[0].text, 'Flashback to Day 1, 01:00');
  assert.equal(rec(st, 'ca').state.level, 2);
  st = run(st, { type: 'clockMove', by: 10 * H }).state;
  assert.equal(st.clock.t, 3 * H, 'a flashback goes no further than now');
  assert.match(st.clock.log[0].text, /in flashback/);
  st = run(st, { type: 'clockMove', by: -H }).state;
  assert.equal(st.clock.t, 2 * H, 'going back in a flashback asks nothing');
  assert.equal(rec(st, 'ca').state.level, 2);
  throws(() => run(st, { type: 'clockFlash', on: true }), 'invalid');
  st = run(st, { type: 'clockFlash', on: false }).state;
  assert.equal(st.clock.t, 3 * H);
  assert.equal(st.clock.now, null);
  assert.equal(st.clock.log[0].text, 'Back to now');
  throws(() => run(st, { type: 'clockFlash', on: false }), 'invalid');
  throws(() => run(st, { type: 'clockFlash', on: 'yes' }), 'invalid');
  st = run(st, { type: 'clockFlash', on: true }).state;
  assert.equal(st.clock.now, 3 * H);
  assert.equal(st.clock.log[0].text, 'Flashback starts');
  throws(() => run(st, { type: 'clockFlash', on: false }, PL), 'forbidden');
});

// ---------------------------------------------------------------- AC6
test('GC-AC6 the Rest effect is validated, normalised and left out when it changes nothing', () => {
  assert.deepEqual(item('Bedroll', { short: 0, long: 14400 }).rest, {
    short: 0,
    long: 14400,
    when: 'carried',
    who: 'owner',
  });
  assert.equal(item('Plain', { short: 7200 }).rest, undefined, 'only normal times: no effect');
  assert.equal(item('None', undefined).rest, undefined);
  const bad = L.validateItem({ name: 'X', kind: 'gear', tier: 'bronze', rest: { short: 99 } });
  assert.equal(bad.ok, false);
  const extra = L.validateItem({ name: 'X', kind: 'gear', tier: 'bronze', rest: { nap: 1 } });
  assert.equal(extra.ok, false);
  assert.equal(C.restEffect({ rest: { short: 99 } }), null);
  assert.equal(C.restEffect(null), null);
  assert.deepEqual(C.restEffect({ rest: { day: 0, when: 'x', who: 'y' } }), { day: 0, when: 'carried', who: 'owner' });
});

test('GC-AC6 shortest wins, equipped needs a body slot, party items help others', () => {
  const ent = (it, at) => ({ id: 'k' + Math.random().toString(36).slice(2, 8), item: it, qty: 1, at, note: '' });
  const bed = item('Deluxe Bedroll', { short: 3600, long: 14400 });
  const cot = item('Camp Cot', { short: 1800 });
  const ring = item('Dream Ring', { long: 7200, when: 'equipped' }, { slot: 'ring' });
  const tent = item('Big Tent', { day: 54000, who: 'party' });
  const crawlers = [
    { rec: { id: 'ca', kit: { items: [ent(bed, 'pack'), ent(cot, 'hot'), ent(ring, 'pack')] } } },
    { rec: { id: 'cb', kit: { items: [ent(tent, 'pack'), ent(bed, 'pack')] } } },
    { rec: { id: 'cc' } },
  ];
  assert.deepEqual(C.restLength(crawlers, 'ca', 'short'), { secs: 1800, normal: 7200, item: 'Camp Cot' });
  assert.deepEqual(
    C.restLength(crawlers, 'ca', 'long'),
    { secs: 14400, normal: 28800, item: 'Deluxe Bedroll' },
    'the ring is not worn',
  );
  crawlers[0].rec.kit.items[2].at = 'ring';
  assert.equal(C.restLength(crawlers, 'ca', 'long').secs, 7200);
  assert.deepEqual(
    C.restLength(crawlers, 'ca', 'day'),
    { secs: 54000, normal: 108000, item: 'Big Tent' },
    'a party item helps',
  );
  assert.equal(C.restLength(crawlers, 'cc', 'short').secs, 7200, "another's owner-only item does not");
  assert.equal(C.restLength(null, 'ca', 'short').secs, 7200);
});

test('GC-AC6 an instant rest heals now and does not wait for the clock', () => {
  const ent = { id: 'kbed', item: item('Feather Bed', { short: 0 }), qty: 1, at: 'pack', note: '' };
  let st = clone(world({ a: [ent] }));
  st.crawlers[0].rec.state.slotsLost = 6;
  const out = run(st, { type: 'restStart', cid: 'ca', kind: 'short' }, PL);
  st = out.state;
  assert.deepEqual(out.result, { instant: true, secs: 0 });
  assert.equal(rec(st, 'ca').state.slotsLost, 1);
  assert.equal(C.restOf(st.clock, 'ca'), null);
  assert.match(out.log[0].what, /Short rest \(instant, Feather Bed\)/);
});

test('GC-AC6 an away rest with an instant long-rest item still rests 8 hours at a time', () => {
  const ent = { id: 'kbed', item: item('Feather Bed', { long: 0 }), qty: 1, at: 'pack', note: '' };
  let st = run(world({ a: [ent] }), { type: 'restStart', cid: 'ca', kind: 'long', away: true }, PL).state;
  assert.equal(C.restOf(st.clock, 'ca').end, 8 * H);
  st = run(st, { type: 'clockMove', by: 8 * H }).state;
  assert.equal(C.restOf(st.clock, 'ca').end, 16 * H);
});

test('GC-AC6 a shorter rest is shown on start with the item that made it so', () => {
  const ent = { id: 'kbed', item: item('Deluxe Bedroll', { long: 14400 }), qty: 1, at: 'pack', note: '' };
  const out = run(world({ a: [ent] }), { type: 'restStart', cid: 'ca', kind: 'long' }, PL);
  assert.equal(out.result.secs, 4 * H);
  assert.match(out.log[0].terms, /4 h \(Deluxe Bedroll\), ends Day 1, 04:00/);
});

// ---------------------------------------------------------------- AC7
test('GC-AC7 each fight round moves the clock 10 seconds; the end of the fight is logged', () => {
  let st = run(world(), { type: 'fightStart', name: 'Rats', floor: 1, entries: [{ monster: MOB, count: 1 }] }).state;
  assert.equal(st.clock.t, 10, 'round 1');
  for (let i = 0; i < 5; i++) st = run(st, { type: 'fightStep', to: 'next' }).state;
  assert.equal(st.fight.round, 2);
  assert.equal(st.clock.t, 20);
  st = run(st, { type: 'fightUndo' }).state;
  assert.equal(st.fight.round, 1);
  assert.equal(st.clock.t, 10, 'a round taken back moves it back');
  const mob = run(st, { type: 'mobEdit', letter: 'A', field: 'note', value: 'x' }).state;
  assert.equal(mob.clock, st.clock, 'no new round: the clock is untouched');
  st = run(st, { type: 'fightEnd' }).state;
  assert.equal(st.clock.log[0].text, 'Fight, 1 round (10 s)');
  // a crawlers-first surprise round counts nothing until round 1
  let s2 = run(world(), {
    type: 'fightStart',
    name: 'Ambush',
    floor: 1,
    surprise: 'crawlers',
    entries: [{ monster: MOB, count: 1 }],
  }).state;
  assert.equal(s2.clock.t, 0);
  s2 = run(s2, { type: 'fightStep', to: 'next' }).state;
  assert.equal(s2.clock.t, 10);
  s2 = run(s2, { type: 'fightEnd' }).state;
  assert.equal(s2.clock.log[0].text, 'Fight, 1 round (10 s)');
});

test('GC-AC7 a fight round can pass a 2-hour mark; in a flashback it runs to now at most', () => {
  let st = run(world(), { type: 'clockMove', to: 2 * H - 5 }).state;
  st = run(st, { type: 'fightStart', name: 'Rats', floor: 1, entries: [{ monster: MOB, count: 1 }] }).state;
  assert.equal(rec(st, 'ca').state.level, 2);
  let f = run(world(), { type: 'clockMove', to: 600 }).state;
  f = run(f, { type: 'clockMove', by: -5, how: 'flash' }).state;
  f = run(f, { type: 'fightStart', name: 'Rats', floor: 1, entries: [{ monster: MOB, count: 1 }] }).state;
  assert.equal(f.clock.t, 600);
  for (let i = 0; i < 5; i++) f = run(f, { type: 'fightStep', to: 'next' }).state;
  assert.equal(f.clock.t, 600, 'never past now in a flashback');
  f = run(f, { type: 'fightEnd' }).state;
  assert.equal(f.clock.log[0].text, 'Fight, 2 rounds (20 s)');
  // a fight with no clock (this-device mode) runs as before
  const none = run(world({ clock: false }), {
    type: 'fightStart',
    name: 'R',
    floor: 1,
    entries: [{ monster: MOB, count: 1 }],
  });
  assert.equal(none.state.clock, undefined);
});

test('GC-AC7 a new floor starts a new clock; away rests go on, other rests stop', () => {
  let st = run(world(), { type: 'restStart', cid: 'ca', kind: 'long', away: true }, PL).state;
  st = run(st, { type: 'restStart', cid: 'cb', kind: 'short' }).state;
  st = run(st, { type: 'clockMove', by: 5 * H }).state;
  st = run(st, { type: 'floorSet', floor: 2 }).state;
  assert.equal(st.clock.floor, 2);
  assert.equal(st.clock.days, 6);
  assert.equal(st.clock.t, 0);
  assert.deepEqual(st.clock.rests, [{ cid: 'ca', kind: 'long', start: 0, end: 8 * H, away: true }]);
  assert.deepEqual(st.clock.log, [{ t: 0, text: 'Floor 2 starts' }]);
  const same = run(st, { type: 'floorSet', floor: 2 }).state;
  assert.equal(same.clock, st.clock, 'the same floor keeps its clock');
  assert.equal(C.newFloor(null, 3).days, 10);
});
