import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterEach, expect, it } from 'vitest'

// Exercise the hosted code path in workerd using Cloudflare's Access simulator.
// This test never enables the loopback exception or contacts a real tenant.
const hostname = 'relay.example.invalid'
const audience = 'a'.repeat(64)
const member = 'viewer@example.invalid'
const site = 'https://' + hostname
const id = 'A'.repeat(43)
const origin = 'chrome-extension://' + 'c'.repeat(32)
const exp = Math.floor(Date.now() / 1000) + 3600
const headers = {
  'Cf-Access-Jwt-Assertion': 'fixture.' + btoa(JSON.stringify({ exp })) + '.fixture',
  'Cf-Access-Authenticated-User-Email': member,
}
// CI also runs these cases against the exact Wrangler output that it deploys.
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
let runtime: Miniflare | undefined
afterEach(async () => {
  await runtime?.dispose()
  runtime = undefined
})

function hosted(email: string) {
  const binding = JSON.stringify({
    hostname,
    audience,
    emails: [member],
    listing: 'd'.repeat(32),
    revision: 'e'.repeat(64),
  })
  runtime = new Miniflare({
    enableDevRegistry: false,
    logRequests: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'hosted-test',
          compatibilityDate: '2026-04-08',
          manifest: {
            mainModule: 'index.js',
            modules: { 'index.js': { type: 'esm', contents: bundle } },
          },
          env: {
            SAMECOUCH_ACCESS: { type: 'text', value: binding },
            ROOMS: { type: 'durable-object', worker: 'hosted-test', exportName: 'Room' },
          },
          exports: { Room: { type: 'durable-object', storage: 'sqlite' } },
          access: { dev: { aud: audience, identity: { email } } },
        },
      },
    ],
  })
  return runtime
}

it('admits the verified owner through the hosted Worker and actual Durable Objects', async () => {
  const mf = hosted(member)
  const result = await mf.dispatchFetch(site + '/v1/sign-in', { headers })
  expect(result.status).toBe(200)
  const page = await result.text()
  expect(page).toContain('Signed in to SameCouch')
  expect(page).not.toContain('toolbar')
  async function open(path: string, kind: string) {
    const result = await mf.dispatchFetch(site + path, {
      headers: { ...headers, Origin: origin, Upgrade: 'websocket' },
    })
    expect(result.status).toBe(101)
    const ws = result.webSocket!
    const first = new Promise<string>((resolve, reject) => {
      ws.addEventListener('message', (event) => resolve(String(event.data)), { once: true })
      ws.addEventListener('close', () => reject(new Error('No initial frame')), { once: true })
    })
    ws.accept()
    const data = await first
    expect(data === 'ready' ? data : JSON.parse(data).type).toBe(kind)
    return ws
  }
  await open('/v1/session', 'ready')
  const room = await open('/v1/rooms/' + id, 'challenge')
  const offer = await open('/v1/pair/' + id + '/offer', 'ready')
  const request = await open('/v1/pair/' + id + '/request', 'ready')
  for (const socket of [room, offer, request]) socket.close()
})

it('rejects a valid identity missing from the new list even with an old email header', async () => {
  const mf = hosted('removed@example.invalid')
  for (const path of [
    '/v1/sign-in',
    '/v1/session',
    '/v1/rooms/' + id,
    '/v1/pair/' + id + '/offer',
    '/v1/pair/' + id + '/request',
  ]) {
    const result = await mf.dispatchFetch(site + path, {
      headers: { ...headers, Origin: origin, Upgrade: 'websocket' },
    })
    expect(result.status).toBe(403)
    expect(result.webSocket).toBeNull()
  }
})
