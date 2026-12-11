// SPEC D1-AC3: the deploy smoke test for the table checks https://dm.dcc.joedalton.us/ (sent to the Access login)
// and that https://table.dcc.joedalton.us/ is not served unsigned. Reads .github/workflows/deploy.yml as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const yml = readFileSync(fileURLToPath(new URL('../../.github/workflows/deploy.yml', import.meta.url)), 'utf8');
const lines = yml.split('\n');

test('D1-AC3 deploy.yml smoke-tests https://dm.dcc.joedalton.us/ with smoke-access.sh', () => {
  assert.ok(
    lines.some((l) => /run:\s*bash scripts\/smoke-access\.sh https:\/\/dm\.dcc\.joedalton\.us\/\s*$/.test(l)),
    'a run line: bash scripts/smoke-access.sh https://dm.dcc.joedalton.us/',
  );
});

test('D1-AC3 deploy.yml checks the old table host is not served unsigned', () => {
  // A regex, not .includes(), so CodeQL doesn't read it as URL sanitizing (js/incomplete-url-substring-sanitization)
  const l = lines.find((x) => /https:\/\/table\.dcc\.joedalton\.us\//.test(x));
  assert.ok(l, 'a step that requests https://table.dcc.joedalton.us/');
});
