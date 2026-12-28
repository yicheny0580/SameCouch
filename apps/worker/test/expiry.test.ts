import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Wrangler's local runtime runs outside Vitest's clock. Exercise the real room
// callbacks against the socket attachments a waking Durable Object receives.
// relay.test.ts covers real upgrades, admission and guest rejection after close.
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env = { SAMECOUCH_LOCAL: '1' },
    ) {}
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
  Room: new (
    ctx: {
      getWebSockets: () => Socket[]
      blockConcurrencyWhile?: (task: () => Promise<void>) => Promise<void>
    },
    env?: Record<string, unknown>,
  ) => {
    webSocketMessage(socket: Socket, input: string): Promise<void>
    webSocketClose(socket: Socket): Promise<void>
    webSocketError(socket: Socket): Promise<void>
  }
}>('../src/index.ts')

const ping = JSON.stringify({ type: 'ping', id: 1 })
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
})
afterEach(() => vi.useRealTimers())

describe('event-driven relay expiry', () => {
  it('checks expiry and changed membership after hibernation before relaying', async () => {
    const revision = 'a'.repeat(64)
    const env = {
      SAMECOUCH_ACCESS: JSON.stringify({
        revision,
        audience: 'c'.repeat(64),
        hostname: 'relay.example.invalid',
        listing: 'a'.repeat(32),
        emails: ['one@example.invalid'],
      }),
    }
    function member(id: string, policy: string, remaining: number) {
      const ws = new Socket(id)
      ws.serializeAttachment(
        JSON.stringify({
          ...JSON.parse(ws.deserializeAttachment()),
          lease: { revision: policy, until: Date.now() + remaining },
        }),
      )
      return ws
    }
    const active = member('active', revision, 10_000)
    const expired = member('expired', revision, 500)
    const stale = member('stale', 'b'.repeat(64), 10_000)
    const priorDeployment = new Socket('legacy')
    vi.advanceTimersByTime(500)
    const room = new Room({ getWebSockets: () => [priorDeployment, expired, stale, active] }, env)
    await room.webSocketMessage(active, ping)
    for (const ws of [expired, stale, priorDeployment]) {
      expect(ws.close).toHaveBeenCalledExactlyOnceWith(4001, 'Sign in again')
      expect(ws.send).not.toHaveBeenCalled()
    }
    expect(active.send).toHaveBeenCalledWith(JSON.stringify({ type: 'peers', peers: ['active'] }))
    vi.advanceTimersByTime(9500)
    active.send.mockClear()
    await room.webSocketMessage(active, ping)
    expect(active.close).toHaveBeenCalledWith(4001, 'Sign in again')
    expect(active.send).not.toHaveBeenCalled()
  })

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

  it.each(['message', 'close', 'error', 'database failure'])(
    'checks all due recipients before a %s event',
    async (event) => {
      const permitted = crypto.randomUUID()
      const revoked = crypto.randomUUID()
      function member(name: string, session: string) {
        const ws = new Socket(name)
        ws.serializeAttachment(
          JSON.stringify({
            ...JSON.parse(ws.deserializeAttachment()),
            lease: {
              revision: 'd1',
              session,
              checkAt: Date.now() + 30_000,
              until: Date.now() + 120_000,
            },
          }),
        )
        return ws
      }
      const first = member('first', revoked)
      const second = member('second', revoked)
      const active = member('active', permitted)
      const departing = member('leaving', permitted)
      const all = vi.fn(async () => {
        if (event === 'database failure') throw new Error('unavailable')
        return { results: [{ session: permitted, until: Date.now() + 60_000 }] }
      })
      const bind = vi.fn((..._args: unknown[]) => ({ all }))
      const env = {
        SAMECOUCH_AUTH_MODE: 'hybrid',
        SAMECOUCH_IDENTITY: JSON.stringify({
          hostname: 'relay.example.invalid',
          listing: 'a'.repeat(32),
          clientId: 'test.apps.googleusercontent.com',
          clientSecret: 'fixture-token',
          owner: 'owner@example.invalid',
          adminAudience: 'e'.repeat(64),
        }),
        MEMBERS: { prepare: () => ({ bind }) },
      }
      const ctx = {
        getWebSockets: () => [first, second, active, departing],
        blockConcurrencyWhile: (task: () => Promise<void>) => task(),
      }
      const room = new Room(ctx, env)
      vi.advanceTimersByTime(29_999)
      await room.webSocketMessage(active, ping)
      expect(all).not.toHaveBeenCalled()
      active.send.mockClear()
      vi.advanceTimersByTime(1)
      const awake = new Room(ctx, env)
      if (event === 'close') await awake.webSocketClose(departing)
      else if (event === 'error') await awake.webSocketError(departing)
      else await awake.webSocketMessage(active, ping)
      expect(all).toHaveBeenCalledTimes(1)
      expect(bind).toHaveBeenCalledWith(Date.now(), Date.now(), revoked, permitted)
      for (const ws of [first, second]) {
        expect(ws.close).toHaveBeenCalledExactlyOnceWith(4001, 'Sign in again')
        expect(ws.send).not.toHaveBeenCalled()
      }
      if (event === 'database failure') {
        expect(active.close).toHaveBeenCalledExactlyOnceWith(4001, 'Sign in again')
        expect(active.send).not.toHaveBeenCalled()
      } else {
        expect(active.close).not.toHaveBeenCalled()
        expect(active.send).toHaveBeenCalled()
        expect(JSON.stringify(active.send.mock.calls)).not.toMatch(/first|second/)
        await awake.webSocketMessage(active, ping)
        expect(all).toHaveBeenCalledTimes(1)
      }
    },
  )

  it('erases replay on the final close and ignores duplicate close and late message callbacks', async () => {
    const last = new Socket('last')
    const room = new Room({ getWebSockets: () => [last] })
    await room.webSocketClose(last)
    expect(last.state).toEqual({ kind: 'retired' })
    await room.webSocketClose(last)
    await room.webSocketMessage(last, ping)
    expect(last.close).toHaveBeenCalledExactlyOnceWith(1000, 'Disconnected')
    expect(last.send).not.toHaveBeenCalled()
  })
})
