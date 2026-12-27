// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
const listing = 'b'.repeat(32)
beforeEach(() => {
  vi.stubGlobal('SAMECOUCH_LISTING', listing)
  document.body.innerHTML =
    '<h1>Room invitation</h1><button data-join hidden>Join</button><a data-install hidden>Install</a><p data-status></p><footer><span></span></footer>'
  history.replaceState(null, '', '/j/' + 'x'.repeat(43) + '#k=private')
  vi.resetModules()
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
})

it('links only to the configured Store item without copying an invitation', async () => {
  await import('./invite')
  const install = document.querySelector('a')!
  expect(install.hidden).toBe(false)
  expect(install.href).toBe('https://chromewebstore.google.com/detail/' + listing)
  expect(document.body.innerHTML).not.toContain('private')
})
it('keeps the extension action when the content script executes first', async () => {
  document.querySelector('button')!.hidden = false
  await import('./invite')
  expect(document.querySelector('a')?.hidden).toBe(true)
})
it('gives a local setup hint when no Store listing is configured', async () => {
  vi.stubGlobal('SAMECOUCH_LISTING', '')
  await import('./invite')
  expect(document.querySelector('a')?.hidden).toBe(true)
  expect(document.querySelector('p')?.textContent).toContain('local')
})
it('handles a plain visit without claiming there is an invite', async () => {
  history.replaceState(null, '', '/')
  await import('./invite')
  expect(document.querySelector('h1')?.textContent).toBe('Join a room')
  expect(document.querySelector('footer span')).toBeNull()
})
