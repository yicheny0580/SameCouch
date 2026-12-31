// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { Input } from '../shared'
import { frameInput, route } from './driver'

const update = vi.fn()
const create = vi.fn()
const get = vi.fn()
const sendMessage = vi.fn()
const executeScript = vi.fn()
const deliver = vi.fn<(input: Input) => Promise<void>>()
const previous = 'https://example.org/series/episode/3'
const url = 'https://example.org/series/episode/4'
const source = { tabId: 3, frameId: 5, documentId: 'document' }
const sender = {
  tab: { id: 3, url: previous },
  frameId: 5,
  documentId: 'document',
} as chrome.runtime.MessageSender
const event = {
  to: 'sw',
  type: 'report',
  state: 'ready',
  time: 4,
  rate: 1,
  episode: 1,
  generation: 2,
  videoId: 'video',
}
it('admits only the two local playback hints and strips raw frame counters', () => {
  for (const syncIssue of ['slow', 'drifted']) {
    const input = frameInput(sender, { ...event, syncIssue, droppedVideoFrames: 25 })
    expect(input).toMatchObject({ type: 'frame', message: { syncIssue } })
    if (input?.type === 'frame') expect(input.message).not.toHaveProperty('droppedVideoFrames')
  }
  expect(frameInput(sender, { ...event, syncIssue: 'other' })).toBeUndefined()
})

