import { defineConfig } from '@playwright/test';

/**
 * E2E tests run against the production build served by `vite preview`
 * (app shell), plus the Vite dev server on :5199 for module-level specs
 * (WP4 render/pack worker) that import source modules directly.
 * Browsers are provisioned later (npx playwright install); until then the
 * placeholder spec exists and typechecks but cannot execute.
 */
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'on-first-retry',
  },
  webServer: [
    {
      command: 'npm run preview',
      url: 'http://localhost:4173',
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'npm run dev -- --port 5199 --strictPort',
      url: 'http://localhost:5199',
      reuseExistingServer: !process.env.CI,
    },
  ],
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});