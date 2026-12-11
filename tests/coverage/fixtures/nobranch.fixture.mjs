// Coverage-gate fixture test (not part of the main unit run): covers nobranch.mjs completely.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { double } from './nobranch.mjs';

test('fixture: double', () => {
  assert.equal(double(2), 4);
});
