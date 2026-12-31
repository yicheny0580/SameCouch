import { expect } from '@playwright/test'
import { position, test } from './friends'

test('offscreen restart catches up to a surviving peer and final leave releases the worker', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('lock').click()
  await expect(sam.panel.getByTestId('play')).toBeDisabled()
  await sam.panel.getByTestId('follow-host').click()
  await expect(sam.panel.getByTestId('follow-host')).toBeChecked()
  await sam.panel.getByTestId('chat-input').fill('See you at the next scene')
  await sam.panel.getByTestId('send').click()
  await expect(mia.panel.getByTestId('message')).toContainText('See you at the next scene')
  // Inspect readiness only. No credentials, private invitation or content leave the extension.
  const hasCheckpoint = () =>
    sam.panel.evaluate(async () => {
      const { resume } = await chrome.storage.session.get('resume')
      return (
        Array.isArray(resume) &&
        resume.length === 1 &&
        !!resume[0].selected &&
        resume[0].followHost === true &&
        resume[0].chat.length > 0
      )
    })
  await expect.poll(hasCheckpoint).toBe(true)
  await sam.panel.evaluate(async () => chrome.offscreen.closeDocument())
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(74, 1)
  await sam.panel.reload()
  await expect(sam.panel.getByTestId('connected')).toBeVisible()
  await expect(sam.panel.getByTestId('attached')).toBeVisible()
  await expect(sam.panel.getByTestId('follow-host')).toBeChecked()
  await expect(sam.panel.getByTestId('play')).toBeDisabled()
  await expect(sam.panel.getByTestId('message')).toHaveCount(1)
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await expect(
    mia.panel.getByRole('region', { name: 'Participants' }).getByRole('heading'),
  ).toContainText('2/8')

  await sam.panel.getByTestId('leave').click()
  await expect(sam.panel.getByTestId('create')).toBeVisible()
  await expect.poll(hasCheckpoint).toBe(false)
  // A late pointer-leave from the retired picker has no snapshot response.
  // It must not cancel the final offscreen cleanup timer.
  const clearHighlight = () =>
    sam.panel.evaluate(() =>
      chrome.runtime.sendMessage({ to: 'sw', type: 'panel', intent: { action: 'highlight' } }),
    )
  await clearHighlight()
  const offscreenCount = () =>
    sam.panel.evaluate(
      async () =>
        (
          await chrome.runtime.getContexts({
            contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
          })
        ).length,
    )
  await expect.poll(offscreenCount, { timeout: 35000 }).toBe(0)
  await clearHighlight()
  expect(await offscreenCount()).toBe(0)
  await expect(mia.panel.getByTestId('connected')).toBeVisible()
  await sam.panel.getByTestId('create').click()
  await expect(sam.panel.getByTestId('connected')).toBeVisible()
  await expect(sam.panel.getByTestId('attached')).toHaveCount(0)
  await expect(sam.panel.getByTestId('message')).toHaveCount(0)
})

test('a same-episode CDN switch preserves the room and an unrelated next recommendation needs confirmation', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/spa/episode/1')
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await sam.panel.getByTestId('offset-plus').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(75, 1)
  await sam.page.getByTestId('line').click()
  await expect.poll(() => position(sam.video)).toBeCloseTo(75, 1)
  await expect(sam.panel.getByTestId('offset')).toHaveText('+1.00s')
  await expect(mia.video).toHaveJSProperty('paused', true)
  await sam.panel.getByTestId('follow').click()
  await sam.page.getByTestId('next-episode').click()
  await expect(sam.panel.getByRole('button', { name: 'Confirm next episode' })).toBeVisible()
  await expect(mia.panel.getByRole('heading', { name: /Episode 1$/ })).toBeVisible()
  await expect.poll(() => position(mia.video)).toBeCloseTo(74, 1)
  await sam.panel.getByRole('button', { name: 'Watch on my own' }).click()
  await expect(sam.panel.getByTestId('attached')).toHaveCount(0)
  await expect(sam.panel.getByTestId('connected')).toBeVisible()
  await expect(mia.video).toHaveJSProperty('paused', true)
})
