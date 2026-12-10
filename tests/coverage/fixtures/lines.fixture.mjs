// Coverage-gate fixture test (not part of the main unit run): calls only used() from lines.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { used } from './lines.mjs';

test('fixture: only the first function runs', () => {
  assert.equal(used(), 1);
});
