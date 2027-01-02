import { canonicalMediaId } from '@samecouch/protocol'
import { type FrameAddress, type Player, type Selected, type TabInfo, keyFor } from '../shared'
import type { Candidate, DriverMessage } from '../types'
import { playerFor, shareLink, successor } from './media'

type LinkMode = 'open' | 'follow-host'
type Mode = LinkMode | 'attach' | 'share' | 'recover' | 'pick'
type Frame = { source: FrameAddress; players: Player[] }
const recoveryMs = 10 * 60_000
const scanLimitMs = 60_000

function ambiguous(first: Player, second?: Player) {
  if (!second) return false
  return (
    first.score - second.score < 8 ||
    (first.usable && second.usable && first.duration > 120 && second.duration > 120)
  )
}

export interface SelectionEffects {
  inject: (tabId: number) => void
  driver: (source: FrameAddress, message: DriverMessage) => void
  changed: () => void
  attached: (p: Selected, changedCut: boolean) => void
  share: (p: Player) => void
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
  private replacingMedia?: string
  private readonly seen = new Map<number, Frame>()
  private readonly retired = new Map<string, FrameAddress>()
  private chooseTimer?: ReturnType<typeof setTimeout>
  private timeout?: ReturnType<typeof setTimeout>
  private deadline?: ReturnType<typeof setTimeout>
  private lastLost = 0
  private highlighted?: Player
  private offerKey?: string
  private reading?: Player
  private readonly alternatives = new Map<string, string>()
  private waitingForPage?: 'loading' | 'access'
  private retriedAccess = false

  constructor(private readonly effects: SelectionEffects) {}

