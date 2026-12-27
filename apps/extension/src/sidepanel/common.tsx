import type { ReactNode } from 'react'
import type { Intent, SessionView } from '../shared'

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
