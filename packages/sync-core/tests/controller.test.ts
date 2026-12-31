import { describe, expect, it } from 'vitest'
import {
  DriftController,
  IntentGuard,
  adReason,
  autoplayRecovery,
  positionAt,
  type Observation,
} from '../src'

const sample: Observation = {
  nowMs: 0,
  target: 10,
  time: 10,
  rate: 1,
  actualRate: 1,
  playing: true,
  running: true,
  seekRev: 1,
}

describe('local timeline', () => {
  it('projects a playing clock, freezes a held clock and clamps the start', () => {
    const anchor = { target: 100, rate: 1.25, playing: true, at: 1000 }
    expect(positionAt(anchor, 2000)).toBe(101.25)
    expect(positionAt({ ...anchor, playing: false }, 2000)).toBe(100)
    expect(positionAt({ ...anchor, target: -5 }, 500)).toBe(0)
  })
  it('nudges both ways relative to room speed and restores base speed without chattering', () => {
    const drive = new DriftController()
    const correct = (time: number) => drive.correct({ ...sample, rate: 1.5, actualRate: 1.5, time })
    expect(correct(10)).toEqual({ rate: 1.5 })
    expect(correct(10.149)).toEqual({ rate: 1.5 })
    expect(correct(11).rate).toBeCloseTo(1.41)
    expect(correct(10.1).rate).toBeCloseTo(1.44)
    expect(correct(10.01)).toEqual({ rate: 1.5 })
    expect(correct(9.8).rate).toBeCloseTo(1.56)
    expect(correct(9.75).rate).toBeCloseTo(1.56)
    expect(correct(9.6).rate).toBeCloseTo(1.59)
    expect(correct(8).rate).toBeCloseTo(1.59)
    expect(correct(7.49)).toEqual({ rate: 1.5, seekTo: 10 })
  })
  it.each([-0.145, 0.145])(
    'settles a %s s insert exit without touching the paused frame',
    (gap) => {
      const drive = new DriftController()
      const exit = { ...sample, time: 10 + gap, afterInsert: true }
      // First observation after the hold resets the clock. Neither this nor a
      // paused or unready sample may issue a seek or rate correction.
      expect(drive.correct(exit)).toEqual({ rate: 1 })
      expect(drive.correct({ ...exit, playing: false, running: false })).toEqual({ rate: 1 })
      expect(drive.correct({ ...exit, running: false })).toEqual({ rate: 1 })
      const rate = 1 - Math.sign(gap) * 0.04
      expect(drive.correct(exit)).toEqual({ rate })
      expect(drive.correct({ ...exit, actualRate: rate, playing: false })).toEqual({ rate: 1 })
      expect(drive.correct({ ...exit, afterInsert: false })).toEqual({ rate: 1 })
    },
  )

  it('avoids extra insert corrections on weak playback or a mismatched local rate', () => {
    const drive = new DriftController()
    const exit = { ...sample, afterInsert: true, time: 10.1 }
    drive.correct(exit)
    expect(drive.correct({ ...exit, actualRate: 0.85 })).toEqual({ rate: 1 })
    expect(drive.correct({ ...exit, actualRate: 0.5 })).toEqual({ rate: 0.5 })
    expect(drive.correct(exit)).toEqual({ rate: 0.96 })
    expect(
      drive.correct({ ...exit, nowMs: 250, actualRate: 0.96, target: 10.25, time: 10.13 }),
    ).toEqual({ rate: 1 })
    expect(drive.correct({ ...exit, nowMs: 500, target: 10.5, time: 10.52 })).toEqual({ rate: 1 })
  })

  it('allows a real room seek to supersede a cooldown', () => {
    const drive = new DriftController()
    expect(drive.correct({ ...sample, time: 0 }).seekTo).toBe(10)
    expect(drive.correct({ ...sample, time: 0, nowMs: 500 }).seekTo).toBeUndefined()
    expect(drive.correct({ ...sample, time: 9, nowMs: 550, seekRev: 2 }).seekTo).toBe(10)
    drive.reset()
    expect(drive.correct({ ...sample, time: 9, nowMs: 560, seekRev: 2 }).seekTo).toBe(10)
  })

  it('settles a new pause immediately after a recent seek and still bounds retries', () => {
    const drive = new DriftController()
    expect(drive.correct({ ...sample, time: 0, target: 9, playing: false }).seekTo).toBe(9)
    drive.correct({ ...sample, nowMs: 350, time: 9.05, target: 9.3 })
    const hold = { ...sample, nowMs: 2200, playing: false, time: 10.99, target: 11.2 }
    expect(drive.correct(hold).seekTo).toBe(11.2)
    expect(drive.correct({ ...hold, nowMs: 2600 }).seekTo).toBeUndefined()
    expect(drive.correct({ ...hold, nowMs: 4700 }).seekTo).toBe(11.2)
    expect(drive.correct({ ...hold, nowMs: 7200 }).needsAlignment).toBe(true)
  })

  it('prepares the first frame when site autoplay got just under 150 ms ahead', () => {
    const drive = new DriftController()
    const first = { ...sample, target: 0, time: 0.149, playing: false }
    expect(drive.correct(first).seekTo).toBe(0)
    expect(drive.correct({ ...first, nowMs: 3100 }).seekTo).toBeUndefined()
    expect(drive.correct({ ...first, seekRev: 2, time: 0 }).seekTo).toBeUndefined()
  })

  it('accepts one explicit fine adjustment and leaves ordinary drift unchanged', () => {
    const drive = new DriftController()
    const jump = { ...sample, time: 10.08, fineAdjustment: true }
    expect(drive.correct(jump).seekTo).toBe(10)
    expect(drive.correct({ ...jump, nowMs: 4000 }).seekTo).toBeUndefined()
    drive.reset()
    expect(drive.correct({ ...sample, time: 10.08 }).seekTo).toBeUndefined()
  })
  it('bounds retries on a paused HLS keyframe without visible progress', () => {
    const drive = new DriftController()
    const results = Array.from({ length: 160 }, (_, i) =>
      drive.correct({
        ...sample,
        nowMs: i * 250,
        playing: false,
        time: 102,
        target: 105,
      }),
    )
    expect(results.filter((result) => result.seekTo === 105)).toHaveLength(2)
    expect(results.at(-1)).toEqual({ rate: 1, needsAlignment: true })
    expect(drive.correct({ ...sample, target: 105, time: 105, nowMs: 41000 })).toEqual({ rate: 1 })
  })
  it('detects players rounding nudges back to 1×', () => {
    const drive = new DriftController()
    drive.correct(sample)
    const results = Array.from({ length: 50 }, (_, i) =>
      drive.correct({ ...sample, time: 9 + i / 4, target: 10 + i / 4, nowMs: i * 250 }),
    )
    expect(results.filter((result) => result.seekTo !== undefined)).toHaveLength(2)
    expect(results.at(-1)?.needsAlignment).toBe(true)
  })
})

