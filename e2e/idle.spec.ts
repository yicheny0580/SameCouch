import { expect, type Page } from '@playwright/test'
import { baseURL } from './chromium'
import { fillInvite, openPanel, test } from './friends'

// Keep the test focused on timing. Never return room credentials to Playwright.
type Checkpoint = {
  room: {
    locked: boolean
    idleSince?: number
    anchor: { anchorServerTime: number; playing: boolean } | null
  }
  selected?: unknown
}
const stay = (panel: Page) => panel.getByRole('button', { name: 'Stay in room' })
const badge = (panel: Page) => panel.evaluate(() => chrome.action.getBadgeText({}))

// Restore an otherwise current, paused checkpoint. Only the start of the pause
// is old. Keep the real room clock, expiry constants and WebSockets in place.
async function restorePause(panel: Page, secondsLeft: number, rooms = 1) {
  await expect
    .poll(() =>
      panel.evaluate(async () => {
        const { resume } = await chrome.storage.session.get('resume')
        return (resume as Checkpoint[] | undefined)?.filter(
          (s) => s.selected && s.room.anchor?.playing === false,
        ).length
      }),
    )
    .toBe(rooms)
  await panel.evaluate(async (left) => {
    await chrome.offscreen.closeDocument()
    const { resume } = await chrome.storage.session.get('resume')
    for (const { room } of resume as Checkpoint[]) {
      if (!room.anchor) throw new Error('Missing paused checkpoint')
      room.idleSince = Date.now() - (3600 - left) * 1000
      room.anchor.anchorServerTime = room.idleSince
    }
    await chrome.storage.session.set({ resume })
  }, secondsLeft)
  await panel.reload()
  await expect(stay(panel)).toHaveCount(rooms)
  await expect.poll(() => badge(panel)).toBe('!')
}

test('renewing an inactive room leaves the current room and its warning alone', async ({
  start,
}) => {
  const { mia } = await start()
  const other = await mia.page.context().newPage()
  await other.goto(baseURL + '/shadow-dom')
  const panel = await openPanel(other)
  await panel.getByRole('button', { name: 'Another room' }).click()
  await panel.getByTestId('create-share').click()
  await restorePause(panel, 55, 2)
  const rooms = panel.getByRole('combobox', { name: 'Current room' })
  await rooms.selectOption({ index: 0 })
  await panel.getByRole('button', { name: 'Stay in room 2' }).click()
  await expect(stay(panel)).toHaveCount(1)
  await expect(stay(panel)).toHaveAccessibleName('Stay in room 1')
  expect(await rooms.evaluate((el: HTMLSelectElement) => el.selectedIndex)).toBe(0)
  expect(await badge(panel)).toBe('!')
  await panel.getByRole('button', { name: 'Exit SameCouch' }).click()
  await expect.poll(() => badge(panel)).toBe('')
  await expect(mia.panel.getByTestId('create')).toBeVisible()
})

test('a locked guest can keep a paused room open for everyone without starting playback', async ({
  start,
}) => {
  const { mia, guest } = await start()
  await mia.panel.getByTestId('lock').click()
  await expect(mia.panel.getByTestId('lock')).toBeChecked()
  await expect
    .poll(() =>
      mia.panel.evaluate(async () => {
        const { resume } = await chrome.storage.session.get('resume')
        return (resume as Checkpoint[] | undefined)?.[0]?.room.locked
      }),
    )
    .toBe(true)
  await restorePause(mia.panel, 55)
  const panel = await openPanel(guest)
  await fillInvite(panel, await mia.panel.getByTestId('invite').inputValue())
  await panel.getByTestId('join').click()
  await expect(stay(panel)).toBeVisible()
  await expect.poll(() => badge(panel)).toBe('!')
  await stay(panel).click()
  for (const viewer of [mia.panel, panel]) {
    await expect(stay(viewer)).toHaveCount(0)
    await expect.poll(() => badge(viewer)).toBe('')
    await expect(viewer.getByTestId('connected')).toBeVisible()
  }
  await expect(panel.getByTestId('play')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Sync this tab' }).click()
  await expect(panel.getByTestId('play')).toBeDisabled()
  await expect(panel.getByText('Only the host can control playback.')).toBeVisible()
  await expect(mia.video).toHaveJSProperty('paused', true)
})

test('a forgotten pause clears recovery and the toolbar warning without closing the video', async ({
  start,
}) => {
  const { mia } = await start()
  await restorePause(mia.panel, 9)
  await expect(mia.panel.getByText('Room closed after 60 minutes of inactivity.')).toBeVisible({
    timeout: 20_000,
  })
  await expect(mia.panel.getByTestId('create')).toBeVisible()
  await expect.poll(() => badge(mia.panel)).toBe('')
  await expect
    .poll(() =>
      mia.panel.evaluate(async () => {
        const { resume } = await chrome.storage.session.get('resume')
        return Array.isArray(resume) && resume.length === 0
      }),
    )
    .toBe(true)
  await expect(mia.video).toHaveJSProperty('paused', true)
})
