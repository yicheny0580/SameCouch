// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canonicalMediaId } from '@samecouch/protocol'
import type { DriverSync, Report } from '../types'
import { Autoplay } from './autoplay'
import { Driver } from './driver'
import { Catalogue, type Entry } from './catalogue'
import { playerSite, shortOverlay } from './site'

const cleanups: Array<() => void> = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('chrome', { dom: { openOrClosedShadowRoot: () => null } })
  history.replaceState({}, '', '/episodes/1')
})
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  vi.useRealTimers()
})

function movie(container: HTMLElement | ShadowRoot = document.body) {
  const video = document.createElement('video')
  const state = { duration: 204, paused: true, readyState: 4, ended: false }
  Object.defineProperties(video, {
    duration: { get: () => state.duration },
    paused: { get: () => state.paused },
    readyState: { get: () => state.readyState },
    ended: { get: () => state.ended },
  })
  vi.spyOn(video, 'play').mockImplementation(async () => {
    state.paused = false
  })
  vi.spyOn(video, 'pause').mockImplementation(() => {
    state.paused = true
  })
  vi.spyOn(video, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 360))
  container.append(video)
  return { video, state }
}

function binding(overrides: Partial<DriverSync> = {}) {
  const { video, state } = movie()
  const entry: Entry = {
    video,
    mediaId: canonicalMediaId(location.href),
    id: 'film',
    baseline: 204,
  }
  const goal: DriverSync = {
    to: 'driver',
    type: 'sync',
    anchorRev: 1,
    videoId: 'film',
    generation: 2,
    episode: 3,
    at: Date.now(),
    target: 10,
    rate: 1,
    playing: false,
    manualAd: false,
    seekRev: 1,
    control: true,
    ...overrides,
  }
  const reports: Report[] = []
  const driver = new Driver(entry, goal, (report) => reports.push(report))
  cleanups.push(() => driver.close(false))
  return { driver, video, state, goal, reports }
}

