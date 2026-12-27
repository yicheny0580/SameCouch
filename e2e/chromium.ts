import { chromium, expect, type BrowserContext, type Page, type Worker } from '@playwright/test'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const root = resolve(import.meta.dirname, '..')
export const baseURL = 'http://localhost:4100'
const extension = resolve(root, 'apps/extension/dist')

export async function waitForServices() {
  await Promise.all(
    [
      'http://127.0.0.1:8787/health',
      'http://localhost:4173/',
      'http://127.0.0.1:4100/basic',
      'http://127.0.0.1:4101/iframe-player',
    ].map(async (url) => {
      const deadline = Date.now() + 90_000
      do {
        const response = await fetch(url, { signal: AbortSignal.timeout(2000) }).catch(() => null)
        await response?.body?.cancel()
        if (response?.ok) return
        await delay(300)
      } while (Date.now() < deadline)
      throw new Error('Service did not become ready at ' + url + '. Check pnpm dev:services.')
    }),
  )
}

export async function launchProfile(
  headless: boolean,
  extraExtension?: string,
  toolbar = false,
): Promise<BrowserContext> {
  const manifest = JSON.parse(
    await readFile(resolve(extension, 'manifest.json'), 'utf8'),
  ) as chrome.runtime.ManifestV3
  if (!manifest.host_permissions?.includes('http://127.0.0.1/*')) {
    throw new Error('Browser testing requires the local extension. Run pnpm build:local.')
  }
  await access(resolve(extension, 'sidepanel.html'))
  const extensions = [extension]
  if (extraExtension) {
    await access(resolve(extraExtension, 'manifest.json'))
    extensions.push(resolve(extraExtension))
  }
  // Empty userDataDir creates a fresh, automatically removed persistent profile.
  return chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless,
    viewport: null,
    chromiumSandbox: process.platform !== 'linux' || process.getuid?.() !== 0,
    args: [
      ...(headless ? ['--disable-gpu'] : []),
      // Keep the media clock independent of macOS output device changes in
      // headless profiles. The fixture retains its audio and autoplay rules.
      ...(headless && process.platform === 'darwin' ? ['--disable-audio-output'] : []),
      ...(toolbar ? ['--enable-unsafe-extension-debugging'] : []),
      '--disable-extensions-except=' + extensions.join(','),
      '--load-extension=' + extensions.join(','),
    ],
    ignoreDefaultArgs: [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  })
}

// Only in fresh temporary test profiles connected via Playwright's private pipe.
// This invokes the actual toolbar gesture. It does not inject site permissions.
export async function triggerAction(page: Page, worker: Worker) {
  // A fresh profile reports its service worker before the extension has
  // registered its action. Send one gesture, only after installation is ready.
  await expect
    .poll(() => worker.evaluate(() => chrome.action.onClicked.hasListeners()), {
      message: 'SameCouch registered its toolbar action',
    })
    .toBe(true)
  const browser = page.context().browser()
  if (!browser) throw new Error('Chromium unavailable')
  const session = await browser.newBrowserCDPSession()
  try {
    const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab =
      targetInfos.find((t) => t.url === page.url()) ??
      (targetInfos.length === 1 ? targetInfos[0] : undefined)
    if (!tab) throw new Error('Expected exactly one test tab')
    await session.send('Extensions.triggerAction', {
      id: new URL(worker.url()).hostname,
      targetId: tab.targetId,
    })
  } finally {
    await session.detach()
  }
}
