// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { canonicalMediaId } from '@samecouch/protocol'
import { StitchedStream } from './stitched'
import { Driver } from './driver'
import type { DriverSync, Report } from '../types'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

function setup() {
  const video = document.createElement('video'),
    wrap = document.createElement('div')
  const layer = document.createElement('div'),
    frame = document.createElement('iframe')
  // No external frame loads in jsdom.
  frame.src = 'https://imasdk.googleapis.com/js/core/dai_iframe1.3.2_en.html'
  const movie = {
    duration: 230,
    currentSrc: 'blob:initial',
    textTracks: [{ kind: 'metadata', label: 'id3', cues: [{}] }],
  }
  Object.defineProperties(video, {
    duration: { get: () => movie.duration },
    currentSrc: { get: () => movie.currentSrc },
    textTracks: { get: () => movie.textTracks },
  })
  const visible = vi.fn(() => true)
  Object.defineProperty(frame, 'checkVisibility', { value: visible })
  vi.spyOn(video, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 360))
  const size = vi
    .spyOn(frame, 'getBoundingClientRect')
    .mockImplementation(() => (layer.hidden ? new DOMRect() : new DOMRect(0, 0, 640, 360)))
  layer.hidden = true
  layer.append(frame)
  wrap.append(video, layer)
  document.body.append(wrap)
  const changed = vi.fn()
  const watch = () => StitchedStream.observe(video, changed)
  async function show(playing: boolean) {
    layer.hidden = !playing
    await Promise.resolve()
  }
  return { video, frame, layer, movie, show, watch, visible, size, changed }
}

it('uses nearby cue times as a hint only on this stream', async () => {
  const { video, movie, watch, show } = setup()
  movie.textTracks[0]!.cues = [{ startTime: 3 }, { startTime: 80.068 }, { startTime: 90 }]
  const stream = watch()!
  video.currentTime = 78
  expect(stream.nearCue).toBe(false)
  video.currentTime = 79.3
  expect(stream.nearCue).toBe(true)
  expect(stream.active).toBe(false)
  await show(true)
  expect(stream.nearCue).toBe(false)
  await show(false)
  video.currentTime = 80.24
  expect(stream.nearCue).toBe(false)
  movie.currentSrc = 'blob:other'
  video.currentTime = 89.8
  expect(stream.nearCue).toBe(false)
  stream.close()
})

function waitingPlayer(rate = 1) {
  const { video, movie, watch } = setup()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  movie.textTracks[0]!.cues = [{ startTime: 80.068 }]
  const stream = watch()!
  let paused = false
  Object.defineProperties(video, { paused: { get: () => paused }, readyState: { value: 4 } })
  vi.spyOn(video, 'pause').mockImplementation(() => {
    paused = true
  })
  video.currentTime = 79.3
  video.playbackRate = rate
  const goal: DriverSync = {
    to: 'driver',
    type: 'sync',
    videoId: 'watch',
    generation: 1,
    episode: 1,
    at: Date.now(),
    target: 79.3,
    playing: true,
    rate,
    manualAd: false,
    control: true,
    seekRev: 1,
  }
  const reports: Report[] = []
  const driver = new Driver(
    {
      id: 'watch',
      video,
      mediaId: canonicalMediaId(location.href),
      baseline: movie.duration,
      stitched: stream,
    },
    goal,
    (r) => reports.push(r),
  )
  const hold = { ...goal, playing: false, adWait: true }
  driver.update(hold)
  function close() {
    driver.close(false)
    stream.close()
  }
  return { video, hold, reports, driver, close }
}

it.each([1, 2])('allows only one tick for the layer at rate %s and never invents an ad', (rate) => {
  const { video, hold, reports, driver, close } = waitingPlayer(rate)
  vi.advanceTimersByTime(250 / rate - 1)
  driver.update({ ...hold, at: Date.now() })
  expect(video.paused).toBe(false)
  vi.advanceTimersByTime(1)
  expect(video.pause).toHaveBeenCalledOnce()
  expect(reports.some((r) => r.state === 'in_ad')).toBe(false)
  close()
})

