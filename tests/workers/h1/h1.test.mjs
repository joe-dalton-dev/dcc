// SPEC H1-AC3..AC7 in the Workers runtime on the table app (tests/workers/h1/wrangler.test.json): SITE=table,
// APP=table, behind Access, PARTY (class Party) and a local D1 `DB` with the repository's migrations
// (apply-migrations.mjs). GM_EMAILS is " GM@Example.TEST , second-gm@example.test " (test config only). Requests go
// through SELF, the real Worker; the Access key set comes from a stub of the runtime's fetch (../access.mjs); every
// response is checked for the table's E1 headers inside req(). The tests marked "env:" call the Worker's default
// export with this project's bindings plus one change (a GM_EMAILS secret missing or empty), as a deployment would.
// Readings T1..T6 are those of tests/unit/h1-table.test.mjs. Also:
//   W1 A write the Worker leaves to ctx.waitUntil may land after the response; D1 is polled for up to 3 s.
//   W2 Time: `Date` is faked (vi.useFakeTimers({ toFake: ['Date'] })) only in the hourly test, and tokens are signed
//      after each clock move.
//   W3 AC7's Phase 2 party is made as F3's create made it (the meta, crawlers, seats ... tables and the meta rows of
//      SCHEMA 1), written straight into a new Party object's storage; the table app must answer 404 for it with or
//      without D1 rows naming the caller, and its storage must be byte-for-byte the same afterwards.
// Every test name starts with the AC id it checks. Run: npx vitest run --project h1 (after node build.mjs)
import { createExecutionContext, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import worker from '../entry.mjs';
import { ORIGIN_OF, bodyText, env, file, genKey, req, stubCerts, token } from '../access.mjs';
import { assertE1 } from '../../support/worker-fixtures.mjs';

const AUD = 'e5561b155be14e542934c6de159821740365bd762f4ca140c6fca54c7a3808df';
const ORIGIN = ORIGIN_OF.table;
const GM = 'gm@example.test';
const GM2 = 'second-gm@example.test';
const HEX = (c) => c.repeat(64);
let KEY;

beforeAll(async () => {
  KEY = await genKey('kid-h1');
  stubCerts([KEY]);
});
afterAll(() => vi.restoreAllMocks());
afterEach(() => vi.useRealTimers());

let n = 0;
const fresh = (tag = 'w') => `${tag}${++n}-h1@example.test`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jwtFor = (email, over = {}) => token(KEY, AUD, { email, ...over });

/** A request as the browser sends it, signed in as `email` (or with `jwt`); JSON and Origin on non-GET. */
async function call(method, path, { email, jwt, headers = {}, body, origin = ORIGIN } = {}) {
  const h = { ...headers };
  if (method !== 'GET' && method !== 'HEAD') {
    if (origin && !h.Origin) h.Origin = origin;
    if (!h['Content-Type']) h['Content-Type'] = 'application/json';
  }
  const tok = jwt !== undefined ? jwt : email !== undefined ? await jwtFor(email) : undefined;
  const r = await req('table', method, path, { jwt: tok, headers: h, body });
  let json = null;
  try {
    json = r.text ? JSON.parse(r.text) : null;
  } catch {}
  return { ...r, json };
}
const me = (email, opts) => call('GET', '/api/me', { email, ...opts });

/** env: the Worker's default export with this project's bindings changed by `over`. */
async function direct(method, path, email, over, { body } = {}) {
  const headers = new Headers({ 'Cf-Access-Jwt-Assertion': await jwtFor(email) });
  if (method !== 'GET') {
    headers.set('Origin', ORIGIN);
    headers.set('Content-Type', 'application/json');
  }
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body }), { ...env, ...over }, ctx);
  await waitOnExecutionContext(ctx);
  assertE1(res, 'table', `${method} ${path}`);
  const text = await bodyText(res, method);
  return { res, status: res.status, text, json: text ? JSON.parse(text) : null };
}

