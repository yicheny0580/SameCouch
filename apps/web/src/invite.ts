import './style.css'

declare const SAMECOUCH_LISTING: string
const install = document.querySelector<HTMLAnchorElement>('[data-install]')
const status = document.querySelector<HTMLElement>('[data-status]')
// The page does not read the key. Only the extension handles the fragment.
if (install && status && document.querySelector<HTMLButtonElement>('[data-join]')?.hidden) {
  const invitation = /^\/j\/[\w-]{43}$/.test(location.pathname)
  if (/^[a-p]{32}$/.test(SAMECOUCH_LISTING)) {
    install.href = 'https://chromewebstore.google.com/detail/' + SAMECOUCH_LISTING
    install.hidden = false
  } else {
    status.textContent = 'Load the local SameCouch extension in Chrome, then reopen the invite.'
  }
  if (!invitation) {
    status.textContent =
      'To join a room, open the full invite link or enter a code in the extension.'
    const title = document.querySelector('h1')
    if (title) title.textContent = 'Join a room'
    document.querySelector('footer span')?.remove()
  }
}
