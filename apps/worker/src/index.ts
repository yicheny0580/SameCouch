import { DurableObject } from 'cloudflare:workers'
import {
  authorize,
  legacy,
  local,
  signedIn,
  leaseValidator,
  type AccessEnv,
  type Lease,
} from './access'
import { parseIdentityConfig } from './access-config'
import { accountRoute } from './account'
import { rejected } from './http'
import { memberLease, refreshMs, refreshSessions } from './members'
import {
  authenticate,
  base64,
  MAX_WIRE_LENGTH,
  packet,
  PAIR_LIFETIME_MS,
  PAIR_PATH,
  peerId,
  positive,
  randomToken,
  readSealed,
  ROOM_PATH,
  type Delivery,
} from '@samecouch/protocol/wire'

interface Env extends AccessEnv {
  ROOMS: DurableObjectNamespace<Room>
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const dev = local(env, url)
    const config = legacy(env)
    const identity =
      env.SAMECOUCH_AUTH_MODE === 'hybrid' && env.MEMBERS
        ? parseIdentityConfig(env.SAMECOUCH_IDENTITY)
        : undefined
    const host = identity?.hostname ?? config?.hostname
    if (!dev && (!host || url.origin !== 'https://' + host)) return rejected(503)
    if (request.method === 'GET' && url.pathname === '/health') return Response.json({ ok: true })
    if (identity && env.MEMBERS) {
      try {
        const response = await accountRoute(request, env.MEMBERS, identity, ctx.access)
        if (response) return response
      } catch {
        // Provider and D1 errors can carry personal data. Fail closed without echoing them.
        return rejected(503)
      }
    }
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })
    const room = ROOM_PATH.exec(url.pathname)
    const pair = PAIR_PATH.exec(url.pathname)
    const signIn = url.pathname === '/v1/sign-in' && !!config
    const probe = url.pathname === '/v1/session'
    if (url.search || (!room && !pair && !signIn && !probe))
      return new Response('Not found', { status: 404 })
    const denied = () =>
      new Response('Access required', { status: 403, headers: { 'Cache-Control': 'no-store' } })
    if (
      !dev &&
      !signIn &&
      !/^chrome-extension:\/\/[a-p]{32}$/.test(request.headers.get('Origin') ?? '')
    )
      return denied()
    let lease: Lease | undefined
    if (identity && env.MEMBERS) {
      try {
        lease = await memberLease(request, env.MEMBERS)
      } catch {
        return rejected(503)
      }
    } else if (config) lease = await authorize(request, config, ctx.access)
    if (!dev && !lease) return denied()
    if (signIn) return signedIn(config.listing)
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket required', { status: 426 })
    }
    if (probe) {
      const { 0: client, 1: server } = new WebSocketPair()
      server.accept()
      server.send('ready')
      server.close(1000)
      return new Response(null, { status: 101, webSocket: client })
    }
    const name = room ? 'room/' + room[1] : 'pair/' + pair?.[1]
    // Strip the cookie, identity and all caller-supplied headers at the boundary.
    const headers = new Headers({ Upgrade: 'websocket' })
    if (lease) headers.set('X-SameCouch-Lease', JSON.stringify(lease))
    return env.ROOMS.getByName(name).fetch(request.url, { headers })
  },
} satisfies ExportedHandler<Env>

interface Pending {
  lease?: Lease
  kind: 'pending'
  room: string
  challenge: string
  seen: number
}

interface Member {
  lease?: Lease
  kind: 'member'
  peer: string
  id: string
  session: string
  seen: number
  tokens: number
  received: number
  seq: number
  history: Delivery[]
}

interface Pair {
  lease?: Lease
  kind: 'offer' | 'request'
  expires: number
  stage: 'waiting' | 'matched' | 'sent'
}

type Attachment = Pending | Member | Pair | { kind: 'retired' }

// Attachments are written only here, never decoded from a client frame. Keep their shape
// self-contained so a cold constructor never has to guess the last committed room sequence.
function state(ws: WebSocket): Attachment {
  const value: unknown = ws.deserializeAttachment()
  return typeof value === 'string' ? (JSON.parse(value) as Attachment) : { kind: 'retired' }
}

function save(ws: WebSocket, value: Attachment) {
  ws.serializeAttachment(JSON.stringify(value))
}

function retire(ws: WebSocket, code: number, reason: string) {
  save(ws, { kind: 'retired' })
  ws.close(code, reason)
}

function send(ws: WebSocket, data: unknown) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data))
}

function tail(history: Delivery[], latest: Delivery): Delivery[] {
  // Only ASCII envelope fields reach this cache. A byte cap keeps each attachment
  // below Cloudflare's 16 KiB ceiling, even with a two-byte string representation.
  if (latest.box.length > 6000) return history
  const result = [...history.slice(-19), latest]
  while (JSON.stringify(result).length > 7000) result.shift()
  return result
}

export class Room extends DurableObject<Env> {
  private readonly validLease = leaseValidator(this.env)

