import { expect, it } from 'vitest'
import { position } from '../src/room'
import { Watch } from './simulation'

const trace = process.env.SAMECOUCH_TRACE
const dense = trace === '1'
const milliseconds = (seconds: number) => Math.round(seconds * 1_000_000) / 1000

it.each([false, true])(
  'keeps eight independent replicas synchronized for two hours with jitter and 4s wall skew (precise=%s)',
  (precise) => {
    const began = performance.now()
    const watch = new Watch()
    for (const viewer of watch.viewers) viewer.precise = precise
    const tolerance = precise ? 0.06 : 0.15
    const outside = watch.viewers.map(() => 0)
    const end = watch.clock.now() + 2 * 60 * 60 * 1000
    let ticks = 0
    let worst = 0
    let maxError = 0
    let longest = 0
    let under150 = 0
    while (watch.clock.now() < end) {
      watch.steadyStep(end, dense)
      ticks++
      const spread = watch.spread()
      if (spread <= 0.15) under150++
      worst = Math.max(worst, spread)
      const target = position(watch.room.anchor, watch.clock.now())
      for (const viewer of watch.viewers) {
        const index = viewer.link.index
        const error = Math.abs(viewer.time - viewer.offset - target)
        maxError = Math.max(maxError, error)
        outside[index] = viewer.projectedError() <= tolerance ? 0 : outside[index]! + 250
        longest = Math.max(longest, outside[index]!)
      }
    }
    if (trace)
      console.info('Two virtual hours', {
        precise,
        dense,
        samples: ticks,
        elapsedMs: performance.now() - began,
        maxRoomErrorMs: milliseconds(maxError),
        maxPairwiseMs: milliseconds(worst),
        longestOutsideProjectionBandMs: longest,
        ...(dense ? { ticksWithin150ms: under150 } : {}),
      })
    // A small correction must return to the player's 150/60ms band within 1s.
    // Measured against true relay time, allow 10ms for clock estimation here.
    expect(longest).toBeLessThanOrEqual(1000)
    expect(maxError).toBeLessThan(tolerance + 0.01)
    expect(worst).toBeLessThan(precise ? 0.15 : 0.32)
    if (precise) expect(under150).toBe(ticks)
    expect(watch.viewers.every((viewer) => viewer.seeks <= 1)).toBe(true)
  },
)

it.each([false, true])(
  'orders simultaneous clicks by relay arrival and reconverges (precise=%s)',
  (precise) => {
    const watch = new Watch()
    for (const viewer of watch.viewers) viewer.precise = precise
    watch.advance(5000)
    const slow = watch.viewers[7]!
    const fast = watch.viewers[0]!
    // The first local click travels over the slowest uplink, reaching the relay last.
    slow.seek(410 + slow.offset)
    fast.seek(92 + fast.offset)
    let sawDifferentRevisions = false
    let converged = 0
    const began = watch.clock.now()
    for (let i = 0; i < 20; i++) {
      watch.advance(250)
      const revisions = new Set(watch.viewers.map((v) => v.link.room.seekRev))
      if (revisions.size > 1) sawDifferentRevisions = true
      if (
        !converged &&
        revisions.size === 1 &&
        revisions.has(watch.room.seekRev) &&
        watch.spread() < 0.15
      )
        converged = watch.clock.now() - began
    }
    if (trace)
      console.info('Simultaneous seeks', {
        precise,
        convergedMs: converged,
        pairwiseAfterFiveSecondsMs: milliseconds(watch.spread()),
      })
    expect(sawDifferentRevisions).toBe(true)
    expect(watch.room.anchor).toMatchObject({
      anchorMediaTime: 410,
      updatedBy: slow.link.id,
      playing: true,
    })
    expect(converged).toBeGreaterThan(0)
    for (const viewer of watch.viewers) {
      expect(viewer.link.room).toEqual(watch.room)
      const target = position(watch.room.anchor, watch.clock.now()) + viewer.offset
      expect(Math.abs(viewer.time - target)).toBeLessThan(0.15)
    }
    expect(watch.spread()).toBeLessThan(0.15)
  },
)

