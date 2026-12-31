import { expect, type Locator, type Page } from '@playwright/test'
import { connect, expectTogether, measureGap, movie, position, test } from './friends'

async function seek(slider: Locator, seconds: number) {
  await slider.fill(String(seconds))
  await slider.press('Enter')
}

async function editOffset(panel: Page, value: number) {
  await panel.getByTestId('offset').click()
  const edit = panel.getByLabel('My offset in seconds')
  await edit.fill('+' + value)
  await edit.press('Enter')
}

test('a fine offset entered during a hold survives release and a refresh', async ({ pair }) => {
  const { mia, sam } = await pair('/basic')
  const hold = sam.panel.getByTestId('ad-toggle')
  await hold.click()
  await expect(hold).toHaveText('End hold')
  await editOffset(sam.panel, 0.08)
  await expect(sam.panel.getByTestId('offset')).toHaveText('+0.08s')
  expect(await position(sam.video)).toBe(0)
  await hold.click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(0.08, 2)
  await sam.page.reload()
  await expect.poll(() => position(sam.video)).toBeCloseTo(0.08, 2)
  expect(await position(mia.video)).toBe(0)
  for (const viewer of [mia, sam]) await expect(viewer.video).toHaveJSProperty('paused', true)
})

test('ending a manual hold waits for a cold HLS seek without briefly playing the room', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic', '/hls')
  await mia.panel.getByTestId('play').click()
  await expect.poll(() => position(sam.video)).toBeGreaterThan(0.5)
  const hold = sam.panel.getByTestId('ad-toggle')
  await hold.click()
  await expect(mia.video).toHaveJSProperty('paused', true)
  const pausedAt = await position(mia.video)
  await mia.video.evaluate((el) => {
    el.addEventListener('play', () => el.setAttribute('data-played', 'true'), { once: true })
  })
  await sam.page.getByTestId('stall').click()
  await editOffset(sam.panel, 60)
  await expect(sam.panel.getByTestId('offset')).toHaveText('+60.00s')
  await hold.click()
  await expect(sam.video).toHaveJSProperty('seeking', true)
  await expect(mia.panel.getByText('Buffering', { exact: true })).toBeVisible()
  expect(await mia.video.getAttribute('data-played')).toBeNull()
  expect(await position(mia.video)).toBeCloseTo(pausedAt, 1)
  await sam.page.getByTestId('stall').click()
  await expect(mia.video).toHaveJSProperty('paused', false)
  await expect
    .poll(async () => (await measureGap(mia.video, sam.video, 60)).median ?? Infinity)
    .toBeLessThanOrEqual(0.15)
})

test('a known edit needs no timed click and can be corrected by 80 ms', async ({ start }) => {
  const { mia, guest } = await start('/basic', '/ads')
  const copy = movie(guest)
  await copy.evaluate((el) => {
    ;(el as HTMLVideoElement).src = '/media/stitched.mp4'
  })
  await expect(copy).toHaveJSProperty('duration', 219)
  const sam = await connect(guest, 'Sam', await mia.panel.getByTestId('invite').inputValue())
  await seek(mia.panel.getByTestId('seek'), 45)
  await expect.poll(() => position(copy)).toBeCloseTo(45, 1)
  for (const value of [15.4, 15.08, 15]) {
    await editOffset(sam.panel, value)
    await expect.poll(() => position(copy)).toBeCloseTo(45 + value, 2)
    await expect.poll(() => position(mia.video)).toBeCloseTo(45, 2)
    await expect(mia.panel.getByTestId('offset')).toHaveText('0.00s')
  }
  await mia.panel.getByTestId('play').click()
  await expect
    .poll(async () => (await measureGap(mia.video, copy, 15)).median ?? Infinity)
    .toBeLessThanOrEqual(0.15)
})

