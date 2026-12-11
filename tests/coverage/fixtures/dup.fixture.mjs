// Coverage-gate fixture test (not part of the main unit run): loads dup.mjs under two module URLs.
// The plain import calls partA only; the ?second import calls nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partA } from './dup.mjs';
import './dup.mjs?second';

test('fixture: dup partA via the plain module URL', () => {
  assert.equal(partA(), 1);
});
