// SPEC H2-AC4 (invite exchange on the table) and the invite reset route, in the Workers runtime on the table app.
// Decisions (SPEC H): no party cookie on the table; trading the invite adds the signed-in email to party_members as a
// player; the link can be reset by the GM and members stay members. Readings R1..R12 are in ./h2.mjs; also:
//   V1 "20 misses per email per party per hour → 429 rate": the first 20 wrong secrets answer 403; from the 21st try
//      that email gets 429 `rate` on that party, even with the right secret; another email, or the same email on
//      another party, is not affected; an hour after the first miss the right secret works again.
//   V2 Time for V1 is injected by faking `Date` (tokens are signed after each clock move).
// Every test name starts with the AC id it checks. Run: node build.mjs && npx vitest run --project h2
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { sha256Forms } from '../f4-review.mjs';
import { closeAll } from '../helpers.mjs';
import {
  SECRET_RE,
  added,
  call,
  connect,
  exchange,
  fresh,
  me,
  memberMap,
  newParty,
  partyMe,
  q,
  resetInvite,
  sleep,
  useAccess,
} from './h2.mjs';

const GM = 'gm-invite@example.test';

beforeAll(() => useAccess('kid-h2-invite'));
afterAll(() => vi.restoreAllMocks());
afterEach(() => vi.useRealTimers());

const auditCount = async (partyId, actor) =>
  (await q('SELECT COUNT(*) AS c FROM audit_log WHERE party_id = ? AND actor_email = ?', partyId, actor))[0].c;
const WRONG = 'AAAAAAAAAAAAAAAAAAAAAA';

describe('H2-AC4 invite exchange', () => {
  test('H2-AC4 the right secret adds the caller as a player: 200 { role: player }, party_members row, audit_log row (R7)', async () => {
    const { partyId, invite } = await newParty(GM);
    const who = fresh('join');
    const r = await exchange(partyId, who, invite);
    expect([r.status, r.json]).toEqual([200, { role: 'player' }]);
    expect(r.res.headers.get('Set-Cookie'), 'no party cookie on the table').toBeNull();
    expect(await q('SELECT role FROM party_members WHERE party_id = ? AND email = ?', partyId, who)).toEqual([
      { role: 'player' },
    ]);
    expect(await auditCount(partyId, who)).toBeGreaterThanOrEqual(1);
    const audit = JSON.stringify(await q('SELECT * FROM audit_log WHERE party_id = ?', partyId));
    for (const f of [invite, ...(await sha256Forms(invite))]) expect(audit).not.toContain(f);
    expect((await partyMe(partyId, who)).json).toMatchObject({ role: 'player' });
    expect((await me(who)).json.parties.map((p) => p.id)).toContain(partyId);
  });

  test('H2-AC4 the email is the Access email, trimmed and lower-cased', async () => {
    const { partyId, invite } = await newParty(GM);
    const who = fresh('case');
    expect((await exchange(partyId, ` ${who.toUpperCase()} `, invite)).status).toBe(200);
    expect(await q('SELECT email FROM party_members WHERE party_id = ? AND role = ?', partyId, 'player')).toEqual([
      { email: who },
    ]);
  });

  test('H2-AC4 an existing GM stays GM; an existing player stays a player (no duplicate row)', async () => {
    const { partyId, invite } = await newParty(GM);
    const g = await exchange(partyId, GM, invite);
    expect([g.status, g.json]).toEqual([200, { role: 'gm' }]);
    const who = fresh('twice');
    await exchange(partyId, who, invite);
    const again = await exchange(partyId, who, invite);
    expect([again.status, again.json]).toEqual([200, { role: 'player' }]);
    expect(await q('SELECT email, role FROM party_members WHERE party_id = ? ORDER BY role', partyId)).toEqual([
      { email: GM, role: 'gm' },
      { email: who, role: 'player' },
    ]);
  });

  test('H2-AC4 a wrong secret: 403 and nothing written (no member, no audit row)', async () => {
    const { partyId } = await newParty(GM);
    const who = fresh('wrong');
    const before = (await q('SELECT COUNT(*) AS c FROM audit_log'))[0].c;
    for (const secret of [WRONG, 'short', '']) {
      const r = await exchange(partyId, who, secret);
      expect([400, 403], `${secret}: ${r.status}`).toContain(r.status);
    }
    expect((await exchange(partyId, who, WRONG)).status).toBe(403);
    await sleep(100);
    expect(await q('SELECT * FROM party_members WHERE party_id = ? AND email = ?', partyId, who)).toEqual([]);
    expect((await q('SELECT COUNT(*) AS c FROM audit_log'))[0].c).toBe(before);
    expect((await partyMe(partyId, who)).status).toBe(404);
  });

  test("H2-AC4 kind 'gm' is 400 invalid on the table (no GM link); a body with extra keys is 400", async () => {
    const { partyId, invite } = await newParty(GM);
    const who = fresh('kind');
    const r = await exchange(partyId, who, invite, 'gm');
    expect([r.status, r.json]).toEqual([400, { error: 'invalid' }]);
    const x = await call('POST', `/api/parties/${partyId}/session`, {
      email: who,
      body: JSON.stringify({ kind: 'join', secret: invite, role: 'gm' }),
    });
    expect(x.status).toBe(400);
    expect(await q('SELECT * FROM party_members WHERE party_id = ? AND email = ?', partyId, who)).toEqual([]);
  });

  test('H2-AC4 V1 20 misses per email per party per hour → 429 rate (even with the right secret); others unaffected; after the hour it works', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.UTC(2031, 6, 1, 10, 0, 0);
    vi.setSystemTime(T0);
    const { partyId, invite } = await newParty('gm-invite@example.test');
    const other = await newParty('gm-invite@example.test');
    const who = fresh('miss');
    for (let i = 1; i <= 20; i++) {
      const r = await exchange(partyId, who, WRONG);
      expect(r.status, `miss ${i}`).toBe(403);
    }
    const r21 = await exchange(partyId, who, WRONG);
    expect([r21.status, r21.json]).toEqual([429, { error: 'rate' }]);
    const right = await exchange(partyId, who, invite);
    expect([right.status, right.json]).toEqual([429, { error: 'rate' }]);
    expect(await q('SELECT * FROM party_members WHERE party_id = ? AND email = ?', partyId, who)).toEqual([]);
    // another email on this party, and this email on another party, are not affected
    expect((await exchange(partyId, fresh('fine'), invite)).status).toBe(200);
    expect((await exchange(other.partyId, who, other.invite)).status).toBe(200);
    vi.setSystemTime(T0 + 61 * 60 * 1000);
    const later = await exchange(partyId, who, invite);
    expect([later.status, later.json]).toEqual([200, { role: 'player' }]);
  });
});

