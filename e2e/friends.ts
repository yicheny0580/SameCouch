import {
  expect,
  test as base,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { baseURL, launchProfile, waitForServices } from './chromium'

export function movie(page: Page) {
  return new URL(page.url()).pathname === '/iframe-host'
    ? page.frameLocator('iframe').locator('video#movie')
    : page.locator('video#movie')
}

export function position(video: Locator) {
  return video.evaluate((el) => (el as HTMLVideoElement).currentTime)
}

// Checking the final position alone misses a pause or seek that was undone.
export async function trackInterruptions(video: Locator) {
  const handle = await video.evaluateHandle((element) => {
    const controller = new AbortController()
    const counts = { seeks: 0, pauses: 0 }
    const { signal } = controller
    element.addEventListener('seeking', () => counts.seeks++, { signal })
    element.addEventListener('pause', () => counts.pauses++, { signal })
    return () => {
      controller.abort()
      return counts
    }
  })
  return async () => {
    try {
      expect(await handle.evaluate((stop) => stop())).toEqual({ seeks: 0, pauses: 0 })
    } finally {
      await handle.dispose()
    }
  }
}

// A player can report paused before an echoed command silently seeks it forward.
// Measure the media clock at the first pause and count even a seek that gets undone.
export async function trackPause(video: Locator) {
  const sample = await video.evaluateHandle((node) => {
    const v = node as HTMLVideoElement
    const controller = new AbortController()
    const sample = { position: -1, seeks: 0, restarts: 0 }
    const { signal } = controller
    v.addEventListener(
      'pause',
      () => {
        sample.position = v.currentTime
        v.addEventListener('seeking', () => sample.seeks++, { signal })
        v.addEventListener('play', () => sample.restarts++, { signal })
      },
      { once: true, signal },
    )
    return () => {
      controller.abort()
      return {
        ...sample,
        deltaMs: Math.round((v.currentTime - sample.position) * 1000),
        paused: v.paused,
        connected: v.isConnected,
      }
    }
  })
  return async () => {
    try {
      const result = await sample.evaluate((read) => read())
      expect(result.position).toBeGreaterThan(0)
      expect(result).toMatchObject({
        paused: true,
        connected: true,
        seeks: 0,
        restarts: 0,
        deltaMs: 0,
      })
      return result.position
    } finally {
      await sample.dispose()
    }
  }
}

// A click that never reaches the player can also leave both clocks running.
export async function trackGuestResume(video: Locator) {
  const sample = await video.evaluateHandle((node) => {
    const controller = new AbortController()
    const { signal } = controller
    const events: string[] = []
    node.addEventListener('pause', () => events.push('pause'), { signal })
    node.addEventListener('seeking', () => events.push('seeking'), { signal })
    node.addEventListener(
      'play',
      () => {
        // Ignore a queued notification from the host's initial Play.
        if (events.length) events.push('play')
      },
      { signal },
    )
    return () => {
      controller.abort()
      return events
    }
  })
  return async () => {
    try {
      expect(await sample.evaluate((read) => read())).toEqual(['pause', 'play'])
    } finally {
      await sample.dispose()
    }
  }
}

// Measure overlapping presentation windows inside the two browser processes.
// Wall-clock timestamps avoid counting delays between separate CDP replies as drift.
function sample(locator: Locator) {
  return locator.evaluate(async (node) => {
    const video = node as HTMLVideoElement
    const frames: { time: number; at: number; rate: number }[] = []
    const capture: VideoFrameRequestCallback = (_, metadata) => {
      if (!video.paused && !video.seeking && video.readyState >= 3 && metadata.mediaTime >= 0.5) {
        frames.push({
          time: metadata.mediaTime,
          at: performance.timeOrigin + metadata.expectedDisplayTime,
          rate: video.playbackRate,
        })
      }
      id = video.requestVideoFrameCallback(capture)
    }
    let id = video.requestVideoFrameCallback(capture)
    await new Promise((resolve) => setTimeout(resolve, 1800))
    video.cancelVideoFrameCallback(id)
    return {
      frames,
      stats: {
        at: Date.now(),
        visible: document.visibilityState,
        time: video.currentTime,
        paused: video.paused,
        seeking: video.seeking,
        readyState: video.readyState,
        rate: video.playbackRate,
        bufferedEnd: video.buffered.length ? video.buffered.end(video.buffered.length - 1) : null,
        count: frames.length,
      },
    }
  })
}

type Sample = Awaited<ReturnType<typeof sample>>

function frameGap(first: Sample, second: Sample, rightInsertSeconds = 0) {
  const gaps: number[] = []
  for (const a of first.frames) {
    const b = second.frames.reduce(
      (nearest, item) =>
        !nearest || Math.abs(item.at - a.at) < Math.abs(nearest.at - a.at) ? item : nearest,
      second.frames[0],
    )
    if (!b || Math.abs(a.at - b.at) > 40) continue
    gaps.push(Math.abs(a.time - (b.time - rightInsertSeconds + ((a.at - b.at) * b.rate) / 1000)))
  }
  // A single lucky frame gives a misleading result. Require a median of three or more.
  const median =
    gaps.length >= 3 ? gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] : undefined
  return { left: first.stats, right: second.stats, matched: gaps.length, median }
}

