import {
  adReason,
  DriftController,
  IntentGuard,
  positionAt,
  type Action,
  type MediaDriver,
} from '@samecouch/sync-core'
import { canonicalMediaId } from '@samecouch/protocol'
import type { DriverSync, Report } from '../types'
import { Autoplay } from './autoplay'
import { duration, type Entry } from './catalogue'
import { pauseLocal, seek, shortOverlay, siteAd, siteBlock } from './site'

const heartbeatMs = 1500
const leaseMs = 12000
const pointerIdleMs = 5000
const inputWindowMs = 160
// Bilibili and YouTube delivered a click's pause event 205–215 ms later.
// This window only recognizes a local pause. It never delays a room update.
const followerClickMs = 350
const toggleWindowMs = 50
const startTimeoutMs = 8000

/** A binding is never reused across room episodes or physical player replacements. */
export class Driver implements MediaDriver<DriverSync> {
  readonly entry: Entry
  private readonly video: HTMLVideoElement
  private readonly listeners = new AbortController()
  private readonly drift = new DriftController(() =>
    document.visibilityState === 'visible' ? this.video.getVideoPlaybackQuality?.() : undefined,
  )
  private syncIssue?: Report['syncIssue']
  private reportedIssue?: Report['syncIssue']
  private readonly intent = new IntentGuard()
  private autoplay: Autoplay
  private awaitingSite = false
  private markerTimer?: number
  private resumeTimer?: number
  private readonly originalPitch: boolean
  private appliedRate: number | undefined
  private originalPreload?: string
  private anchorAt = 0
  private freshUntil = 0
  private active = false
  private unexpectedPause = false
  private ended = false
  private lastReport = -Infinity
  private lastState?: Report['state']
  private lastDetail?: string
  private readonly pending = new Map<Action, number>()
  private start?: { time: number; until: number; native: boolean; check?: number }
  private playbackEventUntil = 0
  private publishTimer = 0
  private pressed?: { id: number; last: number }
  private needsPlayable = false
  private awaiting?: { action: Action; until: number }
  private correctionDue = 0
  private supersedeSeek: 'room' | 'offset' | undefined
  private bufferingSince?: number
  private lastMoved = 0
  private lastTime = 0
  private closed = false

  constructor(
    entry: Entry,
    private goal: DriverSync,
    private readonly send: (report: Report) => void,
  ) {
    this.entry = entry
    this.video = entry.video
    if (goal.offset) this.supersedeSeek = 'offset'
    this.originalPitch = this.video.preservesPitch
    this.autoplay = this.makeAutoplay()
    const options = { capture: true, signal: this.listeners.signal }
    for (const event of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const) {
      window.addEventListener(event, this.pointer, options)
    }
    window.addEventListener('click', this.gesture, options)
    window.addEventListener('keydown', this.gesture, options)
    for (const event of ['play', 'pause', 'seeking', 'ratechange']) {
      this.video.addEventListener(event, this.onMedia, options)
    }
    for (const event of ['canplay', 'seeked']) {
      this.video.addEventListener(event, () => this.tick(), options)
    }
    this.video.addEventListener('playing', this.onPlaying, options)
    this.video.addEventListener('emptied', this.reset, options)
    this.video.addEventListener('ended', this.finish, options)
    this.update(goal)
  }

  get generation(): number {
    return this.goal.generation
  }
  get episode(): number {
    return this.goal.episode
  }

  get expired(): boolean {
    return performance.now() >= this.freshUntil
  }

  private ownsMedia(): boolean {
    return this.video.isConnected && this.entry.mediaId === canonicalMediaId(location.href)
  }

  private valid(): boolean {
    return !this.closed && !this.expired && this.ownsMedia()
  }

  /** The local cut starts later. A paused room freezes the remaining wait. */
  private beforeStart(now: number): boolean {
    const { target, playing, rate } = this.goal
    return target < 0 && (!playing || now - this.anchorAt < (-target * 1000) / rate)
  }

