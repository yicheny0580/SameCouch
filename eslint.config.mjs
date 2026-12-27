import js from '@eslint/js'
import hooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import ts from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

const typed = ['**/*.{ts,tsx}']
export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/.wrangler/**',
    '**/.media/**',
    'coverage/**',
    'reports/**',
    'artifacts/**',
    '**/playwright-report/**',
    '**/test-results/**',
  ]),
  {
    files: ['**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: typed,
    extends: [js.configs.recommended, ts.configs.recommended],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/apps/**/src/*', '**/packages/*/src/*'],
              message: 'Import public workspace exports.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.tsx'],
    plugins: { 'react-hooks': hooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
  },
  {
    files: ['packages/sync-core/src/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'chrome',
        'navigator',
        'localStorage',
        'sessionStorage',
        'WebSocket',
        'performance',
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@samecouch/*', '@samecouch/*/*', '**/apps/**', 'node:*', 'react*'],
              allowTypeImports: true,
              message: 'The sync engine accepts data and injected drivers only.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/extension/src/content/**/*.ts'],
    rules: { 'no-restricted-globals': ['error', 'WebSocket', 'localStorage', 'sessionStorage'] },
  },
  {
    files: ['apps/worker/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?:@samecouch/(?!protocol/wire$)|.*(?:^|/)(?:apps|packages)/)',
              message: 'The relay handles wire envelopes only.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.ts'],
    rules: {
      'no-restricted-globals': ['error', 'WebSocket', 'localStorage', 'sessionStorage', 'fetch'],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@samecouch/*', '@samecouch/*/*', '**/extension/**', '**/packages/**'],
              message: 'Keep the invitation page static and independent of room code.',
            },
          ],
        },
      ],
    },
  },
)
