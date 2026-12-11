// SPEC J1 on the Party object itself (project `demo`): the paths the HTTP suites cannot reach through the Worker,
// driven in a fresh Party instance on the real storage with a stand-in for the CODES binding (the lookup index).
// Readings, from the spec text:
//   JO1 AC2 "makes and registers one if the party has none": a party made before Workstream J (no code row) gets a
//       code on the GM's GET, the same one on the next GET, and it joins.
//   JO2 AC2/AC3 with the index unreachable or absent the GM still gets a code (a failed registration "still gives a
//       code": the next GET registers it again).
//   JO3 AC3 a reset whose old-code unregister fails still answers 200 with the new code, and the old code is refused.
//   JO4 AC4 a join body that is not JSON is 400 invalid; a party with no code, or a different code, is 404 not_found.
//   JO5 Decisions "an existing GM stays GM": a GM cookie joining by code gets role gm and no new cookie.
//   JO6 AC5 destroy unregisters the party's hash (and a party without a code is deleted without a call).
// Run: node build.mjs && npx vitest run --project demo tests/workers/j1-object.test.mjs
import { runInDurableObject } from 'cloudflare:test';
import { describe, expect, test } from 'vitest';
import { Party } from './entry.mjs';
import { api, createParty, env, ORIGIN, stubOf } from './helpers.mjs';
import { body, CODE_RE, compact } from './j1-shared.mjs';

/** A stand-in CODES binding. `on(path, req)` returns the status, or throws; every call is recorded. */
function fakeCodes(on = () => 200) {
  const calls = [];
  const stub = {
    async fetch(url, init) {
      const path = new URL(url).pathname;
      const b = JSON.parse(init.body);
      calls.push({ path, ...b });
      const status = on(path, b, calls.length);
      return new Response(status === 204 ? null : JSON.stringify({ ok: status === 200 }), { status });
    },
  };
  return { calls, binding: { idFromName: () => 'codes', get: () => stub } };
}

/** The headers the Worker would send for a cookie `__Host-dcc-<id>=1.<g|p>.<seat>.<epoch>.<sig>`. */
function sessionHeaders(cookie) {
  const [, role, seat, epoch] = cookie.slice(cookie.indexOf('=') + 1).split('.');
  return { 'X-DCC-Role': role === 'g' ? 'gm' : 'player', 'X-DCC-Seat': seat, 'X-DCC-Epoch': epoch };
}

/** One request to a fresh Party instance of the party, with `over` replacing keys of the env. */
function call(p, over, action, { method = 'GET', cookie = p.gm, payload } = {}) {
  return runInDurableObject(stubOf(p.partyId), async (_inst, state) => {
    const fresh = new Party(state, { ...env, ...over });
    const headers = new Headers(cookie ? sessionHeaders(cookie) : {});
    headers.set('Content-Type', 'application/json');
    const res = await fresh.fetch(
      new Request(`https://party/${action}`, { method, headers, body: method === 'GET' ? undefined : payload }),
    );
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null, headers: res.headers };
  });
}

/** Remove the party's stored code, as for a party made before Workstream J. */
const forgetCode = (p) =>
  runInDurableObject(stubOf(p.partyId), async (_inst, state) => {
    state.storage.sql.exec("DELETE FROM meta WHERE k = 'partyCode'");
  });
const storedCode = (p) =>
  runInDurableObject(stubOf(p.partyId), async (_inst, state) => {
    const row = state.storage.sql.exec("SELECT v FROM meta WHERE k = 'partyCode'").toArray()[0];
    return row ? row.v : null;
  });

