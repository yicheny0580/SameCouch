// These pages live on the relay, separate from the untrusted video page and
// the static invitation site. Never interpolate browser text into a header.
export function privateHeaders() {
  return new Headers({
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  })
}

export function html(body: string, status = 200, nonce?: string) {
  const headers = privateHeaders()
  headers.set('Content-Type', 'text/html; charset=utf-8')
  // Same-origin is needed for the Origin header on native POST forms.
  headers.set('Referrer-Policy', 'same-origin')
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" +
      (nonce ? "; connect-src 'self'; script-src 'nonce-" + nonce + "'" : ''),
  )
  return new Response(body, { status, headers })
}

export function rejected(status = 403) {
  return new Response(status === 503 ? 'Try again later.' : 'Access denied.', {
    status,
    headers: privateHeaders(),
  })
}

export function redirect(path: string) {
  const headers = privateHeaders()
  headers.set('Location', path + '#_')
  return new Response(null, { status: 303, headers })
}

export function cookie(request: Request, name: string) {
  const raw = request.headers.get('Cookie') || ''
  if (raw.length > 16384) return
  const values = raw
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(name + '='))
  const token = values[0]?.slice(name.length + 1)
  if (values.length === 1 && token && /^[\w-]{43}$/.test(token)) return token
}

export function setCookie(
  response: Response,
  name: string,
  value: string,
  seconds: number,
  sameSite: 'Strict' | 'Lax' | 'None',
) {
  response.headers.append(
    'Set-Cookie',
    name +
      '=' +
      value +
      '; Path=/; HttpOnly; Secure; SameSite=' +
      sameSite +
      '; Max-Age=' +
      seconds,
  )
}

export async function digest(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('')
}

export async function form(request: Request, hostname: string) {
  if (
    request.method !== 'POST' ||
    request.headers.get('Origin') !== 'https://' + hostname ||
    !/^application\/x-www-form-urlencoded(?:;|$)/i.test(
      request.headers.get('Content-Type') || '',
    ) ||
    !request.body
  )
    return
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let body = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 2048) {
      await reader.cancel()
      return
    }
    body += decoder.decode(value, { stream: true })
  }
  const data = new URLSearchParams(body + decoder.decode())
  const names = [...data.keys()]
  if (new Set(names).size === names.length) return data
}
