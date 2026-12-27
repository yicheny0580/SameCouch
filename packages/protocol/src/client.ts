import { RoomClock } from './clock.js'
import { openCredentials, type Credentials, type OpenedMessage } from './identity.js'
import { base64, delivery, endpointUrl, packet, peerId, positive, type Delivery } from './wire.js'

export type RoomStatus = 'connecting' | 'online' | 'offline' | 'closed'
export interface RoomOptions {
  endpoint: string
  credentials: Credentials
  /** Opt in only for the recent chat view. Never reapply history as playback commands. */
  replay?: boolean
  onMessage: (event: OpenedMessage) => void
  onPeers: (peers: string[]) => void
  onStatus: (status: RoomStatus, reason?: string) => void
}

type Keys = Awaited<ReturnType<typeof openCredentials>>
type Timer = ReturnType<typeof setTimeout>

class Connection {
  online = false
  session = ''
  counter = 0
  incoming = Promise.resolve()
  outgoing = Promise.resolve()
  pending = 0
  timer?: Timer
  probe = 0
  sent = 0
  keys?: Keys
  constructor(readonly socket: WebSocket) {}
}

function roster(input: unknown, self: string): string[] {
  if (
    !Array.isArray(input) ||
    input.length > 8 ||
    !input.includes(self) ||
    !input.every((item) => base64(item, 22)) ||
    new Set(input).size !== input.length
  ) {
    throw new Error('Invalid roster')
  }
  return input
}

/** A single room endpoint per browser session. Each connection gets fresh queues,
 * so an asynchronous signing operation cannot leak a stale command into a reconnect. */
export class RoomClient {
  private readonly url: string
  private readonly clock = new RoomClock()
  private current?: Connection
  private retry?: Timer
  private failures = 0
  private roomMisses = 0
  private stopped = false
  private ownerId?: string
  private members: string[] = []
  private lastSeq = 0

  constructor(private readonly options: RoomOptions) {
    this.url = endpointUrl(options.endpoint, '/v1/rooms/' + options.credentials.roomId)
  }

  get online(): boolean {
    return this.current?.online === true && this.current.socket.readyState === WebSocket.OPEN
  }

  /** Pinned identity, available after handshake even while the creator is disconnected. */
  get creatorId(): string | undefined {
    return this.ownerId
  }

  get hostId(): string | undefined {
    return this.online && this.ownerId && this.members.includes(this.ownerId)
      ? this.ownerId
      : undefined
  }

  now(): number {
    return this.clock.now()
  }

  connect(): void {
    if (this.stopped || this.current) return
    clearTimeout(this.retry)
    const socket = new WebSocket(this.url)
    const connection = new Connection(socket)
    this.current = connection
    this.options.onStatus('connecting')
    this.watchdog(connection)
    socket.onmessage = (event) => {
      const received = performance.now()
      connection.incoming = connection.incoming
        .then(() => this.handle(connection, event.data, received))
        .catch(() => this.drop(connection, 4003, 'Invalid room response'))
    }
    socket.onclose = (event) => this.drop(connection, event.code, event.reason)
  }

