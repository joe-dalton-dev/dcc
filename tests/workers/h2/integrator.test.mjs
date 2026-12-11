// integrator, wave 2. SPEC H2 (table parties) edges the h2 suite does not reach, so src/worker/table.js keeps its 95%
// gate: a party-route body with no Content-Type (415, H7-AC3), the hourly member-change limit on a remove (H2-AC5),
// and the Worker's answers when the Party object refuses an invite reset, the member list or a delete (env: the
// object reached through a wrapped PARTY namespace that answers some paths itself). Readings R1..R12 are in ./h2.mjs.
// Run: node build.mjs && npx vitest run --project h2
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { ORIGIN, added, direct, env, fresh, newParty, q, removeMember, useAccess } from './h2.mjs';

// On GM_EMAILS in ./wrangler.test.json; used by this file only.
const GM = 'gm-int@example.test';

beforeAll(() => useAccess('kid-h2-integrator'));
afterAll(() => vi.restoreAllMocks());

/** PARTY with each stub answering `answers[path]` ({ status }) itself and passing every other path through. */
function answering(answers) {
  return new Proxy(env.PARTY, {
    get(t, k) {
      const v = t[k];
      if (k === 'get') {
        return (id) => {
          const real = v.call(t, id);
          return {
            fetch(url, init) {
              const path = new URL(typeof url === 'string' ? url : url.url).pathname.slice(1);
              if (path in answers) return Promise.resolve(new Response(null, { status: answers[path].status }));
              return real.fetch(url, init);
            },
          };
        };
      }
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}
const audits = async (partyId, action) =>
  (await q('SELECT COUNT(*) AS c FROM audit_log WHERE party_id = ? AND action = ?', partyId, action))[0].c;
const partyRows = async (partyId) => (await q('SELECT COUNT(*) AS c FROM parties WHERE id = ?', partyId))[0].c;

describe('H2 table API edges (integrator, wave 2)', () => {
  test('H7-AC3 H2-AC5 a member add with a body and no Content-Type is 415 content_type, nothing added', async () => {
    const { partyId } = await newParty(GM);
    const who = fresh('noct');
    const r = await direct('POST', `/api/parties/${partyId}/members`, {
      email: GM,
      headers: { Origin: ORIGIN },
      body: JSON.stringify({ email: who }),
    });
    expect([r.status, r.json]).toEqual([415, { error: 'content_type' }]);
    expect((await q('SELECT COUNT(*) AS c FROM party_members WHERE email = ?', who))[0].c).toBe(0);
  });

  test('H2-AC5 a remove past 60 member changes in the hour is 429 rate and the member stays', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('rate-rm');
    await added(partyId, GM, pl);
    // 59 more changes in the last hour (the add above is the 60th), written as the Worker writes them.
    const at = new Date(Date.now() - 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    for (let i = 0; i < 59; i++) {
      await q(
        "INSERT INTO audit_log (at, party_id, actor_email, action, detail) VALUES (?, ?, ?, 'member_add', NULL)",
        at,
        partyId,
        GM,
      );
    }
    const r = await removeMember(partyId, GM, pl);
    expect([r.status, r.json]).toEqual([429, { error: 'rate' }]);
    expect((await q('SELECT role FROM party_members WHERE party_id = ? AND email = ?', partyId, pl)).length).toBe(1);
    await q('DELETE FROM audit_log WHERE actor_email = ?', GM);
  });

  test('H2-AC4 env: an invite reset the object refuses is passed on, and no invite_reset audit row is written', async () => {
    const { partyId } = await newParty(GM);
    const r = await direct('POST', `/api/parties/${partyId}/links/invite`, {
      email: GM,
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      over: { PARTY: answering({ 'links/invite': { status: 503 } }) },
    });
    expect(r.status).toBe(503);
    expect(await audits(partyId, 'invite_reset')).toBe(0);
  });

  test('H2-AC5 env: when the object does not answer the owners, the member list still lists every member, no crawlers', async () => {
    const { partyId } = await newParty(GM);
    const pl = fresh('list');
    await added(partyId, GM, pl);
    const r = await direct('GET', `/api/parties/${partyId}/members`, {
      email: GM,
      over: { PARTY: answering({ members: { status: 503 } }) },
    });
    expect(r.status).toBe(200);
    expect(r.json).toEqual([
      { email: GM, role: 'gm', crawlers: [] },
      { email: pl, role: 'player', crawlers: [] },
    ]);
  });

  test('H2 env: a delete the object answers 404 (already gone) still removes the D1 rows (204)', async () => {
    const { partyId } = await newParty(GM);
    const r = await direct('DELETE', `/api/parties/${partyId}`, {
      email: GM,
      headers: { Origin: ORIGIN },
      over: { PARTY: answering({ delete: { status: 404 } }) },
    });
    expect(r.status).toBe(204);
    expect(await partyRows(partyId)).toBe(0);
    expect(await audits(partyId, 'party_delete')).toBe(1);
  });

  test('H2 env: a delete the object fails is 500 delete_failed and the D1 rows stay', async () => {
    const { partyId } = await newParty(GM);
    const r = await direct('DELETE', `/api/parties/${partyId}`, {
      email: GM,
      headers: { Origin: ORIGIN },
      over: { PARTY: answering({ delete: { status: 500 } }) },
    });
    expect([r.status, r.json]).toEqual([500, { error: 'delete_failed' }]);
    expect(await partyRows(partyId)).toBe(1);
    expect(await audits(partyId, 'party_delete')).toBe(0);
  });
});
