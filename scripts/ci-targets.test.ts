import { describe, expect, it } from 'vitest'
import { targets } from './ci-targets'

describe('Cloudflare production targets', () => {
  it('deploys both services on initial setup, manual release or failed deployment recovery', () => {
    expect(targets()).toEqual({ worker: true, pages: true })
  })
  it.each(['pnpm-lock.yaml', 'package.json', '.node-version', 'pnpm-workspace.yaml'])(
    'keeps both builds current for %s',
    (file) => {
      expect(targets([file])).toEqual({ worker: true, pages: true })
    },
  )
  it('leaves rooms alone for a web-only change', () => {
    for (const file of [
      'apps/web/privacy.html',
      'artwork/couch.svg',
      'scripts/release-config.ts',
    ]) {
      expect(targets([file])).toEqual({ worker: false, pages: true })
    }
  })
  it('includes relay config and the wire dependency', () => {
    for (const file of [
      'apps/worker/wrangler.jsonc',
      'apps/worker/src/index.ts',
      'packages/protocol/src/wire.ts',
    ]) {
      expect(targets([file])).toEqual({ worker: true, pages: false })
    }
  })
  it('skips releases for tests, documentation, extension-only changes or a stale run', () => {
    const paths = [
      'apps/worker/test/relay.test.ts',
      'README.md',
      'apps/extension/src/offscreen/session.ts',
      'scripts/release-config.test.ts',
    ]
    for (const input of [paths, []]) expect(targets(input)).toEqual({ worker: false, pages: false })
  })
})
