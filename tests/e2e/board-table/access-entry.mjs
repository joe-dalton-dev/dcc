// Test only: the Worker entry for `wrangler dev -c tests/e2e/board-table/wrangler.test.json` (the table browser suite,
// test_board_table.py). It re-exports the real Worker (src/worker/index.js) and its Party class unchanged; the only
// addition is the local Access key set (access-fetch.mjs, imported first). Never referenced from wrangler/*.json.
import { useKeys } from './access-fetch.mjs';
import * as worker from '../../../src/worker/index.js';

export const Party = worker.Party;
const inner = worker.default;

export default {
  ...inner,
  fetch(request, env, ctx) {
    useKeys(env);
    return inner.fetch(request, env, ctx);
  },
};
