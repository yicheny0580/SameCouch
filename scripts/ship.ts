import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { nextVersion, prepareRelease, releaseNotes } from './prepare-release.ts'

type Request = (path: string, post?: object) => unknown
interface Run {
  id: number
  path: string
  event: string
  head_sha: string
  head_branch: string
  head_repository: { full_name: string }
  actor: { login: string }
  conclusion: string | null
}
interface Pull {
  number: number
  state: string
  draft: boolean
  user: { login: string }
  head: { sha: string; ref: string; repo: { full_name: string } }
  base: { sha: string; ref: string }
  commits: number
  mergeable: boolean | null
  mergeable_state: string
  merged: boolean
}

function ensure(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

const request: Request = (path, post) => {
  const args = ['api', '--hostname', 'github.com', '-H', 'X-GitHub-Api-Version: 2026-03-10', path]
  if (post) args.push('--method', 'POST', '--input', '-')
  // Do not repeat a write even when GitHub's response is lost.
  const output = execFileSync('gh', args, {
    encoding: 'utf8',
    timeout: 30_000,
    input: post && JSON.stringify(post),
  })
  return output.trim() ? (JSON.parse(output) as unknown) : null
}

function gitAt(cwd: string) {
  return (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 60_000 }).trim()
}

const bot = 'github-actions[bot]'
const sha = /^[a-f0-9]{40}$/

