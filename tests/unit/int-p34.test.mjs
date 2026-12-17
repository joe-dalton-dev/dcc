// Integrator, Phase 3 + 4 (second test writer): the checks that come from putting Phase 3 (the table, the DM board)
// and Phase 4 (4a's panels and ops, 4c's kit ops) together. No browser; the board side in a browser is
// tests/e2e/board/test_board.py (section t_p4, INT-2).
//   INT-1 Phase 4 ops respect the table's assignment rules (authz): on the table a crawler's owner is the email it is
//         assigned to, so a player may send a Phase 4 crawler op only on the crawler assigned to them; others'
//         crawlers are read-only. popAward, popLoss, lootRoll and levelUp stay the GM's alone. A player may still
//         import one crawler of their own (H2-AC6), which main's authz had made GM-only.
//   INT-2 The DM board mounts 4a's panels: src/board/panels.json lists `feed` and `pop` (Popularity), each a thin adapter
//         in src/board/panels/<id>.js (`feed` and `pop`: a panel id is kept in the board's UI-only layout key, which
//         must hold no game field name such as `popularity`, H4-AC3) registering a GM panel on both apps, mounting window.DCCPanels.<id> with the
//         board's ctx unchanged; the board page loads /tracker/panels.js before the panel files.
//   INT-3 The table's tracker carries <meta name="dcc-library" content="api"> (4c's request): node build.mjs writes
//         dist/site/tracker/table.html, the demo's tracker/index.html plus that one line; only the table serves it
//         (at /tracker/ and /p/<id>); the demo answers 404 for it and its own tracker is unchanged.
// Every test name starts with INT-<n>. Run: node --test tests/unit/int-p34.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, buildTemp } from '../support/build-temp.mjs';
import { SITE_FILES, assertE1, ctx, fileBody, load, need } from '../support/worker-fixtures.mjs';

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// ================================================================ INT-1 authz on the table
const authzMod = await load('../../src/worker/party/authz.js', import.meta.url);
const authorize = (actor, op, v) => need(authzMod, 'authorize', 'src/worker/party/authz.js')(actor, op, v);

const A = 'player-a@example.test';
const B = 'player-b@example.test';
const C = 'player-c@example.test'; // a member with no crawler
const GM = 'gm@example.test';
const tableView = () => ({
  crawlers: [
    { rec: { id: 'c1' }, ver: 3, owner: A },
    { rec: { id: 'c2' }, ver: 4, owner: B },
    { rec: { id: 'c3' }, ver: 5, owner: '' },
  ],
  app: 'table',
  members: new Set([GM, A, B, C]),
});
const gm = { role: 'gm', seat: GM };
const pa = { role: 'player', seat: A };
const pc = { role: 'player', seat: C };

// Phase 4 crawler ops a player may send on their own crawler (4a: debuffs, Clean Up; 4c K1: gear and advancement)
const OWNER_OPS = [
  'effectAdd',
  'effectRemove',
  'cleanUp',
  'itemAdd',
  'itemEdit',
  'itemRemove',
  'itemGive',
  'equip',
  'stow',
  'hotSpell',
  'itemUse',
  'wealth',
  'advance',
];
const GM_ONLY = ['popAward', 'popLoss', 'lootRoll'];
const op = (type, cid, extra = {}) => ({ opId: `o-${type}-${cid}`, type, cid, base: 0, ...extra });

for (const type of OWNER_OPS) {
  test(`INT-1 ${type} on the table: the GM on any crawler; a player only on the crawler assigned to them`, () => {
    const v = tableView();
    for (const cid of ['c1', 'c2', 'c3']) assert.deepEqual(authorize(gm, op(type, cid), v), { ok: true }, `GM ${cid}`);
    assert.deepEqual(authorize(pa, op(type, 'c1'), v), { ok: true }, 'player on their assigned crawler');
    assert.deepEqual(authorize(pa, op(type, 'c2'), v), { ok: false, code: 'forbidden' }, "another player's crawler");
    assert.deepEqual(authorize(pa, op(type, 'c3'), v), { ok: false, code: 'forbidden' }, 'an unassigned crawler');
    assert.deepEqual(authorize(pc, op(type, 'c1'), v), { ok: false, code: 'forbidden' }, 'a member with none');
  });
}

for (const type of GM_ONLY) {
  test(`INT-1 ${type} on the table is the GM's alone, even on a player's assigned crawler`, () => {
    const v = tableView();
    assert.deepEqual(authorize(gm, op(type, 'c1'), v), { ok: true });
    assert.deepEqual(authorize(pa, op(type, 'c1'), v), { ok: false, code: 'forbidden' });
  });
}

