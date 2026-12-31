import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const header = '# Changelog'

// Read only the newest entry. A release must never reuse notes from an older section.
export function releaseNotes(changelog: string, version: string): string {
  const [title, first = ''] = changelog.replaceAll('\r\n', '\n').split(/^## /m, 2)
  const [number, ...lines] = first.split('\n')
  const notes = lines.join('\n').trim()
  if (title?.trimEnd() !== header || number !== version || !notes)
    throw new Error('Expected nonempty first changelog section for ' + version)
  return notes
}

export function nextVersion(current: string, bump: string) {
  const index = ['major', 'minor', 'patch'].indexOf(bump)
  if (index < 0) throw new Error('Usage: pnpm release:prepare [patch|minor|major]')
  const parts = current.split('.').map(Number)
  if (
    parts.length !== 3 ||
    parts.join('.') !== current ||
    !parts.some(Boolean) ||
    parts.some((value) => !Number.isInteger(value) || value < 0 || value > 65535) ||
    parts[index] === 65535
  )
    throw new Error('Expected a three-part version within Chrome version limits.')
  return parts.map((value, i) => (i < index ? value : i === index ? value + 1 : 0)).join('.')
}

export async function prepareRelease(
  bump: string,
  cwd = process.cwd(),
  repository = process.env.GITHUB_REPOSITORY ?? 'yicheny0580/SameCouch',
) {
  const manifests = ['package.json', 'apps/extension/package.json'].map((file) => {
    const path = resolve(cwd, file)
    const data = JSON.parse(readFileSync(path, 'utf8')) as { version: string }
    return { path, data }
  })
  const current = manifests[0]!.data.version
  if (typeof current !== 'string' || current !== manifests[1]!.data.version)
    throw new Error('Workspace and extension versions must match.')
  const version = nextVersion(current, bump)
  const file = resolve(cwd, 'CHANGELOG.md')
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  if (git('rev-parse', '--is-shallow-repository') !== 'false')
    throw new Error('Fetch full history and tags before preparing a release.')
  if (git('tag', '--list', 'v' + version)) throw new Error('Release tag already exists.')
  if (previous) {
    releaseNotes(previous, current)
    if (!git('tag', '--merged', 'HEAD', '--list', 'v' + current))
      throw new Error('Wait for the current release tag before preparing another version.')
  }

  if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(repository))
    throw new Error('Invalid GitHub repository name.')
  const { runGitCliff } = await import('git-cliff')
  const { stdout } = await runGitCliff(
    { config: 'cliff.toml', unreleased: true, noExec: true },
    { cwd, stdio: 'pipe', extendEnv: false, env: { PATH: process.env.PATH } },
  )
  // Treat commit subjects as text. Avoid mentions, embedded images and HTML in public notes.
  if (typeof stdout !== 'string' || !stdout.trim()) throw new Error('No unreleased changes.')
  const notes = stdout
    .trim()
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[<>[\]@]/g, (char) => '&#' + char.charCodeAt(0) + ';')
    .replace(
      /\(([a-f0-9]{40})\)$/gm,
      (_, sha: string) =>
        '([' + sha.slice(0, 8) + '](https://github.com/' + repository + '/commit/' + sha + '))',
    )
  const { format } = await import('prettier')
  const section = await format(header + '\n\n## ' + version + '\n\n' + notes, {
    parser: 'markdown',
  })
  const history = previous.slice(header.length).trimStart()
  const changelog = section + (history ? '\n' + history : '')
  for (const { path, data } of manifests)
    writeFileSync(path, JSON.stringify({ ...data, version }, null, 2) + '\n')
  writeFileSync(file, changelog)
  return version
}

if (import.meta.main) {
  if (process.argv.length > 3) throw new Error('Expected a single release increment.')
  prepareRelease(process.argv[2] ?? 'patch')
    .then((version) => console.log('Prepared v' + version))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : 'Release preparation failed.')
      process.exitCode = 1
    })
}
