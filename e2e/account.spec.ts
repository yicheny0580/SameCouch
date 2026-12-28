import { randomBytes } from 'node:crypto'
import { expect, test, type Page, type Request } from '@playwright/test'
import { accountPage, reviewPage } from '@samecouch/worker/account-view'

const site = 'https://relay.example.invalid'

// Keep the Worker HTML and headers together so Chromium enforces the real nonce,
// referrer policy and form-action. No request can reach a provider or tenant.
async function intercept(
  page: Page,
  reply: (action: string) => Response | Promise<Response> | undefined,
) {
  const seen: Request[] = []
  await page.route('**/*', async (route) => {
    const request = route.request()
    seen.push(request)
    const url = new URL(request.url())
    if (url.origin !== site || url.search) return route.abort()
    const response = await reply(request.method() + ' ' + url.pathname)
    if (!response) return route.abort()
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: response.body ? await response.text() : undefined,
    })
  })
  return seen
}

test('review links leave history before a click and post only to the relay', async ({ page }) => {
  const token = randomBytes(32).toString('base64url')
  let available = true
  const seen = await intercept(page, (action) => {
    if (action === 'GET /account') return accountPage()
    if (action === 'GET /review') return reviewPage()
    if (action === 'POST /review') return new Response(null, { status: available ? 204 : 403 })
    if (action === 'GET /v1/sign-in') return new Response('Sign-in handoff')
  })
  const claim = page.getByRole('button', { name: 'Continue with Google' })
  await page.goto(site + '/account')
  await page.goto(site + '/review#' + token)
  await expect(claim).toBeVisible()
  expect(page.url() === site + '/review').toBe(true)
  expect(seen.every((request) => request.method() === 'GET')).toBe(true)

  await claim.click()
  await expect(page).toHaveURL(site + '/v1/sign-in')
  const posts = seen.filter((request) => request.method() === 'POST')
  expect(posts.length).toBe(1)
  expect(posts[0]!.url()).toBe(site + '/review')
  expect(posts[0]!.headers().origin).toBe(site)
  expect(posts[0]!.headers()['content-type']).toMatch(/^application\/x-www-form-urlencoded\b/)
  expect(posts[0]!.postData() === 'token=' + token).toBe(true)
  await page.goBack()
  await expect(page).toHaveURL(site + '/account')

  available = false
  await page.goto(site + '/review#' + token)
  await claim.click()
  await expect(page.getByText('This link is no longer available.', { exact: false })).toBeVisible()
  await expect(claim).toBeHidden()
  await page.getByRole('link', { name: 'Sign in with Google' }).click()
  await expect(page).toHaveURL(site + '/v1/sign-in')
  const leaked = seen.some((request) => {
    const claimPost = request.method() === 'POST' && request.url() === site + '/review'
    return [request.url(), request.headers().referer, claimPost ? '' : request.postData()].some(
      (value) => value?.includes(token),
    )
  })
  expect(leaked).toBe(false)
})

test('a new review link in the same tab replaces a pending claim', async ({ page }) => {
  let release!: (value: Response) => void
  let result: Promise<Response> | Response = new Promise<Response>((resolve) => {
    release = resolve
  })
  const seen = await intercept(page, (action) => {
    if (action === 'GET /review') return reviewPage()
    if (action === 'POST /review') return result
  })
  const claim = page.getByRole('button', { name: 'Continue with Google' })
  await page.goto(site + '/review')
  await expect(claim).toBeHidden()
  await page.goto(site + '/review#' + randomBytes(32).toString('base64url'))
  await expect.poll(() => page.url() === site + '/review').toBe(true)
  await Promise.all([page.waitForRequest(site + '/review'), claim.click()])

  const replacement = randomBytes(32).toString('base64url')
  await page.goto(site + '/review#' + replacement)
  await expect.poll(() => page.url() === site + '/review').toBe(true)
  result = new Response(null, { status: 403 })
  release(new Response(null, { status: 204 }))
  await expect(claim).toBeEnabled()
  await claim.click()
  await expect(claim).toBeHidden()
  expect(seen.at(-1)?.postData() === 'token=' + replacement).toBe(true)
})

test('members can sign out with a same-origin form and see the signed-out page', async ({
  page,
}) => {
  const seen = await intercept(page, (action) => {
    if (action === 'GET /account') return accountPage({ listing: 'd'.repeat(32), owner: false })
    if (action === 'POST /account/logout') return accountPage()
  })
  await page.goto(site + '/account')
  await expect(page.getByRole('link', { name: 'Install for Chrome' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Members' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Signed out of SameCouch' })).toBeVisible()
  const post = seen.find((request) => request.method() === 'POST')
  expect(post?.url()).toBe(site + '/account/logout')
  expect(post?.headers().origin).toBe(site)
  expect(post?.postData()).toBe('action=logout')
  await expect(page.getByRole('link', { name: 'Sign in with Google' })).toHaveAttribute(
    'href',
    '/v1/sign-in',
  )
})
