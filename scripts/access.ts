import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowedEmails, parseConfig } from '@samecouch/worker/access-config'
import { endpoint, listingId } from './release-config.ts'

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

// Wrangler attaches the secret to the exact new Worker version. Keep its value
// out of the workspace, argument list, build environment and deployment logs.
export async function withBinding(value: string, upload: (path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'samecouch-'))
  try {
    const path = join(dir, 'secrets.json')
    await writeFile(path, JSON.stringify({ SAMECOUCH_ACCESS: value }), { mode: 0o600 })
    await upload(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
