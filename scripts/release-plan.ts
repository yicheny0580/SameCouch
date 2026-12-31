import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { zipName } from './bundle.ts'
import { releaseNotes } from './prepare-release.ts'
import workspace from '../package.json' with { type: 'json' }

export function releaseVersion(current: string, previous?: string, requested?: string) {
  zipName(current, 'store')
  if (requested && requested !== current)
    throw new Error('Only the current workspace version can be released.')
  if (previous && previous !== current) {
    zipName(previous, 'store')
    const old = previous.split('.').map(Number)
    const delta = current
      .split('.')
      .map((part, i) => Number(part) - old[i]!)
      .find((n) => n !== 0)
    if (!delta || delta < 0) throw new Error('Versions must increase on main.')
    return current
  }
  return requested ?? ''
}

if (import.meta.main) {
  const base = process.env.BASE_SHA
  let previous: string | undefined
  if (base && !/^0{40}$/.test(base)) {
    if (!/^[0-9a-f]{40}$/.test(base)) throw new Error('Invalid comparison commit.')
    previous = (
      JSON.parse(execFileSync('git', ['show', base + ':package.json'], { encoding: 'utf8' })) as {
        version: string
      }
    ).version
  }
  const version = releaseVersion(workspace.version, previous, process.env.REQUESTED_VERSION)
  if (version) {
    releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), version)
    console.log('Verified changelog entry and release version ' + version)
  } else if (
    process.env.GITHUB_EVENT_NAME === 'push' &&
    existsSync('CHANGELOG.md') &&
    !execFileSync('git', ['tag', '--merged', 'HEAD', '--list', 'v' + workspace.version], {
      encoding: 'utf8',
    }).trim()
  ) {
    console.warn(
      '::warning::Current version has no release tag on main. See docs/release.md for recovery.',
    )
  }
  const output = process.env.GITHUB_OUTPUT
  if (output) appendFileSync(output, 'version=' + version + '\n')
}
