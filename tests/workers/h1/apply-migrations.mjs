// Setup file of the `h1` Vitest project (vitest.config.mjs): applies the repository's D1 migrations (migrations/*.sql,
// read in Node by readD1Migrations and passed in as the TEST_MIGRATIONS binding) to the project's local D1 before any
// test runs. The H1 tests need workstream L's baseline (0001: users, parties, party_members, audit_log) and H's
// 0003_table.sql; without them every test in the project fails here with this message.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

const migrations = env.TEST_MIGRATIONS || [];
const names = migrations.map((m) => m.name);
const missing = [];
if (!names.some((n) => n.startsWith('0001_'))) missing.push("migrations/0001_*.sql (workstream L's baseline)");
if (!names.some((n) => n.startsWith('0003_'))) missing.push('migrations/0003_table.sql (SPEC H "Interfaces")');
if (missing.length) throw new Error(`h1 project: missing D1 migrations: ${missing.join('; ')}`);
await applyD1Migrations(env.DB, migrations);
