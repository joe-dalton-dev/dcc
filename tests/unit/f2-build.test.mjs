// SPEC F2-AC8 and the F "Shared modules" decision: `node build.mjs` joins rules.js, play.js, samples.js and actions.js,
// unchanged and in that order, into dist/site/js/dcc-rules.js (classic script) and dist/lib/dcc-rules.mjs (the same
// text plus `export { DCCRules, DCCPlay, DCCSamples, DCCActions }`); the module imports in Node, and its applyOp gives
// the same result as src/rules/actions.js for a fixed seed. (The Workers-runtime half of F2-AC8 belongs to the
// integration suite, CI step 4; the page half is in tests/e2e/tracker/test_tracker.py.)
// The build runs in a temporary copy of the repository (tests/support/build-temp.mjs), never in the working tree.
// Every test name starts with the AC id it checks.
// Run: node --test tests/unit/f2-build.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import path from 'node:path';
import { ROOT, buildTemp } from '../support/build-temp.mjs';
import { runFixed } from '../support/f2-fixed.mjs';

const require = createRequire(import.meta.url);
const RULES_FILES = ['src/rules/rules.js', 'src/rules/play.js', 'src/rules/samples.js', 'src/rules/actions.js'];
const read = (p) => readFileSync(p, 'utf8');
const built = () => {
  assert.ok(existsSync(path.join(ROOT, 'src/rules/actions.js')), 'src/rules/actions.js does not exist yet');
  const b = buildTemp();
  assert.equal(b.status, 0, `node build.mjs failed:\n${b.output.slice(-1500)}`);
  return b;
};

test('F2-AC8 F decisions: dist/site/js/dcc-rules.js joins rules.js, play.js, samples.js and actions.js unchanged and in that order', () => {
  const { dist } = built();
  const js = read(path.join(dist, 'site/js/dcc-rules.js'));
  let at = -1;
  for (const f of RULES_FILES) {
    const i = js.indexOf(read(path.join(ROOT, f)));
    assert.ok(i >= 0, `${f} is not in dcc-rules.js verbatim`);
    assert.ok(i > at, `${f} is out of order in dcc-rules.js`);
    at = i;
  }
});

test('F2-AC8 dist/site/js/dcc-rules.js runs as a classic script and defines DCCActions with applyOp and newState', () => {
  const { dist } = built();
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read(path.join(dist, 'site/js/dcc-rules.js')), sandbox, { filename: 'dcc-rules.js' });
  assert.equal(vm.runInContext('typeof DCCActions', sandbox), 'object');
  assert.equal(
    vm.runInContext('typeof DCCActions.applyOp + "," + typeof DCCActions.newState', sandbox),
    'function,function',
  );
});

test('F2-AC8 dist/lib/dcc-rules.mjs imports in Node as an ES module and exports DCCActions', async () => {
  const { dist } = built();
  const file = path.join(dist, 'lib/dcc-rules.mjs');
  const text = read(file);
  for (const f of RULES_FILES)
    assert.ok(text.includes(read(path.join(ROOT, f))), `${f} is not in dcc-rules.mjs verbatim`);
  const m = await import(pathToFileURL(file).href);
  for (const k of ['DCCRules', 'DCCPlay', 'DCCSamples', 'DCCActions'])
    assert.equal(typeof m[k], 'object', `exports ${k}`);
  assert.equal(typeof m.DCCActions.applyOp, 'function');
});

test('F2-AC8 applyOp from dist/lib/dcc-rules.mjs gives the same outcomes and state as src/rules/actions.js for a fixed seed', async () => {
  const { dist } = built();
  const m = await import(pathToFileURL(path.join(dist, 'lib/dcc-rules.mjs')).href);
  const src = {
    DCCPlay: require('../../src/rules/play.js'),
    DCCSamples: require('../../src/rules/samples.js'),
    DCCActions: require('../../src/rules/actions.js'),
  };
  const a = runFixed(m, 20261210);
  const b = runFixed(src, 20261210);
  assert.ok(
    a.outcomes.filter((o) => o.ok).length >= 40,
    `most of the fixed sequence should apply: ${JSON.stringify(a.outcomes.filter((o) => !o.ok)).slice(0, 300)}`,
  );
  assert.deepEqual(a.outcomes, b.outcomes);
  assert.deepEqual(a.state, b.state);
});
