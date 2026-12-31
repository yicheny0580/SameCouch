import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { launchProfile, openPublicPlayer, triggerAction, waitForServices } from './chromium'
import { connect, measureGap, openPanel, trackGuestResume, trackPause } from './friends'

// Only public pages, temporary profiles and a local room. No login, network interception,
// site mocks, ad controls or changes to browser policy. Ambiguous results fail the check.
const sites = {
  'YouTube buffered': 'https://www.youtube.com/watch?v=eRsGyueVLvQ',
  YouTube: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
  Bilibili: 'https://www.bilibili.com/video/BV1Fb4111732/?p=1',
  'Bilibili autoplay': 'https://www.bilibili.com/video/BV1VY411d7mc/?p=1',
  Kubb: 'https://www.kubb.tv/play/kkWWso8gOyG',
}

// Both sites can put a transparent control layer over the movie.
async function clickMovie(video: Locator) {
  await video.scrollIntoViewIfNeeded()
  const box = await video.boundingBox()
  if (!box) throw new Error('No visible player.')
  await video.page().mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.45)
}

async function media(video: Locator) {
  return video.evaluate((node) => {
    const v = node as HTMLVideoElement
    return {
      paused: v.paused,
      muted: v.muted,
      seeking: v.seeking,
      visible: document.visibilityState,
      ready: v.readyState,
      error: v.error?.code,
      needsClick: !!document.querySelector('[data-samecouch-prompt]'),
      signIn:
        location.hostname === 'www.bilibili.com' &&
        v.paused &&
        !!document
          .querySelector('.bili-mini-content-wp')
          ?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
      time: v.currentTime,
      duration: v.duration,
      decoded:
        v.readyState >= 2 && !v.seeking && !v.error && v.offsetWidth > 120 && v.duration > 180,
      buffered: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0,
    }
  })
}

async function pausedAt(videos: Locator[], time: number) {
  await expect
    .poll(
      async () => {
        const samples = await Promise.all(videos.map(media))
        return samples.every((s) => s.decoded && s.paused && Math.abs(s.time - time) < 0.2)
      },
      { message: 'Both main videos should have decoded the target frame while paused.' },
    )
    .toBe(true)
}

async function playingTogether(a: Locator, b: Locator) {
  let pairs = 0
  let milliseconds = Infinity
  let diagnostic = Date.now() + 6_000
  const clicked = new Set<Page>()
  const ready = async () => {
    const players = await Promise.all([media(a), media(b)])
    for (const [index, locator] of [a, b].entries()) {
      const v = players[index]
      const page = locator.page()
      if (v?.signIn) {
        throw new Error(
          'Bilibili is showing a sign-in dialog. Playback could not be verified in this profile.',
        )
      }
      if (v?.paused && v.needsClick && !clicked.has(page)) {
        // Only the extension's local playback recovery. Leave site controls,
        // ad UI and the independent unmute decision alone.
        const prompt = page
          .locator('button[data-samecouch-prompt]')
          .filter({ hasText: /^Click to play$/ })
        if (await prompt.isVisible()) {
          clicked.add(page)
          await prompt.click()
          console.log('Viewer ' + (index + 1) + ' clicked the local play prompt once.')
        }
      }
    }
    if (Date.now() >= diagnostic) {
      console.log('Playback check', JSON.stringify({ players, pairs, milliseconds }))
      diagnostic = Date.now() + 30_000
    }
    return players.every((s) => s.decoded && !s.paused)
  }
  await expect
    .poll(
      async () => {
        if (!(await ready())) return Infinity
        const reading = await measureGap(a, b)
        if (!(await ready()) || reading.median === undefined) return Infinity
        pairs = reading.matched
        milliseconds = 1000 * reading.median
        return milliseconds
      },
      { timeout: 75_000, message: 'Both main videos should be presenting frames in sync.' },
    )
    .toBeLessThanOrEqual(150)
  console.log(pairs + ' matched frames, median gap ' + milliseconds.toFixed(1) + ' ms')
}

function observeSeeks(page: Page) {
  return page.evaluateHandle(() => {
    const evidence = { adapter: false }
    document.addEventListener(
      'samecouch:seek',
      (event) => {
        // The MAIN script prevents default only when the site's own seek method accepts.
        if (event.defaultPrevented) evidence.adapter = true
      },
      true,
    )
    return evidence
  })
}

