import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check } from 'prettier'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareRelease, releaseNotes } from './prepare-release'

const previous = '# Changelog\n\n## 0.1.3\n\n### Changes\n\n- Earlier wording.\n'

it('extracts exactly the first section and rejects missing, stale, partial or empty notes', () => {
  const text = '# Changelog\n\n## 0.1.4\n\n### Fixes\n\n- Playback\n\n## 0.1.3\n\nOld\n'
  expect(releaseNotes(text.replaceAll('\n', '\r\n'), '0.1.4')).toBe('### Fixes\n\n- Playback')
  expect(() => releaseNotes(text, '0.1.3')).toThrow()
  expect(() => releaseNotes(text, '0.1')).toThrow()
  expect(() => releaseNotes('', '0.1.4')).toThrow()
  expect(() => releaseNotes('# Changelog\n\n## 0.1.4\n\n## 0.1.3\n\nOld', '0.1.4')).toThrow()
})

let directory: string
afterEach(() => {
  vi.unstubAllEnvs()
  if (directory) rmSync(directory, { recursive: true, force: true })
})

function fixture(version = '0.1.3') {
  directory = mkdtempSync(join(tmpdir(), 'samecouch-notes-'))
  const file = (name: string) => join(directory, name)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
      {
        cwd: directory,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: file('unused'),
        },
        encoding: 'utf8',
      },
    ).trim()
  git('init', '--quiet', '--template=', '--initial-branch=main')
  const commit = (title: string) => git('commit', '--quiet', '--allow-empty', '-m', title)
  commit('Initial version')
  copyFileSync(new URL('../cliff.toml', import.meta.url), file('cliff.toml'))
  mkdirSync(file('apps/extension'), { recursive: true })
  const manifests = ['package.json', 'apps/extension/package.json'].map(file)
  for (const path of manifests) writeFileSync(path, JSON.stringify({ version, private: true }))
  return { git, commit, manifests, log: file('CHANGELOG.md') }
}

it('prepends grouped titles since the last version tag with safe, clickable commit references', async () => {
  const { git, commit, manifests, log } = fixture()
  vi.stubEnv('GITHUB_REPOSITORY', 'team/Example.App')
  git('tag', 'v0.1.3')
  writeFileSync(log, previous)
  commit('Remember earlier players\n\nPrivate body')
  git('tag', 'store-submission-0.1.3')
  commit('chore(release): v0.1.3 (#89)')
  commit('feat(panel): restore a session (#90)')
  commit('fix: avoid **repeated** clicks (#91)')
  const sha = git('rev-parse', 'HEAD')
  commit('docs: avoid @all ![picture](bad) <img>')
  expect(await prepareRelease('patch', directory)).toBe('0.1.4')
  for (const path of manifests)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: '0.1.4', private: true })
  const text = readFileSync(log, 'utf8')
  expect(text.startsWith('# Changelog\n\n## 0.1.4\n')).toBe(true)
  expect(text.endsWith(previous.slice('# Changelog\n\n'.length))).toBe(true)
  const notes = releaseNotes(text, '0.1.4')
  expect(notes).toContain('### Features\n\n- Restore a session (#90)')
  expect(notes).toContain('### Fixes\n\n- Avoid **repeated** clicks (#91)')
  expect(notes).toContain(
    '[' + sha.slice(0, 8) + '](https://github.com/team/Example.App/commit/' + sha + ')',
  )
  expect(notes).toContain('### Changes\n\n- Remember earlier players')
  expect(notes).not.toMatch(/Private body|Initial version|#89|@all|!\[picture\]|<img>/)
  expect(await check(text, { parser: 'markdown' })).toBe(true)
  await expect(prepareRelease('patch', directory)).rejects.toThrow(/current release tag/)
})

it.each([
  ['minor', '0.2.0'],
  ['major', '1.0.0'],
])('supports the initial %s release without a version tag', async (bump, version) => {
  const { log } = fixture()
  vi.stubEnv('GITHUB_REPOSITORY', undefined)
  expect(await prepareRelease(bump, directory)).toBe(version)
  expect(releaseNotes(readFileSync(log, 'utf8'), version)).toContain(
    'https://github.com/yicheny0580/SameCouch/commit/',
  )
})

it('rejects an empty release or existing target tag before writing', async () => {
  const { git, commit, log, manifests } = fixture()
  git('tag', 'v0.1.3')
  commit('chore(release): v0.1.3')
  await expect(prepareRelease('patch', directory)).rejects.toThrow(/No unreleased changes/)
  git('tag', 'v0.1.4')
  await expect(prepareRelease('patch', directory)).rejects.toThrow(/already exists/)
  expect(existsSync(log)).toBe(false)
  for (const path of manifests) expect(JSON.parse(readFileSync(path, 'utf8')).version).toBe('0.1.3')
})

it('rejects arbitrary input, version overflow and mismatched packages', async () => {
  const { manifests } = fixture('0.1.65535')
  await expect(prepareRelease('--tag', directory)).rejects.toThrow(/Usage/)
  await expect(prepareRelease('patch', directory)).rejects.toThrow(/Chrome/)
  vi.stubEnv('GITHUB_REPOSITORY', 'owner/repo) [bad](link')
  await expect(prepareRelease('minor', directory)).rejects.toThrow(/repository/)
  writeFileSync(manifests[0]!, '{"version":"1.0.0"}')
  await expect(prepareRelease('patch', directory)).rejects.toThrow(/must match/)
})
