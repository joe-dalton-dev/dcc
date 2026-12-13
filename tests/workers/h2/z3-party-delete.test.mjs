// SPEC Z3-AC4 (a deleted table party returns its owned crawlers to their owners as `characters` rows) and Z3-AC5
// (`played: true` for DCT1 rows in GET /api/characters; PUT still takes only DCC5), in the Workers runtime on the
// table app (project `h2`: SITE=table, APP=table, behind Access, the real Party object, a local D1 with the
// repository's migrations). Helpers and readings R1..R12 are in ./h2.mjs; also:
//   ZR1 A returned row's `code` decodes with DCCPlay.importExport to the crawler's record as the GM's snapshot held it
//       just before the delete (same id, name, level); the stored text itself is not compared, only what it decodes to.
//   ZR2 "the count returned" in the `party_delete` audit row: its `detail` is JSON holding the number of rows
//       written somewhere as a number (any key). The `actor_email` column holds the GM, as before; only `detail` is
//       checked for names, emails and codes.
//   ZR3 A row without `played` true is any row whose `played` is absent or false; U4-AC2's own test keeps a DCC5
//       row's keys to exactly { id, name, updated }.
//   ZR4 A returned row's name is the crawler's `rec.identity.name`.
//   ZR5 A returned row's "new id" has the form POST gives one (ch_ and 20 base32 letters), so its routes answer.
// Run: node build.mjs && npx vitest run --project h2 tests/workers/h2/z3-party-delete.test.mjs
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { DCCPlay, DCCSamples } from '../../../dist/lib/dcc-rules.mjs';
import { closeAll } from '../helpers.mjs';
import {
  added,
  assign,
  call,
  connect,
  cop,
  deleteParty,
  entryOf,
  env,
  fresh,
  gmTable,
  pop,
  q,
  useAccess,
} from './h2.mjs';

beforeAll(() => useAccess('kid-z3-party-delete'));
afterAll(() => vi.restoreAllMocks());

const GM = 'gm-z3@example.test';
const CODES = DCCSamples.codes();
const j = (o) => JSON.stringify(o);
const CHAR_ID = /^ch_[a-z2-7]{20}$/;

const list = (email) => call('GET', '/api/characters', { email });
const create = (email, code = CODES[0]) => call('POST', '/api/characters', { email, body: j({ code }) });
async function made(email, code = CODES[0]) {
  const r = await create(email, code);
  expect(r.status, `create: ${r.text}`).toBe(201);
  return r.json;
}
const rowsOf = (email) =>
  q('SELECT id, owner_email, name, code, placing FROM characters WHERE owner_email = ? ORDER BY id', email);
const allRows = () => q('SELECT id, owner_email, name, code, placing FROM characters ORDER BY id');
const nameOf = (entry) => entry.rec.identity.name;

/** Every number anywhere in a JSON value. */
function numbersIn(v, out = []) {
  if (typeof v === 'number') out.push(v);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) numbersIn(x, out);
  return out;
}

/**
 * A table party with: Dana assigned to player p1 (level 3), a crawler p2 imported as their own, the GM's own crawler
 * (U8-AC3); Marcus and Sam have no owner.
 */
async function fullParty() {
  const t = await gmTable(GM);
  const p1 = fresh('z3a');
  const p2 = fresh('z3b');
  await added(t.partyId, GM, p1);
  await added(t.partyId, GM, p2);
  let snap = await t.c.resync();
  expect((await t.c.op(assign(snap, t.ids.Dana, p1))).type).toBe('ack');
  snap = await t.c.resync();
  expect((await t.c.op(cop(snap, 'edit', t.ids.Dana, { field: 'level', value: 3 }))).type).toBe('ack');
  const b = await connect(t.partyId, p2);
  const imp = await b.c.op(pop('import', { codes: [CODES[1]] }));
  expect(imp.type, JSON.stringify(imp)).toBe('ack');
  const own = await t.c.op(pop('import', { codes: [CODES[2]], own: true }));
  expect(own.type, JSON.stringify(own)).toBe('ack');
  snap = await t.c.resync();
  const owned = snap.crawlers.filter((x) => x.player);
  expect(owned.map((x) => x.player).sort()).toEqual([GM, p1, p2].sort());
  const unowned = snap.crawlers.filter((x) => !x.player);
  expect(unowned.map((x) => x.rec.id).sort()).toEqual([t.ids.Marcus, t.ids.Sam].sort());
  return { ...t, p1, p2, snap, owned, unowned, done: () => closeAll(t.c, b.c) };
}

