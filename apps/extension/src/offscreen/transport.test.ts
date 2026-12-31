import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Credentials, RoomOptions } from '@samecouch/protocol'
import type { Operation, Payload, Room } from '@samecouch/protocol/messages'
import { EMPTY_ROOM_MS, initialRoom, MAX_MISSING_MS } from '@samecouch/sync-core/room'
import { Transport } from './transport'

vi.hoisted(() => {
  vi.stubGlobal('SAMECOUCH_RELAY', 'ws://127.0.0.1:8787')
  vi.stubGlobal('SAMECOUCH_JOIN', 'http://localhost:4102')
})

const owner = 'Z'.repeat(22)
const one = 'B'.repeat(22)
const two = 'C'.repeat(22)
const newcomer = 'A'.repeat(22)
const start = 1_800_000_000_000

// Simulate the authenticated, ordered output of RoomClient, including its own echoes.
// The real cryptographic and websocket path runs separately in the Worker tests.
class Channel {
  online = false
  creatorId = owner
  hostId?: string
  sent: Payload[] = []
  constructor(readonly options: RoomOptions) {
    channels.set(options.credentials.peerId, this)
  }
  now() {
    return Date.now()
  }
  async send(data: Payload) {
    this.sent.push(data)
  }
  close() {
    this.online = false
    this.options.onStatus('closed')
  }
}

const channels = new Map<string, Channel>()
vi.mock('@samecouch/protocol', () => ({
  get RoomClient() {
    return Channel
  },
  inviteUrl: () => 'https://example.test/j/room',
}))

function checkpoint(rev = 100, locked = false): Room {
  const members = Object.fromEntries(
    [owner, one, two].map((id) => [
      id,
      {
        name: id[0]!,
        host: id === owner,
        state: 'ready' as const,
        since: start - 1_000,
        next: null,
      },
    ]),
  )
  return {
    ...initialRoom(),
    rev,
    episode: 10,
    seekRev: rev,
    locked,
    members,
    anchor: {
      mediaId: 'web:https://video.example/ep/1',
      mediaUrl: 'https://video.example/ep/1',
      title: 'Episode 1',
      duration: 900,
      playing: false,
      rate: 1,
      anchorMediaTime: rev,
      anchorServerTime: start - 1_000,
      rev,
      updatedBy: owner,
    },
  }
}

function setup(me: string, room?: Room, lastServerTime?: number) {
  const credentials: Credentials = {
    roomId: 'room',
    key: '',
    owner: '',
    privateKey: '',
    publicKey: '',
    host: me === owner,
    peerId: me,
  }
  const callbacks = { notice: vi.fn(), update: vi.fn(), closed: vi.fn() }
  const transport = new Transport(credentials, 'Sam', callbacks, room, undefined, lastServerTime)
  const wire = channels.get(me)!
  const peers = (ids: string[]) => {
    wire.hostId = ids.includes(owner) ? owner : undefined
    wire.options.onPeers(ids)
  }
  function join(ids: string[]) {
    wire.online = true
    peers(ids)
    wire.options.onStatus('online')
  }
  function receive(from: string, data: Payload, seq: number, replay = false) {
    wire.options.onMessage({ from, host: from === owner, time: Date.now(), seq, data, replay })
  }
  function command(from: string, op: Operation, seq: number, id: string = crypto.randomUUID()) {
    receive(from, { type: 'op', id, op }, seq)
  }
  function request() {
    const latest = wire.sent.findLast((item) => item.type === 'request')
    if (!latest || latest.type !== 'request') throw new Error('Expected a snapshot request')
    return latest
  }
  function snapshot(from: string, room: Room, seq: number, token = request().token) {
    receive(from, { type: 'snapshot', token, room }, seq)
  }
  function tick(ms: number) {
    vi.advanceTimersByTime(ms)
    transport.tick()
  }
  function ops() {
    return wire.sent.flatMap((value) => (value.type === 'op' ? [value.op] : []))
  }
  return { wire, transport, callbacks, join, peers, receive, command, snapshot, request, tick, ops }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
})
afterEach(() => {
  channels.clear()
  vi.useRealTimers()
})

