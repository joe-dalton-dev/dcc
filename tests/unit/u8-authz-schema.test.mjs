// SPEC U8-AC3 (the wire and authority half): op `import` gains an optional `own: true`.
//   schema (src/worker/schema.js): `own` is `z.literal(true).optional()`: true is accepted, false and every other value
//   is `invalid`, and the other import rules are unchanged (strict keys, `codes`, optional `replace`).
//   authority (src/worker/party/authz.js): with `own`, the import must have exactly one code, no `replace`, and the
//   caller must own no crawler in the party, else `forbidden`. A GM's `own` import is allowed on those terms; a player's
//   import is as before with or without `own`; a GM's import without `own` is unchanged.
// Views are the table's ones as in tests/unit/h2-authz-table.test.mjs. Every test name starts with its AC id.
// Run: node --test tests/unit/u8-authz-schema.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { ROLE, makeOp, newOpId, opFrame, view, workerModule } from '../support/f3-readings.mjs';

const schema = await load(workerModule('schema.js'), import.meta.url);
const authz = await load(workerModule('party/authz.js'), import.meta.url);
const parseOp = (o) => need(schema, 'parseOp', 'src/worker/schema.js')(o);
const parseMsg = (t) => need(schema, 'parseClientMessage', 'src/worker/schema.js')(t);
const authorize = (a, o, v) => need(authz, 'authorize', 'src/worker/party/authz.js')(a, o, v);

const GM_EMAIL = 'gm@example.test';
const P_EMAIL = 'p1@example.test';
const GM = { role: ROLE.gm, seat: GM_EMAIL, label: 'GM' };
const P1 = { role: ROLE.player, seat: P_EMAIL, label: 'player' };

const imp = (extra = {}) => ({ opId: newOpId('u8'), type: 'import', codes: ['DCC5.AAAA'], ...extra });
const table = (crawlers) => ({ ...view(crawlers), app: 'table', members: new Set([GM_EMAIL, P_EMAIL]) });
const NONE = () => table([{ id: 'c1', owner: '' }]);
const GM_OWNS = () =>
  table([
    { id: 'c1', owner: '' },
    { id: 'g1', owner: GM_EMAIL },
  ]);
const P_OWNS = () => table([{ id: 'p1c', owner: P_EMAIL }]);
const decide = (actor, o, v) => {
  const out = authorize(structuredClone(actor), structuredClone(o), v);
  assert.ok(out && typeof out.ok === 'boolean', 'authorize returns { ok, code? }');
  return out;
};
const forbidden = { ok: false, code: 'forbidden' };

// ---------------------------------------------------------------- schema
test('U8-AC3 schema: import with own: true is accepted as sent', () => {
  assert.ok(schema.mod, `cannot load schema.js: ${schema.error && schema.error.message}`);
  const o = imp({ own: true });
  const out = parseOp(o);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.value, o);
});

test('U8-AC3 schema: a client frame carrying import with own is accepted', () => {
  const o = imp({ own: true });
  const out = parseMsg(JSON.stringify(opFrame(o)));
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.value.op, o);
});

test('U8-AC3 schema: import without own is accepted and gains no own key', () => {
  const out = parseOp(imp());
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal('own' in out.value && out.value.own !== undefined, false);
});

for (const [label, own] of Object.entries({
  false: false,
  'the string "true"': 'true',
  1: 1,
  0: 0,
  null: null,
  'an object': {},
  'a list': [true],
  'an empty string': '',
})) {
  test(`U8-AC3 schema: import with own as ${label} is invalid`, () => {
    const out = parseOp(imp({ own }));
    assert.equal(out.ok, false, JSON.stringify(out));
    assert.equal(out.code, 'invalid');
  });
}

test('U8-AC3 schema: the other import rules are unchanged (extra key, no codes, bad replace)', () => {
  assert.equal(parseOp(imp({ extra: 1 })).ok, false);
  const none = imp({ own: true });
  delete none.codes;
  assert.equal(parseOp(none).ok, false);
  assert.equal(parseOp(imp({ own: true, replace: 5 })).ok, false);
  assert.equal(parseOp(imp({ replace: 'c1' })).ok, true);
});

// ---------------------------------------------------------------- authority
test('U8-AC3 authz: a GM who owns no crawler may import exactly one code with own', () => {
  assert.deepEqual(decide(GM, imp({ own: true }), NONE()), { ok: true });
});

test('U8-AC3 authz: a GM who already owns a crawler may not import with own (forbidden)', () => {
  assert.deepEqual(decide(GM, imp({ own: true }), GM_OWNS()), forbidden);
});

test('U8-AC3 authz: with own, two codes or a replace are forbidden for a GM', () => {
  assert.deepEqual(decide(GM, imp({ own: true, codes: ['DCC5.AAAA', 'DCC5.BBBB'] }), NONE()), forbidden);
  assert.deepEqual(decide(GM, imp({ own: true, replace: 'c1' }), NONE()), forbidden);
  assert.deepEqual(decide(GM, imp({ own: true, codes: [] }), NONE()), forbidden);
});

test('U8-AC3 authz: a GM import without own is unchanged: many codes, replace, and even when the GM owns one', () => {
  assert.deepEqual(decide(GM, imp({ codes: ['DCC5.AAAA', 'DCC5.BBBB'] }), NONE()), { ok: true });
  assert.deepEqual(decide(GM, imp({ replace: 'c1' }), NONE()), { ok: true });
  assert.deepEqual(decide(GM, imp(), GM_OWNS()), { ok: true });
});

test('U8-AC3 authz: a player with no crawler imports one code, with or without own', () => {
  assert.deepEqual(decide(P1, imp(), NONE()), { ok: true });
  assert.deepEqual(decide(P1, imp({ own: true }), NONE()), { ok: true });
});

test('U8-AC3 authz: a player who owns a crawler may not import, with or without own (forbidden)', () => {
  assert.deepEqual(decide(P1, imp(), P_OWNS()), forbidden);
  assert.deepEqual(decide(P1, imp({ own: true }), P_OWNS()), forbidden);
});

test('U8-AC3 authz: a player may not import two codes or replace, with or without own (forbidden)', () => {
  for (const own of [{}, { own: true }]) {
    assert.deepEqual(decide(P1, imp({ ...own, codes: ['DCC5.AAAA', 'DCC5.BBBB'] }), NONE()), forbidden);
    assert.deepEqual(decide(P1, imp({ ...own, replace: 'c1' }), NONE()), forbidden);
  }
});

test('U8-AC3 authz: a player with a blank seat may not import with own', () => {
  const blank = { role: ROLE.player, seat: '', label: 'x' };
  assert.deepEqual(decide(blank, makeOp('import', { codes: ['DCC5.AAAA'], own: true }), NONE()), forbidden);
});

test("U8-AC3 authz: another member's crawler does not count as the GM's own", () => {
  assert.deepEqual(decide(GM, imp({ own: true }), P_OWNS()), { ok: true });
});
