import { canonicalMediaId } from '@samecouch/protocol'
import { type FrameAddress, type Player, type Selected, type TabInfo, keyFor } from '../shared'
import type { Candidate, DriverMessage } from '../types'
import { playerFor, successor } from './media'

type Mode = 'attach' | 'recover' | 'pick'
type Frame = { source: FrameAddress; players: Player[] }
const recoveryMs = 10 * 60_000
const scanLimitMs = 60_000

export interface SelectionEffects {
  inject: (tabId: number) => void
  driver: (source: FrameAddress, message: DriverMessage) => void
  changed: () => void
  attached: (p: Selected, changedCut: boolean) => void
  lost: () => void
  next: (p: Selected, recognized: boolean) => void
  withdraw?: (p: Selected) => void
  notice: (text?: string) => void
}

/** Membership belongs to the session. This class owns only discovery and local player handoff. */
export class Selection {
  current?: Selected
  previous?: Player
  pending?: Selected
  scanTab?: number
  hosts: string[] = []
  searching = false
  private mode: Mode = 'recover'
  private generation = Date.now()
  private expectedPage?: string
  private readonly seen = new Map<number, Frame>()
  private readonly retired = new Map<string, FrameAddress>()
  private chooseTimer?: ReturnType<typeof setTimeout>
  private timeout?: ReturnType<typeof setTimeout>
  private deadline?: ReturnType<typeof setTimeout>
  private lastLost = 0

  constructor(private readonly effects: SelectionEffects) {}

  get candidates() {
    return Array.from(this.seen.values())
      .flatMap((frame) => frame.players)
      .sort((a, b) => b.score - a.score)
  }
  get watchedTab() {
    return this.current?.tabId ?? this.previous?.tabId
  }
  get recoverySince() {
    return this.previous && !this.current ? this.lastLost : undefined
  }
  /** Recovery can span multiple offscreen lifetimes. A closed tab has no live scan. */
  get checkpoint(): Selected | undefined {
    if (this.current) return this.current
    const prior = this.previous
    if (!prior || this.pending || this.mode !== 'recover' || this.scanTab !== prior.tabId) return
    if ('generation' in prior && typeof prior.generation === 'number')
      return { ...prior, generation: prior.generation }
  }

  scan(tabId: number, mode: Mode, expectedPage?: string) {
    if (tabId < 0) return
    this.stopScan()
    this.withdraw()
    this.scanTab = tabId
    this.mode = mode
    this.expectedPage =
      expectedPage ??
      (mode === 'recover' && this.previous ? canonicalMediaId(this.previous.page) : undefined)
    this.searching = true
    this.limitScan()
    this.effects.notice()
    this.timeout = setTimeout(() => {
      this.searching = false
      this.effects.notice('No player yet. Start the video or allow its frame, then try again.')
      this.effects.changed()
    }, 2500)
    this.effects.inject(tabId)
    this.effects.changed()
  }

  /** Abandon the destination, keeping the current player's generation and controls. */
  cancelScan() {
    if (this.scanTab === undefined || this.pending || (this.mode === 'recover' && this.current))
      return
    this.endSearch()
    this.effects.notice()
    this.effects.changed()
  }

  private endSearch() {
    const inspected = this.scanTab
    this.stopScan()
    const current = this.current
    if (!current) return
    this.scanTab = current.tabId
    this.mode = 'recover'
    this.expectedPage = canonicalMediaId(current.page)
    // The selected tab may have replaced an iframe while a different tab was inspected.
    if (inspected !== current.tabId) this.effects.inject(current.tabId)
  }

  // The 2.5s hint is deliberately shorter than this absolute limit. A slow frame
  // can still appear without user input, but passive updates cannot renew a search.
  private limitScan() {
    if (this.scanTab === undefined || this.deadline !== undefined) return
    this.deadline = setTimeout(() => {
      this.endSearch()
      this.effects.notice('Video search expired. Try again when the player is ready.')
      this.effects.changed()
    }, scanLimitMs)
  }

  /** Only fresh Chrome injection results can reauthorize a retired document after history restoration. */
  permissions(tabId: number, hosts: string[], error?: string, documents?: string[]) {
    if (this.scanTab !== tabId) return
    this.hosts = hosts
    if (error) {
      this.endSearch()
      this.hosts = hosts
      this.effects.notice(error)
    } else if (documents) {
      const live = new Set(documents)
      if (this.current?.tabId === tabId && !live.has(this.current.documentId))
        this.retire(this.current)
      for (const { source } of this.seen.values()) {
        if (!live.has(source.documentId)) this.retire(source)
      }
      for (const id of live) {
        const restored = this.retired.get(id)
        if (restored?.tabId === tabId) {
          this.retired.delete(id)
          this.effects.driver(restored, { to: 'driver', type: 'scan' })
        }
      }
      // The replacement can report before executeScript returns its live-document
      // list. Reconsider that report once the old frame has been retired.
      this.scheduleChoice()
    }
    this.effects.changed()
  }