const q = async (sql, ...args) =>
  (
    await env.DB.prepare(sql)
      .bind(...args)
      .all()
  ).results;
async function eventually(fn, what, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}
async function seedParty({ id, name, owner, members }) {
  const at = '2031-01-01 12:00:00';
  for (const e of new Set([owner, ...Object.keys(members)]))
    await q('INSERT OR IGNORE INTO users (email) VALUES (?)', e);
  await q('INSERT INTO parties (id, name, owner_email, updated_at) VALUES (?, ?, ?, ?)', id, name, owner, at);
  for (const [e, role] of Object.entries(members)) {
    await q('INSERT INTO party_members (party_id, email, role, added_at) VALUES (?, ?, ?, ?)', id, e, role, at);
  }
}

test('the h1 project runs the table app: SITE=table, APP=table, PARTY, DB and GM_EMAILS; no USAGE or SESSION_KEY', () => {
  expect(env.SITE).toBe('table');
  expect(env.APP).toBe('table');
  expect(env.ORIGIN).toBe(ORIGIN);
  expect(env.PARTY).toBeTruthy();
  expect(env.DB).toBeTruthy();
  expect(env.USAGE).toBeUndefined();
  expect(env.SESSION_KEY).toBeUndefined();
});

// ================================================================ H1-AC3
const ROUTES = [
  ['GET', '/'],
  ['GET', '/builder/'],
  ['GET', '/tracker/'],
  ['GET', '/site.css'],
  ['GET', `/p/${HEX('a')}`],
  ['GET', `/b/${HEX('a')}`],
  ['GET', '/library/'],
  ['GET', '/nothing-here'],
  ['GET', '/api/me'],
  ['POST', '/api/parties', '{}'],
];

describe('H1-AC3 identity', () => {
  test('H1-AC3 (E3 unchanged) no token or an invalid one: 403 on every route', async () => {
    for (const jwt of [undefined, '', 'a.b.c', await token(KEY, 'another-audience', { email: GM })]) {
      for (const [method, path, body] of ROUTES) {
        const r = await call(method, path, { jwt, body });
        expect(r.status, `${method} ${path}`).toBe(403);
      }
    }
  });

  const BAD = {
    'no email claim': undefined,
    'an empty email': '',
    'a blank email': '   ',
    'an email over 254 characters': `${'a'.repeat(255 - 13)}@example.test`,
    'an email with two @': 'a@b@example.test',
    'an email that is a number': 7,
  };
  for (const [label, email] of Object.entries(BAD)) {
    test(`H1-AC3 a valid token with ${label}: 403 on every route, pages included, nothing written`, async () => {
      const before = (await q('SELECT COUNT(*) AS c FROM users'))[0].c;
      const jwt = await jwtFor(email);
      for (const [method, path, body] of ROUTES) {
        const r = await call(method, path, { jwt, body });
        expect(r.status, `${method} ${path}`).toBe(403);
      }
      await sleep(100);
      expect((await q('SELECT COUNT(*) AS c FROM users'))[0].c).toBe(before);
    });
  }
});

