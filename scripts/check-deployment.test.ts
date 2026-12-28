import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as artifacts from './artifacts'
import { checkDeployment } from './check-deployment'
import { checkAccess, checkHybrid } from './check-access'
import { releaseConfig } from './release-config'

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => undefined) }))
vi.mock(import('./check-access'), async (original) => ({
  ...(await original()),
  checkAccess: vi.fn(async () => undefined),
  checkHybrid: vi.fn(async () => undefined),
}))
beforeEach(() => {
  vi.stubEnv('SAMECOUCH_AUTH_MODE', '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

const config = releaseConfig({
  SAMECOUCH_BUILD: 'store',
  SAMECOUCH_RELAY_ORIGIN: 'wss://rooms.watch',
  SAMECOUCH_JOIN_ORIGIN: 'https://join.watch',
  SAMECOUCH_EXTENSION_ID: 'abcdefghijklmnop'.repeat(2),
})
const invite = '/j/' + 'A'.repeat(43)
const headers = {
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; connect-src 'none'; object-src 'none'",
}

function deployment() {
  const pages = new Map([
    ['index.html', Buffer.from('Landing page')],
    ['privacy.html', Buffer.from('Privacy policy')],
    ['assets/style-123.css', Buffer.from('body {}')],
    ['assets/index-456.js', Buffer.from('install()')],
    ['couch.svg', Buffer.from('<svg/>')],
    ['_headers', Buffer.from('/*')],
    ['_redirects', Buffer.from('/j/* /index.html 200')],
  ])
  const validate = vi.spyOn(artifacts, 'validatePages').mockResolvedValue(pages)
  const archive = vi.spyOn(artifacts, 'validateStoreArchive')
  const request = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    if (url.href === 'https://rooms.watch/health') return Response.json({ ok: true })
    const path = url.pathname
    const file =
      path === '/' || path === invite
        ? 'index.html'
        : path === '/privacy'
          ? 'privacy.html'
          : path.slice(1)
    return new Response(pages.get(file), { headers })
  })
  return { pages, validate, archive, request }
}

describe('public deployment check', () => {
  it('checks the relay, canonical HTML routes and every public asset without any real room or ZIP', async () => {
    const { pages, validate, archive, request } = deployment()
    expect(await checkDeployment(config, { request })).toBe(pages)
    expect(validate).toHaveBeenCalledExactlyOnceWith(config)
    expect(archive).not.toHaveBeenCalled()
    expect(checkAccess).toHaveBeenCalledWith(config.relay, expect.any(AbortSignal))
    expect(request.mock.calls.map(([url]) => String(url)).sort()).toEqual(
      [
        'https://rooms.watch/health',
        ...[
          '/',
          invite,
          '/privacy',
          '/assets/index-456.js',
          '/assets/style-123.css',
          '/couch.svg',
        ].map((path) => config.join + path),
      ].sort(),
    )
    for (const [, options] of request.mock.calls) {
      expect(options).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) })
    }
  })

  it('requires the selected login and owner application when checking a hybrid deployment', async () => {
    const { request } = deployment()
    const audience = 'b'.repeat(64)
    const clientId = 'example.apps.googleusercontent.com'
    vi.stubEnv('SAMECOUCH_AUTH_MODE', 'hybrid')
    vi.stubEnv('SAMECOUCH_ADMIN_AUD', audience)
    vi.stubEnv('SAMECOUCH_GOOGLE_CLIENT_ID', clientId)
    await checkDeployment(config, { request })
    expect(checkHybrid).toHaveBeenCalledExactlyOnceWith(config.relay, expect.any(AbortSignal), {
      audience,
      clientId,
    })
    expect(checkAccess).not.toHaveBeenCalled()
  })

  it('supports an extension-only release without access to private identity settings', async () => {
    vi.stubEnv('SAMECOUCH_AUTH_MODE', 'hybrid')
    vi.stubEnv('SAMECOUCH_ADMIN_AUD', undefined)
    vi.stubEnv('SAMECOUCH_GOOGLE_CLIENT_ID', undefined)
    const { request } = deployment()
    await checkDeployment(config, { request })
    expect(checkHybrid).toHaveBeenCalledExactlyOnceWith(config.relay, expect.any(AbortSignal), {
      audience: undefined,
      clientId: undefined,
    })
  })

  it.each([
    ['', ''],
    ['c'.repeat(64), undefined],
    [undefined, 'example.apps.googleusercontent.com'],
  ])(
    'rejects incomplete identity checks before contacting production %#',
    async (audience, clientId) => {
      vi.stubEnv('SAMECOUCH_AUTH_MODE', 'hybrid')
      vi.stubEnv('SAMECOUCH_ADMIN_AUD', audience)
      vi.stubEnv('SAMECOUCH_GOOGLE_CLIENT_ID', clientId)
      const { request } = deployment()
      await expect(checkDeployment(config, { request })).rejects.toThrow(/audience/)
      expect(request).not.toHaveBeenCalled()
    },
  )

  it('rejects an unknown mode before contacting the deployment', async () => {
    const { request } = deployment()
    vi.stubEnv('SAMECOUCH_AUTH_MODE', 'hyburd')
    await expect(checkDeployment(config, { request })).rejects.toThrow('AUTH_MODE')
    expect(request).not.toHaveBeenCalled()
  })

  it('fails before contacting a host when the compiled page is invalid', async () => {
    const { validate, request } = deployment()
    validate.mockRejectedValueOnce(new Error('Invalid listing'))
    await expect(checkDeployment(config, { request, retry: true })).rejects.toThrow(/listing/)
    expect(request).not.toHaveBeenCalled()
  })

  it('requires the exact relay health response', async () => {
    const { request } = deployment()
    request.mockResolvedValueOnce(Response.json({ ok: true, other: true }))
    await expect(checkDeployment(config, { request })).rejects.toThrow(/health/)
  })

  it.each(['/', invite, '/privacy'])('requires both privacy headers at %s', async (path) => {
    for (const missing of Object.keys(headers)) {
      const { request } = deployment()
      const altered: typeof fetch = async (url, options) => {
        const response = await request(url, options)
        if (new URL(String(url)).pathname === path) response.headers.delete(missing)
        return response
      }
      await expect(checkDeployment(config, { request: altered })).rejects.toThrow(
        new RegExp(missing, 'i'),
      )
    }
  })

  it('rechecks all routes after receiving stale bytes without reloading the local build', async () => {
    const { request, validate } = deployment()
    let stale = true
    const updating: typeof fetch = async (url, options) => {
      const response = await request(url, options)
      if (stale && String(url).endsWith('/assets/index-456.js')) {
        stale = false
        return new Response('old bundle')
      }
      return response
    }
    await checkDeployment(config, { request: updating, retry: true })
    expect(validate).toHaveBeenCalledTimes(1)
    expect(request.mock.calls.filter(([url]) => String(url).endsWith('/health'))).toHaveLength(2)
    expect(delay).toHaveBeenCalledWith(5_000, undefined, { signal: expect.any(AbortSignal) })
  })

  it('eventually fails on a persistent byte mismatch even for non-UTF8 bytes', async () => {
    const { pages, request } = deployment()
    pages.set('assets/image.bin', Buffer.from([0xff]))
    const stale: typeof fetch = async (url, options) => {
      if (String(url).endsWith('/assets/image.bin')) return new Response(Uint8Array.of(0xfe))
      return request(url, options)
    }
    await expect(checkDeployment(config, { request: stale, retry: true })).rejects.toThrow(
      /image\.bin/,
    )
    expect(request.mock.calls.filter(([url]) => String(url).endsWith('/health'))).toHaveLength(12)
  })

  it('immediately rejects a redirect during propagation without following its destination', async () => {
    const { request } = deployment()
    request.mockResolvedValueOnce(Response.redirect('https://other.watch/'))
    await expect(checkDeployment(config, { request, retry: true })).rejects.toThrow(/redirect/i)
    expect(request).toHaveBeenCalledOnce()
  })

  it('shares one hard deadline across retries and aborts a stalled request', async () => {
    const { request } = deployment()
    const deadline = new AbortController()
    const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    request.mockResolvedValueOnce(new Response(null, { status: 503 }))
    request.mockImplementationOnce(async (_, options) => {
      expect(options?.signal).toBe(deadline.signal)
      deadline.abort(new Error('Timed out'))
      options?.signal?.throwIfAborted()
      throw new Error('Expected the deadline to abort the request')
    })
    await expect(checkDeployment(config, { request, retry: true })).rejects.toThrow(/timed out/i)
    expect(clock).toHaveBeenCalledExactlyOnceWith(60_000)
    expect(request).toHaveBeenCalledTimes(2)
  })
})
