import { expect } from '@playwright/test'
import { baseURL } from './chromium'
import { fillInvite, movie, openPanel, position, test } from './friends'

test('the local invitation page hands off to the extension and keeps the player URL clean', async ({
  start,
}) => {
  const { mia, guest } = await start()
  const invite = new URL(await mia.panel.getByTestId('invite').inputValue())
  expect(invite.origin).toBe('http://localhost:4173')
  expect(invite.pathname).toMatch(/^\/j\/[\w-]+$/)
  expect(invite.search).toBe('')
  const key = new URLSearchParams(invite.hash.slice(1)).get('k')
  if (!key) throw new Error('The invitation has no key')
  const landing = await guest.context().newPage()
  let keyInRequest = false
  landing.on('request', (req) => {
    const url = new URL(req.url())
    if ((url.pathname + url.search).includes(key)) keyInRequest = true
  })
  try {
    await landing.goto(invite.href)
  } catch {
    throw new Error('Could not open the private invitation.')
  }
  // A missing SVG can return a misleading HTTP 200 from the SPA fallback.
  await landing.locator('header img').evaluate((image) => (image as HTMLImageElement).decode())
  await landing.locator('[data-join]').click()
  await expect.poll(() => !!new URL(landing.url()).hash).toBe(false)
  const panel = await openPanel(guest)
  await expect(panel.getByTestId('connected')).toBeVisible()
  await panel.getByTestId('share').click()
  await expect(panel.getByTestId('attached')).toBeVisible()
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(movie(guest))).toBeCloseTo(74, 1)
  expect(guest.url()).toBe(baseURL + '/basic')
  expect(keyInRequest).toBe(false)
})

test('a short code requires matching fingerprints and explicit approval', async ({ start }) => {
  const { mia, guest } = await start()
  await mia.panel.getByTestId('invite-tab').click()
  await mia.panel.getByTestId('code').click()
  const code = await mia.panel.getByTestId('pair-code').innerText()
  expect(/^[A-Z2-9]{12}$/.test(code.replace(/[\s-]/g, ''))).toBe(true)
  const panel = await openPanel(guest)
  await panel.getByTestId('nickname').fill('Sam')
  await fillInvite(panel, code)
  await panel.getByTestId('join').click()
  const fingerprint = await panel.getByTestId('fingerprint').innerText()
  expect(fingerprint).toMatch(/^[A-F\d]{4}( [A-F\d]{4}){3}$/)
  await expect(mia.panel.getByTestId('fingerprint')).toHaveText(fingerprint)
  await expect(panel.getByTestId('connected')).toHaveCount(0)
  await mia.panel.getByTestId('approve').click()
  await expect(panel.getByTestId('connected')).toBeVisible()
  await expect(mia.panel.getByTestId('pair-code')).toBeHidden()
  await panel.getByTestId('share').click()
  await expect(panel.getByTestId('attached')).toBeVisible()
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(movie(guest))).toBeCloseTo(74, 1)
})

test('Exit SameCouch cancels a code request before approval and lets the guest start again', async ({
  start,
}) => {
  const { mia, guest } = await start()
  await mia.panel.getByTestId('invite-tab').click()
  await mia.panel.getByTestId('code').click()
  const panel = await openPanel(guest)
  await fillInvite(panel, await mia.panel.getByTestId('pair-code').innerText())
  await panel.getByTestId('join').click()
  await expect(mia.panel.getByTestId('approve')).toBeVisible()
  await panel.getByRole('button', { name: 'Exit SameCouch' }).click()
  await expect(panel.getByTestId('fingerprint')).toHaveCount(0)
  await expect(panel.getByTestId('join-input')).toHaveValue('')
  await expect(mia.panel.getByTestId('approve')).toHaveCount(0)
  await expect(mia.panel.getByTestId('connected')).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await panel.getByTestId('create').click()
  await expect(panel.getByTestId('connected')).toBeVisible()
  await expect(panel.getByRole('region', { name: 'Participants' })).toContainText('1/8')
})

test('host control excludes follower seeks but allows chat and unlock restores control', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('lock').click()
  await expect(sam.panel.getByTestId('play')).toBeDisabled()
  await sam.page.getByTestId('fixture-seek').click()
  await sam.panel.getByTestId('chat-input').fill('Please play from the beginning.')
  await sam.panel.getByTestId('send').click()
  await expect(
    mia.panel.getByText('Please play from the beginning.', { exact: true }),
  ).toBeVisible()
  await mia.panel.getByTestId('reactions').click()
  const reaction = mia.panel.getByTestId('reaction')
  const emoji = await reaction.innerText()
  await reaction.click()
  await expect(sam.panel.getByTestId('message').last()).toContainText(emoji)
  await expect.poll(() => position(sam.video)).toBeCloseTo(0, 1)
  await expect.poll(() => position(mia.video)).toBeCloseTo(0, 1)
  await mia.panel.getByTestId('lock').click()
  await expect(sam.panel.getByTestId('play')).toBeEnabled()
  await sam.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(74, 1)
})

test('a closed player recovers on one matching tab and leaving cancels recovery', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  const browser = sam.page.context()
  await sam.page.close()
  await expect(sam.panel.getByTestId('connected')).toBeVisible()
  await expect(sam.panel.getByTestId('attached')).toBeHidden()
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(74, 1)
  const trailer = await browser.newPage()
  await trailer.goto(baseURL + '/ads')
  await expect(movie(trailer)).toHaveJSProperty('currentTime', 0)
  const restored = await browser.newPage()
  await restored.goto(baseURL + '/basic')
  await expect(sam.panel.getByTestId('attached')).toBeVisible()
  await expect.poll(() => position(movie(restored))).toBeCloseTo(74, 1)
  await expect(movie(trailer)).toHaveJSProperty('currentTime', 0)
  await sam.panel.getByTestId('leave').click()
  await expect(sam.panel.getByTestId('create')).toBeVisible()
  await restored.reload()
  await expect(movie(restored)).toHaveJSProperty('readyState', 4)
  await expect(movie(restored)).toHaveJSProperty('currentTime', 0)
  await expect(sam.panel.getByTestId('connected')).toHaveCount(0)
})
