import { useRef, useState } from 'react'
import { Check, ExternalLink, MonitorPlay, Unplug } from 'lucide-react'
import { canControl, hasOtherPlayer } from '@samecouch/sync-core/room'
import { keyFor } from '../shared'
import { currentTab, formatTime, requestHost, videoPage, type ActiveTab } from './api'
import type { Controls } from './common'
import { localHint, Picker, roomHint } from './picker'
import { SiteAccess } from './site-access'

export function Attachment({ session: s, run, activeTab }: Controls & { activeTab?: ActiveTab }) {
  const tab = activeTab?.video
  const chooseButton = useRef<HTMLButtonElement>(null)
  const [manual, setManual] = useState(false)
  const [mode, setMode] = useState<boolean>()
  const [warning, setWarning] = useState('')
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
  const preferNew = s.host && allowed && !share && (otherPage || previewHere) && !receiving
  const joining = !!anchor && !selected && !share && !preferNew
  const preferOpen = !!(joining && destination && tab?.page !== anchor.mediaId)
  const showPicker = picker || (canChoose && !joining && !s.opening)
  const start = async (choose: boolean, publish: boolean) => {
    setWarning('')
    setManual(choose)
    setMode(publish)
    const targetTab = (await currentTab()).video
    if (choose && !targetTab.page) return
    if (targetTab.tabId < 0) {
      setWarning('Select a video tab.')
      return
    }
    if (
      !choose &&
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
  const checkVideoTab = async (frame?: string) => {
    const tabId = s.scanTab
    if (tabId === undefined) return
    // Only the original tab can consume this grant, even if focus has moved.
    const opened = await chrome.tabs.get(tabId).catch(() => undefined)
    const page = videoPage(opened?.url)
    if (page && !opened?.pendingUrl && !opened?.discarded)
      run({ action: 'check-video-tab', tabId, episode, page, frame })
  }
  const request = async (frame: string) => {
    setWarning('')
    try {
      if (await requestHost(frame)) await checkVideoTab(frame)
      else setWarning('Access declined. Choose another player or retry.')
    } catch {
      setWarning('Chrome couldn’t grant access to this player. Try again.')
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
  const notice = warning || s.detail || (!s.proposed && !s.opening && s.notice)
  const synced =
    canPlay && s.playbackReady && s.playerState === 'ready' && !s.syncIssue && !s.manualAd
  const primary = 'button primary grow'
  const cancel = (
    <button className="quiet" onClick={() => stopSearch('cancel')}>
      Cancel
    </button>
  )
  const open = destination && (
    <button
      data-testid="reopen"
      disabled={busy}
      aria-description={destination}
      className={preferOpen ? primary : 'link flex items-center gap-1'}
      onClick={() => {
        setWarning('')
        setMode(false)
        run({ action: 'reopen', episode })
      }}
    >
      <ExternalLink size={13} />
      {preferOpen
        ? 'Open and sync'
        : others
          ? 'Open and sync on ' + destination
          : 'Reopen and sync'}
    </button>
  )
  const useTab = tab?.page && (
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
            : preferOpen
              ? 'Sync this tab instead'
              : 'Sync this tab'}
    </button>
  )
  const newVideo = allowed && !share && tab?.page && (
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
      {!selected && anchor && (others || s.proposed) && !picker && (
        <h1 className="media-title" title={anchor.title}>
          Room · {anchor.title || 'Shared video'}
        </h1>
      )}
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
            Sync this tab
          </button>
        </div>
      )}
      {!selected && !picker && canStart && preferOpen && (
        <span className="hint truncate" title={destination}>
          {destination}
        </span>
      )}
      {s.opening &&
        !picker &&
        (s.accessOrigin ? (
          <SiteAccess
            url={s.accessOrigin}
            onGranted={() => void checkVideoTab()}
            toolbar={tab?.tabId === s.scanTab ? activeTab : undefined}
          >
            {cancel}
          </SiteAccess>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <p className="hint" role="status">
              {s.notice ?? (s.searching ? 'Looking for the video…' : 'Opening video…')}
            </p>
            {cancel}
          </div>
        ))}
      <div className="source-row flex items-center gap-2">
        {selected && (
          <span
            className="attached flex items-center gap-2 grow"
            title={selected.title}
            data-testid="attached"
          >
            {synced ? (
              <strong className="ready flex items-center gap-1 shrink-0">
                <Check size={14} />
                Synced
              </strong>
            ) : (
              <MonitorPlay size={15} />
            )}
            <span className="truncate">{source}</span>
            {!!number && <span className="shrink-0">· Video {number}</span>}
          </span>
        )}
        {!selected && !picker && canStart && (preferOpen ? open : preferNew ? newVideo : useTab)}
        {!selected && !picker && canStart && missingAccess && !preferOpen && !notice && (
          <p className="hint grow">
            {!anchor && !allowed
              ? 'Waiting for the host to share a video.'
              : 'To use a video, click SameCouch in the toolbar on the video tab.'}
          </p>
        )}
        {picker && !selected && <strong className="grow">Choose video</strong>}
        {showPicker && (
          <button
            className="quiet"
            data-testid="choose"
            ref={chooseButton}
            aria-expanded={picker}
            disabled={!picker && (!canPlay || s.sharing || (!anchor && !allowed))}
            onClick={() => (picker ? stopSearch('cancel') : void start(true, share || preferNew))}
          >
            {picker ? 'Cancel' : selected ? 'Switch video' : 'Other tabs'}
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
      {selected &&
        !picker &&
        !notice &&
        !different &&
        synced &&
        !s.host &&
        (!allowed ? (
          <p className="hint" role="status">
            {s.room.hostAbsentSince !== undefined
              ? 'Waiting for the host to reconnect.'
              : 'Only the host can control playback.'}
          </p>
        ) : (
          others &&
          !s.room.intent &&
          !s.waiting && (
            <p className="hint" role="status">
              Press Play on the video to start for everyone.
            </p>
          )
        ))}
      {picker && (
        <Picker
          activeTab={tab}
          session={s}
          run={run}
          share={allowed && !joining && (mode ?? (share || preferNew))}
          change={setMode}
          canSwitch={!!anchor && allowed && !joining}
          collapse={() => stopSearch('collapse')}
          close={() => setManual(false)}
        />
      )}
      {joining && !picker && canStart && preferOpen && useTab}
      {!joining && !picker && canStart && !selected && anchor && (
        <div className="source-links flex items-center justify-between gap-2 flex-wrap">
          {open}
          {preferNew && useTab}
        </div>
      )}
      {selected && canPlay && !s.playbackReady && !notice && !picker && (
        <p className="hint" role="status">
          {s.playerState === 'in_ad'
            ? 'Waiting for the ad to finish.'
            : 'Syncing to ' + formatTime(s.current) + '…'}
        </p>
      )}
      {!anchor && !selected && !picker && tab?.page && (
        <p className="hint">
          {allowed
            ? 'Shares the page title and link with the room.'
            : 'Waiting for the host to share a video.'}
        </p>
      )}
      {s.scanTab !== undefined &&
        s.scanHosts.length > 0 &&
        !s.sharing &&
        (picker || !selected || different) &&
        (!s.searching || s.notice) && (
          <details key={s.scanTab}>
            <summary className="link">Video missing?</summary>
            <div className="grid gap-2 mt-1">
              <p className="hint">
                If the video is embedded, allow only the site you recognize as its player. Chrome
                remembers this choice.
              </p>
              {s.scanHosts.map((host) => (
                <button key={host} className="link" onClick={() => void request(host)}>
                  Always allow on {new URL(host).host}
                </button>
              ))}
            </div>
          </details>
        )}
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
      {notice ? (
        <p className="notice" role="status">
          {notice}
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
