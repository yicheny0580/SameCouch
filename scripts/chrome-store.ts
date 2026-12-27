// Only a verified release can reach this script. No third-party packages run
// with the short-lived Store credential.
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { zipName } from './bundle.ts'

interface Credentials {
  publisher: string
  item: string
  token: string
}

interface Revision {
  state?: string
  distributionChannels?: { crxVersion?: string }[]
}

interface Status {
  warned?: boolean
  takenDown?: boolean
  lastAsyncUploadState?: string
  submittedItemRevisionStatus?: Revision
  publishedItemRevisionStatus?: Revision
}

function older(existing: string, version: string) {
  // Chrome accepts one to four integer components and pads missing ones with zero.
  if (!/^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(existing)) return false
  const previous = existing.split('.').map(Number)
  if (previous.some((n) => n > 65535)) return false
  const next = version.split('.').map(Number)
  for (let i = 0; i < 4; i++) {
    const delta = (next[i] ?? 0) - (previous[i] ?? 0)
    if (delta) return delta > 0
  }
  return false
}

export async function submitForReview(
  { publisher, item, token }: Credentials,
  version: string,
  archive: Uint8Array,
  request = fetch,
) {
  zipName(version, 'store')
  assert(
    /^[a-z0-9_-]{1,128}$/i.test(publisher) && /^[a-p]{32}$/.test(item) && token,
    'Missing Store configuration',
  )
  assert(archive.length, 'Missing release archive')
  const name = 'publishers/' + publisher + '/items/' + item
  async function api<T>(
    operation: 'fetchStatus' | 'upload' | 'publish',
    body?: Uint8Array | object,
  ) {
    const binary = operation === 'upload'
    const url =
      'https://chromewebstore.googleapis.com' +
      (binary ? '/upload' : '') +
      '/v2/' +
      name +
      ':' +
      operation
    const response = await request(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(45_000),
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': binary ? 'application/zip' : 'application/json',
      },
      body: body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body),
    })
    if (!response.ok)
      throw new Error(
        'Store ' + operation + ' failed (' + response.status + '). Inspect the dashboard.',
      )
    const result = (await response.json()) as T & { name: string; itemId: string }
    assert(result.name === name && result.itemId === item, 'Unexpected Store item')
    return result
  }

  const status = await api<Status>('fetchStatus')
  const published = status.publishedItemRevisionStatus
  assert(!status.warned && !status.takenDown, 'Resolve Store policy issues first')
  assert(!status.submittedItemRevisionStatus, 'A submission already exists. Check the dashboard.')
  assert(
    !status.lastAsyncUploadState || status.lastAsyncUploadState === 'SUCCEEDED',
    'Inspect the previous Store upload',
  )
  assert(
    published?.state === 'PUBLISHED' && published.distributionChannels?.length,
    'Updates require a published item',
  )
  assert(
    published.distributionChannels.every((channel) => older(channel.crxVersion ?? '', version)),
    'A higher version is required',
  )
  const upload = await api<{ uploadState: string; crxVersion?: string }>('upload', archive)
  assert(
    upload.uploadState === 'SUCCEEDED' && upload.crxVersion === version,
    'Upload version unconfirmed. Inspect the dashboard before submitting.',
  )
  const review = await api<{ state: string }>('publish', {
    publishType: 'STAGED_PUBLISH',
    skipReview: false,
    blockOnWarnings: true,
  })
  assert(
    review.state === 'PENDING_REVIEW' || review.state === 'STAGED',
    'Unexpected review state. Inspect the dashboard.',
  )
  return review.state
}

if (import.meta.main) {
  const env = process.env
  const version = env.VERSION ?? ''
  assert(env.RUNNER_TEMP && env.GITHUB_REF === 'refs/heads/main', 'Use the main Store workflow')
  const archive = await readFile(
    resolve(env.RUNNER_TEMP, 'store-release', zipName(version, 'store')),
  )
  const state = await submitForReview(
    {
      publisher: env.CWS_PUBLISHER_ID ?? '',
      item: env.SAMECOUCH_EXTENSION_ID ?? '',
      token: env.CWS_TOKEN ?? '',
    },
    version,
    archive,
  )
  console.log('Chrome Web Store ' + version + ' ' + state)
}
