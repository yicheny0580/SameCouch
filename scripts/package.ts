import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { zipSync } from 'fflate'
import { validateExtension, validatePages, validateArchive } from './artifacts'
import { pnpm } from './commands'
import { releaseConfig } from './release-config'
import pkg from '../apps/extension/package.json'

const args = process.argv.slice(2)
if (args.length && (args.length !== 1 || args[0] !== '--preview'))
  throw new Error('Usage: tsx scripts/package.ts [--preview]')
const preview = args.length === 1
const env: NodeJS.ProcessEnv = { ...process.env, SAMECOUCH_BUILD: preview ? 'preview' : 'store' }
const config = releaseConfig(env)
if (!config.out) throw new Error('Packaging needs a production build.')
await mkdir(config.out, { recursive: true })
await pnpm(['--filter', '@samecouch/extension', 'build'], env)
const files = await validateExtension(config)
if (preview || env.SAMECOUCH_EXTENSION_ID) {
  await pnpm(['--filter', '@samecouch/web', 'build'], env)
  await validatePages(config)
} else {
  console.log(
    'Extension only. After reserving a Store ID, set SAMECOUCH_EXTENSION_ID for the invite page.',
  )
}
const zip = zipSync(Object.fromEntries(files), { level: 9, mtime: new Date(2000, 0, 1) })
const name = 'SameCouch-' + pkg.version + (preview ? '-preview' : '') + '.zip'
const archive = resolve(config.out, name)
const checksum = createHash('sha256').update(zip).digest('hex')
await writeFile(archive, zip)
await writeFile(archive + '.sha256', checksum + '  ' + name + '\n')
// Read back the actual files that will be distributed, including the sidecar.
await validateArchive(config.out, name, files)
console.log('Verified extension written to ' + archive)
if (preview)
  console.log('This validation package uses reserved invalid addresses. Never upload it.')
