// Unit tests for SPEC workstream E3 (Access token check): `createKeyStore` and `verifyAccessJwt` from
// src/worker/access.js, and the same checks through the handler. Keys are real RSA keys made with crypto.subtle
// (RSASSA-PKCS1-v1_5, SHA-256, 2048-bit); tokens are signed here. The certs endpoint is a fake fetch that counts calls
// and checks its URL. now() is injected, so every time check is exact. No network.
// Every test name starts with the AC id it checks.
// Run: node --test tests/unit/worker-access.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEAM,
  AUD_TABLE,
  AUD_STAGING,
  NOW,
  SEC,
  EMAIL,
  CERTS_URL,
  assets,
  b64json,
  b64text,
  b64url,
  certs,
  claims,
  ctx,
  genKey,
  load,
  makeClock,
  need,
  signRaw,
  token,
} from '../support/worker-fixtures.mjs';

const accessMod = await load('../../src/worker/access.js', import.meta.url);
const indexMod = await load('../../src/worker/index.js', import.meta.url);
const createKeyStore = (o) => need(accessMod, 'createKeyStore', 'src/worker/access.js')(o);
const verifyAccessJwt = (t, o) => need(accessMod, 'verifyAccessJwt', 'src/worker/access.js')(t, o);
const createHandler = (deps) => need(indexMod, 'createHandler', 'src/worker/index.js')(deps);

const MIN = 60 * 1000;
let A, B, IMPOSTOR, C;
before(async () => {
  [A, B, IMPOSTOR, C] = await Promise.all([genKey('kid-a'), genKey('kid-b'), genKey('kid-a'), genKey('kid-c')]);
});

/** A fake keyStore that maps kids to the public keys, so claim checks do not depend on createKeyStore. */
const fakeStore = (...keys) => ({
  lookups: [],
  async getKey(kid) {
    this.lookups.push(kid);
    const k = keys.find((x) => x.kid === kid);
    return k ? k.publicKey : null;
  },
});
const opts = (over = {}) => ({ teamDomain: TEAM, aud: AUD_TABLE, keyStore: fakeStore(A, B), now: () => NOW, ...over });

/** verifyAccessJwt must resolve (never throw, never reject) to { ok:false, reason }. */
async function refused(t, o = opts(), label = '') {
  let r;
  try {
    r = await verifyAccessJwt(t, o);
  } catch (e) {
    assert.fail(`${label}: verifyAccessJwt threw ${e && e.name}: ${e && e.message}`);
  }
  assert.equal(typeof r, 'object', `${label}: result is an object`);
  assert.equal(r.ok, false, `${label}: must be refused`);
  assert.ok('reason' in r, `${label}: result has a reason`);
  assert.ok(!('email' in r) || r.email === undefined, `${label}: no email on a refusal`);
  return r;
}
async function accepted(t, o = opts(), label = '') {
  const r = await verifyAccessJwt(t, o);
  assert.equal(r.ok, true, `${label}: must be accepted (reason: ${r && r.reason})`);
  assert.equal(r.email, EMAIL, `${label}: email`);
  return r;
}
const parts = (t) => t.split('.');

// ---------------------------------------------------------------- AC2 the valid case
test('E3-AC2: a correctly signed RS256 token with every claim valid resolves to { ok: true, email }', async () => {
  const r = await accepted(await token(A));
  assert.equal(r.ok, true);
});

test('E3-AC2: the key is looked up by the header kid', async () => {
  const o = opts();
  await accepted(await token(B), o);
  assert.deepEqual(o.keyStore.lookups, ['kid-b']);
});

// ---------------------------------------------------------------- AC2 algorithm and kid
test('E3-AC2: alg none (empty signature) is refused', async () => {
  const h = b64json({ alg: 'none', kid: 'kid-a', typ: 'JWT' });
  await refused(`${h}.${b64json(claims())}.`, opts(), 'none, empty sig');
  const good = parts(await token(A));
  await refused(`${h}.${b64json(claims())}.${good[2]}`, opts(), 'none, some sig');
});

