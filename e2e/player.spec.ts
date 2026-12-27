import { expect } from '@playwright/test'
import { connect, movie, position, test } from './friends'

test('a continuous native slider sends the released time without moving the peer during the drag', async ({
  pair,
}) => {
  const { mia, sam } = await pair('/basic')
  await mia.page.bringToFront()
  await mia.video.evaluate((node) => {
    const video = node as HTMLVideoElement
    const control = document.createElement('input')
    control.type = 'range'
    control.max = String(video.duration)
    control.step = '0.1'
    control.value = '0'
    control.setAttribute('aria-label', 'Local video timeline')
    control.style.cssText = 'position:fixed;top:8px;left:8px;width:360px;z-index:99'
    control.addEventListener('input', () => {
      video.currentTime = control.valueAsNumber
    })
    document.body.append(control)
  })
  const slider = mia.page.getByRole('slider', { name: 'Local video timeline' })
  const box = await slider.boundingBox()
  if (!box) throw new Error('Missing local timeline')
  const drag = (fraction: number) =>
    mia.page.mouse.move(box.x + box.width * fraction, box.y + box.height / 2)
  await drag(0.16)
  await mia.page.mouse.down()
  let released: number
  try {
    await drag(0.4)
    // The user holds a thumb down longer than the normal 160 ms command settling interval.
    await mia.page.waitForTimeout(450)
    expect(await position(mia.video)).toBeGreaterThan(60)
    expect(await position(sam.video)).toBeCloseTo(0, 1)
    await drag(0.79)
    released = Number(await slider.inputValue())
    expect(released).toBeGreaterThan(140)
  } finally {
    await mia.page.mouse.up()
  }
  await expect.poll(() => position(sam.video)).toBeCloseTo(released, 1)
  await expect.poll(() => position(mia.video)).toBeCloseTo(released, 1)
  await expect(sam.video).toHaveJSProperty('paused', true)
})

test('a paused room prepares a lazy native video and restores its preload setting', async ({
  start,
}) => {
  const { mia, guest } = await start()
  await mia.page.getByTestId('fixture-seek').click()
  await expect.poll(() => position(mia.video)).toBeCloseTo(74, 1)
  await movie(guest).evaluate((node) => {
    const previous = node as HTMLVideoElement
    const v = document.createElement('video')
    v.id = 'movie'
    v.preload = 'none'
    v.controls = true
    v.style.cssText = previous.style.cssText
    v.src = previous.currentSrc + '?lazy=1'
    previous.replaceWith(v)
  })
  const video = movie(guest)
  await expect(video).toHaveJSProperty('networkState', 1)
  await expect(video).toHaveJSProperty('readyState', 0)
  const sam = await connect(guest, 'Sam', await mia.panel.getByTestId('invite').inputValue())
  await expect.poll(() => position(sam.video)).toBeCloseTo(74, 1)
  await expect
    .poll(() => sam.video.evaluate((node) => (node as HTMLVideoElement).readyState))
    .toBeGreaterThanOrEqual(2)
  await expect(sam.video).toHaveJSProperty('preload', 'none')
  await expect(sam.video).toHaveJSProperty('paused', true)
  await expect(mia.video).toHaveJSProperty('paused', true)
})
