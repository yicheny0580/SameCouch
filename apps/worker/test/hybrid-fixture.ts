import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare, type RequestInit, type Response } from 'miniflare'
import { expect, onTestFinished } from 'vitest'
import { unstable_splitSqlQuery } from 'wrangler'
import { fakeGoogle } from './fake-google'

const hostname = 'relay.example.invalid'
export const owner = 'owner@example.invalid'
export const site = 'https://' + hostname
const audience = 'a'.repeat(64)
export const origin = 'chrome-extension://' + 'c'.repeat(32)

// Exercise the same module and migrations that ship, with no live bindings.
const bundle =
  process.env.SAMECOUCH_TEST_WORKER_DIST === '1'
    ? await readFile(resolve(import.meta.dirname, '../dist/index.js'), 'utf8')
    : (
        await build({
          entryPoints: [resolve(import.meta.dirname, '../src/index.ts')],
          bundle: true,
          write: false,
          format: 'esm',
          target: 'es2023',
          external: ['cloudflare:workers'],
        })
      ).outputFiles[0]!.text
const directory = resolve(import.meta.dirname, '../migrations')
const migrations: string[] = []
for (const file of (await readdir(directory)).sort()) {
  if (file.endsWith('.sql'))
    migrations.push(...unstable_splitSqlQuery(await readFile(resolve(directory, file), 'utf8')))
}

export function cookie(response: Response, name = '__Host-sc-session') {
  return (
    response.headers
      .getSetCookie()
      .find((line) => line.startsWith(name + '=') && !line.startsWith(name + '=;'))
      ?.split(';')[0] ?? ''
  )
}

export async function hybrid(adminEmail?: string) {
  const google = fakeGoogle()
  const identity = JSON.stringify({
    hostname,
    owner,
    adminAudience: audience,
    listing: 'd'.repeat(32),
    clientId: google.clientId,
    clientSecret: google.clientSecret,
  })
  const name = 'hybrid-test'
  const mf = new Miniflare({
    enableDevRegistry: false,
    logRequests: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name,
          compatibilityDate: '2026-04-08',
          manifest: {
            mainModule: 'index.js',
            modules: { 'index.js': { type: 'esm', contents: bundle } },
          },
          env: {
            SAMECOUCH_AUTH_MODE: { type: 'text', value: 'hybrid' },
            SAMECOUCH_IDENTITY: { type: 'text', value: identity },
            MEMBERS: { type: 'd1', id: 'members' },
            ROOMS: { type: 'durable-object', worker: name, exportName: 'Room' },
          },
          exports: { Room: { type: 'durable-object', storage: 'sqlite' } },
          access: adminEmail
            ? { dev: { aud: audience, identity: { email: adminEmail } } }
            : undefined,
        },
        dev: { outboundService: google.outboundService },
      },
    ],
  })
  onTestFinished(() => mf.dispose())
  const db = await mf.getD1Database('MEMBERS', name)
  await db.batch(migrations.map((sql) => db.prepare(sql)))

  function request(path: string, init?: RequestInit) {
    return mf.dispatchFetch(site + path, { ...init, redirect: 'manual' })
  }

  function form(path: string, fields: string | Record<string, string>, session = '', from = site) {
    return request(path, {
      method: 'POST',
      headers: {
        Origin: from,
        Cookie: session,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: typeof fields === 'string' ? fields : new URLSearchParams(fields).toString(),
    })
  }

  type Account = Parameters<typeof google.callback>[1]
  async function begin(account: Account, extra = '') {
    const start = await request('/v1/sign-in', { headers: { Cookie: extra } })
    expect(start.status).toBe(302)
    const callback = new URL(google.callback(start.headers.get('Location')!, account))
    expect(callback.origin).toBe(site)
    expect(callback.pathname).toBe('/v1/auth/callback')
    const flow = cookie(start, '__Host-sc-google')
    expect(Boolean(flow)).toBe(true)
    const Cookie = [flow, extra].filter(Boolean).join('; ')
    return () => request(callback.pathname + callback.search, { headers: { Cookie } })
  }
  async function login(account: Account, extra?: string) {
    const finish = await begin(account, extra)
    return finish()
  }
  function socket(path: string, session = '', from = origin) {
    return request(path, { headers: { Cookie: session, Origin: from, Upgrade: 'websocket' } })
  }
  return { mf, db, request, form, begin, login, socket }
}
