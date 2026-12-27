import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: ['{packages,apps,scripts}/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.wrangler/**'],
    restoreMocks: true,
    maxWorkers: 2,
    testTimeout: 15000,
    hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      thresholds: {
        lines: 70,
        statements: 65,
        functions: 60,
        branches: 60,
        'packages/sync-core/src/**/*.ts': {
          lines: 93,
          statements: 90,
          branches: 85,
          functions: 95,
        },
        'packages/protocol/src/**/*.ts': { lines: 92, statements: 88, branches: 80, functions: 90 },
        'apps/extension/src/content/**/*.ts': {
          lines: 86,
          statements: 80,
          branches: 75,
          functions: 85,
        },
        'apps/extension/src/offscreen/{selection,transport}.ts': {
          lines: 90,
          statements: 86,
          branches: 80,
          functions: 85,
        },
      },
      include: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.*', '**/*.d.ts', '**/types.ts'],
    },
  },
})