test('E3-AC2: alg HS256 is refused, even when HMAC-signed with the public key material as the secret', async () => {
  const h = b64json({ alg: 'HS256', kid: 'kid-a', typ: 'JWT' });
  const p = b64json(claims());
  const secret = await crypto.subtle.importKey(
    'raw',
    Buffer.from(A.jwk.n, 'base64url'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', secret, new TextEncoder().encode(`${h}.${p}`));
  await refused(`${h}.${p}.${b64url(sig)}`, opts(), 'HS256');
});

for (const alg of ['RS512', 'PS256', 'ES256', 'rs256', 'RS256 ', 'NONE', '']) {
  test(`E3-AC2: alg ${JSON.stringify(alg)} is refused even with a valid RS256 signature`, async () => {
    await refused(await token(A, {}, { alg }), opts(), alg);
  });
}

test('E3-AC2: a header with no alg, or a non-string alg, is refused', async () => {
  await refused(await token(A, {}, { alg: undefined }), opts(), 'no alg');
  await refused(await token(A, {}, { alg: ['RS256'] }), opts(), 'alg array');
});

test('E3-AC2: a header with no kid is refused', async () => {
  await refused(await token(A, {}, { kid: undefined }), opts(), 'no kid');
});

test('E3-AC2: a kid not in the team key set is refused', async () => {
  await refused(await token(C), opts(), 'unknown kid');
});

// ---------------------------------------------------------------- AC2 signature
test('E3-AC2: a changed signature byte is refused', async () => {
  const [h, p, s] = parts(await token(A));
  const sig = Buffer.from(s, 'base64url');
  sig[10] ^= 0x01;
  await refused(`${h}.${p}.${b64url(sig)}`, opts(), 'flipped bit');
});

test('E3-AC2: an empty signature is refused', async () => {
  const [h, p] = parts(await token(A));
  await refused(`${h}.${p}.`, opts(), 'empty sig');
});

test('E3-AC2: a token signed by another key under the same kid is refused', async () => {
  await refused(await token(IMPOSTOR), opts(), 'impostor');
});

test('E3-AC2: a token signed with key B but naming kid-a is refused', async () => {
  const h = b64json({ alg: 'RS256', kid: 'kid-a', typ: 'JWT' });
  await refused(await signRaw(h, b64json(claims()), B.privateKey), opts(), 'wrong key for kid');
});

test('E3-AC2: a payload changed after signing is refused', async () => {
  const [h, , s] = parts(await token(A));
  await refused(`${h}.${b64json(claims({ email: 'intruder@example.test' }))}.${s}`, opts(), 'payload swapped');
});

test('E3-AC2: a header changed after signing is refused', async () => {
  const [, p, s] = parts(await token(A));
  await refused(`${b64json({ alg: 'RS256', kid: 'kid-a' })}.${p}.${s}`, opts(), 'header swapped');
});

// ---------------------------------------------------------------- AC2 issuer
for (const iss of [
  'https://other-team.cloudflareaccess.com',
  TEAM,
  `http://${TEAM}`,
  `https://${TEAM}/`,
  `https://${TEAM}.evil.example`,
  `https://${TEAM.toUpperCase()}`,
  '',
]) {
  test(`E3-AC2: iss ${JSON.stringify(iss)} is refused`, async () => {
    await refused(await token(A, { iss }), opts(), iss);
  });
}

test('E3-AC2: a missing or non-string iss is refused', async () => {
  await refused(await token(A, { iss: undefined }), opts(), 'no iss');
  await refused(await token(A, { iss: [`https://${TEAM}`] }), opts(), 'iss array');
});

// ---------------------------------------------------------------- AC2 audience
test('E3-AC2: aud as a string equal to ACCESS_AUD is accepted', async () => {
  await accepted(await token(A, { aud: AUD_TABLE }), opts(), 'aud string');
});

test('E3-AC2: aud as an array containing ACCESS_AUD among others is accepted', async () => {
  await accepted(await token(A, { aud: [AUD_STAGING, AUD_TABLE] }), opts(), 'aud array');
});

test('E3-AC2: aud as a different string is refused', async () => {
  await refused(await token(A, { aud: AUD_STAGING }), opts(), 'aud other string');
  await refused(await token(A, { aud: AUD_TABLE + 'x' }), opts(), 'aud longer');
  await refused(await token(A, { aud: AUD_TABLE.slice(1) }), opts(), 'aud shorter');
});

test('E3-AC2: aud as an array without ACCESS_AUD, or empty, is refused', async () => {
  await refused(await token(A, { aud: [AUD_STAGING] }), opts(), 'aud array other');
  await refused(await token(A, { aud: [] }), opts(), 'aud empty array');
  await refused(await token(A, { aud: [AUD_TABLE.toUpperCase()] }), opts(), 'aud case');
});

test('E3-AC2: a missing aud is refused', async () => {
  await refused(await token(A, { aud: undefined }), opts(), 'no aud');
});

test('E3-AC2: aud of another type (number, object, null) is refused', async () => {
  await refused(await token(A, { aud: 42 }), opts(), 'aud number');
  await refused(await token(A, { aud: { [AUD_TABLE]: true } }), opts(), 'aud object');
  await refused(await token(A, { aud: null }), opts(), 'aud null');
});

test('E3-AC2: the audience is checked against the configured aud (staging token on table refused)', async () => {
  await refused(await token(A, {}, {}, { aud: AUD_STAGING }), opts(), 'staging aud on table');
  await accepted(await token(A, {}, {}, { aud: AUD_STAGING }), opts({ aud: AUD_STAGING }), 'staging aud on staging');
});

// ---------------------------------------------------------------- AC2 times
test('E3-AC2: exp in the past is refused', async () => {
  await refused(await token(A, { exp: SEC - 1 }), opts(), 'exp 1 s ago');
  await refused(await token(A, { exp: SEC - 86400 }), opts(), 'exp a day ago');
});

test('E3-AC2: exp equal to now is refused (not in the future)', async () => {
  await refused(await token(A, { exp: SEC }), opts(), 'exp now');
});

test('E3-AC2: exp 1 s in the future is accepted', async () => {
  await accepted(await token(A, { exp: SEC + 1 }), opts(), 'exp +1');
});

test('E3-AC2: a missing exp is refused', async () => {
  await refused(await token(A, { exp: undefined }), opts(), 'no exp');
});

test('E3-AC2: nbf more than 60 s ahead is refused; 60 s ahead or less is accepted', async () => {
  await refused(await token(A, { nbf: SEC + 61 }), opts(), 'nbf +61');
  await refused(await token(A, { nbf: SEC + 3600 }), opts(), 'nbf +1h');
  await accepted(await token(A, { nbf: SEC + 60 }), opts(), 'nbf +60');
  await accepted(await token(A, { nbf: SEC + 30 }), opts(), 'nbf +30');
  await accepted(await token(A, { nbf: SEC - 600 }), opts(), 'nbf past');
});

test('E3-AC2: iat more than 60 s ahead is refused; 60 s ahead or less is accepted', async () => {
  await refused(await token(A, { iat: SEC + 61 }), opts(), 'iat +61');
  await refused(await token(A, { iat: SEC + 86400 }), opts(), 'iat +1 day');
  await accepted(await token(A, { iat: SEC + 60 }), opts(), 'iat +60');
  await accepted(await token(A, { iat: SEC + 30 }), opts(), 'iat +30');
});

test('E3-AC2: nbf and iat are optional', async () => {
  await accepted(await token(A, { nbf: undefined, iat: undefined }), opts(), 'neither');
  await accepted(await token(A, { nbf: undefined }), opts(), 'no nbf');
  await accepted(await token(A, { iat: undefined }), opts(), 'no iat');
});

test('E3-AC2: time checks use the injected now(), not the real clock', async () => {
  const later = NOW + 2 * 3600 * 1000;
  const t = await token(A);
  await refused(t, opts({ now: () => later }), 'expired at the injected time');
  const early = await token(A, {}, {}, { sec: SEC + 7200 });
  await refused(early, opts(), 'iat/nbf two hours ahead of the injected time');
  await accepted(early, opts({ now: () => later }), 'valid at the later injected time');
});

// ---------------------------------------------------------------- AC2 malformed input: refused, never thrown
test('E3-AC2: the empty string is refused', async () => {
  await refused('', opts(), 'empty');
});

test('E3-AC2: a non-string token (undefined, null, number, object) is refused, not thrown', async () => {
  for (const t of [undefined, null, 42, {}, ['a', 'b', 'c']]) await refused(t, opts(), String(t));
});

test('E3-AC2: two parts are refused', async () => {
  const [h, p] = parts(await token(A));
  await refused(`${h}.${p}`, opts(), 'two parts');
});

test('E3-AC2: four parts are refused', async () => {
  await refused(`${await token(A)}.${b64text('x')}`, opts(), 'four parts');
  await refused(`${await token(A)}.`, opts(), 'trailing dot');
});

test('E3-AC2: one part, or only dots, is refused', async () => {
  await refused(parts(await token(A))[0], opts(), 'one part');
  await refused('..', opts(), 'dots');
  await refused('...', opts(), 'three dots');
});

test('E3-AC2: a header with characters outside base64url is refused, even when the exact text is signed', async () => {
  const h = b64json({ alg: 'RS256', kid: 'kid-a', typ: 'JWT' });
  const p = b64json(claims());
  for (const bad of [`${h.slice(0, 8)}!${h.slice(8)}`, `${h.slice(0, 8)}*${h.slice(8)}`, `${h} `, '###']) {
    await refused(await signRaw(bad, p, A.privateKey), opts(), `header ${JSON.stringify(bad.slice(0, 12))}`);
  }
});

test('E3-AC2: a payload with characters outside base64url is refused, even when the exact text is signed', async () => {
  const h = b64json({ alg: 'RS256', kid: 'kid-a', typ: 'JWT' });
  const p = b64json(claims());
  for (const bad of [`${p.slice(0, 10)}!${p.slice(10)}`, `${p.slice(0, 10)}%${p.slice(10)}`]) {
    await refused(await signRaw(h, bad, A.privateKey), opts(), 'payload bad char');
  }
});

test('E3-AC2: a signature with characters outside base64url is refused', async () => {
  const [h, p, s] = parts(await token(A));
  await refused(`${h}.${p}.${s.slice(0, 20)}!${s.slice(20)}`, opts(), 'sig bad char');
  await refused(`${h}.${p}.${s}!`, opts(), 'sig trailing junk');
});

test('E3-AC2: a part whose length is not valid base64url (length % 4 == 1) is refused', async () => {
  const [h, p, s] = parts(await token(A));
  let s2 = s + 'A';
  while (s2.length % 4 !== 1) s2 += 'A';
  await refused(`${h}.${p}.${s2}`, opts(), 'sig of length 4n+1');
  let h2 = h + 'A';
  while (h2.length % 4 !== 1) h2 += 'A';
  await refused(await signRaw(h2, p, A.privateKey), opts(), 'header 4n+1');
});

test('E3-AC2: a header that is not JSON is refused', async () => {
  const p = b64json(claims());
  await refused(await signRaw(b64text('not json'), p, A.privateKey), opts(), 'header text');
  await refused(await signRaw(b64text('{"alg":"RS256","kid":"kid-a"'), p, A.privateKey), opts(), 'header cut');
});

test('E3-AC2: a payload that is not JSON is refused', async () => {
  const h = b64json({ alg: 'RS256', kid: 'kid-a', typ: 'JWT' });
  await refused(await signRaw(h, b64text('not json'), A.privateKey), opts(), 'payload text');
  await refused(
    await signRaw(h, b64url(Buffer.from([0xff, 0xfe, 0x00, 0x7b])), A.privateKey),
    opts(),
    'payload binary',
  );
});

test('E3-AC2: JSON that is not an object (null, number, string, array) is refused in header or payload', async () => {
  const h = b64json({ alg: 'RS256', kid: 'kid-a', typ: 'JWT' });
  const p = b64json(claims());
  for (const v of ['null', '42', '"RS256"', '[]', 'true']) {
    await refused(await signRaw(b64text(v), p, A.privateKey), opts(), `header ${v}`);
    await refused(await signRaw(h, b64text(v), A.privateKey), opts(), `payload ${v}`);
  }
});

test('E3-AC2: a keyStore that rejects or returns junk means refused, not thrown', async () => {
  const t = await token(A);
  await refused(t, opts({ keyStore: { getKey: async () => Promise.reject(new Error('boom')) } }), 'getKey rejects');
  await refused(
    t,
    opts({
      keyStore: {
        getKey: () => {
          throw new Error('sync boom');
        },
      },
    }),
    'getKey throws',
  );
  await refused(t, opts({ keyStore: { getKey: async () => undefined } }), 'getKey undefined');
});

// ---------------------------------------------------------------- AC3 key store
test('E3-AC3: createKeyStore fetches https://<teamDomain>/cdn-cgi/access/certs and returns a CryptoKey for a known kid', async () => {
  const c = certs(TEAM, [A, B]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: () => NOW });
  const k = await store.getKey('kid-a');
  assert.ok(k instanceof CryptoKey, 'a CryptoKey');
  assert.equal(k.type, 'public');
  assert.equal(k.algorithm.name, 'RSASSA-PKCS1-v1_5');
  assert.equal(k.algorithm.hash.name, 'SHA-256');
  assert.ok(k.usages.includes('verify'));
  assert.deepEqual(c.state.calls, [CERTS_URL]);
  assert.deepEqual(c.state.wrongUrls, []);
});

test('E3-AC3: the key from the store verifies tokens signed by the matching private key', async () => {
  const c = certs(TEAM, [A, B]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: () => NOW });
  await accepted(await token(B), opts({ keyStore: store }), 'via createKeyStore');
  await refused(await token(IMPOSTOR), opts({ keyStore: store }), 'impostor via createKeyStore');
});