// ================================================================ Z3-AC4
describe('Z3-AC4 DELETE /api/parties/<id> returns owned crawlers to their owners', () => {
  test("Z3-AC4 each owned crawler becomes one characters row for its owner (DCT1 code, its name, placing NULL); others' rows stay", async () => {
    const stranger = fresh('z3s');
    const t = await fullParty();
    const keepP1 = await made(t.p1, CODES[0]);
    const keepStranger = await made(stranger, CODES[1]);
    const keepGm = await made(GM, CODES[2]);
    const before = await allRows();
    const strangerBefore = await rowsOf(stranger);

    const r = await deleteParty(t.partyId, GM);
    expect([r.status, r.text]).toEqual([204, '']);

    const after = await allRows();
    expect(after.length, 'exactly one new row per owned crawler').toBe(before.length + t.owned.length);
    // every row that was there is still there, unchanged
    for (const row of before) expect(after).toContainEqual(row);
    expect(await rowsOf(stranger)).toEqual(strangerBefore);
    const oldIds = new Set(before.map((x) => x.id));
    const fresh_ = after.filter((x) => !oldIds.has(x.id));
    for (const entry of t.owned) {
      const mine = fresh_.filter((x) => x.owner_email === entry.player);
      expect(mine, `one new row for ${entry.player}`).toHaveLength(1);
      const row = mine[0];
      expect(row.name).toBe(nameOf(entry));
      expect(row.placing).toBeNull();
      expect(row.id, 'a new id in the characters id form (ZR5)').toMatch(CHAR_ID);
      expect(row.code.startsWith('DCT1.'), 'the code is the DCT1 export').toBe(true);
      const rec = DCCPlay.importExport(row.code);
      expect(rec.id).toBe(entry.rec.id);
      expect(rec.identity.name).toBe(nameOf(entry));
      expect(rec.state.level).toBe(entry.rec.state.level);
      expect(rec).toEqual(DCCPlay.importExport(DCCPlay.exportCode(entry.rec)));
    }
    // Dana kept the level the GM gave her
    const dana = fresh_.find((x) => x.owner_email === t.p1);
    expect(DCCPlay.importExport(dana.code).state.level).toBe(3);
    // the earlier saved rows are still their owners'
    for (const [who, c] of [
      [t.p1, keepP1],
      [stranger, keepStranger],
      [GM, keepGm],
    ]) {
      expect((await rowsOf(who)).map((x) => x.id)).toContain(c.id);
    }
    t.done();
  });

  test('Z3-AC4 crawlers with no owner are not returned to anyone', async () => {
    const t = await fullParty();
    const before = await allRows();
    expect((await deleteParty(t.partyId, GM)).status).toBe(204);
    const after = await allRows();
    const oldIds = new Set(before.map((x) => x.id));
    const added_ = after.filter((x) => !oldIds.has(x.id));
    for (const entry of t.unowned) {
      // By record id, not name: p2's own import may be a copy of an unowned sample's code, so names can repeat.
      for (const row of added_) expect(DCCPlay.importExport(row.code).id).not.toBe(entry.rec.id);
    }
    t.done();
  });

  test('Z3-AC4 a party whose crawlers all have no owner: 204 and no characters row is written', async () => {
    const t = await gmTable(GM);
    const before = await allRows();
    expect((await deleteParty(t.partyId, GM)).status).toBe(204);
    expect(await allRows()).toEqual(before);
    closeAll(t.c);
  });

  test('Z3-AC4 the party_delete audit row holds the count and no names, emails or codes (ZR2)', async () => {
    const t = await fullParty();
    expect((await deleteParty(t.partyId, GM)).status).toBe(204);
    const rows = await q(
      "SELECT actor_email, detail FROM audit_log WHERE party_id = ? AND action = 'party_delete'",
      t.partyId,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_email).toBe(GM);
    expect(rows[0].detail, 'the audit row carries the count').not.toBeNull();
    const detail = JSON.parse(rows[0].detail);
    expect(numbersIn(detail), 'the count of rows written').toContain(t.owned.length);
    const text = rows[0].detail;
    expect(text).not.toMatch(/@/);
    for (const e of [GM, t.p1, t.p2]) expect(text).not.toContain(e);
    for (const x of t.snap.crawlers) expect(text).not.toContain(nameOf(x));
    expect(text).not.toContain('DCT1.');
    expect(text).not.toContain('DCC5.');
    t.done();
  });

  test('Z3-AC4 the 20-character cap does not stop a returned character (U4-AC2 limits new saves only)', async () => {
    const t = await gmTable(GM);
    const p = fresh('z3cap');
    await added(t.partyId, GM, p);
    let snap = await t.c.resync();
    expect((await t.c.op(assign(snap, t.ids.Sam, p))).type).toBe('ack');
    for (let i = 0; i < 20; i++) await made(p, CODES[i % CODES.length]);
    expect((await create(p, CODES[0])).status, 'the cap is reached').toBe(409);
    expect((await deleteParty(t.partyId, GM)).status).toBe(204);
    const rows = await rowsOf(p);
    expect(rows).toHaveLength(21);
    expect(rows.filter((x) => x.code.startsWith('DCT1.'))).toHaveLength(1);
    closeAll(t.c);
  });

  test('Z3-AC4 a player still gets 403 and nothing is written or deleted', async () => {
    const t = await fullParty();
    const before = await allRows();
    expect((await deleteParty(t.partyId, t.p1)).status).toBe(403);
    expect(await allRows()).toEqual(before);
    expect(await q('SELECT id FROM parties WHERE id = ?', t.partyId)).toHaveLength(1);
    t.done();
  });

  test('Z3-AC4 a returned character shows in its owner’s unplaced list (played) and can join a game again (import takes DCT1)', async () => {
    const t = await fullParty();
    expect((await deleteParty(t.partyId, GM)).status).toBe(204);
    const l = (await list(t.p1)).json;
    const dana = l.unplaced.find((x) => x.name === nameOf(entryOf(t.snap, t.ids.Dana)));
    expect(dana, 'Dana is back in My characters').toBeTruthy();
    expect(dana.played).toBe(true);
    expect(dana.placing ?? null).toBeNull();
    const code = (await call('GET', `/api/characters/${dana.id}`, { email: t.p1 })).json.code;
    expect(code.startsWith('DCT1.')).toBe(true);
    // a new game: the player imports the returned code as their crawler
    const t2 = await gmTable(GM);
    await added(t2.partyId, GM, t.p1);
    const a = await connect(t2.partyId, t.p1);
    const ack = await a.c.op(pop('import', { codes: [code] }));
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const snap = await t2.c.resync();
    const back = snap.crawlers.find((x) => x.player === t.p1);
    expect(back && back.rec.state.level).toBe(3);
    t.done();
    closeAll(t2.c, a.c);
  });
});

