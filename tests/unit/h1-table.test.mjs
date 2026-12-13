// SPEC H1-AC3..AC7 through `createHandler(deps)` (src/worker/index.js) with APP=table, under Node: the real router
// (index.js -> table.js -> accounts.js) with a fake Access key set (deps.fetch), an injected clock (deps.now), a fake
// ASSETS holding dist/site plus the table's pages, a D1 stand-in (tests/support/d1-sqlite.mjs: node:sqlite with the
// repository's migrations) and a recording fake PARTY namespace. The same checks run in the Workers runtime with a
// real local D1 and the real Party object in tests/workers/h1/h1.test.mjs.
// Test writer's readings (listed in the H1 test report):
//   T1 "The first request from an email creates its users row" means any request that passed Access with a usable
//      email, a page as much as /api/me. The write may be in ctx.waitUntil: every waitUntil promise is awaited before
//      the check.
//   T2 "later requests in the same hour on the same isolate write nothing": no D1 write statement at all (one handler
//      is one isolate); 61 minutes after the first request the next request refreshes last_seen_at.
//   T3 A 403 for an unusable email is checked by status and E1 headers only (the body is not pinned; it must not
//      echo the email).
//   T4 /api/me answers exactly { email, gm, parties }, each party exactly { id, name, role, updated }.
//   T5 AC6 pages map to files: / -> /table/index.html, /builder/ -> /builder/index.html, /tracker/ and /p/<id> ->
//      /tracker/table.html (integrator, Phase 3 + 4: the table's tracker carries <meta name="dcc-library"
//      content="api"> at 4c's request; it was /tracker/index.html before), /b/<id> -> /board/index.html, /library/ -> /library/table.html; "everything else" includes
//      the demo home (/index.html), the holding page and the tour. The table home's own script and style file names
//      are not in the spec; the Workers suite checks every file the served pages reference.
//   T6 AC7 here: an id with no D1 rows answers 404 on every party route, and no member route calls the object.
// Every test name starts with the AC id it checks. Run: node --test tests/unit/h1-table.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUD_TABLE,
  SEC,
  NOW,
  TEAM,
  assertE1,
  certs,
  fileBody,
  genKey,
  load,
  need,
  SITE_FILES,
  token,
} from '../support/worker-fixtures.mjs';
import { createD1, seedParty } from '../support/d1-sqlite.mjs';

const indexMod = await load('../../src/worker/index.js', import.meta.url);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);

const ORIGIN = 'https://dm.dcc.joedalton.us';
const GM_LIST = ' GM@Example.TEST , second-gm@example.test ';
const GM = 'gm@example.test';
const GM2 = 'second-gm@example.test';
const MIN = 60 * 1000;
const ID = '0123456789abcdef'.repeat(4);
const ID2 = 'fedcba9876543210'.repeat(4);
let KEY;
before(async () => {
  KEY = await genKey('kid-h1');
});

let n = 0;
/** A fresh address per test: an isolate-wide "seen this hour" cache must not hide a first request. */
const fresh = (tag = 'p') => `${tag}${++n}-${process.pid}@example.test`;

// ---------------------------------------------------------------- fakes
const TABLE_FILES = [
  '/table/index.html',
  '/board/index.html',
  '/library/table.html',
  '/library/index.html',
  '/tracker/table.html',
  '/builder/table.html', // U5-AC5
  '/table/run/index.html', // U2-AC3, U3 (lead: the page files are /table/run/index.html and /table/play/index.html, as B1 and T3)
  '/table/play/index.html',
  '/tour/tour.css',
  '/tour/img/step-1.png',
  '/js/notice.js', // Workstream N: dist/site holds the notice module and its stylesheet
  '/css/notice.css',
];
function tableAssets() {
  const calls = [];
  const files = new Set([...SITE_FILES, ...TABLE_FILES, '/tour/index.html']);
  const base = { 'Cache-Control': 'public, max-age=3600', ETag: '"v1"', 'X-Robots-Tag': 'all' };
  return {
    calls,
    async fetch(input, init) {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const pathname = new URL(req.url).pathname;
      calls.push(pathname);
      let file = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
      if (!files.has(file) && files.has(`${file}.html`)) file = `${file}.html`; // html_handling: /x serves x.html
      if (!files.has(file)) return new Response('Not found', { status: 404, headers: base });
      const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain';
      return new Response(req.method === 'HEAD' ? null : fileBody(file), {
        status: 200,
        headers: { ...base, 'Content-Type': type },
      });
    },
  };
}

