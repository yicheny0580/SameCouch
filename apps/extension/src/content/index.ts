import type { DriverMessage, FrameMessage } from '../types'
import { Catalogue } from './catalogue'
import { Driver } from './driver'
import { RELEASE_EVENT } from './site'

interface IsolatedWindow extends Window {
  sameCouchDriver?: { scan: () => void }
}

// An observed parent can have no video of its own while its selected child plays.
// Expire unclaimed observers even when a tab-wide release was lost in transit.
const observationMs = 60_000

function install(scope: IsolatedWindow): void {
  let driver: Driver | undefined
  let interval = 0
  let observationTimer = 0
  let observeUntil = 0
  let suspended = false
  let closed = false
  let retiredThrough = -1
  let highlight: Animation | undefined
  const listeners = new AbortController()
  const catalogue = new Catalogue(
    (videos) => send({ to: 'sw', type: 'candidates', videos }),
    () => send({ to: 'sw', type: 'rescan' }),
    (entry) => {
      if (driver?.entry !== entry) return
      const { generation, episode } = driver
      // The site might have recycled the video for a different episode or
      // recommendation. Only a new authorized binding can touch that media.
      unbind(false, false)
      send({
        to: 'sw',
        type: 'report',
        state: 'missing',
        videoId: entry.id,
        generation,
        episode,
        time: entry.video.currentTime,
        rate: entry.video.playbackRate,
      })
    },
    (entry) => driver?.entry === entry && driver.quarantined(),
    (entry) => {
      // A stitched stream has no pause or play edge. Respond to the ad layer
      // immediately, before two players can coast an extra tick apart.
      if (driver?.entry === entry) tick()
    },
  )

  function send(message: FrameMessage): void {
    if (suspended || closed) return
    try {
      void chrome.runtime.sendMessage(message).catch(() => {
        if (!chrome.runtime.id) close()
      })
    } catch {
      close()
    }
  }

  function observe(): void {
    clearTimeout(observationTimer)
    observeUntil = performance.now() + observationMs
    observationTimer = window.setTimeout(close, observationMs)
  }

  function unbind(pause: boolean, restore = true): void {
    const old = driver
    driver = undefined
    clearInterval(interval)
    if (!old) return
    retiredThrough = Math.max(retiredThrough, old.generation)
    old.close(pause, restore)
  }

  function scan(): void {
    if (suspended || closed) return
    observe()
    catalogue.navigation()
    catalogue.scan()
  }

  function tick(): void {
    if (suspended || closed) return
    if (!chrome.runtime.id) {
      close()
      return
    }
    catalogue.navigation()
    if (driver?.expired) {
      // A lease lapse is different from an explicit unbind. A reconnect can
      // renew the same selection, but earlier generations remain invalid.
      driver.close(false)
      driver = undefined
      clearInterval(interval)
    } else driver?.tick()
  }

  function receive(
    message: DriverMessage,
    sender: chrome.runtime.MessageSender,
    reply: (result: { ok: boolean }) => void,
  ): void {
    if (closed || message?.to !== 'driver' || sender.id !== chrome.runtime.id) return
    if (message.type === 'release') close()
    if (message.type === 'observe') observe()
    if (message.type === 'scan') scan()
    if (message.type === 'highlight') {
      highlight?.cancel()
      const video = message.videoId ? catalogue.find(message.videoId)?.video : undefined
      // The browser removes this outline even if the panel disappears without a blur.
      highlight = video?.animate(
        { outline: ['4px solid #98f4ec', '4px solid #008dad'], outlineOffset: ['-5px', '-5px'] },
        { duration: 1200, iterations: 3, direction: 'alternate' },
      )
    }
    if (message.type === 'unbind') {
      if (
        (!message.videoId || driver?.entry.id === message.videoId) &&
        (message.generation === undefined || driver?.generation === message.generation)
      ) {
        unbind(!!message.pause)
      }
      // The release may outrun the original sync across extension contexts.
      if (message.generation !== undefined && message.generation !== driver?.generation) {
        if (driver && message.generation > driver.generation) unbind(false)
        retiredThrough = Math.max(retiredThrough, message.generation)
      }
    }
    if (message.type === 'sync') {
      catalogue.navigation()
      const entry = catalogue.find(message.videoId)
      if (
        !entry ||
        suspended ||
        message.generation <= retiredThrough ||
        (driver &&
          (message.generation < driver.generation ||
            (message.generation === driver.generation &&
              (driver.entry !== entry || message.episode < driver.episode))))
      ) {
        reply({ ok: false })
        return
      }
      observe()
      if (
        driver &&
        driver.generation === message.generation &&
        driver.episode === message.episode
      ) {
        driver.update(message)
      } else {
        driver?.close(driver.entry !== entry)
        retiredThrough = Math.max(retiredThrough, message.generation - 1)
        driver = new Driver(entry, message, (report) =>
          send({ to: 'sw', type: 'report', ...report }),
        )
        clearInterval(interval)
        interval = window.setInterval(tick, 250)
      }
    }
    reply({ ok: true })
  }

  function close(): void {
    if (closed) return
    highlight?.cancel()
    closed = true
    unbind(false)
    listeners.abort()
    clearTimeout(observationTimer)
    catalogue.close()
    delete scope.sameCouchDriver
    if (chrome.runtime.id) chrome.runtime.onMessage.removeListener(receive)
    document.dispatchEvent(new Event(RELEASE_EVENT))
  }

  const options = { signal: listeners.signal }
  scope.addEventListener(
    'pagehide',
    () => {
      suspended = true
      unbind(false)
    },
    options,
  )
  scope.addEventListener(
    'pageshow',
    (event) => {
      if (!event.persisted) return
      if (performance.now() >= observeUntil) {
        close()
        return
      }
      suspended = false
      scan()
    },
    options,
  )
  scope.addEventListener('popstate', () => catalogue.navigation(), options)
  scope.addEventListener('yt-navigate-finish', () => catalogue.navigation(), options)
  chrome.runtime.onMessage.addListener(receive)
  scope.sameCouchDriver = { scan }
  scan()
}

// Repeated all-frame injections refresh discovery without duplicating control.
const scope: IsolatedWindow = window
if (scope.sameCouchDriver) scope.sameCouchDriver.scan()
else install(scope)
