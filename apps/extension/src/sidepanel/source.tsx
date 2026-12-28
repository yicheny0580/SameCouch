import { useEffect, useState } from 'react'
import { ExternalLink, MonitorPlay, Unplug } from 'lucide-react'
import { active, canControl } from '@samecouch/sync-core/room'
import { keyFor, type SessionView } from '../shared'
import { currentTab, requestHost, type VideoTab } from './api'
import type { Controls } from './common'
import { Picker } from './picker'

export function hasOtherPlayer(s: SessionView) {
  return Object.entries(s.room.members).some(
    ([id, m]) => id !== s.me && active(m.state) && m.state !== 'missing',
  )
}

function useActiveTab() {
  const [activeTab, set] = useState<VideoTab>()
  useEffect(() => {
    let latest = 0
    function refresh() {
      const request = ++latest
      void currentTab().then((tab) => {
        if (latest === request) set(tab)
      })
    }
    function updated(_id: number, changes: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) {
      if (tab.active && (changes.url || changes.status === 'complete')) refresh()
    }
    function toolbar(message: { to?: string }, sender: chrome.runtime.MessageSender) {
      if (sender.id === chrome.runtime.id && !sender.tab && message?.to === 'picker') refresh()
    }
    refresh()
    chrome.tabs.onActivated.addListener(refresh)
    chrome.tabs.onUpdated.addListener(updated)
    chrome.runtime.onMessage.addListener(toolbar)
    return () => {
      latest++
      chrome.tabs.onActivated.removeListener(refresh)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.runtime.onMessage.removeListener(toolbar)
    }
  }, [])
  return activeTab
}