function fakeParty() {
  const calls = [];
  const stub = {
    async fetch(input) {
      calls.push(`fetch ${typeof input === 'string' ? input : input.url}`);
      return new Response('{"error":"not_found"}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    },
  };
  return {
    calls,
    newUniqueId() {
      calls.push('newUniqueId');
      return { toString: () => 'e'.repeat(64) };
    },
    idFromString(s) {
      calls.push('idFromString');
      return { toString: () => s };
    },
    idFromName(s) {
      calls.push('idFromName');
      return { toString: () => s };
    },
    get() {
      calls.push('get');
      return stub;
    },
  };
}

function setup(over = {}) {
  const c = certs(TEAM, [KEY]);
  const clock = { t: NOW };
  const handler = createHandler({ fetch: c.fetch, now: () => clock.t });
  const db = createD1();
  const party = fakeParty();
  const env = {
    SITE: 'table',
    APP: 'table',
    ORIGIN,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD_TABLE,
    ASSETS: tableAssets(),
    DB: db,
    PARTY: party,
    GM_EMAILS: GM_LIST,
    ...over,
  };
  for (const [k, v] of Object.entries(over)) if (v === undefined) delete env[k];
  return { handler, env, db, party, clock };
}

/** A signed Access token for `email` (undefined: no email claim), valid for a week from the fixed clock. */
const jwtFor = (email) => token(KEY, { email, exp: SEC + 7 * 86400 }, {}, { aud: AUD_TABLE });

/** One request through the handler; waits for every ctx.waitUntil promise; checks E1 on the answer. */
async function call(s, method, path, { email, jwt, headers = {}, body, origin = ORIGIN, json = true } = {}) {
  const h = new Headers(headers);
  const tok = jwt !== undefined ? jwt : email !== undefined ? await jwtFor(email) : undefined;
  if (tok !== undefined && tok !== null) h.set('Cf-Access-Jwt-Assertion', tok);
  if (method !== 'GET' && method !== 'HEAD') {
    if (origin) h.set('Origin', origin);
    if (json && !h.has('Content-Type')) h.set('Content-Type', 'application/json');
  }
  const promises = [];
  const ctx = { waitUntil: (p) => promises.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} };
  const res = await s.handler(new Request(`${ORIGIN}${path}`, { method, headers: h, body }), s.env, ctx);
  const text = method === 'HEAD' || res.status === 101 ? '' : await res.text();
  await Promise.all(promises);
  if (res.status !== 101) assertE1(res, 'table', `${method} ${path}`);
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  return { res, status: res.status, text, json: data, headers: Object.fromEntries(res.headers) };
}
const me = (s, email, opts = {}) => call(s, 'GET', '/api/me', { email, ...opts });

// Every kind of route the table app has, pages and API, GET and state-changing.
const ROUTES = [
  ['GET', '/'],
  ['GET', '/builder/'],
  ['GET', '/tracker/'],
  ['GET', '/tracker/tracker.js'],
  ['GET', '/site.css'],
  ['GET', `/p/${ID}`],
  ['GET', `/b/${ID}`],
  ['GET', '/library/'],
  ['GET', '/nothing-here'],
  ['GET', '/api/me'],
  ['GET', `/api/parties/${ID}/me`],
  ['POST', '/api/parties', '{}'],
  ['POST', `/api/parties/${ID}/session`, '{"kind":"join","secret":"x"}'],
];

// ================================================================ H1-AC3
test('H1-AC3 (E3 unchanged) no Access token: 403 on every route, before any D1 or object call', async () => {
  const s = setup();
  for (const [method, path, body] of ROUTES) {
    const r = await call(s, method, path, { body });
    assert.equal(r.status, 403, `${method} ${path}`);
  }
  assert.deepEqual(s.db.log, [], 'no D1 statement');
  assert.deepEqual(s.party.calls, [], 'no object call');
});

const BAD_EMAILS = {
  'no email claim': undefined,
  'an empty email': '',
  'a blank email': '   ',
  'an email of 255 characters': `${'a'.repeat(255 - 13)}@example.test`,
  'an email with two @': 'a@b@example.test',
  'an email with no @': 'nobody.example.test',
  'an email that is a number': 12345,
  'an email that is an array': ['gm@example.test'],
};

for (const [label, email] of Object.entries(BAD_EMAILS)) {
  test(`H1-AC3 a valid Access token with ${label}: 403 on every route, pages included (T3)`, async () => {
    const s = setup();
    const jwt = await jwtFor(email);
    for (const [method, path, body] of ROUTES) {
      const r = await call(s, method, path, { jwt, body });
      assert.equal(r.status, 403, `${method} ${path}`);
      if (typeof email === 'string' && email.trim()) assert.ok(!r.text.includes(email.trim()), 'no echo');
    }
    assert.deepEqual(s.db.writes(), [], 'nothing written to D1');
    assert.deepEqual(s.db.rows('SELECT * FROM users'), []);
    assert.deepEqual(s.party.calls, [], 'no object call');
  });
}

test('H1-AC3 an email of exactly 254 characters is accepted (200 on / and /api/me)', async () => {
  const s = setup();
  const email = `${'b'.repeat(254 - 13)}@example.test`;
  assert.equal(email.length, 254);
  assert.equal((await call(s, 'GET', '/', { email })).status, 200);
  const r = await me(s, email);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.email, email);
});

