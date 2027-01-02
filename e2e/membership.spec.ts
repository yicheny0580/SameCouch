import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { connect } from 'node:tls'
import { expect, test, type BrowserContext, type Worker } from '@playwright/test'
import { localIdentity, owner, site } from '../apps/worker/test/local-identity'
import { baseURL, triggerAction } from './chromium'
import { measureGap, movie, position } from './friends'
import { nativePanel } from './native-panel'
import { previewInvitation, previewProfile } from './preview'

type Runtime = Awaited<ReturnType<typeof localIdentity>>

// Read the local workerd test certificate before starting the two disposable
// profiles. No HTTP data is sent and the system trust store stays unchanged.
async function loopback(runtime: Runtime) {
  const { port, protocol, hostname } = await runtime.mf.ready
  expect([protocol, hostname]).toEqual(['https:', '127.0.0.1'])
  const socket = connect({ host: '127.0.0.1', port: Number(port), rejectUnauthorized: false })
  try {
    await once(socket, 'secureConnect')
    const key = socket.getPeerX509Certificate()?.publicKey.export({ format: 'der', type: 'spki' })
    if (!key) throw new Error('Missing local test certificate')
    return { port, pin: createHash('sha256').update(key).digest('base64') }
  } finally {
    socket.destroy()
  }
}

async function issueLink({ request }: Runtime) {
  const headers = {
    'Cf-Access-Jwt-Assertion':
      'fixture.' + btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 300 })) + '.fixture',
  }
  const home = await request('/admin', { headers })
  const Cookie = home.headers.get('Set-Cookie')?.split(';')[0]
  const csrf = Cookie?.split('=')[1]
  if (!Cookie || !csrf) throw new Error('Missing owner form cookie')
  const result = await request('/admin/members', {
    method: 'POST',
    headers: {
      ...headers,
      Cookie,
      Origin: site,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf, action: 'create-review' }).toString(),
  })
  const link = /https:\/\/relay\.example\.invalid\/review#[\w-]{43}/.exec(await result.text())?.[0]
  if (!link) throw new Error('Expected a private invitation')
  return link
}

