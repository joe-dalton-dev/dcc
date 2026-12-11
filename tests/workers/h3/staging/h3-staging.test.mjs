// SPEC H3 on the staging site (SITE=staging, APP=table): the shared L-Routes suite in ../routes.mjs, whose header lists the
// test writer's readings R1-R7. Run: npx vitest run --project h3-staging (after node build.mjs)
import { librarySuite } from '../routes.mjs';

librarySuite('staging');
