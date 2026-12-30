import { useEffect, useId, useState } from 'react'
import { Check, Info, Minus, Pause, Play, Plus, RotateCcw, RotateCw, X } from 'lucide-react'
import { active, canControl, holds } from '@samecouch/sync-core/room'
import { hasOtherPlayer } from './source'
import { formatTime, requestHost } from './api'
import { type Controls, Switch } from './common'

function useMediaClock(s: Controls['session']) {
  const [elapsed, set] = useState(0)
  const seconds = s.current
  const running = s.room.anchor?.playing && s.connection === 'online'
  useEffect(() => {
    const at = performance.now()
    set(0)
    if (!running) return
    const timer = setInterval(() => set((performance.now() - at) / 1000), 250)
    return () => clearInterval(timer)
  }, [seconds, s.room.anchor?.rev, running])
  return Math.min(
    s.room.anchor?.duration || Infinity,
    seconds + (running ? elapsed : 0) * (s.room.anchor?.rate ?? 1),
  )
}

export function Watch(props: Controls) {
  const s = props.session
  if (!s.room.anchor || (!s.selected && !s.proposed && !hasOtherPlayer(s))) return null
  return <Playback key={s.room.episode} {...props} />
}

function Playback({ session: s, run }: Controls) {
  const { room } = s
  const current = useMediaClock(s)
  const anchor = room.anchor
  const [draft, setDraft] = useState<number>()
  if (!anchor) return null
  const title = s.selected?.label || anchor.title || 'Shared video'
  const allowed = canControl(room, s.host) && s.connection === 'online'
  const waiting = holds(room)
    .map((m) => (m === room.members[s.me] ? 'you' : m.name))
    .join(', ')
  const viewers = Object.values(room.members).filter((m) => active(m.state))
  const finished = viewers.length > 0 && viewers.every((m) => m.state === 'ended')
  function seek(position: number) {
    run({ action: 'seek', value: Math.max(0, Math.min(anchor?.duration || Infinity, position)) })
  }
  function toggle() {
    if (finished) {
      seek(0)
      if (!room.intent) run({ action: 'play' })
      return
    }
    run({ action: room.intent ? 'pause' : 'play' })
  }
  return (
    <section className="player" aria-label="Playback">
      <h1 className="media-title" title={title}>
        {!s.selected && 'Room · '}
        {title}
      </h1>
      {s.selected && s.selected.mediaId !== anchor.mediaId && (
        <p className="hint truncate" title={anchor.title}>
          Room timeline · {anchor.title}
        </p>
      )}
      <div className="timeline flex items-center gap-2">
        <span>{formatTime(draft ?? current)}</span>
        <input
          className="seek grow"
          data-testid="seek"
          type="range"
          min={0}
          max={anchor.duration || Math.max(3600, current)}
          step={0.1}
          disabled={!allowed}
          aria-label="Room position"
          aria-valuetext={formatTime(draft ?? current)}
          value={draft ?? current}
          onChange={(e) => setDraft(e.currentTarget.valueAsNumber)}
          onPointerUp={(e) => {
            seek(e.currentTarget.valueAsNumber)
            setDraft(undefined)
          }}
          onKeyUp={(e) => {
            if (draft !== undefined) seek(e.currentTarget.valueAsNumber)
            setDraft(undefined)
          }}
          onPointerCancel={() => setDraft(undefined)}
          onBlur={() => setDraft(undefined)}
        />
        <span>{anchor.duration ? formatTime(anchor.duration) : '—'}</span>
      </div>
      <div className="transport">
        <span className="state">
          {room.emptySince
            ? 'On hold'
            : waiting
              ? 'Waiting'
              : finished
                ? 'Finished'
                : anchor.playing
                  ? 'Playing'
                  : 'Paused'}
        </span>
        <div className="flex items-center justify-center gap-2">
          <button
            className="icon"
            aria-label="Back 10 seconds"
            disabled={!allowed}
            onClick={() => run({ action: 'skip', value: -10 })}
          >
            <RotateCcw size={16} />
            10
          </button>
          <button
            data-testid={finished ? 'replay' : room.intent ? 'pause' : 'play'}
            className="round"
            aria-label={finished ? 'Replay episode' : room.intent ? 'Pause room' : 'Play room'}
            disabled={!allowed}
            onClick={toggle}
          >
            {finished ? (
              <RotateCcw size={16} />
            ) : room.intent ? (
              <Pause size={15} fill="currentColor" />
            ) : (
              <Play size={15} fill="currentColor" />
            )}
          </button>
          <button
            className="icon"
            aria-label="Forward 10 seconds"
            disabled={!allowed}
            onClick={() => run({ action: 'skip', value: 10 })}
          >
            10
            <RotateCw size={16} />
          </button>
        </div>
        <select
          aria-label="Room speed"
          className="speed"
          value={anchor.rate}
          disabled={!allowed}
          onChange={(e) => run({ action: 'rate', value: Number(e.target.value) })}
        >
          {Array.from(new Set([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, anchor.rate]))
            .sort((a, b) => a - b)
            .map((speed) => (
              <option key={speed} value={speed}>
                {speed}×
              </option>
            ))}
        </select>
      </div>
      {waiting && (
        <div className="notice flex items-center justify-between gap-2" role="status">
          <span>Waiting for {waiting}</span>
          {allowed && (
            <button className="link shrink-0" onClick={() => run({ action: 'continue' })}>
              Continue now
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function Precision({ session: s, run }: Controls) {
  const id = useId()
  const [expanded, show] = useState(false)
  const hint = 'Your player speeds up or slows down more often to correct smaller timing gaps.'
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape') show(false)
      }}
    >
      <div className="flex items-center gap-1">
        <button
          className="icon -ml-1"
          aria-label="About tighter sync"
          aria-controls={id}
          aria-expanded={expanded}
          title={expanded ? undefined : hint}
          onClick={() => show(!expanded)}
        >
          <Info size={15} />
        </button>
        <Switch
          testId="precise"
          on={s.precise}
          onChange={() => run({ action: 'precise', on: !s.precise })}
          hint={hint}
        >
          Tighter sync
        </Switch>
      </div>
      <p className="hint mb-2" id={id} hidden={!expanded}>
        {hint} Leave it off for steadier playback.
      </p>
    </div>
  )
}

export function Settings({ session: s, run }: Controls) {
  const [permission, setPermission] = useState('')
  const online = s.connection === 'online'
  const host = s.selected?.page ? new URL(s.selected.page) : null
  async function allow() {
    if (!host) return
    try {
      const ok = await requestHost(host.protocol + '//' + host.hostname + '/*')
      setPermission(ok ? 'Site access granted.' : 'Access declined.')
    } catch {
      setPermission('Grant site access from Chrome’s toolbar.')
    }
  }
  return (
    <section className="settings" aria-label="Room settings">
      <Switch
        testId="couch"
        on={s.room.couch}
        onChange={() => run({ action: 'couch', on: !s.room.couch })}
        disabled={!online || !canControl(s.room, s.host)}
        hint="Wait together during ads and buffering"
      >
        Couch mode{' '}
        <span className="secondary">{s.room.couch ? 'Wait for everyone' : 'Solo catch-up'}</span>
      </Switch>
      {(s.selected || s.proposed) && (
        <Switch
          testId="follow"
          on={s.follow}
          onChange={() => run({ action: 'follow', on: !s.follow })}
          hint="Share the next episode’s title and link automatically. Switch when everyone finishes."
        >
          Follow this series <span className="secondary">Share next link</span>
        </Switch>
      )}
      {s.host ? (
        <Switch
          testId="lock"
          on={s.room.locked}
          disabled={!online}
          onChange={() => run({ action: 'lock', on: !s.room.locked })}
        >
          Host-only controls
        </Switch>
      ) : (
        s.room.locked && (
          <p className="hint">
            {s.room.hostAbsentSince !== undefined
              ? 'Waiting for the host to reconnect.'
              : 'The host controls playback.'}
          </p>
        )
      )}
      {s.selected && (
        <details className="advanced">
          <summary>Player settings</summary>
          <Precision session={s} run={run} />
          {host && (
            <button className="link" onClick={() => void allow()}>
              Allow site access on {host.hostname}
            </button>
          )}
          {permission && <p>{permission}</p>}
        </details>
      )}
    </section>
  )
}

function Offset({ session: s, run }: Controls) {
  const [draft, edit] = useState<string>()
  const player = s.selected
  const detected = s.presence === 'in_ad' && !s.manualAd
  if (player && draft !== undefined && !detected && !s.aligning) {
    const value = Number(draft.trim().replace(',', '.'))
    const valid =
      /^[+-]?(?:\d+(?:[.,]\d{0,3})?|[.,]\d{1,3})$/.test(draft.trim()) && Math.abs(value) <= 1e8
    return (
      <form
        className="offset-edit flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          run({
            action: 'set-offset',
            value,
            episode: s.room.episode,
            generation: player.generation,
          })
          edit(undefined)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') edit(undefined)
        }}
      >
        <label className="shrink-0" htmlFor="offset-input">
          My offset
        </label>
        <input
          id="offset-input"
          aria-label="My offset in seconds"
          aria-invalid={!valid}
          title="Seconds, up to three decimal places"
          inputMode="decimal"
          value={draft}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => edit(event.currentTarget.value)}
        />
        <span>s</span>
        <button className="icon" type="submit" disabled={!valid} aria-label="Apply offset">
          <Check size={15} />
        </button>
        <button
          className="icon"
          type="button"
          onClick={() => edit(undefined)}
          aria-label="Cancel offset edit"
        >
          <X size={15} />
        </button>
      </form>
    )
  }
  return (
    <div className="flex items-center justify-between gap-2">
      <span>
        My offset{' '}
        <button
          className="offset-value"
          data-testid="offset"
          title="Edit my offset in seconds"
          disabled={detected || s.aligning}
          onClick={() => edit(String(s.offset))}
        >
          {s.offset > 0 ? '+' : ''}
          {s.offset.toFixed(Math.round(s.offset * 100) / 100 === s.offset ? 2 : 3)}s
        </button>
      </span>
      <div className="flex items-center gap-1">
        <button
          className="icon"
          data-testid="offset-minus"
          disabled={detected || s.aligning}
          aria-label="Minus one second"
          title="Minus one second"
          onClick={() => run({ action: 'offset', value: -1 })}
        >
          <Minus size={15} />
        </button>
        <button
          className="icon"
          disabled={!s.offset || detected || s.aligning}
          aria-label="Clear offset"
          title="Clear offset"
          onClick={() => run({ action: 'clear-offset' })}
        >
          <RotateCcw size={14} />
        </button>
        <button
          className="icon"
          data-testid="offset-plus"
          disabled={detected || s.aligning}
          aria-label="Plus one second"
          title="Plus one second"
          onClick={() => run({ action: 'offset', value: 1 })}
        >
          <Plus size={15} />
        </button>
      </div>
    </div>
  )
}