describe('snapshot recovery', () => {
  it('orders a live chat during recovery, ignores replay and keeps the deadline across reconnects', () => {
    const c = setup(one)
    c.join([owner, one])
    const snapshot = checkpoint()
    const chat = { type: 'chat', name: 'Host', text: 'Back soon' } as const
    c.receive(owner, chat, 101)
    c.snapshot(owner, snapshot, 102)
    expect(c.transport.room.idleSince).toBe(start)
    expect(c.transport.room.anchor).toEqual(snapshot.anchor)
    c.tick(1000)
    c.receive(owner, chat, 98, true)
    expect(c.transport.room.idleSince).toBe(start)
    c.receive(owner, { type: 'reaction', name: 'Host', text: '👏' }, 103)
    expect(c.transport.room.idleSince).toBe(start + 1000)
    c.wire.options.onStatus('offline')
    c.tick(5000)
    c.join([one])
    expect(c.transport.room.idleSince).toBe(start + 1000)
  })

  it('rejects a snapshot that postpones inactivity into the future', () => {
    const c = setup(one)
    c.join([owner, one])
    c.snapshot(owner, { ...checkpoint(), idleSince: start + 1 }, 101)
    expect(c.transport.ready).toBe(false)
    c.snapshot(owner, { ...checkpoint(), idleSince: start }, 102)
    expect(c.transport.ready).toBe(true)
  })

  it('reuses a request token, prefers the connected creator and exposes the fully reduced snapshot', () => {
    const c = setup(newcomer)
    c.join([owner, one, newcomer])
    const token = c.request().token
    c.tick(2_100)
    expect(c.request().token).toBe(token)
    c.snapshot(one, checkpoint(), 101)
    c.tick(300)
    expect(c.transport.ready).toBe(false)
    c.snapshot(owner, checkpoint(500), 102)
    c.snapshot(owner, checkpoint(), 103, crypto.randomUUID())
    const forged = checkpoint()
    forged.members[one]!.host = true
    c.snapshot(owner, forged, 104)
    expect(c.transport.ready).toBe(false)
    c.command(owner, { kind: 'seek', episode: 10, position: 420 }, 105)
    c.snapshot(owner, checkpoint(), 106, token)
    expect(c.transport.ready).toBe(true)
    expect(c.transport.room.anchor?.anchorMediaTime).toBe(420)
    expect(c.ops()).toEqual([{ kind: 'hello', name: 'Sam' }])
  })

  it('waits for survivors on owner reconnect and selects the latest revision without rolling back', () => {
    const c = setup(owner, checkpoint(130, true))
    c.join([owner, one, two])
    c.tick(4_000)
    expect(c.transport.ready).toBe(false)
    c.snapshot(one, checkpoint(110, true), 140)
    c.tick(300)
    expect(c.transport.ready).toBe(false)
    c.snapshot(one, checkpoint(145, true), 150)
    c.snapshot(two, checkpoint(151, false), 152)
    c.tick(300)
    expect(c.transport.room.rev).toBe(151)
    expect(c.transport.room.locked).toBe(false)
    expect(c.ops()).toEqual([
      { kind: 'hello', name: 'Sam' },
      { kind: 'lock', enabled: false },
    ])
  })

  it('rejects a fallback lock without a creator or expiry and never downgrades a candidate', () => {
    const c = setup(newcomer)
    c.join([one, newcomer])
    const invalid = checkpoint(100, true)
    delete invalid.members[owner]
    c.snapshot(one, invalid, 101)
    c.tick(300)
    expect(c.transport.ready).toBe(false)
    c.snapshot(one, checkpoint(105), 106)
    c.snapshot(one, checkpoint(103), 107)
    c.tick(300)
    expect(c.transport.room.rev).toBe(105)
  })

  it('retries an unacknowledged departure but stops when the missing peer returns', () => {
    const c = setup(owner, checkpoint())
    c.join([owner])
    c.peers([owner, one])
    c.tick(2_000)
    c.tick(2_000)
    expect(c.ops().filter((op) => op.kind === 'depart')).toEqual([
      { kind: 'depart', id: two },
      { kind: 'depart', id: two },
    ])
    c.peers([owner, one, two])
    c.tick(2_000)
    expect(c.ops().filter((op) => op.kind === 'depart')).toHaveLength(2)
  })

  it('prevents a dropped command on overflow from corrupting a later snapshot', () => {
    const c = setup(one)
    c.join([owner, one])
    const token = c.request().token
    for (let seq = 101; seq <= 229; seq++)
      c.command(owner, { kind: 'seek', position: seq, episode: 10 }, seq)
    expect(c.request().token).not.toBe(token)
    c.snapshot(owner, checkpoint(), 230, token)
    expect(c.transport.ready).toBe(false)
    c.snapshot(owner, checkpoint(229), 231)
    expect(c.transport.room.anchor?.anchorMediaTime).toBe(229)
  })

  it('checks a buffered departure against the roster when it arrived', () => {
    const c = setup(newcomer)
    c.join([owner, one, newcomer])
    c.peers([owner, newcomer])
    c.command(owner, { kind: 'depart', id: one }, 101)
    c.peers([owner, one, newcomer])
    c.command(one, { kind: 'hello', name: 'Reconnected' }, 102)
    c.snapshot(owner, checkpoint(), 103)
    expect(c.transport.room.members[one]).toMatchObject({ name: 'Reconnected', state: 'waiting' })
  })

  it('can recover every endpoint together only after all peers advertise their saved revisions', () => {
    const h = setup(owner, checkpoint(101))
    const g = setup(one, checkpoint(105))
    h.join([owner, one])
    g.join([owner, one])
    h.receive(one, g.request(), 106)
    g.receive(owner, h.request(), 107)
    h.tick(2_100)
    g.tick(0)
    expect(h.transport.ready).toBe(false)
    const offered = g.wire.sent.find((item) => item.type === 'snapshot')
    if (!offered || offered.type !== 'snapshot') throw new Error('Expected the latest saved copy')
    h.receive(one, offered, 108)
    h.tick(300)
    expect(h.transport.ready).toBe(true)
    expect(h.transport.room.rev).toBe(105)
    h.receive(one, g.request(), 109)
    const confirmed = h.wire.sent.find((item) => item.type === 'snapshot')
    if (!confirmed) throw new Error('Expected the creator to confirm the restored room')
    g.receive(owner, confirmed, 110)
    expect(g.transport.ready).toBe(true)
    expect(g.transport.room).toEqual(h.transport.room)
  })

  it('does not open an empty replacement room when a first-time guest loses the last responder', () => {
    const c = setup(newcomer)
    c.join([owner, newcomer])
    c.peers([newcomer])
    c.tick(2_100)
    expect(c.transport.ready).toBe(false)
    expect(c.callbacks.closed).toHaveBeenCalledOnce()
    expect(c.ops()).toHaveLength(0)
  })

  it('keeps replay for chat only, suppresses duplicates and never queues offline commands', () => {
    const c = setup(one, checkpoint())
    const item = { type: 'chat', name: 'Host', text: 'Ready?' } as const
    c.receive(owner, item, 99, true)
    c.receive(owner, item, 99, true)
    c.receive(owner, { type: 'reaction', name: 'Host', text: '❤️' }, 100, true)
    c.receive(
      owner,
      { type: 'op', id: crypto.randomUUID(), op: { kind: 'play', episode: 10 } },
      101,
      true,
    )
    expect(c.transport.chat.map((x) => x.text)).toEqual(['Ready?'])
    c.join([one])
    expect(c.transport.room.intent).toBe(false)
    c.wire.options.onStatus('offline')
    c.transport.dispatch({ kind: 'play', episode: 10 })
    c.join([one])
    expect(c.ops().map((op) => op.kind)).toEqual(['hello', 'hello'])
  })
})

