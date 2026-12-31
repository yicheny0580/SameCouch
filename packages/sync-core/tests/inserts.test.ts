import { describe, expect, it } from 'vitest'
import { InsertTimeline } from '../src'

describe('completed in-stream ad breaks', () => {
  it('maps only completed ranges, treats their interior as one content time and resumes at the far edge', () => {
    const t = new InsertTimeline()
    expect(t.record(12, 27)).toBe(true)
    expect(t.record(12, 27)).toBe(false)
    expect([0, 11, 12, 20, 27, 42, 219].map((x) => t.content(x))).toEqual([
      0, 11, 12, 12, 12, 27, 204,
    ])
    expect([0, 11, 12, 27, 204].map((x) => t.stream(x))).toEqual([0, 11, 27, 42, 219])
    expect(t.stream(t.content(70))).toBe(70)
  })

  it('does not send a viewer back into a just-finished break when a peer entered first', () => {
    const t = new InsertTimeline()
    t.record(12, 27)
    expect(t.stream(t.resume(11.8, 27.03))).toBe(27)
    expect(t.resume(10, 27.03)).toBe(10)
    expect(t.resume(11.8, 11.9)).toBe(11.8)
    expect(t.resume(11.8, 31)).toBe(11.8)
    expect(t.resume(12.4, 27.03)).toBe(12.4)
  })

  it('composes with an editable offset and supports backtracking across multiple breaks', () => {
    const t = new InsertTimeline()
    t.record(130, 140)
    t.record(12, 27)
    expect(t.stream(110 + 5)).toBe(140)
    expect(t.content(145) - 5).toBe(115)
    expect(t.stream(6 + 5)).toBe(11)
    expect(t.stream(29 + 5)).toBe(49)
    for (let i = 0; i < 300; i += 0.125) expect(t.content(t.stream(i))).toBe(i)
  })

  it('does not add the same pod twice, trust invalid spans or silently extend a previous interval', () => {
    const t = new InsertTimeline()
    for (const [start, end] of [
      [12, 27],
      [12, 27],
      [12.05, 27.05],
      [15, 22],
      [11.9, 26.9],
      [-2, 3],
      [34, 31],
      [NaN, 22],
      [68, Infinity],
    ] as const)
      t.record(start, end)
    expect(t.stream(13)).toBe(28)
    expect(t.content(40)).toBe(25)
    expect(t.stream(10)).toBe(10)
  })
})
