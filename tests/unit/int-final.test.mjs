// Integrator, final wave (Phase 3 H5 + H8 with Phase 4b and 4c K2): the checks that come from putting them together.
// No browser; the board side in a browser is tests/e2e/board/test_board.py (section t_final, INT-4) and
// tests/e2e/board-table/test_board_table.py (t_final).
//   INT-4 The DM board mounts the combat board (DCCCombatBoard, spec M3) and the GM loot panel (DCCKitPanel, spec K2)
//         through the registry: src/board/panels/combat.js and kit.js are thin adapters, GM-only, on both apps. They
//         pass the board's ctx on with `library` added: DCCBoard.library(), the API store on /api/library on the
//         table and this device's store on the demo. The combat adapter gives no openEvade and preselect null. The
//         board page loads /library/stores.js, /combat/board.js, /combat/board.css and /kit/panel.js.
//   INT-5 H8 lead decisions: floorSet's log entry names the new value `value`; a crawler already on the target
//         Floor gets no log entry and no undo step (and keeps its ver); undo stays per crawler.
// Every test name starts with INT-<n>. Run: node --test tests/unit/int-final.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// ================================================================ INT-4 the board's combat and kit panels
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
    fetch() {
      return Promise.reject(new Error('no network in unit tests'));
    },
    // The board shell writes its grid with DCCDom.html; a minimal stand-in (no panels are added in these tests)
    DCCDom: {
      html(el) {
        // ZF1-AC1: the shell is the tile row (its last button is Arrange), then the grid
        el.firstElementChild = { addEventListener() {}, insertBefore() {}, firstElementChild: {} };
        el.lastElementChild = { addEventListener() {}, insertBefore() {} };
      },
    },
    module: { exports: {} },
    ...extra,
  };
  g.window = g;
  g.self = g;
  return vm.createContext(g);
}
const run = (c, rel) => vm.runInContext(read(rel), c, { filename: rel });
function boardWith(files, extra) {
  const c = sandbox(extra);
  run(c, 'src/board/board.js');
  for (const f of files) run(c, f);
  return { c, B: vm.runInContext('DCCBoard', c) };
}
const fakeStore = () => ({ state: () => null, subscribe() {} });
const defOf = (B, id) => Array.from(B.panels()).find((p) => p.id === id);
/** A stand-in DCCLibraryStores recording how each store was made. */
function fakeStores() {
  const made = [];
  return {
    made,
    apiStore(fetchFn, base) {
      const s = { kind: 'api', fetchFn, base };
      made.push(s);
      return s;
    },
    localStore(storage) {
      const s = { kind: 'local', storage };
      made.push(s);
      return s;
    },
  };
}

// ZA4-AC1: the new board panel `level` is listed after kit
test('INT-4 ZA4-AC1 GC panels.json lists roster, members, feed, pop, floor, combat, kit, level and clock, in that order', () => {
  assert.deepEqual(JSON.parse(read('src/board/panels.json')), [
    'roster',
    'members',
    'feed',
    'pop',
    'floor',
    'combat',
    'kit',
    'level',
    'clock',
  ]);
});

test('INT-4 combat and kit register GM panels on both apps with their own titles', () => {
  const { B } = boardWith(['src/board/panels/combat.js', 'src/board/panels/kit.js']);
  for (const [id, title] of [
    ['combat', 'Combat'],
    ['kit', 'Give loot'],
  ]) {
    const d = defOf(B, id);
    assert.ok(d, `${id} is registered`);
    assert.deepEqual([...d.roles], ['gm'], `${id} is the GM's alone`);
    assert.deepEqual([...d.apps].sort(), ['demo', 'table'], `${id} is on both apps`);
    assert.equal(d.title, title);
  }
  // The kit panel's own region is labelled "Loot": the board title differs, so no two landmarks share a name (axe)
  assert.notEqual(defOf(B, 'kit').title, 'Loot');
});

for (const [id, global, file] of [
  ['combat', 'DCCCombatBoard', 'src/board/panels/combat.js'],
  ['kit', 'DCCKitPanel', 'src/board/panels/kit.js'],
]) {
  test(`INT-4 the ${id} adapter throws when window.${global} is not loaded (the board shows panel-error)`, () => {
    const { B } = boardWith([file]);
    assert.throws(() => defOf(B, id).mount({}, {}), new RegExp(global));
  });
}

