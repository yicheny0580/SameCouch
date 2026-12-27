import type { Operation, Room } from '@samecouch/protocol/messages'

/** Estimated server time in milliseconds. Media positions use seconds. */
export interface Clock {
  now(): number
}

/** Commands change the local replica only through ordered delivery. */
export interface RoomTransport extends Clock {
  readonly room: Room
  readonly ready: boolean
  dispatch(op: Operation): void
  close(): void
}

/** One binding. The adapter owns its projection type and scheduling. */
export interface MediaDriver<Goal> {
  update(goal: Goal): void
  tick(): void
  close(pause: boolean): void
}
