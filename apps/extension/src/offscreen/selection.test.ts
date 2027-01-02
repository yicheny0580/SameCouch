import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keyFor, type FrameAddress } from '../shared'
import type { Candidate } from '../types'
import { Selection, type SelectionEffects } from './selection'

const episode = 'https://watch.example/series/ocean/episode/4'
const nextEpisode = 'https://watch.example/series/ocean/episode/5'
const top: FrameAddress = { tabId: 31, frameId: 0, documentId: 'first-page' }
const iframe: FrameAddress = { tabId: 31, frameId: 12, documentId: 'embedded-player' }
const duplicate: FrameAddress = { tabId: 52, frameId: 0, documentId: 'duplicate-page' }
const movie: Candidate = {
  videoId: 'film',
  mediaId: 'web:https://player.example/line1',
  score: 64,
  duration: 204,
  time: 42,
  paused: false,
  rate: 1,
}

function setup() {
  const effects = {
    inject: vi.fn<SelectionEffects['inject']>(),
    driver: vi.fn<SelectionEffects['driver']>(),
    changed: vi.fn<SelectionEffects['changed']>(),
    attached: vi.fn<SelectionEffects['attached']>(),
    share: vi.fn<SelectionEffects['share']>(),
    lost: vi.fn<SelectionEffects['lost']>(),
    next: vi.fn<SelectionEffects['next']>(),
    withdraw: vi.fn<NonNullable<SelectionEffects['withdraw']>>(),
    notice: vi.fn<SelectionEffects['notice']>(),
  } satisfies SelectionEffects
  const selection = new Selection(effects)
  function report(source: FrameAddress, videos: Candidate[], page = episode) {
    selection.found(source, { tabId: source.tabId, page, title: 'Ocean' }, videos)
  }
  function selected() {
    if (!selection.current) throw new Error('Expected an active video')
    return selection.current
  }
  function attach() {
    selection.scan(top.tabId, 'attach')
    report(top, [movie])
    vi.advanceTimersByTime(250)
    return selected()
  }
  return { selection, effects, report, selected, attach }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-27T01:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('player discovery and consent', () => {
  it.each(['share', 'attach'] as const)(
    'keeps one %s request through a document change during discovery',
    (mode) => {
      const { selection, report, effects } = setup()
      const fresh = { ...top, documentId: 'new-locale' }
      selection.scan(top.tabId, mode)
      report(top, [movie])
      vi.advanceTimersByTime(40)
      selection.page(top.tabId, 'visible', episode + '?lang=en')
      expect(effects.driver).toHaveBeenLastCalledWith(top, { to: 'driver', type: 'observe' })
      expect(effects.inject).toHaveBeenCalledTimes(1)
      selection.unreachable(top.tabId, top.documentId)
      expect(effects.inject).toHaveBeenCalledTimes(2)
      report(top, [movie])
      vi.advanceTimersByTime(250)
      expect(effects.share).not.toHaveBeenCalled()
      expect(effects.attached).not.toHaveBeenCalled()
      report(fresh, [{ ...movie, time: 12 }])
      selection.unreachable(top.tabId, top.documentId)
      vi.advanceTimersByTime(250)
      report(fresh, [{ ...movie, time: 12.25 }])
      expect(effects.inject).toHaveBeenCalledTimes(2)
      if (mode === 'share') {
        expect(effects.share).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ ...fresh, time: 12.25 }),
        )
        selection.page(top.tabId, 'visible', episode)
        selection.unreachable(top.tabId, fresh.documentId)
        expect(effects.inject).toHaveBeenCalledTimes(2)
      } else {
        expect(selection.current).toMatchObject(fresh)
        expect(effects.attached).toHaveBeenCalledTimes(1)
      }
    },
  )

  it('discards an outstanding clock read on reload without extending the minute to search', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'share')
    vi.advanceTimersByTime(59_000)
    report(top, [movie])
    vi.advanceTimersByTime(210)
    expect(selection.sharing).toBe(true)
    selection.page(top.tabId, 'reloading')
    report(top, [movie])
    expect(selection.sharing).toBe(false)
    expect(effects.share).not.toHaveBeenCalled()
    selection.page(top.tabId, 'visible', episode + '?lang=en')
    expect(effects.inject).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(800)
    expect(selection.scanTab).toBeUndefined()
  })

  it.each(['closed', 'discarded', 'different page', 'cancel'] as const)(
    'forgets an unfinished share after %s even if an earlier page reappears',
    (reason) => {
      const { selection, report, effects } = setup()
      selection.scan(top.tabId, 'share')
      report(top, [movie])
      selection.page(top.tabId, 'reloading')
      if (reason === 'different page') selection.page(top.tabId, 'visible', nextEpisode)
      else if (reason === 'cancel') selection.cancelScan()
      else selection.page(top.tabId, reason)
      selection.page(top.tabId, 'visible', episode)
      selection.unreachable(top.tabId, top.documentId)
      report({ ...top, documentId: 'other' }, [movie])
      vi.advanceTimersByTime(500)
      expect(effects.inject).toHaveBeenCalledTimes(1)
      expect(selection.scanTab).toBeUndefined()
      expect(effects.share).not.toHaveBeenCalled()
      expect(effects.attached).not.toHaveBeenCalled()
    },
  )

  it('retries an interrupted first injection only on another grant or load for that page', () => {
    const { selection, effects, report } = setup()
    selection.scan(top.tabId, 'attach', 'web:' + episode)
    selection.permissions(top.tabId, [], 'Check access')
    expect(effects.notice).toHaveBeenLastCalledWith('Check access')
    vi.advanceTimersByTime(3000)
    selection.page(duplicate.tabId, 'visible', episode)
    expect(effects.inject).toHaveBeenCalledTimes(1)
    selection.page(top.tabId, 'visible', episode + '?lang=en')
    expect(effects.inject).toHaveBeenCalledTimes(2)
    report(top, [movie])
    vi.advanceTimersByTime(250)
    expect(selection.current).toMatchObject(top)
  })

  it('stops after one retry on a known page and never retries an unknown page', () => {
    const { selection, effects } = setup()
    selection.scan(top.tabId, 'share', 'web:' + episode)
    for (let i = 0; i < 3; i++) {
      selection.permissions(top.tabId, [], 'Check access')
      selection.page(top.tabId, 'visible', episode)
    }
    expect(effects.inject).toHaveBeenCalledTimes(2)
    expect(selection.scanTab).toBeUndefined()
    selection.scan(top.tabId, 'share')
    selection.permissions(top.tabId, [], 'Check access')
    selection.page(top.tabId, 'visible', episode)
    expect(effects.inject).toHaveBeenCalledTimes(3)
    expect(selection.scanTab).toBeUndefined()
  })

  it('keeps a manual choice manual when the tab changes during the final read', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'pick')
    report(top, [movie])
    selection.pick(keyFor(selection.candidates[0]!), true)
    selection.unreachable(top.tabId, top.documentId)
    report({ ...top, documentId: 'replacement' }, [movie])
    vi.advanceTimersByTime(300)
    expect(selection.picking).toBe(true)
    expect(effects.share).not.toHaveBeenCalled()
    expect(effects.attached).not.toHaveBeenCalled()
  })

  it('asks again when a page comes back with a different embedded video', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'share')
    report(top, [])
    report(iframe, [{ ...movie, mediaId: 'yt:abcdefghijk' }])
    vi.advanceTimersByTime(200)
    selection.unreachable(top.tabId, top.documentId)
    const replacement = { ...top, documentId: 'new-page' }
    report(replacement, [{ ...movie, mediaId: 'yt:lmnopqrstuv' }])
    vi.advanceTimersByTime(250)
    report(replacement, [{ ...movie, mediaId: 'yt:lmnopqrstuv' }])
    expect(selection.picking).toBe(true)
    expect(effects.share).not.toHaveBeenCalled()
    expect(effects.attached).not.toHaveBeenCalled()
  })

  it('keeps an unresolved choice even when only one video returns after a reload', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'attach')
    report(top, [movie, { ...movie, videoId: 'second' }])
    selection.page(top.tabId, 'reloading')
    selection.page(top.tabId, 'visible', episode)
    report({ ...top, documentId: 'replacement' }, [movie])
    vi.advanceTimersByTime(300)
    expect(selection.picking).toBe(true)
    expect(effects.attached).not.toHaveBeenCalled()
  })

  it('does not publish a recycled video element after its episode changed during a read', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'share')
    report(top, [movie])
    vi.advanceTimersByTime(210)
    report(top, [{ ...movie, mediaId: 'yt:abcdefghijk' }])
    expect(selection.picking).toBe(true)
    expect(effects.share).not.toHaveBeenCalled()
  })

  it('reads the chosen player again after waiting for other frames on an automatic share', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'share')
    report(top, [movie])
    vi.advanceTimersByTime(200)
    expect(effects.share).not.toHaveBeenCalled()
    expect(effects.driver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(top), {
      to: 'driver',
      type: 'scan',
    })
    report(top, [{ ...movie, time: 42.2, paused: true }])
    expect(effects.share).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ time: 42.2, paused: true }),
    )
  })

  it('asks before sharing if a second player appears during the final read', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'share')
    report(top, [movie])
    vi.advanceTimersByTime(200)
    report(iframe, [{ ...movie, videoId: 'late' }])
    report(top, [{ ...movie, time: 42.2 }])
    vi.advanceTimersByTime(3000)
    expect(selection.picking).toBe(true)
    expect(effects.share).not.toHaveBeenCalled()
  })

  it('does not publish a stale snapshot when the player stops responding before the final read', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'share')
    report(top, [movie])
    vi.advanceTimersByTime(2800)
    report(top, [movie])
    vi.advanceTimersByTime(500)
    expect(selection.picking).toBe(true)
    expect(effects.share).not.toHaveBeenCalled()
  })

  it('checks the selected document when a page finishes loading at the same media ID', () => {
    const { selection, attach, effects } = setup()
    const current = attach()
    effects.inject.mockClear()
    selection.page(top.tabId, 'visible', episode + '?lang=en')
    expect(effects.driver).toHaveBeenLastCalledWith(current, { to: 'driver', type: 'observe' })
    expect(effects.inject).not.toHaveBeenCalled()
    expect(selection.current).toBe(current)
    expect(effects.lost).not.toHaveBeenCalled()
  })

  it('re-reads a playing video at selection time and refuses to share a vanished choice', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'pick')
    report(top, [movie])
    vi.advanceTimersByTime(6000)
    selection.pick(keyFor(selection.candidates[0]!), true)
    expect(effects.share).not.toHaveBeenCalled()
    expect(effects.driver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(top), {
      to: 'driver',
      type: 'scan',
    })
    report(iframe, [{ ...movie, time: 78 }])
    expect(effects.share).not.toHaveBeenCalled()
    report(top, [{ ...movie, time: 48 }])
    expect(effects.share).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ time: 48 }))
    selection.cancelScan()
    selection.scan(top.tabId, 'pick')
    report(top, [movie])
    selection.pick(keyFor(selection.candidates[0]!), true)
    report(top, [{ ...movie, videoId: 'replacement' }])
    expect(effects.share).toHaveBeenCalledTimes(1)
    expect(selection.sharing).toBe(false)
    expect(selection.picking).toBe(true)
  })

  it('asks which video to use on a page with two playing movies of different sizes', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'share')
    report(top, [
      { ...movie, usable: true },
      { ...movie, usable: true, videoId: 'side', score: 43 },
    ])
    vi.advanceTimersByTime(300)
    expect(selection.picking).toBe(true)
    expect(effects.share).not.toHaveBeenCalled()
    expect(effects.driver).not.toHaveBeenCalled()
  })

  it('opens the picker rather than guessing between two equally plausible videos', () => {
    const { selection, report, effects, selected } = setup()
    selection.scan(top.tabId, 'attach')
    report(top, [movie, { ...movie, videoId: 'second' }])
    vi.advanceTimersByTime(300)
    expect(selection.current).toBeUndefined()
    expect(selection.picking).toBe(true)
    expect(effects.driver).not.toHaveBeenCalled()
    selection.pick(keyFor(selection.candidates[1]!))
    expect(selected().videoId).toBe('second')
    report(top, [movie])
    vi.advanceTimersByTime(300)
    expect(selection.current).toBeUndefined()
    expect(selection.picking).toBe(true)
    selection.pick(keyFor(selection.candidates[0]!))
    expect(selected().videoId).toBe('film')
  })

  it('keeps picker order stable while playback changes score, and releases previews on cancel', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'pick')
    const second = { ...movie, videoId: 'second', score: 90 }
    report(top, [movie, second])
    expect(selection.candidates.map((p) => p.videoId)).toEqual(['film', 'second'])
    selection.highlight('stale')
    expect(effects.driver).not.toHaveBeenCalled()
    selection.highlight(keyFor(selection.candidates[1]!))
    expect(effects.driver).toHaveBeenLastCalledWith(expect.objectContaining(top), {
      to: 'driver',
      type: 'highlight',
      videoId: 'second',
    })
    report(top, [movie, { ...second, paused: true, score: 36 }])
    expect(selection.candidates.map((p) => p.videoId)).toEqual(['film', 'second'])
    selection.cancelScan()
    expect(effects.driver).toHaveBeenLastCalledWith(expect.objectContaining(top), {
      to: 'driver',
      type: 'highlight',
    })
  })

  it('asks before inheriting a second player that appeared after the original was chosen', () => {
    const { selection, report, attach, effects } = setup()
    attach()
    const added = { ...movie, videoId: 'added' }
    report(top, [movie, added])
    expect(selection.multiple).toBe(true)
    report(top, [added])
    vi.advanceTimersByTime(300)
    expect(selection.current).toBeUndefined()
    expect(selection.picking).toBe(true)
    expect(effects.attached).toHaveBeenCalledTimes(1)
  })

  it('keeps the attached page distinct from a different tab being inspected', () => {
    const { selection, report, attach } = setup()
    attach()
    selection.scan(duplicate.tabId, 'pick')
    report(duplicate, [movie, { ...movie, videoId: 'other' }])
    expect(selection.multiple).toBe(false)
    report(top, [movie, { ...movie, videoId: 'added' }])
    expect(selection.multiple).toBe(true)
    report(top, [movie])
    expect(selection.multiple).toBe(false)
  })

  it('considers a replacement that reported before Chrome retired the old frame', () => {
    const { selection, report, selected, effects } = setup()
    selection.scan(top.tabId, 'attach')
    report(top, [])
    report(iframe, [movie])
    vi.advanceTimersByTime(300)
    const original = selected()
    const replacement = { ...iframe, frameId: 45, documentId: 'replacement' }
    report(replacement, [{ ...movie, videoId: 'next' }])
    vi.advanceTimersByTime(300)
    expect(selected()).toBe(original)
    selection.permissions(top.tabId, [], undefined, [top.documentId, replacement.documentId])
    vi.advanceTimersByTime(300)
    expect(effects.lost).toHaveBeenCalledTimes(1)
    expect(selected()).toMatchObject({ ...replacement, videoId: 'next' })
    expect(selected().generation).toBeGreaterThan(original.generation)
  })

  it('ignores hidden previews, collects asynchronous frame scores and keeps the selected player during an overlay', () => {
    const { selection, effects, report, selected } = setup()
    selection.scan(top.tabId, 'attach')
    report(top, [{ ...movie, videoId: 'hidden', score: -100 }])
    vi.advanceTimersByTime(500)
    expect(selection.current).toBeUndefined()
    report(top, [{ ...movie, videoId: 'preview', score: 12 }])
    vi.advanceTimersByTime(120)
    report(iframe, [movie])
    vi.advanceTimersByTime(100)
    expect(selected()).toMatchObject({
      ...iframe,
      videoId: movie.videoId,
      mediaId: 'web:' + episode,
    })
    report(iframe, [movie, { ...movie, videoId: 'overlay', duration: 15, score: 80 }])
    vi.advanceTimersByTime(300)
    expect(selected().videoId).toBe(movie.videoId)
    expect(effects.attached).toHaveBeenCalledTimes(1)
    expect(effects.driver).not.toHaveBeenCalled()
  })

  it('does not promote a remaining ad after the selected movie disappears', () => {
    const { selection, effects, report, attach, selected } = setup()
    attach()
    const ad = { ...movie, videoId: 'overlay', duration: 15, score: 90 }
    report(top, [ad])
    vi.advanceTimersByTime(300)
    expect(selection.current).toBeUndefined()
    expect(effects.next).not.toHaveBeenCalled()
    report(top, [ad, { ...movie, videoId: 'restored-movie' }])
    vi.advanceTimersByTime(300)
    expect(selected().videoId).toBe('restored-movie')
  })

  it('preserves manual picker consent when the tab finishes loading during discovery', () => {
    const { selection, effects, report, attach } = setup()
    attach()
    selection.page(top.tabId, 'closed')
    selection.scan(duplicate.tabId, 'pick')
    report(duplicate, [movie])
    selection.page(duplicate.tabId, 'visible', episode)
    report(duplicate, [movie])
    vi.advanceTimersByTime(300)
    expect(selection.current).toBeUndefined()
    expect(effects.attached).toHaveBeenCalledTimes(1)
  })

  it('keeps a scan local until the viewer picks a current candidate', () => {
    const { selection, effects, report, selected } = setup()
    selection.scan(top.tabId, 'pick')
    report(top, [movie])
    const first = selection.candidates[0]!
    report(top, [{ ...movie, videoId: 'replacement' }])
    vi.advanceTimersByTime(3000)
    selection.pick(keyFor(first))
    expect(selection.current).toBeUndefined()
    expect(effects.attached).not.toHaveBeenCalled()
    expect(effects.next).not.toHaveBeenCalled()
    selection.pick(keyFor(selection.candidates[0]!))
    expect(selected().videoId).toBe('replacement')
  })

  it('leaves the old tab in service when a new player needs permission or fails to appear', () => {
    const { selection, effects, attach } = setup()
    const original = attach()
    selection.scan(duplicate.tabId, 'attach')
    selection.permissions(top.tabId, ['https://wrong.example/*'])
    expect(selection.hosts).toEqual([])
    selection.permissions(duplicate.tabId, ['https://player.example/*'], 'Enable player')
    expect(selection.hosts).toEqual(['https://player.example/*'])
    expect(effects.notice).toHaveBeenLastCalledWith('Enable player')
    selection.scan(duplicate.tabId, 'attach')
    vi.advanceTimersByTime(3000)
    expect(selection.searching).toBe(false)
    expect(selection.current).toBe(original)
    expect(effects.driver).not.toHaveBeenCalled()
    expect(effects.lost).not.toHaveBeenCalled()
  })

  it('keeps a working player until the requested destination has usable metadata', () => {
    const { selection, attach, selected, report, effects } = setup()
    const original = attach()
    selection.scan(duplicate.tabId, 'attach')
    const loading = { ...movie, duration: 0, usable: false, score: 85 }
    report(duplicate, [loading, { ...movie, videoId: 'preview', score: 8 }])
    vi.advanceTimersByTime(3000)
    expect(selected()).toBe(original)
    expect(effects.driver).not.toHaveBeenCalled()
    expect(effects.notice).toHaveBeenLastCalledWith(expect.stringContaining('still attached'))
    report(duplicate, [{ ...movie, usable: true }])
    vi.advanceTimersByTime(250)
    expect(selected().documentId).toBe(duplicate.documentId)
    expect(effects.driver).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(selection.scanTab).toBe(duplicate.tabId)
    expect(effects.notice).toHaveBeenLastCalledWith()
  })

  it('refuses an errored manual replacement and leaves the old player in control', () => {
    const { selection, attach, report, selected, effects } = setup()
    const original = attach()
    selection.scan(duplicate.tabId, 'pick')
    report(duplicate, [{ ...movie, usable: true }])
    const key = keyFor(selection.candidates[0]!)
    report(duplicate, [{ ...movie, usable: false }])
    selection.pick(key)
    report(duplicate, [{ ...movie, usable: true }])
    vi.advanceTimersByTime(300)
    expect(selection.scanTab).toBe(top.tabId)
    expect(selected()).toBe(original)
    expect(effects.driver).not.toHaveBeenCalled()
    expect(effects.attached).toHaveBeenCalledTimes(1)
  })

  it('permits a first attachment to a late preload-none player', () => {
    const { selection, report, selected } = setup()
    selection.scan(top.tabId, 'attach')
    vi.advanceTimersByTime(4000)
    report(top, [{ ...movie, duration: 0, usable: false }])
    vi.advanceTimersByTime(250)
    const original = selected()
    report(top, [{ ...movie, usable: true }])
    expect(selected()).toBe(original)
    expect(selected()).toMatchObject({ usable: true, duration: movie.duration })
  })
})

