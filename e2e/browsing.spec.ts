import { expect, type Page } from '@playwright/test'
import { baseURL } from './chromium'
import { connect, expectTogether, movie, openPanel, position, test } from './friends'

async function visit(page: Page, path: string) {
  await page.locator('nav a[href="/' + path + '"]').click()
  await expect(page).toHaveURL(baseURL + '/' + path)
  await expect(movie(page)).toHaveJSProperty('readyState', 4)
}

test('Follow host waits through previews, follows explicit shares in place and stops on opt-out', async ({
  start,
}) => {
  const { mia, guest } = await start()
  await mia.page.getByTestId('fixture-seek').click()
  await mia.panel.getByTestId('play').click()
  await expect.poll(() => position(mia.video)).toBeGreaterThan(75)
  const sam = await connect(guest, 'Sam', await mia.panel.getByTestId('invite').inputValue())
  await expectTogether(mia, sam)
  const follow = sam.panel.getByRole('switch', { name: 'Auto-open new videos from the host' })
  await expect(mia.panel.getByTestId('follow-host')).toHaveCount(0)
  await expect(follow).not.toBeChecked()
  await follow.click()
  await expect(follow).toBeChecked()
  await expect(sam.panel.getByTestId('follow')).not.toBeChecked()
  const pages = sam.page.context().pages().length
  const visited: string[] = []
  sam.page.on('framenavigated', (frame) => {
    if (frame === sam.page.mainFrame()) visited.push(new URL(frame.url()).pathname)
  })
  await mia.page.reload()
  await expectTogether(mia, sam)
  await visit(mia.page, 'shadow-dom')
  await mia.page.getByTestId('fixture-play').click()
  await expect.poll(() => position(mia.video)).toBeGreaterThan(0.5)
  await visit(mia.page, 'ads')
  await mia.page.reload()
  await expect(sam.panel.getByText('Waiting for Mia', { exact: true })).toBeVisible()
  await expect(mia.panel.getByText('Waiting for you', { exact: true })).toBeVisible()
  await expect(sam.video).toHaveJSProperty('paused', true)
  await visit(mia.page, 'strict-csp')
  await mia.video.evaluate((v: HTMLVideoElement) => {
    v.currentTime = 12
  })
  await mia.page.getByTestId('fixture-play').click()
  await expect.poll(() => position(mia.video)).toBeGreaterThan(13)
  expect(visited).toEqual([])
  await mia.panel.getByTestId('share-new').click()
  await expect(sam.page).toHaveURL(baseURL + '/strict-csp')
  await expectTogether(mia, sam)
  await mia.page.reload()
  await expectTogether(mia, sam)
  await sam.panel.reload()
  await expect(follow).toBeChecked()
  await visit(mia.page, 'basic')
  await mia.page.getByTestId('fixture-seek').click()
  await mia.panel.getByTestId('share-new').click()
  await expect(sam.page).toHaveURL(baseURL + '/basic')
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await expect(sam.video).toHaveJSProperty('paused', true)
  await follow.click()
  await expect(follow).not.toBeChecked()
  await visit(mia.page, 'shadow-dom')
  await mia.panel.getByTestId('share-new').click()
  await expect(sam.panel.getByTestId('reopen')).toHaveClass(/primary/)
  expect(visited).toEqual(['/strict-csp', '/basic'])
  expect(sam.page.context().pages()).toHaveLength(pages)
})

