import { expect } from '@playwright/test'
import { expectTogether, position, test, trackPause } from './friends'

test('pausing a slow copy stops the room without rewinding a friend', async ({ pair }) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('play').click()
  await expectTogether(mia, sam)
  await sam.video.evaluate((node) => {
    const video = node as HTMLVideoElement
    video.playbackRate = 0.25
  })
  await expect(sam.panel.getByText(/Playback is slow/)).toBeVisible()
  await expect
    .poll(async () => (await position(mia.video)) - (await position(sam.video)))
    .toBeGreaterThan(2.5)
  const stopped = await trackPause(sam.video)
  const hostBefore = await position(mia.video)
  await sam.page.getByTestId('fixture-pause').click()
  await expect(mia.video).toHaveJSProperty('paused', true)
  await expect(mia.panel.getByTestId('play')).toBeVisible()
  await expect(mia.video).toHaveJSProperty('seeking', false)
  expect(await position(mia.video)).toBeGreaterThanOrEqual(hostBefore)
  await expect(sam.panel.getByRole('button', { name: 'Match room time' })).toBeVisible()
  await stopped()
})

test('a player limited by its site keeps its frames until the viewer chooses to catch up', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.panel.getByTestId('lock').click()
  await mia.panel.getByTestId('play').click()
  await expectTogether(mia, sam)
  const host = await mia.video.evaluateHandle((node) => {
    const events = { pauses: 0, seeks: 0 }
    node.addEventListener('pause', () => events.pauses++)
    node.addEventListener('seeking', () => events.seeks++)
    return events
  })
  // Real advancing media, with a site that insists on a slower speed.
  // Leave readyState, the room clock, driver ticks and decoder counters alone.
  const site = await sam.video.evaluateHandle((node) => {
    const video = node as HTMLVideoElement
    const counts = { overrides: 0, seeks: 0 }
    const limit = () => {
      if (video.playbackRate === 0.25) return
      counts.overrides++
      video.playbackRate = 0.25
    }
    video.addEventListener('seeking', () => counts.seeks++)
    video.addEventListener('ratechange', limit)
    video.playbackRate = 0.25
    return {
      counts,
      release() {
        video.removeEventListener('ratechange', limit)
        video.playbackRate = 1
      },
    }
  })
  const hint = sam.panel.getByText(/Playback is slow/)
  const match = sam.panel.getByRole('button', { name: 'Match room time' })
  await expect(hint).toBeVisible()
  await expect(mia.panel.getByText(/Playback is slow/)).toHaveCount(0)
  await expect
    .poll(async () => (await position(mia.video)) - (await position(sam.video)))
    .toBeGreaterThan(3.3)
  await expect(match).toHaveCount(0)
  expect(await site.evaluate((s) => s.counts)).toEqual({ overrides: 0, seeks: 0 })
  await site.evaluate((s) => s.release())
  await expect(match).toBeVisible()
  expect(await site.evaluate((s) => s.counts.seeks)).toBe(0)
  await match.click()
  await expect(match).toHaveCount(0)
  await expectTogether(mia, sam)
  expect(await site.evaluate((s) => s.counts.seeks)).toBe(1)
  expect(await host.jsonValue()).toEqual({ pauses: 0, seeks: 0 })
  await site.dispose()
  await host.dispose()
})
