// SPEC H8 (party floor, GM 11 Dec 2026) without a browser:
//   H8-AC1 the GM-only party op `floorSet { floor }` in DCCActions.applyOp (src/rules/actions.js), its zod shape in
//          src/worker/schema.js (parseOp, parseClientMessage) and its "Who" in src/worker/party/authz.js (GM only;
//          every player `forbidden`).
//   H8-AC2 the board panel `floor`: listed in src/board/panels.json, one file src/board/panels/floor.js registering a
//          GM panel on both apps (registered like `roster`).
// The WebSocket side is tests/workers/h8-floor.test.mjs (demo) and tests/workers/h2/h8-floor.test.mjs (table); the
// panel in a browser is tests/e2e/board/test_board.py (section t_floor).
//
// Test writer's readings (the spec leaves these open; listed in the H8 test report):
//   F1 floorSet is a party op like levelUp: { opId, type: 'floorSet', floor } with no cid and no base. The schema
//      refuses cid, base and any other key (strict).
//   F2 "one roll-log entry per crawler (kind 'edit', field floor, was and new value)": the entry has kind 'edit',
//      field 'floor', was = the crawler's floor before, value = the new floor, cid = that crawler, by = the actor's
//      label, and is in both state.logs[cid] and the result's `log`. (`value` as the name of the new value is the
//      lead's wording for the slice: "field/was/value".)
//   F3 "is one undo step": undo stacks are per crawler (state.undo[cid]), so every crawler whose floor changed gets
//      exactly one new undo step (not one per field or per entry), and that crawler's undo puts its record back
//      exactly. Whether one undo also reverts the other crawlers is NOT pinned here (open question for the lead).
//   F4 "in one step": the op adds exactly 1 to state.version, and every crawler it changed has ver = the new version
//      and is listed in result.changed.
//   F5 A crawler already on the target floor: whether it gets an entry, an undo step, or whether a floorSet that
//      changes nothing is `invalid` (K1 lead decision 6 style) is NOT pinned; every fixture here starts each crawler
//      on a floor different from the target.
//   F6 floorSet rolls no dice: ctx.rng is never called.
//   F7 A bad floor (not an integer 1..99, or missing) is refused `invalid` by the reducer and by the schema.
//   F8 Panel: the panel definition's title is a non-empty string of at most 60 characters; its order is not pinned.
// Every test name starts with its AC id. Run: node --test tests/unit/h8-floor.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, newOpId, opFrame, view, workerModule } from '../support/f3-readings.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
const A = require('../../src/rules/actions.js');

// ================================================================ the reducer (H8-AC1)
const NOW_MS = Date.UTC(2026, 11, 11, 20, 0, 0);
const clone = (o) => JSON.parse(JSON.stringify(o));
const CODES = S.codes(); // Dana, Marcus, Sam (original sample crawlers)
const DANA = 'cdana',
  MARCUS = 'cmarcus',
  SAM = 'csam';
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const REJECTED = [
  'stale',
  'forbidden',
  'invalid',
  'too_big',
  'rate',
  'cap',
  'taken',
  'mana',
  'dying',
  'not_found',
  'busy',
];

function mk(i, id, floor) {
  const r = P.fromCode(CODES[i], { now: NOW_MS, id });
  r.state.floor = floor;
  return P.sanitize(r);
}
/** Dana on Floor 1, Marcus on 3, Sam on 7 (all different from the targets used below). */
function party(floors = [1, 3, 7]) {
  return A.newState([mk(0, DANA, floors[0]), mk(1, MARCUS, floors[1]), mk(2, SAM, floors[2])], NOW_MS);
}
const find = (st, cid) => st.crawlers.find((c) => c.rec && c.rec.id === cid);
const floorOf = (st, cid) => find(st, cid).rec.state.floor;
const logs = (st, cid) => (st.logs && st.logs[cid]) || [];
const undos = (st, cid) => (st.undo && st.undo[cid]) || [];
const noDice = () => {
  throw new Error('floorSet must not roll (ctx.rng called)');
};
const ctxOf = (o = {}) => ({ rng: o.rng || noDice, now: () => NOW_MS, actor: o.actor || GM });
const floorSet = (floor, extra = {}) => ({ opId: newOpId('floor'), type: 'floorSet', floor, ...extra });
const cop = (st, type, cid, fields = {}) => ({
  opId: newOpId(type.slice(0, 6)),
  type,
  cid,
  base: find(st, cid).ver,
  ...fields,
});

