import { RoomClient, inviteUrl, type Credentials, type OpenedMessage } from '@samecouch/protocol'
import {
  payloadSchema,
  type Operation,
  type Payload,
  type Room,
} from '@samecouch/protocol/messages'
import {
  EMPTY_ROOM_MS,
  initialRoom,
  LOST_PLAYER_GRACE_MS,
  MAX_MISSING_MS,
  position,
  roomExpired,
  reduceRoom,
  type Stamp,
} from '@samecouch/sync-core/room'
import type { ChatItem, ConnectionState } from '../shared'
import type { RoomTransport } from '@samecouch/sync-core'

declare const SAMECOUCH_RELAY: string
declare const SAMECOUCH_JOIN: string
export const relay = SAMECOUCH_RELAY
export const recoveryPause = 'Playback paused after reconnect. Press play to resume.'

type Tx = { stamp: Stamp; op: Operation; id: string; roster: string[] }
type Request = Extract<Payload, { type: 'request' }>

export interface Callbacks {
  update: (prev: Room, op?: Operation, from?: string) => void
  notice: (text: string) => void
  closed: () => void
}

const REQUEST_INTERVAL = 2_000
const COLLECT_SNAPSHOTS = 250
const REPLY_INTERVAL = 1_000
const CHECKPOINT_INTERVAL = 15_000
const MAX_CONTROL_DELAY = 5_000
const timeSensitive = new Set<Operation['kind']>([
  'play',
  'pause',
  'seek',
  'skip',
  'rate',
  'continue',
  'stay',
  'couch',
  'lock',
])

// Only established members coordinate. A new socket can sort first while it is still
// waiting for a snapshot. Having it lead would stall departures and episode changes.
function coordinator(room: Room, roster: string[], creator?: string) {
  const active = roster.filter((id) => room.members[id])
  return creator && active.includes(creator) ? creator : active.sort()[0]
}

function validSnapshot(room: Room, seq: number, time: number, creator?: string) {
  if (!creator || room.rev >= seq || room.episode > room.rev || room.seekRev > room.rev)
    return false
  if (room.anchor && (room.anchor.rev > room.rev || room.anchor.anchorServerTime > time))
    return false
  if (
    room.idleSince !== undefined &&
    (room.idleSince > time || !room.anchor || room.anchor.playing)
  )
    return false
  // Without a creator or an ordered departure timestamp, a restored lock
  // would have neither an authorized controller nor an expiry deadline.
  if (room.locked && !room.members[creator] && room.hostAbsentSince === undefined) return false
  if (
    room.hostAbsentSince !== undefined &&
    (!room.locked || room.hostAbsentSince > time || room.members[creator])
  )
    return false
  return Object.entries(room.members).every(([id, m]) => m.host === (id === creator))
}

/** One transaction stream per room. A checkpoint is a baseline, never a reason to
 * publish the local player's current position. Only live commands advance playback. */
export class Transport implements RoomTransport {
  readonly client: RoomClient
  readonly credentials: Credentials
  readonly invite: string
  readonly me: string
  state: ConnectionState = 'connecting'
  room: Room
  name: string
  chat: ChatItem[] = []
  peers: string[] = []
  synchronized = false
  lastServerTime?: number
  private nextCheckpoint = 0
  private lastLiveTick = 0
  private resumeCheckpointAt = 0
  private clockReady = false
  private probe?: { id: string; sent: number; estimate: number }
  private readonly replyAfter = new Map<string, number>()
  private untilSync: Tx[] = []
  private pendingToken = ''
  private nextRequest = 0
  private chooseAt = 0
  private readonly candidates = new Map<string, Room>()
  private readonly recovering = new Map<string, Request>()
  private readonly seen = new Set<string>()
  private readonly departures = new Map<string, number>()
  private readonly callbacks: Callbacks
  private disposed = false

  constructor(
    credentials: Credentials,
    name: string,
    cb: Callbacks,
    room?: Room,
    chat?: ChatItem[],
    lastServerTime?: number,
  ) {
    this.credentials = credentials
    this.me = credentials.peerId
    this.invite = inviteUrl(credentials, SAMECOUCH_JOIN)
    this.name = name
    this.room = room ?? initialRoom()
    this.chat = chat ?? []
    this.lastServerTime = lastServerTime
    this.callbacks = cb
    this.client = new RoomClient({
      endpoint: relay,
      credentials,
      replay: true,
      onMessage: (msg) => this.receive(msg),
      onPeers: (peers) => this.membership(peers),
      onStatus: (status, reason) => this.status(status, reason),
    })
  }
  get ready() {
    return !this.disposed && this.synchronized && this.state === 'online'
  }
  get host() {
    return this.credentials.host
  }
  get leader() {
    return coordinator(this.room, this.peers, this.client.creatorId)
  }
  now() {
    return this.client.now()
  }

