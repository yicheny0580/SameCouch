import { strict as assert } from 'node:assert'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { validateArchive, validateExtension, validatePages } from './artifacts'
import { digest, manifest, verifyBundle, zipName } from './bundle'
import { releaseConfig, root } from './release-config'
import workspace from '../package.json'

const [flavor] = process.argv.slice(2)
assert(
  process.argv.length === 3 && (flavor === 'preview' || flavor === 'store'),
  'Choose preview or store',
)
const version = workspace.version
const archive = zipName(version, flavor)
const sha = process.env.GITHUB_SHA ?? ''
const config = releaseConfig({ ...process.env, SAMECOUCH_BUILD: flavor })
assert(config.out && config.listing, 'Expected a configured build with a listing')
const output = resolve(root, 'artifacts/bundles', flavor)
const extension = await validateExtension(config)
await validateArchive(config.out, archive, extension)
const pages = await validatePages(config)
const worker = 'worker/index.js'
// Reuse the Wrangler bundle from the browser job, which ran in workerd with
// both accepted and rejected identities. Only the extension and Pages need
// the real public origins during the second build.
const script =
  flavor === 'preview'
    ? await readFile(resolve(root, 'apps/worker/dist/index.js'))
    : (
        await verifyBundle(
          resolve(root, 'artifacts/bundles/preview'),
          'preview',
          version,
          sha,
          process.env.PREVIEW_DIGEST ?? '',
        )
      ).get(worker)!
const files = new Map<string, Uint8Array>([
  [archive, await readFile(resolve(config.out, archive))],
  [archive + '.sha256', await readFile(resolve(config.out, archive + '.sha256'))],
  ['LICENSE', await readFile(resolve(root, 'LICENSE'))],
  [worker, script],
])
for (const [name, bytes] of pages) files.set('pages/' + name, bytes)
if (process.env.RELEASE_VERSION) {
  assert(flavor === 'store' && process.env.RELEASE_VERSION === version, 'Release version mismatch')
  const { releaseNotes } = await import('./prepare-release')
  const notes = releaseNotes(await readFile(resolve(root, 'CHANGELOG.md'), 'utf8'), version)
  files.set('Release-notes.md', Buffer.from(notes + '\n'))
}
const record = manifest(files, flavor, version, sha)
const fingerprint = digest(record)
await rm(output, { recursive: true, force: true })
files.set('build.json', Buffer.from(record))
for (const [name, bytes] of files) {
  const file = resolve(output, name)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, bytes)
}
await verifyBundle(output, flavor, version, sha, fingerprint)
const summary =
  'Verified ' + archive + ' and ' + (files.size - 1) + ' accompanying files for ' + sha
console.log(summary)
if (process.env.GITHUB_STEP_SUMMARY)
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    summary + '\n\nZIP SHA-256 `' + digest(files.get(archive)!) + '`\n',
  )
if (process.env.GITHUB_OUTPUT)
  await appendFile(
    process.env.GITHUB_OUTPUT,
    'version=' + version + '\ndigest=' + fingerprint + '\n',
  )