/** Apply an op that must succeed; checks purity, version, ver and changed (F2-AC1, F2-AC3). */
function apply(st, op, o = {}) {
  const before = clone(st);
  let out;
  try {
    out = A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    assert.fail(`${op.type} ${JSON.stringify(op)} was refused (${e && e.message}) but should apply`);
  }
  assert.deepEqual(st, before, `applyOp(${op.type}) must never mutate its input state`);
  assert.ok(out && out.state && Array.isArray(out.changed) && Array.isArray(out.log), 'applyOp result shape');
  return out;
}
function refuse(st, op, codes, o = {}) {
  const want = [].concat(codes);
  const before = clone(st);
  let threw = null;
  try {
    A.applyOp(st, op, ctxOf(o));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} ${JSON.stringify(op)} should be refused (${want.join(' or ')})`);
  assert.ok(threw instanceof Error, 'a refusal is an Error');
  assert.ok(REJECTED.includes(threw.message), `refusal "${threw.message}" is not a rejected code`);
  assert.ok(want.includes(threw.message), `${op.type} refused "${threw.message}", expected ${want.join(' or ')}`);
  assert.deepEqual(st, before, `a refused ${op.type} must leave the state unchanged`);
}

test('H8-AC1 DCCActions.OPS lists floorSet', () => {
  const list = Array.isArray(A.OPS) ? A.OPS : Object.keys(A.OPS || {});
  assert.ok(list.includes('floorSet'), `OPS: ${list.join(', ')}`);
});

test("H8-AC1 F4 floorSet sets every crawler's Floor in one step (version +1, each changed crawler ver = version)", () => {
  const st = party();
  const out = apply(st, floorSet(5));
  for (const cid of [DANA, MARCUS, SAM]) {
    assert.equal(floorOf(out.state, cid), 5, `${cid} is on Floor 5`);
    assert.ok(out.changed.includes(cid), `${cid} is in result.changed`);
    assert.equal(find(out.state, cid).ver, out.state.version, `${cid}: ver = the new version`);
    assert.doesNotThrow(() => P.sanitize(clone(find(out.state, cid).rec)), `${cid} still passes DCCPlay.sanitize`);
  }
  assert.equal(out.state.version, st.version + 1, 'one step: version + 1');
  assert.equal(out.changed.length, 3, 'changed names each crawler once');
});

test('H8-AC1 floorSet changes only the Floor (and the update stamp) of each record', () => {
  const st = party();
  const out = apply(st, floorSet(5));
  for (const cid of [DANA, MARCUS, SAM]) {
    const was = clone(find(st, cid).rec);
    const now = clone(find(out.state, cid).rec);
    delete was.updated;
    delete now.updated;
    was.state.floor = 5;
    assert.deepEqual(now, was, `${cid}: nothing but state.floor changed`);
  }
});

test('H8-AC1 F2 one roll-log entry per crawler: kind edit, field floor, was and value', () => {
  const st = party();
  const out = apply(st, floorSet(5));
  const was = { [DANA]: 1, [MARCUS]: 3, [SAM]: 7 };
  for (const cid of [DANA, MARCUS, SAM]) {
    const added = logs(out.state, cid).slice(logs(st, cid).length);
    assert.equal(added.length, 1, `${cid}: exactly one new log entry, got ${JSON.stringify(added)}`);
    const e = added[0];
    assert.equal(e.kind, 'edit', `${cid}: kind`);
    assert.equal(e.field, 'floor', `${cid}: field`);
    assert.equal(e.was, was[cid], `${cid}: was`);
    assert.equal(e.value, 5, `${cid}: value`);
    assert.equal(e.cid, cid, `${cid}: the entry names its crawler`);
    assert.equal(e.by, GM.label, `${cid}: by is the actor's label`);
    assert.ok(e.id, `${cid}: the entry has an id`);
    assert.ok(
      out.log.some((x) => x.id === e.id),
      `${cid}: the entry is in the result's log (sent in the event)`,
    );
  }
  const floorEntries = out.log.filter((x) => x.kind === 'edit' && x.field === 'floor');
  assert.equal(floorEntries.length, 3, 'the result log holds one floor entry per crawler');
});