  page(
    tabId: number,
    event: 'closed' | 'discarded' | 'reloading' | 'visible' | 'scan',
    page?: string,
  ) {
    if (event === 'scan') {
      if (this.scanTab === tabId || this.current?.tabId === tabId) this.effects.inject(tabId)
      return
    }
    if (event !== 'visible') {
      if (this.current?.tabId === tabId) this.retire(this.current)
      if (this.pending?.tabId === tabId) this.retire(this.pending)
      if (this.scanTab === tabId) {
        for (const { source } of this.seen.values()) this.retire(source)
        this.endSearch()
        this.effects.changed()
      }
      return
    }
    if (!page) return
    const id = canonicalMediaId(page)
    const last = this.current ?? this.previous
    // While inspecting a new tab, an unrelated navigation cannot inherit the scan.
    if (this.scanTab === tabId && this.expectedPage && id !== this.expectedPage) {
      if (this.current && this.current.tabId !== tabId) this.endSearch()
      else this.stopScan()
      this.withdraw()
      this.effects.changed()
    }
    // A tab's late "complete" event must not turn an explicit picker into automatic recovery.
    if (this.scanTab === tabId && this.mode !== 'recover') {
      this.expectedPage ??= id
      return
    }
    if (!last || (this.current && this.current.tabId !== tabId)) return
    const oldPage = canonicalMediaId(last.page)
    const sameDocument = id === oldPage
    const sameTab = tabId === last.tabId
    if (!this.current && Date.now() - this.lastLost > recoveryMs) return
    if (!sameTab && (!sameDocument || this.pending)) return
    if (!sameDocument && !successor(oldPage, id)) {
      if (sameTab && this.current) this.lose()
      return
    }
    if (this.current && sameDocument) return
    if (this.pending && id === canonicalMediaId(this.pending.page)) return
    if (this.current) this.lose()
    this.scan(tabId, 'recover', id)
  }

  found(source: FrameAddress, tab: TabInfo, videos: Candidate[]) {
    const { tabId, frameId, documentId } = source
    if (tabId !== tab.tabId || this.retired.has(documentId)) return
    if (tabId !== this.scanTab && tabId !== this.current?.tabId) return
    const page = canonicalMediaId(tab.page)
    if (!page) return
    if (tabId === this.scanTab) {
      if (this.expectedPage && page !== this.expectedPage) return
      this.expectedPage = page
      const prior = this.seen.get(frameId)?.source
      if (prior && prior.documentId !== documentId) this.retire(prior)
    }
    const players = videos.flatMap((video) => playerFor(source, tab, video) ?? [])
    if (this.current?.documentId === documentId) {
      const same = players.find(
        (p) => p.videoId === this.current?.videoId && p.mediaId === this.current.mediaId,
      )
      if (!same) this.lose()
      else if (same.score >= 0) {
        if (same.duration) this.current.duration = same.duration
        this.current.title = same.title
        this.current.usable = same.usable
      }
    }
    if (this.scanTab !== tabId) return
    this.seen.set(frameId, { source, players })
    if (
      this.pending?.documentId === documentId &&
      !players.some((p) => p.videoId === this.pending?.videoId)
    ) {
      this.withdraw()
    }
    this.scheduleChoice()
    this.effects.changed()
  }

  private scheduleChoice() {
    if (this.candidates.some((p) => this.mode === 'pick' || p.score >= 0)) {
      clearTimeout(this.timeout)
      this.searching = false
      if (this.mode !== 'pick' && (!this.current || this.mode === 'attach') && !this.chooseTimer) {
        // Allow asynchronously injected frames to report before selecting a player.
        this.chooseTimer = setTimeout(() => {
          this.chooseTimer = undefined
          this.best()
        }, 200)
      }
    }
  }