describe('bounded tab discovery', () => {
  it('ends the pending link on an access error and keeps manual retry guidance', () => {
    const { selection, effects } = setup()
    selection.waitForPage(top.tabId, 'web:' + episode, 'follow-host')
    selection.page(top.tabId, 'visible', episode)
    const host = 'https://player.example/*'
    selection.permissions(top.tabId, [host], 'Allow the player')
    expect(selection.opening).toBe(false)
    expect(selection.hosts).toEqual([host])
    vi.advanceTimersByTime(4000)
    expect(effects.notice).toHaveBeenLastCalledWith('Allow the player')
    selection.scan(duplicate.tabId, 'attach')
    vi.advanceTimersByTime(2600)
    expect(effects.notice).toHaveBeenLastCalledWith(expect.stringContaining('No player yet'))
  })

  it('asks instead of following a different embedded video on a matching page', () => {
    const { selection, report, effects } = setup()
    selection.waitForPage(top.tabId, 'web:' + episode, 'follow-host')
    selection.page(top.tabId, 'visible', episode)
    report(iframe, [{ ...movie, mediaId: 'yt:abcdefghijk' }])
    vi.advanceTimersByTime(300)
    expect(selection.picking).toBe(true)
    expect(selection.following).toBeUndefined()
    expect(selection.opening).toBe(false)
    expect(effects.attached).not.toHaveBeenCalled()
    expect(effects.share).not.toHaveBeenCalled()
  })

  it('opens only the requested page and waits for the browser grant before discovering a player', () => {
    const { selection, effects, report, selected } = setup()
    selection.waitForPage(top.tabId, 'web:' + episode)
    selection.page(top.tabId, 'reloading')
    selection.page(duplicate.tabId, 'visible', episode)
    report(top, [movie])
    vi.advanceTimersByTime(1500)
    expect(selection.needsSiteAccess).toBe(true)
    expect(effects.inject).not.toHaveBeenCalled()
    expect(selection.current).toBeUndefined()
    selection.page(top.tabId, 'visible', episode)
    expect(selection.needsSiteAccess).toBe(false)
    expect(effects.inject).toHaveBeenCalledExactlyOnceWith(top.tabId)
    report(top, [movie])
    vi.advanceTimersByTime(300)
    expect(selected().videoId).toBe('film')
  })

  it.each(['closed', 'discarded', 'redirected', 'expired'] as const)(
    'cancels a link request when the destination is %s',
    (why) => {
      const { selection, effects, report } = setup()
      selection.waitForPage(top.tabId, 'web:' + episode)
      if (why === 'expired') vi.advanceTimersByTime(61_000)
      else if (why === 'redirected') selection.page(top.tabId, 'visible', nextEpisode)
      else selection.page(top.tabId, why)
      selection.page(top.tabId, 'visible', episode)
      report(top, [movie])
      vi.advanceTimersByTime(500)
      expect(selection.scanTab).toBeUndefined()
      expect(effects.inject).not.toHaveBeenCalled()
      expect(effects.attached).not.toHaveBeenCalled()
    },
  )

  it('restores the active tab on picker cancellation and ignores all late destination events', () => {
    const { selection, attach, report, effects, selected } = setup()
    const original = attach()
    selection.scan(duplicate.tabId, 'pick')
    report(duplicate, [movie])
    const stale = keyFor(selection.candidates[0]!)
    selection.cancelScan()
    selection.permissions(duplicate.tabId, ['https://old.example/*'])
    selection.page(duplicate.tabId, 'scan')
    report(duplicate, [movie])
    selection.pick(stale)
    expect(selection.scanTab).toBe(top.tabId)
    expect(selection.candidates).toEqual([])
    expect(selection.hosts).toEqual([])
    expect(effects.inject).toHaveBeenLastCalledWith(top.tabId)
    expect(effects.driver).not.toHaveBeenCalled()
    expect(selected()).toBe(original)
    report(top, [{ ...movie, videoId: 'new-element' }])
    vi.advanceTimersByTime(250)
    expect(selected().videoId).toBe('new-element')
  })

  it('restores automatic frame replacement after cancelling on the same tab', () => {
    const { selection, report, selected, effects } = setup()
    selection.scan(top.tabId, 'attach')
    report(iframe, [movie])
    vi.advanceTimersByTime(250)
    const original = selected()
    selection.scan(top.tabId, 'pick')
    report(iframe, [movie, { ...movie, videoId: 'other' }])
    selection.cancelScan()
    selection.cancelScan()
    expect(selected()).toBe(original)
    expect(effects.driver).not.toHaveBeenCalled()
    const replacement = { ...iframe, frameId: 25, documentId: 'replacement' }
    report(replacement, [{ ...movie, videoId: 'new-line' }])
    selection.permissions(top.tabId, [], undefined, [top.documentId, replacement.documentId])
    vi.advanceTimersByTime(250)
    expect(selected().videoId).toBe('new-line')
  })

  it('expires a search even when repeated frame reports keep arriving', () => {
    const { selection, report, effects } = setup()
    selection.scan(top.tabId, 'attach')
    for (let i = 0; i < 6; i++) {
      report(top, [{ ...movie, score: -100 }])
      vi.advanceTimersByTime(10_000)
    }
    expect(selection.scanTab).toBeUndefined()
    expect(selection.candidates).toEqual([])
    expect(selection.searching).toBe(false)
    report(top, [movie])
    vi.advanceTimersByTime(300)
    expect(effects.attached).not.toHaveBeenCalled()
    selection.scan(top.tabId, 'attach')
    report(top, [movie])
    vi.advanceTimersByTime(300)
    expect(effects.attached).toHaveBeenCalledTimes(1)
  })

  it('expires an abandoned picker and returns discovery to the original tab', () => {
    const { selection, attach, report, selected, effects } = setup()
    const original = attach()
    selection.scan(duplicate.tabId, 'pick')
    report(duplicate, [movie])
    vi.advanceTimersByTime(60_000)
    expect(selection.scanTab).toBe(top.tabId)
    expect(selected()).toBe(original)
    expect(effects.inject).toHaveBeenLastCalledWith(top.tabId)
    expect(effects.driver).not.toHaveBeenCalled()
  })

  it('cancels an automatic transfer still comparing candidates when the scan expires', () => {
    const { selection, attach, report, selected, effects } = setup()
    const original = attach()
    selection.scan(duplicate.tabId, 'attach')
    vi.advanceTimersByTime(59_900)
    report(duplicate, [movie])
    vi.advanceTimersByTime(300)
    expect(selected()).toBe(original)
    expect(selection.scanTab).toBe(top.tabId)
    expect(effects.driver).not.toHaveBeenCalled()
  })

  it.each(['closed', 'discarded', 'reloading', 'visible'] as const)(
    'resumes discovery on the selected tab after the destination is %s',
    (event) => {
      const { selection, attach, report, selected, effects } = setup()
      const original = attach()
      selection.scan(duplicate.tabId, 'pick')
      report(duplicate, [movie])
      selection.page(duplicate.tabId, event, 'https://watch.example/trailer')
      expect(selected()).toBe(original)
      expect(selection.scanTab).toBe(top.tabId)
      expect(effects.inject).toHaveBeenLastCalledWith(top.tabId)
    },
  )

  it('releases an empty tab after its last bound player disappears', () => {
    const { selection, attach, report, effects } = setup()
    const original = attach()
    report(top, [])
    vi.advanceTimersByTime(60_000)
    expect(selection.scanTab).toBeUndefined()
    expect(selection.previous).toBe(original)
    report(top, [movie])
    vi.advanceTimersByTime(300)
    expect(effects.attached).toHaveBeenCalledTimes(1)
  })
})

