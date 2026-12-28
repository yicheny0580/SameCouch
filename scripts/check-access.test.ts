import { createHash } from 'node:crypto'
import { it, expect, vi } from 'vitest'
import {
  checkAccess,
  accessOrigin,
  checkHybrid,
  checkAdmin,
  expectedGoogleLogin,
} from './check-access'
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

const clientId = '12345-abc.apps.googleusercontent.com'
const adminAudience = 'c'.repeat(64)
const verifier = 'e'.repeat(43)
const cookie =
  '__Host-sc-google=1800000000.' +
  ['a'.repeat(43), 'b'.repeat(43), verifier].join('.') +
  '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600'
const google = () => {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth#_')
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: 'https://room.watch/v1/auth/callback',
    response_type: 'code',
    scope: 'openid email',
    prompt: 'select_account',
    state: 'a'.repeat(43),
    nonce: 'b'.repeat(43),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString()
  return url
}
function hybridResult(path: string) {
  if (path.startsWith('/admin'))
    return { status: 302, location: location + '?kid=' + adminAudience }
  if (path === '/v1/sign-in')
    return {
      status: 302,
      location: google().href,
      cookies: [cookie],
      cacheControl: 'private, no-store',
      referrerPolicy: 'no-referrer',
    }
  return { status: 403 }
}
it('checks the dashboard and mutations separately from member login and all four sockets', async () => {
  const probe = vi.fn(async (url: URL, _signal: AbortSignal, upgrade: boolean) => {
    expect(url.origin).toBe('https://room.watch')
    expect(upgrade).toBe(url.pathname.startsWith('/v1/') && url.pathname !== '/v1/sign-in')
    return hybridResult(url.pathname)
  })
  await checkHybrid(relay, signal, { audience: adminAudience, clientId }, probe, origin)
  const id = 'A'.repeat(43)
  expect(probe.mock.calls.map(([url]) => url.pathname)).toEqual([
    '/admin',
    '/admin/members',
    '/v1/sign-in',
    '/v1/session',
    '/v1/rooms/' + id,
    '/v1/pair/' + id + '/offer',
    '/v1/pair/' + id + '/request',
  ])
})

it('pins the admin application audience for both GETs before migrating D1', async () => {
  const probe = vi.fn(async (url: URL) => hybridResult(url.pathname))
  await checkAdmin(relay, signal, adminAudience, probe, origin)
  expect(probe.mock.calls.map(([url]) => url.pathname)).toEqual(['/admin', '/admin/members'])
  await expect(checkAdmin(relay, signal, 'd'.repeat(64), probe, origin)).rejects.toThrow(/admin/)
})

it.each([
  ['/admin', 200],
  ['/admin/members', 403],
  ['/v1/sign-in', 200],
  ['/v1/session', 101],
  ['/v1/rooms', 302],
  ['/v1/pair', 500],
] as const)('refuses a wrong anonymous response on %s', async (path, status) => {
  const probe = async (url: URL) =>
    url.pathname.startsWith(path) ? { status, location } : hybridResult(url.pathname)
  await expect(checkHybrid(relay, signal, {}, probe, origin)).rejects.toThrow(/Expected/)
})

it('validates the Google client, redirect, grants and PKCE parameters without logging the URL', async () => {
  for (const [name, value] of [
    ['client_id', 'other.apps.googleusercontent.com'],
    ['redirect_uri', 'https://other.watch/v1/auth/callback'],
    ['response_type', 'token'],
    ['scope', 'openid email drive'],
    ['prompt', 'none'],
    ['state', ''],
    ['code_challenge_method', 'plain'],
    ['nonce', 'missing'],
    ['code_challenge', ''],
    ['client_secret', 'never-echo'],
  ] as const) {
    const target = google()
    target.searchParams.set(name, value)
    const probe = async (url: URL) =>
      url.pathname === '/v1/sign-in'
        ? { status: 302, location: target.href }
        : hybridResult(url.pathname)
    await expect(checkHybrid(relay, signal, { clientId }, probe, origin)).rejects.toThrow(
      /^Expected Google sign-in on \/v1\/sign-in$/,
    )
  }
  const target = google()
  expect(expectedGoogleLogin(target, new URL(relay))).toBe(true)
  target.searchParams.append('state', 'e'.repeat(43))
  expect(expectedGoogleLogin(target, new URL(relay))).toBe(false)
  for (const url of [
    google().href.replace('#_', ''),
    google().href.replace('accounts.google.com', 'accounts.google.com.bad.invalid'),
    google().href.replace('https://', 'https://viewer@'),
  ])
    expect(expectedGoogleLogin(new URL(url), new URL(relay))).toBe(false)
})

it('requires a private, usable Google sign-in cookie and a matching PKCE challenge', async () => {
  for (const change of [
    { cookies: [] },
    { cookies: [cookie, cookie] },
    { cookies: [cookie.replace(verifier, 'x'.repeat(43))] },
    { cookies: [cookie.replace('a'.repeat(43), 'x'.repeat(43))] },
    { cookies: [cookie.replace('b'.repeat(43), 'x'.repeat(43))] },
    { cookies: [cookie.replace('Secure', '')] },
    { cookies: [cookie.replace('HttpOnly', '')] },
    { cookies: [cookie + '; Domain=room.watch'] },
    { cookies: [cookie.replace('SameSite=Lax', 'SameSite=None')] },
    { cookies: [cookie.replace('Max-Age=600', 'Max-Age=0')] },
    { cookies: [cookie.replace('Path=/', 'Path=/login')] },
    { cacheControl: 'public' },
    { referrerPolicy: 'unsafe-url' },
  ]) {
    const probe = async (url: URL) => ({
      ...hybridResult(url.pathname),
      ...(url.pathname === '/v1/sign-in' ? change : {}),
    })
    await expect(checkHybrid(relay, signal, { clientId }, probe, origin)).rejects.toThrow(
      /^Expected Google sign-in on \/v1\/sign-in$/,
    )
  }
})
