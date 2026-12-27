import { expect, test, type BrowserContext } from '@playwright/test'
import { baseURL, launchProfile, waitForServices } from './chromium'
import { connect, measureGroup, position } from './friends'

test('eight viewers play, wait for one ad, resume, seek, refresh and leave', async ({
  headless,
}) => {
  const profiles: BrowserContext[] = []
  await waitForServices()
  try {
    async function add(route: string, name: string, invite?: string) {
      const ctx = await launchProfile(headless)
      profiles.push(ctx)
      const page = ctx.pages()[0] ?? (await ctx.newPage())
      await page.goto(baseURL + route)
      return connect(page, name, invite)
    }
    const host = await add('/basic', 'Mia')
    const invite = await host.panel.getByTestId('invite').inputValue()
    const viewers = [host]
    for (const [route, name] of [
      ['/iframe-host', 'Sam'],
      ['/shadow-dom', 'Luca'],
      ['/strict-csp', 'Mei'],
      ['/basic', 'Kai'],
      ['/iframe-host', 'Ari'],
      ['/shadow-dom', 'Jun'],
      ['/ads', 'Em'],
    ] as const)
      viewers.push(await add(route, name, invite))
    const last = viewers.at(-1)!
    const videos = viewers.map((v) => v.video)
    const count = async (n: number) =>
      Promise.all(
        viewers
          .slice(0, n)
          .map(({ panel }) =>
            expect(
              panel.getByRole('region', { name: 'Participants' }).getByRole('heading'),
            ).toContainText(n + '/8'),
          ),
      )
    async function checkTiming(stage: string) {
      const group = await measureGroup(videos)
      expect(group).toHaveLength(28)
      const worst = Math.max(...group.map((pair) => pair.median ?? Infinity))
      console.log(
        stage +
          ' · largest of 28 median gaps ' +
          (worst * 1000).toFixed(1) +
          ' ms, minimum ' +
          Math.min(...group.map((p) => p.matched)) +
          ' frame pairs',
      )
      expect(worst).toBeLessThanOrEqual(0.15)
    }
    await count(8)
    await last.panel.getByTestId('chat-input').fill('Ready for eight')
    await last.panel.getByTestId('send').click()
    await Promise.all(
      viewers.map(({ panel }) =>
        expect(panel.getByText('Ready for eight', { exact: true })).toBeVisible(),
      ),
    )
    await host.panel.getByTestId('play').click()
    await Promise.all(videos.map((v) => expect(v).toHaveJSProperty('paused', false)))
    await expect.poll(() => position(last.video)).toBeGreaterThan(3)
    await checkTiming('Opening')
    await last.page.getByTestId('overlay-ad').click()
    await expect(last.panel.getByTestId('ad-toggle')).toHaveText('Ad detected')
    await Promise.all(videos.map((v) => expect(v).toHaveJSProperty('paused', true)))
    await expect(last.page.locator('#overlay')).toHaveJSProperty('paused', false)
    const held = await position(host.video)
    await expect(last.page.locator('#overlay')).toHaveCount(0)
    await Promise.all(videos.map((v) => expect(v).toHaveJSProperty('paused', false)))
    await expect.poll(() => position(host.video)).toBeGreaterThan(held + 3)
    await checkTiming('After the ad')
    await last.panel.getByTestId('pause').click()
    await Promise.all(videos.map((v) => expect(v).toHaveJSProperty('paused', true)))
    await Promise.all([viewers[2]!.page.reload(), host.page.getByTestId('fixture-seek').click()])
    await Promise.all(videos.map((v) => expect.poll(() => position(v)).toBeCloseTo(74, 1)))
    await last.panel.getByTestId('leave').click()
    await count(7)
    await host.panel.getByTestId('leave').click()
  } finally {
    await Promise.all(profiles.map((profile) => profile.close()))
  }
})