describe('selected player', () => {
  it('a panel start waits for motion, recovers a denied play and cancels on a new seek', async () => {
    const { driver, video, reports, goal } = binding()
    vi.mocked(video.play).mockRejectedValue(new DOMException('Gesture needed', 'NotAllowedError'))
    driver.update({ ...goal, startHere: true })
    await vi.advanceTimersByTimeAsync(250)
    driver.tick()
    expect(video.play).toHaveBeenCalledTimes(2)
    expect(reports.at(-1)).toMatchObject({ state: 'blocked', detail: 'Click to play on the video' })
    expect(document.querySelector('[data-samecouch-prompt]')).toBeTruthy()
    driver.update({ ...goal, at: Date.now(), anchorRev: 2, seekRev: 2, target: 80 })
    expect(document.querySelector('[data-samecouch-prompt]')).toBeNull()
    expect(reports.some((r) => r.action)).toBe(false)
  })

  it('a resolved play without progress cannot send Play or outlive its deadline', async () => {
    const { driver, video, goal, reports } = binding()
    driver.update({ ...goal, startHere: true })
    await vi.advanceTimersByTimeAsync(8050)
    driver.tick()
    expect(video.paused).toBe(true)
    expect(reports.some((r) => r.action)).toBe(false)
  })

  it('keeps slow playback running, then offers one local jump without asking the room to wait', async () => {
    const { driver, video, reports, goal } = binding({ playing: true, target: 0, precise: true })
    await vi.advanceTimersByTimeAsync(0)
    const seek = vi.spyOn(video, 'currentTime', 'set')
    const rate = vi.spyOn(video, 'playbackRate', 'set')
    const advance = (progress: number, ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        vi.advanceTimersByTime(250)
        video.currentTime += progress
        seek.mockClear()
        driver.tick()
        expect(seek).not.toHaveBeenCalled()
      }
    }
    driver.tick()
    advance(0.075, 20)
    expect(rate).not.toHaveBeenCalled()
    expect(reports.at(-1)?.syncIssue).toBe('slow')
    advance(0.25, 12)
    expect(reports.at(-1)?.syncIssue).toBe('drifted')
    expect(reports.slice(1).every((r) => r.state === 'ready' && !r.action)).toBe(true)
    expect(video.pause).not.toHaveBeenCalled()
    driver.update({ ...goal, at: Date.now(), target: 8, matchTime: true })
    expect(seek).toHaveBeenCalledExactlyOnceWith(8)
    expect(reports.at(-1)?.syncIssue).toBeUndefined()
    expect(reports.at(-1)?.action).toBeUndefined()
  })

  it('restores the requested speed when a visible player starts dropping frames', async () => {
    const { driver, video, goal, reports } = binding({ target: 0 })
    let dropped = 0
    const quality = vi.fn(() => ({
      totalVideoFrames: Math.round(video.currentTime * 24),
      droppedVideoFrames: dropped,
    }))
    Object.defineProperty(video, 'getVideoPlaybackQuality', { value: quality })
    driver.update({ ...goal, playing: true })
    await vi.advanceTimersByTimeAsync(0)
    driver.tick()
    for (let i = 1; i <= 4; i++) {
      dropped += 2
      video.currentTime = i / 4
      vi.advanceTimersByTime(250)
      driver.update({ ...goal, playing: true, target: 0.32 })
      if (i < 4) expect(video.playbackRate).toBeGreaterThan(1)
    }
    expect(quality).toHaveBeenCalledTimes(2)
    expect(video.playbackRate).toBe(1)
    expect(reports.at(-1)?.syncIssue).toBe('slow')
    driver.update({ ...goal, playing: true, target: 50, at: Date.now(), seekRev: 2 })
    expect(video.currentTime).toBe(50)
    expect(reports.at(-1)?.syncIssue).toBeUndefined()
  })

  it('ignores discarded background frames while still checking the media clock', async () => {
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    cleanups.push(() => visible.mockRestore())
    const { driver, video, reports } = binding({ target: 0, playing: true })
    const quality = vi.fn(() => ({ totalVideoFrames: 40, droppedVideoFrames: 38 }))
    Object.defineProperty(video, 'getVideoPlaybackQuality', { value: quality })
    await vi.advanceTimersByTimeAsync(0)
    driver.tick()
    for (let i = 0; i < 8; i++) {
      vi.advanceTimersByTime(250)
      video.currentTime += i < 4 ? 0.25 : 0.05
      driver.tick()
      if (i < 4) expect(reports.at(-1)?.syncIssue).toBeUndefined()
    }
    expect(quality).not.toHaveBeenCalled()
    expect(reports.at(-1)?.syncIssue).toBe('slow')
  })

  it('retains an 80 ms correction until a manual hold ends, then issues it once', () => {
    const { driver, goal, video } = binding()
    const seek = vi.spyOn(video, 'currentTime', 'set')
    const held = { ...goal, manualAd: true, holdRev: 1 }
    driver.update(held)
    const adjusted = { ...held, offset: 0.08, target: 10.08 }
    driver.update(adjusted)
    video.dispatchEvent(new Event('emptied'))
    driver.tick()
    expect(seek).not.toHaveBeenCalled()
    const released = { ...adjusted, manualAd: false, holdRev: 2 }
    driver.update(released)
    expect(seek).toHaveBeenCalledExactlyOnceWith(10.08)
    video.currentTime = 10.05
    seek.mockClear()
    vi.advanceTimersByTime(3100)
    driver.update({ ...released, at: Date.now() })
    expect(seek).not.toHaveBeenCalled()
  })

  it('restores a saved small offset on a fresh paused player', () => {
    const { video } = binding({ target: 0.08, offset: 0.08 })
    expect(video.currentTime).toBeCloseTo(0.08, 3)
  })

  it('does not reissue a native seek for the small delay before its room echo', () => {
    const { driver, goal, video } = binding()
    video.currentTime = 201.09
    const seek = vi.spyOn(video, 'currentTime', 'set')
    driver.update({ ...goal, playing: true, target: 201, seekRev: 2 })
    expect(seek).not.toHaveBeenCalled()
  })

  it('applies consecutive local timing edits immediately, then leaves a small residual alone', () => {
    const { driver, goal, video, reports } = binding()
    const seek = vi.spyOn(video, 'currentTime', 'set')
    for (const offset of [15.4, 15.08, 15]) {
      driver.update({ ...goal, playing: true, target: goal.target + offset, offset })
      expect(video.currentTime).toBeCloseTo(10 + offset, 3)
    }
    expect(seek).toHaveBeenCalledTimes(3)
    // A decoder landing 80 ms away must not cause repeated corrections.
    video.currentTime = 25.08
    seek.mockClear()
    vi.advanceTimersByTime(3000)
    driver.update({ ...goal, at: Date.now(), target: 25, offset: 15 })
    expect(seek).not.toHaveBeenCalled()
    expect(reports.every((report) => !report.action)).toBe(true)
  })

  it('waits for a visible Bilibili sign-in dialog without seeking, retrying or covering it', async () => {
    vi.stubGlobal('location', new URL('https://www.bilibili.com/en/video/BV1Fb4111732/'))
    const { video, goal, driver, reports } = binding()
    const dialog = document.createElement('div')
    dialog.className = 'bili-mini-content-wp'
    document.body.append(dialog)
    const visibility = vi.fn(() => true)
    Object.defineProperty(dialog, 'checkVisibility', { value: visibility })
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(235, 124, 460, 390))
    video.currentTime = 0.23
    driver.update({ ...goal, seekRev: 2, playing: true, target: 33 })
    for (let i = 0; i < 7; i++) {
      vi.advanceTimersByTime(250)
      driver.tick()
    }
    expect(video.play).not.toHaveBeenCalled()
    expect(video.currentTime).toBe(0.23)
    expect(document.querySelector('[data-samecouch-prompt]')).toBeNull()
    expect(reports.at(-1)).toMatchObject({
      state: 'blocked',
      detail: 'Check the sign-in prompt on Bilibili.',
    })
    visibility.mockReturnValue(false)
    driver.tick()
    await Promise.resolve()
    driver.tick()
    expect(video.currentTime).toBeCloseTo(34.75)
    expect(video.play).toHaveBeenCalledOnce()
    expect(reports.at(-1)?.state).toBe('ready')
  })

  it('distinguishes a visible YouTube player error from a slow request and recovers on decoded data', () => {
    vi.stubGlobal('location', new URL('https://www.youtube.com/watch?v=M7lc1UVf-VE'))
    const { video, state, goal, driver, reports } = binding()
    const player = document.createElement('div')
    player.className = 'html5-video-player'
    const error = document.createElement('div')
    error.className = 'ytp-error-content-wrap'
    Object.defineProperty(error, 'checkVisibility', { value: () => true })
    vi.spyOn(error, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 360))
    document.body.append(player)
    player.append(video)
    state.readyState = 0
    driver.update({ ...goal, seekRev: 2, target: 124, playing: true })
    expect(reports.at(-1)?.state).toBe('buffering')
    player.append(error)
    driver.tick()
    expect(reports.at(-1)).toMatchObject({
      state: 'blocked',
      detail: 'YouTube could not load the video. Check the player or choose another copy.',
    })
    expect(video.play).not.toHaveBeenCalled()
    state.readyState = 4
    driver.tick()
    expect(video.play).toHaveBeenCalledOnce()
    expect(video.currentTime).toBeCloseTo(124)
  })

  it('keeps lookalike sign-in elements on other sites out of playback decisions', () => {
    const { video, goal, driver } = binding()
    const dialog = document.createElement('div')
    dialog.className = 'bili-mini-content-wp'
    document.body.append(dialog)
    Object.defineProperty(dialog, 'checkVisibility', { value: () => true })
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 5, 410, 440))
    driver.update({ ...goal, playing: true })
    expect(video.play).toHaveBeenCalledOnce()
  })

  it('plays the last keyframe interval to completion if a paused decoder snapped shy of the end', async () => {
    const { driver, video, reports, goal, state } = binding()
    video.currentTime = 203.36
    driver.update({ ...goal, playing: true, target: 204.8 })
    await Promise.resolve()
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(video.currentTime).toBe(203.36)
    expect(reports.at(-1)?.state).not.toBe('ended')
    state.ended = true
    video.dispatchEvent(new Event('ended'))
    expect(reports.at(-1)?.state).toBe('ended')
    expect(video.play).toHaveBeenCalledTimes(1)
  })
  it('does not keep seeking to an unrepresentable final timestamp during a room hold', () => {
    const { driver, video, reports, goal } = binding()
    for (let i = 0; i < 7; i++) {
      video.currentTime = 203.36
      driver.update({ ...goal, at: Date.now(), target: 204.8 })
      vi.advanceTimersByTime(1000)
    }
    expect(video.play).not.toHaveBeenCalled()
    expect(reports.at(-1)?.state).toBe('ready')
  })

  it('lets one new room seek replace a stuck unbuffered seek without retrying on every tick', () => {
    const { driver, goal, video, state } = binding()
    Object.defineProperty(video, 'seeking', { value: true })
    state.readyState = 1
    video.currentTime = 173
    driver.update({ ...goal, seekRev: 2, target: 4 })
    expect(video.currentTime).toBe(4)
    // The site has not decoded the frame and its clock is still reporting the old request.
    video.currentTime = 173
    vi.advanceTimersByTime(3000)
    driver.tick()
    expect(video.currentTime).toBe(173)
    driver.update({ ...goal, seekRev: 3, target: 7, at: Date.now() })
    expect(video.currentTime).toBe(7)
  })

  it('only asks for local action after a prolonged stall and clears the hint when frames return', () => {
    const { driver, state, reports, goal } = binding()
    state.readyState = 1
    driver.tick()
    expect(reports.at(-1)).toMatchObject({ state: 'buffering', detail: undefined })
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(3000)
      driver.update({ ...goal, at: Date.now() })
    }
    expect(reports.at(-1)?.detail).toMatch(/another tab/)
    state.readyState = 4
    driver.tick()
    expect(reports.at(-1)).toMatchObject({ state: 'ready', detail: undefined })
  })

  it('waits at zero for a later cut across projections without holding the room', () => {
    const { video, driver, state, reports, goal } = binding()
    state.paused = false
    const running = { ...goal, playing: true, seekRev: 2 }
    driver.update({ ...running, target: -12 })
    expect(video.paused).toBe(true)
    expect(video.currentTime).toBe(0)
    for (const target of [-9, -6, -3]) {
      vi.advanceTimersByTime(3000)
      driver.update({ ...running, target, at: Date.now() })
      expect(video.currentTime).toBe(0)
    }
    vi.advanceTimersByTime(2999)
    driver.tick()
    expect(video.play).not.toHaveBeenCalled()
    expect(reports.every((r) => r.state === 'ready' && !r.action)).toBe(true)
    vi.advanceTimersByTime(1)
    driver.tick()
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(video.paused).toBe(false)
  })

  it.each([
    ['none', HTMLMediaElement.HAVE_NOTHING],
    ['metadata', HTMLMediaElement.HAVE_METADATA],
  ] as const)(
    'requests a frame from a paused preload=%s successor without starting it',
    (preload, readiness) => {
      const { video, driver, state, reports, goal } = binding()
      video.preload = preload
      Object.defineProperty(video, 'networkState', { value: HTMLMediaElement.NETWORK_IDLE })
      state.readyState = readiness
      driver.update({ ...goal, target: 0, seekRev: 2, control: false })
      expect(video.preload).toBe('auto')
      expect(video.play).not.toHaveBeenCalled()
      expect(reports.at(-1)?.state).toBe('buffering')
      state.readyState = HTMLMediaElement.HAVE_CURRENT_DATA
      driver.tick()
      expect(video.preload).toBe(preload)
      expect(video.play).not.toHaveBeenCalled()
      expect(reports.at(-1)?.state).toBe('ready')
      expect(reports.every((r) => !r.action)).toBe(true)
    },
  )

  it('releases an unfinished preload and respects site edits and ads', () => {
    for (const siteEdit of [false, true]) {
      const { video, driver, state, goal } = binding()
      video.preload = 'none'
      Object.defineProperty(video, 'networkState', { value: HTMLMediaElement.NETWORK_IDLE })
      state.readyState = HTMLMediaElement.HAVE_NOTHING
      driver.update({ ...goal, manualAd: true })
      expect(video.preload).toBe('none')
      driver.update(goal)
      expect(video.preload).toBe('auto')
      if (siteEdit) video.preload = 'metadata'
      driver.close(false)
      expect(video.preload).toBe(siteEdit ? 'metadata' : 'none')
      expect(video.play).not.toHaveBeenCalled()
    }
  })

  it('freezes a delayed start on pause and resumes it at room speed even with lazy loading', () => {
    const { video, driver, state, reports, goal } = binding()
    video.preload = 'none'
    Object.defineProperty(video, 'networkState', { value: HTMLMediaElement.NETWORK_IDLE })
    state.readyState = HTMLMediaElement.HAVE_NOTHING
    const delayed = { ...goal, target: -4, rate: 2 }
    driver.update(delayed)
    vi.advanceTimersByTime(5000)
    driver.tick()
    driver.update({ ...delayed, playing: true, at: Date.now() })
    vi.advanceTimersByTime(1999)
    driver.tick()
    expect(video.play).not.toHaveBeenCalled()
    expect(reports.at(-1)?.state).toBe('ready')
    vi.advanceTimersByTime(1)
    driver.tick()
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(reports.at(-1)?.state).toBe('buffering')
  })

  it('applies initial state, ignores stale projections and does not leak correction events', () => {
    const { video, driver, reports, goal } = binding()
    expect(video.currentTime).toBe(10)
    expect(reports).toMatchObject([{ state: 'ready', episode: 3, generation: 2 }])
    driver.update({ ...goal, seekRev: 2, target: 84 })
    driver.update({ ...goal, target: 2 })
    video.dispatchEvent(new Event('seeking'))
    vi.advanceTimersByTime(1600)
    driver.tick()
    expect(video.currentTime).toBe(84)
    expect(reports.every((report) => report.action === undefined)).toBe(true)
    expect(reports.at(-1)?.time).toBe(84)
  })

  it('does not pause or seek a swapped ad even when the room itself is paused', () => {
    const { video, driver, reports, state, goal } = binding()
    state.duration = 15
    state.paused = false
    video.currentTime = 2
    driver.update({ ...goal, target: 184, seekRev: 2 })
    expect(reports.at(-1)?.state).toBe('in_ad')
    expect(video.currentTime).toBe(2)
    expect(video.pause).not.toHaveBeenCalled()
    state.duration = 204
    driver.tick()
    expect(video.currentTime).toBe(184)
    expect(video.paused).toBe(true)
  })

  it('leaves stitched ads playable and reports local alignment time during manual hold', () => {
    const { video, driver, reports, goal, state } = binding()
    state.duration = 219
    state.paused = false
    video.currentTime = 27
    driver.update({ ...goal, manualAd: true })
    expect(reports.at(-1)).toMatchObject({ state: 'in_ad', time: 27 })
    expect(video.paused).toBe(false)
    driver.update({ ...goal, target: 27 })
    expect(video.currentTime).toBe(27)
    expect(driver.entry.baseline).toBe(219)
    expect(video.paused).toBe(true)
  })

  it('requires data before releasing a stall, even when the room pauses for this viewer', () => {
    const { driver, reports, goal, state } = binding()
    state.paused = false
    state.readyState = 2
    driver.update({ ...goal, playing: true })
    driver.update(goal)
    expect(reports.at(-1)?.state).toBe('buffering')
    state.readyState = 4
    driver.tick()
    expect(reports.at(-1)?.state).toBe('ready')
  })

  it('retires stale leases and ignores late projections from a different episode', () => {
    const { driver, goal, reports, video } = binding()
    vi.advanceTimersByTime(12001)
    driver.tick()
    expect(driver.expired).toBe(true)
    expect(reports).toHaveLength(1)
    history.pushState({}, '', '/episodes/2')
    driver.update({ ...goal, at: Date.now(), target: 88, seekRev: 2 })
    expect(video.currentTime).toBe(10)
  })

  it('finishes locally and does not restart until an explicit new seek', () => {
    const { driver, video, state, goal, reports } = binding()
    state.ended = true
    video.dispatchEvent(new Event('ended'))
    driver.update({ ...goal, playing: true })
    expect(reports.at(-1)?.state).toBe('ended')
    expect(video.play).not.toHaveBeenCalled()
    state.ended = false
    driver.update({ ...goal, seekRev: 2, target: 6 })
    expect(video.currentTime).toBe(6)
    expect(reports.at(-1)?.state).toBe('ready')
  })
})

