// integrator, wave 2. SPEC H3 and H7-AC3 under Node: src/worker/schema.js parseLibraryPutBody, the library's PUT
// envelope { version, value } (zod strict; `value` itself is the store's DCCLibrary validator's), as text of at most
// 16 KiB, with a "__proto__", "constructor" or "prototype" key at any depth refusing the whole text.
// Run: node --test tests/unit/h3-schema-library.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, need } from '../support/worker-fixtures.mjs';
import { workerModule } from '../support/f3-readings.mjs';

const schemaMod = await load(workerModule('schema.js'), import.meta.url);
const parse = (text) => need(schemaMod, 'parseLibraryPutBody', 'src/worker/schema.js')(text);

test('H3 (integrator) a PUT body { version, value } is accepted and returned as parsed', () => {
  const out = parse(JSON.stringify({ version: 2, value: { name: 'A test entry', n: [1, 2] } }));
  assert.deepEqual(out, { ok: true, value: { version: 2, value: { name: 'A test entry', n: [1, 2] } } });
});
test('H3 H7-AC3 (integrator) the envelope is strict: unknown keys, a bad version, not an object are invalid', () => {
  for (const [body, what] of [
    [{ version: 1, value: {}, extra: 1 }, 'unknown key'],
    [{ value: {} }, 'no version'],
    [{ version: 0, value: {} }, 'version 0'],
    [{ version: 1.5, value: {} }, 'version not whole'],
    [{ version: '1', value: {} }, 'version a string'],
    [[1, {}], 'an array'],
    [null, 'null'],
  ]) {
    assert.deepEqual(parse(JSON.stringify(body)), { ok: false, code: 'invalid' }, what);
  }
});
test('H3 H7-AC3 (integrator) not JSON, not text, or a __proto__ key at any depth is invalid', () => {
  assert.deepEqual(parse('{"version":1,'), { ok: false, code: 'invalid' });
  assert.deepEqual(parse(undefined), { ok: false, code: 'invalid' });
  assert.deepEqual(parse('{"version":1,"value":{"a":{"__proto__":{"x":1}}}}'), { ok: false, code: 'invalid' });
});
test('H3 (integrator) a body over 16 KiB is too_big, counted in UTF-8 bytes', () => {
  const pad = (n, ch) => JSON.stringify({ version: 1, value: { s: ch.repeat(n) } });
  const base = pad(0, 'a').length;
  assert.equal(parse(pad(16 * 1024 - base, 'a')).ok, true);
  assert.deepEqual(parse(pad(16 * 1024 - base + 1, 'a')), { ok: false, code: 'too_big' });
  assert.deepEqual(parse(pad(9000, 'é')), { ok: false, code: 'too_big' });
});
