import { InsertTimeline } from '@samecouch/sync-core'

// An ID3 track alone can remain active throughout the movie. Only accept
// this specific vendor UI in the same player, covering the selected video.
// Never read iframe contents, ad identifiers or raw cue payloads.
const daiFrame = 'iframe[src^="https://imasdk.googleapis.com/js/core/dai_iframe"]'

function covers(video: HTMLVideoElement, frame: HTMLIFrameElement): boolean {
  if (!frame.isConnected || !video.isConnected) return false
  if (
    frame.checkVisibility &&
    !frame.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  )
    return false
  const a = video.getBoundingClientRect()
  const b = frame.getBoundingClientRect()
  if (!a.width || !a.height || !b.width || !b.height) return false
  const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  return width * height >= a.width * a.height * 0.75
}

interface BreakStart {
  time: number
  duration: number
  last: number
  at: number
  rate: number
}

/** The media element advances normally through an inserted break. Keep one
 * ephemeral map for that exact stream, never for an entire hostname or URL. */
export class StitchedStream {
  readonly timeline = new InsertTimeline()
  private readonly events = new AbortController()
  private readonly observer = new MutationObserver(() => this.measure())
  private readonly source: string
  private start?: BreakStart
  private exit?: number
  private visible: boolean

  static observe(video: HTMLVideoElement, changed: () => void): StitchedStream | undefined {
    if (!video.currentSrc || !Number.isFinite(video.duration)) return
    if (
      !Array.from(video.textTracks ?? []).some(
        (t) => t.kind === 'metadata' && t.label.toLowerCase() === 'id3' && t.cues?.length,
      )
    )
      return
    const container = video.parentElement
    if (!container || container === document.body) return
    const frames = container.querySelectorAll<HTMLIFrameElement>(daiFrame)
    if (frames.length !== 1) return
    const layer = frames[0]!
    const src = URL.parse(layer.src)
    if (
      src?.origin !== 'https://imasdk.googleapis.com' ||
      !/^\/js\/core\/dai_iframe[\w.-]+\.html$/.test(src.pathname)
    )
      return
    return new StitchedStream(video, layer, changed)
  }

  private constructor(
    private readonly video: HTMLVideoElement,
    private readonly frame: HTMLIFrameElement,
    private readonly changed: () => void,
  ) {
    this.source = video.currentSrc
    // When arriving mid-ad the start boundary is unknown. Wait for the movie
    // without guessing a length from the remaining seconds.
    this.visible = covers(video, frame)
    for (
      let node: HTMLElement | null = frame;
      node && node !== video.parentElement;
      node = node.parentElement
    ) {
      this.observer.observe(node, {
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden', 'src'],
      })
    }
    const options = { signal: this.events.signal }
    video.addEventListener(
      'seeking',
      () => {
        this.start = undefined
        this.exit = undefined
      },
      options,
    )
    for (const type of ['ratechange', 'timeupdate', 'playing', 'pause'])
      video.addEventListener(type, () => this.measure(), options)
  }

  get current() {
    return (
      this.frame.isConnected &&
      this.video.currentSrc === this.source &&
      this.frame.matches(daiFrame)
    )
  }

  // Measure the window in movie seconds so a room hold does not consume it.
  get afterInsert() {
    if (this.exit === undefined || this.visible) return false
    const elapsed = this.video.currentTime - this.exit
    return elapsed >= 0 && elapsed < 1 && this.current
  }

  get active() {
    return this.current && this.visible
  }

  // The public DAI sample announces an ID3 cue about 0.8 s after its
  // player layer appears. A nearby cue can justify waiting one driver
  // tick for that layer. It never establishes an ad or its length.
  get nearCue(): boolean {
    if (!this.current || this.visible) return false
    const time = this.video.currentTime
    for (const track of this.video.textTracks) {
      if (track.kind !== 'metadata' || track.label.toLowerCase() !== 'id3') continue
      const cues = track.cues
      if (!cues) continue
      for (let i = cues.length - 1; i >= 0; i--) {
        const delta = cues[i]!.startTime - time
        if (delta < -0.15) break
        if (delta <= 1) return true
      }
    }
    return false
  }

  private measure() {
    if (!this.current) {
      this.start = undefined
      this.exit = undefined
      this.changed()
      return
    }
    const { video } = this
    const visible = covers(video, this.frame)
    if (!visible && !this.visible) return
    const { currentTime: time, duration, playbackRate: rate } = video
    const at = performance.now()
    if (!this.visible && !video.seeking) {
      this.exit = undefined
      this.start = { time, duration, last: time, rate, at }
    }
    const start = this.start
    if (start) {
      const delta = time - start.last
      const continuous =
        !video.seeking &&
        Math.abs(duration - start.duration) < 0.25 &&
        delta >= -0.05 &&
        delta <= ((at - start.at) * start.rate) / 1000 + 0.35
      if (!continuous) this.start = undefined
      else if (!visible) {
        if (
          time - start.time >= 0.5 &&
          video.getBoundingClientRect().width > 0 &&
          this.timeline.record(start.time, time)
        )
          this.exit = time
        this.start = undefined
      } else Object.assign(start, { last: time, at, rate })
    }
    if (visible === this.visible) return
    this.visible = visible
    this.changed()
  }

  close() {
    this.observer.disconnect()
    this.events.abort()
  }
}
