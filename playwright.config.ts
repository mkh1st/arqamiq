import { defineConfig } from '@playwright/test';

const PORT = 3101;

// Real browser, real production build, real (throw-away) database. Uses the installed Chrome (no browser download).
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // Password hashing (scrypt) is deliberately slow and six workers share one CPU, so a journey with several sign-ups/logins
  // can take longer than the 30 s default. No retries: a real flake must stay visible.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, channel: 'chrome', trace: 'retain-on-failure' },
  projects: [
    { name: 'mobile-360', use: { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true } },
    { name: 'mobile-375', use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    // fresh migrated DB -> production build -> start. The DB is a local file recreated every run.
    command: `npx tsx scripts/e2e-db.ts && npm run build && npm run start -- -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 300_000,
    env: {
      TURSO_DATABASE_URL: 'file:./e2e-auth.db',
      BETTER_AUTH_SECRET: 'e2e-only-secret-e2e-only-secret-0123456789',
      BETTER_AUTH_URL: `http://localhost:${PORT}`,
    },
  },
});
