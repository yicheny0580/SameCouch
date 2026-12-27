import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deploymentPlan } from './deploy-plan'

const env = {
  SAMECOUCH_BUILD: 'store',
  SAMECOUCH_RELAY_ORIGIN: 'wss://rooms.watch',
  SAMECOUCH_JOIN_ORIGIN: 'https://join.watch',
  SAMECOUCH_EXTENSION_ID: 'abcdefghijklmnop'.repeat(2),
  SAMECOUCH_PAGES_PROJECT: 'watch-site',
  SAMECOUCH_PAGES_BRANCH: 'production',
}
describe('deployment plan', () => {
  it('never schedules an upload for either dry run', () => {
    const worker = deploymentPlan(['worker', '--dry-run'], {})
    expect(worker.build).toContain('--dry-run')
    expect(worker.upload).toBeUndefined()
    const pages = deploymentPlan(['pages', '--dry-run'], env)
    expect(pages.build).toEqual(['--filter', '@samecouch/web', 'build'])
    expect(pages.pages?.production).toBe(true)
    expect(pages.upload).toBeUndefined()
  })
  it('promotes verified artifacts without invoking a second build', () => {
    const relay = deploymentPlan(['worker', '--from-ci'], env)
    expect(relay.build).toBeUndefined()
    expect(relay.upload).toContain('--no-bundle')
    expect(relay.upload).toContain(resolve('artifacts/store/worker/index.js'))
    const staticFiles = deploymentPlan(['pages', '--from-ci'], env)
    expect(staticFiles.build).toBeUndefined()
    expect(staticFiles.upload).toContain(resolve('artifacts/store/pages'))
    expect(() => deploymentPlan(['worker', '--from-ci'], {})).toThrow()
    expect(() => deploymentPlan(['worker', '--from-ci', '--dry-run'], env)).toThrow()
  })

  it('uses the relay configuration only for the Worker', () => {
    const plan = deploymentPlan(['worker'], {})
    expect(plan.build).toContain('--dry-run')
    expect(plan.pages).toBeUndefined()
    expect(plan.upload).toEqual(['--filter', '@samecouch/worker', 'exec', 'wrangler', 'deploy'])
  })
  it('pins Pages to the static asset directory without Workers delegation', () => {
    const plan = deploymentPlan(['pages'], env)
    const dir = resolve(plan.pages!.out!, 'pages')
    expect(plan.upload).toEqual([
      '--filter',
      '@samecouch/worker',
      'exec',
      'wrangler',
      'pages',
      'deploy',
      dir,
      '--cwd',
      dir,
      '--force',
      '--project-name',
      'watch-site',
      '--branch',
      'production',
    ])
  })
  it('rejects ambiguous flags and incomplete or preview targets before running a build', () => {
    for (const args of [
      [],
      ['workers'],
      ['pages', '--dryrun'],
      ['worker', '--help'],
      ['worker', '--dry-run', '--force'],
    ])
      expect(() => deploymentPlan(args, env)).toThrow(/usage/i)
    expect(() => deploymentPlan(['pages'], {})).toThrow()
    expect(() => deploymentPlan(['pages'], { ...env, SAMECOUCH_EXTENSION_ID: '' })).toThrow()
    expect(() =>
      deploymentPlan(['pages'], { ...env, SAMECOUCH_PAGES_BRANCH: '--experiment' }),
    ).toThrow()
    expect(() => deploymentPlan(['pages'], { ...env, SAMECOUCH_BUILD: 'preview' })).toThrow()
  })
})
