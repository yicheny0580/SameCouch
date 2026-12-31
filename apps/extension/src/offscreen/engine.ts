import { createRoom, joinRoom, redeemCode, type Credentials } from '@samecouch/protocol'
import { CODE } from '@samecouch/protocol/wire'
import type { Input, Output, PanelMessage, Resume, VideoPage } from '../shared'
import { Session } from './session'
import { relay } from './transport'

declare const SAMECOUCH_JOIN: string
const send = (msg: Output) => globalThis.postMessage(msg)
const sessions = new Map<string, Session>()
let error: string | undefined
let focus: string | undefined
let pairing: string | undefined
let pending: AbortController | undefined
let warned: boolean | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined
let scheduled = false
const observed = new Map<number, number>()
let watchdog: ReturnType<typeof setInterval> | undefined

function inUse(tabId: number, except?: string) {
  for (const session of sessions.values()) {
    if (session.id === except) continue
    const s = session.selection
    if (s.current?.tabId === tabId || s.pending?.tabId === tabId || s.scanTab === tabId) return true
  }
  return false
}
function discovery() {
  const now = Date.now()
  for (const [tabId, last] of observed) {
    if (!inUse(tabId)) {
      observed.delete(tabId)
      send({ to: 'router', type: 'discovery', action: 'release', tabId })
    } else if (now - last >= 15_000) {
      observed.set(tabId, now)
      send({ to: 'router', type: 'discovery', action: 'observe', tabId })
    }
  }
}

function tick() {
  for (const session of sessions.values()) session.tick()
  discovery()
}

function output() {
  scheduled = false
  discovery()
  if (!sessions.size && watchdog !== undefined) {
    clearInterval(watchdog)
    watchdog = undefined
  }
  const views = Array.from(sessions.values(), (s) => s.view())
  const warning = views.some((s) => s.idleWarning)
  if (warning !== warned) {
    warned = warning
    send({ to: 'router', type: 'idle-warning', on: warning })
  }
  send({
    to: 'panel',
    sessions: views,
    focus,
    error,
    busy: !!pending,
    pairing,
  })
  focus = undefined
}

function changed() {
  if (!scheduled) {
    scheduled = true
    queueMicrotask(output)
  }
  if (saveTimer === undefined) saveTimer = setTimeout(checkpoint, 100)
}
function checkpoint() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  const live = [...sessions.values()].filter((s) => s.transport.state !== 'closed')
  send({ to: 'router', type: 'save', sessions: live.map((s) => s.save()) })
}

function open(credentials: Credentials, name: string, saved?: Resume, video?: VideoPage) {
  const id = credentials.roomId
  if (!saved) focus = id
  const existing = sessions.get(id)
  if (existing) {
    if (existing.transport.state !== 'closed') {
      changed()
      return
    }
    existing.close()
    sessions.delete(id)
  }
  const session = new Session(
    credentials,
    name,
    {
      route: (message) => {
        if (message.type === 'inject') observed.set(message.tabId, Date.now())
        send(message)
      },
      changed,
      claim: (tabId) => !inUse(tabId, id),
      leave: (reason) => {
        if (reason) error = reason
        session.close()
        sessions.delete(id)
        changed()
        checkpoint()
      },
    },
    saved,
    video,
  )
  sessions.set(id, session)
  watchdog ??= setInterval(tick, 250)
  session.transport.client.connect()
  changed()
}

async function panel({ roomId, intent }: PanelMessage) {
  if (intent.action === 'list') {
    output()
    return
  }
  // Hover and keyboard focus only draw an outline on the page. They
  // change neither the panel snapshot nor the room recovery checkpoint.
  if (intent.action === 'highlight') {
    if (roomId) await sessions.get(roomId)?.action(intent)
    return
  }
  error = undefined
  if (intent.action === 'exit') {
    pending?.abort()
    pending = undefined
    pairing = undefined
    focus = undefined
    for (const session of sessions.values()) session.close()
    sessions.clear()
    changed()
    checkpoint()
    return
  }
  if (intent.action === 'create' || intent.action === 'join') {
    if (pending) return
    const attempt = new AbortController()
    pending = attempt
    changed()
    try {
      const name = intent.name.trim().slice(0, 32) || 'Guest'
      if (intent.action === 'create') {
        const credentials = await createRoom()
        if (!attempt.signal.aborted) open(credentials, name, undefined, intent.video)
      } else {
        const value = intent.value.trim()
        const link = /^https?:\/\//i.test(value)
          ? value
          : await redeemCode(
              relay,
              value,
              (fp) => {
                if (attempt.signal.aborted) return
                pairing = fp
                changed()
              },
              attempt.signal,
            )
        if (URL.parse(link)?.origin !== SAMECOUCH_JOIN)
          throw new Error('Use an invite from this SameCouch server.')
        const credentials = await joinRoom(link)
        if (!attempt.signal.aborted) open(credentials, name)
      }
    } catch (error) {
      if (attempt.signal.aborted) return
      // A failed code handshake has no offline room to prompt for sign-in.
      // After the fingerprint appears the relay has already admitted us.
      if (
        !pairing &&
        intent.action === 'join' &&
        CODE.test(intent.value.toUpperCase().replace(/[\s-]/g, ''))
      )
        send({ to: 'router', type: 'pair-failed' })
      throw error
    } finally {
      if (pending === attempt) {
        pairing = undefined
        pending = undefined
        changed()
      }
    }
    return
  }
  if (roomId) await sessions.get(roomId)?.action(intent)
  changed()
}

globalThis.onmessage = (event: MessageEvent<Input>) => {
  const message = event.data
  switch (message.type) {
    case 'restore':
      for (const saved of message.sessions) {
        // A live peer may have resumed after this local checkpoint. Only the
        // transport can distinguish a stale lone copy from a surviving room.
        open(saved.credentials, saved.name, saved)
      }
      changed()
      break
    case 'panel':
      void panel(message).catch((reason: unknown) => {
        error = reason instanceof Error ? reason.message : 'Could not update this room.'
        changed()
      })
      break
    default:
      for (const session of sessions.values()) session.handle(message)
  }
}
