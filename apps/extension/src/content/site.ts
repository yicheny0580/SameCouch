// The page sees only local controls or a timestamp for this element.
export const SEEK_EVENT = 'samecouch:seek'
export const PLAYBACK_EVENT = 'samecouch:playback'
export const RELEASE_EVENT = 'samecouch:release'

export function playerSite(host: string): 'youtube' | 'bilibili' | 'generic' {
  if (/(^|\.)youtube(-nocookie)?\.com$/i.test(host)) return 'youtube'
  if (/(^|\.)bilibili\.com$/i.test(host)) return 'bilibili'
  return 'generic'
}

function visible(element: Element) {
  if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
  const r = element.getBoundingClientRect()
  return (
    r.width > 0 &&
    r.height > 0 &&
    r.right > 0 &&
    r.bottom > 0 &&
    r.top < innerHeight &&
    r.left < innerWidth
  )
}

/** Inspect only the visibility of known controls, never the contents of
 * a sign-in dialog or site error. The reason stays in the local panel. */
export function siteBlock(video: HTMLVideoElement): string | undefined {
  const site = playerSite(location.hostname)
  if (site === 'bilibili' && video.paused) {
    for (const dialog of document.getElementsByClassName('bili-mini-content-wp')) {
      if (visible(dialog)) return 'Check the sign-in prompt on Bilibili.'
    }
  }
  if (site === 'youtube' && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    const player = video.closest('.html5-video-player')
    const error = player?.querySelector('.ytp-error-content-wrap,.ytp-error-content')
    if (error && visible(error))
      return 'YouTube could not load the video. Check the player or choose another copy.'
  }
}

export function siteAd(video: HTMLVideoElement): boolean {
  const site = playerSite(location.hostname)
  if (site === 'youtube') {
    return !!video.closest('.html5-video-player.ad-showing,.html5-video-player.ad-interrupting')
  }
  if (site === 'bilibili') {
    const player = video.closest('.bpx-player-container, .bilibili-player')
    const ad = player?.querySelector<HTMLElement>('.bpx-player-ad-wrap,.bilibili-player-video-ad')
    return !!ad && ad.getClientRects().length > 0 && getComputedStyle(ad).visibility !== 'hidden'
  }
  return false
}

export function seek(video: HTMLVideoElement, value: number): void {
  if (playerSite(location.hostname) !== 'generic') {
    const request = new CustomEvent(SEEK_EVENT, {
      bubbles: true,
      composed: true,
      cancelable: true,
      detail: value,
    })
    if (!video.dispatchEvent(request)) return
  }
  video.currentTime = value
}

function playerAction(video: HTMLVideoElement, detail: 'play' | 'pause') {
  if (playerSite(location.hostname) !== 'bilibili') return false
  const request = new CustomEvent(PLAYBACK_EVENT, {
    detail,
    bubbles: true,
    composed: true,
    cancelable: true,
  })
  return !video.dispatchEvent(request)
}

/** Some site players immediately undo direct element writes. Give an owning
 * player the first chance. A policy denial must still reach Autoplay. */
export function playLocal(video: HTMLVideoElement): Promise<void> {
  if (playerAction(video, 'play') && !video.paused) return Promise.resolve()
  return video.play()
}

export function pauseLocal(video: HTMLVideoElement) {
  if (!playerAction(video, 'pause') || !video.paused) video.pause()
}

/** Overlays are evidence only when the selected movie unexpectedly pauses. */
export function shortOverlay(video: HTMLVideoElement): boolean {
  const root = video.getRootNode()
  if (!(root instanceof Document || root instanceof ShadowRoot)) return false
  const main = video.getBoundingClientRect()
  if (!main.width || !main.height) return false
  for (const other of root.querySelectorAll('video,iframe')) {
    if (other === video) continue
    if (other instanceof HTMLVideoElement) {
      if (other.paused || other.duration > 120) continue
    } else if (
      !other.matches('iframe[id*="google_ads"],iframe[src*="doubleclick"],.ima-ad-container iframe')
    )
      continue
    const r = other.getBoundingClientRect()
    const width = Math.max(0, Math.min(r.right, main.right) - Math.max(r.left, main.left))
    const height = Math.max(0, Math.min(r.bottom, main.bottom) - Math.max(r.top, main.top))
    if (width * height >= main.width * main.height * 0.5) return true
  }
  return false
}
