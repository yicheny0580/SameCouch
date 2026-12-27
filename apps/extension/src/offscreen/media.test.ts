import { describe, expect, it } from 'vitest'
import type { FrameAddress, TabInfo } from '../shared'
import type { Candidate } from '../types'
import { describe as describeMedia, playerFor, shareLink, successor } from './media'

const source: FrameAddress = { tabId: 8, frameId: 9, documentId: 'frame-doc' }
const tab: TabInfo = {
  tabId: 8,
  page: 'https://watch.example/play/ocean?line=2&episode=4&signature=private&expires=1999999999#member',
  title: 'Ocean · Episode 4',
}
const video: Candidate = {
  videoId: 'private-local-id',
  mediaId: 'web:https://cdn.example/movie.m3u8?token=private',
  score: 65,
  duration: 204,
  time: 42,
  paused: false,
  rate: 1.25,
  title: 'Local frame title',
}

describe('local selection and the description shared with peers', () => {
  it('keeps a generic iframe tied to the outer episode and drops signed queries and frame metadata', () => {
    const local = playerFor(source, tab, video)
    if (!local) throw new Error('Expected a playable episode')
    const page = 'https://watch.example/play/ocean?episode=4'
    expect(local).toMatchObject({
      ...source,
      page,
      mediaId: 'web:' + page,
      time: 42,
      videoId: video.videoId,
    })
    expect(describeMedia(local)).toEqual({
      mediaId: 'web:' + page,
      mediaUrl: page,
      title: tab.title,
      duration: 204,
    })
  })

  it.each([
    ['yt:abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghijk'],
    ['bili:BV1234567890:3', 'https://www.bilibili.com/video/BV1234567890?p=3'],
  ])(
    'keeps the permitted parent page local when the selected frame has a canonical ID %s',
    (mediaId, mediaUrl) => {
      const local = playerFor(source, tab, { ...video, mediaId })
      if (!local) throw new Error('Expected a recognized player')
      expect(local.page).toBe('https://watch.example/play/ocean?episode=4')
      expect(describeMedia(local)).toEqual({ mediaId, mediaUrl, title: tab.title, duration: 204 })
    },
  )

  it('keeps missing duration and startup timestamps finite and bounds labels', () => {
    const local = playerFor(
      source,
      { ...tab, title: 'x'.repeat(500) },
      { ...video, duration: Infinity, time: Number.NaN },
    )
    expect(local).toMatchObject({ duration: 0, time: 0, label: 'x'.repeat(160) })
  })

  it.each([
    'web:https://viewer:password@watch.example/watch',
    'web:https://watch.example/watch?token=private',
    'web:https://watch.example/watch#secret',
    'web:https://cdn.example/film.M3U8',
    'web:https://cdn.example/segment.M4S',
    'web:https://cdn.example/movie.mp4',
    'web:file:///private/movie',
    'web:javascript:alert(1)',
    'yt:malformed',
    'bili:BVnot-a-valid-id:1',
  ])('does not convert an unsafe or noncanonical ID into a shared link (%s)', (key) => {
    expect(shareLink(key)).toBe('')
  })

  it('rejects direct stream tabs even when the page has a recognizable episode selector', () => {
    expect(
      playerFor(
        source,
        { ...tab, page: 'https://cdn.example/stream.mpd?episode=4&sig=private' },
        video,
      ),
    ).toBeNull()
  })
})

describe('following a recognized sequence', () => {
  it.each([
    ['bili:BV1234567890:4', 'bili:BV1234567890:5'],
    ['web:https://shows.example/ocean/episode/09', 'web:https://shows.example/ocean/episode/10'],
    ['web:https://shows.example/ocean/part-01', 'web:https://shows.example/ocean/part-02'],
    [
      'web:https://shows.example/watch?ep=4&id=ocean',
      'web:https://shows.example/watch?ep=5&id=ocean',
    ],
  ])(
    'recognizes the immediately following part of the same series, starting at %s',
    (previous, current) => {
      expect(successor(previous, current)).toBe(true)
      expect(successor(current, previous)).toBe(false)
      expect(successor(previous, previous)).toBe(false)
    },
  )

  it.each([
    ['yt:abcdefghijk', 'yt:abcdefghijl'],
    ['bili:BV1234567890:4', 'bili:BV0000000000:5'],
    ['web:https://shows.example/ocean/episode/4', 'web:https://shows.example/ocean/episode/6'],
    ['web:https://shows.example/ocean/episode/4', 'web:https://shows.example/other/episode/5'],
    [
      'web:https://shows.example/watch?ep=4&id=ocean',
      'web:https://shows.example/watch?ep=5&id=other',
    ],
    ['web:https://shows.example/watch?ep=4', 'web:https://elsewhere.example/watch?ep=5'],
    ['web:https://shows.example/ocean/4', 'web:https://shows.example/ocean/5'],
  ])(
    'does not infer permission from a recommendation, skipped part, changed title or site (%s → %s)',
    (previous, current) => {
      expect(successor(previous, current)).toBe(false)
    },
  )
})

it('does not recognize multiple episode changes or repeated, ambiguous selectors', () => {
  const show = 'web:https://shows.example/watch?'
  expect(successor(show + 'ep=1&p=1', show + 'ep=2&p=2')).toBe(false)
  expect(successor(show + 'ep=1&ep=2', show + 'ep=2')).toBe(false)
  expect(successor(show + 'episode=0004', show + 'episode=0005')).toBe(true)
  expect(successor('bili:BV1234567890:0', 'bili:BV1234567890:1')).toBe(false)
  expect(shareLink('bili:BV1234567890:9007199254740992')).toBe('')
})

it('removes a signed page URL used as a title and rejects mismatched tab identity', () => {
  const player = playerFor(source, { ...tab, title: tab.page }, video)
  if (!player) throw new Error('Expected a safe canonical page')
  expect(describeMedia(player).title).toBe('watch.example')
  expect(playerFor(source, { ...tab, tabId: 91 }, video)).toBeNull()
})
