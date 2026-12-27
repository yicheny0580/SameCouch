import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { chromium, expect, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { validatePages, validateStoreArchive } from '../scripts/artifacts'
import { listingId, releaseConfig } from '../scripts/release-config'
import { triggerAction } from './chromium'
import { nativePanel } from './native-panel'

// Explicit post-deploy check. No personal profile, saved auth, traces or clipboard.
const env = { ...process.env, SAMECOUCH_BUILD: 'store' }
const config = releaseConfig(env)
const listing = listingId(env)
if (!config.out || process.env.DEBUG || process.env.PWDEBUG)
  throw new Error(
    'Check the store configuration and turn off debug logging before using an invite.',
  )
const extension = resolve(config.out, 'extension')
const example = 'https://www.w3.org/2010/05/video/mediaevents.html'
const timeout = 20_000

async function checkServices() {
  await validateStoreArchive(config, process.env.SAMECOUCH_SUBMITTED_SHA256)
  const assets = await validatePages(config)
  const relay = new URL('/health', config.relay)
  relay.protocol = 'https:'
  const options = { signal: AbortSignal.timeout(timeout), redirect: 'error' as const }
  const health = await fetch(relay, options)
  assert(health.ok)
  assert.deepEqual(await health.json(), { ok: true })
  for (const [path, file] of [
    ['/privacy', 'privacy.html'],
    ['/j/' + 'A'.repeat(43), 'index.html'],
  ] as const) {
    const response = await fetch(config.join + path, options)
    assert(response.ok)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.match(response.headers.get('content-security-policy') ?? '', /connect-src 'none'/)
    assert(Buffer.from(await response.arrayBuffer()).equals(assets.get(file)!))
  }
  return assets
}

async function cleanProfile() {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: null,
    chromiumSandbox: process.platform !== 'linux' || process.getuid?.() !== 0,
    args: ['--disable-gpu', '--mute-audio', '--enable-unsafe-extension-debugging'],
    ignoreDefaultArgs: [
      '--disable-extensions',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  })
  context.setDefaultTimeout(timeout)
  return context
}

async function install(context: BrowserContext) {
  const browser = context.browser()
  if (!browser) throw new Error('Expected a dedicated Chromium instance.')
  const session = await browser.newBrowserCDPSession()
  const { id } = await session.send('Extensions.loadUnpacked', { path: extension })
  const url = 'chrome-extension://' + id + '/background.js'
  const worker =
    context.serviceWorkers().find((w) => w.url() === url) ??
    (await context.waitForEvent('serviceworker', (w) => w.url() === url))
  return { worker, session }
}

async function openVideo(page: Page) {
  const response = await page.goto(example, { waitUntil: 'domcontentloaded' })
  if (!response?.ok()) throw new Error('The public W3C media example is unavailable.')
  const video = page.locator('video#video')
  await page.getByRole('button', { name: 'play()', exact: true }).click()
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout })
    .toBeGreaterThan(0)
  await page.getByRole('button', { name: 'pause()', exact: true }).click()
  await expect(video).toHaveJSProperty('paused', true)
  return video
}

