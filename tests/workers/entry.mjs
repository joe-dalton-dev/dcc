// Test entry for the Workers integration suite (SPEC F3, CI step 4). It re-exports the real Worker
// (src/worker/index.js) unchanged. If the Worker does not export a Durable Object class the spec names
// (`export { Party, Usage }`, SPEC F "Interfaces"), a stand-in answers every request with a clear 500, so the
// suite fails test by test with a message instead of the runtime refusing to start.
import * as worker from '../../src/worker/index.js';

function missing(name) {
  return class MissingClass {
    fetch() {
      const msg = `src/worker/index.js must export the Durable Object class ${name} (SPEC F "Interfaces")`;
      return new Response(JSON.stringify({ error: 'missing_export', detail: msg }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  };
}

export const MISSING = ['Party', 'Usage'].filter((n) => typeof worker[n] !== 'function');
export const Party = typeof worker.Party === 'function' ? worker.Party : missing('Party');
export const Codes = typeof worker.Codes === 'function' ? worker.Codes : missing('Codes');
export const Usage = typeof worker.Usage === 'function' ? worker.Usage : missing('Usage');
export default worker.default;
