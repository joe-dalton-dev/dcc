// SPEC U4-AC2..AC5 and U6-AC1 (the reading of `unspent`): the character routes on the table app, in the Workers
// runtime (project `h2`: SITE=table, APP=table, behind Access, the real Party object, a local D1 with the repository's
// migrations). Helpers and readings R1..R12 are in ./h2.mjs; also:
//   UR1 "placing" is stored as the party id: GET /api/characters lists an unplaced row's `placing` as that id (a
//       string equal to it; a test accepts any JSON that contains the id, so an object { partyId } also passes).
//   UR2 (amended by U8-AC1) A GM of a party may place a character there as a player may: 200, no 409 `gm`. A repeat `placing` for the same party answers 200 again (it is "Finish joining").
//   UR3 `updated` is a non-empty string; `level` and `unspent` are integers; `unspent` is 0 when the mirrored record
//       has no `unspent`. The mirror's shape is the object's own (R6, R10): { version, name, crawlers: [{ rec, ver,
//       claimed, player }] }, `rec.state.level`; the seeded rows in this file follow it.
//   UR4 `party` in `placed` and `open` is the party's name from D1 (`parties.name`).
//   UR5 The audit row for `placing` has action `character_use`, party_id = the party; its `detail` holds no code and
//       no email (the actor_email column may hold the caller, as for `join_code`, J1-AC6/JT2).
// Run: node build.mjs && npx vitest run --project h2 tests/workers/h2/u4-characters.test.mjs
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { DCCSamples } from '../../../dist/lib/dcc-rules.mjs';
import {
  ORIGIN,
  assign,
  call,
  connect,
  counted,
  deleteParty,
  direct,
  env,
  eventually,
  exchange,
  fresh,
  newParty,
  q,
  removeMember,
  useAccess,
} from './h2.mjs';
import { captureConsole, restoreConsole } from '../j1-shared.mjs';
import { closeAll } from '../helpers.mjs';

const GM = 'gm-chars@example.test';
const CODES = DCCSamples.codes();
const KiB = 1024;
const j = (o) => JSON.stringify(o);

beforeAll(() => useAccess('kid-u4-characters'));
afterEach(() => restoreConsole());
afterAll(() => vi.restoreAllMocks());

/** POST /api/characters as `email`; returns the answer. */
const create = (email, code = CODES[0], over = {}) =>
  call('POST', '/api/characters', { email, body: j({ code }), ...over });
const list = (email) => call('GET', '/api/characters', { email });
const one = (email, id) => call('GET', `/api/characters/${id}`, { email });
const placing = (email, id, partyId, over = {}) =>
  call('POST', `/api/characters/${id}/placing`, { email, body: j({ partyId }), ...over });
async function made(email, code = CODES[0]) {
  const r = await create(email, code);
  expect(r.status, `create: ${r.text}`).toBe(201);
  return r.json;
}

/** A party with `gm`, and `player` joined by the invite. */
async function partyWithPlayer(gm = GM, player = fresh('up')) {
  const p = await newParty(gm);
  expect((await exchange(p.partyId, player, p.invite)).status).toBe(200);
  return { ...p, player };
}

/** A party and its mirror rows written by hand (so level and unspent can be set); the Party object is not involved. */
async function seeded({ name = 'Seeded table', gm = 'sgm@example.test', players = {}, crawlers = [] }) {
  const id = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const emails = [gm, ...Object.keys(players)];
  for (const e of emails) await env.DB.prepare('INSERT OR IGNORE INTO users (email) VALUES (?)').bind(e).run();
  await env.DB.prepare(
    "INSERT INTO parties (id, name, owner_email, updated_at) VALUES (?, ?, ?, '2031-01-01 12:00:00')",
  )
    .bind(id, name, gm)
    .run();
  await env.DB.prepare("INSERT INTO party_members (party_id, email, role, added_at) VALUES (?, ?, 'gm', '2031-01-01')")
    .bind(id, gm)
    .run();
  for (const e of Object.keys(players)) {
    await env.DB.prepare(
      "INSERT INTO party_members (party_id, email, role, added_at) VALUES (?, ?, 'player', '2031-01-01')",
    )
      .bind(id, e)
      .run();
  }
  const state = {
    version: 3,
    name,
    crawlers: crawlers.map((c) => ({
      rec: {
        id: c.id,
        identity: { name: c.name },
        state: { level: c.level ?? 1, ...(c.unspent === undefined ? {} : { unspent: c.unspent }) },
      },
      ver: 1,
      claimed: !!c.player,
      player: c.player || '',
    })),
  };
  await env.DB.prepare(
    "INSERT INTO party_state (party_id, version, state, updated_at) VALUES (?, 3, ?, '2031-01-01 12:00:00')",
  )
    .bind(id, j(state))
    .run();
  return id;
}

