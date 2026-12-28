import type { D1Database } from '@cloudflare/workers-types'
import { randomToken } from '@samecouch/protocol/wire'
import { authorize, type Identity } from './access'
import { address, type IdentityConfig } from './access-config'
import { adminView } from './admin-view'
import { cookie, digest, form, html, redirect, rejected, setCookie } from './http'
import { cleanup, seedOwner } from './members'
import type { AdminView, AuditEvent, MemberView } from './membership-types'

const adminCookie = '__Host-sc-admin'
const stale = 'This list changed. Check the current entry and try again.'
type Result = { error?: string; status?: number; link?: string; id?: string }
type Person = Omit<MemberView, 'owner' | 'reviewer'> & { reviewer: number }
type Grant = { id: string; expiresAt: number | null }

async function dashboard(
  db: D1Database,
  config: IdentityConfig,
  csrf: string,
  now: number,
  result: Result,
) {
  await db.batch([seedOwner(db, config.owner, now), ...cleanup(db, now)])
  const rows = await db.batch<Person | Grant | AuditEvent>([
    db
      .prepare(
        `SELECT id, email, status, version, reviewer, created_at AS createdAt,
      last_login AS lastLogin, expires_at AS expiresAt,
      (SELECT count(*) FROM sessions WHERE member_id = m.id AND expires_at > ?) AS sessions
      FROM members m ORDER BY email`,
      )
      .bind(now),
    db.prepare('SELECT id, expires_at AS expiresAt FROM review_grant'),
    db.prepare('SELECT action, email, at FROM membership_events ORDER BY id DESC LIMIT 12'),
  ])
  const grant = rows[1]?.results[0] as Grant | undefined
  const view: AdminView = {
    csrf,
    now,
    members: (rows[0]!.results as Person[]).map((person) => ({
      ...person,
      owner: person.email === config.owner,
      reviewer: person.reviewer === 1,
    })),
    audit: rows[2]!.results as AuditEvent[],
    reviewer: grant && { ...grant, link: grant.id === result.id ? result.link : undefined },
    error: result.error,
  }
  const response = html(adminView(view), result.status)
  setCookie(response, adminCookie, csrf, 21600, 'Strict')
  return response
}

function expiry(date: string | null, now: number) {
  if (date === '') return null
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return
  const value = Date.parse(date + 'T23:59:59.999Z')
  if (value > now && new Date(value).toISOString().slice(0, 10) === date) return value
}

async function change(
  db: D1Database,
  config: IdentityConfig,
  data: URLSearchParams,
  now: number,
): Promise<Result> {
  const action = data.get('action')
  const id = data.get('id')
  const expires = expiry(data.get('expiry'), now)
  const conflict = { error: stale, status: 409 }
  const invalid = { error: 'Check the form and try again.', status: 400 }
  if (action === 'invite') {
    if (expires === undefined) return invalid
    let email: string
    try {
      email = address(data.get('email') || '')
    } catch {
      return { error: 'Enter one Google email address.', status: 400 }
    }
    if (email === config.owner) return { error: 'The owner already has access.', status: 409 }
    const member = crypto.randomUUID()
    const added = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO members (id,email,status,created_at,expires_at)
        VALUES (?,?,'invited',?,?)`,
        )
        .bind(member, email, now, expires),
      db
        .prepare(
          `INSERT INTO membership_events (action,email,at)
        SELECT 'invite',email,? FROM members WHERE id=?`,
        )
        .bind(now, member),
    ])
    return added[0]?.meta.changes
      ? {}
      : { error: 'This address is already on the list.', status: 409 }
  }
  if (action === 'create-review') {
    const grant = crypto.randomUUID()
    const secret = randomToken(32)
    const created = await db.batch([
      db.prepare('DELETE FROM review_grant WHERE expires_at<=?').bind(now),
      db
        .prepare(
          `INSERT OR IGNORE INTO review_grant (slot,id,digest)
        SELECT 1,?,? WHERE NOT EXISTS (SELECT 1 FROM members WHERE reviewer=1)`,
        )
        .bind(grant, await digest(secret)),
      db
        .prepare(
          `INSERT INTO membership_events (action,at)
        SELECT 'create-review',? FROM review_grant WHERE id=?`,
        )
        .bind(now, grant),
    ])
    return created[1]?.meta.changes
      ? { id: grant, link: 'https://' + config.hostname + '/review#' + secret }
      : conflict
  }
  if (!id) return invalid
  if (action === 'revoke-review') {
    const revoked = await db.batch([
      db
        .prepare(
          `INSERT INTO membership_events (action,at)
        SELECT 'revoke-review',? FROM review_grant WHERE id=?`,
        )
        .bind(now, id),
      db.prepare('DELETE FROM review_grant WHERE id=?').bind(id),
    ])
    return revoked[1]?.meta.changes ? {} : conflict
  }
  const version = Number(data.get('version'))
  if (!Number.isSafeInteger(version) || version < 1) return invalid

  // Every write in the batch shares the same precondition. A stale tab can
  // neither revoke new sessions nor create a misleading activity entry.
  let where = ' WHERE id=? AND version=? AND email<>?'
  const keys = [id, version, config.owner]
  let update = 'UPDATE members SET version=version+1'
  const fields = []
  switch (action) {
    case 'suspend':
      where += " AND status<>'suspended'"
      update += ",status='suspended'"
      break
    case 'resume':
      where += " AND status='suspended'"
      update += ",status=CASE WHEN google_sub IS NULL THEN 'invited' ELSE 'active' END"
      break
    case 'revoke':
      break
    case 'expiry':
      if (expires === undefined) return invalid
      where += ' AND reviewer=0'
      update += ',expires_at=?'
      fields.push(expires)
      break
    case 'remove':
      if (data.get('confirm') !== 'yes') return invalid
      update = 'DELETE FROM members'
      break
    default:
      return invalid
  }
  const changes = [
    db
      .prepare(
        'INSERT INTO membership_events (action,email,at) SELECT ?,email,? FROM members' + where,
      )
      .bind(action, now, ...keys),
  ]
  if (action === 'suspend' || action === 'revoke')
    changes.push(
      db
        .prepare('DELETE FROM sessions WHERE member_id IN (SELECT id FROM members' + where + ')')
        .bind(...keys),
    )
  if (action === 'expiry' && expires != null)
    changes.push(
      db
        .prepare(
          'UPDATE sessions SET expires_at=min(expires_at,?) WHERE member_id IN (SELECT id FROM members' +
            where +
            ')',
        )
        .bind(expires, ...keys),
    )
  changes.push(db.prepare(update + where).bind(...fields, ...keys))
  const results = await db.batch(changes)
  return results.at(-1)?.meta.changes ? {} : conflict
}

export async function administer(
  request: Request,
  db: D1Database,
  config: IdentityConfig,
  access?: Identity,
) {
  const allowed = await authorize(
    request,
    {
      hostname: config.hostname,
      audience: config.adminAudience,
      emails: [config.owner],
      revision: config.adminAudience,
      listing: config.listing,
    },
    access,
  )
  if (!allowed) return rejected()
  const path = new URL(request.url).pathname
  const csrf = cookie(request, adminCookie)
  const now = Date.now()
  if (request.method === 'GET' && (path === '/admin' || path === '/admin/'))
    return dashboard(db, config, csrf || randomToken(32), now, {})
  if (!csrf || path !== '/admin/members') return rejected()
  const data = await form(request, config.hostname)
  if (!data || data.get('csrf') !== csrf) return rejected()
  const result = await change(db, config, data, now)
  if (!result.error && !result.link) return redirect('/admin')
  return dashboard(db, config, csrf, now, result)
}
