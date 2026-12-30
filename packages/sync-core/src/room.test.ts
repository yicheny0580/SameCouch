import { describe, it, expect } from 'vitest'
import type { Operation } from '@samecouch/protocol/messages'
import {
  reduceRoom,
  initialRoom,
  position,
  nextEpisode,
  holds,
  roomExpired,
  EMPTY_ROOM_MS,
} from './room'

const first = {
  mediaId: 'show/1',
  mediaUrl: 'https://example.test/show/1',
  title: 'Episode 1',
  duration: 1200,
}
const second = { ...first, mediaId: 'show/2' }
function twoViewers() {
  let room = initialRoom()
  let seq = 0
  function act(from: string, op: Operation, time = 1000) {
    room = reduceRoom(room, op, { from, time, host: from === 'a', seq: ++seq, creatorId: 'a' })
    return room
  }
  act('a', { kind: 'hello', name: 'Alice' })
  act('b', { kind: 'hello', name: 'Bob' })
  const { episode } = act('a', {
    kind: 'media',
    media: first,
    episode: 0,
    playing: true,
    position: 120,
    rate: 1,
  })
  act('b', { kind: 'presence', episode, state: 'ready' })
  return { act, episode }
}
describe('ordered room behavior', () => {
  it('freezes the reported frame despite delivery delay and resumes from that position', () => {
    const { act, episode } = twoViewers()
    const frame = { anchorRev: episode, position: 121.015 }
    const paused = act('b', { kind: 'pause', episode, frame }, 2460)
    expect(paused.intent).toBe(false)
    expect(position(paused.anchor, 5000)).toBe(frame.position)
    expect(paused.seekRev).toBe(episode)
    const resumed = act('a', { kind: 'play', episode }, 6000)
    expect(position(resumed.anchor, 7000)).toBeCloseTo(frame.position + 1, 5)
  })

  it('honors a delayed pause without undoing a newer seek or moving an already paused room', () => {
    const { act, episode } = twoViewers()
    const pause = { kind: 'pause', episode, frame: { anchorRev: episode, position: 121 } } as const
    const sought = act('a', { kind: 'seek', episode, position: 67 }, 2100)
    const paused = act('b', pause, 2175)
    expect(paused.intent).toBe(false)
    expect(position(paused.anchor, 3000)).toBeCloseTo(67.075, 5)
    expect(paused.seekRev).toBe(sought.seekRev)
    const again = act('a', { ...pause, frame: { anchorRev: paused.rev, position: 7 } }, 3400)
    expect(again.anchor).toEqual(paused.anchor)
  })

  it('never accepts a pause position from a locked guest, a different episode or a player on hold', () => {
    const { act, episode } = twoViewers()
    const pause = { kind: 'pause', episode, frame: { anchorRev: episode, position: 5 } } as const
    const locked = act('a', { kind: 'lock', enabled: true }, 1200)
    expect(act('b', pause, 1300)).toBe(locked)
    expect(act('a', { ...pause, episode: 0 }, 1350)).toBe(locked)
    const held = act('a', { kind: 'presence', episode, state: 'buffering' }, 1500)
    const paused = act('a', { ...pause, frame: { anchorRev: held.rev, position: 5 } }, 1700)
    expect(paused.intent).toBe(false)
    expect(position(paused.anchor, 2500)).toBe(120.5)
  })

  it('expires abandoned invitations even when no one ever attached a player', () => {
    const r = reduceRoom(
      initialRoom(),
      { kind: 'hello', name: 'Ana' },
      { from: 'a', host: true, time: 100, seq: 1 },
    )
    expect(roomExpired(r, 100 + EMPTY_ROOM_MS - 1)).toBe(false)
    expect(roomExpired(r, 100 + EMPTY_ROOM_MS)).toBe(true)
    const playing = reduceRoom(
      r,
      { kind: 'media', media: first, episode: 0, rate: 1, position: 0, playing: false },
      { from: 'a', host: true, time: 500, seq: 2 },
    )
    expect(playing.emptySince).toBeNull()
  })
  it('keeps a longer edition moving after the reference cut ends, even with a negative offset', () => {
    const { act, episode } = twoViewers()
    act('a', { kind: 'seek', episode, position: 1199 }, 2000)
    const tail = act('a', { kind: 'next', episode, media: second }, 3000)
    expect(position(tail.anchor, 9000)).toBe(1206)
    expect(position(tail.anchor, 9000) - 4).toBe(1202)
    expect(nextEpisode(tail)).toBeNull()
    const paused = act('b', { kind: 'pause', episode }, 10_000)
    expect(position(paused.anchor, 18_000)).toBe(1207)
    expect(nextEpisode(act('b', { kind: 'next', episode, media: second }, 20_000))).toEqual(second)
    const following = act('a', { kind: 'advance', episode, mediaId: second.mediaId }, 21_000)
    expect(following.intent).toBe(false)
    expect(position(following.anchor, 25_000)).toBe(0)
  })
  it('prevents new or away participants from forcing an ad or a stalled player on others', () => {
    const { act, episode } = twoViewers()
    const joined = act('c', { kind: 'hello', name: 'Chris' })
    for (const state of [
      'blocked',
      'missing',
      'buffering',
      'in_ad',
      'ended',
      'preparing',
    ] as const) {
      expect(act('c', { kind: 'presence', episode, state })).toBe(joined)
    }
    act('c', { kind: 'presence', episode, state: 'ready' })
    expect(act('c', { kind: 'presence', episode, state: 'in_ad' }).anchor?.playing).toBe(false)
    const away = act('a', { kind: 'continue', episode })
    expect(act('c', { kind: 'presence', episode, state: 'buffering' })).toBe(away)
    expect(away.anchor?.playing).toBe(true)
  })
  it('requires explicit agreement from ended viewers until they step away', () => {
    const { act, episode } = twoViewers()
    act('a', { kind: 'next', episode, media: second })
    const waiting = act('b', { kind: 'presence', episode, state: 'ended' })
    expect(nextEpisode(waiting)).toBeNull()
    expect(waiting.anchor?.playing).toBe(false)
    expect(nextEpisode(act('b', { kind: 'presence', episode, state: 'away' }))).toEqual(second)
  })
  it('preserves the lock across short host absences, while releasing the absent host’s hold', () => {
    const { act, episode } = twoViewers()
    act('a', { kind: 'lock', enabled: true })
    act('a', { kind: 'presence', episode, state: 'in_ad' })
    const gone = act('b', { kind: 'depart', id: 'a' }, 3000)
    expect(gone.anchor?.playing).toBe(true)
    expect(gone.hostAbsentSince).toBe(3000)
    expect(act('b', { kind: 'depart', id: 'a' }, 32999)).toBe(gone)
    const back = act('a', { kind: 'hello', name: 'Alice' }, 33000)
    expect(back.locked).toBe(true)
    expect(back.hostAbsentSince).toBeUndefined()
    expect(act('b', { kind: 'seek', episode, position: 4 }, 33001)).toBe(back)
    act('b', { kind: 'depart', id: 'a' }, 35000)
    const released = act('b', { kind: 'depart', id: 'a' }, 65000)
    expect(released.locked).toBe(false)
    expect(released.hostAbsentSince).toBeUndefined()
  })
  it('applies successive steps at the ordered room position, clamped to the shared timeline', () => {
    const { act, episode } = twoViewers()
    const forward = { kind: 'skip', episode, delta: 10 } as const
    const back = { kind: 'skip', episode, delta: -10 } as const
    act('a', forward, 2000)
    const twice = act('a', forward, 2500)
    expect(twice.anchor?.anchorMediaTime).toBe(141.5)
    expect(twice.seekRev).toBe(twice.rev)
    act('a', { kind: 'pause', episode }, 3000)
    expect(act('b', back, 3200).anchor?.anchorMediaTime).toBe(132)
    act('a', { kind: 'seek', episode, position: 1198 }, 3500)
    expect(act('b', forward, 3800).anchor?.anchorMediaTime).toBe(1200)
    act('b', { kind: 'next', episode, media: second }, 3900)
    expect(act('a', back, 4000).members.b).toMatchObject({ state: 'ready', next: null })
    act('b', { kind: 'seek', episode, position: 3 }, 4200)
    expect(act('b', back, 4400).anchor?.anchorMediaTime).toBe(0)
    const locked = act('a', { kind: 'lock', enabled: true }, 4600)
    expect(act('b', forward, 4800)).toBe(locked)
    expect(act('a', { ...forward, episode: episode - 1 }, 5000)).toBe(locked)
  })
  it('composes simultaneous commands and drops a delayed echo', () => {
    const { act, episode } = twoViewers()
    act('a', { kind: 'seek', episode, position: 600 })
    const r = act('b', { kind: 'pause', episode })
    expect(position(r.anchor, 10_000)).toBe(600)
    expect(
      reduceRoom(
        r,
        { kind: 'play', episode },
        { time: 1002, from: 'a', seq: r.rev - 1, host: true },
      ),
    ).toBe(r)
  })
  it('preserves a deliberate pause during overlapping holds', () => {
    const { act, episode } = twoViewers()
    const r = act('a', { kind: 'presence', episode, state: 'buffering' }, 2000)
    expect(position(r.anchor, 5000)).toBe(121)
    expect(r.intent).toBe(true)
    expect(act('b', { kind: 'seek', episode, position: 62 }, 2500).anchor?.playing).toBe(false)
    expect(holds(act('b', { kind: 'presence', episode, state: 'in_ad' }, 3000))).toHaveLength(2)
    act('b', { kind: 'pause', episode }, 3100)
    act('a', { kind: 'presence', episode, state: 'ready' }, 4000)
    expect(act('b', { kind: 'presence', episode, state: 'ready' }, 5000).anchor?.playing).toBe(
      false,
    )
  })
  it('gives the room one release for a long hold and honors solo catch-up', () => {
    const { act, episode } = twoViewers()
    act('a', { kind: 'presence', episode, state: 'missing' })
    expect(act('b', { kind: 'continue', episode }).anchor?.playing).toBe(true)
    act('a', { kind: 'presence', episode, state: 'in_ad' })
    expect(act('b', { kind: 'couch', enabled: false }).anchor?.playing).toBe(true)
  })
  it('enforces authenticated host authority without silencing readiness', () => {
    const { act, episode } = twoViewers()
    const r = act('a', { kind: 'lock', enabled: true })
    expect(act('b', { kind: 'lock', enabled: false })).toBe(r)
    expect(act('b', { kind: 'seek', position: 500, episode })).toBe(r)
    expect(act('b', { kind: 'presence', episode, state: 'buffering' }).anchor?.playing).toBe(false)
    expect(act('a', { kind: 'leave' }).locked).toBe(false)
  })
  it('does not interrupt the tail of a longer cut, advances once and ignores old readiness', () => {
    const { act, episode } = twoViewers()
    const early = act('a', { kind: 'next', episode, media: second })
    expect(early.anchor?.playing).toBe(true)
    expect(nextEpisode(early)).toBeNull()
    expect(act('a', { kind: 'advance', episode, mediaId: second.mediaId })).toBe(early)
    act('b', { kind: 'next', episode, media: second })
    const next = act('a', { kind: 'advance', episode, mediaId: second.mediaId })
    expect(next.anchor?.playing).toBe(false)
    expect(act('b', { kind: 'presence', episode, state: 'ready' })).toBe(next)
    act('a', { kind: 'presence', episode: next.episode, state: 'ready' })
    expect(
      act('b', { kind: 'presence', episode: next.episode, state: 'ready' }).anchor?.playing,
    ).toBe(true)
  })
  it('requires agreement for conflicting recommendations, cancels readiness on a rewind', () => {
    const { act, episode } = twoViewers()
    act('a', { kind: 'next', episode, media: second })
    expect(
      nextEpisode(act('b', { kind: 'next', episode, media: { ...second, mediaId: 'trailer' } })),
    ).toBeNull()
    expect(act('a', { kind: 'seek', episode, position: 14 }).members.b?.next).toBeNull()
  })
  it('freezes when all players are lost, expires once, and requires intentional resume', () => {
    const { act, episode } = twoViewers()
    act('a', { kind: 'presence', episode, state: 'missing' }, 2000)
    const r = act('b', { kind: 'presence', episode, state: 'missing' }, 8000)
    expect(r.emptySince).toBe(8000)
    expect(roomExpired(r, 8000 + EMPTY_ROOM_MS)).toBe(true)
    const back = act('b', { kind: 'presence', episode, state: 'ready' }, 9000)
    expect(back.intent).toBe(false)
    expect(position(back.anchor, 10000)).toBe(121)
  })
})
