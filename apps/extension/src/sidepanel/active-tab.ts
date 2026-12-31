import { useEffect, useState } from 'react'
import { currentTab } from './api'

// A side panel can outlive the toolbar grant that opened it. A new tab on
// the very same site doesn't inherit the previous tab's temporary access.
export function useActiveTab() {
  const [activeTab, set] = useState<Awaited<ReturnType<typeof currentTab>>>()
  useEffect(() => {
    let latest = 0
    function refresh() {
      const request = ++latest
      void currentTab().then((tab) => {
        if (latest === request) set(tab)
      })
    }
    function updated(_id: number, changes: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) {
      if (tab.active && (changes.url || changes.status || changes.discarded !== undefined))
        refresh()
    }
    function toolbar(message: { to?: string }, sender: chrome.runtime.MessageSender) {
      if (sender.id === chrome.runtime.id && !sender.tab && message?.to === 'picker') refresh()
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
