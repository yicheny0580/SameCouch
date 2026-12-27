import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { resolve, relative, sep } from 'node:path'
import { unzipSync } from 'fflate'
import { root, releaseConfig } from './release-config'
import pkg from '../apps/extension/package.json'
import workspace from '../package.json'

async function filesAt(folder: string) {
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
type Assets = Awaited<ReturnType<typeof filesAt>>

export function compareArchive(archive: Uint8Array, files: Assets) {
  const entries = unzipSync(archive)
  assert.deepEqual(Object.keys(entries).sort(), [...files.keys()].sort(), 'ZIP file list differs')
  for (const [name, data] of files) {
    assert(Buffer.from(data).equals(entries[name]!), 'ZIP content differs for ' + name)
  }
}

export async function validateStoreArchive(
  config: ReturnType<typeof releaseConfig>,
  submittedDigest?: string,
) {
  if (!config.out || !config.listing) throw new Error('A release and listing ID are required.')
  const files = await validateExtension(config)
  const name = 'SameCouch-' + pkg.version + '.zip'
  const archive = await readFile(resolve(config.out, name))
  const expected = await readFile(resolve(config.out, name + '.sha256'), 'utf8')
  const actual = createHash('sha256').update(archive).digest('hex')
  assert.equal(expected.trim(), actual + '  ' + name, 'Store ZIP checksum differs')
  if (submittedDigest)
    assert.equal(actual, submittedDigest, 'ZIP differs from the recorded Store submission')
  compareArchive(archive, files)
}

function source(files: Assets, name: string) {
  const data = files.get(name)
  assert(data?.length, 'Missing ' + name)
  return new TextDecoder().decode(data)
}
function page(files: Assets, name: string) {
  const html = source(files, name)
  assert(!/<script\b(?![^>]*\bsrc=)/i.test(html), name + ' contains an inline script')
  for (const [, url] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (!url || url === '/') continue
    assert(!/^(?:[a-z]+:|\/\/)/i.test(url), name + ' loads an external asset')
    assert(files.has(url.replace(/^\.?\//, '')), name + ' refers to missing file ' + url)
  }
  return html
}

export function validateVersion(manifest: string, extension: string, workspaceVersion: string) {
  assert.equal(manifest, extension, 'Manifest and extension package versions differ')
  assert.equal(extension, workspaceVersion, 'Extension and workspace package versions differ')
  const parts = manifest.split('.')
  assert(
    parts.length <= 4 &&
      parts.some((part) => part !== '0') &&
      parts.every((part) => /^(?:0|[1-9]\d{0,4})$/.test(part) && Number(part) <= 65535),
    'Chrome requires 1–4 components from 0 to 65535, without leading zeroes or an all-zero version',
  )
}

export async function validateExtension(config = releaseConfig()) {
  const files = await filesAt(
    config.out ? resolve(config.out, 'extension') : resolve(root, 'apps/extension/dist'),
  )
  const manifest = JSON.parse(source(files, 'manifest.json')) as chrome.runtime.ManifestV3
  assert.equal(manifest.manifest_version, 3)
  validateVersion(manifest.version, pkg.version, workspace.version)
  assert.equal(manifest.name, config.production ? 'SameCouch' : 'SameCouch · Local')
  assert.equal(manifest.minimum_chrome_version, '126')
  assert.deepEqual(manifest.permissions?.slice().sort(), [
    'activeTab',
    'offscreen',
    'scripting',
    'sidePanel',
    'storage',
  ])
  assert.deepEqual(
    manifest.host_permissions,
    config.production ? [config.join + '/*'] : ['http://localhost/*', 'http://127.0.0.1/*'],
  )
  assert.deepEqual(manifest.optional_host_permissions, ['<all_urls>'])
  assert(
    !manifest.web_accessible_resources &&
      !manifest.externally_connectable &&
      !manifest.optional_permissions,
  )
  assert.deepEqual(manifest.content_scripts, [
    {
      matches: [(config.production ? config.join : 'http://localhost') + '/j/*'],
      js: ['join.js'],
      run_at: 'document_idle',
    },
  ])
  assert.deepEqual(manifest.background, { service_worker: 'background.js' })
  assert.equal(manifest.side_panel?.default_path, 'sidepanel.html')
  assert.equal(
    manifest.content_security_policy?.extension_pages,
    "script-src 'self'; object-src 'none'; connect-src " +
      config.relay +
      "; worker-src 'self'; base-uri 'none'",
  )
  for (const size of [16, 32, 48, 128]) {
    const name = 'icon-' + size + '.png'
    assert.equal(manifest.icons?.[size], name)
    const data = files.get(name)
    assert(data && data.byteLength > 24)
    const header = new DataView(data.buffer, data.byteOffset, data.byteLength)
    assert.equal(header.getUint32(0), 0x89504e47)
    assert.equal(header.getUint32(16), size)
    assert.equal(header.getUint32(20), size)
  }
  page(files, 'sidepanel.html')
  page(files, 'offscreen.html')
  assert(source(files, 'NOTICE.txt').includes('lucide-react'))
  for (const name of ['background', 'engine', 'content', 'main', 'join'])
    source(files, name + '.js')
  for (const name of ['content.js', 'main.js', 'join.js']) {
    assert(
      !/\bWebSocket\b|\/v1\/rooms\//.test(source(files, name)),
      'No site script can own room transport',
    )
  }
  assert(source(files, 'engine.js').includes(config.relay))
  assert(source(files, 'engine.js').includes(config.join))
  if (config.production) {
    for (const name of files.keys()) {
      assert(
        /\.(?:js|html|json|css|png|svg|woff2|txt)$/.test(name),
        'Unexpected package file ' + name,
      )
      if (name.endsWith('.js')) {
        const js = source(files, name)
        assert(
          !/ws:\/\/127\.0\.0\.1:8787|http:\/\/localhost:4173|sourceMappingURL=/.test(js),
          'Local configuration in ' + name,
        )
      }
    }
  }
  return files
}

export async function validatePages(config = releaseConfig()) {
  const files = await filesAt(
    config.out ? resolve(config.out, 'pages') : resolve(root, 'apps/web/dist'),
  )
  validatePageAssets(files, config)
  return files
}

export function validatePageAssets(files: Assets, config: ReturnType<typeof releaseConfig>) {
  const invite = page(files, 'index.html')
  const privacy = page(files, 'privacy.html')
  assert(invite.includes('href="/privacy.html"'), 'Missing link to the privacy policy')
  assert(
    privacy.includes('Chrome Web Store User Data Policy') && privacy.includes('Limited Use'),
    'Missing Limited Use disclosure',
  )
  assert(invite.includes('name="referrer" content="no-referrer"'))
  assert(source(files, '_headers').includes("connect-src 'none'"))
  assert(source(files, '_redirects').includes('/j/* /index.html 200'))
  const signIns = new Set<string>()
  for (const [file] of files) {
    const content = source(files, file)
    assert(!content.includes('chromewebstore.google.com'), 'Keep the listing behind sign-in')
    if (!file.endsWith('.js')) continue
    for (const link of content.matchAll(/https:\/\/[a-z0-9.-]+\/v1\/sign-in\b/g))
      signIns.add(link[0])
    assert(
      !/location\.(?:hash|href)|document\.URL|new WebSocket/.test(content),
      'Join page JS cannot read invites',
    )
  }
  if (config.production) assert(config.listing, 'Missing Store listing')
  assert.deepEqual(
    [...signIns],
    config.production ? [config.relay.replace(/^wss:/, 'https:') + '/v1/sign-in'] : [],
    'Expected the configured sign-in link',
  )
}

export async function validateLocal() {
  const config = releaseConfig({ SAMECOUCH_BUILD: 'local' })
  await validateExtension(config)
  await validatePages(config)
  for (const path of ['apps/playground/dist/index.html', 'apps/worker/dist/index.js']) {
    assert((await stat(resolve(root, path))).size > 0, 'Missing ' + path)
  }
}
