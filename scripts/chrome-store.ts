// Only Node built-ins run with the short-lived Store credential.
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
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

function storeApi({ publisher, item, token }: Credentials, request: typeof fetch) {
  assert(
    /^[a-z0-9_-]{1,128}$/i.test(publisher) && /^[a-p]{32}$/.test(item) && token,
    'Missing Store configuration',
  )
  const name = 'publishers/' + publisher + '/items/' + item
  return async function api<T>(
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
    const result = (await response.json().catch(() => {
      throw new Error('Invalid Store response')
    })) as T & { name: string; itemId: string }
    assert(result?.name === name && result.itemId === item, 'Unexpected Store item')
    return result
  }
}

// Public Actions logs include only known state names and numeric extension versions.
function revisionLine(label: string, revision: Revision) {
  const { state, distributionChannels = [] } = revision
  assert(
    state &&
      [
        'PENDING_REVIEW',
        'STAGED',
        'PUBLISHED',
        'PUBLISHED_TO_TESTERS',
        'REJECTED',
        'CANCELLED',
      ].includes(state),
    'Unexpected Store state',
  )
  const versions = distributionChannels.map(({ crxVersion }) => {
    assert(
      typeof crxVersion === 'string' && /^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(crxVersion),
      'Unexpected Store version',
    )
    return crxVersion
  })
  return [label, ...new Set(versions), '(' + state + ')'].join(' ')
}

export async function fetchStoreStatus(credentials: Credentials, request = fetch) {
  const api = storeApi(credentials, request)
  const {
    publishedItemRevisionStatus: live,
    submittedItemRevisionStatus: queue,
    lastAsyncUploadState: upload,
    warned,
    takenDown,
  } = await api<Status>('fetchStatus')
  const lines = [
    live ? revisionLine('Published', live) : 'No published revision',
    queue ? revisionLine('Submission', queue) : 'No submission',
  ]
  if (upload) {
    assert(
      ['SUCCEEDED', 'IN_PROGRESS', 'FAILED', 'NOT_FOUND'].includes(upload),
      'Unexpected Store upload state',
    )
    lines.push('Last upload ' + upload)
  }
  if (warned) lines.push('Policy warning')
  if (takenDown) lines.push('Item taken down')
  return lines
}

function eligibleRelease(status: Status, version: string) {
  const published = status.publishedItemRevisionStatus
  assert(!status.warned && !status.takenDown, 'Resolve Store policy issues first')
  assert(!status.submittedItemRevisionStatus, 'A submission already exists. Check the dashboard.')
  assert(
    published?.state === 'PUBLISHED' && published.distributionChannels?.length,
    'Updates require a published item',
  )
  assert(
    published.distributionChannels.every((channel) => older(channel.crxVersion ?? '', version)),
    'A higher version is required',
  )
  return published
}

const unconfirmed = 'Upload version unconfirmed. Inspect the dashboard before submitting.'

// An asynchronous upload has no draft version in fetchStatus. Google reports
// only the latest async result for this item, which can be up to 24 hours old.
async function waitForUpload(before: Status, version: string, read: () => Promise<Status>) {
  let priorSuccess = before.lastAsyncUploadState === 'SUCCEEDED'
  const deadline = Date.now() + 90_000
  for (let attempt = 0; attempt < 18; attempt++) {
    if (attempt) await delay(5_000)
    if (Date.now() >= deadline) break
    const status = await read()
    if (Date.now() >= deadline) break
    assert(
      isDeepStrictEqual(eligibleRelease(status, version), before.publishedItemRevisionStatus),
      'The published release changed while uploading. Inspect the dashboard.',
    )
    const state = status.lastAsyncUploadState
    if (state === 'IN_PROGRESS') priorSuccess = false
    else if (state === 'SUCCEEDED') {
      if (!priorSuccess) return
    } else if (state !== undefined) throw new Error(unconfirmed)
  }
  throw new Error(unconfirmed)
}

export async function submitForReview(
  credentials: Credentials,
  version: string,
  archive: Uint8Array,
  request = fetch,
) {
  zipName(version, 'store')
  assert(archive.length, 'Missing release archive')
  const api = storeApi(credentials, request)
  const status = await api<Status>('fetchStatus')
  eligibleRelease(status, version)
  assert(
    status.lastAsyncUploadState === undefined || status.lastAsyncUploadState === 'SUCCEEDED',
    'Inspect the previous Store upload',
  )
  const upload = await api<{ uploadState: string; crxVersion?: string }>('upload', archive)
  if (upload.uploadState === 'IN_PROGRESS') {
    assert(upload.crxVersion === undefined || upload.crxVersion === version, unconfirmed)
    await waitForUpload(status, version, () => api<Status>('fetchStatus'))
  } else {
    assert(upload.uploadState === 'SUCCEEDED' && upload.crxVersion === version, unconfirmed)
  }
  const review = await api<{ state: string }>('publish', {
    publishType: 'DEFAULT_PUBLISH',
    skipReview: false,
    blockOnWarnings: true,
  })
  assert(
    review.state === 'PENDING_REVIEW' || review.state === 'PUBLISHED',
    'Unexpected review state. Inspect the dashboard.',
  )
  return review.state
}

if (import.meta.main) {
  const env = process.env
  assert(
    env.RUNNER_TEMP &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_EVENT_NAME === 'workflow_dispatch',
    'Use the main Store workflow',
  )
  const credentials = {
    publisher: env.CWS_PUBLISHER_ID ?? '',
    item: env.SAMECOUCH_EXTENSION_ID ?? '',
    token: env.CWS_TOKEN ?? '',
  }
  if (env.STORE_OPERATION === 'status') {
    console.log((await fetchStoreStatus(credentials)).join('\n'))
  } else {
    assert(env.STORE_OPERATION === 'submit', 'Expected an explicit Store submission')
    const version = env.VERSION ?? ''
    const archive = await readFile(
      resolve(env.RUNNER_TEMP, 'store-release', zipName(version, 'store')),
    )
    const state = await submitForReview(credentials, version, archive)
    console.log('Chrome Web Store ' + version + ' ' + state)
  }
}