test("INT-1 levelUp on the table is the GM's alone, even naming only the player's own crawler", () => {
  const v = tableView();
  const lvl = { opId: 'o-lvl', type: 'levelUp', cids: ['c1'], reason: 'hours' };
  assert.deepEqual(authorize(gm, lvl, v), { ok: true });
  assert.deepEqual(authorize(pa, lvl, v), { ok: false, code: 'forbidden' });
});

test('INT-1 itemGive is checked on the giving crawler: from an assigned crawler to another is allowed, never the reverse', () => {
  const v = tableView();
  assert.deepEqual(authorize(pa, op('itemGive', 'c1', { itemId: 'k1', to: 'c2' }), v), { ok: true });
  assert.deepEqual(authorize(pa, op('itemGive', 'c2', { itemId: 'k1', to: 'c1' }), v), {
    ok: false,
    code: 'forbidden',
  });
});

test('INT-1 after an unassign (owner cleared) the player can no longer act on that crawler', () => {
  const v = tableView();
  v.crawlers[0] = { ...v.crawlers[0], owner: '' };
  for (const type of OWNER_OPS) assert.equal(authorize(pa, op(type, 'c1'), v).ok, false, type);
});

test("INT-1 a player still imports one crawler of their own (H2-AC6); import with replace stays the GM's", () => {
  const v = tableView();
  assert.deepEqual(authorize(pc, { opId: 'i1', type: 'import', codes: ['x'] }, v), { ok: true });
  assert.deepEqual(authorize(pa, { opId: 'i2', type: 'import', codes: ['x'] }, v), { ok: false, code: 'forbidden' });
  assert.deepEqual(authorize(pc, { opId: 'i3', type: 'import', codes: ['x'], replace: 'c3' }, v), {
    ok: false,
    code: 'forbidden',
  });
  assert.deepEqual(authorize(gm, { opId: 'i4', type: 'import', codes: ['x'], replace: 'c3' }, v), { ok: true });
});

// ================================================================ INT-2 the board's Phase 4 panels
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
function boardWith(files, extra) {
  const c = sandbox(extra);
  run(c, 'src/board/board.js');
  for (const f of files) run(c, f);
  return { c, B: vm.runInContext('DCCBoard', c) };
}

// Changed for SPEC H8-AC2 (not a weakening): the board gains the built-in panel `floor`, whose place in the list the
// spec leaves open, so it is taken out before comparing; the four Phase 3 + 4 panels keep their order.
// Final wave (integrator): combat and kit are added too; their place is pinned in int-final.test.mjs (INT-4).
// ZA4-AC1 adds `level` after kit, pinned there as well; taken out here like the others.
test('INT-2 panels.json lists roster, members, feed and pop, in that order (plus H8 floor, combat, kit, level and GC clock)', () => {
  const list = JSON.parse(read('src/board/panels.json')).filter(
    (x) => !['floor', 'combat', 'kit', 'level', 'clock'].includes(x),
  );
  assert.deepEqual(list, ['roster', 'members', 'feed', 'pop']);
});

test('INT-2 feed and pop register GM panels on both apps, after roster and members', () => {
  const { B } = boardWith(
    ['roster', 'members', 'feed', 'pop'].map((id) => `src/board/panels/${id}.js`),
    {},
  );
  const defs = Object.fromEntries(Array.from(B.panels(), (p) => [p.id, p]));
  for (const id of ['feed', 'pop']) {
    assert.ok(defs[id], `${id} is registered`);
    assert.deepEqual([...defs[id].roles], ['gm'], `${id} roles`);
    assert.deepEqual([...defs[id].apps].sort(), ['demo', 'table'], `${id} apps`);
    assert.ok(defs[id].title.length > 0 && defs[id].title.length <= 60, `${id} title`);
  }
  assert.equal(defs.feed.title, 'Party rolls');
  assert.equal(defs.pop.title, 'Popularity ranks');
  assert.ok(
    defs.roster.order < defs.feed.order && defs.members.order < defs.feed.order,
    'feed after the Phase 3 panels',
  );
  assert.ok(defs.feed.order < defs.pop.order, 'popularity after feed');
});

test('INT-2 the feed adapter mounts DCCPanels.feed with the board ctx unchanged and returns its unmount', () => {
  const seen = [];
  const unmount = () => seen.push('unmount');
  const DCCPanels = {
    feed: {
      mount(container, ctx) {
        seen.push([container, ctx]);
        return unmount;
      },
    },
  };
  const { B } = boardWith(['src/board/panels/feed.js'], { DCCPanels });
  const def = Array.from(B.panels()).find((p) => p.id === 'feed');
  const box = {};
  const bctx = Object.freeze({ role: 'gm', getState: () => null, subscribe: () => () => {}, send() {}, dom: {} });
  const un = def.mount(box, bctx);
  assert.equal(seen[0][0], box);
  assert.equal(seen[0][1], bctx, 'the ctx is passed through, not wrapped');
  assert.equal(un, unmount);
});

