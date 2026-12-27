// Shared transport vocabulary. Keep room contents out of this module and the Worker.
export const MAX_BODY_BYTES = 32 * 1024
export const MAX_WIRE_LENGTH = 46 * 1024
export const PAIR_LIFETIME_MS = 120_000
export const CODE = /^[A-HJ-NP-Z2-9]{12}$/
export const ROOM_PATH = /^\/v1\/rooms\/([\w-]{43})$/
export const PAIR_PATH = /^\/v1\/pair\/([\w-]{43})\/(offer|request)$/
export const textBytes = new TextEncoder()

export function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

export function decode(value: string): Uint8Array<ArrayBuffer> {
  if (!base64(value)) throw new Error('Invalid key encoding')
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  )
  if (encode(bytes) !== value) throw new Error('Invalid key encoding')
  return bytes
}

export function base64(value: unknown, length?: number): value is string {
  return (
    typeof value === 'string' &&
    (length === undefined || value.length === length) &&
    /^[\w-]+$/.test(value)
  )
}

export function randomToken(length: number): string {
  return encode(crypto.getRandomValues(new Uint8Array(length)))
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function packet(input: unknown): Record<string, unknown> {
  if (typeof input !== 'string' || input.length > MAX_WIRE_LENGTH) throw new Error('Invalid frame')
  const value: unknown = JSON.parse(input)
  if (!record(value)) throw new Error('Invalid frame')
  return value
}

export async function digest(...fields: string[]): Promise<string> {
  const bytes = textBytes.encode(JSON.stringify(fields))
  return encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

export async function peerId(publicKey: string): Promise<string> {
  return (await digest('samecouch/peer/v1', publicKey)).slice(0, 22)
}

export function roomId(owner: string, access: string): Promise<string> {
  return digest('samecouch/room/v1', owner, access)
}

export const SIGNING_KEY = { name: 'ECDSA', namedCurve: 'P-256' }
export const SIGNATURE = { name: 'ECDSA', hash: 'SHA-256' }

export function verificationKey(publicKey: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', decode(publicKey), SIGNING_KEY, false, ['verify'])
}

export function challengeBytes(room: string, challenge: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(textBytes.encode(JSON.stringify(['samecouch/join/v1', room, challenge])))
}

export interface Proof {
  owner: string
  access: string
  peer: string
  sig: string
}

// A fresh challenge binds each socket to the sender's key before replacing older sockets.
// The admission digest is a capability for the relay only. It cannot decrypt a room.
export async function authenticate(
  room: string,
  challenge: string,
  proof: Record<string, unknown>,
): Promise<string> {
  const { owner, access, peer, sig } = proof
  if (
    !base64(owner, 87) ||
    !base64(access, 43) ||
    !base64(peer, 87) ||
    !base64(sig, 86) ||
    (await roomId(owner, access)) !== room ||
    !(await crypto.subtle.verify(
      SIGNATURE,
      await verificationKey(peer),
      decode(sig),
      challengeBytes(room, challenge),
    ))
  ) {
    throw new Error('Invalid membership proof')
  }
  return peer
}

export interface Sealed {
  n: number
  box: string
  sig: string
}

export interface Delivery extends Sealed {
  peer: string
  session: string
  seq: number
  time: number
}

export function positive(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && Number.isSafeInteger(value)
}

export function readSealed(value: Record<string, unknown>): Sealed {
  const { n, box, sig } = value
  if (!positive(n) || !base64(box) || box.length < 39 || box.length > 44_000 || !base64(sig, 86)) {
    throw new Error('Invalid encrypted message')
  }
  return { n, box, sig }
}

export function delivery(value: unknown): Delivery {
  if (!record(value)) throw new Error('Invalid delivery')
  const { peer, session, seq, time } = value
  if (!base64(peer, 87) || !base64(session, 22) || !positive(seq) || !positive(time)) {
    throw new Error('Invalid delivery')
  }
  return { ...readSealed(value), peer, session, seq, time }
}

export function endpointUrl(endpoint: string, path: string): string {
  const base = new URL(endpoint)
  if (
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash ||
    (base.protocol !== 'wss:' && !(base.protocol === 'ws:' && localHost(base)))
  ) {
    throw new Error('Choose a secure relay or a local development server')
  }
  return new URL(path, base).href
}

export function localHost(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}
