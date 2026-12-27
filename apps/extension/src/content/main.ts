import { playerSite, siteAd, PLAYBACK_EVENT, RELEASE_EVENT, SEEK_EVENT } from './site'

// The MAIN world never sees credentials, roles, room state or the Chrome runtime.
// A page script can only ask its own player to play, pause or seek.
interface YouTubePlayer extends HTMLElement {
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void
}

interface BilibiliPlayer {
  mediaElement?: () => HTMLMediaElement
  seek?: (seconds: number) => void
  play?: () => void | Promise<void>
  pause?: () => void | Promise<void>
}

function pagePlayback(event: Event): void {
  if (!(event instanceof CustomEvent) || playerSite(location.hostname) !== 'bilibili') return
  const action: unknown = event.detail
  if (action !== 'play' && action !== 'pause') return
  const video = event.composedPath()[0]
  if (!(video instanceof HTMLVideoElement) || siteAd(video)) return
  try {
    const { player } = window as Window & { player?: BilibiliPlayer }
    if (!player || player.mediaElement?.() !== video || !player[action]) return
    void Promise.resolve(player[action]()).catch(() => {})
    if (video.paused === (action === 'pause')) event.preventDefault()
  } catch {
    // Unsupported player versions fall through to the native element.
  }
}

function pageSeek(event: Event): void {
  if (!(event instanceof CustomEvent) || typeof event.detail !== 'number') return
  const seconds = event.detail
  const video = event.composedPath()[0]
  if (!(video instanceof HTMLVideoElement) || seconds < 0 || !Number.isFinite(seconds)) return
  try {
    const site = playerSite(location.hostname)
    if (site === 'youtube') {
      const player = video.closest<YouTubePlayer>('.html5-video-player')
      if (!player?.seekTo || player.matches('.ad-showing,.ad-interrupting')) return
      player.seekTo(seconds, true)
    } else if (site === 'bilibili') {
      const { player } = window as Window & { player?: BilibiliPlayer }
      if (!player?.seek || player.mediaElement?.() !== video) return
      player.seek(seconds)
    } else return
    event.preventDefault()
  } catch {
    // An unavailable or changed site API falls through to HTMLMediaElement.
  }
}

const installed = Symbol.for('samecouch.main.v1')
if (playerSite(location.hostname) !== 'generic' && !Reflect.has(window, installed)) {
  Reflect.set(window, installed, true)
  document.addEventListener(SEEK_EVENT, pageSeek, true)
  document.addEventListener(PLAYBACK_EVENT, pagePlayback, true)
  document.addEventListener(
    RELEASE_EVENT,
    () => {
      document.removeEventListener(SEEK_EVENT, pageSeek, true)
      document.removeEventListener(PLAYBACK_EVENT, pagePlayback, true)
      Reflect.deleteProperty(window, installed)
    },
    { capture: true, once: true },
  )
}
