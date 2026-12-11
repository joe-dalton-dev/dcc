// SPEC H4 (DM board shell and panel registry) checks that need no browser:
//   Interfaces: `src/board/board.js` (DCCBoard, classic script): register(panel), panels(), start(root, store, opts).
//               A panel is { id, title, roles, apps, order, mount }: id ^[a-z][a-z0-9-]{1,30}$ and unique (a duplicate
//               throws); roles ⊆ ['gm','player'] (default ['gm']); apps ⊆ ['demo','table'] (default both).
//               `src/board/panels/<id>.js`: one file per panel, each calling DCCBoard.register; `src/board/panels.json`
//               lists them in load order. Pages: `/b/<partyId>` serves `dist/site/board/index.html` on both apps.
//   H4-AC1: docs/TRACKER-UI.md "DM board" section: every testid and the window.__dccBoard hook.
//   H4-AC2: the board page is built and served at /b/<id> on the demo (page route, E1 headers).
//   H4-AC6, AC7: the built-in panels `roster` and `members` exist, are listed and are GM panels on both apps.
//   H4-AC8: markup only through DCCDom (ESLint's F1-AC3 sink rules apply to src/board/), the built page follows
//           F1-AC2 (no inline script or style, no style= / on*=, no URL to another origin).
// The browser side (mounting, the ctx contract, errors, layout, axe) is tests/e2e/board/test_board.py.
//
// Readings (test writer; the spec leaves these open):
//   H1  board.js is loaded in a fresh `vm` context per test, with `window` = the context's global, a minimal
//       `document` and `localStorage`, and `module`; DCCBoard is read from the global binding, window.DCCBoard or
//       module.exports, whichever exists. Loading it (and every panel file) touches nothing else of the page.
//   H2  panels() returns the registered panels as objects carrying the documented fields, with the defaults applied
//       (roles ['gm'], apps ['demo','table']) when the panel left them out. Arrays are compared as sets.
//   H3  register() refuses (throws) a panel whose `mount` is not a function, and refuses roles/apps that are not
//       arrays or hold an unknown value; a refused panel is not registered.
//   H4  panels.json is a JSON array of strings naming the panel files in load order; an entry may be written as
//       `<id>`, `<id>.js` or `panels/<id>.js`. Each file registers exactly one panel, whose id is the file's name.
//   H5  The board's served files live under dist/site/board/ (index.html and the scripts it loads), like the
//       builder's and tracker's. /b/<id> is served with no party lookup, as /p/<id> is (F3).
// Every test name starts with its AC id. Run: node --test tests/unit/h4-board.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { ESLint } from 'eslint';
import { buildTemp } from '../support/build-temp.mjs';
import { SITE_FILES, assertE1, ctx, fileBody, load, need } from '../support/worker-fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BOARD = 'src/board/board.js';
const PANELS_DIR = 'src/board/panels';
const PANELS_JSON = 'src/board/panels.json';
const read = (rel) => (existsSync(path.join(ROOT, rel)) ? readFileSync(path.join(ROOT, rel), 'utf8') : '');
const ID_RE = /^[a-z][a-z0-9-]{1,30}$/;
const sorted = (a) => [...a].sort();

// ================================================================ loading board.js (reading H1)
function sandbox() {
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
  };
  g.window = g;
  g.self = g;
  return vm.createContext(g);
}

function run(context, rel) {
  const text = read(rel);
  assert.ok(text, `${rel} is missing`);
  vm.runInContext(text, context, { filename: rel });
}

/** A fresh DCCBoard (and the context it lives in). */
function freshBoard() {
  const c = sandbox();
  run(c, BOARD);
  const B = vm.runInContext(
    `typeof DCCBoard !== 'undefined' ? DCCBoard : (window.DCCBoard || (module.exports && module.exports.register ? module.exports : undefined))`,
    c,
  );
  assert.ok(B && typeof B === 'object', `${BOARD} defines no DCCBoard global`);
  for (const k of ['register', 'panels', 'start']) assert.equal(typeof B[k], 'function', `DCCBoard.${k} is a function`);
  return { B, c };
}

