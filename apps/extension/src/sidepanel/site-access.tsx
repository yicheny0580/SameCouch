import { useEffect, useState } from 'react'
import { requestHost, videoSite } from './api'

export function SiteAccess({ url }: { url: string }) {
  const site = videoSite(url)
  if (!site) return null
  const pattern = site.protocol + '//' + site.hostname + '/*'
  return <Grant key={pattern} hostname={site.hostname} pattern={pattern} />
}

function Grant({ hostname, pattern }: { hostname: string; pattern: string }) {
  const [state, set] = useState<'checking' | 'offer' | 'pending' | 'temporary' | 'saved'>(
    'checking',
  )
  useEffect(() => {
    let current = true
    function check() {
      void chrome.permissions
        .contains({ origins: [pattern] })
        .then((granted) => {
          if (current) set(granted ? 'saved' : 'offer')
        })
        .catch(() => {})
    }
    check()
    chrome.permissions.onAdded.addListener(check)
    chrome.permissions.onRemoved.addListener(check)
    return () => {
      current = false
      chrome.permissions.onAdded.removeListener(check)
      chrome.permissions.onRemoved.removeListener(check)
    }
  }, [pattern])
  async function allow() {
    set('pending')
    const granted = await requestHost(pattern).catch(() => false)
    set(granted ? 'saved' : 'temporary')
  }
  if (state === 'checking' || state === 'saved') return null
  return (
    <div className="site-access">
      <button
        type="button"
        data-testid="site-access"
        className="link"
        title="Skip the toolbar click on future tabs on this site."
        onClick={() => void allow()}
        disabled={state === 'pending'}
      >
        Always allow access to {hostname}
      </button>
      {state === 'temporary' && (
        <p role="status" className="hint">
          Access stays temporary.
        </p>
      )}
    </div>
  )
}
