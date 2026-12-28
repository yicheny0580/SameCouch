import { adminStyles } from './admin-style'
import type { AdminAction, AdminView, AuditEvent, MemberView } from './membership-types'

const statusNames = {
  active: 'Active',
  invited: 'Invited',
  suspended: 'Suspended',
}
const events: Record<AuditEvent['action'], string> = {
  invite: 'Member added',
  'create-review': 'Review link created',
  'revoke-review': 'Review link revoked',
  review: 'Review link claimed',
  accept: 'First sign-in',
  revoke: 'Sessions revoked',
  suspend: 'Member suspended',
  resume: 'Membership restored',
  expiry: 'Expiry changed',
  remove: 'Member removed',
}

// Escape text and quoted attributes alike. Browser-submitted identity fields are
// opaque row IDs. The owner's email is display-only, never a form target.
function escape(value: string | number) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

function time(ms: number, clock = false) {
  const iso = new Date(ms).toISOString()
  const date = dateFormat.format(ms)
  const hhmm = iso.slice(11, 16)
  return `<time datetime="${iso}" title="${date} ${hhmm} UTC">${date}${clock ? ' · ' + hhmm : ''}</time>`
}

function hidden(name: string, value: string | number) {
  return `<input type="hidden" name="${name}" value="${escape(value)}">`
}

function form(view: AdminView, action: AdminAction, controls: string, member?: MemberView) {
  return `<form method="post" action="/admin/members" autocomplete="off">
    ${hidden('csrf', view.csrf)}${hidden('action', action)}
    ${member ? hidden('id', member.id) + hidden('version', member.version) : ''}
    ${controls}
  </form>`
}

function deadline(now: number, expiresAt?: number | null) {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
  return `<label>Access through <span>(UTC)</span>
    <input type="date" name="expiry" value="${expiresAt == null ? '' : day(expiresAt)}" min="${day(now)}">
  </label>`
}

function reviewAccess(view: AdminView) {
  if (view.members.some((m) => m.reviewer)) return ''
  const grant = view.reviewer
  if (!grant || (grant.expiresAt !== null && grant.expiresAt <= view.now))
    return `<details class="review">
      <summary>Chrome Web Store review</summary>
      <p>The first Google account to claim the link can sign in across Chrome profiles until you suspend or remove it.</p>
      ${form(view, 'create-review', '<button>Create review link</button>')}
    </details>`

  // The one-time URL is deliberately outside all forms, never a clickable link.
  const copy = grant.link
    ? `<label>Private link · Copy now. It won’t be shown again.
      <input readonly autocomplete="off" spellcheck="false" value="${escape(grant.link)}">
      </label>
      <p>Paste it only in the Store’s test instructions. The first Google account to claim it gets access.</p>`
    : '<p>If you lost the link, revoke it before creating another.</p>'
  return `<details class="review" open>
    <summary>Chrome Web Store review <span>Unclaimed</span></summary>
    ${copy}
    ${grant.expiresAt === null ? '' : `<p>Link expires ${time(grant.expiresAt, true)} UTC.</p>`}
    ${form(view, 'revoke-review', hidden('id', grant.id) + '<button>Revoke link</button>')}
  </details>`
}

function editExpiry(view: AdminView, member: MemberView) {
  const { expiresAt } = member
  const save = deadline(view.now, expiresAt) + '<button>Save expiry</button>'
  const clear = hidden('expiry', '') + '<button class="quiet">Clear expiry</button>'
  return `<div class="edit">
    ${form(view, 'expiry', save, member)}
    ${expiresAt === null ? '' : form(view, 'expiry', clear, member)}
  </div>`
}

function controls(view: AdminView, member: MemberView) {
  const { status, sessions, email } = member
  const access = member.reviewer
    ? '<p class="reviewer-hint">Remove this account to invite another reviewer.</p>'
    : editExpiry(view, member)
  const suspend =
    status === 'suspended'
      ? form(view, 'resume', '<button>Resume</button>', member)
      : form(view, 'suspend', '<button>Suspend</button>', member)
  return `<div class="controls">
    ${access}
    <div class="actions">
      <span>${escape(sessions)} ${sessions === 1 ? 'session' : 'sessions'}</span>
      ${sessions ? form(view, 'revoke', '<button>Revoke sessions</button>', member) : ''}
      ${suspend}
    </div>
    <details class="remove">
      <summary>Remove member</summary>
      <div>
        <p>Remove <bdi>${escape(email)}</bdi>? They’ll need a new invitation to return.</p>
        ${form(view, 'remove', '<button name="confirm" value="yes">Confirm removal</button>', member)}
      </div>
    </details>
  </div>`
}

