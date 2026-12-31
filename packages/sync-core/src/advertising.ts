export interface AdSignals {
  /** Manual hold also handles in-stream inserts that have no DOM signal. */
  manual: boolean
  site: boolean
  /** Only supply a baseline from the same episode and selected element. */
  baseline: number
  duration: number
  pausedWithoutGesture: boolean
  overlay: boolean
}

export function adReason(signals: AdSignals): 'manual' | 'site' | 'short' | 'overlay' | undefined {
  if (signals.manual) return 'manual'
  if (signals.site) return 'site'
  if (signals.baseline > 180 && signals.duration > 0 && signals.duration <= 120) return 'short'
  if (signals.pausedWithoutGesture && signals.overlay) return 'overlay'
  return undefined
}

/** A selected stream can continue advancing through an inserted ad. Store
 * only complete observed ranges in that stream's own media seconds. The
 * viewer's manual offset remains independent of these piecewise changes. */
export class InsertTimeline {
  private readonly ranges: { start: number; end: number }[] = []

  record(start: number, end: number): boolean {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return false
    if (this.ranges.length >= 128 || this.ranges.some((r) => start < r.end && end > r.start))
      return false
    this.ranges.push({ start, end })
    this.ranges.sort((a, b) => a.start - b.start)
    return true
  }

  content(stream: number): number {
    let seconds = stream
    for (const { start, end } of this.ranges) {
      if (stream <= start) break
      seconds -= Math.min(stream, end) - start
    }
    return Math.max(0, seconds)
  }

  stream(content: number): number {
    let seconds = content
    for (const { start, end } of this.ranges) {
      if (seconds < start) break
      seconds += end - start
    }
    return seconds
  }

  /** A peer can stop the room just before our own break. Do not let small
   * entry-time differences rewind an entire pod. Explicit seeks bypass this. */
  resume(target: number, stream: number): number {
    const edge = this.ranges.find((r) => stream >= r.end && stream < r.end + 1)
    if (!edge) return target
    const boundary = this.content(edge.start)
    return target < boundary && boundary - target <= 0.5 ? boundary : target
  }
}
