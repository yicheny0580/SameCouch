import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { Response as WorkerResponse } from 'miniflare'

interface Account {
  subject: string
  email: string
  claims?: Record<string, unknown>
  invalidSignature?: boolean
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const issuer = 'https://accounts.google.com'
const metadata = {
  issuer,
  authorization_endpoint: issuer + '/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
  id_token_signing_alg_values_supported: ['RS256'],
}

// Test-only provider. Each instance has its own ephemeral signing key and
// one-use authorization codes. An unexpected outbound URL never reaches the web.
export function fakeGoogle() {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const kid = randomUUID()
  const jwks = { keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256' }] }
  const clientId = '1234567890-' + randomUUID().replaceAll('-', '') + '.apps.googleusercontent.com'
  const clientSecret = randomUUID()
  const codes = new Map<string, { params: URLSearchParams; account: Account }>()

  function callback(location: string, account: Account) {
    const url = new URL(location)
    const params = url.searchParams
    const target = params.get('redirect_uri')
    const state = params.get('state')
    if (
      url.origin + url.pathname !== metadata.authorization_endpoint ||
      !state ||
      !target ||
      !params.get('nonce') ||
      !params.get('code_challenge') ||
      params.get('client_id') !== clientId ||
      params.get('response_type') !== 'code' ||
      params.get('code_challenge_method') !== 'S256'
    )
      throw new Error('Unexpected Google redirect')
    const code = randomUUID()
    codes.set(code, { params, account })
    return target + '?' + new URLSearchParams({ code, state, iss: issuer })
  }

  async function handler(request: Pick<Request, 'method' | 'url' | 'text'>) {
    if (request.method === 'GET' && request.url === metadata.jwks_uri)
      return WorkerResponse.json(jwks)
    if (request.method !== 'POST' || request.url !== metadata.token_endpoint)
      throw new Error('Unexpected outbound request')
    const fields = new URLSearchParams(await request.text())
    const code = fields.get('code') ?? ''
    const flow = codes.get(code)
    codes.delete(code)
    const challenge = createHash('sha256')
      .update(fields.get('code_verifier') ?? '')
      .digest('base64url')
    if (
      !flow ||
      challenge !== flow.params.get('code_challenge') ||
      fields.get('client_secret') !== clientSecret ||
      fields.get('client_id') !== clientId ||
      fields.get('grant_type') !== 'authorization_code' ||
      fields.get('redirect_uri') !== flow.params.get('redirect_uri')
    )
      return WorkerResponse.json({ error: 'invalid_grant' }, { status: 400 })
    const { account, params } = flow
    const iat = Math.floor(Date.now() / 1000)
    const payload = {
      iss: issuer,
      aud: clientId,
      azp: clientId,
      sub: account.subject,
      iat,
      exp: iat + 3600,
      nonce: params.get('nonce'),
      email: account.email,
      email_verified: true,
      hd: account.email.endsWith('@gmail.com') ? undefined : account.email.split('@')[1],
      ...account.claims,
    }
    const input = encode({ alg: 'RS256', kid }) + '.' + encode(payload)
    const signature = sign('RSA-SHA256', Buffer.from(input), keys.privateKey)
    if (account.invalidSignature) signature[0] = signature[0]! ^ 1
    return WorkerResponse.json({
      access_token: randomUUID(),
      token_type: 'Bearer',
      id_token: input + '.' + signature.toString('base64url'),
    })
  }

  return {
    clientId,
    clientSecret,
    issuer,
    metadata,
    jwks,
    callback,
    outboundService: { type: 'fetcher' as const, handler },
  }
}