const noop = () => () => {};
const panel = (over = {}) => ({
  id: 'probe',
  title: 'Probe',
  roles: ['gm'],
  apps: ['demo', 'table'],
  order: 10,
  mount: noop,
  ...over,
});
const ids = (B) => Array.from(B.panels(), (p) => p.id); // main-realm array (deepEqual checks prototypes)
const throwsOn = (B, p, what) => {
  assert.throws(() => B.register(p), undefined, `register() accepts ${what}`);
};

// ================================================================ Interfaces: the registry
test('H4-AC2 (Interfaces) DCCBoard is a classic script defining register, panels and start', () => {
  freshBoard();
});

test('H4-AC2 (Interfaces) a fresh board has no panels; register adds one and panels() lists it with its fields', () => {
  const { B } = freshBoard();
  assert.deepEqual(ids(B), []);
  const mount = () => () => {};
  B.register(panel({ id: 'alpha', title: 'Alpha', order: 3, roles: ['gm', 'player'], apps: ['table'], mount }));
  const [p] = B.panels();
  assert.equal(p.id, 'alpha');
  assert.equal(p.title, 'Alpha');
  assert.equal(p.order, 3);
  assert.equal(p.mount, mount);
  assert.deepEqual(sorted(p.roles), ['gm', 'player']);
  assert.deepEqual(sorted(p.apps), ['table']);
});

test('H4-AC2 (Interfaces) roles default to [gm] and apps to both apps (reading H2)', () => {
  const { B } = freshBoard();
  B.register({ id: 'bare', title: 'Bare', order: 1, mount: noop });
  const [p] = B.panels();
  assert.deepEqual(sorted(p.roles), ['gm']);
  assert.deepEqual(sorted(p.apps), ['demo', 'table']);
});

for (const id of ['ab', 'a-', 'a1', 'roster', 'members', 'a-b-c-9', 'a' + 'b'.repeat(30)]) {
  test(`H4-AC2 (Interfaces) the id ${JSON.stringify(id)} is accepted`, () => {
    assert.ok(ID_RE.test(id));
    const { B } = freshBoard();
    B.register(panel({ id }));
    assert.deepEqual(ids(B), [id]);
  });
}

for (const id of [
  'a',
  '',
  'A1',
  'Ab',
  '1a',
  '-a',
  'a_b',
  'a b',
  'a.b',
  'ab/',
  'é1',
  'a' + 'b'.repeat(31),
  12,
  null,
  undefined,
]) {
  test(`H4-AC2 (Interfaces) the id ${JSON.stringify(id) ?? 'undefined'} is refused and nothing is registered`, () => {
    const { B } = freshBoard();
    throwsOn(B, panel({ id }), `id ${String(id)}`);
    assert.deepEqual(ids(B), []);
  });
}

test('H4-AC2 (Interfaces) a duplicate id throws and the first panel stays', () => {
  const { B } = freshBoard();
  B.register(panel({ id: 'twin', title: 'First' }));
  throwsOn(B, panel({ id: 'twin', title: 'Second' }), 'a duplicate id');
  assert.deepEqual(ids(B), ['twin']);
  assert.equal(B.panels()[0].title, 'First');
});

for (const roles of [['admin'], ['gm', 'owner'], ['GM'], 'gm', [1]]) {
  test(`H4-AC2 (Interfaces) roles ${JSON.stringify(roles)} are refused (reading H3)`, () => {
    const { B } = freshBoard();
    throwsOn(B, panel({ roles }), `roles ${JSON.stringify(roles)}`);
    assert.deepEqual(ids(B), []);
  });
}