  private membership(peers: string[]) {
    if (this.disposed) return
    this.peers = peers
    for (const id of this.replyAfter.keys()) if (!peers.includes(id)) this.replyAfter.delete(id)
    this.recovering.clear()
    for (const id of this.candidates.keys()) if (!peers.includes(id)) this.candidates.delete(id)
    if (this.ready) {
      this.trackDepartures()
      this.callbacks.update(this.room)
    }
  }

  private trackDepartures() {
    const pending = new Set(Object.keys(this.room.members))
    const creator = this.client.creatorId
    if (creator && this.room.hostAbsentSince !== undefined) pending.add(creator)
    for (const id of this.peers) pending.delete(id)
    for (const id of this.departures.keys()) if (!pending.has(id)) this.departures.delete(id)
    for (const id of pending) {
      if (!this.departures.has(id)) {
        const since = id === creator ? this.room.hostAbsentSince : undefined
        this.departures.set(
          id,
          since === undefined ? this.now() + LOST_PLAYER_GRACE_MS : since + MAX_MISSING_MS,
        )
      }
    }
  }

  private status(state: ConnectionState, reason?: string) {
    if (this.disposed) return
    // Keep the sign-in tab and its listeners alive across background retries.
    if (state === 'connecting' && this.state === 'offline') return
    this.state = state
    this.clockReady = false
    this.probe = undefined
    this.replyAfter.clear()
    this.synchronized = false
    this.resetRequest()
    this.departures.clear()
    if (state === 'online') {
      if (this.peers.length === 1 && (this.host || this.room.rev > 0)) this.establish(this.room)
      else this.request()
    } else {
      if (reason) this.callbacks.notice(reason)
      if (state === 'closed') this.callbacks.closed()
    }
    this.callbacks.update(this.room)
  }

  private resetRequest() {
    this.pendingToken = ''
    this.untilSync = []
    this.candidates.clear()
    this.recovering.clear()
    this.chooseAt = 0
  }

  private request() {
    this.nextRequest = this.now() + REQUEST_INTERVAL
    // Keep the token on retries. Otherwise every response slower than two seconds is discarded.
    this.pendingToken ||= crypto.randomUUID()
    this.send({ type: 'request', token: this.pendingToken, knownRev: this.room.rev })
  }

  private establish(snapshot: Room) {
    const previous = this.room
    const now = this.now()
    const lone =
      previous === snapshot &&
      this.peers.length === 1 &&
      (previous.rev > 0 || this.lastServerTime !== undefined)
    // A stale local copy must never terminate a surviving group. Only enforce its
    // offline deadline once the relay confirms this browser is the sole endpoint.
    if (
      lone &&
      (roomExpired(previous, now) ||
        (this.lastServerTime !== undefined && now - this.lastServerTime >= EMPTY_ROOM_MS))
    ) {
      this.room = initialRoom()
      this.chat = []
      this.lastServerTime = undefined
      this.callbacks.notice('The room expired while everyone was offline.')
      this.client.close()
      return
    }
    const recoveringHost = this.host && !!this.pendingToken
    this.room = snapshot
    // Reduce the whole catch-up batch before exposing a single coherent state to the player.
    for (const op of this.untilSync) this.apply(op)
    if (lone && this.room.anchor) {
      const anchor = this.room.anchor
      const at = Math.max(
        anchor.anchorServerTime,
        Math.min(now, this.lastServerTime ?? anchor.anchorServerTime),
      )
      this.room = {
        ...this.room,
        intent: false,
        anchor: {
          ...anchor,
          playing: false,
          anchorServerTime: anchor.playing ? at : anchor.anchorServerTime,
          anchorMediaTime: position(anchor, at),
        },
      }
      if (anchor.playing) this.callbacks.notice(recoveryPause)
    }
    this.lastServerTime = now
    this.lastLiveTick = Date.now()
    this.resumeCheckpointAt = 0
    this.nextCheckpoint = now + CHECKPOINT_INTERVAL
    this.resetRequest()
    this.trackDepartures()
    this.synchronized = true
    this.dispatch({ kind: 'hello', name: this.name })
    // A returning creator accepts an expired lock but no guest snapshot can
    // unilaterally create a new one. Reaffirm the choice on the ordered stream.
    if (recoveringHost)
      this.dispatch({ kind: 'lock', enabled: previous.locked && this.room.locked })
    this.callbacks.update(previous)
  }

