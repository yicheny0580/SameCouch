import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Plus, X } from 'lucide-react'
import { hasOtherPlayer } from '@samecouch/sync-core/room'
import './style.css'
import type { Intent, PanelState } from '../shared'
import { ExtensionVersion } from './common'
import { listen, send } from './api'
import { closePanel, useActiveTab } from './active-tab'
import { Welcome } from './welcome'
import { Access } from './access'
import { Chat, Invite, People } from './social'
import { Alignment, Settings, Watch } from './watch'
import { Attachment } from './source'

const exitHint = 'Leave all rooms on this profile. You stay signed in.'
const empty: PanelState = { to: 'panel', sessions: [], busy: false }

function App() {
  const [received, update] = useState<PanelState>()
  const snapshot = received ?? empty
  const [choice, choose] = useState<string>()
  const [start, showStart] = useState(false)
  const [closing, setClosing] = useState(false)
  const [formKey, resetForm] = useState(0)
  const [error, showError] = useState('')
  const session = snapshot.sessions.find((s) => s.id === choice) ?? snapshot.sessions[0]
  const tab = useActiveTab(start ? undefined : session)
  const run = (intent: Intent, roomId = session?.id) => {
    showError('')
    // The last room can disappear before Chrome closes the native panel.
    // Avoid starting a fresh sign-in check during that transition.
    if (intent.action === 'exit') setClosing(true)
    void send(intent, roomId)
      .catch(() => false)
      .then(async (ok) => {
        if (!ok) {
          if (intent.action === 'exit') setClosing(false)
          return showError('Reopen the panel to reconnect.')
        }
        if (intent.action === 'exit') {
          // Discard any in-progress invite, including in a standalone panel.
          resetForm((n) => n + 1)
          showStart(false)
          if (tab?.windowId !== undefined && (await closePanel(tab.windowId).catch(() => false)))
            return
          setClosing(false)
        }
      })
  }
  useEffect(() => {
    const remove = listen((state) => {
      update(state)
      if (state.focus) {
        choose(state.focus)
        showStart(false)
      }
    })
    // An existing room sends its own snapshot. Do not mount the welcome
    // screen (or check sign-in) while waiting for that first reply.
    void send({ action: 'list' })
      .catch(() => false)
      .then((reply) => {
        if (reply === true) return
        update((current) => current ?? empty)
        if (reply !== 'empty') showError('Reopen the panel to reconnect.')
      })
    return remove
  }, [])
  const active = session && !start ? session : undefined
  const connected = active?.connection === 'online'
  return (
    <div className="shell">
      {(session || snapshot.busy) && (
        <header className="flex items-center gap-2 flex-wrap">
          {active && (
            <>
              <span
                role="status"
                data-testid={connected ? 'connected' : 'connection'}
                className={'connection ' + active.connection}
                title={connected ? 'Connected · End-to-end encrypted' : active.connection}
              >
                <span className="dot" />
                <span className={connected ? 'sr-only' : ''}>
                  {connected ? 'Connected' : active.connection}
                </span>
              </span>
              {connected && <Invite key={active.id} session={active} run={run} />}
            </>
          )}
          {start && session && (
            <button className="link" onClick={() => showStart(false)}>
              Back to room
            </button>
          )}
          <button
            className="quiet leave ml-auto"
            data-testid="leave"
            title={exitHint}
            aria-description={exitHint}
            onClick={() => run({ action: 'exit' })}
          >
            Exit SameCouch
          </button>
        </header>
      )}
      {snapshot.sessions.map((room, i) =>
        room.idleWarning ? (
          <div
            key={room.id}
            role="status"
            className="notice flex items-center justify-between gap-2"
          >
            {snapshot.sessions.length > 1 ? 'Room ' + (i + 1) : 'Room'} closes in under a minute.
            <button
              className="button primary"
              aria-label={snapshot.sessions.length > 1 ? 'Stay in room ' + (i + 1) : undefined}
              onClick={() => run({ action: 'stay' }, room.id)}
            >
              Stay in room
            </button>
          </div>
        ) : null,
      )}
      {(error || snapshot.error) && (
        <div role="alert" className="notice flex items-center justify-between">
          {error || snapshot.error}
          <button className="icon" aria-label="Dismiss" onClick={() => run({ action: 'dismiss' })}>
            <X size={14} />
          </button>
        </div>
      )}
      {active ? (
        <main className="room" key={active.id}>
          {active.connection === 'offline' && <Access reconnecting />}
          {snapshot.sessions.length > 1 && (
            <select
              aria-label="Current room"
              className="room-select"
              value={active.id}
              onChange={(e) => choose(e.target.value)}
            >
              {snapshot.sessions.map((s, i) => (
                <option key={s.id} value={s.id}>
                  {i + 1} ·{' '}
                  {s.selected?.label ||
                    (hasOtherPlayer(s.room, s.me) && s.room.anchor?.title) ||
                    s.name}
                </option>
              ))}
            </select>
          )}
          <Attachment key={active.room.episode} session={active} run={run} activeTab={tab} />
          <Watch session={active} run={run} />
          {active.selected && <Alignment session={active} run={run} />}
          <Settings session={active} run={run} />
          <People session={active} run={run} />
          <Chat session={active} run={run} />
          <footer className="flex flex-wrap items-center justify-between gap-1">
            <button className="quiet" onClick={() => showStart(true)}>
              <Plus size={14} />
              Another room
            </button>
            <ExtensionVersion />
            {snapshot.sessions.length > 1 && (
              <button className="quiet leave" onClick={() => run({ action: 'leave' })}>
                Leave this room
              </button>
            )}
          </footer>
        </main>
      ) : received && !closing ? (
        <Access>
          <Welcome key={formKey} state={snapshot} run={run} tab={tab} />
        </Access>
      ) : null}
    </div>
  )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)