// ================================================================ H1-AC4
describe('H1-AC4 accounts', () => {
  test('H1-AC4 the first request from an email (a page) creates its users row, trimmed and lower-cased', async () => {
    const email = fresh('page');
    const r = await call('GET', '/', { email: ` ${email.toUpperCase()} ` });
    expect(r.status).toBe(200);
    const rows = await eventually(async () => {
      const x = await q('SELECT email, last_seen_at FROM users WHERE email = ?', email);
      return x.length ? x : null;
    }, 'the users row');
    expect(rows).toHaveLength(1);
    expect(rows[0].last_seen_at).not.toBeNull();
    expect(await q('SELECT email FROM users WHERE email = ?', email.toUpperCase())).toEqual([]);
  });

  test('H1-AC4 the first /api/me creates the row too', async () => {
    const email = fresh('api');
    expect((await me(email)).status).toBe(200);
    await eventually(async () => (await q('SELECT 1 FROM users WHERE email = ?', email)).length, 'the users row');
  });

  test('H1-AC4 later requests in the same hour on the same isolate write nothing; after it, last_seen_at is refreshed (W2)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.UTC(2031, 5, 1, 9, 0, 0);
    vi.setSystemTime(T0);
    const email = fresh('hour');
    expect((await me(email)).status).toBe(200);
    await eventually(async () => (await q('SELECT 1 FROM users WHERE email = ?', email)).length, 'the users row');
    await sleep(100); // let any waitUntil write finish before the sentinel goes in
    await q("UPDATE users SET last_seen_at = 'SENTINEL' WHERE email = ?", email);
    for (const m of [1, 20, 59]) {
      vi.setSystemTime(T0 + m * 60 * 1000);
      expect((await me(email)).status).toBe(200);
      expect((await call('GET', '/builder/', { email })).status).toBe(200);
    }
    await sleep(200);
    expect((await q('SELECT last_seen_at FROM users WHERE email = ?', email))[0].last_seen_at).toBe('SENTINEL');
    expect(await q('SELECT COUNT(*) AS c FROM users WHERE email = ?', email)).toEqual([{ c: 1 }]);
    vi.setSystemTime(T0 + 61 * 60 * 1000);
    expect((await me(email)).status).toBe(200);
    await eventually(
      async () => (await q('SELECT last_seen_at FROM users WHERE email = ?', email))[0].last_seen_at !== 'SENTINEL',
      'last_seen_at refreshed after the hour',
    );
  });

  test('H1-AC4 GET /api/me: 200, exactly { email, gm, parties }, no-store', async () => {
    const email = fresh('shape');
    const r = await me(email);
    expect(r.status).toBe(200);
    expect(r.res.headers.get('Content-Type')).toMatch(/^application\/json/);
    expect(r.res.headers.get('Cache-Control')).toBe('no-store, no-transform');
    expect(r.json).toEqual({ email, gm: false, parties: [] });
  });

  test("H1-AC4 GET /api/me lists that email's parties only, each exactly { id, name, role, updated }", async () => {
    const player = fresh('member');
    const other = fresh('other');
    await seedParty({ id: HEX('1'), name: 'Our table', owner: GM, members: { [GM]: 'gm', [player]: 'player' } });
    await seedParty({ id: HEX('2'), name: 'Theirs', owner: GM2, members: { [GM2]: 'gm', [other]: 'player' } });
    const r = await me(player);
    expect(r.status).toBe(200);
    expect(r.json.parties).toHaveLength(1);
    expect(Object.keys(r.json.parties[0]).sort()).toEqual(['id', 'name', 'role', 'updated']);
    expect(r.json.parties[0]).toMatchObject({ id: HEX('1'), name: 'Our table', role: 'player' });
    expect(r.text).not.toContain(GM);
    expect(r.text).not.toContain(other);
    const g = await me(GM);
    expect(g.json.parties.map((p) => [p.id, p.role])).toEqual([[HEX('1'), 'gm']]);
  });

  test('H1-AC4 the identity is the token email only: Cf-Access-Authenticated-User-Email, X-DCC-* and ?email= are ignored', async () => {
    const email = fresh('who');
    const r = await me(email, {
      headers: { 'Cf-Access-Authenticated-User-Email': GM, 'X-DCC-Seat': GM, 'X-DCC-Role': 'gm' },
    });
    expect(r.json).toEqual({ email, gm: false, parties: [] });
    const r2 = await call('GET', `/api/me?email=${encodeURIComponent(GM)}`, { email });
    expect(r2.json).toEqual({ email, gm: false, parties: [] });
  });
});

