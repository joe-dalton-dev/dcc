// Vitest in the Workers runtime (SPEC F3, "F coverage and tests"): CI step 4 `4 Integration (Workers)`.
// Runs only tests/workers/**; the unit tests stay on node:test. Needs `node build.mjs` first (the assets binding
// serves dist/site and the Worker imports dist/lib/dcc-rules.mjs). No network.
//
// One project per site configuration, each the real Worker (tests/workers/entry.mjs) with its own bindings, so
// src/worker/index.js is exercised in the runtime on every path SPEC E and F1-AC8 name:
// - demo:    SITE=demo, APP=demo, the party Durable Objects (tests/workers/*.test.mjs, the F3 suite).
// - table:   SITE=table, APP=holding, behind Access, no Durable Objects (tests/workers/table/**).
// - staging: SITE=staging, APP=demo, behind Access, with the party Durable Objects (tests/workers/staging/**).
// - usage:   SITE=demo, APP=demo, low USAGE_LIMITS (F4-AC9, AC10: counting, flushes, busy) (tests/workers/usage/**).
// - budgets: SITE=demo, APP=demo, far-away USAGE_LIMITS (review-F4 decisions 2 and 4: per-party, per-socket and
//            site-wide budgets; the HMAC creation and lockout keys) (tests/workers/budgets/**).
// - meter:   SITE=demo, APP=demo, low rowsWritten only (review-F4 decisions 3 and 8: what Usage counts; the busy
//            flag on a daily-limit error and across a Party's eviction) (tests/workers/meter/**).
// The Access key set is served by a stub of the runtime's fetch inside the tests (tests/workers/access.mjs).
import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

const project = (name, configPath, include) => ({
  plugins: [cloudflareTest({ wrangler: { configPath } })],
  test: { name, include, testTimeout: 30000, hookTimeout: 30000 },
});

export default defineConfig({
  test: {
    projects: [
      project('demo', './tests/workers/wrangler.test.json', ['tests/workers/*.test.mjs']),
      project('table', './tests/workers/table/wrangler.test.json', ['tests/workers/table/**/*.test.mjs']),
      project('staging', './tests/workers/staging/wrangler.test.json', ['tests/workers/staging/**/*.test.mjs']),
      project('usage', './tests/workers/usage/wrangler.test.json', ['tests/workers/usage/**/*.test.mjs']),
      project('budgets', './tests/workers/budgets/wrangler.test.json', ['tests/workers/budgets/**/*.test.mjs']),
      project('meter', './tests/workers/meter/wrangler.test.json', ['tests/workers/meter/**/*.test.mjs']),
    ],
    coverage: {
      provider: 'istanbul',
      include: ['src/worker/**/*.js'],
      reporter: ['text', 'lcov', 'json-summary'],
      reportsDirectory: 'coverage/workers',
      thresholds: {
        // SPEC "F coverage and tests": object.js and usage.js 90%, index.js 95% (also gated by scripts/coverage.mjs
        // in Node). usage.js joins in F4 (lead decisions for F4), tested by tests/workers/usage/**.
        'src/worker/party/object.js': { lines: 90, branches: 90, functions: 90, statements: 90 },
        'src/worker/index.js': { lines: 95, branches: 95, functions: 95, statements: 95 },
        'src/worker/usage.js': { lines: 90, branches: 90, functions: 90, statements: 90 },
      },
    },
  },
});
