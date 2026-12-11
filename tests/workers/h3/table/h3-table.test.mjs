// SPEC H3 on the table site (SITE=table, APP=table): the shared L-Routes suite in ../routes.mjs, whose header lists the
// test writer's readings R1-R7. Run: npx vitest run --project h3-table (after node build.mjs)
import { librarySuite } from '../routes.mjs';

librarySuite('table');
