export type Action = 'play' | 'pause' | 'seek' | 'rate'

type Expectation = { value: number; sent: number; until: number }

/**
 * A trusted media event can be caused by either our own command or a click.
 * Require a separate, recent physical gesture and ignore expected results.
 */
export class IntentGuard {
  private readonly pending = new Map<Action, Expectation>()
  private gestureAt = -Infinity
  private readonly consumed = new Set<Action>()

  gesture(nowMs: number): void {
    this.gestureAt = nowMs
    this.consumed.clear()
  }

  recent(nowMs: number): boolean {
    return nowMs - this.gestureAt <= 1200
  }

  expect(action: Action, value: number, nowMs: number): void {
    this.pending.set(action, {
      value,
      sent: nowMs,
      until: nowMs + (action === 'seek' ? 2500 : 1000),
    })
  }

  accept(action: Action, value: number, nowMs: number): boolean {
    const expected = this.pending.get(action)
    this.pending.delete(action)
    if (
      expected &&
      nowMs <= expected.until &&
      (this.gestureAt <= expected.sent ||
        Math.abs(value - expected.value) <= (action === 'seek' ? 0.5 : 0.001))
    ) {
      // Ignore further events from the same scripted action until fresh input.
      if (this.gestureAt <= expected.sent) this.consumed.add(action)
      return false
    }
    if (!this.recent(nowMs) || this.consumed.has(action)) return false
    this.consumed.add(action)
    return true
  }

  clear(): void {
    this.pending.clear()
    this.gestureAt = -Infinity
    this.consumed.clear()
  }
}
