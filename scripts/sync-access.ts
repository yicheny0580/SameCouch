import { isDeepStrictEqual } from 'node:util'
import { allowedEmails } from '@samecouch/worker/access-config'
import { checkAccess } from './check-access.ts'
import { endpoint } from './release-config.ts'

const name = 'SameCouch beta'
function currentEmails(value: unknown, id: string) {
  const policy = value as Record<string, unknown> | undefined
  if (
    !policy ||
    policy.id !== id ||
    policy.name !== name ||
    policy.decision !== 'allow' ||
    policy.reusable !== true ||
    policy.app_count !== 1 ||
    !isDeepStrictEqual(policy.require, []) ||
    !isDeepStrictEqual(policy.exclude, []) ||
    (policy.connection_rules && !isDeepStrictEqual(policy.connection_rules, { rdp: {} })) ||
    policy.session_duration ||
    policy.approval_required ||
    policy.purpose_justification_required ||
    !Array.isArray(policy.include) ||
    !policy.include.length
  )
    throw new Error('Expected a dedicated, single-application SameCouch email policy.')
  return policy.include
    .map((rule: unknown) => {
      const email = (rule as { email?: { email?: unknown } } | null)?.email?.email
      if (typeof email !== 'string' || !isDeepStrictEqual(rule, { email: { email } }))
        throw new Error('Unexpected rule in the Access policy. Check it before syncing.')
      return email
    })
    .sort()
}

export async function syncAccess(
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
  readOnly = false,
) {
  const emails = allowedEmails(env.SAMECOUCH_ALLOWED_EMAILS)
  const account = env.CLOUDFLARE_ACCOUNT_ID?.trim()
  const id = env.SAMECOUCH_ACCESS_POLICY_ID?.trim()
  const token = env.SAMECOUCH_POLICY_TOKEN?.trim()
  if (
    !account ||
    !/^[a-f0-9]{32}$/.test(account) ||
    !id ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
    !token
  )
    throw new Error('Configure the Cloudflare account, Access policy ID and policy token.')
  const url = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/access/policies/' + id
  async function call(method: 'GET' | 'PUT') {
    try {
      const response = await request(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body:
          method === 'PUT'
            ? JSON.stringify({
                name,
                decision: 'allow',
                require: [],
                exclude: [],
                include: emails.map((email) => ({ email: { email } })),
              })
            : undefined,
      })
      if (response.ok) {
        const data = (await response.json()) as { success?: boolean; result?: unknown }
        if (data.success === true) return data.result
      }
    } catch {
      // Provider errors and fetch diagnostics may contain personal information.
    }
    throw new Error('Cloudflare Access policy ' + method + ' failed.')
  }

  if (isDeepStrictEqual(currentEmails(await call('GET'), id), emails)) return false
  if (readOnly) return true
  await call('PUT')
  if (!isDeepStrictEqual(currentEmails(await call('GET'), id), emails))
    throw new Error('Cloudflare Access membership does not match production configuration.')
  return true
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--check') {
    const audience = process.env.SAMECOUCH_ACCESS_AUD?.trim()
    if (!audience || !/^[a-f0-9]{64}$/.test(audience)) throw new Error('Invalid Access audience.')
    const relay = endpoint(process.env.SAMECOUCH_RELAY_ORIGIN, 'wss:')
    await checkAccess(relay, AbortSignal.timeout(20_000), undefined, undefined, audience)
    await syncAccess(process.env, fetch, true)
    console.log('Verified the Access destination, audience and policy shape.')
  } else if (args.length) throw new Error('Expected --check or no arguments.')
  else {
    const updated = await syncAccess(process.env)
    console.log(updated ? 'Access membership updated and verified.' : 'Access membership verified.')
  }
}
