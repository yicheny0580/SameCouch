import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { unstable_dev, type Unstable_DevWorker } from 'wrangler'
import {
  RoomClient,
  createRoom,
  joinRoom,
  inviteUrl,
  offerCode,
  redeemCode,
  type Credentials,
  type OpenedMessage,
  type RoomStatus,
} from '@samecouch/protocol'

let worker: Unstable_DevWorker
let endpoint: string
const origin = 'https://join.example.org'
const clients: RoomClient[] = []
const wait = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 9000, interval: 20 })

// Keep unexpected invitations out of Vitest's rejection diagnostics.
function expectDenied(result: Promise<string>, reason: string, message?: RegExp) {
  return expect(
    result.then(() => undefined),
    reason,
  ).rejects.toThrow(message)
}

beforeAll(async () => {
  vi.stubEnv('WRANGLER_SEND_METRICS', 'false')
  const localPath = (path: string) => fileURLToPath(new URL(path, import.meta.url))
  worker = await unstable_dev(localPath('../src/index.ts'), {
    config: localPath('../wrangler.jsonc'),
    ip: '127.0.0.1',
    port: 0,
    inspectorPort: 0,
    local: true,
    vars: { SAMECOUCH_LOCAL: '1' },
    logLevel: 'error',
    persist: false,
    experimental: {
      disableDevRegistry: true,
      disableExperimentalWarning: true,
      watch: false,
      showInteractiveDevSession: false,
    },
  })
  endpoint = 'ws://127.0.0.1:' + worker.port
}, 30_000)

afterEach(() => {
  for (const client of clients.splice(0)) client.close()
})

afterAll(async () => {
  if (worker) await worker.stop()
  vi.unstubAllEnvs()
})

function dial(credentials: Credentials, replay = false) {
  const state = {
    messages: [] as OpenedMessage[],
    peers: [] as string[],
    status: 'connecting' as RoomStatus,
    reason: '',
  }
  const client = new RoomClient({
    endpoint,
    credentials,
    replay,
    onMessage: (event) => {
      state.messages.push(event)
    },
    onPeers: (peers) => {
      state.peers = peers
    },
    onStatus: (status, reason) => {
      state.status = status
      state.reason = reason ?? ''
    },
  })
  clients.push(client)
  client.connect()
  return { client, state }
}

async function online(credentials: Credentials, replay = false) {
  const connection = dial(credentials, replay)
  await wait(() => connection.client.online)
  return connection
}

async function captureSend(client: RoomClient, message: string) {
  const send = vi.spyOn(WebSocket.prototype, 'send')
  try {
    await client.send(message)
    const index = send.mock.calls.findIndex(
      ([value]) => typeof value === 'string' && value.includes('"type":"data"'),
    )
    const socket = send.mock.instances[index]
    if (!(socket instanceof WebSocket)) throw new Error('Expected an encrypted message')
    return { socket, wire: JSON.stringify(send.mock.calls) }
  } finally {
    send.mockRestore()
  }
}

