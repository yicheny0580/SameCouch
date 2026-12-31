import { expect } from '@playwright/test'
import { baseURL } from './chromium'
import { expectTogether, fillInvite, movie, openPanel, position, test } from './friends'

test('two rooms in one profile cannot share a tab, a draft or a playback command', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('chat-input').fill('Unsent draft')
  await mia.panel.getByRole('button', { name: 'Another room' }).click()
  await mia.panel.getByTestId('create').click()
  const rooms = mia.panel.getByRole('combobox', { name: 'Current room' })
  await expect(rooms.locator('option')).toHaveCount(2)
  await expect(mia.panel.getByTestId('connected')).toBeVisible()
  await expect(mia.panel.getByTestId('chat-input')).toHaveValue('')
  await mia.panel.getByTestId('share').click()
  await expect(mia.panel.getByText(/This tab belongs to another room/)).toBeVisible()
  const other = await mia.page.context().newPage()
  await other.goto(baseURL + '/shadow-dom')
  const panel = await openPanel(other)
  await panel.getByRole('combobox', { name: 'Current room' }).selectOption({ index: 1 })
  await panel.getByTestId('share').click()
  await expect(panel.getByTestId('attached')).toBeVisible()
  await panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(movie(other))).toBeCloseTo(10, 1)
  await sam.panel.getByRole('button', { name: 'Forward 10 seconds' }).dblclick()
  await expect.poll(() => position(mia.video)).toBeCloseTo(20, 1)
  expect(await position(movie(other))).toBeCloseTo(10, 1)
  await panel.getByRole('button', { name: 'Leave this room' }).click()
  await expect(rooms).toHaveCount(0)
  await expect(mia.panel.getByTestId('attached')).toBeVisible()
  await mia.panel.getByTestId('play').click()
  await expect(sam.video).toHaveJSProperty('paused', false)
  await expect(movie(other)).toHaveJSProperty('paused', true)
})

test('Exit SameCouch clears every local room and keeps the video tabs open', async ({ pair }) => {
  const { mia, sam } = await pair('/basic')
  const { panel } = mia
  await panel.getByTestId('lock').click()
  await expect(sam.panel.getByTestId('play')).toBeDisabled()
  await panel.getByRole('button', { name: 'Another room' }).click()
  await panel.getByTestId('create').click()
  await expect(panel.getByRole('combobox', { name: 'Current room' }).locator('option')).toHaveCount(
    2,
  )
  const saved = () =>
    panel.evaluate(async () => {
      const { resume } = await chrome.storage.session.get('resume')
      return Array.isArray(resume) ? resume.length : -1
    })
  await expect.poll(saved).toBe(2)
  await panel.getByRole('banner').getByRole('button', { name: 'Exit SameCouch' }).click()
  await expect(panel.getByTestId('create')).toBeVisible()
  await expect.poll(saved).toBe(0)
  await panel.reload()
  await expect(panel.getByTestId('create')).toBeVisible()
  await expect(panel.getByTestId('connected')).toHaveCount(0)
  await expect(mia.page).toHaveURL(baseURL + '/basic')
  await expect(sam.panel.getByTestId('play')).toBeEnabled()
  await sam.panel.getByRole('button', { name: 'Forward 10 seconds' }).click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(10, 1)
  expect(await position(mia.video)).toBe(0)
})