test('H8-AC1 F3 one undo step per crawler; undoing it puts that crawler back exactly', () => {
  const st = party();
  const out = apply(st, floorSet(5));
  for (const cid of [DANA, MARCUS, SAM])
    assert.equal(undos(out.state, cid).length, undos(st, cid).length + 1, `${cid}: exactly one new undo step`);
  const back = apply(out.state, cop(out.state, 'undo', DANA));
  assert.deepEqual(find(back.state, DANA).rec, find(st, DANA).rec, 'undo on Dana restores her record exactly');
  assert.equal(floorOf(back.state, DANA), 1);
});

test('H8-AC1 F6 floorSet rolls no dice', () => {
  apply(party(), floorSet(2), { rng: noDice });
});

test('H8-AC1 the range is the per-crawler edit range: 1 and 99 are allowed', () => {
  assert.equal(floorOf(apply(party([2, 3, 7]), floorSet(1)).state, MARCUS), 1);
  assert.equal(floorOf(apply(party(), floorSet(99)).state, SAM), 99);
  // the per-crawler edit accepts the same bounds
  const st = party([2, 3, 7]);
  assert.equal(floorOf(apply(st, cop(st, 'edit', DANA, { field: 'floor', value: 99 })).state, DANA), 99);
  assert.equal(floorOf(apply(st, cop(st, 'edit', DANA, { field: 'floor', value: 1 })).state, DANA), 1);
});

test('H8-AC1 F7 a floor that is not a whole number 1..99 is refused invalid, and nothing changes', () => {
  const st = party();
  for (const bad of [0, -1, 100, 1000, 2.5, '5', '', null, true, false, NaN, Infinity, [5], { n: 5 }])
    refuse(st, floorSet(bad), 'invalid');
  const { floor, ...none } = floorSet(5);
  assert.equal(floor, 5);
  refuse(st, none, 'invalid');
});

test('H8-AC1 floorSet works the same for claimed and unclaimed crawlers', () => {
  const st = party();
  st.crawlers[0] = { ...st.crawlers[0], owner: 'seat-p1' };
  const out = apply(st, floorSet(4));
  for (const cid of [DANA, MARCUS, SAM]) assert.equal(floorOf(out.state, cid), 4);
  assert.equal(find(out.state, DANA).owner, 'seat-p1', 'the owner is kept');
});

test('H8-AC1 floorSet applied twice: each step logs was = the floor the previous step set', () => {
  let st = party();
  st = apply(st, floorSet(4)).state;
  const out = apply(st, floorSet(6));
  for (const cid of [DANA, MARCUS, SAM]) {
    const e = logs(out.state, cid).at(-1);
    assert.equal(e.was, 4, `${cid}: was 4`);
    assert.equal(e.value, 6, `${cid}: value 6`);
  }
});

// ================================================================ the schema (H8-AC1, H7-AC3)
const schemaMod = await load(workerModule('schema.js'), import.meta.url);
const sfn = (name) => need(schemaMod, name, 'src/worker/schema.js');
const parseOp = (o) => sfn('parseOp')(o);
const parseMsg = (t) => sfn('parseClientMessage')(t);
function ok(out, what) {
  assert.ok(out && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, true, `${what}: should be accepted, got ${JSON.stringify(out).slice(0, 200)}`);
}
function bad(out, what) {
  assert.ok(out && typeof out.ok === 'boolean', `${what}: returns { ok }`);
  assert.equal(out.ok, false, `${what}: should be refused`);
  assert.equal(out.code, 'invalid', `${what}: code`);
}

test('H8-AC1 schema: parseOp accepts floorSet { floor } for 1, 2, 50 and 99; also inside a frame', () => {
  for (const f of [1, 2, 50, 99]) ok(parseOp(floorSet(f)), `floor ${f}`);
  const v = parseOp(floorSet(7)).value;
  assert.equal(v.type, 'floorSet');
  assert.equal(v.floor, 7);
  ok(parseMsg(JSON.stringify(opFrame(floorSet(3)))), 'floorSet frame');
});

