import { offerCode, type CodeOffer, type Credentials } from '@samecouch/protocol'
import { proposalFor, reactions } from '@samecouch/protocol/messages'
import type { Media, Operation, Presence, Room } from '@samecouch/protocol/messages'
import {
  active,
  canControl,
  EMPTY_ROOM_MS,
  hasOtherPlayer,
  holds,
  idleDeadline,
  IDLE_ROOM_MS,
  IDLE_WARNING_MS,
  LOST_PLAYER_GRACE_MS,
  MAX_MISSING_MS,
  nextEpisode,
  position,
  roomExpired,
} from '@samecouch/sync-core/room'
import type {
  FrameAddress,
  Input,
  Intent,
  Player,
  Resume,
  RouterMessage,
  Selected,
  SessionView,
  VideoPage,
} from '../shared'
import { keyFor } from '../shared'
import type { Report } from '../types'
import { describe, shareLink, successor } from './media'
import { Selection } from './selection'
import { recoveryPause, relay, Transport } from './transport'

function waitingOnlyForAds(room: Room) {
  if (!room.intent || room.anchor?.playing) return false
  const waiting = holds(room)
  return waiting.length > 0 && waiting.every((m) => m.state === 'in_ad')
}

interface Effects {
  route: (message: RouterMessage) => void
  changed: () => void
  leave: (reason?: string) => void
  claim: (id: number) => boolean
}

export class Session {
  readonly id: string
  readonly transport: Transport
  readonly selection: Selection
  private readonly effects: Effects
  private offset = 0
  private follow = false
  private followHost = false
  private precise = false
  private manualAd = false
  private holdRev = 0
  private detectedAd = false
  private notice?: string
  private reconnectNotice?: string
  private offlineSince?: number
  private offlineEmptySince?: number
  private localTime?: number
  private detail?: string
  private syncIssue?: Report['syncIssue']
  private offer?: CodeOffer
  private offering?: AbortController
  private fingerprint?: string
  private requested?: Presence
  private pendingState?: { state: Presence; at: number }
  private lastReport = 0
  private lastSync = 0
  private lastStage = 0
  private staged?: number
  private lostAt?: number
  private aligning = false
  private alignUntil = 0
  private advancing = 0
  private agreeing?: string
  private acknowledged?: { episode: number; local: string; room: string; automatic: boolean }
  private pendingMedia?: { mediaId: string; player: string }
  private opening?: string
  private skipped = false
  private closed = false
  private connectedAt = 0
  private restorePlayer?: Selected
  private readyOnce = false
  private playerState?: Report['state']
  private warned = false

  constructor(
    credentials: Credentials,
    name: string,
    effects: Effects,
    saved?: Resume,
    private initialVideo?: VideoPage,
  ) {
    this.id = credentials.roomId
    this.effects = effects
    this.transport = new Transport(
      credentials,
      name,
      {
        update: (before, op, from) => this.update(before, op, from),
        notice: (text) => {
          if (this.transport.state === 'offline') {
            this.reconnectNotice = text
            this.effects.changed()
          } else this.tell(text)
        },
        closed: () => {
          if (!this.closed)
            this.effects.leave(this.notice ?? 'The room closed. Ask for a new invite.')
        },
      },
      saved?.room,
      saved?.chat,
      saved?.lastServerTime,
    )
    this.selection = new Selection({
      inject: (tabId) => effects.route({ to: 'router', type: 'inject', roomId: this.id, tabId }),
      driver: (source, message) => effects.route({ to: 'router', type: 'driver', source, message }),
      changed: () => effects.changed(),
      notice: (text) => this.tell(text),
      attached: (selected, changedCut) => this.attach(selected, changedCut),
      share: (player) => this.publish(player),
      lost: () => this.missing(),
      next: (candidate, known) => this.propose(candidate, known),
      withdraw: () => this.withdraw(),
    })
    if (saved) {
      this.offset = saved.offset
      this.follow = saved.follow
      this.followHost = !credentials.host && saved.followHost === true
      this.precise = !!saved.precise
      const last = saved.selected ?? saved.lastPlayer
      if (last) this.selection.restore(last, saved.recoverySince)
      // A closed tab has no active selection to scan. Its two-second grace and
      // bounded group wait must still elapse, even through repeated restarts.
      if (saved.lostAt !== undefined) this.lostAt = Math.min(Date.now(), saved.lostAt)
      this.offlineSince = saved.offlineSince
      this.offlineEmptySince = saved.offlineEmptySince
      this.restorePlayer = saved.selected
    }
  }

