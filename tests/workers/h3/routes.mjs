// SPEC H3 (library routes on table and staging) and workstream L's "L-Routes", in the Workers runtime. One suite,
// run by two Vitest projects: h3-table (SITE=table) and h3-staging (SITE=staging), both APP=table with PARTY and a
// local D1 `DB` with the repository's migrations applied (../h1/apply-migrations.mjs). GM_EMAILS (test config only)
// is " GM@Example.TEST , second-gm@example.test,cap-gm@example.test ". Requests go through SELF, the real Worker;
// the Access key set comes from a stub of the runtime's fetch (../access.mjs); every response is checked for the
// site's E1 headers inside req() (an /api/ response must carry Cache-Control no-store, no-transform).
//
// Test writer's readings (SPEC H "Table API" and "L-Routes" leave these details open; listed in the report):
//   R1 Error bodies are {"error":"<code>"} (SPEC H "Table API"); a 400 from the store adds `errors`, the store's
//      [{ path, code }] list: {"error":"invalid","errors":[...]}. The code is checked where the spec names one
//      (origin, invalid, not_found, stale, limit); a non-GM 403 and a 413/415 are checked by status only.
//   R2 Success bodies are the store's `value` as JSON (tests/workers/library/store.test.mjs's shapes): a record is
//      { id, version, value, updated }, a list { items: [record...], cursor: string | null }. POST answers 201 with
//      at least { id, version, value } (L-Routes); DELETE answers 204 with an empty body.
//   R3 "JSON only": a body that is not valid JSON, or valid JSON that is not an object, is 400 `invalid` with nothing
//      written; `Content-Type: application/json; charset=utf-8` is JSON. PUT's body is strictly { version, value }
//      (H7-AC3: strict objects), so an extra key or a non-integer version is 400 `invalid`.
//   R4 "body ≤ 16 KiB" counts bytes as sent: 16,384 bytes is accepted, 16,385 is 413, with or without a
//      Content-Length (a streamed body is counted as it is read).
//   R5 A method the L-Routes table does not list (PATCH, POST on /<id>, PUT or DELETE on the collection) is refused
//      with 404 or 405 and changes nothing; OPTIONS is 405 (SPEC H "Table API").
//   R6 `limit` outside 1–100 or not a number is either clamped (200 with 1–100 items) or 400 `invalid`, as
//      L1-AC11's store test allows either.
//   R7 The Origin check (403 `origin`) is made before anything is read or written; for a non-GM, 403 comes before
//      any store call, so nothing is written either way. A non-GM GET is 403 too ("Only GM-list emails may use
//      them").
// Records are invented ("Test Mob", "Rust Lamp", ...). Every test name starts with the AC id it checks.
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import worker from '../entry.mjs';
import { ORIGIN_OF, bodyText, env, file, genKey, req, stubCerts, token } from '../access.mjs';
import { assertE1 } from '../../support/worker-fixtures.mjs';
import { libraryStore } from '../../../src/library/store.js';

const AUDS = {
  table: 'e5561b155be14e542934c6de159821740365bd762f4ca140c6fca54c7a3808df',
  staging: '9e38f543c8e77683c37e3954e0f608fbf449ea4376e85e9dcf914f4a96ec7070',
};
export const GM = 'gm@example.test';
export const GM2 = 'second-gm@example.test';
export const CAP_GM = 'cap-gm@example.test';
const KIB16 = 16 * 1024;

const monster = (over = {}) => ({
  v: 1,
  name: 'Test Mob',
  kind: 'elite',
  size: 5,
  level: 3,
  hb: { slots: 6, each: 2 },
  evade: { n: 12, f: true },
  resist: ['Fire'],
  attacks: [
    {
      name: 'Gear Bite',
      hit: { n: 4, f: true },
      dmg: '1d6+2',
      dmgF: true,
      type: 'Piercing',
      shape: 'single',
      range: '5 ft',
      splash: false,
      debuff: '',
    },
  ],
  ...over,
});
const item = (over = {}) => ({ v: 1, name: 'Rust Lamp', kind: 'gear', tier: 'silver', ...over });
const encounter = (over = {}) => ({
  v: 1,
  name: 'Gate Ambush',
  floor: 2,
  threat: 'weak',
  status: 'ready',
  entries: [{ monsterId: `m_${'a'.repeat(20)}`, count: 2 }],
  ...over,
});
const loot = (over = {}) => ({
  v: 1,
  name: 'Rust Drops',
  tier: '',
  entries: [{ text: 'A bent spoon', weight: 3 }],
  ...over,
});

