import { defineConfig, devices } from '@playwright/test'

/** Where `npm run dev` in relay/ listens. */
const RELAY = 'http://127.0.0.1:8788'

/** Where the built site is served. `GOPS_E2E_PORT` moves it when another program has the port. */
const PORT = Number(process.env.GOPS_E2E_PORT || 4173)
const SITE = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL: SITE, trace: 'on-first-retry', serviceWorkers: 'block' },
  // Test the production build, exactly as deployed. The dev server re-optimizes dependencies on
  // its first load and reloads the page, which made the first tests on a cold CI runner flaky.
  webServer: [
    {
      command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
      url: SITE,
      reuseExistingServer: !process.env.CI,
      env: { VITE_RELAY_URL: RELAY },
    },
    // The online-room tests play through the real relay, run locally. It needs `npm ci` in relay/.
    { command: 'npm run dev', cwd: '../relay', url: RELAY, reuseExistingServer: !process.env.CI, env: { WRANGLER_SEND_METRICS: 'false' } },
  ],
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['iPhone 13'], browserName: 'chromium' } },
    // WebKit, Safari's engine.
    { name: 'mobile', use: { ...devices['iPhone 13'] } },
  ],
})
