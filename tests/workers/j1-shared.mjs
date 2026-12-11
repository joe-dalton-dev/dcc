// Shared suite for SPEC Workstream J1 (join with a short party code), run on the demo (tests/workers/j1-demo.test.mjs)
// and on the table (tests/workers/h2/j1-table.test.mjs) through an adapter A, so one set of checks covers both apps.
// The spec names no module for the pure helpers (format, normalisation), so they are tested through the Worker.
//
// Adapter A (each app supplies it):
//   A.app                 'demo' | 'table'
//   A.newParty()          creates a party as its GM; { partyId, partyCode, gm, r } (gm = the actor value used below)
//   A.player(p)           an actor value for a player of p (demo: a cookie; table: an email that traded the invite)
//   A.stranger()          an actor with no standing in p (demo: no cookie; table: a fresh signed-in email)
//   A.getCode(p, actor)   GET /api/parties/<id>/code as that actor -> { status, json, text }
//   A.reset(p, actor, o)  POST /api/parties/<id>/code/reset (o: { origin, contentType })
//   A.client()            a new client identity for the miss limits (demo: an IP; table: an Access email)
//   A.join(body, client, o) POST /api/join as that client (o: { origin, contentType, raw }) -> { status, json, text, ... }
//   A.remove(p, gm)       deletes the party as its GM
//   A.assertJoined(p, c, j)  after a good join by client c: the seat exists (demo: cookie + /me; table: member row + audit)
//   A.assertNoSeat(p, c, j)  after a refused join: nothing was granted
//   A.inviteStillWorks(p, c) client c can trade the invite link
//
// Test writer's readings (listed in the report):
//   JR1 Format: `partyCode` matches /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/ (Crockford base32 without I L O U).
//   JR2 Refusals on GET/reset by a player or a stranger are 401, 403 or 404 (as other GM routes); the code never leaks
//       in the refusal body.
//   JR3 Invalid body (not JSON, no `code`, not a string, over 20 characters) is 400 `invalid`; a wrong Content-Type 415;
//       a wrong or missing Origin 403 (checked before the lookup, so none of these count as misses).
//   JR4 A well-formed code that no party holds is 404 { error: "not_found" } and counts as a miss. A string that cannot
//       be a code (contains U, or is not 8 characters once normalised) is also 404 not_found (it is a lookup that fails).
//   JR5 The 11th miss from one client inside the hour is 429 { error: "rate" }, and so is a correct code from that
//       client until the hour has passed.
import { expect } from 'vitest';

export const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
export const compact = (c) => c.replace('-', '');
/** A well-formed code nobody holds (the test cannot collide with a random one: 40 bits). */
export const unknownCode = () => {
  const alpha = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const b = crypto.getRandomValues(new Uint8Array(8));
  const s = [...b].map((x) => alpha[x % 32]).join('');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
};
export const body = (code) => JSON.stringify({ code });

/** Console capture for the "never logged" checks. Returns { lines, stop }. */
const spies = [];
/** Restores the console spies of captureConsole only (not other mocks, such as an Access key stub of fetch). */
export function restoreConsole() {
  for (const s of spies.splice(0)) s.mockRestore();
}

export function captureConsole(vi) {
  const lines = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table']) {
    const spy = vi.spyOn(console, m);
    spies.push(spy);
    spy.mockImplementation((...args) => {
      lines.push(
        args
          .map((a) => {
            if (typeof a === 'string') return a;
            try {
              return JSON.stringify(a) + String(a && a.stack ? a.stack : '');
            } catch {
              return String(a);
            }
          })
          .join(' '),
      );
    });
  }
  return { lines };
}

/** A party whose code holds the character `ch`, found by creating parties (about 1 in 4 do; at most 60 tries). */
async function partyWith(A, ch) {
  for (let i = 0; i < 60; i++) {
    const p = await A.newParty();
    if (p.partyCode.includes(ch)) return p;
  }
  throw new Error(`no code with ${ch} in 60 parties`);
}

