// SPEC D1-AC3 as amended by U1-AC2 and U1-AC5: the deploy smoke test sends https://dcc.joedalton.us/ to the Access
// login; the old names dm. and table. are not served unsigned (login or 301); the demo is no longer deployed; the
// uptime check watches https://dcc.joedalton.us/. Reads .github/workflows/*.yml as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (f) => readFileSync(fileURLToPath(new URL(`../../.github/workflows/${f}`, import.meta.url)), 'utf8');
const yml = read('deploy.yml');
const lines = yml.split('\n');
const code = lines.filter((l) => !/^\s*#/.test(l));
const smoke = (host) => new RegExp(`bash scripts/smoke-access\\.sh https://${host.replaceAll('.', '\\.')}/\\s*$`);

test('D1-AC3 U1-AC5 deploy.yml smoke-tests https://dcc.joedalton.us/ with smoke-access.sh', () => {
  assert.ok(
    lines.some((l) => /run:\s*bash scripts\/smoke-access\.sh https:\/\/dcc\.joedalton\.us\/\s*$/.test(l)),
    'a run line: bash scripts/smoke-access.sh https://dcc.joedalton.us/',
  );
});

test('D1-AC3 U1-AC5 deploy.yml checks the old hosts dm. and table. are not served unsigned', () => {
  // Regexes, not .includes(), so CodeQL doesn't read them as URL sanitizing (js/incomplete-url-substring-sanitization)
  assert.ok(
    code.some((l) => smoke('dm.dcc.joedalton.us').test(l)),
    'smoke-access.sh https://dm.dcc.joedalton.us/',
  );
  assert.ok(
    code.some((l) => smoke('table.dcc.joedalton.us').test(l)),
    'smoke-access.sh https://table.dcc.joedalton.us/',
  );
});

test('U1-AC2 deploy.yml no longer deploys or smoke-tests the demo', () => {
  assert.ok(!code.some((l) => /wrangler\/demo\.json/.test(l)), 'no step uses wrangler/demo.json');
  assert.ok(!code.some((l) => /dcc-demo/.test(l)), 'no step names dcc-demo');
  assert.ok(!code.some((l) => /demo\.dcc\.joedalton\.us/.test(l)), 'no step requests the demo host');
});

test('U1-AC2 the uptime check watches https://dcc.joedalton.us/ with smoke-access.sh', () => {
  const up = read('uptime.yml').split('\n');
  assert.ok(up.some((l) => /run:\s*bash scripts\/smoke-access\.sh https:\/\/dcc\.joedalton\.us\/\s*$/.test(l)));
  assert.ok(!up.some((l) => /demo\.dcc/.test(l)));
});
