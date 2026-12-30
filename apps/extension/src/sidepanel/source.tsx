import { useEffect, useRef, useState } from 'react'
import { ExternalLink, MonitorPlay, Unplug } from 'lucide-react'
import { canControl, hasOtherPlayer } from '@samecouch/sync-core/room'
import { keyFor } from '../shared'
import { currentTab, requestHost, type VideoTab } from './api'
import { Switch, type Controls } from './common'
import { localHint, Picker, roomHint } from './picker'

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
  const chooseButton = useRef<HTMLButtonElement>(null)
  const [manual, setManual] = useState(false)
  const [mode, setMode] = useState<boolean>()
  const [warning, setWarning] = useState('')
  const tab = useActiveTab()
  const selected = s.selected
  const { anchor, episode } = s.room
  const allowed = canControl(s.room, s.host)
  const others = hasOtherPlayer(s.room, s.me)
  const share = allowed && (!anchor || (s.host && !others))
  const picker = (manual || s.picking) && !s.sharing
  const canPlay = s.connection === 'online'
  const source = selected?.title?.split(' · ')[0] || selected?.label
  const number =
    selected && s.candidates.length > 1
      ? s.candidates.findIndex((p) => keyFor(p) === keyFor(selected)) + 1
      : 0
  const destination = s.reopenHost
  const different = selected && tab && tab.tabId >= 0 && selected.tabId !== tab.tabId
  const missingAccess = tab && !tab.page
  const otherPage = !!(anchor && tab?.page && tab.page !== anchor.mediaId)
  // A private episode preview belongs to its tab. Until the host confirms,
  // they can choose another player or share an unrelated page instead.
  const preview = s.host && !!s.localNext && !s.confirmedNext
  const previewHere = preview && s.scanTab === tab?.tabId
  const canChoose = !s.proposed || preview
  // A new room video resets everyone except the person sharing it to waiting.
  // A viewer browsing away from their player instead stays ready, missing or away.
  const receiving = otherPage && s.presence === 'waiting'
  const preferOpen = !!(destination && others && (missingAccess || receiving))
  const preferNew = s.host && allowed && !share && (otherPage || previewHere) && !receiving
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
          mode ?? (share || preferNew),
          s.scanTab === undefined ? undefined : { tabId: s.scanTab },
        )
      } else setWarning('Access declined. Choose another player or retry.')
    } catch {
      setWarning('Click SameCouch in the video tab’s toolbar, then retry.')
    }
  }
  const stopSearch = (action: 'collapse' | 'cancel') => {
    // A tie can open the picker automatically. Collapsing its results
    // keeps the tab list available without releasing the connected player.
    setManual(action === 'collapse')
    setWarning('')
    run({ action: 'cancel-scan' })
    if (action === 'cancel') chooseButton.current?.focus()
  }
  const canStart = canChoose && !s.opening && (!selected || different)
  const busy = !canPlay || s.searching || s.sharing
  const primary = 'button primary grow'
  const open = destination && (
    <button
      data-testid="reopen"
      disabled={busy}
      aria-description={destination}
      className={preferOpen ? primary : 'link flex items-center gap-1'}
      onClick={() => run({ action: 'reopen' })}
    >
      <ExternalLink size={13} />
      {preferOpen
        ? 'Open and sync'
        : others
          ? 'Open and sync on ' + destination
          : 'Reopen and sync'}
    </button>
  )
  const useTab = !missingAccess && (
    <button
      className={preferNew || preferOpen ? 'link' : primary}
      data-testid="share"
      disabled={busy || (!anchor && !allowed)}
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
  )
  const newVideo = allowed && !share && !missingAccess && (
    <button
      className={preferNew ? primary : 'link'}
      data-testid="share-new"
      disabled={busy}
      onClick={() => void start(false, true)}
    >
      Share new video
    </button>
  )
  return (
    <section
      className="attachment grid gap-2"
      aria-label="Video source"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && picker) stopSearch('cancel')
      }}
    >
      {different && !picker && canChoose && tab.page && (
        <div className="transfer flex items-center gap-2">
          {allowed && (
            <button
              className={share || preferNew ? primary : 'button outline grow'}
              data-testid="share-new"
              title={roomHint}
              disabled={busy}
              onClick={() => void start(false, true)}
            >
              Set room video
            </button>
          )}
          <button
            className={share || preferNew ? 'quiet' : primary}
            data-testid="share"
            title={localHint}
            disabled={busy}
            onClick={() => void start(false, false)}
          >
            Match room time
          </button>
        </div>
      )}
      {!selected && !picker && canStart && preferOpen && (
        <span className="hint truncate" title={destination}>
          {destination}
        </span>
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
        {!selected && !picker && canStart && (preferOpen ? open : preferNew ? newVideo : useTab)}
        {!selected && !picker && canStart && missingAccess && !preferOpen && (
          <p className="hint grow">Click SameCouch in the toolbar on the video tab.</p>
        )}
        {picker && !selected && <strong className="grow">Choose video</strong>}
        {canChoose && (
          <button
            className={picker ? 'quiet' : 'button outline'}
            data-testid="choose"
            ref={chooseButton}
            aria-expanded={picker}
            disabled={!picker && (!canPlay || s.sharing || (!anchor && !allowed))}
            onClick={() => (picker ? stopSearch('cancel') : void start(true, share || preferNew))}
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
      {!s.host && !picker && (selected || s.followHost) && (
        <Switch
          testId="follow-host"
          on={s.followHost}
          onChange={() => run({ action: 'follow-host', on: !s.followHost })}
          hint="Open videos the host shares in your connected tab for this room only."
        >
          Follow host{' '}
          <span className="secondary">
            {selected || s.opening || s.searching ? 'Open shared videos' : 'Attach to resume'}
          </span>
        </Switch>
      )}
      {picker && (
        <Picker
          activeTab={tab}
          session={s}
          run={run}
          share={allowed && (mode ?? (share || preferNew))}
          change={setMode}
          canSwitch={!!anchor && allowed}
          collapse={() => stopSearch('collapse')}
          close={() => setManual(false)}
        />
      )}
      {!picker && canStart && !selected && anchor && !(preferOpen && missingAccess) && (
        <div className="source-links flex items-center justify-between gap-2 flex-wrap">
          {preferOpen ? useTab : open}
          {preferNew ? useTab : newVideo}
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
      {s.proposed && !picker && (!preview || previewHere) && (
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
      {warning || s.detail || (s.notice && !s.proposed && !s.opening) ? (
        <p className="notice" role="status">
          {warning || s.detail || s.notice}
        </p>
      ) : selected && s.syncIssue && canPlay && !picker && !different ? (
        <div role="status" className="hint flex flex-wrap items-center justify-between gap-1">
          {s.syncIssue === 'slow' ? (
            'Playback is slow. You may fall behind.'
          ) : (
            <>
              Your video is out of sync.
              <button
                className="link"
                title={localHint}
                aria-description={localHint}
                onClick={() =>
                  run({ action: 'match-time', generation: selected.generation, episode })
                }
              >
                Match room time
              </button>
            </>
          )}
        </div>
      ) : null}
    </section>
  )
}
