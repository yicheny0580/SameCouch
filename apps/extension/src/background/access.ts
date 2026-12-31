declare const SAMECOUCH_RELAY: string
declare const SAMECOUCH_LOCAL: boolean

let pending: Promise<boolean> | undefined
const welcomeWindow = 15 * 60_000

// A display hint only. It must never authorize a link handoff or wake an
// offline room. Chrome keeps the timestamp across service worker restarts.
export async function welcomeAccess(): Promise<boolean> {
  if (SAMECOUCH_LOCAL) return true
  if (pending) return pending
  const checked = await chrome.storage.session
    .get('accessCheckedAt')
    .then(({ accessCheckedAt }) => accessCheckedAt)
    .catch(() => undefined)
  // A live check may have started during the storage read.
  if (pending) return pending
  if (typeof checked === 'number') {
    const age = Date.now() - checked
    if (age >= 0 && age < welcomeWindow) return true
  }
  return checkAccess()
}

// Check the same upgrade and cookie path as a room, without a room ID or key.
// A normal HTTP request can succeed even when Chrome withholds the WS cookie.
export function checkAccess(): Promise<boolean> {
  if (SAMECOUCH_LOCAL) return Promise.resolve(true)
  if (pending) return pending
  pending = new Promise<boolean>((resolve) => {
    const socket = new WebSocket(SAMECOUCH_RELAY + '/v1/session')
    const timer = setTimeout(() => finish(false), 6000)
    function finish(ok: boolean) {
      clearTimeout(timer)
      socket.onmessage = socket.onerror = socket.onclose = null
      socket.close()
      resolve(ok)
    }
    socket.onmessage = ({ data }) => finish(data === 'ready')
    socket.onerror = socket.onclose = () => finish(false)
  })
    .catch(() => false)
    .then(async (ready) => {
      const write = ready
        ? chrome.storage.session.set({ accessCheckedAt: Date.now() })
        : chrome.storage.session.remove('accessCheckedAt')
      await write.catch(() => {})
      return ready
    })
    .finally(() => {
      pending = undefined
    })
  return pending
}