  private makeAutoplay(): Autoplay {
    return new Autoplay(
      this.video,
      () =>
        this.valid() &&
        (this.goal.playing || !!this.start) &&
        this.resumeTimer === undefined &&
        !this.beforeStart(performance.now()) &&
        !this.quarantined() &&
        !this.ended,
      () => this.intent.expect('play', 1, performance.now()),
      () => this.ownsMedia(),
    )
  }

  quarantined(): boolean {
    const { video } = this
    return !!adReason({
      manual: this.goal.manualAd,
      site: !!this.entry.stitched?.active || siteAd(video),
      duration: duration(video),
      baseline: this.entry.baseline,
      pausedWithoutGesture: this.unexpectedPause,
      overlay: this.unexpectedPause && video.paused && shortOverlay(video),
    })
  }

  update(goal: DriverSync): void {
    const holdRev = goal.holdRev ?? 0
    const previousHold = this.goal.holdRev ?? 0
    if (
      goal.at < this.goal.at ||
      goal.anchorRev < this.goal.anchorRev ||
      goal.seekRev < this.goal.seekRev ||
      holdRev < previousHold
    )
      return
    const now = performance.now()
    if (goal.anchorRev !== this.goal.anchorRev || !goal.control) this.cancelStart()
    if (holdRev !== previousHold) this.lastState = undefined
    const adjusted = (goal.offset ?? 0) !== (this.goal.offset ?? 0)
    const match = goal.matchTime && this.syncIssue === 'drifted'
    const changed = goal.seekRev !== this.goal.seekRev || adjusted || match
    // A manually aligned, stitched edition may be longer than the original.
    // A later rescan must not mistake that deliberate change for a new player.
    if (this.goal.manualAd && !goal.manualAd && duration(this.video) > 120) {
      this.entry.baseline = duration(this.video)
    }
    if (
      changed ||
      holdRev !== previousHold ||
      goal.manualAd !== this.goal.manualAd ||
      now >= this.freshUntil
    ) {
      this.reset()
      this.ended = false
    }
    if (changed) {
      this.supersedeSeek = adjusted ? 'offset' : 'room'
      this.bufferingSince = undefined
    }
    const toggled = goal.playing !== this.goal.playing
    const echo = toggled && this.toggleInFlight(now)?.action === (goal.playing ? 'play' : 'pause')
    if (toggled && !echo) this.playbackEventUntil = 0
    if (changed || goal.rate !== this.goal.rate || toggled) {
      this.awaiting = undefined
      this.correctionDue = 0
      // A second click may have stopped the movie before the first Play
      // was ordered. Keep that frame on the newly acknowledged clock.
      const reverse = goal.playing ? 'pause' : 'play'
      if (echo && this.pending.size === 1 && this.pending.has(reverse)) {
        this.pending.set(reverse, goal.anchorRev)
        this.schedulePublish()
      }
    }
    // If a friend's stream enters the break a few frames earlier, an
    // immediate pause can strand this player just before its own marker.
    // Never defer a user pause, seek, unrelated stall or ordinary player.
    if (!goal.adWait || goal.playing || changed || goal.manualAd) this.cancelMarkerWait()
    else if (
      this.goal.playing &&
      this.active &&
      !this.video.paused &&
      !this.video.seeking &&
      this.video.readyState >= 3 &&
      document.visibilityState === 'visible' &&
      this.entry.stitched?.nearCue
    ) {
      this.markerTimer = window.setTimeout(
        () => {
          this.markerTimer = undefined
          this.tick()
        },
        250 / Math.max(1, this.video.playbackRate),
      )
    }
    if (this.goal.control !== goal.control) this.cancelGesture()
    this.goal = goal
    this.anchorAt = now - Math.max(0, Date.now() - goal.at)
    this.freshUntil = now + leaseMs
    if (goal.startHere && goal.control && !goal.playing && !this.start && !this.ended)
      this.start = { time: this.video.currentTime, until: now + startTimeoutMs, native: false }
    this.tick()
  }

