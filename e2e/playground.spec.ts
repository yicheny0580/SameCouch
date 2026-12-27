import { expect, test } from '@playwright/test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { openPublicPlayer, root } from './chromium'

test('the live-site check distinguishes page and player failures before toolbar activation', async ({
  page,
}) => {
  await page.route('**/denied', (route) =>
    route.fulfill({ status: 403, body: 'Private page message' }),
  )
  await page.route('**/gate', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<div class="bili-mini-content-wp">Private account details</div><video></video>',
    }),
  )
  await expect(openPublicPlayer(page, '/denied')).rejects.toThrow(
    /^Site navigation failed before toolbar activation \(HTTP 403\)\.$/,
  )
  const message = await openPublicPlayer(page, '/gate', 100).then(
    () => '',
    (error: Error) => error.message,
  )
  expect(message).toContain('No playable main video before toolbar activation')
  expect(message).toContain('"signIn":true')
  expect(message).not.toContain('Private')
  expect(message).not.toContain('/gate')
  await openPublicPlayer(page, '/basic')
})

test('the dual launcher opens both profiles and exits when one closes', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', 'scripts/dual.ts'],
    {
      cwd: root,
      env: { ...process.env, SAMECOUCH_DUAL_CHECK: '1' },
      timeout: 60_000,
    },
  )
  expect(stdout).toContain('Both temporary profiles loaded SameCouch and the test movie.')
})

test('the two origins, CSP and delayed player are genuinely distinct cases', async ({ page }) => {
  const response = await page.goto('/strict-csp')
  expect(response?.headers()['content-security-policy']).toBe("connect-src 'self'")
  await expect(page.locator('#movie')).toHaveJSProperty('duration', 204)
  await page.goto('/iframe-host')
  const child = page.frameLocator('iframe').locator('#movie')
  await expect(child).toHaveJSProperty('duration', 204)
  expect(await child.evaluate(() => location.origin)).toBe('http://127.0.0.1:4101')
  expect(
    await page.locator('iframe').evaluate((el) => (el as HTMLIFrameElement).contentDocument),
  ).toBeNull()
  await page.getByTestId('replace-frame').click()
  await expect(child).toHaveJSProperty('duration', 204)
  await page.goto('/shadow-dom')
  expect(
    await page.locator('#movie').evaluate((el) => el.getRootNode() instanceof ShadowRoot),
  ).toBe(true)
  await page.goto('/late')
  await expect(page.locator('#tiny')).toBeAttached()
  await expect(page.locator('video')).toHaveCount(3)
  await expect(page.locator('#movie')).toBeVisible()
})

test('an HLS stall drains real segments and recovers after loading resumes', async ({ page }) => {
  const manifest = page.waitForResponse((response) => response.url().endsWith('movie.m3u8'))
  await page.goto('/hls')
  expect((await (await manifest).text()).match(/#EXTINF:4\.000000,/g)).toHaveLength(51)
  const video = page.locator('#movie')
  await expect(video).toHaveJSProperty('readyState', 4)
  await page.getByTestId('stall').click()
  await page.getByTestId('fixture-play').click()
  await expect(page.locator('#state')).toHaveText('Buffering', { timeout: 15_000 })
  const position = await video.evaluate((el) => (el as HTMLVideoElement).currentTime)
  expect(position).toBeGreaterThan(3)
  await page.getByTestId('stall').click()
  await expect
    .poll(() => video.evaluate((el) => (el as HTMLVideoElement).currentTime))
    .toBeGreaterThan(position + 0.25)
})

test('swapped, overlaid and stitched ads use real clips and restore the main video', async ({
  page,
}) => {
  await page.goto('/ads')
  const movie = page.locator('#movie')
  await expect(movie).toHaveJSProperty('duration', 204)
  for (const type of ['swap', 'overlay']) {
    await page.getByTestId(type + '-ad').click()
    const ad = type === 'swap' ? movie : page.locator('#overlay')
    await expect
      .poll(() => ad.evaluate((el) => (el as HTMLVideoElement).duration))
      .toBeCloseTo(15, 1)
    await expect(ad).toHaveJSProperty('paused', false)
    await ad.evaluate((el) => {
      ;(el as HTMLVideoElement).currentTime = 14.8
    })
    await expect(page.locator('#notice')).toHaveText('Main player restored.')
    await expect(movie).toHaveJSProperty('duration', 204)
    await expect(page.locator('video')).toHaveCount(1)
  }
  await page.getByTestId('stitched').click()
  await expect(movie).toHaveJSProperty('duration', 219)
  await expect
    .poll(() => movie.evaluate((el) => (el as HTMLVideoElement).currentTime))
    .toBeGreaterThanOrEqual(12)
})

test('line changes and autoplay reuse the same SPA player without navigation', async ({ page }) => {
  await page.goto('/spa')
  const movie = page.locator('#movie')
  await expect(movie).toHaveJSProperty('duration', 204)
  await movie.evaluate((el) => {
    el.dataset.original = 'yes'
  })
  await page.getByTestId('fixture-seek').click()
  await page.getByTestId('line').click()
  await expect(movie).toHaveAttribute('src', /line=2/)
  await expect(movie).toHaveJSProperty('currentTime', 74)
  await page.getByTestId('auto-next').click()
  await expect(page).toHaveURL(/\/spa\/episode\/2$/)
  await expect(movie).toHaveAttribute('data-original', 'yes')
  await expect(movie).toHaveJSProperty('paused', false)
  await page.goBack()
  await expect(page).toHaveTitle('Clock series · Episode 1')
})