// One row per kind: route name, store key, table, id prefix, a valid record, a bad one, the cap, the extra columns.
const KINDS = [
  {
    kind: 'monsters',
    table: 'monsters',
    prefix: 'm',
    make: monster,
    bad: () => monster({ kind: 'dragon' }),
    cap: 500,
    extra: { kind: "'mob'", level: '1' },
    minimal: { name: 'Brass Drone', kind: 'mob' },
  },
  {
    kind: 'items',
    table: 'items',
    prefix: 'i',
    make: item,
    bad: () => item({ tier: 'iron' }),
    cap: 1000,
    extra: { kind: "'gear'", tier: "'bronze'" },
    minimal: { name: 'Rust Lamp', kind: 'gear', tier: 'bronze' },
  },
  {
    kind: 'encounters',
    table: 'encounters',
    prefix: 'e',
    make: encounter,
    bad: () => encounter({ floor: 0 }),
    cap: 200,
    extra: { party_id: 'NULL', threat: "'weak'", status: "'ready'" },
    minimal: { name: 'Quiet Hall', floor: 1, threat: 'weak' },
  },
  {
    kind: 'loot',
    table: 'loot_tables',
    prefix: 'l',
    make: loot,
    bad: () => loot({ entries: [{ text: 'Cog', weight: 0 }] }),
    cap: 100,
    extra: { tier: "''" },
    minimal: { name: 'Empty Pocket' },
  },
];
const ID_RE = (prefix) => new RegExp(`^${prefix}_[a-z2-7]{20}$`);
let seq = 0;
const tag = (s) => `${s} ${++seq}${Math.random().toString(36).slice(2, 6)}`;

