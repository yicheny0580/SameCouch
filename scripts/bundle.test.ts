import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { digest, manifest, verifyBundle, zipName } from './bundle'
import { validateArchive } from './artifacts'
import { zipSync } from 'fflate'

const version = '1.2.3'
const sha = 'a'.repeat(40)
const name = zipName(version, 'store')
const bytes = Buffer.from('example')
const license = Buffer.from('test license')
function inputs() {
  return new Map([
    [name, bytes],
    [name + '.sha256', Buffer.from(digest(bytes) + '  ' + name + '\n')],
    ['worker/index.js', bytes],
    ['LICENSE', license],
    ['pages/LICENSE.txt', license],
    ['pages/index.html', bytes],
    ['pages/couch.svg', bytes],
    ['pages/_headers', bytes],
    ['pages/_redirects', bytes],
    ['pages/privacy.html', bytes],
    ['pages/assets/style-WHfoo.css', bytes],
  ])
}

it.each(['', '0.0.0', 'v1.0.0', '1..0', '65536.0.0', '1.02.3', '../release', '1.0.0-rc'])(
  'rejects unsafe or invalid release version %s',
  (version) => {
    expect(() => zipName(version, 'store')).toThrow()
  },
)

it('does not release a preview or any file outside the shipping set', () => {
  const data = inputs()
  expect(() => manifest(data, 'preview', version, sha)).toThrow(/Missing/)
  for (const other of [
    '.env',
    'pages/assets/a.js.map',
    'worker/config.json',
    'worker/index.js.map',
    'pages/access.json',
    'extension/background.js',
  ]) {
    data.set(other, bytes)
    expect(() => manifest(data, 'store', version, sha)).toThrow(/Unexpected/)
    data.delete(other)
  }
  data.delete('pages/_headers')
  expect(() => manifest(data, 'store', version, sha)).toThrow(/Missing/)
})

describe('CI handoff', () => {
  let folder: string
  let expected: string
  beforeEach(async () => {
    folder = await mkdtemp(resolve(tmpdir(), 'samecouch-bundle-'))
    const files = inputs()
    const record = manifest(files, 'store', version, sha)
    expected = digest(record)
    files.set('build.json', Buffer.from(record))
    for (const [file, data] of files) {
      const path = resolve(folder, file)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, data)
    }
  })
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })
  const verify = () => verifyBundle(folder, 'store', version, sha, expected)
  it('accepts only the original job manifest, version, commit and bytes', async () => {
    expect((await verify()).get(name)).toEqual(bytes)
    await expect(verifyBundle(folder, 'store', version, 'e'.repeat(40), expected)).rejects.toThrow(
      /revision/,
    )
    await expect(verifyBundle(folder, 'store', version, sha, '')).rejects.toThrow(/manifest/)
    await writeFile(resolve(folder, 'worker/index.js'), 'changed')
    await expect(verify()).rejects.toThrow(/revision/)
    const updated = inputs()
    updated.set('worker/index.js', Buffer.from('changed'))
    await writeFile(resolve(folder, 'build.json'), manifest(updated, 'store', version, sha))
    await expect(verify()).rejects.toThrow(/manifest/)
  })
  it('blocks extra links and changed sidecars', async () => {
    await writeFile(resolve(folder, name + '.sha256'), 'wrong')
    await expect(verify()).rejects.toThrow(/checksum/)
    await symlink(resolve(folder, name), resolve(folder, 'alias'))
    await expect(verify()).rejects.toThrow(/symlinks/)
  })
  it('rereads the final ZIP, files and digest before distributing it', async () => {
    const zipped = zipSync({ 'manifest.json': bytes })
    await writeFile(resolve(folder, name), zipped)
    const entries = new Map([['manifest.json', bytes]])
    await expect(validateArchive(folder, name, entries)).rejects.toThrow(/checksum/)
    await writeFile(resolve(folder, name + '.sha256'), digest(zipped) + '  ' + name + '\n')
    await validateArchive(folder, name, entries)
    await expect(validateArchive(folder, name, entries, 'bad')).rejects.toThrow(/recorded/)
  })
})
