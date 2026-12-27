import { workerBinding, withBinding } from './access'
import pkg from '../package.json'
import { verifyBundle } from './bundle'
import { releaseConfig } from './release-config'
import { validatePages } from './artifacts'
import { pnpm } from './commands'
import { deploymentPlan } from './deploy-plan'

const env: NodeJS.ProcessEnv = { ...process.env, SAMECOUCH_BUILD: 'store' }
const plan = deploymentPlan(process.argv.slice(2), env)
const binding = plan.upload && !plan.pages ? workerBinding(env) : undefined
delete env.SAMECOUCH_ALLOWED_EMAILS
delete env.SAMECOUCH_ACCESS_AUD
delete env.SAMECOUCH_ACCESS_POLICY_ID
delete env.SAMECOUCH_POLICY_TOKEN
const buildEnv: NodeJS.ProcessEnv = { ...env }
delete buildEnv.CLOUDFLARE_API_TOKEN
delete buildEnv.CLOUDFLARE_ACCOUNT_ID
if (plan.build) await pnpm(plan.build, buildEnv)
else
  await verifyBundle(
    releaseConfig(env).out!,
    'store',
    pkg.version,
    env.GITHUB_SHA ?? '',
    env.BUNDLE_DIGEST ?? '',
  )
if (plan.pages) await validatePages(plan.pages)
const upload = plan.upload
if (!upload) console.log('Dry run complete. Nothing uploaded.')
else if (binding)
  await withBinding(binding, (path) => pnpm([...upload, '--secrets-file', path], env))
else await pnpm(upload, env)