describe('H2-AC4 invite reset', () => {
  test('H2-AC4 the GM resets the invite (R4): 200 { secret } once; the old secret fails, the new one works', async () => {
    const { partyId, invite } = await newParty(GM);
    const r = await resetInvite(partyId, GM);
    expect(r.status, r.text).toBe(200);
    expect(Object.keys(r.json)).toEqual(['secret']);
    expect(r.json.secret).toMatch(SECRET_RE);
    expect(r.json.secret).not.toBe(invite);
    expect((await exchange(partyId, fresh('old'), invite)).status).toBe(403);
    expect((await exchange(partyId, fresh('new'), r.json.secret)).status).toBe(200);
  });

  test('H2-AC4 a reset changes no membership: players stay members, keep their crawler and open sockets stay open', async () => {
    const { partyId, invite } = await newParty(GM);
    const pl = fresh('stay');
    await exchange(partyId, pl, invite);
    const added2 = fresh('stay2');
    await added(partyId, GM, added2);
    const g = await connect(partyId, GM);
    const cid = g.snap.crawlers[0].rec.id;
    const ack = await g.c.op({ opId: 'h2-reset-assign', type: 'assign', cid, base: g.snap.crawlers[0].ver, email: pl });
    expect(ack.type, JSON.stringify(ack)).toBe('ack');
    const p = await connect(partyId, pl);
    const before = await memberMap(partyId, GM);
    expect((await resetInvite(partyId, GM)).status).toBe(200);
    expect(await memberMap(partyId, GM)).toEqual(before);
    await sleep(300);
    expect(p.c.closeInfo, 'the player socket is not closed by a reset').toBeNull();
    expect((await partyMe(partyId, pl)).json).toMatchObject({ role: 'player', crawlerId: cid });
    expect((await partyMe(partyId, added2)).status).toBe(200);
    closeAll(g.c, p.c);
  });

  test('H2-AC4 only the GM resets: a player 403, a non-member 404; the secret still works', async () => {
    const { partyId, invite } = await newParty(GM);
    const pl = fresh('noreset');
    await added(partyId, GM, pl);
    expect((await resetInvite(partyId, pl)).status).toBe(403);
    expect((await resetInvite(partyId, fresh('nm'))).status).toBe(404);
    expect((await exchange(partyId, fresh('still'), invite)).status).toBe(200);
  });

  test('H2-AC4 the table has no GM link route: POST links/gm is 404 (or 400) and changes nothing', async () => {
    const { partyId, invite } = await newParty(GM);
    const r = await call('POST', `/api/parties/${partyId}/links/gm`, { email: GM });
    expect([400, 404]).toContain(r.status);
    expect(r.text).not.toMatch(/"secret"/);
    expect((await exchange(partyId, fresh('ok'), invite)).status).toBe(200);
  });
});