test('a late manual hold on an unmarked cut uses a shared paused scene, never the click interval', async ({
  start,
}) => {
  const { mia, guest } = await start('/basic', '/ads')
  const alternate = movie(guest)
  await alternate.evaluate((v) => {
    ;(v as HTMLVideoElement).src = '/media/stitched.mp4'
  })
  await expect(alternate).toHaveJSProperty('duration', 219)
  const sam = await connect(guest, 'Sam', await mia.panel.getByTestId('invite').inputValue())
  const timeline = mia.panel.getByTestId('seek')
  await seek(timeline, 10)
  await expect.poll(() => position(alternate)).toBeCloseTo(10, 1)
  await mia.panel.getByTestId('play').click()
  // The ad starts at 12 s. Deliberately miss its first four seconds.
  await expect.poll(() => position(alternate)).toBeGreaterThan(16)
  await expect(mia.video).toHaveJSProperty('paused', false)
  const hold = sam.panel.getByTestId('ad-toggle')
  await expect(hold).toHaveText('Hold for ad')
  await hold.click()
  await expect(mia.video).toHaveJSProperty('paused', true)
  const scene = Number(await timeline.inputValue())
  expect(scene).toBeGreaterThan(15)
  expect(scene).toBeLessThan(21)
  await expect.poll(() => position(alternate)).toBeGreaterThan(28)
  expect(Math.abs((await position(mia.video)) - scene)).toBeLessThan(0.15)
  // The fixture knows where the identical numbered frame lives. A human
  // would need to find this scene. There is no machine-readable ad signal.
  await alternate.evaluate((el, at) => {
    const video = el as HTMLVideoElement
    video.pause()
    video.currentTime = at
  }, scene + 15)
  await expect(alternate).toHaveJSProperty('seeking', false)
  await sam.panel.getByTestId('align').click()
  await expect(hold).toHaveAttribute('aria-pressed', 'false')
  const offset = Number.parseFloat(await sam.panel.getByTestId('offset').innerText())
  expect(Math.abs(offset - 15)).toBeLessThan(0.07)
  await expect
    .poll(async () => (await measureGap(mia.video, alternate, 15)).median ?? Infinity)
    .toBeLessThanOrEqual(0.15)
})

async function markedInsert(inserted: Locator, markerDelay = 0) {
  await inserted.evaluate((node, delay) => {
    const v = node as HTMLVideoElement
    v.src = '/media/stitched.mp4'
    const track = v.addTextTrack('metadata', 'id3')
    track.mode = 'hidden'
    track.addCue(new VTTCue(12, 27, ''))
    // An inert local frame reproduces the vendor's two visible edges. The
    // srcdoc takes precedence and no Google script or advertising is loaded.
    const marker = document.createElement('iframe')
    marker.srcdoc = '<!doctype html><body></body>'
    marker.src = 'https://imasdk.googleapis.com/js/core/dai_iframe1.0.0_en.html'
    marker.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;border:0;display:none;pointer-events:none'
    v.parentElement!.append(marker)
    const update: VideoFrameRequestCallback = (_, frame) => {
      const ad = frame.mediaTime >= 12 + delay && frame.mediaTime < 27 + delay
      if (ad !== (marker.style.display === 'block')) marker.style.display = ad ? 'block' : 'none'
      v.requestVideoFrameCallback(update)
    }
    v.requestVideoFrameCallback(update)
  }, markerDelay)
  await expect(inserted).toHaveJSProperty('duration', 219)
}

test('a marked insert holds the clean cut and returns to the same movie frames without a click', async ({
  start,
}) => {
  const { mia, guest } = await start('/basic', '/ads')
  const inserted = movie(guest)
  const external: string[] = []
  guest.on('request', (request) => {
    if (new URL(request.url()).protocol === 'https:') external.push(new URL(request.url()).hostname)
  })
  await markedInsert(inserted)
  const sam = await connect(guest, 'Sam', await mia.panel.getByTestId('invite').inputValue())
  const timeline = mia.panel.getByTestId('seek')
  await seek(timeline, 10)
  await expect.poll(() => position(inserted)).toBeCloseTo(10, 1)
  await mia.panel.getByTestId('play').click()
  const status = sam.panel.getByTestId('ad-toggle')
  await expect(status).toHaveText('Ad detected')
  await expect(status).toBeDisabled()
  await expect(mia.video).toHaveJSProperty('paused', true)
  const waiting = await position(mia.video)
  expect(waiting).toBeGreaterThan(11.8)
  expect(waiting).toBeLessThan(13)
  await expect.poll(() => position(inserted)).toBeGreaterThan(22)
  expect(await position(mia.video)).toBeCloseTo(waiting, 1)
  await expect(mia.video).toHaveJSProperty('paused', false)
  await expect(status).toBeEnabled()
  await expect(sam.panel.getByTestId('offset')).toHaveText('0.00s')
  // The two media files contain the same numbered frames exactly 15 s apart.
  // The test knows this from ffmpeg, independently of the extension's estimate.
  await expect
    .poll(async () => (await measureGap(mia.video, inserted, 15)).median ?? Infinity)
    .toBeLessThanOrEqual(0.15)
  await mia.panel.getByTestId('pause').click()
  await seek(timeline, 6)
  await expect.poll(() => position(inserted)).toBeCloseTo(6, 1)
  await seek(timeline, 49)
  await expect.poll(async () => Math.abs((await position(inserted)) - 64)).toBeLessThan(0.15)
  expect(external).toEqual([])
})

