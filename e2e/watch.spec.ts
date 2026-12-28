import { expect } from '@playwright/test'
import { baseURL } from './chromium'
import { movie, openPanel, expectTogether, position, test } from './friends'

test('two profiles play, recover blocked autoplay and keep the latest seek across refresh', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  // No click or evaluation in the follower document before autoplay. CDP evaluation
  // with userGesture:true would change the result even if it only read currentTime.
  await mia.panel.getByTestId('play').click()
  await expect(mia.video).toHaveJSProperty('paused', false)
  const prompt = sam.page.locator('[data-samecouch-prompt]')
  await expect(prompt).toHaveText('Click to unmute')
  await expect(sam.video).toHaveJSProperty('muted', true)
  await expect(sam.video).toHaveJSProperty('paused', false)
  await prompt.click()
  await expect(sam.video).toHaveJSProperty('muted', false)
  await expectTogether(mia, sam)

  await sam.page.getByTestId('fixture-pause').click()
  await expect(mia.video).toHaveJSProperty('paused', true)
  await sam.panel.close()
  await Promise.all([sam.page.reload(), mia.page.getByTestId('fixture-seek').click()])
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await expect(sam.video).toHaveJSProperty('paused', true)
  await expect.poll(() => position(mia.video)).toBeCloseTo(74, 1)
  const reopened = await openPanel(sam.page)
  await expect(reopened.getByTestId('connected')).toBeVisible()
  await expect(reopened.getByTestId('attached')).toBeVisible()
  expect(sam.page.url()).toBe(baseURL + '/basic')
})

test('a sync check between a guest click and its media event preserves play and pause', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  for (const action of ['play', 'pause']) {
    const button = sam.page.getByTestId('fixture-' + action)
    await button.evaluate((control) => {
      const video = document.querySelector('video#movie')!
      // Run one sync pass after the fixture changes paused, before Chromium
      // delivers the trusted play or pause event. The click itself is real.
      control.addEventListener('click', () => video.dispatchEvent(new Event('canplay')), {
        once: true,
      })
    })
    await button.click()
    await expect(mia.video).toHaveJSProperty('paused', action === 'pause')
    await expect(sam.video).toHaveJSProperty('paused', action === 'pause')
    if (action === 'play') await expectTogether(mia, sam)
  }
})

test('cross-host player, page CSP and explicit handoff survive frame and tab replacement', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/strict-csp', '/iframe-host')
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  expect(await sam.video.evaluate(() => location.hostname)).toBe('127.0.0.1')
  await sam.page.getByTestId('replace-frame').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)

  const copy = await sam.page.context().newPage()
  await copy.goto(baseURL + '/shadow-dom')
  await expect(movie(copy)).toHaveJSProperty('currentTime', 0)
  const panel = await openPanel(copy)
  await panel.getByTestId('share').click()
  await expect(panel.getByTestId('attached')).toContainText('localhost')
  await expect.poll(() => position(movie(copy))).toBeCloseTo(74, 1)
  await sam.page.close()
  await mia.page.getByTestId('fixture-restart').click()
  await expect.poll(() => position(movie(copy))).toBeCloseTo(0, 1)
  await copy.getByTestId('fixture-seek').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(74, 1)
  await copy.close()
  await expect(panel.getByTestId('connected')).toBeVisible()
  await expect(panel.getByTestId('attached')).toBeHidden()
})

test('the room waits for a real HLS network stall and resumes after recovery', async ({ pair }) => {
  const { mia, sam } = await pair('/hls')
  await expect(sam.video).toHaveJSProperty('readyState', 4)
  const network = await sam.page.context().newCDPSession(sam.page)
  const conditions = (downloadThroughput: number) =>
    network.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput,
      uploadThroughput: -1,
    })
  await network.send('Network.enable')
  await conditions(500)
  try {
    await mia.panel.getByTestId('play').click()
    await expect.poll(() => position(mia.video)).toBeGreaterThan(0.5)
    await expect.poll(() => position(sam.video)).toBeGreaterThan(0.5)
    await expect(sam.page.locator('#state')).toHaveText('Buffering', { timeout: 20_000 })
    await expect(mia.video).toHaveJSProperty('paused', true)
  } finally {
    await conditions(-1)
    await network.detach()
  }
  await expect(mia.video).toHaveJSProperty('paused', false, { timeout: 15_000 })
  await expect(sam.video).toHaveJSProperty('paused', false)
  await expectTogether(mia, sam)
})

test('ad quarantine lets the ad finish and preserves an explicit pause', async ({ pair }) => {
  const { mia, sam } = await pair('/ads')
  await mia.panel.getByTestId('play').click()
  await expect.poll(() => position(sam.video)).toBeGreaterThan(0.5)
  await sam.page.getByTestId('overlay-ad').click()
  const ad = sam.page.locator('#overlay')
  await expect(ad).toHaveJSProperty('paused', false)
  await expect(mia.video).toHaveJSProperty('paused', true)
  await expect(ad).toHaveJSProperty('paused', false)
  await expect(sam.panel.getByTestId('ad-toggle')).toHaveText('Ad detected')
  await expect(sam.panel.getByTestId('ad-toggle')).toBeDisabled()
  await expect(sam.panel.getByTestId('align')).toBeDisabled()
  await mia.panel.getByTestId('pause').click()
  await ad.evaluate((el) => {
    ;(el as HTMLVideoElement).currentTime = 14.8
  })
  await expect(ad).toHaveCount(0)
  await expect(sam.panel.getByTestId('ad-toggle')).toHaveText('Hold for ad')
  await expect(sam.panel.getByTestId('align')).toBeEnabled()
  await expect(sam.video).toHaveJSProperty('paused', true)
  await expect(mia.video).toHaveJSProperty('paused', true)
  await mia.panel.getByTestId('chat-input').fill('Ready for the next scene?')
  await mia.panel.getByTestId('send').click()
  await expect(sam.panel.getByText('Ready for the next scene?', { exact: true })).toBeVisible()
  await expect(mia.video).toHaveJSProperty('paused', true)
})

test('two viewers following an opted-in series advance once without another invite', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/spa/episode/1')
  for (const friend of [mia, sam]) await friend.panel.getByTestId('follow').click()
  await mia.panel.getByTestId('play').click()
  await expect.poll(() => position(sam.video)).toBeGreaterThan(0.5)
  await mia.page.getByTestId('auto-next').click()
  await expect.poll(() => position(sam.video)).toBeGreaterThan(200)
  for (const friend of [mia, sam]) {
    await expect(friend.page).toHaveURL(/\/spa\/episode\/2$/, { timeout: 15_000 })
    await expect(friend.panel.getByTestId('connected')).toBeVisible()
    await expect(friend.panel.getByTestId('attached')).toBeVisible()
    await expect(friend.video).toHaveJSProperty('paused', false)
    await expect.poll(() => position(friend.video)).toBeLessThan(15)
  }
  await expectTogether(mia, sam)
})

test('a manual hold and alignment keep an alternate cut local in both seek directions', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic', '/ads')
  const hold = sam.panel.getByTestId('ad-toggle')
  await hold.click()
  await expect(hold).toHaveAttribute('aria-pressed', 'true')
  await sam.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await sam.panel.getByTestId('align').click()
  await expect(hold).toHaveAttribute('aria-pressed', 'false')
  await expect(sam.panel.getByTestId('offset')).toHaveText('+74.00s')
  await expect.poll(() => position(mia.video)).toBeCloseTo(0, 1)
  await mia.panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(84, 1)
  await sam.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(0, 1)
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
})
