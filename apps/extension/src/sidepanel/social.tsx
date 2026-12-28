import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, Link2, Pencil, Smile } from 'lucide-react'
import { reactions, type Presence } from '@samecouch/protocol/messages'
import type { Controls } from './common'

export function Invite({ session: s, run }: Controls) {
  const [expanded, expand] = useState(false)
  const [copied, setCopied] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(s.invite)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      expand(true)
      requestAnimationFrame(() => field.current?.select())
    }
  }
  return (
    <>
      <div className="invite-controls ml-auto flex items-center gap-1">
        <button className="quiet" onClick={() => void copy()} title="Copy private invite link">
          {copied ? <Check size={14} /> : <Link2 size={14} />}
          {copied ? 'Copied' : 'Copy invite'}
        </button>
        <button
          className="quiet"
          data-testid="invite-tab"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          Code
        </button>
      </div>
      <div className="invite-detail" hidden={!expanded}>
        <label>
          Private link
          <input
            ref={field}
            data-testid="invite"
            readOnly
            value={s.invite}
            onFocus={(e) => e.target.select()}
          />
        </label>
        {s.code ? (
          <div className="grid gap-2">
            <strong data-testid="pair-code" className="font-mono pair">
              {s.code}
            </strong>
            {s.fingerprint ? (
              <>
                <p>Approve only if your friend reads back this exact string.</p>
                <strong data-testid="fingerprint" className="font-mono">
                  {s.fingerprint}
                </strong>
                <button
                  className="button primary"
                  data-testid="approve"
                  onClick={() => run({ action: 'unlock-pair' })}
                >
                  Approve
                </button>
              </>
            ) : (
              <p>Waiting for someone to enter this code.</p>
            )}
            <button className="link" onClick={() => run({ action: 'cancel-code' })}>
              Cancel code
            </button>
          </div>
        ) : (
          <button
            className="button outline w-full"
            data-testid="code"
            onClick={() => run({ action: 'code' })}
          >
            Create one-time code
          </button>
        )}
      </div>
    </>
  )
}

const readiness: Record<Presence, string> = {
  ready: 'Ready',
  waiting: 'No player',
  in_ad: 'In an ad',
  buffering: 'Buffering',
  missing: 'Reconnecting',
  blocked: 'Player blocked',
  away: 'Away',
  ended: 'Finished',
  preparing: 'Getting ready',
}

export function People({ session: s, run }: Controls) {
  const [editing, setEditing] = useState(false)
  const members = Object.entries(s.room.members)
  return (
    <section className="people" aria-label="Participants">
      <h2 className="heading">
        People <span>{members.length}/8</span>
      </h2>
      {members.map(([id, m]) => {
        const status = id === s.me && !s.selected ? 'waiting' : m.state
        return (
          <div key={id} className="person flex items-center gap-2">
            <span className="truncate">{m.name}</span>
            {id === s.me && (
              <button
                className="edit-name"
                title="Edit your name"
                aria-label="Change nickname"
                aria-expanded={editing}
                onClick={() => setEditing((value) => !value)}
              >
                You <Pencil size={11} />
              </button>
            )}
            {m.host && <span className="role">Host</span>}
            <span className={'ml-auto status ' + status}>
              {m.next ? 'Ready for next' : readiness[status]}
            </span>
          </div>
        )
      })}
      {editing && (
        <form
          className="flex items-center gap-2 mt-2"
          onSubmit={(e) => {
            e.preventDefault()
            const name = String(new FormData(e.currentTarget).get('name')).trim()
            if (name) {
              void chrome.storage.local.set({ nickname: name })
              run({ action: 'name', value: name })
              setEditing(false)
            }
          }}
        >
          <input maxLength={32} defaultValue={s.name} name="name" aria-label="Nickname" required />
          <button className="button outline">Save</button>
        </form>
      )}
    </section>
  )
}

export function Chat({ session: s, run }: Controls) {
  const [message, setMessage] = useState('')
  const [show, toggle] = useState(false)
  const feed = useRef<HTMLDivElement>(null)
  const last = s.chat.at(-1)?.seq
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [last])
  return (
    <section data-testid="chat" className="chat" aria-label="Room chat">
      {s.chat.length > 0 && (
        <div className="feed" ref={feed} role="log" aria-label="Recent messages">
          {s.chat.map((item) => (
            <div data-testid="message" className="line" key={item.seq}>
              <strong>{item.from === s.me ? 'You' : item.name}</strong>{' '}
              <span className={item.reaction ? 'emoji' : ''}>{item.text}</span>
            </div>
          ))}
        </div>
      )}
      {show && (
        <div className="reactions flex items-center justify-between">
          {reactions.map((value, i) => (
            <button
              key={value}
              className="icon"
              aria-label={'React ' + value}
              disabled={s.connection !== 'online'}
              data-testid={i === 0 ? 'reaction' : 'reaction-' + i}
              onClick={() => {
                run({ action: 'reaction', value })
                toggle(false)
              }}
            >
              {value}
            </button>
          ))}
        </div>
      )}
      <form
        className="composer flex items-center"
        onSubmit={(event) => {
          event.preventDefault()
          if (!message.trim() || s.connection !== 'online') return
          run({ action: 'chat', value: message.trim() })
          setMessage('')
        }}
      >
        <input
          data-testid="chat-input"
          aria-label="Message"
          placeholder="Message room"
          value={message}
          maxLength={500}
          autoComplete="off"
          onChange={(e) => setMessage(e.target.value)}
        />
        <button
          type="button"
          aria-label="Reactions"
          data-testid="reactions"
          className="icon"
          aria-expanded={show}
          onClick={() => toggle((value) => !value)}
        >
          <Smile size={17} />
        </button>
        <button
          type="submit"
          data-testid="send"
          className="icon send"
          disabled={!message.trim() || s.connection !== 'online'}
          aria-label="Send message"
        >
          <ArrowUp size={17} />
        </button>
      </form>
    </section>
  )
}