describe('one selected player', () => {
  it('requires an explicit transfer to a duplicate and retires the old control before attaching the new one', () => {
    const { selection, effects, report, selected, attach } = setup()
    const original = attach()
    effects.attached.mockClear()
    selection.page(duplicate.tabId, 'visible', episode)
    report(duplicate, [movie])
    vi.advanceTimersByTime(300)
    expect(selected()).toBe(original)
    expect(effects.inject).toHaveBeenCalledTimes(1)

    selection.scan(duplicate.tabId, 'attach')
    report(duplicate, [movie])
    expect(selected()).toBe(original)
    vi.advanceTimersByTime(250)
    const replacement = selected()
    expect(replacement.tabId).toBe(duplicate.tabId)
    expect(replacement.generation).toBeGreaterThan(original.generation)
    expect(effects.driver).toHaveBeenCalledExactlyOnceWith(original, {
      to: 'driver',
      type: 'unbind',
      pause: true,
      videoId: original.videoId,
      generation: original.generation,
    })
    expect(effects.driver).toHaveBeenCalledBefore(effects.attached)
    expect(effects.attached).toHaveBeenCalledExactlyOnceWith(replacement, false)
    selection.page(top.tabId, 'closed')
    report(top, [])
    expect(selection.matches(top, original.videoId, original.generation)).toBe(false)
    expect(selection.current).toBe(replacement)
    expect(effects.lost).not.toHaveBeenCalled()
  })

  it('rejects stale reports by tab, document, frame, element and selection number independently', () => {
    const { selection, attach, report, selected, effects } = setup()
    const old = attach()
    report(top, [{ ...movie, videoId: 'new-cut', duration: 219 }])
    expect(selection.current).toBeUndefined()
    expect(selection.matches(top, old.videoId, old.generation)).toBe(false)
    vi.advanceTimersByTime(250)
    const current = selected()
    expect(effects.attached).toHaveBeenLastCalledWith(current, true)
    expect(selection.matches(top, current.videoId, current.generation)).toBe(true)
    for (const invalid of [{ tabId: 99 }, { documentId: 'other' }, { frameId: 1 }]) {
      expect(selection.matches({ ...top, ...invalid }, current.videoId, current.generation)).toBe(
        false,
      )
    }
    expect(selection.matches(top, old.videoId, current.generation)).toBe(false)
    expect(selection.matches(top, current.videoId, old.generation)).toBe(false)
  })

  it('asks for a choice on ambiguous refresh and accepts only the selected replacement document', () => {
    const { selection, report, attach, effects, selected } = setup()
    const old = attach()
    selection.page(top.tabId, 'reloading')
    report(top, [movie])
    expect(selection.current).toBeUndefined()
    selection.page(top.tabId, 'visible', episode + '?line=2')
    const restored = { ...top, documentId: 'after-refresh' }
    report(restored, [movie, { ...movie, videoId: 'other', score: 63 }])
    vi.advanceTimersByTime(250)
    expect(selection.current).toBeUndefined()
    expect(effects.notice).toHaveBeenLastCalledWith(expect.stringContaining('Several videos'))
    selection.pick(keyFor(selection.candidates[0]!))
    expect(selected().documentId).toBe(restored.documentId)
    expect(selection.matches(top, old.videoId, old.generation)).toBe(false)
  })
})

