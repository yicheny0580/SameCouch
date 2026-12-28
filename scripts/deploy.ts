import { identityBinding, workerBinding, withBinding, withDatabase } from './access'
import pkg from '../package.json'
import { verifyBundle } from './bundle'
import { endpoint, releaseConfig } from './release-config'
import { validatePages } from './artifacts'
import { pnpm } from './commands'
import { deploymentPlan } from './deploy-plan'
import { accessOrigin, checkAdmin } from './check-access'

export async function deploy(args: string[], source: NodeJS.ProcessEnv) {
  const settings: NodeJS.ProcessEnv = { ...source, SAMECOUCH_BUILD: 'store' }
  const { build, upload, pages, migrate } = deploymentPlan(args, settings)
  const credentials =
    upload && !pages
      ? migrate
        ? { SAMECOUCH_IDENTITY: identityBinding(settings) }
        : { SAMECOUCH_ACCESS: workerBinding(settings) }
      : undefined
  const env = childEnvironment(settings)
  if (build) {
    const buildEnv: NodeJS.ProcessEnv = { ...env }
    delete buildEnv.CLOUDFLARE_API_TOKEN
    delete buildEnv.CLOUDFLARE_ACCOUNT_ID
    await pnpm(build, buildEnv)
  } else
    await verifyBundle(
      releaseConfig(settings).out!,
      'store',
      pkg.version,
      env.GITHUB_SHA ?? '',
      env.BUNDLE_DIGEST ?? '',
    )
  if (pages) await validatePages(pages)
  if (!upload) return console.log('Dry run complete. Nothing uploaded.')
  if (!credentials) return pnpm(upload, env)
  if (!migrate)
    return withBinding(credentials, (path) => pnpm([...upload, '--secrets-file', path], env))

  await checkAdmin(
    endpoint(source.SAMECOUCH_RELAY_ORIGIN, 'wss:'),
    AbortSignal.timeout(20_000),
    source.SAMECOUCH_ADMIN_AUD?.trim(),
    undefined,
    accessOrigin(source.SAMECOUCH_ACCESS_ORIGIN ?? ''),
  )
  await withDatabase(source, async (config, token) => {
    await pnpm([...migrate, '--config', config], { ...env, CLOUDFLARE_API_TOKEN: token })
    await withBinding(credentials, (path) =>
      pnpm([...upload, '--config', config, '--secrets-file', path], env),
    )
  })
}

// Allow only public build inputs through to subprocesses. The deploy command
// gives Wrangler its secret file separately, after the approved build.
function childEnvironment(settings: NodeJS.ProcessEnv) {
  const env = { ...settings }
  const publicInputs = [
    'SAMECOUCH_BUILD',
    'SAMECOUCH_RELAY_ORIGIN',
    'SAMECOUCH_JOIN_ORIGIN',
    'SAMECOUCH_EXTENSION_ID',
  ]
  for (const name of Object.keys(env))
    if (name.startsWith('SAMECOUCH_') && !publicInputs.includes(name)) delete env[name]
  return env
}

if (import.meta.main) await deploy(process.argv.slice(2), process.env)
