import { it, expect, vi } from 'vitest'
import { checkAccess, accessOrigin } from './check-access'
const origin = accessOrigin('https://example.cloudflareaccess.com')
const relay = 'wss://room.watch'
const signal = new AbortController().signal
const location = 'https://example.cloudflareaccess.com/cdn-cgi/access/login/room.watch'
it('checks the real upgrade path for every socket kind, plus a regular top-level sign-in', async () => {
  const probe = vi.fn(async (url: URL, _signal: AbortSignal, upgrade: boolean) => {
    expect(upgrade).toBe(url.pathname !== '/v1/sign-in')
    return { status: 302, location }
  })
  await checkAccess(relay, signal, probe, origin)
  const id = 'A'.repeat(43)
  expect(probe.mock.calls.map(([url]) => url.pathname)).toEqual([
    '/v1/sign-in',
    '/v1/session',
    '/v1/rooms/' + id,
    '/v1/pair/' + id + '/offer',
    '/v1/pair/' + id + '/request',
  ])
})
it.each([
  { status: 101 },
  { status: 302, location: location + '.attacker.invalid' },
  { status: 302, location: location.replace('example.', 'other.') },
  { status: 200 },
  { status: 403 },
  { status: 302 },
  { status: 302, location: location.replace('.com/', '.com.invalid/') },
  { status: 302, location: location.replace('room.watch', 'other.watch') },
  { status: 302, location: location.replace('https:', 'http:') },
])('fails if anonymous access is open, misdirected or unavailable %#', async (result) => {
  await expect(checkAccess(relay, signal, async () => result, origin)).rejects.toThrow(
    /Cloudflare Access/,
  )
})

it('matches the configured application audience before any write', async () => {
  const audience = 'a'.repeat(64)
  const probe = async () => ({ status: 302, location: location + '?kid=' + audience })
  await checkAccess(relay, signal, probe, origin, audience)
  await expect(checkAccess(relay, signal, probe, origin, 'b'.repeat(64))).rejects.toThrow(/Access/)
  expect(() => accessOrigin('https://example.cloudflareaccess.com/path')).toThrow()
})
