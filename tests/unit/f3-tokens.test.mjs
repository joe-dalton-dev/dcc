// SPEC F3 (party server): src/worker/tokens.js, from SPEC F "Interfaces", "HTTP routes" (the cookie) and F3-AC1,
// AC2, AC5. Gate: 100% of lines and branches (SPEC "F coverage and tests").
//   newSecret() 16 random bytes, base64url; hashSecret(s) SHA-256 hex; safeEqual(a, b) constant time;
//   importSessionKey(b64); signSession({ partyId, role, seat, epoch }, key) -> 1.<g|p>.<seat>.<epoch>.<sig>, sig =
//   base64url HMAC-SHA-256 of `1|partyId|role|seat|epoch`; verifySession(value, partyId, key) -> { ok: true, role,
//   seat, epoch } or { ok: false }, never throws; cookieName(partyId); setCookie(name, value); clearCookie(name).
// Readings (tests/support/f3-readings.mjs): roles are 'gm' / 'player' (R3). The spec does not say whether `role` in
// the MAC input is the letter (g|p) or the word; signSession may use either, and forged cookies are made with both.
// Every call is awaited, so a sync or async implementation both pass. Every test name starts with its AC id.
// Run: node --test tests/unit/f3-tokens.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, ROLE_LETTER, parseSetCookie, workerModule } from '../support/f3-readings.mjs';

const mod = await load(workerModule('tokens.js'), import.meta.url);
const fn = (name) => need(mod, name, 'src/worker/tokens.js');

const PARTY_A = 'a'.repeat(32) + '0123456789abcdef'.repeat(2);
const PARTY_B = 'b'.repeat(64);
const KEY_B64 = randomBytes(32).toString('base64url');
const OTHER_B64 = randomBytes(32).toString('base64url');
const SEAT = 'Seat_7-xY';
const DAY = 24 * 3600 * 1000;

const key = () => fn('importSessionKey')(KEY_B64);
const hmac = (b64, text) => createHmac('sha256', Buffer.from(b64, 'base64url')).update(text).digest('base64url');
/** A cookie value signed here with the raw key, using either MAC form for the role. */
function forge({ partyId = PARTY_A, letter = 'g', macRole = letter, seat = SEAT, epoch = 1, b64 = KEY_B64 } = {}) {
  return `1.${letter}.${seat}.${epoch}.${hmac(b64, `1|${partyId}|${macRole}|${seat}|${epoch}`)}`;
}
const WORD = { g: 'gm', p: 'player' };

async function verify(value, partyId = PARTY_A, k) {
  let out;
  await assert.doesNotReject(
    async () => {
      out = await fn('verifySession')(value, partyId, k ?? (await key()));
    },
    `verifySession must never throw (value ${String(value).slice(0, 40)})`,
  );
  return out;
}
async function refused(value, why, partyId, k) {
  const out = await verify(value, partyId, k);
  assert.ok(out && typeof out === 'object', `verifySession returns an object (${why})`);
  assert.equal(out.ok, false, `refused: ${why}`);
  for (const f of ['role', 'seat', 'epoch']) assert.equal(out[f], undefined, `a refusal carries no ${f} (${why})`);
}

// ================================================================ newSecret
test('F3-AC1 newSecret: 16 random bytes as base64url (22 characters, no padding)', async () => {
  for (let i = 0; i < 20; i++) {
    const s = await fn('newSecret')();
    assert.match(s, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(Buffer.from(s, 'base64url').length, 16);
  }
});

test('F3-AC1 newSecret: 500 secrets are all different', async () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) seen.add(await fn('newSecret')());
  assert.equal(seen.size, 500);
});

test('F3-AC1 newSecret: the bytes come from crypto.getRandomValues', async (t) => {
  const real = crypto.getRandomValues;
  let calls = 0;
  crypto.getRandomValues = (arr) => {
    calls++;
    for (let i = 0; i < arr.length; i++) arr[i] = (i * 17 + 3) & 255;
    return arr;
  };
  t.after(() => {
    crypto.getRandomValues = real;
  });
  const s = await fn('newSecret')();
  crypto.getRandomValues = real;
  assert.ok(calls >= 1, 'newSecret calls crypto.getRandomValues');
  const want = Buffer.from(Array.from({ length: 16 }, (_, i) => (i * 17 + 3) & 255)).toString('base64url');
  assert.equal(s, want);
});