  override async fetch(request: Request): Promise<Response> {
    const raw = request.headers.get('X-SameCouch-Lease')
    const lease = raw ? (JSON.parse(raw) as Lease) : undefined
    if (!this.validLease(lease)) return new Response('Access required', { status: 403 })
    const refresh = this.refresh()
    if (refresh) await refresh
    this.prune()
    const path = new URL(request.url).pathname
    const pair = PAIR_PATH.exec(path)
    const room = ROOM_PATH.exec(path)?.[1]
    if (!pair && !room) return new Response('Not found', { status: 404 })
    if (this.ctx.getWebSockets().length >= 16) return new Response('Busy', { status: 429 })
    const { 0: client, 1: ws } = new WebSocketPair()
    this.ctx.acceptWebSocket(ws)
    if (pair) this.openPair(ws, pair[2] === 'offer', lease)
    else if (room) {
      const challenge = randomToken(16)
      save(ws, { kind: 'pending', room, challenge, seen: Date.now(), lease })
      send(ws, { type: 'challenge', challenge })
    }
    return new Response(null, { status: 101, webSocket: client })
  }

  override async webSocketMessage(ws: WebSocket, input: string | ArrayBuffer) {
    const refresh = this.refresh()
    if (refresh) await refresh
    this.prune()
    const current = state(ws)
    if (current.kind === 'retired') return
    try {
      if (typeof input !== 'string' || input.length > MAX_WIRE_LENGTH)
        throw new Error('Invalid size')
      const msg = packet(input)
      if (current.kind === 'pending') {
        if (msg.type !== 'join') throw new Error('Join required')
        const peer = await authenticate(current.room, current.challenge, msg)
        const id = await peerId(peer)
        // Verification yields the event loop. Accept once and read fresh membership only now.
        const admission = this.refresh()
        if (admission) await admission
        this.prune()
        if (ws.readyState === WebSocket.OPEN) {
          const pending = state(ws)
          if (pending.kind === 'pending') this.admit(ws, peer, id, msg.owner === peer, pending)
        }
      } else if (current.kind === 'member') {
        this.message(ws, current, msg)
      } else {
        this.pairMessage(ws, current, msg)
      }
    } catch {
      this.remove(ws, 4003, 'Invalid message or credentials')
    }
  }

  override webSocketClose(ws: WebSocket) {
    return this.disconnected(ws, 1000, 'Disconnected')
  }

  override webSocketError(ws: WebSocket) {
    return this.disconnected(ws, 1011, 'Transport error')
  }

  private async disconnected(ws: WebSocket, code: number, reason: string) {
    if (state(ws).kind === 'retired') return
    const refresh = this.refresh()
    if (refresh) await refresh
    this.remove(ws, code, reason)
  }

