import { z } from 'zod'
import type { DriverMessage, FrameMessage } from '../types'
import type { Input, RouterMessage } from '../shared'
import { shareLink, successor } from '../offscreen/media'
import { canonicalMediaId } from '@samecouch/protocol'

declare const SAMECOUCH_LOCAL: boolean

/** A shared link may be safe to show yet inappropriate to visit without a click.
 * Derive the destination from a video identity, never from a peer's mediaUrl. */
function followLink(previous: string, mediaId: string) {
  const link = shareLink(mediaId)
  if (!link) return
  if (mediaId.startsWith('yt:') || mediaId.startsWith('bili:')) return link
  const url = new URL(link)
  if (url.origin === 'https://www.kubb.tv' && /^\/play\/[\w-]+$/.test(url.pathname) && !url.search)
    return link
  const before = URL.parse(previous)
  if (!before || before.origin !== url.origin) return
  if (SAMECOUCH_LOCAL && url.origin === 'http://localhost:4100') return link
  // On other sites stay within the same HTTPS player route. An arbitrary
  // same-site path (account settings, sign-out, etc.) still needs a click.
  if (url.protocol !== 'https:') return
  const player = /^(\/(?:[\w-]+\/)*(?:play|watch|videos?|episodes?|ep|part))(?:[/-][\w-]+)?$/i
  const route = player.exec(url.pathname)?.[1]
  if (route && route === player.exec(before.pathname)?.[1]) return link
}

const videoId = z.string().min(1).max(100)
const seconds = z.number().nonnegative().max(1e8)
const candidate = z.object({
  videoId,
  mediaId: z.string().max(4096),
  score: z.number(),
  duration: seconds,
  time: seconds,
  paused: z.boolean(),
  rate: z.number(),
  title: z.string().max(250).optional(),
  usable: z.boolean().optional(),
})
const frameSchema = z.discriminatedUnion('type', [
  z
    .object({
      to: z.literal('sw'),
      type: z.literal('report'),
      videoId,
      generation: z.int().nonnegative(),
      episode: z.int().nonnegative(),
      holdRev: z.int().nonnegative().optional(),
      anchorRev: z.int().nonnegative().optional(),
      time: seconds,
      rate: z.number(),
      detail: z.string().max(200).optional(),
      syncIssue: z.enum(['slow', 'drifted']).optional(),
      state: z.enum(['ready', 'buffering', 'in_ad', 'blocked', 'ended', 'missing']),
      action: z.enum(['play', 'pause', 'seek', 'rate']).optional(),
    })
    .refine((report) => report.action !== 'pause' || report.anchorRev !== undefined),
  z.object({
    to: z.literal('sw'),
    type: z.literal('candidates'),
    videos: z.array(candidate).max(100),
  }),
  z.object({ to: z.literal('sw'), type: z.literal('rescan') }),
])

export function frameInput(sender: chrome.runtime.MessageSender, data: unknown): Input | undefined {
  if (!sender.tab?.id || !sender.documentId || sender.frameId === undefined) return
  const result = frameSchema.safeParse(data)
  if (!result.success) return
  const message: FrameMessage = result.data
  const tabId = sender.tab.id
  // In a main-frame content script sender.url also works when the tab's metadata is withheld.
  const page = sender.tab.url ?? (sender.frameId === 0 ? sender.url : undefined)
  return {
    type: 'frame',
    message,
    source: { tabId, frameId: sender.frameId, documentId: sender.documentId },
    tab: { tabId, page: page ?? '', title: sender.tab.title ?? '' },
  }
}

function frameHosts(): string[] {
  const origins = new Set<string>()
  function scan(root: Document | ShadowRoot) {
    for (const el of root.querySelectorAll('*')) {
      if (el instanceof HTMLIFrameElement && el.hasAttribute('src')) {
        const src = URL.parse(el.src)
        if (
          src &&
          ['https:', 'http:'].includes(src.protocol) &&
          !src.hostname.includes('*') &&
          src.origin !== location.origin &&
          src.origin !== 'https://imasdk.googleapis.com' &&
          // A hidden widget or a zero-area frame cannot be the visible player.
          el.clientWidth > 0 &&
          el.clientHeight > 0 &&
          el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        )
          origins.add(src.origin)
      }
      if (el instanceof HTMLElement && el.localName !== 'iframe') {
        const shadow = el.shadowRoot ?? chrome.dom?.openOrClosedShadowRoot(el)
        if (shadow) scan(shadow)
      }
    }
  }
  scan(document)
  return [...origins]
}