test('E3-AC3: the key set is kept for 10 minutes, then fetched again', async () => {
  const clock = makeClock();
  const c = certs(TEAM, [A, B]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: clock.now });
  assert.ok(await store.getKey('kid-a'));
  assert.ok(await store.getKey('kid-b'));
  clock.advance(5 * MIN);
  assert.ok(await store.getKey('kid-a'));
  clock.t = NOW + 10 * MIN - 1;
  assert.ok(await store.getKey('kid-b'));
  assert.equal(c.state.calls.length, 1, 'one fetch inside the 10 minutes');
  clock.t = NOW + 10 * MIN + 1;
  assert.ok(await store.getKey('kid-a'));
  assert.equal(c.state.calls.length, 2, 'refetched after 10 minutes');
  clock.advance(MIN);
  assert.ok(await store.getKey('kid-a'));
  assert.equal(c.state.calls.length, 2, 'the new set is kept again');
  assert.deepEqual(c.state.wrongUrls, []);
});

test('E3-AC3: after 10 minutes the refetched set replaces the old one (a removed key is gone)', async () => {
  const clock = makeClock();
  const c = certs(TEAM, [A, B]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: clock.now });
  assert.ok(await store.getKey('kid-b'));
  c.state.keys = [A];
  clock.advance(10 * MIN + 1);
  assert.equal(await store.getKey('kid-b'), null);
});

