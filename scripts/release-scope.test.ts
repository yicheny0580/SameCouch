import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { isReleaseCommit, verifiedRelease } from './release-scope'

const header = '# Changelog\n\n'
const history = '## 1.2.3\n\n- A prior release\n'
const log = header + '## 1.2.4\n\n- A new release\n\n' + history
const manifest = (version: string) => JSON.stringify({ version, private: true }, null, 2) + '\n'
let cwd: string
let base: string
const file = (path: string, data: string) => writeFileSync(join(cwd, path), data)
function git(...args: string[]) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    },
  ).trim()
}
function commit() {
  git('add', '.')
  git('commit', '-qm', 'release')
  return git('rev-parse', 'HEAD')
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'samecouch-scope-'))
  git('init', '-q', '--template=', '--initial-branch=main')
  mkdirSync(join(cwd, 'apps/extension'), { recursive: true })
  for (const path of ['package.json', 'apps/extension/package.json']) file(path, manifest('1.2.3'))
  file('CHANGELOG.md', header + history)
  base = commit()
  for (const path of ['package.json', 'apps/extension/package.json']) file(path, manifest('1.2.4'))
  file('CHANGELOG.md', log)
})
afterEach(() => rmSync(cwd, { recursive: true, force: true }))

it('recognizes only the exact one-commit version and changelog change from a verified base', () => {
  const head = commit()
  expect(isReleaseCommit(base, head, '1.2.4', cwd)).toBe(true)
  expect(isReleaseCommit(base, head, '1.2.5', cwd)).toBe(false)
  expect(verifiedRelease(base, head, 'release/v1.2.4', () => true, cwd)).toBe(true)
  expect(verifiedRelease(base, head, 'release/v1.2.4', () => false, cwd)).toBe(false)
  expect(
    verifiedRelease(
      base,
      head,
      'release/v1.2.4',
      () => {
        throw new Error('unavailable')
      },
      cwd,
    ),
  ).toBe(false)
  expect(verifiedRelease(base, head, 'other', () => true, cwd)).toBe(false)
  expect(verifiedRelease('HEAD', head, 'release/v1.2.4', () => true, cwd)).toBe(false)
  file('CHANGELOG.md', log.replace('A new', 'Another'))
  expect(isReleaseCommit(base, commit(), '1.2.4', cwd)).toBe(false)
})

it.each([
  ['another file', () => file('extra.ts', '')],
  ['a mode change', () => chmodSync(join(cwd, 'package.json'), 0o755)],
  [
    'a script change',
    () => file('package.json', JSON.stringify({ version: '1.2.4', scripts: { test: 'true' } })),
  ],
  [
    'a second version key',
    () => file('package.json', '{"version":"1.2.4","private":true,"version":"1.2.4"}'),
  ],
  ['a mismatched extension', () => file('apps/extension/package.json', manifest('1.2.5'))],
  ['an altered history', () => file('CHANGELOG.md', log.replace('A prior', 'A changed'))],
  ['an empty release', () => file('CHANGELOG.md', header + '## 1.2.4\n\n' + history)],
  ['missing notes', () => file('CHANGELOG.md', header + history)],
] as const)('uses full tests for %s', (_name, alter) => {
  alter()
  expect(verifiedRelease(base, commit(), 'release/v1.2.4', () => true, cwd)).toBe(false)
})
