import { describe, expect, it, vi } from 'vitest'
import type { AccessConfig } from '../src/access-config'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))
type Identity = { aud: string; getIdentity: () => Promise<{ email?: string } | undefined> }
const { default: handler } = await vi.importActual<{
  default: {
    fetch: (
      request: Request,
      env: Record<string, unknown>,
      ctx: { access?: Identity },
    ) => Promise<Response>
  }
}>('../src/index.ts')
const email = 'me@example.invalid'
const config: AccessConfig = {
  hostname: 'relay.example.invalid',
  audience: 'b'.repeat(64),
  emails: [email],
  revision: 'c'.repeat(64),
  listing: 'abcdefghijklmnop'.repeat(2),
}
const room = '/v1/rooms/' + 'x'.repeat(43)
const pair = '/v1/pair/' + 'y'.repeat(43)
const origin = 'chrome-extension://' + 'd'.repeat(32)
const context = { aud: config.audience, getIdentity: async () => ({ email: email.toUpperCase() }) }
const exp = Math.floor(Date.now() / 1000) + 3600
const assertion = (exp: number) => 'fixture.' + btoa(JSON.stringify({ exp })) + '.fixture'

function request(
  path = room,
  options: {
    headers?: Record<string, string>
    env?: Record<string, unknown>
    access?: Identity | null
    url?: string
  } = {},
) {
  const forward = vi.fn((_url: string, _init: RequestInit) => new Response('forwarded'))
  const getByName = vi.fn((_name: string) => ({ fetch: forward }))
  const headers = {
    Origin: origin,
    Upgrade: 'websocket',
    Cookie: 'fixture',
    'Cf-Access-Authenticated-User-Email': email,
    'Cf-Access-Jwt-Assertion': assertion(exp),
    'X-SameCouch-Lease': 'untrusted',
    ...options.headers,
  }
  const response = handler.fetch(
    new Request((options.url ?? 'https://' + config.hostname) + path, { headers }),
    { ROOMS: { getByName }, SAMECOUCH_ACCESS: JSON.stringify(config), ...options.env },
    { access: options.access === null ? undefined : (options.access ?? context) },
  )
  return { response, getByName, forward }
}

describe('Worker access boundary', () => {
  it.each([room, pair + '/offer', pair + '/request', '/v1/session', '/v1/sign-in'])(
    'ignores caller-supplied identity and lease headers on %s',
    async (path) => {
      const { response, getByName } = request(path, { access: null })
      expect((await response).status).toBe(403)
      expect(getByName).not.toHaveBeenCalled()
    },
  )
  it.each([room, pair + '/offer', pair + '/request'])(
    'only forwards a bounded lease on %s',
    async (path) => {
      const { response, forward } = request(path)
      expect(await (await response).text()).toBe('forwarded')
      const headers = new Headers(forward.mock.calls[0]![1].headers)
      expect([...headers.keys()].sort()).toEqual(['upgrade', 'x-samecouch-lease'])
      expect(JSON.parse(headers.get('X-SameCouch-Lease')!)).toEqual({
        revision: config.revision,
        until: exp * 1000,
      })
    },
  )
  it.each<NonNullable<Parameters<typeof request>[1]>>([
    { access: { ...context, aud: 'other' } },
    { access: { ...context, getIdentity: async () => ({ email: 'other@example.invalid' }) } },
    { access: { ...context, getIdentity: async () => undefined } },
    {
      access: {
        ...context,
        getIdentity: async () => {
          throw new Error('identity unavailable')
        },
      },
    },
    { headers: { Origin: 'https://unrelated.example.invalid' } },
    { headers: { Origin: '' } },
    { headers: { 'Cf-Access-Jwt-Assertion': assertion(1) } },
    { headers: { 'Cf-Access-Jwt-Assertion': 'malformed' } },
  ])(
    'rejects incorrect origin, stale cookies, unknown identities and provider failures %#',
    async (options) => {
      const { response, getByName } = request(room, options)
      expect((await response).status).toBe(403)
      expect(getByName).not.toHaveBeenCalled()
    },
  )
  it('returns a private confirmation with no identity, credentials or invitation', async () => {
    const response = await request('/v1/sign-in', { headers: { Origin: '' } }).response
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    const html = await response.text()
    expect(html).toContain('https://chromewebstore.google.com/detail/' + config.listing)
    expect(html).not.toContain(email)
    expect(html).not.toContain('fixture')
    expect((await request('/v1/sign-in?next=other').response).status).toBe(404)
    expect((await request('/health', { access: null }).response).status).toBe(200)
  })
  it.each([
    { SAMECOUCH_AUTH_MODE: 'unknown' },
    { SAMECOUCH_AUTH_MODE: 'hybrid' },
    { SAMECOUCH_AUTH_MODE: 'hybrid', SAMECOUCH_IDENTITY: '{}', MEMBERS: {} },
    { SAMECOUCH_IDENTITY: 'invalid' },
    { MEMBERS: {} },
  ])('fails closed with a retained legacy secret and an incomplete rollout %#', async (env) => {
    for (const path of ['/health', '/admin', room]) {
      const { response, getByName } = request(path, { env })
      expect((await response).status).toBe(503)
      expect(getByName).not.toHaveBeenCalled()
    }
  })

  it('requires explicit local mode and a loopback request, and rejects misconfigured deployments', async () => {
    const url = 'http://127.0.0.1:8787'
    const env = { SAMECOUCH_ACCESS: undefined, SAMECOUCH_LOCAL: '1' }
    for (const options of [
      { env },
      { env: { ...env, SAMECOUCH_LOCAL: undefined }, url },
      { url: 'https://other.invalid' },
      { env: { ...env, SAMECOUCH_ACCESS: '{}' }, url },
      { url },
      { env: { SAMECOUCH_ACCESS: '' } },
    ])
      expect((await request(room, options).response).status).toBe(503)
    expect((await request(room, { url, env, access: null }).response).status).toBe(200)
  })
})