describe('native controls', () => {
  // jsdom cannot dispatch trusted input. Feed the registered handlers the same
  // sequence a browser sends for a range control and its associated player.
  function controls() {
    const input = vi.spyOn(window, 'addEventListener')
    const media = vi.spyOn(HTMLVideoElement.prototype, 'addEventListener')
    const bound = binding()
    const handlers = [...input.mock.calls, ...media.mock.calls]
    input.mockRestore()
    media.mockRestore()
    vi.advanceTimersByTime(400)
    function fire(type: string, pointerId = 1) {
      const event = {
        type,
        pointerId,
        button: 0,
        buttons: 1,
        isPrimary: true,
        isTrusted: true,
        composedPath: () => [bound.video],
      } as unknown as Event
      for (const [name, listener] of handlers) {
        if (name === type && typeof listener === 'function') listener(event)
      }
    }
    return { ...bound, fire, actions: () => bound.reports.filter((r) => r.action) }
  }

  function loading() {
    const local = controls()
    local.state.readyState = 0
    const goal = { ...local.goal, target: 41, seekRev: 2, anchorRev: 2, at: Date.now() }
    local.driver.update(goal)
    return { ...local, goal }
  }

  it.each([true, false])(
    'a local Play on the website clears a blocked autoplay without sending a new command (control %s)',
    async (control) => {
      const { video, driver, state, goal, reports, fire, actions } = controls()
      vi.mocked(video.play).mockRejectedValue(new DOMException('Gesture needed', 'NotAllowedError'))
      driver.update({ ...goal, at: Date.now(), playing: true, control, anchorRev: 2 })
      await vi.advanceTimersByTimeAsync(250)
      driver.tick()
      expect(reports.at(-1)?.state).toBe('blocked')
      expect(document.querySelector('[data-samecouch-prompt]')).toBeTruthy()
      fire('click')
      state.paused = false
      fire('play')
      video.currentTime += 0.25
      fire('playing')
      vi.advanceTimersByTime(170)
      driver.tick()
      expect(document.querySelector('[data-samecouch-prompt]')).toBeNull()
      expect(reports.at(-1)?.state).toBe('ready')
      expect(actions()).toEqual([])
    },
  )

  it('keeps a native Play through metadata and initial alignment without treating the seek as playback', () => {
    const { fire, driver, video, state, actions } = loading()
    fire('click')
    state.paused = false
    fire('play')
    state.readyState = 1
    driver.tick()
    expect(video.currentTime).toBe(41)
    state.readyState = 4
    driver.tick()
    vi.advanceTimersByTime(60)
    expect(actions()).toEqual([])
    video.currentTime = 41.08
    driver.tick()
    driver.tick()
    expect(actions()).toMatchObject([{ action: 'play', time: 41.08, anchorRev: 2 }])
    expect(video.pause).not.toHaveBeenCalled()
    expect(video.play).not.toHaveBeenCalled()
  })

  it.each(['autoplay', 'click only', 'pause', 'seek', 'lock', 'ad', 'detach'])(
    'does not publish a startup action after %s',
    (why) => {
      const { fire, driver, video, state, goal, actions } = loading()
      if (why !== 'autoplay') fire('click')
      if (why !== 'click only') {
        state.paused = false
        fire('play')
      }
      if (why === 'pause') {
        state.paused = true
        fire('pause')
      }
      if (why === 'seek') driver.update({ ...goal, anchorRev: 3, seekRev: 3, target: 30 })
      if (why === 'lock') driver.update({ ...goal, control: false })
      if (why === 'ad') state.duration = 15
      if (why === 'detach') driver.close(true)
      state.readyState = 4
      driver.tick()
      video.currentTime += 0.1
      vi.advanceTimersByTime(300)
      driver.tick()
      expect(actions()).toEqual([])
      expect(video.play).not.toHaveBeenCalled()
    },
  )

  it('publishes only the final position of a drag even when the last move precedes release', () => {
    const { fire, video, driver, actions } = controls()
    fire('pointerdown')
    video.currentTime = 23
    fire('seeking')
    vi.advanceTimersByTime(500)
    driver.tick()
    expect(actions()).toEqual([])
    expect(video.currentTime).toBe(23)
    fire('pointermove')
    video.currentTime = 87
    fire('seeking')
    fire('pointerup', 2)
    vi.advanceTimersByTime(300)
    expect(actions()).toEqual([])
    fire('pointerup')
    vi.advanceTimersByTime(200)
    expect(actions()).toMatchObject([{ action: 'seek', time: 87 }])
  })

  it('keeps a moving pointer active through a delayed native seek and a temporary pause', () => {
    const { fire, state, video, goal, driver, actions } = controls()
    state.paused = false
    driver.update({ ...goal, playing: true, at: Date.now() })
    fire('pointerdown')
    state.paused = true
    fire('pause')
    vi.advanceTimersByTime(1800)
    driver.tick()
    expect(actions()).toEqual([])
    fire('pointermove')
    video.currentTime = 51
    fire('seeking')
    fire('pointerup')
    state.paused = false
    fire('play')
    vi.advanceTimersByTime(200)
    expect(actions()).toMatchObject([{ action: 'seek', time: 51 }])
  })

  it.each(['pointercancel', 'lost release', 'ad'])('drops a partial seek on %s', (reason) => {
    const { fire, video, driver, state, actions } = controls()
    fire('pointerdown')
    video.currentTime = 53
    fire('seeking')
    if (reason === 'pointercancel') fire('pointercancel')
    if (reason === 'ad') state.duration = 15
    vi.advanceTimersByTime(5500)
    driver.tick()
    state.duration = 204
    fire('pointerup')
    vi.advanceTimersByTime(200)
    expect(actions()).toEqual([])
    if (reason !== 'ad') expect(video.currentTime).toBe(10)
  })

  it('drops a drag released during an ad even when the ad disappears before the next tick', () => {
    const { fire, video, state, actions } = controls()
    fire('pointerdown')
    video.currentTime = 24
    fire('seeking')
    state.duration = 15
    fire('pointerup')
    state.duration = 204
    vi.advanceTimersByTime(200)
    expect(actions()).toEqual([])
  })

  it('cancels a drag when locked and allows new input after control returns', () => {
    const { fire, video, driver, goal, actions } = controls()
    fire('pointerdown')
    video.currentTime = 53
    fire('seeking')
    driver.update({ ...goal, control: false })
    driver.update(goal)
    fire('pointerup')
    vi.advanceTimersByTime(200)
    expect(actions()).toEqual([])
    fire('keydown')
    video.currentTime = 30
    fire('seeking')
    vi.advanceTimersByTime(170)
    expect(actions()).toMatchObject([{ action: 'seek', time: 30 }])
  })

  it('renews a slow drag and keeps the binding alive through a long gesture', () => {
    const { fire, video, driver, reports, actions } = controls()
    fire('pointerdown')
    vi.advanceTimersByTime(1180)
    fire('pointermove')
    vi.advanceTimersByTime(50)
    video.currentTime = 65
    fire('seeking')
    for (let step = 1; step <= 5; step++) {
      vi.advanceTimersByTime(1600)
      fire('pointermove')
      driver.tick()
      expect(actions()).toEqual([])
      expect(video.currentTime).toBe(65)
      expect(reports.at(-1)).toMatchObject({ state: 'ready', time: 65 })
    }
    expect(reports.length).toBeGreaterThanOrEqual(6)
    fire('pointerup')
    vi.advanceTimersByTime(200)
    expect(actions()).toMatchObject([{ action: 'seek', time: 65 }])
  })

  it.each(['play', 'pause'])('respects a native %s before its queued media event', (action) => {
    const { fire, state, driver, goal, actions } = controls()
    const wasPlaying = action === 'pause'
    state.paused = !wasPlaying
    driver.update({ ...goal, playing: wasPlaying, at: Date.now() })
    fire('click')
    state.paused = action === 'pause'
    // HTMLMediaElement changes paused synchronously but queues its notification.
    driver.tick()
    driver.update({ ...goal, playing: wasPlaying, at: Date.now() })
    expect(state.paused).toBe(action === 'pause')
    expect(actions()).toEqual([])
    fire(action)
    vi.advanceTimersByTime(170)
    expect(actions()).toMatchObject([{ action }])
  })

  it('corrects an unreported change without inventing a room command', () => {
    const { fire, state, driver, actions } = controls()
    fire('keydown')
    state.paused = false
    driver.tick()
    expect(state.paused).toBe(false)
    vi.advanceTimersByTime(250)
    driver.tick()
    expect(state.paused).toBe(true)
    expect(actions()).toEqual([])
  })

  it.each(['absent', 'cancelled', 'locked'])('corrects immediately when input is %s', (reason) => {
    const { fire, state, driver, goal, actions } = controls()
    if (reason === 'cancelled') {
      fire('pointerdown')
      fire('pointercancel')
    } else if (reason === 'locked') {
      driver.update({ ...goal, control: false, at: Date.now() })
      fire('click')
    }
    state.paused = false
    driver.tick()
    expect(state.paused).toBe(true)
    expect(actions()).toEqual([])
  })

  it.each([
    ['click', 20],
    ['keydown', 20],
    ['click', 215],
  ] as const)('resumes a locked guest on the pause event %s + %d ms', async (input, delay) => {
    const { fire, state, driver, goal, video, actions } = controls()
    state.paused = false
    driver.update({ ...goal, playing: true, control: false, at: Date.now() })
    fire(input)
    // Some players wait over 200 ms after a click before pausing.
    vi.advanceTimersByTime(delay)
    video.currentTime += delay / 1000
    const seek = vi.spyOn(video, 'currentTime', 'set')
    state.paused = true
    fire('pause')
    // No sync tick yet. A full polling interval can leave the guest behind.
    expect(state.paused).toBe(false)
    expect(video.play).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    // The same click cannot repeatedly fight a site that stops playback.
    state.paused = true
    fire('pause')
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(seek).not.toHaveBeenCalled()
    expect(actions()).toEqual([])
  })

  it.each([
    'no input',
    'pointer only',
    'stale click',
    'stale key',
    'host pause',
    'ad',
    'ended',
    'seeking',
    'stall',
    'unlock',
  ])('does not restart a locked guest on %s', (reason) => {
    const { fire, state, driver, goal, video, actions } = controls()
    const locked = { ...goal, playing: true, control: false, at: Date.now() }
    state.paused = false
    driver.update(locked)
    if (reason === 'pointer only') fire('pointerdown')
    else if (reason === 'stale key') fire('keydown')
    else if (reason !== 'no input') fire('click')
    if (reason === 'seeking') Object.defineProperty(video, 'seeking', { value: true })
    if (reason === 'stall') state.readyState = 2
    if (reason === 'stale click') vi.advanceTimersByTime(400)
    if (reason === 'stale key') vi.advanceTimersByTime(200)
    if (reason === 'host pause') driver.update({ ...locked, playing: false, anchorRev: 2 })
    if (reason === 'ad') state.duration = 15
    if (reason === 'ended') state.ended = true
    if (reason === 'unlock') driver.update({ ...locked, control: true })
    state.paused = true
    fire('pause')
    vi.advanceTimersByTime(200)
    expect(video.play).not.toHaveBeenCalled()
    expect(actions()).toEqual([])
  })

  it('applies a new room command immediately even after unrelated input', () => {
    const { fire, state, driver, goal, actions } = controls()
    fire('click')
    driver.update({ ...goal, playing: true, at: Date.now() })
    expect(state.paused).toBe(false)
    fire('play')
    vi.advanceTimersByTime(200)
    expect(actions()).toEqual([])
  })

  it('coalesces a start immediately cancelled by the player', () => {
    const { fire, state, actions } = controls()
    fire('click')
    state.paused = false
    fire('play')
    vi.advanceTimersByTime(30)
    state.paused = true
    fire('pause')
    vi.advanceTimersByTime(200)
    expect(actions()).toEqual([])
  })

  it('shares a standalone pause promptly, but ignores one the player immediately cancels', () => {
    const { fire, state, driver, goal, actions } = controls()
    state.paused = false
    driver.update({ ...goal, playing: true, at: Date.now() })
    fire('click')
    state.paused = true
    fire('pause')
    vi.advanceTimersByTime(30)
    state.paused = false
    fire('play')
    vi.advanceTimersByTime(200)
    expect(actions()).toEqual([])
    fire('keydown')
    state.paused = true
    fire('pause')
    vi.advanceTimersByTime(60)
    expect(actions()).toMatchObject([{ action: 'pause' }])
  })

  it.each([false, true])(
    'keeps the native pause frame through a delayed echo and later syncs, precise %s',
    (precise) => {
      const { fire, state, driver, goal, video, actions } = controls()
      state.paused = false
      driver.update({ ...goal, playing: true, precise, at: Date.now() })
      const seek = vi.spyOn(video, 'currentTime', 'set')
      fire('click')
      state.paused = true
      fire('pause')
      vi.advanceTimersByTime(220)
      expect(actions()).toMatchObject([{ action: 'pause', time: 10, anchorRev: 1 }])
      const paused = { ...goal, precise, at: Date.now(), target: actions()[0]!.time, anchorRev: 2 }
      driver.update(paused)
      for (let i = 0; i < 16; i++) {
        vi.advanceTimersByTime(250)
        driver.tick()
      }
      driver.update({ ...paused, at: Date.now() })
      expect(video.currentTime).toBe(10)
      expect(seek).not.toHaveBeenCalled()
      driver.update({ ...paused, playing: true, anchorRev: 3, at: Date.now() })
      expect(state.paused).toBe(false)
      expect(seek).not.toHaveBeenCalled()
      expect(video.playbackRate).toBe(1)
      expect(actions()).toHaveLength(1)
    },
  )

  it.each([0, 25, 175])(
    'keeps a quick pause when the earlier Play arrives %i ms later',
    (delay) => {
      const { state, driver, goal, video, fire, actions } = controls()
      fire('keydown')
      state.paused = false
      fire('play')
      vi.advanceTimersByTime(120)
      expect(actions()).toMatchObject([{ action: 'play' }])
      video.currentTime = 10.12
      const seek = vi.spyOn(video, 'currentTime', 'set')
      fire('keydown')
      state.paused = true
      // At 0, the room reply arrives after the click but before the media event.
      if (delay) fire('pause')
      vi.advanceTimersByTime(delay)
      driver.update({ ...goal, playing: true, at: Date.now(), anchorRev: 2, target: 10.3 })
      expect(video.play).not.toHaveBeenCalled()
      if (!delay) fire('pause')
      vi.advanceTimersByTime(60)
      expect(actions()).toMatchObject([
        { action: 'play' },
        { action: 'pause', time: 10.12, anchorRev: 2 },
      ])
      driver.update({ ...goal, at: Date.now(), anchorRev: 3, target: 10.12 })
      expect(video.play).not.toHaveBeenCalled()
      expect(seek).not.toHaveBeenCalled()
      expect(state.paused).toBe(true)
    },
  )

  it.each(['lost', 'seek', 'lock'])('releases a pending reversal on %s', (reason) => {
    const { state, driver, goal, video, fire, actions } = controls()
    fire('keydown')
    state.paused = false
    fire('play')
    vi.advanceTimersByTime(120)
    fire('keydown')
    state.paused = true
    fire('pause')
    vi.advanceTimersByTime(110)
    if (reason === 'seek')
      driver.update({ ...goal, seekRev: 2, anchorRev: 2, target: 44, at: Date.now() })
    if (reason === 'lock')
      driver.update({ ...goal, control: false, playing: true, anchorRev: 2, at: Date.now() })
    vi.advanceTimersByTime(1100)
    driver.tick()
    expect(actions().map((r) => r.action)).toEqual(['play'])
    if (reason === 'seek') expect(video.currentTime).toBe(44)
    else if (reason === 'lost') {
      // A timeout cannot block the controller from obeying the next command.
      driver.update({ ...goal, playing: true, anchorRev: 2, at: Date.now() })
    }
    if (reason !== 'seek') expect(state.paused).toBe(false)
  })

  it('keeps a quick resume when the earlier Pause arrives after a second click', () => {
    const { state, driver, goal, video, fire, actions } = controls()
    state.paused = false
    driver.update({ ...goal, playing: true, at: Date.now() })
    fire('click')
    state.paused = true
    fire('pause')
    vi.advanceTimersByTime(120)
    fire('click')
    state.paused = false
    fire('play')
    vi.advanceTimersByTime(175)
    driver.update({ ...goal, anchorRev: 2, at: Date.now() })
    expect(video.pause).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60)
    expect(actions().map((r) => r.action)).toEqual(['pause', 'play'])
    driver.update({ ...goal, playing: true, anchorRev: 3, at: Date.now() })
    expect(state.paused).toBe(false)
  })

  it('identifies the clock at the pause event even when the room changes speed before publication', () => {
    const { state, driver, goal, fire, actions } = controls()
    state.paused = false
    driver.update({ ...goal, playing: true, at: Date.now() })
    fire('keydown')
    state.paused = true
    fire('pause')
    vi.advanceTimersByTime(25)
    driver.update({ ...goal, anchorRev: 2, rate: 1.5, playing: true, at: Date.now() })
    vi.advanceTimersByTime(35)
    expect(actions()).toMatchObject([{ action: 'pause', time: 10, anchorRev: 1 }])
  })

  it('does not revive the preceding clock when two updates share a millisecond', () => {
    const { state, driver, goal } = controls()
    const at = Date.now()
    driver.update({ ...goal, anchorRev: 3, playing: false, at })
    driver.update({ ...goal, anchorRev: 2, playing: true, at })
    expect(state.paused).toBe(true)
  })

  it.each(['click', 'keydown'])('keeps a simple %s responsive', (gesture) => {
    const { fire, state, actions } = controls()
    if (gesture === 'click') {
      fire('pointerdown')
      fire('pointerup')
    }
    fire(gesture)
    state.paused = false
    fire('play')
    vi.advanceTimersByTime(60)
    expect(actions()).toMatchObject([{ action: 'play' }])
  })
})

