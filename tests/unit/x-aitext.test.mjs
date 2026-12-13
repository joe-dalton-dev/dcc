// SPEC Workstream X, X1 ("Data", AC1-AC5): the new optional `aiText` column ("System AI says") on items, monsters
// and loot table entries, its share codes, DCCLibrary.atFloor, DCCCombat.newMob / playerView and the lootRoll op.
// Written from docs/SPEC.md "Workstream X" before the code. AC6 (the server's checks) is in x-aitext-server.test.mjs.
// Every record here is invented ("Tin Kazoo", "Grout Crab", ...); nothing comes from the game.
// Readings (where the spec is open):
//   X1-R1  "up to 500 characters (trimmed)" is measured after trimming, as every other DCCLibrary text field: 500
//          characters with spaces around them are kept (trimmed); 501 after trimming are refused `length`.
//   X1-R2  An empty or all-space aiText is left out of the value (no `aiText` key), like an absent one.
//   X1-R3  An error path is compared as a dotted string (`entries.0.aiText`), as in tests/unit/library.test.mjs.
//   X1-R4  lootRoll: "the item it gives" is the linked library item or, for a text-only entry, the plain gear item
//          named by the text; both carry the entry's aiText when they have none. An item with its own aiText keeps it.
// Run: node --test tests/unit/x-aitext.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  A,
  P,
  L,
  C,
  NOW,
  DANA,
  mk,
  party,
  clone,
  constRng,
  apply,
  cop,
  startOp,
  TEST_MOB,
} from '../support/combat-fixtures.mjs';

const norm = (p) => (Array.isArray(p) ? p.join('.') : String(p ?? '')).replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '');

function accepts(res, what) {
  assert.ok(res && typeof res === 'object', `${what}: result must be an object`);
  assert.equal(res.ok, true, `${what} should be accepted, got ${JSON.stringify(res).slice(0, 400)}`);
  return res.value;
}
function refuses(res, field, code, what) {
  assert.ok(res && typeof res === 'object', `${what}: result must be an object`);
  assert.equal(res.ok, false, `${what}: expected a refusal at ${field}, got ${JSON.stringify(res).slice(0, 300)}`);
  const hit = (res.errors || []).some((e) => norm(e.path) === field && e.code === code);
  assert.ok(
    hit,
    `${what}: expected { path: ${field}, code: ${code} }, got ${JSON.stringify(res.errors).slice(0, 300)}`,
  );
}

// ---------------------------------------------------------------- invented records
const KAZOO = { name: 'Tin Kazoo', kind: 'gear', tier: 'bronze', description: 'Buzzes.' };
const CRAB = { name: 'Grout Crab', kind: 'mob', type: 'Construct', description: 'Lives in the tiles.' };
const LINE = 'Congratulations, you found a kazoo. Your enemies will die of embarrassment, eventually.';
const MARKUP = '<b>Loud</b> & "proud" <img src=x onerror=alert(1)>';
// Codes made by DCCLibrary.encode before this workstream (commit fdac2eb): a record without aiText must keep them.
const KAZOO_CODE =
  'DIT1.eyJ2IjoxLCJuYW1lIjoiVGluIEthem9vIiwia2luZCI6ImdlYXIiLCJ0aWVyIjoiYnJvbnplIiwic2xvdCI6Im5vbmUiLCJkciI6MCwiYmVuZWZpdHMiOltdLCJ1c2VzIjowLCJkZXNjcmlwdGlvbiI6IkJ1enplcy4ifQ';
const CRAB_CODE =
  'DMN1.eyJ2IjoxLCJuYW1lIjoiR3JvdXQgQ3JhYiIsIndoZXJlIjoiIiwia2luZCI6Im1vYiIsInNpemUiOjQsInR5cGUiOiJDb25zdHJ1Y3QiLCJsZXZlbCI6MSwiaGIiOnsic2xvdHMiOjEsImVhY2giOjF9LCJkciI6eyJuIjowLCJmIjpmYWxzZX0sInN1cnByaXNlIjp7Im4iOjAsImYiOmZhbHNlfSwiZXZhZGUiOnsibiI6MCwiZiI6ZmFsc2V9LCJtb3ZlIjp7ImZ0IjozMCwic3RlcCI6ZmFsc2UsIm5vdGUiOiIifSwic3RhdHMiOnsiU1RSIjoxLCJJTlQiOjEsIkNPTiI6MSwiREVYIjoxLCJDSEEiOjF9LCJyZXNpc3QiOltdLCJ2dWxuIjpbXSwiaW1tdW5lIjpbXSwiYXR0YWNrcyI6W10sInNwZWNpYWwiOltdLCJsb290IjoiIiwiZGVzY3JpcHRpb24iOiJMaXZlcyBpbiB0aGUgdGlsZXMuIn0';

