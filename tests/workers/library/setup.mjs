// Setup for the `library` Vitest project: applies migrations/ (read in Node by readD1Migrations in
// vitest.config.mjs and passed in as the TEST_MIGRATIONS binding) to the local D1 binding `DB`, in file order.
// applyD1Migrations records what it applied in d1_migrations, so running this before every test file is safe.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS || []);