export async function measureGap(left: Locator, right: Locator, rightInsertSeconds = 0) {
  const [first, second] = await Promise.all([sample(left), sample(right)])
  return frameGap(first, second, rightInsertSeconds)
}

// Sample all profiles in one window so pairwise results cover the same moments.
export async function measureGroup(players: Locator[]) {
  const samples = await Promise.all(players.map(sample))
  return samples.flatMap((first, i) =>
    samples.slice(i + 1).map((second) => frameGap(first, second)),
  )
}

export async function expectTogether(left: Friend, right: Friend) {
  const samples: Array<Awaited<ReturnType<typeof measureGap>> & { roomTime: number[] }> = []
  try {
    await expect
      .poll(async () => {
        const result = await measureGap(left.video, right.video)
        const roomTime = await Promise.all(
          [left, right].map(async (friend) =>
            Number(await friend.panel.getByTestId('seek').inputValue()),
          ),
        )
        samples.push({ ...result, roomTime })
        return result.median ?? Infinity
      })
      .toBeLessThanOrEqual(0.15)
  } catch (error) {
    // Keep only the media clocks and playback flags. Never attach private room state.
    if (process.env.CI) console.warn('Playback clocks', JSON.stringify(samples))
    await test.info().attach('playback-clocks', {
      body: JSON.stringify(samples, null, 2),
      contentType: 'application/json',
    })
    throw error
  }
}

interface Friend {
  page: Page
  panel: Page
  video: Locator
}

/** Use an extension window for the panel to keep the selected media visible on both profiles. */
export async function openPanel(page: Page) {
  await page.bringToFront()
  const context = page.context()
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  const [panel] = await Promise.all([
    context.waitForEvent('page', (p) => p.url().includes('sidepanel.html?tabId=')),
    worker.evaluate(async () => {
      // Each disposable profile has one normal window. Ignore the panel popups.
      // Two tabs can have identical URLs and a site can redirect mid-navigation.
      const tabs = await chrome.tabs.query({ active: true, windowType: 'normal' })
      const tab = tabs.length === 1 ? tabs[0] : undefined
      if (!tab?.id) throw new Error('Expected one active tab in the test window')
      await chrome.windows.create({
        type: 'popup',
        width: 420,
        height: 800,
        focused: true,
        url: chrome.runtime.getURL('sidepanel.html?tabId=' + tab.id),
      })
    }),
  ])
  await panel.waitForURL('chrome-extension://*/sidepanel.html?*')
  return panel
}

// Playwright includes fill arguments in failures. Never echo an invitation into CI.
export async function fillInvite(panel: Page, value: string) {
  try {
    await panel.getByTestId('join-input').fill(value)
  } catch {
    throw new Error('Could not fill the invitation field.')
  }
}

export async function connect(page: Page, name: string, invite?: string): Promise<Friend> {
  const panel = await openPanel(page)
  await panel.getByTestId('nickname').fill(name)
  if (invite) await fillInvite(panel, invite)
  await panel.getByTestId(invite ? 'join' : 'create').click()
  await expect(panel.getByTestId('connected')).toBeVisible()
  await panel.getByTestId('share').click()
  await expect(panel.getByTestId('attached')).toBeVisible()
  return { page, panel, video: movie(page) }
}

type Start = (firstRoute?: string, secondRoute?: string) => Promise<{ mia: Friend; guest: Page }>
type Pair = (firstRoute: string, secondRoute?: string) => Promise<{ mia: Friend; sam: Friend }>

export const test = base.extend<{ start: Start; pair: Pair }>({
  start: async ({ headless }, use) => {
    const profiles: BrowserContext[] = []
    async function load(route: string) {
      const context = await launchProfile(headless)
      profiles.push(context)
      context.setDefaultTimeout(20_000)
      const page = context.pages()[0] ?? (await context.newPage())
      await page.goto(baseURL + route)
      return page
    }
    await waitForServices()
    try {
      await use(async (firstRoute = '/basic', secondRoute = firstRoute) => {
        const [left, right] = await Promise.allSettled([load(firstRoute), load(secondRoute)])
        if (left.status === 'rejected') throw left.reason
        if (right.status === 'rejected') throw right.reason
        return { mia: await connect(left.value, 'Mia'), guest: right.value }
      })
    } finally {
      await Promise.all(profiles.map((context) => context.close()))
    }
  },
  pair: async ({ start }, use) => {
    await use(async (firstRoute, secondRoute) => {
      const { mia, guest } = await start(firstRoute, secondRoute)
      const invitation = await mia.panel.getByTestId('invite').inputValue()
      if (!invitation.includes('#')) throw new Error('Missing private invitation')
      const sam = await connect(guest, 'Sam', invitation)
      return { mia, sam }
    })
  },
})