describe('restoring the last surviving copy', () => {
  it('pauses the saved timeline at the checkpoint, excluding all time spent offline', () => {
    const room = checkpoint()
    room.intent = true
    room.anchor = { ...room.anchor!, playing: true, rate: 1.5, anchorServerTime: start - 21_000 }
    const c = setup(owner, room, start - 11_000)
    c.join([owner])
    expect(c.transport.ready).toBe(true)
    expect(c.transport.room).toMatchObject({
      intent: false,
      anchor: { playing: false, anchorMediaTime: 115, anchorServerTime: start - 11_000 },
    })
    expect(c.transport.lastServerTime).toBe(start)
    expect(c.callbacks.notice).toHaveBeenCalledWith(expect.stringContaining('paused'))
    expect(c.ops().map((op) => op.kind)).toEqual(['hello'])
  })

  it('persists quiet playback and keeps the checkpoint intact across sleep and disconnection', () => {
    const c = setup(owner, checkpoint())
    c.join([owner])
    c.command(owner, { kind: 'play', episode: 10 }, 101)
    c.callbacks.update.mockClear()
    c.tick(15_000)
    expect(c.transport.lastServerTime).toBe(start + 15_000)
    expect(c.callbacks.update).toHaveBeenCalledWith(c.transport.room)
    c.tick(60_000)
    c.wire.online = false
    c.wire.options.onStatus('offline')
    c.tick(90_000)
    expect(c.transport.lastServerTime).toBe(start + 15_000)
    c.join([owner])
    expect(c.transport.room).toMatchObject({
      intent: false,
      anchor: { playing: false, anchorMediaTime: 115 },
    })
  })

  it('retires a ten-minute-old checkpoint only after confirming nobody survived', () => {
    const c = setup(owner, checkpoint(), start - EMPTY_ROOM_MS)
    c.receive(one, { type: 'chat', name: 'Friend', text: 'Hello' }, 99, true)
    c.join([owner, one])
    c.tick(2_000)
    expect(c.callbacks.closed).not.toHaveBeenCalled()
    expect(c.transport.chat).toHaveLength(1)
    c.peers([owner])
    c.tick(2_000)
    expect(c.transport.ready).toBe(false)
    expect(c.callbacks.closed).toHaveBeenCalledOnce()
    expect(c.transport.room).toEqual(initialRoom())
    expect(c.transport.chat).toEqual([])
    expect(c.transport.lastServerTime).toBeUndefined()
  })

  it('prefers current live playback to an expired local copy when a friend remains', () => {
    const c = setup(owner, checkpoint(100, true), start - EMPTY_ROOM_MS - 1)
    c.join([owner, one])
    const state = checkpoint(180, true)
    state.intent = true
    state.anchor = { ...state.anchor!, playing: true }
    c.snapshot(one, state, 181)
    c.tick(250)
    expect(c.callbacks.closed).not.toHaveBeenCalled()
    expect(c.transport.ready).toBe(true)
    expect(c.transport.room).toEqual(state)
    expect(c.transport.lastServerTime).toBe(Date.now())
  })
})