// ================================================================ U4-AC2 access and scoping
describe('U4-AC2 behind Access, exact Origin, JSON only', () => {
  const ROUTES = [
    ['GET', '/api/characters'],
    ['POST', '/api/characters', j({ code: CODES[0] })],
    ['GET', '/api/characters/abc'],
    ['PUT', '/api/characters/abc', j({ code: CODES[0] })],
    ['DELETE', '/api/characters/abc'],
    ['POST', '/api/characters/abc/placing', j({ partyId: 'a'.repeat(64) })],
  ];

  test('U4-AC2 no Access token: 403 on every route, before any D1 or object call', async () => {
    for (const [method, path, body] of ROUTES) {
      const spy = counted();
      const r = await direct(method, path, {
        jwt: '',
        headers: method === 'GET' ? {} : { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body,
        over: spy.over,
      });
      expect([r.status, `${method} ${path}`]).toEqual([403, `${method} ${path}`]);
      expect(spy.seen.db).toEqual([]);
      expect(spy.seen.party).toEqual([]);
    }
  });

  test('U4-AC2 a wrong or missing Origin on a state-changing route: 403 origin, before any D1 or object call', async () => {
    const who = fresh('uo');
    const c = await made(who);
    for (const origin of ['https://evil.example', 'https://demo.example', `${ORIGIN}/`, null]) {
      for (const [method, path, body] of [
        ['POST', '/api/characters', j({ code: CODES[1] })],
        ['PUT', `/api/characters/${c.id}`, j({ code: CODES[1] })],
        ['DELETE', `/api/characters/${c.id}`, undefined],
        ['POST', `/api/characters/${c.id}/placing`, j({ partyId: 'a'.repeat(64) })],
      ]) {
        const spy = counted();
        const headers = { 'Content-Type': 'application/json' };
        if (origin) headers.Origin = origin;
        const r = await direct(method, path, { email: who, headers, body, over: spy.over });
        expect([r.status, r.json], `${method} ${path} with Origin ${origin}`).toEqual([403, { error: 'origin' }]);
        expect(spy.seen.db, `${method} ${path}: no D1 call`).toEqual([]);
        expect(spy.seen.party).toEqual([]);
      }
    }
    expect((await one(who, c.id)).json.code).toBe(CODES[0]);
  });

  test('U4-AC2 a body that is not JSON: 415 on POST, PUT and placing', async () => {
    const who = fresh('uj');
    const c = await made(who);
    for (const [method, path] of [
      ['POST', '/api/characters'],
      ['PUT', `/api/characters/${c.id}`],
      ['POST', `/api/characters/${c.id}/placing`],
    ]) {
      const r = await call(method, path, {
        email: who,
        headers: { 'Content-Type': 'text/plain' },
        body: j({ code: CODES[0] }),
      });
      expect(r.status, `${method} ${path}`).toBe(415);
    }
  });

  test('U4-AC2 the answers carry no CORS header and are no-store', async () => {
    const who = fresh('uc');
    const r = await list(who);
    expect(r.status).toBe(200);
    expect(r.res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(r.res.headers.get('Cache-Control')).toBe('no-store, no-transform');
  });
});

// ================================================================ U4-AC2 create, read, replace, delete
describe('U4-AC2 POST, GET, PUT, DELETE', () => {
  test('U4-AC2 POST accepts a DCC5 code: 201 exactly { id, name }; GET returns exactly { id, name, code }', async () => {
    const who = fresh('ucr');
    const r = await create(who, CODES[0]);
    expect(r.status, r.text).toBe(201);
    expect(Object.keys(r.json).sort()).toEqual(['id', 'name']);
    expect(r.json.id).toEqual(expect.any(String));
    expect(r.json.name.length).toBeGreaterThan(0);
    const g = await one(who, r.json.id);
    expect(g.status).toBe(200);
    expect(g.json).toEqual(
      { id: r.json.id, name: r.json.name, code: CODES[0], placing: null } /* S2: placing always present */,
    );
    expect(g.res.headers.get('Cache-Control')).toBe('no-store, no-transform');
  });

  test('U4-AC2 the list holds only my own characters, unplaced, each { id, name, updated }', async () => {
    const a = fresh('ula');
    const b = fresh('ulb');
    const ca = await made(a, CODES[0]);
    const cb = await made(b, CODES[1]);
    const la = (await list(a)).json;
    expect(Object.keys(la).sort()).toEqual(['open', 'placed', 'unplaced']);
    expect(la.unplaced.map((x) => x.id)).toEqual([ca.id]);
    expect(Object.keys(la.unplaced[0]).sort()).toEqual(['id', 'name', 'updated']);
    expect(la.unplaced[0].name).toBe(ca.name);
    expect(la.unplaced[0].updated).toEqual(expect.any(String));
    expect(la.placed).toEqual([]);
    expect(la.open).toEqual([]);
    expect((await list(b)).json.unplaced.map((x) => x.id)).toEqual([cb.id]);
    expect(JSON.stringify(la), 'no code and no other owner in the list').not.toContain(CODES[0]);
  });

  test("U4-AC2 another person's id answers 404 on GET, PUT, DELETE and placing, and nothing changes", async () => {
    const owner = fresh('uow');
    const other = fresh('uot');
    const c = await made(owner);
    const p = await partyWithPlayer(GM, other);
    for (const [method, path, body] of [
      ['GET', `/api/characters/${c.id}`],
      ['PUT', `/api/characters/${c.id}`, j({ code: CODES[1] })],
      ['DELETE', `/api/characters/${c.id}`],
      ['POST', `/api/characters/${c.id}/placing`, j({ partyId: p.partyId })],
    ]) {
      const r = await call(method, path, { email: other, body });
      expect(r.status, `${method} ${path}`).toBe(404);
      expect(r.text).not.toContain(CODES[0]);
    }
    const g = await one(owner, c.id);
    expect(g.json).toEqual({ id: c.id, name: c.name, code: CODES[0], placing: null });
    expect((await list(owner)).json.unplaced[0].placing ?? null).toBeNull();
  });

  test('U4-AC2 an id that does not exist answers 404', async () => {
    const who = fresh('un');
    for (const [method, body] of [['GET'], ['PUT', j({ code: CODES[0] })], ['DELETE']]) {
      expect((await call(method, '/api/characters/nope', { email: who, body })).status, method).toBe(404);
    }
    expect((await placing(who, 'nope', 'a'.repeat(64))).status).toBe(404);
  });

  test('U4-AC2 PUT replaces the code (and the name from it): 200 { id, name, code }', async () => {
    const who = fresh('up');
    const c = await made(who, CODES[0]);
    const r = await call('PUT', `/api/characters/${c.id}`, { email: who, body: j({ code: CODES[1] }) });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ id: c.id, code: CODES[1] });
    expect(r.json.name).not.toBe(c.name);
    expect((await one(who, c.id)).json).toEqual(r.json);
    expect((await list(who)).json.unplaced.map((x) => x.name)).toEqual([r.json.name]);
  });

  test('U4-AC2 PUT with a bad code is 400 invalid and changes nothing', async () => {
    const who = fresh('upb');
    const c = await made(who);
    const r = await call('PUT', `/api/characters/${c.id}`, { email: who, body: j({ code: 'DCC5.AAAA' }) });
    expect([r.status, r.json]).toEqual([400, { error: 'invalid' }]);
    expect((await one(who, c.id)).json.code).toBe(CODES[0]);
  });

  test('U4-AC2 DELETE answers 204 with no body; the row is gone (GET 404, not listed, D1 empty)', async () => {
    const who = fresh('ud');
    const c = await made(who);
    const r = await call('DELETE', `/api/characters/${c.id}`, { email: who });
    expect(r.status).toBe(204);
    expect(r.text).toBe('');
    expect((await one(who, c.id)).status).toBe(404);
    expect((await list(who)).json.unplaced).toEqual([]);
    expect(await q('SELECT id FROM characters WHERE id = ?', c.id)).toEqual([]);
    expect((await call('DELETE', `/api/characters/${c.id}`, { email: who })).status).toBe(404);
  });

  test('U4-AC1 the owner is the caller: the row is under that email and is removed with the user (ON DELETE CASCADE)', async () => {
    const who = fresh('uow2');
    const c = await made(who);
    const rows = await q('SELECT owner_email, name, code, placing FROM characters WHERE id = ?', c.id);
    expect(rows).toEqual([{ owner_email: who, name: c.name, code: CODES[0], placing: null }]);
    await env.DB.prepare('DELETE FROM users WHERE email = ?').bind(who).run();
    expect(await q('SELECT id FROM characters WHERE id = ?', c.id)).toEqual([]);
  });
});

