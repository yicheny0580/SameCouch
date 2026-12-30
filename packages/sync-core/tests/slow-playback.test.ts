import { describe, expect, it } from 'vitest'
import { DriftController, type Observation } from '../src'

const start: Observation = {
  time: 10,
  target: 10,
  nowMs: 0,
  rate: 1,
  actualRate: 1,
  seekRev: 1,
  playing: true,
  running: true,
}

function movie(rate = 1, precise = false) {
  const drive = new DriftController()
  const sample = { ...start, rate, actualRate: rate, precise }
  drive.correct(sample)
  function advance(pace: number, ticks: number) {
    return Array.from({ length: ticks }, () => {
      sample.nowMs += 250
      sample.target += sample.rate / 4
      sample.time += (pace * sample.rate) / 4
      const result = drive.correct(sample)
      sample.actualRate = result.rate
      return result
    })
  }
  return { drive, sample, advance }
}

describe('a player that reports ready but cannot keep up', () => {
  it('allows a site to enforce its slower rate without repeated writes and still applies a user speed change', () => {
    const drive = new DriftController()
    drive.correct(start)
    // A site's ratechange can arrive just before the next sample. Do not
    // overwrite it while there is too little playback to show a warning.
    expect(
      drive.correct({ ...start, nowMs: 25, time: 10.022, target: 10.025, actualRate: 0.25 }),
    ).toEqual({ rate: 0.25 })
    for (let i = 1; i <= 12; i++) {
      const limited = {
        ...start,
        nowMs: i * 250,
        time: 10 + i / 16,
        target: 10 + i / 4,
        actualRate: 0.25,
      }
      expect(drive.correct(limited).rate).toBe(0.25)
    }
    expect(
      drive.correct({
        ...start,
        nowMs: 3100,
        time: 10.8,
        target: 13.1,
        actualRate: 0.25,
        rate: 0.5,
      }).rate,
    ).toBe(0.5)
  })

  it('keeps a slow first window from tipping into a jump at an uneven tick boundary', () => {
    const drive = new DriftController()
    drive.correct(start)
    const sample = { ...start, time: 10.32, target: 11.08, nowMs: 1080 }
    expect(drive.correct(sample).syncIssue).toBe('slow')
    for (let i = 1; i <= 8; i++) {
      const delta = i * 1.05
      const result = drive.correct({
        ...sample,
        nowMs: 1080 + 1000 * delta,
        time: 10.32 + delta * 0.3,
        target: 11.08 + delta,
      })
      expect(result).toEqual({ rate: 1, syncIssue: 'slow' })
    }
  })

  it.each([0.5, 1, 2])('leaves a slow player at %s× without seeking or speeding up', (rate) => {
    const { advance } = movie(rate, true)
    // One live sample advanced 3.62 seconds in 12 seconds of wall time.
    const strained = advance(3.62 / 12, 48)
    expect(strained.map((s) => s.rate)).toEqual(Array(48).fill(rate))
    expect(strained.every((s) => s.seekTo === undefined && !s.needsAlignment)).toBe(true)
    expect(strained[0]?.syncIssue).toBeUndefined()
    expect(strained.at(-1)?.syncIssue).toBe('slow')
    const healthy = advance(1, 16)
    expect(healthy.every((s) => s.seekTo === undefined && s.rate === rate)).toBe(true)
    expect(healthy.at(-1)?.syncIssue).toBe('drifted')
  })

  it('resumes gentle correction after sustained recovery and does not flap on a short improvement', () => {
    const { advance } = movie()
    expect(advance(0.3, 4).at(-1)).toEqual({ rate: 1, syncIssue: 'slow' })
    expect(advance(1, 8).at(-1)?.syncIssue).toBe('slow')
    expect(advance(0.5, 4).at(-1)?.syncIssue).toBe('slow')
    const stable = advance(1, 12)
    expect(stable.at(-2)?.syncIssue).toBe('slow')
    expect(stable.at(-1)).toEqual({ rate: 1.06 })
  })

  it('distinguishes lost progress from clock drift with healthy delivery', () => {
    const { advance, sample } = movie()
    sample.target += 0.2
    expect(advance(1, 1)).toEqual([{ rate: 1.04 }])
    expect(advance(0.3, 4).at(-1)?.syncIssue).toBe('slow')
    const other = movie(2)
    other.sample.target += 6
    expect(other.advance(1, 1)[0]).toEqual({ rate: 2, seekTo: 16.5 })
    expect(other.advance(1, 2).some((s) => s.syncIssue)).toBe(false)
  })

  it('respects explicit seeks and resets the slow state for a fresh player', () => {
    const { drive, advance, sample } = movie()
    advance(0.3, 32)
    expect(drive.correct({ ...sample, playing: false, running: false })).toEqual({
      rate: 1,
      syncIssue: 'drifted',
    })
    expect(drive.correct({ ...sample, seekRev: 2, target: 49 })).toEqual({ rate: 1, seekTo: 49 })
    advance(0.3, 20)
    drive.reset()
    expect(drive.correct(sample)).toEqual({ rate: 1, seekTo: sample.target })
  })

  it('freezes a struggling player on its own frame on a room pause, even for a short gap', () => {
    const { drive, advance, sample } = movie()
    advance(0.3, 4)
    const stopped = { ...sample, playing: false, running: false }
    expect(drive.correct(stopped)).toEqual({ rate: 1, syncIssue: 'drifted' })
    expect(drive.correct({ ...stopped, nowMs: 5000 }).seekTo).toBeUndefined()
    // A native pause at this very frame needs no catch-up control.
    expect(drive.correct({ ...stopped, nowMs: 5100, target: sample.time })).toEqual({ rate: 1 })
  })

  it('ignores tiny or reset frame counters and starts a fresh window after buffering', () => {
    const frames = { totalVideoFrames: 100, droppedVideoFrames: 10 }
    const drive = new DriftController(() => ({ ...frames }))
    const evaluate = (at: number) =>
      drive.correct({
        ...start,
        actualRate: 1.06,
        nowMs: at,
        time: 10 + at / 1000,
        target: 10.35 + at / 1000,
      })
    drive.correct(start)
    frames.totalVideoFrames += 4
    frames.droppedVideoFrames += 4
    expect(evaluate(1000)).toEqual({ rate: 1.06 })
    frames.totalVideoFrames = 24
    frames.droppedVideoFrames = 6
    expect(evaluate(2000)).toEqual({ rate: 1.06 })
    drive.interrupt()
    frames.totalVideoFrames += 24
    frames.droppedVideoFrames += 12
    expect(evaluate(7000)).toEqual({ rate: 1.06 })
  })

  it('does not treat one missed tick, paused time or a speed change as sustained pressure', () => {
    const { drive, advance, sample } = movie()
    expect(advance(0, 1)[0]).toEqual({ rate: 1 })
    expect(advance(2, 3).every((s) => !s.syncIssue)).toBe(true)
    drive.correct({ ...sample, playing: false, running: false })
    sample.nowMs += 15_000
    sample.rate = 2
    expect(advance(1, 8).every((s) => !s.syncIssue)).toBe(true)
  })

  it('backs off on substantial visible frame loss even when the media clock looks healthy', () => {
    let total = 500
    let lost = 10
    let reads = 0
    const drive = new DriftController(() => {
      reads++
      return { totalVideoFrames: total, droppedVideoFrames: lost }
    })
    drive.correct(start)
    const at = (i: number) =>
      drive.correct({
        ...start,
        nowMs: i * 250,
        time: 10 + i / 4,
        target: 10.4 + i / 4,
      })
    for (let i = 1; i <= 4; i++) {
      total += 6
      lost += 2
      if (i < 4) expect(at(i).rate).toBe(1.06)
    }
    expect(at(4)).toEqual({ rate: 1, syncIssue: 'slow' })
    expect(reads).toBe(2)
    total += 24
    expect(at(8).syncIssue).toBe('slow')
    total += 24
    expect(at(12).syncIssue).toBe('slow')
    total += 24
    expect(at(16)).toEqual({ rate: 1.06 })
  })
})