export function librarySuite(site) {
  const ORIGIN = ORIGIN_OF[site];
  const OTHER_ORIGIN = site === 'table' ? ORIGIN_OF.staging : ORIGIN_OF.table;
  const AUD = AUDS[site];
  let KEY;

  beforeAll(async () => {
    KEY = await genKey(`kid-h3-${site}`);
    stubCerts([KEY]);
  });
  afterAll(() => vi.restoreAllMocks());

  const jwtFor = (email) => token(KEY, AUD, { email });

  /** A request as the browser sends it, signed in as `email`; JSON and Origin on non-GET unless overridden. */
  async function call(method, path, { email = GM, jwt, origin = ORIGIN, ctype = 'application/json', body } = {}) {
    const h = {};
    if (method !== 'GET' && method !== 'HEAD') {
      if (origin !== null) h.Origin = origin;
      if (ctype !== null && body !== undefined) h['Content-Type'] = ctype;
    }
    const tok = jwt !== undefined ? jwt : email === null ? undefined : await jwtFor(email);
    const payload =
      body === undefined || typeof body === 'string' || body instanceof ReadableStream ? body : JSON.stringify(body);
    const r = await req(site, method, path, { jwt: tok, headers: h, body: payload });
    let json = null;
    try {
      json = r.text ? JSON.parse(r.text) : null;
    } catch {}
    return { ...r, json };
  }
  const q = async (sql, ...args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const rowOf = async (k, id) => (await q(`SELECT * FROM ${k.table} WHERE id = ?`, id))[0];
  const count = async (k, owner) => (await q(`SELECT COUNT(*) AS n FROM ${k.table} WHERE owner = ?`, owner))[0].n;

  /** POST a record as `email`; expects 201 and returns the body. */
  async function create(k, value, email = GM) {
    const r = await call('POST', `/api/library/${k.kind}`, { email, body: value });
    expect(r.status, `POST ${k.kind}: ${r.text.slice(0, 300)}`).toBe(201);
    return r.json;
  }
  function okRecord(body, what) {
    expect(body, what).toBeTruthy();
    expect(typeof body.id, `${what}: id`).toBe('string');
    expect(Number.isInteger(body.version), `${what}: version`).toBe(true);
    expect(body.value && typeof body.value, `${what}: value`).toBe('object');
  }
  /** Puts `n` valid rows for `owner` straight into the table with one statement (as the L1 store test does). */
  async function fill(k, owner, n) {
    const info = (await env.DB.prepare(`PRAGMA table_info(${k.table})`).all()).results;
    const typeOf = (c) => String(info.find((x) => x.name === c)?.type || '').toUpperCase();
    const stamp = (c) =>
      typeOf(c).includes('INT') ? '(1000000 + i)' : "printf('2020-01-01T00:00:%02d.%03dZ', i / 1000, i % 1000)";
    const extraCols = Object.keys(k.extra);
    const sql =
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) ` +
      `INSERT INTO ${k.table} (id, owner, name, ${extraCols.join(', ')}, data, version, created_at, updated_at) ` +
      `SELECT ?2 || i, ?3, 'Filler ' || i, ${extraCols.map((c) => k.extra[c]).join(', ')}, ?4, 1, ${stamp('created_at')}, ${stamp('updated_at')} FROM n`;
    await env.DB.prepare(sql)
      .bind(n, `${k.prefix}_fill_${crypto.randomUUID().slice(0, 8)}_`, owner, JSON.stringify({ v: 1, ...k.minimal }))
      .run();
  }

  test(`the h3-${site} project runs the table app on ${site}: APP=table, DB bound`, () => {
    expect(env.SITE).toBe(site);
    expect(env.APP).toBe('table');
    expect(env.ORIGIN).toBe(ORIGIN);
    expect(env.DB).toBeTruthy();
  });

  // ============================================================ H3-AC1 the L-Routes, per kind
  for (const k of KINDS) {
    describe(`H3-AC1 ${k.kind} (${site})`, () => {
      test(`H3-AC1 ${k.kind}: POST creates (201 { id, version 1, value }), the row is the caller's, in D1`, async () => {
        const name = tag('Made');
        const r = await call('POST', `/api/library/${k.kind}`, { body: k.make({ name }) });
        expect(r.status, r.text).toBe(201);
        okRecord(r.json, 'POST');
        expect(r.json.id).toMatch(ID_RE(k.prefix));
        expect(r.json.version).toBe(1);
        expect(r.json.value.name).toBe(name);
        expect(r.json.value).not.toHaveProperty('owner');
        const row = await rowOf(k, r.json.id);
        expect(row, 'the D1 row').toBeTruthy();
        expect(row.owner).toBe(GM);
        expect(row.name).toBe(name);
        expect(row.version).toBe(1);
      });

      test(`H3-AC1 ${k.kind}: a minimal record is stored normalised by the store (defaults filled)`, async () => {
        const name = tag(k.minimal.name);
        const body = await create(k, { v: 1, ...k.minimal, name });
        okRecord(body, 'POST minimal');
        expect(body.value.name).toBe(name);
        const got = await call('GET', `/api/library/${k.kind}/${body.id}`);
        expect(got.json.value).toEqual(body.value);
        if (k.kind === 'monsters') {
          expect(body.value.size).toBe(4);
          expect(body.value.level).toBe(1);
          expect(body.value.hb).toEqual({ slots: 1, each: 1 });
        }
      });

      test(`H3-AC1 ${k.kind}: GET /<id> answers the record (200 { id, version, value, updated })`, async () => {
        const made = await create(k, k.make({ name: tag('Got') }));
        const r = await call('GET', `/api/library/${k.kind}/${made.id}`);
        expect(r.status).toBe(200);
        okRecord(r.json, 'GET one');
        expect(r.json.id).toBe(made.id);
        expect(r.json.version).toBe(1);
        expect(r.json.value).toEqual(made.value);
        expect(r.json).toHaveProperty('updated');
      });

      test(`H3-AC1 ${k.kind}: GET lists the caller's rows newest first ({ items, cursor })`, async () => {
        const a = await create(k, k.make({ name: tag('First') }));
        await new Promise((res) => setTimeout(res, 20));
        const b = await create(k, k.make({ name: tag('Second') }));
        const r = await call('GET', `/api/library/${k.kind}?limit=100`);
        expect(r.status).toBe(200);
        expect(Array.isArray(r.json.items)).toBe(true);
        expect(r.json.cursor === null || typeof r.json.cursor === 'string').toBe(true);
        for (const it of r.json.items) okRecord(it, 'list item');
        const ids = r.json.items.map((x) => x.id);
        expect(ids).toContain(a.id);
        expect(ids).toContain(b.id);
        expect(ids.indexOf(b.id)).toBeLessThan(ids.indexOf(a.id));
      });

      test(`H3-AC1 ${k.kind}: PUT { version, value } updates (200, version + 1); D1 holds the new value`, async () => {
        const made = await create(k, k.make({ name: tag('Before') }));
        const name = tag('After');
        const r = await call('PUT', `/api/library/${k.kind}/${made.id}`, {
          body: { version: 1, value: k.make({ name }) },
        });
        expect(r.status, r.text).toBe(200);
        okRecord(r.json, 'PUT');
        expect(r.json.id).toBe(made.id);
        expect(r.json.version).toBe(2);
        expect(r.json.value.name).toBe(name);
        const row = await rowOf(k, made.id);
        expect(row.version).toBe(2);
        expect(row.name).toBe(name);
        expect((await call('GET', `/api/library/${k.kind}/${made.id}`)).json.value.name).toBe(name);
      });

      test(`H3-AC3 ${k.kind}: PUT with a stale version is 409 stale and changes nothing`, async () => {
        const made = await create(k, k.make({ name: tag('Kept') }));
        const first = await call('PUT', `/api/library/${k.kind}/${made.id}`, {
          body: { version: 1, value: k.make({ name: 'Edit One' }) },
        });
        expect(first.status).toBe(200);
        const r = await call('PUT', `/api/library/${k.kind}/${made.id}`, {
          body: { version: 1, value: k.make({ name: 'Edit Two' }) },
        });
        expect(r.status).toBe(409);
        expect(r.json).toMatchObject({ error: 'stale' });
        const row = await rowOf(k, made.id);
        expect(row.version).toBe(2);
        expect(row.name).toBe('Edit One');
      });

      test(`H3-AC1 ${k.kind}: DELETE removes (204, empty body); then GET, PUT and DELETE are 404`, async () => {
        const made = await create(k, k.make({ name: tag('Gone') }));
        const r = await call('DELETE', `/api/library/${k.kind}/${made.id}`);
        expect(r.status).toBe(204);
        expect(r.text).toBe('');
        expect(await rowOf(k, made.id)).toBeUndefined();
        const g = await call('GET', `/api/library/${k.kind}/${made.id}`);
        expect(g.status).toBe(404);
        expect(g.json).toMatchObject({ error: 'not_found' });
        const p = await call('PUT', `/api/library/${k.kind}/${made.id}`, {
          body: { version: 1, value: k.make() },
        });
        expect(p.status).toBe(404);
        expect(p.json).toMatchObject({ error: 'not_found' });
        expect((await call('DELETE', `/api/library/${k.kind}/${made.id}`)).status).toBe(404);
      });

      test(`H3-AC3 ${k.kind}: an invalid record is 400 { error: invalid, errors } and nothing is written`, async () => {
        const before = await count(k, GM);
        const r = await call('POST', `/api/library/${k.kind}`, { body: k.bad() });
        expect(r.status).toBe(400);
        expect(r.json.error).toBe('invalid');
        expect(Array.isArray(r.json.errors) && r.json.errors.length > 0, r.text).toBe(true);
        for (const e of r.json.errors) {
          expect(typeof e.path).toBe('string');
          expect(typeof e.code).toBe('string');
        }
        expect(await count(k, GM)).toBe(before);
        // An invalid update is refused the same way and the row keeps its version.
        const made = await create(k, k.make({ name: tag('Valid') }));
        const u = await call('PUT', `/api/library/${k.kind}/${made.id}`, { body: { version: 1, value: k.bad() } });
        expect(u.status).toBe(400);
        expect(u.json.error).toBe('invalid');
        expect(Array.isArray(u.json.errors)).toBe(true);
        expect((await rowOf(k, made.id)).version).toBe(1);
      });

      test(`H3-AC3 ${k.kind}: a client-sent id or owner is refused (400 invalid), never stored`, async () => {
        const before = await count(k, GM2);
        for (const extra of [{ owner: GM2 }, { id: `${k.prefix}_${'b'.repeat(20)}` }]) {
          const r = await call('POST', `/api/library/${k.kind}`, { body: { ...k.make(), ...extra } });
          expect(r.status, JSON.stringify(extra)).toBe(400);
          expect(r.json.error).toBe('invalid');
        }
        expect(await count(k, GM2)).toBe(before);
        expect(await rowOf(k, `${k.prefix}_${'b'.repeat(20)}`)).toBeUndefined();
      });

      test(`H3-AC3 ${k.kind}: past the per-GM cap (${k.cap}) POST is 409 limit; another GM still creates`, async () => {
        await q(`DELETE FROM ${k.table} WHERE owner = ?`, CAP_GM);
        await fill(k, CAP_GM, k.cap - 1);
        expect(await count(k, CAP_GM)).toBe(k.cap - 1);
        await create(k, k.make({ name: tag('Last') }), CAP_GM);
        const r = await call('POST', `/api/library/${k.kind}`, {
          email: CAP_GM,
          body: k.make({ name: 'One Too Many' }),
        });
        expect(r.status).toBe(409);
        expect(r.json).toMatchObject({ error: 'limit' });
        expect(await count(k, CAP_GM)).toBe(k.cap);
        await create(k, k.make({ name: tag('Not capped') }), GM2);
        await q(`DELETE FROM ${k.table} WHERE owner = ?`, CAP_GM);
      });
    });
  }

  // ============================================================ H3-AC1 paging, paths, methods
  describe(`H3-AC1 list paging and paths (${site})`, () => {
    test('H3-AC1 GET ?limit=2 pages with the opaque cursor, without losing or repeating a row', async () => {
      const k = KINDS[3];
      await q(`DELETE FROM ${k.table} WHERE owner = ?`, CAP_GM);
      await fill(k, CAP_GM, 5);
      const seen = [];
      let cursor = null;
      let pages = 0;
      do {
        const path = `/api/library/loot?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const r = await call('GET', path, { email: CAP_GM });
        expect(r.status, r.text).toBe(200);
        expect(r.json.items.length).toBeLessThanOrEqual(2);
        seen.push(...r.json.items.map((x) => x.id));
        cursor = r.json.cursor;
        pages++;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
      // limit defaults to 50 (no query) and is at most 100.
      const all = await call('GET', '/api/library/loot', { email: CAP_GM });
      expect(all.status).toBe(200);
      expect(all.json.items).toHaveLength(5);
      expect(all.json.cursor).toBe(null);
      for (const odd of ['0', '101', '-5', 'abc', '2.5']) {
        const r = await call('GET', `/api/library/loot?limit=${odd}`, { email: CAP_GM });
        if (r.status === 200) {
          expect(r.json.items.length, `limit=${odd}`).toBeGreaterThanOrEqual(1);
          expect(r.json.items.length, `limit=${odd}`).toBeLessThanOrEqual(100);
        } else {
          expect(r.status, `limit=${odd}`).toBe(400);
          expect(r.json.error).toBe('invalid');
        }
      }
      await q(`DELETE FROM ${k.table} WHERE owner = ?`, CAP_GM);
    });

    test('H3-AC1 unknown kinds and malformed paths are 404 for a GM, and write nothing', async () => {
      for (const path of [
        '/api/library',
        '/api/library/',
        '/api/library/dragons',
        '/api/library/Monsters',
        '/api/library/loot_tables',
        `/api/library/monsters/m_${'a'.repeat(20)}/extra`,
        '/api/library/monsters/%2e%2e',
        '/api/library/monsters/..%2fitems',
        `/api/library/monsters/m_${'z'.repeat(20)}`,
        "/api/library/monsters/' OR 1=1 --",
      ]) {
        const r = await call('GET', path);
        expect(r.status, path).toBe(404);
        expect(typeof r.json?.error, path).toBe('string');
      }
      const before = await count(KINDS[0], GM);
      expect((await call('POST', '/api/library/dragons', { body: monster() })).status).toBe(404);
      expect(await count(KINDS[0], GM)).toBe(before);
    });

    test('H3-AC1 R5 OPTIONS is 405; methods the L-Routes do not list are refused (404 or 405) and change nothing', async () => {
      const made = await create(KINDS[0], monster({ name: tag('Method') }));
      const opt = await call('OPTIONS', '/api/library/monsters');
      expect(opt.status).toBe(405);
      const opt2 = await call('OPTIONS', `/api/library/monsters/${made.id}`);
      expect(opt2.status).toBe(405);
      const before = await count(KINDS[0], GM);
      for (const [method, path, body] of [
        ['PATCH', `/api/library/monsters/${made.id}`, { version: 1, value: monster({ name: 'Patched' }) }],
        ['POST', `/api/library/monsters/${made.id}`, monster({ name: 'Posted' })],
        ['PUT', '/api/library/monsters', { version: 1, value: monster({ name: 'Put' }) }],
        ['DELETE', '/api/library/monsters', undefined],
      ]) {
        const r = await call(method, path, { body });
        expect([404, 405], `${method} ${path}`).toContain(r.status);
      }
      expect(await count(KINDS[0], GM)).toBe(before);
      const row = await rowOf(KINDS[0], made.id);
      expect(row.version).toBe(1);
      expect(row.name).toBe(made.value.name);
    });

    test('H3-AC1 the routes go through libraryStore(env.DB, email): rows made by the store are served, and back', async () => {
      const s = libraryStore(env.DB, GM);
      const viaStore = await s.items.create(item({ name: tag('Store Made') }));
      expect(viaStore.ok, JSON.stringify(viaStore)).toBe(true);
      const g = await call('GET', `/api/library/items/${viaStore.value.id}`);
      expect(g.status).toBe(200);
      expect(g.json.value).toEqual(viaStore.value.value);
      const viaApi = await create(KINDS[1], item({ name: tag('Api Made') }));
      const back = await s.items.get(viaApi.id);
      expect(back.ok).toBe(true);
      expect(back.value.value).toEqual(viaApi.value);
      const other = await libraryStore(env.DB, GM2).items.get(viaApi.id);
      expect(other.ok).toBe(false);
      expect(other.code).toBe('not_found');
    });

    test("H3-AC1 a name like x'); DROP TABLE monsters; -- is stored and served as text", async () => {
      const name = "x'); DROP TABLE monsters; --";
      const made = await create(KINDS[0], monster({ name }));
      expect(made.value.name).toBe(name);
      expect((await call('GET', `/api/library/monsters/${made.id}`)).json.value.name).toBe(name);
      expect((await rowOf(KINDS[0], made.id)).name).toBe(name);
      expect((await q("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'monsters'")).length).toBe(1);
    });
  });

  // ============================================================ H3-AC2 who, and owner isolation
  describe(`H3-AC2 GM list and owner (${site})`, () => {
    test('H3-AC2 a signed-in email not on GM_EMAILS gets 403 on every L-Route, and nothing is written', async () => {
      const made = await create(KINDS[0], monster({ name: tag('Players Cannot') }));
      const player = 'player-h3@example.test';
      const before = (await q('SELECT COUNT(*) AS n FROM monsters'))[0].n;
      for (const [method, path, body] of [
        ['GET', '/api/library/monsters'],
        ['GET', `/api/library/monsters/${made.id}`],
        ['POST', '/api/library/monsters', monster({ name: 'Player Mob' })],
        ['PUT', `/api/library/monsters/${made.id}`, { version: 1, value: monster({ name: 'Player Edit' }) }],
        ['DELETE', `/api/library/monsters/${made.id}`],
        ['GET', '/api/library/items'],
        ['POST', '/api/library/loot', loot()],
      ]) {
        const r = await call(method, path, { email: player, body });
        expect(r.status, `${method} ${path}`).toBe(403);
        expect(typeof r.json?.error, `${method} ${path}`).toBe('string');
        expect(r.text).not.toContain('Players Cannot');
      }
      expect((await q('SELECT COUNT(*) AS n FROM monsters'))[0].n).toBe(before);
      expect(await q('SELECT 1 FROM monsters WHERE owner = ?', player)).toEqual([]);
      const row = await rowOf(KINDS[0], made.id);
      expect(row.version).toBe(1);
    });

    test('H3-AC2 (E3) no Access token or an invalid one: 403 on the L-Routes', async () => {
      for (const jwt of [undefined, '', 'a.b.c', await token(KEY, 'another-audience', { email: GM })]) {
        const r1 = await call('GET', '/api/library/monsters', { email: null, jwt });
        expect(r1.status).toBe(403);
        const r2 = await call('POST', '/api/library/monsters', { email: null, jwt, body: monster() });
        expect(r2.status).toBe(403);
      }
    });

    test('H3-AC2 env: GM_EMAILS missing or empty: 403 for every email (fails closed)', async () => {
      for (const over of [{ GM_EMAILS: undefined }, { GM_EMAILS: '' }, { GM_EMAILS: ' , ' }]) {
        for (const [method, body] of [
          ['GET', undefined],
          ['POST', JSON.stringify(monster({ name: 'No List' }))],
        ]) {
          const headers = new Headers({ 'Cf-Access-Jwt-Assertion': await jwtFor(GM) });
          if (method !== 'GET') {
            headers.set('Origin', ORIGIN);
            headers.set('Content-Type', 'application/json');
          }
          const ctx = createExecutionContext();
          const res = await worker.fetch(
            new Request(`${ORIGIN}/api/library/monsters`, { method, headers, body }),
            { ...env, ...over },
            ctx,
          );
          await waitOnExecutionContext(ctx);
          assertE1(res, site, `${method} /api/library/monsters`);
          await bodyText(res, method);
          expect(res.status, `${JSON.stringify(over)} ${method}`).toBe(403);
        }
      }
      expect(await q("SELECT 1 FROM monsters WHERE name = 'No List'")).toEqual([]);
    });

    test('H3-AC2 the owner is the Access email trimmed and lower-cased; the match with GM_EMAILS ignores case', async () => {
      const name = tag('Case Mob');
      const made = await create(KINDS[0], monster({ name }), '  Gm@EXAMPLE.test ');
      expect((await rowOf(KINDS[0], made.id)).owner).toBe(GM);
      const g = await call('GET', `/api/library/monsters/${made.id}`, { email: GM });
      expect(g.status).toBe(200);
      expect(g.json.value.name).toBe(name);
      const made2 = await create(KINDS[1], item({ name: tag('Case Lamp') }), 'SECOND-GM@example.TEST');
      expect((await rowOf(KINDS[1], made2.id)).owner).toBe(GM2);
      expect(await q('SELECT 1 FROM monsters WHERE owner <> lower(owner)')).toEqual([]);
    });

    for (const k of KINDS) {
      test(`H3-AC2 ${k.kind}: one GM never reads or changes another's rows (404), and never lists them`, async () => {
        const mine = await create(k, k.make({ name: tag('Mine') }), GM);
        const theirs = await create(k, k.make({ name: tag('Theirs') }), GM2);
        // GET, PUT, DELETE of the other GM's row: 404 not_found, row unchanged.
        const g = await call('GET', `/api/library/${k.kind}/${mine.id}`, { email: GM2 });
        expect(g.status).toBe(404);
        expect(g.json).toMatchObject({ error: 'not_found' });
        expect(g.text).not.toContain(mine.value.name);
        const p = await call('PUT', `/api/library/${k.kind}/${mine.id}`, {
          email: GM2,
          body: { version: 1, value: k.make({ name: 'Hijacked' }) },
        });
        expect(p.status).toBe(404);
        expect(p.json).toMatchObject({ error: 'not_found' });
        const d = await call('DELETE', `/api/library/${k.kind}/${mine.id}`, { email: GM2 });
        expect(d.status).toBe(404);
        const row = await rowOf(k, mine.id);
        expect(row.owner).toBe(GM);
        expect(row.version).toBe(1);
        expect(row.name).toBe(mine.value.name);
        // Lists: each GM sees only its own rows, also when following the other GM's cursor.
        const l1 = await call('GET', `/api/library/${k.kind}?limit=100`, { email: GM });
        const l2 = await call('GET', `/api/library/${k.kind}?limit=100`, { email: GM2 });
        expect(l1.json.items.map((x) => x.id)).toContain(mine.id);
        expect(l1.json.items.map((x) => x.id)).not.toContain(theirs.id);
        expect(l2.json.items.map((x) => x.id)).toContain(theirs.id);
        expect(l2.json.items.map((x) => x.id)).not.toContain(mine.id);
        for (const it of l2.json.items) expect((await rowOf(k, it.id)).owner).toBe(GM2);
        const page = await call('GET', `/api/library/${k.kind}?limit=1`, { email: GM });
        if (page.json.cursor) {
          const r = await call(
            'GET',
            `/api/library/${k.kind}?limit=100&cursor=${encodeURIComponent(page.json.cursor)}`,
            {
              email: GM2,
            },
          );
          if (r.status === 200) for (const it of r.json.items) expect((await rowOf(k, it.id)).owner).toBe(GM2);
          else expect([400, 404]).toContain(r.status);
        }
        // A player (not on the list) gets 403, not the row, even with the id.
        const pl = await call('GET', `/api/library/${k.kind}/${mine.id}`, { email: 'nosy-h3@example.test' });
        expect(pl.status).toBe(403);
      });
    }
  });

  // ============================================================ H3-AC3 bodies and Origin
  describe(`H3-AC3 bodies and Origin (${site})`, () => {
    test('H3-AC3 a wrong or missing Origin on POST, PUT and DELETE is 403 origin, before anything is written', async () => {
      const made = await create(KINDS[0], monster({ name: tag('Origin Kept') }));
      const before = await count(KINDS[0], GM);
      for (const origin of [
        null,
        'https://dm.dcc.joedalton.us',
        OTHER_ORIGIN,
        `${ORIGIN}/`,
        `${ORIGIN}:443`,
        'null',
        ORIGIN.replace('https:', 'http:'),
      ]) {
        for (const [method, path, body] of [
          ['POST', '/api/library/monsters', monster({ name: 'Cross Site' })],
          ['PUT', `/api/library/monsters/${made.id}`, { version: 1, value: monster({ name: 'Cross Site' }) }],
          ['DELETE', `/api/library/monsters/${made.id}`, undefined],
        ]) {
          const r = await call(method, path, { origin, body });
          expect(r.status, `${method} Origin ${origin}`).toBe(403);
          expect(r.json, `${method} Origin ${origin}`).toMatchObject({ error: 'origin' });
        }
      }
      expect(await count(KINDS[0], GM)).toBe(before);
      const row = await rowOf(KINDS[0], made.id);
      expect(row.version).toBe(1);
      expect(row.name).toBe(made.value.name);
    });

    test('H3-AC3 JSON only: a body without Content-Type application/json is 415, nothing written', async () => {
      const made = await create(KINDS[0], monster({ name: tag('Ctype Kept') }));
      const before = await count(KINDS[0], GM);
      for (const ctype of [
        null,
        'text/plain',
        'application/x-www-form-urlencoded',
        'multipart/form-data; boundary=x',
      ]) {
        const r = await call('POST', '/api/library/monsters', { ctype, body: monster({ name: 'Wrong Type' }) });
        expect(r.status, `POST ${ctype}`).toBe(415);
        const u = await call('PUT', `/api/library/monsters/${made.id}`, {
          ctype,
          body: { version: 1, value: monster({ name: 'Wrong Type' }) },
        });
        expect(u.status, `PUT ${ctype}`).toBe(415);
      }
      expect(await count(KINDS[0], GM)).toBe(before);
      expect((await rowOf(KINDS[0], made.id)).version).toBe(1);
      // R3: a charset parameter is still JSON.
      const ok = await call('POST', '/api/library/monsters', {
        ctype: 'application/json; charset=utf-8',
        body: monster({ name: tag('Charset') }),
      });
      expect(ok.status).toBe(201);
    });

    test('H3-AC3 R3 a body that is not JSON, or JSON that is not an object, is 400 invalid; nothing written', async () => {
      const made = await create(KINDS[3], loot({ name: tag('Json Kept') }));
      const before = await count(KINDS[3], GM);
      for (const body of ['{', 'not json', '', 'null', '[]', '"a string"', '42', '{"v":1,"name":"Rust Drops",}']) {
        const r = await call('POST', '/api/library/loot', { body });
        expect(r.status, `POST ${JSON.stringify(body)}`).toBe(400);
        expect(r.json?.error).toBe('invalid');
      }
      for (const body of [
        '{',
        'null',
        '[]',
        JSON.stringify(loot()),
        JSON.stringify({ value: loot() }),
        JSON.stringify({ version: '1', value: loot() }),
        JSON.stringify({ version: 1.5, value: loot() }),
        JSON.stringify({ version: 1, value: loot(), extra: true }),
        JSON.stringify({ version: 1 }),
      ]) {
        const r = await call('PUT', `/api/library/loot/${made.id}`, { body });
        expect(r.status, `PUT ${body.slice(0, 60)}`).toBe(400);
        expect(r.json?.error).toBe('invalid');
      }
      expect(await count(KINDS[3], GM)).toBe(before);
      expect((await rowOf(KINDS[3], made.id)).version).toBe(1);
    });

    test('H3-AC3 R4 a body of 16,384 bytes is accepted; 16,385 bytes is 413 and nothing is written', async () => {
      const k = KINDS[3];
      const name = tag('Big Table');
      const base = JSON.stringify(loot({ name }));
      const exact = base + ' '.repeat(KIB16 - new TextEncoder().encode(base).length);
      expect(new TextEncoder().encode(exact).length).toBe(KIB16);
      const ok = await call('POST', '/api/library/loot', { body: exact });
      expect(ok.status, ok.text).toBe(201);
      const before = await count(k, GM);
      const over = `${exact} `;
      const r = await call('POST', '/api/library/loot', { body: over });
      expect(r.status).toBe(413);
      // A valid record that is itself over 16 KiB (50 entries of long text) is refused by size, not stored.
      const huge = loot({
        name: tag('Huge Table'),
        entries: Array.from({ length: 50 }, (_, i) => ({ text: `${i} ${'z'.repeat(400)}`, weight: 1 })),
      });
      expect(JSON.stringify(huge).length).toBeGreaterThan(KIB16);
      const h = await call('POST', '/api/library/loot', { body: huge });
      expect(h.status).toBe(413);
      // PUT has the same limit.
      const made = await create(k, loot({ name: tag('Put Size') }));
      const p = await call('PUT', `/api/library/loot/${made.id}`, { body: { version: 1, value: huge } });
      expect(p.status).toBe(413);
      expect(await count(k, GM)).toBe(before + 1);
      expect((await rowOf(k, made.id)).version).toBe(1);
    });

    test('H3-AC3 R4 a streamed body (no Content-Length) over 16 KiB is 413 and nothing is written', async () => {
      const k = KINDS[3];
      const before = await count(k, GM);
      const name = tag('Streamed');
      const text = JSON.stringify(loot({ name })) + ' '.repeat(KIB16 + 10);
      const bytes = new TextEncoder().encode(text);
      const stream = new ReadableStream({
        start(c) {
          for (let i = 0; i < bytes.length; i += 1024) c.enqueue(bytes.slice(i, i + 1024));
          c.close();
        },
      });
      const r = await call('POST', '/api/library/loot', { body: stream });
      expect(r.status).toBe(413);
      expect(await count(k, GM)).toBe(before);
      expect(await q('SELECT 1 FROM loot_tables WHERE name = ?', name)).toEqual([]);
    });

    test('H3-AC3 every L-Route response is no-store with no Access-Control-* header (checked in req) and JSON', async () => {
      const made = await create(KINDS[0], monster({ name: tag('Headers') }));
      for (const [method, path, body, email] of [
        ['GET', '/api/library/monsters'],
        ['GET', `/api/library/monsters/${made.id}`],
        ['GET', `/api/library/monsters/m_${'q'.repeat(20)}`],
        ['GET', '/api/library/monsters', undefined, 'player-h3@example.test'],
        ['POST', '/api/library/monsters', monster({ kind: 'dragon' })],
      ]) {
        const r = await call(method, path, { body, email });
        expect(r.res.headers.get('Cache-Control'), `${method} ${path}`).toBe('no-store, no-transform');
        expect(r.res.headers.get('Content-Type') || '', `${method} ${path}`).toMatch(/^application\/json/);
      }
    });
  });

  // ============================================================ H3-AC4 the page
  describe(`H3-AC4 /library/ (${site})`, () => {
    test('H3-AC4 /library/ on the table app serves the API-store page (dist/site/library/table.html)', async () => {
      const want = await file('/library/table.html');
      expect(want.status, 'dist/site/library/table.html exists (node build.mjs)').toBe(200);
      expect(want.text).toMatch(/<meta name="dcc-library" content="api"/);
      for (const path of ['/library/']) {
        const r = await call('GET', path);
        expect(r.status, path).toBe(200);
        expect(r.res.headers.get('Content-Type') || '').toMatch(/^text\/html/);
        expect(r.text, path).toMatch(/<meta name="dcc-library" content="api"/);
        expect(r.text).toBe(want.text);
      }
      for (const path of ['/library/page.js', '/library/stores.js', '/library/library.css']) {
        const r = await call('GET', path);
        expect(r.status, path).toBe(200);
        expect(r.text).toBe((await file(path)).text);
      }
    });
  });
}