  get room() {
    return this.transport.room
  }
  get self() {
    return this.room.members[this.transport.me]
  }
  private get allowed() {
    return canControl(this.room, this.transport.host)
  }
  private get playbackReady() {
    return !!this.selection.current && this.readyOnce && this.playerState !== 'blocked'
  }
  private get now() {
    return this.transport.now()
  }
  private get idleWarning() {
    const at = idleDeadline(this.room)
    if (!this.transport.ready || at === undefined) return false
    const left = at - this.now
    return left > 0 && left <= IDLE_WARNING_MS
  }
  private tell(text?: string) {
    this.notice = text
    this.effects.changed()
  }

  private update(before: Room, op?: Operation, from?: string) {
    const { room, transport: t, selection: s } = this
    if (this.notice === recoveryPause && (room.intent || before.anchor?.rev !== room.anchor?.rev))
      this.notice = undefined
    if (!t.ready) {
      if (s.requested) s.cancelScan()
      this.opening = undefined
      if (t.state === 'offline') this.initialVideo = undefined
      this.trackOffline()
      this.connectedAt = 0
      this.requested = undefined
      this.pendingMedia = undefined
      this.advancing = 0
      this.agreeing = undefined
      this.lastSync = 0
      this.effects.changed()
      return
    }
    this.offlineSince = undefined
    this.offlineEmptySince = undefined
    if (s.sharing && !this.allowed) {
      s.cancelScan()
      this.pendingMedia = undefined
      this.tell('Only the host can start a new episode.')
    }
    if (!this.connectedAt) {
      this.connectedAt = Date.now()
      this.reconnectNotice = undefined
      this.lastReport = this.connectedAt
    }
    if (this.restorePlayer && this.self) {
      const tab = this.restorePlayer.tabId
      this.restorePlayer = undefined
      if (!s.current && !s.pending) {
        if (this.effects.claim(tab)) s.scan(tab, 'recover')
        else this.tell('This tab belongs to another room. Detach its player first.')
        this.lostAt ??= Date.now()
      }
    }
    if (room.episode !== before.episode) {
      const offered = from === t.me && op?.kind === 'media' ? s.offered : undefined
      // Transport exposes an operation only for a live, accepted change. Snapshots,
      // series consensus and shares from other guests cannot authorize navigation.
      const followFrom =
        this.followHost &&
        op?.kind === 'media' &&
        from &&
        from === t.client.creatorId &&
        op.media.mediaId !== before.anchor?.mediaId
          ? (s.following ?? (!s.requested && s.current))
          : undefined
      // Generic sites can have several distinct videos behind the same page key.
      const changedPlayer =
        op?.kind === 'media' &&
        s.current &&
        (from === t.me ? this.pendingMedia?.player !== keyFor(s.current) : s.multiple)
      this.opening = undefined
      if (!offered && s.requested) s.cancelScan()
      this.staged = undefined
      const pending = s.pending
      const accepted = this.acknowledged
      this.acknowledged = undefined
      this.agreeing = undefined
      this.aligning = false
      this.offset = 0
      this.manualAd = false
      this.detectedAd = false
      this.readyOnce = false
      this.playerState = undefined
      this.requested = undefined
      this.lostAt = undefined
      this.pendingState = undefined
      this.skipped = false
      this.advancing = 0
      const id = room.anchor?.mediaId
      if (offered && offered.mediaId === id) {
        this.follow = false
        s.bind(offered)
      } else if (
        id &&
        pending &&
        this.self?.state === 'preparing' &&
        (pending.mediaId === id ||
          (accepted?.episode === before.episode &&
            accepted.local === pending.mediaId &&
            accepted.room === id))
      ) {
        s.bind(pending)
      } else if (s.current?.mediaId === id && !changedPlayer) {
        if (s.current) this.attach(s.current, false)
      } else if (followFrom && id && this.effects.claim(followFrom.tabId)) {
        this.follow = false
        s.detach(true)
        s.waitForPage(followFrom.tabId, id, 'follow-host')
        this.effects.route({
          to: 'router',
          type: 'follow-host',
          tabId: followFrom.tabId,
          previous: followFrom.page,
          mediaId: id,
          roomId: this.id,
          episode: room.episode,
        })
      } else if (s.current || s.previous) {
        const old = s.current ?? s.previous
        const canFollow =
          old &&
          id &&
          (this.follow || accepted?.room === id) &&
          successor(old.mediaId, id) &&
          this.self?.state === 'preparing'
        s.detach(true)
        if (old && canFollow && id && shareLink(id)) {
          const url = shareLink(id)
          s.restore({ ...old, mediaId: id, page: url })
          this.effects.route({
            to: 'router',
            type: 'advance',
            tabId: old.tabId,
            previous: old.page,
            url,
            roomId: this.id,
          })
        } else {
          this.follow = false
        }
        if (this.self?.state === 'preparing') this.lostAt = Date.now()
        this.notice = undefined
      }
      // The chosen tab may have closed between publication and the relay echo.
      if (!s.current && this.self?.state === 'ready') this.missing()
      this.pendingMedia = undefined
    }
    if (op?.kind === 'continue' && this.self?.state === 'away') this.skipped = true
    if (op?.kind === 'next' && from === t.me) this.agreeing = undefined
    if (op?.kind === 'seek' || op?.kind === 'skip') {
      this.agreeing = undefined
      this.acknowledged = undefined
      if (s.pending) {
        s.decline()
        this.lostAt = Date.now()
        this.tell('A friend went back. Reopen the shared episode to catch up.')
      }
    }
    if (op?.kind === 'presence' && from === t.me && this.requested === op.state)
      this.requested = undefined
    if (op?.kind === 'hello' && from === t.me) {
      const initial = this.initialVideo
      this.initialVideo = undefined
      if (initial && !room.anchor && !s.current && s.scanTab === undefined)
        void this.action({ action: 'share', episode: room.episode, ...initial })
      if (s.current && !room.anchor) this.publish(s.current)
      // A detach while offline cannot publish "away". Recheck the local selection
      // after joining so a new binding or an in-progress recovery takes precedence.
      if (
        this.self &&
        active(this.self.state) &&
        s.watchedTab === undefined &&
        !s.pending &&
        this.lostAt === undefined
      )
        this.presence('away')
    }
    if (
      before.anchor?.rev !== room.anchor?.rev ||
      before.locked !== room.locked ||
      waitingOnlyForAds(before) !== waitingOnlyForAds(room) ||
      this.lastSync === 0 ||
      (op?.kind === 'next' && from === t.me)
    )
      this.sync()
    this.maybeAdvance()
    this.effects.changed()
  }

