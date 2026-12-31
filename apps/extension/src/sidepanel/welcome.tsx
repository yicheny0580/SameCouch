import { useEffect, useState } from 'react'
import type { PanelState, VideoPage } from '../shared'
import type { Run } from './common'
import { currentTab } from './api'
import { useActiveTab } from './active-tab'
import { SiteAccess } from './site-access'

declare const SAMECOUCH_JOIN: string

export function Welcome({ state, run }: { state: PanelState; run: Run }) {
  const [name, setName] = useState('')
  const [invite, setInvite] = useState('')
  const tab = useActiveTab()
  const [changed, warn] = useState<typeof tab>()
  useEffect(() => {
    void chrome.storage.local.get('nickname').then(({ nickname }) => {
      if (typeof nickname === 'string') setName((value) => value || nickname)
    })
  }, [])
  function enter(create: boolean, video?: VideoPage) {
    const nickname = name.trim() || 'Guest'
    void chrome.storage.local.set({ nickname })
    run(
      create
        ? { action: 'create', name: nickname, video }
        : { action: 'join', name: nickname, value: invite.trim() },
    )
  }
  async function share() {
    const {
      video: { tabId, page },
      origin,
    } = await currentTab()
    if (!page || tabId !== tab?.video.tabId || page !== tab.video.page || origin !== tab.origin) {
      warn(tab)
      return
    }
    enter(true, { tabId, page })
  }
  return (
    <main className="welcome">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          enter(!invite.trim())
        }}
      >
        <label>
          Name
          <input
            data-testid="nickname"
            maxLength={32}
            value={name}
            autoComplete="nickname"
            placeholder="Guest"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {tab?.video.page && (
          <button
            data-testid="create-share"
            disabled={state.busy}
            className="button primary w-full"
            type="button"
            onClick={() => void share()}
          >
            Create room and share video
          </button>
        )}
        {tab && changed === tab && (
          <p role="status" className="notice">
            The tab changed. Check the video and try again.
          </p>
        )}
        <button
          data-testid="create"
          disabled={state.busy || !tab}
          className={tab?.video.page ? 'quiet w-full mt-1' : 'button primary w-full'}
          type="button"
          onClick={() => enter(true)}
        >
          {tab?.video.page ? 'Create empty room' : 'Create room'}
        </button>
        {tab?.origin ? (
          <SiteAccess url={tab.origin} />
        ) : (
          tab && (
            <p className="hint mt-2">To include a video, click SameCouch in that tab’s toolbar.</p>
          )
        )}
        <hr />
        <label htmlFor="invite-field">Invite link or code</label>
        <div className="flex gap-2">
          <input
            id="invite-field"
            data-testid="join-input"
            maxLength={2048}
            value={invite}
            autoComplete="off"
            spellCheck="false"
            onChange={(event) => setInvite(event.target.value)}
          />
          <button
            data-testid="join"
            disabled={!invite.trim() || state.busy}
            className="button outline"
            type="submit"
          >
            Join
          </button>
        </div>
        <p className="hint mt-3">
          Room members see your name, playback status and messages. Sharing adds the video title and
          link.{' '}
          <a
            className="link"
            href={SAMECOUCH_JOIN + '/privacy.html'}
            target="_blank"
            rel="noopener noreferrer"
          >
            Privacy
          </a>
        </p>
      </form>
      {state.pairing && (
        <section className="notice" role="status">
          Read this to the person who invited you.
          <strong className="block font-mono" data-testid="fingerprint">
            {state.pairing}
          </strong>
        </section>
      )}
    </main>
  )
}