async function inject(tabId: number, roomId: string): Promise<Input> {
  const result: Extract<Input, { type: 'permission' }> = {
    type: 'permission',
    roomId,
    tabId,
    hosts: [],
  }
  try {
    const target = { tabId, allFrames: true }
    const frames = await chrome.scripting.executeScript({ target, func: frameHosts })
    const roots = new Set(frames.flatMap((f) => f.result ?? []))
    const unique = Array.from(roots)
      .slice(0, 12)
      .filter((origin) => /^https?:\/\//.test(origin))
    result.hosts = (
      await Promise.all(
        unique.map(async (origin) => {
          const url = new URL(origin)
          const match = url.protocol + '//' + url.hostname + '/*'
          return (await chrome.permissions.contains({ origins: [match] })) ? '' : match
        }),
      )
    ).filter(Boolean)
    // The page-world script contains only the feature-tested site adapter, no room data.
    await chrome.scripting.executeScript({ target, world: 'MAIN', files: ['main.js'] })
    const injected = await chrome.scripting.executeScript({
      target,
      world: 'ISOLATED',
      files: ['content.js'],
    })
    result.documents = injected.map((frame) => frame.documentId)
  } catch {
    // A navigating or closed document also rejects executeScript. Only
    // suggest another grant if Chrome is actually withholding the page.
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    if (!tab) result.error = 'Video tab closed. Choose another video.'
    else if (tab.status === 'loading') result.error = 'The video page is still loading.'
    else if (!tab.url) result.error = 'Click the SameCouch toolbar icon on the video tab.'
    else result.error = 'Can’t reach the player. Try again when the video is ready.'
  }
  return result
}

export async function route(msg: RouterMessage, deliver: (input: Input) => Promise<void>) {
  switch (msg.type) {
    case 'idle-warning':
      await chrome.action.setBadgeText({ text: msg.on ? '!' : '' })
      break
    case 'discovery':
      await chrome.tabs.sendMessage(msg.tabId, { to: 'driver', type: msg.action }).catch(() => {})
      break
    case 'driver': {
      const { tabId, documentId } = msg.source
      const response = await chrome.tabs
        .sendMessage<DriverMessage, { ok: boolean }>(tabId, msg.message, { documentId })
        .catch(() => undefined)
      if ((msg.message.type === 'observe' || msg.message.type === 'scan') && !response?.ok) {
        await deliver({ type: 'tab', event: 'scan', tabId, documentId })
      }
      break
    }
    case 'inject':
      await deliver(await inject(msg.tabId, msg.roomId))
      break
    case 'open': {
      const url = shareLink(canonicalMediaId(msg.url))
      if (!url || msg.url !== url) break
      const tab = await chrome.tabs.create({ url }).catch(() => undefined)
      await deliver({ type: 'opened', roomId: msg.roomId, request: msg.request, tabId: tab?.id })
      if (!tab?.id) break
      // A cached document can finish loading before the session receives its tab ID.
      const loaded = await chrome.tabs.get(tab.id).catch(() => undefined)
      if (loaded?.url && !loaded.pendingUrl && loaded.status === 'complete')
        await deliver({ type: 'tab', tabId: tab.id, event: 'visible', page: loaded.url })
      break
    }
    case 'follow-host': {
      const { roomId, episode, tabId, mediaId, previous } = msg
      const url = followLink(previous, mediaId)
      const tab = url ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined
      if (url && tab?.url && !tab.pendingUrl && !tab.discarded && tab.status !== 'loading') {
        const current = canonicalMediaId(tab.url)
        if (current === mediaId) {
          await deliver({ type: 'tab', tabId, event: 'visible', page: tab.url })
          break
        }
        if (current && current === canonicalMediaId(previous)) {
          const moved = await chrome.tabs.update(tabId, { url }).then(
            () => true,
            () => false,
          )
          if (moved) break
        }
      }
      await deliver({ type: 'follow-failed', roomId, episode, tabId })
      break
    }
    case 'advance': {
      // Never reopen a closed tab or redirect a viewer who already moved on.
      const tab = await chrome.tabs.get(msg.tabId).catch(() => undefined)
      const previous = canonicalMediaId(msg.previous)
      const next = canonicalMediaId(msg.url)
      if (
        !tab?.url ||
        tab.pendingUrl ||
        tab.discarded ||
        !successor(previous, next) ||
        !msg.url ||
        shareLink(next) !== msg.url ||
        new URL(tab.url).origin !== new URL(msg.url).origin
      )
        break
      const current = canonicalMediaId(tab.url)
      if (current === next) {
        // The site can advance between a viewer's confirmation and the room commit.
        await deliver({ type: 'tab', tabId: msg.tabId, event: 'visible', page: tab.url })
      } else if (current === previous) {
        await chrome.tabs.update(msg.tabId, { url: msg.url })
      }
      break
    }
    case 'save':
      await chrome.storage.session.set({ resume: msg.sessions })
      break
  }
}