const VALIDATORS = [
  ['validateItem', KAZOO],
  ['validateMonster', CRAB],
];

// ================================================================ AC1 items and monsters
for (const [fn, base] of VALIDATORS) {
  test(`X1-AC1 ${fn}: a record without aiText is accepted and its value has no aiText key`, () => {
    const v = accepts(L[fn](clone(base)), base.name);
    assert.equal(Object.hasOwn(v, 'aiText'), false, 'no aiText key when absent');
  });

  test(`X1-AC1 ${fn}: aiText is kept (trimmed), up to 500 characters`, () => {
    assert.equal(accepts(L[fn]({ ...base, aiText: LINE }), 'a line').aiText, LINE);
    assert.equal(accepts(L[fn]({ ...base, aiText: `  ${LINE}\n ` }), 'spaced').aiText, LINE, 'trimmed');
    const max = 'y'.repeat(500);
    assert.equal(accepts(L[fn]({ ...base, aiText: max }), '500').aiText, max, '500 characters kept');
    assert.equal(accepts(L[fn]({ ...base, aiText: `  ${max}  ` }), '500 spaced').aiText, max, 'X1-R1 measured trimmed');
  });

  test(`X1-AC1 ${fn}: an empty or all-space aiText is left out of the value`, () => {
    for (const blank of ['', ' ', '   \n\t ']) {
      const v = accepts(L[fn]({ ...base, aiText: blank }), JSON.stringify(blank));
      assert.equal(Object.hasOwn(v, 'aiText'), false, `aiText ${JSON.stringify(blank)} is left out`);
    }
  });

  test(`X1-AC1 ${fn}: 501 characters are refused (aiText, length)`, () => {
    refuses(L[fn]({ ...base, aiText: 'z'.repeat(501) }), 'aiText', 'length', '501 characters');
    refuses(L[fn]({ ...base, aiText: 'z'.repeat(5000) }), 'aiText', 'length', '5000 characters');
  });

  test(`X1-AC1 ${fn}: a non-string aiText is refused (aiText, type)`, () => {
    for (const bad of [42, true, ['a line'], { text: 'a line' }]) {
      refuses(L[fn]({ ...base, aiText: bad }), 'aiText', 'type', JSON.stringify(bad));
    }
  });

  test(`X1-AC1 ${fn}: markup in aiText is kept exactly as typed`, () => {
    assert.equal(accepts(L[fn]({ ...base, aiText: MARKUP }), 'markup').aiText, MARKUP);
  });

  test(`X1-AC1 ${fn}: aiText changes nothing else in the value`, () => {
    const plain = accepts(L[fn](clone(base)), 'plain');
    const withText = accepts(L[fn]({ ...base, aiText: LINE }), 'with aiText');
    const { aiText, ...rest } = withText;
    assert.equal(aiText, LINE);
    assert.deepEqual(rest, plain);
  });
}

test('X1-AC1 a monster aiText is separate from its GM description (both kept)', () => {
  const v = accepts(L.validateMonster({ ...CRAB, aiText: LINE }), 'crab');
  assert.equal(v.description, CRAB.description);
  assert.equal(v.aiText, LINE);
});

// ================================================================ AC2 loot table entries
const TABLE = {
  name: 'Grout Bucket',
  tier: 'bronze',
  entries: [
    { text: 'A wet sponge', weight: 2 },
    { text: 'Tin Kazoo', weight: 1, itemId: 'i_kazoo' },
  ],
};

test('X1-AC2 validateLootTable: entries without aiText are unchanged (no aiText key)', () => {
  const v = accepts(L.validateLootTable(clone(TABLE)), 'table');
  for (const e of v.entries) assert.equal(Object.hasOwn(e, 'aiText'), false);
});

test('X1-AC2 validateLootTable: an entry aiText is kept (trimmed, markup as typed, up to 500)', () => {
  const t = clone(TABLE);
  t.entries[0].aiText = `  ${LINE}  `;
  t.entries[1].aiText = MARKUP;
  const v = accepts(L.validateLootTable(t), 'table');
  assert.equal(v.entries[0].aiText, LINE);
  assert.equal(v.entries[1].aiText, MARKUP);
  assert.equal(v.entries[1].itemId, 'i_kazoo');
  t.entries[0].aiText = 'q'.repeat(500);
  assert.equal(accepts(L.validateLootTable(t), '500').entries[0].aiText, 'q'.repeat(500));
});

