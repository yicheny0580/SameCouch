import { chromium, expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { baseURL, root, triggerAction, waitForServices } from './chromium'
import { nativePanel } from './native-panel'

async function previewProfile() {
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
      // Chrome requires this for the toolbar click in a temp profile. Playwright uses a private pipe.
      '--enable-unsafe-extension-debugging',
      '--load-extension=' + extension,
      '--disable-extensions-except=' + extension,
    ],
  })
}

test('the real toolbar action grants only the current origin and opens a real side panel', async () => {
  const profile = await previewProfile()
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

test('a denied upgrade preserves the invite and opens a separate sign-in without the fragment', async () => {
  const profile = await previewProfile()
  try {
    const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
    const page = profile.pages()[0] ?? (await profile.newPage())
    const browser = profile.browser()
    if (!browser) throw new Error('Chromium is unavailable')
    const join = 'https://join.example.invalid'
    const signIn = 'https://relay.example.invalid/v1/sign-in'
    const marker = 'dummy-fragment-for-preview'
    const path = '/j/' + 'A'.repeat(43)
    const invite = join + path + '#k=' + marker
    let leaked = false
    profile.on('request', (request) => {
      if (
        [request.url(), request.postData(), request.headers().referer].some((v) =>
          v?.includes(marker),
        )
      )
        leaked = true
    })
    // Serve the preview files under their reserved origin. The extension's
    // real WebSocket probe cannot upgrade on the reserved relay hostname.
    await profile.route(join + '/**', (route) => {
      const requested = new URL(route.request().url()).pathname
      const file = requested === path ? 'index.html' : '.' + requested
      return route.fulfill({ path: resolve(root, 'artifacts/preview/pages', file) })
    })
    await profile.route(signIn, (route) => route.fulfill({ body: 'Preview sign-in' }))
    await page.goto(invite)
    const button = page.locator('[data-join]')
    await expect(page.locator('[data-install]')).toBeHidden()
    await expect(page.locator('[data-login]')).toHaveAttribute('href', signIn)
    await expect(page.locator('[data-login]')).toBeVisible()
    await button.click()
    await expect(page.locator('[data-status]')).toHaveText(/Sign in from the side panel/)
    await expect(button).toBeEnabled()
    const panel = await nativePanel(await browser.newBrowserCDPSession(), worker.url())
    await expect.poll(() => panel.visible('sign-in')).toBe(true)
    expect(await panel.visible('create')).toBe(false)
    const [login] = await Promise.all([profile.waitForEvent('page'), panel.click('sign-in')])
    await login.waitForURL(signIn)
    expect(login.url()).toBe(signIn)
    await login.close()
    expect(page.url() === invite).toBe(true)
    expect(
      await worker.evaluate(async () => {
        const { resume } = await chrome.storage.session.get('resume')
        return Array.isArray(resume) && resume.length > 0
      }),
    ).toBe(false)
    expect(leaked).toBe(false)
  } finally {
    await profile.close()
  }
})
