import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { beginGoogle, clearGoogleCookie, finishGoogle, matchesGoogleFlow } from '../src/google'
import { fakeGoogle } from './fake-google'

const provider = fakeGoogle()
const config = {
  hostname: 'relay.example.invalid',
  clientId: provider.clientId,
  clientSecret: provider.clientSecret,
}
const site = 'https://' + config.hostname
const login = site + '/v1/sign-in'
const callback = site + '/v1/auth/callback'
const issuer = 'https://accounts.google.com'
const subject = randomUUID()
const workspaceEmail = 'viewer@example.invalid'
const now = () => Math.floor(Date.now() / 1000)

async function flow(claims: Record<string, unknown> = {}, invalidSignature = false) {
  const response = await beginGoogle(new Request(login), config)
  const target = new URL(response.headers.get('Location')!)
  const params = target.searchParams
  const header = response.headers.get('Set-Cookie')!
  const cookie = header.split(';')[0]!
  const query = new URL(
    provider.callback(target.href, {
      subject,
      email: workspaceEmail,
      claims,
      invalidSignature,
    }),
  ).searchParams
  const request = (value = cookie) =>
    new Request(callback + '?' + query.toString(), { headers: { Cookie: value } })
  return { response, target, params, header, cookie, query, request }
}

function google() {
  const exchange = vi.fn(async (url: string, init: RequestInit) => {
    const result = await provider.outboundService.handler(new Request(url, init))
    return Response.json(await result.json(), { status: result.status })
  })
  vi.stubGlobal('fetch', exchange)
  return exchange
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('binds the Google account chooser to one browser with no external return URL', async () => {
  const { response, target, params, header } = await flow()
  expect(response.status).toBe(302)
  expect(response.headers.get('Cache-Control')).toContain('no-store')
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(target.origin + target.pathname).toBe(issuer + '/o/oauth2/v2/auth')
  expect(target.hash).toBe('#_')
  expect(params.get('client_id')).toBe(config.clientId)
  expect(params.get('prompt')).toBe('select_account')
  expect(params.get('response_type')).toBe('code')
  expect(params.get('redirect_uri')).toBe(callback)
  expect(params.get('scope')).toBe('openid email')
  expect(params.get('code_challenge_method')).toBe('S256')
  expect(params.has('client_secret') || params.has('code_verifier')).toBe(false)
  const next = await flow()
  for (const name of ['nonce', 'state', 'code_challenge']) {
    expect(params.get(name)?.length).toBeGreaterThanOrEqual(43)
    expect(params.get(name) === next.params.get(name)).toBe(false)
  }
  for (const item of [header, clearGoogleCookie]) {
    expect(item.startsWith('__Host-')).toBe(true)
    expect(item.includes('Domain=')).toBe(false)
    for (const flag of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax'])
      expect(item.includes(flag)).toBe(true)
  }
  expect(header.includes('Max-Age=600')).toBe(true)
  expect(clearGoogleCookie).toContain('Max-Age=0')
  expect(header.split('=')[0]).toBe(clearGoogleCookie.split('=')[0])
})

it('exchanges only at Google with matching PKCE and returns only subject and verified email', async () => {
  const { cookie, request } = await flow({ email: workspaceEmail.toUpperCase() })
  const exchange = google()
  const identity = await finishGoogle(request('other=x; ' + cookie + '; session=y'), config)
  expect(identity).toEqual({ subject, email: workspaceEmail })
  const [url, init] = exchange.mock.calls[0]!
  expect(url).toBe('https://oauth2.googleapis.com/token')
  expect(init.redirect).toBe('manual')
  expect(init.signal).toBeInstanceOf(AbortSignal)
  await expect(finishGoogle(request(), config)).rejects.toThrow(/^Google sign-in failed\.$/)
})

it('accepts verified consumer Gmail without a Workspace domain', async () => {
  const email = randomUUID().replaceAll('-', '').slice(0, 26) + '@gmail.com'
  const { request, query } = await flow({ email, hd: undefined })
  query.delete('iss')
  google()
  expect(await finishGoogle(request(), config)).toEqual({ subject, email })
})

it('only lets one matching state consume the current flow, including a Google cancellation', async () => {
  const older = await flow()
  const current = await flow()
  expect(matchesGoogleFlow(older.request(current.cookie))).toBe(false)
  expect(matchesGoogleFlow(current.request(''))).toBe(false)
  expect(matchesGoogleFlow(current.request())).toBe(true)
  current.query.delete('code')
  current.query.set('error', 'access_denied')
  expect(matchesGoogleFlow(current.request())).toBe(true)
  current.query.append('state', current.query.get('state')!)
  expect(matchesGoogleFlow(current.request())).toBe(false)
  current.query.delete('state')
  expect(matchesGoogleFlow(current.request())).toBe(false)
})

it.each([
  { email_verified: false },
  { email_verified: 'true' },
  { hd: undefined },
  { hd: '' },
  { email: 'a@gmail.com.example.invalid', hd: undefined },
  { email: 'x@example.invalid\ny@example.invalid' },
  { email: undefined },
  { exp: now() - 1 },
  { iat: now() + 3600 },
  { sub: '' },
  { sub: 'a'.repeat(256) },
  { aud: 'wrong' },
  { azp: 'wrong' },
  { iss: 'https://other.example.invalid' },
  { nonce: 'wrong' },
])('rejects invalid claims without leaking provider details %#', async (claims) => {
  const { request } = await flow(claims)
  google()
  await expect(finishGoogle(request(), config)).rejects.toThrow(/^Google sign-in failed\.$/)
})

it('requires a valid signature even from a successful code exchange', async () => {
  const { request } = await flow({}, true)
  google()
  await expect(finishGoogle(request(), config)).rejects.toThrow(/^Google sign-in failed\.$/)
})

it('rejects an authorization code bound to a different PKCE verifier', async () => {
  const first = await flow()
  const second = await flow()
  first.query.set('code', second.query.get('code')!)
  const exchange = google()
  await expect(finishGoogle(first.request(), config)).rejects.toThrow(/^Google sign-in failed\.$/)
  expect(exchange).toHaveBeenCalledTimes(1)
})

it('rejects stale, absent, duplicated or cross-profile cookies before requesting a token', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { cookie, request } = await flow()
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  for (const value of [
    '',
    cookie + '; ' + cookie,
    (await flow()).cookie,
    cookie + 'x',
    'x'.repeat(16_385),
  ])
    await expect(finishGoogle(request(value), config)).rejects.toThrow(/^Google sign-in failed\.$/)
  vi.setSystemTime(Date.now() + 601_000)
  await expect(finishGoogle(request(), config)).rejects.toThrow(/^Google sign-in failed\.$/)
  expect(network).not.toHaveBeenCalled()
})

it('rejects invalid sign-in or callback destinations, errors and ambiguous parameters locally', async () => {
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  for (const target of [
    login + '?next=https://other.invalid/',
    login.replace('https:', 'http:'),
    login + '/',
  ])
    await expect(beginGoogle(new Request(target), config)).rejects.toThrow()
  await expect(beginGoogle(new Request(login, { method: 'POST' }), config)).rejects.toThrow()
  await expect(beginGoogle(new Request(login), { ...config, clientSecret: '' })).rejects.toThrow()
  for (const [name, value] of [
    ['error', 'access_denied'],
    ['iss', ''],
    ['iss', 'https://other.invalid/'],
    ['state', 'wrong'],
    ['code', ''],
    ['code', 'a'.repeat(6000)],
    ['scope', 'a'.repeat(8192)],
    ['code', null],
    ['state', null],
  ] as const) {
    const { query, request } = await flow()
    if (value === null) query.append(name, query.get(name)!)
    else query.set(name, value)
    await expect(finishGoogle(request(), config)).rejects.toThrow(/^Google sign-in failed\.$/)
  }
  const { request } = await flow()
  const req = request()
  const foreign = new Request(req.url.replace(config.hostname, 'other.invalid'), req)
  await expect(finishGoogle(foreign, config)).rejects.toThrow(/^Google sign-in failed\.$/)
  expect(network).not.toHaveBeenCalled()
})

it('discards token endpoint errors including their response body and cause', async () => {
  const { request } = await flow()
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: 'invalid_grant', error_description: randomUUID() }, { status: 400 }),
  )
  const error = await finishGoogle(request(), config).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe('Google sign-in failed.')
  expect((error as Error).cause).toBeUndefined()
})