  private publish(player: Player) {
    if (!this.allowed) {
      if (this.selection.sharing) this.selection.cancelScan()
      this.tell('Only the host can start a new episode.')
      return
    }
    if (!this.self || !this.transport.ready) {
      if (this.selection.sharing) this.selection.cancelScan()
      this.tell('Reconnect before sharing a video.')
      return
    }
    if (this.pendingMedia?.mediaId === player.mediaId && !this.selection.sharing) return
    this.pendingMedia = { mediaId: player.mediaId, player: keyFor(player) }
    this.transport.dispatch({
      kind: 'media',
      episode: this.room.episode,
      media: describe(player),
      position: player.time,
      rate: Math.min(16, Math.max(0.1, player.rate || 1)),
      playing: !player.paused,
    })
  }

  private attach(player: Selected, changedCut: boolean) {
    if (changedCut) this.offset = 0
    this.manualAd = false
    this.detectedAd = false
    this.aligning = false
    this.staged = undefined
    this.restorePlayer = undefined
    this.offlineEmptySince = undefined
    // Discovering a new element does not prove it can load. Preserve a running
    // recovery deadline until the driver reports something besides buffering.
    if (this.self && active(this.self.state)) this.lostAt ??= Date.now()
    this.readyOnce = false
    this.playerState = undefined
    this.skipped = false
    this.pendingState = undefined
    this.requested = undefined
    this.detail = undefined
    this.syncIssue = undefined
    this.localTime = player.time
    this.lastReport = Date.now()
    if (!this.room.anchor) this.publish(player)
    else this.sync()
    this.effects.changed()
  }

  private stage(player: Selected) {
    this.lastStage = Date.now()
    this.staged = player.generation
    this.effects.route({
      to: 'router',
      type: 'driver',
      source: player,
      message: {
        to: 'driver',
        type: 'sync',
        videoId: player.videoId,
        generation: player.generation,
        episode: this.room.episode,
        target: 0,
        anchorRev: this.room.anchor?.rev ?? 0,
        at: Date.now(),
        playing: false,
        rate: 1,
        manualAd: false,
        control: false,
        seekRev: this.room.seekRev,
      },
    })
  }

