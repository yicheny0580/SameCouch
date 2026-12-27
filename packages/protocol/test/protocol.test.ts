import { describe, expect, it } from 'vitest'
import {
  canonicalMediaId,
  createRoom,
  inviteUrl,
  joinRoom,
  RoomClock,
  RoomClient,
} from '../src/index.js'
import { openCredentials } from '../src/identity.js'
import { authenticate, delivery, packet, randomToken } from '../src/wire.js'

const origin = 'https://join.example.org'

describe('invitation and transport identity', () => {
  it('puts capabilities only in the fragment and pins the owner when sharing again', async () => {
    const owner = await createRoom()
    const link = inviteUrl(owner, origin + '/unused?private=yes#stale')
    const request = new URL(link)
    request.hash = ''
    expect(request.href).toBe(origin + '/j/' + owner.roomId)
    expect(link).not.toContain(owner.privateKey)
    const guest = await joinRoom(link)
    expect(guest).toMatchObject({ roomId: owner.roomId, host: false, owner: owner.publicKey })
    expect(guest.peerId).not.toBe(owner.peerId)
    expect(inviteUrl(guest, origin)).toBe(link)
    await expect(joinRoom(request.href)).rejects.toThrow()
    await expect(joinRoom(link.replace(owner.roomId, randomToken(32)))).rejects.toThrow()
    await expect(joinRoom(link.replace(owner.key, randomToken(32)))).rejects.toThrow()
    await expect(joinRoom(link.replace(owner.publicKey, guest.publicKey))).rejects.toThrow()
    await expect(joinRoom(link + '&k=' + owner.key)).rejects.toThrow()
    await expect(joinRoom(link.replace('https:', 'http:'))).rejects.toThrow()
    expect(() => inviteUrl(guest, 'https://user:pass@example.org')).toThrow()
  })

  it('binds reconnect proof to a single challenge and excludes the AES and signing secrets', async () => {
    const host = await createRoom()
    const session = randomToken(16)
    const keys = await openCredentials(structuredClone(host))
    const proof = await keys.prove(session)
    expect(JSON.stringify(proof)).not.toContain(host.key)
    expect(JSON.stringify(proof)).not.toContain(host.privateKey)
    expect(await authenticate(host.roomId, session, { ...proof })).toBe(host.publicKey)
    await expect(authenticate(host.roomId, randomToken(16), { ...proof })).rejects.toThrow()
    await expect(
      authenticate(host.roomId, session, { ...proof, access: randomToken(32) }),
    ).rejects.toThrow()
    await expect(openCredentials({ ...host, host: false })).rejects.toThrow()
  })

  it('verifies authorship separately from a user-supplied host field and rejects altered delivery metadata', async () => {
    const host = await createRoom()
    const guest = await joinRoom(inviteUrl(host, origin))
    const a = await openCredentials(host)
    const b = await openCredentials(guest)
    const session = randomToken(16)
    const data = { text: '私人消息 🍿', url: 'https://example.org/private', host: true }
    const frame = {
      ...(await b.seal(session, 1, data)),
      peer: guest.publicKey,
      session,
      seq: 42,
      time: 1234,
    }
    expect(JSON.stringify(frame)).not.toContain(data.text)
    expect(JSON.stringify(frame)).not.toContain(data.url)
    expect((await b.seal(session, 1, data)).box).not.toBe(frame.box)
    expect(await a.open(delivery(frame), false)).toEqual({
      data,
      from: guest.peerId,
      host: false,
      seq: 42,
      time: 1234,
      replay: false,
    })
    for (const change of [
      { peer: host.publicKey },
      { n: 2 },
      { session: randomToken(16) },
      { sig: randomToken(64) },
      { box: randomToken(80) },
    ]) {
      await expect(a.open({ ...frame, ...change }, false)).rejects.toThrow()
    }
    await expect(b.seal(session, 2, '🍿'.repeat(9000))).rejects.toThrow(/32 KiB/)
    await expect(b.seal(session, 2, undefined)).rejects.toThrow()
  })

  it('rejects malformed transport frames and non-local plaintext endpoints', async () => {
    expect(() => packet('null')).toThrow()
    expect(() => packet('[' + '0,'.repeat(25_000) + '0]')).toThrow()
    expect(() => delivery({ peer: 1, session: 'foo' })).toThrow()
    const credentials = await createRoom()
    const callbacks = { onPeers: () => {}, onStatus: () => {}, onMessage: () => {} }
    for (const endpoint of [
      'ws://example.org',
      'ws://localhost.evil.org',
      'wss://user@example.org',
      'wss://example.org/?key=x',
    ]) {
      expect(() => new RoomClient({ endpoint, credentials, ...callbacks })).toThrow()
    }
    const room = new RoomClient({ endpoint: 'ws://127.0.0.1:8787', credentials, ...callbacks })
    await expect(room.send('offline')).rejects.toThrow(/offline/)
    room.close()
    room.connect()
    expect(room.online).toBe(false)
  })
})

describe('rolling clock estimate', () => {
  it('drops a skewed high-latency probe and ages out an early fast sample', () => {
    let monotonic = 0
    const clock = new RoomClock(
      () => monotonic,
      () => 50_000,
    )
    expect(clock.now()).toBe(50_000)
    clock.observe(0, 2, 10_001)
    expect(clock.now()).toBe(10_000)
    for (let i = 0; i < 9; i++) {
      monotonic += 30_000
      clock.observe(monotonic, monotonic + 50, monotonic + 10_325)
    }
    clock.observe(0, 5000, 999_000)
    clock.observe(0, 7000, 800_000)
    clock.observe(5, 3, 999_000)
    expect(clock.now()).toBe(monotonic + 10_300)
    clock.reset()
    clock.observe(0, 10, 23_005)
    expect(clock.now()).toBe(monotonic + 23_000)
  })
})

describe('media identity', () => {
  it.each([
    ['https://youtu.be/aqz-KE-bpKQ?t=90', 'yt:aqz-KE-bpKQ'],
    ['https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=abc', 'yt:aqz-KE-bpKQ'],
    ['https://youtube-nocookie.com/embed/aqz-KE-bpKQ', 'yt:aqz-KE-bpKQ'],
    ['https://www.bilibili.com/video/BV1xx411c7mD/', 'bili:BV1xx411c7mD:1'],
    ['https://www.bilibili.com/video/BV1xx411c7mD/?p=2', 'bili:BV1xx411c7mD:2'],
    ['https://www.bilibili.com/en/video/BV1VY411d7mc/', 'bili:BV1VY411d7mc:1'],
    ['https://www.bilibili.com/en/video/BV1VY411d7mc/?p=2', 'bili:BV1VY411d7mc:2'],
    ['https://www.bilibili.com/zh-Hant/video/BV1VY411d7mc?p=4', 'bili:BV1VY411d7mc:4'],
    [
      'https://www.kubb.tv/play/kkWWso8gOyG?token=abc#secret',
      'web:https://www.kubb.tv/play/kkWWso8gOyG',
    ],
    ['https://foo.com/series/?p=8&id=abc&session=leak', 'web:https://foo.com/series?id=abc&p=8'],
    [
      'https://notyoutube.com/watch?v=aqz-KE-bpKQ',
      'web:https://notyoutube.com/watch?v=aqz-KE-bpKQ',
    ],
    ['file:///private', ''],
    ['invalid', ''],
  ])('identifies %s', (url, expected) => expect(canonicalMediaId(url)).toBe(expected))
})
