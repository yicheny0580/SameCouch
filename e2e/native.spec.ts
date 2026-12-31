import { expect, test } from '@playwright/test'
import { baseURL, launchProfile, triggerAction, waitForServices } from './chromium'
import { movie, position, trackInterruptions } from './friends'
import { nativePanel } from './native-panel'

test('the toolbar hides and restores the panel without interrupting the player', async ({
  headless,
}) => {
  await waitForServices()
  const profile = await launchProfile(headless, undefined, true)
  try {
    const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
    const page = profile.pages()[0] ?? (await profile.newPage())
    await page.goto(baseURL + '/basic')
    const browser = profile.browser()
    if (!browser) throw new Error('Chromium is unavailable')
    const session = await browser.newBrowserCDPSession()
    await triggerAction(page, worker)
    const first = await nativePanel(session, worker.url())
    await first.click('create-share')
    await first.click('play')
    const video = movie(page)
    await expect.poll(() => position(video)).toBeGreaterThan(0.5)
    const throughToggle = await trackInterruptions(video)
    await triggerAction(page, worker)
    await expect
      .poll(() =>
        worker.evaluate(
          async () =>
            (
              await chrome.runtime.getContexts({
                contextTypes: [chrome.runtime.ContextType.SIDE_PANEL],
              })
            ).length,
        ),
      )
      .toBe(0)
    const closedAt = await position(video)
    await expect.poll(() => position(video)).toBeGreaterThan(closedAt + 0.5)
    await triggerAction(page, worker)
    const reopened = await nativePanel(session, worker.url())
    await expect.poll(() => reopened.visible('attached')).toBe(true)
    await throughToggle()
    await reopened.click('pause')
    await expect(video).toHaveJSProperty('paused', true)
    await reopened.click('play')
    await expect(video).toHaveJSProperty('paused', false)
    const throughExit = await trackInterruptions(video)
    await reopened.click('leave')
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const { resume } = await chrome.storage.session.get('resume')
          return Array.isArray(resume) && resume.length === 0
        }),
      )
      .toBe(true)
    const leftAt = await position(video)
    await expect.poll(() => position(video)).toBeGreaterThan(leftAt + 0.5)
    await throughExit()
  } finally {
    await profile.close()
  }
})

test('switching tabs in Choose video keeps keyboard focus and Escape returns to the trigger', async ({
  headless,
}) => {
  await waitForServices()
  const profile = await launchProfile(headless, undefined, true)
  try {
    const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
    const first = profile.pages()[0] ?? (await profile.newPage())
    await first.goto(baseURL + '/basic')
    const second = await profile.newPage()
    await second.goto(baseURL + '/strict-csp')
    for (const tab of [first, second]) await expect(movie(tab)).toHaveJSProperty('readyState', 4)
    await first.bringToFront()
    await triggerAction(first, worker)
    const browser = profile.browser()
    if (!browser) throw new Error('Chromium is unavailable')
    const panel = await nativePanel(await browser.newBrowserCDPSession(), worker.url())
    await panel.click('create-share')
    await expect.poll(() => panel.visible('attached')).toBe(true)
    await panel.click('choose')
    await expect.poll(panel.pickerState).toMatchObject({ tabs: 2, players: 1 })
    for (const tab of [second, first, second]) {
      await panel.click('other-tab')
      await expect.poll(() => tab.evaluate(() => document.visibilityState)).toBe('visible')
      await expect.poll(panel.pickerState).toMatchObject({ tabs: 2, players: 1, tabFocused: true })
    }
    await panel.click('expanded-tab')
    await expect
      .poll(panel.pickerState)
      .toMatchObject({ tabs: 2, players: 0, collapsedFocused: true })
    await expect.poll(() => second.evaluate(() => document.visibilityState)).toBe('visible')
    await panel.escape()
    await expect.poll(panel.pickerState).toMatchObject({ tabs: 0, triggerFocused: true })
    await panel.click('play')
    await expect.poll(() => position(movie(first))).toBeGreaterThan(0.5)
    expect(await position(movie(second))).toBe(0)
    await panel.click('leave')
  } finally {
    await profile.close()
  }
})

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
    await click('create-share')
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