  private propose(player: Selected, known: boolean) {
    if (!this.room.anchor) return
    const last = this.selection.previous
    const nearEnd =
      last?.duration &&
      this.room.intent &&
      this.localTime !== undefined &&
      this.localTime >= last.duration - 1.6
    const finished = this.self?.state === 'ended' || this.requested === 'ended' || nearEnd
    if (known && finished && !this.follow) {
      // Wait at zero even if this viewer still needs to confirm. An accidental
      // navigation halfway through a film must leave the new page alone.
      this.stage(player)
    }
    if (this.follow && known && finished) {
      this.agree(describe(player), true)
      this.tell('Next episode ready. Waiting for the others to finish.')
    } else {
      this.tell('A different video is available. Confirm it before switching the room.')
    }
  }

  private agree(media: Media, automatic = false) {
    if (
      this.agreeing === media.mediaId ||
      !this.transport.ready ||
      !this.self ||
      !active(this.self.state)
    )
      return
    this.lostAt = undefined
    const local = this.selection.pending
    if (local) this.stage(local)
    this.agreeing = media.mediaId
    const episode = this.room.episode
    this.acknowledged = { episode, local: local?.mediaId ?? '', room: media.mediaId, automatic }
    this.transport.dispatch({ kind: 'next', episode, media: proposalFor(media) })
  }

  private withdraw() {
    this.staged = undefined
    this.retractAgreement()
  }

  private retractAgreement() {
    if (!this.acknowledged || this.closed) return
    this.agreeing = undefined
    this.acknowledged = undefined
    this.transport.dispatch({ kind: 'next', episode: this.room.episode, media: null })
    if (!this.selection.current) this.lostAt = Date.now()
  }

  private maybeAdvance() {
    const selected = this.selection.current
    if (
      this.follow &&
      this.self?.state === 'ended' &&
      !this.self.next &&
      selected &&
      !this.selection.pending
    ) {
      const peer = this.alternative()
      if (peer && successor(selected.mediaId, peer.mediaId) && shareLink(peer.mediaId))
        this.agree(peer, true)
    }
    const next = nextEpisode(this.room)
    if (!next) {
      this.advancing = 0
      return
    }
    if (
      this.advancing === this.room.episode ||
      !this.allowed ||
      this.transport.leader !== this.transport.me
    )
      return
    this.advancing = this.room.episode
    this.transport.dispatch({ kind: 'advance', episode: this.room.episode, mediaId: next.mediaId })
  }

  private trackOffline() {
    if (this.transport.state !== 'offline') return
    this.offlineSince ??= Date.now()
    if (this.selection.current || this.selection.pending || this.restorePlayer)
      this.offlineEmptySince = undefined
    else this.offlineEmptySince ??= Date.now()
  }

  private missing() {
    this.trackOffline()
    this.manualAd = false
    this.detectedAd = false
    this.aligning = false
    this.pendingState = undefined
    this.lostAt ??= Date.now()
    this.effects.changed()
  }

  private sync(request?: 'match-time' | 'start') {
    const { anchor, episode, seekRev } = this.room
    const source = this.selection.current
    if (!source || !anchor || !this.transport.ready) return
    this.lastSync = Date.now()
    this.effects.route({
      to: 'router',
      type: 'driver',
      source,
      message: {
        to: 'driver',
        type: 'sync',
        videoId: source.videoId,
        generation: source.generation,
        episode,
        seekRev,
        // A shorter copy must wait silently for its first frame to be due.
        target: position(anchor, this.now) + this.offset,
        offset: this.offset,
        at: this.lastSync,
        playing: anchor.playing && !this.self?.next,
        rate: anchor.rate,
        manualAd: this.manualAd,
        holdRev: this.holdRev,
        adWait: !this.self?.next && waitingOnlyForAds(this.room),
        anchorRev: anchor.rev,
        control: this.allowed && !this.self?.next,
        precise: this.precise,
        matchTime: request === 'match-time',
        startHere: request === 'start',
      },
    })
  }

  private presence(state: Presence) {
    if (!this.transport.ready || !this.self) return
    if (
      !active(this.self.state) &&
      state !== 'ready' &&
      state !== 'away' &&
      this.requested !== 'ready'
    )
      return
    if (this.skipped && state !== 'ready') return
    if (state === 'ready') this.skipped = false
    if ((this.requested ?? this.self.state) === state) return
    this.requested = state
    this.transport.dispatch({ kind: 'presence', episode: this.room.episode, state })
  }

