declare const SAMECOUCH_RELAY: string
declare const SAMECOUCH_LOCAL: boolean

let pending: Promise<boolean> | undefined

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
    .finally(() => {
      pending = undefined
    })
  return pending
}