function memberRow(view: AdminView, m: MemberView) {
  const expired = m.expiresAt !== null && m.expiresAt <= view.now
  const role = m.owner ? 'Owner' : m.reviewer ? 'Reviewer' : ''
  const expiry =
    m.expiresAt === null
      ? 'No expiry'
      : `${expired ? 'Expired ' : '<span class="label">Expires </span>'}${time(m.expiresAt, m.reviewer)}<span class="label"> UTC</span>`
  const login =
    m.lastLogin === null
      ? 'No sign-ins'
      : `<span class="label">Last sign-in </span>${time(m.lastLogin)}`
  const columns = `<span class="email"><bdi>${escape(m.email)}</bdi>${role ? '<span>' + role + '</span>' : ''}</span>
    <span${m.status === 'active' && !expired ? ' class="active"' : ''}>${statusNames[m.status]}</span>
    <span${expired ? ' class="expired"' : ''}>${expiry}</span>
    <span>${login}</span>`
  if (m.owner) return `<div class="columns owner">${columns}</div>`
  return `<details class="member" name="account">
    <summary class="columns">${columns}<span class="manage">Manage</span></summary>
    ${controls(view, m)}
  </details>`
}

function activity(audit: AuditEvent[]) {
  if (!audit.length) return ''
  const entries = audit.map(
    (item) => `<li>
      ${time(item.at, true)}
      <span>${events[item.action]}</span>
      <bdi>${escape(item.email ?? '')}</bdi>
    </li>`,
  )
  return `<details class="activity">
    <summary>Recent activity <span>(UTC)</span></summary>
    <ol>${entries.join('')}</ol>
  </details>`
}

// Inlined from artwork/couch.svg. The private page loads no other resources.
const mark = `<svg aria-hidden="true" viewBox="0 0 128 128" width="25" height="25">
  <rect width="128" height="128" rx="34" fill="#6546d7"/>
  <path d="M27 56V43Q27 28 43 28H85Q101 28 101 43V56A17 17 0 0 0 86 73V76H42V73A17 17 0 0 0 27 56Z" fill="#cbc3ff"/>
  <path d="M25 64Q35 64 35 74V83H93V74A10 10 0 0 1 113 74V88Q113 98 102 98H26Q15 98 15 88V74Q15 64 25 64Z" fill="#fff"/>
  <path d="M55 44Q55 40 59 42L77 53Q81 55 77 58L59 69Q55 71 55 67Z" fill="#493197"/>
</svg>`

export function adminView(view: AdminView) {
  const { error, message, members, now } = view
  const people = [...members].sort((a, b) => Number(b.owner) - Number(a.owner))
  const invite = `<label>Google email
    <input type="email" name="email" required maxlength="254" spellcheck="false" autocapitalize="none">
    </label>
    ${deadline(now)}
    <button class="primary">Add member</button>`
  // Chromium sends an opaque Origin for ordinary form POSTs under no-referrer.
  // Keep the Origin check effective without sending referrers to other sites.
  return `<!doctype html>
  <html lang="en"><head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex,nofollow">
    <meta name="referrer" content="same-origin">
    <title>Members · SameCouch</title>
    <style>${adminStyles}</style>
  </head><body>
    <header><strong>${mark} SameCouch</strong><a href="/cdn-cgi/access/logout" aria-label="Sign out of admin">Sign out</a></header>
    <main>
      <h1>Members</h1>
      ${error ? `<p role="alert">${escape(error)}</p>` : ''}
      ${message ? `<p role="status">${escape(message)}</p>` : ''}
      <div class="invite">
        ${form(view, 'invite', invite)}
        <p>No date means no expiry. No email is sent. Share the <a href="/v1/sign-in" target="_blank" rel="noopener noreferrer">sign-in link</a> with members.</p>
      </div>
      ${view.reviewer?.link ? reviewAccess(view) : ''}
      <section aria-label="Member list">
        <div class="columns headings" aria-hidden="true">
          <span>Email</span><span>Status</span><span>Expiry (UTC)</span><span>Last sign-in (UTC)</span>
        </div>
        ${people.map((m) => memberRow(view, m)).join('')}
      </section>
      ${view.reviewer?.link ? '' : reviewAccess(view)}
      ${activity(view.audit)}
    </main>
  </body></html>`
}