describe('recovery and episode transitions', () => {
  it('recognizes a localized Bilibili route changing from an implicit first part to the next numbered part', () => {
    const { selection, report, selected, effects } = setup()
    const first = 'https://www.bilibili.com/en/video/BV1VY411d7mc/'
    const second = first + '?p=2'
    selection.scan(top.tabId, 'attach')
    report(top, [{ ...movie, mediaId: 'bili:BV1VY411d7mc:1' }], first)
    vi.advanceTimersByTime(250)
    expect(selected().page).toBe('https://www.bilibili.com/video/BV1VY411d7mc?p=1')
    selection.page(top.tabId, 'visible', second)
    selection.page(top.tabId, 'visible', second)
    report(
      top,
      [{ ...movie, videoId: 'new-part', mediaId: 'bili:BV1VY411d7mc:2', time: 0 }],
      second,
    )
    vi.advanceTimersByTime(250)
    expect(selection.pending?.mediaId).toBe('bili:BV1VY411d7mc:2')
    expect(effects.next).toHaveBeenCalledExactlyOnceWith(selection.pending, true)
  })

  it('offers a recognized successor once without switching or sharing it as the current episode', () => {
    const { selection, effects, attach, report } = setup()
    const previous = attach()
    selection.page(top.tabId, 'visible', nextEpisode)
    const replacement = { ...movie, videoId: 'autoplay', time: 0 }
    report(top, [replacement], nextEpisode)
    vi.advanceTimersByTime(250)
    report(top, [replacement], nextEpisode)
    vi.advanceTimersByTime(250)
    expect(selection.current).toBeUndefined()
    expect(selection.previous).toBe(previous)
    expect(selection.pending).toMatchObject({ mediaId: 'web:' + nextEpisode })
    expect(effects.next).toHaveBeenCalledExactlyOnceWith(selection.pending, true)
    expect(effects.attached).toHaveBeenCalledTimes(1)
  })

  it('recovers a recently closed tab only for the same episode, keeping the existing cut', () => {
    const { selection, report, attach, effects, selected } = setup()
    const previous = attach()
    selection.page(top.tabId, 'closed')
    effects.inject.mockClear()
    selection.page(duplicate.tabId, 'visible', 'https://watch.example/trailer')
    expect(effects.inject).not.toHaveBeenCalled()
    vi.advanceTimersByTime(5 * 60_000)
    selection.page(duplicate.tabId, 'visible', episode)
    expect(effects.inject).toHaveBeenCalledExactlyOnceWith(duplicate.tabId)
    report(duplicate, [{ ...movie, videoId: 'reopened', time: 0 }], episode + '?line=3')
    vi.advanceTimersByTime(250)
    expect(selected()).toMatchObject({ ...duplicate, videoId: 'reopened' })
    expect(selected().generation).toBeGreaterThan(previous.generation)
    expect(effects.attached).toHaveBeenLastCalledWith(selected(), false)
  })

  it('cancels an in-flight recovery on leave and expires a restored selection', () => {
    const { selection, report, attach, effects } = setup()
    const previous = attach()
    selection.page(top.tabId, 'discarded')
    effects.inject.mockClear()
    selection.page(duplicate.tabId, 'visible', episode)
    report(duplicate, [movie])
    selection.detach()
    vi.advanceTimersByTime(300)
    expect(selection.current).toBeUndefined()
    expect(selection.previous).toBeUndefined()
    selection.page(duplicate.tabId, 'visible', episode)
    expect(effects.inject).toHaveBeenCalledTimes(1)
    selection.restore(previous)
    vi.advanceTimersByTime(10 * 60_000 + 1)
    selection.page(duplicate.tabId, 'visible', episode)
    expect(effects.inject).toHaveBeenCalledTimes(1)
  })
})

