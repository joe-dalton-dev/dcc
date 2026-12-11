// SPEC F3 in the Workers runtime: the "Lead decisions from review-F3" (docs/SPEC.md F3, 11 Dec 2026) and the
// updated Seats row of the caps table, written from the spec and reports/review-F3.md (M1, M2, L1, L2, L3, L6).
//   1. Lockout per client: the miss window is keyed on CF-Connecting-IP and the party; 20 misses in an hour gives
//      that client 429 `rate`, even with a right secret; other clients are unaffected; a GM link reset clears counts.
//   2. Seats: an exchange carrying a valid cookie for this party (same role, current epoch) reuses that seat (no new
//      row, same seat id, claimed crawler kept). When the role's seats are full, the oldest player seat with no
//      claimed crawler and no open socket is freed; if none, 409 `full`. GM seats (at most 4) never compete with
//      player seats (at most 36).
//   3. Every /api/ response carries Cache-Control no-store (with E1-AC5's no-transform; also checked in api()).
//   4. At most 4 open sockets per seat; a fifth closes that seat's oldest with 4002 `replaced`; the party cap of 20
//      stays.
//   5. A crawler can't be named or renamed GM (any case, trimmed): `invalid` (also tests/unit/f3-review-actions).
//   6. SESSION_KEY shorter than 32 bytes: every /api/ route answers 500 `config`, no cookie set or read.
// Readings for this file (the spec leaves them open; listed in the test report):
//   - "Oldest" is by creation; joins made 30 ms apart are ordered.
//   - Seats with a claimed crawler are made directly in storage for the "none freeable" case, because a party has at
//     most 12 crawlers and 20 sockets, so 36 unfreeable player seats can't be reached through the API. Both places
//     the spec names for a claim are written (seats.crawler and crawlers.owner), then the object is evicted.
//   - A GM role count uses seats.role in ('g', 'gm'). A fifth GM exchange with no cookie may answer 409 `full` or
//     succeed, but there are never more than 4 GM seats.
//   - A request with no CF-Connecting-IP is one client (as in every other test file).
// Every test name starts with its AC id and "(review-F3)". Run: npx vitest run tests/workers/f3-review.test.mjs
import {
  createExecutionContext,
  evictDurableObject,
  runInDurableObject,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { describe, expect, test } from 'vitest';
import { DCCPlay } from '../../dist/lib/dcc-rules.mjs';
import { assertE1 } from '../support/worker-fixtures.mjs';
import worker from './entry.mjs';
import {
  ORIGIN,
  api,
  closeAll,
  connect,
  cookieValue,
  cop,
  createParty,
  crawlerByName,
  env,
  exchange,
  join,
  pop,
  seatOf,
  sleep,
  stubOf,
  upgrade,
} from './helpers.mjs';

const IP_A = '203.0.113.10';
const IP_B = '198.51.100.7';
const IP_C = '2001:db8::42';
const from = (ip) => ({ headers: { 'CF-Connecting-IP': ip } });
const miss = (i) => `wrong-secret-${String(i).padStart(9, '0')}`;
const NO_STORE = 'no-store, no-transform';

const sql = (partyId, q, ...args) =>
  runInDurableObject(stubOf(partyId), (_i, state) => state.storage.sql.exec(q, ...args).toArray());
const seatCount = async (partyId) => (await sql(partyId, 'SELECT COUNT(*) AS n FROM seats'))[0].n;
const gmSeatCount = async (partyId) =>
  (await sql(partyId, "SELECT COUNT(*) AS n FROM seats WHERE role IN ('g', 'gm')"))[0].n;
const meOf = (partyId, cookie) => api('GET', `/api/parties/${partyId}/me`, { cookie });

/** Twenty misses from one client; each is a 403. */
async function twentyMisses(partyId, ip, kind = 'join') {
  for (let i = 1; i <= 20; i++) {
    const r = await exchange(partyId, kind, miss(i), from(ip));
    expect(r.status, `${ip} miss ${i}`).toBe(403);
  }
}
/** n joins (no cookie); every one must succeed; returns the cookies in order. */
async function joins(p, n, opts = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = await exchange(p.partyId, 'join', p.inviteSecret, opts);
    expect(r.status, `join ${i + 1}: ${r.text}`).toBe(200);
    out.push(r.cookie);
  }
  return out;
}