  private cancelMarkerWait() {
    clearTimeout(this.markerTimer)
    this.markerTimer = undefined
  }

  private cancelResume() {
    clearTimeout(this.resumeTimer)
    this.resumeTimer = undefined
  }

  private readonly reset = (): void => {
    this.cancelStart()
    this.cancelMarkerWait()
    this.cancelResume()
    this.active = false
    // An edited local offset may arrive during quarantine or before metadata.
    // Consume it once the player can actually apply the adjustment.
    if (this.supersedeSeek === 'room') this.supersedeSeek = undefined
    this.needsPlayable = false
    this.cancelGesture()
    this.drift.reset()
    this.syncIssue = undefined
    this.lastMoved = performance.now()
    this.awaiting = undefined
    this.correctionDue = 0
  }

  private cancelStart(): void {
    if (!this.start) return
    clearTimeout(this.start.check)
    this.start = undefined
    if (this.autoplay.blocked || this.autoplay.busy) {
      this.autoplay.close()
      this.autoplay = this.makeAutoplay()
    }
  }

  // play() can resolve even when a site immediately pauses again. Keep the
  // room paused until this exact player advances. Reuse the usual muted retry
  // and in-page gesture when the browser requires one.
  private startLocally(now: number): void {
    const { start, video } = this
    if (!start) return
    if (this.autoplay.blocked && video.paused) {
      start.until = now + startTimeoutMs
      this.report('blocked', 'Click to play on the video')
      return
    }
    if (video.seeking || video.paused || video.readyState < 3) {
      // The first seek to the shared position is not proof of playback.
      start.time = video.currentTime
      if (video.paused && !video.seeking && !start.native) void this.autoplay.play()
    }
    if (start.check === undefined && !video.paused && !video.seeking && video.readyState >= 3) {
      start.time = video.currentTime
      start.check = window.setTimeout(() => this.tick(), toggleWindowMs)
    } else if (
      !video.paused &&
      !video.seeking &&
      !this.autoplay.busy &&
      video.readyState >= 3 &&
      video.currentTime > start.time
    ) {
      this.cancelStart()
      this.active = true
      this.awaiting = { action: 'play', until: now + 900 }
      this.report('ready', undefined, { action: 'play', anchorRev: this.goal.anchorRev })
      return
    }
    this.report('buffering')
  }

  private readonly finish = (): void => {
    if (!this.valid() || this.quarantined() || !this.video.ended) return
    this.ended = true
    this.reset()
    this.report('ended')
  }

  private readonly gesture = (event: Event): boolean => {
    if (
      !event.isTrusted ||
      (!this.active && (!this.goal.control || this.goal.playing || this.awaitingSite)) ||
      (!this.goal.control && event.type === 'pointerdown') ||
      !this.valid() ||
      this.quarantined()
    )
      return false
    const target = event.composedPath()[0]
    if (
      target instanceof Element &&
      target.closest(
        '[data-samecouch-prompt],textarea,input:not([type=range]),[contenteditable=true]',
      )
    )
      return false
    if (target instanceof HTMLVideoElement && target !== this.video) return false
    if (!this.active && target !== this.video) {
      // A fresh player can already have its own Play button, even before
      // metadata or an initial seek. Ignore unrelated activity on the page.
      const container = this.video.parentElement?.parentElement
      const control =
        target instanceof Element &&
        target.closest('button,[role=button]') &&
        container &&
        container !== document.body &&
        container !== document.documentElement &&
        container.contains(target)
      const rect = this.video.getBoundingClientRect()
      const overVideo =
        event instanceof MouseEvent &&
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      if (!control && !overVideo) return false
    }
    const now = performance.now()
    const playing = !this.video.paused
    if (!this.goal.control) {
      // A local click or key can stop a follower. Never arm a room action.
      if (playing && this.goal.playing)
        this.playbackEventUntil = now + (event.type === 'click' ? followerClickMs : inputWindowMs)
      return false
    }
    this.intent.gesture(now)
    const expected = this.toggleInFlight(now)?.action
    if (playing === this.goal.playing || expected === (playing ? 'play' : 'pause'))
      this.playbackEventUntil = now + inputWindowMs
    return true
  }

