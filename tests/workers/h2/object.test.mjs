// integrator, wave 2. SPEC H2 in table mode, at the Party object itself (the calls the Worker makes, with the headers
// only the Worker sets: X-DCC-Role, X-DCC-Seat, X-DCC-Exp). These are the object's own refusals, which the Worker's
// checks in front of it never let through, so src/worker/party/object.js keeps its 90% gate: no role or seat (401),
// a player on a GM-only call (403), bad bodies (400), a party that does not exist (404), a second create (409).
// Run: node build.mjs && npx vitest run --project h2
import { describe, expect, test } from 'vitest';
import { env } from './h2.mjs';

const GM = 'gm-obj@example.test';
const exp = () => String(Math.floor(Date.now() / 1000) + 3600);
const headers = (role, seat) => {
  const h = { 'Content-Type': 'application/json', 'X-DCC-Exp': exp() };
  if (role) h['X-DCC-Role'] = role;
  if (seat) h['X-DCC-Seat'] = seat;
  return h;
};
const send = (stub, path, { role, seat, body, method = 'POST' } = {}) =>
  stub.fetch(`https://party/${path}`, {
    method,
    headers: headers(role, seat),
    body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body ?? {}),
  });

/** A new table party object, created as the Worker creates it. */
async function made() {
  const stub = env.PARTY.get(env.PARTY.newUniqueId());
  const r = await send(stub, 'create', { body: { name: 'Object edges', owner: GM } });
  expect(r.status).toBe(201);
  await r.arrayBuffer();
  return stub;
}
const status = async (p) => {
  const r = await p;
  await r.arrayBuffer();
  return r.status;
};

describe('H2 the table Party object refuses what the Worker never sends (integrator, wave 2)', () => {
  test('H2-AC1 create: no owner is 400; a second create on the same object is 409', async () => {
    const fresh = env.PARTY.get(env.PARTY.newUniqueId());
    expect(await status(send(fresh, 'create', { body: { name: 'x' } }))).toBe(400);
    expect(await status(send(fresh, 'create', { body: 'not json' }))).toBe(400);
    const stub = await made();
    expect(await status(send(stub, 'create', { body: { name: 'again', owner: GM } }))).toBe(409);
  });

  test('H2-AC4 session: an object with no party is 404; no seat or a non-join body is 400', async () => {
    const none = env.PARTY.get(env.PARTY.newUniqueId());
    expect(await status(send(none, 'session', { seat: 'p@example.test', body: { kind: 'join', secret: 'x' } }))).toBe(
      404,
    );
    const stub = await made();
    expect(await status(send(stub, 'session', { body: { kind: 'join', secret: 'x' } }))).toBe(400);
    expect(await status(send(stub, 'session', { seat: 'p@example.test', body: { kind: 'gm', secret: 'x' } }))).toBe(
      400,
    );
    expect(await status(send(stub, 'session', { seat: 'p@example.test', body: 'not json' }))).toBe(400);
  });

  test('H2-AC4 invite reset: no role is 401, a player is 403', async () => {
    const stub = await made();
    expect(await status(send(stub, 'links/invite'))).toBe(401);
    expect(await status(send(stub, 'links/invite', { role: 'player', seat: 'p@example.test' }))).toBe(403);
    expect(await status(send(stub, 'links/gm', { role: 'gm', seat: GM }))).toBe(404);
  });

  test('H2-AC5 member sync: a body with no list is 400; an object with no party is 404; bad rows are dropped', async () => {
    const none = env.PARTY.get(env.PARTY.newUniqueId());
    expect(await status(send(none, 'members', { body: { members: [] } }))).toBe(404);
    const stub = await made();
    expect(await status(send(stub, 'members', { body: 'not json' }))).toBe(400);
    expect(await status(send(stub, 'members', { body: { members: 'x' } }))).toBe(400);
    const r = await send(stub, 'members', {
      body: {
        members: [
          { email: GM, role: 'gm' },
          { email: 'p@example.test', role: 'admin' },
          null,
          { email: 7, role: 'player' },
        ],
      },
    });
    expect(r.status).toBeLessThan(300);
    await r.arrayBuffer();
    // The valid row (the GM) is kept: the GM still reads its own view.
    expect(await status(send(stub, 'me', { method: 'GET', role: 'gm', seat: GM }))).toBe(200);
  });

  test('H2 delete: no role is 401, a player is 403, and the party stays', async () => {
    const stub = await made();
    expect(await status(send(stub, 'delete'))).toBe(401);
    expect(await status(send(stub, 'delete', { role: 'player', seat: 'p@example.test' }))).toBe(403);
    expect(await status(send(stub, 'exists', { method: 'GET' }))).toBe(204);
  });
});
