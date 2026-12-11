// SPEC H "Interfaces" src/worker/accounts.js, for H1-AC3 (identity), H1-AC4 (accounts), H1-AC5 (who is GM), with the
// functions the table router builds on (roleIn, partiesOf, audit). D1 is tests/support/d1-sqlite.mjs: node:sqlite
// with the repository's own migrations (0001 baseline from workstream L, 0003_table.sql from H), so these tests need
// migrations/ on the branch. accounts.js must import under Node (no cloudflare:* import), like index.js.
// Test writer's readings (listed in the H1 test report):
//   A1 identity(): trims, then lower-cases, then checks length (<= 254 after trimming) and exactly one "@"; anything
//      that is not a string is { ok: false }. The answer is exactly { ok: true, email } or { ok: false }.
//   A2 isGm(email, env) is given an email already normalised by identity(); the GM_EMAILS entries are trimmed and
//      lower-cased, empty entries never match, and the match is whole-address (no substring).
//   A3 touchUser(db, email, now) writes the users row (insert when missing, last_seen_at refreshed otherwise); the
//      once-an-hour-per-isolate rule is checked through the handler (tests/unit/h1-table.test.mjs), since the spec does
//      not say whether the cache lives in touchUser or in the router. The last_seen_at format is not pinned.
//   A4 partiesOf(db, email) returns an array with one item per party the email belongs to, each carrying at least
//      { id, name, role } (the /api/me item shape is { id, name, role, updated }).
//   A5 audit(db, actor, action, partyId, detail) inserts one audit_log row; an object detail is stored as JSON.
//   The other accounts.js functions (addMember, removeMember, createParty, deleteParty) have no signature in the spec
//   yet; they are H2's and are not tested here.
// Every test name starts with the AC id it checks. Run: node --test tests/unit/h1-accounts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { createD1, seedParty } from '../support/d1-sqlite.mjs';

const mod = await load('../../src/worker/accounts.js', import.meta.url);
const fn = (name) => need(mod, name, 'src/worker/accounts.js');
const NOW = Date.UTC(2031, 0, 1, 12, 0, 0);
const HOUR = 3600 * 1000;
const P1 = 'a'.repeat(64);
const P2 = 'b'.repeat(64);
const P3 = 'c'.repeat(64);

const atDomain = '@example.test';
const ofLength = (n) => `${'a'.repeat(n - atDomain.length)}${atDomain}`;

// ================================================================ identity (H1-AC3)
test('H1-AC3 identity(): a plain address is { ok: true, email } and nothing else', () => {
  assert.deepEqual(fn('identity')('player@example.test'), { ok: true, email: 'player@example.test' });
});

test('H1-AC3 identity(): trimmed and lower-cased (A1)', () => {
  const identity = fn('identity');
  assert.deepEqual(identity('  Player@Example.TEST \t'), { ok: true, email: 'player@example.test' });
  assert.deepEqual(identity('\nGM@EXAMPLE.TEST'), { ok: true, email: 'gm@example.test' });
});

test('H1-AC3 identity(): 254 characters is accepted, 255 is refused', () => {
  const identity = fn('identity');
  assert.equal(ofLength(254).length, 254);
  assert.deepEqual(identity(ofLength(254)), { ok: true, email: ofLength(254) });
  assert.deepEqual(identity(ofLength(255)), { ok: false });
  assert.deepEqual(identity(` ${ofLength(254).toUpperCase()} `), { ok: true, email: ofLength(254) });
  assert.deepEqual(identity(ofLength(4000)), { ok: false });
});

test('H1-AC3 identity(): missing, empty, blank, no "@" or more than one "@" is { ok: false }', () => {
  const identity = fn('identity');
  for (const v of [undefined, null, '', '   ', 'nobody', 'example.test', 'a@b@example.test', '@@', 'x@y@z']) {
    assert.deepEqual(identity(v), { ok: false }, JSON.stringify(v));
  }
});

test('H1-AC3 identity(): a value that is not a string is { ok: false }, never thrown', () => {
  const identity = fn('identity');
  for (const v of [42, true, {}, [], ['a@example.test'], { email: 'a@example.test' }, Symbol.iterator]) {
    let out;
    assert.doesNotThrow(
      () => {
        out = identity(v);
      },
      String(typeof v),
    );
    assert.deepEqual(out, { ok: false }, String(typeof v));
  }
});

