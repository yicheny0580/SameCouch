import { expect } from '@playwright/test'
import { openPanel, test } from './friends'

function luminance(rgb: string) {
  const [r, g, b] = (rgb.match(/\d+/g) ?? []).map((value) => {
    const c = Number(value) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return r! * 0.2126 + g! * 0.7152 + b! * 0.0722
}

test('the start screen leaves the title to Chrome and keeps navigation for an open room', async ({
  start,
}) => {
  const { guest, mia } = await start()
  const panel = await openPanel(guest)
  await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible()
  await expect(panel).toHaveTitle('SameCouch')
  await expect(panel.getByText('SameCouch', { exact: true })).toHaveCount(0)
  await expect(panel.getByRole('banner')).toHaveCount(0)

  await mia.panel.getByRole('button', { name: 'Another room' }).click()
  const actions = mia.panel.getByRole('banner')
  await expect(actions.getByRole('button', { name: 'Exit SameCouch' })).toBeVisible()
  await actions.getByRole('button', { name: 'Back to room' }).click()
  await expect(mia.panel.getByTestId('connected')).toBeVisible()
})

test('small labels and controls stay legible in both narrow panel themes', async ({ start }) => {
  const {
    mia: { panel },
  } = await start()
  await panel.setViewportSize({ width: 280, height: 740 })
  await expect(panel.getByTestId('play')).toBeEnabled()
  const version = await panel.evaluate(() => chrome.runtime.getManifest().version)
  await expect(panel.locator('footer').getByText('v' + version, { exact: true })).toBeVisible()
  const exit = panel.getByRole('banner').getByRole('button', { name: 'Exit SameCouch' })
  await expect(exit).toBeInViewport()
  await expect(panel.getByRole('button', { name: 'Leave this room' })).toHaveCount(0)
  for (const colorScheme of ['light', 'dark'] as const) {
    await panel.emulateMedia({ colorScheme })
    const colors = await panel.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
      const play = style('[data-testid=play]')
      const track = '[data-testid=couch] .switch-track'
      const paper = style(':root').backgroundColor
      return {
        theme: style(':root').colorScheme,
        overflow: document.documentElement.scrollWidth > innerWidth,
        pairs: [
          ['title', style('h1').color, paper, 4.5],
          ['time', style('.timeline').color, paper, 4.5],
          ['version', style('footer small').color, paper, 4.5],
          ['exit', style('header .leave').color, paper, 4.5],
          ['play', play.color, play.backgroundColor, 3],
          ['seek', style('[data-testid=seek]').accentColor, paper, 3],
          ['switch', style(track + ' span').backgroundColor, style(track).backgroundColor, 3],
        ] as const,
      }
    })
    expect(colors.theme).toBe(colorScheme)
    expect(colors.overflow).toBe(false)
    for (const [label, foreground, background, minimum] of colors.pairs) {
      const a = luminance(foreground)
      const b = luminance(background)
      const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      expect(contrast, colorScheme + ' ' + label).toBeGreaterThanOrEqual(minimum)
    }
  }
})
