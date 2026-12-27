import { randomBytes } from 'node:crypto'
import { get } from 'node:https'

// fetch() cannot send a WebSocket upgrade. Inspect the response without
// following the login redirect, storing cookies or creating a real room.
function anonymous(url: URL, signal: AbortSignal, upgrade: boolean) {
  return new Promise<{ status?: number; location?: string }>((resolve, reject) => {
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
      resolve({ status: response.statusCode, location: response.headers.location })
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

export async function checkAccess(
  relay: string,
  signal: AbortSignal,
  probe = anonymous,
  origin = accessOrigin(),
  audience?: string,
) {
  const id = 'A'.repeat(43)
  const base = new URL(relay)
  base.protocol = 'https:'
  for (const path of [
    '/v1/sign-in',
    '/v1/session',
    '/v1/rooms/' + id,
    '/v1/pair/' + id + '/offer',
    '/v1/pair/' + id + '/request',
  ]) {
    const { status, location } = await probe(new URL(path, base), signal, path !== '/v1/sign-in')
    const target = location && URL.parse(location)
    if (status !== 302 || !target || !expectedLogin(target, base, origin, audience))
      throw new Error('Expected Cloudflare Access sign-in on ' + path)
  }
}
