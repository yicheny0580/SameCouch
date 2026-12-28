import { canonicalMediaId } from '@samecouch/protocol'
import type { Candidate } from '../types'
import { siteAd } from './site'
import { StitchedStream } from './stitched'

export interface Entry {
  id: string
  video: HTMLVideoElement
  mediaId: string
  /** Last non-ad duration on the selected cut. Zero means unknown. */
  baseline: number
  stitched?: StitchedStream
}

function newEntry(video: HTMLVideoElement, mediaId: string): Entry {
  return { id: crypto.getRandomValues(new Uint32Array(3)).join('-'), video, mediaId, baseline: 0 }
}

export function duration(video: HTMLVideoElement): number {
  return Number.isFinite(video.duration) ? video.duration : 0
}

function candidate(entry: Entry): Candidate {
  const { video } = entry
  const { width, height } = video.getBoundingClientRect()
  const style = getComputedStyle(video)
  const visible =
    width >= 80 && height >= 45 && style.visibility !== 'hidden' && Number(style.opacity) !== 0
  const seconds = duration(video)
  const ad =
    entry.stitched?.active ||
    siteAd(video) ||
    (entry.baseline > 180 && seconds > 0 && seconds <= 120)
  const timeline = entry.stitched?.timeline
  const area = visible ? Math.min(50, Math.sqrt(width * height) / 20) : -100
  const score =
    area +
    (seconds > 120 ? 20 : 0) +
    (video.paused ? 0 : 15) +
    (video.readyState >= 2 ? 10 : 0) +
    (video.matches('.html5-main-video,.bpx-player-video-wrap video') ? 20 : 0) -
    (ad ? 200 : 0)
  return {
    videoId: entry.id,
    mediaId: entry.mediaId,
    score: Math.round(score),
    usable: video.readyState >= HTMLMediaElement.HAVE_METADATA && !video.error && !ad,
    duration: timeline?.content(seconds) ?? seconds,
    time: timeline?.content(video.currentTime) ?? video.currentTime,
    rate: video.playbackRate,
    paused: video.paused,
    title: [
      location.hostname,
      width && height ? Math.round(width) + ' × ' + Math.round(height) : 'Hidden',
    ].join(' · '),
  }
}

/** Track added subtrees. No per-tick document-wide selector or polling of other frames. */
export class Catalogue {
  private readonly entries = new Map<HTMLVideoElement, Entry>()
  private readonly roots = new Map<Document | ShadowRoot, () => void>()
  private lastUrl = location.href
  private mediaId = canonicalMediaId(location.href)
  private pending = 0
  private rescan = 0

  constructor(
    private readonly publish: (videos: Candidate[]) => void,
    private readonly frameLoaded: () => void,
    private readonly retire: (entry: Entry, switched: boolean) => void,
    private readonly quarantined: (entry: Entry) => boolean,
    private readonly adBoundary?: (entry: Entry) => void,
  ) {}

  find(id: string): Entry | undefined {
    for (const entry of this.entries.values()) {
      if (entry.id === id && entry.video.isConnected) return entry
    }
    return undefined
  }

  private readonly changed = (): void => {
    if (!this.pending) this.pending = window.setTimeout(() => this.refresh(), 80)
  }

  private readonly load = (event: Event): void => {
    if (!(event.target instanceof HTMLIFrameElement)) return
    clearTimeout(this.rescan)
    this.rescan = window.setTimeout(this.frameLoaded, 180)
  }

