import type {
  Media,
  Member,
  Operation,
  PlaybackAnchor,
  Presence,
  Room,
} from '@samecouch/protocol/messages'

/** The relay stamps receipt once. The same commands produce the same timeline on every machine. */
export interface Stamp {
  from: string
  host: boolean
  seq: number
  time: number
  creatorId?: string
}

export const LOST_PLAYER_GRACE_MS = 2_000
export const MAX_MISSING_MS = 30_000
export const EMPTY_ROOM_MS = 10 * 60_000
export const IDLE_ROOM_MS = 60 * 60_000
export const IDLE_WARNING_MS = 60_000

export function initialRoom(): Room {
  return {
    rev: 0,
    episode: 0,
    seekRev: 0,
    anchor: null,
    locked: false,
    couch: true,
    intent: false,
    emptySince: null,
    members: {},
  }
}

export function position(anchor: PlaybackAnchor | null, now: number): number {
  if (!anchor) return 0
  const elapsed = anchor.playing ? Math.max(0, now - anchor.anchorServerTime) / 1000 : 0
  // The first published duration describes one cut. Others can have longer
  // credits or a negative local offset. Only the individual player clamps time.
  return anchor.anchorMediaTime + elapsed * anchor.rate
}

export const active = (state: Presence) => state !== 'waiting' && state !== 'away'

export function hasOtherPlayer(room: Room, me: string) {
  return Object.entries(room.members).some(
    ([id, m]) => id !== me && active(m.state) && m.state !== 'missing',
  )
}

export function holds(room: Room): Member[] {
  return Object.values(room.members).filter(
    (m) =>
      m.state === 'preparing' ||
      (room.couch &&
        (m.state === 'buffering' ||
          m.state === 'in_ad' ||
          m.state === 'missing' ||
          m.state === 'blocked')),
  )
}

export function nextEpisode(room: Room): Media | null {
  const viewers = Object.values(room.members).filter((m) => active(m.state))
  if (!viewers.length || viewers.some((m) => m.state !== 'ended' || !m.next)) return null
  const choices = viewers.flatMap((m) => (m.next ? [m.next] : []))
  const [first] = choices
  if (!first || choices.some((m) => m.mediaId !== first.mediaId)) return null
  return first
}

/** Once the clock stops, use ordered room time even with every panel closed. */
export function idleDeadline(room: Room) {
  if (room.emptySince !== null || !room.anchor || room.anchor.playing) return
  return (room.idleSince ?? room.anchor.anchorServerTime) + IDLE_ROOM_MS
}

export function roomExpired(room: Room, now: number) {
  if (room.emptySince !== null) return now - room.emptySince >= EMPTY_ROOM_MS
  const deadline = idleDeadline(room)
  return deadline !== undefined && now >= deadline
}
export function canControl(room: Room, host: boolean) {
  return host || !room.locked
}

const controls = new Set<Operation['kind']>([
  'media',
  'advance',
  'play',
  'pause',
  'continue',
  'seek',
  'skip',
  'rate',
  'couch',
])

function applyMember(room: Room, id: string, member: Member) {
  room.members[id] = member
}

function selectMedia(
  room: Room,
  stamp: Stamp,
  media: Media,
  time: number,
  rate: number,
  playing: boolean,
  advance: boolean,
) {
  const { seq, from } = stamp
  room.episode = seq
  room.seekRev = seq
  room.emptySince = null
  room.intent = playing
  room.anchor = {
    ...media,
    rate,
    rev: seq,
    anchorMediaTime: time,
    anchorServerTime: stamp.time,
    playing: false,
    updatedBy: from,
  }
  for (const [id, m] of Object.entries(room.members)) {
    // Early finishers with no confirmed successor are never navigated by another viewer.
    const continuing = advance && m.next?.mediaId === media.mediaId
    const state = continuing ? 'preparing' : !advance && id === from ? 'ready' : 'waiting'
    applyMember(room, id, { ...m, next: null, state, since: stamp.time })
  }
}