// ================================================================ isGm (H1-AC5)
test('H1-AC5 isGm(): an email on GM_EMAILS is GM; the list ignores case and spaces around entries (A2)', () => {
  const isGm = fn('isGm');
  const env = { GM_EMAILS: ' GM@Example.TEST ,  second-gm@example.test,Third@EXAMPLE.test ' };
  for (const e of ['gm@example.test', 'second-gm@example.test', 'third@example.test']) {
    assert.equal(isGm(e, env), true, e);
  }
});

test('H1-AC5 isGm(): an email not on the list is not GM, and the match is whole-address, not a substring', () => {
  const isGm = fn('isGm');
  const env = { GM_EMAILS: 'gm@example.test,second-gm@example.test' };
  for (const e of [
    'player@example.test',
    'm@example.test',
    'gm@example.tes',
    'xgm@example.test',
    'gm@example.test.evil',
    'gm@example.test,second-gm@example.test',
    'example.test',
    '',
  ]) {
    assert.equal(isGm(e, env), false, e);
  }
});

test('H1-AC5 isGm(): GM_EMAILS missing, empty, blank or only commas means nobody is GM (fails closed)', () => {
  const isGm = fn('isGm');
  for (const env of [{}, { GM_EMAILS: undefined }, { GM_EMAILS: '' }, { GM_EMAILS: '   ' }, { GM_EMAILS: ' , ,, ' }]) {
    for (const e of ['gm@example.test', '', ' ']) {
      assert.equal(isGm(e, env), false, `${JSON.stringify(env)} ${JSON.stringify(e)}`);
    }
  }
});

test('H1-AC5 isGm(): an empty entry in the list never makes an empty email a GM', () => {
  const isGm = fn('isGm');
  assert.equal(isGm('', { GM_EMAILS: 'gm@example.test,,' }), false);
  assert.equal(isGm('gm@example.test', { GM_EMAILS: 'gm@example.test,,' }), true);
});

test('H1-AC5 isGm(): GM_EMAILS that is not a string (a misconfigured binding) means nobody is GM, never thrown', () => {
  const isGm = fn('isGm');
  for (const v of [null, 42, ['gm@example.test'], { gm: true }]) {
    let out;
    assert.doesNotThrow(() => {
      out = isGm('gm@example.test', { GM_EMAILS: v });
    });
    assert.equal(out, false, JSON.stringify(v));
  }
});

// ================================================================ touchUser (H1-AC4)
test('H1-AC4 touchUser(): the first call creates the users row for that email, with last_seen_at set', async () => {
  const db = createD1();
  await fn('touchUser')(db, 'new@example.test', NOW);
  const rows = db.rows('SELECT * FROM users');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, 'new@example.test');
  assert.notEqual(rows[0].last_seen_at, null);
  assert.notEqual(rows[0].last_seen_at, undefined);
});

test('H1-AC4 touchUser(): the app stores nothing else about a person (display_name stays NULL)', async () => {
  const db = createD1();
  await fn('touchUser')(db, 'quiet@example.test', NOW);
  const [row] = db.rows('SELECT * FROM users');
  assert.equal(row.display_name, null);
  const filled = Object.entries(row)
    .filter(([, v]) => v !== null)
    .map(([k]) => k)
    .sort();
  for (const k of filled) assert.ok(['created_at', 'email', 'last_seen_at'].includes(k), `stored ${k}`);
});

test('H1-AC4 touchUser(): a later call (2 h on) refreshes last_seen_at and never adds a second row', async () => {
  const db = createD1();
  const touchUser = fn('touchUser');
  await touchUser(db, 'twice@example.test', NOW);
  db.put("UPDATE users SET last_seen_at = 'SENTINEL' WHERE email = ?", 'twice@example.test');
  await touchUser(db, 'twice@example.test', NOW + 2 * HOUR);
  const rows = db.rows('SELECT * FROM users');
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].last_seen_at, 'SENTINEL');
  assert.notEqual(rows[0].last_seen_at, null);
});

test('H1-AC4 touchUser(): a row that already exists (another isolate made it) is not an error', async () => {
  const db = createD1();
  db.put('INSERT INTO users (email) VALUES (?)', 'exists@example.test');
  await fn('touchUser')(db, 'exists@example.test', NOW + 5 * HOUR);
  assert.equal(db.rows('SELECT * FROM users').length, 1);
});

test("H1-AC4 touchUser(): another person's row is never touched", async () => {
  const db = createD1();
  db.put("INSERT INTO users (email, last_seen_at) VALUES ('other@example.test', 'KEEP')");
  await fn('touchUser')(db, 'me@example.test', NOW + 7 * HOUR);
  assert.deepEqual(db.rows("SELECT last_seen_at FROM users WHERE email = 'other@example.test'"), [
    { last_seen_at: 'KEEP' },
  ]);
});