it('absorbs a 6s keyframe snap and seek buffering without a cycle of hard seeks', () => {
  const watch = new Watch()
  const mirror = watch.viewers[0]!
  mirror.keyframeSeconds = 6
  const start = mirror.seeks
  const seeker = watch.viewers[2]!
  seeker.seek(105 + seeker.offset)
  watch.advance(120000)
  expect(mirror.seeks - start).toBeGreaterThan(0)
  expect(mirror.seeks - start).toBeLessThanOrEqual(2)
  expect(mirror.rate).toBe(1)
  expect(watch.spread()).toBeLessThan(0.15)
})

it('keeps an ad local through conflicting clicks and reconnects to the latest paused timeline', () => {
  const watch = new Watch()
  const { episode } = watch.room
  const ad = watch.viewers[1]!
  const lost = watch.viewers[6]!
  watch.advance(5000)
  const before = ad.time
  lost.link.close()
  ad.ad(true)
  watch.advance(3000)
  expect(watch.room.anchor?.playing).toBe(false)
  watch.viewers[0]!.seek(412)
  watch.viewers[3]!.link.dispatch({ kind: 'pause', episode })
  lost.seek(10)
  watch.advance(12000)
  expect(ad.time).toBe(before)
  expect(ad.adTime).toBe(15)
  lost.link.reconnect(watch.room)
  ad.ad(false)
  watch.advance(1000)
  expect(watch.room.anchor?.playing).toBe(false)
  expect(watch.viewers.every((viewer) => !viewer.playing)).toBe(true)
  expect(lost.time - lost.offset).toBeCloseTo(412)
  expect(watch.spread()).toBeLessThan(0.15)
})

it('waits through a denied muted retry, then resumes everyone after one local gesture', () => {
  const watch = new Watch(false)
  const muted = watch.viewers[2]!
  const denied = watch.viewers[6]!
  muted.policy = 'muted'
  denied.policy = 'gesture'
  watch.viewers[0]!.link.dispatch({ kind: 'play', episode: watch.room.episode })
  watch.advance(3000)
  expect(watch.room.intent).toBe(true)
  expect(watch.room.anchor?.playing).toBe(false)
  expect(watch.viewers.every((v) => !v.playing)).toBe(true)
  expect(muted.muted).toBe(true)
  expect(denied.blocked).toBe(true)
  expect(denied.muted).toBe(false)
  watch.advance(10000)
  expect(denied.attempts).toBe(2)
  const held = watch.room.anchor?.anchorMediaTime
  denied.clickPrompt()
  watch.advance(5000)
  expect(watch.room.anchor?.anchorMediaTime).toBe(held)
  expect(watch.room.anchor?.playing).toBe(true)
  expect(watch.viewers.every((v) => v.playing)).toBe(true)
  expect(denied.attempts).toBe(3)
  expect(watch.spread()).toBeLessThan(0.15)
  muted.clickPrompt()
  expect(muted.muted).toBe(false)
})

it('lets a negative offset play through the tail beyond the published duration', () => {
  const watch = new Watch(false)
  const last = watch.viewers[7]!
  last.seek(8960)
  watch.advance(1000)
  expect(watch.room.anchor?.anchorMediaTime).toBe(8972)
  watch.viewers[0]!.link.dispatch({ kind: 'play', episode: watch.room.episode })
  watch.advance(31000)
  expect(watch.room.anchor?.playing).toBe(true)
  expect(watch.viewers[0]!.playing).toBe(false)
  expect(last.playing).toBe(true)
  expect(last.time).toBeGreaterThan(9000 + last.offset)
  const seeks = last.seeks
  watch.advance(12000)
  expect(last.seeks).toBe(seeks)
  expect(last.time).toBe(9000)
  expect(watch.room.anchor?.playing).toBe(false)
  expect(Object.values(watch.room.members).every((m) => m.state === 'ended')).toBe(true)
})
