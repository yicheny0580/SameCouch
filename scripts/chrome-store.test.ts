import { expect, it } from 'vitest'
import { submitForReview } from './chrome-store'

const credentials = { publisher: 'test-id', item: 'b'.repeat(32), token: 'example' }
const archive = new Uint8Array([80, 75, 3, 4])
const item = {
  name: 'publishers/test-id/items/' + credentials.item,
  itemId: credentials.item,
}
const channel = (crxVersion: string) => ({
  state: 'PUBLISHED',
  distributionChannels: [{ crxVersion }],
})
const status = { ...item, publishedItemRevisionStatus: channel('0.9.12') }
const uploaded = { ...item, uploadState: 'SUCCEEDED', crxVersion: '0.10.0' }
const review = { ...item, state: 'PENDING_REVIEW' }

function simulate(responses: object[], config = credentials) {
  const calls: { url: string; init?: RequestInit }[] = []
  const run = () =>
    submitForReview(config, '0.10.0', archive, async (url, init) => {
      calls.push({ url: String(url), init })
      const reply = responses.shift()
      if (!reply) throw Error('Unexpected Store request')
      return reply instanceof Response ? reply : Response.json(reply)
    })
  return { run, calls }
}

it('checks the published item, uploads the exact ZIP and requests staged review only', async () => {
  const { run, calls } = simulate([status, uploaded, review])
  expect(await run()).toBe('PENDING_REVIEW')
  const base = 'https://chromewebstore.googleapis.com'
  const path = '/v2/' + item.name + ':'
  expect(calls.map(({ url, init }) => [init?.method, url])).toEqual([
    ['GET', base + path + 'fetchStatus'],
    ['POST', base + '/upload' + path + 'upload'],
    ['POST', base + path + 'publish'],
  ])
  expect(calls.every((call) => call.init?.redirect === 'error')).toBe(true)
  expect(calls[1]!.init?.body).toEqual(archive)
  expect(JSON.parse(String(calls[2]!.init?.body))).toEqual({
    publishType: 'STAGED_PUBLISH',
    skipReview: false,
    blockOnWarnings: true,
  })
})

it.each([
  { submittedItemRevisionStatus: { state: 'PENDING_REVIEW' } },
  { submittedItemRevisionStatus: { state: 'STAGED' } },
  { takenDown: true },
  { warned: true },
  { lastAsyncUploadState: 'IN_PROGRESS' },
  { publishedItemRevisionStatus: undefined },
  { publishedItemRevisionStatus: channel('0.10') },
  { publishedItemRevisionStatus: channel('0.10.0.1') },
  { publishedItemRevisionStatus: channel('unavailable') },
  { itemId: 'other' },
])('leaves a blocked or mismatched listing untouched for %j', async (fields) => {
  const { run, calls } = simulate([{ ...status, ...fields }])
  await expect(run()).rejects.toThrow()
  expect(calls).toHaveLength(1)
})

it('rejects an invalid publisher before requesting an item', async () => {
  const { run, calls } = simulate([], { ...credentials, publisher: '../unknown' })
  await expect(run()).rejects.toThrow(/configuration/)
  expect(calls).toHaveLength(0)
})

it.each([
  { ...uploaded, uploadState: 'IN_PROGRESS' },
  { ...uploaded, uploadState: 'FAILED' },
  { ...uploaded, crxVersion: '0.9.1' },
  { ...uploaded, name: 'unknown' },
])('does not submit on an unverified upload %j', async (result) => {
  const { run, calls } = simulate([status, result])
  await expect(run()).rejects.toThrow()
  expect(calls).toHaveLength(2)
})

it('never retries a failed write or echoes provider details', async () => {
  const { run, calls } = simulate([
    status,
    uploaded,
    new Response('private details', { status: 409 }),
  ])
  await expect(run()).rejects.toThrow(/^Store publish failed \(409\)\. Inspect the dashboard\.$/)
  expect(calls).toHaveLength(3)
})