test('H8-AC1 H7-AC3 F1 F7 schema: floorSet is strict (range, type, unknown keys, cid and base refused)', () => {
  const { floor, ...noFloor } = floorSet(5);
  assert.equal(floor, 5);
  const { opId, ...noOpId } = floorSet(5);
  assert.ok(opId);
  const cases = [
    [noFloor, 'no floor'],
    [noOpId, 'no opId'],
    [floorSet(0), 'floor 0'],
    [floorSet(100), 'floor 100'],
    [floorSet(-3), 'negative floor'],
    [floorSet(2.5), 'floor 2.5'],
    [floorSet('5'), 'floor as a string'],
    [floorSet(null), 'floor null'],
    [floorSet(true), 'floor true'],
    [floorSet([5]), 'floor an array'],
    [floorSet(5, { cid: 'c1' }), 'with cid'],
    [floorSet(5, { base: 3 }), 'with base'],
    [floorSet(5, { cids: ['c1'] }), 'with cids'],
    [floorSet(5, { role: 'gm' }), 'unknown key role'],
    [floorSet(5, { extra: 1 }), 'unknown key extra'],
  ];
  for (const [o, what] of cases) bad(parseOp(o), what);
  bad(parseMsg(JSON.stringify(opFrame(floorSet(100)))), 'frame with floor 100');
  bad(parseMsg('{"type":"op","op":{"opId":"floor-000001-t","type":"floorSet","floor":1e400}}'), 'floor Infinity');
});

// ================================================================ authorize (H8-AC1; 100% branches gate)
const authzMod = await load(workerModule('party/authz.js'), import.meta.url);
const authorize = (a, o, v) => need(authzMod, 'authorize', 'src/worker/party/authz.js')(a, o, v);
// c1 is seat s1's, c2 seat s2's, c3 unclaimed; s9 is a player with no crawler.
const VIEW = view([
  { id: 'c1', owner: 's1', name: 'Dana (sample)' },
  { id: 'c2', owner: 's2', name: 'Marcus (sample)' },
  { id: 'c3', owner: '' },
]);
const AG = { role: ROLE.gm, seat: 'sg', label: 'GM' };
const P1 = { role: ROLE.player, seat: 's1', label: 'Dana (sample)' };
const P2 = { role: ROLE.player, seat: 's2', label: 'Marcus (sample)' };
const P9 = { role: ROLE.player, seat: 's9', label: 'player' };
// On the table a seat is the member's email (H2)
const TABLE_VIEW = view([
  { id: 'c1', owner: 'p1@example.test' },
  { id: 'c2', owner: '' },
]);
const TP1 = { role: ROLE.player, seat: 'p1@example.test', label: 'p1@example.test' };