// ================================================================ hashSecret
test('F3-AC1 hashSecret: SHA-256 of the secret, lowercase hex', async () => {
  for (const s of ['abc', 'Zm9vYmFyYmF6cXV4cXV1eA', '', 'ünï-cödé']) {
    const want = createHash('sha256').update(s, 'utf8').digest('hex');
    assert.equal(await fn('hashSecret')(s), want, `hashSecret(${JSON.stringify(s)})`);
  }
});

test('F3-AC1 hashSecret: the hash never contains the secret, and different secrets hash differently', async () => {
  const a = await fn('newSecret')();
  const b = await fn('newSecret')();
  const ha = await fn('hashSecret')(a);
  assert.match(ha, /^[0-9a-f]{64}$/);
  assert.ok(!ha.includes(a));
  assert.notEqual(ha, await fn('hashSecret')(b));
});

// ================================================================ safeEqual
test('F3-AC2 safeEqual: true only for the same string', async () => {
  const h = createHash('sha256').update('x').digest('hex');
  const eq = fn('safeEqual');
  assert.equal(await eq(h, h), true);
  assert.equal(await eq(h, String(h)), true);
  assert.equal(await eq('abc', 'abc'), true);
  const flip = (s, i) => s.slice(0, i) + (s[i] === '0' ? '1' : '0') + s.slice(i + 1);
  for (const i of [0, 1, 31, 62, 63]) assert.equal(await eq(h, flip(h, i)), false, `differs at ${i}`);
  assert.equal(await eq('abc', 'abd'), false);
  assert.equal(await eq('abc', 'ABC'), false);
});

test('F3-AC2 safeEqual: different lengths and missing values are false, not a throw', async () => {
  const eq = fn('safeEqual');
  assert.equal(await eq('abc', 'abcd'), false);
  assert.equal(await eq('abcd', 'abc'), false);
  assert.equal(await eq('abc', ''), false);
  assert.equal(await eq('', 'abc'), false);
  assert.equal(await eq('abc', undefined), false);
  assert.equal(await eq(undefined, 'abc'), false);
  assert.equal(await eq(null, 'abc'), false);
  assert.equal(await eq('abc', null), false);
});

// ================================================================ importSessionKey, signSession
test('F3-AC5 importSessionKey: an HMAC SHA-256 CryptoKey from 32 base64url bytes', async () => {
  const k = await key();
  assert.ok(k instanceof CryptoKey, 'a CryptoKey');
  assert.equal(k.algorithm.name, 'HMAC');
  assert.equal(k.algorithm.hash.name, 'SHA-256');
});

for (const role of [ROLE.gm, ROLE.player]) {
  test(`F3-AC5 signSession (${role}): 1.<${ROLE_LETTER[role]}>.<seat>.<epoch>.<base64url HMAC-SHA-256>`, async () => {
    const v = await fn('signSession')({ partyId: PARTY_A, role, seat: SEAT, epoch: 4 }, await key());
    const parts = v.split('.');
    assert.equal(parts.length, 5, `value ${v}`);
    assert.deepEqual(parts.slice(0, 4), ['1', ROLE_LETTER[role], SEAT, '4']);
    const sig = parts[4];
    assert.match(sig, /^[A-Za-z0-9_-]{43}$/, 'the signature is base64url of 32 bytes, no padding');
    const forms = [ROLE_LETTER[role], role].map((r) => hmac(KEY_B64, `1|${PARTY_A}|${r}|${SEAT}|4`));
    assert.ok(forms.includes(sig), 'sig = HMAC-SHA-256 of 1|partyId|role|seat|epoch under the session key');
  });
}

