import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Response } from 'miniflare'
import { expect, it, vi } from 'vitest'
import { cookie, hybrid, origin, owner } from './hybrid-fixture'

const id = 'A'.repeat(43)
const probe = '/v1/session'
const room = '/v1/rooms/' + id
const pair = '/v1/pair/' + id
const offer = pair + '/offer'
const requestCode = pair + '/request'
const otherSite = 'https://other.example.invalid'
const host = { email: owner, subject: 'owner-id' }
const viewer = { email: 'viewer@example.invalid', subject: 'viewer-id' }
const guest = { email: 'guest@example.invalid', subject: 'guest-id' }
const reviewCookie = '__Host-sc-review'
type Fixture = Awaited<ReturnType<typeof hybrid>>

function expectCookie(response: Response, name: string, sameSite: string) {
  const line = response.headers.getSetCookie().find((value) => value.startsWith(name + '='))
  const attributes = line?.split('; ').slice(1) ?? []
  expect(attributes).toEqual(
    expect.arrayContaining(['Path=/', 'HttpOnly', 'Secure', 'SameSite=' + sameSite]),
  )
  expect(attributes.some((item) => item.startsWith('Domain='))).toBe(false)
  expect(attributes.some((item) => /^Max-Age=[1-9]\d*$/.test(item))).toBe(true)
  const value = cookie(response, name)
  expect(/^[\w-]{43}$/.test(value.slice(name.length + 1))).toBe(true)
  return value
}

function expectRedirect(response: Response, destination: string) {
  expect(response.status).toBe(303)
  expect(response.headers.get('Cache-Control')).toContain('no-store')
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(response.headers.get('Location')).toBe(destination + '#_')
  for (const name of ['__Host-sc-google', reviewCookie]) {
    expect(
      response.headers
        .getSetCookie()
        .some((line) => line.startsWith(name + '=;') && line.includes('Max-Age=0')),
    ).toBe(true)
  }
}

function signedIn(response: Response) {
  expectRedirect(response, '/account')
  return expectCookie(response, '__Host-sc-session', 'None')
}

function denied(response: Response, destination = '/account/invite') {
  expectRedirect(response, destination)
  expect(Boolean(cookie(response))).toBe(false)
}

async function open(response: Response, expected: string) {
  expect(response.status).toBe(101)
  const ws = response.webSocket!
  const first = new Promise<string>((resolve, reject) => {
    ws.addEventListener('message', (event) => resolve(String(event.data)), { once: true })
    ws.addEventListener('close', () => reject(new Error('No initial frame')), { once: true })
  })
  ws.accept()
  const data = await first
  expect(data === 'ready' ? data : JSON.parse(data).type).toBe(expected)
  return ws
}

it('requires a member session on every upgrade even with an owner Access identity', async () => {
  const { request } = await hybrid(owner)
  const page = await request('/account')
  expect(page.status).toBe(200)
  const body = await page.text()
  expect(body).toContain('href="/v1/sign-in"')
  expect(body).not.toContain('href="/admin"')
  for (const path of [probe, room, offer, requestCode]) {
    const response = await request(path, {
      headers: {
        Origin: origin,
        Upgrade: 'websocket',
        'Cf-Access-Authenticated-User-Email': owner,
      },
    })
    expect(response.status).toBe(403)
    expect(response.webSocket).toBeNull()
  }
})

it('rejects an uninvited account and a bad Google proof without minting a session', async () => {
  const { login, db } = await hybrid()
  denied(await login(viewer))
  denied(await login({ ...host, invalidSignature: true }), '/account/retry')
  expect(await db.prepare('SELECT id FROM sessions').first()).toBeNull()
  expect(
    await db.prepare('SELECT id FROM members WHERE email = ?').bind(viewer.email).first(),
  ).toBeNull()
})