export function Alignment({ session: s, run }: Controls) {
  const detected = s.presence === 'in_ad' && !s.manualAd
  return (
    <section className="alignment">
      <Offset
        key={[s.room.episode, s.selected?.generation, s.offset, detected, s.aligning].join('/')}
        session={s}
        run={run}
      />
      <div className="flex gap-2 mt-1">
        <button
          className={s.manualAd ? 'button outline grow' : 'quiet grow'}
          data-testid="ad-toggle"
          disabled={detected || s.aligning || s.connection !== 'online'}
          title={
            detected
              ? 'Sync resumes after the ad.'
              : s.manualAd
                ? 'Keep the current offset.'
                : 'Use only if an ad goes undetected.'
          }
          aria-pressed={s.manualAd}
          onClick={() => run({ action: 'hold' })}
        >
          {detected ? 'Ad detected' : s.manualAd ? 'End hold' : 'Hold for ad'}
        </button>
        <button
          className={s.manualAd ? 'button outline grow' : 'quiet grow'}
          data-testid="align"
          title="Pause on the same scene as your friends, then match your timing."
          disabled={detected || s.aligning || s.connection !== 'online'}
          onClick={() => run({ action: 'align' })}
        >
          Align from here
        </button>
      </div>
      {s.manualAd && (
        <p className="mt-2">
          End hold keeps your offset. Edit the number above or pause on the same scene and align.
        </p>
      )}
    </section>
  )
}