export function Attachment({ session: s, run }: Controls) {
  const [manual, setManual] = useState(false)
  const [mode, setMode] = useState<boolean>()
  const [warning, setWarning] = useState('')
  const tab = useActiveTab()
  const selected = s.selected
  const { anchor, episode } = s.room
  const allowed = canControl(s.room, s.host)
  const others = hasOtherPlayer(s)
  const share = allowed && (!anchor || (s.host && !others))
  const picker = (manual || s.picking) && !s.sharing
  const canPlay = s.connection === 'online'
  const source = selected?.title?.split(' · ')[0] || selected?.label
  const number =
    selected && s.candidates.length > 1
      ? s.candidates.findIndex((p) => keyFor(p) === keyFor(selected)) + 1
      : 0
  const destination = URL.parse(anchor?.mediaUrl ?? '')?.hostname
  const different = selected && tab && tab.tabId >= 0 && selected.tabId !== tab.tabId
  const missingAccess = tab && !tab.page
  const start = async (choose: boolean, publish: boolean, target?: VideoTab) => {
    setWarning('')
    setManual(choose)
    setMode(publish)
    const targetTab = target ?? (await currentTab())
    if (choose && !targetTab.page && !target) return
    if (targetTab.tabId < 0) {
      setWarning('Select a video tab.')
      return
    }
    if (
      !choose &&
      !target &&
      tab &&
      (targetTab.tabId !== tab.tabId || (tab.page && targetTab.page !== tab.page))
    ) {
      setWarning('The tab changed. Check the video and try again.')
      return
    }
    if (choose) run({ action: 'pick', ...targetTab })
    else if (publish) run({ action: 'share', episode, ...targetTab })
    else run({ action: 'attach', ...targetTab })
  }
  const request = async (host: string) => {
    try {
      if (await requestHost(host)) {
        await start(
          picker,
          mode ?? share,
          s.scanTab === undefined ? undefined : { tabId: s.scanTab },
        )
      } else setWarning('Access declined. Choose another player or retry.')
    } catch {
      setWarning('Click SameCouch in the video tab’s toolbar, then retry.')
    }
  }
  const cancel = () => {
    setManual(false)
    setWarning('')
    run({ action: 'cancel-scan' })
  }
  const canStart = !s.proposed && !s.opening && (!selected || different)
  const busy = !canPlay || s.searching || s.sharing
  const preferOpen = !!(missingAccess && others && s.canReopen)
  const open = s.canReopen && (
    <button
      data-testid="reopen"
      disabled={busy}
      className={preferOpen ? 'button primary grow' : 'link flex items-center gap-1'}
      onClick={() => run({ action: 'reopen' })}
    >
      <ExternalLink size={13} />
      {preferOpen
        ? 'Open and sync'
        : others
          ? 'Open and sync' + (destination ? ' on ' + destination : '')
          : 'Reopen and sync'}
    </button>
  )
  return (
    <section
      className="attachment grid gap-2"
      aria-label="Video source"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && picker) cancel()
      }}
    >
      {different && !picker && !s.proposed && tab.page && (
        <div className="transfer flex items-center gap-2">
          {allowed && (
            <button
              className={share ? 'button primary grow' : 'button outline grow'}
              data-testid="share-new"
              disabled={busy}
              onClick={() => void start(false, true)}
            >
              Share current video
            </button>
          )}
          <button
            className={share ? 'quiet' : 'button primary grow'}
            data-testid="share"
            disabled={busy}
            onClick={() => void start(false, false)}
          >
            Sync my copy
          </button>
        </div>
      )}
      <div className="source-row flex items-center gap-2">
        {s.opening && !picker && (
          <p className="hint grow" role="status">
            {s.notice ?? 'Opening video…'}
          </p>
        )}
        {selected && (
          <span
            className="attached flex items-center gap-2 grow"
            title={selected.title}
            data-testid="attached"
          >
            <MonitorPlay size={15} />
            <span className="truncate">{source}</span>
            {!!number && <span className="shrink-0">· Video {number}</span>}
          </span>
        )}
        {!selected && !picker && canStart && preferOpen && open}
        {!selected && !picker && canStart && missingAccess && !preferOpen && (
          <p className="hint grow">Click SameCouch in the toolbar on the video tab.</p>
        )}
        {!selected && !picker && canStart && !missingAccess && (
          <button
            className="button primary grow"
            data-testid="share"
            disabled={!canPlay || s.searching || s.sharing || (!anchor && !allowed)}
            onClick={() => void start(false, share)}
          >
            {s.sharing
              ? 'Sharing…'
              : s.searching
                ? 'Searching…'
                : share
                  ? 'Share current video'
                  : 'Attach my video'}
          </button>
        )}
        {picker && !selected && <strong className="grow">Choose video</strong>}
        {!s.proposed && (
          <button
            className={picker ? 'quiet' : 'button outline'}
            data-testid="choose"
            aria-expanded={picker}
            disabled={!picker && (!canPlay || s.sharing || (!anchor && !allowed))}
            onClick={() => (picker ? cancel() : void start(true, share))}
          >
            {picker ? 'Cancel' : 'Choose video'}
          </button>
        )}
        {selected && !picker && (
          <button
            className="icon"
            title="Detach player"
            aria-label="Detach"
            onClick={() => run({ action: 'detach' })}
          >
            <Unplug size={15} />
          </button>
        )}
      </div>
      {picker && (
        <Picker
          key={tab?.page}
          session={s}
          run={run}
          share={allowed && (mode ?? share)}
          change={setMode}
          canSwitch={!!anchor && allowed}
          close={() => setManual(false)}
        />
      )}
      {!picker && canStart && !selected && anchor && !preferOpen && (
        <div className="source-links flex items-center justify-between gap-2 flex-wrap">
          {open}
          {allowed && !share && !missingAccess && (
            <button
              className="link"
              data-testid="share-new"
              disabled={busy}
              onClick={() => void start(false, true)}
            >
              Share new video
            </button>
          )}
        </div>
      )}
      {!anchor && !selected && !picker && !missingAccess && (
        <p className="hint">
          {allowed
            ? 'Shares the page title and link with the room.'
            : 'Waiting for the host to share a video.'}
        </p>
      )}
      {(picker || !selected || different) &&
        s.scanHosts.map((host) => (
          <button key={host} className="link" onClick={() => void request(host)}>
            Allow player on {new URL(host).host}
          </button>
        ))}
      {s.proposed && (
        <div className="notice grid gap-2">
          <strong>Next · {s.proposed.title}</strong>
          {s.confirmedNext ? (
            <p>Waiting for everyone to finish.</p>
          ) : (
            <button
              className="link"
              disabled={!canPlay}
              onClick={() => run({ action: 'accept-next' })}
            >
              {s.localNext || s.presence === 'ended'
                ? 'Confirm next episode'
                : 'Finish early and join next'}
            </button>
          )}
          {s.alternative && (
            <button
              className="link"
              disabled={!canPlay}
              onClick={() => run({ action: 'match-next' })}
            >
              Match my copy to {s.alternative.title}
            </button>
          )}
          <button className="link" onClick={() => run({ action: 'decline-next' })}>
            Watch on my own
          </button>
        </div>
      )}
      {(warning || s.detail || (s.notice && !s.proposed && !s.opening)) && (
        <p className="notice" role="status">
          {warning || s.detail || s.notice}
        </p>
      )}
    </section>
  )
}