function decide(actor, op, v = VIEW) {
  const before = structuredClone([actor, op, v]);
  const out = authorize(actor, op, v);
  assert.ok(out && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  assert.deepEqual([actor, op, v], before, 'authorize changes nothing');
  return out;
}

test('H8-AC1 authorize: the GM may floorSet', () => {
  for (const f of [1, 5, 99]) assert.deepEqual(decide(AG, floorSet(f)), { ok: true }, `GM floorSet ${f}`);
  assert.deepEqual(decide(AG, floorSet(3), view([])), { ok: true }, 'GM floorSet on a party with no crawler yet');
});

test('H8-AC1 authorize: every player is refused floorSet (forbidden), whatever they own', () => {
  for (const actor of [P1, P2, P9])
    assert.deepEqual(decide(actor, floorSet(2)), { ok: false, code: 'forbidden' }, `${actor.seat} floorSet`);
  assert.deepEqual(decide(TP1, floorSet(2), TABLE_VIEW), { ok: false, code: 'forbidden' }, 'table member floorSet');
  const blank = { role: ROLE.player, seat: '', label: 'x' };
  assert.deepEqual(decide(blank, floorSet(2)), { ok: false, code: 'forbidden' }, 'empty seat');
});

test('H8-AC1 authorize: role comes from the actor, never from the op; an unknown role is refused', () => {
  for (const extra of [{ role: ROLE.gm }, { seat: 'sg' }, { actor: AG }])
    assert.equal(decide(P1, floorSet(2, extra)).ok, false, `player floorSet with ${Object.keys(extra)}`);
  for (const role of ['admin', 'GM', 'g', 'p', '', undefined, null, 1])
    assert.deepEqual(
      decide({ role, seat: 's1', label: 'x' }, floorSet(2)),
      { ok: false, code: 'forbidden' },
      `role ${role}`,
    );
});

// ================================================================ the board panel `floor` (H8-AC2)
function sandbox(extra = {}) {
  const store = new Map();
  const g = {
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    addEventListener() {},
    removeEventListener() {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    document: { readyState: 'loading', addEventListener() {}, removeEventListener() {} },
    location: { pathname: '/b/' + '0'.repeat(64), origin: 'https://dcc.joedalton.us' },
    module: { exports: {} },
    ...extra,
  };
  g.window = g;
  g.self = g;
  return vm.createContext(g);
}
const run = (c, rel) => vm.runInContext(read(rel), c, { filename: rel });
const panelId = (entry) =>
  String(entry)
    .replace(/^panels\//, '')
    .replace(/\.js$/, '');

test('H8-AC2 src/board/panels.json lists the floor panel once, and src/board/panels/floor.js exists', () => {
  const list = JSON.parse(read('src/board/panels.json')).map(panelId);
  assert.equal(list.filter((x) => x === 'floor').length, 1, `panels.json: ${list.join(', ')}`);
  assert.ok(existsSync(path.join(ROOT, 'src/board/panels/floor.js')), 'src/board/panels/floor.js');
});

test('H8-AC2 F8 panels/floor.js registers one GM panel `floor` on both apps, with a title and a mount', () => {
  const c = sandbox();
  run(c, 'src/board/board.js');
  const B = vm.runInContext('typeof DCCBoard !== "undefined" ? DCCBoard : window.DCCBoard', c);
  const before = Array.from(B.panels(), (p) => p.id);
  run(c, 'src/board/panels/floor.js');
  const added = Array.from(B.panels(), (p) => p.id).filter((i) => !before.includes(i));
  assert.deepEqual(added, ['floor'], 'floor.js registers exactly the panel floor');
  const p = Array.from(B.panels()).find((x) => x.id === 'floor');
  assert.deepEqual([...p.roles], ['gm'], 'GM only');
  assert.deepEqual([...p.apps].sort(), ['demo', 'table'], 'both apps');
  assert.equal(typeof p.title, 'string');
  assert.ok(p.title.trim().length > 0 && p.title.length <= 60, `title "${p.title}"`);
  assert.ok(Number.isFinite(p.order), 'order is a number');
  assert.equal(typeof p.mount, 'function');
});

test('H8-AC2 the floor panel loads with the other panel files in panels.json order without a clash', () => {
  const c = sandbox({ DCCPanels: { feed: { mount() {} }, popularity: { mount() {} } } });
  run(c, 'src/board/board.js');
  const files = JSON.parse(read('src/board/panels.json')).map((e) => `src/board/panels/${panelId(e)}.js`);
  for (const f of files) run(c, f);
  const B = vm.runInContext('typeof DCCBoard !== "undefined" ? DCCBoard : window.DCCBoard', c);
  const ids = Array.from(B.panels(), (p) => p.id);
  for (const id of ['roster', 'members', 'floor']) assert.ok(ids.includes(id), `${id} registered: ${ids}`);
  assert.equal(new Set(ids).size, ids.length, 'no id registered twice');
});

test('H8-AC3 the per-crawler Floor edit stays: edit { field: floor } still applies to one crawler only', () => {
  const st = party();
  const out = apply(st, cop(st, 'edit', MARCUS, { field: 'floor', value: 4 }));
  assert.equal(floorOf(out.state, MARCUS), 4);
  assert.equal(floorOf(out.state, DANA), 1, 'Dana unchanged');
  assert.equal(floorOf(out.state, SAM), 7, 'Sam unchanged');
  assert.deepEqual(out.changed, [MARCUS]);
});
