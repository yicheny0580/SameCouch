import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Credentials, RoomOptions } from '@samecouch/protocol'
import type * as Protocol from '@samecouch/protocol'
import type { Operation, Payload } from '@samecouch/protocol/messages'
import { EMPTY_ROOM_MS } from '@samecouch/sync-core/room'
import { keyFor, type Input, type Output, type Player, type RouterMessage } from '../shared'
import type { Report } from '../types'
import { Session } from './session'

vi.hoisted(() => {
  vi.stubGlobal('SAMECOUCH_RELAY', 'ws://localhost:8787')
})
vi.mock('@samecouch/protocol', async (original) => ({
  ...(await original<typeof Protocol>()),
  inviteUrl: () => 'http://localhost:4173/j/invite',
  get RoomClient() {
    return Connection
  },
}))

const owner = 'A'.repeat(22),
  friend = 'B'.repeat(22)
const page = 'https://video.example/episode/1'
const next = 'https://video.example/episode/2'
const video: Player = {
  page,
  mediaId: 'web:' + page,
  tabId: 2,
  frameId: 1,
  documentId: 'doc-1',
  videoId: 'movie',
  label: 'First',
  score: 64,
  duration: 204,
  time: 40,
  rate: 1,
  paused: false,
}
const credentials: Credentials = {
  key: '',
  roomId: 'one',
  owner: '',
  host: true,
  peerId: owner,
  privateKey: '',
  publicKey: '',
}