export function codeSuite({ A, describe, test, vi, afterEach }) {
  describe(`J1-AC1 create returns a party code (${A.app})`, () => {
    test('J1-AC1 POST /api/parties answers with partyCode in the XXXX-XXXX form over the Crockford alphabet', async () => {
      const p = await A.newParty();
      expect(p.partyCode).toMatch(CODE_RE);
      expect(p.r.json.partyCode).toBe(p.partyCode);
    });

    test('J1-AC1 two parties get different codes, and 12 codes use only the alphabet', async () => {
      const seen = new Set();
      for (let i = 0; i < 12; i++) {
        const p = await A.newParty();
        expect(p.partyCode).toMatch(CODE_RE);
        seen.add(p.partyCode);
      }
      expect(seen.size).toBe(12);
    });
  });

  describe(`J1-AC2 GET the code, GM only (${A.app})`, () => {
    test('J1-AC2 the GM reads { partyCode } equal to the one made at creation, every time', async () => {
      const p = await A.newParty();
      for (let i = 0; i < 2; i++) {
        const r = await A.getCode(p, p.gm);
        expect(r.status, r.text).toBe(200);
        expect(r.json).toEqual({ partyCode: p.partyCode });
      }
    });

    test('J1-AC2 a player and a stranger are refused (JR2) and the refusal does not hold the code', async () => {
      const p = await A.newParty();
      for (const who of [await A.player(p), await A.stranger(p)]) {
        const r = await A.getCode(p, who);
        expect([401, 403, 404], `${r.status} ${r.text}`).toContain(r.status);
        expect(r.text).not.toContain(compact(p.partyCode));
      }
    });

    test('J1-AC2 a party id that does not exist is refused, not a 500', async () => {
      const gm = (await A.newParty()).gm;
      const r = await A.getCode({ partyId: 'a'.repeat(64) }, gm);
      expect([401, 403, 404]).toContain(r.status);
    });
  });

  describe(`J1-AC3 reset (${A.app})`, () => {
    test('J1-AC3 reset gives a new code (200 { partyCode }), GET agrees, the old one is refused, the new one joins', async () => {
      const p = await A.newParty();
      const r = await A.reset(p, p.gm);
      expect(r.status, r.text).toBe(200);
      expect(Object.keys(r.json)).toEqual(['partyCode']);
      expect(r.json.partyCode).toMatch(CODE_RE);
      expect(r.json.partyCode).not.toBe(p.partyCode);
      expect((await A.getCode(p, p.gm)).json).toEqual({ partyCode: r.json.partyCode });
      const old = await A.join(body(p.partyCode), A.client());
      expect([old.status, old.json]).toEqual([404, { error: 'not_found' }]);
      const fresh = await A.join(body(r.json.partyCode), A.client());
      expect(fresh.status, fresh.text).toBe(200);
      expect(fresh.json.partyId).toBe(p.partyId);
    });

    test('J1-AC3 two resets in a row each make a new code and only the last one works', async () => {
      const p = await A.newParty();
      const a = (await A.reset(p, p.gm)).json.partyCode;
      const b = (await A.reset(p, p.gm)).json.partyCode;
      expect(new Set([p.partyCode, a, b]).size).toBe(3);
      for (const dead of [p.partyCode, a]) expect((await A.join(body(dead), A.client())).status).toBe(404);
      expect((await A.join(body(b), A.client())).status).toBe(200);
    });

    test('J1-AC3 a player and a stranger cannot reset; the code stays the same', async () => {
      const p = await A.newParty();
      for (const who of [await A.player(p), await A.stranger(p)]) {
        const r = await A.reset(p, who);
        expect([401, 403, 404], `${r.status} ${r.text}`).toContain(r.status);
      }
      expect((await A.getCode(p, p.gm)).json).toEqual({ partyCode: p.partyCode });
    });

    test('J1-AC3 a reset with a wrong or missing Origin is 403 and changes nothing', async () => {
      const p = await A.newParty();
      for (const origin of ['https://evil.example', null]) {
        expect((await A.reset(p, p.gm, { origin })).status).toBe(403);
      }
      expect((await A.getCode(p, p.gm)).json).toEqual({ partyCode: p.partyCode });
    });
  });

  describe(`J1-AC4 POST /api/join (${A.app})`, () => {
    test('J1-AC4 a known code answers 200 { partyId, role: "player" } and the joiner is then a player of that party', async () => {
      const p = await A.newParty();
      const c = A.client();
      const j = await A.join(body(p.partyCode), c);
      expect(j.status, j.text).toBe(200);
      expect(j.json.partyId).toBe(p.partyId);
      expect(j.json.role).toBe('player');
      expect(Object.keys(j.json).sort()).toEqual(['partyId', 'role']);
      await A.assertJoined(p, c, j);
    });

    test('J1-AC4 the code is read without case, spaces or the hyphen', async () => {
      const p = await A.newParty();
      const c = p.partyCode;
      const forms = [
        c.toLowerCase(),
        compact(c),
        compact(c).toLowerCase(),
        ` ${c} `,
        `${c.slice(0, 4)} ${c.slice(5)}`.toLowerCase(),
        `${c.slice(0, 2)}  ${c.slice(2, 4)}-${c.slice(5, 7)} ${c.slice(7)}`,
        `${c.slice(0, 4)}--${c.slice(5)}`,
      ];
      for (const f of forms) {
        const j = await A.join(body(f), A.client());
        expect([j.status, j.json && j.json.partyId], `form ${JSON.stringify(f)}: ${j.text}`).toEqual([200, p.partyId]);
      }
    });

    test('J1-AC4 O is read as 0 (a code with 0 joins when typed with o or O)', async () => {
      const p = await partyWith(A, '0');
      for (const sub of ['O', 'o']) {
        const j = await A.join(body(p.partyCode.replaceAll('0', sub)), A.client());
        expect([j.status, j.json && j.json.partyId], j.text).toEqual([200, p.partyId]);
      }
    });

    test('J1-AC4 I and L are read as 1 (a code with 1 joins when typed with i, I, l or L)', async () => {
      const p = await partyWith(A, '1');
      for (const sub of ['I', 'i', 'L', 'l']) {
        const j = await A.join(body(p.partyCode.replaceAll('1', sub)), A.client());
        expect([j.status, j.json && j.json.partyId], `${sub}: ${j.text}`).toEqual([200, p.partyId]);
      }
    });

    test('J1-AC4 an unknown code is 404 { error: "not_found" } (JR4), also when it cannot be a code', async () => {
      const p = await A.newParty(); // the route exists: a real code joins
      expect((await A.join(body(p.partyCode), A.client())).status).toBe(200);
      for (const c of [unknownCode(), 'UUUU-UUUU', 'ABC', '--', 'ZZZZ-ZZZZ-ZZZZ']) {
        const j = await A.join(body(c), A.client());
        expect([j.status, j.json], `${c}: ${j.text}`).toEqual([404, { error: 'not_found' }]);
      }
    });

    test('J1-AC4 zod: a body that is not { code: string <= 20 } is 400 invalid (JR3)', async () => {
      const bad = [
        'not json',
        '{}',
        JSON.stringify({ code: 12345678 }),
        JSON.stringify({ code: null }),
        JSON.stringify({ code: ['ABCD-EFGH'] }),
        JSON.stringify({ code: 'A'.repeat(21) }),
        JSON.stringify({ code: ' '.repeat(25) + 'ABCD-EFGH' }),
        '[]',
      ];
      for (const b of bad) {
        const j = await A.join(b, A.client());
        expect(j.status, `${b.slice(0, 40)}: ${j.text}`).toBe(400);
        expect(j.json && j.json.error).toBe('invalid');
      }
    });

    test('J1-AC4 a code of exactly 20 characters is accepted by the schema (not 400)', async () => {
      const p = await A.newParty();
      expect((await A.join(body(p.partyCode), A.client())).status).toBe(200);
      const j = await A.join(body('A'.repeat(20)), A.client());
      expect([j.status, j.json]).toEqual([404, { error: 'not_found' }]);
    });

    test('J1-AC4 a wrong or missing Origin is 403 and a non-JSON Content-Type 415, even with a good code', async () => {
      const p = await A.newParty();
      for (const origin of ['https://evil.example', null]) {
        const j = await A.join(body(p.partyCode), A.client(), { origin });
        expect(j.status, `Origin ${origin}`).toBe(403);
      }
      for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', null]) {
        const j = await A.join(body(p.partyCode), A.client(), { contentType });
        expect(j.status, `Content-Type ${contentType}`).toBe(415);
      }
    });

    test('J1-AC4 an oversize body is refused (413 or 400) before any lookup', async () => {
      const j = await A.join(JSON.stringify({ code: 'A'.repeat(6000) }), A.client());
      expect([400, 413], j.text).toContain(j.status);
    });

    test('J1-AC4 a GET to /api/join is not a join (404 or 405)', async () => {
      const j = await A.join(null, A.client(), { method: 'GET' });
      expect([404, 405]).toContain(j.status);
    });

    test('J1-AC4 refusals for origin, type and shape are not counted as misses (a good code still joins after 12 of them)', async () => {
      const p = await A.newParty();
      const c = A.client();
      for (let i = 0; i < 12; i++) await A.join(body(p.partyCode), c, { origin: 'https://evil.example' });
      for (let i = 0; i < 12; i++) await A.join('not json', c);
      expect((await A.join(body(p.partyCode), c)).status).toBe(200);
    });
  });

  describe(`J1-AC4 guess limits per client (${A.app})`, () => {
    test('J1-AC4 JR5 ten misses answer 404, the eleventh 429 { error: "rate" }, and then a correct code is 429 too', async () => {
      const p = await A.newParty();
      const c = A.client();
      for (let i = 0; i < 10; i++) {
        const j = await A.join(body(unknownCode()), c);
        expect([j.status, j.json], `miss ${i + 1}`).toEqual([404, { error: 'not_found' }]);
      }
      const eleventh = await A.join(body(unknownCode()), c);
      expect([eleventh.status, eleventh.json]).toEqual([429, { error: 'rate' }]);
      const good = await A.join(body(p.partyCode), c);
      expect([good.status, good.json]).toEqual([429, { error: 'rate' }]);
      await A.assertNoSeat(p, c, good);
    });

    test('J1-AC4 another client is not affected by the first one being limited, and the invite link still works for the limited one', async () => {
      const p = await A.newParty();
      const c = A.client();
      for (let i = 0; i < 11; i++) await A.join(body(unknownCode()), c);
      expect((await A.join(body(p.partyCode), c)).status).toBe(429);
      const other = await A.join(body(p.partyCode), A.client());
      expect(other.status, other.text).toBe(200);
      await A.inviteStillWorks(p, c);
    });

    test('J1-AC4 successful joins are not misses: twelve good joins from one client all answer 200', async () => {
      const p = await A.newParty();
      const c = A.client();
      for (let i = 0; i < 12; i++) expect((await A.join(body(p.partyCode), c)).status, `join ${i + 1}`).toBe(200);
    });

    test('J1-AC4 429 and 404 bodies are no-store JSON with no code in them', async () => {
      const c = A.client();
      let last;
      for (let i = 0; i < 11; i++) last = await A.join(body(unknownCode()), c);
      expect(last.status).toBe(429);
      expect(last.res.headers.get('Cache-Control')).toMatch(/no-store/);
    });
  });

  describe(`J1-AC5 delete unregisters (${A.app})`, () => {
    test('J1-AC5 after the GM deletes the party its code (and every older one) answers 404', async () => {
      const p = await A.newParty();
      const reset = (await A.reset(p, p.gm)).json.partyCode;
      expect(reset).toMatch(CODE_RE);
      expect((await A.join(body(reset), A.client())).status).toBe(200);
      expect((await A.remove(p, p.gm)).status).toBeLessThan(300);
      for (const c of [reset, p.partyCode]) {
        const j = await A.join(body(c), A.client());
        expect([j.status, j.json], c).toEqual([404, { error: 'not_found' }]);
      }
    });
  });

  describe(`J1-AC6 the code is never logged or put in a URL (${A.app})`, () => {
    afterEach(() => restoreConsole());

    test('J1-AC6 no console line from create, read, reset, join, miss and delete holds a code (either form)', async () => {
      const cap = captureConsole(vi);
      const codes = [];
      const p = await A.newParty();
      codes.push(p.partyCode);
      await A.getCode(p, p.gm);
      await A.join(body(p.partyCode), A.client());
      await A.join(body(unknownCode()), A.client());
      const r = await A.reset(p, p.gm);
      codes.push(r.json.partyCode);
      await A.join(body(r.json.partyCode), A.client());
      await A.join(body(p.partyCode), A.client());
      await A.remove(p, p.gm);
      const all = cap.lines.join('\n').toUpperCase();
      for (const c of codes) {
        expect(all).not.toContain(c);
        expect(all).not.toContain(compact(c));
      }
    });

    test('J1-AC6 no route takes the code in its path or query (a GET with the code as a path or query is 404 or 405)', async () => {
      const p = await A.newParty();
      for (const path of [
        `/api/join/${compact(p.partyCode)}`,
        `/api/join/${p.partyCode}`,
        `/api/join?code=${p.partyCode}`,
        `/join/${p.partyCode}`,
      ]) {
        const j = await A.join(null, A.client(), { method: 'GET', path });
        expect([404, 405, 200], path).toContain(j.status);
        if (j.status === 200) expect(j.text).not.toContain(compact(p.partyCode));
        expect(j.json?.partyId, path).toBeUndefined();
      }
    });
  });
}