describe('snapshot budgets and timed controls', () => {
  it('limits snapshot replies per requester without starving another friend', () => {
    const c = setup(owner, checkpoint())
    c.join([owner])
    c.peers([owner, one, two])
    const ask = (from: string, seq: number) =>
      c.receive(from, { type: 'request', token: crypto.randomUUID() }, seq)
    const replies = () => c.wire.sent.filter((message) => message.type === 'snapshot')
    ask(one, 101)
    ask(one, 102)
    ask(two, 103)
    expect(replies()).toHaveLength(2)
    c.tick(999)
    ask(one, 104)
    expect(replies()).toHaveLength(2)
    c.tick(1)
    ask(one, 105)
    expect(replies()).toHaveLength(3)
  })

  it('drops a delayed control on every replica using only the signed send time and relay timestamp', () => {
    const c = setup(owner, checkpoint())
    const g = setup(one)
    c.join([owner])
    c.peers([owner, one, two])
    g.join([owner, one, two])
    g.snapshot(owner, c.transport.room, 101)
    const hello = c.wire.sent[0]!
    c.receive(owner, hello, 102)
    g.receive(owner, hello, 102)
    c.transport.dispatch({ kind: 'seek', episode: 10, position: 500 })
    const seek = c.wire.sent.at(-1)!
    expect(seek).toMatchObject({ type: 'op', sentAt: start })
    c.tick(5_001)
    c.receive(owner, seek, 103)
    g.receive(owner, seek, 103)
    expect(c.transport.room.anchor?.anchorMediaTime).toBe(100)
    expect(g.transport.room).toEqual(c.transport.room)
    expect(c.callbacks.notice).toHaveBeenCalledWith(expect.stringContaining('delayed control'))
    expect(g.callbacks.notice).not.toHaveBeenCalled()
    g.command(owner, { kind: 'seek', episode: 10, position: 250 }, 104)
    expect(g.transport.room.anchor?.anchorMediaTime).toBe(250)
  })

  it('requires a fast and accurate self-echo before stamping controls on each connection', () => {
    const c = setup(owner, checkpoint())
    c.join([owner])
    c.peers([owner, one, two])
    const seek = () => {
      c.transport.dispatch({ kind: 'seek', episode: 10, position: 320 })
      const op = c.wire.sent.at(-1)
      if (!op || op.type !== 'op') throw new Error('Expected a seek')
      return op
    }
    const hello = c.wire.sent[0]!
    c.tick(1_200)
    c.receive(owner, hello, 101)
    const slow = seek()
    expect(slow.sentAt).toBeUndefined()
    c.receive(owner, slow, 102)
    expect(seek().sentAt).toBe(Date.now())
    c.wire.online = false
    c.wire.options.onStatus('offline')
    c.join([owner])
    expect(seek().sentAt).toBeUndefined()
  })
})

