import { expect } from '@playwright/test'
import { baseURL } from './chromium'
import { measureGap, openPanel, position, test } from './friends'
import { measurePlayback } from './footprint'
import { waitForServices } from './chromium'

if (process.env.SAMECOUCH_SOAK_TEST === '1') {
  test('playback footprint with and without a room', async ({ headless }) => {
    await waitForServices()
    // Run sequentially so neither profile competes with the other for video decoding.
    const baseline = await measurePlayback(headless, false)
    const watching = await measurePlayback(headless, true)
    console.table([baseline, watching])
  })

  // Only the two media pages remain open for seven minutes. No panel heartbeats,
  // scripted skips, shortened videos, fake clocks or automatic retries.
  test('two entire episodes play at normal speed with both panels closed', async ({ pair }) => {
    test.setTimeout(540_000)
    const { mia, sam } = await pair('/spa/episode/1')
    const friends = [mia, sam]
    for (const { panel, video } of friends) {
      await panel.getByTestId('follow').click()
      await expect(panel.getByTestId('follow')).toBeChecked()
      await expect(video).toHaveJSProperty('duration', 204)
    }
    await mia.panel.getByTestId('chat-input').fill('See you after episode two.')
    await mia.panel.getByTestId('send').click()
    await expect(sam.panel.getByTestId('message')).toContainText('See you after episode two.')
    await mia.panel.getByTestId('play').click()
    await Promise.all(friends.map(({ panel }) => panel.close()))
    const start = Date.now()
    for (const episode of [1, 2, 3]) {
      for (const { page } of friends) {
        await expect(page).toHaveURL(baseURL + '/spa/episode/' + episode, { timeout: 40_000 })
      }
      for (const seconds of episode === 3 ? [5] : [5, 65, 125, 185]) {
        await expect
          .poll(
            async () =>
              Math.min(...(await Promise.all(friends.map(({ video }) => position(video))))),
            {
              intervals: [500, 1500, 3000],
              timeout: 80_000,
              message: 'Both players reach episode ' + episode + ' at ' + seconds + ' seconds.',
            },
          )
          .toBeGreaterThanOrEqual(seconds)
        const frames = await measureGap(mia.video, sam.video)
        console.log(
          'Episode ' +
            episode +
            ' at ' +
            seconds +
            ' s · ' +
            frames.matched +
            ' matched frames, median ' +
            (1000 * (frames.median ?? Infinity)).toFixed(1) +
            ' ms',
        )
        const clocks = JSON.stringify({ left: frames.left, right: frames.right })
        expect(frames.matched, clocks).toBeGreaterThanOrEqual(3)
        expect(frames.median ?? Infinity, clocks).toBeLessThanOrEqual(0.15)
      }
    }
    expect(Date.now() - start).toBeGreaterThan(405_000)
    const left = await openPanel(mia.page)
    const right = await openPanel(sam.page)
    for (const panel of [left, right]) {
      await expect(panel.getByTestId('attached')).toBeVisible()
      await expect(panel.getByTestId('message')).toContainText('See you after episode two.')
      await expect(panel.getByRole('heading', { name: /Episode 3$/ })).toBeVisible()
    }
    await right.getByTestId('pause').click()
    await expect(left.getByTestId('play')).toBeVisible()
    await expect(mia.video).toHaveJSProperty('paused', true)
    await expect(sam.video).toHaveJSProperty('paused', true)
    await right.getByTestId('leave').click()
    await left.getByTestId('leave').click()
  })
}
