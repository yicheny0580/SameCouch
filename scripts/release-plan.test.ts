import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { releaseVersion } from './release-plan'

it('releases only a version increase or an explicit matching retry', () => {
  expect(releaseVersion('0.1.3')).toBe('')
  expect(releaseVersion('0.1.3', '0.1.3')).toBe('')
  expect(releaseVersion('0.1.3', '0.1.2')).toBe('0.1.3')
  expect(releaseVersion('0.10.0', '0.9.9')).toBe('0.10.0')
  expect(releaseVersion('1.0.0', '0.99.0')).toBe('1.0.0')
  expect(releaseVersion('0.1.3', undefined, '0.1.3')).toBe('0.1.3')
  expect(() => releaseVersion('0.1.3', '0.1.4')).toThrow(/increase/)
  expect(() => releaseVersion('0.1.3', undefined, '0.1.2')).toThrow(/current/)
  expect(() => releaseVersion('0.1.3', undefined, 'v0.1.3')).toThrow(/current/)
})

it('runs the required check in bare Node with no workspace dependencies', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'samecouch-release-gate-'))
  try {
    mkdirSync(join(cwd, 'scripts'))
    for (const name of ['bundle.ts', 'prepare-release.ts', 'release-plan.ts'])
      copyFileSync(new URL(name, import.meta.url), join(cwd, 'scripts', name))
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ type: 'module', version: '1.2.3' }))
    writeFileSync(join(cwd, 'CHANGELOG.md'), '# Changelog\n\n## 1.2.3\n\n- Playback fix\n')
    const output = join(cwd, 'output')
    const run = (version: string) =>
      execFileSync(process.execPath, ['scripts/release-plan.ts'], {
        cwd,
        stdio: 'pipe',
        env: { GITHUB_OUTPUT: output, REQUESTED_VERSION: version },
      })
    run('')
    run('1.2.3')
    expect(readFileSync(output, 'utf8')).toBe('version=\nversion=1.2.3\n')
    expect(() => run('1.2.4')).toThrow(/current workspace version/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
