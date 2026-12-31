import { memo, type ReactNode } from 'react'
import type { Intent, SessionView } from '../shared'

declare const SAMECOUCH_JOIN: string

export type Run = (intent: Intent) => void
export type Controls = { session: SessionView; run: Run }
export function Brand() {
  return (
    <div className="brand flex items-center gap-2">
      <img src="/couch.svg" alt="" width="22" height="22" />
      SameCouch
    </div>
  )
}

export const ExtensionVersion = memo(function ExtensionVersion() {
  return (
    <small className="hint shrink-0" title="SameCouch version">
      v{chrome.runtime.getManifest().version}
    </small>
  )
})

export function ExtensionInfo() {
  return (
    <div className="mt-3 flex items-center justify-between gap-2">
      <a
        className="link"
        href={SAMECOUCH_JOIN + '/privacy.html'}
        target="_blank"
        rel="noopener noreferrer"
      >
        Privacy
      </a>
      <ExtensionVersion />
    </div>
  )
}

export function Switch({
  on,
  onChange,
  children,
  testId,
  disabled = false,
  hint,
}: {
  on: boolean
  onChange: () => void
  children: ReactNode
  testId: string
  disabled?: boolean
  hint?: string
}) {
  return (
    <button
      className="switch-row flex w-full items-center justify-between gap-3"
      data-testid={testId}
      title={hint}
      aria-description={hint}
      role="switch"
      aria-checked={on}
      onClick={onChange}
      disabled={disabled}
    >
      <span>{children}</span>
      <span aria-hidden="true" className="switch-track">
        <span />
      </span>
    </button>
  )
}