export async function ship(
  args: string[],
  cwd = process.cwd(),
  api = request,
  pause = () => delay(8000),
) {
  const [version, mode] = args
  ensure(
    version &&
      /^\d+\.\d+\.\d+$/.test(version) &&
      (args.length === 1 || (args.length === 2 && (mode === '--github' || mode === '--submit'))),
    'Usage: node scripts/ship.ts X.Y.Z [--github|--submit]',
  )
  const local = gitAt(cwd)
  ensure(
    local('branch', '--show-current') === 'main' && !local('status', '--porcelain'),
    'Start on a clean main branch.',
  )
  const origin = local('remote', 'get-url', '--all', 'origin')
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    origin,
  )?.[1]
  ensure(
    repo && local('remote', 'get-url', '--push', '--all', 'origin') === origin,
    'Expected one GitHub origin for fetch and push.',
  )
  const base = local('rev-parse', 'HEAD')
  const current = (JSON.parse(local('show', 'HEAD:package.json')) as { version: string }).version
  const parts = current.split('.')
  const changed = version.split('.').findIndex((value, i) => value !== parts[i])
  const bump = ['major', 'minor', 'patch'][changed]
  ensure(
    bump && nextVersion(current, bump) === version,
    'Choose the next patch, minor or major version after ' + current + '.',
  )
  const work = mkdtempSync(join(tmpdir(), 'samecouch-release-'))
  const git = gitAt(work)
  try {
    // Reproduce the exact release tree without editing the operator's checkout.
    local('clone', '--quiet', '--local', '--no-hardlinks', '--no-checkout', '.', work)
    git('checkout', '--quiet', '--detach', base)
    await prepareRelease(bump, work, repo)
    git('add', '--', 'CHANGELOG.md', 'package.json', 'apps/extension/package.json')
    const expected = git('write-tree')
    console.log(repo + ' · ' + base.slice(0, 8) + ' · ' + current + ' → ' + version)
    console.log(releaseNotes(readFileSync(join(work, 'CHANGELOG.md'), 'utf8'), version))
    if (!mode) {
      console.log('Preview only. --github publishes the ZIP. --submit also requests Store review.')
      return
    }
    await publish({
      api,
      repo,
      version,
      base,
      current,
      bump,
      expected,
      origin,
      git,
      submit: mode === '--submit',
      pause,
    })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

interface Plan {
  repo: string
  version: string
  base: string
  current: string
  bump: string
  expected: string
  origin: string
  submit: boolean
  git: ReturnType<typeof gitAt>
  api: Request
  pause: () => Promise<void>
}

export async function publish(plan: Plan) {
  const { repo, version, base, current, bump, expected, origin, git, api, pause } = plan
  const branch = 'release/v' + version
  const url = 'https://github.com/' + repo
  const call = <T>(path: string, post?: object) => api('repos/' + repo + '/' + path, post) as T
  const commit = (ref: string) => call<{ sha: string }>('commits/' + ref).sha
  const latest = () => call<{ tag_name: string }>('releases/latest').tag_name
  const quality = (event: string, revision: string) =>
    call<{ workflow_runs: Run[] }>(
      'actions/workflows/quality.yml/runs?event=' +
        event +
        '&head_sha=' +
        revision +
        (event === 'push' ? '&branch=main' : '') +
        '&per_page=1',
    ).workflow_runs[0]

  async function wait<T>(description: string, read: () => T | undefined, limit = 15) {
    for (let attempt = 0; attempt < limit; attempt++) {
      const result = read()
      if (result !== undefined) return result
      await pause()
    }
    throw new Error('Timed out waiting for ' + description + '. Inspect Actions before continuing.')
  }

  async function checkRun(
    id: number,
    workflow: string,
    event: string,
    revision: string,
    required: string[],
    approve?: () => void,
  ) {
    ensure(Number.isSafeInteger(id) && id > 0, 'Missing GitHub run ID. Check Actions.')
    const path = 'actions/runs/' + id
    const link = url + '/' + path
    console.log(workflow + ' · ' + link)
    let approved = false
    const pr = event === 'pull_request'
    await wait(
      link,
      () => {
        const run = call<Run>(path)
        ensure(
          run.id === id &&
            run.path === '.github/workflows/' + workflow + '.yml' &&
            run.head_repository.full_name === repo &&
            run.head_sha === revision &&
            run.event === event &&
            run.head_branch === (pr ? branch : 'main') &&
            (!pr || run.actor.login === bot),
          'Unexpected workflow or revision at ' + link,
        )
        if (run.conclusion === 'action_required' && pr && approve) {
          if (!approved) {
            approve()
            call(path + '/approve', {})
            approved = true
          }
          return undefined
        }
        if (!run.conclusion) return undefined
        ensure(run.conclusion === 'success', 'Workflow ' + run.conclusion + ' at ' + link)
        const { jobs } = call<{ jobs: { name: string; conclusion: string }[] }>(
          path + '/jobs?per_page=100',
        )
        for (const name of required) {
          ensure(
            jobs.some((job) => job.name === name && job.conclusion === 'success'),
            'Missing successful ' + name + ' at ' + link,
          )
        }
        return true
      },
      300,
    )
  }

  async function dispatch(
    workflow: string,
    revision: string,
    inputs: Record<string, string>,
    job: string,
  ) {
    const result = call<{ workflow_run_id: number }>(
      'actions/workflows/' + workflow + '.yml/dispatches',
      {
        ref: 'main',
        inputs: { ...inputs, version, expected_sha: revision },
      },
    )
    await checkRun(result?.workflow_run_id, workflow, 'workflow_dispatch', revision, [job])
  }

  ensure(commit('main') === base, 'Update local main before starting a release.')
  const previous = await wait('the current main checks', () => quality('push', base))
  await checkRun(previous.id, 'quality', 'push', base, ['verify'])
  ensure(commit('main') === base, 'Main moved during verification.')
  ensure(
    latest() === 'v' + current &&
      commit('v' + current) === git('rev-parse', 'v' + current + '^{commit}'),
    'Latest GitHub release and local tag must agree.',
  )
  await dispatch('prepare-release', base, { bump }, 'prepare')
  const search =
    'pulls?state=open&base=main&head=' + encodeURIComponent(repo.split('/')[0] + ':' + branch)
  const { number } = await wait('the release PR', () => call<Pull[]>(search)[0])
  ensure(Number.isSafeInteger(number) && number > 0, 'Invalid release PR.')
  console.log(url + '/pull/' + number)
  const readPull = () => call<Pull>('pulls/' + number)
  const head = readPull().head.sha
  function checkPull() {
    const pr = readPull()
    ensure(
      pr.number === number &&
        pr.state === 'open' &&
        !pr.draft &&
        pr.user.login === bot &&
        pr.base.sha === base &&
        pr.base.ref === 'main' &&
        pr.head.repo.full_name === repo &&
        pr.head.ref === branch &&
        sha.test(head) &&
        pr.head.sha === head &&
        pr.commits === 1 &&
        commit('main') === base,
      'Changed base or unexpected release PR.',
    )
    return pr
  }
  checkPull()
  git('remote', 'set-url', 'origin', origin)
  const fetch = (ref: string) =>
    git('fetch', '--quiet', '--no-tags', 'origin', 'refs/pull/' + number + '/' + ref)
  fetch('head')
  ensure(
    git('rev-parse', 'FETCH_HEAD') === head &&
      git('show', '-s', '--format=%P', head) === base &&
      git('rev-parse', head + '^{tree}') === expected,
    'Release PR must match the preview exactly.',
  )
  const review = await wait('PR checks', () => quality('pull_request', head))
  await checkRun(review.id, 'quality', 'pull_request', head, ['verify'], checkPull)
  await wait(
    'a clean PR with all reviews resolved',
    () => {
      const pr = checkPull()
      if (
        pr.mergeable_state === 'unknown' ||
        pr.mergeable_state === 'blocked' ||
        pr.mergeable === null
      )
        return undefined
      ensure(
        pr.mergeable && pr.mergeable_state === 'clean',
        'Resolve review or branch requirements first.',
      )
      return true
    },
    5,
  )
  // The pull response has no merge SHA in REST 2026-03-10. Compare the
  // fetched merge's parents and tree, then check that its ref is still current.
  fetch('merge')
  const merge = git('rev-parse', 'FETCH_HEAD')
  ensure(
    git('show', '-s', '--format=%P', merge) === base + ' ' + head &&
      git('rev-parse', merge + '^{tree}') === expected,
    'Tested merge differs from preview.',
  )
  const final = checkPull()
  ensure(
    final.mergeable &&
      final.mergeable_state === 'clean' &&
      call<{ object: { sha: string } }>('git/ref/pull/' + number + '/merge').object.sha === merge,
    'PR checks or the tested merge changed before publication.',
  )
  git('push', 'origin', head + ':refs/heads/main')
  await wait('GitHub to record the merge', () => {
    const merged = readPull()
    if (!merged.merged) return undefined
    const tip = commit('main')
    if (tip === base) return undefined
    ensure(
      merged.state === 'closed' &&
        merged.head.sha === head &&
        merged.base.ref === 'main' &&
        tip === head,
      'Unexpected merge commit.',
    )
    return true
  })
  const main = await wait('the main push', () => quality('push', head))
  await checkRun(main.id, 'quality', 'push', head, [
    'verify',
    'Build production artifacts',
    'Publish GitHub Release',
    'Verify the public download',
  ])
  ensure(
    latest() === 'v' + version && commit('v' + version) === head,
    'Unexpected released revision.',
  )
  console.log(url + '/releases/tag/v' + version)
  if (plan.submit) {
    ensure(commit('main') === head, 'Main moved before Store submission.')
    await dispatch('store', head, { operation: 'submit' }, 'Store submit')
    console.log('Store submission workflow succeeded. Check review status separately.')
  }
}

if (import.meta.main) {
  ship(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Release stopped.')
    process.exitCode = 1
  })
}