// ================================================================ decision 1: lockout per client
describe('F3-AC2 (review-F3) failed exchanges are counted per client', () => {
  test("F3-AC2 (review-F3) client A's 20 misses give A 429 rate even with the right secret, and no cookie", async () => {
    const p = await createParty();
    await twentyMisses(p.partyId, IP_A);
    for (const [kind, secret] of [
      ['gm', p.gmSecret],
      ['join', p.inviteSecret],
      ['join', miss(21)],
    ]) {
      const r = await exchange(p.partyId, kind, secret, from(IP_A));
      expect(r.status, `${kind} from A`).toBe(429);
      expect(r.json).toEqual({ error: 'rate' });
      expect(r.setCookies).toEqual([]);
    }
  });

  test("F3-AC2 (review-F3) client B with the right secret still gets in after A's 20 misses (the GM too)", async () => {
    const p = await createParty();
    await twentyMisses(p.partyId, IP_A);
    expect((await exchange(p.partyId, 'gm', p.gmSecret, from(IP_A))).status).toBe(429);
    const gm = await exchange(p.partyId, 'gm', p.gmSecret, from(IP_B));
    expect(gm.status, gm.text).toBe(200);
    expect(gm.cookie).toBeTruthy();
    const pl = await exchange(p.partyId, 'join', p.inviteSecret, from(IP_C));
    expect(pl.status, pl.text).toBe(200);
    expect(pl.cookie).toBeTruthy();
    // B's own misses are its own: 19 more misses from B are still 403, then B's right secret works
    for (let i = 1; i <= 19; i++) expect((await exchange(p.partyId, 'join', miss(i), from(IP_B))).status).toBe(403);
    expect((await exchange(p.partyId, 'join', p.inviteSecret, from(IP_B))).status).toBe(200);
  });

  test("F3-AC2 (review-F3) one client's misses on one party don't lock it out of another party", async () => {
    const p1 = await createParty();
    const p2 = await createParty();
    await twentyMisses(p1.partyId, IP_A);
    expect((await exchange(p1.partyId, 'join', p1.inviteSecret, from(IP_A))).status).toBe(429);
    expect((await exchange(p2.partyId, 'join', p2.inviteSecret, from(IP_A))).status).toBe(200);
    expect((await exchange(p2.partyId, 'join', miss(1), from(IP_A))).status).toBe(403);
  });

  test('F3-AC2 F3-AC14 (review-F3) the 21st miss from the same client is 429 rate', async () => {
    const p = await createParty();
    await twentyMisses(p.partyId, IP_A, 'gm');
    const r = await exchange(p.partyId, 'join', miss(21), from(IP_A));
    expect(r.status).toBe(429);
    expect(r.json).toEqual({ error: 'rate' });
  });

  test('F3-AC2 F3-AC4 (review-F3) a GM link reset clears every count: the locked-out client gets in again', async () => {
    const p = await createParty();
    await twentyMisses(p.partyId, IP_A, 'gm');
    await twentyMisses(p.partyId, IP_B, 'join');
    expect((await exchange(p.partyId, 'gm', p.gmSecret, from(IP_A))).status).toBe(429);
    expect((await exchange(p.partyId, 'join', p.inviteSecret, from(IP_B))).status).toBe(429);
    const reset = await api('POST', `/api/parties/${p.partyId}/links/gm`, { cookie: p.gm });
    expect(reset.status, reset.text).toBe(200);
    const gm = await exchange(p.partyId, 'gm', reset.json.secret, from(IP_A));
    expect(gm.status, gm.text).toBe(200);
    expect(gm.json).toEqual({ role: 'gm' });
    const pl = await exchange(p.partyId, 'join', p.inviteSecret, from(IP_B));
    expect(pl.status, `every count is cleared, not only the GM link's: ${pl.text}`).toBe(200);
    // the window starts again: 19 misses from A are still 403
    for (let i = 1; i <= 19; i++) expect((await exchange(p.partyId, 'gm', miss(i), from(IP_A))).status).toBe(403);
  });
});

