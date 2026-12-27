import concurrently from 'concurrently'
import { delimiter, resolve } from 'node:path'
import relay from '../apps/worker/package.json'
import fixtures from '../apps/playground/package.json'
import invite from '../apps/web/package.json'
import { root } from './release-config'

// Run the workspace commands directly so an expected shutdown does not surface
// as a pnpm failure for each service. Keep each app's own executable search path.
function service(name: string, directory: string, command: string) {
  const cwd = resolve(root, 'apps', directory)
  const bin = resolve(cwd, 'node_modules/.bin')
  return {
    name,
    cwd,
    command,
    env: {
      PATH: bin + delimiter + process.env.PATH,
      ...(name === 'relay' ? { WRANGLER_HIDE_BANNER: 'true' } : {}),
    },
  }
}

const dual = process.argv.includes('--dual')
const run = concurrently(
  [
    service('relay', 'worker', relay.scripts.dev),
    service('fixtures', 'playground', fixtures.scripts.dev),
    service('invite', 'web', invite.scripts.dev),
    ...(dual ? [{ name: 'browsers', command: 'tsx scripts/dual.ts' }] : []),
  ],
  {
    prefix: 'name',
    killOthersOn: ['success', 'failure'],
    killTimeout: 5000,
    successCondition: dual ? 'command-browsers' : 'first',
  },
)

try {
  await run.result
} catch (error) {
  if (!Array.isArray(error)) throw error
  // The runner already printed the failed service and exit status.
  process.exitCode = 1
}
