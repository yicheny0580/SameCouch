import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  address,
  allowedEmails,
  parseConfig,
  parseIdentityConfig,
} from '@samecouch/worker/access-config'
import { endpoint, listingId, root } from './release-config.ts'

export function workerBinding(env: NodeJS.ProcessEnv) {
  const policy = {
    hostname: new URL(endpoint(env.SAMECOUCH_RELAY_ORIGIN, 'wss:')).hostname,
    audience: env.SAMECOUCH_ACCESS_AUD?.trim(),
    emails: allowedEmails(env.SAMECOUCH_ALLOWED_EMAILS),
    listing: listingId(env),
  }
  const revision = createHash('sha256').update(JSON.stringify(policy)).digest('hex')
  const value = JSON.stringify({ ...policy, revision })
  if (!parseConfig(value) || Buffer.byteLength(value) > 5000)
    throw new Error('Invalid or oversized SameCouch Access configuration.')
  return value
}

export function identityBinding(env: NodeJS.ProcessEnv) {
  const value = JSON.stringify({
    hostname: new URL(endpoint(env.SAMECOUCH_RELAY_ORIGIN, 'wss:')).hostname,
    listing: listingId(env),
    owner: address(env.SAMECOUCH_OWNER_EMAIL ?? ''),
    adminAudience: env.SAMECOUCH_ADMIN_AUD?.trim(),
    clientId: env.SAMECOUCH_GOOGLE_CLIENT_ID?.trim(),
    clientSecret: env.SAMECOUCH_GOOGLE_CLIENT_SECRET?.trim(),
  })
  if (!parseIdentityConfig(value) || Buffer.byteLength(value) > 5000)
    throw new Error('Invalid or oversized SameCouch identity configuration.')
  return value
}

async function withPrivateFile(name: string, value: unknown, use: (path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'samecouch-'))
  try {
    const path = join(dir, name)
    await writeFile(path, JSON.stringify(value), { mode: 0o600 })
    await use(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Wrangler attaches the secret to the exact new Worker version. Keep its value
// out of the workspace, argument list, build environment and deployment logs.
export function withBinding(
  binding: { SAMECOUCH_ACCESS: string } | { SAMECOUCH_IDENTITY: string },
  upload: (path: string) => Promise<void>,
) {
  return withPrivateFile('secrets.json', binding, upload)
}

const database = 'samecouch-members'

async function verifyDatabase(account: string, id: string, token: string) {
  try {
    const response = await fetch(
      'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/' + id,
      {
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { authorization: 'Bearer ' + token },
      },
    )
    if (response.ok) {
      const data = (await response.json()) as {
        success?: boolean
        result?: { name?: string; uuid?: string }
      }
      if (data.success === true && data.result?.name === database && data.result.uuid === id) return
    }
  } catch {
    // Provider errors can contain account or database details.
  }
  throw new Error('Could not verify the SameCouch D1 database.')
}

export async function withDatabase(
  env: NodeJS.ProcessEnv,
  deploy: (config: string, migrationToken: string) => Promise<void>,
) {
  const account = env.CLOUDFLARE_ACCOUNT_ID
  const id = env.SAMECOUCH_D1_ID
  const token = env.CLOUDFLARE_API_TOKEN
  const migrationToken = env.SAMECOUCH_D1_TOKEN || token
  if (
    !account ||
    !/^[a-f0-9]{32}$/.test(account) ||
    !id ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
    !token ||
    /\s/.test(token) ||
    !migrationToken ||
    /\s/.test(migrationToken)
  )
    throw new Error(
      'Configure the production Cloudflare account, API token and SameCouch D1 database ID.',
    )
  await verifyDatabase(account, id, migrationToken)

  // Derive the private production config from the same JSONC the build tested.
  // The entry point is always the explicit, verified --no-bundle file.
  const worker = join(root, 'apps/worker')
  const migrations = join(worker, 'migrations')
  // Wrangler treats an empty directory as a successful no-op, including on
  // a fresh database where no schema has ever been applied.
  if (!(await readdir(migrations)).some((file) => /^\d+_.+\.sql$/.test(file)))
    throw new Error('Missing versioned D1 migrations.')
  const file = join(worker, 'wrangler.jsonc')
  const { parseConfigFileTextToJson } = await import('typescript')
  const parsed = parseConfigFileTextToJson(file, await readFile(file, 'utf8'))
  if (parsed.error || parsed.config?.name !== 'samecouch-relay')
    throw new Error('Invalid Worker configuration.')
  const config = {
    ...parsed.config,
    $schema: undefined,
    main: undefined,
    d1_databases: [
      {
        binding: 'MEMBERS',
        database_name: database,
        database_id: id,
        migrations_dir: migrations,
      },
    ],
  }
  await withPrivateFile('wrangler.json', config, (path) => deploy(path, migrationToken))
}