  report(source: FrameAddress, r: Report) {
    const { selection: s, room } = this
    if (!s.matches(source, r.videoId, r.generation) || r.episode !== room.episode) return
    if (r.state === 'missing') {
      s.lose()
      return
    }
    if ((r.holdRev ?? 0) !== this.holdRev) return
    this.lastReport = Date.now()
    this.localTime = r.time
    // Use local evidence as soon as it arrives, even before the relay echoes a
    // presence change. Never turn a detected break into a sticky manual one.
    const detectedAd = r.state === 'in_ad' && !this.manualAd
    if (this.detectedAd !== detectedAd) {
      this.detectedAd = detectedAd
      if (detectedAd) this.aligning = false
      this.effects.changed()
    }
    if (!this.transport.ready || !this.self) return
    if (this.self.next) {
      if (this.lastReport - this.lastSync > 2900) this.sync()
      return
    }
    if (this.aligning) {
      this.align(r.time)
      return
    }
    const syncIssue = r.state === 'ready' && !this.manualAd ? r.syncIssue : undefined
    if (this.detail !== r.detail || this.syncIssue !== syncIssue || this.playerState !== r.state) {
      this.playerState = r.state
      if (r.state === 'ready' || r.state === 'ended') this.readyOnce = true
      this.detail = r.detail
      this.syncIssue = syncIssue
      this.effects.changed()
    }
    if (r.state === 'buffering') {
      if (!this.pendingState && this.readyOnce)
        this.pendingState = { state: r.state, at: Date.now() + 550 }
    } else {
      this.lostAt = undefined
      this.pendingState = undefined
      this.presence(this.manualAd ? 'in_ad' : r.state)
    }
    if (r.action && this.allowed && r.state === 'ready' && !this.manualAd) {
      const episode = room.episode
      const position = Math.min(1e8, Math.max(0, r.time - this.offset))
      if (r.action === 'seek') this.transport.dispatch({ kind: 'seek', episode, position })
      else if (r.action === 'pause') {
        if (r.anchorRev === undefined) return
        // A lagging copy can still pause the room. Its older frame must
        // not rewind another viewer. Keep the exact frame when watching alone.
        const frame =
          syncIssue && hasOtherPlayer(room, this.transport.me)
            ? undefined
            : { anchorRev: r.anchorRev, position }
        this.transport.dispatch({ kind: 'pause', episode, frame })
      } else if (r.action === 'rate')
        this.transport.dispatch({ kind: 'rate', episode, rate: r.rate })
      else if (r.anchorRev === room.anchor?.rev)
        this.transport.dispatch({ kind: r.action, episode })
    }
    if (this.lastReport - this.lastSync > 2900) this.sync()
  }

  private align(time: number) {
    this.aligning = false
    this.offset = Math.round((time - position(this.room.anchor, this.now)) * 1000) / 1000
    if (this.manualAd) this.changeHold(false)
    this.sync()
    this.effects.changed()
  }

  private changeHold(on: boolean) {
    this.holdRev++
    this.manualAd = on
    this.pendingState = undefined
    // Ending a hold may require a cold seek. Only the player can confirm
    // readiness, after it receives the new position and finishes seeking.
    if (on) this.presence('in_ad')
  }

  handle(event: Exclude<Input, { type: 'panel' | 'restore' }>) {
    const s = this.selection
    if (event.type === 'access-ready') {
      if (!this.closed && this.transport.state === 'offline') this.transport.client.connect()
    } else if (event.type === 'follow-failed') {
      if (
        event.roomId !== this.id ||
        event.episode !== this.room.episode ||
        s.following?.tabId !== event.tabId
      )
        return
      s.cancelScan()
    } else if (event.type === 'opened') {
      if (event.roomId !== this.id || event.request !== this.opening) return
      this.opening = undefined
      if (!this.room.anchor || s.current || s.pending) return
      if (event.tabId !== undefined && this.effects.claim(event.tabId))
        s.waitForPage(event.tabId, this.room.anchor.mediaId)
      else this.tell('Could not open that video. Choose a tab to sync.')
    } else if (event.type === 'tab') {
      if (event.event === 'scan') {
        if (event.documentId) s.unreachable(event.tabId, event.documentId)
        return
      }
      if (event.tabId === this.initialVideo?.tabId && event.event !== 'visible')
        this.initialVideo = undefined
      if (
        this.restorePlayer?.tabId === event.tabId &&
        (event.event === 'closed' || event.event === 'discarded')
      ) {
        this.restorePlayer = undefined
        this.missing()
      }
      if (event.event === 'visible' && !this.effects.claim(event.tabId)) return
      s.page(event.tabId, event.event, event.page)
    } else if (event.type === 'permission') {
      if (event.roomId === this.id)
        s.permissions(event.tabId, event.hosts, event.error, event.documents)
    } else {
      const { message, source, tab } = event
      if (message.type === 'candidates') {
        if (this.aligning && s.current?.documentId === source.documentId) {
          const current = message.videos.find((v) => v.videoId === s.current?.videoId)
          if (current) this.align(current.time)
        }
        s.found(source, tab, message.videos)
      }
      if (message.type === 'report') this.report(source, message)
      if (message.type === 'rescan') s.page(source.tabId, 'scan')
    }
  }

