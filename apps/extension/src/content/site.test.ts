// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { playLocal, pauseLocal, seek, siteAd } from './site'

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

async function player(host: string) {
  vi.stubGlobal('location', new URL('https://' + host + '/watch'))
  await import('./main')
  const container = document.createElement('div')
  const video = document.createElement('video')
  container.append(video)
  document.body.append(container)
  return { container, video }
}

it('uses the YouTube player to load an unbuffered timestamp once, with no navigation', async () => {
  const { container, video } = await player('www.youtube.com')
  container.className = 'html5-video-player'
  const seekTo = vi.fn()
  Reflect.set(container, 'seekTo', seekTo)
  seek(video, 100)
  expect(seekTo).toHaveBeenCalledExactlyOnceWith(100, true)
  expect(video.currentTime).toBe(0)
  container.classList.add('ad-showing')
  expect(siteAd(video)).toBe(true)
  container.classList.replace('ad-showing', 'ad-interrupting')
  expect(siteAd(video)).toBe(true)
})

it('only uses a Bilibili instance owning the selected element, with a native fallback', async () => {
  const { video } = await player('www.bilibili.com')
  const api = { mediaElement: () => video, seek: vi.fn() }
  vi.stubGlobal('player', api)
  seek(video, 42)
  expect(api.seek).toHaveBeenCalledExactlyOnceWith(42)
  api.mediaElement = () => document.createElement('video')
  seek(video, 84)
  expect(api.seek).toHaveBeenCalledTimes(1)
  expect(video.currentTime).toBe(84)
})

it('asks Bilibili to play and pause only its own video, and retains native autoplay recovery', async () => {
  const { video } = await player('www.bilibili.com')
  let paused = true
  Object.defineProperty(video, 'paused', { get: () => paused })
  const play = vi
    .spyOn(video, 'play')
    .mockRejectedValue(new DOMException('Click required', 'NotAllowedError'))
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => {})
  const api = {
    mediaElement: () => video,
    play: vi.fn(() => {
      paused = false
    }),
    pause: vi.fn(() => {
      paused = true
    }),
  }
  vi.stubGlobal('player', api)
  await playLocal(video)
  expect(api.play).toHaveBeenCalledOnce()
  expect(play).not.toHaveBeenCalled()
  pauseLocal(video)
  expect(api.pause).toHaveBeenCalledOnce()
  expect(pause).not.toHaveBeenCalled()
  api.play.mockImplementation(() => {})
  await expect(playLocal(video)).rejects.toMatchObject({ name: 'NotAllowedError' })
  expect(play).toHaveBeenCalledOnce()
  api.mediaElement = () => document.createElement('video')
  pauseLocal(video)
  expect(api.pause).toHaveBeenCalledOnce()
  expect(pause).toHaveBeenCalledOnce()
})

it('falls back when a site player throws', async () => {
  const { container, video } = await player('www.youtube.com')
  container.className = 'html5-video-player'
  Reflect.set(container, 'seekTo', () => {
    throw new Error('site API changed')
  })
  seek(video, 27)
  expect(video.currentTime).toBe(27)
})

it('releases the site bridge and allows a later clean injection', async () => {
  const { container, video } = await player('www.youtube.com')
  container.className = 'html5-video-player'
  const seekTo = vi.fn()
  Reflect.set(container, 'seekTo', seekTo)
  document.dispatchEvent(new Event('samecouch:release'))
  seek(video, 28)
  expect(seekTo).not.toHaveBeenCalled()
  expect(video.currentTime).toBe(28)
  vi.resetModules()
  await import('./main')
  seek(video, 30)
  expect(seekTo).toHaveBeenCalledExactlyOnceWith(30, true)
})