async function confirmedMedia(panel: Page, expected: string) {
  // Extract only a yes/no answer for this public video. Keep the browser checkpoint private.
  await expect
    .poll(async () =>
      panel.evaluate(async (key) => {
        const { resume } = await chrome.storage.session.get('resume')
        return (
          Array.isArray(resume) && resume.length === 1 && resume[0]?.room.anchor?.mediaId === key
        )
      }, expected),
    )
    .toBe(true)
}

async function advancePart(left: Page, right: Page, host: Page, guest: Page) {
  const a = left.locator('video:visible').first()
  const b = right.locator('video:visible').first()
  for (const panel of [host, guest]) {
    await confirmedMedia(panel, 'bili:BV1VY411d7mc:1')
    await panel.getByTestId('follow').click()
    await expect(panel.getByTestId('follow')).toBeChecked()
  }
  if (await host.getByTestId('play').isVisible()) await host.getByTestId('play').click()
  await playingTogether(a, b)
  await guest.getByTestId('pause').click()
  await expect(host.getByTestId('play')).toBeVisible()
  const slider = host.getByTestId('seek')
  const duration = Number(await slider.getAttribute('max'))
  const box = await slider.boundingBox()
  if (!box) throw new Error('Cannot use the timeline')
  await slider.click({ position: { x: box.width - 12, y: box.height / 2 } })
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(duration - 20)
  const last = Number(await slider.inputValue())
  expect(last).toBeLessThan(duration)
  await pausedAt([a, b], last)
  console.log('Letting the final ' + (duration - last).toFixed(1) + ' seconds play through.')
  await host.getByTestId('play').click()
  // Some sites require their tab to be active to advance automatically.
  await Promise.all([left.bringToFront(), right.bringToFront()])
  await expect
    .poll(async () => [left, right].map((page) => new URL(page.url()).searchParams.get('p')), {
      timeout: 50_000,
      message: 'Both real players must advance to part two.',
    })
    .toEqual(['2', '2'])
  for (const panel of [host, guest]) {
    await confirmedMedia(panel, 'bili:BV1VY411d7mc:2')
    await expect(panel.getByTestId('attached')).toBeVisible()
    await expect(
      panel.getByRole('region', { name: 'Participants' }).getByRole('heading'),
    ).toContainText('2/8')
  }
  await playingTogether(a, b)
  await guest.getByTestId('pause').click()
  await expect(host.getByTestId('play')).toBeVisible()
  await pausedAt([a, b], Number(await slider.inputValue()))
  await host.getByTestId('leave').click()
}

test('Follow host · skip a Bilibili preview and switch from YouTube to Kubb in place', async ({
  headless,
}) => {
  await waitForServices()
  const contexts: BrowserContext[] = []
  async function viewer(name: string, invite?: string) {
    const context = await launchProfile(headless, undefined, true)
    contexts.push(context)
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    const page = context.pages()[0] ?? (await context.newPage())
    await page.setViewportSize({ width: 1280, height: 768 })
    await openPublicPlayer(page, sites['YouTube buffered'])
    await triggerAction(page, worker)
    const { panel } = await connect(page, name, invite)
    return { page, panel, worker, video: page.locator('video:visible').first() }
  }
  try {
    const host = await viewer('Mia')
    const guest = await viewer('Sam', await host.panel.getByTestId('invite').inputValue())
    if (await host.panel.getByTestId('play').isVisible())
      await host.panel.getByTestId('play').click()
    await playingTogether(host.video, guest.video)
    const follow = guest.panel.getByTestId('follow-host')
    await follow.click()
    await expect(follow).toBeChecked()
    const count = guest.page.context().pages().length
    // Keep only counts. A site can add private data to its redirects.
    let changes = 0
    let unexpected = 0
    guest.page.on('framenavigated', (frame) => {
      if (frame !== guest.page.mainFrame()) return
      changes++
      if (new URL(frame.url()).origin !== new URL(sites.Kubb).origin) unexpected++
    })
    await openPublicPlayer(host.page, sites['Bilibili autoplay'])
    await expect(host.panel.getByTestId('attached')).toHaveCount(0)
    await host.page.reload({ waitUntil: 'domcontentloaded' })
    await openPublicPlayer(host.page, sites.Kubb)
    await triggerAction(host.page, host.worker)
    await host.video.evaluate((v: HTMLVideoElement) => v.pause())
    const initial = await media(host.video)
    await expect(guest.panel.getByTestId('attached')).toBeVisible()
    expect(changes).toBe(0)
    await expect(host.panel.getByTestId('share-new')).toHaveClass(/primary/)
    await host.panel.getByTestId('share-new').click()
    await guest.page.waitForURL((url) => url.origin === new URL(sites.Kubb).origin)
    await expect(guest.panel.getByText(/video tab’s toolbar to sync/)).toBeVisible()
    await triggerAction(guest.page, guest.worker)
    await expect(guest.panel.getByTestId('attached')).toContainText('kubb.tv')
    await pausedAt([host.video, guest.video], initial.time)
    await host.panel.getByTestId('play').click()
    await playingTogether(host.video, guest.video)
    await guest.panel.getByTestId('pause').click()
    await expect(host.video).toHaveJSProperty('paused', true)
    await expect(follow).toBeChecked()
    expect(changes).toBeGreaterThan(0)
    expect(unexpected).toBe(0)
    expect(guest.page.context().pages()).toHaveLength(count)
    await host.panel.getByTestId('leave').click()
    await guest.panel.getByTestId('leave').click()
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()))
  }
})

