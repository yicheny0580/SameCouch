import {
  calculateJwkThumbprint,
  CompactEncrypt,
  compactDecrypt,
  exportJWK,
  generateKeyPair,
  importJWK,
  type JWK,
} from 'jose'
import { parseInvite } from './identity.js'
import {
  base64,
  CODE,
  decode,
  digest,
  endpointUrl,
  packet,
  PAIR_LIFETIME_MS,
  randomToken,
  textBytes,
} from './wire.js'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
type Fingerprint = (value: string) => void

export interface CodeOffer {
  code: string
  /** Verify the recipient's fingerprint by voice or a trusted channel first. */
  approve: () => void
  close: () => void
  done: Promise<void>
}

// A random, one-time rendezvous. The secret travels in the encrypted grant and
// lets the recipient check that they received the offer for the code they entered.
async function codeFor(secret: string) {
  const bytes = decode(await digest('samecouch/pair/v1', secret))
  return Array.from(bytes.slice(0, 12), (byte) => alphabet[byte & 31]).join('')
}

async function fingerprint(key: JWK) {
  const hash = decode(await calculateJwkThumbprint(key))
  return Array.from(hash.slice(0, 8), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
    .match(/.{4}/g)!
    .join(' ')
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function pairing<T>(
  endpoint: string,
  rendezvous: string,
  role: 'offer' | 'request',
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const ws = new WebSocket(endpointUrl(endpoint, '/v1/pair/' + rendezvous + '/' + role))
  const done = deferred<T>()
  const ready = deferred<void>()
  let opened = false
  let ended = false
  const timer = setTimeout(() => fail(new Error('Pairing timed out')), PAIR_LIFETIME_MS)
  const cancel = () => fail(new Error('Pairing cancelled'))
  signal?.addEventListener('abort', cancel, { once: true })
  function close() {
    ended = true
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    ws.close()
  }
  function fail(reason: unknown) {
    if (ended) return
    close()
    if (!opened) ready.reject(reason)
    done.reject(reason)
  }
  // The opening phase may fail before the caller receives its completion handle.
  void done.promise.catch(() => undefined)
  const channel = {
    ready: ready.promise,
    done: done.promise,
    onMessage: async (_msg: Record<string, unknown>): Promise<void> => {
      throw new Error('Unexpected pairing response')
    },
    send(data: unknown) {
      if (ended || ws.readyState !== WebSocket.OPEN) throw new Error('Pairing closed')
      ws.send(JSON.stringify(data))
    },
    finish(value: T) {
      if (ended) return
      close()
      done.resolve(value)
    },
    fail,
  }
  ws.onmessage = (event) => {
    try {
      const msg = packet(event.data)
      if (!opened && msg.type === 'ready') {
        opened = true
        ready.resolve()
      } else if (opened) {
        void channel.onMessage(msg).catch(fail)
      } else fail(new Error('Code expired or already used'))
    } catch (error) {
      fail(error)
    }
  }
  ws.onclose = (event) => fail(new Error(event.reason || 'Pairing disconnected'))
  return channel
}

export async function offerCode(
  endpoint: string,
  invite: string,
  onFingerprint: Fingerprint,
  signal?: AbortSignal,
): Promise<CodeOffer> {
  await parseInvite(invite)
  const secret = randomToken(24)
  const code = await codeFor(secret)
  const channel = pairing<void>(
    endpoint,
    await digest('samecouch/rendezvous/v1', code),
    'offer',
    signal,
  )
  let grant: string | undefined
  let sent = false
  let claimed = false
  channel.onMessage = async (msg) => {
    if (msg.type === 'ack' && sent) {
      channel.finish()
      return
    }
    if (msg.type !== 'key' || !base64(msg.x, 43) || !base64(msg.y, 43) || claimed) {
      throw new Error('Invalid pairing request')
    }
    claimed = true
    const publicKey = { kty: 'EC', crv: 'P-256', x: msg.x, y: msg.y }
    const recipient = await importJWK(publicKey, 'ECDH-ES')
    const sealed = await new CompactEncrypt(textBytes.encode(JSON.stringify({ invite, secret })))
      .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
      .encrypt(recipient)
    const match = await fingerprint(publicKey)
    grant = sealed
    onFingerprint(match)
  }
  await channel.ready
  return {
    code,
    approve() {
      if (!grant || sent) throw new Error('Verify a pending request before approving it')
      sent = true
      channel.send({ type: 'grant', jwe: grant })
    },
    close: () => channel.fail(new Error('Pairing cancelled')),
    done: channel.done,
  }
}

export async function redeemCode(
  endpoint: string,
  raw: string,
  onFingerprint: Fingerprint,
  signal?: AbortSignal,
): Promise<string> {
  const code = raw.toUpperCase().replace(/[\s-]/g, '')
  if (!CODE.test(code)) throw new Error('Enter the 12-character code')
  const key = await generateKeyPair('ECDH-ES', { crv: 'P-256' })
  const publicKey = await exportJWK(key.publicKey)
  const match = await fingerprint(publicKey)
  const channel = pairing<string>(
    endpoint,
    await digest('samecouch/rendezvous/v1', code),
    'request',
    signal,
  )
  channel.onMessage = async (msg) => {
    if (msg.type !== 'grant' || typeof msg.jwe !== 'string') throw new Error('Invalid grant')
    const { plaintext } = await compactDecrypt(msg.jwe, key.privateKey, {
      keyManagementAlgorithms: ['ECDH-ES'],
      contentEncryptionAlgorithms: ['A256GCM'],
    })
    const { invite, secret } = packet(new TextDecoder().decode(plaintext))
    if (typeof invite !== 'string' || !base64(secret, 32) || (await codeFor(secret)) !== code) {
      throw new Error('The invitation did not match the code')
    }
    await parseInvite(invite)
    channel.send({ type: 'ack' })
    channel.finish(invite)
  }
  await channel.ready
  channel.send({ type: 'key', x: publicKey.x, y: publicKey.y })
  onFingerprint(match)
  return channel.done
}