// ================================================================ decision 2: seats
describe('F3-AC2 F3-AC14 (review-F3) seats are reused and freed', () => {
  test('F3-AC2 (review-F3) a player re-exchange with its valid cookie keeps the seat and the claimed crawler', async () => {
    const p = await createParty();
    const player = await join(p);
    const { c, snap } = await connect(p.partyId, player);
    const cid = snap.crawlers[1].rec.id;
    expect((await c.op(pop('claim', { cid }))).type).toBe('ack');
    closeAll(c);
    const before = await seatCount(p.partyId);
    for (let i = 0; i < 5; i++) {
      const r = await exchange(p.partyId, 'join', p.inviteSecret, { cookie: player });
      expect(r.status, r.text).toBe(200);
      expect(r.json).toEqual({ role: 'player' });
      expect(r.cookie, 'the cookie is set again').toBeTruthy();
      expect(seatOf(r.cookie), 'same seat id').toBe(seatOf(player));
      expect(await seatCount(p.partyId), 'no new seat row').toBe(before);
      const me = await meOf(p.partyId, r.cookie);
      expect(me.status).toBe(200);
      expect(me.json.crawlerId, 'the claimed crawler is kept').toBe(cid);
    }
    const again = await connect(p.partyId, player);
    expect(again.snap.you).toEqual({ role: 'player', crawlerId: cid });
    closeAll(again.c);
  });

  test('F3-AC2 (review-F3) a GM re-exchange with its valid GM cookie keeps the seat; no new row', async () => {
    const p = await createParty();
    const before = await seatCount(p.partyId);
    for (let i = 0; i < 5; i++) {
      const r = await exchange(p.partyId, 'gm', p.gmSecret, { cookie: p.gm });
      expect(r.status, r.text).toBe(200);
      expect(seatOf(r.cookie)).toBe(seatOf(p.gm));
    }
    expect(await seatCount(p.partyId)).toBe(before);
  });

  test('F3-AC2 (review-F3) no reuse for another role, an old epoch or a bad cookie: a new seat', async () => {
    const p = await createParty();
    // a GM cookie trading the invite link: a new player seat
    let n = await seatCount(p.partyId);
    const asPlayer = await exchange(p.partyId, 'join', p.inviteSecret, { cookie: p.gm });
    expect(asPlayer.status).toBe(200);
    expect(asPlayer.json).toEqual({ role: 'player' });
    expect(seatOf(asPlayer.cookie)).not.toBe(seatOf(p.gm));
    expect(await seatCount(p.partyId)).toBe(n + 1);
    // a player cookie trading the GM link: a new GM seat
    n = await seatCount(p.partyId);
    const asGm = await exchange(p.partyId, 'gm', p.gmSecret, { cookie: asPlayer.cookie });
    expect(asGm.json).toEqual({ role: 'gm' });
    expect(seatOf(asGm.cookie)).not.toBe(seatOf(asPlayer.cookie));
    expect(await seatCount(p.partyId)).toBe(n + 1);
    // a tampered cookie: a new seat
    n = await seatCount(p.partyId);
    const v = cookieValue(asPlayer.cookie).split('.');
    v[4] = (v[4][0] === 'A' ? 'B' : 'A') + v[4].slice(1);
    const tampered = `__Host-dcc-${p.partyId}=${v.join('.')}`;
    const t = await exchange(p.partyId, 'join', p.inviteSecret, { cookie: tampered });
    expect(t.status).toBe(200);
    expect(await seatCount(p.partyId)).toBe(n + 1);
    // an old-epoch player cookie after an invite reset: a new seat, and the old cookie stays signed out
    const old = asPlayer.cookie;
    const reset = await api('POST', `/api/parties/${p.partyId}/links/invite`, { cookie: p.gm });
    expect(reset.status).toBe(200);
    const fresh = await exchange(p.partyId, 'join', reset.json.secret, { cookie: old });
    expect(fresh.status).toBe(200);
    expect(fresh.cookie).not.toBe(old);
    expect((await meOf(p.partyId, old)).status).toBe(401);
    expect((await meOf(p.partyId, fresh.cookie)).status).toBe(200);
  });

  test('F3-AC2 (review-F3) a re-exchange with a valid cookie but a wrong secret is still a miss (403, no cookie)', async () => {
    const p = await createParty();
    const player = await join(p);
    const r = await exchange(p.partyId, 'join', miss(1), { cookie: player });
    expect(r.status).toBe(403);
    expect(r.setCookies).toEqual([]);
  });

  test('F3-AC14 (review-F3) 36 player seats, then a new player: the oldest idle unclaimed player seat is freed', async () => {
    const p = await createParty();
    const [first] = await joins(p, 1);
    await sleep(30);
    const rest = await joins(p, 35);
    expect(await seatCount(p.partyId)).toBe(37); // 1 GM + 36 players
    const r = await exchange(p.partyId, 'join', p.inviteSecret);
    expect(r.status, r.text).toBe(200);
    expect(r.cookie).toBeTruthy();
    expect(await seatCount(p.partyId), 'still 36 player seats').toBe(37);
    expect((await meOf(p.partyId, first)).status, 'the oldest player seat was freed').toBe(401);
    for (const c of [rest[0], rest[34], r.cookie, p.gm]) expect((await meOf(p.partyId, c)).status).toBe(200);
  });

  test('F3-AC14 (review-F3) a seat with a claimed crawler or an open socket is never freed', async () => {
    const p = await createParty();
    const [claimer] = await joins(p, 1);
    const cc = await connect(p.partyId, claimer);
    const cid = cc.snap.crawlers[0].rec.id;
    expect((await cc.c.op(pop('claim', { cid }))).type).toBe('ack');
    closeAll(cc.c);
    await sleep(30);
    const [online] = await joins(p, 1);
    const oc = await connect(p.partyId, online);
    await sleep(30);
    const [idle] = await joins(p, 1);
    await sleep(30);
    await joins(p, 33);
    expect(await seatCount(p.partyId)).toBe(37);
    const r = await exchange(p.partyId, 'join', p.inviteSecret);
    expect(r.status, r.text).toBe(200);
    expect((await meOf(p.partyId, idle)).status, 'the oldest idle unclaimed seat is the one freed').toBe(401);
    const me = await meOf(p.partyId, claimer);
    expect(me.status, 'a claimed seat is kept').toBe(200);
    expect(me.json.crawlerId).toBe(cid);
    expect((await meOf(p.partyId, online)).status, 'a seat with an open socket is kept').toBe(200);
    expect(oc.c.closeInfo).toBeNull();
    closeAll(oc.c);
  });

  test('F3-AC14 (review-F3) no player seat can be freed: 409 full, no cookie; the GM and known devices still get in', async () => {
    const p = await createParty();
    const players = await joins(p, 36);
    const seats = players.map(seatOf);
    // every player seat holds a crawler (made in storage: see the readings above), then the object restarts
    await runInDurableObject(stubOf(p.partyId), (_i, state) => {
      const db = state.storage.sql;
      const src = db.exec('SELECT * FROM crawlers ORDER BY ord LIMIT 1').one();
      seats.forEach((seat, i) => {
        const cid = `held${String(i).padStart(2, '0')}`;
        const rec = JSON.stringify({ ...JSON.parse(src.rec), id: cid });
        db.exec(
          'INSERT INTO crawlers (id, ord, ver, owner, rec) VALUES (?, ?, ?, ?, ?)',
          cid,
          100 + i,
          src.ver,
          seat,
          rec,
        );
        db.exec('UPDATE seats SET crawler = ? WHERE seat = ?', cid, seat);
      });
    });
    await evictDurableObject(stubOf(p.partyId), { webSockets: 'close' }).catch(() => {});
    const before = await seatCount(p.partyId);
    const r = await exchange(p.partyId, 'join', p.inviteSecret);
    expect(r.status, r.text).toBe(409);
    expect(r.json).toEqual({ error: 'full' });
    expect(r.setCookies).toEqual([]);
    expect(await seatCount(p.partyId)).toBe(before);
    for (const c of players.slice(0, 3)) expect((await meOf(p.partyId, c)).status).toBe(200);
    // a full player side is not a miss and never blocks the GM
    const gm = await exchange(p.partyId, 'gm', p.gmSecret);
    expect(gm.status, gm.text).toBe(200);
    // a known device re-exchanging with its cookie keeps its seat even now
    const back = await exchange(p.partyId, 'join', p.inviteSecret, { cookie: players[5] });
    expect(back.status, back.text).toBe(200);
    expect(seatOf(back.cookie)).toBe(seats[5]);
  });

  test('F3-AC14 (review-F3) GM seats (at most 4) are unaffected by 36 player seats', async () => {
    const p = await createParty();
    const gms = [p.gm];
    for (let i = 0; i < 3; i++) {
      const r = await exchange(p.partyId, 'gm', p.gmSecret);
      expect(r.status, `GM seat ${i + 2}: ${r.text}`).toBe(200);
      gms.push(r.cookie);
    }
    await joins(p, 36);
    expect(await seatCount(p.partyId)).toBe(40);
    expect(await gmSeatCount(p.partyId)).toBe(4);
    for (const c of gms) expect((await meOf(p.partyId, c)).status).toBe(200);
    // more players: player seats are freed, never a GM seat
    await joins(p, 5);
    expect(await seatCount(p.partyId)).toBe(40);
    for (const c of gms) expect((await meOf(p.partyId, c)).status, 'a GM seat is never freed for a player').toBe(200);
    // a fifth GM device with no cookie: never a fifth GM seat, and never at a player's expense
    const fifth = await exchange(p.partyId, 'gm', p.gmSecret);
    if (fifth.status === 409) expect(fifth.json).toEqual({ error: 'full' });
    else expect(fifth.status, fifth.text).toBe(200);
    expect(await gmSeatCount(p.partyId)).toBeLessThanOrEqual(4);
    expect(await seatCount(p.partyId)).toBeLessThanOrEqual(40);
    // a GM device that already has its cookie always gets back in
    expect((await exchange(p.partyId, 'gm', p.gmSecret, { cookie: gms[1] })).status).toBe(200);
  });

  test("F3-AC14 (review-F3) review M2: one player's 39 exchanges no longer lock the GM out", async () => {
    const p = await createParty();
    for (let i = 0; i < 39; i++) {
      const r = await exchange(p.partyId, 'join', p.inviteSecret, from(IP_A));
      expect(r.status, `join ${i + 1}: ${r.text}`).toBe(200);
    }
    expect(await seatCount(p.partyId)).toBeLessThanOrEqual(37);
    const gm = await exchange(p.partyId, 'gm', p.gmSecret, from(IP_B));
    expect(gm.status, gm.text).toBe(200);
    expect(gm.json).toEqual({ role: 'gm' });
    // a 40th player still gets a seat too
    expect((await exchange(p.partyId, 'join', p.inviteSecret, from(IP_C))).status).toBe(200);
  });

  test('F3-AC14 (review-F3) one device opening the invite link 39 times with its cookie keeps one seat', async () => {
    const p = await createParty();
    let cookie = await join(p);
    const seat = seatOf(cookie);
    for (let i = 0; i < 39; i++) {
      const r = await exchange(p.partyId, 'join', p.inviteSecret, { cookie });
      expect(r.status).toBe(200);
      cookie = r.cookie || cookie;
      expect(seatOf(cookie)).toBe(seat);
    }
    expect(await seatCount(p.partyId)).toBe(2);
  });
});

