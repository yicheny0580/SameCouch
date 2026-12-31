import type { D1Database } from '@cloudflare/workers-types'
import { randomToken } from '@samecouch/protocol/wire'
import type { Lease } from './access'
import { cookie, digest } from './http'

const day = 86_400_000
export const sessionCookie = '__Host-sc-session'
export const reviewCookie = '__Host-sc-review'
export const refreshMs = 30_000

export function seedOwner(db: D1Database, owner: string, now: number) {
  return db
    .prepare(
      `INSERT OR IGNORE INTO members (id, email, status, created_at)
    VALUES (?, ?, 'invited', ?)`,
    )
    .bind(crypto.randomUUID(), owner, now)
}

// Cleanup runs with writes or dashboard visits. A quiet deployment needs no
// cron job. Expired credentials are invalid even before the next cleanup.
export function cleanup(db: D1Database, now: number) {
  return [
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM review_grant WHERE expires_at <= ?').bind(now),
    db
      .prepare(
        `DELETE FROM membership_events WHERE at <= ? OR
      id <= (SELECT id FROM membership_events ORDER BY id DESC LIMIT 1 OFFSET 100)`,
      )
      .bind(now - 30 * day),
  ]
}

interface Viewer {
  email: string
  subject: string
}

// D1 executes a batch in one transaction. Conditional inserts make claiming an
// invitation, binding the Google subject and minting a session a single decision.
export async function login(
  db: D1Database,
  owner: string,
  viewer: Viewer,
  review?: string,
  previous?: string,
) {
  const now = Date.now()
  // A new sign-in sets a fixed deadline. A membership can only shorten it.
  const deadline = now + 180 * day
  const { email, subject } = viewer
  const token = randomToken(32)
  const id = crypto.randomUUID()
  const steps = []
  // A verified account change ends this browser's prior authorization, even
  // when the new account lacks an invitation. Failed Google proofs never get here.
  if (previous)
    steps.push(db.prepare('DELETE FROM sessions WHERE digest=?').bind(await digest(previous)))
  if (email === owner) steps.push(seedOwner(db, owner, now))
  else if (review) {
    const grant = await digest(review)
    const member = crypto.randomUUID()
    steps.push(
      // Never revive a suspended account, overwrite an invitation or replace
      // the owner. The link remains unclaimed in all of these cases.
      db
        .prepare(
          `INSERT OR IGNORE INTO members
        (id, email, google_sub, status, reviewer, created_at, expires_at)
        SELECT ?, ?, ?, 'active', 1, ?, expires_at FROM review_grant
        WHERE digest = ? AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .bind(member, email, subject, now, grant, now),
      db
        .prepare(
          `DELETE FROM review_grant WHERE digest = ?
        AND EXISTS (SELECT 1 FROM members WHERE id = ?)`,
        )
        .bind(grant, member),
      db
        .prepare(
          `INSERT INTO membership_events (action, email, at)
        SELECT 'review', email, ? FROM members WHERE id = ?`,
        )
        .bind(now, member),
    )
  }
  steps.push(
    db
      .prepare(
        `INSERT INTO membership_events (action, email, at)
      SELECT 'accept', email, ? FROM members WHERE email = ? AND status = 'invited'
      AND (expires_at IS NULL OR expires_at > ?) AND google_sub IS NULL
      AND NOT EXISTS (SELECT 1 FROM members WHERE google_sub = ?)`,
      )
      .bind(now, email, now, subject),
    db
      .prepare(
        `UPDATE OR IGNORE members SET google_sub = ?, status = 'active', version = version + 1
      WHERE email = ? AND status = 'invited' AND google_sub IS NULL
      AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .bind(subject, email, now),
    db
      .prepare(
        `INSERT INTO sessions (id, digest, member_id, issued_at, expires_at)
      SELECT ?, ?, id, ?, min(?, coalesce(expires_at, ?)) FROM members
      WHERE email = ? AND google_sub = ? AND status = 'active'
      AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .bind(id, await digest(token), now, deadline, deadline, email, subject, now),
    db
      .prepare(
        `UPDATE members SET last_login = ? WHERE id =
      (SELECT member_id FROM sessions WHERE id = ?)`,
      )
      .bind(now, id),
    db
      .prepare(
        `DELETE FROM sessions WHERE id IN (
      SELECT id FROM sessions WHERE member_id = (SELECT member_id FROM sessions WHERE id = ?)
      ORDER BY issued_at DESC, rowid DESC LIMIT -1 OFFSET 8)`,
      )
      .bind(id),
    ...cleanup(db, now),
    db.prepare('SELECT expires_at AS expiry FROM sessions WHERE id = ?').bind(id),
  )
  const result = await db.batch<{ expiry: number }>(steps)
  const session = result.at(-1)?.results[0]
  if (session) return { token, seconds: Math.ceil((session.expiry - now) / 1000) }
}

const validSession = `SELECT s.id AS session, m.email, min(s.expires_at, coalesce(m.expires_at, s.expires_at)) AS until
  FROM sessions s JOIN members m ON m.id = s.member_id
  WHERE m.status = 'active' AND s.expires_at > ? AND (m.expires_at IS NULL OR m.expires_at > ?)`

interface Session {
  session: string
  email: string
  until: number
}

export async function currentSession(request: Request, db: D1Database) {
  const token = cookie(request, sessionCookie)
  if (!token) return
  const now = Date.now()
  return db
    .prepare(validSession + ' AND s.digest = ?')
    .bind(now, now, await digest(token))
    .first<Session>()
}

export async function memberLease(request: Request, db: D1Database): Promise<Lease | undefined> {
  const record = await currentSession(request, db)
  if (record)
    return {
      revision: 'd1',
      session: record.session,
      until: record.until,
      checkAt: Date.now() + refreshMs,
    }
}

// A room only knows revocable session IDs. It cannot use them to sign in.
// One indexed query covers all due sockets, including idle recipients.
export async function refreshSessions(db: D1Database, ids: string[], now: number) {
  const slots = ids.map(() => '?').join(',')
  const result = await db
    .prepare('SELECT session, until FROM (' + validSession + ' AND s.id IN (' + slots + '))')
    .bind(now, now, ...ids)
    .all<Pick<Session, 'session' | 'until'>>()
  return new Map(result.results.map((row) => [row.session, row.until]))
}
