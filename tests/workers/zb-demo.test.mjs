// SPEC ZB3-AC2 on the demo app (Workers runtime, `demo` project): the server's default name for a new game is
// "New game" (was "New party"). Reading ZD1: the spec names "the server's default name for a new game (no name
// typed)"; the demo's party server makes games with that same default, so it is pinned here too (the table half is
// tests/workers/h2/zb-table.test.mjs). Written from docs/SPEC.md "Workstream ZB" (commit ccc5501); nothing here reads
// the ZB build. Run: node build.mjs && npx vitest run --project demo tests/workers/zb-demo.test.mjs
import { describe, expect, test } from 'vitest';
import { closeAll, connect, createParty } from './helpers.mjs';

describe('ZB3-AC2 the demo default name', () => {
  test('ZB3-AC2 ZD1 a new demo game is called "New game"', async () => {
    const p = await createParty();
    const g = await connect(p.partyId, p.gm);
    expect(g.snap.party.name).toBe('New game');
    closeAll(g.c);
  });
});