// ================================================================ H1-AC5
describe('H1-AC5 who is GM', () => {
  test('H1-AC5 GM_EMAILS (mixed case, spaces) makes gm@example.test and second-gm@example.test GMs', async () => {
    expect((await me(GM)).json.gm).toBe(true);
    const r = await me('  SECOND-GM@example.TEST ');
    expect(r.json).toMatchObject({ email: GM2, gm: true });
  });

  test('H1-AC5 anyone else, a substring included, is not GM, and POST /api/parties is 403 with nothing created', async () => {
    for (const e of [fresh('np'), 'm@example.test', 'xgm@example.test']) {
      expect((await me(e)).json.gm, e).toBe(false);
    }
    const before = (await q('SELECT COUNT(*) AS c FROM parties'))[0].c;
    const r = await call('POST', '/api/parties', { email: fresh('nogm'), body: '{}' });
    expect(r.status).toBe(403);
    expect(typeof r.json?.error).toBe('string');
    expect((await q('SELECT COUNT(*) AS c FROM parties'))[0].c).toBe(before);
  });

  for (const [label, value] of [
    ['missing', undefined],
    ['empty', ''],
    ['blank', '  ,  '],
  ]) {
    test(`H1-AC5 env: GM_EMAILS ${label}: gm false and POST /api/parties 403 for the would-be GM`, async () => {
      const over = { GM_EMAILS: value };
      const r = await direct('GET', '/api/me', GM, over);
      expect(r.status).toBe(200);
      expect(r.json.gm).toBe(false);
      const c = await direct('POST', '/api/parties', GM, over, { body: '{}' });
      expect(c.status).toBe(403);
    });
  }

  test('H1-AC5 the GM_EMAILS value never appears in a response or a log', async () => {
    const lines = [];
    const spies = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'].map((m) =>
      vi
        .spyOn(console, m)
        .mockImplementation((...a) =>
          lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
        ),
    );
    const player = fresh('leak');
    const answers = [];
    for (const [method, path, body] of ROUTES) {
      answers.push(['player', await call(method, path, { email: player, body })]);
      answers.push(['gm', await call(method, path, { email: GM, body })]);
    }
    answers.push(['bad', await call('GET', '/api/me', { jwt: await jwtFor('') })]);
    for (const [who, r] of answers) {
      const all = r.text + JSON.stringify([...r.res.headers]);
      for (const v of [env.GM_EMAILS, env.GM_EMAILS.trim(), 'GM@Example.TEST', GM2]) expect(all, who).not.toContain(v);
      if (who !== 'gm') expect(all, who).not.toContain(GM);
    }
    for (const spy of spies) spy.mockRestore();
    const log = lines.join('\n');
    for (const v of [env.GM_EMAILS.trim(), GM, GM2, '@example.test']) expect(log).not.toContain(v);
  });
});

