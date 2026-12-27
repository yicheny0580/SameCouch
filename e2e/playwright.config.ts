import { defineConfig } from '@playwright/test'
import { baseURL, root } from './chromium'

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  outputDir: '../test-results',
  reporter: 'list',
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  forbidOnly: !!process.env.CI,
  use: {
    baseURL,
    channel: 'chromium',
    actionTimeout: 20_000,
    trace: 'off',
  },
  webServer: {
    cwd: root,
    command: 'pnpm dev:services',
    url: baseURL + '/basic',
    timeout: 120_000,
    reuseExistingServer: !process.env.CI,
  },
})