  private readonly pointer = (event: PointerEvent): void => {
    if (!event.isTrusted) return
    if (event.type === 'pointerdown') {
      if (event.button !== 0 || !event.isPrimary) return
      if (this.pressed) this.cancelGesture()
      if (this.gesture(event)) this.pressed = { id: event.pointerId, last: performance.now() }
      return
    }
    if (!this.pressed || this.pressed.id !== event.pointerId) return
    if (event.type === 'pointermove' && event.buttons & 1) {
      this.pressed.last = performance.now()
      this.intent.gesture(this.pressed.last)
      return
    }
    if (event.type !== 'pointerup' || !this.gesture(event)) {
      this.cancelGesture()
      return
    }
    this.pressed = undefined
    if (this.pending.size) this.schedulePublish()
  }

  private cancelGesture(): void {
    this.pressed = undefined
    this.playbackEventUntil = 0
    this.intent.clear()
    this.cancelPublish()
  }

  private cancelPublish(): void {
    clearTimeout(this.publishTimer)
    this.pending.clear()
    this.publishTimer = 0
  }

  private readonly onPlaying = (event: Event): void => {
    // The website's own Play button can satisfy a blocked autoplay too. A
    // successful start does not dismiss a separate request to unmute.
    if (
      event.isTrusted &&
      this.autoplay.blocked &&
      !this.video.paused &&
      !this.video.seeking &&
      this.valid() &&
      !this.quarantined()
    )
      this.autoplay.dismissPrompt()
    this.tick()
  }

  private readonly onMedia = (event: Event): void => {
    const { video } = this
    const now = performance.now()
    if (!event.isTrusted || !this.valid()) return
    const localPause = event.type === 'pause' && now < this.playbackEventUntil
    if (event.type === 'play' || event.type === 'pause') this.playbackEventUntil = 0
    if (event.type === 'pause')
      this.unexpectedPause = this.goal.playing && !this.beforeStart(now) && !this.intent.recent(now)
    if (event.type === 'play') this.unexpectedPause = false
    if (video.ended) return
    if (this.start?.native && event.type === 'pause' && video.paused) this.cancelStart()
    if (!this.active) {
      if (
        event.type === 'play' &&
        !video.paused &&
        this.goal.control &&
        !this.goal.playing &&
        !this.start &&
        !this.awaitingSite &&
        !this.quarantined() &&
        this.intent.accept('play', 1, now)
      ) {
        // Keep a real click through the initial seek. Never turn a site's
        // automatic start, or a click on its own, into a room instruction.
        this.start = { time: video.currentTime, until: now + startTimeoutMs, native: true }
        this.tick()
      }
      return
    }
    if (!this.goal.control) {
      // Resume through the normal ad, stall and autoplay checks without
      // waiting for the next 250 ms tick. The gesture was consumed above.
      if (
        localPause &&
        this.goal.playing &&
        video.paused &&
        video.readyState >= 3 &&
        !video.seeking
      )
        this.tick()
      return
    }
    if (this.quarantined()) return
    const action = ({ play: 'play', pause: 'pause', seeking: 'seek', ratechange: 'rate' } as const)[
      event.type as 'play' | 'pause' | 'seeking' | 'ratechange'
    ]
    const value =
      action === 'seek'
        ? video.currentTime
        : action === 'rate'
          ? video.playbackRate
          : action === 'play'
            ? 1
            : 0
    if (!this.intent.accept(action, value, now)) return
    // A room command can arrive between the gesture and publication.
    this.pending.set(action, this.goal.anchorRev)
    this.schedulePublish()
  }

