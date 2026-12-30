import { expect } from '@playwright/test'
import { baseURL } from './chromium'
import { movie, openPanel, position, test } from './friends'

test('a locale redirect during first share uses the new document with no second click', async ({
  start,
}) => {
  const { guest } = await start()
  const panel = await openPanel(guest)
  // Reload after the first candidate, inside the discovery window. Listen
  // for the event type only. No room, invite or player data leaves Chrome.
  const discovery = panel.evaluate(
    () =>
      new Promise<void>((resolve) => {
        function first(event: { to?: string; input?: { message?: { type?: string } } }) {
          if (event.to !== 'engine' || event.input?.message?.type !== 'candidates') return
          chrome.runtime.onMessage.removeListener(first)
          resolve()
        }
        chrome.runtime.onMessage.addListener(first)
      }),
  )
  await panel.getByTestId('create-share').click()
  await discovery
  await guest.goto(baseURL + '/basic?lang=en')
  await expect(panel.getByTestId('attached')).toBeVisible()
  await panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(movie(guest))).toBeCloseTo(10, 1)
})

test('one-click sharing of an already playing video does not replay the discovery interval', async ({
  start,
}) => {
  const { guest } = await start()
  const video = movie(guest)
  await guest.getByTestId('fixture-play').click()
  await expect.poll(() => position(video)).toBeGreaterThan(0.5)
  const panel = await openPanel(guest)
  const events = await video.evaluateHandle((element) => {
    const counts = { seeks: 0, pauses: 0 }
    element.addEventListener('seeking', () => counts.seeks++)
    element.addEventListener('pause', () => counts.pauses++)
    return counts
  })
  await panel.getByTestId('create-share').click()
  await expect(panel.getByTestId('attached')).toBeVisible()
  await expect(panel.getByTestId('pause')).toBeVisible()
  const attached = await position(video)
  await expect.poll(() => position(video)).toBeGreaterThan(attached + 1)
  expect(await events.jsonValue()).toEqual({ seeks: 0, pauses: 0 })
  await events.dispose()
})

test('one click creates a room with the current video and a matching reload needs no click', async ({
  start,
}) => {
  const { guest } = await start()
  const panel = await openPanel(guest)
  await panel.getByRole('button', { name: 'Create room and share video' }).click()
  await expect(panel.getByTestId('attached')).toBeVisible()
  await expect(panel.getByRole('heading', { name: /Basic player/ })).toBeVisible()
  await panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(movie(guest))).toBeCloseTo(10, 1)
  await guest.reload()
  await expect.poll(() => position(movie(guest))).toBeCloseTo(10, 1)
})

test('a full navigation with an unchanged video ID keeps the player connected and able to pause', async ({
  start,
}) => {
  const { mia } = await start()
  await mia.page.getByTestId('fixture-seek').click()
  await expect(mia.panel.getByTestId('seek')).toHaveAttribute('aria-valuetext', '01:14')
  // Changing a tracking or locale parameter can replace the document without
  // Chrome emitting a separate loading event for the previous URL.
  await mia.page.goto(baseURL + '/basic?lang=en')
  await expect.poll(() => position(mia.video), { timeout: 3500 }).toBeCloseTo(74, 1)
  await mia.panel.getByTestId('play').click()
  await expect(mia.video).toHaveJSProperty('paused', false)
  await mia.page.getByTestId('fixture-pause').click()
  await expect(mia.panel.getByTestId('play')).toBeVisible()
})

test('closing a solo video clears its clock and one click shares the next tab from its own position', async ({
  start,
}) => {
  const { mia } = await start()
  const context = mia.page.context()
  await mia.page.getByTestId('fixture-seek').click()
  await expect(mia.panel.getByRole('slider')).toHaveAttribute('aria-valuetext', '01:14')
  await mia.page.close()
  await expect(mia.panel.getByTestId('attached')).toHaveCount(0)
  const stale = mia.panel.getByRole('heading', { name: /Basic player/ })
  expect.soft(await stale.count(), 'The closed tab still appears as the current video').toBe(0)
  expect
    .soft(await mia.panel.getByRole('slider').count(), 'A closed video still has a timeline')
    .toBe(0)

  const other = await context.newPage()
  await other.goto(baseURL.replace('localhost', '127.0.0.1') + '/shadow-dom')
  const video = movie(other)
  await expect(video).toHaveJSProperty('readyState', 4)
  await video.evaluate((node) => {
    ;(node as HTMLVideoElement).currentTime = 12
  })
  const panel = await openPanel(other)
  await expect(panel.getByTestId('connected')).toBeVisible()
  await expect(panel.getByTestId('attached')).toHaveCount(0)
  expect.soft(await panel.getByTestId('share').innerText()).toBe('Share current video')
  await panel.getByTestId('share').click()
  await expect(panel.getByTestId('attached')).toContainText('127.0.0.1')
  await expect(panel.getByRole('heading', { name: /Shadow DOM/ })).toBeVisible({ timeout: 3000 })
  await expect(panel.getByRole('slider')).toHaveAttribute('aria-valuetext', '00:12')
  await expect.poll(() => position(video)).toBeCloseTo(12, 1)
  await expect(video).toHaveJSProperty('paused', true)
  await panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(video)).toBeCloseTo(22, 1)
  await expect(stale).toHaveCount(0)
})

