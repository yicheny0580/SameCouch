import { expect } from '@playwright/test'
import { baseURL } from './chromium'
import { movie, openPanel, expectTogether, position, test, trackPause } from './friends'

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

test('a native pause stays on its frame through the room echo until a friend seeks', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await sam.panel.getByText('Player settings').click()
  const help = sam.panel.getByRole('button', { name: 'About tighter sync' })
  const note = sam.panel.getByText(/Leave it off for steadier playback/)
  await help.press('Enter')
  await expect(note).toBeVisible()
  await expect(sam.panel.getByTestId('precise')).toHaveAttribute('aria-checked', 'false')
  await help.press('Escape')
  await expect(note).toBeHidden()
  await expect(help).toBeFocused()
  await sam.panel.getByTestId('precise').click()
  await expect(sam.panel.getByTestId('precise')).toHaveAttribute('aria-checked', 'true')
  await mia.panel.getByTestId('play').click()
  await expectTogether(mia, sam)
  const checkPause = await trackPause(sam.video)
  await sam.page.getByTestId('fixture-pause').click()
  await expect(mia.video).toHaveJSProperty('paused', true)
  await expect(sam.panel.getByTestId('play')).toBeVisible()
  // Include a full driver refresh while stopped, not just the first playback tick.
  await sam.page.waitForTimeout(3700)
  const frame = await checkPause()
  for (const { panel } of [mia, sam]) {
    // The range input rounds the room clock to the nearest tenth of a second.
    const roomTime = Number(await panel.getByTestId('seek').inputValue())
    expect(Math.abs(roomTime - frame)).toBeLessThanOrEqual(0.051)
  }
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await expect(sam.video).toHaveJSProperty('paused', true)
  await sam.page.getByTestId('fixture-play').click()
  await expectTogether(mia, sam)
})

test('a delayed Play reply cannot undo the guest’s next Pause', async ({ pair }) => {
  const { mia, sam } = await pair('/basic')
  const worker = sam.page.context().serviceWorkers()[0]!
  // Gate just the reply to the local player in this temporary guest profile.
  // Both clicks, the ordered room operations and the two decoders stay real.
  const gate = await worker.evaluateHandle(() => {
    const send = chrome.tabs.sendMessage
    let held = false
    let unblock!: () => void
    const promise = new Promise<void>((resolve) => {
      unblock = resolve
    })
    const delayed = new Proxy(send, {
      apply(target, receiver, args) {
        const message = args[1]
        if (message?.to === 'driver' && message.type === 'sync' && message.playing) {
          held = true
          return promise.then(() => Reflect.apply(target, receiver, args))
        }
        return Reflect.apply(target, receiver, args)
      },
    })
    if (!Reflect.set(chrome.tabs, 'sendMessage', delayed))
      throw new Error('Cannot delay the test reply')
    return {
      held: () => held,
      release: () => {
        Reflect.set(chrome.tabs, 'sendMessage', send)
        unblock()
      },
    }
  })
  const checkPause = await trackPause(sam.video)
  try {
    await sam.page.getByTestId('fixture-play').click()
    await expect
      .poll(() => gate.evaluate((g) => g.held()), { intervals: [10, 15, 30], timeout: 2300 })
      .toBe(true)
    await sam.page.getByTestId('fixture-pause').click()
    await expect(sam.video).toHaveJSProperty('paused', true)
    // Beyond either input settling window but inside the 900 ms reply window.
    await sam.page.waitForTimeout(185)
  } finally {
    await gate.evaluate((g) => g.release())
    await gate.dispose()
  }
  await expect(mia.panel.getByTestId('play')).toBeVisible({ timeout: 3000 })
  await expect(mia.video).toHaveJSProperty('paused', true)
  await sam.page.waitForTimeout(1200)
  const frame = await checkPause()
  expect(
    Math.abs(Number(await mia.panel.getByTestId('seek').inputValue()) - frame),
  ).toBeLessThanOrEqual(0.051)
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
