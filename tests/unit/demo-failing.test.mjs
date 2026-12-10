// DEMO ONLY (Phase 0 check): a deliberately failing unit test, to show CI blocks the merge. Never merge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const P = require('../../src/rules/play.js');

test('DEMO B3-AC2 deliberately wrong: slot value 3, damage 14, DR 0 is NOT 5 slots', () => {
  assert.equal(P.applyDamage({ amount: 14, slotValue: 3, dr: 0, mode: 'normal' }).slots, 5);
});