it('keeps a fixed 180-day deadline in the browser and D1, capped by membership expiry', async () => {
  const { db, login, socket } = await hybrid()
  const day = 86_400_000
  const shorter = Date.now() + 3 * day
  await db
    .prepare(
      "INSERT INTO members (id, email, status, created_at, expires_at) VALUES (?, ?, 'invited', ?, ?)",
    )
    .bind(randomUUID(), viewer.email, Date.now(), shorter)
    .run()
  for (const account of [host, viewer]) {
    const response = await login(account)
    const session = signedIn(response)
    const maxAge = response.headers
      .getSetCookie()
      .find((value) => value.startsWith('__Host-sc-session='))
      ?.match(/Max-Age=(\d+)/)?.[1]
    const row = () =>
      db
        .prepare(
          'SELECT issued_at, sessions.expires_at FROM sessions JOIN members ON members.id = member_id WHERE email = ?',
        )
        .bind(account.email)
        .first<{ issued_at: number; expires_at: number }>()
    const issued = await row()
    if (!issued) throw new Error('Missing member session')
    const deadline = account === viewer ? shorter : issued.issued_at + 180 * day
    expect(issued.expires_at).toBe(deadline)
    expect(Number(maxAge)).toBe(Math.ceil((deadline - issued.issued_at) / 1000))
    await db
      .prepare('UPDATE members SET expires_at = NULL WHERE email = ?')
      .bind(account.email)
      .run()
    await open(await socket(probe, session), 'ready')
    expect(await row()).toEqual(issued)
  }
})

it('logs the owner in once per code and gates the account, room and pairing sockets', async () => {
  const { begin, request, socket, db } = await hybrid()
  const finish = await begin(host)
  const session = signedIn(await finish())
  denied(await finish(), '/account/retry')
  const stored = await db
    .prepare('SELECT id, digest FROM sessions')
    .first<{ id: string; digest: string }>()
  const token = session.split('=')[1]!
  expect(stored?.digest === createHash('sha256').update(token).digest('hex')).toBe(true)
  expect(stored?.id === token).toBe(false)
  const account = await request('/account', { headers: { Cookie: session } })
  expect(account.status).toBe(200)
  expect(account.headers.get('Cache-Control')).toContain('no-store')
  expect(account.headers.get('X-Frame-Options')).toBe('DENY')
  const page = await account.text()
  expect(page.includes(token)).toBe(false)
  expect(page).toContain('href="/admin"')
  expect(page).toContain('action="/account/logout"')
  expect(page).not.toContain('toolbar')
  expect((await socket(probe, session, otherSite)).status).toBe(403)
  expect((await socket(probe, session + '; ' + session)).status).toBe(403)
  await open(await socket(probe, session), 'ready')
  const hostRoom = await open(await socket(room, session), 'challenge')
  const inviter = await open(await socket(offer, session), 'ready')
  const receiver = await open(await socket(requestCode, session), 'ready')
  for (const ws of [hostRoom, inviter, receiver]) ws.close()
})

it('rotates a profile on verified sign-in and retires it when switching to an uninvited account', async () => {
  const { login, socket } = await hybrid()
  const first = signedIn(await login(host))
  const invalid = await login({ ...viewer, invalidSignature: true }, first)
  denied(invalid, '/account/retry')
  expect(invalid.headers.getSetCookie().some((line) => line.startsWith('__Host-sc-session='))).toBe(
    false,
  )
  await open(await socket(probe, first), 'ready')

  const second = signedIn(await login(host, first))
  expect(second === first).toBe(false)
  expect((await socket(probe, first)).status).toBe(403)
  await open(await socket(probe, second), 'ready')

  const switched = await login(viewer, second)
  denied(switched)
  expect(
    switched.headers
      .getSetCookie()
      .some((line) => line.startsWith('__Host-sc-session=;') && line.includes('Max-Age=0')),
  ).toBe(true)
  expect((await socket(probe, second)).status).toBe(403)
})

