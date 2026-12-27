// This isolated script is installed only on the configured invitation origin.
declare const SAMECOUCH_JOIN: string
const button = document.querySelector<HTMLButtonElement>('[data-join]')
if (button?.hidden && window === window.top && location.origin === SAMECOUCH_JOIN) {
  const link = location.href
  if (!/^\/j\/[\w-]{43}$/.test(location.pathname) || !location.hash) {
    const text = document.querySelector('[data-status]')
    if (text) text.textContent = 'This invite is incomplete. Ask for the full link or a new code.'
    document.querySelector('[data-install]')?.setAttribute('hidden', '')
  } else {
    button.hidden = false
    document.querySelector('[data-install]')?.setAttribute('hidden', '')
    const status = document.querySelector('[data-status]')
    if (status) status.textContent = 'Room members see your name, playback status and messages.'
    button.addEventListener('click', (event) => {
      if (!event.isTrusted) return
      button.disabled = true
      void chrome.runtime
        .sendMessage({ to: 'sw', type: 'join', href: link })
        .then((ok) => {
          if (ok === 'sign-in') {
            if (status)
              status.textContent = 'Sign in from the side panel, then choose Join room here.'
            return
          }
          if (!ok) throw new Error()
          history.replaceState(null, '', location.pathname)
          if (status) status.textContent = 'Choose a video in the side panel.'
          button.textContent = 'Open side panel'
        })
        .catch(() => {
          if (status)
            status.textContent = 'Open SameCouch from the toolbar and paste the full invitation.'
        })
        .finally(() => {
          button.disabled = false
        })
    })
  }
}
