import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ExtensionInfo } from './common'

declare const SAMECOUCH_RELAY: string
declare const SAMECOUCH_LOCAL: boolean

type Status = 'checking' | 'ready' | 'required' | 'offline'

function Progress() {
  const [visible, show] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => show(true), 300)
    return () => clearTimeout(timer)
  }, [])
  return visible ? (
    <p className="hint py-5" role="status">
      Checking access…
    </p>
  ) : null
}

// Keep the account page available for sign-out. Don't move a viewer who has
// switched tabs or windows, or reopen a video they closed during sign-in.
async function returnToSource(login: number, from: number) {
  const [source, [active]] = await Promise.all([
    chrome.tabs.get(from),
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
  ])
  if (active?.id === login && source.windowId === active.windowId)
    await chrome.tabs.update(from, { active: true })
}

export function Access({
  children,
  reconnecting,
}: {
  children?: ReactNode
  reconnecting?: boolean
}) {
  const [status, setStatus] = useState<Status>(SAMECOUCH_LOCAL ? 'ready' : 'checking')
  const login = useRef<number | undefined>(undefined)
  const sourceTab = useRef<number | undefined>(undefined)
  const probing = useRef<Promise<void> | undefined>(undefined)
  const [attempt, retry] = useState(0)

  useEffect(() => {
    if (SAMECOUCH_LOCAL) return
    let active = true
    const check = () => retry((n) => n + 1)
    const updated = (id: number, changes: chrome.tabs.OnUpdatedInfo) => {
      if (id === login.current && changes.status === 'complete') check()
    }
    const closed = (id: number) => {
      if (id === login.current) {
        login.current = undefined
        if (sourceTab.current === undefined) return
        sourceTab.current = undefined
        check()
      }
    }
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.accessCheckedAt && changes.accessCheckedAt.newValue === undefined)
        setStatus(navigator.onLine ? 'required' : 'offline')
    }
    chrome.storage.session.onChanged.addListener(changed)
    window.addEventListener('online', check)
    chrome.tabs.onUpdated.addListener(updated)
    chrome.tabs.onRemoved.addListener(closed)
    // The service worker shares simultaneous probes. A completed login must
    // check the new cookie even if an earlier handshake is still pending.
    async function verify() {
      await probing.current
      if (!active) return
      try {
        const type = reconnecting || attempt > 0 ? 'access' : 'welcome-access'
        const ok: unknown = await chrome.runtime.sendMessage({ to: 'sw', type })
        if (
          active &&
          ok === true &&
          login.current !== undefined &&
          sourceTab.current !== undefined
        ) {
          const from = sourceTab.current
          sourceTab.current = undefined
          await returnToSource(login.current, from).catch(() => {})
        }
        if (active) setStatus(ok === true ? 'ready' : navigator.onLine ? 'required' : 'offline')
      } catch {
        if (active) setStatus('offline')
      }
    }
    probing.current = verify()
    return () => {
      active = false
      chrome.storage.session.onChanged.removeListener(changed)
      window.removeEventListener('online', check)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onRemoved.removeListener(closed)
    }
  }, [attempt, reconnecting])

  if (status === 'ready') return children
  if (status === 'checking') return reconnecting ? null : <Progress />

  async function signIn() {
    const url = SAMECOUCH_RELAY.replace(/^wss:/, 'https:') + '/v1/sign-in'
    try {
      if (login.current !== undefined) {
        const existing = await chrome.tabs
          .update(login.current, { active: true })
          .catch(() => undefined)
        if (existing) return
      }
      const [source] = await chrome.tabs.query({ active: true, currentWindow: true })
      const tab = await chrome.tabs.create({ url })
      sourceTab.current = source?.id
      login.current = tab.id
      // Opening the tab alone cannot have changed the cookie. A very fast
      // navigation can already be finished when tabs.create resolves.
      if (tab.status === 'complete') retry((n) => n + 1)
    } catch {
      setStatus('offline')
    }
  }
  const required = status === 'required'
  return (
    <section aria-label="Access" className={reconnecting ? 'notice' : 'py-5'}>
      <p role="status">{required ? 'Sign in with an approved email.' : 'Can’t reach SameCouch.'}</p>
      <div className="flex items-center gap-3 mt-3">
        {required && (
          <button
            type="button"
            className="button primary"
            data-testid="sign-in"
            onClick={() => void signIn()}
          >
            Sign in
          </button>
        )}
        <button
          type="button"
          className="quiet"
          data-testid="check-access"
          onClick={() => retry((n) => n + 1)}
        >
          Check again
        </button>
      </div>
      {!reconnecting && <ExtensionInfo />}
    </section>
  )
}