// ================================================================ decision 3: Cache-Control no-store on /api/
describe('F3-AC3 (review-F3) every /api/ response is no-store', () => {
  test('F3-AC3 (review-F3) create, exchange, miss, /me, link reset, upgrade refusal, 404, 405 and delete: no-store', async () => {
    const p = await createParty();
    expect(p.r.res.headers.get('Cache-Control'), 'the create answer carries the secrets').toBe(NO_STORE);
    const id = p.partyId;
    const answers = [
      await exchange(id, 'join', p.inviteSecret),
      await exchange(id, 'join', miss(1)),
      await meOf(id, p.gm),
      await meOf(id, null),
      await api('POST', `/api/parties/${id}/links/invite`, { cookie: p.gm }),
      await upgrade(id, p.gm, { origin: 'https://evil.example' }),
      await api('GET', `/api/parties/${env.PARTY.newUniqueId().toString()}/me`, { cookie: p.gm }),
      await api('OPTIONS', '/api/parties'),
      await api('PUT', `/api/parties/${id}`),
      await api('GET', '/api/nothing'),
      await api('DELETE', `/api/parties/${id}`, { cookie: p.gm }),
      await meOf(id, p.gm),
    ];
    for (const a of answers) expect(a.res.headers.get('Cache-Control'), `${a.status} ${a.text}`).toBe(NO_STORE);
  });

  test('F3-AC3 (review-F3) the pages on the demo keep E1-AC5 public Cache-Control', async () => {
    const p = await createParty();
    for (const path of [`/p/${p.partyId}`, '/tracker/', '/']) {
      const r = await api('GET', path);
      expect(r.status).toBe(200);
      expect(r.res.headers.get('Cache-Control')).toBe('public, max-age=0, must-revalidate, no-transform');
    }
  });
});

