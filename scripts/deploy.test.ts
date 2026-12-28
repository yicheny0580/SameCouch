import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifyBundle } from './bundle'
import { pnpm } from './commands'
import { checkAdmin } from './check-access'
import { deploy } from './deploy'

vi.mock('./commands', () => ({ pnpm: vi.fn() }))
vi.mock('./bundle', () => ({ verifyBundle: vi.fn() }))
vi.mock(import('./check-access'), async (original) => ({
  ...(await original()),
  checkAdmin: vi.fn(),
}))

const env = {
  GITHUB_ACTIONS: 'true',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: 'a'.repeat(40),
  BUNDLE_DIGEST: 'b'.repeat(64),
  CLOUDFLARE_ACCOUNT_ID: 'c'.repeat(32),
  CLOUDFLARE_API_TOKEN: randomUUID(),
  SAMECOUCH_RELAY_ORIGIN: 'wss://rooms.watch',
  SAMECOUCH_JOIN_ORIGIN: 'https://join.watch',
  SAMECOUCH_EXTENSION_ID: 'abcdefghijklmnop'.repeat(2),
  SAMECOUCH_ACCESS_ORIGIN: 'https://example.cloudflareaccess.com',
  SAMECOUCH_AUTH_MODE: 'hybrid',
  SAMECOUCH_OWNER_EMAIL: 'Owner@Example.invalid',
  SAMECOUCH_ADMIN_AUD: 'd'.repeat(64),
  SAMECOUCH_GOOGLE_CLIENT_ID:
    '123456789-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com',
  SAMECOUCH_GOOGLE_CLIENT_SECRET: randomUUID(),
  SAMECOUCH_D1_ID: randomUUID(),
  SAMECOUCH_D1_TOKEN: randomUUID(),
  SAMECOUCH_ALLOWED_EMAILS: 'stale@example.invalid',
  SAMECOUCH_POLICY_TOKEN: randomUUID(),
}
const database = { name: 'samecouch-members', uuid: env.SAMECOUCH_D1_ID }
const request = vi.fn<typeof fetch>()
const submit = (change: NodeJS.ProcessEnv = {}) =>
  deploy(['worker', '--from-ci'], { ...env, ...change })