test('F3-AC5 signSession: the value never contains the session key, and depends on party, seat and epoch', async () => {
  const k = await key();
  const s = (o) => fn('signSession')({ partyId: PARTY_A, role: ROLE.gm, seat: SEAT, epoch: 1, ...o }, k);
  const base = await s({});
  assert.ok(!base.includes(KEY_B64));
  const sig = (v) => v.split('.')[4];
  assert.notEqual(sig(base), sig(await s({ partyId: PARTY_B })));
  assert.notEqual(sig(base), sig(await s({ seat: 'other' })));
  assert.notEqual(sig(base), sig(await s({ epoch: 2 })));
  assert.notEqual(sig(base), sig(await s({ role: ROLE.player })));
  const other = await fn('signSession')(
    { partyId: PARTY_A, role: ROLE.gm, seat: SEAT, epoch: 1 },
    await fn('importSessionKey')(OTHER_B64),
  );
  assert.notEqual(sig(base), sig(other));
});

// ================================================================ verifySession
test('F3-AC5 verifySession: a signed GM and player cookie verify with role, seat and epoch', async () => {
  const k = await key();
  for (const role of [ROLE.gm, ROLE.player]) {
    const v = await fn('signSession')({ partyId: PARTY_A, role, seat: SEAT, epoch: 9 }, k);
    const out = await verify(v, PARTY_A, k);
    assert.equal(out.ok, true, `${role} cookie verifies`);
    assert.equal(out.role, role);
    assert.equal(out.seat, SEAT);
    assert.equal(Number(out.epoch), 9);
  }
});

test('F3-AC5 verifySession: still valid 7 days (and a year) later; the link epoch, not time, ends a session', async (t) => {
  const k = await key();
  const v = await fn('signSession')({ partyId: PARTY_A, role: ROLE.player, seat: SEAT, epoch: 2 }, k);
  const start = Date.UTC(2031, 0, 1);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  assert.equal((await verify(v, PARTY_A, k)).ok, true);
  t.mock.timers.setTime(start + 7 * DAY);
  assert.equal((await verify(v, PARTY_A, k)).ok, true, 'valid 7 days later');
  t.mock.timers.setTime(start + 400 * DAY);
  assert.equal((await verify(v, PARTY_A, k)).ok, true, 'valid 400 days later');
});

test('F3-AC5 verifySession: a cookie for another party is refused', async () => {
  const k = await key();
  const v = await fn('signSession')({ partyId: PARTY_B, role: ROLE.gm, seat: SEAT, epoch: 1 }, k);
  await refused(v, 'signed for party B, checked for party A', PARTY_A, k);
});

test('F3-AC5 verifySession: a cookie signed under another key is refused', async () => {
  const other = await fn('importSessionKey')(OTHER_B64);
  const v = await fn('signSession')({ partyId: PARTY_A, role: ROLE.gm, seat: SEAT, epoch: 1 }, other);
  await refused(v, 'another key');
  for (const letter of ['g', 'p']) {
    for (const macRole of [letter, WORD[letter]]) await refused(forge({ letter, macRole, b64: OTHER_B64 }), 'forged');
  }
});

test('F3-AC5 verifySession: any tampered part is refused (bad signature)', async () => {
  const k = await key();
  const v = await fn('signSession')({ partyId: PARTY_A, role: ROLE.player, seat: SEAT, epoch: 3 }, k);
  const [ver, r, seat, epoch, sig] = v.split('.');
  const flip = (s, i) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
  await refused([ver, 'g', seat, epoch, sig].join('.'), 'player promoted to g');
  await refused([ver, r, 'Seat_8-xY', epoch, sig].join('.'), 'seat changed');
  await refused([ver, r, seat, '4', sig].join('.'), 'epoch changed');
  await refused([ver, r, seat, epoch, flip(sig, 5)].join('.'), 'signature changed');
  await refused([ver, r, seat, epoch, flip(sig, 20)].join('.'), 'signature changed');
  await refused([ver, r, seat, epoch, ''].join('.'), 'signature empty');
  await refused([ver, r, seat, epoch, sig.slice(0, 20)].join('.'), 'signature cut short');
  await refused(['2', r, seat, epoch, sig].join('.'), 'version 2');
  await refused([r, seat, epoch, sig].join('.'), 'version missing');
  await refused([ver, r, seat, epoch, sig, 'x'].join('.'), 'six parts');
  await refused(v + '.', 'trailing dot');
});

