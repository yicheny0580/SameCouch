import { expect, test } from '@playwright/test'
import { baseURL, launchProfile, triggerAction, waitForServices } from './chromium'
import { movie, position } from './friends'
import { nativePanel } from './native-panel'

test('the native panel follows explicit handoff to the active tab and leaves the old player paused', async ({
  headless,
}) => {
  await waitForServices()
  const profile = await launchProfile(headless, undefined, true)
  try {
    const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
    const first = profile.pages()[0] ?? (await profile.newPage())
    await first.goto(baseURL + '/basic')
    await expect(movie(first)).toHaveJSProperty('readyState', 4)
    await triggerAction(first, worker)
    const browser = profile.browser()
    if (!browser) throw new Error('Chromium is unavailable')
    const { click } = await nativePanel(await browser.newBrowserCDPSession(), worker.url())
    await click('create')
    await click('share')
    await click('play')
    await expect.poll(() => position(movie(first))).toBeGreaterThan(0.5)
    const second = await profile.newPage()
    await second.goto(baseURL + '/shadow-dom')
    await second.bringToFront()
    await expect(movie(second)).toHaveJSProperty('paused', true)
    await expect(movie(first)).toHaveJSProperty('paused', false)
    await click('share')
    await expect(movie(first)).toHaveJSProperty('paused', true)
    await expect.poll(() => position(movie(second))).toBeGreaterThan(0.5)
    await click('pause')
    await expect(movie(second)).toHaveJSProperty('paused', true)
    await click('leave')
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const { resume } = await chrome.storage.session.get('resume')
          return Array.isArray(resume) ? resume.length : 0
        }),
      )
      .toBe(0)
  } finally {
    await profile.close()
  }
})
