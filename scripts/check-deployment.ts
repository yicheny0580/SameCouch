import { strict as assert } from 'node:assert'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { validatePages } from './artifacts'
import { authMode, checkAccess, checkHybrid } from './check-access'
import { releaseConfig } from './release-config'

type Config = ReturnType<typeof releaseConfig>
type Assets = Awaited<ReturnType<typeof validatePages>>
class UnexpectedRedirect extends Error {}

// An extension-only release has no private settings. The deployment step
// supplies both pins, even if GitHub resolved a missing secret to an empty string.
function hybridSettings() {
  if (authMode(process.env.SAMECOUCH_AUTH_MODE) === 'access') return
  const audience = process.env.SAMECOUCH_ADMIN_AUD?.trim()
  const clientId = process.env.SAMECOUCH_GOOGLE_CLIENT_ID?.trim()
  if ((audience !== undefined || clientId !== undefined) && (!audience || !clientId))
    throw new Error('Set both the admin audience and Google client ID for deployment checks.')
  return { audience, clientId }
}

async function checkServices(
  config: Config,
  assets: Assets,
  request: typeof fetch,
  signal: AbortSignal,
  hybrid: ReturnType<typeof hybridSettings>,
) {
  async function get(url: URL) {
    // Inspect redirects ourselves so they can fail immediately, even during propagation.
    const response = await request(url, { signal, redirect: 'manual', cache: 'no-store' })
    if (response.redirected || (response.status >= 300 && response.status < 400))
      throw new UnexpectedRedirect('Unexpected redirect for ' + url.pathname)
    assert.equal(response.status, 200, 'Unexpected HTTP status for ' + url.pathname)
    return response
  }

  const relay = new URL('/health', config.relay)
  relay.protocol = 'https:'
  const health = await get(relay)
  const result: unknown = await health.json().catch(() => null)
  assert(isDeepStrictEqual(result, { ok: true }), 'Unexpected relay /health response')
  if (hybrid) await checkHybrid(config.relay, signal, hybrid)
  else await checkAccess(config.relay, signal)

  for (const [file, bytes] of assets) {
    if (file === '_headers' || file === '_redirects') continue
    // Pages serves clean HTML URLs. Exercise its rewrite with no key or real invitation.
    const paths =
      file === 'index.html'
        ? ['/', '/j/' + 'A'.repeat(43)]
        : file === 'privacy.html'
          ? ['/privacy']
          : ['/' + file]
    for (const path of paths) {
      const response = await get(new URL(path, config.join))
      if (file.endsWith('.html')) {
        assert.equal(
          response.headers.get('referrer-policy'),
          'no-referrer',
          'Invalid Referrer-Policy for ' + path,
        )
        assert.match(
          response.headers.get('content-security-policy') ?? '',
          /(?:^|;)\s*connect-src\s+'none'\s*(?:;|$)/i,
          'Invalid Content-Security-Policy for ' + path,
        )
      }
      assert(
        Buffer.from(await response.arrayBuffer()).equals(bytes),
        'Deployed bytes differ for ' + path,
      )
    }
  }
}

/** The browser smoke checks once. CI can wait for the production alias to update. */
export async function checkDeployment(config: Config, { retry = false, request = fetch } = {}) {
  if (!config.production || !config.out || !config.listing)
    throw new Error('Set the Store origins and SAMECOUCH_EXTENSION_ID before checking deployment.')
  const hybrid = hybridSettings()
  const assets = await validatePages(config)
  const signal = AbortSignal.timeout(retry ? 60_000 : 20_000)
  for (let attempt = 1; ; attempt++) {
    try {
      await checkServices(config, assets, request, signal, hybrid)
      return assets
    } catch (error) {
      signal.throwIfAborted()
      if (!retry || attempt >= 12 || error instanceof UnexpectedRedirect) throw error
      await delay(5_000, undefined, { signal })
    }
  }
}

if (import.meta.main) {
  const config = releaseConfig({ ...process.env, SAMECOUCH_BUILD: 'store' })
  await checkDeployment(config, { retry: true })
  console.log(
    'Verified Worker health, authentication boundaries, landing page, invitation, privacy page and public assets.',
  )
}