test('Bilibili to Kubb · close the first tab and share the other site from its own clock', async ({
  headless,
}) => {
  await waitForServices()
  const context = await launchProfile(headless, undefined, true)
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    const first = context.pages()[0] ?? (await context.newPage())
    await openPublicPlayer(first, sites.Bilibili)
    await triggerAction(first, worker)
    const { panel: original } = await connect(first, 'Mia')
    await confirmedMedia(original, 'bili:BV1Fb4111732:1')
    if (await original.getByTestId('pause').isVisible()) await original.getByTestId('pause').click()
    const slider = original.getByTestId('seek')
    await slider.fill('42')
    await slider.press('Enter')
    await expect(slider).toHaveValue('42')
    await first.close()
    await expect(original.getByTestId('attached')).toHaveCount(0)
    await expect(original.getByRole('region', { name: 'Playback' })).toHaveCount(0)

    const next = await context.newPage()
    await openPublicPlayer(next, sites.Kubb)
    await triggerAction(next, worker)
    const video = next.locator('video:visible').first()
    await video.evaluate((el) => (el as HTMLVideoElement).pause())
    const before = await media(video)
    expect(before.decoded && before.paused).toBe(true)
    expect(Math.abs(before.time - 42)).toBeGreaterThan(5)
    const panel = await openPanel(next)
    await expect(panel.getByRole('region', { name: 'Playback' })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Share current video' }).click()
    await confirmedMedia(panel, 'web:' + sites.Kubb)
    await expect(panel.getByTestId('attached')).toContainText('kubb.tv')
    await expect
      .poll(
        async () =>
          (await panel.locator('.media-title').innerText()) ===
          (await next.title()).trim().slice(0, 160),
      )
      .toBe(true)
    await expect
      .poll(async () => Number(await panel.getByTestId('seek').inputValue()))
      .toBeCloseTo(before.time, 0)
    await pausedAt([video], before.time)
    await expect
      .poll(async () => Number(await panel.getByTestId('seek').getAttribute('max')))
      .toBeCloseTo(before.duration, 0)
    await panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
    await pausedAt([video], before.time + 10)
    await original.getByTestId('leave').click()
  } finally {
    await context.close()
  }
})