for (const apps of [['staging'], ['demo', 'holding'], ['Table'], 'demo']) {
  test(`H4-AC2 (Interfaces) apps ${JSON.stringify(apps)} are refused (reading H3)`, () => {
    const { B } = freshBoard();
    throwsOn(B, panel({ apps }), `apps ${JSON.stringify(apps)}`);
    assert.deepEqual(ids(B), []);
  });
}

for (const [roles, apps] of [
  [['gm'], ['demo']],
  [['player'], ['table']],
  [
    ['gm', 'player'],
    ['demo', 'table'],
  ],
]) {
  test(`H4-AC2 (Interfaces) roles ${JSON.stringify(roles)} with apps ${JSON.stringify(apps)} are accepted`, () => {
    const { B } = freshBoard();
    B.register(panel({ roles, apps }));
    assert.deepEqual(sorted(B.panels()[0].roles), sorted(roles));
    assert.deepEqual(sorted(B.panels()[0].apps), sorted(apps));
  });
}

for (const mount of [undefined, null, 'mount', {}]) {
  test(`H4-AC4 (Interfaces) a panel whose mount is ${JSON.stringify(mount) ?? 'undefined'} is refused (reading H3)`, () => {
    const { B } = freshBoard();
    throwsOn(B, panel({ mount }), 'a panel without a mount function');
    assert.deepEqual(ids(B), []);
  });
}

test('H4-AC2 (Interfaces) registering does not call mount (panels mount only when the board starts)', () => {
  const { B } = freshBoard();
  let called = 0;
  B.register(
    panel({
      mount: () => {
        called++;
        return () => {};
      },
    }),
  );
  assert.equal(called, 0);
});

test('H4-AC2 (Interfaces) several panels register side by side, each id once', () => {
  const { B } = freshBoard();
  for (const [i, id] of ['one-a', 'two-b', 'three-c'].entries()) B.register(panel({ id, order: 30 - i }));
  assert.deepEqual(sorted(ids(B)), ['one-a', 'three-c', 'two-b']);
});