/** A playback intent is never inferred from browser readiness. */
export function reduceRoom(previous: Room, event: Operation, stamp: Stamp): Room {
  const { seq, from, time, host } = stamp
  if (seq <= previous.rev || ('episode' in event && event.episode !== previous.episode))
    return previous
  // A late leave must not turn an expired pause into another ten-minute room.
  if (roomExpired(previous, time)) return previous
  if (controls.has(event.kind) && !canControl(previous, host)) return previous
  const self = previous.members[from]
  if (!self && event.kind !== 'hello') return previous
  if (event.kind === 'stay')
    return idleDeadline(previous) === undefined
      ? previous
      : { ...previous, rev: seq, idleSince: time }
  const room: Room = { ...previous, members: { ...previous.members }, rev: seq }
  const anchor = previous.anchor
  let target = position(anchor, time)
  let rate = anchor?.rate ?? 1
  let timelineChange = false
  switch (event.kind) {
    case 'hello':
      if (host) delete room.hostAbsentSince
      applyMember(room, from, {
        name: event.name,
        host,
        state: self?.state ?? 'waiting',
        since: self?.since ?? time,
        next: self?.next ?? null,
      })
      break
    case 'depart':
    case 'leave': {
      // The coordinator checks actual absence against the transport roster before reducing depart.
      const id = event.kind === 'leave' ? from : event.id
      if (event.kind === 'depart' && id === stamp.creatorId && room.locked) {
        if (room.members[id]?.host) room.hostAbsentSince = time
        else if (
          room.hostAbsentSince !== undefined &&
          time - room.hostAbsentSince >= MAX_MISSING_MS
        ) {
          room.locked = false
          delete room.hostAbsentSince
        } else return previous
      } else if (room.members[id]?.host) {
        if (event.kind !== 'leave' && room.locked) return previous
        room.locked = false
        delete room.hostAbsentSince
      } else if (!room.members[id]) return previous
      delete room.members[id]
      break
    }
    case 'presence':
      if (!self || event.state === self.state) return previous
      // A late joiner or someone already skipped cannot interrupt the movie
      // until their player has successfully joined the current episode.
      if (!active(self.state) && event.state !== 'ready' && event.state !== 'away') return previous
      applyMember(room, from, {
        ...self,
        state: event.state,
        since: time,
        next: event.state === 'ended' ? self.next : null,
      })
      break
    case 'next':
      if (!self || !active(self.state) || !anchor || event.media?.mediaId === anchor.mediaId)
        return previous
      applyMember(room, from, { ...self, state: 'ended', next: event.media, since: time })
      break
    case 'advance': {
      const next = nextEpisode(previous)
      if (!next || next.mediaId !== event.mediaId) return previous
      selectMedia(room, stamp, next, 0, rate, previous.intent, true)
      break
    }
    case 'media':
      selectMedia(room, stamp, event.media, event.position, event.rate, event.playing, false)
      break
    case 'lock':
      if (!host) return previous
      delete room.hostAbsentSince
      room.locked = event.enabled
      break
    case 'couch':
      room.couch = event.enabled
      break
    case 'continue':
      for (const [id, m] of Object.entries(room.members)) {
        if (['preparing', 'buffering', 'in_ad', 'missing', 'blocked'].includes(m.state))
          applyMember(room, id, { ...m, state: 'away', since: time, next: null })
      }
      // Continue releases temporary holds. It must never override a deliberate pause.
      break
    case 'play':
    case 'pause':
      if (!anchor) return previous
      room.intent = event.kind === 'play'
      // The player stopped before this command reached the relay. Use its
      // content time, unless a newer command or hold already moved the clock.
      if (
        event.kind === 'pause' &&
        anchor.playing &&
        self?.state === 'ready' &&
        event.frame?.anchorRev === anchor.rev
      )
        target = event.frame.position
      break
    case 'seek':
    case 'skip':
      if (!anchor) return previous
      // Resolve each step against the position at its ordered arrival. Two
      // quick clicks can originate from the same stale panel snapshot.
      if (event.kind === 'skip')
        target = Math.min(target, anchor.duration || Infinity) + event.delta
      else target = event.position
      target = Math.max(0, Math.min(target, anchor.duration || 1e8))
      room.seekRev = seq
      timelineChange = true
      for (const [id, m] of Object.entries(room.members)) {
        if (m.state === 'ended')
          applyMember(room, id, { ...m, state: 'ready', since: time, next: null })
      }
      break
    case 'rate':
      rate = event.rate
      timelineChange = true
      break
  }

  if (!room.anchor) room.emptySince ??= time
  if (room.anchor) {
    const members = Object.values(room.members)
    const watching = members.some((m) => active(m.state) && m.state !== 'missing')
    if (!watching) {
      room.emptySince ??= time
      room.intent = false
    } else room.emptySince = null
    const playing =
      room.intent &&
      watching &&
      !holds(room).length &&
      members.some((m) => active(m.state) && m.state !== 'ended')
    const newMedia = previous.episode !== room.episode
    if (!watching || playing) delete room.idleSince
    else if (
      newMedia ||
      previous.anchor?.playing ||
      previous.emptySince !== null ||
      timelineChange ||
      room.intent !== previous.intent ||
      event.kind === 'continue' ||
      (event.kind === 'lock' && previous.locked !== room.locked) ||
      (event.kind === 'couch' && previous.couch !== room.couch)
    )
      room.idleSince = time
    if (
      newMedia ||
      timelineChange ||
      room.anchor.playing !== playing ||
      room.intent !== previous.intent
    ) {
      room.anchor = {
        ...room.anchor,
        rev: seq,
        updatedBy: from,
        playing,
        anchorServerTime: time,
        anchorMediaTime: newMedia ? room.anchor.anchorMediaTime : target,
        rate: newMedia ? room.anchor.rate : rate,
      }
    }
  }
  return room
}