  close(): void {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.retry)
    const connection = this.current
    this.current = undefined
    clearTimeout(connection?.timer)
    connection?.socket.close(1000, 'Left room')
    this.options.onStatus('closed')
  }

  async send(data: unknown): Promise<void> {
    const connection = this.current
    if (!connection || !this.online || !connection.keys) throw new Error('Room is offline')
    if (connection.pending >= 40 || connection.socket.bufferedAmount > 256 * 1024) {
      throw new Error('Room is busy. Please try again.')
    }
    const keys = connection.keys
    const n = ++connection.counter
    connection.pending++
    const operation = connection.outgoing
      .then(async () => {
        const sealed = await keys.seal(connection.session, n, data)
        if (connection !== this.current || !this.online) throw new Error('Room connection changed')
        connection.socket.send(JSON.stringify({ type: 'data', ...sealed }))
      })
      .finally(() => {
        connection.pending--
      })
    // A rejected send is reported to its own caller. Later commands still run in order.
    connection.outgoing = operation.catch(() => undefined)
    return operation
  }

  private drop(connection: Connection, code: number, reason: string) {
    if (this.current !== connection) return
    this.current = undefined
    clearTimeout(connection.timer)
    if (connection.socket.readyState < WebSocket.CLOSING)
      connection.socket.close(4001, 'Disconnected')
    // A simultaneous disconnect can erase every relay attachment. Give a previously
    // connected guest a short window for the creator's session to re-establish the room.
    if (code === 4004 && this.members.length && this.roomMisses < 3) {
      this.retry = setTimeout(() => this.connect(), 600 * 2 ** this.roomMisses++)
      this.options.onStatus('offline', 'Waiting for the host to reconnect')
      return
    }
    if ([4003, 4004, 4008, 4009, 4010].includes(code)) {
      this.stopped = true
      this.options.onStatus('closed', reason)
      return
    }
    // A rejected upgrade (including a sign-in redirect) has no challenge.
    // Keep recovery fast for brief outages, then back off for long denials.
    const limit = connection.session ? 15_000 : 60_000
    const delay = Math.min(limit, 400 * 2 ** this.failures++) * (0.75 + Math.random() / 2)
    this.retry = setTimeout(() => this.connect(), delay)
    this.options.onStatus('offline', reason || 'Reconnecting')
  }

  private watchdog(connection: Connection) {
    clearTimeout(connection.timer)
    connection.timer = setTimeout(() => this.drop(connection, 4001, 'Relay timeout'), 12_000)
  }

  private scheduleProbe(connection: Connection) {
    clearTimeout(connection.timer)
    // A short startup burst then traffic every 20s keeps an active MV3 socket healthy.
    connection.timer = setTimeout(
      () => {
        if (connection !== this.current || !this.online) return
        connection.sent = performance.now()
        connection.socket.send(JSON.stringify({ type: 'ping', id: ++connection.probe }))
        this.watchdog(connection)
      },
      connection.probe < 3 ? 500 : 20_000,
    )
  }

  private async handle(connection: Connection, input: unknown, received: number) {
    if (connection !== this.current) return
    const msg = packet(input)
    const creds = this.options.credentials
    if (msg.type === 'challenge' && !connection.session && base64(msg.challenge, 22)) {
      connection.session = msg.challenge
      connection.keys = await openCredentials(creds)
      this.ownerId = await peerId(creds.owner)
      const proof = await connection.keys.prove(msg.challenge)
      if (connection !== this.current) return
      connection.sent = performance.now()
      connection.socket.send(JSON.stringify({ type: 'join', ...proof }))
      return
    }
    if (!connection.keys) throw new Error('Missing challenge')
    if (
      msg.type === 'welcome' &&
      !connection.online &&
      positive(msg.time) &&
      Array.isArray(msg.history) &&
      msg.history.length <= 20 &&
      (msg.seq === 0 || positive(msg.seq))
    ) {
      this.clock.reset()
      this.clock.observe(connection.sent, received, msg.time)
      const members = roster(msg.peers, creds.peerId)
      if (this.options.replay) {
        for (const item of msg.history) {
          const entry = delivery(item)
          if (entry.seq <= msg.seq) await this.deliver(connection, entry, true)
        }
      }
      if (connection !== this.current) return
      this.lastSeq = Math.max(this.lastSeq, msg.seq)
      this.members = members
      connection.online = true
      this.failures = 0
      this.roomMisses = 0
      this.scheduleProbe(connection)
      this.options.onPeers([...members])
      if (this.current === connection) this.options.onStatus('online')
      return
    }
    if (!connection.online) throw new Error('Missing welcome')
    if (msg.type === 'peers') {
      this.members = roster(msg.peers, creds.peerId)
      this.options.onPeers([...this.members])
    } else if (msg.type === 'pong' && positive(msg.time) && msg.id === connection.probe) {
      this.clock.observe(connection.sent, received, msg.time)
      this.scheduleProbe(connection)
    } else if (msg.type === 'data') {
      await this.deliver(connection, delivery(msg.value), false)
    } else throw new Error('Unknown room response')
  }

  private async deliver(connection: Connection, value: Delivery, replay: boolean) {
    if (!connection.keys || value.seq <= this.lastSeq) return
    // An invalid member frame may not interrupt delivery for the rest of the room.
    const event = await connection.keys.open(value, replay).catch(() => undefined)
    if (connection !== this.current || !event || (!replay && !this.members.includes(event.from)))
      return
    this.lastSeq = value.seq
    await Promise.resolve(this.options.onMessage(event))
  }
}
