/** Local decoder counters. A browser may omit them when the tab is hidden. */
export interface FrameCounts {
  totalVideoFrames: number
  droppedVideoFrames: number
}

export type SyncIssue = 'slow' | 'drifted'

interface Sample {
  nowMs: number
  time: number
  rate: number
  actualRate: number
  playing: boolean
  running: boolean
}

const minimumPace = 0.75

function losingFrames(start?: FrameCounts, end?: FrameCounts) {
  if (!start || !end) return false
  const total = end.totalVideoFrames - start.totalVideoFrames
  const lost = end.droppedVideoFrames - start.droppedVideoFrames
  // Ignore startup, tiny samples and resets when a site changes streams.
  return total >= 12 && lost <= total && lost >= total * 0.2
}

/** Delivery is local. A clock disagreement alone says nothing about decoder health. */
export class PlaybackPace {
  private start?: { at: number; time: number; rate: number; frames?: FrameCounts }
  private issue?: SyncIssue
  private healthyWindows = 0

  constructor(private readonly frames?: () => FrameCounts | undefined) {}

  interrupt() {
    this.start = undefined
    this.healthyWindows = 0
  }

  reset() {
    this.interrupt()
    this.issue = undefined
  }

  observe(sample: Sample, wouldJump: boolean): SyncIssue | 'pending' | undefined {
    const { nowMs, time, rate, playing, running } = sample
    if (!playing || !running) {
      this.interrupt()
      // A native pause usually brings the room back to this frame. A room
      // pause must still stop the video without skipping the missed scene.
      if (!playing) this.issue = this.issue && wouldJump ? 'drifted' : undefined
      return this.issue
    }
    // A site can lower playbackRate between samples. Give it room before
    // enough time has passed to measure delivery or display a hint.
    const limited = sample.actualRate < rate * minimumPace
    const first = this.start
    if (!first || first.rate !== rate || time < first.time) {
      this.start = { at: nowMs, time, rate, frames: this.frames?.() }
      this.healthyWindows = 0
      return this.issue ?? (limited ? 'pending' : undefined)
    }

    const elapsed = nowMs - first.at
    const expected = (elapsed * rate) / 1000
    const slow = time - first.time < expected * minimumPace
    // Back off on the first weak tick. Only a full sample warrants a hint.
    if (elapsed < 1000)
      return this.issue ?? (limited || (elapsed >= 200 && slow) ? 'pending' : undefined)

    const frames = this.frames?.()
    this.start = { at: nowMs, time, rate, frames }
    if (slow || losingFrames(first.frames, frames)) {
      this.issue = 'slow'
      this.healthyWindows = 0
    } else if (this.issue) {
      // A single delayed timer or jump cannot prove sustained recovery.
      this.healthyWindows++
      if (this.healthyWindows >= 3) this.issue = wouldJump ? 'drifted' : undefined
    }
    return this.issue ?? (limited ? 'pending' : undefined)
  }
}