async function switchToInserts(friends: { video: Locator; panel: Page }[], firstDelay = 0) {
  await Promise.all(friends.map(({ video }, i) => markedInsert(video, i === 0 ? firstDelay : 0)))
  // The video source was replaced after attachment. Wait for both drivers
  // to bind the longer cut before setting a per-cut offset.
  for (const friend of friends) {
    await expect
      .poll(() =>
        friend.panel.evaluate(async () => {
          const { resume } = await chrome.storage.session.get('resume')
          return Array.isArray(resume) && resume[0]?.selected?.duration === 219
        }),
      )
      .toBe(true)
  }
}

for (const frames of [6, 8]) {
  test(`nearby ad markers overlap and resume together when a layer is ${frames} frames late`, async ({
    pair,
  }) => {
    const { mia, sam } = await pair('/ads')
    // The fixture runs at 50 fps. Delay both edges, preserving the length of the insert.
    await switchToInserts([mia, sam], frames / 50)
    const timeline = mia.panel.getByTestId('seek')
    await seek(timeline, 10)
    for (const v of [mia.video, sam.video]) await expect.poll(() => position(v)).toBeCloseTo(10, 1)
    await mia.panel.getByTestId('play').click()
    await expect(sam.panel.getByTestId('ad-toggle')).toHaveText('Ad detected')
    await expect(mia.panel.getByTestId('ad-toggle')).toHaveText('Ad detected', { timeout: 1500 })
    for (const v of [mia.video, sam.video]) await expect(v).toHaveJSProperty('paused', false)
    await expect.poll(() => position(mia.video)).toBeGreaterThan(22)
    expect(Math.abs(Number(await timeline.inputValue()) - 12)).toBeLessThan(0.3)
    for (const viewer of [mia, sam])
      await expect(viewer.panel.getByTestId('ad-toggle')).toBeEnabled()
    await expectTogether(mia, sam)
  })
}

test('each viewer waits for the other when their breaks are a second apart', async ({ pair }) => {
  const { mia, sam } = await pair('/ads')
  await switchToInserts([mia, sam])
  const timeline = mia.panel.getByTestId('seek')
  await seek(timeline, 9)
  for (const v of [mia.video, sam.video]) await expect.poll(() => position(v)).toBeCloseTo(9, 1)
  // A known one-second lead forces the guest into the break first. The
  // host must wait just before their own break, then play it to completion.
  await sam.panel.getByTestId('offset-plus').click()
  await expect(sam.panel.getByTestId('offset')).toHaveText('+1.00s')
  await expect.poll(() => position(sam.video)).toBeCloseTo(10, 1)
  await mia.panel.getByTestId('play').click()
  async function checkBreak(viewer: typeof mia, peer: typeof mia, expected: number) {
    const status = viewer.panel.getByTestId('ad-toggle')
    await expect(status).toHaveText('Ad detected')
    await expect(status).toBeDisabled()
    await expect(peer.video).toHaveJSProperty('paused', true)
    await expect(peer.panel.getByTestId('ad-toggle')).toBeEnabled()
    const frozen = await position(peer.video)
    // The side panel samples the room on its own clock. Confirm that it
    // rendered the hold, then check both the display and player stayed put.
    const error = async () => Math.abs(Number(await timeline.inputValue()) - expected)
    await expect.poll(error, { timeout: 1000 }).toBeLessThan(0.3)
    await expect.poll(() => position(viewer.video)).toBeGreaterThan(23)
    expect(await error()).toBeLessThan(0.3)
    expect(await position(peer.video)).toBeCloseTo(frozen, 1)
    await expect(status).toBeEnabled()
  }
  await checkBreak(sam, mia, 11)
  await checkBreak(mia, sam, 12)
  for (const v of [mia.video, sam.video]) await expect(v).toHaveJSProperty('paused', false)
  await expect
    .poll(async () => (await measureGap(mia.video, sam.video, 1)).median ?? Infinity)
    .toBeLessThanOrEqual(0.15)
  await sam.panel.getByTestId('pause').click()
  await expect(mia.video).toHaveJSProperty('paused', true)
  for (const [room, left, right] of [
    [5, 5, 6],
    [51, 66, 67],
  ] as const) {
    await seek(timeline, room)
    await expect.poll(async () => Math.abs((await position(mia.video)) - left)).toBeLessThan(0.15)
    await expect.poll(async () => Math.abs((await position(sam.video)) - right)).toBeLessThan(0.15)
  }
  await expect(sam.panel.getByTestId('offset')).toHaveText('+1.00s')
})
