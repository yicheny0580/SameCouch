import { useEffect, useRef, useState, type ReactNode } from 'react'

declare const SAMECOUCH_RELAY: string
declare const SAMECOUCH_LOCAL: boolean
declare const SAMECOUCH_JOIN: string

type Status = 'checking' | 'ready' | 'required' | 'offline'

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
  const [login, setLogin] = useState<number>()
  const sourceTab = useRef<number | undefined>(undefined)
  const probing = useRef<Promise<void> | undefined>(undefined)
  const [attempt, retry] = useState(0)

  useEffect(() => {
    if (SAMECOUCH_LOCAL) return
    let active = true
    const check = () => retry((n) => n + 1)
    const updated = (id: number, changes: chrome.tabs.OnUpdatedInfo) => {
      if (id === login && changes.status === 'complete') check()
    }
    const closed = (id: number) => {
      if (id === login) {
        sourceTab.current = undefined
        setLogin(undefined)
        check()
      }
    }
    window.addEventListener('online', check)
    chrome.tabs.onUpdated.addListener(updated)
    chrome.tabs.onRemoved.addListener(closed)
    // The service worker shares simultaneous probes. A completed login must
    // check the new cookie even if an earlier handshake is still pending.
    async function verify() {
      await probing.current
      if (!active) return
      try {
        const ok: unknown = await chrome.runtime.sendMessage({ to: 'sw', type: 'access' })
        if (active && ok === true && login !== undefined && sourceTab.current !== undefined) {
          const from = sourceTab.current
          sourceTab.current = undefined
          await returnToSource(login, from).catch(() => {})
        }
        if (active) setStatus(ok === true ? 'ready' : navigator.onLine ? 'required' : 'offline')
      } catch {
        if (active) setStatus('offline')
      }
    }
    probing.current = verify()
    return () => {
      active = false
      window.removeEventListener('online', check)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onRemoved.removeListener(closed)
    }
  }, [attempt, login])

  if (status === 'ready') return children
  if (status === 'checking')
    return reconnecting ? null : (
      <p className="hint" role="status">
        Checking access…
      </p>
    )

  async function signIn() {
    const url = SAMECOUCH_RELAY.replace(/^wss:/, 'https:') + '/v1/sign-in'
    try {
      if (login !== undefined) {
        const existing = await chrome.tabs.update(login, { active: true }).catch(() => undefined)
        if (existing) return
      }
      const [source] = await chrome.tabs.query({ active: true, currentWindow: true })
      const tab = await chrome.tabs.create({ url })
      sourceTab.current = source?.id
      setLogin(tab.id)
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
      {!reconnecting && (
        <p className="hint mt-3">
          <a
            className="link"
            href={SAMECOUCH_JOIN + '/privacy.html'}
            target="_blank"
            rel="noopener noreferrer"
          >
            Privacy
          </a>
        </p>
      )}
    </section>
  )
}
