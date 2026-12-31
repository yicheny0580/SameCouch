import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, type CDPSession, type Locator } from '@playwright/test'
import { baseURL, launchProfile } from './chromium'
import { movie, openPanel, position, trackInterruptions } from './friends'

async function snapshot(session: CDPSession) {
  const { processInfo } = await session.send('SystemInfo.getProcessInfo')
  return { processes: processInfo.filter((p) => p.type === 'renderer'), at: performance.now() }
}

type Sample = Awaited<ReturnType<typeof snapshot>>

// On macOS a renderer's RSS includes a large set of shared Chrome pages.
function physicalBytes(pid: number) {
  if (process.platform !== 'darwin') return
  const result = spawnSync('/usr/bin/footprint', ['-p', String(pid), '-f', 'bytes'], {
    encoding: 'utf8',
    timeout: 3000,
  })
  if (result.status === 0) return Number(/phys_footprint:\s*(\d+)/.exec(result.stdout)?.[1])
}

// Only inspect renderer IDs from this temporary browser. Never log command
// lines. CPU and resident pages vary by machine and are diagnostic only.
function extensionCost(start: Sample, end: Sample) {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return
  let rss = 0
  let footprint = 0
  let cpu = 0
  for (const { id, cpuTime } of end.processes) {
    const previous = start.processes.find((p) => p.id === id)
    if (!previous) continue
    const { status, stdout } = spawnSync('/bin/ps', ['-ww', '-p', String(id), '-o', 'rss=,args='], {
      encoding: 'utf8',
      timeout: 2000,
    })
    if (status !== 0 || !stdout.includes('--extension-process')) continue
    rss += Number.parseInt(stdout, 10)
    footprint += physicalBytes(id) ?? NaN
    cpu += cpuTime - previous.cpuTime
  }
  if (!rss) return
  return {
    extensionCorePercent: Number(((cpu * 100_000) / (end.at - start.at)).toFixed(2)),
    ...(Number.isFinite(footprint)
      ? { extensionFootprintMiB: Number((footprint / 1024 ** 2).toFixed(1)) }
      : { extensionRssMiB: Number((rss / 1024).toFixed(1)) }),
  }
}

function frames(video: Locator) {
  return video.evaluate((element: HTMLVideoElement) => {
    const quality = element.getVideoPlaybackQuality()
    return {
      at: performance.now(),
      position: element.currentTime,
      frames: quality.totalVideoFrames,
      dropped: quality.droppedVideoFrames,
    }
  })
}

export async function measurePlayback(headless: boolean, inRoom: boolean) {
  const profile = await launchProfile(headless)
  try {
    const browser = profile.browser()
    if (!browser) throw new Error('Chromium is unavailable')
    const session = await browser.newBrowserCDPSession()
    const page = profile.pages()[0] ?? (await profile.newPage())
    await page.goto(baseURL + '/basic')
    const video = movie(page)
    await expect(video).toHaveJSProperty('readyState', 4)
    if (inRoom) {
      const panel = await openPanel(page)
      await panel.getByTestId('create-share').click()
      await expect(panel.getByTestId('attached')).toBeVisible()
      await panel.close()
    }
    await page.getByTestId('fixture-play').click()
    await expect.poll(() => position(video)).toBeGreaterThan(1)
    const uninterrupted = await trackInterruptions(video)
    const start = await snapshot(session)
    const first = await frames(video)
    await delay(10_000)
    const last = await frames(video)
    const end = await snapshot(session)
    const result = {
      mode: inRoom ? 'Room, panel hidden' : 'No room',
      playbackRatio: Number(
        (((last.position - first.position) * 1000) / (last.at - first.at)).toFixed(3),
      ),
      frames: last.frames - first.frames,
      dropped: last.dropped - first.dropped,
      ...extensionCost(start, end),
    }
    await uninterrupted()
    expect(result.frames).toBeGreaterThan(0)
    expect(result.playbackRatio).toBeGreaterThan(0)
    if (inRoom) {
      const panel = await openPanel(page)
      await expect(panel.getByTestId('attached')).toBeVisible()
      await expect(panel.getByTestId('pause')).toBeVisible()
      await panel.getByTestId('leave').click()
    }
    return result
  } finally {
    await profile.close()
  }
}