test('X1-AC2 validateLootTable: an empty or all-space entry aiText is left out', () => {
  const t = clone(TABLE);
  t.entries[0].aiText = '';
  t.entries[1].aiText = '    ';
  const v = accepts(L.validateLootTable(t), 'table');
  assert.equal(Object.hasOwn(v.entries[0], 'aiText'), false);
  assert.equal(Object.hasOwn(v.entries[1], 'aiText'), false);
});

test('X1-AC2 validateLootTable: 501 characters (entries.N.aiText, length) and a non-string (type) are refused', () => {
  const t = clone(TABLE);
  t.entries[1].aiText = 'z'.repeat(501);
  refuses(L.validateLootTable(t), 'entries.1.aiText', 'length', '501 on entry 1');
  const u = clone(TABLE);
  u.entries[0].aiText = 7;
  refuses(L.validateLootTable(u), 'entries.0.aiText', 'type', 'number on entry 0');
});

// ================================================================ AC3 share codes
test('X1-AC3 an item code (DIT1.) round-trips aiText', () => {
  const code = L.encode('item', { ...KAZOO, aiText: MARKUP });
  assert.ok(typeof code === 'string' && code.startsWith('DIT1.'), `a code, got ${code}`);
  const d = L.decode(code);
  assert.equal(d.ok, true);
  assert.equal(d.kind, 'item');
  assert.equal(d.value.aiText, MARKUP);
});

test('X1-AC3 a monster code (DMN1.) round-trips aiText', () => {
  const code = L.encode('monster', { ...CRAB, aiText: LINE });
  assert.ok(typeof code === 'string' && code.startsWith('DMN1.'), `a code, got ${code}`);
  const d = L.decode(code);
  assert.equal(d.ok, true);
  assert.equal(d.kind, 'monster');
  assert.equal(d.value.aiText, LINE);
  assert.equal(d.value.description, CRAB.description);
});

test('X1-AC3 records without aiText encode to the same codes as before this workstream', () => {
  assert.equal(L.encode('item', clone(KAZOO)), KAZOO_CODE);
  assert.equal(L.encode('monster', clone(CRAB)), CRAB_CODE);
  assert.equal(L.encode('item', { ...KAZOO, aiText: '  ' }), KAZOO_CODE, 'an all-space aiText is left out of the code');
  const d = L.decode(KAZOO_CODE);
  assert.equal(d.ok, true);
  assert.equal(Object.hasOwn(d.value, 'aiText'), false);
});

// ================================================================ AC4 atFloor, newMob, playerView
const VALID_MOB = (extra = {}) => accepts(L.validateMonster({ ...clone(TEST_MOB), ...extra }), 'test mob');

test('X1-AC4 atFloor(monster, floor).aiText is the record aiText, or "" when absent', () => {
  assert.equal(L.atFloor(VALID_MOB({ aiText: LINE }), 1).aiText, LINE);
  assert.equal(L.atFloor(VALID_MOB({ aiText: LINE }), 2).aiText, LINE);
  assert.equal(L.atFloor(VALID_MOB(), 1).aiText, '');
  assert.equal(L.atFloor({ name: 'Bare', kind: 'mob' }, 1).aiText, '', 'a bare record reads ""');
});

test('X1-AC4 DCCCombat.newMob copies aiText onto the mob ("" when none)', () => {
  const mob = C().newMob(VALID_MOB({ aiText: MARKUP }), 1, 0, 4);
  assert.equal(mob.aiText, MARKUP);
  assert.equal(mob.description, TEST_MOB.description ?? '', 'description still on the GM mob');
  assert.equal(C().newMob(VALID_MOB(), 1, 1, 4).aiText, '');
});

test('X1-AC4 DCCCombat.playerView carries aiText per mob ("" when none) and still no description', () => {
  const a = C().newMob(VALID_MOB({ aiText: LINE, description: 'GM only: weak to vinegar.' }), 1, 0, 4);
  const b = C().newMob(VALID_MOB(), 1, 1, 4);
  const view = C().playerView({ round: 1, step: 1, mobs: [a, b], log: [], undo: [] });
  assert.ok(view && Array.isArray(view.mobs) && view.mobs.length === 2, 'two mobs in the view');
  assert.equal(view.mobs[0].aiText, LINE);
  assert.equal(view.mobs[1].aiText, '');
  for (const m of view.mobs) assert.equal(Object.hasOwn(m, 'description'), false, 'no description in a player view');
  assert.equal(JSON.stringify(view).includes('weak to vinegar'), false, 'the GM description text never leaks');
});

