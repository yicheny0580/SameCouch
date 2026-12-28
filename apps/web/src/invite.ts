import './style.css'

declare const SAMECOUCH_SIGN_IN: string
const install = document.querySelector<HTMLAnchorElement>('[data-install]')
// Previously submitted builds hide the install link once the extension is
// present. Keep a separate sign-in available alongside the Join room action.
const login = document.querySelector<HTMLAnchorElement>('[data-login]')
if (login && SAMECOUCH_SIGN_IN) {
  login.href = SAMECOUCH_SIGN_IN
  login.hidden = false
}
const status = document.querySelector<HTMLElement>('[data-status]')
// The page does not read the key. Only the extension handles the fragment.
if (install && status && document.querySelector<HTMLButtonElement>('[data-join]')?.hidden) {
  const invitation = /^\/j\/[\w-]{43}$/.test(location.pathname)
  if (SAMECOUCH_SIGN_IN) {
    install.href = SAMECOUCH_SIGN_IN
    install.hidden = false
  } else {
    status.textContent = 'Load the local SameCouch extension in Chrome, then reopen the invite.'
  }
  if (!invitation) {
    status.textContent = SAMECOUCH_SIGN_IN
      ? 'Sign in with your approved account to install SameCouch or join a room.'
      : 'Open your full invite link or enter a code in the local extension.'
    const title = document.querySelector('h1')
    if (title) title.textContent = 'Join a room'
    document.querySelector('footer span')?.remove()
  }
}
