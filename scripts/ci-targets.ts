import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

// Compare with what actually reached production, since a failed or superseded
// run can leave changes from more than one push waiting to be deployed.
export function targets(files?: string[]) {
  const shared =
    !files ||
    files.some((file) =>
      /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.node-version|tsconfig\.base\.json)$/.test(
        file,
      ),
    )
  const worker =
    shared ||
    files.some((file) =>
      /^(?:apps\/worker\/(?:src\/|wrangler\.jsonc$|package\.json$|tsconfig\.json$)|packages\/protocol\/(?:src\/|package\.json$))/.test(
        file,
      ),
    )
  const pages =
    shared ||
    files.some((file) => /^(?:apps\/web\/|artwork\/|scripts\/release-config\.ts$)/.test(file))
  return { worker, pages }
}

function github(query: string, jq: string) {
  const path = 'repos/' + process.env.GITHUB_REPOSITORY + '/' + query
  return execFileSync('gh', ['api', path, '--jq', jq], { encoding: 'utf8' }).trim()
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
  if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') return undefined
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
  return paths.split('\0').filter(Boolean)
}

if (import.meta.main) {
  const output = process.env.GITHUB_OUTPUT
  if (!output) throw new Error('This command is for GitHub Actions.')
  const { worker, pages } = targets(changes())
  console.log({ worker, pages })
  appendFileSync(output, 'worker=' + worker + '\npages=' + pages + '\n')
}