let wire: Connection
class Connection {
  readonly sent: Operation[] = []
  requestToken?: string
  readonly creatorId = owner
  online = true
  seq = 0
  constructor(readonly callbacks: RoomOptions) {}
  now() {
    return Date.now()
  }
  send(payload: Payload) {
    if (payload.type === 'op') this.sent.push(payload.op)
    if (payload.type === 'request') this.requestToken = payload.token
    return Promise.resolve()
  }
  disconnect() {
    this.online = false
    this.callbacks.onStatus('offline')
  }
  connect = vi.fn()
  start() {
    this.callbacks.onStatus('connecting')
    this.online = true
    this.callbacks.onPeers([owner])
    this.callbacks.onStatus('online')
  }
  deliver(op: Operation, from = owner) {
    this.callbacks.onMessage({
      host: from === owner,
      seq: ++this.seq,
      from,
      replay: false,
      time: this.now(),
      data: { type: 'op', id: crypto.randomUUID(), op },
    })
  }
  acknowledge() {
    for (let count = 0; this.sent.length; count++) {
      if (count > 24) throw new Error('An echoed operation started another command cycle')
      this.deliver(this.sent.shift()!)
    }
  }
  close() {
    this.online = false
  }
}
beforeEach(() => {
  vi.stubGlobal('SAMECOUCH_JOIN', 'http://localhost:4173')
  vi.useFakeTimers()
  vi.setSystemTime(1800000000000)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function simulated(session: Session): Connection {
  const client: unknown = session.transport.client
  if (!(client instanceof Connection)) throw new Error('Expected a simulated connection')
  return client
}
function setup() {
  const route = vi.fn<(message: RouterMessage) => void>()
  const leave = vi.fn()
  const session = new Session(credentials, 'Ana', {
    route,
    leave,
    claim: (id) => id !== 33,
    changed: vi.fn(),
  })
  wire = simulated(session)
  wire.start()
  wire.acknowledge()
  session.selection.bind(video)
  wire.acknowledge()
  const episode = session.room.episode
  function report(values: Partial<Report> = {}) {
    const selected = session.selection.current
    if (!selected) throw new Error('Missing active video')
    const last = route.mock.calls.findLast(
      ([m]) => m.type === 'driver' && m.message.type === 'sync',
    )?.[0]
    session.report(selected, {
      holdRev:
        last?.type === 'driver' && last.message.type === 'sync' ? last.message.holdRev : undefined,
      generation: selected.generation,
      episode: session.room.episode,
      videoId: selected.videoId,
      state: 'ready',
      time: 40,
      rate: 1,
      ...values,
    })
  }
  report()
  wire.acknowledge()
  function tick(ms: number) {
    vi.advanceTimersByTime(ms)
    session.tick()
    wire.acknowledge()
  }
  function peer() {
    wire.callbacks.onPeers([owner, friend])
    wire.deliver({ kind: 'hello', name: 'Ben' }, friend)
    wire.deliver({ kind: 'presence', episode, state: 'ready' }, friend)
  }
  function proposed() {
    session.handle({ type: 'tab', tabId: 2, event: 'visible', page: next })
    session.handle({
      type: 'frame',
      source: { tabId: 2, frameId: 1, documentId: 'doc-1' },
      tab: { tabId: 2, page: next, title: 'Second' },
      message: {
        type: 'candidates',
        to: 'sw',
        videos: [{ ...video, mediaId: 'web:' + next, videoId: 'second', time: 0 }],
      },
    })
    vi.advanceTimersByTime(300)
  }
  return { session, route, episode, leave, report, tick, peer, proposed }
}

describe('following explicit host shares', () => {
  function guest() {
    const host = setup()
    host.peer()
    const snapshot = host.session.room
    const route = vi.fn<(message: RouterMessage) => void>()
    const member = { ...credentials, host: false, peerId: friend }
    const effects = { route, claim: () => true, leave: vi.fn(), changed: vi.fn() }
    const session = new Session(member, 'Ben', effects)
    const client = simulated(session)
    client.seq = snapshot.rev
    client.callbacks.onPeers([owner, friend])
    client.callbacks.onStatus('online')
    client.callbacks.onMessage({
      from: owner,
      host: true,
      seq: ++client.seq,
      time: Date.now(),
      replay: false,
      data: { type: 'snapshot', token: client.requestToken!, room: snapshot },
    })
    client.sent.length = 0
    session.selection.bind(video)
    function share(from = owner, destination = next) {
      client.deliver(
        {
          kind: 'media',
          episode: session.room.episode,
          position: 12,
          playing: true,
          rate: 1,
          media: {
            mediaId: 'web:' + destination,
            mediaUrl: destination,
            duration: 204,
            title: 'New video',
          },
        },
        from,
      )
    }
    const changes = () => route.mock.calls.flatMap(([m]) => (m.type === 'follow-host' ? [m] : []))
    return { session, effects, member, client, share, changes }
  }

  it('is a local opt-in for one guest session, distinct from sharing the next episode', async () => {
    const { session, member, effects, client, share, changes } = guest()
    expect(session.view().followHost).toBe(false)
    await session.action({ action: 'follow-host', on: true })
    expect(session.view().follow).toBe(false)
    expect(client.sent).toHaveLength(0)
    const saved = session.save()
    expect(saved.room).not.toHaveProperty('followHost')
    expect(new Session(member, 'Ben', effects, saved).view().followHost).toBe(true)
    expect(new Session(member, 'Ben', effects).view().followHost).toBe(false)
    share()
    expect(changes()).toEqual([
      {
        to: 'router',
        type: 'follow-host',
        roomId: 'one',
        tabId: 2,
        previous: page,
        mediaId: 'web:' + next,
        episode: session.room.episode,
      },
    ])
    expect(session.view().opening).toBe(true)
    await session.action({ action: 'follow-host', on: false })
    session.handle({ type: 'tab', tabId: 2, event: 'visible', page: next })
    expect(session.view().scanTab).toBeUndefined()
    expect(session.view().opening).toBe(false)
  })

  it.each([
    'default',
    'series',
    'guest',
    'closed',
    'discarded',
    'reloading',
    'moved',
    'detached',
    'picker',
    'stale',
    'replay',
  ] as const)('does not navigate for %s', async (reason) => {
    const { session, client, share, changes } = guest()
    if (reason === 'series') await session.action({ action: 'follow', on: true })
    else if (reason !== 'default') await session.action({ action: 'follow-host', on: true })
    let from = owner
    if (reason === 'guest') {
      from = 'C'.repeat(22)
      client.callbacks.onPeers([owner, friend, from])
      client.deliver({ kind: 'hello', name: 'Ana' }, from)
    }
    if (reason === 'closed' || reason === 'discarded' || reason === 'reloading')
      session.handle({ type: 'tab', tabId: 2, event: reason })
    if (reason === 'moved')
      session.handle({ type: 'tab', tabId: 2, event: 'visible', page: 'https://other.example/' })
    if (reason === 'detached') await session.action({ action: 'detach' })
    if (reason === 'picker') await session.action({ action: 'pick', tabId: 4 })
    if (reason === 'replay' || reason === 'stale') {
      client.callbacks.onMessage({
        from: owner,
        host: true,
        seq: ++client.seq,
        time: Date.now(),
        replay: reason === 'replay',
        data: {
          type: 'op',
          id: crypto.randomUUID(),
          op: {
            kind: 'media',
            episode: reason === 'stale' ? 0 : session.room.episode,
            media: { mediaId: 'web:' + next, mediaUrl: next, duration: 204, title: 'Old' },
            position: 3,
            rate: 1,
            playing: true,
          },
        },
      })
      expect(session.view().selected?.page).toBe(page)
    } else share(from)
    expect(changes()).toEqual([])
  })

  it('keeps a followed video pending until the late player arrives', async () => {
    const { session, share, effects } = guest()
    await session.action({ action: 'follow-host', on: true })
    share()
    session.handle({ type: 'tab', tabId: 2, event: 'visible', page: next })
    vi.advanceTimersByTime(12_000)
    expect(session.view()).toMatchObject({ opening: true, searching: true })
    expect(session.view().notice).toMatch(/Start the video/)
    await session.action({ action: 'reopen', episode: session.room.episode })
    expect(effects.route.mock.calls.some(([m]) => m.type === 'open')).toBe(false)
    session.selection.found(
      { tabId: 2, frameId: 0, documentId: 'late' },
      { tabId: 2, page: next, title: 'Second' },
      [{ ...video, mediaId: 'web:' + next }],
    )
    vi.advanceTimersByTime(250)
    expect(session.view().opening).toBe(false)
    expect(session.view().selected?.page).toBe(next)
  })

  it('keeps only the latest destination and ignores an obsolete failure', async () => {
    const { session, share, changes } = guest()
    await session.action({ action: 'follow-host', on: true })
    share()
    const episode = session.room.episode
    session.handle({ type: 'tab', tabId: 2, event: 'visible', page: next })
    share(owner, 'https://video.example/episode/3')
    expect(changes()).toHaveLength(2)
    const failure = { type: 'follow-failed', roomId: session.id, tabId: 2, episode } as const
    session.handle(failure)
    expect(session.view().opening).toBe(true)
    session.handle({ ...failure, episode: session.room.episode })
    expect(session.view().opening).toBe(false)
    expect(session.view().reopenHost).toBe('video.example')
  })
})

describe('room-to-player coordination', () => {
  it('rejects stale controls after close, rebind, or episode change, even with a ready room snapshot', async () => {
    const { session, episode, report } = setup()
    const target = { generation: session.selection.current!.generation, episode }
    const controls = async (binding: typeof target) => {
      await session.action({ action: 'play', target: binding })
      await session.action({ action: 'pause', target: binding })
      await session.action({ action: 'seek', value: 18, target: binding })
      await session.action({ action: 'skip', value: 10, target: binding })
      await session.action({ action: 'rate', value: 2, target: binding })
      expect(wire.sent.filter((op) => op.kind !== 'presence')).toEqual([])
    }
    session.handle({ type: 'tab', tabId: video.tabId, event: 'closed' })
    await controls(target)
    session.selection.bind({ ...video, documentId: 'replacement' })
    const current = { generation: session.selection.current!.generation, episode }
    expect(current.generation).not.toBe(target.generation)
    report({ state: 'buffering' })
    expect(session.view().playbackReady).toBe(false)
    await controls(current)
    report()
    expect(session.view().playbackReady).toBe(true)
    await controls(target)
    await controls({ ...current, episode: episode + 1 })
    await session.action({ action: 'skip', value: 10, target: current })
    expect(wire.sent.at(-1)).toEqual({ kind: 'skip', episode, delta: 10 })
  })

  it('only requests a local start and ignores its confirmation after a newer room command', async () => {
    const { session, peer, episode, report, route } = setup()
    peer()
    wire.deliver({ kind: 'pause', episode }, friend)
    const anchorRev = session.room.anchor!.rev
    const target = { generation: session.selection.current!.generation, episode }
    await session.action({ action: 'play', target })
    expect(route.mock.lastCall?.[0]).toMatchObject({
      type: 'driver',
      message: { type: 'sync', startHere: true, playing: false, anchorRev },
    })
    expect(wire.sent).toEqual([])
    wire.deliver({ kind: 'seek', episode, position: 105 }, friend)
    report({ action: 'play', anchorRev })
    expect(wire.sent).toEqual([])
    report({ action: 'play', anchorRev: session.room.anchor!.rev })
    expect(wire.sent).toEqual([{ kind: 'play', episode }])
  })

  it('a delayed site grant can resume only the matching open tab, page and episode', async () => {
    const { session, route, episode } = setup()
    session.handle({ type: 'tab', tabId: video.tabId, event: 'closed' })
    async function open() {
      await session.action({ action: 'reopen', episode })
      const result = route.mock.lastCall?.[0]
      if (result?.type !== 'open') throw new Error('Expected the shared video to open')
      session.handle({ type: 'opened', roomId: session.id, request: result.request, tabId: 21 })
      expect(session.view().accessOrigin).toBeUndefined()
      vi.advanceTimersByTime(1300)
      expect(session.view().accessOrigin).toBe(new URL(page).origin)
    }
    const grant = { action: 'check-video-tab', tabId: 21, episode, page: 'web:' + page } as const
    const scans = () => route.mock.calls.filter(([m]) => m.type === 'inject' && m.tabId === 21)
    await open()
    await session.action({ ...grant, tabId: 22 })
    await session.action({ ...grant, episode: episode + 1 })
    expect(session.view().opening).toBe(true)
    await session.action({ action: 'cancel-scan' })
    await session.action(grant)
    expect(session.view().opening).toBe(false)
    await open()
    await session.action({ ...grant, page: 'web:' + next })
    expect(scans()).toHaveLength(0)
    expect(session.view().opening).toBe(false)
    await open()
    await session.action(grant)
    await session.action(grant)
    expect(scans()).toHaveLength(1)
    expect(session.view().accessOrigin).toBeUndefined()
    expect(session.view().searching).toBe(true)
    const frame = 'https://player.example/*'
    session.selection.permissions(21, [frame])
    await session.action({ ...grant, frame, page: 'web:' + next })
    await session.action({ ...grant, frame, tabId: 22 })
    await session.action({ ...grant, frame: 'https://other.example/*' })
    expect(scans()).toHaveLength(1)
    await session.action({ ...grant, frame })
    await session.action({ ...grant, frame })
    expect(scans()).toHaveLength(2)
    expect(session.view().opening).toBe(true)
    session.selection.permissions(21, [frame])
    await session.action({ action: 'cancel-scan' })
    await session.action({ ...grant, frame })
    expect(scans()).toHaveLength(2)
  })

  it('keeps playback strain private and scopes a local catch-up to the current player', async () => {
    const { session, report, route, episode } = setup()
    const generation = session.selection.current!.generation
    const match = { action: 'match-time', generation, episode } as const
    const jumps = () =>
      route.mock.calls.filter(
        ([m]) => m.type === 'driver' && m.message.type === 'sync' && m.message.matchTime,
      )
    report({ syncIssue: 'slow' })
    expect(session.view().syncIssue).toBe('slow')
    expect(session.save()).not.toHaveProperty('syncIssue')
    await session.action(match)
    report({ syncIssue: 'drifted' })
    await session.action({ ...match, generation: generation + 1 })
    await session.action({ ...match, episode: episode + 1 })
    expect(jumps()).toHaveLength(0)
    await session.action(match)
    expect(jumps()).toHaveLength(1)
    report()
    await session.action(match)
    expect(jumps()).toHaveLength(1)
    expect(session.view().syncIssue).toBeUndefined()
    expect(wire.sent).toHaveLength(0)
  })

  it('sends only the local outline command for a picker preview', async () => {
    const { session } = setup()
    const send = vi.fn<(value: Output) => void>()
    vi.stubGlobal('postMessage', send)
    vi.stubGlobal('onmessage', null)
    await import('./engine')
    const receive: ((event: MessageEvent<Input>) => void) | null = globalThis.onmessage
    const relay = (data: Input) => receive?.(new MessageEvent('message', { data }))
    relay({ type: 'restore', sessions: [session.save()] })
    const panel = { to: 'sw', type: 'panel', roomId: session.id } as const
    relay({ ...panel, intent: { action: 'pick', tabId: video.tabId } })
    relay({
      type: 'frame',
      source: video,
      tab: { tabId: video.tabId, page, title: 'First' },
      message: { to: 'sw', type: 'candidates', videos: [video] },
    })
    await vi.advanceTimersByTimeAsync(120)
    send.mockClear()
    relay({ ...panel, intent: { action: 'highlight', player: keyFor(video) } })
    await vi.advanceTimersByTimeAsync(120)
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'driver',
        message: { to: 'driver', type: 'highlight', videoId: video.videoId },
      }),
    )
  })

  it('ignores a failed document check after selecting a replacement', () => {
    const { session, route } = setup()
    const scan = {
      type: 'tab',
      event: 'scan',
      tabId: video.tabId,
      documentId: video.documentId,
    } as const
    session.handle(scan)
    expect(route).toHaveBeenLastCalledWith({
      to: 'router',
      type: 'inject',
      tabId: video.tabId,
      roomId: session.id,
    })
    session.selection.bind({ ...video, documentId: 'fresh' })
    route.mockClear()
    session.handle(scan)
    expect(route).not.toHaveBeenCalled()
  })

  it('does not restart the two-second grace or thirty-second wait when the host previews and refreshes', () => {
    const { session, peer, tick, episode } = setup()
    peer()
    function browse(path: string) {
      session.handle({ type: 'tab', tabId: video.tabId, event: 'reloading' })
      session.handle({
        type: 'tab',
        tabId: video.tabId,
        event: 'visible',
        page: 'https://watch.example/' + path,
      })
    }
    browse('first')
    tick(1800)
    browse('second')
    tick(200)
    expect(session.room.anchor?.playing).toBe(true)
    tick(1)
    expect(session.self?.state).toBe('missing')
    expect(session.room.anchor?.playing).toBe(false)
    tick(15_000)
    browse('second')
    tick(14_998)
    browse('third')
    expect(session.room.anchor?.playing).toBe(false)
    tick(2)
    expect(session.self?.state).toBe('away')
    expect(session.room.episode).toBe(episode)
    expect(session.room.anchor).toMatchObject({ mediaId: video.mediaId, playing: true })
  })

  it('closes the picker without restarting the room when the checked player is selected again', async () => {
    const { session, episode, peer } = setup()
    peer()
    const original = session.view().selected
    const report = () =>
      session.handle({
        type: 'frame',
        source: video,
        tab: { tabId: video.tabId, page, title: 'First' },
        message: { to: 'sw', type: 'candidates', videos: [video] },
      })
    for (const share of [true, false]) {
      await session.action({ action: 'pick', tabId: video.tabId })
      report()
      await session.action({ action: 'select', player: keyFor(video), episode, share })
      report()
      wire.acknowledge()
      expect(session.room.episode).toBe(episode)
      expect(session.view().selected?.generation).toBe(original?.generation)
      expect(session.view().picking).toBe(false)
      expect(session.room.members[friend]?.state).toBe('ready')
    }
  })

  it('does not inherit a different player on a multi-video page when a peer shares again', () => {
    const { session, peer, episode, route } = setup()
    peer()
    session.handle({
      type: 'frame',
      source: video,
      tab: { tabId: 2, page, title: 'Two videos' },
      message: {
        to: 'sw',
        type: 'candidates',
        videos: [video, { ...video, videoId: 'second' }],
      },
    })
    route.mockClear()
    wire.deliver(
      {
        kind: 'media',
        episode,
        media: { mediaId: video.mediaId, mediaUrl: page, title: 'Two videos', duration: 204 },
        position: 5,
        rate: 1,
        playing: true,
      },
      friend,
    )
    expect(session.view().selected).toBeUndefined()
    expect(route.mock.calls.some(([m]) => m.type === 'driver' && m.message.type === 'sync')).toBe(
      false,
    )
  })

  it('does not leave a phantom active player if the target closes before the share is accepted', async () => {
    const { session, episode, tick } = setup()
    await session.action({ action: 'detach' })
    wire.acknowledge()
    await session.action({ action: 'share', episode, tabId: 7 })
    const scan = () =>
      session.handle({
        type: 'frame',
        source: { tabId: 7, documentId: 'new', frameId: 0 },
        tab: { tabId: 7, page: next, title: 'Second' },
        message: { type: 'candidates', to: 'sw', videos: [video] },
      })
    scan()
    vi.advanceTimersByTime(250)
    scan()
    expect(wire.sent.at(-1)?.kind).toBe('media')
    expect(session.view().sharing).toBe(true)
    session.handle({ type: 'tab', tabId: 7, event: 'closed' })
    wire.acknowledge()
    expect(session.view().selected).toBeUndefined()
    tick(2100)
    expect(session.room.anchor?.playing).toBe(false)
    expect(session.room.emptySince).not.toBeNull()
  })

  it('does not send the new clock to the old video when a chosen player stops loading before acceptance', async () => {
    const { session, episode, route } = setup()
    await session.action({ action: 'share', episode, tabId: 7 })
    const report = (usable: boolean) =>
      session.handle({
        type: 'frame',
        source: { tabId: 7, documentId: 'new', frameId: 0 },
        tab: { tabId: 7, page: next, title: 'Second' },
        message: { type: 'candidates', to: 'sw', videos: [{ ...video, usable, time: 12 }] },
      })
    report(true)
    vi.advanceTimersByTime(250)
    report(true)
    expect(wire.sent.at(-1)?.kind).toBe('media')
    expect(session.view().sharing).toBe(true)
    report(false)
    route.mockClear()
    wire.acknowledge()
    expect(session.room.anchor?.title).toBe('Second')
    expect(session.view().selected).toBeUndefined()
    expect(session.view().sharing).toBe(false)
    expect(route.mock.calls.some(([m]) => m.type === 'driver' && m.message.type === 'sync')).toBe(
      false,
    )
  })

  it('ignores a late response to an open request after a manual choice, detach or a room change', async () => {
    const { session, route, episode } = setup()
    session.handle({ type: 'tab', tabId: 2, event: 'closed' })
    async function request(expected = page) {
      await session.action({ action: 'reopen', episode: session.room.episode })
      const result = route.mock.lastCall?.[0]
      if (result?.type !== 'open') throw new Error('Expected the user-approved tab request')
      expect(result.url).toBe(expected)
      return { type: 'opened', roomId: session.id, request: result.request, tabId: 11 } as const
    }
    const first = await request()
    expect(session.view().opening).toBe(true)
    const calls = route.mock.calls.length
    await session.action({ action: 'reopen', episode: session.room.episode })
    expect(route).toHaveBeenCalledTimes(calls)
    await session.action({ action: 'pick', tabId: 15 })
    session.handle(first)
    expect(session.view().opening).toBe(false)
    expect(session.selection.scanTab).toBe(15)
    await session.action({ action: 'cancel-scan' })
    const second = await request()
    await session.action({ action: 'detach' })
    session.handle(second)
    expect(session.selection.scanTab).toBeUndefined()
    const third = await request()
    wire.deliver({
      kind: 'media',
      episode,
      media: { mediaId: 'web:' + next, mediaUrl: next, duration: 204, title: 'Another' },
      position: 0,
      rate: 1,
      playing: false,
    })
    session.handle(third)
    expect(session.selection.scanTab).toBeUndefined()
    const last = await request(next)
    session.handle({ ...last, roomId: 'another room' })
    expect(session.selection.scanTab).toBeUndefined()
    session.handle(last)
    expect(session.selection.scanTab).toBe(11)
    expect(session.view().opening).toBe(true)
    session.handle({ type: 'tab', tabId: 11, event: 'visible', page: next })
    vi.advanceTimersByTime(3000)
    expect(session.view().opening).toBe(true)
    expect(session.view().notice).toMatch(/Start the video/)
    const count = route.mock.calls.length
    await session.action({ action: 'reopen', episode: session.room.episode })
    expect(route).toHaveBeenCalledTimes(count)
    vi.advanceTimersByTime(58_000)
    expect(session.view().opening).toBe(false)
    expect(session.view().notice).toMatch(/expired/)
    await request(next)
  })

  it('shares a different tab from its own clock after close, even during a late room seek', async () => {
    const { session, route, episode } = setup()
    await session.action({ action: 'offset', value: 1 })
    session.handle({ type: 'tab', tabId: video.tabId, event: 'closed' })
    expect(session.view().selected).toBeUndefined()
    const page = 'https://other.example/play/42'
    const source = { tabId: 7, frameId: 0, documentId: 'second' }
    session.handle({ type: 'tab', tabId: 7, event: 'visible', page })
    expect(session.selection.scanTab).toBeUndefined()
    await session.action({ action: 'share', tabId: 7, episode })
    const candidate = {
      ...video,
      ...source,
      page,
      mediaId: 'web:' + page,
      time: 3,
      paused: true,
      duration: 640,
    }
    route.mockClear()
    const scan = () =>
      session.handle({
        type: 'frame',
        source,
        tab: { tabId: 7, page, title: 'Second video' },
        message: { type: 'candidates', to: 'sw', videos: [candidate] },
      })
    scan()
    vi.advanceTimersByTime(250)
    scan()
    wire.deliver({ kind: 'seek', episode, position: 99 })
    expect(wire.sent).toContainEqual(
      expect.objectContaining({ kind: 'media', position: 3, playing: false }),
    )
    expect(route.mock.calls.some(([m]) => m.type === 'driver' && m.message.type === 'sync')).toBe(
      false,
    )
    wire.acknowledge()
    expect(session.view().selected?.tabId).toBe(7)
    expect(session.room.anchor).toMatchObject({
      title: 'Second video',
      mediaId: candidate.mediaId,
      duration: 640,
      playing: false,
    })
    expect(session.view().current).toBe(3)
    expect(session.view().offset).toBe(0)
    expect(route).toHaveBeenCalledWith(
      expect.objectContaining({
        source: expect.objectContaining(source),
        message: expect.objectContaining({ type: 'sync', target: 3, playing: false }),
      }),
    )
  })

  it.each(['slow', 'drifted'] as const)(
    'a %s player can pause without rewinding another viewer',
    (syncIssue) => {
      const { session, episode, report, peer } = setup()
      peer()
      vi.advanceTimersByTime(5000)
      report({ action: 'pause', syncIssue, time: 41, anchorRev: session.room.anchor!.rev })
      expect(wire.sent.at(-1)).toEqual({ kind: 'pause', episode })
      wire.acknowledge()
      expect(session.room.anchor?.playing).toBe(false)
      expect(session.view().current).toBeCloseTo(45)
    },
  )

  it('honors the stopped frame when a struggling viewer is watching alone', () => {
    const { session, episode, report } = setup()
    const anchorRev = session.room.anchor!.rev
    report({ action: 'pause', syncIssue: 'slow', time: 41, anchorRev })
    expect(wire.sent.at(-1)).toEqual({ kind: 'pause', episode, frame: { anchorRev, position: 41 } })
  })

  it('subtracts the local offset from a native pause and restores it on the ordered reply', async () => {
    const { session, route, episode, report } = setup()
    const anchorRev = session.room.anchor!.rev
    await session.action({ action: 'offset', value: 15 })
    expect(route).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ type: 'sync', anchorRev, playing: true, target: 55 }),
      }),
    )
    report({ action: 'pause', time: 55.219, anchorRev })
    expect(wire.sent.at(-1)).toEqual({
      kind: 'pause',
      episode,
      frame: { anchorRev, position: 55.219 - 15 },
    })
    vi.advanceTimersByTime(440)
    wire.acknowledge()
    expect(session.view().current).toBeCloseTo(40.219, 5)
    expect(route).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ type: 'sync', playing: false, target: 55.219 }),
      }),
    )
  })

  it('exposes an ad-only wait while play is intended and cancels it on an explicit pause or stall', () => {
    const { session, route, episode, peer } = setup()
    peer()
    const check = (adWait: boolean) =>
      expect(route).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ type: 'sync', playing: false, adWait }),
        }),
      )
    wire.deliver({ kind: 'presence', episode, state: 'in_ad' }, friend)
    check(true)
    wire.deliver({ kind: 'presence', episode, state: 'buffering' }, friend)
    check(false)
    wire.deliver({ kind: 'presence', episode, state: 'in_ad' }, friend)
    check(true)
    wire.deliver({ kind: 'pause', episode })
    check(false)
    wire.deliver({ kind: 'presence', episode, state: 'ready' }, friend)
    expect(session.room.anchor?.playing).toBe(false)
  })

  it('retires the checkpoint pause notice when playback resumes after a relay restart', () => {
    const { session, episode } = setup()
    wire.disconnect()
    wire.start()
    wire.acknowledge()
    expect(session.selection.current?.videoId).toBe(video.videoId)
    expect(session.self?.state).toBe('ready')
    expect(session.room.emptySince).toBeNull()
    expect(session.view().notice).toMatch(/paused/)
    wire.deliver({ kind: 'play', episode })
    expect(session.room.anchor?.playing).toBe(true)
    expect(session.view().notice).toBeUndefined()
  })

  it('keeps a restoring selection through another checkpoint, but never reclaims a conflicting tab', () => {
    const { session, route } = setup()
    const saved = session.save()
    const restore = (claim: boolean) => {
      route.mockClear()
      const instance = new Session(
        credentials,
        saved.name,
        { route, claim: () => claim, leave: vi.fn(), changed: vi.fn() },
        saved,
      )
      expect(instance.save().selected).toEqual(saved.selected)
      const channel = simulated(instance)
      channel.seq = saved.room.rev
      channel.start()
      channel.acknowledge()
      return instance
    }
    const recovered = restore(true)
    expect(route).toHaveBeenCalledWith(expect.objectContaining({ type: 'inject', tabId: 2 }))
    expect(recovered.save().selected).toEqual(saved.selected)
    recovered.handle({ type: 'tab', event: 'closed', tabId: 2 })
    expect(recovered.save().selected).toBeUndefined()
    const conflict = restore(false)
    expect(route).not.toHaveBeenCalled()
    expect(conflict.save().selected).toBeUndefined()
    expect(conflict.view().notice).toMatch(/another room/)
  })
  it('releases a missing-player wait when the replacement can report only buffering', () => {
    const { session, peer, report, tick } = setup()
    peer()
    session.handle({ type: 'tab', tabId: 2, event: 'reloading' })
    tick(2500)
    expect(session.self?.state).toBe('missing')
    session.selection.bind({ ...video, documentId: 'new-doc', videoId: 'loading', usable: false })
    for (let i = 0; i < 31; i++) {
      report({ state: 'buffering' })
      tick(1000)
    }
    expect(session.self?.state).toBe('away')
    expect(session.room.anchor?.playing).toBe(true)
    report({ state: 'ready' })
    tick(1)
    expect(session.self?.state).toBe('ready')
    expect(session.room.anchor?.playing).toBe(true)
  })

  it('forwards the signed time of a shorter copy before its opening frame', async () => {
    const { session, route, episode } = setup()
    await session.action({ action: 'offset', value: -12 })
    wire.deliver({ kind: 'seek', episode, position: 0 })
    expect(route).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ target: -12, playing: true }),
      }),
    )
  })

  it.each([800, 5500])(
    'preserves the original lost-player deadline on restart after %i ms',
    (delay) => {
      const { session, peer, tick, route } = setup()
      peer()
      session.handle({ type: 'tab', tabId: 2, event: 'closed' })
      tick(delay)
      const saved = session.save()
      const snapshot = structuredClone(saved.room)
      route.mockClear()
      const restored = new Session(
        credentials,
        saved.name,
        { route, claim: () => true, leave: vi.fn(), changed: vi.fn() },
        saved,
      )
      const peerConnection = simulated(restored)
      peerConnection.seq = snapshot.rev
      peerConnection.callbacks.onPeers([owner, friend])
      peerConnection.callbacks.onStatus('online')
      peerConnection.callbacks.onMessage({
        from: friend,
        host: false,
        seq: ++peerConnection.seq,
        time: Date.now(),
        replay: false,
        data: { type: 'snapshot', token: peerConnection.requestToken!, room: snapshot },
      })
      const step = (milliseconds: number) => {
        vi.advanceTimersByTime(milliseconds)
        restored.tick()
        peerConnection.acknowledge()
      }
      step(300)
      expect(restored.transport.ready).toBe(true)
      step(6000 - delay - 300)
      expect(restored.self?.state).toBe('missing')
      expect(restored.room.anchor?.playing).toBe(false)
      step(25999)
      expect(restored.self?.state).toBe('missing')
      step(2)
      expect(restored.self?.state).toBe('away')
      expect(restored.room.anchor?.playing).toBe(true)
      expect(route).not.toHaveBeenCalled()
    },
  )

  it('keeps mid-episode proposals unconfirmed when following is enabled after navigation', async () => {
    const { session, proposed, episode } = setup()
    proposed()
    await session.action({ action: 'follow', on: true })
    wire.acknowledge()
    expect(session.room.episode).toBe(episode)
    expect(session.view().confirmedNext).toBe(false)
    expect(session.view().proposed?.title).toBe('Second')
  })

  it('withdraws an automatic agreement when following is turned off before a peer finishes', async () => {
    const { session, peer, report, proposed, episode } = setup()
    peer()
    await session.action({ action: 'follow', on: true })
    report({ time: 204, state: 'ended' })
    wire.acknowledge()
    proposed()
    wire.acknowledge()
    expect(session.self?.next?.title).toBe('Second')
    const media = session.self?.next
    if (!media) throw new Error('Missing proposed episode')
    await session.action({ action: 'follow', on: false })
    wire.acknowledge()
    wire.deliver({ kind: 'next', episode, media }, friend)
    wire.acknowledge()
    expect(session.room.episode).toBe(episode)
    expect(session.view().confirmedNext).toBe(false)
    expect(session.view().localNext).toBe(true)
    await session.action({ action: 'accept-next' })
    wire.acknowledge()
    expect(session.room.episode).toBeGreaterThan(episode)
  })

  it('ignores transient buffering, freezes once on a sustained stall, and retains a deliberate pause', () => {
    const { session, report, tick, episode } = setup()
    report({ state: 'buffering' })
    tick(180)
    report()
    tick(500)
    expect(session.room.anchor?.playing).toBe(true)
    report({ state: 'buffering' })
    tick(600)
    expect(session.room.anchor?.playing).toBe(false)
    expect(session.room.intent).toBe(true)
    wire.deliver({ kind: 'pause', episode })
    report()
    wire.acknowledge()
    expect(session.room.anchor?.playing).toBe(false)
  })

  it('uses current room time after a new binding and rejects an old document and generation', () => {
    const { session, route, episode, peer, tick } = setup()
    peer()
    const old = session.selection.current!
    session.handle({ type: 'tab', tabId: 2, event: 'reloading' })
    tick(1500)
    expect(session.room.anchor?.playing).toBe(true)
    tick(700)
    expect(session.self?.state).toBe('missing')
    wire.deliver({ kind: 'seek', episode, position: 124 }, friend)
    const fresh = { ...video, documentId: 'doc-2', videoId: 'replacement', time: 0 }
    session.selection.bind(fresh)
    expect(route).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: expect.objectContaining({ type: 'sync', target: 124 }) }),
    )
    session.report(old, {
      generation: old.generation,
      episode,
      videoId: old.videoId,
      time: 0,
      rate: 1,
      state: 'ready',
      action: 'seek',
    })
    expect(wire.sent).toEqual([])
  })

  it('does not turn a detected ad into a permanent manual hold or align to its clock', async () => {
    const { session, report } = setup()
    // The panel may issue a command during the round trip before the room reports the ad.
    report({ state: 'in_ad', time: 2 })
    await session.action({ action: 'hold' })
    await session.action({ action: 'align' })
    wire.acknowledge()
    expect(session.view()).toMatchObject({ manualAd: false, aligning: false, presence: 'in_ad' })
    report({ state: 'in_ad', time: 4 })
    report({ state: 'ready', time: 40 })
    wire.acknowledge()
    expect(session.view()).toMatchObject({ offset: 0, manualAd: false, presence: 'ready' })
    expect(session.room.anchor?.playing).toBe(true)
  })

  it('keeps the actual scene error when the viewer aligns 400 ms late', async () => {
    const { session, report, tick } = setup()
    await session.action({ action: 'hold' })
    wire.acknowledge()
    for (let i = 1; i <= 6; i++) {
      tick(1500)
      report({ state: 'in_ad', time: 40 + 1.5 * i })
    }
    // The room is at 40. The matching scene is at 55 on the alternate
    // copy. Clicking on 55.4 must not invent a precise 15-second edit.
    await session.action({ action: 'align' })
    report({ state: 'in_ad', time: 55.4 })
    wire.acknowledge()
    expect(session.view().offset).toBe(15.4)
  })

  it('waits for the local seek when a manual hold ends and ignores reports from before release', async () => {
    const { session, report, tick, peer } = setup()
    peer()
    await session.action({ action: 'hold' })
    await session.action({ action: 'offset', value: 15 })
    await session.action({ action: 'hold' })
    wire.acknowledge()
    expect(session.room.anchor?.playing).toBe(false)
    report({ state: 'ready', holdRev: 0 })
    report({ state: 'in_ad', holdRev: 1 })
    expect(session.view().presence).not.toBe('in_ad')
    report({ state: 'buffering' })
    tick(600)
    expect(session.self?.state).toBe('buffering')
    expect(session.room.anchor?.playing).toBe(false)
    report({ state: 'ready', time: 55 })
    wire.acknowledge()
    expect(session.room.anchor?.playing).toBe(true)
    report({ state: 'in_ad', holdRev: 1 })
    wire.acknowledge()
    expect(session.self?.state).toBe('ready')
  })

  it('prevents an offset nudge or reset from racing pending alignment or a detected ad', async () => {
    const { session, report } = setup()
    await session.action({ action: 'offset', value: 1 })
    await session.action({ action: 'align' })
    await session.action({ action: 'offset', value: 1 })
    expect(session.view().offset).toBe(1)
    report({ state: 'in_ad' })
    await session.action({ action: 'clear-offset' })
    expect(session.view().offset).toBe(1)
  })

  it('applies a known offset only to the selected copy without ending the hold or seeking the room', async () => {
    const { session, episode, route } = setup()
    const generation = session.view().selected!.generation
    const edit = { action: 'set-offset', value: 15.08, episode, generation } as const
    await session.action({ action: 'hold' })
    wire.acknowledge()
    await session.action({ ...edit, episode: episode + 1 })
    await session.action({ ...edit, generation: generation + 1 })
    await session.action({ ...edit, value: Infinity })
    expect(session.view().offset).toBe(0)
    await session.action(edit)
    expect(session.view()).toMatchObject({ manualAd: true, offset: 15.08 })
    await session.action({ ...edit, value: 15 })
    expect(route).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({ target: 55, manualAd: true, offset: 15 }),
      }),
    )
    expect(wire.sent).toEqual([])
    expect(session.room.anchor?.playing).toBe(false)
  })

  it('keeps both offset directions local, including manual stitched-ad alignment', async () => {
    const { session, route, episode, report } = setup()
    await session.action({ action: 'hold' })
    wire.acknowledge()
    report({ state: 'in_ad', time: 55, action: 'seek' })
    expect(wire.sent).toEqual([])
    await session.action({ action: 'align' })
    report({ state: 'in_ad', time: 55 })
    report({ time: 55 })
    wire.acknowledge()
    expect(session.view().offset).toBe(15)
    wire.deliver({ kind: 'seek', episode, position: 90 })
    expect(route).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: expect.objectContaining({ target: 105 }) }),
    )
    report({ time: 120, action: 'seek' })
    expect(wire.sent).toEqual([{ kind: 'seek', episode, position: 105 }])
  })

  it('makes a closed tab temporary and returns the participant as away after a bounded wait', () => {
    const { session, peer, tick } = setup()
    peer()
    session.handle({ type: 'tab', tabId: 2, event: 'closed' })
    tick(2001)
    expect(session.room.anchor?.playing).toBe(false)
    tick(30000)
    expect(session.self?.state).toBe('away')
    expect(session.room.anchor?.playing).toBe(true)
  })

  it('warns for one minute, renews without playing, then expires even with regular reports', async () => {
    const { session, episode, leave, report } = setup()
    wire.deliver({ kind: 'pause', episode })
    const start = Date.now()
    const check = (seconds: number) => {
      vi.setSystemTime(start + seconds * 1000)
      report()
      session.tick()
      wire.acknowledge()
      return session.view().idleWarning
    }
    expect(check(3539)).toBe(false)
    expect(check(3540)).toBe(true)
    const anchor = session.room.anchor
    await session.action({ action: 'stay' })
    expect(wire.sent).toEqual([{ kind: 'stay' }])
    wire.acknowledge()
    expect(session.room.anchor).toBe(anchor)
    expect(session.view().idleWarning).toBe(false)
    expect(check(3600)).toBe(false)
    expect(check(7139)).toBe(true)
    expect(leave).not.toHaveBeenCalled()
    check(7140)
    expect(leave).toHaveBeenCalledExactlyOnceWith('Room closed after 60 minutes of inactivity.')
  })

  it('expires the last lost player, but an explicit detach cannot auto-claim its tab again', async () => {
    const { session, route, leave, tick } = setup()
    await session.action({ action: 'detach' })
    wire.acknowledge()
    route.mockClear()
    session.handle({ type: 'tab', tabId: 2, event: 'visible', page })
    expect(route).not.toHaveBeenCalled()
    tick(EMPTY_ROOM_MS + 1)
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it('keeps reauthentication stable through retries and immediately retries a verified connection', () => {
    const { session, leave, tick } = setup()
    wire.disconnect()
    wire.callbacks.onStatus('connecting')
    expect(session.view().connection).toBe('offline')
    session.handle({ type: 'access-ready' })
    expect(wire.connect).toHaveBeenCalledOnce()
    wire.start()
    wire.acknowledge()
    session.handle({ type: 'access-ready' })
    expect(wire.connect).toHaveBeenCalledOnce()
    tick(1000)
    expect(leave).not.toHaveBeenCalled()
  })

  it('clears a disconnected room with no player even when upgrades keep failing', async () => {
    const { session, leave, tick } = setup()
    wire.disconnect()
    await session.action({ action: 'detach' })
    tick(EMPTY_ROOM_MS - 1)
    wire.callbacks.onStatus('connecting')
    wire.disconnect()
    expect(leave).not.toHaveBeenCalled()
    tick(1)
    expect(leave).toHaveBeenCalledOnce()
  })

  it('stops retrying after one disconnected hour even if an attached tab keeps reporting', () => {
    const { session, leave, report, tick } = setup()
    wire.disconnect()
    tick(60 * 60_000 - 1)
    wire.callbacks.onStatus('connecting')
    wire.disconnect()
    report()
    expect(leave).not.toHaveBeenCalled()
    tick(1)
    expect(leave).toHaveBeenCalledExactlyOnceWith('Left after 60 minutes offline.')
    expect(session.room.anchor?.playing).toBe(true)
  })

  it('gives a recovered room a fresh retry window on its next disconnect', () => {
    const { leave, tick } = setup()
    wire.disconnect()
    tick(5 * 60_000)
    wire.start()
    wire.acknowledge()
    wire.disconnect()
    tick(56 * 60_000)
    expect(leave).not.toHaveBeenCalled()
    tick(4 * 60_000)
    expect(leave).toHaveBeenCalledExactlyOnceWith('Left after 60 minutes offline.')
  })

  it.each([true, false])(
    'preserves the retry deadline across restart (detached: %s)',
    async (detached) => {
      const { session, leave, route, tick } = setup()
      wire.disconnect()
      if (detached) await session.action({ action: 'detach' })
      tick((detached ? EMPTY_ROOM_MS : 60 * 60_000) - 1)
      const saved = session.save()
      session.close()
      const restored = new Session(
        credentials,
        'Ana',
        {
          route,
          leave,
          claim: () => true,
          changed: vi.fn(),
        },
        saved,
      )
      vi.advanceTimersByTime(1)
      restored.tick()
      expect(leave).not.toHaveBeenCalled()
      simulated(restored).disconnect()
      restored.tick()
      expect(leave).toHaveBeenCalledExactlyOnceWith(
        detached
          ? 'Room disconnected for 10 minutes without a player.'
          : 'Left after 60 minutes offline.',
      )
    },
  )

  it.each(['detach', 'close'])(
    'counts only time without a player after offline %s',
    async (event) => {
      const { session, leave, tick } = setup()
      wire.disconnect()
      tick(EMPTY_ROOM_MS + 1)
      expect(leave).not.toHaveBeenCalled()
      if (event === 'detach') await session.action({ action: 'detach' })
      else session.handle({ type: 'tab', tabId: video.tabId, event: 'closed' })
      expect(session.selection.current).toBeUndefined()
      tick(EMPTY_ROOM_MS - 1)
      expect(leave).not.toHaveBeenCalled()
      tick(1)
      expect(leave).toHaveBeenCalledOnce()
    },
  )

  it('expires a solo room after detaching offline and reconnecting without a player', async () => {
    const { session, leave, tick } = setup()
    expect(session.self?.state).toBe('ready')
    wire.disconnect()
    await session.action({ action: 'detach' })
    expect(session.selection.current).toBeUndefined()
    expect(wire.sent).toEqual([])
    tick(1_000)

    wire.start()
    wire.acknowledge()
    expect(session.transport.ready).toBe(true)
    expect(session.room.anchor?.playing).toBe(false)
    expect(session.self?.state).toBe('away')
    expect(session.room.emptySince).toBe(Date.now())

    // Use the engine's regular cadence so the sleep guard cannot mask a live connection.
    for (let elapsed = 0; elapsed < EMPTY_ROOM_MS - 250; elapsed += 250) tick(250)
    expect(leave).not.toHaveBeenCalled()
    tick(250)
    expect(leave).toHaveBeenCalledOnce()
  })

  it('keeps a new binding made before the reconnect hello is echoed after an offline detach', async () => {
    const { session, report } = setup()
    wire.disconnect()
    await session.action({ action: 'detach' })
    wire.start()
    session.selection.bind({ ...video, tabId: 3, documentId: 'replacement' })
    wire.acknowledge()
    expect(session.self?.state).toBe('ready')
    expect(session.room.emptySince).toBeNull()
    report()
    expect(session.selection.current?.tabId).toBe(3)
    expect(wire.sent).toEqual([])
  })

  it.each(['closed', 'reloading'] as const)(
    'preserves the player grace period when the tab is %s during a disconnect',
    (event) => {
      const { session, tick } = setup()
      wire.disconnect()
      session.handle({ type: 'tab', tabId: video.tabId, event })
      tick(1_000)
      wire.start()
      wire.acknowledge()
      tick(999)
      expect(session.self?.state).toBe('ready')
      expect(session.room.emptySince).toBeNull()
      tick(2)
      expect(session.self?.state).toBe('missing')
      expect(session.room.emptySince).toBe(Date.now())
      tick(30_000)
      expect(session.self?.state).toBe('away')
    },
  )

  it('preserves a pending next player opened during a disconnect', () => {
    const { session, report, proposed, episode } = setup()
    report({ time: video.duration, state: 'ended' })
    wire.acknowledge()
    wire.disconnect()
    proposed()
    expect(session.selection.pending?.videoId).toBe('second')
    wire.start()
    wire.acknowledge()
    expect(session.self?.state).toBe('ended')
    expect(session.room.emptySince).toBeNull()
    expect(session.room.episode).toBe(episode)
    expect(session.view().proposed?.title).toBe('Second')
  })

  it('requires a choice for mid-episode navigation even when following is enabled', async () => {
    const { session, route, proposed } = setup()
    await session.action({ action: 'follow', on: true })
    route.mockClear()
    proposed()
    expect(session.view().proposed?.title).toBe('Second')
    expect(wire.sent).toEqual([])
    expect(
      route.mock.calls.some(([event]) => event.type === 'driver' && event.message.type === 'sync'),
    ).toBe(false)
    await session.action({ action: 'decline-next' })
    wire.acknowledge()
    expect(session.view().proposed).toBeUndefined()
    expect(session.self?.state).toBe('away')
  })

  it('holds a natural next episode for confirmation and renews only its own local driver', async () => {
    const { session, route, proposed, report, episode, tick } = setup()
    report({ time: 204, state: 'ended' })
    wire.acknowledge()
    proposed()
    expect(session.room.episode).toBe(episode)
    expect(session.view().confirmedNext).toBe(false)
    route.mockClear()
    tick(4000)
    expect(route).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({
          type: 'sync',
          videoId: 'second',
          playing: false,
          control: false,
          target: 0,
        }),
      }),
    )
    await session.action({ action: 'accept-next' })
    wire.acknowledge()
    expect(session.room.episode).toBeGreaterThan(episode)
    expect(session.room.anchor?.title).toBe('Second')
    expect(session.view().selected?.videoId).toBe('second')
    expect(session.room.anchor?.playing).toBe(false)
    report({ time: 0 })
    wire.acknowledge()
    expect(session.room.anchor?.playing).toBe(true)
  })

  it('keeps the old player when another room has claimed the requested tab', async () => {
    const { session, route } = setup()
    route.mockClear()
    await session.action({ action: 'attach', tabId: 33 })
    expect(session.view().notice).toMatch(/another room/)
    expect(session.view().selected?.tabId).toBe(2)
    expect(route).not.toHaveBeenCalled()
  })
})
