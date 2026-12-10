// SPEC F1-AC1 / F1-AC9: in the browser, samples.js runs after rules.js with DCCRules already a global, and must
// use that global rather than require(). This loads a fresh copy of the module with globalThis.DCCRules set
// and checks it gives the same codes as the Node load path. (Lead, F1 integration: covers samples.js line 8.)
// Run: node --test tests/unit/samples-browser-load.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const rulesPath = require.resolve('../../src/rules/rules.js');
const samplesPath = require.resolve('../../src/rules/samples.js');

test('F1-AC9 samples.js uses the global DCCRules when it is defined (browser load order)', () => {
  const viaRequire = require(samplesPath).codes();
  delete require.cache[samplesPath];
  const realRules = require(rulesPath);
  let called = 0;
  globalThis.DCCRules = new Proxy(realRules, {
    get(target, key) {
      called++;
      return target[key];
    },
  });
  try {
    const S = require(samplesPath);
    assert.deepEqual(S.codes(), viaRequire);
    assert.ok(called > 0, 'samples.js should read the global DCCRules');
  } finally {
    delete globalThis.DCCRules;
    delete require.cache[samplesPath];
  }
});
