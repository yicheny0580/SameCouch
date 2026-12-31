import { useEffect, useState } from 'react'
import type { ToolbarClick } from '../shared'
import { currentTab, type ActiveTab } from './api'

export async function closePanel(windowId: number) {
  // A test window or a directly opened extension tab must never close a panel.
  if (await chrome.tabs.getCurrent()) return false
  if (chrome.sidePanel.close) await chrome.sidePanel.close({ windowId })
  else window.close()
  return true
}

// A side panel can outlive the toolbar grant that opened it. A new tab on
// the very same site doesn't inherit the previous tab's temporary access.
export function useActiveTab() {
  const [activeTab, set] = useState<ActiveTab>()
  useEffect(() => {
    let latest = 0
    let previous: ActiveTab | undefined
    function refresh() {
      const request = ++latest
      void currentTab().then((tab) => {
        if (latest !== request) return
        previous = tab
        set(tab)
      })
    }
    function updated(_id: number, changes: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) {
      if (tab.active && (changes.url || changes.status || changes.discarded !== undefined))
        refresh()
    }
    function toolbar(message: ToolbarClick, sender: chrome.runtime.MessageSender) {
      if (sender.id !== chrome.runtime.id || sender.tab || message?.to !== 'picker') return
      if (previous && previous.windowId !== message.windowId) return
      // A click that reveals a new tab is a grant. Keep the panel and its
      // draft intact. A repeat click hides the panel without leaving the room.
      if (
        previous &&
        previous.video.tabId === message.tabId &&
        (previous.readable || !message.readable)
      ) {
        void closePanel(message.windowId).catch(() => {})
      } else refresh()
    }
    refresh()
    chrome.tabs.onActivated.addListener(refresh)
    chrome.tabs.onUpdated.addListener(updated)
    chrome.tabs.onRemoved.addListener(refresh)
    chrome.permissions.onAdded.addListener(refresh)
    chrome.permissions.onRemoved.addListener(refresh)
    chrome.runtime.onMessage.addListener(toolbar)
    return () => {
      latest++
      chrome.tabs.onActivated.removeListener(refresh)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onRemoved.removeListener(refresh)
      chrome.permissions.onAdded.removeListener(refresh)
      chrome.permissions.onRemoved.removeListener(refresh)
      chrome.runtime.onMessage.removeListener(toolbar)
    }
  }, [])
  return activeTab
}