for (const name of ['Bilibili autoplay', 'YouTube buffered'] as const) {
  test(name + ' · keep the paused frame after a click or Space', async ({ headless }) => {
    await waitForServices()
    const context = await launchProfile(headless, undefined, true)
    try {
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
      const page = context.pages()[0] ?? (await context.newPage())
      await page.setViewportSize({ width: 1280, height: 768 })
      await openPublicPlayer(page, sites[name])
      await triggerAction(page, worker)
      const { panel } = await connect(page, 'Mia')
      const video = page.locator('video:visible').first()
      async function sample() {
        const state = await media(video)
        if (state.signIn) throw new Error('Bilibili requires sign-in for this profile.')
        return state
      }
      for (const input of ['click', 'Space']) {
        const play = panel.getByTestId('play')
        if (await play.isVisible()) await play.click()
        await page.bringToFront()
        const start = await sample()
        await expect
          .poll(async () => {
            const current = await sample()
            return current.decoded && !current.paused && current.time > start.time + 1
          })
          .toBe(true)
        const checkPause = await trackPause(video)
        if (input === 'click') await clickMovie(video)
        else await page.keyboard.press('Space')
        await expect
          .poll(
            async () => ({
              playerPaused: (await sample()).paused,
              roomPaused: await play.isVisible(),
            }),
            { timeout: 5000, message: name + ' native pause by ' + input },
          )
          .toEqual({ playerPaused: true, roomPaused: true })
        // Cover the driver's 900 ms command wait and the next correction tick.
        await page.waitForTimeout(1200)
        const frame = await checkPause()
        const roomTime = Number(await panel.getByTestId('seek').inputValue())
        expect(Math.abs(roomTime - frame)).toBeLessThanOrEqual(0.051)
        console.log(name, input, 'held the paused frame with no seek')
      }
      await panel.getByTestId('leave').click()
    } finally {
      await context.close()
    }
  })
}