for (const [id, global] of [
  ['feed', 'feed'],
  ['pop', 'popularity'],
]) {
  test(`INT-2 the ${id} adapter throws when window.DCCPanels.${global} is not loaded (the board shows panel-error)`, () => {
    const { B } = boardWith([`src/board/panels/${id}.js`], {});
    const def = Array.from(B.panels()).find((p) => p.id === id);
    assert.throws(() => def.mount({}, {}), /DCCPanels/);
  });
}

test('INT-2 the board page loads /tracker/panels.js after the rules and DCCDom and before the panel marker', () => {
  const html = read('src/board/index.html');
  const at = (s) => html.indexOf(s);
  assert.ok(at('<script src="/tracker/panels.js"></script>') > 0, 'the board loads /tracker/panels.js');
  assert.ok(at('/js/dcc-rules.js') < at('/tracker/panels.js'), 'after dcc-rules.js (DCCEffects, DCCPlay)');
  assert.ok(at('/js/dom.js') < at('/tracker/panels.js'), 'after dom.js');
  assert.ok(at('/tracker/panels.js') < at('<!-- dcc:panels -->'), 'before the panel files');
});

// ================================================================ INT-3 the table's tracker page (build)
const META = '<meta name="dcc-library" content="api">';

test('INT-3 node build.mjs writes dist/site/tracker/table.html: the tracker page plus the dcc-library meta, once', () => {
  const b = buildTemp();
  assert.equal(b.status, 0, b.output);
  const demo = readFileSync(path.join(b.dist, 'site/tracker/index.html'), 'utf8');
  const tablePath = path.join(b.dist, 'site/tracker/table.html');
  assert.ok(existsSync(tablePath), 'dist/site/tracker/table.html is missing');
  const table = readFileSync(tablePath, 'utf8');
  assert.equal(table.split(META).length, 2, 'the meta appears exactly once');
  assert.equal(table.replace(META + '\n', ''), demo, 'otherwise byte for byte the demo tracker');
  assert.ok(table.indexOf(META) < table.indexOf('</head>'), 'the meta is in <head>');
});

test("INT-3 the demo's tracker page (src and dist) has no dcc-library meta", () => {
  const b = buildTemp();
  assert.equal(b.status, 0, b.output);
  assert.doesNotMatch(read('src/tracker/index.html'), /dcc-library/);
  assert.doesNotMatch(readFileSync(path.join(b.dist, 'site/tracker/index.html'), 'utf8'), /dcc-library/);
});

// ================================================================ INT-3 the demo never serves it
const indexMod = await load('../../src/worker/index.js', import.meta.url);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);

function demoAssets() {
  const files = new Set([...SITE_FILES, '/tracker/table.html']);
  const base = { 'Cache-Control': 'public, max-age=3600', ETag: '"v1"' };
  const calls = [];
  return {
    calls,
    async fetch(input, init) {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const pathname = new URL(req.url).pathname;
      calls.push(pathname);
      let file = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
      if (!files.has(file) && files.has(`${file}.html`)) file = `${file}.html`;
      if (!files.has(file)) return new Response('Not found', { status: 404, headers: base });
      return new Response(req.method === 'HEAD' ? null : fileBody(file), {
        status: 200,
        headers: { ...base, 'Content-Type': 'text/html; charset=utf-8' },
      });
    },
  };
}
const demoEnv = () => ({
  SITE: 'demo',
  APP: 'demo',
  ORIGIN: 'https://dcc.joedalton.us',
  SESSION_KEY: Buffer.alloc(32, 7).toString('base64url'),
  ASSETS: demoAssets(),
});

for (const p of ['/tracker/table', '/tracker/table.html']) {
  test(`INT-3 the demo answers 404 for ${p} (the table's tracker), even though the file is in the assets`, async () => {
    const env = demoEnv();
    const res = await createHandler({ now: () => Date.UTC(2031, 0, 1, 12) })(
      new Request(`https://dcc.joedalton.us${p}`),
      env,
      ctx(),
    );
    assert.equal(res.status, 404);
    assertE1(res, 'demo', p);
  });
}

for (const p of ['/tracker/', `/p/${'a'.repeat(64)}`]) {
  test(`INT-3 the demo's ${p.replace(/a{64}/, '<id>')} is still the demo tracker (tracker/index.html)`, async () => {
    const env = demoEnv();
    const res = await createHandler({ now: () => Date.UTC(2031, 0, 1, 12) })(
      new Request(`https://dcc.joedalton.us${p}`),
      env,
      ctx(),
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), fileBody('/tracker/index.html'));
  });
}
