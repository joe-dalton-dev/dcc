// SPEC F3, "Lead decisions from review-F3" (11 Dec 2026), decision 5: a crawler can't be named or renamed `GM` (any
// case, trimmed): `invalid`. Log entries and events carry `by` = `GM` or the acting crawler's name, so a crawler
// called "GM" would let a player's rolls read as the GM's (reports/review-F3.md L3).
// Tested against src/rules/actions.js (DCCActions.applyOp), the reducer the Party object and this-device mode share:
//   - edit field `name` to GM in any case, with spaces around it, is refused invalid with no change;
//   - import of a DCC5. or DCT1. code whose crawler is named GM (and import with replace) is refused invalid;
//   - names that only contain the letters (GMax, The GM, G M, Ogma) are still accepted.
// Helpers follow tests/unit/actions-review.test.mjs. Run: node --test tests/unit/f3-review-actions.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ACTIONS_PATH = process.env.DCC_ACTIONS_PATH
  ? path.resolve(process.cwd(), process.env.DCC_ACTIONS_PATH)
  : '../../src/rules/actions.js';

const R = require('../../src/rules/rules.js');
const P = require('../../src/rules/play.js');
const S = require('../../src/rules/samples.js');

let A0 = null,
  loadError = null;
try {
  A0 = require(ACTIONS_PATH);
} catch (e) {
  loadError = e;
}
const A = () => {
  if (loadError) throw new Error(`cannot load ${ACTIONS_PATH} (DCCActions, SPEC F2 interface): ${loadError.message}`);
  assert.equal(typeof A0.applyOp, 'function', 'DCCActions.applyOp must be a function');
  return A0;
};

const NOW_MS = Date.UTC(2026, 11, 11, 20, 0, 0);
const GM = { role: 'gm', seat: 'seat-gm', label: 'GM' };
const clone = (o) => JSON.parse(JSON.stringify(o));
const CODES = S.codes();
const DANA = 'cdana';
const MARCUS = 'cmarcus';
const mk = (i, id) => P.fromCode(CODES[i], { now: NOW_MS, id });
const party = () => A().newState([mk(0, DANA), mk(1, MARCUS)], NOW_MS);
const find = (state, cid) => state.crawlers.find((c) => c.rec && c.rec.id === cid);
let seq = 0;
const cop = (state, type, cid, fields) => ({
  opId: `op-${++seq}-gmname`,
  type,
  cid,
  base: find(state, cid).ver,
  ...fields,
});
const pop = (type, fields) => ({ opId: `op-${++seq}-gmname`, type, ...fields });
const ctxOf = (actor = GM) => ({ rng: () => 0.5, now: () => NOW_MS, actor });

function refuseInvalid(state, op, actor = GM) {
  const before = clone(state);
  let threw = null;
  try {
    A().applyOp(state, op, ctxOf(actor));
  } catch (e) {
    threw = e;
  }
  assert.ok(threw, `${op.type} ${JSON.stringify(op).slice(0, 160)} must be refused invalid`);
  assert.equal(threw.message, 'invalid', `${op.type}: refused "${threw.message}", expected invalid`);
  assert.deepEqual(state, before, 'a refused op leaves the state unchanged');
}
function apply(state, op, actor = GM) {
  try {
    return A().applyOp(state, op, ctxOf(actor)).state;
  } catch (e) {
    assert.fail(`${op.type} ${JSON.stringify(op).slice(0, 160)} was refused (${e && e.message}) but should apply`);
  }
}

/** A DCC5. code (builder draft) for a crawler with this name. */
function dcc5Named(name) {
  const d = R.decode(CODES[2]);
  assert.ok(d && typeof d === 'object' && 'n' in d, 'DCCRules.decode gives a draft with its name in `n`');
  return R.encode({ ...d, n: name });
}
/** A DCT1. code (tracker export) for a crawler with this name. */
function dct1Named(name) {
  const r = mk(2, 'csrc');
  r.identity.name = name;
  return P.exportCode(r);
}

const GM_NAMES = ['GM', 'gm', 'Gm', 'gM', ' GM', 'GM ', '  gm  ', '\tGm\n'];
const OK_NAMES = ['GMax', 'The GM', 'G M', 'Ogma', 'GM2', 'G.M'];

test('F3-AC12 (review-F3) edit name to "GM" in any case, trimmed, is refused invalid (GM and owner alike)', () => {
  const st = party();
  const owned = clone(st);
  find(owned, DANA).owner = 'seat-p1';
  const player = { role: 'player', seat: 'seat-p1', label: find(owned, DANA).rec.identity.name };
  for (const name of GM_NAMES) {
    refuseInvalid(st, cop(st, 'edit', DANA, { field: 'name', value: name }));
    refuseInvalid(owned, cop(owned, 'edit', DANA, { field: 'name', value: name }), player);
  }
});

test('F3-AC12 (review-F3) names that only contain G and M are still accepted', () => {
  const st = party();
  for (const name of OK_NAMES) {
    const out = apply(st, cop(st, 'edit', DANA, { field: 'name', value: name }));
    assert.equal(find(out, DANA).rec.identity.name.trim(), name.trim(), name);
  }
});

test('F3-AC12 (review-F3) import of a DCC5. code named "GM" (any case, trimmed) is refused invalid', () => {
  const st = party();
  for (const name of ['GM', 'gm', ' Gm ']) {
    refuseInvalid(st, pop('import', { codes: [dcc5Named(name)] }));
    // one bad code among good ones refuses the whole import
    refuseInvalid(st, pop('import', { codes: [CODES[2], dcc5Named(name)] }));
  }
  apply(st, pop('import', { codes: [dcc5Named('The GM')] }));
});

test('F3-AC12 (review-F3) import of a DCT1. code named "GM" is refused invalid', () => {
  const st = party();
  for (const name of ['GM', 'gM', 'GM  ']) refuseInvalid(st, pop('import', { codes: [dct1Named(name)] }));
  apply(st, pop('import', { codes: [dct1Named('GMax')] }));
});

test('F3-AC12 (review-F3) import with replace cannot rename a crawler to "GM"', () => {
  const st = party();
  refuseInvalid(st, pop('import', { codes: [dct1Named('GM')], replace: DANA }));
  refuseInvalid(st, pop('import', { codes: [dcc5Named('gm')], replace: DANA }));
});