it('binds an invitation to its first Google subject and revokes only the signed-out profile', async () => {
  const { db, login, socket, form } = await hybrid()
  await db
    .prepare("INSERT INTO members (id, email, status, created_at) VALUES (?, ?, 'invited', ?)")
    .bind(randomUUID(), viewer.email, Date.now())
    .run()
  const first = signedIn(await login(viewer))
  denied(await login({ ...viewer, subject: 'different-id' }))
  const second = signedIn(await login(viewer))
  expect(first === second).toBe(false)
  const logout = '/account/logout'
  const fields = { action: 'logout' }
  expect((await form(logout, fields, first, otherSite)).status).toBe(403)
  expect((await form(logout, 'action=logout&action=logout', first)).status).toBe(403)
  await open(await socket(probe, first), 'ready')
  const result = await form(logout, fields, first)
  expect(result.status).toBe(303)
  expect(result.headers.get('Set-Cookie')).toContain('Max-Age=0')
  for (const path of [probe, room, offer, requestCode])
    expect((await socket(path, first)).status).toBe(403)
  await open(await socket(probe, second), 'ready')
  await db
    .prepare("UPDATE members SET status = 'suspended' WHERE email = ?")
    .bind(viewer.email)
    .run()
  expect((await socket(probe, second)).status).toBe(403)
  denied(await login(viewer))
})

async function grant(db: Fixture['db']) {
  const token = randomBytes(32).toString('base64url')
  const digest = createHash('sha256').update(token).digest('hex')
  await db
    .prepare('INSERT INTO review_grant (slot, id, digest) VALUES (1, ?, ?)')
    .bind(randomUUID(), digest)
    .run()
  return token
}

it('preserves the newer review login when an older Google tab returns first', async () => {
  const { mf, db, begin, request, form } = await hybrid()
  const older = await request('/v1/sign-in')
  const state = new URL(older.headers.get('Location')!).searchParams.get('state')!
  const pending = cookie(await form('/review', { token: await grant(db) }), reviewCookie)

  // Both tabs send the latest cookie from the same Chrome profile.
  const capture = vi.spyOn(mf, 'dispatchFetch')
  const finish = await begin(viewer, pending)
  const newer = await capture.mock.results[0]!.value
  capture.mockRestore()
  const Cookie = cookie(newer, '__Host-sc-google') + '; ' + pending
  const stale = await request('/v1/auth/callback?error=access_denied&state=' + state, {
    headers: { Cookie },
  })
  expect(stale.status).toBe(303)
  expect(stale.headers.get('Location')).toBe('/account/retry#_')
  expect(stale.headers.has('Set-Cookie')).toBe(false)
  signedIn(await finish())
})

it('requires a current review grant at both the same-origin POST and Google callback', async () => {
  const { db, request, form, login, socket } = await hybrid()
  const token = await grant(db)
  const page = await request('/review')
  expect(page.status).toBe(200)
  expect(page.headers.get('Cache-Control')).toContain('no-store')
  const body = await page.text()
  const nonce = /<script nonce="([\w-]+)">/.exec(body)?.[1]
  expect(nonce).toBeTruthy()
  expect(page.headers.get('Content-Security-Policy')).toContain("script-src 'nonce-" + nonce + "'")
  expect(body.includes(token)).toBe(false)
  expect((await request('/review?token=invalid')).status).toBe(404)
  for (const result of [
    await form('/review', { token }, '', otherSite),
    await form('/review', { token: randomBytes(32).toString('base64url') }),
    await form('/review', 'token=' + token + '&token=' + token),
  ]) {
    expect(result.status).toBe(403)
    expect(Boolean(cookie(result, reviewCookie))).toBe(false)
  }
  const valid = await form('/review', { token })
  expect(valid.status).toBe(204)
  const pending = expectCookie(valid, reviewCookie, 'Lax')
  expect((await socket(probe, pending)).status).toBe(403)
  await db
    .prepare('UPDATE review_grant SET expires_at = ?')
    .bind(Date.now() - 1)
    .run()
  expect((await form('/review', { token })).status).toBe(403)
  denied(await login(viewer, pending))
})