it('cancels a pending marker wait immediately for an explicit pause or a new seek', () => {
  for (const change of [{ adWait: false }, { target: 43, seekRev: 2 }]) {
    const { video, hold, driver, close } = waitingPlayer()
    expect(video.paused).toBe(false)
    driver.update({ ...hold, ...change })
    expect(video.paused).toBe(true)
    if (change.target) expect(video.currentTime).toBe(43)
    close()
  }
})

it('cannot pause an unbound player on a stale marker timeout', () => {
  const { video, close } = waitingPlayer()
  close()
  vi.advanceTimersByTime(500)
  expect(video.pause).not.toHaveBeenCalled()
})

it('requires both a known player layer and cue evidence', () => {
  const { movie, frame, watch } = setup()
  frame.src = 'https://imasdk.googleapis.com.example/js/core/dai_iframe1.0.0_en.html'
  expect(watch()).toBeUndefined()
  frame.src = 'https://imasdk.googleapis.com/js/core/bridge1.0.0_en.html'
  expect(watch()).toBeUndefined()
  frame.src = 'https://imasdk.googleapis.com/js/core/dai_iframe1.0.0_en.html'
  movie.textTracks[0]!.cues = []
  expect(watch()).toBeUndefined()
  movie.textTracks = []
  expect(watch()).toBeUndefined()
})

it('ignores tracking pixels, transparent layers and other players', async () => {
  const { visible, show, size, watch } = setup()
  const stream = watch()!
  visible.mockReturnValue(false)
  await show(true)
  expect(stream.active).toBe(false)
  visible.mockReturnValue(true)
  size.mockReturnValue(new DOMRect(0, 0, 1, 1))
  await show(false)
  expect(stream.active).toBe(false)
  size.mockReturnValue(new DOMRect(650, 0, 640, 360))
  await show(true)
  expect(stream.active).toBe(false)
  stream.close()
})

it('uses player seconds across pauses and double speed, then releases its observer', async () => {
  const { video, watch, show, changed } = setup()
  const stream = watch()!
  video.currentTime = 12
  video.playbackRate = 2
  await show(true)
  expect(stream.active).toBe(true)
  vi.advanceTimersByTime(4000)
  video.currentTime = 20
  video.dispatchEvent(new Event('timeupdate'))
  vi.advanceTimersByTime(20_000)
  video.dispatchEvent(new Event('pause'))
  vi.advanceTimersByTime(3500)
  video.currentTime = 27
  await show(false)
  expect(stream.active).toBe(false)
  expect(stream.timeline.content(30)).toBe(15)
  expect(changed).toHaveBeenCalledTimes(2)
  stream.close()
  await show(true)
  expect(changed).toHaveBeenCalledTimes(2)
})

it('observes an already visible ad without inventing its start', async () => {
  const { video, watch, show } = setup()
  await show(true)
  const stream = watch()!
  expect(stream.active).toBe(true)
  vi.advanceTimersByTime(7000)
  video.currentTime = 7
  await show(false)
  expect(stream.active).toBe(false)
  expect(stream.timeline.content(30)).toBe(30)
  stream.close()
})

it.each(['source', 'seek', 'jump', 'duration', 'remove'])(
  'does not infer a shift after a %s change',
  async (kind) => {
    const { video, watch, show, movie, frame } = setup()
    const stream = watch()!
    video.currentTime = 12
    await show(true)
    vi.advanceTimersByTime(3000)
    video.currentTime = 15
    if (kind === 'source') movie.currentSrc = 'blob:new'
    if (kind === 'seek') video.dispatchEvent(new Event('seeking'))
    if (kind === 'jump') video.currentTime = 49
    if (kind === 'duration') movie.duration = 90
    if (kind === 'remove') frame.remove()
    await show(false)
    expect(stream.active).toBe(false)
    expect(stream.timeline.content(70)).toBe(70)
    stream.close()
  },
)