  private members() {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const member = state(ws)
      return member.kind === 'member' &&
        ws.readyState === WebSocket.OPEN &&
        this.validLease(member.lease)
        ? [{ ws, member }]
        : []
    })
  }

  private admit(ws: WebSocket, peer: string, id: string, host: boolean, pending: Pending) {
    const active = this.members()
    const previous = active.find((connection) => connection.member.peer === peer)
    if (!host && active.length === 0) return retire(ws, 4004, 'Room has ended')
    if (!previous && active.length >= 8) return retire(ws, 4008, 'Room is full')
    if (previous) retire(previous.ws, 4009, 'Replaced by a newer connection')
    const { history = [], seq = 0 } = active[0]?.member ?? {}
    save(ws, {
      kind: 'member',
      peer,
      id,
      session: pending.challenge,
      lease: pending.lease,
      seen: Date.now(),
      tokens: 60,
      received: 0,
      seq,
      history,
    })
    const peers = this.members().map(({ member }) => member.id)
    send(ws, { type: 'welcome', peers, seq, history, time: Date.now() })
    for (const connection of active) {
      if (connection !== previous) send(connection.ws, { type: 'peers', peers })
    }
  }

  // Synchronous after admission. Arrival order across senders defines the delivery order.
  // The Worker never interprets playback commands, roles, chat text or episode identifiers.
  private message(ws: WebSocket, sender: Member, msg: Record<string, unknown>) {
    const now = Date.now()
    sender.tokens = Math.min(60, sender.tokens + Math.max(0, now - sender.seen) / 100) - 1
    sender.seen = now
    if (sender.tokens < 0) return this.remove(ws, 4010, 'Too many messages')
    if (msg.type === 'ping' && positive(msg.id)) {
      save(ws, sender)
      send(ws, { type: 'pong', id: msg.id, time: now })
      return
    }
    if (msg.type !== 'data') throw new Error('Unknown frame')
    const body = readSealed(msg)
    if (body.n <= sender.received) throw new Error('Out of order')
    sender.received = body.n
    const seq = Math.max(now * 1000, sender.seq + 1)
    const value: Delivery = { ...body, peer: sender.peer, session: sender.session, seq, time: now }
    const history = tail(sender.history, value)
    const connections = this.members()
    for (const connection of connections) {
      const current = connection.ws === ws ? sender : connection.member
      save(connection.ws, { ...current, history, seq })
    }
    for (const connection of connections) send(connection.ws, { type: 'data', value })
  }

  private announcePeers() {
    const active = this.members()
    const peers = active.map(({ member }) => member.id)
    for (const { ws } of active) send(ws, { type: 'peers', peers })
  }

  private remove(ws: WebSocket, code: number, reason: string) {
    const current = state(ws)
    if (current.kind === 'retired') return
    retire(ws, code, reason)
    if (current.kind === 'member') {
      this.announcePeers()
    } else if (current.kind === 'offer' || current.kind === 'request') {
      const partner = this.findPair(current.kind === 'offer' ? 'request' : 'offer')
      if (partner) retire(partner.ws, 4001, 'Pairing cancelled')
    }
  }

  // On the first event after a lease check is due, hold subsequent events
  // until all due sessions have been revalidated. No timer wakes a quiet room.
  private refresh() {
    const db = this.env.MEMBERS
    if (this.env.SAMECOUCH_AUTH_MODE !== 'hybrid' || !db) return
    const now = Date.now()
    const due = this.ctx.getWebSockets().flatMap((ws) => {
      const value = state(ws)
      if (
        value.kind === 'retired' ||
        !value.lease?.session ||
        !value.lease.checkAt ||
        value.lease.checkAt > now
      )
        return []
      return [{ ws, session: value.lease.session }]
    })
    if (!due.length) return
    return this.ctx.blockConcurrencyWhile(async () => {
      let allowed: Map<string, number>
      try {
        allowed = await refreshSessions(db, [...new Set(due.map((entry) => entry.session))], now)
      } catch {
        // A failed read must never extend an unchecked lease.
        allowed = new Map()
      }
      let membershipChanged = false
      for (const { ws, session } of due) {
        const value = state(ws)
        if (value.kind === 'retired' || value.lease?.session !== session) continue
        const until = allowed.get(session)
        if (!until || until <= Date.now()) {
          // Retire all revoked recipients before broadcasting a single roster.
          if (value.kind === 'member') {
            retire(ws, 4001, 'Sign in again')
            membershipChanged = true
          } else this.remove(ws, 4001, 'Sign in again')
        } else {
          value.lease.until = Math.min(value.lease.until, until)
          value.lease.checkAt = now + refreshMs
          save(ws, value)
        }
      }
      if (membershipChanged) this.announcePeers()
    })
  }

  // Expiry checks are event-driven. A repeating server timer would defeat hibernation.
  private prune() {
    const now = Date.now()
    for (const ws of this.ctx.getWebSockets()) {
      const current = state(ws)
      if (current.kind !== 'retired' && !this.validLease(current.lease)) {
        this.remove(ws, 4001, 'Sign in again')
        continue
      }
      if (
        (current.kind === 'member' && now - current.seen > 65_000) ||
        (current.kind === 'pending' && now - current.seen > 15_000) ||
        ('expires' in current && now >= current.expires)
      ) {
        this.remove(ws, 4001, 'Session timed out')
      }
    }
  }

  private findPair(kind: Pair['kind']) {
    for (const ws of this.ctx.getWebSockets()) {
      const pair = state(ws)
      if (pair.kind === kind && ws.readyState === WebSocket.OPEN) return { ws, pair }
    }
    return undefined
  }

  private openPair(ws: WebSocket, offer: boolean, lease?: Lease) {
    const inviter = this.findPair('offer')
    if (offer && !inviter) {
      save(ws, { kind: 'offer', stage: 'waiting', expires: Date.now() + PAIR_LIFETIME_MS, lease })
    } else if (!offer && inviter?.pair.stage === 'waiting' && !this.findPair('request')) {
      save(ws, { kind: 'request', stage: 'waiting', expires: inviter.pair.expires, lease })
    } else {
      send(ws, { type: 'unavailable' })
      return retire(ws, 4004, 'Code expired or already used')
    }
    send(ws, { type: 'ready' })
  }

  private pairMessage(ws: WebSocket, current: Pair, msg: Record<string, unknown>) {
    const other = this.findPair(current.kind === 'offer' ? 'request' : 'offer')
    if (!other) throw new Error('Pair disconnected')
    if (
      current.kind === 'request' &&
      current.stage === 'waiting' &&
      msg.type === 'key' &&
      base64(msg.x, 43) &&
      base64(msg.y, 43)
    ) {
      save(ws, { ...current, stage: 'matched' })
      save(other.ws, { ...other.pair, stage: 'matched' })
      send(other.ws, { type: 'key', x: msg.x, y: msg.y })
    } else if (
      current.kind === 'offer' &&
      current.stage === 'matched' &&
      msg.type === 'grant' &&
      typeof msg.jwe === 'string' &&
      msg.jwe.length <= 4096
    ) {
      save(ws, { ...current, stage: 'sent' })
      save(other.ws, { ...other.pair, stage: 'sent' })
      send(other.ws, { type: 'grant', jwe: msg.jwe })
    } else if (current.kind === 'request' && current.stage === 'sent' && msg.type === 'ack') {
      send(other.ws, { type: 'ack' })
      retire(ws, 1000, 'Paired')
      retire(other.ws, 1000, 'Paired')
    } else throw new Error('Unexpected pairing message')
  }
}
