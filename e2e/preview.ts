import { chromium, expect, type BrowserContext } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { root, waitForServices } from './chromium'

export async function previewInvitation(profile: BrowserContext, path: string) {
  await profile.route('https://join.example.invalid/**', async (route) => {
    const requested = new URL(route.request().url()).pathname
    const file = requested === path ? 'index.html' : '.' + requested
    await route.fulfill({ path: resolve(root, 'artifacts/preview/pages', file) })
  })
}

export async function previewProfile(transport?: { port: string; pin: string }) {
  // No loopback host grants here. A development-only host grant can mask broken activeTab behavior.
  const extension = resolve(root, 'artifacts/preview/extension')
  const manifest = JSON.parse(
    await readFile(resolve(extension, 'manifest.json'), 'utf8'),
  ) as chrome.runtime.ManifestV3
  expect(manifest.host_permissions).toEqual(['https://join.example.invalid/*'])
  await waitForServices()
  return chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    chromiumSandbox: process.platform !== 'linux' || process.getuid?.() !== 0,
    args: [
      '--disable-gpu',
      ...(transport
        ? [
            `--host-resolver-rules=MAP relay.example.invalid 127.0.0.1:${transport.port}, MAP accounts.google.com 127.0.0.1:${transport.port}`,
            '--ignore-certificate-errors-spki-list=' + transport.pin,
          ]
        : []),
      // Chrome requires this for the toolbar click in a temp profile. Playwright uses a private pipe.
      '--enable-unsafe-extension-debugging',
      '--load-extension=' + extension,
      '--disable-extensions-except=' + extension,
    ],
  })
}