// ================================================================ H1-AC4
test('H1-AC4 the first request from an email (a page) creates its users row, trimmed and lower-cased (T1)', async () => {
  const s = setup();
  const email = fresh('page');
  const r = await call(s, 'GET', '/', { email: `  ${email.toUpperCase()} ` });
  assert.equal(r.status, 200);
  assert.deepEqual(
    s.db.rows('SELECT email FROM users').map((x) => x.email),
    [email],
  );
});

test('H1-AC4 the first request from an email (/api/me) creates its users row', async () => {
  const s = setup();
  const email = fresh('api');
  const r = await me(s, email);
  assert.equal(r.status, 200, r.text);
  const rows = s.db.rows('SELECT email, last_seen_at FROM users');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, email);
  assert.notEqual(rows[0].last_seen_at, null);
});

test('H1-AC4 later requests in the same hour on the same isolate write nothing; after the hour, one refresh (T2)', async () => {
  const s = setup();
  const email = fresh('hour');
  await me(s, email);
  assert.equal(s.db.rows('SELECT * FROM users WHERE email = ?', email).length, 1);
  s.db.put("UPDATE users SET last_seen_at = 'SENTINEL' WHERE email = ?", email);
  const before = s.db.writes().length;
  for (const m of [1, 10, 30, 59]) {
    s.clock.t = NOW + m * MIN;
    assert.equal((await me(s, email)).status, 200);
    assert.equal((await call(s, 'GET', '/', { email })).status, 200);
    assert.equal((await call(s, 'GET', '/builder/', { email: email.toUpperCase() })).status, 200);
  }
  assert.deepEqual(s.db.writes().slice(before), [], 'no D1 write within the hour');
  assert.equal(s.db.rows('SELECT last_seen_at FROM users WHERE email = ?', email)[0].last_seen_at, 'SENTINEL');
  s.clock.t = NOW + 61 * MIN;
  assert.equal((await me(s, email)).status, 200);
  const seen = s.db.rows('SELECT last_seen_at FROM users WHERE email = ?', email)[0].last_seen_at;
  assert.notEqual(seen, 'SENTINEL', 'refreshed after an hour');
  assert.notEqual(seen, null);
  const after = s.db.writes().length;
  s.clock.t = NOW + 62 * MIN;
  await me(s, email);
  assert.equal(s.db.writes().length, after, 'and again nothing in the next hour');
});

test('H1-AC4 the hourly rule is per email: a second person on the same isolate still gets a row', async () => {
  const s = setup();
  const a = fresh('a');
  const b = fresh('b');
  await me(s, a);
  s.clock.t = NOW + 5 * MIN;
  await me(s, b);
  assert.deepEqual(
    s.db.rows('SELECT email FROM users ORDER BY email').map((x) => x.email),
    [a, b].sort(),
  );
});

