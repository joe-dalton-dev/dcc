// Setup for the `idle-table` and `idle-staging` Vitest projects (SPEC H6-AC2): applies migrations/ (read in Node by
// readD1Migrations in vitest.config.mjs and passed in as the TEST_MIGRATIONS binding) to the local D1 binding `DB`,
// so the table app's accounts and parties tables exist. Until migrations/ exists the list is empty and the table
// tests fail on their own. applyD1Migrations records what it applied, so running this before every file is safe.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS || []);