describe('autoplay recovery', () => {
  it('stops retrying if a site immediately pauses each successful start at the same frame', async () => {
    const { video } = movie()
    const auto = new Autoplay(
      video,
      () => true,
      () => {},
    )
    for (let attempt = 0; attempt < 8; attempt++) {
      await auto.play()
      video.pause()
      vi.advanceTimersByTime(250)
    }
    expect(video.play).toHaveBeenCalledTimes(3)
    expect(auto.blocked).toBe(true)
    expect(document.querySelector('[data-samecouch-prompt]')?.textContent).toBe('Click to play')
    auto.close()
  })

  it('allows multiple restarts after playback moves forward or a player is loading', async () => {
    const { video, state } = movie()
    const auto = new Autoplay(
      video,
      () => true,
      () => {},
    )
    for (let attempt = 0; attempt < 9; attempt++) {
      if (attempt < 4) video.currentTime += 0.3
      else state.readyState = 2
      await auto.play()
      video.pause()
      vi.advanceTimersByTime(250)
    }
    expect(video.play).toHaveBeenCalledTimes(9)
    expect(auto.blocked).toBe(false)
    auto.close()
  })

  it('uses one muted retry and one click prompt and restores mute after a paused transfer', async () => {
    const { video } = movie()
    vi.mocked(video.play).mockRejectedValueOnce(
      new DOMException('Gesture needed', 'NotAllowedError'),
    )
    const auto = new Autoplay(
      video,
      () => true,
      () => {},
    )
    await auto.play()
    expect(video.play).toHaveBeenCalledTimes(2)
    expect(video.muted).toBe(true)
    expect(document.querySelector('[data-samecouch-prompt]')?.textContent).toBe('Click to unmute')
    video.pause()
    auto.close()
    expect(video.muted).toBe(false)
    expect(document.querySelector('[data-samecouch-prompt]')).toBeNull()
  })

  it('asks for genuine input after a second rejection and avoids a busy retry loop', async () => {
    const { video } = movie()
    vi.mocked(video.play).mockRejectedValue(new DOMException('Gesture needed', 'NotAllowedError'))
    const auto = new Autoplay(
      video,
      () => true,
      () => {},
    )
    await auto.play()
    await auto.play()
    expect(video.play).toHaveBeenCalledTimes(2)
    expect(auto.blocked).toBe(true)
    const prompt = document.querySelector<HTMLButtonElement>('[data-samecouch-prompt]')
    expect(prompt?.textContent).toBe('Click to play')
    prompt?.click()
    expect(auto.blocked).toBe(true)
    auto.close()
  })

  it('clears a temporary mute when a source change aborts the pending retry', async () => {
    const { video } = movie()
    vi.mocked(video.play)
      .mockRejectedValueOnce(new DOMException('Gesture needed', 'NotAllowedError'))
      .mockRejectedValueOnce(new DOMException('Replaced', 'AbortError'))
    const auto = new Autoplay(
      video,
      () => true,
      () => {},
    )
    await auto.play()
    expect(auto.blocked).toBe(false)
    expect(video.muted).toBe(false)
    expect(document.querySelector('[data-samecouch-prompt]')).toBeNull()
    auto.close()
  })
})