describe('asynchronous navigation boundaries', () => {
  it('rejects an old document during a fresh scan, even if it arrives first or has a higher score', () => {
    const { selection, attach, report, effects, selected } = setup()
    attach()
    selection.page(top.tabId, 'reloading')
    selection.page(top.tabId, 'visible', episode)
    report(top, [{ ...movie, score: 99 }])
    vi.advanceTimersByTime(300)
    expect(selection.current).toBeUndefined()
    const fresh = { ...top, documentId: 'new-doc' }
    report(fresh, [movie])
    selection.permissions(top.tabId, [], undefined, [fresh.documentId])
    report(top, [{ ...movie, score: 99 }])
    vi.advanceTimersByTime(300)
    expect(selected().documentId).toBe(fresh.documentId)
    expect(effects.attached).toHaveBeenCalledTimes(2)
  })

  it('allows a document restored from browser history after Chrome confirms it is live again', () => {
    const { selection, attach, report, effects, selected } = setup()
    const before = attach()
    selection.page(top.tabId, 'reloading')
    selection.page(top.tabId, 'visible', episode)
    report(top, [movie])
    expect(selection.candidates).toEqual([])
    selection.permissions(top.tabId, [], undefined, [top.documentId])
    expect(effects.driver).toHaveBeenLastCalledWith(top, { to: 'driver', type: 'scan' })
    report(top, [movie])
    vi.advanceTimersByTime(300)
    expect(selected().generation).toBeGreaterThan(before.generation)
  })

  it('drops the retired iframe when a replacement occupies its frame and blocks late iframe reports', () => {
    const { selection, report, selected } = setup()
    selection.scan(iframe.tabId, 'attach')
    report(iframe, [movie])
    vi.advanceTimersByTime(300)
    const old = selected()
    const fresh = { ...iframe, documentId: 'new-frame' }
    report(fresh, [movie])
    report(iframe, [movie])
    vi.advanceTimersByTime(300)
    expect(selected().documentId).toBe(fresh.documentId)
    expect(selection.matches(iframe, old.videoId, old.generation)).toBe(false)
  })

  it('ignores late scans and reports on an unrelated destination in the selected tab', () => {
    const { selection, attach, report, effects } = setup()
    attach()
    effects.inject.mockClear()
    const unrelated = 'https://watch.example/recommendations'
    selection.page(top.tabId, 'visible', unrelated)
    selection.page(top.tabId, 'scan')
    report(top, [{ ...movie, videoId: 'trailer' }], unrelated)
    report(top, [movie])
    vi.advanceTimersByTime(300)
    expect(selection.pending).toBeUndefined()
    expect(selection.current).toBeUndefined()
    expect(selection.candidates).toEqual([])
    expect(effects.next).not.toHaveBeenCalled()
    expect(effects.inject).not.toHaveBeenCalled()
    expect(effects.driver).toHaveBeenCalledTimes(1)
    expect(effects.driver).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'unbind', pause: false }),
    )
  })

  it('recovers a confirmed successor opened in the finished tab without proposing it again', () => {
    const { selection, attach, report, effects, selected } = setup()
    const old = attach()
    selection.detach(true)
    selection.restore({ ...old, mediaId: 'web:' + nextEpisode, page: nextEpisode })
    selection.page(top.tabId, 'visible', nextEpisode)
    report(top, [movie])
    report({ ...top, documentId: 'new-episode' }, [movie], nextEpisode)
    vi.advanceTimersByTime(300)
    expect(selected().mediaId).toBe('web:' + nextEpisode)
    expect(effects.next).not.toHaveBeenCalled()
  })
})

