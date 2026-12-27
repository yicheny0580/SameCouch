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

export async function checkAccess(relay: string, signal: AbortSignal, probe = anonymous) {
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
    if (
      status !== 302 ||
      !target ||
      target.protocol !== 'https:' ||
      target.username ||
      target.password ||
      !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(target.host) ||
      !target.pathname.startsWith('/cdn-cgi/access/login/' + base.hostname)
    )
      throw new Error('Expected Cloudflare Access sign-in on ' + path)
  }
}