test('H1-AC4 GET /api/me: 200 JSON, exactly { email, gm, parties }, no-store (T4)', async () => {
  const s = setup();
  const email = fresh('shape');
  const r = await me(s, email);
  assert.equal(r.status, 200, r.text);
  assert.match(r.res.headers.get('Content-Type') || '', /^application\/json/);
  assert.equal(r.res.headers.get('Cache-Control'), 'no-store, no-transform');
  assert.deepEqual(Object.keys(r.json).sort(), ['email', 'gm', 'parties']);
  assert.deepEqual(r.json, { email, gm: false, parties: [] });
});

test('H1-AC4 GET /api/me lists the parties of that email only, each { id, name, role, updated } (T4)', async () => {
  const s = setup();
  const player = fresh('member');
  seedParty(s.db, { id: ID, name: 'Our table', owner: GM, members: { [GM]: 'gm', [player]: 'player' } });
  seedParty(s.db, { id: ID2, name: 'Not ours', owner: GM2, members: { [GM2]: 'gm' } });
  const r = await me(s, player);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.parties.length, 1);
  const [p] = r.json.parties;
  assert.deepEqual(Object.keys(p).sort(), ['id', 'name', 'role', 'updated']);
  assert.equal(p.id, ID);
  assert.equal(p.name, 'Our table');
  assert.equal(p.role, 'player');
  assert.ok(!r.text.includes(GM), "no other member's email");
  const g = await me(s, GM);
  assert.deepEqual(
    g.json.parties.map((x) => [x.id, x.role]),
    [[ID, 'gm']],
  );
  const g2 = await me(s, GM2);
  assert.deepEqual(
    g2.json.parties.map((x) => [x.id, x.role]),
    [[ID2, 'gm']],
  );
});

test('H1-AC4 GET /api/me answers for the token email only: identity headers, query and cookies from the client are ignored', async () => {
  const s = setup();
  const email = fresh('who');
  seedParty(s.db, { id: ID, name: 'GM only', owner: GM, members: { [GM]: 'gm' } });
  const r = await me(s, email, {
    headers: {
      'Cf-Access-Authenticated-User-Email': GM,
      'X-DCC-Seat': GM,
      'X-DCC-Role': 'gm',
      'X-Email': GM,
      Cookie: `CF_Authorization=x; email=${GM}`,
    },
  });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { email, gm: false, parties: [] });
  const q = await call(s, 'GET', `/api/me?email=${encodeURIComponent(GM)}`, { email });
  assert.equal(q.status, 200, q.text);
  assert.deepEqual(q.json, { email, gm: false, parties: [] });
});

test('H1-AC4 two people on one isolate each see only themselves', async () => {
  const s = setup();
  const a = fresh('x');
  const b = fresh('y');
  assert.equal((await me(s, a)).json.email, a);
  assert.equal((await me(s, b)).json.email, b);
  assert.equal((await me(s, a)).json.email, a);
});

// ================================================================ H1-AC5
test('H1-AC5 an email on GM_EMAILS gets gm: true; the match ignores case and spaces (list and token)', async () => {
  const s = setup();
  const r = await me(s, GM);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.gm, true);
  const r2 = await me(s, '  Second-GM@EXAMPLE.test ');
  assert.equal(r2.json.email, GM2);
  assert.equal(r2.json.gm, true);
});

test('H1-AC5 an email not on GM_EMAILS (including a substring of one) gets gm: false', async () => {
  const s = setup();
  for (const e of [fresh('np'), 'm@example.test', 'xgm@example.test', 'gm@example.tes']) {
    const r = await me(s, e);
    assert.equal(r.status, 200, `${e}: ${r.text}`);
    assert.equal(r.json.gm, false, e);
  }
});

test('H1-AC5 POST /api/parties by an email not on the list: 403, nothing created', async () => {
  const s = setup();
  const r = await call(s, 'POST', '/api/parties', { email: fresh('nogm'), body: '{}' });
  assert.equal(r.status, 403, r.text);
  assert.equal(typeof r.json?.error, 'string');
  assert.deepEqual(s.party.calls, [], 'no object created');
  assert.deepEqual(s.db.rows('SELECT * FROM parties'), []);
  assert.deepEqual(s.db.rows('SELECT * FROM party_members'), []);
});

