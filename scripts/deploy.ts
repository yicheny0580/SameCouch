import { validatePages } from './artifacts'
import { pnpm } from './commands'
import { deploymentPlan } from './deploy-plan'

const env = { ...process.env, SAMECOUCH_BUILD: 'store' }
const plan = deploymentPlan(process.argv.slice(2), env)
const buildEnv: NodeJS.ProcessEnv = { ...env }
delete buildEnv.CLOUDFLARE_API_TOKEN
delete buildEnv.CLOUDFLARE_ACCOUNT_ID
await pnpm(plan.build, buildEnv)
if (plan.pages) await validatePages(plan.pages)
if (plan.upload) await pnpm(plan.upload, env)
else console.log('Dry run complete. Nothing uploaded.')