  tick() {
    this.transport.tick()
    const current = Date.now()
    if (this.closed) return
    if (!this.transport.ready) {
      // A stale copy cannot decide whether friends are still watching.
      // Bound this profile's retries only after a failed connection.
      if (this.transport.state !== 'offline') return
      this.trackOffline()
      if (this.offlineEmptySince !== undefined && current - this.offlineEmptySince >= EMPTY_ROOM_MS)
        this.effects.leave('Room disconnected for 10 minutes without a player.')
      else if (this.offlineSince !== undefined && current - this.offlineSince >= IDLE_ROOM_MS)
        this.effects.leave('Left after 60 minutes offline.')
      return
    }
    if (roomExpired(this.room, this.now)) {
      this.effects.leave(
        this.room.emptySince !== null
          ? 'Room expired after 10 minutes without a player.'
          : 'Room closed after 60 minutes of inactivity.',
      )
      return
    }
    const warning = this.idleWarning
    if (warning !== this.warned) {
      this.warned = warning
      this.effects.changed()
    }
    if (
      this.selection.pending &&
      this.staged === this.selection.pending.generation &&
      current - this.lastStage > 3500
    )
      this.stage(this.selection.pending)
    if (this.pendingState && current >= this.pendingState.at) {
      this.presence(this.pendingState.state)
      this.pendingState = undefined
    }
    if (
      this.lostAt &&
      current - this.lostAt > LOST_PLAYER_GRACE_MS &&
      this.self?.state !== 'ended' &&
      !this.skipped
    ) {
      this.presence('missing')
    }
    if (this.lostAt && current - this.lostAt > LOST_PLAYER_GRACE_MS + MAX_MISSING_MS) {
      this.lostAt = undefined
      this.presence('away')
    }
    if (this.selection.current && current - this.lastReport > 8000) {
      const tabId = this.selection.current.tabId
      this.selection.lose()
      this.selection.scan(tabId, 'recover')
    }
    if (this.aligning && this.alignUntil < current) {
      this.aligning = false
      this.tell('Player not responding. Try selecting it again.')
    }
  }

  private async code() {
    if (this.offering) return
    const attempt = new AbortController()
    this.offering = attempt
    this.tell()
    try {
      const invitation = await offerCode(
        relay,
        this.transport.invite,
        (fp) => {
          if (attempt.signal.aborted || this.offering !== attempt) return
          this.fingerprint = fp
          this.effects.changed()
        },
        attempt.signal,
      )
      if (attempt.signal.aborted) return
      this.offer = invitation
      this.effects.changed()
      await invitation.done
    } catch {
      if (!attempt.signal.aborted)
        this.tell(
          this.offer
            ? 'Code expired. Create a new one.'
            : 'Could not create a code. Retry or copy the link.',
        )
    } finally {
      this.offering = undefined
      this.offer = undefined
      this.fingerprint = undefined
      this.effects.changed()
    }
  }

