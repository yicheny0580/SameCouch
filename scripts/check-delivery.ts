import { validatePages } from './artifacts'
import { verifyBundle } from './bundle'
import { deploymentPlan } from './deploy-plan'
import pkg from '../package.json'

const env = { ...process.env, SAMECOUCH_BUILD: 'store' }
const pages = deploymentPlan(['pages', '--from-ci'], env).pages!
deploymentPlan(['worker', '--from-ci'], env)
await verifyBundle(
  pages.out!,
  'store',
  pkg.version,
  process.env.GITHUB_SHA ?? '',
  process.env.BUNDLE_DIGEST ?? '',
)
await validatePages(pages)
console.log(
  'Verified the delivery bundle, deployment parameters and production Pages configuration.',
)