// ================================================================ H1-AC6
describe('H1-AC6 pages', () => {
  const PAGES = [
    ['/', '/table/'],
    // U5-AC5 (lead): the table's builder is builder/table.html (meta dcc-characters = api)
    ['/builder/', '/builder/table'],
    // U2-AC3, U3, U5: the front page's two choices
    ['/run/', '/table/run/'],
    ['/play/', '/table/play/'],
    // integrator, Phase 3 + 4: the table's tracker is tracker/table.html (meta dcc-library = api, 4c's request)
    ['/tracker/', '/tracker/table'],
    [`/p/${HEX('c')}`, '/tracker/table'],
    [`/b/${HEX('c')}`, '/board/'],
    ['/library/', '/library/table'],
  ];
  for (const [path, asset] of PAGES) {
    test(`H1-AC6 GET ${path.replace(HEX('c'), '<id>')} serves the ${asset} page under the table E1 headers`, async () => {
      const want = await file(asset);
      expect(want.status, `dist/site has the ${asset} page`).toBe(200);
      const r = await call('GET', path, { email: fresh('pg') });
      expect(r.status).toBe(200);
      expect(r.res.headers.get('Content-Type')).toMatch(/^text\/html/);
      expect(r.text).toBe(want.text);
      expect(r.res.headers.get('Cache-Control')).toBe('no-store, no-transform');
    });
  }

  test('H1-AC6 /library/ on the table is the API-store page (meta dcc-library = api)', async () => {
    const r = await call('GET', '/library/', { email: fresh('lib') });
    expect(r.status).toBe(200);
    expect(r.text).toMatch(/<meta\s+name="dcc-library"\s+content="api"\s*\/?>/);
  });

  // integrator, Phase 3 + 4: 4c asked that the table's tracker read the GM's D1 loot tables, as /library/ does
  for (const path of ['/tracker/', `/p/${HEX('c')}`]) {
    test(`INT-3 ${path.replace(HEX('c'), '<id>')} on the table is the tracker with meta dcc-library = api, once`, async () => {
      const r = await call('GET', path, { email: fresh('trk') });
      expect(r.status).toBe(200);
      expect(r.text.match(/<meta\s+name="dcc-library"\s+content="api"\s*\/?>/g)).toHaveLength(1);
      expect(r.text).toContain('/tracker/tracker.js');
    });
  }

  test('H1-AC6 every same-origin file the served pages reference is served (200, table E1 headers)', async () => {
    const email = fresh('files');
    const refs = new Set();
    for (const path of ['/', '/builder/', '/tracker/', `/b/${HEX('c')}`, '/library/']) {
      const r = await call('GET', path, { email });
      expect(r.status, path).toBe(200);
      for (const m of r.text.matchAll(/\b(?:src|href)="(\/[^"#?]*)/g)) {
        if (!m[1].startsWith('//')) refs.add(m[1]);
      }
    }
    expect(refs.size).toBeGreaterThan(3);
    for (const ref of refs) {
      const r = await call('GET', ref, { email });
      expect(r.status, ref).toBe(200);
    }
  });

  const NOT_FOUND = [
    '/index.html',
    '/holding.html',
    // '/tour/' is served on the table from U2-AC3
    '/nothing-here',
    '/p/abc',
    `/p/${HEX('C')}`,
    `/b/${HEX('c').slice(1)}`,
    '/api/nothing',
    '/api/me/x',
  ];
  test('H1-AC6 everything else is 404', async () => {
    const email = fresh('nf');
    for (const path of NOT_FOUND) {
      const r = await call('GET', path, { email });
      expect(r.status, path).toBe(404);
    }
  });

  test('H1-AC6 the table home lists parties through /api/me and builds markup only through DCCDom', async () => {
    const r = await call('GET', '/', { email: fresh('home') });
    const scripts = [...r.text.matchAll(/<script[^>]*\bsrc="(\/[^"]+)"/g)].map((m) => m[1]);
    expect(scripts).toContain('/js/dom.js');
    const own = scripts.filter((s) => !s.startsWith('/js/') && !s.startsWith('/vendor/'));
    expect(own.length, 'the table home has its own script file').toBeGreaterThan(0);
    const src = (await Promise.all(own.map(async (s) => (await call('GET', s, { email: fresh('js') })).text))).join(
      '\n',
    );
    expect(src).toContain('/api/me');
    expect(src).toMatch(/DCCDom\.html/);
    expect(src).not.toMatch(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write/);
    expect(r.text).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  });
});

// ================================================================ H1-AC7
describe('H1-AC7 a Phase 2 staging party', () => {
  // F3's create, as Phase 2 ran it on staging (W3): SQLite tables and SCHEMA 1 meta rows, no table meta.
  const PHASE2_TABLES = [
    'CREATE TABLE meta (k TEXT PRIMARY KEY, v)',
    'CREATE TABLE crawlers (id TEXT PRIMARY KEY, ord INTEGER NOT NULL, ver INTEGER NOT NULL, owner TEXT NOT NULL, rec TEXT NOT NULL)',
    'CREATE TABLE logs (id TEXT NOT NULL, cid TEXT NOT NULL, t INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY (cid, id))',
    'CREATE TABLE undo (cid TEXT NOT NULL, seq INTEGER NOT NULL, label TEXT NOT NULL, "by" TEXT NOT NULL, rec TEXT NOT NULL, PRIMARY KEY (cid, seq))',
    'CREATE TABLE seats (seat TEXT PRIMARY KEY, role TEXT NOT NULL, epoch INTEGER NOT NULL, crawler TEXT NOT NULL, created INTEGER NOT NULL)',
    'CREATE TABLE ops (key TEXT PRIMARY KEY, version INTEGER NOT NULL, outcome TEXT NOT NULL, t INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS fails (key TEXT NOT NULL, t INTEGER NOT NULL)',
  ];
  const dump = (stub) =>
    runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      const out = {};
      for (const { name } of sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%' ORDER BY name",
        )
        .toArray()) {
        out[name] = sql.exec(`SELECT * FROM "${name}"`).toArray();
      }
      return out;
    });
  async function phase2Party() {
    const id = env.PARTY.newUniqueId();
    const stub = env.PARTY.get(id);
    const partyId = id.toString();
    await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      for (const t of PHASE2_TABLES) sql.exec(t);
      const now = Date.UTC(2026, 11, 10, 12);
      const meta = {
        schema: 1,
        partyId,
        name: 'New party',
        version: 0,
        created: now,
        lastActive: now,
        gmHash: '0'.repeat(64),
        inviteHash: '1'.repeat(64),
        gmEpoch: 1,
        inviteEpoch: 1,
      };
      for (const [k, v] of Object.entries(meta)) sql.exec('INSERT INTO meta (k, v) VALUES (?, ?)', k, v);
      sql.exec("INSERT INTO seats (seat, role, epoch, crawler, created) VALUES ('phase2seat', 'gm', 1, '', ?)", now);
    });
    return { partyId, stub };
  }
  const routes = (id) => [
    ['GET', `/api/parties/${id}/me`],
    ['GET', `/api/parties/${id}/members`],
    ['POST', `/api/parties/${id}/links/invite`, '{}'],
    ['POST', `/api/parties/${id}/session`, JSON.stringify({ kind: 'join', secret: 'AAAAAAAAAAAAAAAAAAAAAA' })],
  ];
  async function upgrade(id, email) {
    return call('GET', `/api/parties/${id}/ws`, {
      email,
      headers: { Upgrade: 'websocket', Connection: 'Upgrade', Origin: ORIGIN },
    });
  }

  test('H1-AC7 with no D1 rows: 404 on every party route and on the upgrade; the object is unchanged', async () => {
    const { partyId, stub } = await phase2Party();
    const before = await dump(stub);
    for (const email of [GM, fresh('old')]) {
      for (const [method, path, body] of routes(partyId)) {
        const r = await call(method, path, { email, body });
        expect(r.status, `${email} ${method} ${path}: ${r.text}`).toBe(404);
      }
      expect((await upgrade(partyId, email)).status).toBe(404);
    }
    expect(await dump(stub)).toEqual(before);
    expect(await q('SELECT * FROM party_members WHERE party_id = ?', partyId)).toEqual([]);
  });

  test('H1-AC7 even with D1 rows naming the caller, the object without table meta is never opened as a table party (404)', async () => {
    const { partyId, stub } = await phase2Party();
    const player = fresh('p2');
    await seedParty({ id: partyId, name: 'Stray', owner: GM, members: { [GM]: 'gm', [player]: 'player' } });
    const before = await dump(stub);
    for (const email of [GM, player]) {
      // Only routes the object must answer (the snapshot, the invite hash); D1 alone can't answer them.
      for (const [method, path, body] of routes(partyId).filter(([, p]) => /\/(me|links\/invite)$/.test(p))) {
        const r = await call(method, path, { email, body });
        expect(r.status, `${email} ${method} ${path}: ${r.text}`).toBe(404);
      }
      expect((await upgrade(partyId, email)).status).toBe(404);
    }
    expect(await dump(stub)).toEqual(before);
  });
});