// ================================================================ decision 4: sockets per seat
describe('F3-AC14 (review-F3) at most 4 sockets per seat', () => {
  test("F3-AC14 (review-F3) a 5th socket on one seat closes that seat's oldest with 4002; the others stay", async () => {
    const p = await createParty();
    const player = await join(p);
    const gmSockets = [];
    for (let i = 0; i < 4; i++) {
      gmSockets.push((await connect(p.partyId, p.gm)).c);
      await sleep(10);
    }
    const pc = (await connect(p.partyId, player)).c;
    const fifth = await connect(p.partyId, p.gm);
    expect(fifth.snap.type).toBe('snapshot');
    expect(await gmSockets[0].closedCode(), "the seat's oldest socket").toBe(4002);
    if (gmSockets[0].closeInfo.reason) expect(gmSockets[0].closeInfo.reason).toBe('replaced');
    await sleep(200);
    for (const s of gmSockets.slice(1)) expect(s.closeInfo, 'the newer sockets stay open').toBeNull();
    expect(pc.closeInfo, "another seat's socket is untouched").toBeNull();
    // the remaining sockets still get events
    const dana = crawlerByName(fifth.snap, 'Dana').rec.id;
    const ack = await fifth.c.op(cop(fifth.snap, 'adjust', dana, { field: 'popularity', delta: 1 }));
    expect(ack.type).toBe('ack');
    for (const s of [gmSockets[1], gmSockets[3], pc]) {
      await s.next((m) => m.type === 'event' && m.version === ack.version, 'event after the replacement');
    }
    // a 6th closes the next oldest
    const sixth = await connect(p.partyId, p.gm);
    expect(await gmSockets[1].closedCode()).toBe(4002);
    closeAll(sixth.c, fifth.c, ...gmSockets, pc);
  });

  test('F3-AC14 (review-F3) one player seat can no longer take every connection: the GM still connects', async () => {
    const p = await createParty();
    const player = await join(p);
    const mine = [];
    for (let i = 0; i < 8; i++) {
      const u = await upgrade(p.partyId, player);
      expect(u.status, `player socket ${i + 1}: ${u.text}`).toBe(101);
      await u.client.next('snapshot', 'snapshot');
      mine.push(u.client);
    }
    await sleep(100);
    expect(mine.filter((c) => c.closeInfo === null).length, 'at most 4 open on one seat').toBe(4);
    expect(mine.filter((c) => c.closeInfo && c.closeInfo.code === 4002).length).toBe(4);
    const g = await connect(p.partyId, p.gm);
    expect(g.snap.you.role).toBe('gm');
    closeAll(g.c, ...mine);
  });

  test('F3-AC14 (review-F3) the party cap of 20 still holds: 5 seats x 4 sockets, then 429 full', async () => {
    const p = await createParty();
    const cookies = [p.gm, ...(await joins(p, 5))];
    const open = [];
    for (const cookie of cookies.slice(0, 5)) {
      for (let i = 0; i < 4; i++) open.push((await connect(p.partyId, cookie)).c);
    }
    const u = await upgrade(p.partyId, cookies[5]);
    expect(u.status).toBe(429);
    expect(u.json).toEqual({ error: 'full' });
    expect(u.client).toBeNull();
    await sleep(100);
    expect(
      open.every((c) => c.closeInfo === null),
      'a refused upgrade closes nothing',
    ).toBe(true);
    closeAll(...open);
  });
});

