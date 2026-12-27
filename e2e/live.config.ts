import { defineConfig } from '@playwright/test'
import local from './playwright.config'

// Opt in locally or through Extended playback. Quality always uses the local lab.
export default defineConfig({
  ...local,
  testMatch: '**/*.live.ts',
  outputDir: '../test-results/live',
  timeout: 240_000,
  expect: { timeout: 40_000 },
})