// ================================================================ U4-AC2 validation and caps
describe('U4-AC2 strict bodies and caps', () => {
  const BAD_CODES = {
    'not a string': 5,
    empty: '',
    'wrong prefix': CODES[0].replace('DCC5.', 'DCT1.'),
    'no prefix': CODES[0].slice(5),
    'garbage after the prefix': 'DCC5.!!!not-base64!!!',
    'a valid code with a letter added': `${CODES[0]}A`,
    'a valid code cut short': CODES[0].slice(0, 60),
    'a list of codes': [CODES[0]],
  };
  for (const [label, code] of Object.entries(BAD_CODES)) {
    test(`U4-AC2 POST with a code that is ${label}: 400 invalid, nothing stored`, async () => {
      const who = fresh('uv');
      const r = await create(who, code);
      expect([r.status, r.json]).toEqual([400, { error: 'invalid' }]);
      expect((await list(who)).json.unplaced).toEqual([]);
    });
  }

  test('U4-AC2 POST with extra keys, a missing code or a non-object body is 400 invalid (strict)', async () => {
    const who = fresh('us');
    for (const body of [
      j({ code: CODES[0], name: 'x' }),
      j({ code: CODES[0], placing: 'x' }),
      j({}),
      j([CODES[0]]),
      j(CODES[0]),
      'not json',
      'null',
    ]) {
      const r = await call('POST', '/api/characters', { email: who, body });
      expect([r.status, r.json], body).toEqual([400, { error: 'invalid' }]);
    }
    expect((await list(who)).json.unplaced).toEqual([]);
  });

  test('U4-AC2 PUT with extra keys is 400 invalid; the placing body is strict as well', async () => {
    const who = fresh('us2');
    const c = await made(who);
    const put = await call('PUT', `/api/characters/${c.id}`, { email: who, body: j({ code: CODES[1], id: 'x' }) });
    expect([put.status, put.json]).toEqual([400, { error: 'invalid' }]);
    const p = await partyWithPlayer(GM, who);
    for (const body of [
      j({ partyId: p.partyId, extra: 1 }),
      j({}),
      j({ partyId: 5 }),
      j({ partyId: 'short' }),
      j({ partyId: p.partyId.toUpperCase() }),
    ]) {
      const r = await call('POST', `/api/characters/${c.id}/placing`, { email: who, body });
      expect(r.status, body).toBe(400);
      expect(r.json).toEqual({ error: 'invalid' });
    }
  });

  test('U4-AC2 a code of 20,001 characters is 400 invalid (it fits in the body cap)', async () => {
    const who = fresh('ul');
    const r = await create(who, `DCC5.${'A'.repeat(20001 - 5)}`);
    expect([r.status, r.json]).toEqual([400, { error: 'invalid' }]);
  });

  test('U4-AC2 a body over 24 KiB is 413 on POST, PUT and placing, before any D1 call', async () => {
    const who = fresh('u413');
    const c = await made(who);
    const big = j({ code: `DCC5.${'A'.repeat(25 * KiB)}` });
    expect(big.length).toBeGreaterThan(24 * KiB);
    for (const [method, path] of [
      ['POST', '/api/characters'],
      ['PUT', `/api/characters/${c.id}`],
      ['POST', `/api/characters/${c.id}/placing`],
    ]) {
      const spy = counted();
      const r = await direct(method, path, {
        email: who,
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: big,
        over: spy.over,
      });
      expect(r.status, `${method} ${path}`).toBe(413);
      expect(spy.seen.party).toEqual([]);
    }
    // and a body that lies about its length is cut at the cap as well
    const r = await call('POST', '/api/characters', {
      email: who,
      body: ' '.repeat(24 * KiB + 1) + j({ code: CODES[0] }),
    });
    expect(r.status).toBe(413);
    expect((await list(who)).json.unplaced).toHaveLength(1);
  });

  test('U4-AC2 prepared statements only: SQL text in the code or the id is stored or refused as text, never run', async () => {
    const who = fresh('usql');
    const c = await made(who);
    const r = await call('GET', `/api/characters/${encodeURIComponent("x'; DROP TABLE characters; --")}`, {
      email: who,
    });
    expect(r.status).toBe(404);
    expect((await one(who, c.id)).status).toBe(200);
    expect(await q("SELECT name FROM sqlite_master WHERE name = 'characters'")).toHaveLength(1);
  });
});

