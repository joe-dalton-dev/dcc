// SPEC K1-AC1: `node build.mjs` joins src/rules/kit.js as the sixth file of dist/site/js/dcc-rules.js (after rules.js,
// play.js, samples.js, actions.js and library.js, unchanged) and dist/lib/dcc-rules.mjs exports DCCKit, with the
// existing globals unchanged. The build runs in a temporary copy of the repository (tests/support/build-temp.mjs).
// Run: node --test tests/unit/kit-build.test.mjs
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
  'src/rules/kit.js',
];
const GLOBALS = ['DCCRules', 'DCCPlay', 'DCCSamples', 'DCCActions', 'DCCLibrary', 'DCCKit'];
const read = (p) => readFileSync(p, 'utf8');
const built = () => {
  assert.ok(existsSync(path.join(ROOT, 'src/rules/kit.js')), 'src/rules/kit.js does not exist yet');
  const b = buildTemp();
  assert.equal(b.status, 0, `node build.mjs failed:\n${b.output.slice(-1500)}`);
  return b;
};

test('K1-AC1 dist/site/js/dcc-rules.js joins the five files and then kit.js, unchanged and in that order', () => {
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

test('K1-AC1 dcc-rules.js runs as a classic script and defines DCCKit beside the existing globals', () => {
  const { dist } = built();
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read(path.join(dist, 'site/js/dcc-rules.js')), sandbox, { filename: 'dcc-rules.js' });
  for (const g of GLOBALS) assert.equal(vm.runInContext(`typeof ${g}`, sandbox), 'object', g);
  assert.equal(
    vm.runInContext('JSON.stringify(DCCKit.empty())', sandbox),
    '{"items":[],"spells":[],"gold":0,"junk":0}',
  );
  assert.equal(vm.runInContext('DCCActions.OPS.indexOf("levelUp") >= 0', sandbox), true);
});

test('K1-AC1 dist/lib/dcc-rules.mjs exports DCCKit with the other five, and applyOp runs a K op there', async () => {
  const { dist } = built();
  const file = path.join(dist, 'lib/dcc-rules.mjs');
  const m = await import(pathToFileURL(file).href);
  for (const k of GLOBALS) assert.equal(typeof m[k], 'object', `exports ${k}`);
  const code = m.DCCSamples.codes()[0];
  const rec = m.DCCPlay.sanitize(m.DCCPlay.fromCode(code, { now: 0, id: 'cdana' }));
  const st = m.DCCActions.newState([rec], 0);
  const out = m.DCCActions.applyOp(
    st,
    { opId: 'kbuild-0001', type: 'wealth', cid: 'cdana', base: 0, field: 'gold', delta: 3 },
    { rng: () => 0.5, now: () => 0, actor: { role: 'gm', seat: 'g', label: 'GM' } },
  );
  assert.equal(out.state.crawlers[0].rec.kit.gold, 3);
});
