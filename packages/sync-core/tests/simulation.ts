import { RoomClock } from '@samecouch/protocol'
import type { Operation, Presence, Room } from '@samecouch/protocol/messages'
import {
  DriftController,
  IntentGuard,
  autoplayRecovery,
  positionAt,
  type Clock,
  type MediaDriver,
  type RoomTransport,
  type Timeline,
} from '../src'
import { initialRoom, position, reduceRoom, type Stamp } from '../src/room'

const start = 1_800_000_000_000
const duration = 9000

/** Network edges execute at their own time, even between decoder ticks. */
class VirtualClock implements Clock {
  private time = start
  private readonly queue: { at: number; run: () => void }[] = []

  now() {
    return this.time
  }

  get quiet() {
    return this.queue.length === 0
  }

  schedule(at: number, run: () => void) {
    this.queue.push({ at, run })
    this.queue.sort((a, b) => a.at - b.at)
  }

  advance(ms: number) {
    const end = this.time + ms
    while (this.queue[0] && this.queue[0].at <= end) {
      const event = this.queue.shift()!
      this.time = event.at
      event.run()
    }
    this.time = end
  }
}

/** Each connection has a distinct clock estimate, ordered queues and replica. */
class Link implements RoomTransport {
  room = initialRoom()
  ready = true
  readonly id: string
  private readonly clock: RoomClock
  private generation = 0
  private outbound = 0
  private inbound = 0
  private sent = 0

  constructor(
    readonly index: number,
    private readonly server: VirtualClock,
    private readonly deliver: (from: string, op: Operation) => void,
  ) {
    this.id = 'viewer-' + index
    this.clock = new RoomClock(
      () => this.local(),
      () => server.now() + 4000,
    )
    this.sample()
  }

  get frequency() {
    return 1 + (this.index - 3) * 0.00002
  }

  local() {
    return (this.server.now() - start) * this.frequency
  }

  now() {
    return this.clock.now()
  }

  sample() {
    const elapsed = this.server.now() - start
    const up = 18 + ((this.index * 7 + elapsed / 30000) % 11)
    const down = (elapsed % 150000 === 30000 ? 200 : 20) + this.index
    this.clock.observe(this.local() - up - down, this.local(), this.server.now() - down)
  }

  dispatch(op: Operation) {
    if (!this.ready) return
    const generation = this.generation
    const up = 8 + this.index * 12 + ((++this.sent * 31 + this.index * 7) % 25)
    this.outbound = Math.max(this.outbound, this.server.now() + up)
    this.server.schedule(this.outbound, () => {
      if (generation === this.generation) this.deliver(this.id, op)
    })
  }

  receive(op: Operation, stamp: Stamp) {
    if (!this.ready) return
    const generation = this.generation
    const down = 10 + (7 - this.index) * 7 + ((stamp.seq * 47 + this.index * 13) % 190)
    this.inbound = Math.max(this.inbound, this.server.now() + down)
    this.server.schedule(this.inbound, () => {
      if (generation === this.generation) this.room = reduceRoom(this.room, op, stamp)
    })
  }

  close() {
    this.ready = false
    this.generation++
  }

  reconnect(snapshot: Room) {
    this.room = snapshot
    this.clock.reset()
    this.sample()
    this.ready = true
  }
}

interface Goal extends Timeline {
  seekRev: number
}

/** Simulated decoder. Correction, projection, gesture and retry policies come from production. */
class Viewer implements MediaDriver<Goal> {
  private readonly drive = new DriftController()
  private readonly intent = new IntentGuard()
  private goal?: Goal
  private revision = -1
  private bufferingUntil = 0
  private closed = false
  private finishedSeek?: number
  private inAd = false
  readonly offset: number
  precise = false
  playing = false
  adTime = 0
  rate = 1
  time = 0
  seeks = 0
  keyframeSeconds = 0
  policy: 'allow' | 'muted' | 'gesture' = 'allow'
  attempts = 0
  blocked = false
  muted = false

  constructor(readonly link: Link) {
    this.offset = link.index === 7 ? -12 : link.index * 2
  }

  presence(state: Presence) {
    this.link.dispatch({ kind: 'presence', state, episode: this.link.room.episode })
  }

  ad(active: boolean) {
    this.inAd = active
    this.presence(active ? 'in_ad' : 'ready')
    this.drive.reset()
  }

  seek(localTime: number) {
    if (this.closed || this.inAd || !this.link.ready) return
    const now = this.link.local()
    this.intent.gesture(now)
    if (!this.intent.accept('seek', localTime, now)) return
    this.time = localTime
    this.link.dispatch({
      kind: 'seek',
      position: Math.max(0, localTime - this.offset),
      episode: this.link.room.episode,
    })
  }

  private play() {
    this.attempts++
    if (this.policy === 'allow' || (this.policy === 'muted' && this.muted)) {
      this.playing = true
      return
    }
    if (autoplayRecovery('NotAllowedError', this.muted) === 'retry-muted') {
      this.muted = true
      this.play()
      return
    }
    this.muted = false
    this.blocked = true
    this.presence('blocked')
  }

  clickPrompt() {
    this.policy = 'allow'
    this.muted = false
    if (this.blocked) {
      this.blocked = false
      this.presence('ready')
    }
  }