// ================================================================ U4-AC2 limit
describe('U4-AC2 at most 20 characters per person', () => {
  test('U4-AC2 the 21st POST is 409 limit and stores nothing; after a DELETE it works again; per person', async () => {
    const who = fresh('ulim');
    const other = fresh('ulim2');
    const ids = [];
    for (let i = 0; i < 20; i++) ids.push((await made(who, CODES[i % 3])).id);
    const r = await create(who, CODES[0]);
    expect([r.status, r.json]).toEqual([409, { error: 'limit' }]);
    expect((await list(who)).json.unplaced).toHaveLength(20);
    expect((await create(other, CODES[0])).status, 'another person has their own 20').toBe(201);
    expect((await call('DELETE', `/api/characters/${ids[0]}`, { email: who })).status).toBe(204);
    expect((await create(who, CODES[0])).status).toBe(201);
  });

  test('U4-AC2 the limit counts rows that are being placed too', async () => {
    const who = fresh('ulim3');
    const p = await partyWithPlayer(GM, who);
    const first = await made(who);
    expect((await placing(who, first.id, p.partyId)).status).toBe(200);
    for (let i = 0; i < 19; i++) await made(who, CODES[1]);
    expect((await create(who, CODES[2])).status).toBe(409);
  });
});

// ================================================================ U4-AC2 / AC3 placing
describe('U4-AC2 / AC3 placing: exactly one game', () => {
  test('U4-AC2 placing for a party I am a player in: 200, the row lists `placing` with that party (UR1)', async () => {
    const who = fresh('upl');
    const p = await partyWithPlayer(GM, who);
    const c = await made(who);
    const r = await placing(who, c.id, p.partyId);
    expect(r.status, r.text).toBe(200);
    const row = (await list(who)).json.unplaced.find((x) => x.id === c.id);
    expect(JSON.stringify(row.placing)).toContain(p.partyId);
    expect((await one(who, c.id)).status, 'the code is still fetchable for the import').toBe(200);
    expect((await q('SELECT placing FROM characters WHERE id = ?', c.id))[0].placing).toBe(p.partyId);
  });

  test('U4-AC3 a repeat for the same party is 200 again; a second party is 409 placing and the row stays on the first', async () => {
    const who = fresh('upl2');
    const p1 = await partyWithPlayer(GM, who);
    const p2 = await partyWithPlayer(GM, who);
    const c = await made(who);
    expect((await placing(who, c.id, p1.partyId)).status).toBe(200);
    expect((await placing(who, c.id, p1.partyId)).status, 'same party again').toBe(200);
    const r = await placing(who, c.id, p2.partyId);
    expect([r.status, r.json]).toEqual([409, { error: 'placing' }]);
    expect((await q('SELECT placing FROM characters WHERE id = ?', c.id))[0].placing).toBe(p1.partyId);
  });

  test('U4-AC3 two characters may each be placed in a different game (the one-game rule is per character)', async () => {
    const who = fresh('upl3');
    const p1 = await partyWithPlayer(GM, who);
    const p2 = await partyWithPlayer(GM, who);
    const a = await made(who, CODES[0]);
    const b = await made(who, CODES[1]);
    expect((await placing(who, a.id, p1.partyId)).status).toBe(200);
    expect((await placing(who, b.id, p2.partyId)).status).toBe(200);
  });

  test('U4-AC2 a party the caller is not in is 404, and the row is unchanged', async () => {
    const who = fresh('upl4');
    const p = await newParty(GM);
    const c = await made(who);
    const r = await placing(who, c.id, p.partyId);
    expect(r.status).toBe(404);
    expect(await q('SELECT placing FROM characters WHERE id = ?', c.id)).toEqual([{ placing: null }]);
    const none = await placing(who, c.id, 'f'.repeat(64));
    expect(none.status, 'a party that does not exist').toBe(404);
  });

  test('U8-AC1 the GM of a party may place a character there: 200, never 409 gm (UR2 amended)', async () => {
    const p = await newParty(GM);
    const c = await made(p.gm);
    const r = await placing(p.gm, c.id, p.partyId);
    expect(r.status, r.text).toBe(200);
    expect(r.json).not.toEqual({ error: 'gm' });
    expect((await q('SELECT placing FROM characters WHERE id = ?', c.id))[0].placing).toBe(p.partyId);
    const row = (await list(p.gm)).json.unplaced.find((x) => x.id === c.id);
    expect(JSON.stringify(row.placing)).toContain(p.partyId);
  });

  test('U8-AC1 a repeat for the same party is 200 again; a second party is 409 placing (as for a player)', async () => {
    const gm = 'gm-u8-rep@example.test';
    const a = await newParty(gm);
    const b = await newParty(gm);
    const c = await made(gm);
    expect((await placing(gm, c.id, a.partyId)).status).toBe(200);
    expect((await placing(gm, c.id, a.partyId)).status).toBe(200);
    const r = await placing(gm, c.id, b.partyId);
    expect([r.status, r.json]).toEqual([409, { error: 'placing' }]);
  });

  test('U8-AC1 a GM who already owns a crawler in that game (per the D1 mirror) gets 409 has_crawler, the row unchanged', async () => {
    const gm = fresh('u8own');
    const party = await seeded({
      name: 'GM has one',
      gm,
      crawlers: [{ id: 'g1', name: 'GM own', level: 2, player: gm }],
    });
    const c = await made(gm);
    const r = await placing(gm, c.id, party);
    expect([r.status, r.json]).toEqual([409, { error: 'has_crawler' }]);
    expect(await q('SELECT placing FROM characters WHERE id = ?', c.id)).toEqual([{ placing: null }]);
  });

  test('U8-AC1 a GM who owns none there (the mirror lists only unowned crawlers) may place: 200', async () => {
    const gm = fresh('u8none');
    const party = await seeded({ name: 'GM has none', gm, crawlers: [{ id: 'n1', name: 'Unowned', player: '' }] });
    const c = await made(gm);
    expect((await placing(gm, c.id, party)).status).toBe(200);
  });

  test('U8-AC1 a game the caller is not a member of (as GM or player) is still 404', async () => {
    const other = await newParty(GM);
    const c = await made(fresh('u8out'));
    expect((await placing(fresh('u8out2'), c.id, other.partyId)).status).toBe(404);
  });

  test('U4-AC3 S1 placing in a party where I already have a crawler is 409 has_crawler, and the row is unchanged', async () => {
    const me = fresh('uhc');
    const party = await seeded({
      name: 'Already in',
      players: { [me]: 1 },
      crawlers: [{ id: 'k1', name: 'Mine', level: 2, player: me }],
    });
    const c = await made(me);
    const r = await placing(me, c.id, party);
    expect([r.status, r.json]).toEqual([409, { error: 'has_crawler' }]);
    expect(await q('SELECT placing FROM characters WHERE id = ?', c.id)).toEqual([{ placing: null }]);
  });

  test('U4-AC3 S1 a row placed in a deleted party, or one I was removed from, can be placed elsewhere (200)', async () => {
    const who = fresh('ustuck');
    const p1 = await partyWithPlayer(GM, who);
    const p2 = await partyWithPlayer(GM, who);
    const p3 = await partyWithPlayer(GM, who);
    const a = await made(who, CODES[0]);
    const b = await made(who, CODES[1]);
    expect((await placing(who, a.id, p1.partyId)).status).toBe(200);
    expect((await placing(who, b.id, p2.partyId)).status).toBe(200);
    expect(String((await deleteParty(p1.partyId, GM)).status)).toMatch(/^20[04]$/); // lead: DELETE party answers 204
    expect(String((await removeMember(p2.partyId, GM, who)).status)).toMatch(/^20[04]$/);
    const ra = await placing(who, a.id, p3.partyId);
    expect(ra.status, ra.text).toBe(200);
    const p4 = await partyWithPlayer(GM, who);
    const rb = await placing(who, b.id, p4.partyId);
    expect(rb.status, rb.text).toBe(200);
    expect((await q('SELECT placing FROM characters WHERE id = ?', a.id))[0].placing).toBe(p3.partyId);
  });

  test('U4-AC3 S1 DELETE /api/characters/<id>/placing clears placing: 204, owner only, Origin required', async () => {
    const who = fresh('uclr');
    const p = await partyWithPlayer(GM, who);
    const c = await made(who);
    expect((await placing(who, c.id, p.partyId)).status).toBe(200);
    const path = `/api/characters/${c.id}/placing`;
    const noOrigin = await call('DELETE', path, { email: who, origin: 'https://evil.example' });
    expect(noOrigin.status).toBe(403);
    expect((await q('SELECT placing FROM characters WHERE id = ?', c.id))[0].placing).toBe(p.partyId);
    const other = await call('DELETE', path, { email: fresh('unot') });
    expect(other.status).toBe(404);
    expect((await q('SELECT placing FROM characters WHERE id = ?', c.id))[0].placing).toBe(p.partyId);
    const ok = await call('DELETE', path, { email: who });
    expect(ok.status, ok.text).toBe(204);
    expect(await q('SELECT placing FROM characters WHERE id = ?', c.id)).toEqual([{ placing: null }]);
    const row = (await list(who)).json.unplaced.find((x) => x.id === c.id);
    expect(row.placing ?? null).toBeNull();
    expect((await placing(who, c.id, (await partyWithPlayer(GM, who)).partyId)).status, 'free to place again').toBe(
      200,
    );
  });

  test('U4-AC3 S1 DELETE placing on a missing id is 404', async () => {
    expect((await call('DELETE', '/api/characters/nope/placing', { email: fresh('umiss') })).status).toBe(404);
  });

  test('U4-AC3 S2 GET /api/characters/<id> includes `placing`: null, then the party id', async () => {
    const who = fresh('ugetp');
    const p = await partyWithPlayer(GM, who);
    const c = await made(who);
    const before = (await one(who, c.id)).json;
    expect(before).toHaveProperty('placing');
    expect(before.placing).toBeNull();
    expect((await placing(who, c.id, p.partyId)).status).toBe(200);
    const after = (await one(who, c.id)).json;
    expect(after.placing).toBe(p.partyId);
    expect(after.code).toBe(CODES[0]);
  });

  test('U4-AC5 placing writes an audit row `character_use` for the party; no code and no email in detail; nothing logged holds either (UR5)', async () => {
    const who = fresh('uaud');
    const p = await partyWithPlayer(GM, who);
    const c = await made(who);
    const cap = captureConsole(vi);
    expect((await placing(who, c.id, p.partyId)).status).toBe(200);
    expect((await call('GET', `/api/characters/${c.id}`, { email: who })).status).toBe(200);
    expect((await call('PUT', `/api/characters/${c.id}`, { email: who, body: j({ code: 'DCC5.bad' }) })).status).toBe(
      400,
    );
    expect((await call('DELETE', `/api/characters/${c.id}`, { email: who })).status).toBe(204);
    const rows = await eventually(async () => {
      const r = await q(
        "SELECT party_id, actor_email, action, detail FROM audit_log WHERE action = 'character_use' AND party_id = ?",
        p.partyId,
      );
      return r.length ? r : null;
    }, 'the character_use audit row');
    for (const row of rows) {
      const detail = row.detail || '';
      expect(detail).not.toContain(CODES[0]);
      expect(detail).not.toContain(CODES[0].slice(5, 40));
      expect(detail).not.toContain(who);
      expect(detail).not.toContain('@');
    }
    const all = cap.lines.join('\n');
    expect(all).not.toContain(CODES[0].slice(5, 40));
    expect(all).not.toContain(who);
    expect(all).not.toContain(GM);
  });

  test('U4-AC5 no audit row for any character route holds a code or an email in detail (create, replace, delete)', async () => {
    const who = fresh('uaud2');
    const c = await made(who);
    await call('PUT', `/api/characters/${c.id}`, { email: who, body: j({ code: CODES[1] }) });
    await call('DELETE', `/api/characters/${c.id}`, { email: who });
    const rows = await q('SELECT detail FROM audit_log WHERE detail LIKE ? OR detail LIKE ?', `%${who}%`, '%DCC5.%');
    expect(rows).toEqual([]);
  });
});

