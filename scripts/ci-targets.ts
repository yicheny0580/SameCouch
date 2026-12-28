import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const sharedInputs = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.node-version',
  'tsconfig.base.json',
  'scripts/deploy.ts',
  'scripts/deploy-plan.ts',
  'scripts/bundle.ts',
  'scripts/delivery.ts',
  'LICENSE',
  'scripts/commands.ts',
  'scripts/release-config.ts',
])

function buildInputs(text: string) {
  const manifest = JSON.parse(text) as Record<string, unknown>
  delete manifest.version
  return manifest
}

export function versionOnly(before: string, after: string) {
  return isDeepStrictEqual(buildInputs(before), buildInputs(after))
}

// Compare with what actually reached production, since a failed or superseded
// run can leave changes from more than one push waiting to be deployed.
export function targets(files?: string[]) {
  if (!files || files.some((file) => sharedInputs.has(file))) return { worker: true, pages: true }
  const worker = files.some(
    (file) =>
      file.startsWith('apps/worker/src/') ||
      file.startsWith('apps/worker/migrations/') ||
      file === 'scripts/check-access.ts' ||
      file === 'scripts/access.ts' ||
      file === 'scripts/sync-access.ts' ||
      file.startsWith('packages/protocol/src/') ||
      file === 'apps/worker/wrangler.jsonc' ||
      file === 'apps/worker/package.json' ||
      file === 'apps/worker/tsconfig.json' ||
      file === 'packages/protocol/package.json',
  )
  const pages = files.some((file) => file.startsWith('apps/web/') || file.startsWith('artwork/'))
  return { worker, pages }
}

function github(query: string, jq: string) {
  const path = 'repos/' + process.env.GITHUB_REPOSITORY + '/' + query
  return execFileSync('gh', ['api', path, '--jq', jq], { encoding: 'utf8' }).trim()
}

export function requireMain(env = process.env, head = () => github('commits/main', '.sha')) {
  if (env.GITHUB_REF !== 'refs/heads/main' || !env.GITHUB_SHA || env.GITHUB_SHA !== head())
    throw new Error('Main advanced. Refusing to publish an outdated revision.')
}

function changes() {
  const head = process.env.GITHUB_SHA
  if (
    process.env.GITHUB_REF !== 'refs/heads/main' ||
    !head ||
    github('commits/main', '.sha') !== head
  ) {
    console.log('Skipping production. This commit is no longer the tip of main.')
    return []
  }
  const latest = github('deployments?environment=production&per_page=1', '.[] | [.id, .sha] | @tsv')
  if (!latest) return undefined
  const [id, sha] = latest.split('\t')
  if (!id || !/^\d+$/.test(id) || !sha || !/^[a-f0-9]{40}$/.test(sha))
    throw new Error('Invalid GitHub deployment record')
  const status = github('deployments/' + id + '/statuses?per_page=1', '.[0].state')
  if (status !== 'success') return undefined
  const paths = execFileSync(
    'git',
    ['diff', '--no-renames', '--name-only', '-z', sha, head, '--'],
    {
      encoding: 'utf8',
    },
  )
  const files = paths.split('\0').filter(Boolean)
  if (files.includes('package.json')) {
    // The root and extension version always move together. A Chrome-only
    // version bump has no effect on Pages or the running room relay.
    const manifest = (rev: string) =>
      execFileSync('git', ['show', rev + ':package.json'], { encoding: 'utf8' })
    if (versionOnly(manifest(sha), manifest(head))) return files.filter((f) => f !== 'package.json')
  }
  return files
}

export function deliveryTargets(env = process.env, pending = changes) {
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch') return targets(pending())
  if (env.FORCE_DEPLOY === 'true') return targets()
  // A release-only retry may verify the running application. It cannot
  // authorize a deployment or claim a stale deployment is current.
  const plan = targets(pending())
  if (plan.worker || plan.pages)
    throw new Error('Pending Cloudflare changes. Retry with deploy enabled before publishing.')
  return plan
}

if (import.meta.main && process.argv[2] === '--require-main') requireMain()
else if (import.meta.main) {
  const output = process.env.GITHUB_OUTPUT
  if (!output) throw new Error('This command is for GitHub Actions.')
  const { worker, pages } = deliveryTargets()
  console.log({ worker, pages })
  appendFileSync(output, 'worker=' + worker + '\npages=' + pages + '\n')
}
