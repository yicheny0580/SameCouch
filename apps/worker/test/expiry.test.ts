import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Wrangler's local runtime runs outside Vitest's clock. Exercise the real room
// callbacks against the socket attachments a waking Durable Object receives.
// relay.test.ts covers real upgrades, admission and guest rejection after close.
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(readonly ctx: unknown) {}
  },
}))

class Socket {
  readonly readyState = WebSocket.OPEN
  readonly close = vi.fn<(code: number, reason: string) => void>()
  readonly send = vi.fn<(data: string) => void>()
  private attachment: string

  constructor(memberId?: string) {
    const seen = Date.now()
    this.attachment = JSON.stringify(
      memberId
        ? { kind: 'member', id: memberId, seen, tokens: 60, seq: 1, history: [{ seq: 1 }] }
        : { kind: 'pending', seen },
    )
  }

  serializeAttachment(value: string) {
    this.attachment = value
  }

  deserializeAttachment() {
    return this.attachment
  }

  get state(): unknown {
    return JSON.parse(this.attachment)
  }
}

const { Room } = await vi.importActual<{
  Room: new (ctx: { getWebSockets: () => Socket[] }) => {
    webSocketMessage(socket: Socket, input: string): Promise<void>
    webSocketClose(socket: Socket): void
  }
}>('../src/index.ts')

const ping = JSON.stringify({ type: 'ping', id: 1 })
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
})
afterEach(() => vi.useRealTimers())

describe('event-driven relay expiry', () => {
  it('retires an unfinished handshake only on activity after 15 seconds', async () => {
    const member = new Socket('member')
    const pending = new Socket()
    const room = new Room({ getWebSockets: () => [pending, member] })
    vi.advanceTimersByTime(15_000)
    await room.webSocketMessage(member, ping)
    expect(pending.close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(pending.close).not.toHaveBeenCalled()
    await room.webSocketMessage(member, ping)
    expect(pending.close).toHaveBeenCalledExactlyOnceWith(4001, 'Session timed out')
    expect(pending.state).toEqual({ kind: 'retired' })
    expect(member.close).not.toHaveBeenCalled()
    expect(member.send).toHaveBeenCalledTimes(2)
  })

  it('retains heartbeats across wakeups and prunes a silent member only after 65 seconds', async () => {
    const active = new Socket('active')
    const silent = new Socket('silent')
    const ctx = { getWebSockets: () => [silent, active] }
    const room = new Room(ctx)
    vi.advanceTimersByTime(65_000)
    await room.webSocketMessage(active, ping)
    expect(silent.close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(silent.close).not.toHaveBeenCalled()

    const awake = new Room(ctx)
    await awake.webSocketMessage(active, ping)
    expect(silent.close).toHaveBeenCalledExactlyOnceWith(4001, 'Session timed out')
    expect(silent.state).toEqual({ kind: 'retired' })
    expect(active.send).toHaveBeenCalledWith(JSON.stringify({ type: 'peers', peers: ['active'] }))
    expect(active.close).not.toHaveBeenCalled()
    expect(active.state).toMatchObject({ kind: 'member', history: [{ seq: 1 }] })

    // A stale socket's own late ping must not revive it or deliver a pong.
    vi.advanceTimersByTime(65_001)
    active.send.mockClear()
    await awake.webSocketMessage(active, ping)
    expect(active.close).toHaveBeenCalledExactlyOnceWith(4001, 'Session timed out')
    expect(active.state).toEqual({ kind: 'retired' })
    expect(active.send).not.toHaveBeenCalled()
  })

  it('erases replay on the final close and ignores duplicate close and late message callbacks', async () => {
    const last = new Socket('last')
    const room = new Room({ getWebSockets: () => [last] })
    room.webSocketClose(last)
    expect(last.state).toEqual({ kind: 'retired' })
    room.webSocketClose(last)
    await room.webSocketMessage(last, ping)
    expect(last.close).toHaveBeenCalledExactlyOnceWith(1000, 'Disconnected')
    expect(last.send).not.toHaveBeenCalled()
  })
})
