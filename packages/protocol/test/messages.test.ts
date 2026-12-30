import { describe, expect, it } from 'vitest'
import {
  mediaSchema,
  operationSchema,
  payloadSchema,
  roomSchema,
  proposalFor,
} from '../src/messages.js'
import { MAX_BODY_BYTES } from '../src/wire.js'

describe('decrypted application messages', () => {
  it('keeps a native pause position and its timeline revision together', () => {
    const pause = { kind: 'pause', episode: 3 }
    const frame = { anchorRev: 8, position: 32.125 }
    expect(operationSchema.parse(pause)).toEqual(pause)
    expect(operationSchema.parse({ ...pause, frame })).toEqual({ ...pause, frame })
    for (const invalid of [
      { position: 12 },
      { anchorRev: 2 },
      { ...frame, anchorRev: -1 },
      { ...frame, anchorRev: 2.3 },
      { ...frame, position: -1 },
      { ...frame, position: Infinity },
      { ...frame, position: 1e9 },
    ])
      expect(operationSchema.safeParse({ ...pause, frame: invalid }).success).toBe(false)
  })

  it('keeps a full roster of different long proposals within a single encrypted snapshot', () => {
    const mediaUrl = 'https://media.example/' + 'a'.repeat(1170)
    const media = { mediaId: 'web:' + mediaUrl, mediaUrl, title: '劇'.repeat(160), duration: 300 }
    const next = proposalFor(media)
    expect(next.mediaId).toBe(media.mediaId)
    expect(media.mediaUrl).toBe(mediaUrl)
    const members = Object.fromEntries(
      Array.from({ length: 16 }, (_, i) => [
        String(i).padStart(22, 'a'),
        { name: '場'.repeat(32), state: 'ended', since: 10, host: i === 0, next },
      ]),
    )
    const room = {
      rev: 12,
      episode: 10,
      seekRev: 11,
      locked: true,
      couch: true,
      intent: true,
      emptySince: null,
      members,
      anchor: {
        ...media,
        rev: 12,
        playing: false,
        rate: 1,
        anchorMediaTime: 300,
        anchorServerTime: 123456789,
        updatedBy: 'a'.repeat(22),
      },
    }
    const value = payloadSchema.parse({ type: 'snapshot', token: crypto.randomUUID(), room })
    expect(new TextEncoder().encode(JSON.stringify(value)).byteLength).toBeLessThan(MAX_BODY_BYTES)
  })

  it('preserves international chat and limits free-form input', () => {
    const value = { type: 'chat', name: 'Sam', text: '下一集 🍿' }
    expect(payloadSchema.parse(value)).toEqual(value)
    for (const input of [
      { ...value, name: '    ' },
      { ...value, name: 'a'.repeat(33) },
      { ...value, text: '    ' },
      { ...value, text: 'x'.repeat(501) },
      { ...value, type: 'reaction' },
      { type: 'request', token: 'unknown' },
    ]) {
      expect(payloadSchema.safeParse(input).success).toBe(false)
    }
  })

  it('rejects non-web, credential-bearing and fragment-bearing links', () => {
    const media = {
      mediaId: 'web:https://watch.example/episode/3',
      title: 'Episode 3',
      duration: 1200,
    }
    expect(
      mediaSchema.safeParse({ ...media, mediaUrl: 'https://watch.example/episode/3' }).success,
    ).toBe(true)
    for (const mediaUrl of [
      'file:///local.mp4',
      'chrome-extension://example/private',
      'https://watch.example/j/room#k=secret',
      'https://username:password@watch.example/episode/3',
      'javascript:void(0)',
    ]) {
      expect(mediaSchema.safeParse({ ...media, mediaUrl }).success).toBe(false)
    }
  })

  it('requires commands scoped to a valid episode and limits media values', () => {
    const op = { kind: 'seek', episode: 1000, position: 315 }
    expect(operationSchema.parse(op)).toEqual(op)
    for (const invalid of [
      { ...op, episode: -1 },
      { ...op, position: Number.NaN },
      { ...op, position: -10 },
      { kind: 'play' },
      { kind: 'rate', episode: 10, rate: 50 },
      { kind: 'presence', episode: 1, state: 'unknown' },
      { kind: 'depart', id: '__proto__' },
      { kind: 'lock', enabled: 'true' },
    ]) {
      expect(operationSchema.safeParse(invalid).success).toBe(false)
    }
  })

  it('bounds snapshot membership and requires recognized participant identifiers', () => {
    const room = {
      rev: 1,
      episode: 0,
      seekRev: 0,
      anchor: null,
      locked: false,
      couch: true,
      intent: false,
      emptySince: null,
    }
    const member = { name: 'Sam', host: false, state: 'waiting', since: 0, next: null }
    const valid = { ...room, members: { ['a'.repeat(22)]: member } }
    expect(roomSchema.parse(valid)).toEqual(valid)
    const members = Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [String(i).padStart(22, 'a'), member]),
    )
    expect(roomSchema.safeParse({ ...room, members }).success).toBe(false)
    expect(roomSchema.safeParse({ ...room, members: { constructor: member } }).success).toBe(false)
  })
})
