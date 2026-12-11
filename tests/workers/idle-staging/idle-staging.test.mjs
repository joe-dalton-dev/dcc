// SPEC H6-AC2 on staging: the shared suite in tests/workers/idle-table/table-idle.mjs, run with this project's config
// (tests/workers/idle-staging/wrangler.test.json: SITE=staging, APP=table, IDLE_MS one hour, a local D1).
// Run: node build.mjs && npx vitest run --project idle-staging
import { tableIdleSuite } from '../idle-table/table-idle.mjs';

tableIdleSuite('staging');
