// SPEC F1-AC9 and the F1 interface `src/rules/samples.js` (DCCSamples): DRAFTS, the three builder sample drafts
// (Dana, Marcus, Sam), and codes(), their DCC5. codes via DCCRules.encode. Loaded the way the rules tests load
// rules.js (CommonJS require). The golden is tests/golden/samples_golden.json: the samples exactly as the stage 1
// builder held them. Every test name starts with the AC id it checks.
// Run: node --test tests/unit/samples.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const R = require('../../src/rules/rules.js');

let S = null,
  loadError = null;
try {
  S = require('../../src/rules/samples.js');
} catch (e) {
  loadError = e;
}
const samples = () => {
  if (loadError) throw new Error(`cannot load src/rules/samples.js: ${loadError.message}`);
  assert.ok(S && typeof S === 'object', 'src/rules/samples.js must export the DCCSamples object (module.exports)');
  return S;
};

const GOLDEN = JSON.parse(readFileSync(path.join(here, '../golden/samples_golden.json'), 'utf8')).drafts;
const NAMES = ['Dana', 'Marcus', 'Sam'];
const baseName = (n) => String(n || '').replace(/ \(sample\)$/, '');
const roundTrip = (d) => R.decode(R.encode(d));
const withoutName = (d) => {
  const o = JSON.parse(JSON.stringify(d));
  delete o.n;
  return o;
};

test('F1-AC9 DCCSamples.DRAFTS holds exactly three drafts', () => {
  const { DRAFTS } = samples();
  assert.ok(Array.isArray(DRAFTS), 'DRAFTS must be an array');
  assert.equal(DRAFTS.length, 3);
});

test('F1-AC9 the sample drafts are Dana, Marcus and Sam, in that order (" (sample)" suffix allowed)', () => {
  const { DRAFTS } = samples();
  assert.deepEqual(
    DRAFTS.map((d) => baseName(d.n)),
    NAMES,
  );
});

test('F1-AC9 DCCSamples.codes() returns three DCC5. codes made by DCCRules.encode from DRAFTS', () => {
  const { DRAFTS, codes } = samples();
  assert.equal(typeof codes, 'function', 'codes must be a function');
  const c = codes();
  assert.ok(Array.isArray(c), 'codes() must return an array');
  assert.equal(c.length, 3);
  for (const [i, code] of c.entries()) {
    assert.equal(typeof code, 'string');
    assert.ok(code.startsWith('DCC5.'), `code ${i} does not start DCC5.: ${code.slice(0, 12)}`);
    assert.equal(code, R.encode(DRAFTS[i]), `code ${i} is not DCCRules.encode(DRAFTS[${i}])`);
  }
});

for (const [i, name] of NAMES.entries()) {
  test(`F1-AC9 golden: ${name}'s code decodes to the same crawler as the stage 1 builder sample`, () => {
    const got = R.decode(samples().codes()[i]);
    const want = roundTrip(GOLDEN[i]);
    assert.ok(got, `DCCRules.decode refused ${name}'s code`);
    assert.equal(baseName(got.n), name);
    assert.deepEqual(withoutName(got), withoutName(want));
    // and the rules see the same crawler: stats, derived values and skills
    assert.deepEqual(R.stats(got), R.stats(want));
    assert.deepEqual(R.derived(got), R.derived(want));
    assert.deepEqual(
      R.skills(got).map((s) => [s.n, s.rk, s.st]),
      R.skills(want).map((s) => [s.n, s.rk, s.st]),
    );
  });
}

test('F1-AC9 each sample is a finished crawler (DCCRules.problems is empty) and imports into the tracker (DCCPlay.fromCode)', () => {
  const P = require('../../src/rules/play.js');
  for (const [i, code] of samples().codes().entries()) {
    const d = R.decode(code);
    assert.deepEqual(R.problems(d), [], `${NAMES[i]} has problems`);
    const rec = P.fromCode(code, { now: '2026-12-10T00:00:00.000Z', id: `csample${i}` });
    assert.ok(rec && rec.identity, `DCCPlay.fromCode refused ${NAMES[i]}`);
    assert.equal(baseName(rec.identity.name), NAMES[i]);
  }
});

test('F1-AC9 codes() gives the same codes each call and calling it does not change DRAFTS', () => {
  const s = samples();
  const before = JSON.stringify(s.DRAFTS);
  const a = s.codes();
  a.push('x');
  assert.deepEqual(s.codes(), a.slice(0, 3));
  assert.equal(JSON.stringify(s.DRAFTS), before);
});
