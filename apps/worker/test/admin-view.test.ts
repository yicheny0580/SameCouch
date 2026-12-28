// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { adminView } from '../src/admin-view'
import type { AdminView, MemberView } from '../src/membership-types'

const now = Date.parse('2026-12-28T01:00Z')
const owner: MemberView = {
  id: 'owner',
  email: 'owner@example.invalid',
  owner: true,
  reviewer: false,
  status: 'active',
  version: 1,
  createdAt: now,
  lastLogin: now,
  expiresAt: null,
  sessions: 2,
}
const member: MemberView = {
  ...owner,
  owner: false,
  id: 'member',
  version: 9,
  email: 'member@example.invalid',
}
const csrf = 'fixture<&"'
function render(members: MemberView[], extra?: Partial<AdminView>) {
  const html = adminView({ csrf, now, members: [owner, ...members], audit: [], ...extra })
  return new DOMParser().parseFromString(html, 'text/html')
}

it('offers enrollment without an email sender and never offers owner mutations', () => {
  const doc = render([])
  expect(doc.querySelector('h1')?.textContent).toBe('Members')
  expect(doc.body.textContent).toContain(owner.email)
  expect(doc.body.textContent).toContain('No email is sent')
  expect(doc.querySelector('a[href="/v1/sign-in"]')?.getAttribute('rel')).toContain('noreferrer')
  expect(doc.body.textContent).not.toContain('Access requests')
  expect(doc.forms).toHaveLength(2)
  const add = doc.forms[0]!
  expect(add.querySelector('input[name=email][type=email][required]')).not.toBeNull()
  expect(add.querySelector('input[name=expiry][type=date]:optional')).not.toBeNull()
  expect(new FormData(add).get('action')).toBe('invite')
  expect(new FormData(add).has('id')).toBe(false)
  expect(new FormData(doc.forms[1]!).get('action')).toBe('create-review')
  expect(doc.querySelector('a[href="/cdn-cgi/access/logout"]')).not.toBeNull()
})

it('keeps all mutation state in the POST body and requires explicit removal confirmation', () => {
  const doc = render([member])
  expect(doc.querySelector('meta[name=referrer]')?.getAttribute('content')).toBe('same-origin')
  const actions = []
  for (const form of doc.forms) {
    expect(form.method).toBe('post')
    expect(form.getAttribute('action')).toBe('/admin/members')
    const data = new FormData(form)
    expect(data.get('csrf')).toBe(csrf)
    if (data.get('action') === 'invite' || data.get('action') === 'create-review') continue
    expect(data.get('id')).toBe(member.id)
    expect(data.get('version')).toBe(String(member.version))
    if (data.get('action') === 'remove') {
      expect(data.has('confirm')).toBe(false)
      const button = form.querySelector<HTMLButtonElement>('button[name=confirm]')!
      expect(button.closest('details')?.open).toBe(false)
      expect(new FormData(form, button).get('confirm')).toBe('yes')
    }
    actions.push(data.get('action'))
  }
  expect(actions.sort()).toEqual(['expiry', 'remove', 'revoke', 'suspend'])
  expect(doc.body.textContent).not.toContain(csrf)
  expect(doc.querySelector('[name=role]')).toBeNull()
})

it('displays both suspension and expiry with the original UTC date and a way to clear it', () => {
  const doc = render([{ ...member, status: 'suspended', expiresAt: now - 3600001, sessions: 0 }])
  const actions = Array.from(doc.forms, (f) => new FormData(f)).filter(
    (f) => f.get('id') === member.id,
  )
  const suspended = actions.map((f) => f.get('action'))
  expect(suspended).toContain('resume')
  expect(suspended).not.toContain('suspend')
  expect(doc.body.textContent).toContain('Suspended')
  expect(doc.body.textContent).toContain('Expired')
  expect(doc.querySelector('input[type=date][value="2026-12-27"][min="2026-12-28"]')).not.toBeNull()
  expect(actions.find((f) => f.get('expiry') === '')?.get('action')).toBe('expiry')
})