it('keeps owner and suspended accounts out of reviewer enrollment', async () => {
  const { db, form, login } = await hybrid()
  await db
    .prepare("INSERT INTO members (id, email, status, created_at) VALUES (?, ?, 'suspended', ?)")
    .bind(randomUUID(), viewer.email, Date.now())
    .run()
  const pending = expectCookie(
    await form('/review', { token: await grant(db) }),
    reviewCookie,
    'Lax',
  )
  signedIn(await login(host, pending))
  denied(await login(viewer, pending))
  expect(await db.prepare('SELECT id FROM members WHERE reviewer = 1').first()).toBeNull()
  expect(await db.prepare('SELECT slot FROM review_grant').first('slot')).toBe(1)
})

it('enrolls one new Google account across concurrent claims until manually revoked', async () => {
  const { db, form, login, socket } = await hybrid()
  const token = await grant(db)
  const pending = expectCookie(await form('/review', { token }), reviewCookie, 'Lax')
  const accounts = [viewer, guest]
  const results = await Promise.all(accounts.map((account) => login(account, pending)))
  expect(results.filter((result) => cookie(result)).length).toBe(1)
  const winner = results.findIndex((result) => cookie(result))
  const first = signedIn(results[winner]!)
  denied(results[1 - winner]!)
  const reviewer = accounts[winner]!
  expect(
    await db.prepare('SELECT google_sub, expires_at FROM members WHERE reviewer = 1').first(),
  ).toEqual({ google_sub: reviewer.subject, expires_at: null })
  expect((await form('/review', { token })).status).toBe(403)
  denied(await login(accounts[1 - winner]!, pending))
  const second = signedIn(await login(reviewer))
  for (const session of [first, second]) await open(await socket(probe, session), 'ready')
  await db.prepare('DELETE FROM members WHERE reviewer = 1').run()
  for (const session of [first, second]) expect((await socket(probe, session)).status).toBe(403)
  denied(await login(reviewer, pending))
})

async function pendingPair(socket: Fixture['socket'], session: string, partner: string) {
  const inviter = await open(await socket(offer, session), 'ready')
  const receiver = await open(await socket(requestCode, partner), 'ready')
  return async function expectCancelled() {
    // The live sender observes cancellation immediately. The idle peer's
    // underlying close handshake can finish later, after its slot is free.
    const next = new Promise<number | 'delivered'>((resolve) => {
      inviter.addEventListener('message', () => resolve('delivered'), { once: true })
      receiver.addEventListener('close', (event) => resolve(event.code), { once: true })
    })
    receiver.send(JSON.stringify({ type: 'key', x: id, y: id }))
    expect(await next).toBe(4001)
    const replacement = await open(await socket(offer, partner), 'ready')
    replacement.close()
  }
}

it('drops an idle socket at hard expiry before forwarding a pairing key', async () => {
  const { login, socket, db } = await hybrid()
  const partner = signedIn(await login(host))
  const session = signedIn(await login(host))
  const expiry = Date.now() + 1_000
  const digest = createHash('sha256').update(session.split('=')[1]!).digest('hex')
  await db.prepare('UPDATE sessions SET expires_at = ? WHERE digest = ?').bind(expiry, digest).run()
  const expectCancelled = await pendingPair(socket, session, partner)
  await delay(expiry - Date.now() + 25)
  await expectCancelled()
  expect((await socket(probe, session)).status).toBe(403)
})

it.runIf(process.env.SAMECOUCH_IDLE_TEST === '1')(
  'rechecks the signed-out recipient in D1 on the first event after the refresh interval',
  async () => {
    const { login, socket, form } = await hybrid()
    const session = signedIn(await login(host))
    const partner = signedIn(await login(host))
    const expectCancelled = await pendingPair(socket, session, partner)
    expect((await form('/account/logout', { action: 'logout' }, session)).status).toBe(303)
    await delay(30_100)
    await expectCancelled()
    await open(await socket(probe, partner), 'ready')
  },
  45_000,
)
