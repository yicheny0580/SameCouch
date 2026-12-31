import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { checkAccess, welcomeAccess } from './access'

const get = vi.fn<() => Promise<{ accessCheckedAt?: unknown }>>()
const set = vi.fn(async () => {})
const remove = vi.fn(async () => {})

class Probe {
  static current: Probe
  close = vi.fn()
  onmessage?: (event: { data: string }) => void
  onclose?: () => void
  onerror?: () => void
  constructor(readonly url: string) {
    Probe.current = this
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  get.mockResolvedValue({})
  vi.stubGlobal('chrome', { storage: { session: { get, set, remove } } })
  vi.stubGlobal('SAMECOUCH_LOCAL', false)
  vi.stubGlobal('SAMECOUCH_RELAY', 'wss://relay.example.invalid')
  vi.stubGlobal('WebSocket', Probe)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shares a live handshake and keeps only its success time for the welcome screen', async () => {
  const first = checkAccess()
  expect(checkAccess()).toBe(first)
  const probe = Probe.current
  expect(probe.url).toBe('wss://relay.example.invalid/v1/session')
  probe.onmessage?.({ data: 'ready' })
  expect(await first).toBe(true)
  expect(set).toHaveBeenCalledExactlyOnceWith({ accessCheckedAt: Date.now() })
  expect(probe.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  get.mockResolvedValue({ accessCheckedAt: Date.now() })
  vi.advanceTimersByTime(15 * 60_000 - 1)
  expect(await welcomeAccess()).toBe(true)
  expect(Probe.current).toBe(probe)
  expect(set).toHaveBeenCalledOnce()
  // Landing links and reconnects must bypass even a recent success.
  const second = checkAccess()
  expect(Probe.current).not.toBe(probe)
  const opening = welcomeAccess()
  Probe.current.onclose?.()
  expect(await second).toBe(false)
  expect(await opening).toBe(false)
  expect(remove).toHaveBeenCalledExactlyOnceWith('accessCheckedAt')
})

it.each([undefined, 'today', NaN, -1, 15 * 60_000])(
  'probes for missing, invalid, future or expired timestamps (age %s)',
  async (age) => {
    get.mockResolvedValue({ accessCheckedAt: typeof age === 'number' ? Date.now() - age : age })
    const previous = Probe.current
    const first = welcomeAccess()
    const second = welcomeAccess()
    await vi.advanceTimersByTimeAsync(0)
    expect(Probe.current).not.toBe(previous)
    Probe.current.onmessage?.({ data: 'ready' })
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(set).toHaveBeenCalledOnce()
  },
)

it('uses a real response when session storage is unavailable and never caches a failure', async () => {
  get.mockRejectedValueOnce(new Error('Unavailable'))
  remove.mockRejectedValueOnce(new Error('Unavailable'))
  const first = welcomeAccess()
  await vi.advanceTimersByTimeAsync(0)
  Probe.current.onerror?.()
  expect(await first).toBe(false)
  expect(set).not.toHaveBeenCalled()
  set.mockRejectedValueOnce(new Error('Unavailable'))
  const next = welcomeAccess()
  await vi.advanceTimersByTimeAsync(0)
  Probe.current.onmessage?.({ data: 'ready' })
  expect(await next).toBe(true)
})

it('treats a redirect, unrelated frame, timeout or construction failure as no access', async () => {
  const failed = checkAccess()
  Probe.current.onerror?.()
  expect(await failed).toBe(false)
  const wrong = checkAccess()
  Probe.current.onmessage?.({ data: 'wrong' })
  expect(await wrong).toBe(false)
  const silent = checkAccess()
  vi.advanceTimersByTime(6000)
  expect(await silent).toBe(false)
  expect(Probe.current.close).toHaveBeenCalledOnce()
  vi.stubGlobal('WebSocket', undefined)
  expect(await checkAccess()).toBe(false)
})
it('does not need a socket on loopback', async () => {
  vi.stubGlobal('SAMECOUCH_LOCAL', true)
  vi.stubGlobal('WebSocket', undefined)
  expect(await checkAccess()).toBe(true)
  expect(await welcomeAccess()).toBe(true)
  expect(get).not.toHaveBeenCalled()
})
