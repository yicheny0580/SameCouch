import { useEffect, useState, type ReactNode } from 'react'
import { requestHost, videoSite, type ActiveTab } from './api'

type Access = { onGranted?: () => void; children?: ReactNode; toolbar?: ActiveTab }

export function SiteAccess({ url, ...access }: { url: string } & Access) {
  const site = videoSite(url)
  if (!site)
    return access.onGranted ? (
      <div className="flex items-center justify-between gap-2">
        <p role="status" className="hint">
          Chrome can’t connect to this page. Choose another video.
        </p>
        {access.children}
      </div>
    ) : null
  const pattern = site.protocol + '//' + site.hostname + '/*'
  return <Grant key={pattern} hostname={site.hostname} pattern={pattern} {...access} />
}

function Grant({
  hostname,
  pattern,
  onGranted,
  children,
  toolbar,
}: { hostname: string; pattern: string } & Access) {
  const opening = !!onGranted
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
        .catch(() => {
          if (current && opening) set('offer')
        })
    }
    check()
    chrome.permissions.onAdded.addListener(check)
    chrome.permissions.onRemoved.addListener(check)
    return () => {
      current = false
      chrome.permissions.onAdded.removeListener(check)
      chrome.permissions.onRemoved.removeListener(check)
    }
  }, [pattern, opening])
  async function allow() {
    set('pending')
    const granted = await requestHost(pattern).catch(() => false)
    set(granted ? 'saved' : 'temporary')
    if (granted) onGranted?.()
  }
  const offer = state !== 'checking' && state !== 'saved'
  const action = offer && (
    <div className="site-access">
      <button
        type="button"
        data-testid="site-access"
        className={onGranted ? 'button primary w-full' : 'link'}
        title="Skip the toolbar click on future tabs on this site."
        onClick={() => void allow()}
        disabled={state === 'pending'}
      >
        {onGranted && state === 'pending'
          ? 'Choose Allow in Chrome…'
          : (onGranted ? 'Always allow on ' : 'Always allow access to ') + hostname}
      </button>
      {state === 'temporary' && (
        <p role="status" className="hint">
          {onGranted ? 'Chrome didn’t grant access.' : 'Access stays temporary.'}
        </p>
      )}
    </div>
  )
  if (!onGranted) return action
  return (
    <div className="grid gap-1">
      <div className="flex items-center justify-between gap-2">
        {offer ? (
          <strong role="status">Not synced · Site access needed</strong>
        ) : (
          <p className="hint" role="status">
            Opening video…
          </p>
        )}
        {children}
      </div>
      {action}
      {offer && (
        <p className="hint" role="status">
          {!toolbar
            ? 'For one tab, return to the video and click SameCouch in Chrome’s toolbar.'
            : toolbar.loading
              ? 'For this tab only, wait for the page to load, then click SameCouch in Chrome’s toolbar.'
              : toolbar.retryGrant
                ? 'Chrome didn’t connect this tab. Click SameCouch in the toolbar again.'
                : 'For this tab only, click SameCouch in Chrome’s toolbar.'}
        </p>
      )}
    </div>
  )
}
