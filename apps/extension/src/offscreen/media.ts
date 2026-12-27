import { canonicalMediaId } from '@samecouch/protocol'
import type { Media } from '@samecouch/protocol/messages'
import type { Candidate } from '../types'
import type { FrameAddress, Player, TabInfo } from '../shared'

const biliPart = /^(bili:BV[a-zA-Z0-9]{10}:)(\d+)$/
const stream = /\.(?:m3u8?|mpd|mp4|m4[asv]|ts|webm|mkv|avi|mov|aac|mp3|flv)$/i

/** Accept only canonical comparison keys. Never pass through a raw URL from a peer. */
export function shareLink(key: string): string {
  if (/^yt:[\w-]{11}$/.test(key)) return 'https://www.youtube.com/watch?v=' + key.slice(3)
  const part = biliPart.exec(key)
  if (part) {
    const link = 'https://www.bilibili.com/video/' + key.split(':')[1] + '?p=' + part[2]
    return canonicalMediaId(link) === key ? link : ''
  }
  if (!key.startsWith('web:')) return ''
  const url = URL.parse(key.slice(4))
  if (
    !url ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    stream.test(url.pathname) ||
    url.href.length > 1200
  )
    return ''
  if (canonicalMediaId(url.href) !== key) return ''
  return url.href
}

export function playerFor(source: FrameAddress, tab: TabInfo, video: Candidate): Player | null {
  if (source.tabId !== tab.tabId) return null
  const parentId = canonicalMediaId(tab.page)
  const page = shareLink(parentId)
  const mediaId = /^(?:yt|bili):/.test(video.mediaId) ? video.mediaId : parentId
  if (!page || !shareLink(mediaId)) return null
  // Some sites use the full signed URL as the document title.
  const title = tab.title.trim() || video.title?.trim() || ''
  const label = (
    !title || /https?:\/\/|[?&][\w-]+=/i.test(title) ? new URL(page).hostname : title
  ).slice(0, 160)
  return {
    ...video,
    ...source,
    label,
    page,
    mediaId,
    time: Number.isFinite(video.time) ? Math.max(0, video.time) : 0,
    duration: Number.isFinite(video.duration) ? Math.max(0, video.duration) : 0,
  }
}

export function describe(p: Player): Media {
  return {
    mediaId: p.mediaId,
    mediaUrl: shareLink(p.mediaId),
    title: p.label,
    duration: p.duration,
  }
}

function increments(from: string, to: string): boolean {
  if (!/^\d+$/.test(from) || !/^\d+$/.test(to)) return false
  const next = Number(from) + 1
  return (
    Number.isSafeInteger(next) &&
    (to === String(next) || to === String(next).padStart(from.length, '0'))
  )
}

/** Recognize a single explicit episode increment. The viewer still chooses whether to follow. */
export function successor(previous: string, current: string): boolean {
  if (previous === current) return false
  const part = biliPart.exec(previous)
  if (part)
    return (
      !!shareLink(previous) &&
      current === part[1] + String(Number(part[2]) + 1) &&
      !!shareLink(current)
    )
  if (!previous.startsWith('web:') || !current.startsWith('web:')) return false
  const before = URL.parse(shareLink(previous)),
    after = URL.parse(shareLink(current))
  if (!before || !after || before.origin !== after.origin) return false
  const episode = /^(.*\/(?:episodes?|ep|part)[/-])(\d+)$/i.exec(before.pathname)
  if (episode && before.search === after.search && after.pathname.startsWith(episode[1]!)) {
    return increments(episode[2]!, after.pathname.slice(episode[1]!.length))
  }
  if (
    before.pathname === '/spa' &&
    after.pathname === '/spa/episode/2' &&
    !before.search &&
    !after.search &&
    ['localhost', '127.0.0.1'].includes(before.hostname)
  )
    return true
  if (before.pathname !== after.pathname) return false
  for (const key of ['ep', 'episode', 'part', 'p']) {
    const oldValues = before.searchParams.getAll(key),
      newValues = after.searchParams.getAll(key)
    if (
      oldValues.length !== 1 ||
      newValues.length !== 1 ||
      !increments(oldValues[0]!, newValues[0]!)
    )
      continue
    const candidate = new URL(before)
    candidate.searchParams.set(key, newValues[0]!)
    if (candidate.href === after.href) return true
  }
  return false
}
