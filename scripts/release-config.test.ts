import { describe, expect, it } from 'vitest'
import { endpoint, listingId, releaseConfig } from './release-config'

describe('production configuration', () => {
  it.each([
    'http://video.watch',
    'https://localhost',
    'https://127.0.0.1',
    'https://[::1]',
    'https://example.invalid',
    'https://join.example.com',
    'https://example.net',
    'https://join.example.org',
    'https://join..watch',
    'https://join.watch3',
    'https://bad-.watch',
    'https://join.-bad.watch',
    'https://join.' + 'x'.repeat(64) + '.watch',
    'https://' + ('x'.repeat(63) + '.').repeat(4) + 'watch',
    'https://user:pass@room.watch',
    'https://app.local',
    'https://join.watch/',
    'https://join.watch:8443',
    'https://join.watch?a=b',
    '#fragment',
    undefined,
  ])('rejects an invalid public site %s', (origin) => {
    expect(() => endpoint(origin, 'https:')).toThrow()
  })
  it('checks relay domains too and permits assigned Pages and Worker names', () => {
    expect(() => endpoint('wss://relay.example.com', 'wss:')).toThrow()
    expect(endpoint('https://join-82a.pages.dev', 'https:')).toBe('https://join-82a.pages.dev')
    expect(endpoint('wss://room-1.group42.workers.dev', 'wss:')).toBe(
      'wss://room-1.group42.workers.dev',
    )
  })
  it('fails closed for ambiguous targets, missing origins and missing listing IDs', () => {
    expect(() => releaseConfig({ SAMECOUCH_BUILD: 'release' })).toThrow()
    expect(() => releaseConfig({ SAMECOUCH_BUILD: 'store' })).toThrow()
    expect(() => listingId({ SAMECOUCH_BUILD: 'store' })).toThrow()
    expect(() =>
      listingId({ SAMECOUCH_BUILD: 'store', SAMECOUCH_EXTENSION_ID: 'z'.repeat(32) }),
    ).toThrow()
  })
  it('keeps local builds and release verification independent of real accounts', () => {
    const settings = { SAMECOUCH_EXTENSION_ID: 'abcdefghijklmnop'.repeat(2) }
    expect(listingId(settings)).toBe('')
    expect(listingId({ ...settings, SAMECOUCH_BUILD: 'local' })).toBe('')
    expect(listingId({ ...settings, SAMECOUCH_BUILD: 'preview' })).toBe('a'.repeat(32))
    expect(releaseConfig({ SAMECOUCH_JOIN_ORIGIN: 'https://join.watch' }).join).toBe(
      'http://localhost:4173',
    )
    expect(releaseConfig({ SAMECOUCH_BUILD: 'preview' }).join).toMatch(/\.invalid$/)
    expect(
      releaseConfig({
        SAMECOUCH_BUILD: 'store',
        SAMECOUCH_JOIN_ORIGIN: 'https://join.watch',
        SAMECOUCH_RELAY_ORIGIN: 'wss://room.watch',
      }),
    ).toMatchObject({ production: true, relay: 'wss://room.watch' })
  })
  it('allows a first extension draft but rejects reusing the preview listing for the Store', () => {
    const store = {
      SAMECOUCH_BUILD: 'store',
      SAMECOUCH_JOIN_ORIGIN: 'https://join.watch',
      SAMECOUCH_RELAY_ORIGIN: 'wss://room.watch',
    }
    const preview = listingId({ SAMECOUCH_BUILD: 'preview' })
    expect(() => releaseConfig({ ...store, SAMECOUCH_EXTENSION_ID: '' })).not.toThrow()
    expect(() => listingId({ ...store, SAMECOUCH_EXTENSION_ID: preview })).toThrow()
    expect(() => releaseConfig({ ...store, SAMECOUCH_EXTENSION_ID: preview })).toThrow()
    const id = 'abcdefghijklmnop'.repeat(2)
    expect(releaseConfig({ ...store, SAMECOUCH_EXTENSION_ID: id }).listing).toBe(id)
  })
})