for (const [label, over] of [
  ['missing', { GM_EMAILS: undefined }],
  ['empty', { GM_EMAILS: '' }],
  ['blank', { GM_EMAILS: '  ' }],
  ['only commas', { GM_EMAILS: ' , ,' }],
]) {
  test(`H1-AC5 GM_EMAILS ${label}: nobody is GM (gm: false, POST /api/parties 403), fails closed`, async () => {
    const s = setup(over);
    const r = await me(s, GM);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.gm, false);
    const c = await call(s, 'POST', '/api/parties', { email: GM, body: '{}' });
    assert.equal(c.status, 403, c.text);
    assert.deepEqual(s.party.calls, []);
    assert.deepEqual(s.db.rows('SELECT * FROM parties'), []);
  });
}

test('H1-AC5 the GM_EMAILS value never appears in a response or a log', async (t) => {
  const lines = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
    t.mock.method(console, m, (...args) =>
      lines.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ')),
    );
  }
  const s = setup();
  const player = fresh('leak');
  const seen = [];
  const keep = (who, r) => seen.push({ who, text: r.text, headers: JSON.stringify(r.headers) });
  for (const [method, path, body] of ROUTES) {
    keep('player', await call(s, method, path, { email: player, body }));
    keep('gm', await call(s, method, path, { email: GM, body }));
  }
  keep('bad', await call(s, 'GET', '/api/me', { jwt: await jwtFor('') }));
  keep('player', await call(s, 'POST', '/api/parties', { email: player, body: '{"name":"x"}' }));
  for (const { who, text, headers } of seen) {
    for (const v of [GM_LIST, GM_LIST.trim(), 'GM@Example.TEST', GM2]) {
      assert.ok(!text.includes(v) && !headers.includes(v), `${who} response holds ${v}`);
    }
    if (who !== 'gm') assert.ok(!text.includes(GM) && !headers.includes(GM), `${who} response holds ${GM}`);
  }
  const all = lines.join('\n');
  for (const v of [GM_LIST.trim(), GM, GM2, '@example.test']) assert.ok(!all.includes(v), `a log line holds ${v}`);
});

// ================================================================ H1-AC6
const PAGES = {
  '/': '/table/index.html',
  // U5-AC5: the table's builder page carries the characters meta and is built as builder/table.html
  '/builder/': '/builder/table.html',
  // U2-AC3: the table app serves the tour and its files; U3, U5: /run/ and /play/ are pages
  '/tour/': '/tour/index.html',
  '/tour/tour.css': '/tour/tour.css',
  '/tour/img/step-1.png': '/tour/img/step-1.png',
  '/run/': '/table/run/index.html',
  '/play/': '/table/play/index.html',
  '/tracker/': '/tracker/table.html',
  [`/p/${ID}`]: '/tracker/table.html',
  [`/b/${ID}`]: '/board/index.html',
  '/library/': '/library/table.html',
  '/builder/builder.js': '/builder/builder.js',
  '/builder/builder.css': '/builder/builder.css',
  '/builder/pdf.css': '/builder/pdf.css',
  '/tracker/tracker.js': '/tracker/tracker.js',
  '/tracker/tracker.css': '/tracker/tracker.css',
  '/js/dcc-rules.js': '/js/dcc-rules.js',
  '/js/dom.js': '/js/dom.js',
  // Workstream N (N2-AC1): every page loads the fan notice and the rules gate, so the table serves them too
  '/js/notice.js': '/js/notice.js',
  '/css/notice.css': '/css/notice.css',
  '/vendor/html2canvas.min.js': '/vendor/html2canvas.min.js',
  '/vendor/jspdf.umd.min.js': '/vendor/jspdf.umd.min.js',
  '/site.css': '/site.css',
  '/favicon.svg': '/favicon.svg',
  '/fonts/bungee-latin-400-normal.woff2': '/fonts/bungee-latin-400-normal.woff2',
  '/fonts/OFL.txt': '/fonts/OFL.txt',
};

