// Coverage-gate fixture test (not part of the main unit run): covers full.mjs completely, then fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign } from './full.mjs';

test('fixture: full coverage, failing assertion', () => {
  assert.equal(sign(-3), -1);
  assert.equal(sign(3), 1);
  assert.equal(sign(3), 2, 'this fixture test fails on purpose');
});