function mountWith(id, file, global, app) {
  const seen = [];
  const un = () => seen.push('unmount');
  const stores = fakeStores();
  const { B } = boardWith([file], {
    DCCLibraryStores: stores,
    [global]: {
      mount(container, ctx) {
        seen.push([container, ctx]);
        return un;
      },
    },
  });
  // A running board for DCCBoard.library(); as a player, so the GM panel is not added to the (absent) DOM here: the
  // adapter's mount is called directly below with a GM ctx
  const run = B.start({}, fakeStore(), { role: 'player', app, partyId: 'p'.repeat(64) });
  const bctx = Object.freeze({
    role: 'gm',
    getState: () => ({ fight: null }),
    subscribe: () => () => {},
    send: () => Promise.resolve({}),
    dom: { html() {} },
  });
  const box = {};
  const got = defOf(B, id).mount(box, bctx);
  run.stop();
  assert.equal(B.library(), null);
  return { seen, un, got, box, bctx, stores };
}

for (const app of ['demo', 'table']) {
  test(`INT-4 ${app}: the combat adapter mounts DCCCombatBoard with the board ctx, the library, no openEvade`, () => {
    const { seen, un, got, box, bctx, stores } = mountWith(
      'combat',
      'src/board/panels/combat.js',
      'DCCCombatBoard',
      app,
    );
    assert.equal(got, un, 'returns the board unmount');
    assert.equal(seen[0][0], box);
    const ctx = seen[0][1];
    for (const k of ['role', 'getState', 'subscribe', 'send', 'dom']) assert.equal(ctx[k], bctx[k], `ctx.${k}`);
    assert.equal(ctx.library, stores.made[0], 'ctx.library is DCCBoard.library()');
    assert.equal(ctx.library.kind, app === 'table' ? 'api' : 'local');
    assert.equal(ctx.openEvade, undefined, 'no openEvade: the board sends the Evade itself');
    assert.equal(ctx.preselect, null);
  });

  test(`INT-4 ${app}: the kit adapter mounts DCCKitPanel with the board ctx and the library`, () => {
    const { seen, un, got, box, bctx, stores } = mountWith('kit', 'src/board/panels/kit.js', 'DCCKitPanel', app);
    assert.equal(got, un);
    assert.equal(seen[0][0], box);
    const ctx = seen[0][1];
    for (const k of ['role', 'getState', 'subscribe', 'send', 'dom']) assert.equal(ctx[k], bctx[k], `ctx.${k}`);
    assert.equal(ctx.library, stores.made[0]);
    assert.equal(ctx.library.kind, app === 'table' ? 'api' : 'local');
  });
}

test('INT-4 DCCBoard.library(): the API store on /api/library on the table, made once per board', () => {
  const stores = fakeStores();
  const { c, B } = boardWith([], { DCCLibraryStores: stores });
  assert.equal(B.library(), null, 'no running board: null');
  const r = B.start({}, fakeStore(), { role: 'gm', app: 'table' });
  const a = B.library();
  assert.equal(a.kind, 'api');
  assert.equal(a.base, '/api/library');
  assert.equal(typeof a.fetchFn, 'function');
  assert.equal(B.library(), a, 'the same store for every panel of one board');
  r.stop();
  assert.equal(B.library(), null, 'a stopped board: null');
  B.start({}, fakeStore(), { role: 'gm', app: 'table' });
  assert.notEqual(B.library(), a, 'a new board makes its own store');
  assert.equal(stores.made.length, 2);
  assert.ok(c);
});

test("INT-4 DCCBoard.library(): this device's store (localStorage) on the demo", () => {
  const stores = fakeStores();
  const { c, B } = boardWith([], { DCCLibraryStores: stores });
  B.start({}, fakeStore(), { role: 'gm', app: 'demo' });
  const s = B.library();
  assert.equal(s.kind, 'local');
  assert.equal(s.storage, vm.runInContext('localStorage', c));
});

test('INT-4 DCCBoard.library(): a blocked localStorage gives the store null storage (it then answers storage)', () => {
  const stores = fakeStores();
  const { c, B } = boardWith([], { DCCLibraryStores: stores });
  vm.runInContext(
    "Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); }, configurable: true })",
    c,
  );
  B.start({}, fakeStore(), { role: 'gm', app: 'demo', storage: { getItem: () => null, setItem() {} } });
  assert.equal(B.library().storage, null);
});

test('INT-4 DCCBoard.library(): null when /library/stores.js is not loaded', () => {
  const { B } = boardWith([]);
  B.start({}, fakeStore(), { role: 'gm', app: 'table' });
  assert.equal(B.library(), null);
});