test('E3-AC3: an unknown kid gives null', async () => {
  const c = certs(TEAM, [A]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: () => NOW });
  assert.equal(await store.getKey('kid-zzz'), null);
});

test('E3-AC3: an unknown kid refetches at most once per 60 s', async () => {
  const clock = makeClock();
  const c = certs(TEAM, [A]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: clock.now });
  assert.ok(await store.getKey('kid-a'));
  assert.equal(c.state.calls.length, 1);
  clock.advance(61 * 1000);
  assert.equal(await store.getKey('kid-new'), null);
  assert.equal(c.state.calls.length, 2, 'an unknown kid 61 s after the last fetch refetches');
  for (let i = 1; i <= 50; i++) {
    clock.t = NOW + 61 * 1000 + i * 1000; // up to 50 s later, many different unknown kids
    assert.equal(await store.getKey(`kid-flood-${i}`), null);
  }
  assert.equal(c.state.calls.length, 2, 'no refetch inside the 60 s window, however many unknown kids');
  clock.t = NOW + 2 * 61 * 1000 + 1000;
  assert.equal(await store.getKey('kid-new'), null);
  assert.equal(c.state.calls.length, 3, 'another refetch once 60 s have passed');
});

test('E3-AC3: a flood of unknown kids on a cold store costs at most two fetches in 60 s', async () => {
  const clock = makeClock();
  const c = certs(TEAM, [A]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: clock.now });
  for (let i = 0; i < 30; i++) {
    clock.t = NOW + i * 1000;
    assert.equal(await store.getKey(`nope-${i}`), null);
  }
  assert.ok(c.state.calls.length >= 1 && c.state.calls.length <= 2, `fetches: ${c.state.calls.length}`);
});