  private watch(root: Document | ShadowRoot): void {
    if (this.roots.has(root)) return
    const listeners = new AbortController()
    const observer = new MutationObserver((changes) => {
      let removed = false
      for (const change of changes) {
        for (const node of change.addedNodes) {
          if (node instanceof HTMLElement) this.discover(node)
        }
        if (!removed && Array.from(change.removedNodes).some((node) => node instanceof Element))
          removed = true
      }
      if (removed) {
        this.prune()
        for (const video of this.entries.keys()) {
          if (!video.isConnected) this.changed()
        }
      }
    })
    observer.observe(root, { childList: true, subtree: true })
    this.roots.set(root, () => {
      observer.disconnect()
      listeners.abort()
    })
    const options = { capture: true, signal: listeners.signal }
    root.addEventListener('load', this.load, options)
    for (const event of [
      'loadedmetadata',
      'loadeddata',
      'durationchange',
      'emptied',
      'playing',
      'pause',
      'seeked',
      'error',
    ]) {
      root.addEventListener(
        event,
        (event) => {
          if (event.target instanceof HTMLVideoElement) this.changed()
        },
        options,
      )
    }
  }

  private prune(): void {
    for (const [root, dispose] of this.roots) {
      if (!root.isConnected) {
        dispose()
        this.roots.delete(root)
      }
    }
  }

  private inspect(element: Element): void {
    if (!(element instanceof HTMLElement)) return
    if (element instanceof HTMLVideoElement) {
      if (!this.entries.has(element)) {
        this.entries.set(element, newEntry(element, this.mediaId))
        this.changed()
      }
      return
    }
    const shadow = element.shadowRoot ?? chrome.dom?.openOrClosedShadowRoot(element)
    if (shadow) {
      this.watch(shadow)
      this.discover(shadow)
    }
  }

  private discover(tree: Document | ShadowRoot | HTMLElement): void {
    if (tree instanceof HTMLElement) this.inspect(tree)
    for (const element of tree.querySelectorAll('*')) this.inspect(element)
  }

  /** Explicit discovery also catches a shadow root attached to an existing host. */
  scan(): void {
    this.watch(document)
    this.discover(document)
    this.refresh()
  }

  navigation(): void {
    if (location.href === this.lastUrl) return
    this.lastUrl = location.href
    const next = canonicalMediaId(this.lastUrl)
    if (next === this.mediaId) return
    this.mediaId = next
    this.refresh()
  }

  private refresh(): void {
    this.lastUrl = location.href
    this.mediaId = canonicalMediaId(this.lastUrl)
    clearTimeout(this.pending)
    this.pending = 0
    this.prune()
    const videos: Candidate[] = []
    for (const [video, previous] of this.entries) {
      if (!video.isConnected) {
        previous.stitched?.close()
        this.retire(previous, false)
        this.entries.delete(video)
        continue
      }
      const seconds = duration(video)
      const switched = previous.mediaId !== this.mediaId
      const ad =
        !switched &&
        (siteAd(video) ||
          this.quarantined(previous) ||
          (previous.baseline > 180 && seconds > 0 && seconds <= 120))
      const changedCut =
        !ad && previous.baseline > 0 && seconds > 0 && Math.abs(previous.baseline - seconds) > 2
      let entry = previous
      if (switched || changedCut) {
        previous.stitched?.close()
        this.retire(previous, switched)
        entry = newEntry(video, this.mediaId)
        this.entries.set(video, entry)
      }
      if (!entry.stitched?.current) {
        entry.stitched?.close()
        entry.stitched = StitchedStream.observe(video, () => {
          this.changed()
          this.adBoundary?.(entry)
        })
      }
      // Wait for a mid-break discovery to yield a movie. Keep a previously
      // selected player present so a continuous stream never loses its owner.
      if (entry.stitched?.active && !this.quarantined(entry)) continue
      if (seconds && !ad && !siteAd(video)) entry.baseline = seconds
      videos.push(candidate(entry))
    }
    // Keep manual choices in discovery order, even when one of them starts playing.
    this.publish(videos)
  }

  close(): void {
    clearTimeout(this.pending)
    clearTimeout(this.rescan)
    for (const dispose of this.roots.values()) dispose()
    this.roots.clear()
    for (const entry of this.entries.values()) entry.stitched?.close()
    this.entries.clear()
  }
}