  get candidates() {
    return Array.from(this.seen.values()).flatMap((frame) => frame.players)
  }
  get picking() {
    return this.scanTab !== undefined && this.mode === 'pick' && !this.sharing
  }
  get requested() {
    return this.scanTab !== undefined && this.mode !== 'recover'
  }
  // Navigation can finish well before the site creates a player. Keep both
  // kinds of shared link pending until we bind, ask for a choice or give up.
  get opening() {
    return this.scanTab !== undefined && (this.mode === 'open' || this.mode === 'follow-host')
  }
  get needsSiteAccess() {
    return this.opening && this.waitingForPage === 'access'
  }
  get following() {
    if (this.mode !== 'follow-host' || this.scanTab === undefined || !this.expectedPage) return
    return { tabId: this.scanTab, page: shareLink(this.expectedPage) }
  }
  get sharing() {
    return !!this.reading || this.offerKey !== undefined
  }
  get multiple() {
    return (
      this.alternatives.size > 0 ||
      (this.scanTab === this.current?.tabId &&
        this.candidates.filter((p) => p.score >= 0).length > 1)
    )
  }
  get offered() {
    const player = this.offerKey
      ? this.candidates.find((p) => keyFor(p) === this.offerKey)
      : undefined
    return this.current && player?.usable === false ? undefined : player
  }
  private rememberAlternatives(chosen: Player, players: Player[]) {
    for (const p of players) {
      const key = keyFor(p)
      if (p.score >= 0 && key !== keyFor(chosen)) this.alternatives.set(key, p.documentId)
    }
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

  /** Reserve exactly this tab and page while waiting for navigation or a toolbar grant. */
  waitForPage(tabId: number, mediaId: string, mode: LinkMode = 'open') {
    this.stopScan()
    this.scanTab = tabId
    this.mode = mode
    this.expectedPage = mediaId
    this.waitingForPage = 'loading'
    this.limitScan()
    this.effects.notice()
    this.timeout = setTimeout(() => {
      this.waitingForPage = 'access'
      this.effects.changed()
    }, 1200)
    this.effects.changed()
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
    this.startSearch(tabId)
  }

  // Resuming the same request must not give it another minute of discovery.
  private startSearch(tabId: number) {
    this.waitingForPage = undefined
    clearTimeout(this.timeout)
    this.searching = true
    this.limitScan()
    this.effects.notice()
    this.timeout = setTimeout(() => {
      if (this.opening) {
        this.effects.notice('Start the video on this page to sync.')
      } else {
        this.searching = false
        this.effects.notice('No player yet. Start the video, then try again.')
      }
      this.effects.changed()
    }, 2500)
    this.effects.inject(tabId)
    this.effects.changed()
  }

  private get canResume() {
    return !!this.expectedPage && !this.waitingForPage && !this.offerKey && this.mode !== 'recover'
  }

  private forgetDocument() {
    if (this.canResume) {
      // A reload can keep the article URL but change its embedded movie.
      // Preserve the original choice, including a tie that still needs a click.
      const live = this.candidates.filter((p) => p.score >= 0)
      if (live.length > 1) this.mode = 'pick'
      else this.replacingMedia ??= live[0]?.mediaId
    }
    this.highlight()
    clearTimeout(this.chooseTimer)
    this.chooseTimer = undefined
    clearTimeout(this.timeout)
    this.reading = undefined
    this.hosts = []
    for (const { source } of this.seen.values()) this.retire(source)
  }

  /** The browser could not reach this exact document. A delayed failure for
   * an older page must never interrupt a newer selection in the same tab. */
  unreachable(tabId: number, documentId: string) {
    if (
      this.scanTab === tabId &&
      this.canResume &&
      this.seen.get(0)?.source.documentId === documentId
    ) {
      this.forgetDocument()
      this.startSearch(tabId)
    } else if (this.current?.tabId === tabId && this.current.documentId === documentId) {
      this.effects.inject(tabId)
    }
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

  /** A preview is visual only. Never send a sync command to an unchosen player. */
  highlight(key?: string) {
    const next = this.picking && key ? this.candidates.find((p) => keyFor(p) === key) : undefined
    const previous = this.highlighted
    if (previous && (!next || keyFor(previous) !== keyFor(next))) {
      this.effects.driver(previous, { to: 'driver', type: 'highlight' })
    }
    this.highlighted = next
    if (next) this.effects.driver(next, { to: 'driver', type: 'highlight', videoId: next.videoId })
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
    if (this.scanTab !== tabId || this.waitingForPage) return
    this.hosts = hosts
    if (error) {
      // A page can disappear during the first injection. Keep one initial
      // request for the next matching load or toolbar grant, without polling.
      if (
        this.canResume &&
        (this.mode === 'share' || this.mode === 'attach') &&
        !this.current &&
        !this.seen.size &&
        !this.retriedAccess
      ) {
        this.retriedAccess = true
        this.waitingForPage = 'loading'
        this.searching = false
        clearTimeout(this.timeout)
      } else this.endSearch()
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

  // A delayed permission prompt can resume the original scan only. In particular,
  // granting an embedded site must never start a new share on the focused tab.
  recheckAccess(tabId: number, page: string, frame?: string) {
    if (frame === undefined) {
      if (this.needsSiteAccess) this.confirmPage(tabId, page)
    } else if (
      this.requested &&
      !this.waitingForPage &&
      !this.sharing &&
      this.scanTab === tabId &&
      this.expectedPage === page &&
      this.hosts.includes(frame)
    ) {
      this.hosts = this.hosts.filter((host) => host !== frame)
      this.startSearch(tabId)
    }
  }

  private confirmPage(tabId: number, mediaId: string) {
    if (!this.waitingForPage || this.scanTab !== tabId) return
    if (mediaId === this.expectedPage) this.startSearch(tabId)
    else {
      this.endSearch()
      this.effects.notice('The tab opened a different page. Choose a video.')
      this.effects.changed()
    }
  }

  page(
    tabId: number,
    event: 'closed' | 'discarded' | 'reloading' | 'visible' | 'scan',
    page?: string,
  ) {
    if (this.waitingForPage && tabId === this.scanTab) {
      if (event === 'visible' && page) this.confirmPage(tabId, canonicalMediaId(page))
      else if (event === 'closed' || event === 'discarded') this.cancelScan()
      return
    }
    if (event === 'scan') {
      if (this.scanTab === tabId || this.current?.tabId === tabId) this.effects.inject(tabId)
      return
    }
    if (event !== 'visible') {
      if (this.current?.tabId === tabId) this.retire(this.current)
      if (this.pending?.tabId === tabId) this.retire(this.pending)
      if (this.scanTab === tabId) {
        const resume = event === 'reloading' && this.canResume && this.mode !== 'pick'
        this.forgetDocument()
        if (resume) {
          this.waitingForPage = 'loading'
          this.searching = true
        } else this.endSearch()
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
      // Chrome may report only a URL update for a full locale redirect.
      // A normal history edit still has a working top document.
      const top = this.seen.get(0)?.source
      if (top && this.canResume) this.effects.driver(top, { to: 'driver', type: 'observe' })
      return
    }
    if (this.scanTab !== undefined && this.mode !== 'recover') return
    if (!last || (this.current && this.current.tabId !== tabId)) return
    const oldPage = canonicalMediaId(last.page)
    const sameMedia = id === oldPage
    const sameTab = tabId === last.tabId
    if (!this.current && Date.now() - this.lastLost > recoveryMs) return
    if (!sameTab && (!sameMedia || this.pending)) return
    if (!sameMedia && !successor(oldPage, id)) {
      if (sameTab && this.current) this.lose()
      return
    }
    if (this.current && sameMedia) {
      // A locale redirect can replace the whole document while keeping
      // the same episode. A history edit should leave the player alone.
      this.effects.driver(this.current, { to: 'driver', type: 'observe' })
      return
    }
    if (this.pending && id === canonicalMediaId(this.pending.page)) return
    if (this.current) this.lose()
    this.scan(tabId, 'recover', id)
  }

  found(source: FrameAddress, tab: TabInfo, videos: Candidate[]) {
    if (this.waitingForPage) return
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
      else {
        // Remember only players seen alongside this one. A new document can
        // still replace a retired iframe, even if it reported slightly earlier.
        for (const [key, id] of this.alternatives) {
          if (id === documentId) this.alternatives.delete(key)
        }
        this.rememberAlternatives(same, players)
        if (same.score >= 0) {
          if (same.duration) this.current.duration = same.duration
          this.current.label = same.label
          this.current.title = same.title
          this.current.usable = same.usable
        }
      }
    }
    if (this.scanTab !== tabId) return
    this.seen.set(frameId, { source, players })
    if (this.reading?.documentId === documentId) {
      const key = keyFor(this.reading)
      const { mediaId } = this.reading
      this.reading = undefined
      clearTimeout(this.timeout)
      const fresh = players.find((p) => keyFor(p) === key && p.mediaId === mediaId)
      if (fresh) this.offer(fresh)
      else {
        this.mode = 'pick'
        this.effects.notice('That video has changed. Choose another.')
      }
    }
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
    if (this.sharing) return
    if (this.candidates.some((p) => this.mode === 'pick' || p.score >= 0)) {
      clearTimeout(this.timeout)
      this.searching = false
      if (this.mode !== 'pick' && (!this.current || this.mode !== 'recover') && !this.chooseTimer) {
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
    const list = this.candidates
      .filter((p) => p.score >= 0 && !(longCut && p.duration > 0 && p.duration <= 120))
      .sort((a, b) => b.score - a.score)
    if (!list.length && longCut && !this.current && this.candidates.some((p) => p.score >= 0)) {
      this.effects.notice('Only a short clip is visible. Wait for the movie or choose a player.')
    }
    const [best] = list
    if (!best || this.mode === 'pick') return
    if (this.mode === 'attach' || this.mode === 'share' || this.opening) {
      const mismatch =
        (this.mode === 'follow-host' && best.mediaId !== this.expectedPage) ||
        (this.replacingMedia !== undefined && best.mediaId !== this.replacingMedia)
      if (mismatch || ambiguous(best, list[1])) {
        this.mode = 'pick'
        if (mismatch) this.effects.notice('The player has changed. Choose a video.')
        this.effects.changed()
        return
      }
      this.choose(best, this.mode === 'share')
      return
    }
    if (this.current || !this.previous || Date.now() - this.lastLost > recoveryMs) return
    const [first, second] = list.filter((p) => p.mediaId === this.previous?.mediaId)
    if (first) {
      // A surviving sibling is not a replacement for the player that disappeared.
      const sibling = this.alternatives.has(keyFor(first))
      if (sibling || ambiguous(first, second)) {
        this.mode = 'pick'
        this.effects.notice(
          sibling
            ? 'Your video was removed. Choose another.'
            : 'Several videos match. Choose the one to follow.',
        )
        this.effects.changed()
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

  pick(key: string, share = false) {
    const player = this.picking && this.candidates.find((p) => keyFor(p) === key)
    if (!player) {
      this.effects.notice('That video has changed. Scan again.')
      return
    }
    this.choose(player, share)
  }

  private choose(player: Player, share: boolean) {
    if (!share || (this.current && player.usable === false)) {
      this.bind(player)
      return
    }
    // Even the 200 ms frame discovery window exceeds the ordinary drift
    // threshold. Read the chosen document again before publishing its clock.
    this.highlight()
    this.reading = player
    clearTimeout(this.timeout)
    this.timeout = setTimeout(() => {
      this.reading = undefined
      this.mode = 'pick'
      this.effects.notice('The video stopped responding. Choose another.')
      this.effects.changed()
    }, 2500)
    this.effects.driver(player, { to: 'driver', type: 'scan' })
  }

  private offer(player: Player) {
    // A late frame can make an automatic choice ambiguous. An explicit
    // selection still names the exact player its viewer chose.
    if (
      this.mode === 'share' &&
      (player.score < 0 ||
        this.candidates.some(
          (other) => other !== player && other.score >= 0 && ambiguous(player, other),
        ))
    ) {
      this.mode = 'pick'
      return
    }
    if (this.current && player.usable === false) {
      this.bind(player)
      return
    }
    // Keep the old binding until the ordered room event accepts this choice.
    // The new player must never see a seek from the preceding episode.
    this.offerKey = keyFor(player)
    this.effects.share(player)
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
    this.highlight()
    this.offerKey = undefined
    this.reading = undefined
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
    this.alternatives.clear()
    this.rememberAlternatives(player, this.candidates)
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
    this.alternatives.clear()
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
    this.highlight()
    this.offerKey = undefined
    this.reading = undefined
    this.waitingForPage = undefined
    this.retriedAccess = false
    this.cancel()
    this.scanTab = undefined
    this.expectedPage = undefined
    this.replacingMedia = undefined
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
