import type { Input, Output, Resume } from '../shared'

const engine = new Worker(chrome.runtime.getURL('engine.js'), {
  type: 'module',
  name: 'samecouch-rooms',
})
let idle: ReturnType<typeof setTimeout> | undefined
function cancelIdle() {
  clearTimeout(idle)
  idle = undefined
}
function scheduleIdle() {
  cancelIdle()
  idle = setTimeout(() => {
    void chrome.runtime
      .sendMessage({ to: 'router', type: 'idle' })
      .then((ok) => {
        if (ok === false && idle !== undefined) scheduleIdle()
      })
      .catch(() => {})
  }, 15_000)
}

const ready = chrome.runtime
  .sendMessage({ to: 'router', type: 'boot' })
  .then((sessions: Resume[]) => {
    engine.postMessage({ type: 'restore', sessions: sessions ?? [] } satisfies Input)
  })

chrome.runtime.onMessage.addListener((msg: { to: string; input: Input }, sender, reply) => {
  if (msg?.to !== 'engine' || sender.id !== chrome.runtime.id || sender.tab) return
  // Highlighting never produces the panel snapshot that rearms cleanup.
  if (msg.input.type === 'panel' && msg.input.intent.action !== 'highlight') cancelIdle()
  void ready
    .then(() => {
      engine.postMessage(msg.input)
      reply(true)
    })
    .catch(() => reply(false))
  return true
})

engine.onmessage = ({ data }: MessageEvent<Output>) => {
  if (data.to === 'panel') {
    if (data.busy || data.sessions.length) cancelIdle()
    else scheduleIdle()
  }
  void chrome.runtime.sendMessage(data).catch(() => {
    // The side panel is optional. It requests a complete snapshot on reopen.
  })
}
engine.onerror = () => {
  void chrome.runtime.sendMessage({ to: 'router', type: 'engine-error' }).catch(() => {})
}