test('H1-AC4 touchUser(): an address with a quote is bound, not built into the SQL (stored as text)', async () => {
  const db = createD1();
  const odd = "o'brien'); drop table users; --@example.test";
  await fn('touchUser')(db, odd, NOW + 9 * HOUR);
  assert.deepEqual(
    db.rows('SELECT email FROM users').map((r) => r.email),
    [odd],
  );
  for (const e of db.log) assert.ok(!e.sql.includes('brien'), `SQL text holds the value: ${e.sql}`);
});

// ================================================================ roleIn, partiesOf (used by H1-AC4 /api/me and H1-AC7)
function seeded() {
  const db = createD1();
  seedParty(db, {
    id: P1,
    name: 'First party',
    owner: 'gm@example.test',
    members: { 'gm@example.test': 'gm', 'p1@example.test': 'player' },
  });
  seedParty(db, {
    id: P2,
    name: 'Second party',
    owner: 'other-gm@example.test',
    members: { 'other-gm@example.test': 'gm', 'p1@example.test': 'player', 'gm@example.test': 'player' },
  });
  seedParty(db, {
    id: P3,
    name: 'Third party',
    owner: 'other-gm@example.test',
    members: { 'other-gm@example.test': 'gm' },
  });
  return db;
}

test("H1-AC4 roleIn(): the caller's role in a party from party_members, or null", async () => {
  const db = seeded();
  const roleIn = fn('roleIn');
  assert.equal(await roleIn(db, P1, 'gm@example.test'), 'gm');
  assert.equal(await roleIn(db, P1, 'p1@example.test'), 'player');
  assert.equal(await roleIn(db, P2, 'gm@example.test'), 'player');
  assert.equal(await roleIn(db, P3, 'gm@example.test'), null);
  assert.equal(await roleIn(db, P3, 'p1@example.test'), null);
  assert.equal(await roleIn(db, 'd'.repeat(64), 'gm@example.test'), null, 'unknown party');
  assert.equal(await roleIn(db, P1, 'nobody@example.test'), null, 'unknown person');
});

test('H1-AC4 roleIn(): a hostile party id or email is a bound value (null, no SQL error)', async () => {
  const db = seeded();
  const roleIn = fn('roleIn');
  assert.equal(await roleIn(db, `${P1}' OR '1'='1`, 'gm@example.test'), null);
  assert.equal(await roleIn(db, P1, "x' OR '1'='1"), null);
});

test('H1-AC4 partiesOf(): exactly the parties the email is a member of, each with its role (A4)', async () => {
  const db = seeded();
  const partiesOf = fn('partiesOf');
  const list = await partiesOf(db, 'gm@example.test');
  assert.ok(Array.isArray(list));
  const got = list.map((p) => [p.id, p.name, p.role]).sort();
  assert.deepEqual(got, [
    [P1, 'First party', 'gm'],
    [P2, 'Second party', 'player'],
  ]);
  const p1 = (await partiesOf(db, 'p1@example.test')).map((p) => p.id).sort();
  assert.deepEqual(p1, [P1, P2]);
  assert.deepEqual(await partiesOf(db, 'nobody@example.test'), []);
});

test("H1-AC4 partiesOf(): an item never carries another member's email", async () => {
  const db = seeded();
  const list = await fn('partiesOf')(db, 'p1@example.test');
  const text = JSON.stringify(list);
  assert.ok(!text.includes('@'), text);
});

// ================================================================ audit
test('H1 audit(): one audit_log row with actor, action, party and the detail as JSON (A5)', async () => {
  const db = seeded();
  await fn('audit')(db, 'gm@example.test', 'member.add', P1, { role: 'player' });
  const rows = db.rows('SELECT actor_email, action, party_id, detail FROM audit_log');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_email, 'gm@example.test');
  assert.equal(rows[0].action, 'member.add');
  assert.equal(rows[0].party_id, P1);
  assert.deepEqual(JSON.parse(rows[0].detail), { role: 'player' });
});

test('H1 audit(): no detail is stored as NULL or valid JSON', async () => {
  const db = seeded();
  await fn('audit')(db, 'gm@example.test', 'party.create', P1, null);
  const [row] = db.rows('SELECT detail FROM audit_log');
  if (row.detail !== null) assert.doesNotThrow(() => JSON.parse(row.detail));
});