test('E3-AC3: concurrent lookups of unknown kids cost at most two fetches', async () => {
  const c = certs(TEAM, [A]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: () => NOW });
  const got = await Promise.all(Array.from({ length: 20 }, (_, i) => store.getKey(`nope-${i}`)));
  assert.ok(got.every((k) => k === null));
  assert.ok(c.state.calls.length <= 2, `fetches: ${c.state.calls.length}`);
});

test('E3-AC3: a rotated key is found by the unknown-kid refetch', async () => {
  const clock = makeClock();
  const c = certs(TEAM, [A]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: clock.now });
  assert.ok(await store.getKey('kid-a'));
  c.state.keys = [A, C];
  clock.advance(61 * 1000);
  const k = await store.getKey('kid-c');
  assert.ok(k instanceof CryptoKey, 'the new key is found');
  await accepted(await token(C), opts({ keyStore: store, now: clock.now }), 'token with the rotated key');
});

for (const [mode, label, extra] of [
  ['reject', 'fetch rejects', {}],
  ['status', 'a 500 response', { status: 500 }],
  ['status', 'a 404 response', { status: 404 }],
  ['status', 'a 302 response', { status: 302 }],
  ['notjson', 'a body that is not JSON', {}],
  ['nokeys', 'JSON without keys', {}],
  ['keysnotarray', 'keys that is not an array', {}],
  ['badjwk', 'keys without n and e (not usable RSA JWKs)', {}],
]) {
  test(`E3-AC3: ${label} means no key (null, nothing thrown) and the token is refused`, async () => {
    const c = certs(TEAM, [A]);
    c.state.mode = mode;
    Object.assign(c.state, extra);
    const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: () => NOW });
    let k;
    try {
      k = await store.getKey('kid-a');
    } catch (e) {
      assert.fail(`getKey threw: ${e && e.message}`);
    }
    assert.equal(k, null);
    await refused(await token(A), opts({ keyStore: store }), label);
  });
}

