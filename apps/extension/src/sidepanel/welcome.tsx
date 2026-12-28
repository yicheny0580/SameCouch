import { useEffect, useState } from 'react'
import type { PanelState, VideoPage } from '../shared'
import type { Run } from './common'
import { currentTab } from './api'

declare const SAMECOUCH_JOIN: string

export function Welcome({ state, run }: { state: PanelState; run: Run }) {
  const [name, setName] = useState('')
  const [invite, setInvite] = useState('')
  const [warning, warn] = useState('')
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
    const { tabId, page } = await currentTab()
    if (!page || tabId < 0) {
      warn('Click SameCouch in the toolbar on your video tab first.')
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
        <button
          data-testid="create-share"
          disabled={state.busy}
          className="button primary w-full"
          type="button"
          onClick={() => void share()}
        >
          Create room and share video
        </button>
        {warning && (
          <p role="status" className="notice">
            {warning}
          </p>
        )}
        <button
          data-testid="create"
          disabled={state.busy}
          className="quiet w-full mt-1"
          type="button"
          onClick={() => enter(true)}
        >
          Create empty room
        </button>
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
