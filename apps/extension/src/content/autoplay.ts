import { autoplayRecovery } from '@samecouch/sync-core'
import { playLocal } from './site'

/**
 * Chrome may require the input gesture inside this frame. Keep the only page UI
 * here, above the selected video, and remove it when the selection expires.
 */
export class Autoplay {
  private prompt?: HTMLButtonElement
  private temporaryMute = false
  private closed = false
  private pending = false
  private denied = false
  private starts?: { at: number; time: number; attempts: number }

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly shouldPlay: () => boolean,
    private readonly expectPlay: () => void,
    private readonly ownsMedia: () => boolean = () => true,
  ) {}

  get blocked(): boolean {
    return this.denied
  }

  get busy(): boolean {
    return this.pending
  }

  get muted(): boolean {
    return this.temporaryMute
  }

  layout(): void {
    if (this.temporaryMute && !this.video.muted) {
      this.temporaryMute = false
      this.hidePrompt()
    }
    if (!this.prompt) return
    const parent = document.fullscreenElement ?? document.body
    if (!parent) return
    if (this.prompt.parentElement !== parent) parent.append(this.prompt)
    const rect = this.video.getBoundingClientRect()
    this.prompt.style.left =
      Math.max(92, Math.min(innerWidth - 92, rect.left + rect.width / 2)) + 'px'
    this.prompt.style.top =
      Math.max(25, Math.min(innerHeight - 25, rect.top + rect.height / 2)) + 'px'
  }

  private hidePrompt(): void {
    this.prompt?.remove()
    this.prompt = undefined
  }

  dismissPrompt(): void {
    this.hidePrompt()
    this.denied = false
    this.starts = undefined
  }

  private askForClick(label: string): void {
    this.hidePrompt()
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.setAttribute('data-samecouch-prompt', '')
    button.style.cssText = [
      'all:initial',
      'position:fixed',
      'z-index:2147483647',
      'transform:translate(-50%,-50%)',
      'padding:12px 20px',
      'font:600 16px system-ui',
      'background:#fff',
      'color:#172e39',
      'border:2px solid #00627c',
      'border-radius:999px',
      'cursor:pointer',
      'white-space:nowrap',
      'box-shadow:0 3px 24px #0006',
    ].join(';')
    button.addEventListener('click', (event) => {
      if (!event.isTrusted || this.closed || !this.ownsMedia()) return
      event.stopPropagation()
      this.dismissPrompt()
      if (this.temporaryMute) this.video.muted = false
      this.temporaryMute = false
      if (this.shouldPlay() && this.video.paused) void this.play()
    })
    this.prompt = button
    this.layout()
  }

  async play(): Promise<void> {
    if (this.closed || this.pending || this.denied || !this.shouldPlay()) return
    // Some players resolve play() successfully, then immediately pause again.
    // Only count retries at the same playable frame. A new position, loading
    // media or a later restart is a separate attempt.
    const now = performance.now()
    const { currentTime, readyState } = this.video
    if (readyState < HTMLMediaElement.HAVE_FUTURE_DATA) this.starts = undefined
    else if (
      !this.starts ||
      now - this.starts.at > 3000 ||
      Math.abs(this.starts.time - currentTime) > 0.15
    )
      this.starts = { at: now, time: currentTime, attempts: 1 }
    else if (++this.starts.attempts > 3) {
      this.denied = true
      this.askForClick('Click to play')
      return
    }
    this.pending = true
    try {
      this.expectPlay()
      await playLocal(this.video)
    } catch (error) {
      if (this.closed || !this.shouldPlay()) return
      const recovery = autoplayRecovery(
        error instanceof DOMException ? error.name : undefined,
        this.video.muted,
      )
      if (recovery === 'ignore') return
      if (recovery === 'retry-muted') {
        this.video.muted = true
        this.temporaryMute = true
        try {
          this.expectPlay()
          await playLocal(this.video)
          if (!this.closed && this.ownsMedia()) this.askForClick('Click to unmute')
          return
        } catch (retryError) {
          if (this.closed || !this.ownsMedia()) return
          this.video.muted = false
          this.temporaryMute = false
          if (
            !this.shouldPlay() ||
            autoplayRecovery(
              retryError instanceof DOMException ? retryError.name : undefined,
              true,
            ) === 'ignore'
          )
            return
        }
      }
      this.denied = true
      this.askForClick('Click to play')
    } finally {
      this.pending = false
    }
  }

  close(restore = true): void {
    this.closed = true
    this.hidePrompt()
    // Unmuting a playing element after leaving could start unexpected audio.
    if (restore && this.temporaryMute && this.video.paused && this.ownsMedia())
      this.video.muted = false
  }
}
