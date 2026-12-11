// SPEC "Workstream L", L1-AC1: `node build.mjs` adds src/library/library.js as the fifth file of
// dist/site/js/dcc-rules.js (after rules.js, play.js, samples.js and actions.js, unchanged) and exports DCCLibrary
// from dist/lib/dcc-rules.mjs, with the existing four globals unchanged.
// The build runs in a temporary copy of the repository (tests/support/build-temp.mjs), never in the working tree.
// Every test name starts with the requirement id it checks. Run: node --test tests/unit/library-build.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import path from 'node:path';
import { ROOT, buildTemp } from '../support/build-temp.mjs';

const FILES = [
  'src/rules/rules.js',
  'src/rules/play.js',
  'src/rules/samples.js',
  'src/rules/actions.js',
  'src/library/library.js',
];
const read = (p) => readFileSync(p, 'utf8');
const built = () => {
  assert.ok(existsSync(path.join(ROOT, 'src/library/library.js')), 'src/library/library.js does not exist yet');
  const b = buildTemp();
  assert.equal(b.status, 0, `node build.mjs failed:\n${b.output.slice(-1500)}`);
  return b;
};

test('L1-AC1 dist/site/js/dcc-rules.js joins the four rules files and then library.js, unchanged and in that order', () => {
  const { dist } = built();
  const js = read(path.join(dist, 'site/js/dcc-rules.js'));
  let at = -1;
  for (const f of FILES) {
    const i = js.indexOf(read(path.join(ROOT, f)));
    assert.ok(i >= 0, `${f} is not in dcc-rules.js verbatim`);
    assert.ok(i > at, `${f} is out of order in dcc-rules.js`);
    at = i;
  }
});

test('L1-AC1 dist/site/js/dcc-rules.js runs as a classic script and defines DCCLibrary beside the four existing globals', () => {
  const { dist } = built();
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read(path.join(dist, 'site/js/dcc-rules.js')), sandbox, { filename: 'dcc-rules.js' });
  for (const g of ['DCCRules', 'DCCPlay', 'DCCSamples', 'DCCActions', 'DCCLibrary'])
    assert.equal(vm.runInContext(`typeof ${g}`, sandbox), 'object', g);
  assert.equal(
    vm.runInContext(
      '[typeof DCCLibrary.validateMonster, typeof DCCLibrary.damageMob, typeof DCCLibrary.decode].join()',
      sandbox,
    ),
    'function,function,function',
  );
  assert.equal(vm.runInContext('DCCLibrary.threatCount("strong", 5).count', sandbox), 8);
  // DCCLibrary uses the bundle's DCCPlay: the mockup example works inside the script.
  assert.equal(
    vm.runInContext(
      'DCCLibrary.damageMob({ letter: "A", name: "Test Mob", slots: 10, slotValue: 2, slotsLost: 0, evade: 0, dr: 1,' +
        ' resist: [], vuln: ["Holy"], immune: [], debuffs: [] }, 9, "Holy").slots',
      sandbox,
    ),
    8,
  );
});

test('L1-AC1 dist/lib/dcc-rules.mjs exports DCCLibrary with DCCRules, DCCPlay, DCCSamples and DCCActions', async () => {
  const { dist } = built();
  const file = path.join(dist, 'lib/dcc-rules.mjs');
  const text = read(file);
  for (const f of FILES) assert.ok(text.includes(read(path.join(ROOT, f))), `${f} is not in dcc-rules.mjs verbatim`);
  const m = await import(pathToFileURL(file).href);
  for (const k of ['DCCRules', 'DCCPlay', 'DCCSamples', 'DCCActions', 'DCCLibrary'])
    assert.equal(typeof m[k], 'object', `exports ${k}`);
  assert.equal(typeof m.DCCLibrary.validateMonster, 'function');
  assert.equal(typeof m.DCCActions.applyOp, 'function', 'DCCActions unchanged');
  assert.equal(typeof m.DCCPlay.applyDamage, 'function', 'DCCPlay unchanged');
  const r = m.DCCLibrary.validateMonster({ name: 'Brass Drone', kind: 'mob' });
  assert.equal(r.ok, true);
});