async function enterFromInvite(guest: BrowserContext, link: string) {
  const url = new URL(link)
  const key = new URLSearchParams(url.hash.slice(1)).get('k')
  if (url.origin !== config.join || url.search || !/^\/j\/[\w-]{43}$/.test(url.pathname) || !key)
    throw new Error('Unexpected invitation format.')
  const page = await guest.newPage()
  // Allow only the real deployment's expected responses to reach a page
  // holding a temporary key. Never follow a redirect that could inherit it.
  let rejected = false
  await page.route('**/*', async (route, req) => {
    try {
      const target = new URL(req.url())
      assert(req.method() === 'GET' && !req.postData())
      assert(target.origin === config.join && !target.search && !target.hash)
      assert(!target.pathname.includes(key) && !req.headers().referer?.includes(key))
      const file = target.pathname === url.pathname ? 'index.html' : target.pathname.slice(1)
      assert(file === 'index.html' || file === 'couch.svg' || file.startsWith('assets/'))
      const expected = assets.get(file)
      assert(expected)
      const response = await route.fetch({ maxRedirects: 0, timeout })
      assert(response.status() === 200 && (await response.body()).equals(expected))
      if (file === 'index.html') {
        assert.equal(response.headers()['referrer-policy'], 'no-referrer')
        assert.match(response.headers()['content-security-policy'] ?? '', /connect-src 'none'/)
      }
      await route.fulfill({ response })
    } catch {
      rejected = true
      await route.abort().catch(() => {})
    }
  })
  await page.goto(link)
  const installLink = page.locator('[data-install]')
  await expect(installLink).toHaveAttribute(
    'href',
    'https://chromewebstore.google.com/detail/' + listing,
  )
  await expect(installLink).toBeVisible()
  const documentStart = await page.evaluate(() => performance.timeOrigin)
  const installed = await install(guest)
  await page.locator('[data-join]').click()
  await page.waitForFunction(() => !location.hash)
  assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
  await expect(installLink).toBeHidden()
  await page.unrouteAll({ behavior: 'wait' })
  assert(!rejected)
  return { page, ...installed }
}

async function playback(host: BrowserContext, guest: BrowserContext) {
  const first = await install(host)
  const a = await host.newPage()
  const left = await openVideo(a)
  await triggerAction(a, first.worker)
  const owner = await nativePanel(first.session, first.worker.url())
  await owner.click('create')
  await owner.click('share')
  await expect.poll(() => owner.visible('attached'), { timeout }).toBe(true)
  console.log('The host attached the W3C example through the toolbar.')

  // Never include a private URL in the test runner's error text.
  const second = await enterFromInvite(guest, await owner.invitation()).catch(() => {
    throw new Error(
      'Could not join the open invitation without a reload. Check Pages and the install link.',
    )
  })
  const b = second.page
  const joined = await nativePanel(second.session, second.worker.url())
  await expect.poll(() => joined.visible('connected'), { timeout }).toBe(true)
  console.log('The open invitation cleared its fragment and opened a connected side panel.')
  const right = await openVideo(b)
  await triggerAction(b, second.worker)
  const friend = await nativePanel(second.session, second.worker.url())
  await friend.click('share')
  await expect.poll(() => friend.visible('attached'), { timeout }).toBe(true)
  const checkpoints = async (count: number) => {
    for (const { worker } of [first, second]) {
      await expect
        .poll(
          () =>
            worker.evaluate(async () => {
              const { resume } = await chrome.storage.session.get('resume')
              return Array.isArray(resume) ? resume.length : -1
            }),
          { timeout },
        )
        .toBe(count)
    }
  }
  await checkpoints(1)
  const time = (v: Locator) => v.evaluate((el: HTMLVideoElement) => el.currentTime)
  const start = await time(left)
  await owner.click('play')
  for (const video of [left, right]) {
    await expect.poll(() => time(video), { timeout }).toBeGreaterThan(start + 1.5)
  }
  await friend.click('pause')
  const settled = async () => {
    for (const video of [left, right]) {
      await expect(video).toHaveJSProperty('paused', true, { timeout })
      await expect
        .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout })
        .toBeGreaterThanOrEqual(2)
    }
    await expect
      .poll(async () => Math.abs((await time(left)) - (await time(right))), { timeout })
      .toBeLessThan(0.2)
  }
  await settled()
  const paused = await time(left)
  await b.reload({ waitUntil: 'domcontentloaded' })
  await settled()
  assert(Math.abs((await time(right)) - paused) < 0.2)
  await friend.click('play')
  for (const video of [left, right])
    await expect.poll(() => time(video), { timeout }).toBeGreaterThan(paused + 1)
  await owner.click('pause')
  await settled()
  await friend.click('leave')
  await owner.click('leave')
  await checkpoints(0)
  console.log('Shared play, guest pause, refresh recovery and session cleanup passed.')
}

const assets = await checkServices()
console.log('Verified the ZIP, production relay, invitation and privacy responses.')
const host = await cleanProfile()
try {
  const guest = await cleanProfile()
  try {
    await playback(host, guest)
  } finally {
    await guest.close()
  }
} finally {
  await host.close()
}