  private toggleInFlight(now: number) {
    const sent = this.awaiting
    if (sent && now < sent.until && (sent.action === 'play' || sent.action === 'pause')) return sent
  }

  private schedulePublish(): void {
    clearTimeout(this.publishTimer)
    this.publishTimer = 0
    // Keep the native slider in charge until release. Some players pause on
    // pointerdown and only emit seeking during movement, before pointerup.
    if (this.pressed && (this.pending.has('seek') || this.pending.has('pause'))) return
    // A single play or pause is already visible locally. Keep the longer
    // settling window for scrubbing, speed changes and combined actions.
    const toggle =
      !this.pressed &&
      this.pending.size === 1 &&
      (this.pending.has('play') || this.pending.has('pause'))
    // Until the first command returns, the opposite one looks redundant
    // against the old clock. A new goal reschedules it, or the wait expires.
    const now = performance.now()
    const sent = this.toggleInFlight(now)
    const wait =
      sent && this.pending.has(sent.action === 'play' ? 'pause' : 'play') ? sent.until - now : 0
    const delay = toggle ? Math.max(toggleWindowMs, wait) : inputWindowMs
    const { video } = this
    this.publishTimer = window.setTimeout(() => {
      const actions = [...this.pending]
      this.cancelPublish()
      if (!this.valid() || !this.goal.control || this.quarantined() || video.ended) return
      for (const [kind, anchorRev] of actions) {
        if (kind === 'play' && (video.paused || this.goal.playing)) continue
        if (kind === 'pause' && (!video.paused || !this.goal.playing)) continue
        this.awaiting = { action: kind, until: performance.now() + 900 }
        this.report('ready', undefined, { action: kind, anchorRev })
      }
    }, delay)
  }

  private report(
    state: Report['state'],
    detail?: string,
    command?: { action: Action; anchorRev: number },
  ): void {
    const now = performance.now()
    if (state === 'buffering') {
      this.bufferingSince ??= now
      if (now - this.bufferingSince >= 15_000)
        detail ??= 'Still loading. Check the video or choose another tab.'
    } else this.bufferingSince = undefined
    const syncIssue =
      state === 'ready' && (!command || command.action === 'pause') ? this.syncIssue : undefined
    if (state !== 'ready') this.drift.interrupt()
    if (
      !command &&
      state === this.lastState &&
      syncIssue === this.reportedIssue &&
      detail === this.lastDetail &&
      now - this.lastReport < heartbeatMs
    )
      return
    this.lastReport = now
    this.lastState = state
    this.reportedIssue = syncIssue
    this.lastDetail = detail
    this.send({
      videoId: this.entry.id,
      generation: this.generation,
      episode: this.episode,
      holdRev: this.goal.holdRev,
      state,
      time: this.entry.stitched?.current
        ? this.entry.stitched.timeline.content(this.video.currentTime)
        : this.video.currentTime,
      rate: command?.action === 'rate' ? this.video.playbackRate : this.goal.rate,
      detail,
      syncIssue,
      ...command,
    })
  }

  private setRate(rate: number): void {
    if (Math.abs(this.video.playbackRate - rate) < 0.001) return
    this.intent.expect('rate', rate, performance.now())
    try {
      this.video.preservesPitch = true
      this.video.playbackRate = rate
      this.appliedRate = rate
    } catch {
      // The controller tracks ignored or rejected rate changes on the next sample.
    }
  }

  private restorePreload(): void {
    if (this.originalPreload === undefined) return
    if (this.video.getAttribute('preload') === 'auto')
      this.video.setAttribute('preload', this.originalPreload)
    this.originalPreload = undefined
  }