describe('ordered departures and host authority', () => {
  it('removes a missing owner after grace, then releases the lock only on a second ordered departure', () => {
    const c = setup(one, checkpoint(100, true))
    c.join([one])
    c.peers([newcomer, one, two])
    expect(c.transport.leader).toBe(one)
    c.tick(1_999)
    expect(c.ops()).toHaveLength(1)
    c.tick(1)
    expect(c.ops().at(-1)).toEqual({ kind: 'depart', id: owner })
    c.command(two, { kind: 'depart', id: owner }, 101)
    expect(c.transport.room.members[owner]).toBeDefined()
    c.command(one, { kind: 'depart', id: owner }, 102)
    expect(c.transport.room.members[owner]).toBeUndefined()
    expect(c.transport.room.locked).toBe(true)
    expect(c.transport.room.hostAbsentSince).toBe(Date.now())
    c.tick(MAX_MISSING_MS - 1)
    c.command(one, { kind: 'depart', id: owner }, 103)
    expect(c.transport.room.locked).toBe(true)
    c.tick(1)
    expect(c.ops().filter((op) => op.kind === 'depart')).toHaveLength(2)
    expect(c.transport.room.locked).toBe(true)
    c.command(one, { kind: 'depart', id: owner }, 104)
    expect(c.transport.room.locked).toBe(false)
    expect(c.transport.room.hostAbsentSince).toBeUndefined()
  })

  it('uses the original deadline after a coordinator change or late join', () => {
    const state = checkpoint(100, true)
    delete state.members[owner]
    state.hostAbsentSince = start - 25_000
    const c = setup(two, state)
    c.join([two])
    c.peers([one, two])
    c.tick(4_900)
    expect(c.ops()).toHaveLength(1)
    c.peers([two])
    c.tick(100)
    expect(c.ops().at(-1)).toEqual({ kind: 'depart', id: owner })
  })

  it('cancels a pending release when the creator reconnects, including delayed departures', () => {
    const c = setup(one, checkpoint(100, true))
    c.join([one])
    c.peers([one, two])
    c.tick(2_001)
    c.command(one, { kind: 'depart', id: owner }, 101)
    c.tick(MAX_MISSING_MS)
    c.peers([owner, one, two])
    c.command(one, { kind: 'depart', id: owner }, 102)
    expect(c.transport.room.locked).toBe(true)
    c.command(owner, { kind: 'hello', name: 'Host' }, 103)
    expect(c.transport.room.hostAbsentSince).toBeUndefined()
    c.command(one, { kind: 'lock', enabled: false }, 104)
    expect(c.transport.room.locked).toBe(true)
    c.command(owner, { kind: 'leave' }, 105)
    expect(c.transport.room.locked).toBe(false)
  })

  it('deduplicates commands by sender and operation identity, preserving other viewers’ clicks', () => {
    const c = setup(one, checkpoint())
    c.join([one])
    c.peers([one, two])
    const id = crypto.randomUUID()
    c.command(one, { kind: 'play', episode: 10 }, 101, id)
    c.command(one, { kind: 'pause', episode: 10 }, 102, id)
    expect(c.transport.room.intent).toBe(true)
    c.command(two, { kind: 'pause', episode: 10 }, 103, id)
    expect(c.transport.room.intent).toBe(false)
  })
})
