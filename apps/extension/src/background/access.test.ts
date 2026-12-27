import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { checkAccess } from './access'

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
  vi.stubGlobal('SAMECOUCH_LOCAL', false)
  vi.stubGlobal('SAMECOUCH_RELAY', 'wss://relay.example.invalid')
  vi.stubGlobal('WebSocket', Probe)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shares only the current handshake and never includes a room or key', async () => {
  const first = checkAccess()
  expect(checkAccess()).toBe(first)
  const probe = Probe.current
  expect(probe.url).toBe('wss://relay.example.invalid/v1/session')
  probe.onmessage?.({ data: 'ready' })
  expect(await first).toBe(true)
  expect(probe.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  const second = checkAccess()
  expect(Probe.current).not.toBe(probe)
  Probe.current.onclose?.()
  expect(await second).toBe(false)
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
})
