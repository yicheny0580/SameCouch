import { expect, test } from '@playwright/test'
import { adminView } from '@samecouch/worker/admin-view'

test.use({ javaScriptEnabled: false, timezoneId: 'America/Los_Angeles' })

test('admin forms keep their origin and work without scripts on narrow screens', async ({
  page,
}) => {
  const origin = 'https://admin.example.invalid'
  const now = Date.parse('2026-12-28T01:00Z')
  const csrf = 'fixture'
  const view: Parameters<typeof adminView>[0] = {
    csrf,
    now,
    audit: [],
    members: [
      {
        id: 'member',
        email: 'a'.repeat(64) + '@example.invalid',
        owner: false,
        reviewer: false,
        status: 'active',
        version: 2,
        createdAt: now,
        lastLogin: now,
        expiresAt: Date.parse('2026-12-31T23:59:59.999Z'),
        sessions: 1,
      },
    ],
  }
  // Exercise Chromium's real form submission. A 204 leaves the fixture in place.
  await page.route('**/*', (route) =>
    route.request().url() === origin + '/admin'
      ? route.fulfill({
          contentType: 'text/html',
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
          },
          body: adminView(view),
        })
      : route.fulfill({ status: 204 }),
  )
  await page.goto(origin + '/admin')
  async function submit(name: string, fields: Record<string, string>) {
    const [request] = await Promise.all([
      page.waitForRequest(origin + '/admin/members'),
      page.getByRole('button', { name, exact: true }).click(),
    ])
    // A no-referrer policy turns this into an opaque Origin and blocks every edit.
    expect(request.method()).toBe('POST')
    expect(request.headers().origin).toBe(origin)
    expect(request.headers()['content-type']).toBe('application/x-www-form-urlencoded')
    expect(Object.fromEntries(new URLSearchParams(request.postData() ?? ''))).toEqual({
      csrf,
      ...fields,
    })
  }

  const email = 'guest+test@example.invalid'
  await page.getByLabel('Google email').fill(email)
  await submit('Add member', { action: 'invite', email, expiry: '' })

  await page.setViewportSize({ width: 320, height: 640 })
  const list = page.getByRole('region', { name: 'Member list' })
  await list.getByText('Manage').click()
  const expiry = list.getByLabel('Access through (UTC)')
  await expect(expiry).toHaveAttribute('min', '2026-12-28')
  await expect(expiry).toHaveValue('2026-12-31')
  const target = { id: 'member', version: '2' }
  await expiry.fill('2027-01-02')
  await submit('Save expiry', { action: 'expiry', ...target, expiry: '2027-01-02' })
  await submit('Clear expiry', { action: 'expiry', ...target, expiry: '' })
  await expect(list.getByText('Confirm removal')).toBeHidden()
  await list.getByText('Remove member').click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await submit('Confirm removal', { action: 'remove', ...target, confirm: 'yes' })
  await page.getByText('Chrome Web Store review').click()
  await submit('Create review link', { action: 'create-review' })

  view.reviewer = { id: 'grant', expiresAt: null }
  await page.reload()
  await submit('Revoke link', { action: 'revoke-review', id: 'grant' })

  delete view.reviewer
  view.members = [{ ...view.members[0]!, reviewer: true, expiresAt: null }]
  await page.reload()
  await expect(page.getByText('Chrome Web Store review')).toHaveCount(0)
  await list.getByText('Manage').click()
  await expect(list.getByText('No expiry')).toBeVisible()
  await expect(expiry).toHaveCount(0)
  await submit('Revoke sessions', { action: 'revoke', ...target })
  await submit('Suspend', { action: 'suspend', ...target })
  await list.getByText('Remove member').click()
  await submit('Confirm removal', { action: 'remove', ...target, confirm: 'yes' })
})
