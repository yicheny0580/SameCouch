import { expect, type Page } from '@playwright/test'
import { baseURL } from './chromium'
import { expectTogether, movie, openPanel, position, test } from './friends'

test('both friends close every video and panel, then reopen without an invite or surprise playback', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await sam.panel.getByTestId('chat-input').fill('Save this scene')
  await sam.panel.getByTestId('send').click()
  await expect(mia.panel.getByTestId('message')).toContainText('Save this scene')
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await mia.panel.getByTestId('play').click()
  await expect.poll(() => position(sam.video)).toBeGreaterThan(75)

  async function clean(friend: typeof mia) {
    const profile = friend.page.context()
    // Keep Chromium itself running. The final unrelated tab must stay untouched.
    const spare = await profile.newPage()
    const worker = profile.serviceWorkers()[0] ?? (await profile.waitForEvent('serviceworker'))
    await friend.panel.close()
    await friend.page.close()
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const { resume } = await chrome.storage.session.get('resume')
          const room = Array.isArray(resume) ? resume[0]?.room : null
          return !!room && room.emptySince != null && !room.intent && !room.anchor?.playing
        }),
      )
      .toBe(true)
    expect(profile.pages()).toHaveLength(1)
    await expect(spare).toHaveURL('about:blank')
    return spare
  }

  const [a, b] = await Promise.all([clean(mia), clean(sam)])
  async function restore(spare: Page) {
    const page = await spare.context().newPage()
    await page.goto(baseURL + '/basic')
    const panel = await openPanel(page)
    await expect(panel.getByTestId('connected')).toBeVisible()
    await expect(panel.getByTestId('attached')).toBeVisible()
    await expect(panel.getByTestId('message')).toContainText('Save this scene')
    await expect(panel.getByTestId('play')).toBeVisible()
    const video = movie(page)
    await expect.poll(() => position(video)).toBeGreaterThan(75)
    await expect(video).toHaveJSProperty('paused', true)
    return { page, video, panel }
  }
  const [left, right] = await Promise.all([restore(a), restore(b)])
  const frozen = await position(left.video)
  await expect.poll(async () => Math.abs((await position(right.video)) - frozen)).toBeLessThan(0.15)
  await right.panel.getByTestId('play').click()
  await expectTogether(left, right)
  await Promise.all([
    left.panel.getByTestId('leave').click(),
    right.panel.getByTestId('leave').click(),
  ])
})