test('E3-AC3: fetch throwing synchronously means no key, nothing thrown', async () => {
  const store = createKeyStore({
    teamDomain: TEAM,
    fetch: () => {
      throw new TypeError('sync failure');
    },
    now: () => NOW,
  });
  assert.equal(await store.getKey('kid-a'), null);
});

test('E3-AC3: after a failed fetch the store recovers once 60 s have passed', async () => {
  const clock = makeClock();
  const c = certs(TEAM, [A]);
  c.state.mode = 'reject';
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: clock.now });
  assert.equal(await store.getKey('kid-a'), null);
  c.state.mode = 'ok';
  clock.advance(61 * 1000);
  assert.ok((await store.getKey('kid-a')) instanceof CryptoKey, 'recovered');
});

test('E3-AC3: a good key in a set with one bad JWK is still found', async () => {
  const bad = { kid: 'kid-bad', jwk: { kid: 'kid-bad', kty: 'RSA', alg: 'RS256' } };
  const c = certs(TEAM, [bad, A]);
  const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: () => NOW });
  assert.ok((await store.getKey('kid-a')) instanceof CryptoKey);
  assert.equal(await store.getKey('kid-bad'), null);
});

// ---------------------------------------------------------------- through the handler
function handlerFor(site, keys = [A, B], clock = makeClock()) {
  const c = certs(TEAM, keys);
  const handler = createHandler({ fetch: c.fetch, now: clock.now });
  const env = {
    SITE: site,
    APP: 'demo', // F1-AC8: the demo app serves every path through ASSETS unchanged
    ASSETS: assets(),
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: site === 'table' ? AUD_TABLE : AUD_STAGING,
  };
  return { handler, env, c, clock };
}
const get = (t) =>
  new Request('https://table.example.test/', t === undefined ? {} : { headers: { 'Cf-Access-Jwt-Assertion': t } });