describe('pending player consent', () => {
  function offered() {
    const state = setup()
    const { selection, attach, report } = state
    attach()
    selection.page(top.tabId, 'visible', nextEpisode)
    const candidate = { ...movie, videoId: 'candidate' }
    report(top, [candidate], nextEpisode)
    vi.advanceTimersByTime(300)
    const pending = selection.pending
    if (!pending) throw new Error('Expected an episode offer')
    return { ...state, pending, candidate }
  }

  it('declines once, retires the local hold, and ignores the same late candidate', () => {
    const { selection, effects, pending, candidate, report } = offered()
    selection.decline()
    selection.decline()
    report(top, [candidate], nextEpisode)
    selection.page(top.tabId, 'visible', nextEpisode)
    vi.advanceTimersByTime(300)
    expect(selection.pending).toBeUndefined()
    expect(selection.previous).toBeUndefined()
    expect(effects.withdraw).toHaveBeenCalledExactlyOnceWith(pending)
    expect(effects.driver).toHaveBeenLastCalledWith(pending, {
      to: 'driver',
      type: 'unbind',
      pause: false,
      videoId: pending.videoId,
      generation: pending.generation,
    })
    expect(effects.next).toHaveBeenCalledTimes(1)
  })

  it('withdraws a replaced candidate and withdraws the replacement if the tab closes', () => {
    const { selection, effects, pending, candidate, report } = offered()
    report(top, [{ ...candidate, videoId: 'replacement' }], nextEpisode)
    vi.advanceTimersByTime(300)
    const replacement = selection.pending
    expect(effects.withdraw).toHaveBeenCalledExactlyOnceWith(pending)
    expect(replacement?.videoId).toBe('replacement')
    selection.page(top.tabId, 'closed')
    expect(selection.pending).toBeUndefined()
    expect(effects.withdraw).toHaveBeenLastCalledWith(replacement)
  })

  it('promotes the approved candidate to a fresh generation without withdrawing the agreement', () => {
    const { selection, effects, pending, selected } = offered()
    vi.advanceTimersByTime(90_000)
    selection.cancelScan()
    expect(selection.pending).toBe(pending)
    selection.bind(pending)
    expect(selection.pending).toBeUndefined()
    expect(selected().generation).toBeGreaterThan(pending.generation)
    expect(selection.matches(top, pending.videoId, pending.generation)).toBe(false)
    expect(effects.withdraw).not.toHaveBeenCalled()
    expect(effects.attached).toHaveBeenLastCalledWith(selected(), true)
  })
})
