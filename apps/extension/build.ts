import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import tailwind from '@tailwindcss/vite'
import { build as bundle } from 'esbuild'
import sharp from 'sharp'
import { build as viteBuild } from 'vite'
import pkg from './package.json'

import { releaseConfig, root } from '../../scripts/release-config'
import { notices } from '../../scripts/notices'

const { production: prod, join, relay, out } = releaseConfig()
const dist = out ? resolve(out, 'extension') : resolve('dist')
const art = resolve(root, 'artwork')
const define = {
  SAMECOUCH_JOIN: JSON.stringify(join),
  SAMECOUCH_RELAY: JSON.stringify(relay),
  SAMECOUCH_LOCAL: JSON.stringify(!prod),
}
const target = 'chrome126'
await viteBuild({
  plugins: [tailwind()],
  publicDir: art,
  define,
  base: './',
  build: {
    target,
    outDir: dist,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: { sidepanel: resolve('sidepanel.html'), offscreen: resolve('offscreen.html') },
      onLog(level, log, report) {
        // The side panel runs entirely in the browser. No React Server Components boundary exists.
        if (
          log.code === 'MODULE_LEVEL_DIRECTIVE' &&
          log.message.includes('use client') &&
          log.message.includes('lucide-react')
        )
          return
        report(level, log)
      },
    },
  },
})
await bundle({
  entryPoints: {
    background: 'src/background/index.ts',
    engine: 'src/offscreen/engine.ts',
    main: 'src/content/main.ts',
    content: 'src/content/index.ts',
    join: 'src/content/join.ts',
  },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target,
  define,
  minify: prod,
  sourcemap: prod ? false : 'external',
  outdir: dist,
  logLevel: 'warning',
  legalComments: 'eof',
})
const icon = await readFile(resolve(art, 'couch.svg'))
const icons: Record<number, string> = {}
for (const size of [16, 32, 48, 128]) {
  const name = 'icon-' + size + '.png'
  // Chrome Web Store recommends a 96 px square on a 128 px transparent canvas.
  const padding = size === 128 ? 16 : 0
  const width = size - 2 * padding
  const image = sharp(icon, { density: 200 }).resize(width, width)
  if (padding)
    image.extend({
      top: padding,
      bottom: padding,
      left: padding,
      right: padding,
      background: 'transparent',
    })
  await image.png().toFile(resolve(dist, name))
  icons[size] = name
}
const joinMatch = prod ? join : 'http://localhost'
const manifest: chrome.runtime.ManifestV3 = {
  name: prod ? 'SameCouch' : 'SameCouch · Local',
  version: pkg.version,
  manifest_version: 3,
  description:
    'Watch videos together. Sync playback, pause for friends, chat and switch episodes in a private room.',
  minimum_chrome_version: '126',
  icons,
  action: { default_title: 'Open SameCouch', default_icon: icons },
  background: { service_worker: 'background.js' },
  permissions: ['activeTab', 'scripting', 'offscreen', 'sidePanel', 'storage'],
  host_permissions: prod ? [joinMatch + '/*'] : ['http://localhost/*', 'http://127.0.0.1/*'],
  optional_host_permissions: ['<all_urls>'],
  side_panel: { default_path: 'sidepanel.html' },
  content_scripts: [{ matches: [joinMatch + '/j/*'], js: ['join.js'], run_at: 'document_idle' }],
  content_security_policy: {
    extension_pages:
      "script-src 'self'; object-src 'none'; connect-src " +
      relay +
      "; worker-src 'self'; base-uri 'none'",
  },
}
await writeFile(resolve(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
await writeFile(resolve(dist, 'NOTICE.txt'), notices())
await copyFile(resolve(root, 'LICENSE'), resolve(dist, 'LICENSE.txt'))
