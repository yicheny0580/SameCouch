// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { DriverMessage, DriverSync, FrameMessage } from '../types'

type Receiver = (
  message: DriverMessage,
  sender: chrome.runtime.MessageSender,
  reply: (value: { ok: boolean }) => void,
) => void

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

async function frame() {
  vi.useFakeTimers()
  history.replaceState({}, '', '/episode/1')
  const messages: FrameMessage[] = []
  const runtime = {
    id: 'test-extension',
    sendMessage: async (message: FrameMessage) => {
      messages.push(message)
    },
    onMessage: { addListener: vi.fn<(receiver: Receiver) => void>(), removeListener: vi.fn() },
  }
  vi.stubGlobal('chrome', { runtime })
  const video = document.createElement('video')
  document.body.append(video)
  Object.defineProperties(video, { duration: { value: 204 }, readyState: { value: 4 } })
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => {})
  async function inject() {
    vi.resetModules()
    await import('./index')
    const packet = messages.at(-1)
    if (packet?.type !== 'candidates' || !packet.videos[0]) throw new Error('No player discovered')
    return packet.videos[0].videoId
  }
  const videoId = await inject()
  const sync: DriverSync = {
    to: 'driver',
    type: 'sync',
    anchorRev: 7,
    videoId,
    generation: 5,
    episode: 7,
    target: 30,
    at: Date.now(),
    playing: false,
    rate: 1,
    manualAd: false,
    control: true,
    seekRev: 7,
  }
  function receive(message: DriverMessage, sender = runtime.id) {
    const listener = runtime.onMessage.addListener.mock.lastCall?.[0]
    if (!listener) throw new Error('No driver listener')
    let result: boolean | undefined
    listener(message, { id: sender }, ({ ok }) => {
      result = ok
    })
    return result
  }
  dispose = () => receive({ to: 'driver', type: 'release' })
  return { sync, inject, receive, video, pause, runtime, messages }
}

it('outlines one local candidate temporarily without changing playback or reporting an action', async () => {
  const { receive, video, messages, sync } = await frame()
  const cancel = vi.fn()
  const animate = vi.fn(() => ({ cancel }))
  Object.defineProperty(video, 'animate', { value: animate })
  const intent = { to: 'driver', type: 'highlight', videoId: sync.videoId } as const
  receive(intent, 'other')
  receive({ ...intent, videoId: 'missing' })
  expect(animate).not.toHaveBeenCalled()
  receive(intent)
  expect(animate).toHaveBeenCalledTimes(1)
  receive({ to: 'driver', type: 'highlight' })
  expect(cancel).toHaveBeenCalledTimes(1)
  receive(intent)
  receive({ to: 'driver', type: 'release' })
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(video.currentTime).toBe(0)
  expect(messages.some((m) => m.type === 'report')).toBe(false)
})

it('deduplicates injection and rejects wrong senders, stale selections and late unload actions', async () => {
  const { runtime, messages, sync, inject, receive, video, pause } = await frame()
  expect(await inject()).toBe(sync.videoId)
  expect(runtime.onMessage.addListener).toHaveBeenCalledTimes(1)
  expect(receive(sync, 'other')).toBeUndefined()
  expect(video.currentTime).toBe(0)
  expect(receive(sync)).toBe(true)
  expect(video.currentTime).toBe(30)
  expect(messages.at(-1)).toMatchObject({
    type: 'report',
    generation: 5,
    episode: 7,
    state: 'ready',
  })
  expect(receive({ ...sync, generation: 4, target: 50 })).toBe(false)
  expect(receive({ ...sync, episode: 6, target: 55 })).toBe(false)
  expect(video.currentTime).toBe(30)
  receive({ to: 'driver', type: 'unbind', generation: 4, pause: true })
  expect(pause).not.toHaveBeenCalled()
  receive({ to: 'driver', type: 'unbind', generation: 5, pause: true })
  expect(pause).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
  expect(receive({ ...sync, generation: 6, target: 48 })).toBe(false)
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  expect(messages.at(-1)).toMatchObject({ type: 'candidates' })
  receive({ ...sync, generation: 6, target: 48 })
  expect(video.currentTime).toBe(48)
  video.remove()
  await vi.advanceTimersByTimeAsync(100)
  expect(messages).toContainEqual(
    expect.objectContaining({ type: 'report', state: 'missing', generation: 6 }),
  )
  expect(messages.some((m) => m.type === 'report' && m.action)).toBe(false)
})

