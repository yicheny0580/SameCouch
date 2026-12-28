import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { cookie, hybrid, owner, site } from './hybrid-fixture'

const member = { email: 'guest@example.invalid', subject: 'guest-id' }
const route = '/admin/members'
const adminCookie = '__Host-sc-admin'
const requestHeaders = (seconds = 600) => ({
  'Cf-Access-Jwt-Assertion':
    'fixture.' +
    btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds })) +
    '.fixture',
})

async function panel() {
  const runtime = await hybrid(owner)
  const { request, db } = runtime
  const read = () => request('/admin', { headers: requestHeaders() })
  const page = await read()
  expect(page.status).toBe(200)
  const Cookie = cookie(page, adminCookie)
  expect(Boolean(Cookie)).toBe(true)
  const csrf = Cookie.split('=')[1]!
  expect((await page.text()).includes('name="csrf" value="' + csrf + '"')).toBe(true)
  function submit(
    fields: Record<string, string>,
    options: { session?: string; from?: string; duplicate?: boolean; expired?: boolean } = {},
  ) {
    return request(route, {
      method: 'POST',
      headers: {
        ...requestHeaders(options.expired ? -10 : 600),
        Origin: options.from ?? site,
        Cookie: options.session ?? Cookie,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body:
        new URLSearchParams({ csrf, ...fields }).toString() +
        (options.duplicate ? '&action=invite' : ''),
    })
  }
  async function target(email = member.email) {
    const row = await db
      .prepare('SELECT id,version FROM members WHERE email=?')
      .bind(email)
      .first<{ id: string; version: number }>()
    if (!row) throw new Error('Missing member')
    return { id: row.id, version: String(row.version) }
  }
  return { ...runtime, read, submit, target }
}

it.each([undefined, member.email])(
  'keeps management independent of a valid member cookie and untrusted identity headers %#',
  async (email) => {
    const { request, login } = await hybrid(email)
    const Cookie = cookie(await login({ email: owner, subject: 'owner-id' }))
    expect(Boolean(Cookie)).toBe(true)
    for (const path of ['/admin', '/admin/', route]) {
      const response = await request(path, {
        headers: { ...requestHeaders(), Cookie, 'Cf-Access-Authenticated-User-Email': owner },
      })
      expect(response.status).toBe(403)
      expect(await response.text()).not.toContain(owner)
    }
  },
)

it('requires live Access and a single origin-bound form with a matching admin cookie', async () => {
  const { db, submit, request, read } = await panel()
  const page = await read()
  expect(page.headers.get('Cache-Control')).toContain('no-store')
  expect(page.headers.get('Set-Cookie')).toContain('SameSite=Strict')
  expect(page.headers.get('Content-Security-Policy')).toContain("form-action 'self'")
  expect((await request('/admin')).status).toBe(403)
  expect((await request('/admin', { headers: requestHeaders(-5) })).status).toBe(403)
  const add = { action: 'invite', email: member.email, expiry: '' }
  for (const options of [
    { expired: true },
    { session: '' },
    { from: 'https://unrelated.example.invalid' },
    { duplicate: true },
  ]) {
    expect((await submit(add, options)).status).toBe(403)
  }
  expect((await submit({ ...add, csrf: 'invalid' })).status).toBe(403)
  expect((await submit({ ...add, email: 'a'.repeat(2048) })).status).toBe(403)
  expect(await db.prepare('SELECT count(*) AS n FROM members').first('n')).toBe(1)
})

it('refuses stale, invalid and self-targeted mutations without changing sessions or history', async () => {
  const { submit, target, db, login } = await panel()
  const add = { action: 'invite', email: member.email, expiry: '' }
  for (const expiry of ['2000-01-01', '2098-02-30', '2099-12-31Z']) {
    expect((await submit({ ...add, expiry })).status).toBe(400)
  }
  expect((await submit({ ...add, email: '<script>' })).status).toBe(400)
  expect((await submit({ ...add, email: owner })).status).toBe(409)
  expect((await submit({ ...add, email: member.email.toUpperCase() })).status).toBe(303)
  expect((await submit(add)).status).toBe(409)
  const pending = await target()
  await login(member)
  const current = await target()
  const root = await target(owner)
  for (const action of ['suspend', 'revoke', 'remove', 'expiry', 'resume']) {
    for (const row of [root, pending]) {
      expect((await submit({ action, ...row, confirm: 'yes', expiry: '2098-01-01' })).status).toBe(
        409,
      )
    }
  }
  expect((await submit({ action: 'remove', ...current })).status).toBe(400)
  expect(await db.prepare('SELECT count(*) AS n FROM sessions').first('n')).toBe(1)
  expect(await db.prepare('SELECT count(*) AS n FROM membership_events').first('n')).toBe(2)
  expect(await target(owner)).toEqual(root)
  expect(await target()).toEqual(current)
})

it('enrolls, suspends, restores, expires, revokes and removes a member with two profiles', async () => {
  const { submit, target, db, login, socket, read } = await panel()
  async function edit(action: string, extra: Record<string, string> = {}) {
    const result = await submit({ action, ...(await target()), ...extra })
    expect(result.status).toBe(303)
    expect(result.headers.get('Location')).toBe('/admin#_')
  }
  expect(
    (await submit({ action: 'invite', email: member.email, expiry: '2099-06-30' })).status,
  ).toBe(303)
  const expiry = () =>
    db
      .prepare('SELECT expires_at FROM members WHERE email=?')
      .bind(member.email)
      .first('expires_at')
  expect(await expiry()).toBe(Date.parse('2099-06-30T23:59:59.999Z'))
  await edit('suspend')
  expect(cookie(await login(member))).toBe('')
  await edit('resume')
  await edit('expiry', { expiry: '' })
  expect(await expiry()).toBeNull()
  const first = cookie(await login(member))
  const second = cookie(await login(member))
  expect(Boolean(first && second && first !== second)).toBe(true)
  expect(await (await read()).text()).toContain('2 sessions')
  await edit('revoke')
  for (const Cookie of [first, second])
    expect((await socket('/v1/session', Cookie)).status).toBe(403)
  const third = cookie(await login(member))
  await edit('suspend')
  expect((await socket('/v1/session', third)).status).toBe(403)
  expect(cookie(await login(member))).toBe('')
  await edit('resume')
  expect(cookie(await login({ ...member, subject: 'different-id' }))).toBe('')
  expect(Boolean(cookie(await login(member)))).toBe(true)
  await edit('remove', { confirm: 'yes' })
  expect(await db.prepare('SELECT count(*) AS n FROM sessions').first('n')).toBe(0)
  expect(cookie(await login(member))).toBe('')
  expect(await db.prepare('SELECT count(*) AS n FROM members').first('n')).toBe(1)
})

it('shows a review link once, permits revocation and keeps one reviewer until removal', async () => {
  const { submit, read, db, form, login, target } = await panel()
  async function grant() {
    const page = await submit({ action: 'create-review' })
    expect(page.status).toBe(200)
    const link = /\/review#([\w-]{43})/.exec(await page.text())?.[1]
    if (!link) throw new Error('No review link')
    const row = await db
      .prepare('SELECT id,digest FROM review_grant')
      .first<{ id: string; digest: string }>()
    expect(row?.digest === createHash('sha256').update(link).digest('hex')).toBe(true)
    expect((await (await read()).text()).includes(link)).toBe(false)
    return { token: link, id: row!.id }
  }
  const first = await grant()
  expect((await submit({ action: 'create-review' })).status).toBe(409)
  expect((await submit({ action: 'revoke-review', id: first.id })).status).toBe(303)
  const second = await grant()
  expect((await submit({ action: 'revoke-review', id: first.id })).status).toBe(409)
  expect((await form('/review', { token: first.token })).status).toBe(403)
  const registration = cookie(await form('/review', { token: second.token }), '__Host-sc-review')
  expect(Boolean(cookie(await login(member, registration)))).toBe(true)
  expect(Boolean(cookie(await login(member)))).toBe(true)
  expect((await submit({ action: 'create-review' })).status).toBe(409)
  expect((await submit({ action: 'expiry', expiry: '', ...(await target()) })).status).toBe(409)
  expect((await submit({ action: 'suspend', ...(await target()) })).status).toBe(303)
  expect((await submit({ action: 'create-review' })).status).toBe(409)
  expect((await submit({ action: 'remove', ...(await target()), confirm: 'yes' })).status).toBe(303)
  expect(cookie(await login(member))).toBe('')
  await grant()
})

it('keeps a bounded activity log and discards stale records on dashboard visits', async () => {
  const { db, read } = await panel()
  const now = Date.now()
  await db
    .prepare(
      `WITH RECURSIVE events(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM events WHERE n<111)
    INSERT INTO membership_events(action,email,at) SELECT 'invite','guest'||n||'@example.invalid',? FROM events`,
    )
    .bind(now)
    .run()
  // A recent row ID with an old timestamp must be removed independently of the size bound.
  await db
    .prepare(
      "INSERT INTO membership_events(action,email,at) VALUES('remove','old@example.invalid',?)",
    )
    .bind(now - 31 * 86_400_000)
    .run()
  const html = await (await read()).text()
  expect(html).toContain('guest111@example.invalid')
  expect(html).not.toContain('guest99@example.invalid')
  expect(html).not.toContain('old@example.invalid')
  const size = await db.prepare('SELECT count(*) AS n FROM membership_events').first<number>('n')
  expect(size).toBeGreaterThanOrEqual(99)
  expect(size).toBeLessThanOrEqual(100)
})