test('E3-AC1 E3-AC2: the handler serves a request with a valid token', async () => {
  const { handler, env, c } = handlerFor('table');
  const res = await handler(get(await token(A)), env, ctx());
  assert.equal(res.status, 200);
  assert.equal(env.ASSETS.calls.length, 1);
  assert.deepEqual(c.state.wrongUrls, [], 'the certs URL is https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs');
});

test('E3-AC2: the handler refuses each kind of bad token with 403 and no asset', async () => {
  const h = b64json({ alg: 'none', kid: 'kid-a' });
  const bad = {
    'alg none': `${h}.${b64json(claims())}.`,
    'HS256 header': await token(A, {}, { alg: 'HS256' }),
    'unknown kid': await token(C),
    impostor: await token(IMPOSTOR),
    'wrong iss': await token(A, { iss: 'https://evil.cloudflareaccess.com' }),
    'wrong aud': await token(A, { aud: [AUD_STAGING] }),
    expired: await token(A, { exp: SEC - 1 }),
    'nbf ahead': await token(A, { nbf: SEC + 120 }),
    'two parts': parts(await token(A))
      .slice(0, 2)
      .join('.'),
    junk: 'not-a-token',
  };
  for (const [label, t] of Object.entries(bad)) {
    const { handler, env } = handlerFor('table');
    const res = await handler(get(t), env, ctx());
    assert.equal(res.status, 403, label);
    assert.equal((await res.text()).trim(), 'Forbidden', label);
    assert.equal(env.ASSETS.calls.length, 0, label);
  }
});

test('E3-AC3: the handler keeps the key set across requests for 10 minutes', async () => {
  const { handler, env, c, clock } = handlerFor('staging');
  for (let i = 0; i < 5; i++) {
    clock.advance(MIN);
    const t = await token(A, {}, {}, { aud: AUD_STAGING, sec: Math.floor(clock.t / 1000) });
    const res = await handler(get(t), env, ctx());
    assert.equal(res.status, 200, `request ${i}`);
  }
  assert.equal(c.state.calls.length, 1, 'one certs fetch for five requests within 10 minutes');
  clock.advance(10 * MIN);
  const res = await handler(
    get(await token(A, {}, {}, { aud: AUD_STAGING, sec: Math.floor(clock.t / 1000) })),
    env,
    ctx(),
  );
  assert.equal(res.status, 200);
  assert.equal(c.state.calls.length, 2, 'refetched after 10 minutes');
});

test('E3-AC3: the handler fails closed when the certs fetch fails', async () => {
  const { handler, env, c } = handlerFor('table');
  c.state.mode = 'reject';
  const res = await handler(get(await token(A)), env, ctx());
  assert.equal(res.status, 403);
  assert.equal(env.ASSETS.calls.length, 0);
});

