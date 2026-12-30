import { useEffect, useId, useState } from 'react'
import { Check, ChevronDown, ChevronRight } from 'lucide-react'
import { keyFor } from '../shared'
import { formatTime, videoPage, type VideoTab } from './api'
import type { Controls } from './common'

export const roomHint = 'The room uses this video’s title, link and position.'
export const localHint = 'Only your player moves to the room’s time.'

interface TabChoice extends VideoTab {
  title: string
  number: number
}

// Tab titles stay in this panel. Only the expanded tab is asked for players.
async function availableTabs(): Promise<TabChoice[]> {
  const tabs = await chrome.tabs.query({ discarded: false })
  return tabs.flatMap((tab) => {
    if (!tab.id || !tab.url || !/^https?:/.test(tab.url)) return []
    const page = videoPage(tab.url)
    if (!page) return []
    const text = tab.title?.trim() ?? ''
    const title =
      !text || /https?:\/\/|[?&][\w-]+=/i.test(text)
        ? new URL(tab.url).hostname
        : text.slice(0, 160)
    return [{ tabId: tab.id, page, title, number: tab.index + 1 }]
  })
}

type PickerProps = Controls & {
  activeTab?: VideoTab
  share: boolean
  change: (share: boolean) => void
  canSwitch: boolean
  collapse: () => void
  close: () => void
}

export function Picker({
  session: s,
  run,
  activeTab,
  share,
  change,
  canSwitch,
  collapse,
  close,
}: PickerProps) {
  const id = useId()
  const [tabs, show] = useState<TabChoice[]>([])
  const [firstTab] = useState(s.picking ? s.scanTab : activeTab?.tabId)
  // An activeTab grant can reveal a new page. Refresh the list without
  // remounting the button the viewer just used to switch tabs.
  useEffect(() => {
    let request = 0
    function refresh() {
      const seq = ++request
      void availableTabs().then((list) => {
        if (seq === request) show(list)
      })
    }
    function updated(_id: number, changes: chrome.tabs.OnUpdatedInfo) {
      if (changes.url || changes.title || changes.discarded !== undefined) refresh()
    }
    refresh()
    chrome.tabs.onRemoved.addListener(refresh)
    chrome.tabs.onUpdated.addListener(updated)
    chrome.tabs.onMoved.addListener(refresh)
    return () => {
      request++
      chrome.tabs.onRemoved.removeListener(refresh)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onMoved.removeListener(refresh)
    }
  }, [activeTab?.tabId, activeTab?.page])
  const expanded = s.picking ? s.scanTab : undefined
  const list = tabs.toSorted((a, b) => Number(b.tabId === firstTab) - Number(a.tabId === firstTab))
  const selected = s.selected && keyFor(s.selected)
  // Reselecting the room's own player just closes the picker. A host
  // can still publish an attached copy that has a different room link.
  const showAction = s.candidates.some(
    (p) => keyFor(p) !== selected || (canSwitch && p.mediaId !== s.room.anchor?.mediaId),
  )
  return (
    <div className="picker grid gap-2" role="group" aria-label="Choose video">
      <div className="tab-list">
        {list.map(({ tabId, page, title, number }) => {
          const open = tabId === expanded
          const playersId = id + '-' + tabId
          return (
            <div key={tabId}>
              <button
                className="tab-choice flex items-center gap-2"
                aria-expanded={open}
                aria-controls={open ? playersId : undefined}
                title={title}
                onClick={() => {
                  if (open) return collapse()
                  void chrome.tabs.update(tabId, { active: true }).catch(() => {})
                  run({ action: 'pick', tabId, page })
                }}
              >
                {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <span className="truncate">{title}</span>
                <span className="hint ml-auto shrink-0">Tab {number}</span>
              </button>
              {open && (
                <div id={playersId} className="grid gap-1">
                  {showAction && canSwitch && (
                    <div className="pick-mode flex gap-1" role="group" aria-label="Use selection">
                      <button
                        className="quiet grow"
                        aria-pressed={share}
                        aria-description={roomHint}
                        onClick={() => change(true)}
                      >
                        Set room video
                      </button>
                      <button
                        className="quiet grow"
                        aria-pressed={!share}
                        aria-description={localHint}
                        onClick={() => change(false)}
                      >
                        Match room time
                      </button>
                    </div>
                  )}
                  {showAction && <p className="hint">{share ? roomHint : localHint}</p>}
                  {s.candidates.length === 0 && (
                    <p className="hint">
                      {s.searching ? 'Looking for videos…' : 'Start a video on this tab.'}
                    </p>
                  )}
                  {s.candidates.length > 1 && (
                    <p className="hint">Hover or focus a video to highlight it on the page.</p>
                  )}
                  {s.candidates.map((p, i) => {
                    const key = keyFor(p)
                    const current = selected === key
                    const preview = () => run({ action: 'highlight', player: key })
                    const clear = () => run({ action: 'highlight' })
                    return (
                      <button
                        key={key}
                        className="candidate grid gap-1"
                        disabled={s.connection !== 'online' || (!!s.selected && p.usable === false)}
                        onPointerEnter={preview}
                        onPointerLeave={clear}
                        onFocus={preview}
                        onBlur={clear}
                        onClick={() => {
                          run({ action: 'select', player: key, episode: s.room.episode, share })
                          close()
                        }}
                      >
                        <span className="flex items-center gap-1">
                          <strong>Video {i + 1}</strong>
                          {current && <Check size={14} aria-label="Attached" />}
                          <span className="hint ml-auto">
                            {p.usable === false ? 'Loading' : p.paused ? 'Paused' : 'Playing'} ·{' '}
                            {formatTime(p.time)}
                            {p.duration > 0 && ' / ' + formatTime(p.duration)}
                          </span>
                        </span>
                        <span className="hint truncate">{p.title}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <p className="hint">Missing a tab? Click SameCouch in its toolbar.</p>
    </div>
  )
}
