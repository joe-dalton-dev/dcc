// SPEC workstream M, slice M1, AC1 (build half): `node build.mjs` adds src/combat/combat.js as the sixth file of
// dist/site/js/dcc-rules.js (after rules.js, play.js, samples.js, actions.js and library.js, each unchanged) and
// exports DCCCombat from dist/lib/dcc-rules.mjs, with the five existing globals unchanged.
// The build runs in a temporary copy of the repository (tests/support/build-temp.mjs), never in the working tree,
// as tests/unit/library-build.test.mjs does. The build needs vendor/node_modules (`cd vendor && npm ci`); without
// it these tests are skipped with that message. Monsters are invented ("Test Mob").
// Run: node --test tests/unit/combat-build.test.mjs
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
  'src/combat/combat.js',
];
const GLOBALS = ['DCCRules', 'DCCPlay', 'DCCSamples', 'DCCActions', 'DCCLibrary', 'DCCCombat'];
const NO_VENDOR = existsSync(path.join(ROOT, 'vendor/node_modules'))
  ? false
  : 'dist/ cannot be built here: vendor/node_modules is missing (run `cd vendor && npm ci`)';
const read = (p) => readFileSync(p, 'utf8');
const built = () => {
  assert.ok(existsSync(path.join(ROOT, 'src/combat/combat.js')), 'src/combat/combat.js does not exist yet');
  const b = buildTemp();
  assert.equal(b.status, 0, `node build.mjs failed:\n${b.output.slice(-1500)}`);
  assert.ok(
    existsSync(path.join(b.dist, 'site/js/dcc-rules.js')),
    'dist/site/js/dcc-rules.js is missing after the build',
  );
  return b;
};
const MONSTER = { name: 'Test Mob', kind: 'mob', hb: { slots: 4, each: 1 } };

test(
  'M1-AC1 dist/site/js/dcc-rules.js joins the five rules files and then combat.js, unchanged, in order',
  { skip: NO_VENDOR },
  () => {
    const { dist } = built();
    const js = read(path.join(dist, 'site/js/dcc-rules.js'));
    let at = -1;
    for (const f of FILES) {
      const i = js.indexOf(read(path.join(ROOT, f)));
      assert.ok(i >= 0, `${f} is not in dcc-rules.js verbatim`);
      assert.ok(i > at, `${f} is out of order in dcc-rules.js`);
      at = i;
    }
  },
);

test(
  'M1-AC1 dist/site/js/dcc-rules.js runs as a classic script and defines DCCCombat beside the five globals',
  { skip: NO_VENDOR },
  () => {
    const { dist } = built();
    const sandbox = { console, TextEncoder, TextDecoder, atob, btoa };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(read(path.join(dist, 'site/js/dcc-rules.js')), sandbox, { filename: 'dcc-rules.js' });
    for (const g of GLOBALS) assert.equal(vm.runInContext(`typeof ${g}`, sandbox), 'object', g);
    assert.equal(
      vm.runInContext('[typeof DCCCombat.apply, typeof DCCCombat.playerView, typeof DCCCombat.newMob].join()', sandbox),
      'function,function,function',
    );
    assert.equal(vm.runInContext('DCCCombat.STEPS.length', sandbox), 5);
    sandbox.MONSTER_JSON = JSON.stringify(MONSTER); // made inside the page's realm below
    // DCCCombat uses the bundle's DCCLibrary: a mob from a monster at Floor 1
    assert.equal(
      vm.runInContext(
        'DCCCombat.newMob(DCCLibrary.validateMonster(JSON.parse(MONSTER_JSON)).value, 1, 0, 2).slots',
        sandbox,
      ),
      4,
    );
  },
);

test(
  'M1-AC1 dist/lib/dcc-rules.mjs exports DCCCombat with the five existing globals unchanged',
  { skip: NO_VENDOR },
  async () => {
    const { dist } = built();
    const file = path.join(dist, 'lib/dcc-rules.mjs');
    const text = read(file);
    for (const f of FILES) assert.ok(text.includes(read(path.join(ROOT, f))), `${f} is not in dcc-rules.mjs verbatim`);
    const m = await import(pathToFileURL(file).href);
    for (const k of GLOBALS) assert.equal(typeof m[k], 'object', `exports ${k}`);
    assert.equal(typeof m.DCCCombat.apply, 'function');
    assert.equal(typeof m.DCCActions.applyOp, 'function', 'DCCActions unchanged');
    assert.equal(typeof m.DCCLibrary.validateMonster, 'function', 'DCCLibrary unchanged');
    assert.equal(m.DCCCombat.actionsFor('elite', 3), 3);
    // the Worker's copy runs a fight op through DCCActions
    const st = m.DCCActions.newState([], 0);
    const out = m.DCCActions.applyOp(
      st,
      {
        opId: 'op-build-k1',
        type: 'fightStart',
        name: 'Test Fight',
        floor: 1,
        surprise: 'none',
        entries: [{ monster: MONSTER, count: 1 }],
      },
      { rng: () => 0.5, now: () => 0, actor: { role: 'gm', seat: 'seat-gm', label: 'GM' } },
    );
    assert.equal(out.state.fight.mobs[0].name, 'Test Mob');
  },
);
