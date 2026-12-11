// SPEC F3-AC17 (integration half): nothing logged contains a link secret, its hash, a cookie value or SESSION_KEY.
// Every console method is captured across create, exchange (hit and miss), link resets, WebSocket ops (accepted,
// rejected, junk, too big) and delete. The static half (no console.* in src/worker/ outside fixed messages) is
// tests/unit/f3-static.test.mjs.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { opFrame } from '../support/f3-readings.mjs';
import {
  api,
  closeAll,
  connect,
  cookieFrom,
  cookieValue,
  cop,
  createParty,
  crawlerByName,
  env,
  exchange,
  pop,
  sleep,
  upgrade,
} from './helpers.mjs';

const METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'];
let lines;
beforeEach(() => {
  lines = [];
  for (const m of METHODS) {
    vi.spyOn(console, m).mockImplementation((...args) => {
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
});
afterEach(() => vi.restoreAllMocks());

const hex = async (s) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

test('F3-AC17 no console output contains a secret, its hash, a cookie value or SESSION_KEY', async () => {
  const secrets = [];
  const cookies = [];
  const p = await createParty();
  secrets.push(p.gmSecret, p.inviteSecret);
  cookies.push(p.gm);
  const miss = await exchange(p.partyId, 'join', 'AAAAAAAAAAAAAAAAAAAAAA');
  expect(miss.status).toBe(403);
  const pj = await exchange(p.partyId, 'join', p.inviteSecret);
  cookies.push(pj.cookie);
  const g = await connect(p.partyId, p.gm);
  const pl = await connect(p.partyId, pj.cookie);
  const dana = crawlerByName(g.snap, 'Dana').rec.id;
  await g.c.op(cop(g.snap, 'damage', dana, { amount: 3, mode: 'normal' }));
  await pl.c.op(cop(g.snap, 'damage', dana, { amount: 3, mode: 'normal' })); // forbidden
  await g.c.op(cop(g.snap, 'heal', dana, { slots: 1 })); // stale
  g.c.send('not json');
  await g.c.next('rejected', 'junk rejected');
  g.c.send('x'.repeat(130 * 1024));
  await g.c.next('rejected', 'too_big');
  await g.c.op(pop('rename', { name: '<script>x</script>' }));
  await upgrade(p.partyId, `__Host-dcc-${p.partyId}=${cookieValue(p.gm).slice(0, -3)}abc`);
  await api('GET', `/api/parties/${p.partyId}/me`, { cookie: `__Host-dcc-${p.partyId}=junk.value` });
  const inv = await api('POST', `/api/parties/${p.partyId}/links/invite`, { cookie: p.gm });
  secrets.push(inv.json.secret);
  const gmr = await api('POST', `/api/parties/${p.partyId}/links/gm`, { cookie: p.gm });
  secrets.push(gmr.json.secret);
  const fresh = cookieFrom(gmr, p.partyId);
  cookies.push(fresh);
  await sleep(50);
  const del = await api('DELETE', `/api/parties/${p.partyId}`, { cookie: fresh });
  expect([200, 204]).toContain(del.status);
  await sleep(50);
  closeAll(g.c, pl.c);

  const all = lines.join('\n');
  const banned = [env.SESSION_KEY];
  for (const s of secrets) banned.push(s, await hex(s));
  for (const c of cookies) {
    const v = cookieValue(c);
    banned.push(v, v.split('.')[4]);
  }
  for (const b of banned) {
    expect(typeof b === 'string' && b.length >= 16, 'a value to look for').toBe(true);
    expect(all.includes(b), `console output contains a secret, hash or cookie value (${b.slice(0, 4)}…)`).toBe(false);
  }
});

test('F3-AC17 a frame carrying a secret is not echoed to the console when refused', async () => {
  const p = await createParty();
  const g = await connect(p.partyId, p.gm);
  g.c.send(JSON.stringify(opFrame({ opId: 'leak-test-1', type: 'rename', name: p.gmSecret, secret: p.gmSecret })));
  await g.c.next('rejected', 'rejected');
  closeAll(g.c);
  await sleep(20);
  expect(lines.join('\n').includes(p.gmSecret)).toBe(false);
});