it('uses selection generations across unbind and reassignment, even when delivery crosses timestamps', async () => {
  const { sync, receive, video } = await frame()
  receive(sync)
  const replacement = { ...sync, generation: 6, target: 48 }
  vi.advanceTimersByTime(500)
  receive({ to: 'driver', type: 'unbind', videoId: sync.videoId, generation: 5 })
  expect(receive({ ...sync, at: Date.now(), target: 8 })).toBe(false)
  expect(receive(replacement)).toBe(true)
  expect(video.currentTime).toBe(48)
  receive({ to: 'driver', type: 'unbind', videoId: sync.videoId, generation: 6 })
  // An unbind can also arrive before the first projection for a new selection.
  receive({ to: 'driver', type: 'unbind', videoId: sync.videoId, generation: 7 })
  expect(receive({ ...sync, generation: 7, at: Date.now(), target: 66 })).toBe(false)
  expect(video.currentTime).toBe(48)
})

it('allows a fresh reconnect on the same generation after its clock lease expires', async () => {
  const { sync, receive, video } = await frame()
  receive(sync)
  vi.advanceTimersByTime(13000)
  expect(receive({ ...sync, at: Date.now(), target: 73 })).toBe(true)
  expect(video.currentTime).toBe(73)
})

it('retires discovery after missed releases and stops immediately when the extension context goes away', async () => {
  const { runtime, inject, receive, sync } = await frame()
  vi.advanceTimersByTime(61000)
  expect(Reflect.has(window, 'sameCouchDriver')).toBe(false)
  expect(runtime.onMessage.removeListener).toHaveBeenCalledTimes(1)
  const videoId = await inject()
  expect(receive({ ...sync, videoId, at: Date.now() })).toBe(true)
  runtime.id = ''
  vi.advanceTimersByTime(500)
  expect(Reflect.has(window, 'sameCouchDriver')).toBe(false)
})

it('keeps an unbound parent observing iframe replacement, then cleans up and permits immediate reattachment', async () => {
  const { sync, runtime, messages, receive, inject } = await frame()
  for (let i = 0; i < 5; i++) {
    vi.advanceTimersByTime(15000)
    receive({ to: 'driver', type: 'observe' })
  }
  const child = document.createElement('iframe')
  document.body.append(child)
  child.dispatchEvent(new Event('load'))
  await vi.advanceTimersByTimeAsync(250)
  expect(messages.at(-1)).toMatchObject({ type: 'rescan' })
  receive({ to: 'driver', type: 'release' })
  expect(runtime.onMessage.removeListener).toHaveBeenCalledTimes(1)
  expect(Reflect.has(window, 'sameCouchDriver')).toBe(false)
  const count = messages.length
  child.dispatchEvent(new Event('load'))
  document.body.append(document.createElement('video'))
  document.dispatchEvent(new Event('loadedmetadata'))
  await vi.advanceTimersByTimeAsync(500)
  expect(messages).toHaveLength(count)
  const newId = await inject()
  expect(newId).not.toBe(sync.videoId)
  expect(receive(sync)).toBe(false)
  expect(receive({ ...sync, videoId: newId, generation: 6, at: Date.now() })).toBe(true)
})

it('does not pause or seek a recommendation loaded into the same video on an unrelated SPA route', async () => {
  const { sync, pause, video, receive, messages } = await frame()
  receive(sync)
  history.pushState({}, '', '/recommendations')
  video.currentTime = 6
  vi.advanceTimersByTime(300)
  expect(messages).toContainEqual(expect.objectContaining({ type: 'report', state: 'missing' }))
  expect(receive({ ...sync, at: Date.now(), target: 0 })).toBe(false)
  receive({ to: 'driver', type: 'unbind', generation: 5, pause: true })
  expect(video.currentTime).toBe(6)
  expect(pause).not.toHaveBeenCalled()
})
