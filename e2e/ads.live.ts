import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { baseURL, launchProfile, triggerAction, waitForServices } from './chromium'
import { connect, measureGap, position } from './friends'

// Google's public HLS VOD sample IDs are documented at
// https://developers.google.com/ad-manager/dynamic-ad-insertion/streams.
// The sample is an SDK demonstration, not evidence about a particular publisher.
const inspector = 'https://googleads.github.io/googleads-ima-html5-dai/vsi/'

async function startDemo(page: Page) {
  await page.goto(inspector, { waitUntil: 'load' })
  await page.locator('#vod-radio').check()
  await page.locator('#cms-id').fill('2548831')
  await page.locator('#video-id').fill('tears-of-steel')
  await page.locator('#load-button').click()
  await page.locator('#play-button').click()
  // Let the initial spot finish before attaching. Never control the ad UI.
  await expect(page.locator('#ad-ui iframe')).toBeVisible()
  await expect(page.locator('#ad-ui iframe')).toBeHidden()
  await expect.poll(() => position(page.locator('#hls-content'))).toBeGreaterThan(11)
}

// A slightly earlier ad in the second browser can pause the first browser
// before its own break. Observe both independently, regardless of order.
async function observeBreak(name: string, video: Locator, panel: Page, clean?: Locator) {
  const marker = video.page().locator('#ad-ui iframe')
  const button = panel.getByTestId('ad-toggle')
  const timeline = panel.getByTestId('seek')
  const context = 'Viewer ' + name
  try {
    await expect(marker, context + ' should receive a real mid-roll').toBeVisible()
    const start = Date.now()
    console.log(context + ' entered the break at ' + (await position(video)).toFixed(3) + ' s.')
    await expect(button, context + ' should detect its own ad').toHaveText('Ad detected', {
      timeout: 3000,
    })
    await expect(button).toBeDisabled()
    await expect(panel.locator('.state')).toHaveText('Waiting')
    await expect(video).toHaveJSProperty('paused', false)
    if (clean) await expect(clean).toHaveJSProperty('paused', true)
    const held = Number(await timeline.inputValue())
    const adTime = await position(video)
    await expect.poll(() => position(video)).toBeGreaterThan(adTime + 4)
    await expect(marker).toBeVisible()
    expect(Number(await timeline.inputValue())).toBeCloseTo(held, 1)
    if (clean) expect(Math.abs((await position(clean)) - held)).toBeLessThan(0.25)
    await expect(marker).toBeHidden()
    const end = Date.now()
    console.log(context + ' finished its ad. Room held at ' + held + ' s.')
    return { start, end, held }
  } catch (error) {
    const state = await video
      .evaluate((el) => {
        const v = el as HTMLVideoElement
        return {
          time: v.currentTime,
          paused: v.paused,
          seeking: v.seeking,
          ready: v.readyState,
          id3: Array.from(v.textTracks).some(
            (t) => t.label.toLowerCase() === 'id3' && t.cues?.length,
          ),
        }
      })
      .catch(() => null)
    console.log(
      context + ' last playback sample',
      JSON.stringify({
        state,
        layer: await marker.isVisible().catch(() => false),
        control: await button.textContent({ timeout: 1500 }).catch(() => null),
      }),
    )
    throw error
  }
}

for (const twoStreams of [false, true]) {
  test(
    'Google DAI · ' +
      (twoStreams
        ? 'two live players present the same frames after an insert'
        : 'one live insert holds and releases a local reference clock'),
    async ({ headless }) => {
      await waitForServices()
      const profiles: BrowserContext[] = []
      async function open(demo: boolean) {
        const profile = await launchProfile(headless, undefined, true)
        profiles.push(profile)
        const page = profile.pages()[0] ?? (await profile.newPage())
        const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
        if (demo) {
          await startDemo(page)
          await triggerAction(page, worker)
        } else await page.goto(baseURL + '/basic')
        return page
      }
      try {
        const [left, right] = await Promise.allSettled([open(true), open(twoStreams)])
        if (left.status === 'rejected') throw left.reason
        if (right.status === 'rejected') throw right.reason
        const a = left.value.locator('#hls-content')
        const b = right.value.locator(twoStreams ? '#hls-content' : '#movie')
        const { panel: host } = await connect(left.value, 'Mia')
        const { panel: guest } = await connect(
          right.value,
          'Sam',
          await host.getByTestId('invite').inputValue(),
        )
        if (await host.getByTestId('pause').isVisible()) await host.getByTestId('pause').click()
        const timeline = host.getByTestId('seek')
        async function jump(seconds: number) {
          await timeline.fill(String(seconds))
          await timeline.press('Enter')
        }
        await jump(74)
        for (const video of [a, b]) {
          await expect.poll(() => position(video)).toBeCloseTo(74, 1)
          await expect(video).toHaveJSProperty('seeking', false)
        }
        await host.getByTestId('play').click()
        const [first, second] = await Promise.all([
          observeBreak('A', a, host, twoStreams ? undefined : b),
          twoStreams ? observeBreak('B', b, guest) : undefined,
        ])
        if (second) {
          console.log(
            'Breaks started ' +
              Math.abs(first.start - second.start) +
              ' ms apart. Overlap ' +
              Math.max(0, Math.min(first.end, second.end) - Math.max(first.start, second.start)) +
              ' ms.',
          )
        }
        for (const video of [a, b]) await expect(video).toHaveJSProperty('paused', false)
        await expect.poll(() => position(a)).toBeGreaterThan(94)
        await expect.poll(() => position(b)).toBeGreaterThan(twoStreams ? 94 : first.held + 3)
        if (twoStreams) {
          const reading = await measureGap(a, b)
          expect(reading.matched).toBeGreaterThanOrEqual(3)
          console.log(
            reading.matched +
              ' paired frames, median ' +
              ((reading.median ?? Infinity) * 1000).toFixed(1) +
              ' ms',
          )
          expect(reading.median).toBeLessThanOrEqual(0.15)
        }
        await guest.getByTestId('pause').click()
        await expect(a).toHaveJSProperty('paused', true)
        await expect(b).toHaveJSProperty('paused', true)
        await jump(68)
        for (const video of [a, b]) await expect.poll(() => position(video)).toBeCloseTo(68, 1)
        await jump(102)
        await expect.poll(() => position(a)).toBeGreaterThan(110)
        for (const video of [a, b]) {
          await expect(video).toHaveJSProperty('seeking', false)
          await expect
            .poll(() => video.evaluate((v) => (v as HTMLVideoElement).readyState))
            .toBeGreaterThanOrEqual(2)
        }
        const times = await Promise.all([position(a), position(b)])
        console.log(
          'Stream clocks at 102 content seconds',
          times.map((t) => t.toFixed(3)),
        )
        expect(times[0]).toBeLessThan(114)
        if (twoStreams) expect(Math.abs(times[0] - times[1])).toBeLessThanOrEqual(0.15)
        else expect(times[1]).toBeCloseTo(102, 1)
        await host.getByTestId('leave').click()
      } finally {
        await Promise.all(profiles.map((profile) => profile.close()))
      }
    },
  )
}