// ================================================================ U4-AC2 / AC4 placed and open
describe('U4-AC2 / AC4 placed and open come from the D1 mirror', () => {
  test('U4-AC4 placed lists my crawlers in games I play in, each exactly { partyId, party, crawlerId, name, level, unspent }; open lists games where I have none (UR3, UR4)', async () => {
    const me = fresh('upo');
    const other = fresh('upo2');
    const withMine = await seeded({
      name: 'Table One',
      players: { [me]: 1, [other]: 1 },
      crawlers: [
        { id: 'k1', name: 'Mine One', level: 4, unspent: 2, player: me },
        { id: 'k2', name: 'Theirs', level: 9, unspent: 5, player: other },
        { id: 'k3', name: 'Nobody', level: 1, player: '' },
      ],
    });
    const noneYet = await seeded({
      name: 'Table Two',
      players: { [me]: 1 },
      crawlers: [{ id: 'k4', name: 'Other', level: 2, player: other }],
    });
    const r = await list(me);
    expect(r.status, r.text).toBe(200);
    expect(r.json.placed).toEqual([
      {
        partyId: withMine,
        party: 'Table One',
        crawlerId: 'k1',
        name: 'Mine One',
        level: 4,
        unspent: 2,
        role: 'player',
      },
    ]);
    expect(r.json.open).toEqual([{ partyId: noneYet, party: 'Table Two', role: 'player' }]);
    expect(r.json.unplaced).toEqual([]);
    expect(r.text, "no other player's crawler or email").not.toContain('Theirs');
    expect(r.text).not.toContain(other);
  });

  test('U4-AC4 N3 a placed crawler with no name never reads as the text "null"', async () => {
    const me = fresh('upn');
    const party = await seeded({
      name: 'Nameless',
      players: { [me]: 1 },
      crawlers: [{ id: 'k1', level: 2, player: me }],
    });
    const row = (await list(me)).json.placed.find((x) => x.partyId === party);
    expect(row, 'listed').toBeTruthy();
    expect(row.name).not.toBe('null');
    expect(['', 'Crawler']).toContain(row.name);
  });

  test('U4-AC4 an absent `unspent` reads as 0; a party with no mirror row is skipped (a GM seat: see U8-AC2 below)', async () => {
    const me = fresh('upo3');
    const gmOf = await seeded({ name: 'I run this', gm: me, crawlers: [{ id: 'g1', name: 'GM crawler', player: me }] });
    const mine = await seeded({
      name: 'No unspent',
      players: { [me]: 1 },
      crawlers: [{ id: 'k9', name: 'Plain', level: 3, player: me }],
    });
    const id = 'c'.repeat(64);
    await env.DB.prepare(
      "INSERT INTO parties (id, name, owner_email, updated_at) VALUES (?, 'No mirror yet', 'sgm@example.test', '2031-01-01')",
    )
      .bind(id)
      .run();
    await env.DB.prepare(
      "INSERT INTO party_members (party_id, email, role, added_at) VALUES (?, ?, 'player', '2031-01-01')",
    )
      .bind(id, me)
      .run();
    const r = (await list(me)).json;
    expect(r.placed.find((x) => x.partyId === mine)).toEqual({
      partyId: mine,
      party: 'No unspent',
      crawlerId: 'k9',
      name: 'Plain',
      level: 3,
      unspent: 0,
      role: 'player',
    });
    expect(r.placed.map((x) => x.partyId)).not.toContain('c'.repeat(64));
    // U8-AC2: the GM seat now shows, as role gm
    expect(r.placed.find((x) => x.partyId === gmOf)).toMatchObject({ crawlerId: 'g1', role: 'gm' });
  });

  test('U8-AC2 placed and open cover every party the caller is a member of, each entry with role gm or player', async () => {
    const me = fresh('u8ls');
    const other = fresh('u8ls2');
    const gmWith = await seeded({
      name: 'I run, own one',
      gm: me,
      players: { [other]: 1 },
      crawlers: [
        { id: 'a1', name: 'My GM crawler', level: 5, unspent: 1, player: me },
        { id: 'a2', name: 'Their crawler', player: other },
      ],
    });
    const gmWithout = await seeded({
      name: 'I run, own none',
      gm: me,
      crawlers: [{ id: 'b1', name: 'Loose', player: '' }],
    });
    const playing = await seeded({
      name: 'I play',
      players: { [me]: 1 },
      crawlers: [{ id: 'c1', name: 'Player one', level: 2, player: me }],
    });
    const playingOpen = await seeded({ name: 'I play, none', players: { [me]: 1 }, crawlers: [] });
    const r = (await list(me)).json;
    expect(r.placed).toHaveLength(2);
    expect(r.placed.find((x) => x.partyId === gmWith)).toEqual({
      partyId: gmWith,
      party: 'I run, own one',
      crawlerId: 'a1',
      name: 'My GM crawler',
      level: 5,
      unspent: 1,
      role: 'gm',
    });
    expect(r.placed.find((x) => x.partyId === playing)).toMatchObject({ crawlerId: 'c1', role: 'player' });
    expect(r.open).toHaveLength(2);
    expect(r.open.find((x) => x.partyId === gmWithout)).toEqual({
      partyId: gmWithout,
      party: 'I run, own none',
      role: 'gm',
    });
    expect(r.open.find((x) => x.partyId === playingOpen)).toEqual({
      partyId: playingOpen,
      party: 'I play, none',
      role: 'player',
    });
    expect(JSON.stringify(r)).not.toContain('Their crawler');
    expect(JSON.stringify(r)).not.toContain(other);
  });

  test('U8-AC2 a game I run through the live Party object lists in open with role gm, and in placed once I own a crawler', async () => {
    const gm = 'gm-u8-live@example.test';
    const p = await newParty(gm, j({ name: 'Live GM table' }));
    const r = await eventually(
      async () => {
        const got = (await list(gm)).json;
        return got.open.find((x) => x.partyId === p.partyId) ? got : null;
      },
      'the GM party in open (D1 mirror, H2-AC9)',
      5000,
    );
    expect(r.open.find((x) => x.partyId === p.partyId)).toMatchObject({ role: 'gm', party: 'Live GM table' });
    expect(r.placed.map((x) => x.partyId)).not.toContain(p.partyId);
  });

  test('U4-AC4 the list is read in one D1 statement over party_members, parties and party_state, and no Party object is called', async () => {
    const me = fresh('upo4');
    await seeded({ name: 'Counted', players: { [me]: 1 }, crawlers: [{ id: 'k1', name: 'Mine', player: me }] });
    const spy = counted();
    const r = await direct('GET', '/api/characters', { email: me, over: spy.over });
    expect(r.status).toBe(200);
    expect(spy.seen.party, 'no object call').toEqual([]);
    // one statement reads placed and open (the characters read for `unplaced` is a separate one)
    const sqlSeen = [];
    const orig = env.DB.prepare.bind(env.DB);
    const wrapped = new Proxy(env.DB, {
      get(t, k) {
        if (k === 'prepare') return (sql) => (sqlSeen.push(sql), orig(sql));
        const v = t[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const r2 = await direct('GET', '/api/characters', { email: me, over: { DB: wrapped } });
    expect(r2.status).toBe(200);
    const state = sqlSeen.filter((s) => /party_state/i.test(s));
    expect(state, 'exactly one statement reads party_state').toHaveLength(1);
    expect(state[0]).toMatch(/party_members/i);
    expect(state[0]).toMatch(/\bparties\b/i);
    expect(state[0]).toMatch(/json_each/i);
    expect(state[0], 'bound parameters, not the email in the text').not.toContain(me);
  });

  test('U4-AC4 a crawler the GM assigns shows in `placed` within the mirror delay, with the party name, and not in `open`', async () => {
    const me = fresh('upo5');
    const gm = 'gm-play@example.test';
    const p = await newParty(gm, j({ name: 'Live table' }));
    expect((await exchange(p.partyId, me, p.invite)).status).toBe(200);
    expect((await list(me)).json.open.map((x) => x.partyId)).toContain(p.partyId);
    const { c, snap } = await connect(p.partyId, gm);
    const cid = snap.crawlers[0].rec.id;
    expect((await c.op(assign(snap, cid, me))).type).toBe('ack');
    const got = await eventually(
      async () => {
        const r = (await list(me)).json;
        return r.placed.find((x) => x.partyId === p.partyId) ? r : null;
      },
      'the assigned crawler in placed (D1 mirror, H2-AC9)',
      5000,
    );
    const row = got.placed.find((x) => x.partyId === p.partyId);
    expect(row.crawlerId).toBe(cid);
    expect(row.party).toEqual(expect.any(String));
    expect(row.unspent).toBe(0);
    expect(Number.isInteger(row.level)).toBe(true);
    expect(got.open.map((x) => x.partyId)).not.toContain(p.partyId);
    closeAll(c);
  });
});

// ================================================================ U4 table only
describe('U4 the demo answers 404 (see tests/unit/u4-characters.test.mjs for the demo app)', () => {
  test('U4 the characters table exists after the migrations (U4-AC1)', async () => {
    const cols = (await q("SELECT name FROM pragma_table_info('characters')")).map((x) => x.name);
    for (const c of ['id', 'owner_email', 'name', 'code', 'placing', 'created_at', 'updated_at'])
      expect(cols).toContain(c);
    const idx = await q("SELECT name FROM pragma_index_list('characters')");
    expect(idx.length).toBeGreaterThan(0);
  });
});