test('choose a tab, preview two equal videos and control only the chosen one', async ({
  start,
}) => {
  const { mia } = await start()
  const { panel } = mia
  const other = await mia.page.context().newPage()
  await other.goto(baseURL + '/strict-csp')
  await movie(other).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLVideoElement
    copy.id = 'alternate'
    const parent = el.parentElement!
    parent.style.display = 'flex'
    for (const player of [el as HTMLVideoElement, copy]) {
      player.style.width = '50%'
      player.style.minWidth = '0'
    }
    parent.append(copy)
  })
  const alternate = other.locator('video#alternate')
  await expect(alternate).toHaveJSProperty('readyState', 4)
  await alternate.evaluate((node) => {
    ;(node as HTMLVideoElement).currentTime = 26
  })
  await panel.setViewportSize({ width: 320, height: 700 })
  const choose = panel.getByRole('button', { name: 'Choose video' })
  await expect(choose).toBeInViewport()
  await choose.click()
  const tabs = panel.getByRole('group', { name: 'Choose video' })
  const mode = tabs.getByRole('group', { name: 'Use selection' })
  await expect(tabs.getByRole('button', { name: /Video 1/ })).toBeVisible()
  await expect(mode).toHaveCount(0)
  await tabs.getByRole('button', { name: /Strict CSP/ }).click()
  await expect(mode).toBeVisible()
  const second = tabs.getByRole('button', { name: /Video 2/ })
  await expect(second).toContainText('00:26')
  const header = tabs.getByRole('button', { name: /Strict CSP/ })
  await second.hover()
  await expect.poll(() => alternate.evaluate((el) => el.getAnimations().length)).toBe(1)
  await header.click()
  await expect(mode).toHaveCount(0)
  await expect(header).toHaveAttribute('aria-expanded', 'false', { timeout: 3000 })
  await expect(header).toBeFocused()
  await expect(second).toHaveCount(0)
  await expect.poll(() => alternate.evaluate((el) => el.getAnimations().length)).toBe(0)
  await expect(panel.getByRole('heading', { name: /Basic player/ })).toBeVisible()
  await header.press('Enter')
  await expect(second).toContainText('00:26')
  await header.press('Space')
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await header.click()
  await expect(second).toContainText('00:26')
  await expect(tabs.getByRole('button', { name: /Video 1/ })).toContainText('00:00')
  expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await second.focus()
  await expect.poll(() => alternate.evaluate((el) => el.getAnimations().length)).toBe(1)
  expect(await position(movie(other))).toBe(0)
  await panel.keyboard.press('Escape')
  await expect(tabs).toBeHidden()
  await expect(choose).toBeFocused()
  await expect.poll(() => alternate.evaluate((el) => el.getAnimations().length)).toBe(0)
  await expect(panel.getByRole('heading', { name: /Basic player/ })).toBeVisible()

  await choose.click()
  await tabs.getByRole('button', { name: /Strict CSP/ }).click()
  await second.click()
  await expect(panel.getByRole('heading', { name: /Strict CSP/ })).toBeVisible()
  await expect(panel.getByRole('slider')).toHaveAttribute('aria-valuetext', '00:26')
  await panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(alternate)).toBeCloseTo(36, 1)
  expect(await position(movie(other))).toBe(0)
  expect(await position(mia.video)).toBe(0)
  await alternate.evaluate((el) => el.remove())
  await expect(panel.getByTestId('attached')).toHaveCount(0)
  await expect(tabs).toBeVisible({ timeout: 3000 })
  await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await expect(tabs).toBeVisible()
  await expect(tabs.getByRole('button', { name: /Video 1/ })).toHaveCount(0)
  expect(await position(movie(other))).toBe(0)
})

test('two tabs with the same URL stay independent until an explicit handoff', async ({ start }) => {
  const { mia } = await start()
  await mia.page.getByTestId('fixture-seek').click()
  await expect(mia.panel.getByTestId('seek')).toHaveAttribute('aria-valuetext', '01:14')
  const second = await mia.page.context().newPage()
  await second.goto(mia.page.url())
  await expect(movie(second)).toHaveJSProperty('readyState', 4)
  const panel = await openPanel(second)
  await panel.getByRole('button', { name: 'Choose video' }).click()
  const picker = panel.getByRole('group', { name: 'Choose video' })
  await expect(picker.getByRole('button', { name: /Basic player/ })).toHaveCount(2)
  await expect(picker.getByRole('button', { name: /Tab 2/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await picker.getByRole('button', { name: 'Match room time' }).click()
  expect(await position(movie(second))).toBe(0)
  await picker.getByRole('button', { name: /Video 1/ }).click()
  await expect.poll(() => position(movie(second))).toBeCloseTo(74, 1)
  await panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(movie(second))).toBeCloseTo(84, 1)
  expect(await position(mia.video)).toBeCloseTo(74, 1)
})

test('a guest can sync another copy without replacing the shared video or changing the host clock', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('lock').click()
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await sam.page.close()
  const page = await sam.panel.context().newPage()
  await page.goto(baseURL + '/shadow-dom')
  const panel = await openPanel(page)
  await expect(panel.getByRole('heading', { name: /Room · Basic player/ })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Share new video' })).toHaveCount(0)
  await panel.getByRole('button', { name: 'Attach my video' }).click()
  await expect(panel.getByRole('heading', { name: /Shadow DOM/ })).toBeVisible()
  await expect(panel.getByText(/Room timeline · Basic player/)).toBeVisible()
  await expect.poll(() => position(movie(page))).toBeCloseTo(74, 1)
  await expect(mia.panel.getByRole('heading', { name: /Basic player/ })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Play room' })).toBeDisabled()
  await panel.getByRole('button', { name: 'Choose video' }).click()
  await expect(panel.getByRole('button', { name: 'Set room video' })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: /Video 1/ })).toBeVisible()
  await expect(panel.getByText(/Only your player/)).toHaveCount(0)
  expect(await position(mia.video)).toBeCloseTo(74, 1)
})
