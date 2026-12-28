import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare, type RequestInit } from 'miniflare'
import { unstable_splitSqlQuery } from 'wrangler'
import { fakeGoogle } from './fake-google'

const hostname = 'relay.example.invalid'
export const owner = 'owner@example.invalid'
export const site = 'https://' + hostname
const audience = 'a'.repeat(64)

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

export async function localIdentity(adminEmail?: string, https = false) {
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
    host: '127.0.0.1',
    https,
    cf: false,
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
  function request(path: string, init?: RequestInit) {
    return mf.dispatchFetch(site + path, { ...init, redirect: 'manual' })
  }

  try {
    const db = await mf.getD1Database('MEMBERS', name)
    await db.batch(migrations.map((sql) => db.prepare(sql)))
    return { mf, db, google, request }
  } catch (error) {
    await mf.dispose()
    throw error
  }
}
