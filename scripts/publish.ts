// This job checks out the exact trunk commit and installs no dependencies.
// Create a draft first. Only publish after GitHub confirms every asset digest.
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { digest, verifyBundle, zipName } from './bundle.ts'
import { requireMain } from './ci-targets.ts'

interface Asset {
  name: string
  digest: string
}
interface Release {
  id: number
  tag_name: string
  target_commitish: string
  draft: boolean
  body: string
  assets: Asset[]
}
interface Plan {
  repo: string
  version: string
  sha: string
  notes: string
  assets: Map<string, Uint8Array>
}
type Call = (
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  data?: Uint8Array | object,
) => Promise<unknown>

function github(repo: string, token: string): Call {
  assert(/^[\w.-]+\/[\w.-]+$/.test(repo) && token, 'GitHub release credentials missing')
  return async (method, path, data) => {
    const binary = data instanceof Uint8Array
    const domain = binary ? 'uploads.github.com' : 'api.github.com'
    const response = await fetch('https://' + domain + '/repos/' + repo + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'SameCouch-release',
        'Content-Type': binary ? 'application/octet-stream' : 'application/json',
      },
      body: binary ? new Uint8Array(data) : JSON.stringify(data),
    })
    if (!response.ok)
      throw new Error('GitHub ' + method + ' ' + path + ' failed (' + response.status + ').')
    return response.json()
  }
}

export async function publish(plan: Plan, api: Call, checkMain: () => void) {
  const { sha, version, assets, notes, repo } = plan
  const tag = 'v' + version
  const refs = async () => {
    const found = (await api('GET', '/git/matching-refs/tags/' + tag)) as {
      ref: string
      object: { sha: string }
    }[]
    return found.find((row) => row.ref === 'refs/tags/' + tag)?.object.sha
  }
  const target = await refs()
  assert(!target || target === sha, 'This tag points to another commit')
  let release: Release | undefined
  for (let page = 1; !release; page++) {
    const batch = (await api('GET', '/releases?per_page=100&page=' + page)) as Release[]
    release = batch.find((row) => row.tag_name === tag)
    if (batch.length < 100) break
  }
  if (!release) {
    assert(!target, 'Existing tag has no matching release')
    checkMain()
    release = (await api('POST', '/releases', {
      tag_name: tag,
      name: 'SameCouch ' + version,
      target_commitish: sha,
      body: notes,
      draft: true,
    })) as Release
  }
  const id = release.id
  assert(Number.isSafeInteger(id) && id > 0, 'Missing release ID')
  function missing(row: Release) {
    assert(
      row.tag_name === tag && row.target_commitish === sha && row.id === id,
      'Mismatched release',
    )
    assert(row.body.replaceAll('\r\n', '\n').trim() === notes.trim(), 'Release notes changed')
    const remaining = new Map(assets)
    for (const asset of row.assets) {
      const bytes = remaining.get(asset.name)
      assert(
        bytes && asset.digest === 'sha256:' + digest(bytes),
        'Unexpected or changed release asset',
      )
      remaining.delete(asset.name)
    }
    return remaining
  }
  const path = '/releases/' + id
  const pending = missing(release)
  if (release.draft) {
    for (const [name, data] of pending) {
      checkMain()
      await api('POST', path + '/assets?name=' + encodeURIComponent(name), data)
    }
    release = (await api('GET', path)) as Release
    assert.equal(missing(release).size, 0, 'Incomplete upload')
    assert(release.draft, 'Draft changed during upload')
    checkMain()
    release = (await api('PATCH', path, { draft: false, make_latest: 'true' })) as Release
  }
  assert(
    !release.draft && missing(release).size === 0 && (await refs()) === sha,
    'Release verification failed',
  )
  return 'https://github.com/' + repo + '/releases/tag/' + tag
}

if (import.meta.main) {
  const env = process.env
  const version = env.RELEASE_VERSION ?? ''
  const archive = zipName(version, 'store')
  const sha = env.GITHUB_SHA ?? ''
  const files = await verifyBundle(
    resolve('artifacts/store'),
    'store',
    version,
    sha,
    env.BUNDLE_DIGEST ?? '',
  )
  const changes = files.get('Release-notes.md')
  assert(changes?.length, 'No release notes')
  const repo = env.GITHUB_REPOSITORY ?? ''
  const notes =
    Buffer.from(changes).toString().trim() +
    '\n\nThe hosted beta requires an approved email. ' +
    'This GitHub download is separate from Chrome Web Store review.\n\n' +
    '[Source and installation](https://github.com/' +
    repo +
    '/tree/v' +
    version +
    ') · ' +
    '[Source revision](https://github.com/' +
    repo +
    '/commit/' +
    sha +
    ')'
  const assets = new Map(
    [archive, archive + '.sha256', 'LICENSE'].map((name) => [name, files.get(name)!]),
  )
  if (process.argv[2] === '--verify') console.log('Verified release inputs for ' + version)
  else if (process.argv[2] === '--publish') {
    const url = await publish(
      { repo, version, sha, notes, assets },
      github(repo, env.GH_TOKEN ?? ''),
      () => requireMain(),
    )
    console.log('Verified release ' + url)
  } else throw new Error('Choose --verify or --publish.')
}
