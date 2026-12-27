import { resolve } from 'node:path'
import { listingId, releaseConfig } from './release-config'

interface DeploymentPlan {
  build?: string[]
  pages?: ReturnType<typeof releaseConfig>
  upload?: string[]
}

// Validate every argument before invoking the CLI. In particular, a dry run
// cannot fall through to a live deployment on the next line.
export function deploymentPlan(args: string[], env: NodeJS.ProcessEnv): DeploymentPlan {
  const [target, flag] = args
  const dry = flag === '--dry-run'
  const staged = flag === '--from-ci'
  if ((target !== 'worker' && target !== 'pages') || args.length !== (dry || staged ? 2 : 1))
    throw new Error('Usage: pnpm run deploy <worker|pages> [--dry-run|--from-ci]')
  if (staged && env.SAMECOUCH_BUILD !== 'store')
    throw new Error('Only production bundles can deploy.')
  const wrangler = ['--filter', '@samecouch/worker', 'exec', 'wrangler']
  if (target === 'worker') {
    if (staged) {
      const entry = resolve(releaseConfig(env).out!, 'worker/index.js')
      return { upload: [...wrangler, 'deploy', entry, '--config', 'wrangler.jsonc', '--no-bundle'] }
    }
    // The workers.dev hostname may be unknown before first deployment.
    return {
      build: [...wrangler, 'deploy', '--dry-run', '--outdir', 'dist'],
      upload: dry ? undefined : [...wrangler, 'deploy'],
    }
  }
  if (env.SAMECOUCH_BUILD !== 'store') throw new Error('Deploy only the Store invitation site.')
  const pages = releaseConfig(env)
  const project = env.SAMECOUCH_PAGES_PROJECT
  const branch = env.SAMECOUCH_PAGES_BRANCH ?? 'main'
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,127}$/.test(branch))
    throw new Error('Invalid Pages production branch.')
  if (!pages.out || !project || !/^[a-z0-9][a-z0-9-]{0,57}$/.test(project))
    throw new Error('Provide an existing SAMECOUCH_PAGES_PROJECT name.')
  listingId(env)
  const assets = resolve(pages.out, 'pages')
  return {
    build: staged ? undefined : ['--filter', '@samecouch/web', 'build'],
    pages,
    // Wrangler 4.177 can redirect a new Pages target to Workers in an agent
    // terminal. Select Pages explicitly and isolate the relay configuration.
    upload: dry
      ? undefined
      : [
          ...wrangler,
          'pages',
          'deploy',
          assets,
          '--cwd',
          assets,
          '--force',
          '--project-name',
          project,
          '--branch',
          branch,
        ],
  }
}