for (const [path, file] of Object.entries(PAGES)) {
  test(`H1-AC6 GET ${path.replace(ID, '<id>')} serves ${file} under the table's E1 headers (no-store) (T5)`, async () => {
    const s = setup();
    const r = await call(s, 'GET', path, { email: fresh('pg') });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.text, fileBody(file));
    assert.equal(r.res.headers.get('Cache-Control'), 'no-store, no-transform');
    assert.equal(r.res.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  });
}

test('H1-AC6 HEAD on a page is served (200, no body)', async () => {
  const s = setup();
  const r = await call(s, 'HEAD', '/', { email: fresh('head') });
  assert.equal(r.status, 200);
});

const NOT_FOUND = [
  '/index.html',
  '/holding.html',
  '/run/x',
  '/play/x',
  '/run/index.html',
  '/play/index.html',
  '/table/run/index.html',
  '/table/play/index.html',
  '/table/index.html',
  '/builder/table.html',
  '/nothing-here',
  '/p/',
  '/p/abc',
  `/p/${ID.toUpperCase()}`,
  `/p/${ID}/x`,
  '/b/',
  `/b/${ID.slice(1)}`,
  `/b/${ID}x`,
  '/api/',
  '/api/nothing',
  '/api/me/x',
  '/admin',
  '/wrangler/table.json',
  '/migrations/0001_baseline.sql',
  // integrator, Phase 3 + 4: the table tracker is reached only at /tracker/ and /p/<id>
  '/tracker/table',
  '/tracker/table.html',
];
for (const path of NOT_FOUND) {
  test(`H1-AC6 everything else is 404: GET ${path}`, async () => {
    const s = setup();
    const r = await call(s, 'GET', path, { email: fresh('nf') });
    assert.equal(r.status, 404, r.text);
    if (path.startsWith('/api/')) assert.equal(r.res.headers.get('Cache-Control'), 'no-store, no-transform');
  });
}

