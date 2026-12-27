import { chromium, expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { baseURL, root, triggerAction, waitForServices } from './chromium'

test('the real toolbar action grants only the current origin and opens a real side panel', async () => {
  // No loopback host grants here. A development-only host grant can mask broken activeTab behavior.
  const extension = resolve(root, 'artifacts/preview/extension')
  const manifest = JSON.parse(
    await readFile(resolve(extension, 'manifest.json'), 'utf8'),
  ) as chrome.runtime.ManifestV3
  expect(manifest.host_permissions).toEqual(['https://join.example.invalid/*'])
  await waitForServices()
  const profile = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    chromiumSandbox: process.platform !== 'linux' || process.getuid?.() !== 0,
    args: [
      '--disable-gpu',
      // Chrome requires this for the toolbar click in a temp profile. Playwright uses a private pipe.
      '--enable-unsafe-extension-debugging',
      '--load-extension=' + extension,
      '--disable-extensions-except=' + extension,
    ],
  })
  try {
    const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
    const page = profile.pages()[0] ?? (await profile.newPage())
    await page.goto(baseURL + '/iframe-host')
    await expect(page.locator('iframe')).toHaveCount(1)
    const inspect = () =>
      worker.evaluate(async () => {
        const [active] = await chrome.tabs.query({ active: true })
        if (!active?.id) throw new Error('No active tab')
        const frames = await chrome.scripting
          .executeScript({
            target: { tabId: active.id, allFrames: true },
            func: () => location.hostname,
          })
          .catch(() => [])
        return {
          origins: frames.map((frame) => frame.result),
          panel: (
            await chrome.runtime.getContexts({
              contextTypes: [chrome.runtime.ContextType.SIDE_PANEL],
            })
          ).length,
        }
      })
    expect(await inspect()).toEqual({ origins: [], panel: 0 })
    await triggerAction(page, worker)
    await expect.poll(inspect).toEqual({ origins: ['localhost'], panel: 1 })
    await page.reload()
    expect((await inspect()).origins).toEqual(['localhost'])
    await page.goto('http://127.0.0.1:4101/iframe-player')
    expect((await inspect()).origins).toEqual([])
  } finally {
    await profile.close()
  }
})
