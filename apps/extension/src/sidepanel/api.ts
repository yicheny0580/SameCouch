import { canonicalMediaId } from '@samecouch/protocol'
import type { Intent, PanelMessage, PanelState } from '../shared'
declare const SAMECOUCH_LOCAL: boolean
declare const SAMECOUCH_JOIN: string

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

export function videoPage(url?: string) {
  if (!url || URL.parse(url)?.origin === SAMECOUCH_JOIN) return
  return canonicalMediaId(url) || undefined
}

export async function currentTab(): Promise<VideoTab> {
  const id = SAMECOUCH_LOCAL ? Number(new URL(location.href).searchParams.get('tabId')) : 0
  const tab =
    id > 0
      ? await chrome.tabs.get(id).catch(() => undefined)
      : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
  const tabId = tab?.id ?? -1
  const page = videoPage(tab?.url)
  return page ? { tabId, page } : { tabId }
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
