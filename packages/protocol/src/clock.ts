interface Sample {
  rtt: number
  offset: number
}

/** Timestamp network edges with a monotonic client clock. Recompute from a rolling window
 * so a single fast sample isn't authoritative forever. Server time is Unix milliseconds. */
export class RoomClock {
  private samples: Sample[] = []
  private offset: number

  constructor(
    private readonly monotonic: () => number = () => performance.now(),
    wall: () => number = Date.now,
  ) {
    this.offset = wall() - monotonic()
  }

  now(): number {
    return Math.round(this.monotonic() + this.offset)
  }

  observe(sent: number, received: number, server: number): void {
    const rtt = received - sent
    if (rtt < 0 || rtt > 5_000 || !Number.isSafeInteger(server)) return
    const offset = server - (sent + rtt / 2)
    this.samples.push({ rtt, offset })
    if (this.samples.length > 9) this.samples.shift()
    const offsets = [...this.samples]
      .sort((a, b) => a.rtt - b.rtt)
      .slice(0, 5)
      .map((s) => s.offset)
      .sort((a, b) => a - b)
    const mid = Math.floor(offsets.length / 2)
    this.offset = (offsets[mid]! + offsets[offsets.length - 1 - mid]!) / 2
  }

  reset(): void {
    // Retain the current estimate until the first fresh observation after reconnect.
    this.samples = []
  }
}
