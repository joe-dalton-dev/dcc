// Test entry for the `library` Vitest project (SPEC "Workstream L", L1-AC10 and L1-AC11). The library store is a
// module the tests import directly (src/library/store.js); the Routes that use it are the lead's (L-Routes), so this
// Worker only exists to host the local D1 binding `DB` and answers every request with 404.
export default {
  fetch() {
    return new Response('not found', { status: 404 });
  },
};