  private onRequest(from: string, request: Request) {
    if (from === this.me) return
    if (!this.ready) {
      this.recovering.set(from, request)
      return
    }
    // With a live host, regular guests get one authoritative response. A recovering
    // creator or a group without a creator can compare copies from surviving friends.
    if (this.host || !this.client.hostId || from === this.client.creatorId) {
      const now = this.now()
      if (now < (this.replyAfter.get(from) ?? 0)) return
      this.replyAfter.set(from, now + REPLY_INTERVAL)
      this.send({ type: 'snapshot', token: request.token, room: this.room })
    }
  }

  private onSnapshot(message: OpenedMessage, token: string, snapshot: Room) {
    const { from, host, seq, time } = message
    this.recovering.delete(from)
    if (this.ready || token !== this.pendingToken || from === this.me || !this.peers.includes(from))
      return
    if (snapshot.rev < this.room.rev || !validSnapshot(snapshot, seq, time, this.client.creatorId))
      return
    if (host) {
      this.establish(snapshot)
      return
    }
    if ((!this.host && this.client.hostId) || !snapshot.members[from]) return
    if ((this.candidates.get(from)?.rev ?? -1) >= snapshot.rev) return
    this.candidates.set(from, snapshot)
    this.chooseAt ||= this.now() + COLLECT_SNAPSHOTS
  }

  private recover() {
    const now = this.now()
    if (this.chooseAt && now >= this.chooseAt) {
      this.chooseAt = 0
      const best = [...this.candidates].sort(
        ([a, x], [b, y]) => y.rev - x.rev || (a < b ? -1 : 1),
      )[0]
      if (best && (this.host || !this.client.hostId)) return this.establish(best[1])
      this.candidates.clear()
    }
    if (this.chooseAt || now < this.nextRequest) return

    // If every endpoint restarted together, none can send an established snapshot.
    // Only an explicit report from each peer permits electing the newest saved copy.
    const others = this.peers.filter((id) => id !== this.me)
    if (!others.length && !this.host && this.room.rev === 0) {
      this.callbacks.notice('The room ended before a friend could share its state.')
      this.client.close()
      return
    }
    if (others.every((id) => this.recovering.get(id)?.knownRev !== undefined)) {
      const rev = (id: string) =>
        id === this.me ? this.room.rev : (this.recovering.get(id)?.knownRev ?? 0)
      const order = [...this.peers].sort(
        (a, b) =>
          rev(b) - rev(a) ||
          Number(b === this.client.creatorId) - Number(a === this.client.creatorId) ||
          (a < b ? -1 : 1),
      )
      if (order[0] === this.me && (this.host || this.room.rev > 0)) {
        const host = this.client.hostId
        const hostRequest = host && this.recovering.get(host)
        if (hostRequest) this.send({ type: 'snapshot', token: hostRequest.token, room: this.room })
        else {
          this.establish(this.room)
          return
        }
      }
    }
    this.request()
  }

  private checkpoint() {
    // A waking laptop can run timers before the socket close notification. Allow
    // the heartbeat and its watchdog to run before counting that time as watched.
    const wall = Date.now()
    if (wall - this.lastLiveTick > 30_000) {
      this.resumeCheckpointAt = wall + 35_000
      this.clockReady = false
      this.probe = undefined
    }
    this.lastLiveTick = wall
    if (!this.client.online || wall < this.resumeCheckpointAt) return
    const now = this.now()
    this.lastServerTime = now
    if (now >= this.nextCheckpoint) {
      this.nextCheckpoint = now + CHECKPOINT_INTERVAL
      this.callbacks.update(this.room)
    }
  }

  tick() {
    if (this.disposed || this.state !== 'online') return
    if (!this.ready) this.recover()
    if (!this.ready) return
    this.checkpoint()
    if (this.leader !== this.me) return
    for (const [id, deadline] of this.departures) {
      if (this.now() < deadline || this.peers.includes(id)) continue
      this.departures.set(id, this.now() + REQUEST_INTERVAL)
      this.dispatch({ kind: 'depart', id })
    }
  }