// ================================================================ decision 5: no crawler named GM
describe('F3-AC12 (review-F3) no crawler named GM', () => {
  test('F3-AC12 (review-F3) edit name to GM (any case, trimmed) is rejected invalid, for the GM and the owner', async () => {
    const p = await createParty();
    const player = await join(p);
    const g = await connect(p.partyId, p.gm);
    const pl = await connect(p.partyId, player);
    const marcus = crawlerByName(pl.snap, 'Marcus').rec.id;
    expect((await pl.c.op(pop('claim', { cid: marcus }))).type).toBe('ack');
    const dana = crawlerByName(g.snap, 'Dana').rec.id;
    for (const name of ['GM', 'gm', ' Gm ', 'gM  ']) {
      let snap = await g.c.resync();
      expect(await g.c.op(cop(snap, 'edit', dana, { field: 'name', value: name }))).toMatchObject({
        type: 'rejected',
        code: 'invalid',
      });
      snap = await pl.c.resync();
      expect(await pl.c.op(cop(snap, 'edit', marcus, { field: 'name', value: name }))).toMatchObject({
        type: 'rejected',
        code: 'invalid',
      });
    }
    const after = await g.c.resync();
    expect(after.crawlers.map((x) => x.rec.identity.name.trim().toLowerCase())).not.toContain('gm');
    closeAll(g.c, pl.c);
  });

  test('F3-AC12 F3-AC13 (review-F3) importing a crawler named GM is rejected invalid with no change', async () => {
    const p = await createParty();
    const { c, snap } = await connect(p.partyId, p.gm);
    const rec = JSON.parse(JSON.stringify(crawlerByName(snap, 'Sam').rec));
    for (const name of ['GM', ' gm ']) {
      rec.identity.name = name;
      const r = await c.op(pop('import', { codes: [DCCPlay.exportCode(rec)] }));
      expect(r).toMatchObject({ type: 'rejected', code: 'invalid' });
    }
    const after = await c.resync();
    expect(after.version).toBe(snap.version);
    expect(after.crawlers.length).toBe(snap.crawlers.length);
    closeAll(c);
  });
});

