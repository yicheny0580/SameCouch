// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
const sendMessage = vi.fn()
beforeEach(() => {
  vi.stubGlobal('chrome', { runtime: { sendMessage } })
  vi.stubGlobal('SAMECOUCH_JOIN', location.origin)
  document.body.innerHTML =
    '<button data-join hidden>Join</button><a data-install>Install</a><p data-status></p>'
  history.replaceState(null, '', '/j/' + 'x'.repeat(43) + '#k=sample')
  vi.resetModules()
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
})
it('takes over the intended invitation page without sending anything on load or on a script click', async () => {
  await import('./join')
  const button = document.querySelector('button')!
  expect(button.hidden).toBe(false)
  expect(document.querySelector('[data-status]')?.textContent).toMatch(
    /name, playback status and messages/,
  )
  expect(document.querySelector('a')?.hidden).toBe(true)
  button.click()
  expect(sendMessage).not.toHaveBeenCalled()
})
it('offers recovery if a shared link is incomplete', async () => {
  history.replaceState(null, '', '/j/incomplete')
  await import('./join')
  expect(document.querySelector('button')?.hidden).toBe(true)
  expect(document.querySelector('p')?.textContent).toContain('incomplete')
})
it('leaves a different origin untouched, even if its markup and path match', async () => {
  vi.stubGlobal('SAMECOUCH_JOIN', 'https://other.example')
  await import('./join')
  expect(document.querySelector('button')?.hidden).toBe(true)
  expect(document.querySelector('a')?.hidden).toBe(false)
})