test('the main actions share only the final choice and preserve both video positions', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  const browser = sam.page.context()
  const before = browser.pages().length

  await visit(mia.page, 'shadow-dom')
  await mia.page.getByTestId('fixture-play').click()
  await expect.poll(() => position(mia.video)).toBeGreaterThan(0.5)
  await visit(mia.page, 'strict-csp')
  await mia.page.reload()
  await expect(mia.video).toHaveJSProperty('readyState', 4)
  await mia.video.evaluate((v: HTMLVideoElement) => {
    v.currentTime = 12
  })
  await expect(sam.panel.getByRole('heading', { name: /Basic player/ })).toBeVisible()
  await expect(sam.video).toHaveJSProperty('paused', true)
  expect(await position(sam.video)).toBeCloseTo(74, 1)

  const hostAction = mia.panel
    .getByRole('region', { name: 'Video source' })
    .locator('button.primary')
  await expect(hostAction).toHaveAccessibleName('Share new video')
  await hostAction.click()
  await expect(sam.panel.getByRole('heading', { name: /Room · Strict CSP/ })).toBeVisible()
  expect(await position(mia.video)).toBeCloseTo(12, 1)
  expect(browser.pages()).toHaveLength(before)

  const guestAction = sam.panel
    .getByRole('region', { name: 'Video source' })
    .locator('button.primary')
  await expect(guestAction).toHaveAccessibleName('Open and sync')
  const [opened] = await Promise.all([browser.waitForEvent('page'), guestAction.click()])
  await expect(opened).toHaveURL(baseURL + '/strict-csp')
  await expect.poll(() => position(movie(opened))).toBeCloseTo(12, 1)
  await mia.panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(movie(opened))).toBeCloseTo(22, 1)
  expect(await position(sam.video)).toBeCloseTo(74, 1)
  await expect(sam.page).toHaveURL(baseURL + '/basic')
})

test('looking around in a separate tab leaves the room running', async ({ pair }) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('play').click()
  await expectTogether(mia, sam)
  const at = await position(sam.video)
  const other = await mia.page.context().newPage()
  await other.goto(baseURL + '/strict-csp')
  await visit(other, 'shadow-dom')
  await other.reload()
  await other.getByTestId('fixture-play').click()
  await expect.poll(() => position(movie(other))).toBeGreaterThan(3)
  expect(await position(sam.video)).toBeGreaterThan(at + 2)
  await expect(sam.panel.getByRole('heading', { name: /Basic player/ })).toBeVisible()
  await expectTogether(mia, sam)
})

test('a slow shared player connects without asking for a retry or a second tab', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  const pages = sam.page.context().pages().length
  await sam.panel.getByTestId('follow-host').click()
  await expect(sam.panel.getByTestId('follow-host')).toBeChecked()
  await sam.page.route(baseURL + '/late', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Late player</title><main></main>' }),
  )
  await visit(mia.page, 'late')
  await mia.page.getByTestId('fixture-seek').click()
  await mia.panel.getByTestId('share-new').click()
  await expect(sam.page).toHaveURL(baseURL + '/late')
  // Leave the page without a player past the ordinary 2.5 s scan hint.
  await sam.page.waitForFunction(() => performance.now() >= 3500)
  await expect(sam.panel.getByText(/try again|attach to resume/i)).toHaveCount(0)
  await expect(sam.panel.getByTestId('reopen')).toHaveCount(0)
  await expect(sam.panel.getByText('Start the video on this page to sync.')).toBeVisible()
  await expect(sam.panel.getByTestId('choose')).toHaveCount(0)
  await expect(sam.panel.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled()
  await expect(sam.panel.getByTestId('play')).toHaveCount(0)
  await sam.page.evaluate(() => {
    const video = document.createElement('video')
    video.id = 'movie'
    video.src = '/media/movie.mp4'
    video.controls = true
    document.body.append(video)
  })
  await expect(sam.panel.getByTestId('attached')).toBeVisible()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  expect(sam.page.context().pages()).toHaveLength(pages)
})