test('E3-AC3: a flood of unknown kids through the handler costs at most two certs fetches in 60 s', async () => {
  const { handler, env, c } = handlerFor('table');
  for (let i = 0; i < 20; i++) {
    const t = await token({ ...C, kid: `rand-${i}` });
    assert.equal((await handler(get(t), env, ctx())).status, 403);
  }
  assert.ok(c.state.calls.length <= 2, `fetches: ${c.state.calls.length}`);
});

// ---------------------------------------------------------------- AC4 missing config
test('E3-AC4: verify with an empty teamDomain or aud refuses a token that is otherwise valid', async () => {
  const t = await token(A);
  await refused(t, opts({ teamDomain: '' }), 'empty teamDomain');
  await refused(t, opts({ aud: '' }), 'empty aud');
  await refused(t, opts({ teamDomain: undefined }), 'no teamDomain');
  await refused(t, opts({ aud: undefined }), 'no aud');
});

test('E3-AC4: the handler with missing Access config answers 403 even for a valid token', async () => {
  for (const drop of ['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD']) {
    for (const empty of [true, false]) {
      const { handler, env } = handlerFor('table');
      if (empty) env[drop] = '';
      else delete env[drop];
      const res = await handler(get(await token(A)), env, ctx());
      assert.equal(res.status, 403, `${drop} ${empty ? 'empty' : 'missing'}`);
      assert.equal(env.ASSETS.calls.length, 0);
    }
  }
});

// ---------------------------------------------------------------- AC6 no token in any log
test('E3-AC6: no console output contains the token or its signature', async () => {
  const METHODS = [
    'log',
    'info',
    'warn',
    'error',
    'debug',
    'trace',
    'dir',
    'dirxml',
    'table',
    'group',
    'groupCollapsed',
    'assert',
    'count',
    'timeLog',
  ];
  const saved = {};
  const out = [];
  const show = (v) => {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return `${v.name}: ${v.message}\n${v.stack}`;
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  };
  for (const m of METHODS) {
    saved[m] = console[m];
    console[m] = (...args) => out.push(args.map(show).join(' '));
  }
  const tokens = [];
  try {
    const t = async (...a) => {
      const x = await token(...a);
      tokens.push(x);
      return x;
    };
    const cases = [
      await t(A),
      await t(A, { exp: SEC - 10 }),
      await t(A, { aud: ['other'] }),
      await t(A, { iss: 'https://evil.example' }),
      await t(A, { nbf: SEC + 1000 }),
      await t(IMPOSTOR),
      await t(C),
      await t(A, {}, { alg: 'HS256' }),
    ];
    const [hh, pp, ss] = parts(cases[0]);
    const extra = [`${hh}.${pp}`, `${hh}.${pp}.${ss}.${ss}`, `${hh}.${b64text('nope')}.${ss}`, `${hh}!.${pp}.${ss}`];
    tokens.push(...extra);
    for (const x of [...cases, ...extra]) await verifyAccessJwt(x, opts());
    for (const mode of ['reject', 'status', 'notjson', 'nokeys']) {
      const c = certs(TEAM, [A]);
      c.state.mode = mode;
      const store = createKeyStore({ teamDomain: TEAM, fetch: c.fetch, now: () => NOW });
      await verifyAccessJwt(cases[0], opts({ keyStore: store }));
    }
    for (const x of [...cases, ...extra]) {
      const { handler, env } = handlerFor('table');
      await handler(get(x), env, ctx());
    }
    const { handler, env, c } = handlerFor('table');
    c.state.mode = 'reject';
    await handler(get(cases[0]), env, ctx());
  } finally {
    for (const m of METHODS) console[m] = saved[m];
  }
  const all = out.join('\n');
  for (const x of tokens) {
    assert.ok(!all.includes(x), 'a token appears in console output');
    const sig = x.split('.')[2];
    if (sig && sig.length > 16) assert.ok(!all.includes(sig), 'a token signature appears in console output');
  }
});
