import * as oauth from 'oauth4webapi'
import { address } from './access-config'

interface GoogleConfig {
  hostname: string
  clientId: string
  clientSecret: string
}

// Single issuer. Pin the endpoints from Google's discovery document so neither
// a request parameter nor an ID token can select the server receiving credentials.
const google = {
  issuer: 'https://accounts.google.com',
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
  id_token_signing_alg_values_supported: ['RS256'],
}
const callback = '/v1/auth/callback'
const lifetime = 600
const maxQueryLength = 8192
const flowCookie = '__Host-sc-google='
const attributes = '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='
export const clearGoogleCookie = flowCookie + attributes + '0'

function fail(): never {
  throw new Error('Google sign-in failed.')
}

function endpoint(request: Request, config: GoogleConfig, path: string) {
  const url = new URL(request.url)
  if (
    request.method !== 'GET' ||
    url.origin !== 'https://' + config.hostname ||
    url.pathname !== path ||
    url.search.length > maxQueryLength ||
    !config.clientId ||
    !config.clientSecret
  )
    fail()
  return url
}

export async function beginGoogle(request: Request, config: GoogleConfig): Promise<Response> {
  const url = endpoint(request, config, '/v1/sign-in')
  if (url.search) fail()

  const state = oauth.generateRandomState()
  const nonce = oauth.generateRandomNonce()
  const verifier = oauth.generateRandomCodeVerifier()
  const start = Math.floor(Date.now() / 1000)
  const flow = [start, state, nonce, verifier].join('.')
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: url.origin + callback,
    response_type: 'code',
    scope: 'openid email',
    prompt: 'select_account',
    state,
    nonce,
    code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
  })
  return new Response(null, {
    status: 302,
    headers: {
      // An explicit fragment stops browsers from inheriting a private one.
      Location: google.authorization_endpoint + '?' + params + '#_',
      'Set-Cookie': flowCookie + flow + attributes + lifetime,
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

function readFlow(request: Request) {
  const cookies = request.headers.get('Cookie') ?? ''
  if (cookies.length > 16_384) fail()
  const matches = cookies
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith(flowCookie))
  if (matches.length !== 1) fail()
  // oauth4webapi generates 32 bytes encoded as 43 base64url characters.
  const flow = matches[0]!.slice(flowCookie.length)
  const [, start, state, nonce, verifier] =
    /^(\d{10})\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})$/.exec(flow) ?? []
  if (!start || !state || !nonce || !verifier) fail()
  const age = Math.floor(Date.now() / 1000) - Number(start)
  if (age < 0 || age >= lifetime) fail()
  return { state, nonce, verifier }
}

// Only the matching tab can clear this profile's current flow, including when
// Google returns an error. finishGoogle still verifies the complete response.
export function matchesGoogleFlow(request: Request): boolean {
  try {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.pathname !== callback || url.search.length > maxQueryLength)
      return false
    const states = url.searchParams.getAll('state')
    return states.length === 1 && states[0] === readFlow(request).state
  } catch {
    return false
  }
}

export async function finishGoogle(
  request: Request,
  config: GoogleConfig,
): Promise<{ subject: string; email: string }> {
  try {
    const url = endpoint(request, config, callback)
    const { state, nonce, verifier } = readFlow(request)
    const client = { client_id: config.clientId, [oauth.clockTolerance]: 0 }
    const params = oauth.validateAuthResponse(google, client, url, state)
    const code = params.get('code')
    if (!code || code.length > 4096 || params.has('error') || params.get('iss') === '') fail()
    const options = { signal: AbortSignal.timeout(10_000) }
    const response = await oauth.authorizationCodeGrantRequest(
      google,
      client,
      oauth.ClientSecretPost(config.clientSecret),
      params,
      url.origin + callback,
      verifier,
      options,
    )
    const tokens = await oauth.processAuthorizationCodeResponse(google, client, response, {
      expectedNonce: nonce,
      requireIdToken: true,
    })
    await oauth.validateApplicationLevelSignature(google, response, options)
    const claims = oauth.getValidatedIdTokenClaims(tokens)
    const now = Math.floor(Date.now() / 1000)
    if (
      !claims ||
      !/^[!-~]{1,255}$/.test(claims.sub) ||
      claims.iat > now + 30 ||
      claims.iat < now - lifetime ||
      (claims.azp !== undefined && claims.azp !== config.clientId) ||
      claims.email_verified !== true ||
      typeof claims.email !== 'string'
    )
      fail()
    // Google can still mark a third-party mailbox verified after it changes
    // owners. Only Gmail and hosted Workspace accounts can claim invitations.
    const email = address(claims.email)
    if (!email.endsWith('@gmail.com') && !(typeof claims.hd === 'string' && claims.hd.trim()))
      fail()
    return { subject: claims.sub, email }
  } catch {
    // OAuth errors can carry raw tokens, authorization codes or personal data.
    fail()
  }
}
