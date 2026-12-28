import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { validateStoreArchive } from '../scripts/artifacts'
import { accessOrigin, authMode, expectedLogin, expectedGoogleLogin } from '../scripts/check-access'
import { checkDeployment } from '../scripts/check-deployment'
import { releaseConfig } from '../scripts/release-config'
import { triggerAction } from './chromium'
import { nativePanel } from './native-panel'

// Explicit post-deploy check. No personal profile, saved auth, traces or clipboard.
const env = { ...process.env, SAMECOUCH_BUILD: 'store' }
const config = releaseConfig(env)
const signIn = config.relay.replace(/^wss:/, 'https:') + '/v1/sign-in'
if (!config.out || process.env.DEBUG || process.env.PWDEBUG)
  throw new Error(
    'Check the store configuration and turn off debug logging before using an invite.',
  )
const extension = resolve(config.out, 'extension')
const example = 'https://www.w3.org/2010/05/video/mediaevents.html'
const timeout = 20_000
const google = authMode(process.env.SAMECOUCH_AUTH_MODE) === 'hybrid'
const browserLogin = google || process.env.SAMECOUCH_BROWSER_LOGIN === '1'

// Keep email and PIN off the command line, disk, diagnostic logs and shell history.
async function prompt(label: string) {
  if (!process.stdin.isTTY)
    throw new Error('Run the deployed smoke test in an interactive terminal.')
  const sink = new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
  const reader = createInterface({
    input: process.stdin,
    output: sink,
    terminal: true,
    historySize: 0,
  })
  try {
    process.stdout.write(label + ' (hidden) ')
    return (await reader.question('', { signal: AbortSignal.timeout(300_000) })).trim()
  } finally {
    reader.close()
    process.stdout.write('\n')
  }
}