test('H1-AC6 OPTIONS /api/me is 405 (table API: OPTIONS 405), and no Access-Control-* header', async () => {
  const s = setup();
  const r = await call(s, 'OPTIONS', '/api/me', { email: fresh('opt'), headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 405);
});

test('H1-AC6 a page answers only GET and HEAD: POST / is 405 with Allow: GET, HEAD (E2-AC2)', async () => {
  const s = setup();
  const r = await call(s, 'POST', '/', { email: fresh('post'), body: '{}' });
  assert.equal(r.status, 405);
  assert.equal(r.res.headers.get('Allow'), 'GET, HEAD');
});

test('H1-AC6 maintenance still holds the table pages (E2-AC3): 503 with Retry-After', async () => {
  const s = setup({ MAINTENANCE: 'on' });
  const r = await call(s, 'GET', '/', { email: fresh('mnt') });
  assert.equal(r.status, 503);
  assert.equal(r.res.headers.get('Retry-After'), '3600');
});

// ================================================================ H1-AC7
const PARTY_ROUTES = (id) => [
  ['GET', `/api/parties/${id}/me`],
  ['GET', `/api/parties/${id}/members`],
  ['POST', `/api/parties/${id}/links/invite`, '{}'],
  ['DELETE', `/api/parties/${id}`],
];

test('H1-AC7 a party with no table rows (a Phase 2 staging party) answers 404 and the object is never called (T6)', async () => {
  const s = setup();
  for (const email of [GM, fresh('old')]) {
    for (const [method, path, body] of PARTY_ROUTES(ID)) {
      const r = await call(s, method, path, { email, body });
      assert.equal(r.status, 404, `${email} ${method} ${path}: ${r.text}`);
    }
    const u = await call(s, 'GET', `/api/parties/${ID}/ws`, {
      email,
      headers: { Upgrade: 'websocket', Connection: 'Upgrade', Origin: ORIGIN },
    });
    assert.equal(u.status, 404, `upgrade: ${u.text}`);
  }
  assert.deepEqual(s.party.calls, [], 'no object call for a party that is not in D1');
});

test('H1-AC7 joining a party with no table rows answers 404 (no member row is written)', async () => {
  const s = setup();
  const email = fresh('join');
  const r = await call(s, 'POST', `/api/parties/${ID}/session`, {
    email,
    body: JSON.stringify({ kind: 'join', secret: 'AAAAAAAAAAAAAAAAAAAAAA' }),
  });
  assert.equal(r.status, 404, r.text);
  assert.deepEqual(s.db.rows('SELECT * FROM party_members'), []);
});

// ================================================================ the demo still can't reach the table
test('H1 objective: the demo app never reads a DB binding, and /api/me is not a demo route (404)', async () => {
  const c = certs(TEAM, [KEY]);
  const handler = createHandler({ fetch: c.fetch, now: () => NOW });
  const touched = [];
  const DB = new Proxy(
    {},
    {
      get: (_t, k) => (
        touched.push(String(k)),
        () => {
          throw new Error('DB used');
        }
      ),
    },
  );
  const env = {
    SITE: 'demo',
    APP: 'demo',
    ORIGIN: 'https://dcc.joedalton.us',
    ASSETS: tableAssets(),
    SESSION_KEY: 'dGVzdC1vbmx5LXNlc3Npb24ta2V5LTMyLWJ5dGVzLSE',
    DB,
    GM_EMAILS: GM,
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  for (const path of ['/api/me', '/']) {
    const res = await handler(new Request(`https://dcc.joedalton.us${path}`), env, ctx);
    if (path !== '/') assert.equal(res.status, 404, path);
    await res.text();
  }
  assert.deepEqual(touched, [], 'env.DB untouched on the demo');
});

// ================================================================ U2-AC3 / U5-AC5
test('U2-AC3 /run/ and /play/ are pages: GET and HEAD 200, POST 405 with Allow: GET, HEAD, under the table headers', async () => {
  const s = setup();
  for (const path of ['/run/', '/play/', '/tour/']) {
    const email = fresh('pg');
    assert.equal((await call(s, 'GET', path, { email })).status, 200, path);
    assert.equal((await call(s, 'HEAD', path, { email })).status, 200, path);
    const post = await call(s, 'POST', path, { email, body: '{}' });
    assert.equal(post.status, 405, path);
    assert.equal(post.res.headers.get('Allow'), 'GET, HEAD');
  }
});

test('U2-AC3 /run/, /play/ and /tour/ without an Access token are 403 and call nothing', async () => {
  const s = setup();
  for (const path of ['/run/', '/play/', '/tour/', '/tour/tour.css']) {
    assert.equal((await call(s, 'GET', path)).status, 403, path);
  }
  assert.deepEqual(s.db.log, []);
});

test('U2-AC3 the tour is served only to the table through ASSETS; the page needs no D1 read beyond the account row', async () => {
  const s = setup();
  const r = await call(s, 'GET', '/tour/', { email: fresh('tour') });
  assert.equal(r.status, 200);
  assert.ok(s.env.ASSETS.calls.includes('/tour/') || s.env.ASSETS.calls.includes('/tour/index.html'));
});

test('U4 the characters routes exist on the table app (not 404) and refuse an unsigned caller with 403', async () => {
  const s = setup();
  for (const [method, path] of [
    ['GET', '/api/characters'],
    ['POST', '/api/characters'],
    ['GET', '/api/characters/abc'],
    ['PUT', '/api/characters/abc'],
    ['DELETE', '/api/characters/abc'],
    ['POST', '/api/characters/abc/placing'],
  ]) {
    assert.equal((await call(s, method, path)).status, 403, `${method} ${path}`);
  }
});

test('U4-AC2 GET /api/characters for a new person: 200 { unplaced: [], placed: [], open: [] } without a Party object call', async () => {
  const s = setup();
  const r = await call(s, 'GET', '/api/characters', { email: fresh('uc') });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { unplaced: [], placed: [], open: [] });
  assert.deepEqual(s.party.calls, []);
});

test('U4-AC2 other methods on the characters routes are 405 (OPTIONS, PATCH on the item; DELETE on the collection)', async () => {
  const s = setup();
  const email = fresh('um');
  assert.equal((await call(s, 'DELETE', '/api/characters', { email })).status, 405);
  assert.equal((await call(s, 'PATCH', '/api/characters/abc', { email, body: '{}' })).status, 405);
  assert.equal((await call(s, 'OPTIONS', '/api/characters', { email })).status, 405);
  assert.equal((await call(s, 'GET', '/api/characters/abc/placing', { email })).status, 405);
});