describe('J1-AC2 a party without a code (made before Workstream J)', () => {
  test('J1-AC2 the first GM GET makes a code, registered and joinable; the second GET gives the same one', async () => {
    const p = await createParty();
    await forgetCode(p);
    expect(await storedCode(p)).toBeNull();
    const first = await api('GET', `/api/parties/${p.partyId}/code`, { cookie: p.gm });
    expect(first.status, first.text).toBe(200);
    expect(first.json.partyCode).toMatch(CODE_RE);
    const second = await api('GET', `/api/parties/${p.partyId}/code`, { cookie: p.gm });
    expect(second.json.partyCode).toBe(first.json.partyCode);
    const j = await api('POST', '/api/join', {
      headers: { 'CF-Connecting-IP': '2001:db8:aaaa:1::1' },
      body: body(first.json.partyCode),
    });
    expect(j.status, j.text).toBe(200);
    expect(j.json.partyId).toBe(p.partyId);
  });

  test('J1-AC2 a code that someone else already holds in the index is replaced by a new one', async () => {
    const p = await createParty();
    const stored = await storedCode(p);
    const fake = fakeCodes((path, _b, n) => (path === '/register' && n === 1 ? 409 : 200));
    const r = await call(p, { CODES: fake.binding }, 'code');
    expect(r.status, r.text).toBe(200);
    expect(r.json.partyCode).toMatch(CODE_RE);
    expect(compact(r.json.partyCode), 'a taken code is not kept').not.toBe(stored);
    expect(await storedCode(p)).toBe(compact(r.json.partyCode));
  });

  test('J1-AC2 with the index unreachable the GM still gets the stored code', async () => {
    const p = await createParty();
    const stored = await storedCode(p);
    const fake = fakeCodes(() => {
      throw new Error('unreachable');
    });
    const r = await call(p, { CODES: fake.binding }, 'code');
    expect(r.status, r.text).toBe(200);
    expect(compact(r.json.partyCode)).toBe(stored);
  });

  test('J1-AC2 with the index unreachable a party without a code still gets one', async () => {
    const p = await createParty();
    await forgetCode(p);
    const fake = fakeCodes(() => {
      throw new Error('unreachable');
    });
    const r = await call(p, { CODES: fake.binding }, 'code');
    expect(r.status, r.text).toBe(200);
    expect(r.json.partyCode).toMatch(CODE_RE);
    expect(await storedCode(p)).toBe(compact(r.json.partyCode));
  });

  test('J1-AC2 every try taken: a code is still given (the next GET registers again)', async () => {
    const p = await createParty();
    await forgetCode(p);
    const fake = fakeCodes((path) => (path === '/register' ? 409 : 200));
    const r = await call(p, { CODES: fake.binding }, 'code');
    expect(r.status, r.text).toBe(200);
    expect(r.json.partyCode).toMatch(CODE_RE);
    expect(fake.calls.length, 'a bounded number of tries').toBeLessThan(10);
  });

  test('J1-AC2 with no CODES binding the code routes still answer', async () => {
    const p = await createParty();
    const stored = await storedCode(p);
    const got = await call(p, { CODES: undefined }, 'code');
    expect(got.status, got.text).toBe(200);
    expect(compact(got.json.partyCode)).toBe(stored);
    const reset = await call(p, { CODES: undefined }, 'code/reset', { method: 'POST', payload: '{}' });
    expect(reset.status, reset.text).toBe(200);
    expect(compact(reset.json.partyCode)).not.toBe(stored);
  });

  test('J1-AC2 a player and a missing session are refused, and a deleted party is 404', async () => {
    const p = await createParty();
    const none = await call(p, {}, 'code', { cookie: null });
    expect([401, 403, 404]).toContain(none.status);
    const del = await api('DELETE', `/api/parties/${p.partyId}`, { cookie: p.gm });
    expect(del.status).toBe(204);
    for (const [action, method] of [
      ['code', 'GET'],
      ['code/reset', 'POST'],
      ['code-join', 'POST'],
    ]) {
      const r = await call(p, {}, action, { method, cookie: null, payload: body('ABCD-EFGH') });
      expect(r.status, action).toBe(404);
    }
  });
});

describe('J1-AC3 reset', () => {
  test('J1-AC3 a failing unregister of the old code does not fail the reset; the old code is refused', async () => {
    const p = await createParty();
    const old = p.r.json.partyCode;
    const fake = fakeCodes((path) => {
      if (path === '/unregister') throw new Error('unreachable');
      return 200;
    });
    const r = await call(p, { CODES: fake.binding }, 'code/reset', { method: 'POST', payload: '{}' });
    expect(r.status, r.text).toBe(200);
    expect(r.json.partyCode).toMatch(CODE_RE);
    expect(r.json.partyCode).not.toBe(old);
    expect(fake.calls.some((c) => c.path === '/unregister')).toBe(true);
    const stale = await call(p, {}, 'code-join', { method: 'POST', cookie: null, payload: body(compact(old)) });
    expect(stale.status).toBe(404);
  });

  test('J1-AC3 a reset of a party that had no code just gives it one and unregisters nothing', async () => {
    const p = await createParty();
    await forgetCode(p);
    const fake = fakeCodes();
    const r = await call(p, { CODES: fake.binding }, 'code/reset', { method: 'POST', payload: '{}' });
    expect(r.status, r.text).toBe(200);
    expect(fake.calls.filter((c) => c.path === '/unregister')).toEqual([]);
  });

  test('J1-AC3 a player may not reset', async () => {
    const p = await createParty();
    const inv = await api('POST', `/api/parties/${p.partyId}/session`, {
      body: JSON.stringify({ kind: 'join', secret: p.inviteSecret }),
    });
    const cookie = inv.setCookies.map((c) => `${c.name}=${c.value}`)[0];
    const r = await call(p, {}, 'code/reset', { method: 'POST', cookie, payload: '{}' });
    expect(r.status).toBe(403);
    const g = await call(p, {}, 'code', { cookie });
    expect(g.status).toBe(403);
    expect(JSON.stringify(g.json)).not.toContain(compact(p.r.json.partyCode));
  });
});