  private receive(message: OpenedMessage) {
    if (this.disposed) return
    const decoded = payloadSchema.safeParse(message.data)
    if (!decoded.success) return
    const { from, host, seq, time, replay } = message
    const stamp = { from, host, seq, time, creatorId: this.client.creatorId }
    const data = decoded.data
    if (!replay && this.ready) {
      this.lastServerTime = time
      this.resumeCheckpointAt = 0
    }
    if (data.type === 'chat' || data.type === 'reaction') {
      if ((replay && data.type === 'reaction') || this.chat.some((item) => item.seq === seq)) return
      const item = {
        from,
        name: data.name,
        text: data.text,
        seq,
        time,
        reaction: data.type === 'reaction',
      }
      this.chat = [...this.chat, item].sort((a, b) => a.seq - b.seq).slice(-50)
      // A live message renews a stopped room on its existing relay stamp.
      // Queue it during snapshot recovery just like an explicit Stay click.
      if (!replay && this.state === 'online') {
        const before = this.room
        this.order({ stamp, id: 'social/' + seq, op: { kind: 'stay' }, roster: this.peers })
        if (this.room !== before) return
      }
      this.callbacks.update(this.room)
      return
    }
    if (replay || this.state !== 'online') return
    if (data.type === 'request') return this.onRequest(from, data)
    if (data.type === 'snapshot') return this.onSnapshot(message, data.token, data.room)
    if (from === this.me && this.probe?.id === data.id) {
      const elapsed = performance.now() - this.probe.sent
      const midpoint = this.probe.estimate + elapsed / 2
      this.clockReady = elapsed >= 0 && elapsed < 1_000 && Math.abs(time - midpoint) <= 250
      this.probe = undefined
    }
    // The sender only attaches a timestamp after checking its clock. Every replica
    // compares identical authenticated content and relay metadata, never local time.
    if (
      data.sentAt !== undefined &&
      timeSensitive.has(data.op.kind) &&
      Math.abs(time - data.sentAt) > MAX_CONTROL_DELAY
    ) {
      if (from === this.me)
        this.callbacks.notice('A delayed control was dropped. Please try again.')
      return
    }
    if (data.op.kind === 'hello') this.recovering.delete(from)
    this.order({ id: data.id, op: data.op, stamp, roster: this.peers })
  }

  private order(tx: Tx) {
    if (!this.ready) {
      if (this.untilSync.length >= 128) {
        // The next reply must include all prior commands. Discard the old token and
        // its incomplete tail instead of accepting a checkpoint with a hole in it.
        this.resetRequest()
        this.request()
      }
      this.untilSync.push(tx)
      return
    }
    this.apply(tx)
  }

  private apply({ id, op, stamp, roster }: Tx) {
    const key = stamp.from + '/' + id
    if (this.seen.has(key) || stamp.seq <= this.room.rev) return
    this.seen.add(key)
    if (this.seen.size > 512) this.seen.delete(this.seen.values().next().value ?? '')
    if (op.kind === 'depart') {
      if (
        roster.includes(op.id) ||
        coordinator(this.room, roster, this.client.creatorId) !== stamp.from
      )
        return
      if (
        !this.room.members[op.id] &&
        (op.id !== this.client.creatorId || this.room.hostAbsentSince === undefined)
      )
        return
    }
    const previous = this.room
    this.room = reduceRoom(previous, op, stamp)
    if (this.room === previous || !this.ready) return
    if (op.kind === 'depart') this.departures.delete(op.id)
    if (op.kind === 'leave' || op.kind === 'depart' || op.kind === 'hello') this.trackDepartures()
    this.callbacks.update(previous, op, stamp.from)
  }

  dispatch(op: Operation) {
    if (!this.ready) return
    const id = crypto.randomUUID()
    const sent = performance.now()
    const estimate = this.now()
    if (!this.probe || sent - this.probe.sent > MAX_CONTROL_DELAY) {
      this.probe = { id, sent, estimate }
    }
    const sentAt = this.clockReady && timeSensitive.has(op.kind) ? estimate : undefined
    this.send({ type: 'op', id, op, sentAt })
  }

  send(payload: Payload) {
    if (this.disposed || this.state !== 'online') return
    const value = payloadSchema.safeParse(payload)
    if (!value.success) {
      this.callbacks.notice('That change could not be sent. Check the input.')
      return
    }
    void this.client.send(value.data).catch(() => {
      if (!this.disposed) this.callbacks.notice('Connection changed. Please retry.')
    })
  }

  close() {
    if (this.disposed) return
    this.disposed = true
    this.synchronized = false
    if (!this.client.online) {
      this.client.close()
      return
    }
    void this.client
      .send({ type: 'op', id: crypto.randomUUID(), op: { kind: 'leave' } })
      .finally(() => this.client.close())
      .catch(() => {})
  }
}