describe('frame discovery', () => {
  function discover() {
    const publish = vi.fn()
    const rescan = vi.fn()
    const retire = vi.fn()
    const catalogue = new Catalogue(publish, rescan, retire, () => false)
    cleanups.push(() => catalogue.close())
    catalogue.scan()
    return { catalogue, publish, rescan, retire }
  }

  it('scores the visible stream above hidden and 1px previews without reordering the picker', () => {
    const tiny = movie()
    const hidden = movie()
    const main = movie()
    vi.mocked(tiny.video.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 1, 1))
    vi.mocked(hidden.video.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 0, 0))
    vi.mocked(main.video.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 840, 473))
    for (const player of [tiny, hidden, main]) {
      player.state.duration = Number.NaN
      player.state.readyState = 0
    }
    const { publish, catalogue } = discover()
    const candidates = publish.mock.lastCall?.[0]
    expect(candidates).toMatchObject([
      { score: -100 },
      { score: -100 },
      { score: 32, usable: false },
    ])
    expect(catalogue.find(candidates[2].videoId)?.video).toBe(main.video)
  })

  it('updates transfer readiness when metadata loads or media fails after discovery', () => {
    const { video, state } = movie()
    state.readyState = 0
    const { publish } = discover()
    const first = publish.mock.lastCall?.[0][0]
    expect(first.usable).toBe(false)
    state.readyState = HTMLMediaElement.HAVE_METADATA
    video.dispatchEvent(new Event('loadedmetadata'))
    vi.advanceTimersByTime(100)
    expect(publish.mock.lastCall?.[0][0]).toMatchObject({ videoId: first.videoId, usable: true })
    Object.defineProperty(video, 'error', { value: { code: 3 } })
    video.dispatchEvent(new Event('error'))
    vi.advanceTimersByTime(100)
    expect(publish.mock.lastCall?.[0][0]).toMatchObject({ videoId: first.videoId, usable: false })
  })

  it('discovers a nested player, keeps identity through an ad and replaces identity on a new cut or episode', () => {
    const host = document.createElement('section')
    document.body.append(host)
    const { state } = movie(host.attachShadow({ mode: 'open' }))
    const { catalogue, publish, retire } = discover()
    const first = publish.mock.lastCall?.[0][0]
    expect(first.duration).toBe(204)
    state.duration = 15
    catalogue.scan()
    expect(catalogue.find(first.videoId)?.baseline).toBe(204)
    expect(publish.mock.lastCall?.[0][0].usable).toBe(false)
    state.duration = 230
    catalogue.scan()
    expect(catalogue.find(first.videoId)).toBeUndefined()
    expect(retire).toHaveBeenCalledTimes(1)
    history.pushState({}, '', '/episodes/2')
    catalogue.navigation()
    expect(retire).toHaveBeenCalledTimes(2)
    expect(publish.mock.lastCall?.[0][0].mediaId).toContain('/episodes/2')
  })

  it('publishes late arrivals, de-duplicates frame loads and removes stale elements', async () => {
    const { publish, rescan, retire } = discover()
    expect(publish).toHaveBeenCalledWith([])
    const { video } = movie()
    await vi.advanceTimersByTimeAsync(100)
    expect(publish.mock.lastCall?.[0]).toHaveLength(1)
    video.remove()
    const frame = document.createElement('iframe')
    document.body.append(frame)
    frame.dispatchEvent(new Event('load'))
    frame.dispatchEvent(new Event('load'))
    await vi.advanceTimersByTimeAsync(300)
    expect(publish.mock.lastCall?.[0]).toEqual([])
    expect(retire).toHaveBeenCalledTimes(1)
    expect(rescan).toHaveBeenCalledTimes(1)
  })

  it('disconnects detached shadow roots and ignores their late load events', async () => {
    const host = document.createElement('section')
    document.body.append(host)
    const shadow = host.attachShadow({ mode: 'open' })
    const { video } = movie(shadow)
    const { publish } = discover()
    host.remove()
    await vi.advanceTimersByTimeAsync(120)
    expect(publish.mock.lastCall?.[0]).toEqual([])
    publish.mockClear()
    video.dispatchEvent(new Event('loadedmetadata'))
    await vi.advanceTimersByTimeAsync(120)
    expect(publish).not.toHaveBeenCalled()
  })

  it('only treats an overlapping short playing video as evidence of an overlay', () => {
    const { video } = movie()
    const other = movie()
    other.state.duration = 15
    expect(shortOverlay(video)).toBe(false)
    other.state.paused = false
    expect(shortOverlay(video)).toBe(true)
    vi.mocked(other.video.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 20, 20))
    expect(shortOverlay(video)).toBe(false)
  })
  it('scopes the bridge to the intended sites', () => {
    expect(playerSite('www.youtube.com')).toBe('youtube')
    expect(playerSite('youtube-nocookie.com')).toBe('youtube')
    expect(playerSite('player.bilibili.com')).toBe('bilibili')
    expect(playerSite('notyoutube.com')).toBe('generic')
    expect(playerSite('youtube.com.evil.test')).toBe('generic')
  })
})
