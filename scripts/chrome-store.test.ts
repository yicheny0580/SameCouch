import { expect, it } from 'vitest'
import { fetchStoreStatus, submitForReview } from './chrome-store'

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

it('checks the published item, uploads the exact ZIP and publishes only after Google approval', async () => {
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
    publishType: 'DEFAULT_PUBLISH',
    skipReview: false,
    blockOnWarnings: true,
  })
})

it.each([
  { submittedItemRevisionStatus: { state: 'PENDING_REVIEW' } },
  { submittedItemRevisionStatus: { state: 'REJECTED' } },
  { submittedItemRevisionStatus: { state: 'STAGED' } },
  { takenDown: true },
  { warned: true },
  { lastAsyncUploadState: 'IN_PROGRESS' },
  { publishedItemRevisionStatus: undefined },
  { publishedItemRevisionStatus: channel('0.10') },
  { publishedItemRevisionStatus: channel('0.10.0') },
  { publishedItemRevisionStatus: channel('0.10.0.0') },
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

it('accepts immediate approval and refuses a staged result without another write', async () => {
  const approved = simulate([status, uploaded, { ...item, state: 'PUBLISHED' }])
  expect(await approved.run()).toBe('PUBLISHED')
  const held = simulate([status, uploaded, { ...item, state: 'STAGED' }])
  await expect(held.run()).rejects.toThrow(/review state/)
  expect(held.calls).toHaveLength(3)
})

it('shows both versions during review with exactly one read and no private metadata', async () => {
  const methods: string[] = []
  const lines = await fetchStoreStatus(credentials, async (url, init) => {
    methods.push(String(init?.method))
    expect(String(url)).toBe(
      'https://chromewebstore.googleapis.com/v2/' + item.name + ':fetchStatus',
    )
    expect(init?.body).toBeUndefined()
    expect(init?.redirect).toBe('error')
    return Response.json({
      ...status,
      submittedItemRevisionStatus: { ...channel('0.10.0'), state: 'PENDING_REVIEW' },
      details: 'private details',
    })
  })
  expect(methods).toEqual(['GET'])
  expect(lines).toEqual(['Published 0.9.12 (PUBLISHED)', 'Submission 0.10.0 (PENDING_REVIEW)'])
})

it('reports an empty queue, policy issues and unfinished uploads without writing', async () => {
  const lines = await fetchStoreStatus(credentials, async () =>
    Response.json({
      ...status,
      warned: true,
      takenDown: true,
      lastAsyncUploadState: 'IN_PROGRESS',
    }),
  )
  expect(lines).toEqual([
    'Published 0.9.12 (PUBLISHED)',
    'No submission',
    'Last upload IN_PROGRESS',
    'Policy warning',
    'Item taken down',
  ])
})

it.each([
  { name: 'unexpected' },
  { submittedItemRevisionStatus: { state: 'private details' } },
  { publishedItemRevisionStatus: channel('private details') },
  { lastAsyncUploadState: 'private details' },
])('rejects invalid Store status, excluding provider details from logs', async (fields) => {
  await expect(
    fetchStoreStatus(credentials, async () => Response.json({ ...status, ...fields })),
  ).rejects.toThrow(/^Unexpected Store/)
})

it('does not print malformed Google responses', async () => {
  await expect(
    fetchStoreStatus(credentials, async () => new Response('private details')),
  ).rejects.toThrow(/^Invalid Store response$/)
})