  async action(intent: Intent) {
    const { transport: t, selection: s } = this
    const { episode, anchor } = this.room
    const dispatch = (op: Operation) => t.dispatch(op)
    switch (intent.action) {
      case 'stay':
        if (this.idleWarning) dispatch({ kind: 'stay' })
        return
      case 'leave':
        this.effects.leave()
        return
      case 'dismiss':
        this.notice = undefined
        break
      case 'cancel-scan':
        this.opening = undefined
        s.cancelScan()
        break
      case 'attach':
      case 'pick':
      case 'share':
        if (s.sharing) return
        this.opening = undefined
        if (intent.action === 'share' && (intent.episode !== episode || !this.allowed)) {
          this.tell('The room changed. Check the current video before sharing.')
          return
        }
        if (!this.effects.claim(intent.tabId)) {
          this.tell('This tab belongs to another room. Detach its player first.')
          return
        }
        s.scan(intent.tabId, intent.action, intent.page)
        break
      case 'select':
        if (intent.episode !== episode) return
        // Reselecting the checked row must not start a new episode for everyone.
        // A local copy on a different site can still be explicitly shared.
        if (
          s.picking &&
          s.current &&
          keyFor(s.current) === intent.player &&
          (!intent.share || anchor?.mediaId === s.current.mediaId)
        )
          s.cancelScan()
        else s.pick(intent.player, intent.share)
        break
      case 'highlight':
        s.highlight(intent.player)
        return
      case 'detach':
        this.opening = undefined
        this.restorePlayer = undefined
        s.detach()
        this.trackOffline()
        this.lostAt = undefined
        this.presence('away')
        break
      case 'reopen':
        if (
          anchor &&
          intent.episode === episode &&
          !this.opening &&
          !s.opening &&
          !s.current &&
          !s.sharing &&
          !s.pending &&
          shareLink(anchor.mediaId)
        ) {
          this.opening = crypto.randomUUID()
          this.effects.route({
            to: 'router',
            type: 'open',
            url: shareLink(anchor.mediaId),
            roomId: this.id,
            request: this.opening,
          })
        }
        break
      case 'check-video-tab':
        // A Chrome permission prompt may outlive the tab, share or entire search.
        if (intent.episode === episode) s.recheckAccess(intent.tabId, intent.page, intent.frame)
        return
      case 'code':
        await this.code()
        break
      case 'unlock-pair':
        this.offer?.approve()
        break
      case 'cancel-code':
        this.offering?.abort()
        this.fingerprint = undefined
        break
      case 'chat':
        t.send({ type: 'chat', name: t.name, text: intent.value })
        break
      case 'reaction': {
        const text = reactions.find((value) => value === intent.value)
        if (text) t.send({ type: 'reaction', name: t.name, text })
        break
      }
      case 'name':
        t.name = intent.value.trim().slice(0, 32) || t.name
        dispatch({ kind: 'hello', name: t.name })
        break
      case 'play':
      case 'pause':
      case 'rate':
      case 'skip':
      case 'seek':
        // A panel may still display the last snapshot after a close, navigation
        // or player replacement. A room connection is not a player connection.
        if (
          !t.ready ||
          !this.allowed ||
          !anchor ||
          !s.current ||
          !this.playbackReady ||
          intent.target?.episode !== episode ||
          intent.target.generation !== s.current.generation ||
          (intent.action === 'play' && this.playerState !== 'ready' && this.playerState !== 'ended')
        )
          return
        if (
          intent.action === 'play' &&
          !this.room.intent &&
          this.playerState === 'ready' &&
          hasOtherPlayer(this.room, t.me) &&
          !holds(this.room).length &&
          position(anchor, this.now) + this.offset >= 0
        ) {
          // Normal shared start. Replay, deliberate holds and offset countdowns
          // need the room clock to move first.
          this.sync('start')
        } else if (intent.action === 'rate') dispatch({ kind: 'rate', episode, rate: intent.value })
        else if (intent.action === 'skip') dispatch({ kind: 'skip', episode, delta: intent.value })
        else if (intent.action === 'seek')
          dispatch({ kind: 'seek', episode, position: Math.max(0, intent.value) })
        else dispatch({ kind: intent.action, episode })
        break
      case 'continue':
        dispatch({ kind: intent.action, episode })
        break
      case 'lock':
      case 'couch':
        dispatch({ kind: intent.action, enabled: intent.on })
        break
      case 'match-time':
        if (
          intent.episode === episode &&
          s.current?.generation === intent.generation &&
          this.syncIssue === 'drifted' &&
          !this.manualAd &&
          !this.detectedAd &&
          !this.aligning &&
          !this.self?.next
        )
          this.sync('match-time')
        return
      case 'set-offset':
        if (
          intent.episode !== episode ||
          !s.current ||
          s.current.generation !== intent.generation ||
          this.detectedAd ||
          this.aligning ||
          !Number.isFinite(intent.value) ||
          Math.abs(intent.value) > 1e8
        )
          return
        this.offset = Math.round(intent.value * 1000) / 1000
        this.sync()
        break
      case 'offset':
        if (this.aligning || this.detectedAd) return
        this.offset = Math.round((this.offset + intent.value) * 1000) / 1000
        this.sync()
        break
      case 'clear-offset':
        if (this.aligning || this.detectedAd) return
        this.offset = 0
        this.sync()
        break
      case 'align':
        if (s.current && !this.detectedAd) {
          this.aligning = true
          this.alignUntil = Date.now() + 1800
          this.effects.route({
            to: 'router',
            type: 'driver',
            source: s.current,
            message: { to: 'driver', type: 'scan' },
          })
        }
        break
      case 'hold':
        if (!s.current || this.detectedAd || this.aligning) return
        this.changeHold(!this.manualAd)
        this.sync()
        break
      case 'follow-host':
        if (t.host || (intent.on && !s.current)) return
        this.followHost = intent.on
        if (!this.followHost && s.following) s.cancelScan()
        break
      case 'follow':
        this.follow = intent.on
        if (!this.follow && this.acknowledged?.automatic) {
          this.retractAgreement()
          this.tell()
          break
        }
        if (this.follow && s.pending && s.previous && !this.acknowledged)
          this.propose(s.pending, successor(s.previous.mediaId, s.pending.mediaId))
        this.maybeAdvance()
        break
      case 'precise':
        this.precise = intent.on
        this.sync()
        break
      case 'accept-next': {
        const next = this.proposal()
        if (next) this.agree(next)
        break
      }
      case 'match-next': {
        const match = this.alternative()
        if (match && s.pending) this.agree(match)
        break
      }
      case 'decline-next':
        this.follow = false
        s.decline()
        this.lostAt = undefined
        this.presence('away')
        this.tell('Detached from playback. Stay for chat or attach a video again.')
        break
      default:
        break
    }
    this.effects.changed()
  }
  private proposal(): Media | undefined {
    return (
      this.self?.next ??
      (this.selection.pending ? describe(this.selection.pending) : this.alternative())
    )
  }
  private alternative(): Media | undefined {
    return (
      Object.entries(this.room.members).find(([id, m]) => id !== this.transport.me && m.next)?.[1]
        .next ?? undefined
    )
  }
  view(): SessionView {
    const t = this.transport,
      s = this.selection,
      room = this.room
    const proposed = this.self && active(this.self.state) ? this.proposal() : undefined
    const link = room.anchor && shareLink(room.anchor.mediaId)
    const alternative = this.alternative()
    // An old room acknowledgment is not evidence of another local break.
    // Keep waiting for the player without mislabeling an ended manual hold.
    const state = this.self?.state ?? 'waiting'
    const presence =
      this.detectedAd || this.manualAd ? 'in_ad' : state === 'in_ad' ? 'buffering' : state
    return {
      id: this.id,
      name: t.name,
      me: t.me,
      host: t.host,
      connection: t.state === 'online' && (!t.ready || !this.self) ? 'connecting' : t.state,
      room,
      current: position(room.anchor, this.now),
      localTime: this.localTime,
      connectedAt: this.connectedAt,
      presence,
      selected: s.current,
      playbackReady: this.playbackReady,
      playerState: s.current ? this.playerState : undefined,
      candidates: s.candidates,
      scanTab: s.scanTab,
      scanHosts: s.requested ? s.hosts : [],
      searching: s.searching,
      picking: s.picking,
      sharing: s.sharing,
      opening: !!this.opening || s.opening,
      invite: t.invite,
      code: this.offer?.code,
      fingerprint: this.fingerprint,
      notice: t.state === 'offline' ? this.reconnectNotice : this.notice,
      offset: this.offset,
      manualAd: this.manualAd,
      aligning: this.aligning,
      follow: this.follow,
      followHost: this.followHost,
      precise: this.precise,
      reopenHost: link ? new URL(link).host : undefined,
      accessOrigin: link && s.needsSiteAccess ? new URL(link).origin : undefined,
      proposed,
      confirmedNext: !!this.self?.next,
      localNext: !!s.pending,
      alternative:
        s.pending && alternative?.mediaId !== proposed?.mediaId ? alternative : undefined,
      waiting: !!holds(room).length,
      idleWarning: this.idleWarning,
      chat: t.chat,
      detail: s.current ? this.detail : undefined,
      syncIssue:
        s.current && t.ready && !this.manualAd && !this.self?.next ? this.syncIssue : undefined,
    }
  }
  save(): Resume {
    const t = this.transport
    return {
      credentials: t.credentials,
      name: t.name,
      room: this.room,
      selected: this.restorePlayer ?? this.selection.checkpoint,
      lastPlayer: this.selection.previous,
      lostAt: this.lostAt,
      offlineSince: this.offlineSince,
      offlineEmptySince: this.offlineEmptySince,
      recoverySince: this.selection.recoverySince,
      offset: this.offset,
      follow: this.follow,
      followHost: this.followHost,
      precise: this.precise,
      chat: t.chat,
      updated: Date.now(),
      lastServerTime: t.lastServerTime,
    }
  }
  close() {
    this.closed = true
    this.offering?.abort()
    this.selection.detach()
    this.transport.close()
  }
}
