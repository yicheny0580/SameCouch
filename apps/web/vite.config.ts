import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import { listingId, releaseConfig, root } from '../../scripts/release-config.ts'

const { out, relay } = releaseConfig()
export default defineConfig({
  define: {
    SAMECOUCH_SIGN_IN: JSON.stringify(
      listingId() ? relay.replace(/^wss:/, 'https:') + '/v1/sign-in' : '',
    ),
  },
  publicDir: resolve(root, 'artwork'),
  plugins: [
    {
      name: 'cloudflare-pages-rules',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'LICENSE.txt',
          source: readFileSync(resolve(root, 'LICENSE')),
        })
        for (const fileName of ['_headers', '_redirects']) {
          this.emitFile({
            type: 'asset',
            fileName,
            source: readFileSync(resolve('public', fileName)),
          })
        }
      },
    },
  ],
  server: { host: 'localhost', port: 4173, strictPort: true },
  build: {
    ...(out ? { outDir: resolve(out, 'pages'), emptyOutDir: true } : {}),
    assetsInlineLimit: 0,
    rolldownOptions: { input: { index: resolve('index.html'), privacy: resolve('privacy.html') } },
  },
})
