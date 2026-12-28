import type { Response } from 'miniflare'
import { expect, onTestFinished } from 'vitest'
import { localIdentity, site } from './local-identity'
export { owner, site } from './local-identity'

export const origin = 'chrome-extension://' + 'c'.repeat(32)
export function cookie(response: Response, name = '__Host-sc-session') {
  return (
    response.headers
      .getSetCookie()
      .find((line) => line.startsWith(name + '=') && !line.startsWith(name + '=;'))
      ?.split(';')[0] ?? ''
  )
}

export async function hybrid(adminEmail?: string) {
  const { mf, db, google, request } = await localIdentity(adminEmail)
  onTestFinished(() => mf.dispose())
  function form(path: string, fields: string | Record<string, string>, session = '', from = site) {
    return request(path, {
      method: 'POST',
      headers: {
        Origin: from,
        Cookie: session,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: typeof fields === 'string' ? fields : new URLSearchParams(fields).toString(),
    })
  }

  type Account = Parameters<typeof google.callback>[1]
  async function begin(account: Account, extra = '') {
    const start = await request('/v1/sign-in', { headers: { Cookie: extra } })
    expect(start.status).toBe(302)
    const callback = new URL(google.callback(start.headers.get('Location')!, account))
    expect(callback.origin).toBe(site)
    expect(callback.pathname).toBe('/v1/auth/callback')
    const flow = cookie(start, '__Host-sc-google')
    expect(Boolean(flow)).toBe(true)
    const Cookie = [flow, extra].filter(Boolean).join('; ')
    return () => request(callback.pathname + callback.search, { headers: { Cookie } })
  }
  async function login(account: Account, extra?: string) {
    const finish = await begin(account, extra)
    return finish()
  }
  function socket(path: string, session = '', from = origin) {
    return request(path, { headers: { Cookie: session, Origin: from, Upgrade: 'websocket' } })
  }
  return { mf, db, request, form, begin, login, socket }
}
