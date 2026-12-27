// Node built-ins only. The publisher runs this check with no dependency install.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { resolve, relative, sep } from 'node:path'

export async function filesAt(folder: string) {
  const result = new Map<string, Uint8Array>()
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    assert(!entry.isSymbolicLink(), 'Builds must not contain symlinks')
    if (entry.isDirectory()) continue
    const path = resolve(entry.parentPath, entry.name)
    const key = relative(folder, path).split(sep).join('/')
    assert(!key.startsWith('.') && !key.includes('/.') && entry.isFile(), 'Unexpected file ' + key)
    result.set(key, await readFile(path))
  }
  return new Map([...result].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}
export type Flavor = 'preview' | 'store'
type Files = Awaited<ReturnType<typeof filesAt>>

export function digest(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function zipName(version: string, flavor: Flavor) {
  assert(
    /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version),
    'Expected a release version',
  )
  assert(
    version !== '0.0.0' && version.split('.').every((n) => Number(n) <= 65535),
    'Invalid Chrome version',
  )
  return 'SameCouch-' + version + (flavor === 'preview' ? '-preview' : '') + '.zip'
}

export function manifest(files: Files, flavor: Flavor, version: string, sha: string) {
  assert(/^[0-9a-f]{40}$/.test(sha), 'Invalid source revision')
  const archive = zipName(version, flavor)
  const keys = [
    archive,
    archive + '.sha256',
    'LICENSE',
    'worker/index.js',
    'pages/index.html',
    'pages/_headers',
    'pages/_redirects',
    'pages/privacy.html',
    'pages/LICENSE.txt',
    'pages/couch.svg',
  ]
  for (const name of keys) assert(files.get(name)?.length, 'Missing bundle file ' + name)
  assert.equal(
    Buffer.from(files.get(archive + '.sha256')!).toString(),
    digest(files.get(archive)!) + '  ' + archive + '\n',
    'Archive checksum differs',
  )
  assert(
    Buffer.from(files.get('LICENSE')!).equals(files.get('pages/LICENSE.txt')!),
    'License mismatch',
  )
  const entries = [...files.keys()].sort().map((name) => {
    assert(
      keys.includes(name) ||
        /^pages\/assets\/[\w.-]+\.(?:js|css)$/.test(name) ||
        (flavor === 'store' && name === 'Release-notes.md'),
      'Unexpected bundle file ' + name,
    )
    return [name, digest(files.get(name)!)]
  })
  return (
    JSON.stringify({ version, flavor, sha, files: Object.fromEntries(entries) }, null, 2) + '\n'
  )
}

export async function verifyBundle(
  directory: string,
  flavor: Flavor,
  version: string,
  sha: string,
  expected: string,
) {
  const files = await filesAt(directory)
  const record = files.get('build.json')
  assert(
    record && /^[a-f0-9]{64}$/.test(expected) && digest(record) === expected,
    'Wrong artifact or build manifest',
  )
  files.delete('build.json')
  assert.equal(
    Buffer.from(record).toString(),
    manifest(files, flavor, version, sha),
    'Build contents or source revision differ',
  )
  return files
}
