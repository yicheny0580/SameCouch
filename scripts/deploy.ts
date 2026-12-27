import { validatePages } from './artifacts'
import { pnpm } from './commands'
import { deploymentPlan } from './deploy-plan'

const env = { ...process.env, SAMECOUCH_BUILD: 'store' }
const plan = deploymentPlan(process.argv.slice(2), env)
await pnpm(plan.build, env)
if (plan.pages) await validatePages(plan.pages)
if (plan.upload) await pnpm(plan.upload, env)
else console.log('Dry run complete. Nothing uploaded.')
