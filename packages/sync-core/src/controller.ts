import { PlaybackPace, type FrameCounts, type SyncIssue } from './pace'

export type { SyncIssue } from './pace'

/** Seconds on the viewer's local cut, projected from a room snapshot. */
export interface Timeline {
  target: number
  at: number
  rate: number
  playing: boolean
}

export function positionAt(anchor: Timeline, nowMs: number): number {
  const elapsed = anchor.playing ? Math.max(0, nowMs - anchor.at) / 1000 : 0
  return Math.max(0, anchor.target + elapsed * anchor.rate)
}

export interface Observation {
  /** Monotonic time. Must not change domains within a binding. */
  nowMs: number
  /** Current local time and desired local time, both in seconds. */
  time: number
  target: number
  rate: number
  actualRate: number
  playing: boolean
  /** The local player is running with decoded data, independent of room intent. */
  running: boolean
  precise?: boolean
  /** First media second after a continuously observed in-stream insert. */
  afterInsert?: boolean
  /** One intentional adjustment to the viewer's local copy. */
  fineAdjustment?: boolean
  /** Only changes on a new explicit seek or timeline alignment. */
  seekRev: number
}

export interface Correction {
  seekTo?: number
  rate: number
  syncIssue?: SyncIssue
  /** A player that cannot seek or change rate needs a local user action. */
  needsAlignment?: boolean
}

const cooldownMs = 2500
const rateCheckMs = 1500
const preciseTolerance = 0.06

/** One controller per selected element / episode. No global time or browser dependencies. */
export class DriftController {
  private readonly pace: PlaybackPace
  private revision: number | undefined
  private attempts = 0
  private lastAttempt = -Infinity
  private roomRate?: number
  private lastRate: number | undefined
  private rateSince = 0
  private rateRejected = false
  private nudging = false
  private wasPlaying = false

  constructor(readFrames?: () => FrameCounts | undefined) {
    this.pace = new PlaybackPace(readFrames)
  }

  interrupt(): void {
    this.pace.interrupt()
  }

  reset(): void {
    this.pace.reset()
    this.revision = undefined
    this.attempts = 0
    this.lastAttempt = -Infinity
    this.roomRate = undefined
    this.lastRate = undefined
    this.rateRejected = false
    this.nudging = false
    this.wasPlaying = false
  }

  correct(sample: Observation): Correction {
    const { nowMs, time, target, rate, playing, seekRev } = sample
    const delta = target - time
    const distance = Math.abs(delta)
    const changed = seekRev !== this.revision
    if (changed) {
      this.reset()
      this.revision = seekRev
    }
    // Freezing a moving clock establishes a new target. A previous seek's
    // cooldown must not move the paused frame several ticks into a hold.
    if (this.wasPlaying && !playing) {
      this.attempts = 0
      this.lastAttempt = -Infinity
    }
    this.wasPlaying = playing
    // Hysteresis keeps tiny timing differences from repeatedly switching rate.
    const tolerance = sample.precise ? preciseTolerance : 0.15
    // Stage the first frame even if site autoplay got only 100 ms ahead.
    // Like a fine manual adjustment, this is a single command. A decoder
    // landing slightly off target afterwards gets the normal tolerance.
    const exact = changed && (sample.fineAdjustment || (!playing && target === 0))
    const threshold = exact ? 0.001 : this.nudging ? tolerance / 3 : tolerance
    const largeGap = distance > 2.5
    const newSpeed = rate !== this.roomRate
    this.roomRate = rate
    const wouldJump = largeGap || (!playing && distance >= tolerance)
    const pressure = this.pace.observe(sample, wouldJump)
    if (pressure && !changed) {
      // Undo our own nudge once. If the site is limiting its speed, leave
      // that limit alone until a viewer actually asks for another speed.
      const nudged =
        this.lastRate !== undefined && Math.abs(sample.actualRate - this.lastRate) < 0.001
      const speed = newSpeed || nudged ? rate : sample.actualRate
      this.lastRate = undefined
      this.nudging = false
      this.rateRejected = false
      return pressure === 'pending' || distance < tolerance
        ? { rate: speed }
        : { rate: speed, syncIssue: pressure }
    }
    if (distance < threshold) {
      this.attempts = 0
      this.nudging = false
      // A late layer can leave opposite edges of a break a few frames apart.
      // Only borrow the smaller threshold for rate changes. Keep ordinary
      // pause, seek and rejected-rate behavior outside this short window.
      if (
        sample.afterInsert &&
        playing &&
        sample.running &&
        !newSpeed &&
        !this.rateRejected &&
        distance >= preciseTolerance &&
        Math.abs(sample.actualRate - (this.lastRate ?? rate)) < 0.001
      )
        return this.adjust(rate, delta, nowMs)
      this.lastRate = undefined
      return { rate }
    }
    if (
      this.lastRate !== undefined &&
      Math.abs(sample.actualRate - this.lastRate) > 0.001 &&
      nowMs - this.rateSince >= rateCheckMs
    ) {
      this.rateRejected = true
    }
    // A seek is a transaction, not a repeating timer. A second try can use
    // the portion just downloaded. Permanently snapped targets then fall back
    // to playing towards the target or a local alignment prompt while paused.
    const needsJump = changed || largeGap || !playing || this.rateRejected
    if (needsJump && nowMs - this.lastAttempt >= cooldownMs && this.attempts < 2) {
      this.lastAttempt = nowMs
      this.pace.interrupt()
      this.attempts++
      this.lastRate = undefined
      this.nudging = false
      return { rate, seekTo: target }
    }
    if (!playing || this.rateRejected) {
      return this.attempts >= 2 && nowMs - this.lastAttempt >= cooldownMs
        ? { rate, needsAlignment: true }
        : { rate }
    }
    this.nudging = true
    return this.adjust(rate, delta, nowMs)
  }

  private adjust(rate: number, delta: number, nowMs: number): Correction {
    // A late resume can miss a whole 250 ms tick. Catch it up at 6%
    // until within one tick, then ease back to 4% near the target.
    const adjustment = Math.abs(delta) > 0.25 ? 0.06 : 0.04
    const next = rate * (1 + Math.sign(delta) * adjustment)
    if (next !== this.lastRate) {
      this.lastRate = next
      this.rateSince = nowMs
    }
    return { rate: next }
  }
}
