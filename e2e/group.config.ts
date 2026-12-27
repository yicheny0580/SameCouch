import { defineConfig } from '@playwright/test'
import local from './playwright.config'

// A full-sized room runs eight separate browser processes. Keep it opt-in for
// workstations with the headroom to present all eight videos at once.
export default defineConfig({
  ...local,
  testMatch: '**/*.group.ts',
  outputDir: '../test-results/group',
  timeout: 240_000,
  expect: { timeout: 30_000 },
})