  advance(ms: number, heartbeat: boolean) {
    if (this.closed || !this.link.ready) return
    if (this.inAd) {
      this.adTime += ms / 1000
      return
    }
    const now = this.link.local()
    if (now < this.bufferingUntil) return
    const decoded = Math.min(ms, now - this.bufferingUntil)
    if (this.playing)
      this.time += (decoded / 1000) * this.rate * (1 + (this.link.index - 3) * 0.00001)
    const { anchor, seekRev } = this.link.room
    if (!anchor) return
    if (!this.goal || anchor.rev !== this.revision || heartbeat) {
      this.revision = anchor.rev
      this.update({
        at: now,
        target: position(anchor, this.link.now()) + this.offset,
        playing: anchor.playing,
        rate: anchor.rate,
        seekRev,
      })
    } else this.tick()
  }

  update(goal: Goal) {
    this.goal = goal
    this.tick()
  }

  projectedError() {
    if (!this.goal) throw new Error('Missing playback projection')
    return Math.abs(this.time - positionAt(this.goal, this.link.local()))
  }

  /** Between clock samples a nominal decoder and the projection separate by
   * at most 40 ppm. Allow 1.2ms for 30s of drift plus 1ms for timestamp
   * rounding. Closer to the threshold stop on the next 3s heartbeat or tick. */
  coastMs() {
    if (!this.playing || this.rate !== 1 || this.goal?.rate !== 1) return 250
    const margin = (this.precise ? 0.06 : 0.15) - this.projectedError()
    return margin > 0.003 ? 30000 : margin > 0.0002 ? 3000 : 250
  }

  tick() {
    const goal = this.goal
    if (this.closed || !goal) return
    const nowMs = this.link.local()
    const target = Math.min(duration, positionAt(goal, nowMs))
    if (this.time >= duration && target === duration) {
      this.time = duration
      this.playing = false
      if (this.finishedSeek !== goal.seekRev) this.presence('ended')
      this.finishedSeek = goal.seekRev
      return
    }
    const correction = this.drive.correct({
      precise: this.precise,
      nowMs,
      time: this.time,
      actualRate: this.rate,
      rate: goal.rate,
      playing: goal.playing,
      running: this.playing && nowMs >= this.bufferingUntil,
      target,
      seekRev: goal.seekRev,
    })
    this.rate = correction.rate
    if (correction.seekTo !== undefined) {
      this.seeks++
      this.intent.expect('seek', correction.seekTo, nowMs)
      this.time = this.keyframeSeconds
        ? Math.floor(correction.seekTo / this.keyframeSeconds) * this.keyframeSeconds
        : correction.seekTo
      this.bufferingUntil = nowMs + (this.keyframeSeconds ? 500 : 0)
    }
    if (!goal.playing) this.playing = false
    else if (!this.playing && !this.blocked) this.play()
  }

  close(pause: boolean) {
    this.closed = true
    if (pause) this.playing = false
  }
}

export class Watch {
  private sequence = 0
  readonly clock = new VirtualClock()
  room = initialRoom()
  readonly viewers = Array.from(
    { length: 8 },
    (_, i) => new Viewer(new Link(i, this.clock, (from, op) => this.deliver(from, op))),
  )

  constructor(playing = true) {
    for (const { link } of this.viewers) link.dispatch({ kind: 'hello', name: link.id })
    this.advance(500)
    this.viewers[0]!.link.dispatch({
      kind: 'media',
      media: { mediaUrl: '', mediaId: 'movie', title: 'Two-hour test', duration },
      position: 60,
      rate: 1,
      playing,
      episode: 0,
    })
    this.advance(500)
    for (const viewer of this.viewers) viewer.presence('ready')
    this.advance(500)
  }

  private deliver(from: string, operation: Operation) {
    const stamp = { time: this.clock.now(), from, host: from === 'viewer-0', seq: ++this.sequence }
    this.room = reduceRoom(this.room, operation, stamp)
    for (const { link } of this.viewers) link.receive(operation, stamp)
  }

  advance(durationMs: number) {
    const end = this.clock.now() + durationMs
    while (this.clock.now() < end) this.step(Math.min(250, end - this.clock.now()))
  }

  steadyStep(end: number, dense: boolean) {
    if (dense || !this.clock.quiet) return this.step(250)
    // A long step must start and finish on heartbeat boundaries.
    const elapsed = this.clock.now() - start
    let step = elapsed % 3000 ? 3000 - (elapsed % 3000) : 30000 - (elapsed % 30000)
    for (const viewer of this.viewers) step = Math.min(step, viewer.coastMs())
    this.step(Math.min(step, end - this.clock.now()))
  }

  private step(ms: number) {
    this.clock.advance(ms)
    const elapsed = this.clock.now() - start
    for (const viewer of this.viewers) {
      if (viewer.link.ready && elapsed % 30000 === 0) viewer.link.sample()
      viewer.advance(ms, elapsed % 3000 === 0)
    }
  }

  spread() {
    const moments = this.viewers.map((viewer) => viewer.time - viewer.offset)
    return Math.max(...moments) - Math.min(...moments)
  }
}
