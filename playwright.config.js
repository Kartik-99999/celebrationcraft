// Playwright config — MOCKED provider tests (no network backend, no keys).
// Every /api/* response is fulfilled by route mocks inside each spec.
const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.js',
  timeout: 45000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:1987',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node e2e/server.js',
    port: 1987,
    reuseExistingServer: !process.env.CI,
    env: { E2E_PORT: '1987' },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
