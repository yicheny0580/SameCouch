const safeQuery = new Set([
  'id',
  'v',
  'p',
  'ep',
  'vid',
  'video',
  'episode',
  'season',
  'part',
  'eid',
  'aid',
  'bvid',
])

/** Return a local comparison key. Sharing a URL requires separate user consent. */
export function canonicalMediaId(input: string): string {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return ''
  }
  if (!['http:', 'https:'].includes(url.protocol)) return ''
  const { hostname, pathname, searchParams } = url
  const site = (name: string) => hostname === name || hostname.endsWith('.' + name)
  if (site('youtube.com') || site('youtube-nocookie.com') || site('youtu.be')) {
    const id = site('youtu.be')
      ? pathname.split('/')[1]
      : pathname === '/watch'
        ? searchParams.get('v')
        : /^\/(?:shorts|embed|live|v)\/([^/]+)/.exec(pathname)?.[1]
    if (id && /^[\w-]{11}$/.test(id)) return 'yt:' + id
  }
  if (site('bilibili.com')) {
    const bv =
      /^\/(?:[a-z]{2}(?:-[A-Za-z]{2,4})?\/)?video\/(BV[A-Za-z0-9]{10})(?:\/|$)/.exec(
        pathname,
      )?.[1] ?? searchParams.get('bvid')
    if (bv && /^BV[A-Za-z0-9]{10}$/.test(bv)) {
      const part = Number(searchParams.get('p'))
      return 'bili:' + bv + ':' + (Number.isSafeInteger(part) && part > 0 ? part : 1)
    }
  }

  // Only retain likely episode selectors. Signed CDN URLs and fragments are never an invite.
  const selectors = new URLSearchParams()
  for (const [name, value] of searchParams) {
    if (safeQuery.has(name) && /^[\w.-]{1,128}$/.test(value)) selectors.append(name, value)
  }
  selectors.sort()
  const path = pathname.replace(/\/+$/, '') || '/'
  return 'web:' + url.origin + path + (selectors.size ? '?' + selectors.toString() : '')
}