// ================================================================ decision 6: SESSION_KEY at least 32 bytes
/** The real Worker with this project's bindings and SESSION_KEY replaced. */
async function withKey(key, method, path, { cookie, body, upgradeWs = false } = {}) {
  const headers = new Headers({ Origin: ORIGIN });
  if (method !== 'GET') headers.set('Content-Type', 'application/json');
  if (cookie) headers.set('Cookie', cookie);
  if (upgradeWs) {
    headers.set('Upgrade', 'websocket');
    headers.set('Connection', 'Upgrade');
  }
  const over = { ...env };
  if (key === undefined) delete over.SESSION_KEY;
  else over.SESSION_KEY = key;
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body }), over, ctx);
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { res, status: res.status, text };
}
const b64 = (n) => {
  let s = '';
  for (const b of crypto.getRandomValues(new Uint8Array(n))) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

describe('F3-AC5 (review-F3) SESSION_KEY must decode to at least 32 bytes', () => {
  for (const [why, key] of [
    ['16 bytes', b64(16)],
    ['31 bytes', b64(31)],
    ['empty', ''],
    ['missing', undefined],
  ]) {
    test(`F3-AC5 (review-F3) SESSION_KEY ${why}: every /api/ route answers 500 config with no cookie`, async () => {
      const p = await createParty(); // under the project's 32-byte key
      const id = p.partyId;
      const routes = [
        ['POST', '/api/parties', {}],
        ['POST', `/api/parties/${id}/session`, { body: JSON.stringify({ kind: 'gm', secret: p.gmSecret }) }],
        ['GET', `/api/parties/${id}/me`, { cookie: p.gm }],
        ['POST', `/api/parties/${id}/links/invite`, { cookie: p.gm }],
        ['GET', `/api/parties/${id}/ws`, { cookie: p.gm, upgradeWs: true }],
        ['DELETE', `/api/parties/${id}`, { cookie: p.gm }],
      ];
      for (const [method, path, opts] of routes) {
        const r = await withKey(key, method, path, opts);
        expect(r.status, `${method} ${path}: ${r.text}`).toBe(500);
        expect(JSON.parse(r.text)).toEqual({ error: 'config' });
        expect(r.res.headers.getSetCookie(), `${method} ${path}: no cookie`).toEqual([]);
        assertE1(r.res, 'demo', `${method} ${path}`, { api: true });
      }
      // nothing was changed: the party, its links and the GM cookie still work under the right key
      expect((await meOf(id, p.gm)).status).toBe(200);
      expect((await exchange(id, 'gm', p.gmSecret, { cookie: p.gm })).status).toBe(200);
    });
  }

  test('F3-AC5 (review-F3) a 32-byte SESSION_KEY works (the project key is exactly 32 bytes)', async () => {
    const r = await withKey(b64(32), 'POST', '/api/parties');
    expect(r.status, r.text).toBe(201);
    const id = JSON.parse(r.text).partyId;
    const set = r.res.headers.getSetCookie().find((c) => c.startsWith(`__Host-dcc-${id}=`));
    expect(set, 'the creator receives the GM cookie').toBeTruthy();
  });
});
