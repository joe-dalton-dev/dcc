// Coverage-gate fixture test (not part of the main unit run): takes only one side of branchy.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pick } from './branchy.mjs';

test('fixture: pick with true only', () => {
  assert.equal(pick(true), 'yes');
});