test('INT-4 the board page loads the library stores, the combat board and the loot panel before the panels', () => {
  const html = read('src/board/index.html');
  const at = (s) => html.indexOf(s);
  for (const s of ['/library/stores.js', '/combat/board.js', '/kit/panel.js']) {
    assert.ok(at(`<script src="${s}"></script>`) > 0, `the board loads ${s}`);
    assert.ok(at('/js/dcc-rules.js') < at(s), `${s} after dcc-rules.js (DCCCombat, DCCLibrary, DCCKit)`);
    assert.ok(at('/js/dom.js') < at(s), `${s} after dom.js`);
    assert.ok(at(s) < at('<!-- dcc:panels -->'), `${s} before the panel files`);
  }
  assert.ok(at('<link rel="stylesheet" href="/combat/board.css" />') > 0, 'the combat board styles');
  // The board needs no meta: it knows its app from /api/me (page.js); the tracker's dcc-library meta is not used here
  assert.doesNotMatch(html, /dcc-library/);
  // The strip is a player's view in the tracker, not a board panel
  assert.doesNotMatch(html, /\/combat\/strip\.js/);
});

test('INT-4 the table serves the combat and kit folders (the board and the table tracker load them)', () => {
  const src = read('src/worker/table.js');
  const m = src.match(/const FILE_PREFIXES = \[([^\]]*)\]/);
  assert.ok(m, 'FILE_PREFIXES');
  const list = m[1].match(/'[^']*'/g).map((x) => x.slice(1, -1));
  for (const p of ['/combat/', '/kit/']) assert.ok(list.includes(p), `the table serves ${p}`);
});

// ================================================================ INT-5 H8 lead decisions
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');
const A = require('../../src/rules/actions.js');
const NOW_MS = Date.UTC(2026, 11, 11, 20, 0, 0);
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const CODES = S.codes();
function party(floors) {
  const recs = floors.map((f, i) => {
    const r = P.fromCode(CODES[i], { now: NOW_MS, id: 'c' + i });
    r.state.floor = f;
    return P.sanitize(r);
  });
  return A.newState(recs, NOW_MS);
}
const find = (st, cid) => st.crawlers.find((c) => c.rec.id === cid);
const apply = (st, op) =>
  A.applyOp(st, op, {
    rng: () => {
      throw new Error('no dice');
    },
    now: () => NOW_MS,
    actor: GM,
  });

test('INT-5 floorSet: a crawler already on the target Floor gets no log entry and no undo step and keeps its ver', () => {
  const st = party([4, 2, 4]);
  const out = apply(st, { opId: 'pfloor0000001', type: 'floorSet', floor: 4 });
  for (const cid of ['c0', 'c2']) {
    assert.equal((out.state.logs[cid] || []).length, (st.logs[cid] || []).length, `${cid}: no new entry`);
    assert.equal((out.state.undo[cid] || []).length, (st.undo[cid] || []).length, `${cid}: no new undo step`);
    assert.equal(find(out.state, cid).ver, find(st, cid).ver, `${cid}: ver unchanged`);
    assert.ok(!out.changed.includes(cid), `${cid} is not in changed`);
  }
  assert.equal(find(out.state, 'c1').rec.state.floor, 4);
  assert.equal(out.state.undo.c1.length, (st.undo.c1 || []).length + 1, 'the moved crawler gets its undo step');
  assert.deepEqual(out.changed, ['c1']);
  assert.equal(out.log.length, 1, 'one entry: the crawler that moved');
});

test('INT-5 floorSet: the entry carries was and value (no `new` key)', () => {
  const st = party([1, 2, 3]);
  const out = apply(st, { opId: 'pfloor0000002', type: 'floorSet', floor: 5 });
  assert.equal(out.log.length, 3);
  for (const e of out.log) {
    assert.equal(e.value, 5);
    assert.ok(!('new' in e), 'no `new` key: nothing reads it');
  }
  assert.deepEqual(
    out.log.map((e) => e.was),
    [1, 2, 3],
  );
});

test('INT-5 floorSet: undo is per crawler (undoing one crawler leaves the others on the new Floor)', () => {
  const st = party([1, 2, 3]);
  const out = apply(st, { opId: 'pfloor0000003', type: 'floorSet', floor: 5 });
  const back = apply(out.state, { opId: 'pundo00000001', type: 'undo', cid: 'c0', base: find(out.state, 'c0').ver });
  assert.equal(find(back.state, 'c0').rec.state.floor, 1);
  assert.equal(find(back.state, 'c1').rec.state.floor, 5);
  assert.equal(find(back.state, 'c2').rec.state.floor, 5);
});
