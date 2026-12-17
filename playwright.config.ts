import { defineConfig } from '@playwright/test';

const PORT = 3101;
const launchSpec = '**/launch-journey.spec.ts';
const mobile360 = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true };

// Real browser, real production build, real (throw-away) database. Uses the installed Chrome (no browser download).
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // Password hashing (scrypt), Web Worker image compression, and one local SQLite file contend under 6+ workers on
  // one CPU; capping workers to 4 keeps contention bounded without retries (no retries: a real flake must stay visible).
  workers: 4,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, channel: 'chrome', trace: 'retain-on-failure' },
  projects: [
    { name: 'mobile-360', testIgnore: launchSpec, use: mobile360 },
    { name: 'mobile-375', testIgnore: launchSpec, use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
    { name: 'desktop', testIgnore: launchSpec, use: { viewport: { width: 1280, height: 800 } } },
    // A throttled LCP measurement needs an otherwise idle browser host.
    { name: 'mobile-360-launch', testMatch: launchSpec, dependencies: ['mobile-360', 'mobile-375', 'desktop'], use: mobile360 },
  ],
  webServer: {
    // fresh migrated DB -> production build -> start. The DB is a local file recreated every run.
    command: `npx tsx scripts/e2e-db.ts && npm run build${process.env.E2E_WEBPACK === '1' ? ' -- --webpack' : ''} && node --import ./e2e/r2-head-fixture.mjs node_modules/next/dist/bin/next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: {
      TURSO_DATABASE_URL: 'file:./e2e-auth.db',
      BETTER_AUTH_SECRET: 'e2e-only-secret-e2e-only-secret-0123456789',
      BETTER_AUTH_URL: `http://localhost:${PORT}`,
      GOOGLE_CLIENT_ID: 'e2e-google-client-id',
      GOOGLE_CLIENT_SECRET: 'e2e-google-client-secret',
      ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
      R2_ACCOUNT_ID: 'e2e-only-account',
      R2_ACCESS_KEY_ID: 'e2e-only-access-key',
      R2_SECRET_ACCESS_KEY: 'e2e-only-secret-key-0123456789',
      R2_BUCKET: 'arqamiq-e2e',
    },
  },
});