// ================================================================ panels.json and the panel files (reading H4)
function panelList() {
  const text = read(PANELS_JSON);
  assert.ok(text, `${PANELS_JSON} is missing`);
  const list = JSON.parse(text);
  assert.ok(Array.isArray(list), `${PANELS_JSON} is a JSON array`);
  return list.map((e) => {
    assert.equal(typeof e, 'string', `${PANELS_JSON}: every entry is a string (${JSON.stringify(e)})`);
    const id = e.replace(/^panels\//, '').replace(/\.js$/, '');
    return { entry: e, id, rel: `${PANELS_DIR}/${id}.js` };
  });
}

test('H4-AC2 (Interfaces) src/board/panels.json lists every panel file in src/board/panels/ exactly once', () => {
  const list = panelList();
  const listed = list.map((x) => x.id);
  assert.equal(new Set(listed).size, listed.length, `duplicates in ${PANELS_JSON}: ${listed}`);
  const files = existsSync(path.join(ROOT, PANELS_DIR))
    ? readdirSync(path.join(ROOT, PANELS_DIR))
        .filter((f) => f.endsWith('.js'))
        .map((f) => f.slice(0, -3))
    : [];
  assert.deepEqual(sorted(listed), sorted(files), `${PANELS_JSON} and ${PANELS_DIR}/*.js differ`);
  for (const x of list) assert.ok(ID_RE.test(x.id), `${x.entry}: the file name is a panel id`);
});

test('H4-AC6 H4-AC7 the built-in panels roster and members are listed in panels.json', () => {
  const listed = panelList().map((x) => x.id);
  for (const id of ['roster', 'members']) assert.ok(listed.includes(id), `${id} is not in ${PANELS_JSON}`);
});

test('H4-AC2 (Interfaces) each panel file, loaded after board.js in panels.json order, registers one panel named after the file', () => {
  const { B, c } = freshBoard();
  for (const x of panelList()) {
    const before = ids(B);
    run(c, x.rel);
    const added = ids(B).filter((i) => !before.includes(i));
    assert.deepEqual(added, [x.id], `${x.rel} registers exactly the panel ${x.id}`);
  }
});

test('H4-AC6 H4-AC7 roster and members are GM panels on both apps, with a title, a numeric order and a mount', () => {
  const { B, c } = freshBoard();
  for (const x of panelList()) run(c, x.rel);
  for (const id of ['roster', 'members']) {
    const p = B.panels().find((q) => q.id === id);
    assert.ok(p, `${id} is registered`);
    assert.deepEqual(sorted(p.roles), ['gm'], `${id}.roles`);
    assert.deepEqual(sorted(p.apps), ['demo', 'table'], `${id}.apps`);
    assert.equal(typeof p.title, 'string');
    assert.ok(p.title.trim().length > 0, `${id} has a title`);
    assert.ok(Number.isFinite(p.order), `${id}.order is a number`);
    assert.equal(typeof p.mount, 'function');
  }
});

test('H4-AC2 a panel file registering an id that is already taken throws (no silent replacement)', () => {
  const { B, c } = freshBoard();
  const [first] = panelList();
  run(c, first.rel);
  assert.throws(() => run(c, first.rel), undefined, `loading ${first.rel} twice must throw`);
  assert.equal(ids(B).filter((i) => i === first.id).length, 1);
});

// ================================================================ AC1 the screen contract in docs/TRACKER-UI.md
const BOARD_TESTIDS = [
  'board',
  'board-grid',
  'board-panel',
  'panel-collapse',
  'panel-error',
  'board-gm-only',
  'roster-card',
  'roster-open',
  'roster-favor-up',
  'roster-favor-down',
  'roster-damage',
  'roster-heal',
  'members',
  'member-add',
  'member-remove',
  'assign',
  'invite-link',
  'invite-reset',
];

/** The "DM board" section of docs/TRACKER-UI.md: from its heading to the next heading of the same or higher level. */
function boardSection() {
  const doc = read('docs/TRACKER-UI.md');
  const m = /^(#{2,3})\s+[^\n]*DM board[^\n]*$/im.exec(doc);
  if (!m) return null;
  const rest = doc.slice(m.index + m[0].length);
  const next = new RegExp(`^#{1,${m[1].length}}\\s`, 'm').exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

test('H4-AC1 docs/TRACKER-UI.md has a "DM board" section', () => {
  assert.ok(boardSection() !== null, 'no "## DM board" heading in docs/TRACKER-UI.md');
});

for (const id of BOARD_TESTIDS) {
  test(`H4-AC1 the DM board section names the testid ${id}`, () => {
    assert.match(boardSection() || '', new RegExp('`' + id + '`'), `${id} is not listed (in backticks)`);
  });
}

test('H4-AC1 board-panel is documented with data-panel=<id>', () => {
  const line = (boardSection() || '').split('\n').find((l) => l.includes('`board-panel`')) || '';
  assert.match(line, /data-panel/, line);
});

test('H4-AC1 roster-card is marked (many)', () => {
  const line = (boardSection() || '').split('\n').find((l) => l.includes('`roster-card`')) || '';
  assert.match(line, /many/i, line);
});

test('H4-AC1 the DM board section names the hook window.__dccBoard with panels(), mounted() and subscribers()', () => {
  const s = boardSection() || '';
  assert.match(s, /window\.__dccBoard/);
  for (const f of ['panels()', 'mounted()', 'subscribers()']) assert.ok(s.includes(f), `${f} is not named`);
});

test('H4-AC3 the DM board section names the localStorage key dccBoard.v1.layout', () => {
  assert.match(boardSection() || '', /dccBoard\.v1\.layout/);
});

// ================================================================ AC8 markup only through DCCDom
const eslint = new ESLint({ cwd: ROOT });
const FIX = path.join(ROOT, 'tests/fixtures/f1-ac3');
const SINK_FIXTURES = {
  'innerHTML.js.txt': 3,
  'outerHTML.js.txt': 3,
  'insertAdjacentHTML.js.txt': 3,
  'document-write.js.txt': 3,
  'srcdoc.js.txt': 3,
  'script-src.js.txt': 4,
};
const NOT_THE_SINK = new Set(['no-undef', 'no-unused-vars', null]);
const BOARD_LINT_AS = ['src/board/board.js', 'src/board/panels/roster.js'];

for (const [fixture, line] of Object.entries(SINK_FIXTURES)) {
  for (const file of BOARD_LINT_AS) {
    test(`H4-AC8 F1-AC3 ESLint refuses ${fixture.replace('.js.txt', '')} in ${file}`, async () => {
      const [r] = await eslint.lintText(readFileSync(path.join(FIX, fixture), 'utf8'), {
        filePath: path.join(ROOT, file),
      });
      const hits = r.messages.filter((m) => m.severity === 2 && m.line === line && !NOT_THE_SINK.has(m.ruleId));
      assert.ok(hits.length > 0, `no ESLint error on line ${line} of ${fixture} as ${file}`);
    });
  }
}

test('H4-AC8 the board files pass ESLint with the repository config (no sink, no undefined global)', async () => {
  const files = [BOARD, ...panelList().map((x) => x.rel)];
  for (const f of files) {
    assert.equal(await eslint.isPathIgnored(path.join(ROOT, f)), false, `${f} is ignored by ESLint`);
  }
  const results = await eslint.lintFiles(files.map((f) => path.join(ROOT, f)));
  const errors = results.flatMap((r) =>
    r.messages
      .filter((m) => m.severity === 2)
      .map((m) => `${path.relative(ROOT, r.filePath)}:${m.line} ${m.ruleId} ${m.message}`),
  );
  assert.deepEqual(errors, []);
});

test('H4-AC8 no board file calls eval, new Function or a string timer', () => {
  for (const f of [BOARD, ...panelList().map((x) => x.rel)]) {
    const t = read(f);
    assert.doesNotMatch(t, /\beval\s*\(/, `${f}: eval`);
    assert.doesNotMatch(t, /\bnew\s+Function\s*\(/, `${f}: new Function`);
    assert.doesNotMatch(t, /set(?:Timeout|Interval)\s*\(\s*['"`]/, `${f}: a string timer`);
  }
});

// ================================================================ AC2, AC8 the built page (reading H5)
const OTHER_ORIGIN = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

test('H4-AC2 node build.mjs writes dist/site/board/index.html and every same-origin script it loads', () => {
  const b = buildTemp();
  assert.equal(b.status, 0, b.output);
  const index = path.join(b.dist, 'site/board/index.html');
  assert.ok(existsSync(index), 'dist/site/board/index.html is missing');
  const html = readFileSync(index, 'utf8');
  const srcs = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]);
  assert.ok(srcs.length > 0, 'the board page loads no script');
  for (const s of srcs) {
    const file = s.startsWith('/') ? path.join(b.dist, 'site', s) : path.join(b.dist, 'site/board', s);
    assert.ok(existsSync(file.split('?')[0]), `the board page loads ${s}, which the build did not write`);
  }
  const loaded = srcs.join(' ');
  assert.match(loaded, /board\.js/, 'the page loads board.js');
  assert.match(loaded, /\/js\/dom\.js|dom\.js/, 'the page loads DCCDom (js/dom.js)');
  assert.match(loaded, /party\.js/, 'the page loads the party store (src/tracker/party.js)');
});

test('H4-AC2 the built board files are byte copies of src/board (board.js and every panel)', () => {
  const b = buildTemp();
  assert.equal(b.status, 0, b.output);
  const siteDir = path.join(b.dist, 'site');
  const all = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) all.push(p);
    }
  };
  walk(siteDir);
  const texts = all.map((p) => readFileSync(p, 'utf8'));
  for (const rel of [BOARD, ...panelList().map((x) => x.rel)]) {
    const src = read(rel);
    assert.ok(
      texts.some((t) => t === src),
      `no file in dist/site is a byte copy of ${rel}`,
    );
  }
});

test('H4-AC8 F1-AC2 the built board page has no inline script or style, no style= or on*=, no URL to another origin', () => {
  const b = buildTemp();
  assert.equal(b.status, 0, b.output);
  const file = path.join(b.dist, 'site/board/index.html');
  assert.ok(existsSync(file), 'dist/site/board/index.html is missing');
  const html = readFileSync(file, 'utf8');
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) assert.match(m[1], /\bsrc\s*=/i, 'an inline <script>');
  assert.doesNotMatch(html, /<style\b/i, 'an inline <style>');
  for (const m of html.matchAll(/<[a-z][^>]*>/gi)) {
    assert.doesNotMatch(m[0], /\sstyle\s*=/i, m[0]);
    assert.doesNotMatch(m[0], /\son[a-z]+\s*=/i, m[0]);
    for (const a of m[0].matchAll(/\s(?:src|href|action|formaction|poster|data)\s*=\s*["']?([^"'\s>]*)/gi)) {
      assert.doesNotMatch(a[1], OTHER_ORIGIN, `a URL to another origin: ${a[1]}`);
    }
  }
  assert.match(html, /<html[^>]*\blang=/i, 'the page declares its language');
  assert.match(html, /<title>[^<]+<\/title>/i, 'the page has a title');
});

// ================================================================ AC2 the page route on the demo (reading H5)
const indexMod = await load('../../src/worker/index.js', import.meta.url);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);
const PID = '0123456789abcdef'.repeat(4);
const BOARD_FILES = ['/board/index.html', '/board/board.js'];

function boardAssets() {
  const files = new Set([...SITE_FILES, ...BOARD_FILES]);
  const base = { 'Cache-Control': 'public, max-age=3600', ETag: '"v1"' };
  return {
    calls: [],
    async fetch(input, init) {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const pathname = new URL(req.url).pathname;
      this.calls.push(pathname);
      const file = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
      if (!files.has(file))
        return new Response('Not found', { status: 404, headers: { ...base, 'Content-Type': 'text/plain' } });
      const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript';
      return new Response(req.method === 'HEAD' ? null : fileBody(file), {
        status: 200,
        headers: { ...base, 'Content-Type': type },
      });
    },
  };
}

function recordingParty() {
  const calls = [];
  const rec =
    (name) =>
    (...a) => {
      calls.push(name);
      if (name === 'get') return { fetch: async () => new Response('{}', { status: 200 }) };
      return { toString: () => PID };
    };
  return {
    calls,
    idFromString: rec('idFromString'),
    idFromName: rec('idFromName'),
    newUniqueId: rec('newUniqueId'),
    get: rec('get'),
  };
}

test('H4-AC2 GET /b/<partyId> on the demo serves the board page under E1, with no party lookup', async () => {
  const PARTY = recordingParty();
  const env = {
    SITE: 'demo',
    APP: 'demo',
    ORIGIN: 'https://dcc.joedalton.us',
    SESSION_KEY: Buffer.alloc(32, 7).toString('base64url'),
    ASSETS: boardAssets(),
    PARTY,
  };
  const handler = createHandler({ now: () => Date.UTC(2031, 0, 1, 12) });
  // createHandler(deps) returns the fetch function itself (F3; as in f3-routes and g1-routing).
  const res = await handler(new Request(`https://dcc.joedalton.us/b/${PID}`), env, ctx());
  assert.equal(res.status, 200);
  assert.equal(await res.text(), fileBody('/board/index.html'));
  assertE1(res, 'demo', '/b/<id>');
  assert.deepEqual(PARTY.calls, [], 'no party lookup for the page');
});