test('a later host share supersedes a slow player without moving the guest’s other tab', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await sam.panel.getByTestId('follow-host').click()
  await expect(sam.panel.getByTestId('follow-host')).toBeChecked()
  const other = await sam.page.context().newPage()
  await other.goto(baseURL + '/ads')
  await visit(mia.page, 'late')
  await mia.panel.getByTestId('share-new').click()
  await expect(sam.page).toHaveURL(baseURL + '/late')
  await expect(sam.page.locator('video#tiny')).toHaveCount(1)
  await expect(sam.video).toHaveCount(0)
  await visit(mia.page, 'shadow-dom')
  await mia.video.evaluate((v: HTMLVideoElement) => {
    v.currentTime = 19
  })
  await mia.panel.getByRole('button', { name: /Share (current|new) video/ }).click()
  await expect(sam.page).toHaveURL(baseURL + '/shadow-dom')
  await expect.poll(() => position(sam.video)).toBeCloseTo(19, 1)
  await mia.panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(29, 1)
  await expect(other).toHaveURL(baseURL + '/ads')
  expect(await other.evaluate(() => document.visibilityState)).toBe('visible')
  expect(await position(movie(other))).toBe(0)
})

test('an explicit share can interrupt a series but the host’s next link alone cannot', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/spa/episode/1')
  await mia.panel.getByTestId('lock').click()
  await sam.panel.getByTestId('follow-host').click()
  await expect(sam.panel.getByTestId('follow-host')).toBeChecked()
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await mia.page.getByTestId('next-episode').click()
  await expect(mia.panel.getByRole('button', { name: 'Confirm next episode' })).toBeVisible()
  await expect(sam.page).toHaveURL(baseURL + '/spa/episode/1')
  await expect(sam.panel.getByTestId('play')).toBeDisabled()
  await mia.video.evaluate((v: HTMLVideoElement) => {
    v.pause()
    v.currentTime = 21
  })
  await mia.panel.getByTestId('share-new').click()
  await expect(sam.page).toHaveURL(baseURL + '/spa/episode/2')
  await expect(sam.panel.getByTestId('attached')).toBeVisible()
  await expect(sam.panel.getByTestId('play')).toBeDisabled()
  await expect.poll(() => position(sam.video)).toBeCloseTo(21, 1)
})

test('a numbered preview leaves the host free to share a different tab', async ({ pair }) => {
  const { mia, sam } = await pair('/spa/episode/1')
  await sam.panel.getByTestId('follow-host').click()
  await expect(sam.panel.getByTestId('follow-host')).toBeChecked()
  await mia.page.getByTestId('next-episode').click()
  const confirm = mia.panel.getByRole('button', { name: 'Confirm next episode' })
  await expect(confirm).toBeVisible()
  const other = await mia.page.context().newPage()
  await other.goto(baseURL + '/strict-csp')
  await expect(movie(other)).toHaveJSProperty('readyState', 4)
  await movie(other).evaluate((v: HTMLVideoElement) => {
    v.currentTime = 14
  })
  const panel = await openPanel(other)
  await expect(panel.getByTestId('choose')).toBeEnabled()
  await expect(panel.getByRole('button', { name: 'Confirm next episode' })).toHaveCount(0)
  await expect(confirm).toBeVisible()
  await expect(sam.page).toHaveURL(baseURL + '/spa/episode/1')
  await expect(panel.getByTestId('share-new')).toHaveClass(/primary/)
  await panel.getByTestId('share-new').click()
  await expect(sam.page).toHaveURL(baseURL + '/strict-csp')
  await expect.poll(() => position(sam.video)).toBeCloseTo(14, 1)
  await expect(confirm).toHaveCount(0)
})

test('closing the followed tab prevents later shares from opening a replacement', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  const other = await sam.page.context().newPage()
  await other.goto(baseURL + '/strict-csp')
  await sam.panel.getByTestId('follow-host').click()
  await expect(sam.panel.getByTestId('follow-host')).toBeChecked()
  await sam.page.close()
  await expect(sam.panel.getByTestId('attached')).toHaveCount(0)
  const before = sam.page.context().pages().length
  await visit(mia.page, 'shadow-dom')
  await mia.panel.getByRole('button', { name: /Share (current|new) video/ }).click()
  await expect(sam.panel.getByRole('heading', { name: /Room · Shadow DOM/ })).toBeVisible()
  await expect(sam.panel.getByTestId('reopen')).toBeEnabled()
  await expect(other).toHaveURL(baseURL + '/strict-csp')
  expect(sam.page.context().pages()).toHaveLength(before)
})