test('X1-AC4 a fight started through applyOp gives its mobs the monster aiText, and the player view carries it', () => {
  const st = apply(party(), startOp({ entries: [{ monster: { ...clone(TEST_MOB), aiText: LINE }, count: 2 }] })).state;
  assert.equal(st.fight.mobs.length, 2);
  for (const m of st.fight.mobs) assert.equal(m.aiText, LINE);
  const view = C().playerView(st.fight);
  assert.deepEqual(
    view.mobs.map((m) => m.aiText),
    [LINE, LINE],
  );
});

// ================================================================ AC5 lootRoll
const VISOR = { id: 'i_visor', name: 'Grout Visor', kind: 'armour', tier: 'bronze', slot: 'head' };
const SPEAKING_VISOR = { ...VISOR, id: 'i_visor2', name: 'Chatty Visor', aiText: 'The visor has opinions.' };
const LOOT = {
  name: 'Grout Bucket',
  tier: 'silver',
  entries: [
    { text: 'A wet sponge', weight: 1, aiText: 'A sponge. Squeeze it and weep.' },
    { text: 'Grout Visor', weight: 1, itemId: 'i_visor', aiText: 'Protects your face from nothing in particular.' },
    { text: 'Chatty Visor', weight: 1, itemId: 'i_visor2', aiText: 'Not this line.' },
    { text: 'Plain grit', weight: 1 },
  ],
};
// rollLoot picks by weight with one rng() call: total 4, r = floor(rng * 4)
const PICK = { sponge: 0.1, visor: 0.3, chatty: 0.6, grit: 0.9 };
const withKit = () => {
  const r = mk('dana');
  r.kit = { items: [], spells: [], gold: 0, junk: 0 };
  return party([P.sanitize(r), mk('marcus')]);
};
const roll = (v) => {
  const st = withKit();
  const out = apply(st, cop(st, 'lootRoll', DANA, { table: clone(LOOT), items: clone([VISOR, SPEAKING_VISOR]) }), {
    rng: constRng(v),
  });
  const r = out.state.crawlers.find((c) => c.rec.id === DANA).rec;
  const e = r.kit.items.find((x) => x.id === out.result.itemId);
  assert.ok(e, 'result.itemId names the new kit entry');
  return { out, item: e.item };
};

test('X1-AC5 lootRoll: a linked item with no aiText gets the entry aiText; pick carries it', () => {
  const { out, item } = roll(PICK.visor);
  assert.equal(item.name, 'Grout Visor');
  assert.equal(item.aiText, 'Protects your face from nothing in particular.');
  assert.deepEqual(out.result.pick, {
    text: 'Grout Visor',
    itemId: 'i_visor',
    aiText: 'Protects your face from nothing in particular.',
  });
});

test('X1-AC5 lootRoll: X1-R4 a text-only entry gives a gear item carrying the entry aiText', () => {
  const { out, item } = roll(PICK.sponge);
  assert.equal(item.name, 'A wet sponge');
  assert.equal(item.kind, 'gear');
  assert.equal(item.aiText, 'A sponge. Squeeze it and weep.');
  assert.deepEqual(out.result.pick, { text: 'A wet sponge', aiText: 'A sponge. Squeeze it and weep.' });
});

test('X1-AC5 lootRoll: an item with its own aiText keeps it', () => {
  const { out, item } = roll(PICK.chatty);
  assert.equal(item.aiText, 'The visor has opinions.');
  assert.equal(out.result.pick.aiText, 'Not this line.', 'the pick still carries the entry aiText');
});

test('X1-AC5 lootRoll: an entry without aiText gives no aiText and the pick has no aiText key', () => {
  const { out, item } = roll(PICK.grit);
  assert.equal(Object.hasOwn(item, 'aiText'), false);
  assert.deepEqual(out.result.pick, { text: 'Plain grit' });
});

test('X1-AC5 lootRoll: the stored item still passes DCCLibrary.validateItem unchanged', () => {
  for (const v of Object.values(PICK)) {
    const { item } = roll(v);
    assert.deepEqual(accepts(L.validateItem(clone(item)), item.name), item);
  }
  assert.ok(NOW > 0 && A.applyOp, 'fixtures loaded');
});
