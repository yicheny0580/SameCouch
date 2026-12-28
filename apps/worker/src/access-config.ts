// Shared by the production deploy command and the Worker. No deployment secrets
// or addresses are included in the bundle.
export interface AccessConfig {
  hostname: string
  audience: string
  emails: string[]
  listing: string
  revision: string
}

export function address(value: string) {
  const email = value.trim().toLowerCase()
  const [local, domain, ...extra] = email.split('@')
  if (
    !local ||
    !domain ||
    extra.length ||
    email.length > 254 ||
    local.length > 64 ||
    !/^[a-z0-9_+'%-]+(?:\.[a-z0-9_+'%-]+)*$/.test(local) ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
  )
    throw new Error('Expected one exact email address per line.')
  return email
}

export function allowedEmails(raw = '') {
  const emails = raw.trim().split(/\r?\n/).map(address).sort()
  if (emails.length > 50 || new Set(emails).size !== emails.length)
    throw new Error('Provide up to 50 unique email addresses.')
  return emails
}

export function parseConfig(value?: string): AccessConfig | undefined {
  if (!value) return
  try {
    const config = JSON.parse(value) as AccessConfig
    if (
      typeof config.hostname === 'string' &&
      /^[a-z0-9.-]+$/.test(config.hostname) &&
      typeof config.audience === 'string' &&
      /^[a-f0-9]{64}$/.test(config.audience) &&
      typeof config.listing === 'string' &&
      /^[a-p]{32}$/.test(config.listing) &&
      typeof config.revision === 'string' &&
      /^[a-f0-9]{64}$/.test(config.revision) &&
      Array.isArray(config.emails) &&
      config.emails.every((email) => typeof email === 'string') &&
      JSON.stringify(allowedEmails(config.emails.join('\n'))) === JSON.stringify(config.emails)
    )
      return config
  } catch {
    // A malformed binding must never fall back to local mode.
  }
}

export interface IdentityConfig {
  hostname: string
  listing: string
  owner: string
  adminAudience: string
  clientId: string
  clientSecret: string
}

// The owner and OAuth client live in a private Worker binding. Membership
// changes in D1 never affect the identity allowed to manage this installation.
export function parseIdentityConfig(raw?: string): IdentityConfig | undefined {
  if (!raw) return
  try {
    const c = JSON.parse(raw) as IdentityConfig
    if (
      typeof c.hostname === 'string' &&
      /^[a-z0-9.-]+$/.test(c.hostname) &&
      new URL('https://' + c.hostname).hostname === c.hostname &&
      typeof c.listing === 'string' &&
      /^[a-p]{32}$/.test(c.listing) &&
      typeof c.owner === 'string' &&
      address(c.owner) === c.owner &&
      typeof c.adminAudience === 'string' &&
      /^[a-f0-9]{64}$/.test(c.adminAudience) &&
      typeof c.clientId === 'string' &&
      /^[a-zA-Z0-9_-]{4,200}\.apps\.googleusercontent\.com$/.test(c.clientId) &&
      typeof c.clientSecret === 'string' &&
      /^[\x21-\x7e]{12,256}$/.test(c.clientSecret)
    )
      return c
  } catch {
    // Reject partial configuration even if a previous Access binding remains.
  }
}
