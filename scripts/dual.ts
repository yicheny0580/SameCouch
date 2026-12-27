import type { BrowserContext, Page } from '@playwright/test'
import { baseURL, launchProfile, waitForServices } from '../e2e/chromium'

const fallback = baseURL + '/basic'
function startUrl(input = fallback) {
  const url = new URL(input)
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('Use an HTTPS video page or a local HTTP fixture without credentials.')
  }
  return url.href
}

async function tile(page: Page, right: boolean) {
  const session = await page.context().newCDPSession(page)
  const { windowId } = await session.send('Browser.getWindowForTarget')
  const { width, height } = await page.evaluate(() => ({
    width: Math.floor(screen.availWidth / 2),
    height: screen.availHeight,
  }))
  await session.send('Browser.setWindowBounds', {
    windowId,
    bounds: { left: right ? width : 0, top: 0, width, height },
  })
  await session.detach()
}

// The launcher regression is always local, even if a developer has set live URLs.
const check = process.env.SAMECOUCH_DUAL_CHECK === '1'
const leftUrl = check ? fallback : startUrl(process.env.SAMECOUCH_DUAL_URL)
const rightUrl = check ? fallback : startUrl(process.env.SAMECOUCH_RIGHT_URL ?? leftUrl)
const profiles: BrowserContext[] = []
await waitForServices()
const closed: Promise<BrowserContext>[] = []
try {
  for (const [index, url] of [leftUrl, rightUrl].entries()) {
    const profile = await launchProfile(
      check,
      !check && index === 0 ? process.env.SAMECOUCH_LEFT_EXTENSION : undefined,
    )
    profiles.push(profile)
    // Listen immediately, even while the other profile is still launching.
    closed.push(profile.waitForEvent('close', { timeout: 0 }))
    const page = profile.pages()[0] ?? (await profile.newPage())
    await tile(page, index === 1)
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    if (check) {
      const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
      if (!(await worker.evaluate(() => chrome.runtime.getManifest().name === 'SameCouch · Local')))
        throw new Error('The SameCouch extension did not start')
      await page.waitForFunction(() => document.querySelector('video')?.duration === 204)
    }
  }
  if (check) {
    console.log('Both temporary profiles loaded SameCouch and the test movie.')
    await profiles[0]!.close()
  } else {
    console.log(
      'Two temporary profiles are ready. Open SameCouch in both. Create a room on the left and join on the right.',
    )
    console.log('Closing either browser ends this run and removes both temporary profiles.')
  }
  await Promise.race(closed)
} finally {
  await Promise.all(profiles.map((profile) => profile.close()))
}
