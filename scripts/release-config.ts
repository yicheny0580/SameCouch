import { isIP } from 'node:net'
import { resolve } from 'node:path'

export const root = resolve(import.meta.dirname, '..')
const local = { join: 'http://localhost:4173', relay: 'ws://127.0.0.1:8787', listing: '' } as const
const preview = {
  join: 'https://join.example.invalid',
  relay: 'wss://relay.example.invalid',
  listing: 'a'.repeat(32),
} as const

function publicHostname(host: string) {
  const reserved =
    /(?:^|\.)(?:localhost|local|internal|test|invalid|example(?:\.(?:com|net|org))?)$/
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
  return (
    host.length <= 253 &&
    /\.(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(host) &&
    !isIP(host) &&
    !reserved.test(host) &&
    host.split('.').every((part) => label.test(part))
  )
}

export function endpoint(origin: string | undefined, protocol: 'https:' | 'wss:') {
  const url = origin ? URL.parse(origin) : null
  if (
    !url ||
    url.origin !== origin ||
    url.protocol !== protocol ||
    url.port ||
    !publicHostname(url.hostname)
  ) {
    throw new Error(
      'Expected a public ' +
        protocol +
        '// origin without credentials, port, path or trailing slash.',
    )
  }
  return url.origin
}

export function releaseConfig(env: NodeJS.ProcessEnv = process.env) {
  switch (env.SAMECOUCH_BUILD) {
    case 'store':
      return {
        production: true,
        join: endpoint(env.SAMECOUCH_JOIN_ORIGIN, 'https:'),
        relay: endpoint(env.SAMECOUCH_RELAY_ORIGIN, 'wss:'),
        // The first extension-only upload reserves the listing ID.
        listing: env.SAMECOUCH_EXTENSION_ID ? listingId(env) : '',
        out: resolve(root, 'artifacts/store'),
      }
    case 'preview':
      return { ...preview, production: true, out: resolve(root, 'artifacts/preview') }
    case 'local':
    case undefined:
      return { production: false, ...local, out: undefined }
    default:
      throw new Error('Unknown SAMECOUCH_BUILD. Choose local, preview or store.')
  }
}

export function listingId(env: NodeJS.ProcessEnv = process.env) {
  if (env.SAMECOUCH_BUILD === 'preview') return preview.listing
  if (env.SAMECOUCH_BUILD !== 'store') return local.listing
  const id = env.SAMECOUCH_EXTENSION_ID ?? ''
  if (id === preview.listing || !/^[a-p]{32}$/.test(id))
    throw new Error('Set SAMECOUCH_EXTENSION_ID to the ID of the unlisted Chrome Web Store item.')
  return id
}
