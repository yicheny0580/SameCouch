/** A pause or source change can cancel play(). Only policy denial warrants trying muted. */
export function autoplayRecovery(
  errorName: string | undefined,
  muted: boolean,
): 'ignore' | 'retry-muted' | 'prompt' {
  if (errorName === 'AbortError') return 'ignore'
  if (errorName === 'NotAllowedError' && !muted) return 'retry-muted'
  return 'prompt'
}
