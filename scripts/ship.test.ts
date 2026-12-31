import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publish, ship } from './ship'

const repo = 'example/release'
const bot = 'github-actions[bot]'
const version = '1.0.1'
const current = '1.0.0'
const remote = 'https://github.com/' + repo + '.git'
let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'samecouch-ship-'))
  vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file')
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})
function git(...args: string[]) {
  return execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
    },
  ).trim()
}

it('previews the real notes offline, leaves main untouched and rejects ambiguous requests', async () => {
  git('init', '-q', '--initial-branch=main')
  git('remote', 'add', 'origin', remote)
  copyFileSync(new URL('../cliff.toml', import.meta.url), join(root, 'cliff.toml'))
  mkdirSync(join(root, 'apps/extension'), { recursive: true })
  for (const file of ['package.json', 'apps/extension/package.json'])
    writeFileSync(join(root, file), JSON.stringify({ version: current }))
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## 1.0.0\n\n- First\n')
  git('add', '.')
  git('commit', '-qm', 'initial')
  git('tag', 'v1.0.0')
  git('commit', '--allow-empty', '-qm', 'fix: restore playback')
  const api = vi.fn()
  await ship([version], root, api)
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Restore playback'))
  expect(git('status', '--porcelain')).toBe('')
  expect(git('tag', '-l')).toBe('v1.0.0')
  for (const args of [[], ['1.0.3'], [version, '--send'], [version, '--github', '--submit']])
    await expect(ship(args, root, api)).rejects.toThrow()
  writeFileSync(join(root, 'dirty'), 'changed')
  await expect(ship([version, '--submit'], root, api)).rejects.toThrow(/clean main/)
  expect(api).not.toHaveBeenCalled()
})

// Use real commit objects, synthetic pull refs and a file-only push to a bare remote.
function fixture(fault = '') {
  const origin = join(root, 'remote.git')
  git('init', '-q', '--initial-branch=main')
  git('remote', 'add', 'origin', origin)
  git('init', '--bare', '-q', origin)
  git('commit', '--allow-empty', '-qm', 'Base')
  git('tag', 'v1.0.0')
  const base = git('rev-parse', 'HEAD')
  writeFileSync(join(root, 'CHANGELOG.md'), 'Generated')
  git('add', '.')
  git('commit', '-qm', 'Version')
  const head = git('rev-parse', 'HEAD')
  const expected = git('rev-parse', 'HEAD^{tree}')
  const mergedTree = fault === 'merge' ? git('rev-parse', base + '^{tree}') : expected
  const merge = git('commit-tree', mergedTree, '-p', base, '-p', head, '-m', 'Merge')
  git(
    'push',
    '-q',
    'origin',
    base + ':refs/heads/main',
    head + ':refs/pull/4/head',
    merge + ':refs/pull/4/merge',
  )
  const main = () => git('--git-dir=' + origin, 'rev-parse', 'refs/heads/main')
  const branch = 'release/v' + version
  const writes: string[] = []
  let baseReads = 0
  const jobs = [
    'prepare',
    'verify',
    'Build production artifacts',
    'Publish GitHub Release',
    'Verify the public download',
    'Store submit',
  ]
  const api = (path: string, post?: object) => {
    const route = path.slice(('repos/' + repo + '/').length)
    if (post) writes.push(route)
    if (route === 'commits/main')
      return { sha: fault === 'advanced' && main() === head ? merge : main() }
    if (route === 'git/ref/pull/4/merge')
      return { object: { sha: fault === 'stale' ? head : merge } }
    if (route === 'commits/v1.0.0') return { sha: base }
    if (route === 'commits/v1.0.1') return { sha: head }
    if (route === 'releases/latest')
      return { tag_name: 'v' + (main() === base ? current : version) }
    if (route.endsWith('/dispatches')) {
      const prepare = route.includes('prepare-release')
      expect(post).toEqual({
        ref: 'main',
        inputs: {
          version,
          expected_sha: prepare ? base : head,
          ...(prepare ? { bump: 'patch' } : { operation: 'submit' }),
        },
      })
      if (!prepare && fault === 'disconnect') throw new Error('Unknown outcome')
      return { workflow_run_id: prepare ? 1 : 4 }
    }
    if (route.startsWith('pulls?')) return [{ number: 4 }]
    // REST 2026-03-10 no longer returns merge_commit_sha on open or closed pulls.
    if (route === 'pulls/4') {
      const merged = main() === head
      return {
        number: 4,
        state: merged ? 'closed' : 'open',
        draft: false,
        user: { login: bot },
        head: { sha: head, ref: branch, repo: { full_name: repo } },
        base: { sha: fault === 'moved' ? head : base, ref: 'main' },
        commits: 1,
        mergeable: true,
        mergeable_state: fault === 'blocked' ? 'blocked' : 'clean',
        merged,
      }
    }
    if (route.includes('quality.yml/runs?'))
      return {
        workflow_runs: [{ id: route.includes('pull_request') ? 2 : route.includes(base) ? 5 : 3 }],
      }
    if (route.endsWith('/jobs?per_page=100'))
      return {
        jobs: jobs.map((name) => ({
          name,
          conclusion:
            fault === 'download' && name === 'Verify the public download' ? 'skipped' : 'success',
        })),
      }
    if (route === 'actions/runs/2/approve') return {}
    const id = Number(route.split('/').at(-1))
    const pr = id === 2
    if (id === 5) baseReads++
    const workflow = id === 1 ? 'prepare-release' : id === 4 ? 'store' : 'quality'
    return {
      id,
      path: '.github/workflows/' + workflow + '.yml',
      event: pr ? 'pull_request' : workflow === 'quality' ? 'push' : 'workflow_dispatch',
      head_repository: { full_name: repo },
      head_sha: id === 1 || id === 5 ? base : head,
      head_branch: pr ? branch : 'main',
      actor: { login: fault === 'actor' ? 'someone' : bot },
      conclusion:
        id === 5 && fault === 'base'
          ? 'failure'
          : id === 5 && baseReads === 1
            ? null
            : pr && writes.length < 2
              ? 'action_required'
              : 'success',
    }
  }
  const plan = {
    repo,
    version,
    base,
    current,
    bump: 'patch',
    expected,
    origin,
    git,
    api,
    pause: async () => {},
    submit: true,
  }
  return { plan, writes, main }
}

it.each([true, false])('publishes the reviewed fast-forward, Store opt-in %s', async (submit) => {
  const { plan, writes, main } = fixture()
  await publish({ ...plan, submit })
  expect(main()).not.toBe(plan.base)
  expect(writes).toEqual([
    'actions/workflows/prepare-release.yml/dispatches',
    'actions/runs/2/approve',
    ...(submit ? ['actions/workflows/store.yml/dispatches'] : []),
  ])
})

it.each([
  'base',
  'moved',
  'actor',
  'tree',
  'blocked',
  'merge',
  'stale',
  'advanced',
  'download',
  'disconnect',
])('fails closed on %s', async (fault) => {
  const { plan, writes, main } = fixture(fault)
  if (fault === 'tree') plan.expected = plan.base
  await expect(publish(plan)).rejects.toThrow()
  expect(writes.filter((path) => path.includes('store.yml'))).toHaveLength(
    fault === 'disconnect' ? 1 : 0,
  )
  if (!['disconnect', 'download', 'advanced'].includes(fault)) expect(main()).toBe(plan.base)
  if (fault === 'base') expect(writes).toHaveLength(0)
  if (['actor', 'moved', 'tree'].includes(fault)) expect(writes).toHaveLength(1)
})
