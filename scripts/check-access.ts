import { createHash, randomBytes } from 'node:crypto'
import { get } from 'node:https'

interface ProbeResult {
  status?: number
  location?: string
  cookies?: string[]
  cacheControl?: string
  referrerPolicy?: string
}

// fetch() cannot send a WebSocket upgrade. Inspect the response without
// following a redirect, sending a cookie or creating a real room.
function anonymous(url: URL, signal: AbortSignal, upgrade: boolean) {
  return new Promise<ProbeResult>((resolve, reject) => {
    const headers = upgrade
      ? {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
          Origin: 'chrome-extension://' + 'a'.repeat(32),
        }
      : undefined
    const request = get(url, { headers, signal }, (response) => {
      response.resume()
      resolve({
        status: response.statusCode,
        location: response.headers.location,
        cookies: response.headers['set-cookie'],
        cacheControl: response.headers['cache-control'],
        referrerPolicy: response.headers['referrer-policy']?.toString(),
      })
    })
    request.on('upgrade', (_response, socket) => {
      socket.destroy()
      resolve({ status: 101 })
    })
    request.on('error', () => reject(new Error('Anonymous Access check failed.')))
  })
}

export function accessOrigin(value = process.env.SAMECOUCH_ACCESS_ORIGIN) {
  if (!value || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(value))
    throw new Error('Set SAMECOUCH_ACCESS_ORIGIN to the HTTPS Zero Trust team origin.')
  return value
}

export function expectedLogin(target: URL, relay: URL, origin: string, audience?: string) {
  return (
    target.origin === origin &&
    !target.username &&
    !target.password &&
    target.pathname === '/cdn-cgi/access/login/' + relay.hostname &&
    (!audience || target.searchParams.get('kid') === audience)
  )
}

// GitHub resolves an unset environment variable to an empty string. The
// deployed Access-only beta stays selected until an explicit cutover.
export function authMode(value?: string) {
  if (value === undefined || value === '' || value === 'access') return 'access'
  if (value === 'hybrid') return value
  throw new Error('SAMECOUCH_AUTH_MODE must be access or hybrid.')
}

const id = 'A'.repeat(43)
const sockets = [
  '/v1/session',
  '/v1/rooms/' + id,
  '/v1/pair/' + id + '/offer',
  '/v1/pair/' + id + '/request',
]
const login = '/v1/sign-in'

function httpsOrigin(relay: string) {
  const base = new URL(relay)
  base.protocol = 'https:'
  return base
}

async function accessRoutes(
  paths: string[],
  relay: string,
  signal: AbortSignal,
  probe: typeof anonymous,
  origin: string,
  audience?: string,
) {
  const base = httpsOrigin(relay)
  for (const path of paths) {
    const { status, location } = await probe(new URL(path, base), signal, sockets.includes(path))
    const target = location && URL.parse(location)
    if (status !== 302 || !target || !expectedLogin(target, base, origin, audience))
      throw new Error('Expected Cloudflare Access sign-in on ' + path)
  }
}

export function checkAccess(
  relay: string,
  signal: AbortSignal,
  probe = anonymous,
  origin = accessOrigin(),
  audience?: string,
) {
  return accessRoutes([login, ...sockets], relay, signal, probe, origin, audience)
}

export function checkAdmin(
  relay: string,
  signal: AbortSignal,
  audience: string | undefined,
  probe = anonymous,
  origin = accessOrigin(),
) {
  return accessRoutes(['/admin', '/admin/members'], relay, signal, probe, origin, audience)
}

export function expectedGoogleLogin(target: URL, relay: URL, clientId?: string) {
  const params = target.searchParams
  const client = params.get('client_id') ?? ''
  return (
    target.origin === 'https://accounts.google.com' &&
    !target.username &&
    !target.password &&
    target.pathname === '/o/oauth2/v2/auth' &&
    target.hash === '#_' &&
    params.size === 9 &&
    /^[a-zA-Z0-9_-]+[.]apps[.]googleusercontent[.]com$/.test(client) &&
    (clientId === undefined || client === clientId) &&
    params.get('redirect_uri') === 'https://' + relay.host + '/v1/auth/callback' &&
    params.get('response_type') === 'code' &&
    params.get('scope') === 'openid email' &&
    params.get('prompt') === 'select_account' &&
    params.get('code_challenge_method') === 'S256' &&
    ['state', 'nonce', 'code_challenge'].every((key) => /^[\w-]{43}$/.test(params.get(key) ?? ''))
  )
}

// The callback needs the matching state, nonce and verifier. Check the
// short-lived cookie in memory without recording it or contacting Google.
function googleCookie(response: ProbeResult, target: URL) {
  if (
    !response.cacheControl?.split(/,\s*/).includes('no-store') ||
    response.referrerPolicy !== 'no-referrer'
  )
    return false
  const cookies = response.cookies?.filter((cookie) => cookie.startsWith('__Host-sc-google='))
  if (cookies?.length !== 1) return false
  const [flow, ...attributes] = cookies[0]!.split(/;\s*/)
  const required = ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=600']
  if (attributes.length !== required.length || !required.every((key) => attributes.includes(key)))
    return false
  const match = /^__Host-sc-google=\d{10}\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})$/.exec(flow ?? '')
  return (
    match &&
    match[1] === target.searchParams.get('state') &&
    match[2] === target.searchParams.get('nonce') &&
    createHash('sha256').update(match[3]!).digest('base64url') ===
      target.searchParams.get('code_challenge')
  )
}

export async function checkHybrid(
  relay: string,
  signal: AbortSignal,
  pins: { audience?: string; clientId?: string },
  probe = anonymous,
  origin = accessOrigin(),
) {
  await checkAdmin(relay, signal, pins.audience, probe, origin)
  const base = httpsOrigin(relay)
  const response = await probe(new URL(login, base), signal, false)
  const target = response.location && URL.parse(response.location)
  if (
    response.status !== 302 ||
    !target ||
    !expectedGoogleLogin(target, base, pins.clientId) ||
    !googleCookie(response, target)
  )
    throw new Error('Expected Google sign-in on ' + login)
  for (const path of sockets) {
    const result = await probe(new URL(path, base), signal, true)
    if (result.status !== 403 || result.location !== undefined)
      throw new Error('Expected anonymous WebSocket denial on ' + path)
  }
}
