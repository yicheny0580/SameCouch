import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { nextVersion, releaseNotes } from './prepare-release.ts'

const revision = /^[a-f0-9]{40}$/
const manifests = ['apps/extension/package.json', 'package.json']

// A path filter on package.json alone could skip tests for dependencies or scripts.
// Compare Git objects so unstaged files and platform-specific newlines cannot affect the result.
export function isReleaseCommit(base: string, head: string, version: string, cwd = process.cwd()) {
  if (!revision.test(base) || !revision.test(head)) return false
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (git('show', '-s', '--format=%P', head).trim() !== base) return false
  const names = git('diff', '--no-renames', '--name-only', '-z', base, head, '--')
  if (names !== ['CHANGELOG.md', ...manifests, ''].join('\0')) return false
  if (git('diff', '--summary', base, head, '--')) return false
  const read = (sha: string, path: string) => git('show', sha + ':' + path)
  let current: string | undefined
  for (const path of manifests) {
    const before = JSON.parse(read(base, path)) as { version: string }
    if (typeof before.version !== 'string') return false
    current ??= before.version
    if (current !== before.version) return false
    if (read(head, path) !== JSON.stringify({ ...before, version }, null, 2) + '\n') return false
  }
  if (
    !current ||
    !['patch', 'minor', 'major'].some((bump) => nextVersion(current, bump) === version)
  )
    return false
  const history = read(base, 'CHANGELOG.md')
  const log = read(head, 'CHANGELOG.md')
  if (
    !history.startsWith('# Changelog\n\n## ' + current + '\n') ||
    !log.endsWith('\n\n' + history.slice('# Changelog\n\n'.length))
  )
    return false
  releaseNotes(log, version)
  return true
}

export function verifiedRelease(
  base: string,
  head: string,
  branch: string,
  passed: (sha: string) => boolean,
  cwd = process.cwd(),
) {
  const version = /^release\/v(\d+\.\d+\.\d+)$/.exec(branch)?.[1]
  try {
    return !!version && isReleaseCommit(base, head, version, cwd) && passed(base)
  } catch {
    // Missing history, invalid notes, or an unavailable Actions API all require the full suite.
    return false
  }
}

if (import.meta.main) {
  const { GITHUB_OUTPUT, GITHUB_REPOSITORY, BASE_SHA, HEAD_SHA, GITHUB_HEAD_REF } = process.env
  if (!GITHUB_OUTPUT || !GITHUB_REPOSITORY) throw new Error('Expected a GitHub Actions run.')
  const metadata = verifiedRelease(BASE_SHA ?? '', HEAD_SHA ?? '', GITHUB_HEAD_REF ?? '', (sha) => {
    const path =
      'repos/' +
      GITHUB_REPOSITORY +
      '/actions/workflows/quality.yml/runs?event=push&branch=main&head_sha=' +
      sha +
      '&per_page=1'
    const result = execFileSync(
      'gh',
      [
        'api',
        path,
        '--jq',
        '.workflow_runs[0] | [.head_sha, .event, .head_branch, .conclusion] | join(" ")',
      ],
      { encoding: 'utf8', timeout: 10000 },
    )
    return result.trim() === sha + ' push main success'
  })
  console.log(
    metadata
      ? 'Verified version-only PR. Full browser checks still run on main.'
      : 'Full browser checks required.',
  )
  appendFileSync(GITHUB_OUTPUT, 'metadata=' + metadata + '\n')
}
