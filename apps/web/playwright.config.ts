import { defineConfig } from '@playwright/test';

/**
 * Browser end-to-end tests. Needs the stack running with freshly seeded data:
 *   pnpm db:seed --reset && pnpm dev:api & pnpm dev:worker & pnpm dev:web
 * then: pnpm --filter @otr/web e2e
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