const pairs = [
  ...Object.entries(sites).map(([name, url]) => ({ name, url, hostOnly: false })),
  { name: 'Bilibili autoplay', url: sites['Bilibili autoplay'], hostOnly: true },
  { name: 'YouTube buffered', url: sites['YouTube buffered'], hostOnly: true },
]
for (const { name, url, hostOnly } of pairs) {
  const autoplay = name === 'Bilibili autoplay' && !hostOnly
  const buffered = name === 'YouTube buffered'
  test(
    name +
      (hostOnly
        ? ' · a guest pause under host-only controls resumes locally'
        : autoplay
          ? ' · both viewers follow the next numbered part'
          : buffered
            ? ' · play, guest pause, buffered seek, resume and refresh'
            : ' · share, play, pause from peer, long seek, resume and refresh'),
    async ({ headless }) => {
      await waitForServices()
      const contexts: BrowserContext[] = []
      const failures = new Set<string>()
      async function open() {
        const context = await launchProfile(headless, undefined, true)
        contexts.push(context)
        context.setDefaultTimeout(25_000)
        const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
        const page = context.pages()[0] ?? (await context.newPage())
        page.on('response', (response) => {
          const status = response.status()
          if (
            status >= 400 &&
            ['media', 'xhr', 'fetch'].includes(response.request().resourceType())
          ) {
            failures.add(new URL(response.url()).hostname + ' ' + status)
          }
        })
        await page.setViewportSize({ width: 1280, height: 768 })
        await openPublicPlayer(page, url)
        await triggerAction(page, worker)
        return page
      }
      try {
        const left = await open()
        const right = await open()
        const { panel: host } = await connect(left, 'Mia')
        const { panel: guest } = await connect(
          right,
          'Sam',
          await host.getByTestId('invite').inputValue(),
        )
        // Keep public playback flags only. A URL, screenshot or full panel
        // dump could include a private invitation or site-specific identifiers.
        async function reportFailure() {
          for (const [page, panel] of [
            [left, host],
            [right, guest],
          ] as const) {
            console.log(
              'Last sample',
              JSON.stringify({
                part: Number(new URL(page.url()).searchParams.get('p') ?? 1),
                video: await media(page.locator('video:visible').first()).catch(() => null),
                playerError: await panel
                  .getByText(/YouTube could not load the video/)
                  .isVisible()
                  .catch(() => false),
                signInNotice: await panel
                  .getByText('Check the sign-in prompt on Bilibili.', { exact: true })
                  .isVisible()
                  .catch(() => false),
                status: await panel
                  .locator('.state,.person .status')
                  .allTextContents()
                  .catch(() => []),
              }),
            )
          }
        }
        try {
          if (autoplay) return await advancePart(left, right, host, guest)
          if (name === 'Bilibili autoplay') await confirmedMedia(host, 'bili:BV1VY411d7mc:1')
          if (name === 'Bilibili') await confirmedMedia(host, 'bili:BV1Fb4111732:1')
          if (name === 'YouTube') await confirmedMedia(host, 'yt:aqz-KE-bpKQ')
          if (buffered) await confirmedMedia(host, 'yt:eRsGyueVLvQ')
          const a = left.locator('video:visible').first()
          const b = right.locator('video:visible').first()
          const slider = host.getByTestId('seek')
          const duration = Number(await slider.getAttribute('max'))
          expect(duration).toBeGreaterThan(180)
          console.log(
            name +
              ' · ' +
              left.context().browser()?.version() +
              ' · ' +
              Math.round(duration) +
              ' s',
          )
          if (hostOnly) await host.getByTestId('lock').click()
          if (await host.getByTestId('play').isVisible()) await host.getByTestId('play').click()
          await playingTogether(a, b)
          if (hostOnly) {
            await expect(guest.getByTestId('pause')).toBeDisabled()
            await right.bringToFront()
            const checkResume = await trackGuestResume(b)
            await clickMovie(b)
            await expect(a).toHaveJSProperty('paused', false)
            await playingTogether(a, b)
            await checkResume()
            await host.getByTestId('pause').click()
            await expect(b).toHaveJSProperty('paused', true)
            await host.getByTestId('leave').click()
            return
          }
          await guest.getByTestId('pause').click()
          await expect(host.getByTestId('play')).toBeVisible()
          await pausedAt([a, b], Number(await slider.inputValue()))
          const before = await Promise.all([a, b].map(media))
          const seeks = await Promise.all([left, right].map(observeSeeks))
          const documents = () =>
            Promise.all([left, right].map((page) => page.evaluate(() => performance.timeOrigin)))
          const loaded = await documents()
          if (buffered) {
            // Keep this short-seek case independent. A successful seek within
            // playable media does not say that a remote segment can be fetched.
            for (const video of [a, b]) {
              await expect
                .poll(() =>
                  video.evaluate((el) => {
                    const { buffered } = el as HTMLVideoElement
                    for (let i = 0; i < buffered.length; i++) {
                      if (buffered.start(i) <= 12 && buffered.end(i) >= 15) return true
                    }
                    return false
                  }),
                )
                .toBe(true)
            }
            await slider.fill('12')
            await slider.press('Enter')
            await expect(slider).toHaveValue('12')
          } else {
            const box = await slider.boundingBox()
            if (!box) throw new Error('Cannot use the room timeline')
            await slider.click({ position: { x: box.width * 0.67, y: box.height / 2 } })
            await expect
              .poll(async () => Number(await slider.inputValue()))
              .toBeGreaterThan(0.55 * duration)
          }
          const target = Number(await slider.inputValue())
          console.log(
            'Seek to ' +
              target +
              ' s, buffered through ' +
              before.map((m) => Math.round(m.buffered)).join(' and ') +
              ' s',
          )
          if (!buffered) expect(target).toBeGreaterThan(Math.max(...before.map((m) => m.buffered)))
          if (name !== 'Kubb') {
            await expect
              .poll(async () =>
                Promise.all(seeks.map((handle) => handle.evaluate((s) => s.adapter))),
              )
              .toEqual([true, true])
            console.log('Both site seek adapters handled the jump.')
          }
          await pausedAt([a, b], target)
          expect(await documents()).toEqual(loaded)
          await guest.getByTestId('play').click()
          await playingTogether(a, b)
          await host.getByTestId('pause').click()
          await expect(host.getByTestId('play')).toBeVisible()
          const old = Number(await slider.inputValue())
          await pausedAt([a, b], old)
          await Promise.all([
            right.reload({ waitUntil: 'domcontentloaded', timeout: 45_000 }),
            host.getByRole('button', { name: 'Back 10 seconds' }).click(),
          ])
          await expect(guest.getByTestId('attached')).toBeVisible()
          await pausedAt([a, b], old - 10)
          console.log('Refreshed player caught up at ' + (old - 10).toFixed(1) + ' s.')
          await host.getByTestId('leave').click()
        } catch (error) {
          await reportFailure()
          throw error
        }
      } finally {
        if (failures.size) console.log('HTTP errors by host', Array.from(failures).slice(0, 8))
        await Promise.all(contexts.map((c) => c.close()))
      }
    },
  )
}
