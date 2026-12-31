import { expect } from '@playwright/test'
import { baseURL } from './chromium'
import {
  expectTogether,
  fillInvite,
  movie,
  openPanel,
  position,
  test,
  trackGuestResume,
} from './friends'

test('a late viewer catches up once, either viewer can pause, and host-only playback follows the host', async ({
  start,
}) => {
  const { mia, guest } = await start()
  await mia.page.getByTestId('fixture-seek').click()
  await expect(mia.panel.getByTestId('seek')).toHaveAttribute('aria-valuetext', '01:14')
  await mia.panel.getByTestId('play').click()
  await expect.poll(() => position(mia.video)).toBeGreaterThan(75)

  const panel = await openPanel(guest)
  const sam = { panel, page: guest, video: movie(guest) }
  await panel.getByTestId('nickname').fill('Sam')
  await fillInvite(panel, await mia.panel.getByTestId('invite').inputValue())
  await panel.getByTestId('join').click()
  await expect(panel.getByTestId('connected')).toBeVisible()
  await expect(panel.getByTestId('attached')).toHaveCount(0)
  await expect(mia.video).toHaveJSProperty('paused', false)
  await panel.getByRole('button', { name: 'Attach my video' }).click()
  await expect.poll(() => position(sam.video)).toBeGreaterThan(75)
  await expectTogether(mia, sam)

  await guest.getByTestId('fixture-pause').click()
  await expect(mia.video).toHaveJSProperty('paused', true)
  await expect(sam.video).toHaveJSProperty('paused', true)
  await expect
    .poll(async () => Math.abs((await position(mia.video)) - (await position(sam.video))))
    .toBeLessThan(0.2)
  await panel.getByTestId('play').click()
  await expect(mia.video).toHaveJSProperty('paused', false)
  await mia.panel.getByTestId('pause').click()
  await expect(sam.video).toHaveJSProperty('paused', true)

  await mia.panel.getByTestId('lock').click()
  await expect(panel.getByTestId('play')).toBeDisabled()
  await mia.panel.getByTestId('play').click()
  await expect(sam.video).toHaveJSProperty('paused', false)
  const checkResume = await trackGuestResume(sam.video)
  await guest.getByTestId('fixture-pause').click()
  await expect(mia.video).toHaveJSProperty('paused', false)
  await expectTogether(mia, sam)
  await checkResume()
  await mia.panel.getByTestId('leave').click()
  await expect(panel.getByTestId('pause')).toBeEnabled()
  await expect(sam.video).toHaveJSProperty('paused', false)
  await panel.getByTestId('pause').click()
  await expect(sam.video).toHaveJSProperty('paused', true)
})

test('Couch mode waits for a closed host tab and releases the follower after the missing-player timeout', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('play').click()
  await expectTogether(mia, sam)
  const start = Date.now()
  await mia.page.close()
  const waiting = sam.panel.getByText('Waiting for Mia', { exact: true })
  await expect(waiting).toBeVisible()
  const hold = Date.now()
  await expect(sam.video).toHaveJSProperty('paused', true)
  await expect(sam.panel.getByRole('button', { name: 'Continue now' })).toBeEnabled()
  await expect(mia.panel.getByTestId('attached')).toHaveCount(0)
  await expect(waiting).toBeHidden({ timeout: 45_000 })
  await expect(sam.video).toHaveJSProperty('paused', false)
  const resumed = Date.now()
  const at = await position(sam.video)
  await expect.poll(() => position(sam.video)).toBeGreaterThan(at + 0.5)
  console.log(
    'Tab close to wait',
    hold - start,
    'ms, tab close to automatic resume',
    resumed - start,
    'ms',
  )
  expect(resumed - start).toBeGreaterThanOrEqual(32_000)
})

test('a follower waits through a closed host tab and resumes on recovery without taking control', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('lock').click()
  await expect(sam.panel.getByTestId('play')).toBeDisabled()
  await mia.panel.getByTestId('play').click()
  await expectTogether(mia, sam)
  await mia.page.close()
  const waiting = sam.panel.getByText('Waiting for Mia', { exact: true })
  await expect(waiting).toBeVisible()
  await expect(sam.video).toHaveJSProperty('paused', true)
  await expect(sam.panel.getByRole('button', { name: 'Continue now' })).toHaveCount(0)
  await expect(mia.panel.getByRole('button', { name: 'Continue now' })).toBeEnabled()
  const [restored] = await Promise.all([
    mia.panel.context().waitForEvent('page'),
    mia.panel.getByTestId('reopen').click(),
  ])
  await expect(restored).toHaveURL(baseURL + '/basic')
  await expect(waiting).toBeHidden()
  await expect(sam.panel.getByTestId('pause')).toBeDisabled()
  await expectTogether({ ...mia, page: restored, video: movie(restored) }, sam)
})

test('a new share leaves the guest tab alone until the guest opens and syncs the new video', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  const next = await mia.page.context().newPage()
  await next.goto(baseURL + '/strict-csp')
  await expect(movie(next)).toHaveJSProperty('readyState', 4)
  const control = await openPanel(next)
  const guestContext = sam.page.context()
  const count = guestContext.pages().length
  await control.getByTestId('share-new').click()
  await expect(sam.panel.getByRole('heading', { name: /Room · Strict CSP/ })).toBeVisible()
  await expect(sam.panel.getByTestId('attached')).toHaveCount(0)
  await expect(sam.page).toHaveURL(baseURL + '/basic')
  expect(guestContext.pages()).toHaveLength(count)
  await expect(sam.video).toHaveJSProperty('paused', true)
  await control.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(movie(next))).toBeCloseTo(10, 1)

  const [opened] = await Promise.all([
    guestContext.waitForEvent('page'),
    sam.panel.getByRole('button', { name: /Open and sync/ }).click({ timeout: 3000 }),
  ])
  await expect(opened).toHaveURL(baseURL + '/strict-csp')
  await expect(sam.panel.getByTestId('attached')).toBeVisible()
  await expect.poll(() => position(movie(opened))).toBeCloseTo(10, 1)
  await expect(sam.page).toHaveURL(baseURL + '/basic')
  expect(await position(sam.video)).toBeCloseTo(74, 1)
})

test('a deliberate pause survives Continue now and solo catch-up keeps playing across a tab close', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('play').click()
  await expectTogether(mia, sam)
  await sam.page.close()
  const resume = mia.panel.getByRole('button', { name: 'Continue now' })
  await expect(resume).toBeVisible()
  await expect(mia.video).toHaveJSProperty('paused', true)
  await mia.panel.getByTestId('pause').click()
  await resume.click()
  await expect(resume).toHaveCount(0)
  await expect(mia.panel.getByTestId('play')).toBeVisible()
  const restored = await sam.panel.context().newPage()
  await restored.goto(baseURL + '/basic')
  const video = movie(restored)
  await expect(sam.panel.getByTestId('attached')).toBeVisible()
  await expect(video).toHaveJSProperty('paused', true)
  await expect(mia.video).toHaveJSProperty('paused', true)
  await mia.panel.getByTestId('couch').click()
  await expect(sam.panel.getByTestId('couch')).not.toBeChecked()
  await mia.panel.getByTestId('play').click()
  await expect(video).toHaveJSProperty('paused', false)
  const at = await position(mia.video)
  await restored.close()
  await expect(mia.panel.getByText('Reconnecting', { exact: true })).toBeVisible()
  await expect.poll(() => position(mia.video)).toBeGreaterThan(at + 3)
  await expect(resume).toHaveCount(0)
})