async function signInProfile(profile: BrowserContext, role: string) {
  const page = await profile.newPage()
  try {
    if (google) {
      // Check the first hop in memory. Google can redirect again before the page
      // loads. Never accept passwords, cookies or Google codes in the terminal.
      const first = page.waitForResponse((r) => r.url() === signIn)
      const [response] = await Promise.all([first, page.goto(signIn)])
      const target = await response.headerValue('location')
      if (!target || !expectedGoogleLogin(new URL(target), new URL(signIn))) throw new Error()
      await page.bringToFront()
      console.log(role + ' profile ready. Sign in with an invited Google account in that window.')
      await page.waitForURL(
        (url) => url.origin === new URL(signIn).origin && url.pathname === '/account',
        { timeout: 600_000 },
      )
    } else {
      await page.goto(signIn)
      const login = new URL(page.url())
      const tenant = accessOrigin()
      if (!expectedLogin(login, new URL(signIn), tenant)) throw new Error()
      if (browserLogin) {
        await page.bringToFront()
        console.log(
          role + ' profile ready. Complete the email and PIN in its temporary browser window.',
        )
        await page.waitForURL(signIn, { timeout: 600_000 })
      } else {
        async function enter(input: Locator, label: string) {
          const value = await prompt(role + ' ' + label)
          const destination = await input.evaluate((node: HTMLInputElement) => node.form?.action)
          if (
            new URL(page.url()).origin !== tenant ||
            !destination ||
            new URL(destination).origin !== tenant
          )
            throw new Error()
          await input.fill(value)
        }
        const email = page.locator('input[name=email]')
        await email.waitFor()
        await enter(email, 'approved email')
        await page.locator('button[form=totp-form]').click()
        await page.waitForLoadState('domcontentloaded')
        const code = page.locator('input[name=code], input[autocomplete=one-time-code]').first()
        await code.waitFor()
        if (new URL(page.url()).origin !== login.origin) throw new Error()
        await enter(code, 'one-time PIN')
        await code.press('Enter')
        await page.waitForURL(signIn)
      }
    }
    await expect(page.getByRole('heading', { name: 'Signed in to SameCouch' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Install for Chrome' })).toHaveAttribute(
      'href',
      'https://chromewebstore.google.com/detail/' + config.listing,
    )
    console.log(role + ' sign-in and install destination verified.')
  } catch {
    throw new Error(
      role +
        (google
          ? ' sign-in failed. Check your Google account and membership.'
          : ' sign-in failed. Check the approved email, Access page and one-time PIN.'),
    )
  } finally {
    await page.close()
  }
}

async function cleanProfile() {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: !browserLogin,
    viewport: null,
    chromiumSandbox: process.platform !== 'linux' || process.getuid?.() !== 0,
    args: [
      ...(!browserLogin ? ['--disable-gpu'] : []),
      '--mute-audio',
      '--enable-unsafe-extension-debugging',
      ...(!browserLogin && process.platform === 'darwin' ? ['--disable-audio-output'] : []),
    ],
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
  await expect(installLink).toHaveAttribute('href', signIn)
  await expect(installLink).toBeVisible()
  const login = page.locator('[data-login]')
  await expect(login).toBeHidden()
  const documentStart = await page.evaluate(() => performance.timeOrigin)
  const installed = await install(guest)
  await expect(login).toHaveAttribute('href', signIn)
  await expect(login).toBeVisible()
  await page.locator('[data-join]').click()
  await page.waitForFunction(() => !location.hash)
  assert.equal(await page.evaluate(() => performance.timeOrigin), documentStart)
  await expect(installLink).toBeHidden()
  await page.unrouteAll({ behavior: 'wait' })
  assert(!rejected)
  return { page, ...installed }
}

// Keep the profiles running without a player. Only read aggregate checkpoint
// state from the extension. Do not send probes or room events to keep it alive.
async function checkExpiry(viewers: Awaited<ReturnType<typeof install>>[], videos: Page[]) {
  for (const page of videos) await page.context().newPage()
  const start = performance.now()
  const elapsed = () => Math.round((performance.now() - start) / 1000)
  await Promise.all(videos.map((page) => page.close()))
  const states = () =>
    Promise.all(
      viewers.map(({ worker }) =>
        worker.evaluate(async () => {
          const { resume } = await chrome.storage.session.get('resume')
          const room = Array.isArray(resume) ? resume[0]?.room : null
          const contexts = await chrome.runtime.getContexts({
            contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
          })
          return {
            waiting: room?.emptySince != null && !room.intent && !room.anchor?.playing,
            gone: Array.isArray(resume) && !resume.length,
            offscreen: contexts.length,
          }
        }),
      ),
    )
  await expect.poll(async () => (await states()).every((v) => v.waiting), { timeout }).toBe(true)
  console.log(
    'Both video tabs closed. Both profiles registered the empty room after ' +
      elapsed() +
      ' seconds.',
  )
  while (elapsed() < 590) {
    await delay(10_000)
    assert(
      (await states()).every((v) => v.waiting),
      'A room ended early or resumed unexpectedly',
    )
  }
  console.log('Both profiles still retained the paused room after ' + elapsed() + ' seconds.')
  await expect
    .poll(async () => (await states()).every((v) => v.gone), { timeout: 65_000 })
    .toBe(true)
  console.log('Both checkpoints cleared after ' + elapsed() + ' seconds.')
  await expect
    .poll(async () => (await states()).every((v) => !v.offscreen), { timeout: 45_000 })
    .toBe(true)
  console.log('Both offscreen documents released after ' + elapsed() + ' seconds.')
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
  if (process.env.SAMECOUCH_EXPIRY_TEST === '1') return checkExpiry([first, second], [a, b])
  await friend.click('leave')
  await owner.click('leave')
  await checkpoints(0)
  console.log('Shared play, guest pause, refresh recovery and session cleanup passed.')
}

await validateStoreArchive(config, process.env.SAMECOUCH_SUBMITTED_SHA256)
const assets = await checkDeployment(config)
console.log('Verified the ZIP, production relay, invitation and privacy responses.')
const host = await cleanProfile()
try {
  const guest = await cleanProfile()
  try {
    await signInProfile(host, 'Host')
    await signInProfile(guest, 'Guest')
    await playback(host, guest)
  } finally {
    await guest.close()
  }
} finally {
  await host.close()
}
