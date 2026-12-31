import { expect, test } from '@playwright/test'
import { baseURL, triggerAction } from './chromium'
import { nativePanel } from './native-panel'
import { previewInvitation, previewProfile } from './preview'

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
    const browser = profile.browser()
    if (!browser) throw new Error('Chromium is unavailable')
    const panel = await nativePanel(await browser.newBrowserCDPSession(), worker.url())
    await expect.poll(() => panel.visible('sign-in')).toBe(true)
    await triggerAction(page, worker)
    await expect.poll(inspect).toEqual({ origins: ['localhost'], panel: 0 })
    await triggerAction(page, worker)
    await expect.poll(inspect).toEqual({ origins: ['localhost'], panel: 1 })
    await page.goto('http://127.0.0.1:4101/iframe-player')
    expect((await inspect()).origins).toEqual([])
  } finally {
    await profile.close()
  }
})

test('toolbar clicks only close the side panel in the clicked window', async () => {
  const profile = await previewProfile()
  try {
    const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
    const first = profile.pages()[0] ?? (await profile.newPage())
    await first.goto(baseURL + '/basic')
    const count = () =>
      worker.evaluate(
        async () =>
          (
            await chrome.runtime.getContexts({
              contextTypes: [chrome.runtime.ContextType.SIDE_PANEL],
            })
          ).length,
      )
    await triggerAction(first, worker)
    await expect.poll(count).toBe(1)
    const [second] = await Promise.all([
      profile.waitForEvent('page'),
      worker.evaluate(async (url) => {
        await chrome.windows.create({ url })
      }, baseURL + '/strict-csp'),
    ])
    await second.waitForURL(baseURL + '/strict-csp')
    await triggerAction(second, worker)
    await expect.poll(count).toBe(2)
    await first.bringToFront()
    await triggerAction(first, worker)
    await expect.poll(count).toBe(1)
    await second.bringToFront()
    await triggerAction(second, worker)
    await expect.poll(count).toBe(0)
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
    await previewInvitation(profile, path)
    await profile.route(signIn, (route) => route.fulfill({ body: 'Preview sign-in' }))
    await page.goto(invite)
    const button = page.locator('[data-join]')
    await expect(page.locator('[data-install]')).toBeHidden()
    await expect(page.locator('[data-login]')).toHaveAttribute('href', signIn)
    await expect(page.locator('[data-login]')).toBeVisible()
    // A stale success can render the home form but must not consume a link.
    await worker.evaluate(() => chrome.storage.session.set({ accessCheckedAt: Date.now() }))
    await button.click()
    await expect(page.locator('[data-status]')).toHaveText(/Sign in from the side panel/)
    await expect(button).toBeEnabled()
    const panel = await nativePanel(await browser.newBrowserCDPSession(), worker.url())
    await expect.poll(() => panel.visible('sign-in')).toBe(true)
    expect(
      await worker.evaluate(
        async () => 'accessCheckedAt' in (await chrome.storage.session.get('accessCheckedAt')),
      ),
    ).toBe(false)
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
