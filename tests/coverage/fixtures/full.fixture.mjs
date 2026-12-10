// Coverage-gate fixture test (not part of the main unit run): covers full.mjs completely.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign } from './full.mjs';

test('fixture: sign covers both branches', () => {
  assert.equal(sign(-3), -1);
  assert.equal(sign(3), 1);
});
