// Test only: the Worker entry for `wrangler dev -c tests/e2e/board-table/wrangler.test.json` (the table browser suite,
// test_board_table.py). It re-exports the real Worker (src/worker/index.js) and its Party class unchanged; the only
// addition is the local Access key set (access-fetch.mjs, imported first). Never referenced from wrangler/*.json.
import { useKeys } from './access-fetch.mjs';
import { DurableObject } from 'cloudflare:workers';
import * as worker from '../../../src/worker/index.js';

export const Party = worker.Party;
// SPEC J1: the lookup-index class. Until the Worker exports it, a stand-in lets the server start so the suite fails
// test by test (as tests/workers/entry.mjs does) instead of the runtime refusing to start.
export const Codes =
  worker.Codes ||
  class Codes extends DurableObject {
    fetch() {
      return new Response('{"error":"missing_export"}', { status: 500 });
    }
  };
const inner = worker.default;

export default {
  ...inner,
  fetch(request, env, ctx) {
    useKeys(env);
    return inner.fetch(request, env, ctx);
  },
};
