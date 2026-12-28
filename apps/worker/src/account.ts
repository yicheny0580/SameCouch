import type { D1Database } from '@cloudflare/workers-types'
import type { Identity } from './access'
import type { IdentityConfig } from './access-config'
import { accountPage, invitationRequiredPage, retryPage, reviewPage } from './account-view'
import { administer } from './admin'
import { beginGoogle, clearGoogleCookie, finishGoogle, matchesGoogleFlow } from './google'
import { cookie, digest, form, privateHeaders, redirect, rejected, setCookie } from './http'
import { currentSession, login, reviewCookie, sessionCookie } from './members'

async function reviewStart(request: Request, db: D1Database, hostname: string) {
  const token = (await form(request, hostname))?.get('token')
  if (!token || !/^[\w-]{43}$/.test(token)) return rejected()
  const grant = await db
    .prepare(
      `SELECT id FROM review_grant
    WHERE digest=? AND (expires_at IS NULL OR expires_at>?)`,
    )
    .bind(await digest(token), Date.now())
    .first()
  if (!grant) return rejected()
  const response = new Response(null, { status: 204, headers: privateHeaders() })
  setCookie(response, reviewCookie, token, 600, 'Lax')
  return response
}

async function callback(request: Request, db: D1Database, config: IdentityConfig) {
  // A stale tab must not cancel a newer login in the same profile.
  if (!matchesGoogleFlow(request)) return redirect('/account/retry')
  // A completed flow leaves the callback URL and discards the short-lived cookies.
  let response: Response
  try {
    const viewer = await finishGoogle(request, config)
    const session = await login(
      db,
      config.owner,
      viewer,
      cookie(request, reviewCookie),
      cookie(request, sessionCookie),
    )
    if (session) {
      response = redirect('/account')
      setCookie(response, sessionCookie, session.token, session.seconds, 'None')
    } else {
      response = redirect('/account/invite')
      setCookie(response, sessionCookie, '', 0, 'None')
    }
  } catch {
    response = redirect('/account/retry')
  }
  response.headers.append('Set-Cookie', clearGoogleCookie)
  setCookie(response, reviewCookie, '', 0, 'Lax')
  return response
}

export async function accountRoute(
  request: Request,
  db: D1Database,
  config: IdentityConfig,
  access?: Identity,
) {
  const url = new URL(request.url)
  const path = url.pathname
  const get = request.method === 'GET'
  if (get && path === '/v1/auth/callback') return callback(request, db, config)
  if (url.search) return rejected(404)
  if (path === '/admin' || path.startsWith('/admin/'))
    return administer(request, db, config, access)
  if (path === '/review') return get ? reviewPage() : reviewStart(request, db, config.hostname)
  if (path === '/account/logout') {
    if ((await form(request, config.hostname))?.get('action') !== 'logout') return rejected()
    const value = cookie(request, sessionCookie)
    if (value)
      await db
        .prepare('DELETE FROM sessions WHERE digest = ?')
        .bind(await digest(value))
        .run()
    const response = redirect('/account')
    setCookie(response, sessionCookie, '', 0, 'None')
    return response
  }
  if (!get) return rejected(405)
  if (path === '/v1/sign-in') return beginGoogle(request, config)
  if (path === '/account/invite') return invitationRequiredPage()
  if (path === '/account/retry') return retryPage()
  if (path === '/account') {
    const member = await currentSession(request, db)
    if (!member) return accountPage()
    return accountPage({ listing: config.listing, owner: member.email === config.owner })
  }
}
