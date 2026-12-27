import {
  base64,
  challengeBytes,
  decode,
  digest,
  encode,
  localHost,
  MAX_BODY_BYTES,
  peerId,
  randomToken,
  roomId,
  SIGNATURE,
  SIGNING_KEY,
  textBytes,
  verificationKey,
  type Delivery,
  type Proof,
  type Sealed,
} from './wire.js'

interface Invitation {
  roomId: string
  key: string
  owner: string
}

/** JSON for trusted extension session memory only. Never send this object to a site or peer. */
export interface Credentials extends Invitation {
  peerId: string
  host: boolean
  publicKey: string
  privateKey: string
}

async function identity() {
  const keys = await crypto.subtle.generateKey(SIGNING_KEY, true, ['sign', 'verify'])
  const publicKey = encode(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)))
  const privateKey = encode(new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey)))
  return { publicKey, privateKey, peerId: await peerId(publicKey) }
}

function admission(key: string): Promise<string> {
  return digest('samecouch/admission/v1', key)
}

export async function createRoom(): Promise<Credentials> {
  const creator = await identity()
  const key = randomToken(32)
  const owner = creator.publicKey
  return { ...creator, host: true, key, owner, roomId: await roomId(owner, await admission(key)) }
}

function checkOrigin(url: URL) {
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost(url)))
  ) {
    throw new Error('Invitations require HTTPS or a local development server')
  }
}

export function inviteUrl({ roomId, key, owner }: Credentials, origin: string): string {
  const base = new URL(origin)
  checkOrigin(base)
  const url = new URL('/j/' + roomId, base)
  url.hash = new URLSearchParams({ k: key, h: owner }).toString()
  return url.href
}

export async function parseInvite(invite: string): Promise<Invitation> {
  if (invite.length > 2048) throw new Error('Invalid invite')
  const url = new URL(invite.trim())
  checkOrigin(url)
  const fields = new URLSearchParams(url.hash.slice(1))
  const key = fields.get('k')
  const owner = fields.get('h')
  if (url.search || fields.size !== 2 || !base64(key, 43) || !base64(owner, 87)) {
    throw new Error('Paste the complete invitation including its private fragment')
  }
  const room = await roomId(owner, await admission(key))
  if (url.pathname !== '/j/' + room) throw new Error('The invitation does not match this room')
  decode(key)
  await verificationKey(owner)
  return { key, owner, roomId: room }
}

export async function joinRoom(invite: string): Promise<Credentials> {
  return { ...(await parseInvite(invite)), ...(await identity()), host: false }
}

function frameHeader(room: string, peer: string, session: string, n: number): string {
  return JSON.stringify(['samecouch/data/v1', room, peer, session, n])
}

export interface OpenedMessage {
  from: string
  host: boolean
  seq: number
  time: number
  data: unknown
  replay: boolean
}

export async function openCredentials(credentials: Credentials) {
  const { key, publicKey, privateKey, owner, roomId: room } = credentials
  const access = await admission(key)
  if (
    (await roomId(owner, access)) !== room ||
    (await peerId(publicKey)) !== credentials.peerId ||
    credentials.host !== (publicKey === owner)
  ) {
    throw new Error('Session identity is invalid. Reopen the invite.')
  }
  const aes = await crypto.subtle.importKey('raw', decode(key), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ])
  const signing = await crypto.subtle.importKey('pkcs8', decode(privateKey), SIGNING_KEY, false, [
    'sign',
  ])
  async function sign(bytes: Uint8Array<ArrayBuffer>) {
    return encode(new Uint8Array(await crypto.subtle.sign(SIGNATURE, signing, bytes)))
  }
  return {
    async prove(challenge: string): Promise<Proof> {
      return { owner, access, peer: publicKey, sig: await sign(challengeBytes(room, challenge)) }
    },
    async seal(session: string, n: number, data: unknown): Promise<Sealed> {
      const json = JSON.stringify(data)
      if (json === undefined) throw new Error('Messages must be JSON')
      const body = textBytes.encode(json)
      if (body.length > MAX_BODY_BYTES) throw new Error('Message exceeds 32 KiB')
      const header = frameHeader(room, publicKey, session, n)
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const cipher = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: textBytes.encode(header) },
        aes,
        body,
      )
      const bytes = new Uint8Array(iv.length + cipher.byteLength)
      bytes.set(iv)
      bytes.set(new Uint8Array(cipher), iv.length)
      const box = encode(bytes)
      return { n, box, sig: await sign(textBytes.encode(header + '.' + box)) }
    },
    async open(message: Delivery, replay: boolean): Promise<OpenedMessage> {
      const { peer, session, n, box, sig, seq, time } = message
      const header = frameHeader(room, peer, session, n)
      // Every guest also has the AES key. A shared AEAD tag alone cannot attest host authority.
      if (
        !(await crypto.subtle.verify(
          SIGNATURE,
          await verificationKey(peer),
          decode(sig),
          textBytes.encode(header + '.' + box),
        ))
      ) {
        throw new Error('Unauthenticated sender')
      }
      const bytes = decode(box)
      const plaintext = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: bytes.subarray(0, 12),
          additionalData: textBytes.encode(header),
        },
        aes,
        bytes.subarray(12),
      )
      const data: unknown = JSON.parse(new TextDecoder().decode(plaintext))
      return { from: await peerId(peer), host: peer === owner, data, seq, time, replay }
    },
  }
}