beforeEach(() => {
  vi.stubGlobal('SAMECOUCH_LOCAL', false)
  vi.stubGlobal('chrome', {
    tabs: { get, update, create, sendMessage },
    permissions: { contains: async () => false },
    scripting: { executeScript },
  })
  sendMessage.mockResolvedValue({ ok: true })
  update.mockResolvedValue(undefined)
  deliver.mockResolvedValue(undefined)
})
afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
describe('trusted browser boundaries', () => {
  const follow = {
    to: 'router',
    type: 'follow-host',
    roomId: 'r',
    episode: 91,
    tabId: 3,
    previous,
    mediaId: 'yt:abcdefghijk',
  } as const
  const failed = { type: 'follow-failed', roomId: 'r', episode: 91, tabId: 3 }
  it.each([
    ['yt:abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghijk'],
    ['bili:BV1234567890:3', 'https://www.bilibili.com/video/BV1234567890?p=3'],
    ['web:https://www.kubb.tv/play/abc123', 'https://www.kubb.tv/play/abc123'],
    ['web:' + url, url],
  ])(
    'follows a recognized video in the selected tab without opening or activating another (%s)',
    async (mediaId, destination) => {
      get.mockResolvedValue({ url: previous, status: 'complete' })
      await route({ ...follow, mediaId }, deliver)
      expect(update).toHaveBeenCalledExactlyOnceWith(3, { url: destination })
      expect(create).not.toHaveBeenCalled()
      expect(deliver).not.toHaveBeenCalledWith(failed)
    },
  )
  it.each([
    'web:https://example.org/logout',
    'web:https://elsewhere.org/watch/3',
    'web:https://www.kubb.tv/account',
    'web:https://www.kubb.tv.other.example/play/abc123',
    'web:https://example.org/episode/4?secret=private',
    'web:http://localhost:4100/basic',
    'web:http://127.0.0.1/admin',
    'web:https://example.org/file.mp4',
    'yt:invalid',
  ])('requires manual opening for %s', async (mediaId) => {
    get.mockResolvedValue({ url: previous })
    await route({ ...follow, mediaId }, deliver)
    expect(update).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(deliver).toHaveBeenCalledExactlyOnceWith(failed)
  })
  it('backs off when the selected tab is gone, loading, discarded, unreadable or in use elsewhere', async () => {
    for (const tab of [
      undefined,
      {},
      { url: previous, pendingUrl: 'https://example.org/a' },
      { url: previous, discarded: true },
      { url: previous, status: 'loading' },
      { url: 'https://example.org/moved' },
    ]) {
      get.mockResolvedValueOnce(tab)
      await route(follow, deliver)
      expect(deliver).toHaveBeenLastCalledWith(failed)
    }
    expect(update).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    get.mockResolvedValueOnce({ url: previous })
    update.mockRejectedValueOnce(new Error('Tab closed'))
    await route(follow, deliver)
    expect(deliver).toHaveBeenCalledTimes(7)
    get.mockResolvedValueOnce({ url: 'https://www.youtube.com/watch?v=abcdefghijk' })
    await route(follow, deliver)
    expect(update).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenLastCalledWith({
      type: 'tab',
      event: 'visible',
      tabId: 3,
      page: 'https://www.youtube.com/watch?v=abcdefghijk',
    })
  })

  it('takes frame identity from Chrome and drops page supplied extras', () => {
    const input = frameInput(sender, {
      ...event,
      source: { tabId: 20 },
      url: 'https://elsewhere',
      invite: 'do not copy',
    })
    expect(input).toEqual({
      type: 'frame',
      source,
      tab: { tabId: 3, page: previous, title: '' },
      message: event,
    })
    expect(frameInput({}, event)).toBeUndefined()
    expect(frameInput(sender, { ...event, time: Infinity })).toBeUndefined()
    expect(frameInput(sender, { ...event, action: 'pause', anchorRev: 8 })).toMatchObject({
      message: { action: 'pause', anchorRev: 8 },
    })
    expect(frameInput(sender, { ...event, action: 'pause', anchorRev: -1 })).toBeUndefined()
    expect(frameInput(sender, { ...event, action: 'pause' })).toBeUndefined()
    expect(frameInput(sender, { ...event, action: 'lock' })).toBeUndefined()
    expect(
      frameInput(sender, { to: 'sw', type: 'candidates', videos: Array(101).fill({}) }),
    ).toBeUndefined()
  })
  it('routes a driver command to the intended document only', async () => {
    const message = { to: 'driver', type: 'scan' } as const
    await route({ to: 'router', type: 'driver', message, source }, deliver)
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(3, message, { documentId: 'document' })
    await route({ to: 'router', type: 'discovery', action: 'release', tabId: 3 }, deliver)
    expect(sendMessage).toHaveBeenLastCalledWith(3, { to: 'driver', type: 'release' })
  })
  it.each(['observe', 'scan'] as const)(
    'requests a rescan when the document stops answering %s',
    async (type) => {
      const command = {
        to: 'router',
        type: 'driver',
        source,
        message: { to: 'driver', type },
      } as const
      await route(command, deliver)
      expect(deliver).not.toHaveBeenCalled()
      sendMessage.mockRejectedValueOnce(new Error('Document no longer exists'))
      await route(command, deliver)
      expect(deliver).toHaveBeenCalledExactlyOnceWith({
        type: 'tab',
        tabId: source.tabId,
        event: 'scan',
        documentId: source.documentId,
      })
    },
  )
  it('finds an embedded frame within a shadow root and requests only its origin', async () => {
    const root = document.body
      .appendChild(document.createElement('div'))
      .attachShadow({ mode: 'open' })
    const frame = document.createElement('iframe')
    frame.src = 'https://media.example.com/player?token=local'
    const overlay = document.createElement('iframe')
    overlay.src = 'https://imasdk.googleapis.com/js/core/dai_iframe1.2.3_en.html'
    const wildcard = document.createElement('iframe')
    wildcard.src = 'https://*.example.com/embed'
    const hidden = document.createElement('iframe')
    hidden.src = 'https://messages.example.com/'
    const empty = document.createElement('iframe')
    empty.src = 'https://assets.example.com/'
    for (const el of [frame, overlay, wildcard, hidden, empty]) {
      // jsdom has no layout engine. Model a hidden widget and a zero-area frame.
      Object.defineProperties(el, {
        clientWidth: { value: el === empty ? 0 : 640 },
        clientHeight: { value: el === empty ? 0 : 360 },
        checkVisibility: { value: () => el !== hidden },
      })
      root.append(el)
    }
    executeScript.mockImplementation(async ({ func }: { func?: () => string[] }) => [
      { documentId: 'top', result: func?.() },
    ])
    await route({ to: 'router', type: 'inject', roomId: 'private', tabId: 3 }, deliver)
    expect(deliver).toHaveBeenCalledWith({
      type: 'permission',
      tabId: 3,
      roomId: 'private',
      hosts: ['https://media.example.com/*'],
      documents: ['top'],
    })
    expect(executeScript.mock.calls.map(([request]) => request.target)).toEqual(
      Array(3).fill({ tabId: 3, allFrames: true }),
    )
    expect(executeScript.mock.calls[1]?.[0]).toMatchObject({ world: 'MAIN', files: ['main.js'] })
    expect(executeScript.mock.calls[2]?.[0]).toMatchObject({
      world: 'ISOLATED',
      files: ['content.js'],
    })
  })
  it('turns injection denial into a local recovery action', async () => {
    get.mockResolvedValue({ id: 3 })
    executeScript.mockRejectedValue(new Error('Denied'))
    await route({ to: 'router', type: 'inject', roomId: 'private', tabId: 3 }, deliver)
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining('toolbar icon') }),
    )
  })
  it.each([
    [{ id: 3, url, status: 'loading' }, 'loading'],
    [{ id: 3, url, status: 'complete' }, 'player'],
    [undefined, 'closed'],
  ] as const)(
    'does not prescribe a toolbar click when a granted tab changes (%s)',
    async (tab, hint) => {
      get.mockResolvedValue(tab)
      executeScript.mockRejectedValue(new Error('A frame disappeared.'))
      await route({ to: 'router', type: 'inject', roomId: 'private', tabId: 3 }, deliver)
      expect(deliver).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.stringContaining(hint),
        }),
      )
      expect(deliver).not.toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.stringContaining('toolbar'),
        }),
      )
    },
  )

  it.each([
    'javascript:alert(1)',
    'file:///home/user',
    'https://name:pass@example.org/episode/4',
    'https://example.org/episode/4?token=secret',
    'https://example.org/x.m3u8',
    'https://example.org/j/key#k=secret',
  ])('never opens an unsafe or noncanonical address %s', async (bad) => {
    await route({ to: 'router', type: 'open', url: bad, roomId: 'r', request: 'one' }, deliver)
    expect(create).not.toHaveBeenCalled()
  })
  it('can open a shared episode on an explicit request', async () => {
    create.mockResolvedValueOnce({ id: 17 })
    get.mockResolvedValueOnce({ url, status: 'complete' })
    await route({ to: 'router', type: 'open', url, roomId: 'r', request: 'one' }, deliver)
    expect(create).toHaveBeenCalledWith({ url })
    expect(deliver.mock.calls).toEqual([
      [{ type: 'opened', roomId: 'r', request: 'one', tabId: 17 }],
      [{ type: 'tab', tabId: 17, event: 'visible', page: url }],
    ])
  })
  it('waits for activeTab on a newly opened site without reading or injecting other tabs', async () => {
    create.mockResolvedValueOnce({ id: 19 })
    get.mockResolvedValueOnce({ status: 'complete' })
    await route({ to: 'router', type: 'open', url, roomId: 'r', request: 'two' }, deliver)
    expect(deliver).toHaveBeenCalledExactlyOnceWith({
      type: 'opened',
      roomId: 'r',
      request: 'two',
      tabId: 19,
    })
    expect(get).toHaveBeenCalledExactlyOnceWith(19)
    expect(executeScript).not.toHaveBeenCalled()
  })
  it('only advances a matching finished tab and recovers an already changed one in place', async () => {
    const message = { to: 'router', type: 'advance', roomId: 'r', tabId: 3, previous, url } as const
    get.mockResolvedValueOnce({ url: previous })
    await route(message, deliver)
    expect(update).toHaveBeenCalledExactlyOnceWith(3, { url })
    get.mockResolvedValueOnce({ url })
    await route(message, deliver)
    expect(deliver).toHaveBeenCalledExactlyOnceWith({
      type: 'tab',
      event: 'visible',
      page: url,
      tabId: 3,
    })
    for (const tab of [
      undefined,
      { url: previous, pendingUrl: 'https://example.org/other' },
      { url: previous, discarded: true },
      { url: 'https://elsewhere.org/' },
    ]) {
      get.mockResolvedValueOnce(tab)
      await route(message, deliver)
    }
    expect(update).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
  })
})