// Only replace the hop to Google. Chromium handles the actual callback,
// HttpOnly cookies, cross-origin extension upgrades and encrypted room.
async function signIn(profile: BrowserContext, { request, google }: Runtime, link?: string) {
  const page = await profile.newPage()
  const login = site + '/v1/sign-in'
  await page.route(login, async (route) => {
    const start = await request('/v1/sign-in')
    const Location = google.callback(start.headers.get('Location')!, {
      email: 'reviewer@example.invalid',
      subject: 'reviewer-id',
    })
    expect(new URL(Location).origin).toBe(site)
    await route.fulfill({
      status: 302,
      headers: { Location, 'Set-Cookie': start.headers.get('Set-Cookie')! },
    })
  })
  await page.goto(link ?? login)
  if (link) {
    await expect.poll(() => page.url() === site + '/review').toBe(true)
    await page.getByRole('button', { name: 'Continue with Google' }).click()
  }
  await expect(page.getByRole('heading', { name: 'Signed in to SameCouch' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Members' })).toHaveCount(0)
  // Check what Chromium retained without exposing the credential in failures.
  const expires = (await profile.cookies(site)).find((c) => c.name === '__Host-sc-session')?.expires
  const remaining = (expires ?? 0) - Date.now() / 1000
  expect(remaining).toBeGreaterThan(180 * 86_400 - 60)
  expect(remaining).toBeLessThanOrEqual(180 * 86_400 + 1)
  await page.close()
}

async function viewer(profile: BrowserContext) {
  const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
  const browser = profile.browser()
  if (!browser) throw new Error('Missing Chromium session')
  const session = await browser.newBrowserCDPSession()
  const page = await profile.newPage()
  const panel = () => nativePanel(session, worker.url())
  return { page, panel, worker }
}

test('sign-in from a video returns to that tab and shares with no second toolbar click', async () => {
  const runtime = await localIdentity(owner, true)
  let profile: BrowserContext | undefined
  try {
    profile = await previewProfile(await loopback(runtime))
    const { page, panel, worker } = await viewer(profile)
    await page.goto(baseURL + '/basic')
    await triggerAction(page, worker)
    const host = await panel()
    const [login] = await Promise.all([profile.waitForEvent('page'), host.click('sign-in')])
    // Chrome can initiate the navigation before Playwright attaches to a new
    // tab. The test profile resolves the Google hop to the loopback server.
    await expect.poll(() => URL.parse(login.url())?.hostname).toBe('accounts.google.com')
    const callback = runtime.google.callback(login.url(), { email: owner, subject: 'owner-id' })
    expect(new URL(callback).origin).toBe(site)
    await login.goto(callback)
    await expect(login.getByRole('heading', { name: 'Signed in to SameCouch' })).toBeVisible()
    await expect
      .poll(
        () =>
          worker.evaluate(
            async () =>
              (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url?.endsWith(
                '/basic',
              ) === true,
          ),
        { message: 'the original video tab is active and still granted' },
      )
      .toBe(true)
    await host.click('create-share')
    await expect.poll(() => host.visible('attached')).toBe(true)
    await host.click('leave')
  } finally {
    await profile?.close()
    await runtime.mf.dispose()
  }
})

test('a second tab on the same site can start an empty room or grant access and share', async () => {
  const runtime = await localIdentity(owner, true)
  let profile: BrowserContext | undefined
  try {
    profile = await previewProfile(await loopback(runtime))
    await signIn(profile, runtime, await issueLink(runtime))
    const { page, panel, worker } = await viewer(profile)
    await page.goto(baseURL + '/basic')
    await triggerAction(page, worker)
    const host = await panel()
    await expect.poll(() => host.visible('create-share')).toBe(true)
    await expect.poll(() => host.visible('site-access')).toBe(true)
    await page.reload()
    await expect.poll(() => host.visible('create-share')).toBe(true)
    const next = await profile.newPage()
    await next.goto(baseURL + '/strict-csp')
    await next.bringToFront()
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const [current] = await chrome.tabs.query({ active: true, currentWindow: true })
          return !!current?.id && !current.url
        }),
      )
      .toBe(true)
    await expect.poll(() => host.visible('create-share')).toBe(false)
    expect(await host.visible('site-access')).toBe(false)
    await host.click('create')
    await expect.poll(() => host.visible('connected')).toBe(true)
    expect(await host.visible('attached')).toBe(false)
    await host.click('leave')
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
    // Exit clears rooms and closes the native panel, preserving the user's
    // sign-in and the first tab's existing one-time access.
    await page.bringToFront()
    await triggerAction(page, worker)
    const home = await panel()
    await expect.poll(() => home.visible('create-share')).toBe(true)
    await next.bringToFront()
    await expect.poll(() => home.visible('create-share')).toBe(false)
    expect(await home.visible('create')).toBe(true)
    await triggerAction(next, worker)
    await home.click('create-share')
    await expect.poll(() => home.visible('attached')).toBe(true)
    await home.click('leave')
  } finally {
    await profile?.close()
    await runtime.mf.dispose()
  }
})

async function countSessionProbes(worker: Worker) {
  // Count only session probes. Forward every real socket and never collect URLs or cookies.
  const counter = await worker.evaluateHandle(() => {
    let count = 0
    globalThis.WebSocket = new Proxy(WebSocket, {
      construct(target, args) {
        const socket = Reflect.construct(target, args) as WebSocket
        if (new URL(socket.url).pathname === '/v1/session') count++
        return socket
      },
    })
    return () => count
  })
  return () => counter.evaluate((read) => read())
}

test('opening the panel reuses a successful check and an online room needs no probe', async () => {
  const runtime = await localIdentity(owner, true)
  let profile: BrowserContext | undefined
  try {
    profile = await previewProfile(await loopback(runtime))
    await signIn(profile, runtime, await issueLink(runtime))
    const { page, panel, worker } = await viewer(profile)
    const probes = await countSessionProbes(worker)
    const expectClosed = () =>
      expect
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
    const hide = async () => {
      await triggerAction(page, worker)
      await expectClosed()
    }
    await page.goto(baseURL + '/basic')
    for (let i = 0; i < 3; i++) {
      await triggerAction(page, worker)
      const welcome = await panel()
      await expect.poll(() => welcome.visible('create-share')).toBe(true)
      await hide()
    }
    await triggerAction(page, worker)
    const host = await panel()
    await host.click('create-share')
    await expect.poll(() => host.visible('connected')).toBe(true)
    const onHome = await probes()
    await hide()
    // Even after the timestamp has expired, the connected room speaks for itself.
    await worker.evaluate(() =>
      chrome.storage.session.set({ accessCheckedAt: Date.now() - 900_000 }),
    )
    await triggerAction(page, worker)
    const reopened = await panel()
    await expect.poll(() => reopened.visible('connected')).toBe(true)
    const inRoom = await probes()
    expect({ onHome, inRoom }).toEqual({ onHome: 1, inRoom: 1 })
    await reopened.click('leave')
    await expectClosed()
    expect(await probes()).toBe(1)
    // Returning to the welcome screen after expiry needs exactly one fresh check.
    await triggerAction(page, worker)
    const returned = await panel()
    await expect.poll(() => returned.visible('create')).toBe(true)
    expect(await probes()).toBe(2)
  } finally {
    await profile?.close()
    await runtime.mf.dispose()
  }
})

test('a warm welcome cannot restore revoked access or keep an offline room signed in', async () => {
  const runtime = await localIdentity(owner, true)
  let profile: BrowserContext | undefined
  try {
    profile = await previewProfile(await loopback(runtime))
    await signIn(profile, runtime, await issueLink(runtime))
    const { page, panel, worker } = await viewer(profile)
    await page.goto(baseURL + '/basic')
    await triggerAction(page, worker)
    const host = await panel()
    await expect.poll(() => host.visible('create')).toBe(true)
    const cached = () =>
      worker.evaluate(
        async () =>
          typeof (await chrome.storage.session.get('accessCheckedAt')).accessCheckedAt === 'number',
      )
    expect(await cached()).toBe(true)
    // This is the isolated D1 fixture. The browser still has its original cookie.
    await runtime.db.prepare('DELETE FROM sessions').run()
    await host.click('create')
    await expect.poll(() => host.visible('sign-in')).toBe(true)
    expect(await host.visible('connected')).toBe(false)
    expect(await cached()).toBe(false)
    await host.click('leave')
  } finally {
    await profile?.close()
    await runtime.mf.dispose()
  }
})

test('a rejected pairing rechecks sign-in, but a mistyped code stays local', async () => {
  const runtime = await localIdentity(owner, true)
  let profile: BrowserContext | undefined
  try {
    profile = await previewProfile(await loopback(runtime))
    await signIn(profile, runtime, await issueLink(runtime))
    const { page, worker } = await viewer(profile)
    const probes = await countSessionProbes(worker)
    await page.goto(new URL('/sidepanel.html', worker.url()).href)
    const input = page.getByTestId('join-input')
    await expect(input).toBeVisible()
    await runtime.db.prepare('DELETE FROM sessions').run()
    await input.fill('short')
    await page.getByTestId('join').click()
    await expect(page.getByRole('alert')).toContainText('12-character code')
    expect(await probes()).toBe(1)
    await input.fill('ABCD-EF23-4567')
    await page.getByTestId('join').click()
    await expect(page.getByTestId('sign-in')).toBeVisible()
    expect(await probes()).toBe(2)
    await expect(page.getByTestId('connected')).toHaveCount(0)
  } finally {
    await profile?.close()
    await runtime.mf.dispose()
  }
})

test('new guest can start playback only after their own tab connects', async () => {
  const runtime = await localIdentity(owner, true)
  const profiles: BrowserContext[] = []
  try {
    const tls = await loopback(runtime)
    const first = await previewProfile(tls)
    profiles.push(first)
    const second = await previewProfile(tls)
    profiles.push(second)
    await signIn(first, runtime, await issueLink(runtime))
    await signIn(second, runtime)
    const a = await viewer(first)
    const b = await viewer(second)
    await a.page.goto(baseURL + '/basic')
    await triggerAction(a.page, a.worker)
    const host = await a.panel()
    await host.click('create-share')
    await expect.poll(() => host.visible('attached')).toBe(true)
    const invitation = await host.invitation()
    await previewInvitation(second, new URL(invitation).pathname)
    await b.page.goto(invitation)
    await b.page.locator('[data-join]').click()
    await b.page.waitForFunction(() => !location.hash)
    const guest = await b.panel()
    await expect.poll(() => guest.visible('connected')).toBe(true)
    expect(await guest.visible('play')).toBe(false)
    expect(await guest.visible('choose')).toBe(false)
    const [opened] = await Promise.all([second.waitForEvent('page'), guest.click('reopen')])
    await expect(opened).toHaveURL(a.page.url())
    await expect(movie(opened)).toHaveJSProperty('readyState', 4)
    expect(await guest.visible('attached')).toBe(false)
    await expect.poll(() => guest.visible('site-access')).toBe(true)
    expect(await guest.visible('play')).toBe(false)
    expect(await guest.visible('reopen')).toBe(false)
    expect(await guest.visible('choose')).toBe(false)
    for (const page of [a.page, opened]) await expect(movie(page)).toHaveJSProperty('paused', true)
    await triggerAction(opened, b.worker)
    await expect.poll(() => guest.visible('attached')).toBe(true)
    // Exercise the site's own controls on the new tab first. A working
    // panel Play alone doesn't prove the video can drive the room.
    await expect.poll(() => guest.visible('play')).toBe(true)
    await opened.getByTestId('fixture-play').click()
    for (const page of [a.page, opened])
      await expect.poll(() => position(movie(page))).toBeGreaterThan(0.5)
    await expect
      .poll(async () => (await measureGap(movie(a.page), movie(opened))).median ?? Infinity)
      .toBeLessThanOrEqual(0.15)
    await opened.getByTestId('fixture-pause').click()
    for (const page of [a.page, opened]) await expect(movie(page)).toHaveJSProperty('paused', true)
    await guest.click('play')
    for (const page of [a.page, opened]) await expect(movie(page)).toHaveJSProperty('paused', false)
    await guest.click('pause')
    for (const page of [a.page, opened]) await expect(movie(page)).toHaveJSProperty('paused', true)
    await guest.click('leave')
    await host.click('leave')
  } finally {
    await Promise.allSettled(profiles.map((p) => p.close()))
    await runtime.mf.dispose()
  }
})

test('one reviewer signs in twice and joins a room in two clean profiles', async () => {
  const runtime = await localIdentity(owner, true)
  const profiles: BrowserContext[] = []
  try {
    const tls = await loopback(runtime)
    const first = await previewProfile(tls)
    profiles.push(first)
    const second = await previewProfile(tls)
    profiles.push(second)
    await signIn(first, runtime, await issueLink(runtime))
    await signIn(second, runtime)
    expect(await runtime.db.prepare('SELECT count(*) AS n FROM sessions').first('n')).toBe(2)
    expect(
      await runtime.db.prepare('SELECT count(*) AS n FROM members WHERE reviewer=1').first('n'),
    ).toBe(1)
    const a = await viewer(first)
    const b = await viewer(second)
    // Serve the lab under a reserved HTTPS origin to exercise the packaged
    // extension's real activeTab lifetime, with no local development grants.
    const player = 'https://player.example.invalid'
    for (const profile of profiles) {
      await profile.route(player + '/**', async (route) => {
        const { pathname, search } = new URL(route.request().url())
        const response = await route.fetch({ url: baseURL + pathname + search })
        await route.fulfill({ response })
      })
    }
    await a.page.goto(player + '/watch/one')
    await triggerAction(a.page, a.worker)
    const host = await a.panel()
    await host.click('create')
    await host.click('share')
    await expect.poll(() => host.visible('attached')).toBe(true)
    const invitation = await host.invitation()
    const join = new URL(invitation)
    expect(join.origin).toBe('https://join.example.invalid')
    await previewInvitation(second, join.pathname)
    await b.page.goto(invitation)
    await b.page.locator('[data-join]').click()
    await b.page.waitForFunction(() => !location.hash)
    const guest = await b.panel()
    await expect.poll(() => guest.visible('connected')).toBe(true)
    await b.page.goto(player + '/watch/one')
    await triggerAction(b.page, b.worker)
    const friend = await b.panel()
    await friend.click('share')
    await expect.poll(() => friend.visible('attached')).toBe(true)
    await b.page.getByTestId('fixture-seek').click()
    await expect
      .poll(() =>
        a.page
          .locator('video')
          .first()
          .evaluate((video) => (video as HTMLVideoElement).currentTime),
      )
      .toBeCloseTo(74, 1)
    await friend.click('follow-host')
    await a.page.goto(player + '/watch/two')
    await expect(movie(a.page)).toHaveJSProperty('readyState', 4)
    await expect(b.page).toHaveURL(player + '/watch/one')
    await host.click('share-new')
    await expect(b.page).toHaveURL(player + '/watch/two')
    await expect.poll(() => friend.visible('attached')).toBe(true)
    await a.page.getByTestId('fixture-seek').click()
    await expect.poll(() => position(movie(b.page))).toBeCloseTo(74, 1)
    // Following cannot authorize arbitrary destinations or grant site access.
    // The loopback page still needs both an explicit open and a toolbar click.
    const next = await first.newPage()
    await next.goto(baseURL.replace('localhost', '127.0.0.1') + '/strict-csp')
    await triggerAction(next, a.worker)
    await host.click('share-new')
    await expect.poll(() => friend.visible('attached')).toBe(false)
    await expect.poll(() => friend.visible('reopen')).toBe(true)
    await expect(b.page).toHaveURL(player + '/watch/two')
    await next.getByTestId('fixture-seek').click()
    await expect.poll(() => position(movie(next))).toBeCloseTo(74, 1)
    const [opened] = await Promise.all([second.waitForEvent('page'), friend.click('reopen')])
    await expect(opened).toHaveURL(next.url())
    await expect(movie(opened)).toHaveJSProperty('readyState', 4)
    await expect.poll(() => friend.visible('reopen')).toBe(false)
    expect(await friend.visible('attached')).toBe(false)
    expect(await position(movie(opened))).toBe(0)
    await triggerAction(opened, b.worker)
    await expect.poll(() => friend.visible('attached')).toBe(true)
    await expect.poll(() => position(movie(opened))).toBeCloseTo(74, 1)
    await friend.click('leave')
    await host.click('leave')
    await b.page.goto(site + '/account')
    await b.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(b.page.getByRole('heading', { name: 'Signed out of SameCouch' })).toBeVisible()
    await a.page.goto(site + '/account')
    await expect(a.page.getByRole('heading', { name: 'Signed in to SameCouch' })).toBeVisible()
  } finally {
    await Promise.allSettled(profiles.map((p) => p.close()))
    await runtime.mf.dispose()
  }
})
