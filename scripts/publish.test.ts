import { expect, it, vi } from 'vitest'
import { digest } from './bundle'
import { publish } from './publish'

const sha = 'a'.repeat(40)
const files = new Map([
  ['app.zip', Buffer.from('binary')],
  ['app.zip.sha256', Buffer.from('sum')],
])
const plan = { repo: 'local/app', version: '1.2.3', sha, notes: 'Fix playback', assets: files }

function github() {
  let ref: string | undefined
  let draft:
    | {
        id: number
        tag_name: string
        target_commitish: string
        draft: boolean
        body: string
        assets: { name: string; digest: string }[]
      }
    | undefined
  const writes: string[] = []
  const options = { drop: false }
  const api: Parameters<typeof publish>[1] = async (method, path, body) => {
    if (method === 'GET') {
      if (path.startsWith('/git/'))
        return ref ? [{ ref: 'refs/tags/v1.2.3', object: { sha: ref } }] : []
      if (path === '/releases/8') return draft
      return draft ? [draft] : []
    }
    writes.push(method + ' ' + path)
    if (method === 'POST' && path === '/releases') {
      expect(body).toMatchObject({
        draft: true,
        tag_name: 'v1.2.3',
        target_commitish: sha,
        body: plan.notes,
      })
      draft = {
        id: 8,
        draft: true,
        tag_name: 'v1.2.3',
        target_commitish: sha,
        body: plan.notes,
        assets: [],
      }
    } else if (method === 'POST' && body instanceof Uint8Array && !options.drop) {
      draft!.assets.push({ name: path.split('=')[1]!, digest: 'sha256:' + digest(body) })
    } else if (method === 'PATCH') {
      expect(draft!.assets).toHaveLength(files.size)
      expect(body).toMatchObject({ draft: false })
      draft!.draft = false
      ref = sha
    }
    return draft
  }
  const check = vi.fn()
  return {
    call: () => publish(plan, api, check),
    writes,
    check,
    options,
    release: () => draft!,
    setRef: (value: string) => (ref = value),
  }
}

it('verifies a draft, publishes exactly once and makes an identical retry read-only', async () => {
  const gh = github()
  expect(await gh.call()).toBe('https://github.com/local/app/releases/tag/v1.2.3')
  expect(gh.writes).toEqual([
    'POST /releases',
    'POST /releases/8/assets?name=app.zip',
    'POST /releases/8/assets?name=app.zip.sha256',
    'PATCH /releases/8',
  ])
  expect(gh.check).toHaveBeenCalledTimes(4)
  await gh.call()
  expect(gh.writes).toHaveLength(4)
})

it('resumes after a stale trunk check without overwriting any release asset', async () => {
  const gh = github()
  gh.check
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {
      throw Error('stale')
    })
  await expect(gh.call()).rejects.toThrow(/stale/)
  expect(gh.release().draft).toBe(true)
  expect(gh.release().assets).toHaveLength(1)
  await gh.call()
  expect(gh.writes).toHaveLength(4)
  expect(gh.release().draft).toBe(false)
})

it('fails closed on an existing tag or unexpected bytes', async () => {
  const gh = github()
  gh.setRef('b'.repeat(40))
  await expect(gh.call()).rejects.toThrow(/another commit/)
  expect(gh.writes).toHaveLength(0)
  const other = github()
  await other.call()
  other.release().assets[0]!.digest = 'changed'
  await expect(other.call()).rejects.toThrow(/changed/)
  expect(other.writes).toHaveLength(4)
})
it('keeps incomplete uploads unpublished', async () => {
  const gh = github()
  gh.options.drop = true
  await expect(gh.call()).rejects.toThrow(/Incomplete/)
  expect(gh.release().draft).toBe(true)
})

it('does not repoint or overwrite a draft left behind by an older main commit', async () => {
  const gh = github()
  gh.options.drop = true
  await expect(gh.call()).rejects.toThrow(/Incomplete/)
  const count = gh.writes.length
  gh.release().target_commitish = 'c'.repeat(40)
  gh.options.drop = false
  await expect(gh.call()).rejects.toThrow(/Mismatched release/)
  expect(gh.writes).toHaveLength(count)
  expect(gh.release().draft).toBe(true)
})
