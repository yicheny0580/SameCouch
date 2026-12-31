import { canonicalMediaId } from '@samecouch/protocol'
import { checkAccess, welcomeAccess } from './access'
import { frameInput, route } from './driver'
import type { Input, PanelMessage, Resume, RouterMessage, ToolbarClick } from '../shared'

declare const SAMECOUCH_JOIN: string
const offscreen = chrome.runtime.getURL('offscreen.html')
const panel = chrome.runtime.getURL('sidepanel.html')
let creating: Promise<void> | undefined
let closing: Promise<void> | undefined
let lastPanelRequest = 0

async function existing() {
  return (
    (
      await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
        documentUrls: [offscreen],
      })
    ).length > 0
  )
}
async function ensure() {
  if (closing) await closing
  if (creating) return creating
  if (await existing()) return creating
  creating ??= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification:
        'Run a dedicated worker for client-side room encryption, time synchronization and video tab recovery while watching together.',
    })
    .finally(() => {
      creating = undefined
    })
  await creating
}
async function fromPanel(input: PanelMessage) {
  if (input.intent.action === 'highlight') {
    // Pointer and focus events can arrive after Exit. A preview only makes
    // sense in a live picker, so never start or retain a worker for it.
    if (!closing) await chrome.runtime.sendMessage({ to: 'engine', input }).catch(() => {})
    return
  }
  lastPanelRequest = Date.now()
  if (
    input.intent.action === 'list' &&
    !creating &&
    !(await existing()) &&
    !(await restore()).length
  )
    return 'empty'
  await deliver(input)
}
async function deliver(input: Input) {
  await ensure()
  const accepted = await chrome.runtime.sendMessage({ to: 'engine', input })
  if (!accepted) throw new Error('The session worker did not start.')
}
function releaseWhenIdle() {
  // A new click may cross an idle notification in flight. Let it finish first.
  if (creating || Date.now() - lastPanelRequest < 5000) return Promise.resolve(false)
  closing ??= chrome.offscreen.closeDocument().finally(() => {
    closing = undefined
  })
  return closing
}
async function restore(): Promise<Resume[]> {
  const value = await chrome.storage.session.get('resume')
  return Array.isArray(value.resume) ? value.resume : []
}
async function forward(event: Input) {
  if (!(await existing())) {
    const saved = await restore()
    if (!saved.length) return
  }
  await deliver(event)
}

async function joinFromLanding(url: URL, tab: chrome.tabs.Tab) {
  // Opening the panel needs the original user activation, before any awaits.
  const opened = chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {})
  if (!(await checkAccess())) return 'sign-in'
  const profile = await chrome.storage.local.get('nickname')
  const name = typeof profile.nickname === 'string' ? profile.nickname : 'Guest'
  await fromPanel({ to: 'sw', type: 'panel', intent: { action: 'join', name, value: url.href } })
  await opened
  return true
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, reply) => {
  if (!raw || typeof raw !== 'object' || !('to' in raw) || sender.id !== chrome.runtime.id) return
  const origin = sender.url && URL.parse(sender.url)
  const path = sender.url?.split(/[?#]/, 1)[0]
  let operation: Promise<unknown> | undefined
  if (raw.to === 'router' && sender.url === offscreen && 'type' in raw) {
    if (raw.type === 'boot') operation = restore()
    else if (raw.type === 'pair-failed') operation = checkAccess()
    else if (raw.type === 'idle') operation = releaseWhenIdle()
    else if (raw.type === 'engine-error')
      operation = Promise.all([
        chrome.action.setBadgeText({ text: '' }),
        chrome.offscreen.closeDocument(),
      ])
    else operation = route(raw as RouterMessage, deliver)
  } else if (raw.to === 'sw' && 'type' in raw) {
    if (raw.type === 'welcome-access' && path === panel) {
      operation = welcomeAccess()
    } else if (raw.type === 'access' && path === panel) {
      operation = checkAccess().then((ready) => {
        if (ready) void forward({ type: 'access-ready' }).catch(() => {})
        return ready
      })
    } else if (raw.type === 'panel' && path === panel) {
      operation = fromPanel(raw as PanelMessage)
    } else if (
      raw.type === 'join' &&
      origin &&
      origin.origin === SAMECOUCH_JOIN &&
      origin.pathname.startsWith('/j/') &&
      sender.frameId === 0 &&
      sender.tab
    ) {
      const href = 'href' in raw && typeof raw.href === 'string' ? URL.parse(raw.href) : null
      if (href && href.origin === SAMECOUCH_JOIN && href.pathname === origin.pathname)
        operation = joinFromLanding(href, sender.tab)
    } else {
      const input = frameInput(sender, raw)
      if (input) operation = forward(input)
    }
  }
  if (!operation) return
  void operation.then((value) => reply(value ?? true)).catch(() => reply(false))
  return true
})

chrome.tabs.onRemoved.addListener((tabId) => {
  void forward({ type: 'tab', tabId, event: 'closed' })
})
chrome.tabs.onReplaced.addListener((newId, oldId) => {
  void forward({ type: 'tab', tabId: oldId, event: 'closed' })
    .then(async () => {
      const tab = await chrome.tabs.get(newId)
      if (!tab.discarded)
        await forward({ type: 'tab', tabId: newId, event: 'visible', page: tab.url })
    })
    .catch(() => {})
})
chrome.tabs.onUpdated.addListener((tabId, changes, tab) => {
  const page = tab.url
  if (changes.discarded) void forward({ type: 'tab', tabId, event: 'discarded' })
  else if (tab.discarded) return
  else if (changes.status === 'loading' && !changes.url)
    void forward({ type: 'tab', tabId, event: 'reloading' })
  else if ((changes.status === 'complete' || changes.url) && page && canonicalMediaId(page)) {
    void forward({ type: 'tab', tabId, event: 'visible', page })
  }
})
chrome.runtime.onStartup.addListener(() => {
  void restore().then((items) => {
    if (items.length) void ensure()
  })
})
// A friend may install the extension while their invitation is already open.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason !== 'install') return
  const url = new URL(SAMECOUCH_JOIN)
  void chrome.tabs.query({ url: url.protocol + '//' + url.hostname + '/j/*' }).then((tabs) => {
    for (const tab of tabs) {
      if (!tab.id || !tab.url || tab.discarded || URL.parse(tab.url)?.origin !== SAMECOUCH_JOIN)
        continue
      void chrome.scripting
        .executeScript({ target: { tabId: tab.id }, files: ['join.js'] })
        .catch(() => {})
    }
  })
})
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
// Chrome can open a panel via openPanelOnActionClick without granting activeTab.
// Keep the action gesture so on-demand video access works in the Store build.
chrome.action.onClicked.addListener((tab) => {
  // Notify existing panels before opening one. Keep open() on the user gesture,
  // including when the service worker has just woken up.
  if (tab.id) {
    const click: ToolbarClick = {
      to: 'picker',
      windowId: tab.windowId,
      tabId: tab.id,
      readable: !!tab.url,
    }
    void chrome.runtime.sendMessage(click).catch(() => {})
  }
  void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {})
  // Chrome can withhold the URL at navigation time until this activeTab grant.
  if (tab.id && tab.url && canonicalMediaId(tab.url)) {
    void forward({ type: 'tab', tabId: tab.id, event: 'visible', page: tab.url })
  }
})
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false })