describe('J1-AC4 the join check in the object', () => {
  test('J1-AC4 a body that is not JSON is 400 invalid', async () => {
    const p = await createParty();
    const r = await call(p, {}, 'code-join', { method: 'POST', cookie: null, payload: 'not json' });
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: 'invalid' });
  });

  test('J1-AC4 a party with no code, or a body with another code or no code, is 404 not_found', async () => {
    const p = await createParty();
    const code = compact(p.r.json.partyCode);
    for (const payload of ['null', '{}', JSON.stringify({ code: 'ZZZZZZZZ' }), JSON.stringify({ code: 5 })]) {
      const r = await call(p, {}, 'code-join', { method: 'POST', cookie: null, payload });
      expect(r.status, payload).toBe(404);
      expect(r.json).toEqual({ error: 'not_found' });
    }
    await forgetCode(p);
    const r = await call(p, {}, 'code-join', { method: 'POST', cookie: null, payload: body(code) });
    expect(r.status).toBe(404);
  });

  test('J1-AC4 the right code gives a player seat and the player session header', async () => {
    const p = await createParty();
    const r = await call(p, {}, 'code-join', {
      method: 'POST',
      cookie: null,
      payload: body(compact(p.r.json.partyCode)),
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toEqual({ partyId: p.partyId, role: 'player' });
    expect(r.headers.get('X-DCC-Session')).toMatch(/^player\./);
  });

  test('J1-AC4 a GM joining by code stays GM and gets no new seat', async () => {
    const p = await createParty();
    const r = await call(p, {}, 'code-join', {
      method: 'POST',
      cookie: p.gm,
      payload: body(compact(p.r.json.partyCode)),
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toEqual({ partyId: p.partyId, role: 'gm' });
    expect(r.headers.get('X-DCC-Session')).toBeNull();
  });

  test('J1-AC4 a device that is already this party player reuses its seat', async () => {
    const p = await createParty();
    const code = compact(p.r.json.partyCode);
    const first = await call(p, {}, 'code-join', { method: 'POST', cookie: null, payload: body(code) });
    expect(first.status).toBe(200);
    const again = await call(p, {}, 'code-join', { method: 'POST', cookie: null, payload: body(code) });
    expect(again.status).toBe(200);
    expect(again.json.role).toBe('player');
  });
});

describe('J1-AC5 deleting a party', () => {
  test('J1-AC5 the delete unregisters the party hash in the index', async () => {
    const p = await createParty();
    const fake = fakeCodes();
    const r = await call(p, { CODES: fake.binding }, 'delete', { method: 'DELETE' });
    expect(r.status).toBe(204);
    const un = fake.calls.filter((c) => c.path === '/unregister');
    expect(un.length).toBe(1);
    expect(un[0].partyId).toBe(p.partyId);
    expect(JSON.stringify(un[0])).not.toContain(compact(p.r.json.partyCode));
  });

  test('J1-AC5 a party without a code is deleted without a call to the index', async () => {
    const p = await createParty();
    await forgetCode(p);
    const fake = fakeCodes();
    const r = await call(p, { CODES: fake.binding }, 'delete', { method: 'DELETE' });
    expect(r.status).toBe(204);
    expect(fake.calls).toEqual([]);
  });

  test('J1-AC5 a deleted party code is refused at /api/join', async () => {
    const p = await createParty();
    const del = await api('DELETE', `/api/parties/${p.partyId}`, { cookie: p.gm });
    expect(del.status).toBe(204);
    const j = await api('POST', '/api/join', {
      headers: { 'CF-Connecting-IP': '2001:db8:bbbb:2::1' },
      origin: ORIGIN,
      body: body(p.r.json.partyCode),
    });
    expect(j.status).toBe(404);
  });
});