// ================================================================ Z3-AC5
describe('Z3-AC5 played rows in GET /api/characters; PUT still DCC5 only', () => {
  /** A DCT1 row written as the party delete writes one (straight into D1). */
  async function dct1Row(email) {
    await env.DB.prepare('INSERT OR IGNORE INTO users (email) VALUES (?)').bind(email).run();
    const rec = DCCPlay.fromCode(CODES[0]);
    const code = DCCPlay.exportCode(rec);
    const id = `ch_${[...crypto.getRandomValues(new Uint8Array(20))].map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('')}`;
    await env.DB.prepare('INSERT INTO characters (id, owner_email, name, code, placing) VALUES (?, ?, ?, ?, NULL)')
      .bind(id, email, rec.identity.name, code)
      .run();
    return { id, code, name: rec.identity.name };
  }

  test('Z3-AC5 a DCT1 row is listed with played: true; a DCC5 row is not (ZR3)', async () => {
    const who = fresh('z3p');
    const saved = await made(who, CODES[1]);
    const played = await dct1Row(who);
    const r = await list(who);
    expect(r.status).toBe(200);
    const byId = Object.fromEntries(r.json.unplaced.map((x) => [x.id, x]));
    expect(byId[played.id]).toMatchObject({ id: played.id, name: played.name, played: true });
    expect(byId[saved.id].played === true, 'a DCC5 row is not played').toBe(false);
    expect(JSON.stringify(r.json), 'the list still carries no code').not.toContain('DCT1.');
  });

  test('Z3-AC5 PUT with a DCT1 code on a played row is 400 invalid and changes nothing', async () => {
    const who = fresh('z3put');
    const row = await dct1Row(who);
    const r = await call('PUT', `/api/characters/${row.id}`, { email: who, body: j({ code: row.code }) });
    expect([r.status, r.json]).toEqual([400, { error: 'invalid' }]);
    expect((await q('SELECT code FROM characters WHERE id = ?', row.id))[0].code).toBe(row.code);
  });

  test('Z3-AC5 PUT with a DCC5 code on a played row is taken as before (U4-AC2), and the row is no longer played', async () => {
    const who = fresh('z3put5');
    const row = await dct1Row(who);
    const r = await call('PUT', `/api/characters/${row.id}`, { email: who, body: j({ code: CODES[1] }) });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ id: row.id, code: CODES[1] });
    const listed = (await list(who)).json.unplaced.find((x) => x.id === row.id);
    expect(listed.played === true).toBe(false);
  });

  test('Z3-AC5 DELETE of a played row is 204 and it leaves the list', async () => {
    const who = fresh('z3del');
    const row = await dct1Row(who);
    const r = await call('DELETE', `/api/characters/${row.id}`, { email: who });
    expect(r.status).toBe(204);
    expect((await list(who)).json.unplaced).toEqual([]);
  });
});