describe('real local Durable Object', { timeout: 15_000 }, () => {
  it('rejects unknown routes and room URLs carrying query parameters', async () => {
    const host = await createRoom()
    const http = (path: string) => fetch('http://127.0.0.1:' + worker.port + path)
    expect((await http('/health')).status).toBe(200)
    expect((await http('/v1/rooms/' + host.roomId)).status).toBe(426)
    expect((await http('/v1/rooms/' + host.roomId + '?key=secret')).status).toBe(404)
    expect((await http('/other')).status).toBe(404)
  })

  it('agrees on one order for simultaneous commands and attests the host', async () => {
    const owner = await createRoom()
    const host = await online(owner)
    const guest = await online(await joinRoom(inviteUrl(owner, origin)))
    await wait(() => host.state.peers.length === 2)
    expect(guest.client.hostId).toBe(owner.peerId)
    expect(Math.abs(guest.client.now() - Date.now())).toBeLessThan(500)
    await Promise.all([
      host.client.send('play'),
      guest.client.send({ host: true, command: 'pause' }),
      host.client.send('seek'),
    ])
    await wait(() => host.state.messages.length === 3 && guest.state.messages.length === 3)
    expect(guest.state.messages).toEqual(host.state.messages)
    const events = guest.state.messages
    expect(events.map((event) => event.seq)).toEqual(
      [...new Set(events.map((event) => event.seq))].sort((a, b) => a - b),
    )
    expect(events.filter((event) => event.host).map((event) => event.data)).toEqual([
      'play',
      'seek',
    ])
    host.client.close()
    await wait(() => guest.state.peers.length === 1)
    expect(guest.client.hostId).toBeUndefined()
    expect(guest.client.creatorId).toBe(owner.peerId)
    await guest.client.send('still here')
    await wait(() => guest.state.messages.length === 4)
  })

  it('keeps outsiders out even if they copied the public room address and owner key', async () => {
    const owner = await createRoom()
    const host = await online(owner)
    const code = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(endpoint + '/v1/rooms/' + owner.roomId)
      socket.onmessage = () =>
        socket.send(
          JSON.stringify({
            type: 'join',
            peer: owner.publicKey,
            owner: owner.publicKey,
            sig: 'x'.repeat(86),
            access: 'x'.repeat(43),
          }),
        )
      socket.onerror = () => reject(new Error('Socket failed'))
      socket.onclose = (e) => resolve(e.code)
    })
    expect(code).toBe(4003)
    expect(host.state.peers).toEqual([owner.peerId])
  })

  it('reconnects a dropped socket and discards work queued on the previous connection', async () => {
    const owner = await createRoom()
    const host = await online(owner)
    const guest = await online(await joinRoom(inviteUrl(owner, origin)))
    const { socket, wire } = await captureSend(guest.client, 'only visible to friends')
    await wait(() => host.state.messages.length === 1)
    expect(wire.includes('only visible to friends'), 'Relay received plaintext').toBe(false)
    expect(wire.includes(owner.key), 'Relay received the room key').toBe(false)
    const interrupted = guest.client.send('stale')
    socket.close(4001, 'Simulated network loss')
    await expect(interrupted).rejects.toThrow()
    await wait(() => guest.state.status === 'offline')
    await expect(guest.client.send('offline')).rejects.toThrow()
    await wait(() => guest.client.online && host.state.peers.length === 2)
    await guest.client.send('fresh')
    await wait(() => host.state.messages.length === 2)
    expect(host.state.messages.map((event) => event.data)).toEqual([
      'only visible to friends',
      'fresh',
    ])
  })

  it('gives a returning guest a bounded chance to reconnect after all sockets drop', async () => {
    const owner = await createRoom()
    const host = await online(owner)
    const guest = await online(await joinRoom(inviteUrl(owner, origin)))
    const { socket } = await captureSend(guest.client, 'before')
    await wait(() => host.state.messages.length === 1)
    host.client.close()
    await wait(() => guest.state.peers.length === 1)
    socket.close(4001, 'Test interruption')
    await wait(() => guest.state.reason === 'Waiting for the host to reconnect')
    const restored = await online(structuredClone(owner))
    await wait(() => guest.client.online && restored.state.peers.length === 2)
    expect(guest.client.hostId).toBe(owner.peerId)
    await guest.client.send('after')
    await wait(() => restored.state.messages.length === 1)
    expect(restored.state.messages[0]?.data).toBe('after')
  })

  it('replaces an existing identity without a duplicate member or a phantom leave', async () => {
    const owner = await createRoom()
    const first = await online(owner)
    const guest = await online(await joinRoom(inviteUrl(owner, origin)))
    const replacement = await online(structuredClone(owner))
    await wait(() => first.state.status === 'closed')
    expect(first.state.reason).toMatch(/Replaced/)
    await replacement.client.send('from replacement')
    await wait(() => guest.state.messages.length === 1)
    expect(guest.state.peers).toHaveLength(2)
    expect(guest.state.messages[0]).toMatchObject({ host: true, from: owner.peerId })
    await expect(first.client.send('late')).rejects.toThrow()
  })

  it('retains bounded, authenticated, opt-in history without replaying it as live commands', async () => {
    const owner = await createRoom()
    const host = await online(owner)
    const invite = inviteUrl(owner, origin)
    await Promise.all(
      Array.from({ length: 25 }, (_, i) => host.client.send({ i, text: 'x'.repeat(400) })),
    )
    await wait(() => host.state.messages.length === 25)
    const guest = await online(await joinRoom(invite), true)
    const count = guest.state.messages.length
    expect(count).toBeGreaterThan(0)
    expect(count).toBeLessThan(20)
    expect(guest.state.messages.every((m) => m.replay && m.host)).toBe(true)
    expect(guest.state.messages.at(-1)?.data).toEqual(host.state.messages.at(-1)?.data)
    const newcomer = await online(await joinRoom(invite))
    expect(newcomer.state.messages).toEqual([])
    await expect(host.client.send('x'.repeat(33_000))).rejects.toThrow()
    await host.client.send('x'.repeat(32_000))
    await wait(() => guest.state.messages.length === count + 1)
    expect(guest.state.messages.at(-1)?.replay).toBe(false)
  })

  it('limits capacity to eight and refuses old invitations after the last endpoint leaves', async () => {
    const owner = await createRoom()
    const host = await online(owner)
    const invite = inviteUrl(owner, origin)
    const peers = await Promise.all(
      Array.from({ length: 7 }, async () => online(await joinRoom(invite))),
    )
    await wait(() => host.state.peers.length === 8)
    const extra = dial(await joinRoom(invite))
    await wait(() => extra.state.status === 'closed')
    expect(extra.state.reason).toMatch(/full/)
    for (const participant of peers) participant.client.close()
    await wait(() => host.state.peers.length === 1)
    host.client.close()
    await new Promise((resolve) => setTimeout(resolve, 60))
    const late = dial(await joinRoom(invite))
    await wait(() => late.state.status === 'closed')
    expect(late.state.reason).toMatch(/ended/)
  }, 10_000)

  it('grants a single short-code recipient the invite after explicit approval', async () => {
    const invite = inviteUrl(await createRoom(), origin)
    let sender = ''
    let recipient = ''
    const offer = await offerCode(endpoint, invite, (value) => {
      sender = value
    })
    expect(() => offer.approve()).toThrow()
    const result = redeemCode(endpoint, offer.code.toLowerCase(), (value) => {
      recipient = value
    })
    await wait(() => !!sender && !!recipient)
    expect(sender === recipient, 'Pairing fingerprints match').toBe(true)
    await expectDenied(
      redeemCode(endpoint, offer.code, () => {}),
      'Second recipient',
    )
    offer.approve()
    expect((await result) === invite, 'Approval delivers the exact invitation').toBe(true)
    await offer.done
    expect(() => offer.approve()).toThrow()
    await expectDenied(
      redeemCode(endpoint, offer.code, () => {}),
      'Reused code',
    )
  })

  it('cancels an unapproved short-code request without releasing the invite', async () => {
    const invite = inviteUrl(await createRoom(), origin)
    let matched = false
    const offer = await offerCode(endpoint, invite, () => {
      matched = true
    })
    const result = redeemCode(endpoint, offer.code, () => {})
    await wait(() => matched)
    const rejected = Promise.all([
      expect(offer.done).rejects.toThrow(),
      expectDenied(result, 'Cancelled pairing'),
    ])
    offer.close()
    await rejected
    await expectDenied(
      redeemCode(endpoint, 'abc', () => {}),
      'Malformed code',
      /12-character/,
    )
  })

  it.runIf(process.env.SAMECOUCH_IDLE_TEST === '1')(
    'survives an idle hibernation window with order and recent history',
    async () => {
      const owner = await createRoom()
      const host = await online(owner)
      await host.client.send('before')
      await wait(() => host.state.messages.length === 1)
      // Leave the event loop quiet after the startup probes, before the next 20s heartbeat.
      await new Promise((resolve) => setTimeout(resolve, 14_000))
      const guest = await online(await joinRoom(inviteUrl(owner, origin)), true)
      expect(guest.state.messages[0]).toMatchObject({ data: 'before', replay: true, host: true })
      await guest.client.send('after')
      await wait(() => host.state.messages.length === 2)
      expect(host.state.messages[1]!.seq).toBeGreaterThan(host.state.messages[0]!.seq)
    },
    22_000,
  )
})
