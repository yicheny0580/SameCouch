import { useEffect, useState, type ReactNode } from 'react'

declare const SAMECOUCH_RELAY: string
declare const SAMECOUCH_LOCAL: boolean
declare const SAMECOUCH_JOIN: string

type Status = 'checking' | 'ready' | 'required' | 'offline'

export function Access({
  children,
  reconnecting,
}: {
  children?: ReactNode
  reconnecting?: boolean
}) {
  const [status, setStatus] = useState<Status>(SAMECOUCH_LOCAL ? 'ready' : 'checking')
  const [loginTab, setLoginTab] = useState<number>()
  const [attempt, retry] = useState(0)

  useEffect(() => {
    if (SAMECOUCH_LOCAL) return
    let active = true
    const check = () => retry((n) => n + 1)
    const updated = (id: number, changes: chrome.tabs.OnUpdatedInfo) => {
      if (id === loginTab && changes.status === 'complete') check()
    }
    const closed = (id: number) => {
      if (id === loginTab) {
        setLoginTab(undefined)
        check()
      }
    }
    window.addEventListener('online', check)
    chrome.tabs.onUpdated.addListener(updated)
    chrome.tabs.onRemoved.addListener(closed)
    void chrome.runtime
      .sendMessage({ to: 'sw', type: 'access' })
      .then((ok) => {
        if (active) setStatus(ok === true ? 'ready' : navigator.onLine ? 'required' : 'offline')
      })
      .catch(() => {
        if (active) setStatus('offline')
      })
    return () => {
      active = false
      window.removeEventListener('online', check)
      chrome.tabs.onUpdated.removeListener(updated)
      chrome.tabs.onRemoved.removeListener(closed)
    }
  }, [attempt, loginTab])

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
      if (loginTab !== undefined) {
        const existing = await chrome.tabs.update(loginTab, { active: true }).catch(() => undefined)
        if (existing) return
      }
      const tab = await chrome.tabs.create({ url })
      setLoginTab(tab.id)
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