  // Staged episodes can be waiting for their first frame before the room
  // permits play(). Ask a lazy native player for data without restarting it.
  private prepareFrame(): void {
    const { video } = this
    if (
      this.originalPreload !== undefined ||
      !video.paused ||
      video.networkState !== HTMLMediaElement.NETWORK_IDLE
    )
      return
    const preload = video.getAttribute('preload')
    if (!preload || !/^(none|metadata)$/i.test(preload)) return
    this.originalPreload = preload
    video.preload = 'auto'
  }

  private restoreSettings(): void {
    this.restorePreload()
    if (
      this.appliedRate !== undefined &&
      Math.abs(this.video.playbackRate - this.appliedRate) < 0.001
    ) {
      this.setRate(this.goal.rate)
      this.video.preservesPitch = this.originalPitch
    }
    this.appliedRate = undefined
  }

  tick(): void {
    this.cancelResume()
    if (!this.valid()) {
      this.reset()
      if (this.ownsMedia()) this.restoreSettings()
      if (!this.expired) this.report('missing')
      return
    }
    const { video, goal } = this
    const now = performance.now()
    const block = siteBlock(video)
    if (block) {
      this.cancelStart()
      if (!this.awaitingSite) {
        this.awaitingSite = true
        this.active = false
        this.cancelGesture()
        this.autoplay.close()
      }
      this.report('blocked', block)
      return
    }
    if (this.awaitingSite) {
      this.awaitingSite = false
      this.lastMoved = now
      this.autoplay = this.makeAutoplay()
    }
    this.autoplay.layout()
    if (this.quarantined()) {
      this.reset()
      this.restoreSettings()
      this.report('in_ad')
      return
    }
    if (this.ended) {
      this.report('ended')
      return
    }
    if (this.markerTimer !== undefined) {
      if (!video.paused && !video.seeking && video.readyState >= 3 && this.entry.stitched?.current)
        return
      this.cancelMarkerWait()
    }
    if (this.pressed && now - this.pressed.last >= pointerIdleMs) this.cancelGesture()
    if (this.pending.size || (this.awaiting && now < this.awaiting.until)) {
      if (this.pressed && this.pending.size) this.report('ready', this.lastDetail)
      return
    }
    const waiting = this.beforeStart(now)
    const playing = goal.playing && !waiting
    if (playing || video.error || video.readyState >= 2) this.restorePreload()
    else this.prepareFrame()
    if (video.error) {
      this.cancelStart()
      this.active = false
      this.report('blocked', 'Check the selected video')
      return
    }
    if (this.start && (waiting || (now >= this.start.until && !this.autoplay.blocked))) {
      this.cancelStart()
    }
    // A native click changes paused immediately. A sync pass can run before
    // the queued media event. Give that event time to arrive without treating
    // the click alone as a command or delaying a new room goal.
    if (goal.control && !waiting && video.paused === playing && now < this.playbackEventUntil)
      return
    if (!playing && !this.start && !video.paused && (waiting || video.readyState >= 1)) {
      this.intent.expect('pause', 0, now)
      pauseLocal(video)
    }
    if (video.readyState < 1) {
      if (playing && video.preload === 'none' && video.networkState === 1) void this.autoplay.play()
      this.active = false
      this.report(waiting ? 'ready' : 'buffering')
      return
    }
    const projected = positionAt({ ...goal, at: this.anchorAt }, now)
    // Compare in content seconds. Converting a projection just before a break
    // to stream time here could rewind the viewer by a whole ad on exit.
    const timeline = this.entry.stitched?.current ? this.entry.stitched.timeline : undefined
    const target =
      timeline && !this.supersedeSeek ? timeline.resume(projected, video.currentTime) : projected
    // A late ad marker can leave this paused player at a later first movie
    // frame than the room. Start when the projection reaches that frame.
    // Recheck every new goal so a pause, seek or detach wins over the timer.
    if (playing && target > projected && video.paused && !video.seeking && video.readyState >= 3) {
      const ms = Math.ceil(((target - projected) * 1000) / goal.rate)
      this.resumeTimer = window.setTimeout(() => this.tick(), ms)
      this.report('ready')
      return
    }
    const content = timeline?.content(video.currentTime) ?? video.currentTime
    const length = duration(video)
    const contentLength = timeline?.content(length) ?? length
    const pastEnd = length > 0 && target >= contentLength
    if (pastEnd && (video.ended || video.currentTime >= length)) {
      this.ended = true
      this.report('ended')
      return
    }
    // A decoder may round a seek to duration back to the last keyframe. Let
    // the final seconds play through and let the site observe its own ended
    // event. Repeated room holds must not turn this into an alignment failure.
    const finalFrames = pastEnd && length - video.currentTime <= 2.5 && !this.supersedeSeek
    // A stalled media pipeline cannot catch up by issuing more seeks.
    // If the room pauses while we buffer, require playable data before releasing the hold.
    if (waiting || video.readyState >= 3) this.needsPlayable = false
    if (playing && !video.paused && video.readyState < 3) this.needsPlayable = true
    // A new explicit room command can go back to buffered media even while a
    // previous request is stuck. Repeated projections cannot reissue that jump.
    if (
      this.supersedeSeek ||
      (!video.seeking && now >= this.correctionDue && (!this.needsPlayable || !this.active))
    ) {
      // A local edit can be smaller than the drift threshold. A room seek may
      // be the echo of this very player's native scrub a few frames earlier.
      const fineAdjustment = this.supersedeSeek === 'offset'
      this.supersedeSeek = undefined
      const correction = this.drift.correct({
        fineAdjustment,
        target: finalFrames ? content : contentLength ? Math.min(target, contentLength) : target,
        time: content,
        nowMs: now,
        rate: goal.rate,
        actualRate: video.playbackRate,
        playing,
        running: !video.paused && !video.seeking && video.readyState >= 3,
        seekRev: goal.seekRev,
        precise: goal.precise,
        afterInsert: this.entry.stitched?.afterInsert,
      })
      this.syncIssue = correction.syncIssue
      this.setRate(correction.rate)
      if (correction.needsAlignment && !waiting) {
        this.active = false
        this.report('blocked', 'Select Align from here or choose another player.')
        return
      }
      if (correction.seekTo !== undefined) {
        const streamTime = timeline?.stream(correction.seekTo) ?? correction.seekTo
        this.intent.expect('seek', streamTime, now)
        this.correctionDue = now + 300
        try {
          seek(video, streamTime)
        } catch {
          if (!waiting) {
            this.report('buffering')
            return
          }
        }
      }
    }
    if (this.start) {
      this.startLocally(now)
      return
    }
    if (playing && video.paused && !video.seeking && (!pastEnd || finalFrames))
      void this.autoplay.play()
    if (this.autoplay.blocked && !waiting) {
      this.report('blocked', 'Click to play on the video')
      return
    }
    if (this.lastTime !== video.currentTime || !playing) {
      this.lastTime = video.currentTime
      this.lastMoved = now
    }
    if (
      !waiting &&
      (video.seeking ||
        this.needsPlayable ||
        this.autoplay.busy ||
        video.readyState < (playing ? 3 : 2) ||
        (playing && (video.paused || now - this.lastMoved > 1200)))
    ) {
      this.report('buffering')
      return
    }
    this.active = !video.seeking && video.readyState >= 2
    this.report(
      'ready',
      this.autoplay.muted && !this.syncIssue ? 'Click to unmute on the video' : undefined,
    )
  }

  close(pause: boolean, restore = true): void {
    if (this.closed) return
    this.closed = true
    this.cancelStart()
    this.listeners.abort()
    this.cancelMarkerWait()
    this.cancelResume()
    this.cancelPublish()
    if (restore && this.ownsMedia()) {
      if (pause && !this.quarantined()) pauseLocal(this.video)
      this.restoreSettings()
    }
    this.autoplay.close(restore)
  }
}
