import { defineConfig } from '@playwright/test'
import local from './playwright.config'

// Explicit opt-in only. No live pages in the normal suite or the CI workflow.
export default defineConfig({
  ...local,
  testMatch: '**/*.live.ts',
  outputDir: '../test-results/live',
  timeout: 240_000,
  expect: { timeout: 40_000 },
})
