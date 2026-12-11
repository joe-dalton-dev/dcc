// SPEC H6-AC2 on table: the shared suite in tests/workers/idle-table/table-idle.mjs, run with this project's config
// (tests/workers/idle-table/wrangler.test.json: SITE=table, APP=table, IDLE_MS one hour, a local D1).
// Run: node build.mjs && npx vitest run --project idle-table
import { tableIdleSuite } from './table-idle.mjs';

tableIdleSuite('table');