it('keeps regular members active through their selected date in UTC', () => {
  const expiresAt = Date.parse('2026-12-28T23:59:59.999Z')
  const doc = render([{ ...member, expiresAt }])
  expect(doc.querySelector('summary')?.textContent).toContain('Expires 28 Dec 2026 UTC')
  expect(doc.querySelector('input[type=date][value="2026-12-28"]')).not.toBeNull()
})

it('shows pending invites without offering to revoke nonexistent sessions', () => {
  const pending = render([
    { ...member, status: 'invited', sessions: 0, lastLogin: null, expiresAt: now },
  ])
  const summary = pending.querySelector('summary')?.textContent
  expect(summary).toContain('Invited')
  expect(summary).toContain('No sign-ins')
  expect(summary).toContain('Expired')
  expect(pending.querySelector('input[value=revoke]')).toBeNull()
  const signedIn = render([{ ...member, sessions: 1 }])
  expect(signedIn.body.textContent).toMatch(/1 session\b/)
  expect(signedIn.querySelector('input[value=revoke]')).not.toBeNull()
})

it('isolates the new reviewer link from navigation, form data and later page loads', () => {
  const link = 'https://example.invalid/#example&"'
  const reviewer = { id: 'grant', expiresAt: null }
  const doc = render([], { reviewer: { ...reviewer, link } })
  const field = doc.querySelector<HTMLInputElement>('input[readonly]')!
  expect(field.closest('details')?.open).toBe(true)
  expect(field.value).toBe(link)
  expect(field.form).toBeNull()
  expect(field.name).toBe('')
  expect(doc.body.textContent).not.toContain(link)
  expect(doc.querySelector('a[href*="example.invalid"]')).toBeNull()
  expect(doc.body.textContent).not.toContain('expire')
  const later = render([], { reviewer, audit: [{ email: null, action: 'create-review', at: now }] })
  expect(later.querySelector('input[readonly]')).toBeNull()
  expect(later.forms).toHaveLength(2)
  expect(Object.fromEntries(new FormData(later.forms[1]!))).toEqual({
    id: 'grant',
    action: 'revoke-review',
    csrf,
  })
  expect(later.body.textContent).not.toContain('null')
  const dated = render([], { reviewer: { ...reviewer, expiresAt: now + 60000 } })
  expect(dated.body.textContent).toContain('01:01 UTC')
  const expired = render([], { reviewer: { ...reviewer, link, expiresAt: now } })
  expect(expired.querySelector('input[readonly]')).toBeNull()
  expect(new FormData(expired.forms[1]!).get('action')).toBe('create-review')
})

it('keeps the reviewer slot until removal, even after suspension', () => {
  const empty = render([])
  expect(empty.body.textContent).toContain('Chrome profiles')
  expect(empty.body.textContent).not.toContain('14 days')
  const reviewer = { ...member, reviewer: true }
  const doc = render([reviewer])
  expect(doc.querySelector('summary')?.textContent).toContain('Reviewer')
  expect(doc.querySelector('summary')?.textContent).toContain('No expiry')
  expect(doc.body.textContent).toContain('another reviewer')
  const actions = (page: Document) =>
    Array.from(page.forms, (f) => new FormData(f).get('action')).sort()
  expect(actions(doc)).toEqual(['invite', 'remove', 'revoke', 'suspend'])
  const paused = render([{ ...reviewer, status: 'suspended', sessions: 0 }])
  expect(actions(paused)).toEqual(['invite', 'remove', 'resume'])
})

it('escapes user input in audit, feedback, member names and form values', () => {
  const text = '" <img src=x onerror=alert(1)> & <script>test()</script>'
  const doc = render([{ ...member, id: text, email: text, status: 'invited' }], {
    audit: [{ email: text, action: 'invite', at: now }],
    error: text,
  })
  expect(doc.querySelector('script,img,[onerror],[onclick]')).toBeNull()
  expect(doc.querySelector('[role=alert]')?.textContent).toContain(text)
  expect(doc.querySelector<HTMLInputElement>('[name=id]')?.value).toBe(text)
  expect(doc.body.textContent?.split(text).length).toBeGreaterThan(3)
  const saved = render([], { message: text })
  expect(saved.querySelector('[role=status]')?.textContent).toContain(text)
})
