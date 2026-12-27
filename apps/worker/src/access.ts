import { parseConfig, type AccessConfig } from './access-config'

export interface AccessEnv {
  SAMECOUCH_ACCESS?: string
  SAMECOUCH_LOCAL?: string
}

export interface Lease {
  revision: string
  until: number
}

export function local(env: AccessEnv, url: URL) {
  return (
    env.SAMECOUCH_LOCAL === '1' &&
    env.SAMECOUCH_ACCESS === undefined &&
    url.protocol === 'http:' &&
    url.hostname === '127.0.0.1'
  )
}

// Access mediates the hostname before the Worker. Only the runtime's validated
// context can establish identity. Neither an email header nor a JWT alone can.
export interface Identity {
  readonly aud: string
  getIdentity(): Promise<{ email?: string } | undefined>
}

export async function authorize(
  request: Request,
  config: AccessConfig,
  access?: Identity,
): Promise<Lease | undefined> {
  if (
    !access ||
    access.aud !== config.audience ||
    new URL(request.url).hostname !== config.hostname
  )
    return
  try {
    const identity = await access.getIdentity()
    if (!identity?.email || !config.emails.includes(identity.email.toLowerCase())) return
    // The Access assertion can only shorten the lifetime of a verified session.
    // The outer policy also rejects expired cookies on every new upgrade.
    const payload = request.headers.get('Cf-Access-Jwt-Assertion')?.split('.')[1]
    if (!payload) return
    const { exp } = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/'))) as {
      exp?: unknown
    }
    const now = Date.now()
    if (typeof exp !== 'number' || !Number.isSafeInteger(exp) || exp * 1000 <= now) return
    return { revision: config.revision, until: Math.min(exp * 1000, now + 86_400_000) }
  } catch {
    return
  }
}

// Parse the policy once per object wakeup, outside the message loop.
export function leaseValidator(env: AccessEnv) {
  const dev = env.SAMECOUCH_LOCAL === '1' && env.SAMECOUCH_ACCESS === undefined
  const revision = parseConfig(env.SAMECOUCH_ACCESS)?.revision
  return (lease?: Lease) =>
    dev
      ? !lease
      : !!revision &&
        !!lease &&
        lease.revision === revision &&
        Number.isSafeInteger(lease.until) &&
        lease.until > Date.now()
}

export function signedIn(listing: string) {
  return new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>SameCouch</title><style>body{font:16px/1.5 system-ui;color:#202523;max-width:30rem;margin:15vh auto;padding:1.5rem}h1{font-size:1.3rem}a{color:inherit}</style>' +
      '<main><h1>Signed in to SameCouch</h1><p>Return to your video and open SameCouch in the toolbar.</p>' +
      '<a href="https://chromewebstore.google.com/detail/' +
      listing +
      '">Install for Chrome</a></main></html>',
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    },
  )
}
