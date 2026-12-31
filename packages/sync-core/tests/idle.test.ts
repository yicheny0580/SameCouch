import { describe, expect, it } from 'vitest'
import type { Operation } from '@samecouch/protocol/messages'
import { idleDeadline, initialRoom, reduceRoom, roomExpired } from '../src/room'

const minute = 60_000
const hour = 60 * minute
const media = { mediaId: 'movie', mediaUrl: '', title: 'Movie', duration: 9000 }

function roomWithPlayer(playing = false) {
  let room = initialRoom()
  let seq = 0
  function send(time: number, event: Operation, from = 'host') {
    room = reduceRoom(room, event, { from, host: from === 'host', seq: ++seq, time })
    return room
  }
  send(0, { kind: 'hello', name: 'Host' })
  send(0, { kind: 'hello', name: 'Guest' }, 'guest')
  const shared = send(0, { kind: 'media', media, episode: 0, position: 0, playing, rate: 1 })
  return { send, shared, episode: shared.episode }
}

describe('whole-room inactivity', () => {
  it('lets a movie run for hours and starts the hour when playback stops', () => {
    const { send, shared, episode } = roomWithPlayer(true)
    expect(roomExpired(shared, 2 * hour)).toBe(false)
    expect(idleDeadline(shared)).toBeUndefined()
    const paused = send(2 * hour, { kind: 'pause', episode })
    expect(idleDeadline(paused)).toBe(3 * hour)
    expect(roomExpired(paused, 3 * hour - 1)).toBe(false)
    expect(roomExpired(paused, 3 * hour)).toBe(true)
    const resumed = send(3 * hour - 1, { kind: 'play', episode })
    expect(roomExpired(resumed, 6 * hour)).toBe(false)
  })

  it('allows a locked guest to stay without affecting the clock or enabling controls', () => {
    const { send, shared, episode } = roomWithPlayer()
    send(0, { kind: 'lock', enabled: true })
    const renewed = send(59 * minute, { kind: 'stay' }, 'guest')
    expect(idleDeadline(renewed)).toBe(119 * minute)
    expect(renewed.anchor).toBe(shared.anchor)
    expect(renewed.intent).toBe(false)
    expect(send(hour, { kind: 'play', episode }, 'guest')).toBe(renewed)
    expect(send(hour, { kind: 'stay' }, 'stranger')).toBe(renewed)
    expect(send(119 * minute, { kind: 'stay' })).toBe(renewed)
    expect(roomExpired(renewed, 119 * minute)).toBe(true)
  })

  it('does not renew on automatic hello, roster changes or status reports', () => {
    const { send, episode } = roomWithPlayer()
    send(55 * minute, { kind: 'hello', name: 'Host' })
    send(56 * minute, { kind: 'depart', id: 'guest' })
    send(57 * minute, { kind: 'presence', episode, state: 'buffering' })
    const ready = send(58 * minute, { kind: 'presence', episode, state: 'ready' })
    expect(idleDeadline(ready)).toBe(hour)
    const moved = send(59 * minute, { kind: 'seek', episode, position: 42 })
    expect(idleDeadline(moved)).toBe(119 * minute)
  })

  it('resets on an explicit pause during a hold and ignores departures after expiry', () => {
    const { send, episode } = roomWithPlayer(true)
    const held = send(minute, { kind: 'presence', state: 'buffering', episode })
    expect(idleDeadline(held)).toBe(61 * minute)
    const paused = send(50 * minute, { kind: 'pause', episode })
    expect(idleDeadline(paused)).toBe(110 * minute)
    expect(send(110 * minute, { kind: 'leave' })).toBe(paused)
    expect(send(111 * minute, { kind: 'play', episode })).toBe(paused)
  })

  it('times out after the last viewer finishes, even with play intent', () => {
    const { send, episode } = roomWithPlayer(true)
    send(1, { kind: 'presence', episode, state: 'ready' }, 'guest')
    const one = send(hour, { kind: 'presence', episode, state: 'ended' })
    expect(idleDeadline(one)).toBeUndefined()
    const all = send(hour + minute, { kind: 'presence', episode, state: 'ended' }, 'guest')
    expect(all.intent).toBe(true)
    expect(roomExpired(all, 2 * hour + minute)).toBe(true)
  })

  it('keeps the ten-minute empty rule independent and starts fresh on attachment', () => {
    const { send, episode } = roomWithPlayer()
    const away = send(59 * minute, { kind: 'presence', episode, state: 'away' })
    expect(idleDeadline(away)).toBeUndefined()
    expect(send(hour, { kind: 'stay' })).toBe(away)
    expect(roomExpired(away, 69 * minute - 1)).toBe(false)
    expect(roomExpired(away, 69 * minute)).toBe(true)
    const back = send(68 * minute, { kind: 'presence', episode, state: 'ready' })
    expect(idleDeadline(back)).toBe(128 * minute)
  })
})