test('F3-AC5 verifySession: an unknown role is refused even with a valid signature', async () => {
  for (const letter of ['x', 'a', 'G', 'gm', 'player', 'admin', '']) {
    for (const macRole of [letter, `${letter}x`]) {
      await refused(forge({ letter, macRole }), `role ${JSON.stringify(letter)}`);
    }
  }
});

test('F3-AC5 verifySession: forged values in both MAC forms verify only with the real key (control)', async () => {
  // Control for the forged-cookie tests: the right key, the right party and a known role do verify in one MAC form.
  const k = await key();
  for (const letter of ['g', 'p']) {
    const outs = [];
    for (const macRole of [letter, WORD[letter]]) outs.push(await verify(forge({ letter, macRole }), PARTY_A, k));
    assert.equal(outs.filter((o) => o.ok).length, 1, `exactly one MAC form is the implementation's (${letter})`);
  }
});

test('F3-AC5 verifySession: garbage and non-strings are refused, never thrown', async () => {
  const k = await key();
  const values = [
    '',
    '.',
    '....',
    '1....',
    'not a cookie',
    '1.g.seat.1',
    '1.g.seat.1.%%%%',
    'x'.repeat(10000),
    '1.g.' + 'a'.repeat(5000) + '.1.' + 'b'.repeat(43),
    undefined,
    null,
    123,
    {},
    [],
    ['1', 'g'],
  ];
  for (const v of values) await refused(v, `value ${JSON.stringify(v)?.slice(0, 30)}`, PARTY_A, k);
});

test('F3-AC5 verifySession: a missing or wrong party id is refused, never thrown', async () => {
  const k = await key();
  const v = await fn('signSession')({ partyId: PARTY_A, role: ROLE.gm, seat: SEAT, epoch: 1 }, k);
  for (const p of [undefined, null, '', PARTY_A.toUpperCase(), PARTY_A + '0']) {
    let out;
    await assert.doesNotReject(async () => {
      out = await fn('verifySession')(v, p, k);
    });
    assert.equal(out && out.ok, false, `party ${p}`);
  }
});

// ================================================================ cookies
test('F3-AC2 cookieName: __Host-dcc-<partyId>', async () => {
  assert.equal(await fn('cookieName')(PARTY_A), `__Host-dcc-${PARTY_A}`);
  assert.equal(await fn('cookieName')(PARTY_B), `__Host-dcc-${PARTY_B}`);
});

test('F3-AC2 setCookie: exactly Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=34560000, no Domain', async () => {
  const name = `__Host-dcc-${PARTY_A}`;
  const c = parseSetCookie(await fn('setCookie')(name, '1.g.seat.1.sig'));
  assert.equal(c.name, name);
  assert.equal(c.value, '1.g.seat.1.sig');
  assert.deepEqual(c.attrs, { path: '/', secure: true, httponly: true, samesite: 'Lax', 'max-age': '34560000' });
});

test('F3-AC15 clearCookie: same name, empty value, expired now, with Path=/ and Secure and no Domain', async () => {
  const name = `__Host-dcc-${PARTY_A}`;
  const c = parseSetCookie(await fn('clearCookie')(name));
  assert.equal(c.name, name);
  assert.equal(c.value, '');
  assert.equal(c.attrs.path, '/');
  assert.equal(c.attrs.secure, true);
  assert.equal(c.attrs.domain, undefined);
  const expired = c.attrs['max-age'] === '0' || (c.attrs.expires && Date.parse(c.attrs.expires) < Date.UTC(2000, 0, 2));
  assert.ok(expired, 'Max-Age=0 or an Expires date in the past');
});