beforeEach(() => {
  vi.stubGlobal('fetch', request)
  request.mockImplementation(async () => Response.json({ success: true, result: database }))
})
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('verifies the staged package, admin and database, then migrates and uploads the same bundle', async () => {
  let wrangler = ''
  let secrets = ''
  vi.mocked(pnpm).mockImplementation(async (args, child) => {
    expect(verifyBundle).toHaveBeenCalledOnce()
    expect(checkAdmin).toHaveBeenCalledWith(
      env.SAMECOUCH_RELAY_ORIGIN,
      expect.any(AbortSignal),
      env.SAMECOUCH_ADMIN_AUD,
      undefined,
      env.SAMECOUCH_ACCESS_ORIGIN,
    )
    expect(request).toHaveBeenCalledExactlyOnceWith(
      'https://api.cloudflare.com/client/v4/accounts/' +
        env.CLOUDFLARE_ACCOUNT_ID +
        '/d1/database/' +
        database.uuid,
      expect.objectContaining({
        redirect: 'error',
        headers: { authorization: 'Bearer ' + env.SAMECOUCH_D1_TOKEN },
      }),
    )
    const config = args[args.indexOf('--config') + 1]!
    for (const [name, value] of Object.entries(env)) {
      if (
        !name.startsWith('SAMECOUCH_') ||
        !/(_ID|_AUD|_TOKEN|_EMAILS?|_SECRET)$/.test(name) ||
        name === 'SAMECOUCH_EXTENSION_ID'
      )
        continue
      expect(args.join(' ').includes(value)).toBe(false)
      expect(child).not.toHaveProperty(name)
    }
    if (args.includes('migrations')) {
      wrangler = config
      expect(child?.CLOUDFLARE_API_TOKEN === env.SAMECOUCH_D1_TOKEN).toBe(true)
      expect(args).not.toContain('--secrets-file')
      expect((await stat(wrangler)).mode & 0o777).toBe(0o600)
      const settings = JSON.parse(await readFile(wrangler, 'utf8'))
      expect(settings.name).toBe('samecouch-relay')
      expect(settings.preview_urls).toBe(false)
      expect(settings.durable_objects.bindings).toEqual([{ name: 'ROOMS', class_name: 'Room' }])
      expect(settings.d1_databases).toEqual([
        expect.objectContaining({
          binding: 'MEMBERS',
          database_name: database.name,
          database_id: database.uuid,
        }),
      ])
      expect(resolve(dirname(wrangler), settings.d1_databases[0].migrations_dir)).toBe(
        resolve('apps/worker/migrations'),
      )
      return
    }
    expect(config).toBe(wrangler)
    expect(child?.CLOUDFLARE_API_TOKEN === env.CLOUDFLARE_API_TOKEN).toBe(true)
    expect(args).toContain(resolve('artifacts/store/worker/index.js'))
    expect(args).toContain('--no-bundle')
    expect(args).toContain('SAMECOUCH_AUTH_MODE:hybrid')
    secrets = args[args.indexOf('--secrets-file') + 1]!
    const binding = JSON.parse(await readFile(secrets, 'utf8'))
    expect(Object.keys(binding)).toEqual(['SAMECOUCH_IDENTITY'])
    const identity = JSON.parse(binding.SAMECOUCH_IDENTITY)
    expect(identity.owner).toBe('owner@example.invalid')
    expect(identity.hostname).toBe('rooms.watch')
    expect(identity.clientSecret === env.SAMECOUCH_GOOGLE_CLIENT_SECRET).toBe(true)
    expect(identity).not.toHaveProperty('emails')
  })
  await submit()
  expect(pnpm).toHaveBeenCalledTimes(2)
  for (const path of [wrangler, secrets])
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('can use a single delivery credential with D1 edit if no separate token was provisioned', async () => {
  await submit({ SAMECOUCH_D1_TOKEN: '' })
  expect(
    vi.mocked(pnpm).mock.calls[0]?.[1]?.CLOUDFLARE_API_TOKEN === env.CLOUDFLARE_API_TOKEN,
  ).toBe(true)
})

it.each([
  'SAMECOUCH_D1_ID',
  'SAMECOUCH_GOOGLE_CLIENT_ID',
  'SAMECOUCH_GOOGLE_CLIENT_SECRET',
  'SAMECOUCH_ADMIN_AUD',
  'SAMECOUCH_OWNER_EMAIL',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'SAMECOUCH_ACCESS_ORIGIN',
])('rejects a missing %s before migrating or uploading', async (key) => {
  await expect(submit({ [key]: '' })).rejects.toThrow()
  expect(pnpm).not.toHaveBeenCalled()
})
it('fails before migrating if the staged relay or admin policy failed verification', async () => {
  vi.mocked(verifyBundle).mockRejectedValueOnce(new Error('bad bundle'))
  await expect(submit()).rejects.toThrow('bad bundle')
  expect(checkAdmin).not.toHaveBeenCalled()
  vi.mocked(checkAdmin).mockRejectedValueOnce(new Error('wrong admin'))
  await expect(submit()).rejects.toThrow('wrong admin')
  expect(request).not.toHaveBeenCalled()
  expect(pnpm).not.toHaveBeenCalled()
})
it('refuses a mismatched database ID, name, API error or redirect and redacts diagnostics', async () => {
  for (const result of [
    { ...database, name: 'other' },
    { ...database, uuid: randomUUID() },
  ]) {
    request.mockResolvedValueOnce(Response.json({ success: true, result }))
    await expect(submit()).rejects.toThrow(/D1/)
  }
  request.mockRejectedValueOnce(new Error(env.SAMECOUCH_OWNER_EMAIL))
  await expect(submit()).rejects.toThrow(/^Could not verify the SameCouch D1 database\.$/)
  request.mockResolvedValueOnce(Response.redirect('https://other.invalid'))
  await expect(submit()).rejects.toThrow(/D1/)
  expect(pnpm).not.toHaveBeenCalled()
})
it('never uploads after migration failure and removes the private config', async () => {
  vi.mocked(pnpm).mockRejectedValueOnce(new Error('migration stopped'))
  await expect(submit()).rejects.toThrow('migration stopped')
  expect(pnpm).toHaveBeenCalledOnce()
  const args = vi.mocked(pnpm).mock.calls[0]![0]
  await expect(stat(args[args.indexOf('--config') + 1]!)).rejects.toMatchObject({ code: 'ENOENT' })
})
it('leaves the Access-only configuration intact without D1 and never passes the new secrets', async () => {
  await submit({ SAMECOUCH_AUTH_MODE: '', SAMECOUCH_ACCESS_AUD: 'a'.repeat(64) })
  expect(request).not.toHaveBeenCalled()
  expect(checkAdmin).not.toHaveBeenCalled()
  expect(pnpm).toHaveBeenCalledOnce()
  const [args, child] = vi.mocked(pnpm).mock.calls[0]!
  expect(args).toContain('SAMECOUCH_AUTH_MODE:access')
  expect(args).not.toContain('migrations')
  expect(child).not.toHaveProperty('SAMECOUCH_GOOGLE_CLIENT_SECRET')
  expect(child).not.toHaveProperty('SAMECOUCH_ALLOWED_EMAILS')
})

it.each([
  { SAMECOUCH_D1_ID: 'invalid' },
  { CLOUDFLARE_ACCOUNT_ID: 'invalid' },
  { CLOUDFLARE_API_TOKEN: 'invalid token' },
  { SAMECOUCH_D1_TOKEN: ' ' },
  { SAMECOUCH_OWNER_EMAIL: '*@example.invalid' },
  { SAMECOUCH_ADMIN_AUD: 'invalid' },
  { SAMECOUCH_GOOGLE_CLIENT_ID: 'invalid' },
  { SAMECOUCH_GOOGLE_CLIENT_SECRET: 'invalid' },
])('stops on malformed hybrid settings before requesting D1 metadata %#', async (change) => {
  await expect(submit(change)).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  expect(pnpm).not.toHaveBeenCalled()
})

it('keeps credentials out of a local dry run and bypasses production checks', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await deploy(['worker', '--dry-run'], env)
    expect(request).not.toHaveBeenCalled()
    expect(checkAdmin).not.toHaveBeenCalled()
    expect(pnpm).toHaveBeenCalledOnce()
    const [args, child] = vi.mocked(pnpm).mock.calls[0]!
    expect(args).toContain('--dry-run')
    for (const name of Object.keys(env))
      if (name.startsWith('CLOUDFLARE_') || /(_TOKEN|_SECRET|_AUD|_EMAILS?)$/.test(name))
        expect(child).not.toHaveProperty(name)
  } finally {
    log.mockRestore()
  }
})