  private best() {
    // An orphaned ad can still have the same canonical page key as the movie.
    const longCut = this.mode === 'recover' && (this.previous?.duration ?? 0) > 180
    const list = this.candidates.filter(
      (p) => p.score >= 0 && !(longCut && p.duration > 0 && p.duration <= 120),
    )
    if (!list.length && longCut && !this.current && this.candidates.some((p) => p.score >= 0)) {
      this.effects.notice('Only a short clip is visible. Wait for the movie or choose a player.')
    }
    const [best] = list
    if (!best || this.mode === 'pick') return
    if (this.mode === 'attach') {
      this.bind(best)
      return
    }
    if (this.current || !this.previous || Date.now() - this.lastLost > recoveryMs) return
    const [first, second] = list.filter((p) => p.mediaId === this.previous?.mediaId)
    if (first) {
      if (second && first.score - second.score < 8) {
        this.effects.notice('Several videos match. Choose the one to follow.')
        return
      }
      this.bind(first)
    } else if (!this.pending || keyFor(this.pending) !== keyFor(best)) {
      this.withdraw()
      this.cancel()
      this.pending = this.select(best)
      this.effects.next(this.pending, successor(this.previous.mediaId, best.mediaId))
    }
  }

  pick(key: string) {
    const player = this.candidates.find((p) => keyFor(p) === key)
    if (player) this.bind(player)
    else this.effects.notice('That video has changed. Scan again.')
  }

  private select(player: Player): Selected {
    this.generation = Math.max(Date.now(), this.generation + 1)
    return { ...player, generation: this.generation }
  }

  bind(player: Player) {
    if (this.current && player.usable === false) {
      if (this.mode === 'pick') this.cancelScan()
      this.effects.notice('Start the new video first. Your current player is still attached.')
      return
    }
    const before = this.current ?? this.previous
    const changedCut =
      !!before &&
      (before.mediaId !== player.mediaId ||
        (!!before.duration && !!player.duration && Math.abs(player.duration - before.duration) > 2))
    if (this.current && keyFor(this.current) !== keyFor(player)) this.unbind(true)
    // Promotion replaces the local hold with a newer sync command on that element.
    if (this.pending && keyFor(this.pending) === keyFor(player)) this.pending = undefined
    else this.withdraw()
    this.current = this.select(player)
    this.previous = this.current
    this.scanTab = player.tabId
    this.expectedPage = canonicalMediaId(player.page)
    this.mode = 'recover'
    this.cancel()
    this.effects.notice()
    this.effects.attached(this.current, changedCut)
  }

  restore(previous: Player, lostAt = Date.now()) {
    this.previous = previous
    this.lastLost = Math.min(Date.now(), lostAt)
    if ('generation' in previous && typeof previous.generation === 'number') {
      this.generation = Math.max(this.generation, previous.generation)
    }
  }

  matches(source: FrameAddress, id: string, generation: number) {
    const c = this.current
    return (
      !!c &&
      c.tabId === source.tabId &&
      c.documentId === source.documentId &&
      c.frameId === source.frameId &&
      c.videoId === id &&
      c.generation === generation
    )
  }

  lose() {
    if (!this.current) return
    this.lastLost = Date.now()
    this.previous = this.current
    this.unbind(false)
    this.limitScan()
    this.effects.lost()
  }

  /** Watch independently. A delayed candidate must not restart a declined proposal. */
  decline() {
    this.detach(false)
    this.effects.changed()
  }

  detach(pause = false) {
    this.stopScan()
    this.withdraw()
    this.unbind(pause)
    this.previous = undefined
    this.retired.clear()
  }

  private retire(source: FrameAddress) {
    const { tabId, frameId, documentId } = source
    this.retired.set(documentId, { tabId, frameId, documentId })
    // Bound the record even on a site that replaces ad frames continuously.
    if (this.retired.size > 256) this.retired.delete(this.retired.keys().next().value!)
    if (this.seen.get(frameId)?.source.documentId === documentId) this.seen.delete(frameId)
    if (this.current?.documentId === documentId) this.lose()
    if (this.pending?.documentId === documentId) this.withdraw()
  }

  private release(old: Selected, pause: boolean) {
    this.effects.driver(old, {
      to: 'driver',
      type: 'unbind',
      videoId: old.videoId,
      generation: old.generation,
      pause,
    })
  }

  private unbind(pause: boolean) {
    const old = this.current
    this.current = undefined
    if (old) this.release(old, pause)
  }

  private withdraw() {
    const old = this.pending
    this.pending = undefined
    if (old) {
      this.limitScan()
      this.release(old, false)
      this.effects.withdraw?.(old)
    }
  }

  private stopScan() {
    this.cancel()
    this.scanTab = undefined
    this.expectedPage = undefined
    this.hosts = []
    this.seen.clear()
  }
  private cancel() {
    this.searching = false
    clearTimeout(this.deadline)
    this.deadline = undefined
    clearTimeout(this.timeout)
    clearTimeout(this.chooseTimer)
    this.chooseTimer = undefined
  }
}