describe('intent and echo suppression', () => {
  it('drops startup, programmatic, repeated, and unload events, yet accepts a conflicting click', () => {
    const guard = new IntentGuard()
    expect(guard.accept('seek', 0, 0)).toBe(false)
    guard.expect('seek', 74, 100)
    guard.expect('play', 1, 100)
    guard.gesture(110)
    expect(guard.accept('seek', 74.15, 150)).toBe(false)
    expect(guard.accept('play', 1, 155)).toBe(false)
    expect(guard.accept('pause', 0, 160)).toBe(true)
    expect(guard.accept('pause', 0, 165)).toBe(false)
    guard.expect('seek', 74, 170)
    expect(guard.accept('seek', 0, 175)).toBe(false)
    expect(guard.accept('seek', 72, 176)).toBe(false)
    guard.expect('seek', 74, 180)
    guard.gesture(181)
    expect(guard.accept('seek', 122, 185)).toBe(true)
    expect(guard.accept('play', 1, 1400)).toBe(false)
    guard.gesture(1600)
    guard.clear()
    expect(guard.accept('seek', 10, 1601)).toBe(false)
  })
  it('treats rate correction events after an unrelated click as echoes', () => {
    const guard = new IntentGuard()
    guard.gesture(0)
    guard.expect('rate', 1.04, 5)
    expect(guard.accept('rate', 1.04, 10)).toBe(false)
    expect(guard.accept('rate', 1.25, 90)).toBe(false)
    guard.gesture(100)
    expect(guard.accept('rate', 1.25, 110)).toBe(true)
  })
})

it('allows one muted autoplay retry only for a policy denial', () => {
  expect(autoplayRecovery('NotAllowedError', false)).toBe('retry-muted')
  expect(autoplayRecovery('NotAllowedError', true)).toBe('prompt')
  expect(autoplayRecovery('AbortError', true)).toBe('ignore')
  expect(autoplayRecovery('NotSupportedError', false)).toBe('prompt')
  expect(autoplayRecovery(undefined, false)).toBe('prompt')
})

describe('ad quarantine', () => {
  const movie = {
    manual: false,
    site: false,
    baseline: 204,
    duration: 204,
    pausedWithoutGesture: false,
    overlay: false,
  }
  it('distinguishes a swapped source from a legitimate short video or loading metadata', () => {
    expect(adReason({ ...movie, duration: 15 })).toBe('short')
    expect(adReason({ ...movie, duration: 15, baseline: 15 })).toBeUndefined()
    expect(adReason({ ...movie, duration: 0 })).toBeUndefined()
    expect(adReason({ ...movie, site: true })).toBe('site')
    expect(adReason({ ...movie, manual: true, duration: 219 })).toBe('manual')
  })
  it('requires both a pause without a gesture and overlay evidence', () => {
    expect(adReason({ ...movie, overlay: true })).toBeUndefined()
    expect(adReason({ ...movie, pausedWithoutGesture: true })).toBeUndefined()
    expect(adReason({ ...movie, overlay: true, pausedWithoutGesture: true })).toBe('overlay')
  })
})
