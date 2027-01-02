import { canonicalMediaId } from '@samecouch/protocol'
import type { Intent, PanelMessage, PanelState } from '../shared'
declare const SAMECOUCH_LOCAL: boolean
declare const SAMECOUCH_JOIN: string
declare const SAMECOUCH_RELAY: string

export function send(intent: Intent, roomId?: string) {
  return chrome.runtime.sendMessage({
    to: 'sw',
    type: 'panel',
    intent,
    roomId,
  } satisfies PanelMessage)
}

export function listen(update: (snapshot: PanelState) => void) {
  const receive = (message: PanelState, sender: chrome.runtime.MessageSender) => {
    if (sender.url === chrome.runtime.getURL('offscreen.html') && message?.to === 'panel')
      update(message)
  }
  chrome.runtime.onMessage.addListener(receive)
  return () => chrome.runtime.onMessage.removeListener(receive)
}

export type VideoTab = { tabId: number; page?: string }
export type ActiveTab = {
  video: VideoTab
  origin?: string
  windowId?: number
  readable: boolean
  loading: boolean
  retryGrant?: boolean
}

export function videoSite(url: string) {
  const site = URL.parse(url)
  if (
    !site ||
    !['http:', 'https:'].includes(site.protocol) ||
    site.username ||
    site.password ||
    site.hostname.includes('*') ||
    site.origin === SAMECOUCH_JOIN ||
    site.origin === SAMECOUCH_RELAY.replace(/^ws/, 'http') ||
    site.hostname === 'chromewebstore.google.com' ||
    (site.hostname === 'chrome.google.com' && site.pathname.startsWith('/webstore'))
  )
    return
  return site
}

export function videoPage(url?: string) {
  if (!url || !videoSite(url)) return
  return canonicalMediaId(url) || undefined
}

// Only video enters an intent. The origin for the optional Chrome prompt
// comes from the actual tab, not its normalized episode or shared URL.
export async function currentTab(): Promise<ActiveTab> {
  const id = SAMECOUCH_LOCAL ? Number(new URL(location.href).searchParams.get('tabId')) : 0
  const tab =
    id > 0
      ? await chrome.tabs.get(id).catch(() => undefined)
      : (await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []))[0]
  const tabId = tab?.id ?? -1
  const page = videoPage(tab?.url)
  const scope = {
    windowId: tab?.windowId,
    readable: !!tab?.url,
    loading: tab?.status === 'loading',
  }
  return tabId >= 0 && tab?.url && page
    ? { ...scope, video: { tabId, page }, origin: new URL(tab.url).origin }
    : { ...scope, video: { tabId } }
}

export async function requestHost(pattern: string) {
  return chrome.permissions.request({ origins: [pattern] })
}
export function formatTime(value: number) {
  const sec = Math.max(0, Math.floor(value))
  const pieces = [Math.floor(sec / 60) % 60, sec % 60].map((n) => String(n).padStart(2, '0'))
  if (sec >= 3600) pieces.unshift(String(Math.floor(sec / 3600)))
  return pieces.join(':')
}