test('one friend follows and the other confirms before a locked room changes episodes', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/spa/episode/1')
  await mia.panel.getByTestId('follow').click()
  await expect(mia.panel.getByTestId('follow')).toBeChecked()
  await expect(sam.panel.getByTestId('follow')).not.toBeChecked()
  await mia.panel.getByTestId('lock').click()
  await expect(sam.panel.getByTestId('play')).toBeDisabled()
  await sam.panel.getByTestId('chat-input').fill('One more episode?')
  await sam.panel.getByTestId('send').click()
  await expect(mia.panel.getByTestId('message')).toContainText('One more episode?')

  // A local cut finishes early. The host has consented to follow the sequence.
  await mia.panel.getByTestId('offset-plus').click()
  await expect(mia.panel.getByTestId('offset')).toHaveText('+1.00s')
  await mia.panel.getByTestId('play').click()
  await expect.poll(() => position(sam.video)).toBeGreaterThan(0.5)
  await mia.page.getByTestId('auto-next').click()
  await expect(mia.page).toHaveURL(/\/spa\/episode\/2$/)
  await expect(mia.panel.getByText('Waiting for everyone to finish.')).toBeVisible()
  await expect(sam.page).toHaveURL(/\/spa\/episode\/2$/)
  const confirm = sam.panel.getByRole('button', { name: 'Confirm next episode' })
  await expect(confirm).toBeVisible()
  await expect(mia.video).toHaveJSProperty('paused', true)
  // Stage the opening frame even when the site's autoplay got less than 150 ms ahead.
  await expect.poll(() => position(mia.video)).toBeLessThanOrEqual(0.02)
  await expect(mia.panel.getByRole('heading', { name: /Episode 1$/ })).toBeVisible()
  await confirm.click()

  for (const friend of [mia, sam]) {
    await expect(friend.panel.getByRole('heading', { name: /Episode 2$/ })).toBeVisible()
    await expect(friend.panel.getByTestId('attached')).toBeVisible()
    await expect(friend.panel.getByTestId('message')).toContainText('One more episode?')
    await expect(friend.video).toHaveJSProperty('paused', false)
  }
  await expect(mia.panel.getByTestId('offset')).toHaveText('0.00s')
  await expect(mia.panel.getByTestId('lock')).toBeChecked()
  await expect(sam.panel.getByTestId('pause')).toBeDisabled()
  await expectTogether(mia, sam)
  await mia.panel.getByTestId('chat-input').fill('Yes!')
  await mia.panel.getByTestId('send').click()
  await expect(sam.panel.getByTestId('message').last()).toContainText('Yes!')
})

test('joining the same invitation again returns to the existing room and player', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  const invite = await mia.panel.getByTestId('invite').inputValue()
  await sam.panel.getByRole('button', { name: 'Another room' }).click()
  await fillInvite(sam.panel, invite)
  await sam.panel.getByTestId('join').click()
  await expect(sam.panel.getByTestId('connected')).toBeVisible()
  await expect(sam.panel.getByTestId('attached')).toBeVisible()
  await expect(sam.panel.getByRole('combobox', { name: 'Current room' })).toHaveCount(0)

  // Exercise the existing driver and wait for a peer round trip before checking the roster.
  await sam.page.getByTestId('fixture-restart').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(0, 1)
  await sam.panel.getByTestId('chat-input').fill('Still here')
  await sam.panel.getByTestId('send').click()
  await expect(mia.panel.getByTestId('message')).toHaveCount(1)
  await expect(mia.panel.getByTestId('message')).toContainText('Still here')
  for (const friend of [mia, sam]) {
    const roster = friend.panel.getByRole('region', { name: 'Participants' })
    await expect(roster.getByRole('heading')).toContainText('2/8')
    await expect(roster.getByText('Sam', { exact: true })).toHaveCount(1)
  }
})

test('Chrome discards a background player and restores it at the latest room position', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  const context = sam.page.context()
  const url = sam.page.url()
  // Keep the tab in Chrome's tab strip while removing its renderer and extension driver.
  const id = await sam.panel.evaluate(async (url) => {
    const [tab] = (await chrome.tabs.query({})).filter((tab) => tab.url === url)
    if (!tab?.id) throw new Error('Missing player tab')
    await chrome.tabs.create({ windowId: tab.windowId, active: true, url: 'about:blank' })
    const discarded = await chrome.tabs.discard(tab.id)
    if (!discarded?.id) throw new Error('No discarded tab')
    return discarded.id
  }, url)
  await expect
    .poll(() => sam.panel.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, id))
    .toBe(true)
  await expect(sam.panel.getByTestId('attached')).toBeHidden()
  await expect(sam.panel.getByTestId('connected')).toBeVisible()
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(74, 1)

  await sam.panel.evaluate(async (id) => {
    const tab = await chrome.tabs.update(id, { active: true })
    if (!tab) throw new Error('Tab lost on activation')
    await chrome.windows.update(tab.windowId, { focused: true })
    // Headless Chromium can activate a discarded tab without loading it.
    if ((await chrome.tabs.get(id)).discarded) await chrome.tabs.reload(id)
  }, id)
  await expect
    .poll(() => sam.panel.evaluate(async (id) => (await chrome.tabs.get(id)).discarded, id))
    .toBe(false)
  await expect(sam.panel.getByTestId('attached')).toBeVisible()
  // The discarded WebContents can be replaced, including its Playwright Page.
  const restored = context.pages().find((page) => page.url() === url)
  if (!restored) throw new Error('No restored player found')
  expect(
    await restored.evaluate(() => 'wasDiscarded' in document && document.wasDiscarded === true),
  ).toBe(true)
  await expect.poll(() => position(movie(restored))).toBeCloseTo(74, 1)
  await expect(movie(restored)).toHaveJSProperty('paused', true)
  await restored.getByTestId('fixture-restart').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(0, 1)
})
